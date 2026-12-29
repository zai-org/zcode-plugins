'use strict'

const { createHash } = require('node:crypto')
const { decodeCursor, encodeCursor } = require('./cursor.cjs')
const { assertDateRange, parseStrictDate } = require('./date.cjs')
const { loadHkelList, normalizeLanguage } = require('./hkel-index.cjs')
const { readRemoteZipEntry } = require('./zip-range.cjs')

const MAX_TEXT_BYTES = 24 * 1024
const MAX_DIFF_ITEMS = 60
const HKEL_CAP_NUMBER_QUERY_PATTERN = /^(?:cap\.?|第)?\s*[a-z]?\d{1,4}[a-z]{0,3}\s*章?$/i
const CJK_HAN_PATTERN = /[㐀-鿿豈-﫿]/
// 共享 MCP runtime 会对工具返回值执行 JSON.stringify(result, null, 2)，并在
// 60 KiB 处失败关闭。这里用同样的序列化方式提前裁剪，避免中文等多字节
// 文本在“字符数未超限”时仍突破传输上限。
const MAX_SERIALIZED_RESULT_BYTES = 60 * 1024

function normalizeCapNo(value) {
  const normalized = String(value || '').trim().toUpperCase().replace(/^(?:CAP\.?|第)\s*/i, '').replace(/章$/, '')
  if (!/^[A-Z]?[0-9]{1,4}[A-Z]{0,3}$/.test(normalized)) {
    throw new Error('cap_no must be a Hong Kong chapter number such as 622, 1A, or A101.')
  }
  return normalized
}

function decodeXml(value) {
  return String(value || '')
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_match, decimal) => String.fromCodePoint(Number.parseInt(decimal, 10)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function xmlToText(xml) {
  return decodeXml(String(xml || '')
    .replace(/<\/?(?:section|subsection|paragraph|subparagraph|part|division|schedule|rule|regulation|heading|longTitle|content|leadIn|sourceNote|editorialNote|commencementNote|num)(?:\s[^>]*)?>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/\r/g, '')
    .replace(/[\t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function readAttribute(rawAttributes, name) {
  const match = String(rawAttributes).match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'))
  return match ? decodeXml(match[1] ?? match[2] ?? '') : null
}

function extractElement(xml, acceptedTags, acceptedNames) {
  const tags = new Set(acceptedTags.map((tag) => tag.toLowerCase()))
  const names = new Set(acceptedNames.map((name) => name.toLowerCase()))
  const tokenPattern = /<\s*(\/?)\s*([A-Za-z_][\w:.-]*)([^>]*)>/g
  let match
  let start = -1
  let targetTag = ''
  let depth = 0
  while ((match = tokenPattern.exec(xml)) !== null) {
    const closing = match[1] === '/'
    const localTag = match[2].split(':').pop().toLowerCase()
    const selfClosing = /\/\s*$/.test(match[3])
    if (start < 0) {
      if (!closing && tags.has(localTag)) {
        const name = String(readAttribute(match[3], 'name') || readAttribute(match[3], 'value') || '').toLowerCase()
        if (names.has(name)) {
          start = match.index
          targetTag = localTag
          depth = selfClosing ? 0 : 1
          if (selfClosing) return xml.slice(start, tokenPattern.lastIndex)
        }
      }
      continue
    }
    if (localTag !== targetTag) continue
    if (closing) depth -= 1
    else if (!selfClosing) depth += 1
    if (depth === 0) return xml.slice(start, tokenPattern.lastIndex)
  }
  return null
}

function normalizeProvisionParts(value) {
  const compact = String(value || '').trim().replace(/\s+/g, '')
    .replace(/^第/, '').replace(/[條条]$/, '').replace(/^s(?:ection)?\.?/i, '')
  if (!compact || compact.length > 64 || !/^[0-9A-Za-z]+(?:\([0-9A-Za-z]+\))*$/.test(compact)) {
    throw new Error('provision must be a section path such as 10, 10A, or 10(2).')
  }
  const base = compact.match(/^[0-9A-Za-z]+/)[0]
  const nested = [...compact.matchAll(/\(([0-9A-Za-z]+)\)/g)].map((item) => item[1])
  return [base, ...nested]
}

/**
 * 在一份官方 XML 中查找指定条款。
 *
 * “读取条款”要求条款必须存在，因此由 extractProvisionXml 负责抛错；版本比较则允许
 * 条款只存在于其中一个版本，用 null 表示缺失，随后生成 added/removed 差异。
 */
// 「某部包含哪些条」只能靠读整部回答；只读单条时模型会从交叉引用里猜范围。
const PART_PATTERNS = [/^(?:part|pt\.?)\s*([0-9]+[A-Za-z]*)$/i, /^第\s*([0-9]+[A-Za-z]*)\s*部$/]

function findProvisionXml(xml, provision) {
  const raw = String(provision || '').trim()
  const part = PART_PATTERNS.map((pattern) => raw.match(pattern)).find(Boolean)
  if (part) return extractElement(xml, ['part'], [`p${part[1]}`])
  const [base, ...nested] = normalizeProvisionParts(provision)
  let current = extractElement(
    xml,
    ['section', 'rule', 'regulation', 'article', 'schedule'],
    [base, `s${base}`, `r${base}`, `reg${base}`, `sch${base}`],
  )
  if (!current) return null
  for (const part of nested) {
    current = extractElement(current, ['subsection', 'paragraph', 'subparagraph'], [part])
    if (!current) return null
  }
  return current
}

function extractProvisionXml(xml, provision) {
  const current = findProvisionXml(xml, provision)
  if (!current) throw new Error(`Provision ${provision} was not found in the selected HKeL version.`)
  return current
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

function selectVersion(chapter, date) {
  if (!date) return chapter.versions.find((version) => version.isCurrentVersion) || chapter.versions.at(-1)
  const normalizedDate = parseStrictDate(date, 'date')
  const candidates = chapter.versions.filter((version) => version.versionDate <= normalizedDate)
  return candidates.at(-1) || null
}

async function loadChapterWithVersions(capNo, language, deps) {
  const [current, past] = await Promise.all([
    loadHkelList('current', language, deps),
    loadHkelList('past', language, deps),
  ])
  const currentChapter = current.chapters.find((chapter) => chapter.capNo === capNo)
  const pastChapter = past.chapters.find((chapter) => chapter.capNo === capNo)
  const base = currentChapter || pastChapter
  if (!base) throw new Error(`HKeL does not list Cap. ${capNo} in ${language}.`)
  const byDate = new Map()
  for (const version of [...(pastChapter?.versions || []), ...(currentChapter?.versions || [])]) {
    byDate.set(version.versionDate, version)
  }
  return {
    chapter: { ...base, versions: [...byDate.values()].sort((left, right) => left.versionDate.localeCompare(right.versionDate)) },
    index: {
      updatedAt: current.updatedAt,
      fetchedAt: Math.max(current.fetchedAt, past.fetchedAt),
      stale: current.stale || past.stale,
    },
  }
}

async function readVersionXml(version, deps) {
  const entryName = `${version.fileLocation}/${version.fileName}`
  const result = await readRemoteZipEntry({
    archiveUrl: version.archiveUrl,
    archiveSize: version.archiveSize,
    archiveSha256: version.archiveSha256,
    entryName,
  }, deps)
  return { ...result, xml: result.bytes.toString('utf8') }
}

function sourceMetadata(chapter, version, language, index, sourceHash) {
  return {
    source: 'Hong Kong e-Legislation (HKeL) / DATA.GOV.HK',
    provider: 'Department of Justice, Hong Kong SAR Government',
    cap_no: chapter.capNo,
    title: chapter.title,
    language,
    version_date: version.versionDate,
    effective_date: version.versionDate,
    status: version.statusCategory || null,
    verified_status: version.isPencilMarked ? 'official-pencil-marked-version' : 'official-hkel-version',
    official_url: version.webUrl,
    dataset_updated_at: index.updatedAt || null,
    fetched_at: new Date(index.fetchedAt).toISOString(),
    stale: Boolean(index.stale),
    source_hash: sourceHash,
  }
}

// HKeL publishes mutually exclusive title indexes. Keep an explicit Chinese language first,
// try the other official Chinese index only after a normal zero-hit response, and route Latin
// title queries to the English index. Provider failures still stop the attempt chain.
function planHkelSearchLanguages(query, requestedLanguage) {
  if (HKEL_CAP_NUMBER_QUERY_PATTERN.test(query)) return [requestedLanguage]
  if (!CJK_HAN_PATTERN.test(query)) return ['en']
  if (requestedLanguage === 'zh-Hans') return ['zh-Hans', 'zh-Hant']
  if (requestedLanguage === 'zh-Hant') return ['zh-Hant', 'zh-Hans']
  return ['zh-Hans', 'zh-Hant']
}

async function searchHkLegislationInLanguage(input, query, language, deps) {
  const effectiveOn = parseStrictDate(input.effective_on, 'effective_on', { optional: true })
  const current = await loadHkelList('current', language, deps)
  const past = effectiveOn ? await loadHkelList('past', language, deps) : null
  const chaptersByCap = new Map(current.chapters.map((chapter) => [chapter.capNo, chapter]))
  for (const pastChapter of past?.chapters || []) {
    const currentChapter = chaptersByCap.get(pastChapter.capNo)
    if (!currentChapter) chaptersByCap.set(pastChapter.capNo, pastChapter)
    else {
      const versionsByDate = new Map([
        ...pastChapter.versions.map((version) => [version.versionDate, version]),
        ...currentChapter.versions.map((version) => [version.versionDate, version]),
      ])
      chaptersByCap.set(pastChapter.capNo, {
        ...currentChapter,
        versions: [...versionsByDate.values()].sort((left, right) => left.versionDate.localeCompare(right.versionDate)),
      })
    }
  }
  const normalizedQuery = query.toLocaleLowerCase()
  const capCandidate = query.toUpperCase().replace(/^(?:CAP\.?|第)\s*/i, '').replace(/章$/, '').trim()
  const capQuery = /^[A-Z]?[0-9]{1,4}[A-Z]{0,3}$/.test(capCandidate) ? capCandidate : null
  const matches = [...chaptersByCap.values()].filter((chapter) => (
    chapter.title.toLocaleLowerCase().includes(normalizedQuery)
      || chapter.capNo === capQuery
      || chapter.capNoDisplay.toLocaleLowerCase().includes(normalizedQuery)
  )).filter((chapter) => !effectiveOn || selectVersion(chapter, effectiveOn))
  const offset = input.offset || 0
  const limit = input.limit || 10
  const results = matches.slice(offset, offset + limit).map((chapter) => {
    const version = selectVersion(chapter, effectiveOn)
    return {
      cap_no: chapter.capNo,
      cap_display: chapter.capNoDisplay,
      title: chapter.title,
      legislation_type: chapter.legislationType,
      principal_ordinance: chapter.principalOrdinance || null,
      version_date: version?.versionDate || null,
      effective_date: version?.versionDate || null,
      status: version?.statusCategory || null,
      verified_status: version?.isPencilMarked ? 'official-pencil-marked-version' : 'official-hkel-version',
      official_url: version?.webUrl || null,
    }
  })
  return {
    ok: true,
    source: 'Hong Kong e-Legislation (HKeL) / DATA.GOV.HK',
    query,
    language,
    effective_on: effectiveOn,
    total_count: matches.length,
    offset,
    returned: results.length,
    next_offset: offset + results.length < matches.length ? offset + results.length : null,
    dataset_updated_at: current.updatedAt || past?.updatedAt || null,
    fetched_at: new Date(Math.max(current.fetchedAt, past?.fetchedAt || 0)).toISOString(),
    stale: Boolean(current.stale || past?.stale),
    results,
  }
}

async function searchHkLegislation(input, deps = {}) {
  const requestedLanguage = normalizeLanguage(input.language)
  const query = String(input.query || '').trim()
  if (!query) throw new Error('query must contain a chapter number or title fragment.')
  const languages = planHkelSearchLanguages(query, requestedLanguage)
  let requestedLanguageResult = null
  let lastResult = null
  for (const language of languages) {
    const result = await searchHkLegislationInLanguage(input, query, language, deps)
    if (language === requestedLanguage) requestedLanguageResult = result
    lastResult = result
    if (result.total_count > 0) return result
  }
  return requestedLanguageResult || lastResult
}

async function getHkProvision(input, deps = {}) {
  const capNo = normalizeCapNo(input.cap_no)
  const language = normalizeLanguage(input.language)
  const versionDate = parseStrictDate(input.version_date, 'version_date', { optional: true })
  const { chapter, index } = await loadChapterWithVersions(capNo, language, deps)
  const version = selectVersion(chapter, versionDate)
  if (!version) throw new Error(`No HKeL version of Cap. ${capNo} exists on or before ${versionDate}.`)
  const source = await readVersionXml(version, deps)
  const selectedXml = input.provision ? extractProvisionXml(source.xml, input.provision) : source.xml
  const fullText = xmlToText(selectedXml)
  if (!fullText) throw new Error('The selected HKeL provision contains no readable text.')
  const cursorIdentity = {
    tool: 'get_hk_provision', capNo, language, versionDate: version.versionDate,
    provision: String(input.provision || ''), sourceHash: source.sourceHash,
  }
  const offset = decodeCursor(input.cursor, cursorIdentity)
  if (offset > fullText.length) throw new Error('Hong Kong Legal cursor is outside the selected provision.')
  const page = sliceUtf8(fullText, offset, MAX_TEXT_BYTES)
  const nextCursor = page.end < fullText.length
    ? encodeCursor({ ...cursorIdentity, offset: page.end })
    : null
  return {
    ok: true,
    ...sourceMetadata(chapter, version, language, index, source.sourceHash),
    provision: input.provision || null,
    principal_ordinance: chapter.principalOrdinance || null,
    text_range: { start: offset, end: page.end, total: fullText.length },
    text: page.text,
    nextCursor,
    contentComplete: nextCursor === null,
    extractionMode: 'hkel-official-xml',
  }
}

function collectComparableUnits(xml) {
  const units = new Map()
  const startPattern = /<\s*(section|rule|regulation|article|schedule)\b([^>]*)>/gi
  let match
  while ((match = startPattern.exec(xml)) !== null) {
    const name = readAttribute(match[2], 'name')
    if (!name) continue
    const raw = extractElement(xml.slice(match.index), [match[1]], [name])
    if (!raw) continue
    const text = xmlToText(raw)
    if (text) units.set(`${match[1].toLowerCase()}:${name}`, text)
  }
  return units
}

function canonicalProvisionKey(provision) {
  const [base, ...nested] = normalizeProvisionParts(provision)
  return `provision:${base}${nested.map((part) => `(${part})`).join('')}`
}

/**
 * 指定 provision 时，提取结果本身可能是 subsection/paragraph，不能再按顶层 section
 * 扫描。这里把选中的节点作为一个原子比较单元；节点缺失时返回空 Map，使上层能够
 * 区分 added/removed，而不是把正常的版本差异误报成工具错误。
 */
function collectSelectedComparableUnits(xml, provision) {
  const units = new Map()
  const selected = findProvisionXml(xml, provision)
  if (selected !== null) units.set(canonicalProvisionKey(provision), xmlToText(selected))
  return units
}

function compareXmlUnits(fromXml, toXml, provision) {
  const fromUnits = provision
    ? collectSelectedComparableUnits(fromXml, provision)
    : collectComparableUnits(fromXml)
  const toUnits = provision
    ? collectSelectedComparableUnits(toXml, provision)
    : collectComparableUnits(toXml)
  if (provision && fromUnits.size === 0 && toUnits.size === 0) {
    throw new Error(`Provision ${provision} was not found in either selected HKeL version.`)
  }
  const keys = [...new Set([...fromUnits.keys(), ...toUnits.keys()])].sort()
  return keys.flatMap((key) => {
    const before = fromUnits.get(key)
    const after = toUnits.get(key)
    if (before === after) return []
    return [{
      provision_key: key,
      change_type: before === undefined ? 'added' : after === undefined ? 'removed' : 'modified',
      before_excerpt: before === undefined ? null : before.slice(0, 500),
      after_excerpt: after === undefined ? null : after.slice(0, 500),
    }]
  })
}

/**
 * 版本对比先按条目数做粗粒度限制，再按 MCP 最终 JSON 字节数收紧。
 *
 * 返回的 total_changes 始终保留完整差异数；如果发生裁剪，truncated 和
 * truncation_reason 会明确要求调用方通过 provision 缩小范围，而不是让共享
 * runtime 把整个工具调用转换为超限错误。
 */
function fitComparisonResultToBudget(baseResult, changes) {
  const boundedChanges = changes.slice(0, MAX_DIFF_ITEMS)
  const truncationReason = 'Result was truncated to fit response limits; pass provision to compare a narrower section.'
  const result = {
    ...baseResult,
    total_changes: changes.length,
    returned_changes: boundedChanges.length,
    changes: boundedChanges,
    truncated: boundedChanges.length < changes.length,
    truncation_reason: boundedChanges.length < changes.length ? truncationReason : null,
  }

  while (Buffer.byteLength(JSON.stringify(result, null, 2), 'utf8') > MAX_SERIALIZED_RESULT_BYTES
    && result.changes.length > 0) {
    result.changes.pop()
    result.returned_changes = result.changes.length
    result.truncated = true
    // 裁剪原因本身也会占用最终 JSON 字节，必须在下一轮预算检查之前写入。
    result.truncation_reason = truncationReason
  }
  return result
}

async function compareHkLegislationVersions(input, deps = {}) {
  const capNo = normalizeCapNo(input.cap_no)
  const language = normalizeLanguage(input.language)
  const fromDate = parseStrictDate(input.from_date, 'from_date')
  const toDate = parseStrictDate(input.to_date, 'to_date')
  assertDateRange(fromDate, toDate, 'from_date', 'to_date')
  const { chapter, index } = await loadChapterWithVersions(capNo, language, deps)
  const fromVersion = selectVersion(chapter, fromDate)
  const toVersion = selectVersion(chapter, toDate)
  if (!fromVersion || !toVersion) throw new Error('One or both requested HKeL version dates are unavailable.')
  if (fromVersion.versionDate === toVersion.versionDate) {
    throw new Error('The requested dates resolve to the same HKeL version; choose a wider date range.')
  }
  const [fromSource, toSource] = await Promise.all([
    readVersionXml(fromVersion, deps),
    readVersionXml(toVersion, deps),
  ])
  const changes = compareXmlUnits(fromSource.xml, toSource.xml, input.provision)
  return fitComparisonResultToBudget({
    ok: true,
    source: 'Hong Kong e-Legislation (HKeL) / DATA.GOV.HK',
    provider: 'Department of Justice, Hong Kong SAR Government',
    cap_no: capNo,
    title: chapter.title,
    language,
    provision: input.provision || null,
    from_version_date: fromVersion.versionDate,
    to_version_date: toVersion.versionDate,
    from_official_url: fromVersion.webUrl,
    to_official_url: toVersion.webUrl,
    from_source_hash: fromSource.sourceHash,
    to_source_hash: toSource.sourceHash,
    dataset_updated_at: index.updatedAt || null,
    fetched_at: new Date(index.fetchedAt).toISOString(),
    stale: Boolean(index.stale),
    comparison_method: input.provision
      ? 'official-xml selected-provision comparison; excerpts are evidence, not a legal conclusion'
      : 'official-xml structural unit comparison; excerpts are evidence, not a legal conclusion',
  }, changes)
}

module.exports = {
  __testing: { fitComparisonResultToBudget },
  compareHkLegislationVersions,
  extractProvisionXml,
  getHkProvision,
  normalizeCapNo,
  searchHkLegislation,
  selectVersion,
  xmlToText,
}
