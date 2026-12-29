'use strict'

const { createHash } = require('node:crypto')

// 游标要由模型原样抄回，长 base64 串会被抄错一个字符；所以游标里只放偏移量，
// 工具、文档身份和 source hash 由服务端每次重新取得，只参与校验、不进游标。
function checksum(identity, offset) {
  const fields = Object.keys(identity).sort().map((key) => `${key}=${identity[key]}`).join('\0')
  return createHash('sha256').update(`legal-hk-official-cursor-v2\0${fields}\0${offset}`).digest('hex').slice(0, 12)
}

function encodeCursor({ offset, ...identity }) {
  return `${offset}.${checksum(identity, offset)}`
}

/** cursor 同时绑定工具、文档身份和 source hash，源文件更新后旧游标必须失效。 */
function decodeCursor(token, expected) {
  if (!token) return 0
  const match = typeof token === 'string' ? /^(\d{1,12})\.([a-f0-9]{12})$/.exec(token.trim()) : null
  if (!match) throw new Error('cursor must be the exact nextCursor returned by the previous call, e.g. "10533.1a2b3c4d5e6f".')
  const offset = Number(match[1])
  if (checksum(expected, offset) !== match[2]) {
    throw new Error('Hong Kong Legal cursor does not match this source document. Call the tool again without cursor and page forward from the new nextCursor.')
  }
  return offset
}

module.exports = { decodeCursor, encodeCursor }
