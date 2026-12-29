'use strict'

const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { inflateRawSync } = require('node:zlib')
const { atomicWriteFile, cacheKey, getCacheRoot, readJsonCache } = require('./cache.cjs')
const { fetchOfficialBytes } = require('./http.cjs')

const HKEL_RESOURCE_POLICY = Object.freeze({
  label: 'HKeL open-data archive',
  hosts: Object.freeze(['resource.data.one.gov.hk']),
  pathPrefixes: Object.freeze(['/doj/data/']),
})
const EOCD_TAIL_BYTES = 128 * 1024
const MAX_CENTRAL_DIRECTORY_BYTES = 8 * 1024 * 1024
const MAX_COMPRESSED_ENTRY_BYTES = 24 * 1024 * 1024
const MAX_UNCOMPRESSED_ENTRY_BYTES = 48 * 1024 * 1024

let crcTable
function crc32(bytes) {
  if (!crcTable) {
    crcTable = Array.from({ length: 256 }, (_, value) => {
      let item = value
      for (let bit = 0; bit < 8; bit += 1) item = (item & 1) ? (0xedb88320 ^ (item >>> 1)) : (item >>> 1)
      return item >>> 0
    })
  }
  let crc = 0xffffffff
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function normalizeEntryName(value) {
  const normalized = String(value || '').replace(/\\/g, '/')
  if (!normalized || normalized.startsWith('/') || normalized.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error('HKeL ZIP entry path is invalid.')
  }
  return normalized
}

async function fetchRange(url, start, end, deps) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
    throw new Error('HKeL ZIP byte range is invalid.')
  }
  const length = end - start + 1
  const result = await fetchOfficialBytes(url, {
    policy: HKEL_RESOURCE_POLICY,
    fetchImpl: deps.fetchImpl,
    timeoutMs: deps.timeoutMs || 30_000,
    maxBytes: length,
    headers: { Accept: 'application/zip', Range: `bytes=${start}-${end}` },
    contentTypes: ['application/zip', 'application/octet-stream'],
  })
  if (result.status !== 206) throw new Error('HKeL archive server did not honor a bounded Range request.')
  const contentRange = result.headers.get('content-range') || ''
  if (!contentRange.startsWith(`bytes ${start}-${end}/`) || result.bytes.length !== length) {
    throw new Error('HKeL archive returned an inconsistent byte range.')
  }
  return result.bytes
}

function parseEndOfCentralDirectory(bytes, absoluteStart) {
  const signature = Buffer.from([0x50, 0x4b, 0x05, 0x06])
  const index = bytes.lastIndexOf(signature)
  if (index < 0 || index + 22 > bytes.length) throw new Error('HKeL ZIP end record is missing.')
  const entryCount = bytes.readUInt16LE(index + 10)
  const centralSize = bytes.readUInt32LE(index + 12)
  const centralOffset = bytes.readUInt32LE(index + 16)
  if (entryCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    throw new Error('HKeL ZIP64 archives are not supported by this bounded reader.')
  }
  if (centralSize <= 0 || centralSize > MAX_CENTRAL_DIRECTORY_BYTES || centralOffset >= absoluteStart + index) {
    throw new Error('HKeL ZIP central directory is invalid.')
  }
  return { entryCount, centralSize, centralOffset }
}

function parseCentralDirectory(bytes, expectedEntryName) {
  let offset = 0
  let found = null
  while (offset + 46 <= bytes.length && bytes.readUInt32LE(offset) === 0x02014b50) {
    const flags = bytes.readUInt16LE(offset + 8)
    const method = bytes.readUInt16LE(offset + 10)
    const checksum = bytes.readUInt32LE(offset + 16)
    const compressedSize = bytes.readUInt32LE(offset + 20)
    const uncompressedSize = bytes.readUInt32LE(offset + 24)
    const nameLength = bytes.readUInt16LE(offset + 28)
    const extraLength = bytes.readUInt16LE(offset + 30)
    const commentLength = bytes.readUInt16LE(offset + 32)
    const localHeaderOffset = bytes.readUInt32LE(offset + 42)
    const end = offset + 46 + nameLength + extraLength + commentLength
    if (end > bytes.length) throw new Error('HKeL ZIP central directory is truncated.')
    const entryName = normalizeEntryName(bytes.subarray(offset + 46, offset + 46 + nameLength).toString('utf8'))
    if (entryName === expectedEntryName) {
      found = { flags, method, checksum, compressedSize, uncompressedSize, localHeaderOffset, entryName }
    }
    offset = end
  }
  if (!found) throw new Error(`HKeL ZIP entry was not found: ${expectedEntryName}`)
  if ((found.flags & 0x1) !== 0) throw new Error('Encrypted HKeL ZIP entries are not supported.')
  if (![0, 8].includes(found.method)) throw new Error(`Unsupported HKeL ZIP compression method: ${found.method}`)
  if (found.compressedSize > MAX_COMPRESSED_ENTRY_BYTES || found.uncompressedSize > MAX_UNCOMPRESSED_ENTRY_BYTES) {
    throw new Error('HKeL XML entry exceeds the bounded extraction limit.')
  }
  return found
}

async function readRemoteZipEntry(input, deps = {}) {
  const entryName = normalizeEntryName(input.entryName)
  const archiveHash = String(input.archiveSha256 || '').toLowerCase()
  if (!/^[a-f0-9]{64}$/.test(archiveHash) || !Number.isSafeInteger(input.archiveSize) || input.archiveSize <= 22) {
    throw new Error('HKeL archive metadata is incomplete.')
  }
  const cacheRoot = getCacheRoot(deps)
  const identity = cacheKey(`${archiveHash}\0${entryName}`)
  const bytesPath = path.join(cacheRoot, 'xml', `${identity}.xml`)
  const metadataPath = path.join(cacheRoot, 'xml', `${identity}.json`)
  const cachedMetadata = readJsonCache(metadataPath)
  if (cachedMetadata?.archiveHash === archiveHash && fs.existsSync(bytesPath)) {
    const bytes = fs.readFileSync(bytesPath)
    if (createHash('sha256').update(bytes).digest('hex') === cachedMetadata.sourceHash) {
      return { bytes, sourceHash: cachedMetadata.sourceHash, cacheHit: true }
    }
  }

  const tailStart = Math.max(0, input.archiveSize - EOCD_TAIL_BYTES)
  const tail = await fetchRange(input.archiveUrl, tailStart, input.archiveSize - 1, deps)
  const directory = parseEndOfCentralDirectory(tail, tailStart)
  const centralEnd = directory.centralOffset + directory.centralSize - 1
  const centralBytes = directory.centralOffset >= tailStart && centralEnd < input.archiveSize
    ? tail.subarray(directory.centralOffset - tailStart, centralEnd - tailStart + 1)
    : await fetchRange(input.archiveUrl, directory.centralOffset, centralEnd, deps)
  const entry = parseCentralDirectory(centralBytes, entryName)

  // 本地文件头只用于计算压缩正文偏移；长度字段受上限约束，不能据此越界读取整包。
  const headerPrefix = await fetchRange(
    input.archiveUrl,
    entry.localHeaderOffset,
    Math.min(input.archiveSize - 1, entry.localHeaderOffset + 4095),
    deps,
  )
  if (headerPrefix.length < 30 || headerPrefix.readUInt32LE(0) !== 0x04034b50) {
    throw new Error('HKeL ZIP local header is invalid.')
  }
  const nameLength = headerPrefix.readUInt16LE(26)
  const extraLength = headerPrefix.readUInt16LE(28)
  const dataOffset = entry.localHeaderOffset + 30 + nameLength + extraLength
  if (dataOffset + entry.compressedSize > input.archiveSize) throw new Error('HKeL ZIP entry exceeds archive bounds.')
  const compressed = await fetchRange(
    input.archiveUrl,
    dataOffset,
    dataOffset + entry.compressedSize - 1,
    deps,
  )
  const bytes = entry.method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: MAX_UNCOMPRESSED_ENTRY_BYTES })
  if (bytes.length !== entry.uncompressedSize || crc32(bytes) !== entry.checksum) {
    throw new Error('HKeL XML entry failed ZIP size/CRC verification.')
  }
  const sourceHash = createHash('sha256').update(bytes).digest('hex')
  atomicWriteFile(bytesPath, bytes)
  atomicWriteFile(metadataPath, Buffer.from(`${JSON.stringify({ archiveHash, entryName, sourceHash })}\n`, 'utf8'))
  return { bytes, sourceHash, cacheHit: false }
}

module.exports = { crc32, normalizeEntryName, parseCentralDirectory, parseEndOfCentralDirectory, readRemoteZipEntry }
