'use strict'

// 取全文的结果 → 落盘的原文（写法见 ../../runtime/legal-sources.cjs）。只存第一页。

const PARTIAL_NOTE = '只保存了第一页；全文见原文链接。'

const SOURCES = Object.freeze({
  get_hk_provision(input, result) {
    if (result.text_range && result.text_range.start) return []
    const provision = result.provision ? ` ${result.provision}` : ''
    const keys = [
      result.cap_no && result.provision ? `cap${result.cap_no}-s${result.provision}` : '',
      result.cap_no && result.provision ? `cap.${result.cap_no}-${result.provision}` : '',
      result.cap_no ? `cap${result.cap_no}` : '',
      result.official_url,
      result.title
    ].filter(Boolean)
    return [{
      docKey: `hkel:${result.cap_no}:${result.provision || ''}:${result.language}:${result.version_date}`,
      keys,
      group: 'hk',
      source: '香港电子版法例（HKeL）',
      title: `Cap. ${result.cap_no} ${result.title || ''}${provision}`.trim(),
      url: result.official_url,
      fields: [
        ['语言', result.language || ''],
        ['版本日期', result.version_date || ''],
        ['状态', result.status || '']
      ],
      body: result.text,
      note: result.contentComplete ? undefined : PARTIAL_NOTE
    }]
  }
})

module.exports = { SOURCES }
