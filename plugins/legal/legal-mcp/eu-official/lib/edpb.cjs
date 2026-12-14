'use strict'

const {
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
} = require('./http.cjs')

const EDPB_HOSTS = new Set(['www.edpb.europa.eu'])
const EDPB_BASE_URL = 'https://www.edpb.europa.eu'
const DOCUMENT_PATH_PATTERN = /^\/documents\/[a-z0-9/_-]+_en$/
const ATTACHMENT_PATH_PATTERN = /^\/(?:system\/files|sites\/default\/files)\/[a-z0-9/_.%-]+\.pdf$/i
const MAX_PDF_BYTES = 20 * 1024 * 1024
const MAX_RESULT_TEXT_BYTES = 24 * 1024
const MAX_ATTACHMENTS_PER_PAGE = 10
let pdfEnginePromise

function extractAttribute(tag, name) {
  const match = String(tag).match(new RegExp(`\\b${name}=["']([^"']+)["']`, 'i'))
  return match ? decodeHtmlEntities(match[1]) : null
}

function extractFirst(html, pattern) {
  const match = String(html).match(pattern)
  return match ? htmlToText(match[1]) : null
}

function parseDocumentCards(html) {
  const rows = String(html).match(/<div class="view-documents-overview-documents__row">[\s\S]*?(?=<div class="view-documents-overview-documents__row">|<nav class="pager|$)/g) || []
  return rows.flatMap((row) => {
    const anchor = row.match(/<a\b[^>]*class="document-card__link"[^>]*>/i)?.[0]
    const path = anchor && extractAttribute(anchor, 'href')
    if (!path || path.length > 512 || !DOCUMENT_PATH_PATTERN.test(path)) return []
    return [{
      document_id: encodeOpaqueId('edpb-document-v1', path),
      title: extractFirst(row, /<div class="document-card__title">([\s\S]*?)<\/div>/i)?.slice(0, 2_000) || null,
      document_type: extractFirst(row, /<div class="document-card__type">([\s\S]*?)<\/div>/i)?.slice(0, 256) || null,
      date: extractFirst(row, /<time\b[^>]*datetime="([^"]+)"/i)?.slice(0, 64) || null,
      source_url: `${EDPB_BASE_URL}${path}`
    }]
  }).slice(0, 20)
}

async function searchEdpbDocuments(input, deps = {}) {
  const url = new URL('/documents_en', EDPB_BASE_URL)
  url.searchParams.set('keys', String(input.query || '').trim())
  if (input.page) url.searchParams.set('page', String(input.page))
  const { text } = await fetchOfficialText(url, {
    allowedHosts: EDPB_HOSTS,
    contentTypes: ['text/html'],
    headers: { Accept: 'text/html' },
    maxBytes: 4 * 1024 * 1024,
    fetchImpl: deps.fetchImpl
  })
  const results = parseDocumentCards(text)
  const reportedCount = Number.parseInt(
    text.match(/<div\s+role="status">\s*([0-9]+)\s+items?<\/div>/i)?.[1] || '0',
    10
  )
  if (reportedCount > 0 && results.length === 0) {
    throw new Error('EDPB document listing structure is incompatible with the installed parser.')
  }
  return {
    ok: true,
    source: 'EDPB',
    query: input.query,
    page: input.page || 0,
    returned: results.length,
    next_page: results.length > 0 ? (input.page || 0) + 1 : null,
    results
  }
}

function parseAttachments(html) {
  const anchors = String(html).match(/<a\b[^>]*href=["'][^"']+\.pdf(?:\?[^"']*)?["'][^>]*>[\s\S]*?<\/a>/gi) || []
  const seen = new Set()
  return anchors.flatMap((anchor) => {
    const href = extractAttribute(anchor, 'href')
    if (!href) return []
    let url
    try { url = new URL(href, EDPB_BASE_URL) } catch { return [] }
    if (url.hostname !== 'www.edpb.europa.eu'
      || url.pathname.length > 512
      || !ATTACHMENT_PATH_PATTERN.test(url.pathname)) return []
    if (seen.has(url.pathname)) return []
    seen.add(url.pathname)
    return [{
      attachment_id: encodeOpaqueId('edpb-attachment-v1', url.pathname),
      title: htmlToText(anchor).slice(0, 512),
      content_type: 'application/pdf',
      source_url: `${EDPB_BASE_URL}${url.pathname}`
    }]
  })
}

function decodeDocumentPath(documentId) {
  const path = decodeOpaqueId('edpb-document-v1', documentId, 'document_id')
  if (!DOCUMENT_PATH_PATTERN.test(path)) throw new Error('document_id is not an EDPB English document identifier.')
  return path
}

function decodeAttachmentPath(attachmentId) {
  const path = decodeOpaqueId('edpb-attachment-v1', attachmentId, 'attachment_id')
  if (!ATTACHMENT_PATH_PATTERN.test(path)) throw new Error('attachment_id is not an EDPB PDF identifier.')
  return path
}

async function getPdfEngine() {
  if (!pdfEnginePromise) {
    pdfEnginePromise = import('../vendor/clawpdf/dist/index.js').then(({ createEngine }) => createEngine())
      .catch((error) => {
        pdfEnginePromise = undefined
        throw error
      })
  }
  return pdfEnginePromise
}

function readPdfCursor(cursor, expected) {
  if (!cursor) return { page: 1, charOffset: 0, ocrRequired: false }
  const [page, charOffset, ocrFlag] = decodePositionCursor('edpb-pdf-cursor-v2', cursor, expected, 3, 'EDPB PDF')
  if (page < 1 || ocrFlag > 1) throw new Error('EDPB PDF cursor is invalid.')
  return { page, charOffset, ocrRequired: ocrFlag === 1 }
}

function readDetailCursor(cursor, expected) {
  if (!cursor) return { textOffset: 0, attachmentOffset: 0 }
  const [textOffset, attachmentOffset] = decodePositionCursor('edpb-detail-cursor-v2', cursor, expected, 2, 'EDPB detail')
  return { textOffset, attachmentOffset }
}

async function extractPdfAttachment(attachmentPath, input, deps) {
  const { response, finalUrl, cleanup } = await fetchOfficial(`${EDPB_BASE_URL}${attachmentPath}`, {
    allowedHosts: EDPB_HOSTS,
    headers: { Accept: 'application/pdf' },
    // PDF 体积和官方出口速度都明显高于详情 HTML；只为附件下载使用长预算，
    // 并继续由 20 MB 上限、host allowlist 和响应类型校验共同限制边界。
    timeoutMs: OFFICIAL_DOCUMENT_TIMEOUT_MS,
    fetchImpl: deps.fetchImpl
  })
  let bytes
  try {
    const contentType = (response.headers.get('content-type') || '').toLowerCase()
    if (!contentType.includes('application/pdf')) {
      throw new Error(`EDPB attachment returned unexpected Content-Type: ${contentType || '<missing>'}.`)
    }
    bytes = await readLimitedBytes(response, MAX_PDF_BYTES)
  } finally {
    await cleanup()
  }
  if (bytes.length < 5 || bytes.subarray(0, 5).toString('ascii') !== '%PDF-') {
    throw new Error('EDPB attachment does not contain a valid PDF signature.')
  }
  const hash = sourceHash(bytes)
  const cursor = readPdfCursor(input.cursor, { attachmentPath, sourceHash: hash })
  // 测试可注入最小 PdfEngine 替身；生产始终复用随 EU bundle 发布的 clawpdf 引擎。
  const engine = deps.pdfEngine || await getPdfEngine()
  const pdf = await engine.open(bytes)
  try {
    if (cursor.page > pdf.pageCount) throw new Error('EDPB PDF cursor is outside the current attachment.')
    const maxPages = input.max_pages || 20
    const endPage = Math.min(pdf.pageCount, cursor.page + maxPages - 1)
    const chunks = []
    // 缺页明细只描述本次范围，避免数百页扫描 PDF 把完整页码数组累计进 2048 字符游标。
    // 游标只携带累计布尔状态，使最后一页仍能准确报告此前存在 OCR 缺口。
    const pagesWithoutText = new Set()
    let nextPage = cursor.page
    let nextCharOffset = cursor.charOffset
    let remainingBytes = MAX_RESULT_TEXT_BYTES
    for (let page = cursor.page; page <= endPage && remainingBytes > 0; page += 1) {
      const pageText = pdf.page(page).text()
      const start = page === cursor.page ? cursor.charOffset : 0
      if (start > pageText.length) throw new Error('EDPB PDF cursor is outside the current page.')
      const available = pageText.slice(start)
      if (start === 0 && !pageText.trim()) pagesWithoutText.add(page)
      const selectedPage = sliceUtf8(available, 0, remainingBytes)
      const selected = selectedPage.text
      chunks.push(selected)
      remainingBytes -= Buffer.byteLength(selected, 'utf8')
      if (selected.length < available.length) {
        nextPage = page
        nextCharOffset = start + selected.length
        break
      }
      nextPage = page + 1
      nextCharOffset = 0
    }
    const text = chunks.join('\n\n').trim()
    const missingTextPages = [...pagesWithoutText].sort((left, right) => left - right)
    if (!text) {
      const paginationComplete = endPage >= pdf.pageCount
      const nextCursor = paginationComplete
        ? null
        : encodePositionCursor('edpb-pdf-cursor-v2', { attachmentPath, sourceHash: hash }, [endPage + 1, 0, 1])
      return {
        ok: false,
        source: 'EDPB',
        attachment_id: input.attachment_id,
        source_url: finalUrl,
        sourceHash: hash,
        pageRange: { start: cursor.page, end: endPage, total: pdf.pageCount },
        text: '',
        nextCursor,
        contentComplete: false,
        paginationComplete,
        ocrRequired: true,
        pagesWithoutText: missingTextPages,
        extractionMode: 'text-layer'
      }
    }
    const paginationComplete = nextPage > pdf.pageCount
    const nextCursor = paginationComplete
      ? null
      : encodePositionCursor('edpb-pdf-cursor-v2', { attachmentPath, sourceHash: hash },
          [nextPage, nextCharOffset, cursor.ocrRequired || missingTextPages.length > 0 ? 1 : 0])
    const ocrRequired = cursor.ocrRequired || missingTextPages.length > 0
    return {
      ok: true,
      source: 'EDPB',
      attachment_id: input.attachment_id,
      source_url: finalUrl,
      sourceHash: hash,
      pageRange: { start: cursor.page, end: Math.min(endPage, Math.max(cursor.page, nextPage - (nextCharOffset === 0 ? 1 : 0))), total: pdf.pageCount },
      text,
      nextCursor,
      contentComplete: paginationComplete && !ocrRequired,
      paginationComplete,
      ocrRequired,
      pagesWithoutText: missingTextPages,
      extractionMode: 'text-layer'
    }
  } finally {
    pdf.destroy()
  }
}

async function getEdpbDocument(input, deps = {}) {
  const documentPath = decodeDocumentPath(input.document_id)
  const { text: html, finalUrl } = await fetchOfficialText(`${EDPB_BASE_URL}${documentPath}`, {
    allowedHosts: EDPB_HOSTS,
    contentTypes: ['text/html'],
    headers: { Accept: 'text/html' },
    maxBytes: 4 * 1024 * 1024,
    fetchImpl: deps.fetchImpl
  })
  const allAttachments = parseAttachments(html)
  if (input.attachment_id) {
    const attachmentPath = decodeAttachmentPath(input.attachment_id)
    if (!allAttachments.some((item) => decodeAttachmentPath(item.attachment_id) === attachmentPath)) {
      throw new Error('attachment_id does not belong to this EDPB document.')
    }
    return extractPdfAttachment(attachmentPath, input, deps)
  }
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] || html
  const completeBodyText = htmlToText(main)
  const title = extractFirst(html, /<h1\b[^>]*>([\s\S]*?)<\/h1>/i)
  if (!title || !completeBodyText) {
    throw new Error('EDPB document detail structure is incompatible with the installed parser.')
  }
  const hash = sourceHash(Buffer.from(html, 'utf8'))
  const cursor = readDetailCursor(input.cursor, { documentPath, sourceHash: hash })
  if (cursor.textOffset > completeBodyText.length || cursor.attachmentOffset > allAttachments.length) {
    throw new Error('EDPB detail cursor is outside the current document.')
  }
  const bodyPage = sliceUtf8(completeBodyText, cursor.textOffset, MAX_RESULT_TEXT_BYTES)
  const bodyText = bodyPage.text
  const attachmentEnd = Math.min(
    allAttachments.length,
    cursor.attachmentOffset + MAX_ATTACHMENTS_PER_PAGE
  )
  const attachments = allAttachments.slice(cursor.attachmentOffset, attachmentEnd)
  const textComplete = bodyPage.end === completeBodyText.length
  const attachmentsComplete = attachmentEnd === allAttachments.length
  const contentComplete = textComplete && attachmentsComplete
  const nextCursor = contentComplete
    ? null
    : encodePositionCursor('edpb-detail-cursor-v2', { documentPath, sourceHash: hash }, [bodyPage.end, attachmentEnd])
  return {
    ok: true,
    source: 'EDPB',
    document_id: input.document_id,
    // 列表、正文和附件都已有独立预算；详情页元数据也必须限长，避免上游结构漂移把
    // 整段页面吸进标题/日期后触发 MCP 结果总上限，导致本可用正文一起丢失。
    title: title.slice(0, 2_000),
    date: extractFirst(html, /<time\b[^>]*datetime="([^"]+)"/i)?.slice(0, 64) || null,
    source_url: finalUrl,
    sourceHash: hash,
    textRange: { start: cursor.textOffset, end: bodyPage.end, total: completeBodyText.length },
    text: bodyText,
    attachments,
    attachmentRange: { start: cursor.attachmentOffset, end: attachmentEnd, total: allAttachments.length },
    nextCursor,
    attachmentsTruncated: !attachmentsComplete,
    contentComplete,
    textTruncated: !textComplete,
    extractionMode: 'html-text'
  }
}

module.exports = {
  getEdpbDocument,
  parseAttachments,
  parseDocumentCards,
  searchEdpbDocuments
}
