'use strict'

// 取全文的结果 → 落盘的原文（写法见 ../../runtime/legal-sources.cjs）。只存第一页。

const PARTIAL_NOTE = '只保存了第一页；全文见原文链接。'

const SOURCES = Object.freeze({
  egov_get_law(input, result) {
    if (result.textRange && result.textRange.start) return []
    return [{
      docKey: result.source_url || `egov:${result.law_id}`,
      keys: [result.law_id, result.law_number, result.revision_id, result.source_url, result.title].filter(Boolean),
      group: 'jp',
      source: 'e-Gov 法令検索',
      title: result.title || result.law_number || result.law_id,
      url: result.source_url,
      fields: [
        ['法令番号', result.law_number || ''],
        ['公布日', result.promulgation_date || ''],
        ['施行日', result.effective_date || '']
      ],
      body: result.text,
      note: result.contentComplete ? undefined : PARTIAL_NOTE
    }]
  }
})

module.exports = { SOURCES }
