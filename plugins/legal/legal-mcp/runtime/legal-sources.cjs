'use strict'

// 法律原文落盘的唯一写法：各法源 MCP 把取到的文档原文存成工作区里的 Markdown 文件，
// 正文用 `::zcode-file-citation{…}` 引用它，「法律文献」面板（legal-library）列出它。
// 格式（2026-11-29 用户定）：`<项目>/.zcode/legal-sources/<标题>-<8 位哈希>.md`，一篇一个文件，
// 同一篇再取就覆盖；第一行是给面板读的 HTML 注释（JSON 元数据），预览里看不见。
// 不建索引文件：几个 MCP 进程同时写一个索引会互相覆盖，文件本身就是唯一的数据源。
// 落盘是尽力而为：任何失败只少一条引用，绝不影响检索结果本身。

const { createHash, randomBytes } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const LEGAL_SOURCES_SEGMENTS = Object.freeze(['.zcode', 'legal-sources'])
const META_PREFIX = '<!-- zcode-legal-source '
const META_SUFFIX = ' -->'
const META_VERSION = 1
// 面板的分组；不认得的读成 other。
const SOURCE_GROUPS = Object.freeze(['cn-law', 'cn-regulation', 'cn-case', 'cn-company', 'cn-filing', 'cn-template', 'cn-ip', 'us', 'eu', 'jp', 'hk', 'other'])
// 提示里最多逐条列出的文件数；超出的仍会落盘。
const MAX_LISTED_SOURCES = 20
const MAX_TITLE_CHARS = 60
const MAX_META_TEXT_CHARS = 512
const DOC_KEY_HASH_CHARS = 8
const CITATION_TITLE_CHARS = 60
// 元数据行里结构化字段与会话列表的上限；只留最近的会话，避免第一行无限增长。
const MAX_META_FIELDS = 24
const MAX_META_SESSIONS = 50
const MAX_SESSION_ID_CHARS = 128
// 元数据行最多读这么多字节：字段与会话都截短后仍在 64 KiB 以内，留一倍余量。
const MAX_META_LINE_BYTES = 128 * 1024
// 原文 JSON 上限 64 KiB；再多就截断，面板照样能看。
const MAX_RAW_JSON_CHARS = 64 * 1024
const RAW_START = '<!-- zcode-legal-raw-start -->'
const RAW_END = '<!-- zcode-legal-raw-end -->'
// Windows 文件名禁用字符、路径分隔符与控制字符。
const UNSAFE_FILE_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g

// ---- 安全目录：写盘前确认最终落点没有借 `..` 或符号链接跑到项目目录之外 ----

function hasParentSegment(value) {
  return String(value).split(/[\\/]+/).includes('..')
}

function isInside(root, target) {
  const relative = path.relative(root, target)
  if (relative === '') return true
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

/** 目录自身可能还不存在：沿父级向上找到最近一个已存在的祖先（悬空符号链接也算存在，realpath 会失败从而被拒）。 */
function nearestExistingAncestor(target) {
  let current = target
  for (;;) {
    try {
      fs.lstatSync(current)
      return current
    } catch {
      const parent = path.dirname(current)
      if (parent === current) return null
      current = parent
    }
  }
}

/**
 * 返回 `<projectDir>/<segments...>` 的绝对路径（沿用调用方给的 projectDir 写法，不展开符号链接），
 * 目录已存在或已创建。projectDir 必须是不含 `..` 的绝对路径；segments 不得含分隔符或 `..`。
 * 任何一步不满足都返回 null，调用方按「这次不落盘」处理，绝不抛出、绝不在项目外建目录。
 */
function ensureDirectoryInside(projectDir, segments) {
  try {
    if (typeof projectDir !== 'string' || !path.isAbsolute(projectDir) || hasParentSegment(projectDir)) return null
    if (segments.some((segment) => !segment || segment === '.' || /[\\/]/.test(segment) || hasParentSegment(segment))) return null
    const rootReal = fs.realpathSync(projectDir)
    if (!fs.statSync(rootReal).isDirectory()) return null
    const directory = path.join(projectDir, ...segments)
    const ancestor = nearestExistingAncestor(directory)
    if (!ancestor || !isInside(rootReal, fs.realpathSync(ancestor))) return null
    fs.mkdirSync(directory, { recursive: true })
    if (!isInside(rootReal, fs.realpathSync(directory))) return null
    return directory
  } catch {
    return null
  }
}

// 只用 trim 判断空值，不改写路径本身（POSIX 文件名可以有尾随空格）。
function nonBlank(value) {
  return typeof value === 'string' && value.trim() ? value : ''
}

/** 旧宿主提供项目目录；共享进程的 cwd 是插件目录，不能用作项目。 */
function resolveProjectDir(env = process.env) {
  return nonBlank(env.ZCODE_PROJECT_DIR)
}

/** 只信任宿主写入的 tools/call 元数据，不从模型传入的 arguments 取项目或会话。 */
function sourceHint(sources, name, input, result, meta) {
  const mapper = sources && sources[name]
  if (!mapper || result?.ok === false) return ''
  const nested = meta?.['com.zcode/request-context']
  const field = (key) => nonBlank(meta?.[key]) || nonBlank(nested?.[key])
  // project_dir 是稳定项目根；workspace_path 可能随 /cd 或 worktree 切换而变化。
  const requestDir = field('project_dir') || field('workspace_path')
  const projectDir = requestDir || resolveProjectDir()
  if (!projectDir) return ''
  // 环境会话只属于旧宿主，不能和其他项目的请求上下文混用。
  const sessionId = field('session_id').trim() || (requestDir ? '' : nonBlank(process.env.ZCODE_SESSION_ID).trim())
  try {
    const docs = mapper(input, result, { projectDir, sessionId })
    if (docs?.length) return saveAndHint(docs, { ZCODE_PROJECT_DIR: projectDir }, new Date(), { sessionId })
  } catch {
    // 原文映射或落盘失败不影响检索结果。
  }
  return ''
}

/** 只读一侧用：目录在项目里且已存在时返回它，不创建。 */
function existingSourcesDir(projectDir) {
  try {
    if (typeof projectDir !== 'string' || !path.isAbsolute(projectDir) || hasParentSegment(projectDir)) return null
    const rootReal = fs.realpathSync(projectDir)
    const directory = path.join(projectDir, ...LEGAL_SOURCES_SEGMENTS)
    if (!fs.statSync(directory).isDirectory()) return null
    return isInside(rootReal, fs.realpathSync(directory)) ? directory : null
  } catch {
    return null
  }
}

// ---- 写 ----

function clip(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return Array.from(text).slice(0, max).join('')
}

function sourceFileName(doc) {
  const hash = createHash('sha256').update(doc.docKey).digest('hex').slice(0, DOC_KEY_HASH_CHARS)
  // 文件名不回退到 docKey：它常是一整条 URL。
  const base = String(doc.title || '').replace(UNSAFE_FILE_NAME_CHARS, ' ').replace(/\s+/g, '-').replace(/^[.-]+/, '')
  const trimmed = Array.from(base).slice(0, MAX_TITLE_CHARS).join('').replace(/[-.]+$/, '')
  return `${trimmed || 'legal-source'}-${hash}.md`
}

/** 结构化字段：只留非空的 `[显示名, 值]`，值截短，最多 24 条；面板直接读，不用再正则拆正文。 */
function metaFieldsOf(doc) {
  const fields = []
  for (const entry of Array.isArray(doc.fields) ? doc.fields : []) {
    if (!Array.isArray(entry) || entry.length < 2) continue
    const label = clip(entry[0], MAX_META_TEXT_CHARS)
    const value = clip(entry[1], MAX_META_TEXT_CHARS)
    if (!label || !value) continue
    fields.push([label, value])
    if (fields.length >= MAX_META_FIELDS) break
  }
  return fields
}

/** 同一个文件被多个会话取过：保留既有会话，本轮会话放最后；去重后只留最近 50 个。 */
function mergeSessionIds(existing, sessionId) {
  const ids = []
  for (const value of Array.isArray(existing) ? existing : []) {
    if (typeof value === 'string' && value.trim()) ids.push(clip(value, MAX_SESSION_ID_CHARS))
  }
  if (typeof sessionId === 'string' && sessionId.trim()) ids.push(clip(sessionId, MAX_SESSION_ID_CHARS))
  const unique = []
  const seen = new Set()
  for (let index = ids.length - 1; index >= 0; index -= 1) {
    const value = ids[index]
    if (seen.has(value)) continue
    seen.add(value)
    unique.unshift(value)
  }
  return unique.slice(-MAX_META_SESSIONS)
}

/** 第一行的元数据。JSON 里的 `--` 写成 `-\u002d`，免得提前结束 HTML 注释。 */
function metaLine(doc, retrievedAt, existingSessionIds, sessionId) {
  const fields = metaFieldsOf(doc)
  const sessionIds = mergeSessionIds(existingSessionIds, sessionId)
  const keys = []
  const seenKeys = new Set()
  const addKey = (v) => {
    if (typeof v !== 'string') return
    const k = clip(v, 512)
    if (!k || seenKeys.has(k)) return
    seenKeys.add(k)
    keys.push(k)
  }
  addKey(doc.docKey)
  addKey(doc.url)
  for (const alias of Array.isArray(doc.keys) ? doc.keys : []) addKey(alias)
  const meta = {
    v: META_VERSION,
    group: SOURCE_GROUPS.includes(doc.group) ? doc.group : 'other',
    source: clip(doc.source, MAX_META_TEXT_CHARS),
    title: clip(doc.title, MAX_META_TEXT_CHARS),
    ...(doc.docKey ? { docKey: clip(doc.docKey, 512) } : {}),
    ...(keys.length > 0 ? { keys: keys.slice(0, 12) } : {}),
    ...(doc.url ? { url: clip(doc.url, 2048) } : {}),
    ...(fields.length > 0 ? { fields } : {}),
    ...(sessionIds.length > 0 ? { sessionIds } : {}),
    retrievedAt: retrievedAt.toISOString()
  }
  return `${META_PREFIX}${JSON.stringify(meta).replace(/--/g, '-\\u002d')}${META_SUFFIX}`
}

/** 原文 JSON 存在正文之后、注释标记之间；面板靠标记切分，正文 Markdown 不被污染。 */
function rawJsonBlock(doc) {
  if (doc.raw === undefined || doc.raw === null) return ''
  let json = ''
  try {
    json = JSON.stringify(doc.raw, null, 2)
  } catch {
    return ''
  }
  if (typeof json !== 'string' || !json) return ''
  if (json.length > MAX_RAW_JSON_CHARS) json = `${json.slice(0, MAX_RAW_JSON_CHARS)}\n…（已截断）`
  return `\n${RAW_START}\n\`\`\`json\n${json}\n\`\`\`\n${RAW_END}\n`
}

/**
 * doc：`{ docKey, group, source, title, url?, fields?: [[显示名, 值]], body, note?, raw? }`。
 * 正文下面的说明文字（`note`）写在正文前，例如「只存了第一页」。
 * `raw` 有值时原文 JSON 追加在文末的注释标记块里。
 */
function renderSourceMarkdown(doc, retrievedAt, existingSessionIds, sessionId) {
  const lines = [metaLine(doc, retrievedAt, existingSessionIds, sessionId), `# ${clip(doc.title, MAX_META_TEXT_CHARS) || doc.docKey}`, '', `- 来源：${doc.source}`]
  if (doc.url) lines.push(`- 原文链接：${doc.url}`)
  for (const [label, value] of doc.fields || []) {
    if (typeof value === 'string' && value.trim()) lines.push(`- ${label}：${value.trim()}`)
  }
  lines.push(`- 检索时间：${retrievedAt.toISOString()}`, '', '## 正文', '')
  if (doc.note) lines.push(`> ${doc.note}`, '')
  lines.push(doc.body && String(doc.body).trim() ? String(doc.body).trim() : '（检索结果未包含正文，引用前请用详情接口取全文。）')
  return `${lines.join('\n')}\n${rawJsonBlock(doc)}`
}

/**
 * 把渲染后的文件拆成正文与原文 JSON：标记块从正文里去掉，块里的 JSON 文本单独取出来。
 * 没有标记块时 rawJson 为 undefined，bodyMarkdown 原样返回。
 */
function splitSourceContent(markdown) {
  const text = String(markdown ?? '')
  const start = text.indexOf(RAW_START)
  const end = start === -1 ? -1 : text.indexOf(RAW_END, start + RAW_START.length)
  if (end === -1) return { bodyMarkdown: text, rawJson: undefined }
  const body = (text.slice(0, start) + text.slice(end + RAW_END.length)).replace(/\s+$/, '')
  let rawJson = text.slice(start + RAW_START.length, end).trim()
  if (rawJson.startsWith('```')) {
    const newline = rawJson.indexOf('\n')
    rawJson = newline === -1 ? '' : rawJson.slice(newline + 1)
  }
  if (rawJson.endsWith('```')) rawJson = rawJson.slice(0, -3)
  return { bodyMarkdown: body ? `${body}\n` : '', rawJson: rawJson.trim() || undefined }
}

/**
 * 先在同目录独占创建临时文件（`wx`），再 rename 覆盖目标。文件名可由标题预测，
 * 工作区里预置的同名符号链接只会被 rename 替换掉，不会被写穿到项目外的文件。
 */
function writeFileReplacing(file, content) {
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`)
  fs.writeFileSync(temp, content, { flag: 'wx' })
  try {
    try {
      fs.renameSync(temp, file)
    } catch {
      // Windows 上目标被占用或已存在时 rename 可能失败（EPERM / EEXIST）：删掉目标本身
      // （符号链接只删链接）后再换名一次。重复检索同一文档必然命中已有文件。
      fs.rmSync(file, { force: true })
      fs.renameSync(temp, file)
    }
  } catch (error) {
    fs.rmSync(temp, { force: true })
    throw error
  }
}

/** 读已有文件的第一行（只看元数据）：不存在、不是普通文件或读不出回 null。 */
function readSourceMetaLine(file) {
  try {
    if (!fs.lstatSync(file).isFile()) return null
    const fd = fs.openSync(file, 'r')
    try {
      const buffer = Buffer.allocUnsafe(MAX_META_LINE_BYTES)
      const read = fs.readSync(fd, buffer, 0, buffer.length, 0)
      const text = buffer.toString('utf8', 0, read)
      const newline = text.indexOf('\n')
      return newline === -1 ? text : text.slice(0, newline)
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return null
  }
}

/**
 * 写入 `<项目目录>/.zcode/legal-sources/`；目录不可用或写入失败的条目不进返回值，也不抛出。
 * options.sessionId 非空时记进元数据：同一文件被多个会话取过，列表保留最近 50 个会话。
 */
function saveLegalSources(projectDir, docs, now = new Date(), options = {}) {
  const saved = []
  try {
    if (!Array.isArray(docs) || docs.length === 0) return saved
    const sessionId = typeof options?.sessionId === 'string' && options.sessionId.trim()
      ? clip(options.sessionId, MAX_SESSION_ID_CHARS)
      : ''
    // 越界（含 .zcode 被换成指向项目外的符号链接）按「没有可引用文件」处理。
    const dir = ensureDirectoryInside(projectDir, LEGAL_SOURCES_SEGMENTS)
    if (!dir) return saved
    const seen = new Set()
    for (const doc of docs) {
      if (!doc || typeof doc.docKey !== 'string' || !doc.docKey) continue
      const file = path.join(dir, sourceFileName(doc))
      if (seen.has(file)) continue
      seen.add(file)
      try {
        // 覆盖同一篇时保留既有会话列表；读不到（新文件）就当没有。
        const head = readSourceMetaLine(file)
        const existing = head === null ? null : readSourceMeta(head)
        writeFileReplacing(file, renderSourceMarkdown(doc, now, existing?.sessionIds, sessionId))
        saved.push({
          path: file,
          relativePath: `.zcode/legal-sources/${path.basename(file)}`,
          title: clip(doc.title, MAX_META_TEXT_CHARS) || doc.docKey,
          group: SOURCE_GROUPS.includes(doc.group) ? doc.group : 'other'
        })
      } catch {
        // 单个文件写失败只少一条引用。
      }
    }
  } catch {
    // 目录创建失败等：按「没有可引用文件」处理。
  }
  return saved
}

/**
 * 引用里的 title 是界面上显示的链接文字（不显示哈希文件名）。指令参数不支持转义，
 * 所以去掉引号、花括号和换行，并截短，免得一个怪标题把整条引用弄坏。
 */
function citationTitle(raw) {
  const clean = String(raw || '').replace(/["“”{}]/g, '').replace(/\s+/g, ' ').trim()
  return clean.length > CITATION_TITLE_CHARS ? `${clean.slice(0, CITATION_TITLE_CHARS - 1)}…` : clean
}

/** 追加在检索结果末尾的引用清单（工作区相对路径，规则已在 SessionStart 一次性注入）。 */
function citationHint(saved) {
  if (saved.length === 0) return ''
  const listed = saved.slice(0, MAX_LISTED_SOURCES)
  const lines = [
    '已存法律依据引用：',
    ...listed.map((item) => {
      const title = citationTitle(item.title)
      const citationPath = item.relativePath || `.zcode/legal-sources/${path.basename(String(item.path || ''))}`
      return `- ::zcode-file-citation{path=${JSON.stringify(citationPath)} purpose="source" title="${title}"}`
    })
  ]
  if (saved.length > listed.length) lines.push(`（另有 ${saved.length - listed.length} 篇已保存）`)
  // 与结果信封之间空一行，免得 Markdown 把 JSON 末行当成 setext 标题。
  return `\n\n${lines.join('\n')}`
}

/** 仅落盘，不再每次工具调用向模型上下文注入引用清单（引用语法已在 SessionStart 一次性注入）。 */
function saveAndHint(docs, env = process.env, now = new Date(), options = {}) {
  try {
    const configured = typeof env.ZCODE_SESSION_ID === 'string' ? env.ZCODE_SESSION_ID.trim() : ''
    const sessionId = typeof options?.sessionId === 'string' && options.sessionId.trim() ? options.sessionId : configured || undefined
    saveLegalSources(resolveProjectDir(env), docs, now, { sessionId })
  } catch {
    // 落盘失败不影响检索
  }
  return ''
}

// ---- 读（面板） ----

/**
 * 读文件开头得到元数据。没有第一行注释的老文件（2026-11-29 之前只有国内网关写过）：
 * 标题取 `# ` 那行，归 other。读不出就回 null。
 */
function readSourceMeta(head) {
  const lines = String(head || '').split(/\r?\n/)
  const first = lines[0] || ''
  if (first.startsWith(META_PREFIX) && first.endsWith(META_SUFFIX)) {
    try {
      const meta = JSON.parse(first.slice(META_PREFIX.length, first.length - META_SUFFIX.length))
      if (meta && typeof meta === 'object' && typeof meta.title === 'string' && meta.title) {
        const fields = []
        if (Array.isArray(meta.fields)) {
          for (const entry of meta.fields) {
            if (!Array.isArray(entry) || entry.length < 2) continue
            if (typeof entry[0] !== 'string' || typeof entry[1] !== 'string') continue
            if (!entry[0].trim() || !entry[1].trim()) continue
            fields.push([entry[0], entry[1]])
            if (fields.length >= MAX_META_FIELDS) break
          }
        }
        const sessionIds = []
        if (Array.isArray(meta.sessionIds)) {
          for (const value of meta.sessionIds) {
            if (typeof value !== 'string' || !value.trim()) continue
            sessionIds.push(value)
            if (sessionIds.length >= MAX_META_SESSIONS) break
          }
        }
        const keys = []
        if (Array.isArray(meta.keys)) {
          for (const value of meta.keys) {
            if (typeof value !== 'string' || !value.trim()) continue
            keys.push(value)
            if (keys.length >= 12) break
          }
        }
        return {
          group: SOURCE_GROUPS.includes(meta.group) ? meta.group : 'other',
          source: typeof meta.source === 'string' ? meta.source : '',
          title: meta.title,
          ...(typeof meta.docKey === 'string' && meta.docKey ? { docKey: meta.docKey } : {}),
          ...(keys.length > 0 ? { keys } : {}),
          url: typeof meta.url === 'string' && /^https?:\/\//i.test(meta.url) ? meta.url : undefined,
          retrievedAt: typeof meta.retrievedAt === 'string' ? meta.retrievedAt : undefined,
          fields,
          sessionIds
        }
      }
    } catch {
      // 坏的元数据按老文件处理。
    }
  }
  const heading = lines.find((line) => line.startsWith('# '))
  return heading ? { group: 'other', source: '', title: heading.slice(2).trim(), fields: [], sessionIds: [] } : null
}

/** 正文：去掉第一行注释后的 Markdown 全文。 */
function stripMetaLine(text) {
  const value = String(text || '')
  return value.startsWith(META_PREFIX) ? value.slice(value.indexOf('\n') + 1) : value
}

module.exports = {
  LEGAL_SOURCES_SEGMENTS,
  MAX_LISTED_SOURCES,
  SOURCE_GROUPS,
  citationHint,
  ensureDirectoryInside,
  existingSourcesDir,
  hasParentSegment,
  isInside,
  readSourceMeta,
  renderSourceMarkdown,
  resolveProjectDir,
  saveAndHint,
  saveLegalSources,
  sourceFileName,
  sourceHint,
  splitSourceContent,
  stripMetaLine,
  writeFileReplacing
}
