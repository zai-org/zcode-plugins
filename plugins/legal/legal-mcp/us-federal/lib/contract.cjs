'use strict'

// mcporter 的 JSON 输出存在 64 KiB 上限。所有 provider 和 MCP server 必须共同使用
// 这一份预算，避免某个 adapter 单独修改常量后再次产生“子进程成功、JSON 却被截断”的
// 隐蔽故障。额外预留 4 KiB 给 mcporter 自身的 envelope、格式化和换行。
const MAX_MCP_RESULT_BYTES = 60 * 1024
const MAX_ERROR_TEXT_BYTES = 4 * 1024

function serializedJsonBytes(value, field = 'MCP result') {
  const serialized = JSON.stringify(value, null, 2)
  if (typeof serialized !== 'string') {
    throw new Error(`${field} must be JSON-serializable.`)
  }
  return Buffer.byteLength(serialized, 'utf8')
}

/**
 * 按 UTF-8 字节预算裁剪外部或模型可控的错误文本。
 *
 * JavaScript slice 使用 UTF-16 code unit，直接按字符数裁剪既不能控制 UTF-8 字节数，
 * 也可能把代理对拆开。这里用二分查找最大合法前缀，并在边界处回退高代理项。
 */
function truncateUtf8(value, maxBytes = MAX_ERROR_TEXT_BYTES) {
  const text = String(value)
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text

  const suffix = '...[truncated]'
  const contentBudget = Math.max(0, maxBytes - Buffer.byteLength(suffix, 'utf8'))
  let low = 0
  let high = text.length
  let best = 0
  while (low <= high) {
    let midpoint = Math.floor((low + high) / 2)
    if (midpoint > 0
      && midpoint < text.length
      && text.charCodeAt(midpoint - 1) >= 0xD800
      && text.charCodeAt(midpoint - 1) <= 0xDBFF
      && text.charCodeAt(midpoint) >= 0xDC00
      && text.charCodeAt(midpoint) <= 0xDFFF) {
      midpoint -= 1
    }
    if (Buffer.byteLength(text.slice(0, midpoint), 'utf8') <= contentBudget) {
      best = midpoint
      low = midpoint + 1
    } else {
      high = midpoint - 1
    }
  }
  return `${text.slice(0, best)}${suffix}`
}

module.exports = {
  MAX_ERROR_TEXT_BYTES,
  MAX_MCP_RESULT_BYTES,
  serializedJsonBytes,
  truncateUtf8
}
