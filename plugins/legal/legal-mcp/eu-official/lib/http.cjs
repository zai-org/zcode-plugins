'use strict'

const { createHash } = require('node:crypto')

const DEFAULT_TIMEOUT_MS = 15_000
// 检索与轻量 HTML 请求继续快速失败；法规正文和 PDF 可能由官方站点低速流式返回，
// 需要独立预算。调用方仍必须同时设置字节上限，避免延长超时后放大资源占用。
const OFFICIAL_DOCUMENT_TIMEOUT_MS = 60_000
const MAX_REDIRECTS = 5
const MAX_TEXT_BYTES = 4 * 1024 * 1024

async function cancelResponseBody(response) {
  try { await response?.body?.cancel() } catch {}
}

function assertAllowedUrl(value, allowedHosts) {
  const url = value instanceof URL ? value : new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.port) {
    throw new Error('Official source URL must use HTTPS without credentials or a custom port.')
  }
  if (!allowedHosts.has(url.hostname.toLowerCase())) {
    throw new Error(`Official source host is not allowed: ${url.hostname}`)
  }
  return url
}

/**
 * 每次跳转都重新校验 host。CELLAR 当前会返回同域 http Location，因此仅允许把这个
 * 同域 Location 升级回 HTTPS；任何跨域、降级或携带凭据的跳转都不会被跟随。
 */
async function fetchOfficial(input, options) {
  const fetchImpl = options.fetchImpl || fetch
  let url = assertAllowedUrl(input, options.allowedHosts)
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options.timeoutMs || DEFAULT_TIMEOUT_MS)
    let response
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers: options.headers,
        redirect: 'manual',
        signal: controller.signal
      })
    } catch (error) {
      clearTimeout(timer)
      throw error
    }
    if (response.status >= 300 && response.status < 400) {
      clearTimeout(timer)
      // manual redirect 和错误响应都不会交给调用方消费。主动取消响应体，避免连接一直
      // 占用到 GC；取消失败不覆盖真正的协议错误或重定向判断。
      await cancelResponseBody(response)
      const location = response.headers.get('location')
      if (!location || redirects === MAX_REDIRECTS) throw new Error('Official source redirect is invalid or excessive.')
      const next = new URL(location, url)
      if (next.protocol === 'http:' && next.hostname.toLowerCase() === url.hostname.toLowerCase()) {
        next.protocol = 'https:'
      }
      url = assertAllowedUrl(next, options.allowedHosts)
      continue
    }
    if (!response.ok) {
      clearTimeout(timer)
      await cancelResponseBody(response)
      throw new Error(`Official source returned HTTP ${response.status}.`)
    }
    return {
      response,
      finalUrl: url.toString(),
      // 保持超时覆盖响应正文读取，而不只覆盖响应头。调用方必须在消费完成后清理。
      // 调用方无论成功还是失败都执行 cleanup。正常读完时 cancel 是无操作；Content-Type
      // 不兼容、Content-Length 超限等提前失败路径则主动释放响应体，避免连接滞留到 GC。
      cleanup: async () => {
        clearTimeout(timer)
        await cancelResponseBody(response)
      }
    }
  }
  throw new Error('Official source redirect is excessive.')
}

async function readLimitedBytes(response, maxBytes) {
  const contentLength = Number(response.headers.get('content-length') || 0)
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error(`Official source response exceeds ${maxBytes} bytes.`)
  }
  if (!response.body) return Buffer.alloc(0)
  const chunks = []
  let total = 0
  for await (const chunk of response.body) {
    const bytes = Buffer.from(chunk)
    total += bytes.length
    if (total > maxBytes) throw new Error(`Official source response exceeds ${maxBytes} bytes.`)
    chunks.push(bytes)
  }
  return Buffer.concat(chunks)
}

async function fetchOfficialText(input, options) {
  const { response, finalUrl, cleanup } = await fetchOfficial(input, options)
  try {
    const contentType = (response.headers.get('content-type') || '').toLowerCase()
    if (!options.contentTypes.some((expected) => contentType.includes(expected))) {
      throw new Error(`Official source returned unexpected Content-Type: ${contentType || '<missing>'}.`)
    }
    const bytes = await readLimitedBytes(response, options.maxBytes || MAX_TEXT_BYTES)
    return { text: bytes.toString('utf8'), finalUrl, contentType }
  } finally {
    await cleanup()
  }
}

function decodeHtmlEntities(value) {
  const named = {
    amp: '&', apos: "'", gt: '>', lt: '<', nbsp: ' ', quot: '"'
  }
  return String(value || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    if (entity[0] === '#') {
      const codePoint = entity[1].toLowerCase() === 'x'
        ? Number.parseInt(entity.slice(2), 16)
        : Number.parseInt(entity.slice(1), 10)
      return Number.isSafeInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : match
    }
    return named[entity.toLowerCase()] ?? match
  })
}

function htmlToText(html) {
  return decodeHtmlEntities(String(html || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(?:p|div|section|article|h[1-6]|li|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[\t\f\v ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function encodeOpaqueId(domain, value) {
  const payload = Buffer.from(String(value), 'utf8').toString('base64url')
  const checksum = createHash('sha256').update(`${domain}\0${payload}`).digest('hex').slice(0, 24)
  return `${payload}.${checksum}`
}

function decodeOpaqueId(domain, token, field) {
  if (typeof token !== 'string' || token.length > 2048 || !/^[A-Za-z0-9_-]+\.[a-f0-9]{24}$/.test(token)) {
    throw new Error(`${field} must be an identifier returned by the previous tool call.`)
  }
  const [payload, checksum] = token.split('.')
  const expected = createHash('sha256').update(`${domain}\0${payload}`).digest('hex').slice(0, 24)
  if (checksum !== expected) throw new Error(`${field} has an invalid checksum.`)
  const value = Buffer.from(payload, 'base64url').toString('utf8')
  if (!value) throw new Error(`${field} is empty.`)
  return value
}

// 翻页游标要由模型原样抄回，长 base64 串会被抄错一个字符；所以游标里只放位置数字，
// 文档身份与 source hash 由服务端每次重新取得，只参与校验、不进游标。
function positionChecksum(domain, identity, positions) {
  const fields = Object.keys(identity).sort().map((key) => `${key}=${identity[key]}`).join('\0')
  return createHash('sha256').update(`${domain}\0${fields}\0${positions.join('-')}`).digest('hex').slice(0, 12)
}

function encodePositionCursor(domain, identity, positions) {
  return `${positions.join('-')}.${positionChecksum(domain, identity, positions)}`
}

function decodePositionCursor(domain, token, identity, count, label) {
  const pattern = new RegExp(`^(\\d{1,12}(?:-\\d{1,12}){${count - 1}})\\.([a-f0-9]{12})$`)
  const match = typeof token === 'string' ? pattern.exec(token.trim()) : null
  if (!match) throw new Error(`cursor must be the exact nextCursor returned by the previous ${label} call.`)
  const positions = match[1].split('-').map(Number)
  if (positionChecksum(domain, identity, positions) !== match[2]) {
    throw new Error(`${label} cursor does not match this source document. Call the tool again without cursor and page forward from the new nextCursor.`)
  }
  return positions
}

function sourceHash(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

/** 按 UTF-8 字节预算切片，避免中文、日文等多字节正文突破 mcporter 的序列化上限。 */
function sliceUtf8(value, start, maxBytes) {
  const text = String(value || '')
  let low = start
  let high = text.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (Buffer.byteLength(text.slice(start, middle), 'utf8') <= maxBytes) low = middle
    else high = middle - 1
  }
  // 不在 UTF-16 代理对中间截断，防止 JSON 序列化时引入替换字符。
  if (low > start && low < text.length && /[\uD800-\uDBFF]/.test(text[low - 1])) low -= 1
  return { text: text.slice(start, low), end: low }
}

module.exports = {
  OFFICIAL_DOCUMENT_TIMEOUT_MS,
  decodeHtmlEntities,
  decodeOpaqueId,
  decodePositionCursor,
  encodeOpaqueId,
  encodePositionCursor,
  fetchOfficial,
  fetchOfficialText,
  htmlToText,
  readLimitedBytes,
  sliceUtf8,
  sourceHash
}
