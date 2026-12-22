'use strict'

const fs = require('node:fs')
const path = require('node:path')
const tls = require('node:tls')

const DEFAULT_TIMEOUT_MS = 20_000

/**
 * 香港立法会 Open Data 站点当前只返回叶子证书，未随 TLS 握手发送香港邮政中间证书。
 * 官方 CA 链与运行时默认 CA 合并，保留其他香港法源的既有信任链。
 * Bun fetch 需要显式 tls.ca；Node 使用独立 MCP 子进程的默认 CA，均保持证书校验。
 */
function configureHongkongPostTls() {
  const caPath = path.resolve(__dirname, '../certs/hongkong-post-chain.pem')
  const hongkongPostCaChain = fs.readFileSync(caPath, 'utf8')
  const defaultCa = typeof tls.getCACertificates === 'function'
    ? tls.getCACertificates('default')
    : Array.isArray(tls.rootCertificates)
      ? tls.rootCertificates
      : []
  const ca = [
    ...defaultCa,
    hongkongPostCaChain,
  ]
  if (process.versions.bun) return { ca, rejectUnauthorized: true }
  if (typeof tls.setDefaultCACertificates === 'function') {
    tls.setDefaultCACertificates(ca)
  }
  return null
}

const fetchTls = configureHongkongPostTls()

function assertOfficialUrl(input, policy) {
  const url = input instanceof URL ? new URL(input.href) : new URL(String(input))
  if (url.protocol !== 'https:' || url.username || url.password || url.port) {
    throw new Error(`${policy.label} URL must use canonical HTTPS without credentials or a custom port.`)
  }
  if (!policy.hosts.includes(url.hostname.toLowerCase())) {
    throw new Error(`${policy.label} URL is outside the official host allowlist.`)
  }
  if (policy.pathPrefixes && !policy.pathPrefixes.some((prefix) => url.pathname.startsWith(prefix))) {
    throw new Error(`${policy.label} URL is outside the official path allowlist.`)
  }
  return url
}

async function readLimitedBytes(response, maxBytes, label) {
  const declared = Number(response.headers.get('content-length') || 0)
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`${label} response exceeds ${maxBytes} bytes.`)
  }
  if (!response.body) return Buffer.alloc(0)
  const chunks = []
  let total = 0
  for await (const chunk of response.body) {
    const bytes = Buffer.from(chunk)
    total += bytes.length
    if (total > maxBytes) throw new Error(`${label} response exceeds ${maxBytes} bytes.`)
    chunks.push(bytes)
  }
  return Buffer.concat(chunks)
}

/**
 * 所有香港法源请求共用这一条安全边界：调用方不能传 URL，重定向的每一跳也必须重新
 * 命中官方 host/path allowlist。超时覆盖响应体读取，提前失败时主动取消流，避免连接池
 * 被半开响应耗尽。
 */
async function fetchOfficialBytes(input, options) {
  const fetchImpl = options.fetchImpl || fetch
  let url = assertOfficialUrl(input, options.policy)
  for (let redirectCount = 0; redirectCount <= 3; redirectCount += 1) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options.timeoutMs || DEFAULT_TIMEOUT_MS)
    let response
    try {
      response = await fetchImpl(url, {
        method: options.method || 'GET',
        headers: options.headers || {},
        redirect: 'manual',
        signal: controller.signal,
        ...(fetchTls ? { tls: fetchTls } : {}),
      })
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location')
        if (!location || redirectCount === 3) throw new Error(`${options.policy.label} redirect is invalid.`)
        url = assertOfficialUrl(new URL(location, url), options.policy)
        try { await response.body?.cancel() } catch {}
        continue
      }
      if (!response.ok) throw new Error(`${options.policy.label} returned HTTP ${response.status}.`)
      const contentType = (response.headers.get('content-type') || '').toLowerCase()
      if (options.contentTypes?.length
        && !options.contentTypes.some((expected) => contentType.includes(expected))) {
        throw new Error(`${options.policy.label} returned unexpected Content-Type: ${contentType || '<missing>'}.`)
      }
      const bytes = options.method === 'HEAD'
        ? Buffer.alloc(0)
        : await readLimitedBytes(response, options.maxBytes, options.policy.label)
      return { bytes, headers: response.headers, status: response.status, url }
    } finally {
      clearTimeout(timer)
      try { await response?.body?.cancel() } catch {}
    }
  }
  throw new Error(`${options.policy.label} exceeded the redirect limit.`)
}

async function fetchOfficialJson(input, options) {
  const result = await fetchOfficialBytes(input, {
    ...options,
    headers: { Accept: 'application/json', ...(options.headers || {}) },
    contentTypes: ['application/json', 'text/json'],
  })
  try {
    return { ...result, data: JSON.parse(result.bytes.toString('utf8')) }
  } catch {
    throw new Error(`${options.policy.label} returned invalid JSON.`)
  }
}

module.exports = { assertOfficialUrl, fetchOfficialBytes, fetchOfficialJson }
