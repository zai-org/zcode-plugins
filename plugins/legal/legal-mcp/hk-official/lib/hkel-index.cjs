'use strict'

const { createHash } = require('node:crypto')
const path = require('node:path')
const { atomicWriteFile, getCacheRoot, readJsonCache } = require('./cache.cjs')
const { fetchOfficialJson } = require('./http.cjs')

const HKEL_LIST_POLICY = Object.freeze({
  label: 'HKeL legislation index',
  hosts: Object.freeze(['resource.data.one.gov.hk']),
  pathPrefixes: Object.freeze(['/doj/data/hkel_list_']),
})
const LIST_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
const STALE_FALLBACK_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const LANGUAGE_FILE_TOKEN = Object.freeze({
  en: 'en',
  'zh-Hant': 'zh-Hant',
  'zh-Hans': 'zh-Hans',
})

function normalizeLanguage(value) {
  const language = String(value || 'zh-Hant')
  if (!Object.hasOwn(LANGUAGE_FILE_TOKEN, language)) {
    throw new Error('language must be en, zh-Hant, or zh-Hans.')
  }
  return language
}

function listUrl(pointInTime, language) {
  const point = pointInTime === 'past' ? 'p' : 'c'
  return `https://resource.data.one.gov.hk/doj/data/hkel_list_${point}_all_${LANGUAGE_FILE_TOKEN[language]}.json`
}

function titleForLanguage(chapter, language) {
  if (language === 'zh-Hant') return chapter.ChapterTitleTraditionalChinese
  if (language === 'zh-Hans') return chapter.ChapterTitleSimplifiedChinese
  return chapter.ChapterTitleEnglish
}

function validateAndNormalizeList(data, language, pointInTime) {
  if (!data || typeof data !== 'object' || !Array.isArray(data.Chapter) || !Array.isArray(data.DataSet)) {
    throw new Error('HKeL legislation index structure is incompatible.')
  }
  if (data.lang !== language || data.pointOfTime !== (pointInTime === 'past' ? 'p' : 'c')) {
    throw new Error('HKeL legislation index language/version identity is incompatible.')
  }
  const resources = new Map()
  for (const item of data.DataSet) {
    const resource = item?.DataResource
    const archiveUrl = String(resource?.url || '')
    if (!/^https:\/\/resource\.data\.one\.gov\.hk\/doj\/data\/hkel_[cp]_/.test(archiveUrl)
      || !Number.isSafeInteger(resource?.fileSize)
      || !/^[A-Fa-f0-9]{64}$/.test(String(resource?.sha256 || ''))) {
      throw new Error('HKeL legislation index contains invalid archive metadata.')
    }
    resources.set(archiveUrl, {
      archiveUrl,
      archiveSize: resource.fileSize,
      archiveSha256: String(resource.sha256).toLowerCase(),
      archiveDate: typeof resource.fileDate === 'string' ? resource.fileDate : null,
    })
  }
  const chapters = data.Chapter.map((chapter) => {
    const capNo = String(chapter?.CapNo || '').trim().toUpperCase()
    const title = String(titleForLanguage(chapter, language) || '').trim()
    if (!/^[A-Z]?[0-9]{1,4}[A-Z]{0,3}$/.test(capNo) || !title || !Array.isArray(chapter.Version)) {
      throw new Error('HKeL legislation index contains an invalid chapter entry.')
    }
    const versions = chapter.Version.map((version) => {
      const archive = resources.get(String(version?.DataResourceUrl || ''))
      const versionDate = String(version?.VersionDate?.value || '').slice(0, 10)
      const fileLocation = String(version?.FileLocation || '')
      const fileName = String(version?.FileName || '')
      const webUrl = String(version?.Web || '')
      if (!archive || !/^\d{4}-\d{2}-\d{2}$/.test(versionDate)
        || !/^cap_[0-9A-Z]+_[A-Za-z-]+_[cp]$/.test(fileLocation)
        || !/^cap_[0-9A-Z]+_[0-9-]{14}_[A-Za-z-]+_[cp]\.xml$/.test(fileName)
        || !/^https:\/\/www\.elegislation\.gov\.hk\/hk\//.test(webUrl)) {
        throw new Error(`HKeL legislation index contains invalid version metadata for Cap. ${capNo}.`)
      }
      return {
        versionDate,
        statusCategory: String(version.VersionDate.statusCategory || ''),
        statusCode: String(version.VersionDate.statusCode || ''),
        isCurrentVersion: version.VersionDate.isCurrentVersion === true,
        isPencilMarked: version.VersionDate.isPencilMarked === true,
        fileLocation,
        fileName,
        webUrl,
        ...archive,
      }
    }).sort((left, right) => left.versionDate.localeCompare(right.versionDate))
    return {
      capNo,
      capNoDisplay: String(chapter.CapNoDisplay || `Cap. ${capNo}`),
      title,
      legislationType: String(chapter.LegislationType || ''),
      principalOrdinance: String(chapter.PrincipalOrdinance || ''),
      versions,
    }
  })
  return {
    updatedAt: String(data.UpdatedDateTime || ''),
    language,
    pointInTime,
    chapters,
  }
}

async function loadHkelList(pointInTime, languageInput, deps = {}) {
  const language = normalizeLanguage(languageInput)
  const point = pointInTime === 'past' ? 'past' : 'current'
  const now = deps.now ? deps.now() : Date.now()
  const cachePath = path.join(getCacheRoot(deps), `list-${point}-${language}.json`)
  const cached = readJsonCache(cachePath)
  const cacheAge = cached && Number.isFinite(cached.fetchedAt) ? now - cached.fetchedAt : Infinity
  if (cached?.schemaVersion === 1 && cacheAge >= 0 && cacheAge <= LIST_CACHE_TTL_MS) {
    return { ...cached.payload, sourceHash: cached.sourceHash, fetchedAt: cached.fetchedAt, stale: false }
  }
  try {
    const response = await fetchOfficialJson(listUrl(point, language), {
      policy: HKEL_LIST_POLICY,
      fetchImpl: deps.fetchImpl,
      maxBytes: 12 * 1024 * 1024,
      timeoutMs: 20_000,
    })
    const payload = validateAndNormalizeList(response.data, language, point)
    const sourceHash = createHash('sha256').update(response.bytes).digest('hex')
    atomicWriteFile(cachePath, Buffer.from(`${JSON.stringify({
      schemaVersion: 1,
      fetchedAt: now,
      sourceHash,
      payload,
    })}\n`, 'utf8'))
    return { ...payload, sourceHash, fetchedAt: now, stale: false }
  } catch (error) {
    // 网络短暂异常时允许使用最近一次完整且已解析的索引，但必须显式标 stale；超过 30 天
    // 则失败关闭，避免把长期失联的数据误称为当前法例。
    if (cached?.schemaVersion === 1 && cacheAge >= 0 && cacheAge <= STALE_FALLBACK_MAX_AGE_MS) {
      return {
        ...cached.payload,
        sourceHash: cached.sourceHash,
        fetchedAt: cached.fetchedAt,
        stale: true,
        staleReason: error instanceof Error ? error.message : String(error),
      }
    }
    throw error
  }
}

module.exports = { loadHkelList, normalizeLanguage, validateAndNormalizeList }
