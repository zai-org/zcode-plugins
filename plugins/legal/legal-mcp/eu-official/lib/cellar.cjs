'use strict'

const {
  OFFICIAL_DOCUMENT_TIMEOUT_MS,
  decodePositionCursor,
  encodePositionCursor,
  fetchOfficialText,
  htmlToText,
  sliceUtf8,
  sourceHash
} = require('./http.cjs')

const CELLAR_HOSTS = new Set(['publications.europa.eu'])
const CELLAR_SPARQL_ENDPOINT = 'https://publications.europa.eu/webapi/rdf/sparql'
const CELLAR_ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const LANGUAGE_TAGS = new Set([
  'bg', 'cs', 'da', 'de', 'el', 'en', 'es', 'et', 'fi', 'fr', 'ga', 'hr',
  'hu', 'it', 'lt', 'lv', 'mt', 'nl', 'pl', 'pt', 'ro', 'sk', 'sl', 'sv'
])
const MAX_DOCUMENT_TEXT_BYTES = 24 * 1024
/**
 * CELLAR 的多语言标题挂在 expression 上，语言用 authority 词表 URI 表示（ISO 639-3），
 * 而不是字面量的语言标签。用它做 join 才能既拿到标题又限定语种。
 */
const LANGUAGE_AUTHORITY = Object.freeze({
  bg: 'BUL', cs: 'CES', da: 'DAN', de: 'DEU', el: 'ELL', en: 'ENG',
  es: 'SPA', et: 'EST', fi: 'FIN', fr: 'FRA', ga: 'GLE', hr: 'HRV',
  hu: 'HUN', it: 'ITA', lt: 'LIT', lv: 'LAV', mt: 'MLT', nl: 'NLD',
  pl: 'POL', pt: 'POR', ro: 'RON', sk: 'SLK', sl: 'SLV', sv: 'SWE'
})
const LANGUAGE_AUTHORITY_BASE = 'http://publications.europa.eu/resource/authority/language/'
// CELEX 号形如 32016R0679 / 62012CJ0131 / 52012PC0011：部门位 + 4 位年份 + 描述符 + 序号。
const CELEX_QUERY_PATTERN = /^[1-9ACE]\d{4}[A-Z]{1,2}\d{2,4}(\(\d{2}\))?$/i
const CELLAR_FULLTEXT_MIN_TOKEN = 3
const CELLAR_FULLTEXT_MAX_TOKENS = 6
// 检索走全文索引后稳定在 1~3 秒；给出的余量只用于吸收端点抖动，
// 仍远低于 mcp-client-manager 的 75s 单次调用上限。
const CELLAR_SEARCH_TIMEOUT_MS = 30_000

function sparqlString(value) {
  return JSON.stringify(String(value))
}

function normalizeLanguage(value) {
  const language = String(value || 'en').trim().toLowerCase()
  if (!LANGUAGE_TAGS.has(language)) throw new Error('CELLAR language is not supported.')
  return language
}

function parseBinding(binding, key) {
  return typeof binding?.[key]?.value === 'string' ? binding[key].value : null
}

/**
 * 把自由检索词拆成供 Virtuoso 全文索引使用的 ASCII 字母数字 token（先做 NFKD 去变音符，
 * 避免法/德/西/捷克等拉丁语系词在重音处被切断）。
 * token 收敛到 [a-z0-9]+，嵌入 bif:contains 字面量时无注入面；
 * 对希腊文/西里尔文等去变音后无 ASCII token 的查询，由 buildSearchQuery 改走有界 CONTAINS 回退。
 */
function buildFullTextTerm(query) {
  const tokens = String(query || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= CELLAR_FULLTEXT_MIN_TOKEN)
    .slice(0, CELLAR_FULLTEXT_MAX_TOKENS)
  if (tokens.length === 0) return null
  return tokens.map((token) => `'${token}'`).join(' AND ')
}

function buildUnicodeFallbackTerms(query) {
  return String(query || '')
    .trim()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length >= CELLAR_FULLTEXT_MIN_TOKEN)
    .slice(0, CELLAR_FULLTEXT_MAX_TOKENS)
}

/**
 * 模型只提供检索词和日期，SPARQL 的谓词、图结构、排序及上限由本地 Provider 固定。
 * 这样既避免任意查询拖垮公共端点，也不会把 SPARQL 变成绕过工具契约的数据出口。
 *
 * 检索走 Virtuoso 全文索引（bif:contains）而不是对 ?title 做 CONTAINS 全表扫描：
 * 后者要遍历全部带 CELEX 的 work，实测公共端点固定耗时 55~67 秒，必然超时；
 * 且标题实际挂在 expression 而非 work 上，旧查询绝大多数情况下 ?title 为空、
 * 自然语言检索词永远匹配不上，只会返回空集。
 */
function buildSearchQuery(input) {
  const query = String(input.query || '').trim()
  const language = normalizeLanguage(input.language)
  const languageIri = `<${LANGUAGE_AUTHORITY_BASE}${LANGUAGE_AUTHORITY[language]}>`
  const limit = input.limit || 10
  const offset = input.offset || 0
  const dateFilters = []
  if (input.date_from) dateFilters.push(`FILTER(!BOUND(?date) || ?date >= ${sparqlString(input.date_from)}^^xsd:date)`)
  if (input.date_to) dateFilters.push(`FILTER(!BOUND(?date) || ?date <= ${sparqlString(input.date_to)}^^xsd:date)`)

  let matchBlock
  if (CELEX_QUERY_PATTERN.test(query)) {
    // CELEX 精确命中走主键式查找，标题按语种可选补齐。
    matchBlock = `  ?work cdm:resource_legal_id_celex ${sparqlString(query.toUpperCase())}^^xsd:string .\n`
      + `  ?work cdm:resource_legal_id_celex ?celex .\n`
      + `  OPTIONAL {\n`
      + `    ?expr cdm:expression_belongs_to_work ?work .\n`
      + `    ?expr cdm:expression_uses_language ${languageIri} .\n`
      + `    ?expr cdm:expression_title ?title .\n`
      + `  }\n`
  } else {
    const fullText = buildFullTextTerm(query)
    if (fullText) {
      matchBlock = `  ?expr cdm:expression_title ?title .\n`
        + `  ?title bif:contains ${sparqlString(fullText)} .\n`
        + `  ?expr cdm:expression_belongs_to_work ?work .\n`
        + `  ?expr cdm:expression_uses_language ${languageIri} .\n`
        + `  ?work cdm:resource_legal_id_celex ?celex .\n`
    } else {
      const unicodeTerms = buildUnicodeFallbackTerms(query)
      if (unicodeTerms.length === 0) throw new Error('CELLAR query must contain at least one searchable term.')
      const filters = unicodeTerms
        .map((term) => `  FILTER(CONTAINS(LCASE(STR(?title)), LCASE(${sparqlString(term)})))`)
        .join('\n')
      matchBlock = `  ?expr cdm:expression_uses_language ${languageIri} .\n`
        + `  ?expr cdm:expression_title ?title .\n`
        + `${filters}\n`
        + `  ?expr cdm:expression_belongs_to_work ?work .\n`
        + `  ?work cdm:resource_legal_id_celex ?celex .\n`
    }
  }

  return `PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>\n`
    + `PREFIX xsd: <http://www.w3.org/2001/XMLSchema#>\n`
    + `SELECT DISTINCT ?work ?celex ?date ?title WHERE {\n`
    + matchBlock
    + `  OPTIONAL { ?work cdm:work_date_document ?date }\n`
    + `  BIND(IF(LCASE(STR(?celex)) = LCASE(${sparqlString(query)}), 1, 0) AS ?exactCelex)\n`
    + `${dateFilters.map((filter) => `  ${filter}\n`).join('')}`
    + `}\nORDER BY DESC(?exactCelex) DESC(?date) ?celex\nLIMIT ${limit}\nOFFSET ${offset}`
}

async function searchCellarDocuments(input, deps = {}) {
  const endpoint = new URL(CELLAR_SPARQL_ENDPOINT)
  endpoint.searchParams.set('query', buildSearchQuery(input))
  const { text } = await fetchOfficialText(endpoint, {
    allowedHosts: CELLAR_HOSTS,
    contentTypes: ['application/sparql-results+json', 'application/json'],
    headers: { Accept: 'application/sparql-results+json' },
    maxBytes: 2 * 1024 * 1024,
    timeoutMs: CELLAR_SEARCH_TIMEOUT_MS,
    fetchImpl: deps.fetchImpl
  })
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('CELLAR returned invalid SPARQL JSON.')
  }
  const bindings = Array.isArray(parsed?.results?.bindings) ? parsed.results.bindings : null
  if (!bindings) throw new Error('CELLAR SPARQL response is missing bindings.')
  const results = bindings.map((binding) => {
    const work = parseBinding(binding, 'work') || ''
    const candidateId = work.match(/\/cellar\/([^/]+)$/i)?.[1] || ''
    const cellarId = CELLAR_ID_PATTERN.test(candidateId) ? candidateId.toLowerCase() : null
    return {
      cellar_id: cellarId,
      celex: parseBinding(binding, 'celex')?.slice(0, 128) || null,
      date: parseBinding(binding, 'date')?.slice(0, 64) || null,
      title: parseBinding(binding, 'title')?.slice(0, 2_000) || null,
      source_url: cellarId ? `https://publications.europa.eu/resource/cellar/${cellarId}` : work
    }
  }).filter((item) => item.cellar_id)
  if (bindings.length > 0 && results.length === 0) {
    throw new Error('CELLAR results did not contain canonical work identifiers.')
  }
  return {
    ok: true,
    source: 'CELLAR',
    query: input.query,
    offset: input.offset || 0,
    returned: results.length,
    // 分页由官方原始 bindings 决定。解析层可能过滤单条异常 work ID，不能因此把“原始
    // 满页”误判成末页，也不能用过滤后的数量推进 offset 后重复读取同一条异常记录。
    next_offset: bindings.length === (input.limit || 10)
      ? (input.offset || 0) + bindings.length
      : null,
    results
  }
}

function readDocumentCursor(cursor, expected) {
  if (!cursor) return 0
  return decodePositionCursor('cellar-document-cursor-v2', cursor, expected, 1, 'CELLAR')[0]
}

async function getCellarDocument(input, deps = {}) {
  const cellarId = String(input.cellar_id || '').trim().toLowerCase()
  if (!CELLAR_ID_PATTERN.test(cellarId)) throw new Error('cellar_id must be a canonical CELLAR UUID.')
  const language = normalizeLanguage(input.language)
  const sourceUrl = `https://publications.europa.eu/resource/cellar/${cellarId}`
  const { text: xhtml, finalUrl } = await fetchOfficialText(sourceUrl, {
    allowedHosts: CELLAR_HOSTS,
    contentTypes: ['application/xhtml+xml', 'text/html', 'application/xml'],
    headers: {
      Accept: 'application/xhtml+xml, text/html;q=0.9, application/xml;q=0.8',
      'Accept-Language': language
    },
    maxBytes: 12 * 1024 * 1024,
    // CELLAR 的法规正文会在响应头返回后继续低速流式传输。这里仅放宽正文下载，
    // 检索请求仍使用短超时；12 MB 上限继续约束最长占用和异常响应。
    timeoutMs: OFFICIAL_DOCUMENT_TIMEOUT_MS,
    fetchImpl: deps.fetchImpl
  })
  const text = htmlToText(xhtml)
  if (!text) throw new Error('CELLAR document contains no extractable text.')
  const hash = sourceHash(Buffer.from(xhtml, 'utf8'))
  const offset = readDocumentCursor(input.cursor, { cellarId, language, sourceHash: hash })
  if (offset > text.length) throw new Error('CELLAR cursor is outside the current document.')
  const page = sliceUtf8(text, offset, MAX_DOCUMENT_TEXT_BYTES)
  const end = page.end
  const nextCursor = end < text.length
    ? encodePositionCursor('cellar-document-cursor-v2', { cellarId, language, sourceHash: hash }, [end])
    : null
  return {
    ok: true,
    source: 'CELLAR',
    cellar_id: cellarId,
    language,
    source_url: sourceUrl,
    representation_url: finalUrl,
    sourceHash: hash,
    textRange: { start: offset, end, total: text.length },
    text: page.text,
    nextCursor,
    contentComplete: nextCursor === null,
    extractionMode: 'xhtml-text'
  }
}

module.exports = { buildSearchQuery, getCellarDocument, searchCellarDocuments }
