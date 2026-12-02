import { createHash } from "node:crypto";
import { mkdir, open, realpath } from "node:fs/promises";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { loadRuntimeConfig, selectAccount } from "./config.mjs";
import { decodeMessageRef, encodeMessageRef } from "./ids.mjs";
import { ImapPool, decodeMutf7, encodeMutf7 } from "./imap.mjs";
import {
  composeMimeMessage,
  getDecodedHeader,
  getHeader,
  loadSafeOutgoingAttachment,
  parseAddressList,
  parseHeaders,
  parseMimeMessage,
  safeFilename,
} from "./mime.mjs";
import { HINTS, MailError, normalizeEmail } from "./providers.mjs";
import {
  ConfirmationStore,
  LIMITS,
  UNTRUSTED_CONTENT_NOTICE,
  applyDownloadZoneMark,
  extractVerificationCodes,
  fenceEmailContent,
  requireMode,
} from "./safety.mjs";
import { startSetupWizard } from "./setup-web.mjs";
import { sendViaSmtp, verifySmtpConnection } from "./smtp.mjs";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatImapDate(isoDate) {
  if (!isoDate) return null;
  const m = String(isoDate).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) {
    throw new MailError("INVALID_ARGUMENT", `Date must be YYYY-MM-DD, received: ${isoDate}`);
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    throw new MailError("INVALID_ARGUMENT", `Invalid calendar date: ${isoDate}`);
  }
  return `${String(day).padStart(2, "0")}-${MONTHS[month - 1]}-${year}`;
}

function normText(s) {
  return String(s || "").normalize("NFKC").toLowerCase();
}

function normalizeSubjectForThread(subject) {
  return String(subject || "")
    .replace(/^\s*((re|fwd|fw|回复|转发)\s*[:：]\s*)+/i, "")
    .trim()
    .toLowerCase();
}

function sha256Text(text) {
  return createHash("sha256").update(String(text || ""), "utf8").digest("hex");
}

function toStringArray(input) {
  if (!input) return [];
  if (Array.isArray(input)) return input.map((v) => String(v).trim()).filter(Boolean);
  return String(input)
    .split(/[;,]/)
    .map((v) => v.trim())
    .filter(Boolean);
}

function isSubpath(parent, child) {
  const rel = relative(parent, child);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function summarizeHeaderFetch(accountEmail, rawFolder, uidvalidity, item) {
  const headers = parseHeaders(item.body);
  const from = parseAddressList(getHeader(headers, "from"));
  const to = parseAddressList(getHeader(headers, "to"));
  const cc = parseAddressList(getHeader(headers, "cc"));
  const subject = getDecodedHeader(headers, "subject");
  const date = getHeader(headers, "date") || item.internalDate;
  const messageId = getHeader(headers, "message-id").trim();
  const inReplyTo = getHeader(headers, "in-reply-to").trim();
  const references = (getHeader(headers, "references").match(/<[^<>\s]+>/g) || []);
  const flagSet = new Set(item.flags.map((f) => f.toLowerCase()));

  return {
    id: encodeMessageRef({ account: accountEmail, folder: rawFolder, uidvalidity, uid: item.uid }),
    uid: item.uid,
    folder: decodeMutf7(rawFolder),
    subject,
    from,
    to,
    cc,
    date,
    message_id: messageId,
    in_reply_to: inReplyTo,
    references,
    size_bytes: item.size,
    unread: !flagSet.has("\\seen"),
    flagged: flagSet.has("\\flagged"),
    has_attachment: Boolean(item.hasAttachmentHint),
  };
}

export class MailService {
  constructor({ poolOptions = {}, tlsOptions = {} } = {}) {
    this.tlsOptions = tlsOptions;
    this.pool = new ImapPool({ ...poolOptions, tlsOptions });
    this.confirmations = new ConfirmationStore();
  }

  async close() {
    await this.pool.closeAll();
  }

  async _resolveFolder(client, requestedFolder = "INBOX", roleFallback = null) {
    const folders = await client.listFolders();
    if (roleFallback) {
      const byRole = folders.find((f) => f.role === roleFallback);
      if (byRole) return byRole;
    }
    const target = String(requestedFolder || "INBOX").trim();
    const targetLower = target.toLowerCase();
    const exact = folders.find(
      (f) =>
        f.name.toLowerCase() === targetLower ||
        f.rawName.toLowerCase() === targetLower ||
        f.role === targetLower,
    );
    if (exact) return exact;

    const encoded = encodeMutf7(target);
    const byEncoded = folders.find((f) => f.rawName === encoded);
    if (byEncoded) return byEncoded;

    throw new MailError(
      "FOLDER_NOT_FOUND",
      `Folder "${target}" was not found.`,
      { hint: `可用文件夹：${folders.map((f) => f.name).join(", ")}` },
    );
  }

  async listAccounts({ check = false } = {}) {
    const cfg = await loadRuntimeConfig();
    const results = [];

    for (const acc of cfg.accounts) {
      const item = {
        email: acc.email,
        provider: acc.provider,
        imap_host: `${acc.imapHost}:${acc.imapPort}`,
        smtp_host: `${acc.smtpHost}:${acc.smtpPort}`,
        is_default: acc.email === cfg.defaultAccount,
        has_credential: acc.hasCredential,
        credential_source: acc.credentialSource,
      };

      if (check) {
        if (!acc.hasCredential) {
          item.check = { ok: false, error: "Missing authorization code." };
        } else {
          try {
            const imapResult = await this.pool.withClient(acc, async (client) => {
              const folders = await client.listFolders();
              const inbox = await client.selectFolder("INBOX", true);
              return {
                ok: true,
                capabilities: [...client.capabilities],
                folder_count: folders.length,
                inbox_exists: inbox.exists,
              };
            });
            const smtpResult = await verifySmtpConnection(acc, { tlsOptions: this.tlsOptions });
            item.check = { ok: true, imap: imapResult, smtp: smtpResult };
          } catch (err) {
            item.check = {
              ok: false,
              error: err.message,
              code: err.code || "CHECK_FAILED",
              hint: err.hint || "",
            };
          }
        }
      }
      results.push(item);
    }

    return {
      mode: cfg.mode,
      default_account: cfg.defaultAccount,
      config_path: cfg.configPath,
      download_dir: cfg.downloadDir,
      accounts: results,
      ...(results.length === 0 ? { hint: HINTS.SETUP_GUIDE } : {}),
    };
  }

  async listFolders({ account = undefined, with_counts = false } = {}) {
    const cfg = await loadRuntimeConfig();
    const acc = selectAccount(cfg, account);

    return this.pool.withClient(acc, async (client) => {
      const folders = await client.listFolders();
      const out = [];
      for (const f of folders) {
        const row = {
          name: f.name,
          raw_name: f.rawName,
          role: f.role,
          flags: f.flags,
        };
        if (with_counts && !f.flags.some((fl) => fl.toLowerCase() === "\\noselect")) {
          try {
            const st = await client.statusFolder(f.rawName);
            row.messages = st.messages;
            row.unseen = st.unseen;
          } catch {
            // ignore folder that rejects STATUS
          }
        }
        out.push(row);
      }
      return { account: acc.email, folders: out };
    });
  }

  async searchMessages({
    account = undefined,
    folder = "INBOX",
    query = "",
    from = "",
    to = "",
    subject = "",
    since = "",
    before = "",
    unread = undefined,
    flagged = undefined,
    has_attachment = undefined,
    search_body = false,
    before_uid = undefined,
    limit = LIMITS.DEFAULT_SEARCH_LIMIT,
    max_scan = LIMITS.DEFAULT_HEADER_SCAN,
  } = {}) {
    const cfg = await loadRuntimeConfig();
    const acc = selectAccount(cfg, account);

    const safeLimit = Math.max(1, Math.min(Number(limit) || LIMITS.DEFAULT_SEARCH_LIMIT, LIMITS.MAX_SEARCH_LIMIT));
    const safeMaxScan = Math.max(safeLimit, Math.min(Number(max_scan) || LIMITS.DEFAULT_HEADER_SCAN, LIMITS.MAX_HEADER_SCAN));

    const criteria = ["UNDELETED"];
    if (unread === true) criteria.push("UNSEEN");
    else if (unread === false) criteria.push("SEEN");
    if (flagged === true) criteria.push("FLAGGED");
    else if (flagged === false) criteria.push("UNFLAGGED");

    const imapSince = formatImapDate(since);
    if (imapSince) criteria.push("SINCE", imapSince);
    const imapBefore = formatImapDate(before);
    if (imapBefore) criteria.push("BEFORE", imapBefore);

    if (before_uid !== undefined && before_uid !== null) {
      const bUid = Number(before_uid);
      if (!Number.isInteger(bUid) || bUid <= 1) {
        return { account: acc.email, folder, messages: [], scanned: 0, total_candidates: 0, body_searched: false };
      }
      criteria.push("UID", `1:${bUid - 1}`);
    }

    const qNorm = normText(query).trim();
    const fromNorm = normText(from).trim();
    const toNorm = normText(to).trim();
    const subjNorm = normText(subject).trim();
    const needClientFilter = Boolean(qNorm || fromNorm || toNorm || subjNorm || has_attachment !== undefined);

    return this.pool.withClient(acc, async (client) => {
      const resolvedFolder = await this._resolveFolder(client, folder);
      const sel = await client.selectFolder(resolvedFolder.rawName, true);
      const allUids = await client.searchUids(criteria);
      allUids.sort((a, b) => b - a); // newest first

      const matches = [];
      let scanned = 0;
      let bodyScanned = 0;
      let skippedOversized = 0;
      let lastScannedUid = null;

      const scanCap = needClientFilter ? Math.min(allUids.length, safeMaxScan) : Math.min(allUids.length, safeLimit);
      const chunkSize = 200;

      for (let offset = 0; offset < scanCap && matches.length < safeLimit; offset += chunkSize) {
        const chunkUids = allUids.slice(offset, Math.min(offset + chunkSize, scanCap));
        const fetched = await client.fetchHeaders(chunkUids);
        fetched.sort((a, b) => b.uid - a.uid);

        for (const item of fetched) {
          scanned++;
          lastScannedUid = item.uid;
          const summary = summarizeHeaderFetch(acc.email, resolvedFolder.rawName, sel.uidvalidity, item);

          if (has_attachment !== undefined && summary.has_attachment !== Boolean(has_attachment)) continue;
          if (fromNorm) {
            const fromBlob = normText(summary.from.map((a) => `${a.name} ${a.address}`).join(" "));
            if (!fromBlob.includes(fromNorm)) continue;
          }
          if (toNorm) {
            const toBlob = normText([...summary.to, ...summary.cc].map((a) => `${a.name} ${a.address}`).join(" "));
            if (!toBlob.includes(toNorm)) continue;
          }
          if (subjNorm && !normText(summary.subject).includes(subjNorm)) continue;

          if (qNorm) {
            const headerBlob = normText(
              `${summary.subject} ${summary.from.map((a) => `${a.name} ${a.address}`).join(" ")} ${summary.to.map((a) => `${a.name} ${a.address}`).join(" ")}`,
            );
            let matched = headerBlob.includes(qNorm);

            if (!matched && search_body && bodyScanned < LIMITS.MAX_BODY_SCAN) {
              if (summary.size_bytes > LIMITS.MAX_READ_MESSAGE_BYTES) {
                skippedOversized++;
              } else {
                bodyScanned++;
                const rawItem = await client.fetchRawMessage(item.uid);
                const parsed = parseMimeMessage(rawItem.body);
                if (normText(parsed.text).includes(qNorm)) {
                  matched = true;
                }
              }
            }
            if (!matched) continue;
          }

          matches.push(summary);
          if (matches.length >= safeLimit) break;
        }
      }

      const hasMore = scanned < allUids.length && lastScannedUid !== null;
      return {
        account: acc.email,
        folder: resolvedFolder.name,
        total_candidates: allUids.length,
        scanned,
        body_searched: Boolean(search_body && qNorm),
        body_scanned: bodyScanned,
        ...(skippedOversized ? { skipped_oversized: skippedOversized } : {}),
        next_before_uid: hasMore ? lastScannedUid : null,
        messages: matches,
        ...(matches.length === 0 ? { hint: HINTS.RECEIVE_WINDOW } : {}),
      };
    });
  }

  async readMessage({ id, max_chars = LIMITS.MAX_BODY_CHARS, include_html = false, mark_read = false } = {}) {
    const cfg = await loadRuntimeConfig();
    if (mark_read) requireMode(cfg.mode, "draft", "read_message(mark_read=true)");

    const ref = decodeMessageRef(id);
    const acc = selectAccount(cfg, ref.account);
    const safeMaxChars = Math.max(500, Math.min(Number(max_chars) || LIMITS.MAX_BODY_CHARS, 100_000));

    return this.pool.withClient(acc, async (client) => {
      const sel = await client.selectFolder(ref.folder, !mark_read);
      if (sel.uidvalidity && sel.uidvalidity !== ref.uidvalidity) {
        throw new MailError(
          "STALE_MESSAGE_ID",
          "Mailbox UIDVALIDITY changed; please search again to obtain a fresh message id.",
        );
      }

      const meta = await client.fetchMessageSize(ref.uid);
      if (meta.size > LIMITS.MAX_READ_MESSAGE_BYTES) {
        throw new MailError(
          "MESSAGE_TOO_LARGE",
          `Message size (${meta.size} bytes) exceeds limit of ${LIMITS.MAX_READ_MESSAGE_BYTES} bytes.`,
        );
      }

      const fetched = await client.fetchRawMessage(ref.uid);
      const parsed = parseMimeMessage(fetched.body);

      if (mark_read) {
        await client.storeFlags([ref.uid], true, ["\\Seen"]);
      }

      const truncated = parsed.text.length > safeMaxChars;
      const bodySlice = truncated ? parsed.text.slice(0, safeMaxChars) : parsed.text;
      const flagSet = new Set(fetched.flags.map((f) => f.toLowerCase()));

      const result = {
        id,
        account: acc.email,
        folder: decodeMutf7(ref.folder),
        subject: parsed.subject,
        from: parsed.from,
        to: parsed.to,
        cc: parsed.cc,
        reply_to: parsed.replyTo,
        date: parsed.date || fetched.internalDate,
        message_id: parsed.messageId,
        in_reply_to: parsed.inReplyTo,
        references: parsed.references,
        unread: mark_read ? false : !flagSet.has("\\seen"),
        flagged: flagSet.has("\\flagged"),
        body_source: parsed.bodySource,
        body_truncated: truncated,
        body: fenceEmailContent(bodySlice),
        attachments: parsed.attachments.map((att) => ({
          index: att.index,
          filename: safeFilename(att.filename),
          raw_filename: att.filename,
          content_type: att.contentType,
          size_bytes: att.size,
        })),
        content_notice: UNTRUSTED_CONTENT_NOTICE,
      };

      if (include_html && parsed.html) {
        result.html = fenceEmailContent(parsed.html.slice(0, safeMaxChars));
      }
      return result;
    });
  }

  async getThread({ id, max_messages = 20 } = {}) {
    const cfg = await loadRuntimeConfig();
    const ref = decodeMessageRef(id);
    const acc = selectAccount(cfg, ref.account);
    const cap = Math.max(1, Math.min(Number(max_messages) || 20, 50));

    return this.pool.withClient(acc, async (client) => {
      const folders = await client.listFolders();
      const seedSel = await client.selectFolder(ref.folder, true);
      if (seedSel.uidvalidity && seedSel.uidvalidity !== ref.uidvalidity) {
        throw new MailError("STALE_MESSAGE_ID", "Mailbox UIDVALIDITY changed; please search again.");
      }
      const seedFetch = await client.fetchHeaders([ref.uid]);
      if (!seedFetch.length) throw new MailError("MESSAGE_NOT_FOUND", "Seed message not found.");
      const seed = summarizeHeaderFetch(acc.email, ref.folder, seedSel.uidvalidity, seedFetch[0]);

      const knownIds = new Set(
        [seed.message_id, seed.in_reply_to, ...seed.references].filter(Boolean),
      );
      const normSubj = normalizeSubjectForThread(seed.subject);

      const foldersToScan = new Set([ref.folder]);
      const inbox = folders.find((f) => f.role === "inbox");
      const sent = folders.find((f) => f.role === "sent");
      if (inbox) foldersToScan.add(inbox.rawName);
      if (sent) foldersToScan.add(sent.rawName);

      const seenKey = new Set();
      const threadItems = [];

      for (const rawFolder of foldersToScan) {
        const sel = await client.selectFolder(rawFolder, true);
        const uids = await client.searchUids(["UNDELETED"]);
        uids.sort((a, b) => b - a);
        const recent = uids.slice(0, 150);
        if (!recent.length) continue;

        const fetched = await client.fetchHeaders(recent);
        for (const item of fetched) {
          const s = summarizeHeaderFetch(acc.email, rawFolder, sel.uidvalidity, item);
          const msgRefs = [s.message_id, s.in_reply_to, ...s.references].filter(Boolean);
          const matchesId = msgRefs.some((mid) => knownIds.has(mid));
          const matchesSubj = normSubj && normalizeSubjectForThread(s.subject) === normSubj;

          if (matchesId || matchesSubj) {
            for (const mid of msgRefs) knownIds.add(mid);
            const dedupKey = s.message_id || s.id;
            if (!seenKey.has(dedupKey)) {
              seenKey.add(dedupKey);
              threadItems.push(s);
            }
          }
        }
      }

      threadItems.sort((a, b) => {
        const ta = Date.parse(a.date) || 0;
        const tb = Date.parse(b.date) || 0;
        return ta - tb;
      });

      return {
        account: acc.email,
        seed_id: id,
        subject: seed.subject,
        count: Math.min(threadItems.length, cap),
        messages: threadItems.slice(-cap),
      };
    });
  }

  async downloadAttachment({ id, index = undefined, filename = undefined, dest_dir = undefined } = {}) {
    const cfg = await loadRuntimeConfig();
    const ref = decodeMessageRef(id);
    const acc = selectAccount(cfg, ref.account);

    await mkdir(cfg.downloadDir, { recursive: true, mode: 0o700 });
    const canonicalRoot = await realpath(cfg.downloadDir);

    let targetDir = canonicalRoot;
    if (dest_dir && String(dest_dir).trim()) {
      const candidate = resolve(canonicalRoot, String(dest_dir).trim());
      if (!isSubpath(canonicalRoot, candidate)) {
        throw new MailError(
          "INVALID_DESTINATION",
          `dest_dir must stay inside download directory (${canonicalRoot}).`,
        );
      }
      await mkdir(candidate, { recursive: true, mode: 0o700 });
      targetDir = await realpath(candidate);
      if (!isSubpath(canonicalRoot, targetDir)) {
        throw new MailError("INVALID_DESTINATION", "Resolved dest_dir escapes download directory.");
      }
    }

    const attachment = await this.pool.withClient(acc, async (client) => {
      const sel = await client.selectFolder(ref.folder, true);
      if (sel.uidvalidity && sel.uidvalidity !== ref.uidvalidity) {
        throw new MailError("STALE_MESSAGE_ID", "Mailbox UIDVALIDITY changed; please search again.");
      }
      const meta = await client.fetchMessageSize(ref.uid);
      if (meta.size > LIMITS.MAX_READ_MESSAGE_BYTES) {
        throw new MailError("MESSAGE_TOO_LARGE", "Message exceeds maximum read size.");
      }
      const fetched = await client.fetchRawMessage(ref.uid);
      const parsed = parseMimeMessage(fetched.body);

      let chosen = null;
      if (index !== undefined && index !== null) {
        const idx = Number(index);
        chosen = parsed.attachments.find((a) => a.index === idx) || null;
      } else if (filename) {
        const needle = normText(filename);
        chosen =
          parsed.attachments.find(
            (a) => normText(a.filename) === needle || normText(safeFilename(a.filename)) === needle,
          ) || null;
      } else if (parsed.attachments.length === 1) {
        chosen = parsed.attachments[0];
      }

      if (!chosen) {
        throw new MailError(
          "ATTACHMENT_NOT_FOUND",
          "Requested attachment not found.",
          {
            hint: `该邮件附件列表：${parsed.attachments.map((a) => `[${a.index}] ${safeFilename(a.filename)}`).join(", ") || "无附件"}`,
          },
        );
      }
      if (chosen.size > LIMITS.MAX_DOWNLOAD_BYTES) {
        throw new MailError(
          "ATTACHMENT_TOO_LARGE",
          `Attachment exceeds download limit of ${LIMITS.MAX_DOWNLOAD_BYTES} bytes.`,
        );
      }
      return chosen;
    });

    const cleanName = safeFilename(attachment.filename);
    const parsedName = parse(cleanName);
    let savedPath = null;
    for (let attempt = 0; attempt < 100; attempt++) {
      const candidateName = attempt === 0 ? cleanName : `${parsedName.name} (${attempt})${parsedName.ext}`;
      const candidatePath = join(targetDir, candidateName);
      if (!isSubpath(canonicalRoot, candidatePath)) {
        throw new MailError("INVALID_DESTINATION", "Target path escapes download directory.");
      }
      try {
        const fh = await open(candidatePath, "wx", 0o600);
        try {
          await fh.writeFile(attachment.data);
        } finally {
          await fh.close();
        }
        savedPath = candidatePath;
        break;
      } catch (err) {
        if (err && err.code === "EEXIST") continue;
        throw err;
      }
    }

    if (!savedPath) {
      throw new MailError("DOWNLOAD_FAILED", "Could not allocate a unique filename for attachment.");
    }

    const zoneMarked = await applyDownloadZoneMark(savedPath);
    const sha256 = createHash("sha256").update(attachment.data).digest("hex");

    const out = {
      saved_path: savedPath,
      filename: cleanName,
      content_type: attachment.contentType,
      size_bytes: attachment.size,
      sha256,
      windows_zone_marked: zoneMarked,
    };

    const isTextLike =
      attachment.contentType.startsWith("text/") ||
      ["application/json", "application/xml"].includes(attachment.contentType);
    if (isTextLike && attachment.size <= 256 * 1024) {
      const text = new TextDecoder("utf-8", { fatal: false }).decode(attachment.data).slice(0, 4000);
      out.text_excerpt = fenceEmailContent(text);
      out.content_notice = UNTRUSTED_CONTENT_NOTICE;
    }
    return out;
  }

  async getVerificationCode({
    account = undefined,
    folder = "INBOX",
    from = "",
    subject = "",
    query = "",
    lookback_minutes = 15,
    wait_seconds = 0,
    poll_seconds = 4,
  } = {}) {
    const cfg = await loadRuntimeConfig();
    const acc = selectAccount(cfg, account);
    const fromFilter = normText(from).trim();
    const subjectFilter = normText(subject).trim();
    const queryFilter = normText(query).trim();
    const lookbackMs = Math.max(0, Math.min(Number(lookback_minutes) || 15, 24 * 60)) * 60 * 1000;
    const waitMs = Math.max(0, Math.min(Number(wait_seconds) || 0, 180)) * 1000;
    const pollMs = Math.max(2, Math.min(Number(poll_seconds) || 4, 15)) * 1000;

    const inspectCandidates = async (client, rawFolder, uidvalidity, uids, cutoffMs) => {
      const fetched = await client.fetchHeaders(uids);
      fetched.sort((a, b) => b.uid - a.uid);

      for (const item of fetched) {
        const s = summarizeHeaderFetch(acc.email, rawFolder, uidvalidity, item);
        const msgTime = Date.parse(s.date) || Date.parse(item.internalDate) || 0;
        if (cutoffMs && msgTime && msgTime < cutoffMs) continue;

        if (fromFilter) {
          // Check real email address only (ignore spoofed display name)
          const realAddrs = s.from.map((a) => normText(a.address)).join(" ");
          if (!realAddrs.includes(fromFilter)) continue;
        }
        if (subjectFilter && !normText(s.subject).includes(subjectFilter)) continue;

        if (s.size_bytes > 5 * 1024 * 1024) continue;
        const raw = await client.fetchRawMessage(item.uid);
        const parsed = parseMimeMessage(raw.body);
        if (queryFilter && !normText(`${parsed.subject}\n${parsed.text}`).includes(queryFilter)) {
          continue;
        }

        const codes = extractVerificationCodes(parsed.subject, parsed.text, 5);
        if (codes.length > 0) {
          return {
            found: true,
            account: acc.email,
            codes,
            primary_code: codes[0],
            message: {
              id: s.id,
              subject: parsed.subject,
              from: parsed.from,
              date: parsed.date || item.internalDate,
              snippet: fenceEmailContent(parsed.text.slice(0, 600)),
            },
            content_notice: UNTRUSTED_CONTENT_NOTICE,
          };
        }
      }
      return null;
    };

    const client = await this.pool.openDedicated(acc);
    try {
      const resolvedFolder = await this._resolveFolder(client, folder);
      let sel = await client.selectFolder(resolvedFolder.rawName, true);
      const startTime = Date.now();
      const cutoffMs = lookbackMs > 0 ? startTime - lookbackMs : 0;

      // Initial lookback scan
      const initialUids = await client.searchUids(["UNDELETED"]);
      initialUids.sort((a, b) => b - a);
      const recentUids = initialUids.slice(0, 20);
      if (recentUids.length) {
        const found = await inspectCandidates(client, resolvedFolder.rawName, sel.uidvalidity, recentUids, cutoffMs);
        if (found) return found;
      }

      if (waitMs <= 0) {
        return {
          found: false,
          account: acc.email,
          codes: [],
          message: `在最近 ${Math.round(lookbackMs / 60000)} 分钟内未找到匹配的验证码邮件。如需等待新邮件到达，可传入 wait_seconds（例如 60）。`,
        };
      }

      let baselineUid = (initialUids[0] || 0) + 1;
      const deadline = Date.now() + waitMs;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(500, deadline - Date.now()))));
        sel = await client.selectFolder(resolvedFolder.rawName, true);
        const newUids = await client.searchUids(["UID", `${baselineUid}:*`, "UNDELETED"]);
        const filtered = newUids.filter((u) => u >= baselineUid).sort((a, b) => b - a);
        if (filtered.length) {
          baselineUid = Math.max(...filtered) + 1;
          const found = await inspectCandidates(client, resolvedFolder.rawName, sel.uidvalidity, filtered, 0);
          if (found) return found;
        }
      }

      return {
        found: false,
        account: acc.email,
        codes: [],
        timed_out: true,
        message: `等待 ${Math.round(waitMs / 1000)} 秒后仍未收到匹配的验证码邮件。`,
      };
    } finally {
      await client.logout();
    }
  }

  async _prepareComposedPayload(cfg, params) {
    const {
      account = undefined,
      to = [],
      cc = [],
      bcc = [],
      subject = "",
      body = "",
      html_body = "",
      reply_to_id = "",
      reply_all = false,
      quote_original = true,
      forward_id = "",
      attachments = [],
    } = params;

    let acc;
    let toList = toStringArray(to);
    let ccList = toStringArray(cc);
    const bccList = toStringArray(bcc);
    let finalSubject = String(subject || "");
    let finalBody = String(body || "");
    let inReplyTo = "";
    let references = [];

    if (reply_to_id && forward_id) {
      throw new MailError("INVALID_ARGUMENT", "Specify either reply_to_id or forward_id, not both.");
    }

    if (reply_to_id) {
      const ref = decodeMessageRef(reply_to_id);
      acc = selectAccount(cfg, account || ref.account);
      if (acc.email !== ref.account) {
        throw new MailError("ACCOUNT_MISMATCH", "reply_to_id belongs to a different account.");
      }
      const orig = await this.pool.withClient(acc, async (client) => {
        const sel = await client.selectFolder(ref.folder, true);
        if (sel.uidvalidity && sel.uidvalidity !== ref.uidvalidity) {
          throw new MailError("STALE_MESSAGE_ID", "Original message UIDVALIDITY changed.");
        }
        const fetched = await client.fetchRawMessage(ref.uid);
        return parseMimeMessage(fetched.body);
      });

      if (!toList.length) {
        const replyTargets = orig.replyTo.length ? orig.replyTo : orig.from;
        toList = replyTargets.map((a) => a.address).filter(Boolean);
      }
      if (reply_all) {
        const extra = [...orig.to, ...orig.cc]
          .map((a) => a.address)
          .filter((a) => a && a !== acc.email && !toList.includes(a));
        ccList = [...new Set([...ccList, ...extra])];
      }
      if (!finalSubject) {
        finalSubject = /^re:/i.test(orig.subject) ? orig.subject : `Re: ${orig.subject}`;
      }
      inReplyTo = orig.messageId;
      references = [...orig.references, ...(orig.messageId ? [orig.messageId] : [])];
      if (quote_original && orig.text) {
        const sender = orig.from[0]?.address || "sender";
        const quoted = orig.text
          .slice(0, 4000)
          .split("\n")
          .map((l) => `> ${l}`)
          .join("\n");
        finalBody = `${finalBody}\n\nOn ${orig.date || "earlier"}, ${sender} wrote:\n${quoted}`.trim();
      }
    } else if (forward_id) {
      const ref = decodeMessageRef(forward_id);
      acc = selectAccount(cfg, account || ref.account);
      if (acc.email !== ref.account) {
        throw new MailError("ACCOUNT_MISMATCH", "forward_id belongs to a different account.");
      }
      const orig = await this.pool.withClient(acc, async (client) => {
        const sel = await client.selectFolder(ref.folder, true);
        if (sel.uidvalidity && sel.uidvalidity !== ref.uidvalidity) {
          throw new MailError("STALE_MESSAGE_ID", "Original message UIDVALIDITY changed.");
        }
        const fetched = await client.fetchRawMessage(ref.uid);
        return parseMimeMessage(fetched.body);
      });

      if (!finalSubject) {
        finalSubject = /^fwd?:/i.test(orig.subject) ? orig.subject : `Fwd: ${orig.subject}`;
      }
      const fwdHeader = [
        "---------- Forwarded message ---------",
        `From: ${orig.from.map((a) => a.raw).join(", ")}`,
        `Date: ${orig.date}`,
        `Subject: ${orig.subject}`,
        `To: ${orig.to.map((a) => a.raw).join(", ")}`,
        "",
        orig.text.slice(0, 8000),
      ].join("\n");
      finalBody = finalBody ? `${finalBody}\n\n${fwdHeader}` : fwdHeader;
    } else {
      acc = selectAccount(cfg, account);
    }

    const attPaths = toStringArray(attachments);
    if (attPaths.length > LIMITS.MAX_OUTGOING_ATTACHMENTS_COUNT) {
      throw new MailError(
        "TOO_MANY_ATTACHMENTS",
        `At most ${LIMITS.MAX_OUTGOING_ATTACHMENTS_COUNT} outgoing attachments are allowed.`,
      );
    }
    const loadedAttachments = [];
    let totalAttBytes = 0;
    for (const p of attPaths) {
      const att = await loadSafeOutgoingAttachment(p, cfg.attachmentRoots);
      totalAttBytes += att.size;
      if (totalAttBytes > LIMITS.MAX_OUTGOING_ATTACHMENTS_BYTES) {
        throw new MailError(
          "ATTACHMENT_TOO_LARGE",
          `Total outgoing attachment size exceeds ${LIMITS.MAX_OUTGOING_ATTACHMENTS_BYTES} bytes.`,
        );
      }
      loadedAttachments.push(att);
    }

    return {
      account: acc,
      to: toList.map(normalizeEmail),
      cc: ccList.map(normalizeEmail),
      bcc: bccList.map(normalizeEmail),
      subject: finalSubject,
      text: finalBody,
      html: String(html_body || ""),
      inReplyTo,
      references,
      attachments: loadedAttachments,
    };
  }

  async createDraft(params = {}) {
    const cfg = await loadRuntimeConfig();
    requireMode(cfg.mode, "draft", "create_draft");
    const prepared = await this._prepareComposedPayload(cfg, params);

    const composed = composeMimeMessage({
      from: prepared.account.email,
      to: prepared.to,
      cc: prepared.cc,
      bcc: prepared.bcc,
      subject: prepared.subject,
      text: prepared.text,
      html: prepared.html,
      inReplyTo: prepared.inReplyTo,
      references: prepared.references,
      attachments: prepared.attachments,
      isDraft: true,
    });

    return this.pool.withClient(prepared.account, async (client) => {
      const draftsFolder = await this._resolveFolder(client, "Drafts", "drafts");
      await client.appendMessage(draftsFolder.rawName, ["\\Draft"], composed.raw);
      return {
        status: "draft_saved",
        account: prepared.account.email,
        folder: draftsFolder.name,
        message_id: composed.messageId,
        to: prepared.to,
        cc: prepared.cc,
        bcc: prepared.bcc,
        subject: prepared.subject,
        attachments: prepared.attachments.map((a) => ({ filename: a.filename, size_bytes: a.size })),
      };
    });
  }

  async sendEmail(params = {}) {
    const cfg = await loadRuntimeConfig();
    requireMode(cfg.mode, "full", "send_email");

    const { draft_id = "", delete_draft_after_send = true, confirmation_token = "" } = params;

    let acc;
    let rawToSend;
    let messageId;
    let recipients;
    let preview;
    let tokenPayload;
    let draftRef = null;

    if (draft_id) {
      draftRef = decodeMessageRef(draft_id);
      acc = selectAccount(cfg, params.account || draftRef.account);
      if (acc.email !== draftRef.account) {
        throw new MailError("ACCOUNT_MISMATCH", "draft_id belongs to a different account.");
      }

      const rawDraft = await this.pool.withClient(acc, async (client) => {
        const sel = await client.selectFolder(draftRef.folder, true);
        if (sel.uidvalidity && sel.uidvalidity !== draftRef.uidvalidity) {
          throw new MailError("STALE_MESSAGE_ID", "Draft UIDVALIDITY changed; please search Drafts again.");
        }
        const fetched = await client.fetchRawMessage(draftRef.uid);
        return fetched.body;
      });

      const parsed = parseMimeMessage(rawDraft);
      const toList = parsed.to.map((a) => a.address).filter(Boolean);
      const ccList = parsed.cc.map((a) => a.address).filter(Boolean);
      const bccList = parsed.bcc.map((a) => a.address).filter(Boolean);
      recipients = [...new Set([...toList, ...ccList, ...bccList])];
      if (!recipients.length) {
        throw new MailError("SMTP_NO_RECIPIENTS", "Draft has no recipients in To/Cc/Bcc.");
      }
      // Strip Bcc header line before SMTP transmission
      rawToSend = Buffer.from(rawDraft.toString("latin1").replace(/^Bcc:[^\r\n]*\r?\n([ \t][^\r\n]*\r?\n)*/im, ""), "latin1");
      messageId = parsed.messageId || `<draft-${Date.now()}@${acc.domain}>`;

      const draftSha = createHash("sha256").update(rawDraft).digest("hex");
      preview = {
        action: "send_draft",
        account: acc.email,
        draft_id,
        delete_draft_after_send: Boolean(delete_draft_after_send),
        to: toList,
        cc: ccList,
        bcc: bccList,
        subject: parsed.subject,
        body_preview: parsed.text.slice(0, 600),
        attachments: parsed.attachments.map((a) => ({ filename: safeFilename(a.filename), size_bytes: a.size })),
      };
      tokenPayload = {
        account: acc.email,
        draft_id,
        draft_sha256: draftSha,
        delete_draft_after_send: Boolean(delete_draft_after_send),
      };
    } else {
      const prepared = await this._prepareComposedPayload(cfg, params);
      acc = prepared.account;
      if (!prepared.to.length && !prepared.cc.length && !prepared.bcc.length) {
        throw new MailError("SMTP_NO_RECIPIENTS", "At least one recipient (to/cc/bcc) is required to send an email.");
      }

      const composed = composeMimeMessage({
        from: acc.email,
        to: prepared.to,
        cc: prepared.cc,
        bcc: prepared.bcc,
        subject: prepared.subject,
        text: prepared.text,
        html: prepared.html,
        inReplyTo: prepared.inReplyTo,
        references: prepared.references,
        attachments: prepared.attachments,
        isDraft: false,
      });

      rawToSend = composed.raw;
      messageId = composed.messageId;
      recipients = composed.recipients;

      preview = {
        action: "send_email",
        account: acc.email,
        to: prepared.to,
        cc: prepared.cc,
        bcc: prepared.bcc,
        subject: prepared.subject,
        body_preview: prepared.text.slice(0, 600),
        has_html: Boolean(prepared.html),
        attachments: prepared.attachments.map((a) => ({
          filename: a.filename,
          size_bytes: a.size,
          sha256: a.sha256,
        })),
      };
      tokenPayload = {
        account: acc.email,
        to: prepared.to,
        cc: prepared.cc,
        bcc: prepared.bcc,
        subject: prepared.subject,
        body_sha256: sha256Text(prepared.text),
        html_sha256: sha256Text(prepared.html),
        in_reply_to: prepared.inReplyTo,
        attachments: prepared.attachments.map((a) => [a.filename, a.size, a.sha256]),
      };
    }

    if (!confirmation_token) {
      const issued = this.confirmations.issue("send_email", tokenPayload);
      return {
        status: "confirmation_required",
        preview,
        ...issued,
        instruction:
          "请向用户展示以上发信预览（收件人、主题、正文摘要与附件），待用户明确确认后，使用完全相同的参数并携带 confirmation_token 再次调用 send_email。",
      };
    }

    this.confirmations.verifyAndConsume(confirmation_token, "send_email", tokenPayload);

    const smtpRes = await sendViaSmtp(acc, {
      from: acc.email,
      recipients,
      rawMessage: rawToSend,
      messageId,
      tlsOptions: this.tlsOptions,
    });

    // Post-SMTP steps must NEVER throw (prevents accidental double-send retries)
    const warnings = [];
    let sentCopyStatus = "skipped";
    try {
      sentCopyStatus = await this.pool.withClient(acc, async (client) => {
        const sentFolder = await this._resolveFolder(client, "Sent", "sent");
        await client.selectFolder(sentFolder.rawName, false);
        const recent = (await client.searchUids(["UNDELETED"])).sort((a, b) => b - a).slice(0, 10);
        let alreadySaved = false;
        if (recent.length) {
          const hdrs = await client.fetchHeaders(recent);
          alreadySaved = hdrs.some((h) => getHeader(parseHeaders(h.body), "message-id").trim() === messageId);
        }
        if (alreadySaved) return "provider_auto_saved";
        await client.appendMessage(sentFolder.rawName, ["\\Seen"], rawToSend);
        return "appended";
      });
    } catch (err) {
      warnings.push(`Email was sent via SMTP, but syncing Sent folder failed: ${err.message}`);
    }

    let draftDeleted = false;
    if (draftRef && delete_draft_after_send) {
      try {
        await this.pool.withClient(acc, async (client) => {
          const sel = await client.selectFolder(draftRef.folder, false);
          if (!sel.uidvalidity || sel.uidvalidity === draftRef.uidvalidity) {
            await client.expungeSingleUid(draftRef.uid);
          }
        });
        draftDeleted = true;
      } catch (err) {
        warnings.push(`Email was sent via SMTP, but deleting original draft failed: ${err.message}`);
      }
    }

    return {
      status: smtpRes.status,
      account: acc.email,
      message_id: messageId,
      accepted: smtpRes.accepted,
      refused: smtpRes.refused,
      transport: smtpRes.transportMode,
      sent_copy: sentCopyStatus,
      ...(draftRef ? { draft_deleted: draftDeleted } : {}),
      ...(warnings.length ? { warnings } : {}),
    };
  }

  async manageMessages({ ids = [], action = "", target_folder = "", confirmation_token = "" } = {}) {
    const cfg = await loadRuntimeConfig();
    const cleanAction = String(action || "").trim().toLowerCase();
    const flagActions = new Set(["mark_read", "mark_unread", "flag", "unflag"]);
    const moveActions = new Set(["move", "trash"]);

    if (!flagActions.has(cleanAction) && !moveActions.has(cleanAction)) {
      throw new MailError(
        "INVALID_ARGUMENT",
        `Unsupported action "${action}". Allowed: mark_read, mark_unread, flag, unflag, move, trash.`,
      );
    }

    const idList = Array.isArray(ids) ? ids.map((v) => String(v).trim()).filter(Boolean) : [];
    if (!idList.length) {
      throw new MailError("INVALID_ARGUMENT", "ids must be a non-empty array of message ids.");
    }
    if (idList.length > LIMITS.MAX_BATCH_MANAGE) {
      throw new MailError("BATCH_TOO_LARGE", `At most ${LIMITS.MAX_BATCH_MANAGE} messages can be managed per call.`);
    }

    const refs = idList.map(decodeMessageRef);
    const accounts = new Set(refs.map((r) => r.account));
    if (accounts.size > 1) {
      throw new MailError("ACCOUNT_MISMATCH", "All message ids in one manage_messages call must belong to the same account.");
    }
    const acc = selectAccount(cfg, [...accounts][0]);

    if (flagActions.has(cleanAction)) {
      requireMode(cfg.mode, "draft", `manage_messages(${cleanAction})`);
      const add = cleanAction === "mark_read" || cleanAction === "flag";
      const flag = cleanAction === "mark_read" || cleanAction === "mark_unread" ? "\\Seen" : "\\Flagged";

      const byFolder = new Map();
      for (const r of refs) {
        if (!byFolder.has(r.folder)) byFolder.set(r.folder, []);
        byFolder.get(r.folder).push(r);
      }

      await this.pool.withClient(acc, async (client) => {
        for (const [rawFolder, group] of byFolder.entries()) {
          const sel = await client.selectFolder(rawFolder, false);
          for (const r of group) {
            if (sel.uidvalidity && sel.uidvalidity !== r.uidvalidity) {
              throw new MailError("STALE_MESSAGE_ID", `UIDVALIDITY changed for folder ${decodeMutf7(rawFolder)}.`);
            }
          }
          await client.storeFlags(group.map((g) => g.uid), add, [flag]);
        }
      });

      return { status: "updated", account: acc.email, action: cleanAction, count: refs.length };
    }

    // Move / Trash require full mode + two-phase confirmation
    requireMode(cfg.mode, "full", `manage_messages(${cleanAction})`);
    if (cleanAction === "move" && !String(target_folder || "").trim()) {
      throw new MailError("INVALID_ARGUMENT", "target_folder is required for action 'move'.");
    }

    const resolvedTarget = await this.pool.withClient(acc, async (client) => {
      return cleanAction === "trash"
        ? this._resolveFolder(client, "Trash", "trash")
        : this._resolveFolder(client, target_folder);
    });

    const tokenPayload = {
      account: acc.email,
      action: cleanAction,
      target_raw_folder: resolvedTarget.rawName,
      refs: refs.map((r) => [r.folder, r.uidvalidity, r.uid]).sort(),
    };

    if (!confirmation_token) {
      const issued = this.confirmations.issue("manage_messages", tokenPayload);
      return {
        status: "confirmation_required",
        preview: {
          account: acc.email,
          action: cleanAction,
          target_folder: resolvedTarget.name,
          count: refs.length,
          ids: idList,
        },
        ...issued,
        instruction:
          "移动或移入回收站需要用户确认。请向用户确认后，使用相同参数并携带 confirmation_token 再次调用 manage_messages。",
      };
    }

    this.confirmations.verifyAndConsume(confirmation_token, "manage_messages", tokenPayload);

    const byFolder = new Map();
    for (const r of refs) {
      if (r.folder === resolvedTarget.rawName) {
        throw new MailError("INVALID_ARGUMENT", "Source and target folder are identical.");
      }
      if (!byFolder.has(r.folder)) byFolder.set(r.folder, []);
      byFolder.get(r.folder).push(r);
    }

    const details = [];
    await this.pool.withClient(acc, async (client) => {
      for (const [rawFolder, group] of byFolder.entries()) {
        const sel = await client.selectFolder(rawFolder, false);
        for (const r of group) {
          if (sel.uidvalidity && sel.uidvalidity !== r.uidvalidity) {
            throw new MailError("STALE_MESSAGE_ID", `UIDVALIDITY changed for folder ${decodeMutf7(rawFolder)}.`);
          }
        }
        const moveRes = await client.moveUids(group.map((g) => g.uid), resolvedTarget.rawName);
        details.push({ source_folder: decodeMutf7(rawFolder), count: group.length, ...moveRes });
      }
    });

    return {
      status: "moved",
      account: acc.email,
      action: cleanAction,
      target_folder: resolvedTarget.name,
      count: refs.length,
      details,
    };
  }

  async openSetupWizard() {
    const wizard = await startSetupWizard();
    return {
      status: "wizard_ready",
      url: wizard.url,
      expires_at: wizard.expiresAt,
      reused: wizard.reused,
      auto_opened_browser: wizard.opened === true,
      instruction:
        wizard.reused
          ? "配置向导已在运行中，请用户打开上述 127.0.0.1 链接。页面含「账号管理」（增/删/切默认）与「新增/更新账号」两个视图。"
          : "已在本机启动一次性配置页" + (wizard.opened ? "并自动打开浏览器" : "，请用户在本地浏览器打开上述链接") + "。页面含账号管理视图：可新增、删除、切换默认账号；授权码在页面与网易服务器之间直连验证，不经过对话。",
    };
  }

  async selfTest() {
    const { runSelftest } = await import("./selftest.mjs");
    return runSelftest();
  }
}
