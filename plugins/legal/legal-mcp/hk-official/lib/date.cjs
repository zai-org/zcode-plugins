'use strict'

/**
 * 严格解析 MCP 对外暴露的公历日期。
 *
 * Date.parse 会把 2026-02-31 等非法日期自动滚动到下个月，不能用于法律版本选择。
 * 这里显式校验年月日，返回值仍保持 YYYY-MM-DD，便于后续进行稳定的字典序比较。
 */
function parseStrictDate(value, field, options = {}) {
  if (value === undefined && options.optional) return null
  if (typeof value !== 'string') throw new Error(`${field} must use YYYY-MM-DD.`)
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) throw new Error(`${field} must use YYYY-MM-DD.`)

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1]) {
    throw new Error(`${field} must be a valid calendar date in YYYY-MM-DD.`)
  }
  return value
}

/** 日期字符串已标准化为 YYYY-MM-DD，因此字典序与时间先后顺序一致。 */
function assertDateRange(dateFrom, dateTo, fromField = 'date_from', toField = 'date_to') {
  if (dateFrom && dateTo && dateFrom > dateTo) {
    throw new Error(`${fromField} must not be later than ${toField}.`)
  }
}

module.exports = { assertDateRange, parseStrictDate }
