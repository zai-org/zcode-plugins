'use strict'

const { createHash, randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
const CACHE_MAX_TOTAL_BYTES = 256 * 1024 * 1024
const CACHE_MAX_FILES = 512

function getCacheRoot(deps = {}) {
  if (deps.cacheRoot) return path.resolve(deps.cacheRoot)
  const cacheRoot = typeof process.env.LEGAL_MCP_CACHE_DIR === 'string'
    ? process.env.LEGAL_MCP_CACHE_DIR.trim()
    : ''
  if (!cacheRoot) throw new Error('HKeL cache directory is unavailable.')
  return path.resolve(cacheRoot)
}

function cacheKey(value) {
  return createHash('sha256').update(String(value)).digest('hex')
}

/** 同盘临时文件 + rename，保证进程中断时只留下旧版本或完整新版本。 */
function atomicWriteFile(filePath, bytes) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const temporary = `${filePath}.tmp.${process.pid}.${randomUUID()}`
  try {
    fs.writeFileSync(temporary, bytes, { flag: 'wx' })
    fs.renameSync(temporary, filePath)
    pruneCacheDirectory(cacheRootForFile(filePath), { preservePath: filePath })
  } finally {
    try { fs.rmSync(temporary, { force: true }) } catch {}
  }
}

/**
 * Bounds the account/profile-owned HKeL cache. The walk never follows symlinks and every
 * cleanup operation is best-effort so Windows file locks cannot fail a legal-source call.
 */
function pruneCacheDirectory(root, options = {}) {
  const entries = []
  collectCacheFiles(path.resolve(root), entries)
  const preserveFamily = cacheFamily(options.preservePath)
  const staleBefore = Date.now() - CACHE_MAX_AGE_MS
  const survivors = []
  for (const entry of entries) {
    if (entry.mtimeMs < staleBefore && cacheFamily(entry.path) !== preserveFamily) {
      try { fs.rmSync(entry.path, { force: true }) } catch { survivors.push(entry) }
    } else {
      survivors.push(entry)
    }
  }
  let totalBytes = survivors.reduce((sum, entry) => sum + entry.size, 0)
  let totalFiles = survivors.length
  for (const entry of survivors.sort((left, right) => left.mtimeMs - right.mtimeMs)) {
    if (totalBytes <= CACHE_MAX_TOTAL_BYTES && totalFiles <= CACHE_MAX_FILES) break
    if (cacheFamily(entry.path) === preserveFamily) continue
    try {
      fs.rmSync(entry.path, { force: true })
      totalBytes -= entry.size
      totalFiles -= 1
    } catch {}
  }
}

function collectCacheFiles(directory, output) {
  let entries
  try { entries = fs.readdirSync(directory, { withFileTypes: true }) } catch { return }
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name)
    let info
    try { info = fs.lstatSync(entryPath) } catch { continue }
    if (info.isSymbolicLink()) {
      try { fs.rmSync(entryPath, { force: true }) } catch {}
    } else if (info.isDirectory()) {
      collectCacheFiles(entryPath, output)
    } else if (info.isFile()) {
      output.push({ path: entryPath, mtimeMs: info.mtimeMs, size: info.size })
    }
  }
}

function cacheRootForFile(filePath) {
  const parent = path.dirname(filePath)
  return path.basename(parent) === 'xml' ? path.dirname(parent) : parent
}

function cacheFamily(filePath) {
  if (!filePath) return ''
  return filePath.replace(/\.(?:json|xml)$/, '')
}

function readJsonCache(filePath) {
  try {
    const value = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

module.exports = { atomicWriteFile, cacheKey, getCacheRoot, pruneCacheDirectory, readJsonCache }
