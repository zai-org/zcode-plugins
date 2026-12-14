'use strict'

const { createHash } = require('node:crypto')
const {
  createContentCursor,
  paginateText,
  readContentCursor,
  requestJson,
  requestText
} = require('./http.cjs')
const { MAX_MCP_RESULT_BYTES, serializedJsonBytes } = require('./contract.cjs')

const API_ORIGIN = 'https://www.federalregister.gov'
const MAX_DOCUMENT_TEXT_CHARS = 120_000
const MAX_DOCUMENT_SOURCE_BYTES = 8 * 1024 * 1024
const MAX_SEARCH_ABSTRACT_CHARS = 2_000

function requireRecord(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${field} must be an object.`)
  }
  return value
}

function requireString(value, field, maxLength) {
  const normalized = typeof value === 'string' ? value.trim() : ''
  if (!normalized || normalized.length > maxLength) {
    throw new Error(`${field} must contain 1-${maxLength} characters.`)
  }
  return normalized
}

function boundedInteger(value, field, fallback, min, max) {
  const normalized = value === undefined ? fallback : value
  if (!Number.isInteger(normalized) || normalized < min || normalized > max) {
    throw new Error(`${field} must be an integer from ${min} to ${max}.`)
  }
  return normalized
}

function truncateText(value, maxChars) {
  if (typeof value !== 'string') return { text: undefined, truncated: false }
  if (value.length <= maxChars) return { text: value, truncated: false }
  if (maxChars === 0) return { text: undefined, truncated: true }
  let end = maxChars
  const previous = value.charCodeAt(end - 1)
  const current = value.charCodeAt(end)
  if (previous >= 0xD800 && previous <= 0xDBFF && current >= 0xDC00 && current <= 0xDFFF) {
    end += 1
  }
  return { text: `${value.slice(0, end)}...`, truncated: true }
}

function compactString(value, maxChars, field, truncatedFields) {
  const result = truncateText(value, maxChars)
  if (result.truncated) truncatedFields.push(field)
  return result.text
}

/**
 * 官方详情 JSON 也是不受客户端控制的网络输入，不能允许超长 abstract/agencies 吃掉
 * 整个 60 KiB 结果预算。这里保留研究所需字段并做确定性上限；裁剪字段显式返回，模型
 * 不会把不完整元数据误认为完整。正文分页因此始终至少可以返回一个字符。
 */
function compactDocumentMetadata(payload) {
  const truncatedFields = []
  const sourceAgencies = Array.isArray(payload?.agencies) ? payload.agencies : []
  const sourceReferences = Array.isArray(payload?.cfr_references) ? payload.cfr_references : []
  if (sourceAgencies.length > 20) truncatedFields.push('agencies')
  if (sourceReferences.length > 50) truncatedFields.push('cfr_references')
  const agencies = sourceAgencies.slice(0, 20).map((agency, index) => ({
    name: compactString(agency?.name, 300, `agencies[${index}].name`, truncatedFields),
    slug: compactString(agency?.slug, 160, `agencies[${index}].slug`, truncatedFields)
  }))
  const cfrReferences = sourceReferences.slice(0, 50).map((reference, index) => ({
    title: compactString(String(reference?.title ?? ''), 40, `cfr_references[${index}].title`, truncatedFields),
    part: compactString(String(reference?.part ?? ''), 40, `cfr_references[${index}].part`, truncatedFields),
    chapter: compactString(String(reference?.chapter ?? ''), 40, `cfr_references[${index}].chapter`, truncatedFields)
  }))
  return {
    document_number: compactString(payload?.document_number, 80, 'document_number', truncatedFields),
    title: compactString(payload?.title, 2_000, 'title', truncatedFields),
    type: compactString(payload?.type, 200, 'type', truncatedFields),
    abstract: compactString(payload?.abstract, 4_000, 'abstract', truncatedFields),
    action: compactString(payload?.action, 4_000, 'action', truncatedFields),
    dates: compactString(payload?.dates, 4_000, 'dates', truncatedFields),
    publication_date: compactString(payload?.publication_date, 40, 'publication_date', truncatedFields),
    effective_on: compactString(payload?.effective_on, 40, 'effective_on', truncatedFields),
    citation: compactString(payload?.citation, 500, 'citation', truncatedFields),
    cfr_references: cfrReferences,
    agencies,
    html_url: compactString(payload?.html_url, 2_000, 'html_url', truncatedFields),
    pdf_url: compactString(payload?.pdf_url, 2_000, 'pdf_url', truncatedFields),
    ...(truncatedFields.length > 0 ? { metadata_truncated_fields: [...new Set(truncatedFields)] } : {})
  }
}

function assertOfficialDocumentUrl(rawUrl) {
  const url = new URL(rawUrl)
  if (url.protocol !== 'https:' || url.hostname !== 'www.federalregister.gov') {
    throw new Error('Federal Register metadata returned an unapproved document URL.')
  }
  return url.toString()
}

/** Federal Register 只负责关键词发现，返回字段被压缩为后续详情读取所需的最小集合。 */
async function searchFederalRegister(input, deps = {}) {
  const args = requireRecord(input, 'arguments')
  const query = requireString(args.query, 'query', 500)
  // Federal Register API 对 per_page=1 会静默返回 20 条，导致工具 schema、实际结果数和
  // 翻页语义不一致；2-50 才按请求值返回，因此在客户端边界直接拒绝 1。
  const perPage = boundedInteger(args.per_page, 'per_page', 10, 2, 50)
  const page = boundedInteger(args.page, 'page', 1, 1, 50)
  const order = args.order === undefined ? 'relevance' : args.order
  if (!['relevance', 'newest', 'oldest'].includes(order)) {
    throw new Error('order must be relevance, newest, or oldest.')
  }

  const url = new URL('/api/v1/documents.json', API_ORIGIN)
  url.searchParams.set('conditions[term]', query)
  url.searchParams.set('per_page', String(perPage))
  url.searchParams.set('page', String(page))
  url.searchParams.set('order', order)
  const payload = await requestJson(url.toString(), {
    fetchImpl: deps.fetchImpl,
    maxBytes: 4 * 1024 * 1024
  })

  const baseResult = {
    source: 'Federal Register API',
    source_url: url.toString(),
    description: truncateText(payload?.description, 1_000).text,
    count: Number.isFinite(payload?.count) ? payload.count : undefined,
    total_pages: Number.isFinite(payload?.total_pages) ? payload.total_pages : undefined,
    page
  }
  const sourceResults = Array.isArray(payload?.results) ? payload.results : []
  const buildResult = (abstractChars) => ({
    ...baseResult,
    results: sourceResults.map((item) => {
      const abstract = truncateText(item?.abstract, abstractChars)
      return {
        document_number: item?.document_number,
        title: item?.title,
        type: item?.type,
        abstract: abstract.text,
        ...(abstract.truncated ? { abstract_truncated: true } : {}),
        publication_date: item?.publication_date,
        agencies: Array.isArray(item?.agencies)
          ? item.agencies.map((agency) => ({ name: agency?.name, slug: agency?.slug }))
          : [],
        html_url: item?.html_url,
        pdf_url: item?.pdf_url
      }
    })
  })
  // 搜索结果必须保留上游该页的全部条目，否则下一页会跳过被本地丢弃的文档。只动态
  // 缩短不可作为权威依据的 abstract；document_number/title/url 等发现字段保持完整。
  let low = 0
  let high = MAX_SEARCH_ABSTRACT_CHARS
  let bestResult = null
  while (low <= high) {
    const abstractChars = Math.floor((low + high) / 2)
    const candidate = buildResult(abstractChars)
    if (serializedJsonBytes(candidate, 'Federal Register search result') <= MAX_MCP_RESULT_BYTES) {
      bestResult = candidate
      low = abstractChars + 1
    } else {
      high = abstractChars - 1
    }
  }
  if (!bestResult) {
    throw new Error('Federal Register search metadata exceeds the serialized result budget; reduce per_page.')
  }
  return bestResult
}

async function loadFederalRegisterDocument(documentNumber, deps) {
  const metadataUrl = new URL(`/api/v1/documents/${encodeURIComponent(documentNumber)}.json`, API_ORIGIN)
  const payload = await requestJson(metadataUrl.toString(), {
    fetchImpl: deps.fetchImpl,
    maxBytes: 4 * 1024 * 1024
  })
  const rawTextUrl = assertOfficialDocumentUrl(requireString(payload?.raw_text_url, 'raw_text_url', 2_000))
  const fullText = await requestText(rawTextUrl, {
    fetchImpl: deps.fetchImpl,
    allowedContentTypes: ['text/plain'],
    // Federal Register 的大型综合规则可能超过 2 MiB（例如 89 FR 16820 约 3.15 MB）。
    // 下载上限只约束本地源响应；模型可见结果仍由 cursor/文内检索和 60 KiB 预算约束。
    maxBytes: MAX_DOCUMENT_SOURCE_BYTES,
    timeoutMs: 30_000
  })
  return { metadataUrl, payload, rawTextUrl, fullText }
}

/**
 * 详情工具先读取官方 JSON 元数据，再读取元数据给出的 federalregister.gov 原始文本。
 * 这样调用方得到的是可核验原文，而不是把搜索摘要误当成法规或公告正文。
 */
async function getFederalRegisterDocument(input, deps = {}) {
  const args = requireRecord(input, 'arguments')
  const documentNumber = requireString(args.document_number, 'document_number', 80)
  if (!/^[0-9]{4}-[0-9A-Za-z-]+$/.test(documentNumber)) {
    throw new Error('document_number has an invalid format.')
  }

  const { metadataUrl, payload, rawTextUrl, fullText } = await loadFederalRegisterDocument(
    documentNumber,
    deps,
  )
  const baseResult = {
    source: 'Federal Register API',
    metadata_url: metadataUrl.toString(),
    raw_text_url: rawTextUrl,
    ...compactDocumentMetadata(payload)
  }
  const buildResult = (page) => ({
    ...baseResult,
    full_text_truncated: page.range.start > 0 || page.nextCursor !== null,
    full_text_range: page.range,
    next_cursor: page.nextCursor,
    full_text: page.text
  })
  const page = paginateText(fullText, args.cursor, MAX_DOCUMENT_TEXT_CHARS, 'Federal Register', {
    provider: 'federal_register',
    document_number: documentNumber
  }, {
    maxSerializedBytes: MAX_MCP_RESULT_BYTES,
    serializePage: buildResult
  })

  return buildResult(page)
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function collectDocumentMatches(fullText, query, maxMatches, startOffset = 0) {
  const matches = []
  const expression = new RegExp(escapeRegExp(query), 'giu')
  expression.lastIndex = startOffset
  let match
  // 多取一个命中只为判断结果是否截断；不扫描完整文档计数，避免单字符/高频词让一次
  // 调用产生数百万次循环。返回 start/end 后，调用方可缩小 query 再定位。
  while (matches.length <= maxMatches && (match = expression.exec(fullText)) !== null) {
    matches.push({ start: match.index, end: match.index + match[0].length, text: match[0] })
  }
  return {
    matches: matches.slice(0, maxMatches),
    nextOffset: matches.length > maxMatches ? matches[maxMatches].start : null
  }
}

function alignContextBoundary(text, offset, direction) {
  if (offset <= 0 || offset >= text.length) return offset
  const previous = text.charCodeAt(offset - 1)
  const current = text.charCodeAt(offset)
  if (previous >= 0xD800 && previous <= 0xDBFF && current >= 0xDC00 && current <= 0xDFFF) {
    return direction === 'start' ? offset - 1 : offset + 1
  }
  return offset
}

/**
 * 大型 Federal Register 文档的原子定位能力。它在本地已下载正文中查找精确短语，返回
 * 有界上下文；模型无需从第 1 页顺序翻几十页，也不需要绕过 MCP 调 curl/grep。
 */
async function findInFederalRegisterDocument(input, deps = {}) {
  const args = requireRecord(input, 'arguments')
  const documentNumber = requireString(args.document_number, 'document_number', 80)
  if (!/^[0-9]{4}-[0-9A-Za-z-]+$/.test(documentNumber)) {
    throw new Error('document_number has an invalid format.')
  }
  const query = requireString(args.query, 'query', 500)
  const maxMatches = boundedInteger(args.max_matches, 'max_matches', 5, 1, 10)
  const requestedContextChars = boundedInteger(args.context_chars, 'context_chars', 800, 100, 1_500)
  const { metadataUrl, payload, rawTextUrl, fullText } = await loadFederalRegisterDocument(
    documentNumber,
    deps,
  )
  const matchIdentity = {
    provider: 'federal_register',
    document_number: documentNumber,
    query_sha256: createHash('sha256').update(query, 'utf8').digest('hex'),
    retrieval_mode: 'find_in_document'
  }
  const startOffset = readContentCursor(
    args.cursor,
    'Federal Register document search',
    matchIdentity,
    fullText,
  )
  const located = collectDocumentMatches(fullText, query, maxMatches, startOffset)
  const nextCursor = located.nextOffset === null
    ? null
    : createContentCursor(
      matchIdentity,
      fullText,
      located.nextOffset,
      'Federal Register document search',
    )
  const baseResult = {
    source: 'Federal Register API',
    metadata_url: metadataUrl.toString(),
    raw_text_url: rawTextUrl,
    document_number: payload?.document_number,
    title: payload?.title,
    citation: payload?.citation,
    publication_date: payload?.publication_date,
    effective_on: payload?.effective_on,
    html_url: payload?.html_url,
    pdf_url: payload?.pdf_url,
    query,
    returned_matches: located.matches.length,
    matches_truncated: nextCursor !== null,
    next_cursor: nextCursor,
    context_chars_requested: requestedContextChars
  }
  const buildResult = (contextChars) => ({
    ...baseResult,
    context_chars_used: contextChars,
    matches: located.matches.map((item, index) => {
      const contextStart = alignContextBoundary(fullText, Math.max(0, item.start - contextChars), 'start')
      const contextEnd = alignContextBoundary(
        fullText,
        Math.min(fullText.length, item.end + contextChars),
        'end',
      )
      return {
        match_number: index + 1,
        match_range: { start: item.start, end: item.end },
        matched_text: item.text,
        context_range: { start: contextStart, end: contextEnd, total: fullText.length },
        context: fullText.slice(contextStart, contextEnd)
      }
    })
  })
  let low = 0
  let high = requestedContextChars
  let bestResult = null
  while (low <= high) {
    const contextChars = Math.floor((low + high) / 2)
    const candidate = buildResult(contextChars)
    if (serializedJsonBytes(candidate, 'Federal Register document search result') <= MAX_MCP_RESULT_BYTES) {
      bestResult = candidate
      low = contextChars + 1
    } else {
      high = contextChars - 1
    }
  }
  if (!bestResult) {
    throw new Error('Federal Register document search metadata exceeds the serialized result budget.')
  }
  return bestResult
}

module.exports = {
  findInFederalRegisterDocument,
  getFederalRegisterDocument,
  searchFederalRegister
}
