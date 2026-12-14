'use strict'

// 取全文的结果 → 落盘的原文（写法见 ../../runtime/legal-sources.cjs）。只存第一页：
// 续页（cursor 往后）的结果不再落盘，文件里注明全文见原文链接。

const FIRST_LINE_CHARS = 120
const PARTIAL_NOTE = '只保存了第一页；全文见原文链接。'

function firstPage(range) {
  return !range || !range.start
}

function firstLine(text) {
  const line = String(text || '').split(/\r?\n/).map((item) => item.trim()).find(Boolean) || ''
  return Array.from(line).slice(0, FIRST_LINE_CHARS).join('')
}

const SOURCES = Object.freeze({
  cellar_get_document(input, result) {
    if (!firstPage(result.textRange)) return []
    return [{
      docKey: result.source_url || `cellar:${result.cellar_id}:${result.language}`,
      keys: [result.cellar_id, result.celex, input && input.celex, result.source_url].filter(Boolean),
      group: 'eu',
      source: 'EUR-Lex（CELLAR）',
      title: firstLine(result.text) || `CELLAR ${result.cellar_id}`,
      url: result.source_url,
      fields: [['语言', result.language]],
      body: result.text,
      note: result.contentComplete ? undefined : PARTIAL_NOTE
    }]
  },
  edpb_get_document(input, result) {
    if (!firstPage(result.textRange) || !firstPage(result.attachmentRange)) return []
    return [{
      docKey: result.source_url || `edpb:${result.document_id}`,
      keys: [result.document_id, result.source_url, result.title].filter(Boolean),
      group: 'eu',
      source: 'EDPB',
      title: result.title || firstLine(result.text),
      url: result.source_url,
      fields: [['日期', result.date || '']],
      body: result.text,
      note: result.textTruncated ? PARTIAL_NOTE : undefined
    }]
  }
})

module.exports = { SOURCES }
