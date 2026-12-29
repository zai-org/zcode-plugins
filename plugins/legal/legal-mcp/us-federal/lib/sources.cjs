'use strict'

// 取全文的结果 → 落盘的原文（写法见 ../../runtime/legal-sources.cjs）。只存第一页。

const PARTIAL_NOTE = '只保存了第一页；全文见原文链接。'
const ECFR_SITE = 'https://www.ecfr.gov'

/** eCFR 给的是 XML：段落换成换行，去掉标签与常见实体。 */
function xmlToText(xml) {
  return String(xml || '')
    .replace(/<\/(P|HEAD|FP|NOTE|EXTRACT|DIV\d*)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

function xmlHeading(xml) {
  const match = /<HEAD>([\s\S]*?)<\/HEAD>/i.exec(String(xml || ''))
  return match ? xmlToText(match[1]) : ''
}

function ecfrDoc(result, current) {
  if (result.xml_range && result.xml_range.start) return []
  const path = `title-${result.title}/section-${result.section}`
  const url = current ? `${ECFR_SITE}/current/${path}` : `${ECFR_SITE}/on/${result.issue_date}/${path}`
  const keys = [
    result.citation,
    result.title && result.section ? `${result.title}-CFR-${result.section}` : '',
    result.title && result.section ? `${result.title} CFR ${result.section}` : '',
    result.section ? `section-${result.section}` : '',
    url
  ].filter(Boolean)
  return [{
    docKey: `${url}@${result.issue_date}`,
    keys,
    group: 'us',
    source: 'eCFR',
    title: xmlHeading(result.xml) || result.citation,
    url,
    fields: [['出处', result.citation || ''], ['版本日期', result.issue_date || '']],
    body: xmlToText(result.xml),
    note: result.xml_truncated ? PARTIAL_NOTE : undefined
  }]
}

const SOURCES = Object.freeze({
  federal_register_get_document(input, result) {
    if (result.full_text_range && result.full_text_range.start) return []
    return [{
      docKey: result.html_url || `federal-register:${result.document_number}`,
      keys: [result.document_number, result.citation, result.html_url].filter(Boolean),
      group: 'us',
      source: 'Federal Register',
      title: result.title || result.document_number,
      url: result.html_url,
      fields: [
        ['文号', result.document_number || ''],
        ['类型', result.type || ''],
        ['出处', result.citation || ''],
        ['发布日期', result.publication_date || ''],
        ['生效日期', result.effective_on || '']
      ],
      body: result.full_text,
      note: result.full_text_truncated ? PARTIAL_NOTE : undefined
    }]
  },
  ecfr_get_section: (input, result) => ecfrDoc(result, true),
  ecfr_get_version: (input, result) => ecfrDoc(result, false)
})

module.exports = { SOURCES, xmlToText }
