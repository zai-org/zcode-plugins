'use strict'

const {
  paginateItems,
  paginateText,
  readTextCursorIdentity,
  requestJson,
  requestText
} = require('./http.cjs')
const { MAX_MCP_RESULT_BYTES } = require('./contract.cjs')

const API_ORIGIN = 'https://www.ecfr.gov'
const MAX_STRUCTURE_BYTES = 32 * 1024 * 1024
const MAX_XML_CHARS = 160_000
const MAX_XML_SOURCE_BYTES = 8 * 1024 * 1024

function requireRecord(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${field} must be an object.`)
  }
  return value
}

function normalizeTitle(value) {
  if (!Number.isInteger(value) || value < 1 || value > 50) {
    throw new Error('title must be an integer from 1 to 50.')
  }
  return value
}

function normalizeDate(value, required = false) {
  if (value === undefined && !required) return undefined
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error('date must use YYYY-MM-DD.')
  }
  const parsed = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error('date is not a valid calendar date.')
  }
  return value
}

function normalizeIdentifier(value, field, required = false) {
  if (value === undefined && !required) return undefined
  const normalized = typeof value === 'string' ? value.trim() : ''
  if (!normalized || normalized.length > 80 || !/^[0-9A-Za-z.-]+$/.test(normalized)) {
    throw new Error(`${field} has an invalid format.`)
  }
  return normalized
}

function normalizeSection(value) {
  const normalized = typeof value === 'string' ? value.trim() : ''
  // eCFR 的真实 section 编号不只包含数字、点和连字符。Title 26 等法域大量使用
  // `1.501(c)(3)-1` 形式；括号属于编号本身，URLSearchParams 会负责安全编码。
  if (!normalized || normalized.length > 80 || !/^[0-9A-Za-z().-]+$/.test(normalized)) {
    throw new Error('section has an invalid format.')
  }
  return normalized
}

function requireAppendixIdentifier(value) {
  const normalized = typeof value === 'string' ? value.trim() : ''
  // Appendix/Table identifier 来自 eCFR structure，通常包含空格和长标题，不能套用
  // chapter/part 的短标识符正则；仍拒绝控制字符并设置 cursor 身份可承载的长度上限。
  if (!normalized || normalized.length > 240 || /[\u0000-\u001F\u007F]/.test(normalized)) {
    throw new Error('identifier has an invalid appendix format.')
  }
  return normalized
}

function inferPart(section) {
  const part = section.split('.')[0]
  if (!part) throw new Error('section must include its part prefix, for example 240.10b-5.')
  return part
}

async function resolveCurrentIssueDate(title, deps) {
  const url = new URL('/api/versioner/v1/titles.json', API_ORIGIN)
  const payload = await requestJson(url.toString(), {
    fetchImpl: deps.fetchImpl,
    maxBytes: 2 * 1024 * 1024
  })
  const entry = Array.isArray(payload?.titles)
    ? payload.titles.find((item) => item?.number === title)
    : undefined
  return normalizeDate(entry?.up_to_date_as_of || entry?.latest_issue_date, true)
}

function findStructureNode(root, type, identifier) {
  if (root?.type === type && String(root?.identifier) === identifier) return root
  if (!Array.isArray(root?.children)) return null
  for (const child of root.children) {
    const match = findStructureNode(child, type, identifier)
    if (match) return match
  }
  return null
}

/**
 * 将 eCFR 树转换成稳定的先序节点列表。分页页之间不复制整棵祖先树，而是给每个节点
 * 携带父节点和 path；这样 cursor 可以按绝对节点下标无损续页，appendix、subject_group
 * 等非 section 节点也不会因为前 250 个节点预算而永久不可达。
 */
function flattenStructure(root, depth) {
  const nodes = []
  const visit = (node, level, parent, path) => {
    const nodePath = [...path, `${node?.type || 'unknown'}:${node?.identifier || ''}`]
    if (level > 0) {
      nodes.push({
        depth: level,
        parent_type: parent?.type,
        parent_identifier: parent?.identifier,
        path: nodePath,
        type: node?.type,
        identifier: node?.identifier,
        label: node?.label,
        label_description: node?.label_description,
        reserved: node?.reserved,
        received_on: node?.received_on
      })
    }
    if (level >= depth || !Array.isArray(node?.children)) return
    for (const child of node.children) visit(child, level + 1, node, nodePath)
  }
  visit(root, 0, null, [])
  return nodes
}

function summarizeTarget(node) {
  return {
      type: node?.type,
      identifier: node?.identifier,
      label: node?.label,
      label_description: node?.label_description,
      reserved: node?.reserved,
      received_on: node?.received_on,
      child_count: Array.isArray(node?.children) ? node.children.length : 0
  }
}

async function getEcfrStructure(input, deps = {}) {
  const args = requireRecord(input, 'arguments')
  const title = normalizeTitle(args.title)
  const chapter = normalizeIdentifier(args.chapter, 'chapter')
  const part = normalizeIdentifier(args.part, 'part')
  const subpart = normalizeIdentifier(args.subpart, 'subpart')
  if (subpart && !part) throw new Error('subpart requires part.')
  const depth = args.depth === undefined ? 2 : args.depth
  if (!Number.isInteger(depth) || depth < 1 || depth > 4) {
    throw new Error('depth must be an integer from 1 to 4.')
  }

  const requestedDate = normalizeDate(args.date)
  const cursorScope = `${chapter || '-'}|${part || '-'}|${subpart || '-'}|${depth}`
  const continuationIdentity = readTextCursorIdentity(args.cursor, 'eCFR structure', {
    provider: 'ecfr',
    title,
    scope: cursorScope,
    retrieval_mode: 'structure',
    ...(requestedDate ? { issue_date: requestedDate } : {})
  })
  const date = continuationIdentity
    ? normalizeDate(continuationIdentity.issue_date, true)
    : requestedDate || await resolveCurrentIssueDate(title, deps)

  const url = new URL(`/api/versioner/v1/structure/${date}/title-${title}.json`, API_ORIGIN)
  const payload = await requestJson(url.toString(), {
    fetchImpl: deps.fetchImpl,
    maxBytes: MAX_STRUCTURE_BYTES
  })
  let target = payload
  if (chapter) {
    target = findStructureNode(target, 'chapter', chapter)
    if (!target) throw new Error(`Chapter ${chapter} was not found in title ${title} on ${date}.`)
  }
  if (part) {
    target = findStructureNode(target, 'part', part)
    if (!target) throw new Error(`Part ${part} was not found in title ${title} on ${date}.`)
  }
  if (subpart) {
    target = findStructureNode(target, 'subpart', subpart)
    if (!target) throw new Error(`Subpart ${subpart} was not found in part ${part} on ${date}.`)
  }
  const baseResult = {
    source: 'eCFR Versioner API',
    source_url: url.toString(),
    title,
    issue_date: date,
    chapter,
    part,
    subpart,
    depth,
    structure: summarizeTarget(target)
  }
  const nodes = flattenStructure(target, depth)
  const buildResult = (page) => ({
      ...baseResult,
    structure_truncated: page.range.start > 0 || page.nextCursor !== null,
    node_range: page.range,
    next_cursor: page.nextCursor,
    nodes: page.items
  })
  const page = paginateItems(nodes, args.cursor, 'eCFR structure', {
    provider: 'ecfr',
    title,
    issue_date: date,
    scope: cursorScope,
    retrieval_mode: 'structure'
  }, {
    maxSerializedBytes: MAX_MCP_RESULT_BYTES,
    serializePage: buildResult
  })
  return buildResult(page)
}

function assertEcfrXml(xml) {
  const normalized = xml.replace(/^\uFEFF/, '').trimStart()
  const root = normalized.match(/^(?:<\?xml[^>]*>\s*)?<([A-Za-z][A-Za-z0-9:._-]*)\b/)
  // Versioner full endpoints currently return DIV1-DIV9 roots according to hierarchy level. Restricting
  // the accepted root prevents a CDN/login/error HTML page with HTTP 200 from being labelled as law.
  if (!root || !/^DIV[1-9]$/i.test(root[1])) {
    throw new Error('eCFR returned an unexpected XML document structure.')
  }
  return xml
}

async function getSectionXml({ title, section, date, cursor, retrievalMode }, deps) {
  const part = inferPart(section)
  const url = new URL(`/api/versioner/v1/full/${date}/title-${title}.xml`, API_ORIGIN)
  url.searchParams.set('part', part)
  url.searchParams.set('section', section)
  const xml = await requestText(url.toString(), {
    fetchImpl: deps.fetchImpl,
    accept: 'application/xml,text/xml;q=0.9',
    allowedContentTypes: ['application/xml', 'text/xml'],
    maxBytes: MAX_XML_SOURCE_BYTES
  })
  assertEcfrXml(xml)
  const baseResult = {
    source: 'eCFR Versioner API',
    source_url: url.toString(),
    citation: `${title} CFR ${section}`,
    title,
    part,
    section,
    issue_date: date
  }
  const buildResult = (page) => ({
    ...baseResult,
    xml_truncated: page.range.start > 0 || page.nextCursor !== null,
    xml_range: page.range,
    next_cursor: page.nextCursor,
    xml: page.text
  })
  const page = paginateText(xml, cursor, MAX_XML_CHARS, 'eCFR', {
    provider: 'ecfr',
    title,
    section,
    issue_date: date,
    retrieval_mode: retrievalMode
  }, {
    maxSerializedBytes: MAX_MCP_RESULT_BYTES,
    serializePage: buildResult
  })
  return buildResult(page)
}

/**
 * 读取不能用 section 标识的 eCFR 层级正文。目前只开放官方 API 已验证支持的 subpart
 * 和 appendix；appendix identifier 必须来自 structure 工具，避免模型猜测展示标题。
 */
async function getEcfrFragment(input, deps = {}) {
  const args = requireRecord(input, 'arguments')
  const title = normalizeTitle(args.title)
  const part = normalizeIdentifier(args.part, 'part', true)
  const fragmentType = args.fragment_type
  if (fragmentType !== 'subpart' && fragmentType !== 'appendix') {
    throw new Error('fragment_type must be subpart or appendix.')
  }
  const identifier = fragmentType === 'subpart'
    ? normalizeIdentifier(args.identifier, 'identifier', true)
    : requireAppendixIdentifier(args.identifier)
  const requestedDate = normalizeDate(args.date)
  const expectedIdentity = {
    provider: 'ecfr',
    title,
    part,
    fragment_type: fragmentType,
    identifier,
    retrieval_mode: 'fragment',
    ...(requestedDate ? { issue_date: requestedDate } : {})
  }
  const continuationIdentity = readTextCursorIdentity(args.cursor, 'eCFR fragment', expectedIdentity)
  const date = continuationIdentity
    ? normalizeDate(continuationIdentity.issue_date, true)
    : requestedDate || await resolveCurrentIssueDate(title, deps)

  const url = new URL(`/api/versioner/v1/full/${date}/title-${title}.xml`, API_ORIGIN)
  url.searchParams.set('part', part)
  url.searchParams.set(fragmentType, identifier)
  const xml = await requestText(url.toString(), {
    fetchImpl: deps.fetchImpl,
    accept: 'application/xml,text/xml;q=0.9',
    allowedContentTypes: ['application/xml', 'text/xml'],
    maxBytes: MAX_XML_SOURCE_BYTES
  })
  assertEcfrXml(xml)
  const baseResult = {
    source: 'eCFR Versioner API',
    source_url: url.toString(),
    citation: fragmentType === 'subpart'
      ? `${title} CFR Part ${part}, Subpart ${identifier}`
      : `${title} CFR ${identifier}`,
    title,
    part,
    fragment_type: fragmentType,
    identifier,
    issue_date: date
  }
  const buildResult = (page) => ({
    ...baseResult,
    xml_truncated: page.range.start > 0 || page.nextCursor !== null,
    xml_range: page.range,
    next_cursor: page.nextCursor,
    xml: page.text
  })
  const page = paginateText(xml, args.cursor, MAX_XML_CHARS, 'eCFR fragment', {
    ...expectedIdentity,
    issue_date: date
  }, {
    maxSerializedBytes: MAX_MCP_RESULT_BYTES,
    serializePage: buildResult
  })
  return buildResult(page)
}

async function getCurrentEcfrSection(input, deps = {}) {
  const args = requireRecord(input, 'arguments')
  const title = normalizeTitle(args.title)
  const section = normalizeSection(args.section)
  // 续页必须沿用第一页冻结的 issue_date。先校验 cursor 确实属于本 title/section，
  // 再读取其中版本；首次调用才查询 eCFR 的当前版本目录。
  const continuationIdentity = readTextCursorIdentity(args.cursor, 'eCFR', {
    provider: 'ecfr',
    title,
    section,
    retrieval_mode: 'current'
  })
  const date = continuationIdentity
    ? normalizeDate(continuationIdentity.issue_date, true)
    : await resolveCurrentIssueDate(title, deps)
  return getSectionXml({
    title,
    section,
    date,
    cursor: args.cursor,
    retrievalMode: 'current'
  }, deps)
}

async function getHistoricalEcfrSection(input, deps = {}) {
  const args = requireRecord(input, 'arguments')
  const title = normalizeTitle(args.title)
  const section = normalizeSection(args.section)
  const date = normalizeDate(args.date, true)
  return getSectionXml({
    title,
    section,
    date,
    cursor: args.cursor,
    retrievalMode: 'version'
  }, deps)
}

module.exports = {
  getCurrentEcfrSection,
  getEcfrFragment,
  getEcfrStructure,
  getHistoricalEcfrSection,
  flattenStructure
}
