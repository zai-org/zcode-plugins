'use strict'

const { createHash } = require('node:crypto')

const EGOV_BASE_URL = 'https://laws.e-gov.go.jp/api/2'
const EGOV_HOST = 'laws.e-gov.go.jp'
const LAW_ID_PATTERN = /^[0-9A-Z]{15}$/
const MAX_RESPONSE_BYTES = 20 * 1024 * 1024
const MAX_TEXT_BYTES = 24 * 1024

async function readLimitedBytes(response, maxBytes) {
  const contentLength = Number(response.headers.get('content-length') || 0)
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error(`e-Gov response exceeds ${maxBytes} bytes.`)
  }
  if (!response.body) return Buffer.alloc(0)
  const chunks = []
  let total = 0
  for await (const chunk of response.body) {
    const bytes = Buffer.from(chunk)
    total += bytes.length
    if (total > maxBytes) throw new Error(`e-Gov response exceeds ${maxBytes} bytes.`)
    chunks.push(bytes)
  }
  return Buffer.concat(chunks)
}

async function fetchEgData(url, deps = {}) {
  if (url.protocol !== 'https:' || url.hostname !== EGOV_HOST || url.username || url.password || url.port) {
    throw new Error('e-Gov URL is outside the official API boundary.')
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15_000)
  let response
  try {
    response = await (deps.fetchImpl || fetch)(url, {
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: controller.signal
    })
    if (!response.ok) throw new Error(`e-Gov returned HTTP ${response.status}.`)
    const contentType = (response.headers.get('content-type') || '').toLowerCase()
    if (!contentType.includes('application/json')) {
      throw new Error(`e-Gov returned unexpected Content-Type: ${contentType || '<missing>'}.`)
    }
    const bytes = await readLimitedBytes(response, MAX_RESPONSE_BYTES)
    try {
      return { data: JSON.parse(bytes.toString('utf8')), bytes }
    } catch {
      throw new Error('e-Gov returned invalid JSON.')
    }
  } finally {
    // 超时覆盖完整响应体读取，防止上游只返回响应头后长期不结束数据流。
    clearTimeout(timer)
    // 正常消费完成时 cancel 是无操作；HTTP、Content-Type、体积和 JSON 校验提前失败时
    // 主动释放响应体，避免连续失败占满 undici 连接池。
    try { await response?.body?.cancel() } catch {}
  }
}

function boundedText(value, maxLength) {
  return typeof value === 'string' && value ? value.slice(0, maxLength) : null
}

function sliceUtf8(value, start, maxBytes) {
  let low = start
  let high = value.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (Buffer.byteLength(value.slice(start, middle), 'utf8') <= maxBytes) low = middle
    else high = middle - 1
  }
  if (low > start && low < value.length && /[\uD800-\uDBFF]/.test(value[low - 1])) low -= 1
  return { text: value.slice(start, low), end: low }
}

function collectLawText(node, output) {
  if (typeof node === 'string') {
    const text = node.trim()
    if (text) output.push(text)
    return
  }
  if (Array.isArray(node)) {
    for (const child of node) collectLawText(child, output)
    return
  }
  if (!node || typeof node !== 'object') return
  // e-Gov v2 的法令正文是 tag/attr/children 树。只遍历 children 可避免把属性名、ID 和
  // 内部结构字段混进正文；若后续官方增加包装节点，再由契约测试显式扩展。
  if (Array.isArray(node.children)) collectLawText(node.children, output)
}

// 游标要由模型原样抄回，长 base64 串会被抄错一个字符；所以游标里只放偏移量，
// 法令 ID 与原文 hash 由服务端每次重新取得，只参与校验、不进游标。
function cursorChecksum({ lawId, sourceHash, offset }) {
  return createHash('sha256').update(`legal-jp-egov-cursor-v2\0${lawId}\0${sourceHash}\0${offset}`).digest('hex').slice(0, 12)
}

function encodeCursor(value) {
  return `${value.offset}.${cursorChecksum(value)}`
}

function decodeCursor(token, expected) {
  if (!token) return 0
  const match = typeof token === 'string' ? /^(\d{1,12})\.([a-f0-9]{12})$/.exec(token.trim()) : null
  if (!match) throw new Error('cursor must be the exact nextCursor returned by the previous call, e.g. "8380.1a2b3c4d5e6f".')
  const offset = Number(match[1])
  if (cursorChecksum({ ...expected, offset }) !== match[2]) {
    throw new Error('e-Gov cursor does not match this law revision. Call egov_get_law again without cursor and page forward from the new nextCursor.')
  }
  return offset
}

async function searchEgLaws(input, deps = {}) {
  const url = new URL(`${EGOV_BASE_URL}/laws`)
  url.searchParams.set('law_title', String(input.query || '').trim())
  url.searchParams.set('limit', String(input.limit || 10))
  url.searchParams.set('offset', String(input.offset || 0))
  const { data } = await fetchEgData(url, deps)
  if (!Array.isArray(data?.laws)) throw new Error('e-Gov law search response is missing laws.')
  const results = data.laws.map((law) => ({
    law_id: law?.law_info?.law_id || null,
    law_number: boundedText(law?.law_info?.law_num, 512),
    title: boundedText(law?.current_revision_info?.law_title || law?.revision_info?.law_title, 2_000),
    title_kana: boundedText(law?.current_revision_info?.law_title_kana || law?.revision_info?.law_title_kana, 2_000),
    category: boundedText(law?.current_revision_info?.category || law?.revision_info?.category, 256),
    promulgation_date: boundedText(law?.law_info?.promulgation_date, 64),
    effective_date: boundedText(law?.current_revision_info?.amendment_enforcement_date
      || law?.revision_info?.amendment_enforcement_date
      || null, 64),
    revision_id: boundedText(law?.current_revision_info?.law_revision_id || law?.revision_info?.law_revision_id, 256),
    source_url: law?.law_info?.law_id
      ? `https://laws.e-gov.go.jp/law/${law.law_info.law_id}`
      : null
  })).filter((law) => LAW_ID_PATTERN.test(law.law_id || ''))
  return {
    ok: true,
    source: 'e-Gov Laws',
    query: input.query,
    total_count: Number.isInteger(data.total_count) ? data.total_count : null,
    offset: input.offset || 0,
    returned: results.length,
    next_offset: Number.isInteger(data.next_offset) ? data.next_offset : null,
    results
  }
}

async function getEgLaw(input, deps = {}) {
  const lawId = String(input.law_id || '').trim().toUpperCase()
  if (!LAW_ID_PATTERN.test(lawId)) throw new Error('law_id must be a canonical e-Gov law ID.')
  const url = new URL(`${EGOV_BASE_URL}/law_data/${lawId}`)
  const { data, bytes } = await fetchEgData(url, deps)
  if (!data?.law_full_text || !data?.law_info) throw new Error('e-Gov law detail response is incomplete.')
  const chunks = []
  collectLawText(data.law_full_text, chunks)
  const fullText = chunks.join('\n')
  if (!fullText) throw new Error('e-Gov law detail contains no text.')
  const hash = createHash('sha256').update(bytes).digest('hex')
  const offset = decodeCursor(input.cursor, { lawId, sourceHash: hash })
  if (offset > fullText.length) throw new Error('e-Gov cursor is outside the current law text.')
  const page = sliceUtf8(fullText, offset, MAX_TEXT_BYTES)
  const end = page.end
  const nextCursor = end < fullText.length
    ? encodeCursor({ lawId, sourceHash: hash, offset: end })
    : null
  return {
    ok: true,
    source: 'e-Gov Laws',
    law_id: lawId,
    // 正文分页不能替代元数据限长。官方响应若发生结构漂移，仍需保住 60 KB MCP 结果
    // 总预算，使调用方至少可以继续读取正文并看到稳定的法令身份。
    law_number: boundedText(data.law_info.law_num, 512),
    title: boundedText(data.revision_info?.law_title, 2_000),
    revision_id: boundedText(data.revision_info?.law_revision_id, 256),
    promulgation_date: boundedText(data.law_info.promulgation_date, 64),
    effective_date: boundedText(data.revision_info?.amendment_enforcement_date, 64),
    source_url: `https://laws.e-gov.go.jp/law/${lawId}`,
    sourceHash: hash,
    textRange: { start: offset, end, total: fullText.length },
    text: page.text,
    nextCursor,
    contentComplete: nextCursor === null,
    extractionMode: 'egov-json-tree'
  }
}

module.exports = { collectLawText, getEgLaw, searchEgLaws }
