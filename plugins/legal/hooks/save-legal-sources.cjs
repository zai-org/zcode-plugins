'use strict'

// PostToolUse 钩子：把 ToolHub 上国内法律数据库（元典、北大法宝、天眼查、见微、法天使、摩知轮、智慧芽）返回的
// 法条、法规、案例、公告、项目记录、合同模板与知识产权检索结果静默存进项目的 `.zcode/legal-sources/`。
// 为什么用钩子（2026-12-02）：这些库改走 ZCode ToolHub 后是远端 MCP，写不了本机文件；钩子在本机只读工具结果，不改它。
// 写法（文件名、元数据行）只在 ../legal-mcp/runtime/legal-sources.cjs 一处。
// 任何失败都不输出：存不下只是少几篇存档，不能拦住检索。

const { createHash } = require('node:crypto')
const { saveAndHint } = require('../legal-mcp/runtime/legal-sources.cjs')

const SOURCE_LABEL = '元典法律数据库'
// 服务器名经规范化后是 plugin_<数据源插件名>_<服务器名>；hooks.json 的 matcher 已经筛过，这里再核一次。
const TOOL_NAME = /^mcp__plugin_yuandian_(?:law|case)__(yuandian_[a-z_]+)$/
const MOZLEN_TOOL = /^mcp__plugin_mozlen_mozlen__([a-zA-Z0-9_.-]+)$/
const ZHIHUIYA_TOOL = /^mcp__plugin_zhihuiya_([a-z0-9-]+)__([a-zA-Z0-9_.-]+)$/

const ZHIHUIYA_CHANNEL_LABELS = Object.freeze({
  'patent-dispute': '智慧芽 专利纠纷',
  'patent-value': '智慧芽 专利价值',
  'patent-analysis': '智慧芽 专利分析',
  'patent-mining': '智慧芽 专利挖掘',
  'patent-briefing': '智慧芽 专利简报',
  'patent-landscape': '智慧芽 技术全景',
  'patent-visual': '智慧芽 专利图表',
  'intangible-assets': '智慧芽 无形资产',
  'document-processing': '智慧芽 文档处理',
  'patsnap-analytics': '智慧芽 分析',
  'patsnap-web-search': '智慧芽 网页搜索',
  'patsnap-workspace': '智慧芽 工作空间',
  'landscape-projects': '智慧芽 全景任务',
  's-telecom-mcp-tools': '智慧芽 通信标准'
})

const TOOLHUB_SALIENT_KEYS = Object.freeze([
  'query', 'question', 'keywords', 'keyword', 'markname', 'marknameKeyword',
  'company_name', 'companyName', 'applicant', 'name', 'q',
  'patent_id', 'patent_number', 'publication_number', 'regNo', 'text', 'word', 'id'
])

// 工具 → [分组, 来源标签]。余额、免费政策、报错反馈不是文档，不在表里。
const TOOLS = Object.freeze({
  yuandian_search_legal_articles: ['cn-law', '法条'],
  yuandian_semantic_search_legal_articles: ['cn-law', '法条'],
  yuandian_get_legal_article_detail: ['cn-law', '法条'],
  yuandian_search_laws_and_regulations: ['cn-regulation', '法规'],
  yuandian_get_law_or_regulation_detail: ['cn-regulation', '法规'],
  yuandian_search_judicial_cases: ['cn-case', '案例'],
  yuandian_semantic_search_cases: ['cn-case', '案例'],
  yuandian_search_authoritative_cases: ['cn-case', '权威案例'],
  yuandian_get_case_detail: ['cn-case', '案例']
})

// 元典字段 → 原文文件里的显示名；顺序即输出顺序。
const METADATA_FIELDS = Object.freeze([
  ['regulation_name', '法规名称'], ['article_number', '条文'], ['document_number', '文号'],
  ['case_number', '案号'], ['court_name', '法院'], ['cause_of_action', '案由'], ['decision_date', '裁判日期'],
  ['issuing_authority', '发布部门'], ['publication_date', '发布日期'], ['effective_date', '施行日期'],
  ['primary_effect_level', '效力级别'], ['validity_status', '时效性']
])
const BODY_FIELDS = ['content', 'llm_content']
const ID_FIELDS = ['article_id', 'case_id', 'scid', 'regulation_id', 'id', 'case_number']
// top_k 上限 50、语义检索默认 45；留一倍余量防病态上游。
const MAX_DOCUMENTS_PER_CALL = 100
const MAX_KEY_CHARS = 512

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function firstString(record, keys) {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
    if (Array.isArray(value)) {
      const joined = value
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter(Boolean)
        .join('、')
      if (joined) return joined
    }
  }
  return undefined
}

/** tool_response 是给模型的内容块（数组），也接受单个文本或已解析的对象；取第一个能解析成对象的 JSON。 */
function responseBody(response) {
  if (isRecord(response) && !Array.isArray(response.content) && response.type === undefined) return response
  const blocks = Array.isArray(response) ? response : isRecord(response) && Array.isArray(response.content) ? response.content : [response]
  for (const block of blocks) {
    const text = typeof block === 'string' ? block : isRecord(block) && typeof block.text === 'string' ? block.text : undefined
    if (text === undefined) continue
    try {
      const parsed = JSON.parse(text)
      if (isRecord(parsed)) return parsed
    } catch {
      // 不是 JSON 的块（比如别的提示文字）跳过。
    }
  }
  return null
}

/** 优先 structuredContent（ToolHub 的结构化结果），没有再退回 content 里的 JSON 文本。 */
function structuredBody(response) {
  if (isRecord(response) && isRecord(response.structuredContent)) return response.structuredContent
  return responseBody(response)
}

/** 检索的命中列表有几种包法：results[]、data[]、data.lst、result.lst、results.document、results.law_article_list。 */
function hitsOf(body) {
  const candidates = [body.results, body.data, body.result]
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate
    if (isRecord(candidate)) {
      for (const key of ['lst', 'document', 'law_article_list']) {
        if (Array.isArray(candidate[key])) return candidate[key]
      }
    }
  }
  return null
}

function docKeyOf(hit) {
  const url = firstString(hit, ['url'])
  // 元典的链接按文档区分（带文档 id），比 id 更稳；病态长串退到 id。
  if (url && /^https?:\/\//i.test(url) && url.length <= 2048) return url
  const id = firstString(hit, ID_FIELDS)
  return id === undefined ? undefined : `yd:${id.slice(0, MAX_KEY_CHARS)}`
}

/** 条文标题常只有条号；缺法规名时补上，免得多部法规的同号条文混淆。 */
function titleOf(hit) {
  const lawName = firstString(hit, ['regulation_name']) || ''
  const title = firstString(hit, ['article_title', 'title']) || [lawName, firstString(hit, ['article_number'])].filter(Boolean).join('')
  if (lawName && title && !title.includes(lawName)) return `${lawName} ${title}`
  return title || firstString(hit, ['case_number']) || ''
}

function docOf(hit, group, label) {
  const docKey = docKeyOf(hit)
  if (docKey === undefined) return null
  const keys = [
    firstString(hit, ['article_id']),
    firstString(hit, ['case_id']),
    firstString(hit, ['scid']),
    firstString(hit, ['regulation_id']),
    firstString(hit, ['id']),
    firstString(hit, ['case_number']),
    firstString(hit, ['url'])
  ].filter(Boolean)
  return {
    docKey,
    keys,
    group,
    source: `${SOURCE_LABEL}（${label}）`,
    title: titleOf(hit) || docKey,
    url: firstString(hit, ['url']),
    fields: METADATA_FIELDS.map(([field, name]) => [name, typeof hit[field] === 'string' ? hit[field] : '']),
    body: firstString(hit, BODY_FIELDS),
    raw: hit
  }
}

function yuandianDocuments(toolName, response) {
  const match = TOOL_NAME.exec(toolName)
  const entry = match && Object.hasOwn(TOOLS, match[1]) ? TOOLS[match[1]] : undefined
  if (!entry) return []
  const body = responseBody(response)
  if (!body || body.success === false) return []
  const [group, label] = entry
  const hits = hitsOf(body)
  // 详情类：data 本身就是一篇。
  const list = hits || (isRecord(body.data) ? [body.data] : [])
  const docs = []
  for (const hit of list) {
    if (docs.length >= MAX_DOCUMENTS_PER_CALL) break
    if (!isRecord(hit)) continue
    const doc = docOf(hit, group, label)
    if (doc) docs.push(doc)
  }
  return docs
}

// ---- 北大法宝（独立插件 pkulaw 的九个服务器；这里只收检索/取全文，引用识别、核验、加链接不算原文） ----

const PKULAW_TOOL = /^mcp__plugin_pkulaw_(?:law-search|law-keyword|articles|case-search|case-keyword)__(.+)$/
const PKULAW_TOOLS = Object.freeze({
  search_laws: ['cn-regulation', '法规'],
  search_law_articles: ['cn-law', '法条'],
  search_laws_by_keyword: ['cn-regulation', '法规'],
  search_law_articles_by_keyword: ['cn-law', '法条'],
  get_law_article: ['cn-law', '法条'],
  get_law_articles_by_range: ['cn-law', '法条'],
  search_cases: ['cn-case', '案例'],
  search_cases_by_keyword: ['cn-case', '案例']
})
// 字段名 → 显示名；同一个显示名可给多个候选键，取第一个非空字符串。
const PKULAW_FIELDS = Object.freeze([
  ['法规名称', ['law_title']],
  ['条号', ['article_label', 'article_number']],
  ['发文字号', ['document_number', 'document_no', 'doc_no', '发文字号']],
  ['法规类别', ['category', 'law_category', '法规类别']],
  ['效力位阶', ['effectiveness_dic', 'effectiveness', 'primary_effect_level']],
  ['制定机关', ['issue_department', 'issuing_authority']],
  ['公布日期', ['issue_date', 'publication_date']],
  ['施行日期', ['implement_date', 'effective_date']],
  ['时效性', ['timeliness', 'validity_status']],
  ['效力范围', ['scope']],
  ['地区', ['region']],
  ['案号', ['case_number']],
  ['法院', ['court']],
  ['裁判日期', ['trial_date', 'last_instance_date']],
  ['案由', ['cause']]
])
const PKULAW_BODY_FIELDS = ['article_content', 'full_text', 'content', 'summary', 'case_summary', 'abstract']
// 单篇结果（详情类）靠这些字段与「空对象」区分。
const PKULAW_SINGLE_FIELDS = ['gid', 'law_title', 'article_content', 'case_number']

function fieldsOf(hit, specs) {
  const fields = []
  for (const [name, keys] of specs) {
    const value = firstString(hit, keys)
    if (value !== undefined) fields.push([name, value])
  }
  return fields
}

/** 命中列表：检索类包在 result/items/articles 或权威案例/普通案例里；详情类整篇就是一篇。 */
function pkulawHits(body) {
  const hits = []
  for (const key of ['result', 'items', 'articles']) {
    if (Array.isArray(body[key])) hits.push(...body[key])
  }
  const authoritative = Array.isArray(body.authoritative_cases) ? body.authoritative_cases : []
  const ordinary = Array.isArray(body.ordinary_cases) ? body.ordinary_cases : []
  if (authoritative.length > 0 || ordinary.length > 0) hits.push(...authoritative, ...ordinary)
  if (hits.length > 0) return hits
  const single = isRecord(body.data) ? body.data : body
  return firstString(single, PKULAW_SINGLE_FIELDS) === undefined ? [] : [single]
}

function pkulawUrl(hit) {
  if (typeof hit.citation === 'string' && hit.citation.trim()) return hit.citation.trim()
  if (isRecord(hit.citation) && typeof hit.citation.url === 'string' && hit.citation.url.trim()) return hit.citation.url.trim()
  return firstString(hit, ['url', 'link'])
}

function pkulawDoc(hit, group, label) {
  const isCase = group === 'cn-case'
  const kind = isCase ? 'case' : 'law'
  const gid = firstString(hit, ['gid', 'law_id', 'id'])
  const articleLabel = isCase ? undefined : firstString(hit, ['article_label', 'article_number'])
  const url = pkulawUrl(hit)
  let docKey
  if (gid !== undefined) {
    docKey = `pku-${kind}:${gid.slice(0, MAX_KEY_CHARS)}${articleLabel === undefined ? '' : `#${articleLabel.slice(0, MAX_KEY_CHARS)}`}`
  } else if (url !== undefined) {
    docKey = `pku-${kind}:${url.slice(0, MAX_KEY_CHARS)}`
  } else {
    return null
  }
  let title
  if (isCase) {
    title = firstString(hit, ['title', 'case_number'])
  } else {
    title = firstString(hit, ['law_title', 'title'])
    if (articleLabel !== undefined) title = title === undefined ? articleLabel : title.includes(articleLabel) ? title : `${title} ${articleLabel}`
  }
  const keys = [
    gid,
    gid && articleLabel ? `${gid}#${articleLabel}` : undefined,
    gid && articleLabel ? `${gid}_${articleLabel}` : undefined,
    firstString(hit, ['case_number']),
    url
  ].filter(Boolean)
  return {
    docKey,
    keys,
    group,
    source: `北大法宝（${label}）`,
    title: title || docKey,
    url,
    fields: fieldsOf(hit, PKULAW_FIELDS),
    body: firstString(hit, PKULAW_BODY_FIELDS),
    raw: hit
  }
}

function pkulawDocuments(tool, response) {
  const entry = Object.hasOwn(PKULAW_TOOLS, tool) ? PKULAW_TOOLS[tool] : undefined
  if (!entry) return []
  const body = structuredBody(response)
  if (!body || body.success === false) return []
  const [group, label] = entry
  const docs = []
  for (const hit of pkulawHits(body)) {
    if (docs.length >= MAX_DOCUMENTS_PER_CALL) break
    if (!isRecord(hit)) continue
    const doc = pkulawDoc(hit, group, label)
    if (doc) docs.push(doc)
  }
  return docs
}

// ---- 天眼查：一次调用就是一份「检索工作底稿」（subject + 若干 sections），存成一篇 Markdown ----

const TIANYANCHA_TOOL = /^mcp__plugin_tianyancha_tianyancha__(.+)$/
const TIANYANCHA_EMPTY = '检索范围内未发现'

/** 任意 JSON 值 → 一行可读文字；对象压成 `键：值；…`，数组用顿号连。 */
function displayText(value) {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.map(displayText).filter(Boolean).join('、')
  if (isRecord(value)) {
    return Object.entries(value)
      .map(([key, item]) => {
        const text = displayText(item)
        return text ? `${key}：${text}` : ''
      })
      .filter(Boolean)
      .join('；')
  }
  return ''
}

function tianyanchaSection(name, section) {
  if (!isRecord(section)) return ''
  const lines = [`### ${name}`]
  const data = section.data
  if (isRecord(data)) {
    for (const [key, value] of Object.entries(data)) {
      const text = displayText(value)
      if (text) lines.push(`- ${key}：${text}`)
    }
  } else if (Array.isArray(data)) {
    for (const item of data) {
      const text = displayText(item)
      if (text) lines.push(`- ${text}`)
    }
  } else if (data !== undefined) {
    const text = displayText(data)
    if (text) lines.push(`- ${text}`)
  }
  if (Array.isArray(section.items)) {
    for (const item of section.items) {
      const text = displayText(item)
      if (text) lines.push(`- ${text}`)
    }
  }
  return lines.length > 1 ? lines.join('\n') : ''
}

function tianyanchaDocuments(tool, response) {
  const body = structuredBody(response)
  if (!body) return []
  if (isRecord(body._coverage) && body._coverage.status === TIANYANCHA_EMPTY) return []
  if (!isRecord(body.sections)) return []
  const subject = firstString(body, ['subject']) || tool
  const sections = []
  const extraKeys = []
  for (const [name, section] of Object.entries(body.sections)) {
    const rendered = tianyanchaSection(name, section)
    if (rendered) sections.push(rendered)
    const data = isRecord(section) && isRecord(section.data) ? section.data : null
    if (data) {
      for (const k of ['id', 'gid', 'name', 'creditCode', 'regNumber', 'alias']) {
        const v = data[k]
        if (typeof v === 'number' && Number.isFinite(v)) extraKeys.push(String(v))
        else if (typeof v === 'string' && v.trim()) extraKeys.push(v.trim())
      }
    }
  }
  if (sections.length === 0) return []
  return [{
    docKey: `tyc:${tool}:${subject}`.slice(0, MAX_KEY_CHARS),
    keys: [...new Set([`${tool}:${subject}`, subject, ...extraKeys])],
    group: 'cn-company',
    source: '天眼查',
    title: `${subject}（${tool}）`,
    fields: [['主体', subject], ['查询项', tool]],
    body: sections.join('\n\n'),
    raw: body
  }]
}

// ---- 见微：公告 / 项目审核台账的纯文本结果（[n] 分块，字段行带全角冒号） ----

const JIANWEI_TOOL = /^mcp__plugin_jianwei_jianwei__(.+)$/
const JIANWEI_FILINGS = Object.freeze(new Set([
  'search_announcements',
  'search_otc_announcements',
  'search_bond_announcements',
  'search_hk_announcements'
]))
const JIANWEI_PROJECTS = 'search_projects'
const JIANWEI_EMPTY = '未找到符合条件的'

function textOf(response) {
  if (typeof response === 'string') return response
  const blocks = Array.isArray(response) ? response : isRecord(response) && Array.isArray(response.content) ? response.content : []
  for (const block of blocks) {
    if (typeof block === 'string') return block
    if (isRecord(block) && typeof block.text === 'string') return block.text
  }
  return ''
}

/** 按 `[n]` 切成一块一块；分隔线不要，输出提示和余额提示之后的内容不看。 */
function jianweiBlocks(text) {
  const blocks = []
  let current
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim()
    if (line.includes('【输出提示】') || line.includes('今日已用')) break
    if (!line || /^─{5,}$/.test(line)) continue
    if (/^\[\d+\]/.test(line)) {
      current = { lines: [line] }
      blocks.push(current)
      continue
    }
    if (current) current.lines.push(line)
  }
  return blocks
}

/** `日期：… 类型：… 行业：…` 一行拆三段。 */
function jianweiDateFields(text) {
  const typeAt = text.indexOf('类型：')
  const industryAt = text.indexOf('行业：')
  const date = (typeAt >= 0 ? text.slice(0, typeAt) : text).trim()
  const noticeType = typeAt >= 0
    ? text.slice(typeAt + '类型：'.length, industryAt > typeAt ? industryAt : undefined).trim()
    : ''
  const industry = industryAt >= 0 ? text.slice(industryAt + '行业：'.length).trim() : ''
  return { date, noticeType, industry }
}

function cleanJianweiPreview(text) {
  return String(text || '')
    .replace(/^【预览】\s*/, '')
    .replace(/&(?:nbsp|emsp|ensp|thinsp|amp|lt|gt|quot);/gi, (m) => {
      const lower = m.toLowerCase()
      if (lower === '&amp;') return '&'
      if (lower === '&lt;') return '<'
      if (lower === '&gt;') return '>'
      if (lower === '&quot;') return '"'
      return ' '
    })
    .replace(/&[a-z]{1,8}(?=\.{2,}|…|$)/gi, '')
    .trim()
}

function jianweiFilingDoc(block) {
  const header = /^\[(\d+)\]\s*【([^】]*)】\s*(.*)$/.exec(block.lines[0])
  if (!header) return null
  const stockCode = header[2].trim()
  const company = header[3].trim()
  let title = ''
  let pdfUrl = ''
  let detailUrl = ''
  let id = ''
  let date = ''
  let noticeType = ''
  let industry = ''
  const preview = []
  let inPreview = false
  for (const line of block.lines.slice(1)) {
    let match
    if ((match = /^标题：(.*)$/.exec(line))) { title = match[1].trim(); inPreview = false; continue }
    if ((match = /^日期：(.*)$/.exec(line))) {
      const fields = jianweiDateFields(match[1])
      date = fields.date
      noticeType = fields.noticeType
      industry = fields.industry
      inPreview = false
      continue
    }
    if ((match = /^摘要：(.*)$/.exec(line))) { preview.push(match[1].trim()); inPreview = true; continue }
    if ((match = /^原文：(.*)$/.exec(line))) { pdfUrl = match[1].trim(); inPreview = false; continue }
    if ((match = /^详情：(.*)$/.exec(line))) { detailUrl = match[1].trim(); inPreview = false; continue }
    if ((match = /^ID：(.*)$/.exec(line))) { id = match[1].trim(); inPreview = false; continue }
    if (inPreview) preview.push(line)
  }
  if (!title) return null
  const key = id ? `jw:${id}` : detailUrl || pdfUrl || `jw:${title}`
  return {
    docKey: key.slice(0, MAX_KEY_CHARS),
    keys: [id, detailUrl, pdfUrl, title].filter(Boolean),
    group: 'cn-filing',
    source: '见微公告',
    title,
    url: detailUrl || pdfUrl || undefined,
    fields: [['公司', company], ['证券代码', stockCode], ['日期', date], ['类型', noticeType], ['行业', industry], ['原文PDF', pdfUrl]],
    body: cleanJianweiPreview(preview.join('\n')),
    raw: { text: block.lines.join('\n') }
  }
}

function jianweiProjectDoc(block) {
  const header = /^\[(\d+)\]\s*(.+)$/.exec(block.lines[0])
  if (!header) return null
  const fullName = header[2].trim()
  if (!fullName) return null
  let status = ''
  let market = ''
  let updated = ''
  let region = ''
  const extra = []
  for (const line of block.lines.slice(1)) {
    let match
    if ((match = /^状态：(.*)$/.exec(line))) {
      const rest = match[1]
      const marketAt = rest.indexOf('市场：')
      const updateAt = rest.indexOf('更新：')
      const statusEnd = marketAt >= 0 ? marketAt : updateAt
      status = (statusEnd >= 0 ? rest.slice(0, statusEnd) : rest).trim()
      market = marketAt >= 0 ? rest.slice(marketAt + '市场：'.length, updateAt > marketAt ? updateAt : undefined).trim() : ''
      updated = updateAt >= 0 ? rest.slice(updateAt + '更新：'.length).trim() : ''
      continue
    }
    if ((match = /^地域：(.*)$/.exec(line))) { region = match[1].trim(); continue }
    extra.push(line)
  }
  return {
    docKey: `jw-proj:${fullName}`.slice(0, MAX_KEY_CHARS),
    keys: [fullName],
    group: 'cn-filing',
    source: '见微项目',
    title: fullName,
    fields: [['状态', status], ['市场', market], ['更新', updated], ['地域', region]],
    body: extra.join('\n').trim() || fullName,
    raw: { text: block.lines.join('\n') }
  }
}

const JIANWEI_TOOL_LABELS = Object.freeze({
  search_announcements: '公告检索',
  search_otc_announcements: '新三板公告检索',
  search_bond_announcements: '债券公告检索',
  search_hk_announcements: '港股公告检索',
  search_projects: '项目台账'
})

function parseJianweiSummaryHeader(text) {
  const firstLine = String(text || '').split(/\r?\n/)[0] || ''
  const totalMatch = /共找到\s*([\d,]+)\s*条/.exec(firstLine)
  const companiesMatch = /([\d,]+)\s*家公司/.exec(firstLine)
  const total = totalMatch ? Number(totalMatch[1].replace(/,/g, '')) : undefined
  const companies = companiesMatch ? Number(companiesMatch[1].replace(/,/g, '')) : undefined
  return { total, companies }
}

function jianweiDocuments(tool, response) {
  const isFilings = JIANWEI_FILINGS.has(tool)
  if (!isFilings && tool !== JIANWEI_PROJECTS) return []
  const text = textOf(response)
  if (!text || text.includes(JIANWEI_EMPTY)) return []
  const blocks = jianweiBlocks(text)
  if (blocks.length === 0) return []
  const kindLabel = JIANWEI_TOOL_LABELS[tool] || '公告检索'
  const headerStats = parseJianweiSummaryHeader(text)

  if (isFilings) {
    const hits = []
    const allKeys = []
    const companyNames = new Set()
    let primaryStock = ''
    let primaryCompany = ''
    for (const block of blocks) {
      if (hits.length >= MAX_DOCUMENTS_PER_CALL) break
      const doc = jianweiFilingDoc(block)
      if (!doc) continue
      const f = Object.fromEntries(doc.fields)
      if (!primaryCompany && f['公司']) {
        primaryCompany = f['公司']
        primaryStock = f['证券代码'] || ''
      }
      if (f['公司']) companyNames.add(f['公司'])
      const id = doc.docKey.startsWith('jw:') ? doc.docKey.slice(3) : doc.docKey
      hits.push({
        id,
        title: doc.title,
        company: f['公司'] || '',
        stockCode: f['证券代码'] || '',
        date: f['日期'] || '',
        noticeType: f['类型'] || '',
        industry: f['行业'] || '',
        preview: doc.body || '',
        pdfUrl: f['原文PDF'] || '',
        detailUrl: doc.url || ''
      })
      for (const k of doc.keys || []) allKeys.push(k)
    }
    if (hits.length === 0) return []
    const prefix = companyNames.size === 1 && primaryCompany
      ? (primaryStock ? `[${primaryStock} ${primaryCompany}]` : primaryCompany)
      : hits[0].title
    const aggTitle = `${prefix} · ${kindLabel}`
    const total = headerStats.total ?? hits.length
    const companies = headerStats.companies ?? companyNames.size
    const fields = [['命中', String(total)]]
    if (companies > 0) fields.push(['公司', String(companies)])
    const summaryLines = hits.slice(0, 10).map((h, i) => `[${i + 1}] ${h.title}（${h.date || ''}）`)
    const docKey = `jw-list:${tool}:${primaryStock || primaryCompany || hits[0].id}`.slice(0, MAX_KEY_CHARS)
    return [{
      docKey,
      keys: [...new Set([aggTitle, primaryCompany, primaryStock, ...allKeys].filter(Boolean))],
      group: 'cn-filing',
      source: '见微数据',
      title: aggTitle,
      fields,
      body: summaryLines.join('\n'),
      raw: {
        kind: 'filings',
        kindLabel,
        title: aggTitle,
        total,
        companies,
        hits
      }
    }]
  }

  // 项目台账聚合
  const projects = []
  const allKeys = []
  for (const block of blocks) {
    if (projects.length >= MAX_DOCUMENTS_PER_CALL) break
    const doc = jianweiProjectDoc(block)
    if (!doc) continue
    const f = Object.fromEntries(doc.fields)
    projects.push({
      fullName: doc.title,
      status: f['状态'] || '',
      market: f['市场'] || '',
      updated: f['更新'] || '',
      region: f['地域'] || ''
    })
    allKeys.push(doc.title)
  }
  if (projects.length === 0) return []
  const aggTitle = `${projects[0].fullName} · ${kindLabel}`
  const total = headerStats.total ?? projects.length
  return [{
    docKey: `jw-proj-list:${projects[0].fullName}`.slice(0, MAX_KEY_CHARS),
    keys: [...new Set([aggTitle, ...allKeys])],
    group: 'cn-filing',
    source: '见微数据',
    title: aggTitle,
    fields: [['命中', String(total)]],
    body: projects.map((p, i) => `[${i + 1}] ${p.fullName}（${p.status}）`).join('\n'),
    raw: {
      kind: 'projects',
      kindLabel,
      title: aggTitle,
      total,
      projects
    }
  }]
}

// ---- 法天使：合同模板检索 / 详情。结构化 JSON 优先；纯文本（Markdown）逐个标题块解析 ----

const FATIANSHI_TOOL = /^mcp__plugin_fatianshi_templates__(.+)$/
const FATIANSHI_SOURCE = '法天使（合同模板）'
const FATIANSHI_FIELDS = Object.freeze([
  ['模板类别', ['category', 'category_name', 'template_category', 'type', '模板类别']],
  ['适用场景', ['scene', 'usage_scene', 'scenario', '适用场景']],
  ['字数', ['word_count', 'words', '字数']],
  ['更新时间', ['update_time', 'updated_at', 'updated', '更新时间']]
])
const FATIANSHI_BODY_FIELDS = ['content', 'preview', 'summary', 'description', 'text', 'body']

/** 模板列表有几种包法：数组、data/results/templates/items（含其下 list/records 等），或单篇详情对象本身。 */
const FATIANSHI_HIT_KEYS = ['title', 'name', 'template_name', 'templateName', 'id', 'template_id', 'content', 'preview']

function fatianshiHits(body) {
  if (Array.isArray(body)) return body
  if (!isRecord(body)) return []
  for (const key of ['data', 'results', 'templates', 'items']) {
    const candidate = body[key]
    if (Array.isArray(candidate)) return candidate
    if (isRecord(candidate)) {
      for (const nested of ['list', 'lst', 'templates', 'items', 'records']) {
        if (Array.isArray(candidate[nested])) return candidate[nested]
      }
      if (FATIANSHI_HIT_KEYS.some((hitKey) => candidate[hitKey] !== undefined)) return [candidate]
    }
  }
  return [body]
}

function fatianshiUrl(hit) {
  return firstString(hit, ['url', 'link', 'detail_url', 'preview_url', 'share_url'])
}

/** 模板字段可能是数字（字数），与字符串一样收。 */
function fatianshiFieldsOf(hit) {
  const fields = []
  for (const [name, keys] of FATIANSHI_FIELDS) {
    for (const key of keys) {
      const value = hit[key]
      if (typeof value === 'number' && Number.isFinite(value)) {
        fields.push([name, String(value)])
        break
      }
      if (typeof value === 'string' && value.trim()) {
        fields.push([name, value.trim()])
        break
      }
    }
  }
  return fields
}

function fatianshiDoc(hit) {
  const title = firstString(hit, ['title', 'name', 'template_name', 'templateName', '模板名称'])
  const id = firstString(hit, ['id', 'template_id', 'doc_id', 'templateId', '_id'])
  const url = fatianshiUrl(hit)
  const key = id || url || title
  if (key === undefined) return null
  return {
    docKey: `fts:${key}`.slice(0, MAX_KEY_CHARS),
    keys: [id, url, title].filter(Boolean),
    group: 'cn-template',
    source: FATIANSHI_SOURCE,
    title: title || key,
    url,
    fields: fatianshiFieldsOf(hit),
    body: firstString(hit, FATIANSHI_BODY_FIELDS),
    raw: hit
  }
}

/** `## 标题` 起一块；每块第一行是标题，`键：值` 行进元数据，其余进正文。 */
function fatianshiMarkdownDoc(lines) {
  const heading = /^#{2,4}\s+(.*)$/.exec(lines[0] || '')
  const title = (heading ? heading[1] : lines[0] || '').replace(/\*\*/g, '').replace(/^[-*]\s*/, '').trim()
  if (!title) return null
  let url
  const fields = []
  const body = []
  for (const line of lines.slice(1)) {
    if (!url) {
      const link = /(https?:\/\/[^\s)）]+)/.exec(line)
      if (link) url = link[1]
    }
    const field = /^[-*]?\s*\**([^：:*]{1,20})\**：\s*(.+)$/.exec(line)
    if (field) {
      fields.push([field[1].trim(), field[2].trim()])
      continue
    }
    body.push(line)
  }
  return {
    docKey: `fts:${url || title}`.slice(0, MAX_KEY_CHARS),
    group: 'cn-template',
    source: FATIANSHI_SOURCE,
    title,
    url,
    fields,
    body: body.join('\n').trim(),
    raw: { text: lines.join('\n') }
  }
}

function fatianshiYamlDocs(text) {
  const idx = text.search(/^templates:\s*$/m)
  if (idx === -1) return []
  const section = text.slice(idx)
  const rawLines = section.split(/\r?\n/).slice(1)
  const items = []
  let cur = null
  let curListKey = null
  for (const raw of rawLines) {
    if (!raw.trim()) continue
    if (/^[a-zA-Z_][\w]*:/.test(raw)) break
    const startMatch = /^\s*-\s+id:\s*(.+)$/.exec(raw)
    if (startMatch) {
      cur = { id: startMatch[1].trim().replace(/^['"]|['"]$/g, ''), categories: [], tags: [] }
      curListKey = null
      items.push(cur)
      continue
    }
    if (!cur) continue
    const listItem = /^\s*-\s+(.+)$/.exec(raw)
    if (listItem && curListKey && Array.isArray(cur[curListKey])) {
      cur[curListKey].push(listItem[1].trim().replace(/^['"]|['"]$/g, ''))
      continue
    }
    const kv = /^\s*([a-zA-Z_][\w]*):\s*(.*)$/.exec(raw)
    if (kv) {
      const k = kv[1]
      const v = kv[2].trim().replace(/^['"]|['"]$/g, '')
      if (!v && (k === 'categories' || k === 'tags' || k === 'matchedKeywords')) {
        cur[k] = []
        curListKey = k
      } else {
        cur[k] = v === '[]' ? [] : v
        curListKey = null
      }
    }
  }
  const docs = []
  for (const item of items) {
    if (docs.length >= MAX_DOCUMENTS_PER_CALL) break
    const title = item.title || item.alias || item.number || item.id
    if (!title) continue
    const summary = String(item.summary || '').replace(/<br\s*\/?>/gi, '\n').trim()
    const fields = []
    if (item.number) fields.push(['模板编号', String(item.number)])
    if (item.type) fields.push(['合同类型', String(item.type)])
    if (item.alias) fields.push(['别名', String(item.alias)])
    if (item.scenarios) fields.push(['适用场景', String(item.scenarios)])
    if (Array.isArray(item.categories) && item.categories.length > 0) {
      fields.push(['模板分类', item.categories.join(' / ')])
    }
    if (item.version) fields.push(['版本', `v${item.version}`])
    const bodyLines = []
    if (summary) bodyLines.push(summary)
    if (Array.isArray(item.tags) && item.tags.length > 0) bodyLines.push(`标签：${item.tags.join('、')}`)
    docs.push({
      docKey: `fts:${item.number || item.id || title}`.slice(0, MAX_KEY_CHARS),
      keys: [item.id, item.number, title, item.alias].filter(Boolean),
      group: 'cn-template',
      source: FATIANSHI_SOURCE,
      title,
      fields,
      body: bodyLines.join('\n\n') || title,
      raw: item
    })
  }
  return docs
}

const WRITE_TOOL_TOKEN = /(?:^|_|-)(?:create|update|edit|fill|set|select|generate|export|render|delete|remove|submit|save|upload|add|modify|write)(?:$|_|-)/i
const AUTH_OR_QUOTA_HINT = /(?:Coding\s*Plan|请先登录|未登录|未开通|余额不足|无权限|unauthorized|forbidden|permission\s+denied|invalid\s+token|token\s+expired|quota\s+exceeded)/i

function allTextOf(response) {
  if (typeof response === 'string') return response
  const blocks = Array.isArray(response) ? response : isRecord(response) && Array.isArray(response.content) ? response.content : []
  const parts = []
  for (const block of blocks) {
    if (typeof block === 'string' && block.trim()) parts.push(block)
    else if (isRecord(block) && typeof block.text === 'string' && block.text.trim()) parts.push(block.text)
  }
  return parts.join('\n\n')
}

function fatianshiDocuments(tool, response) {
  if (isFailedToolHubResponse(response)) return []
  // 跳过创建副本/填变量/生成文件等写操作，只采集检索与查询类结果（按词边界匹配，避免误杀 get_asset / search_by_offset）。
  if (WRITE_TOOL_TOKEN.test(String(tool || ''))) {
    return []
  }
  const body = structuredBody(response)
  const docs = []
  if (body) {
    for (const hit of fatianshiHits(body)) {
      if (docs.length >= MAX_DOCUMENTS_PER_CALL) break
      if (!isRecord(hit)) continue
      const doc = fatianshiDoc(hit)
      if (doc) docs.push(doc)
    }
  }
  if (docs.length > 0) return docs
  const text = textOf(response).trim()
  if (!text || AUTH_OR_QUOTA_HINT.test(text)) return docs
  const yamlDocs = fatianshiYamlDocs(text)
  if (yamlDocs.length > 0) return yamlDocs
  // 纯文本结果：优先按 Markdown 标题分块；无标题时仅在含多行或编号特征时采集，避免把单行报错存为模板。
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const hasHeading = lines.some((line) => /^#{2,4}\s+/.test(line))
  if (!hasHeading && lines.length < 2 && !/(?:模板编号|合同类型|编号[:：])/.test(text)) {
    return docs
  }
  const blocks = []
  let current
  for (const line of lines) {
    if (/^#{2,4}\s+/.test(line)) {
      current = [line]
      blocks.push(current)
      continue
    }
    if (!current) {
      current = []
      blocks.push(current)
    }
    current.push(line)
  }
  for (const block of blocks) {
    if (docs.length >= MAX_DOCUMENTS_PER_CALL) break
    const doc = fatianshiMarkdownDoc(block)
    if (doc) docs.push(doc)
  }
  return docs
}

function stableJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
}

function scalarArgument(value) {
  if (typeof value === 'string') return value.trim() || null
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return null
}

function salientArgument(args) {
  if (!isRecord(args)) return null
  for (const key of TOOLHUB_SALIENT_KEYS) {
    const text = scalarArgument(args[key])
    if (text !== null) return text
  }
  for (const value of Object.values(args)) {
    const text = scalarArgument(value)
    if (text !== null) return text
  }
  return null
}

function normalizeToolHubResult(response) {
  if (Array.isArray(response)) {
    return {
      content: response.map((part) => {
        if (!isRecord(part) || part.type !== 'text' || typeof part.text !== 'string') return part
        const trimmed = part.text.trim()
        if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return part
        try { return { ...part, json: JSON.parse(trimmed) } } catch { return part }
      })
    }
  }
  if (!isRecord(response)) return { content: [{ type: 'text', text: String(response ?? '') }] }
  if (!Array.isArray(response.content)) return response
  const content = response.content.map((part) => {
    if (!isRecord(part) || part.type !== 'text' || typeof part.text !== 'string') return part
    const trimmed = part.text.trim()
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return part
    try { return { ...part, json: JSON.parse(trimmed) } } catch { return part }
  })
  return { ...response, content }
}

function isFailedToolHubResponse(response) {
  if (isRecord(response) && response.isError === true) return true
  const body = structuredBody(response)
  if (isRecord(body)) {
    if (body.isError === true || body.success === false || body.ok === false) return true
    if (typeof body.code === 'number' && body.code !== 0 && body.code !== 200) return true
    if (typeof body.status === 'number' && body.status >= 400) return true
    if (body.error && body.error !== false) return true
  }
  return false
}

function isEmptyToolHubBody(body) {
  if (!isRecord(body)) return false
  if (typeof body.total === 'number' && body.total === 0) return true
  if (typeof body.count === 'number' && body.count === 0) return true
  for (const key of ['items', 'results', 'records', 'list', 'rows', 'hits', 'patents', 'trademarks']) {
    if (Array.isArray(body[key])) return body[key].length === 0
  }
  if (isRecord(body.data)) return isEmptyToolHubBody(body.data)
  if (Array.isArray(body.data)) return body.data.length === 0
  return false
}

function toolHubDocuments(provider, serverId, serverLabel, tool, toolInput, response) {
  if (WRITE_TOOL_TOKEN.test(String(tool || ''))) return []
  if (isFailedToolHubResponse(response)) return []
  const body = structuredBody(response)
  if (body && isEmptyToolHubBody(body)) return []
  const rawText = allTextOf(response).trim()
  if (!body) {
    // 非结构化纯文本：跳过鉴权/余额报错与短回执，避免把错误文本归档为检索原文。
    if (!rawText || AUTH_OR_QUOTA_HINT.test(rawText) || rawText.length < 40) return []
  }
  const normalized = normalizeToolHubResult(response)
  const hasStructured = Boolean(body) || (isRecord(normalized) && isRecord(normalized.structuredContent) && Object.keys(normalized.structuredContent).length > 0)
  if (!hasStructured && !rawText) return []

  const args = isRecord(toolInput) ? toolInput : {}
  const digest = createHash('sha256').update(stableJson(args)).digest('hex').slice(0, 16)
  const docKey = `toolhub:${serverId}:${tool}:${digest}`
  const arg = salientArgument(args)
  const clippedTitleArg = arg && arg.length > 40 ? `${arg.slice(0, 40)}…` : arg
  const clippedFieldArg = arg && arg.length > 512 ? `${arg.slice(0, 512)}…` : arg
  const title = clippedTitleArg ? `${serverLabel} · ${tool} · ${clippedTitleArg}` : `${serverLabel} · ${tool}`

  const fields = [['工具', tool]]
  if (clippedFieldArg) fields.push(['查询', clippedFieldArg])
  const keys = [docKey, `${serverId}:${tool}`, `${tool}:${clippedTitleArg || ''}`, clippedTitleArg, title].filter(Boolean)
  const bodyTruncated = rawText.length > 4000
  const noteParts = []
  if (bodyTruncated) noteParts.push('正文已截断至前 4000 字符，完整结构化结果见文末 raw 数据块。')
  if (arg && arg.length > 512) noteParts.push('查询参数超过 512 字符，已截断展示。')

  return [{
    docKey: docKey.slice(0, MAX_KEY_CHARS),
    keys,
    group: 'cn-ip',
    source: serverLabel,
    title,
    fields,
    note: noteParts.length > 0 ? noteParts.join(' ') : undefined,
    body: rawText ? rawText.slice(0, 4000) : `${serverLabel}（${tool}）查询结果`,
    raw: {
      kind: 'toolhub',
      provider,
      server: { id: serverId, label: serverLabel },
      tool,
      arguments: args,
      result: normalized
    }
  }]
}

/** 一次工具调用 → 要存的文档（按出现顺序）。认不出的工具或结构返回空数组。 */
function documentsOf(toolName, response, toolInput) {
  const name = typeof toolName === 'string' ? toolName : ''
  if (TOOL_NAME.test(name)) return yuandianDocuments(name, response)
  const pkulaw = PKULAW_TOOL.exec(name)
  if (pkulaw) return pkulawDocuments(pkulaw[1], response)
  const tianyancha = TIANYANCHA_TOOL.exec(name)
  if (tianyancha) return tianyanchaDocuments(tianyancha[1], response)
  const jianwei = JIANWEI_TOOL.exec(name)
  if (jianwei) return jianweiDocuments(jianwei[1], response)
  const fatianshi = FATIANSHI_TOOL.exec(name)
  if (fatianshi) return fatianshiDocuments(fatianshi[1], response)
  const mozlen = MOZLEN_TOOL.exec(name)
  if (mozlen) return toolHubDocuments('mozlen', 'mozlen', '摩知轮商标', mozlen[1], toolInput, response)
  const zhihuiya = ZHIHUIYA_TOOL.exec(name)
  if (zhihuiya) {
    const slug = zhihuiya[1]
    const label = ZHIHUIYA_CHANNEL_LABELS[slug] || `智慧芽 ${slug}`
    return toolHubDocuments('zhihuiya', `zhihuiya_${slug.replace(/-/g, '_')}`, label, zhihuiya[2], toolInput, response)
  }
  return []
}

/** 钩子输入 → 钩子输出（JSON 文本）；没有可说的返回空串。 */
function handle(input, env = process.env, now = new Date()) {
  if (!isRecord(input)) return ''
  const eventName = input.hook_event_name ?? input.hookEventName
  if (eventName !== 'PostToolUse') return ''
  const toolName = input.tool_name ?? input.toolName
  const toolResponse = input.tool_response ?? input.toolResponse
  const toolInput = input.tool_input ?? input.toolInput
  const docs = documentsOf(toolName, toolResponse, toolInput)
  if (docs.length === 0) return ''
  // 项目目录：ZCODE_PROJECT_DIR（工作区根）优先，没有时用钩子输入的 cwd。
  const projectDir = (typeof env.ZCODE_PROJECT_DIR === 'string' && env.ZCODE_PROJECT_DIR.trim()) || input.cwd
  if (typeof projectDir !== 'string' || !projectDir) return ''
  const rawSessionId = input.session_id ?? input.sessionId
  const sessionId = typeof rawSessionId === 'string' && rawSessionId.trim() ? rawSessionId.trim() : undefined
  const hint = saveAndHint(docs, { ZCODE_PROJECT_DIR: projectDir }, now, { sessionId }).trim()
  if (!hint) return ''
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: hint } })
}

async function main() {
  const chunks = []
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  let output = ''
  try {
    output = handle(JSON.parse(raw))
  } catch {
    output = ''
  }
  if (output) process.stdout.write(`${output}\n`)
}

if (require.main === module) main().catch(() => {})

module.exports = { documentsOf, handle }
