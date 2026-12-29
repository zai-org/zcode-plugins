'use strict'

const { fetchOfficialJson } = require('./http.cjs')
const { assertDateRange, parseStrictDate } = require('./date.cjs')
const { loadHkelList, normalizeLanguage } = require('./hkel-index.cjs')
const { normalizeCapNo } = require('./hkel.cjs')

const LEGCO_POLICY = Object.freeze({
  label: 'Hong Kong Legislative Council Open Data API',
  hosts: Object.freeze(['app.legco.gov.hk']),
  pathPrefixes: Object.freeze(['/OpenData/HansardDB/']),
})
const LEGCO_BASE_URL = 'https://app.legco.gov.hk/OpenData/HansardDB/'
// shared MCP runtime 会按 pretty JSON 序列化并在 60 KiB 处失败；这里必须使用相同
// 口径做最终预算，不能只限制单字段字符数，否则多字节中文聚合后仍可能让整次调用失败。
const MAX_SERIALIZED_RESULT_BYTES = 60 * 1024
const MATERIALS = Object.freeze({
  bill: Object.freeze({ collection: 'Bills', subjectField: 'Subject' }),
  question: Object.freeze({ collection: 'Questions', subjectField: 'Subject' }),
  motion: Object.freeze({ collection: 'Motions', subjectField: 'Subject' }),
  subject: Object.freeze({ collection: 'Subjects', subjectField: 'Subject' }),
  vote: Object.freeze({ collection: 'VotingResults', subjectField: 'Subject' }),
  statement: Object.freeze({ collection: 'Statements', subjectField: 'Subject' }),
})

function escapeODataLiteral(value) {
  return String(value).replace(/'/g, "''")
}

function buildODataUrl(materialType, input) {
  const config = MATERIALS[materialType]
  if (!config) throw new Error(`Unsupported Legislative Council material type: ${materialType}`)
  const query = String(input.query || '').trim()
  const filters = [`substringof('${escapeODataLiteral(query)}',${config.subjectField})`]
  const dateFrom = parseStrictDate(input.date_from, 'date_from', { optional: true })
  const dateTo = parseStrictDate(input.date_to, 'date_to', { optional: true })
  assertDateRange(dateFrom, dateTo)
  if (dateFrom) filters.push(`MeetingDate ge datetime'${dateFrom}T00:00:00'`)
  if (dateTo) filters.push(`MeetingDate le datetime'${dateTo}T23:59:59.999'`)
  const url = new URL(config.collection, LEGCO_BASE_URL)
  url.searchParams.set('$format', 'json')
  url.searchParams.set('$filter', filters.join(' and '))
  url.searchParams.set('$orderby', 'MeetingDate desc,RundownID desc')
  url.searchParams.set('$skip', String(input.offset || 0))
  url.searchParams.set('$top', String(input.limit || 10))
  return url
}

function canonicalLegcoUrl(value) {
  if (typeof value !== 'string' || !value) return null
  try {
    const url = new URL(value)
    if (url.hostname.toLowerCase() !== 'www.legco.gov.hk') return null
    url.protocol = 'https:'
    url.username = ''
    url.password = ''
    url.port = ''
    return url.href
  } catch {
    return null
  }
}

function mapMaterial(materialType, row) {
  return {
    material_type: materialType,
    rundown_id: Number.isSafeInteger(row?.RundownID) ? row.RundownID : null,
    hansard_id: Number.isSafeInteger(row?.HansardID) ? row.HansardID : null,
    meeting_date: typeof row?.MeetingDate === 'string' ? row.MeetingDate.slice(0, 10) : null,
    hansard_type: typeof row?.HansardType === 'string' ? row.HansardType.slice(0, 64) : null,
    stage_code: typeof row?.SectionCode === 'string' ? row.SectionCode.slice(0, 64) : null,
    stage: typeof row?.Section === 'string' ? row.Section.slice(0, 500) : null,
    subject: typeof row?.Subject === 'string' ? row.Subject.slice(0, 4_000) : null,
    vote_result: typeof row?.VoteResult === 'string' ? row.VoteResult.slice(0, 500) : null,
    speaker: typeof row?.Speaker === 'string' ? row.Speaker.slice(0, 500) : null,
    official_url: canonicalLegcoUrl(row?.HansardFileURL),
  }
}

async function queryMaterial(materialType, input, deps) {
  const url = buildODataUrl(materialType, input)
  const response = await fetchOfficialJson(url, {
    policy: LEGCO_POLICY,
    fetchImpl: deps.fetchImpl,
    timeoutMs: 20_000,
    maxBytes: 4 * 1024 * 1024,
  })
  if (!Array.isArray(response.data?.value)) {
    throw new Error(`LegCo ${MATERIALS[materialType].collection} response is missing value.`)
  }
  return response.data.value.map((row) => mapMaterial(materialType, row))
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

/**
 * LegCo 的六个集合属于幂等只读请求。对瞬时网络故障做两次短重试，但最终仍失败关闭，
 * 避免把缺少某个集合的结果伪装成完整的 all 查询。
 */
async function queryMaterialWithRetry(materialType, input, deps) {
  const sleep = deps.sleep || wait
  let lastError
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await queryMaterial(materialType, input, deps)
    } catch (error) {
      lastError = error
      if (attempt < 3) await sleep(100 * (2 ** (attempt - 1)))
    }
  }
  throw new Error(
    `LegCo ${MATERIALS[materialType].collection} request failed after 3 attempts: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    { cause: lastError },
  )
}

/** 保持输入顺序，并把默认 all 查询限制为最多两个并发官方请求。 */
async function mapWithConcurrency(values, concurrency, task) {
  const results = new Array(values.length)
  let nextIndex = 0
  const workers = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (nextIndex < values.length) {
      const index = nextIndex
      nextIndex += 1
      results[index] = await task(values[index])
    }
  })
  await Promise.all(workers)
  return results
}

function appendTruncationReason(result, reason) {
  const current = typeof result.truncation_reason === 'string' ? result.truncation_reason : ''
  if (!current) result.truncation_reason = reason
  else if (!current.includes(reason)) result.truncation_reason = `${current} ${reason}`
}

/**
 * 对最终工具对象中的数组做统一字节预算。调用方通过 onTrim 同步 returned、游标等字段，
 * 确保为满足传输上限而移除的记录不会被 next_offset 跳过。
 */
function fitArrayResultToBudget(result, field, onTrim) {
  const bounded = { ...result, [field]: [...result[field]] }
  while (Buffer.byteLength(JSON.stringify(bounded, null, 2), 'utf8') > MAX_SERIALIZED_RESULT_BYTES
    && bounded[field].length > 1) {
    bounded[field].pop()
    onTrim(bounded)
  }
  if (Buffer.byteLength(JSON.stringify(bounded, null, 2), 'utf8') > MAX_SERIALIZED_RESULT_BYTES) {
    throw new Error('LegCo result exceeds the serialized response limit; narrow the query or date range.')
  }
  return bounded
}

async function searchLegcoMaterials(input, deps = {}) {
  const requestedType = String(input.material_type || 'all')
  const dateFrom = parseStrictDate(input.date_from, 'date_from', { optional: true })
  const dateTo = parseStrictDate(input.date_to, 'date_to', { optional: true })
  assertDateRange(dateFrom, dateTo)
  const types = requestedType === 'all'
    ? ['bill', 'question', 'motion', 'subject', 'vote', 'statement']
    : [requestedType]
  // “all”按集合分别取有限结果，再统一排序和截断；不开放原始 $filter/$select，防止模型
  // 绕过字段与结果上限，并避免把任意 OData 表达式变成服务器端查询注入面。
  const perTypeLimit = requestedType === 'all' ? Math.min(input.limit || 10, 10) : input.limit || 10
  // 每个集合多取一条，仅用于可靠判断是否还有下一页；多取的记录不会进入返回结果。
  const rawBatches = await mapWithConcurrency(types, 2, (materialType) => (
    queryMaterialWithRetry(materialType, {
      ...input,
      date_from: dateFrom || undefined,
      date_to: dateTo || undefined,
      limit: perTypeLimit + 1,
      offset: requestedType === 'all' ? 0 : input.offset || 0,
    }, deps)
  ))
  const sourceHasMore = rawBatches.some((batch) => batch.length > perTypeLimit)
  const batches = rawBatches.map((batch) => batch.slice(0, perTypeLimit))
  const limit = input.limit || 10
  const combined = batches.flat().sort((left, right) => (
    String(right.meeting_date || '').localeCompare(String(left.meeting_date || ''))
      || Number(right.rundown_id || 0) - Number(left.rundown_id || 0)
  ))
  const results = combined.slice(0, limit)
  const hasMore = sourceHasMore || combined.length > results.length
  const offset = requestedType === 'all' ? 0 : input.offset || 0
  const allQueryIncomplete = requestedType === 'all' && hasMore
  const result = {
    ok: true,
    source: 'Hong Kong Legislative Council Open Data API',
    provider: 'Legislative Council of the Hong Kong SAR',
    query: input.query,
    material_type: requestedType,
    date_from: dateFrom,
    date_to: dateTo,
    returned: results.length,
    has_more: hasMore,
    next_offset: requestedType !== 'all' && hasMore ? offset + results.length : null,
    truncated: allQueryIncomplete,
    truncation_reason: allQueryIncomplete
      ? 'The all-material search is incomplete; select one material_type and continue with next_offset.'
      : null,
    fetched_at: new Date(deps.now ? deps.now() : Date.now()).toISOString(),
    stale: false,
    results,
  }
  return fitArrayResultToBudget(result, 'results', (bounded) => {
    bounded.returned = bounded.results.length
    bounded.has_more = true
    // 单一集合可从实际返回数量继续，不能沿用裁剪前的 offset 而跳过记录；all 查询没有
    // 跨集合稳定游标，明确要求调用方缩小 material_type。
    bounded.next_offset = requestedType === 'all' ? null : offset + bounded.results.length
    bounded.truncated = true
    appendTruncationReason(
      bounded,
      requestedType === 'all'
        ? 'Result was truncated to fit response limits; select one material_type or narrow the filters.'
        : 'Result was truncated to fit response limits; continue with next_offset or narrow the filters.',
    )
  })
}

async function getLegislativeHistory(input, deps = {}) {
  const language = normalizeLanguage(input.language)
  const capNo = input.cap_no ? normalizeCapNo(input.cap_no) : null
  const billQuery = String(input.bill_query || '').trim()
  const dateFrom = parseStrictDate(input.date_from, 'date_from', { optional: true })
  const dateTo = parseStrictDate(input.date_to, 'date_to', { optional: true })
  assertDateRange(dateFrom, dateTo)
  if ((capNo ? 1 : 0) + (billQuery ? 1 : 0) !== 1) {
    throw new Error('Provide exactly one of cap_no or bill_query.')
  }

  let title = billQuery
  let hkelEvents = []
  let hkelMetadata = null
  if (capNo) {
    const [current, past] = await Promise.all([
      loadHkelList('current', language, deps),
      loadHkelList('past', language, deps),
    ])
    const currentChapter = current.chapters.find((chapter) => chapter.capNo === capNo)
    const pastChapter = past.chapters.find((chapter) => chapter.capNo === capNo)
    const chapter = currentChapter || pastChapter
    if (!chapter) throw new Error(`HKeL does not list Cap. ${capNo} in ${language}.`)
    title = chapter.title
    const versions = new Map()
    for (const version of [...(pastChapter?.versions || []), ...(currentChapter?.versions || [])]) {
      versions.set(version.versionDate, version)
    }
    hkelEvents = [...versions.values()].map((version) => ({
      date: version.versionDate,
      event_type: 'hkel-version',
      description: `${chapter.capNoDisplay} ${chapter.title} — ${version.statusCategory || 'status unavailable'}`,
      official_url: version.webUrl,
      source: 'HKeL',
    }))
    hkelMetadata = {
      dataset_updated_at: current.updatedAt || null,
      stale: Boolean(current.stale || past.stale),
    }
  }

  const legco = await searchLegcoMaterials({
    query: title,
    material_type: 'bill',
    date_from: dateFrom || undefined,
    date_to: dateTo || undefined,
    limit: input.limit || 20,
    offset: 0,
  }, deps)
  const legcoEvents = legco.results.map((row) => ({
    date: row.meeting_date,
    event_type: 'legco-bill-stage',
    description: [row.stage, row.subject].filter(Boolean).join(' — '),
    official_url: row.official_url,
    source: 'LegCo Open Data',
  }))
  const events = [...hkelEvents, ...legcoEvents]
    .filter((event) => !dateFrom || !event.date || event.date >= dateFrom)
    .filter((event) => !dateTo || !event.date || event.date <= dateTo)
    .sort((left, right) => String(left.date || '').localeCompare(String(right.date || '')))
  const limit = input.limit || 20
  const sourceIncomplete = legco.has_more === true
  const locallyLimited = events.length > limit
  const result = {
    ok: true,
    source: 'HKeL and Hong Kong Legislative Council Open Data API',
    cap_no: capNo,
    bill_query: billQuery || null,
    matched_title: title,
    language,
    returned: Math.min(events.length, limit),
    // LegCo 未取完时不能把当前已知数量冒充完整总数；known_events 仅表示本次已获取数量。
    total_events: sourceIncomplete ? null : events.length,
    known_events: events.length,
    events: events.slice(0, limit),
    source_complete: !sourceIncomplete,
    truncated: sourceIncomplete || locallyLimited,
    truncation_reason: sourceIncomplete
      ? 'More matching LegCo bill materials exist; narrow bill_query or the date range to build a complete timeline.'
      : locallyLimited
        ? 'The timeline exceeds limit; narrow the date range or increase limit.'
        : null,
    fetched_at: legco.fetched_at,
    stale: Boolean(hkelMetadata?.stale),
    dataset_updated_at: hkelMetadata?.dataset_updated_at || null,
    methodology: 'Official records are ordered into a factual timeline; no causal or legal conclusion is inferred.',
  }
  return fitArrayResultToBudget(result, 'events', (bounded) => {
    bounded.returned = bounded.events.length
    bounded.truncated = true
    appendTruncationReason(
      bounded,
      'Result was truncated to fit response limits; narrow bill_query or the date range.',
    )
  })
}

module.exports = {
  buildODataUrl,
  escapeODataLiteral,
  getLegislativeHistory,
  searchLegcoMaterials,
}
