import { createHash, randomBytes } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { MailError, domainOf, normalizeEmail } from "./providers.mjs";
import { LIMITS } from "./safety.mjs";

const CHARSET_ALIASES = new Map([
  ["gb2312", "gb18030"],
  ["gbk", "gb18030"],
  ["cp936", "gb18030"],
  ["ms936", "gb18030"],
  ["x-gbk", "gb18030"],
  ["gb_2312", "gb18030"],
  ["gb_2312-80", "gb18030"],
  ["csgb2312", "gb18030"],
  ["euc-cn", "gb18030"],
  ["cn-gb", "gb18030"],
  ["gb18030", "gb18030"],
  ["big5", "big5"],
  ["big5-hkscs", "big5"],
  ["csbig5", "big5"],
  ["x-big5", "big5"],
  ["utf8", "utf-8"],
  ["utf-8", "utf-8"],
  ["us-ascii", "iso-8859-1"],
  ["ascii", "iso-8859-1"],
  ["latin1", "iso-8859-1"],
  ["iso8859-1", "iso-8859-1"],
  ["iso-8859-1", "iso-8859-1"],
  ["windows-1252", "windows-1252"],
  ["cp1252", "windows-1252"],
]);

function normalizeCharset(raw) {
  if (!raw) return "";
  const cleaned = String(raw).trim().replace(/^["']|["']$/g, "").toLowerCase();
  return CHARSET_ALIASES.get(cleaned) || cleaned;
}

function tryDecode(bytes, charset, fatal = true) {
  try {
    return new TextDecoder(charset, { fatal }).decode(bytes);
  } catch {
    return null;
  }
}

export function decodeBytesWithCharset(bytes, declaredCharset = "") {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (!buf.length) return "";
  const norm = normalizeCharset(declaredCharset);
  const isLatinLike = norm === "iso-8859-1" || norm === "windows-1252";

  if (norm && !isLatinLike) {
    const decoded = tryDecode(buf, norm, true);
    if (decoded !== null) return decoded;
  }
  const asUtf8 = tryDecode(buf, "utf-8", true);
  if (asUtf8 !== null) return asUtf8;

  const asGb = tryDecode(buf, "gb18030", true);
  if (asGb !== null) return asGb;

  if (norm) {
    const fallbackDeclared = tryDecode(buf, norm, false);
    if (fallbackDeclared !== null) return fallbackDeclared;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(buf);
}

export function decodeQuotedPrintable(input, isHeaderQ = false) {
  const str = Buffer.isBuffer(input) ? input.toString("latin1") : String(input);
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (isHeaderQ && ch === "_") {
      bytes.push(0x20);
      continue;
    }
    if (ch === "=") {
      if (!isHeaderQ && str[i + 1] === "\r" && str[i + 2] === "\n") {
        i += 2;
        continue;
      }
      if (!isHeaderQ && str[i + 1] === "\n") {
        i += 1;
        continue;
      }
      const hex = str.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    bytes.push(str.charCodeAt(i) & 0xff);
  }
  return Buffer.from(bytes);
}

const RFC2047_TOKEN_RE = /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g;

export function decodeRfc2047(raw) {
  if (!raw) return "";
  let str = String(raw);
  // Collapse whitespace between adjacent encoded-words per RFC 2047 Section 6.2
  str = str.replace(/(\?=\s+)(?==\?[^?]+\?[bBqQ]\?[^?]*\?=)/g, "?=");

  // Recover raw 8-bit header strings (common in legacy Chinese mailers) if no encoded-word is present
  if (!RFC2047_TOKEN_RE.test(str) && /[\x80-\xff]/.test(str)) {
    return decodeBytesWithCharset(Buffer.from(str, "latin1"));
  }
  RFC2047_TOKEN_RE.lastIndex = 0;

  return str.replace(RFC2047_TOKEN_RE, (match, charset, encoding, payload) => {
    try {
      const bytes =
        encoding.toUpperCase() === "B"
          ? Buffer.from(payload.replace(/\s+/g, ""), "base64")
          : decodeQuotedPrintable(payload, true);
      return decodeBytesWithCharset(bytes, charset);
    } catch {
      return match;
    }
  });
}

export function encodeRfc2047(text) {
  const value = String(text ?? "").replace(/[\r\n]+/g, " ").trim();
  if (!value) return "";
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  // Split UTF-8 chunks so each encoded-word stays well under 75 chars
  const chunks = [];
  let current = "";
  for (const ch of value) {
    const next = current + ch;
    if (Buffer.byteLength(next, "utf8") > 36) {
      chunks.push(`=?UTF-8?B?${Buffer.from(current, "utf8").toString("base64")}?=`);
      current = ch;
    } else {
      current = next;
    }
  }
  if (current) {
    chunks.push(`=?UTF-8?B?${Buffer.from(current, "utf8").toString("base64")}?=`);
  }
  return chunks.join("\r\n ");
}

export function parseHeaders(headerRaw) {
  const text = Buffer.isBuffer(headerRaw) ? headerRaw.toString("latin1") : String(headerRaw || "");
  const unfolded = text.replace(/\r?\n[ \t]+/g, " ");
  const lines = unfolded.split(/\r?\n/);
  const map = new Map();

  for (const line of lines) {
    if (!line.trim()) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(val);
  }
  return map;
}

export function getHeader(headers, name) {
  const vals = headers.get(name.toLowerCase());
  return vals && vals.length ? vals[0] : "";
}

export function getDecodedHeader(headers, name) {
  return decodeRfc2047(getHeader(headers, name));
}

export function parseAddressList(raw) {
  const decoded = decodeRfc2047(raw || "");
  if (!decoded.trim()) return [];

  const parts = [];
  let current = "";
  let inQuotes = false;
  let angleDepth = 0;

  for (let i = 0; i < decoded.length; i++) {
    const ch = decoded[i];
    if (ch === "\\" && inQuotes && i + 1 < decoded.length) {
      current += ch + decoded[i + 1];
      i++;
      continue;
    }
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch === "<") angleDepth++;
    else if (!inQuotes && ch === ">") angleDepth = Math.max(0, angleDepth - 1);
    else if (!inQuotes && angleDepth === 0 && ch === ",") {
      if (current.trim()) parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());

  return parts.map((item) => {
    const angleMatch = item.match(/^(.*?)<\s*([^<>\s]+@[^<>\s]+)\s*>$/);
    if (angleMatch) {
      const name = angleMatch[1].trim().replace(/^["']|["']$/g, "");
      const address = angleMatch[2].trim().toLowerCase();
      return { name, address, raw: item };
    }
    const bareMatch = item.match(/([^\s<>",;]+@[^\s<>",;]+)/);
    const address = bareMatch ? bareMatch[1].toLowerCase() : item.toLowerCase();
    return { name: "", address, raw: item };
  });
}

function parseParams(headerVal) {
  const raw = String(headerVal || "");
  const segments = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\\" && inQuotes && i + 1 < raw.length) {
      current += ch + raw[i + 1];
      i++;
      continue;
    }
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch === ";") {
      segments.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());

  const main = (segments.shift() || "").toLowerCase();
  const params = {};
  const continuations = new Map();

  for (const seg of segments) {
    const eq = seg.indexOf("=");
    if (eq <= 0) continue;
    const rawKey = seg.slice(0, eq).trim().toLowerCase();
    let val = seg.slice(eq + 1).trim();
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = val.slice(1, -1).replace(/\\(.)/g, "$1");
    }

    const contMatch = rawKey.match(/^([^*]+)\*(\d+)(\*?)$/);
    if (contMatch) {
      const baseKey = contMatch[1];
      const idx = Number(contMatch[2]);
      const encoded = contMatch[3] === "*";
      if (!continuations.has(baseKey)) continuations.set(baseKey, []);
      continuations.get(baseKey).push({ idx, val, encoded });
    } else if (rawKey.endsWith("*")) {
      const baseKey = rawKey.slice(0, -1);
      params[baseKey] = decodeRfc2231Value(val);
    } else {
      params[rawKey] = decodeRfc2047(val);
    }
  }

  for (const [baseKey, chunks] of continuations.entries()) {
    chunks.sort((a, b) => a.idx - b.idx);
    const joined = chunks.map((c) => c.val).join("");
    const anyEncoded = chunks.some((c) => c.encoded);
    params[baseKey] = anyEncoded ? decodeRfc2231Value(joined) : decodeRfc2047(joined);
  }

  return { main, params };
}

function decodeRfc2231Value(raw) {
  const parts = String(raw || "").split("'");
  if (parts.length < 3) return decodeRfc2047(raw);
  const charset = parts[0] || "utf-8";
  const encodedText = parts.slice(2).join("'");
  const bytes = [];
  for (let i = 0; i < encodedText.length; i++) {
    if (encodedText[i] === "%" && /^[0-9A-Fa-f]{2}$/.test(encodedText.slice(i + 1, i + 3))) {
      bytes.push(parseInt(encodedText.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(encodedText.charCodeAt(i) & 0xff);
    }
  }
  return decodeBytesWithCharset(Buffer.from(bytes), charset);
}

const NAMED_ENTITIES = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", " "],
  ["mdash", "—"],
  ["ndash", "–"],
  ["copy", "©"],
  ["reg", "®"],
  ["hellip", "…"],
]);

function decodeHtmlEntities(str) {
  return str.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, ent) => {
    if (ent.startsWith("#x") || ent.startsWith("#X")) {
      const cp = parseInt(ent.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : match;
    }
    if (ent.startsWith("#")) {
      const cp = parseInt(ent.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : match;
    }
    return NAMED_ENTITIES.get(ent.toLowerCase()) ?? match;
  });
}

export function htmlToText(html) {
  if (!html) return "";
  let s = String(html);
  if (s.length > LIMITS.MAX_HTML_CHARS) {
    s = s.slice(0, LIMITS.MAX_HTML_CHARS);
  }
  s = s.replace(/<!--[\s\S]*?-->/g, "");
  s = s.replace(/<(script|style|head|svg|noscript|title)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  s = s.replace(/<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi, (_, h1, h2, h3, label) => {
    const href = (h1 || h2 || h3 || "").trim();
    const cleanLabel = decodeHtmlEntities(label.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
    if (!href || href.startsWith("javascript:") || href.startsWith("#")) return cleanLabel;
    if (!cleanLabel || cleanLabel === href) return href;
    return `${cleanLabel} (${href})`;
  });
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<li\b[^>]*>/gi, "\n- ");
  s = s.replace(/<\/(p|div|section|article|header|footer|h[1-6]|tr|li|blockquote|pre)>/gi, "\n");
  s = s.replace(/<(p|div|h[1-6]|tr|hr|blockquote|table)\b[^>]*>/gi, "\n");
  s = s.replace(/<td\b[^>]*>|<th\b[^>]*>/gi, " | ");
  s = s.replace(/<[^>]+>/g, "");
  s = decodeHtmlEntities(s);
  s = s
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return s;
}

function splitHeaderAndBody(rawBuffer) {
  const crlfIdx = rawBuffer.indexOf("\r\n\r\n");
  const lfIdx = rawBuffer.indexOf("\n\n");
  if (crlfIdx >= 0 && (lfIdx < 0 || crlfIdx < lfIdx)) {
    return {
      headerBuf: rawBuffer.subarray(0, crlfIdx),
      bodyBuf: rawBuffer.subarray(crlfIdx + 4),
    };
  }
  if (lfIdx >= 0) {
    return {
      headerBuf: rawBuffer.subarray(0, lfIdx),
      bodyBuf: rawBuffer.subarray(lfIdx + 2),
    };
  }
  return { headerBuf: rawBuffer, bodyBuf: Buffer.alloc(0) };
}

function decodeTransferEncoding(bodyBuf, transferEncoding) {
  const enc = String(transferEncoding || "").trim().toLowerCase();
  if (enc === "base64") {
    const cleaned = bodyBuf.toString("latin1").replace(/[^A-Za-z0-9+/=]/g, "");
    return Buffer.from(cleaned, "base64");
  }
  if (enc === "quoted-printable") {
    return decodeQuotedPrintable(bodyBuf, false);
  }
  return bodyBuf;
}

function splitMultipart(bodyBuf, boundary) {
  const raw = bodyBuf.toString("latin1");
  const delim = `--${boundary}`;
  const parts = [];
  let pos = raw.indexOf(delim);
  if (pos < 0) return parts;

  while (pos >= 0) {
    let start = pos + delim.length;
    if (raw.slice(start, start + 2) === "--") break; // closing boundary
    if (raw.slice(start, start + 2) === "\r\n") start += 2;
    else if (raw[start] === "\n") start += 1;

    const nextIdx = raw.indexOf(`\n${delim}`, start);
    let end;
    if (nextIdx >= 0) {
      end = raw[nextIdx - 1] === "\r" ? nextIdx - 1 : nextIdx;
      parts.push(Buffer.from(raw.slice(start, end), "latin1"));
      pos = nextIdx + 1;
    } else {
      const endAlt = raw.indexOf(delim, start);
      if (endAlt >= 0) {
        parts.push(Buffer.from(raw.slice(start, endAlt), "latin1"));
        pos = endAlt;
      } else {
        parts.push(Buffer.from(raw.slice(start), "latin1"));
        break;
      }
    }
  }
  return parts;
}

export function parseMimeMessage(rawInput) {
  const rawBuf = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(rawInput || "", "utf8");
  const { headerBuf, bodyBuf } = splitHeaderAndBody(rawBuf);
  const headers = parseHeaders(headerBuf);

  const textParts = [];
  const htmlParts = [];
  const attachments = [];

  function walkPart(partHeaders, partBody, depth = 0) {
    if (depth > 12) return;
    const ct = parseParams(getHeader(partHeaders, "content-type") || "text/plain; charset=utf-8");
    const cd = parseParams(getHeader(partHeaders, "content-disposition"));
    const cte = getHeader(partHeaders, "content-transfer-encoding");
    const contentType = ct.main || "text/plain";

    if (contentType.startsWith("multipart/") && ct.params.boundary) {
      const children = splitMultipart(partBody, ct.params.boundary);
      for (const childBuf of children) {
        const split = splitHeaderAndBody(childBuf);
        walkPart(parseHeaders(split.headerBuf), split.bodyBuf, depth + 1);
      }
      return;
    }

    const decodedBytes = decodeTransferEncoding(partBody, cte);
    const filename = cd.params.filename || ct.params.name || "";
    const isAttachment =
      cd.main === "attachment" ||
      Boolean(filename) ||
      (!contentType.startsWith("text/") && contentType !== "message/rfc822");

    if (isAttachment) {
      const fallbackExt = contentType.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "bin";
      attachments.push({
        index: attachments.length,
        filename: filename || `attachment-${attachments.length + 1}.${fallbackExt}`,
        contentType,
        disposition: cd.main || "attachment",
        contentId: getHeader(partHeaders, "content-id").replace(/^<|>$/g, ""),
        size: decodedBytes.length,
        data: decodedBytes,
      });
      return;
    }

    if (contentType === "message/rfc822") {
      attachments.push({
        index: attachments.length,
        filename: filename || `embedded-message-${attachments.length + 1}.eml`,
        contentType,
        disposition: cd.main || "attachment",
        contentId: "",
        size: decodedBytes.length,
        data: decodedBytes,
      });
      return;
    }

    const text = decodeBytesWithCharset(decodedBytes, ct.params.charset || "");
    if (contentType === "text/plain") textParts.push(text);
    else if (contentType === "text/html") htmlParts.push(text);
    else textParts.push(text);
  }

  walkPart(headers, bodyBuf, 0);

  const plainText = textParts.join("\n\n").trim();
  const rawHtml = htmlParts.join("\n\n").trim();
  const bodyText = plainText || htmlToText(rawHtml);

  const referencesRaw = getHeader(headers, "references");
  const references = referencesRaw.match(/<[^<>\s]+>/g) || [];

  return {
    headers,
    subject: getDecodedHeader(headers, "subject"),
    from: parseAddressList(getHeader(headers, "from")),
    to: parseAddressList(getHeader(headers, "to")),
    cc: parseAddressList(getHeader(headers, "cc")),
    bcc: parseAddressList(getHeader(headers, "bcc")),
    replyTo: parseAddressList(getHeader(headers, "reply-to")),
    date: getHeader(headers, "date"),
    messageId: getHeader(headers, "message-id").trim(),
    inReplyTo: getHeader(headers, "in-reply-to").trim(),
    references,
    text: bodyText,
    plainText,
    html: rawHtml,
    bodySource: plainText ? "text/plain" : rawHtml ? "text/html->text" : "empty",
    attachments,
  };
}

const WIN_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

export function safeFilename(name, fallback = "attachment.bin") {
  // Take only the final path segment first so traversal components vanish entirely
  const segments = String(name || "").split(/[\\/]+/).filter(Boolean);
  let cleaned = segments.length ? segments[segments.length - 1] : "";

  cleaned = cleaned
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/[/\\:*?"<>|]/g, "_")
    .replace(/\.{2,}/g, ".")
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, "");

  if (!cleaned) cleaned = fallback;
  if (WIN_RESERVED_RE.test(cleaned)) cleaned = `_${cleaned}`;

  if (cleaned.length > 150) {
    const ext = extname(cleaned).slice(0, 20);
    const stem = cleaned.slice(0, 150 - ext.length);
    cleaned = `${stem}${ext}`;
  }
  return cleaned;
}

const DENIED_DIR_NAMES = new Set([
  ".ssh",
  ".gnupg",
  ".aws",
  ".kube",
  ".docker",
  ".password-store",
  ".netrc",
  ".git-credentials",
  "keychains",
]);

function isSubpath(parent, child) {
  const rel = relative(parent, child);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export async function loadSafeOutgoingAttachment(filePath, allowedRoots = []) {
  if (typeof filePath !== "string" || !filePath.trim()) {
    throw new MailError("INVALID_ATTACHMENT", "Attachment path must be a non-empty string.");
  }
  const trimmed = filePath.trim();
  if (!isAbsolute(trimmed)) {
    throw new MailError("INVALID_ATTACHMENT", `Attachment path must be absolute: ${trimmed}`);
  }
  if (/^\\\\|^\/\//.test(trimmed)) {
    throw new MailError("INVALID_ATTACHMENT", "UNC/network attachment paths are blocked for security.");
  }

  let actual;
  try {
    actual = await realpath(trimmed);
  } catch (err) {
    throw new MailError("INVALID_ATTACHMENT", `Attachment file not found: ${trimmed}`, { cause: err });
  }

  const statInfo = await lstat(actual);
  if (!statInfo.isFile()) {
    throw new MailError("INVALID_ATTACHMENT", `Attachment path is not a regular file: ${trimmed}`);
  }

  const normalizedLower = actual.toLowerCase();
  const segments = normalizedLower.split(/[\\/]+/).filter(Boolean);
  for (const seg of segments) {
    if (DENIED_DIR_NAMES.has(seg)) {
      throw new MailError("INVALID_ATTACHMENT", `Blocked sensitive directory in attachment path: ${seg}`);
    }
  }

  if (process.platform === "win32") {
    // Allow the OS temp directory (agents routinely stage files there); sensitive-name dirs still blocked below.
    let tempReal = "";
    try {
      tempReal = await realpath(tmpdir());
    } catch {
      tempReal = resolve(tmpdir());
    }
    const inTemp = isSubpath(tempReal.toLowerCase(), normalizedLower);

    if (!inTemp) {
      for (const envDir of [process.env.APPDATA, process.env.LOCALAPPDATA, process.env.WINDIR]) {
        if (envDir && isSubpath(resolve(envDir).toLowerCase(), normalizedLower)) {
          throw new MailError("INVALID_ATTACHMENT", "System/AppData directories are blocked for outgoing attachments.");
        }
      }
    }
  } else {
    for (const sysDir of ["/etc", "/proc", "/sys", "/dev"]) {
      if (isSubpath(sysDir, actual)) {
        throw new MailError("INVALID_ATTACHMENT", `System directory ${sysDir} is blocked for outgoing attachments.`);
      }
    }
    const home = homedir();
    const relHome = relative(home, actual);
    if (!relHome.startsWith("..") && relHome.startsWith(".")) {
      throw new MailError("INVALID_ATTACHMENT", "Dotfiles under home directory are blocked for outgoing attachments.");
    }
  }

  if (allowedRoots.length > 0) {
    const resolvedRoots = await Promise.all(
      allowedRoots.map(async (r) => {
        try {
          return await realpath(r);
        } catch {
          return resolve(r);
        }
      }),
    );
    const inAllowed = resolvedRoots.some((root) =>
      process.platform === "win32"
        ? isSubpath(root.toLowerCase(), normalizedLower)
        : isSubpath(root, actual),
    );
    if (!inAllowed) {
      throw new MailError(
        "INVALID_ATTACHMENT",
        `Attachment path is outside NETEASE_MAIL_ATTACHMENT_ROOTS: ${trimmed}`,
      );
    }
  }

  if (statInfo.size > LIMITS.MAX_OUTGOING_ATTACHMENTS_BYTES) {
    throw new MailError(
      "ATTACHMENT_TOO_LARGE",
      `Attachment "${basename(actual)}" exceeds maximum allowed size of ${LIMITS.MAX_OUTGOING_ATTACHMENTS_BYTES} bytes.`,
    );
  }

  const data = await readFile(actual);
  const sha256 = createHash("sha256").update(data).digest("hex");
  const filename = safeFilename(basename(actual));
  return {
    path: actual,
    filename,
    size: data.length,
    sha256,
    contentType: guessMimeType(filename),
    data,
  };
}

const MIME_BY_EXT = new Map([
  [".txt", "text/plain; charset=utf-8"],
  [".md", "text/markdown; charset=utf-8"],
  [".csv", "text/csv; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".pdf", "application/pdf"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".zip", "application/zip"],
  [".docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  [".xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  [".pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
]);

function guessMimeType(filename) {
  return MIME_BY_EXT.get(extname(filename).toLowerCase()) || "application/octet-stream";
}

function wrapBase64(buf) {
  const b64 = buf.toString("base64");
  const lines = [];
  for (let i = 0; i < b64.length; i += 76) {
    lines.push(b64.slice(i, i + 76));
  }
  return lines.join("\r\n");
}

function formatAddressList(list) {
  return list.map((addr) => normalizeEmail(addr)).join(", ");
}

function sanitizeHeaderValue(val) {
  return String(val ?? "").replace(/[\r\n]+/g, " ").trim();
}

export function composeMimeMessage({
  from,
  to = [],
  cc = [],
  bcc = [],
  subject = "",
  text = "",
  html = "",
  inReplyTo = "",
  references = [],
  attachments = [],
  isDraft = false,
}) {
  const fromEmail = normalizeEmail(from);
  const toList = to.map(normalizeEmail);
  const ccList = cc.map(normalizeEmail);
  const bccList = bcc.map(normalizeEmail);

  const msgDomain = domainOf(fromEmail);
  const messageId = `<${Date.now()}.${randomBytes(8).toString("hex")}@${msgDomain}>`;
  const headers = [
    `From: ${fromEmail}`,
    ...(toList.length ? [`To: ${formatAddressList(toList)}`] : []),
    ...(ccList.length ? [`Cc: ${formatAddressList(ccList)}`] : []),
    ...(isDraft && bccList.length ? [`Bcc: ${formatAddressList(bccList)}`] : []),
    `Subject: ${encodeRfc2047(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    `MIME-Version: 1.0`,
  ];

  const cleanInReplyTo = sanitizeHeaderValue(inReplyTo);
  if (cleanInReplyTo) {
    headers.push(`In-Reply-To: ${cleanInReplyTo}`);
  }
  const refChain = [...new Set([...(references || []).map(sanitizeHeaderValue).filter(Boolean), ...(cleanInReplyTo ? [cleanInReplyTo] : [])])];
  if (refChain.length) {
    headers.push(`References: ${refChain.join(" ")}`);
  }

  let bodySection;
  const plainBuf = Buffer.from(String(text || ""), "utf8");
  const hasHtml = Boolean(html && String(html).trim());
  const htmlBuf = hasHtml ? Buffer.from(String(html), "utf8") : null;

  if (hasHtml) {
    const altBoundary = `=_alt_${randomBytes(12).toString("hex")}`;
    const altPart = [
      `--${altBoundary}`,
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      wrapBase64(plainBuf),
      `--${altBoundary}`,
      "Content-Type: text/html; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      wrapBase64(htmlBuf),
      `--${altBoundary}--`,
      "",
    ].join("\r\n");
    bodySection = {
      contentTypeHeader: `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
      bodyText: altPart,
    };
  } else {
    bodySection = {
      contentTypeHeader: "Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64",
      bodyText: wrapBase64(plainBuf) + "\r\n",
    };
  }

  let rawStr;
  if (attachments.length > 0) {
    const mixedBoundary = `=_mix_${randomBytes(12).toString("hex")}`;
    headers.push(`Content-Type: multipart/mixed; boundary="${mixedBoundary}"`);
    const parts = [
      `--${mixedBoundary}`,
      bodySection.contentTypeHeader,
      "",
      bodySection.bodyText,
    ];
    for (const att of attachments) {
      const encodedName = encodeRfc2047(att.filename);
      const rfc2231Name = encodeURIComponent(att.filename);
      parts.push(
        `--${mixedBoundary}`,
        `Content-Type: ${att.contentType}; name="${encodedName}"`,
        `Content-Disposition: attachment; filename="${encodedName}"; filename*=UTF-8''${rfc2231Name}`,
        "Content-Transfer-Encoding: base64",
        "",
        wrapBase64(att.data),
      );
    }
    parts.push(`--${mixedBoundary}--`, "");
    rawStr = `${headers.join("\r\n")}\r\n\r\n${parts.join("\r\n")}`;
  } else {
    headers.push(bodySection.contentTypeHeader);
    rawStr = `${headers.join("\r\n")}\r\n\r\n${bodySection.bodyText}`;
  }

  return {
    messageId,
    raw: Buffer.from(rawStr, "utf8"),
    recipients: [...new Set([...toList, ...ccList, ...bccList])],
  };
}
