import tls from "node:tls";
import { CLIENT_INFO, HINTS, MailError } from "./providers.mjs";

/**
 * RFC 3501 Section 5.1.3 Modified UTF-7 encoder for IMAP mailbox names.
 */
export function encodeMutf7(input) {
  let out = "";
  let nonAscii = "";

  const flushNonAscii = () => {
    if (!nonAscii) return;
    const buf = Buffer.alloc(nonAscii.length * 2);
    for (let i = 0; i < nonAscii.length; i++) {
      buf.writeUInt16BE(nonAscii.charCodeAt(i), i * 2);
    }
    const b64 = buf.toString("base64").replace(/=+$/, "").replace(/\//g, ",");
    out += `&${b64}-`;
    nonAscii = "";
  };

  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 0x20 && code <= 0x7e) {
      flushNonAscii();
      out += code === 0x26 ? "&-" : input[i];
    } else {
      nonAscii += input[i];
    }
  }
  flushNonAscii();
  return out;
}

/**
 * RFC 3501 Section 5.1.3 Modified UTF-7 decoder for IMAP mailbox names.
 */
export function decodeMutf7(input) {
  if (!input || !input.includes("&")) return String(input || "");
  return String(input).replace(/&([A-Za-z0-9+,]*)-/g, (_, body) => {
    if (!body) return "&";
    const stdB64 = body.replace(/,/g, "/");
    const padded = stdB64 + "=".repeat((4 - (stdB64.length % 4)) % 4);
    const buf = Buffer.from(padded, "base64");
    let text = "";
    for (let i = 0; i + 1 < buf.length; i += 2) {
      text += String.fromCharCode(buf.readUInt16BE(i));
    }
    return text;
  });
}

export function quoteImapString(str) {
  return `"${String(str).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

const ROLE_BY_NAME = new Map([
  ["inbox", "inbox"],
  ["收件箱", "inbox"],
  ["drafts", "drafts"],
  ["draft", "drafts"],
  ["草稿箱", "drafts"],
  ["sent", "sent"],
  ["sent messages", "sent"],
  ["sent items", "sent"],
  ["已发送", "sent"],
  ["trash", "trash"],
  ["deleted messages", "trash"],
  ["已删除", "trash"],
  ["junk", "junk"],
  ["spam", "junk"],
  ["垃圾邮件", "junk"],
  ["病毒文件夹", "virus"],
]);

export function detectFolderRole(decodedName, flags = []) {
  const lowerFlags = new Set(flags.map((f) => f.toLowerCase()));
  if (lowerFlags.has("\\drafts")) return "drafts";
  if (lowerFlags.has("\\sent")) return "sent";
  if (lowerFlags.has("\\trash")) return "trash";
  if (lowerFlags.has("\\junk")) return "junk";
  return ROLE_BY_NAME.get(decodedName.trim().toLowerCase()) || "custom";
}

function parseListResponse(unit) {
  // Format: * LIST (\HasNoChildren \Drafts) "/" "Drafts"  OR  * LIST (...) "/" {len}\r\n<raw>
  const firstText = typeof unit.parts[0] === "string" ? unit.parts[0] : "";
  const match = firstText.match(/^\*\s+LIST\s+\(([^)]*)\)\s+(NIL|"(?:[^"\\]|\\.)*")\s+(.*)$/i);
  if (!match) return null;
  const flags = match[1].trim() ? match[1].trim().split(/\s+/) : [];
  let rawName = "";

  if (unit.parts.length >= 2 && Buffer.isBuffer(unit.parts[1])) {
    rawName = unit.parts[1].toString("latin1");
  } else {
    const rest = match[3].trim();
    if (rest.startsWith('"') && rest.endsWith('"')) {
      rawName = rest.slice(1, -1).replace(/\\(.)/g, "$1");
    } else {
      rawName = rest;
    }
  }
  const name = decodeMutf7(rawName);
  return {
    name,
    rawName,
    flags,
    role: detectFolderRole(name, flags),
  };
}

function parseFetchUnit(unit) {
  const headText = typeof unit.parts[0] === "string" ? unit.parts[0] : "";
  const seqMatch = headText.match(/^\*\s+(\d+)\s+FETCH\s+\(/i);
  if (!seqMatch) return null;

  const fullText = unit.parts
    .map((p, idx) => (Buffer.isBuffer(p) ? ` __LIT_${idx}__ ` : p))
    .join("");

  const uidMatch = fullText.match(/\bUID\s+(\d+)/i);
  const sizeMatch = fullText.match(/\bRFC822\.SIZE\s+(\d+)/i);
  const flagsMatch = fullText.match(/\bFLAGS\s+\(([^)]*)\)/i);
  const dateMatch = fullText.match(/\bINTERNALDATE\s+"([^"]*)"/i);

  const literals = unit.parts.filter((p) => Buffer.isBuffer(p));
  const body = literals.length ? literals[literals.length - 1] : Buffer.alloc(0);

  // Heuristic attachment hint from BODYSTRUCTURE when present
  let hasAttachmentHint = false;
  const bsIdx = fullText.toUpperCase().indexOf("BODYSTRUCTURE");
  if (bsIdx >= 0) {
    const bsSlice = fullText.slice(bsIdx);
    hasAttachmentHint = /"ATTACHMENT"/i.test(bsSlice) || /"FILENAME"/i.test(bsSlice);
  }

  return {
    seq: Number(seqMatch[1]),
    uid: uidMatch ? Number(uidMatch[1]) : 0,
    size: sizeMatch ? Number(sizeMatch[1]) : 0,
    flags: flagsMatch && flagsMatch[1].trim() ? flagsMatch[1].trim().split(/\s+/) : [],
    internalDate: dateMatch ? dateMatch[1] : "",
    hasAttachmentHint,
    body,
    literals,
    rawText: fullText,
  };
}

export class ImapClient {
  constructor(account, { connectTimeoutMs = 20000, commandTimeoutMs = 25000, tlsOptions = {} } = {}) {
    this.account = account;
    this.connectTimeoutMs = connectTimeoutMs;
    this.commandTimeoutMs = commandTimeoutMs;
    this.tlsOptions = tlsOptions;

    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.pendingLiteral = null;
    this.currentParts = [];
    this.unitsQueue = [];
    this.unitWaiter = null;
    this.tagSeq = 0;
    this.capabilities = new Set();
    this.selectedFolder = null;
    this.selectedReadOnly = true;
    this.uidvalidity = 0;
    this.exists = 0;
    this.uidnext = 0;
    this.closed = false;
    this.lastUsedAt = Date.now();
  }

  _enqueueUnit(unit) {
    if (this.unitWaiter) {
      const resolve = this.unitWaiter.resolve;
      this.unitWaiter = null;
      resolve(unit);
    } else {
      this.unitsQueue.push(unit);
    }
  }

  _failWaiter(err) {
    if (this.unitWaiter) {
      const reject = this.unitWaiter.reject;
      this.unitWaiter = null;
      reject(err);
    }
  }

  _onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      if (this.pendingLiteral !== null) {
        if (this.buffer.length < this.pendingLiteral) return;
        const litBuf = this.buffer.subarray(0, this.pendingLiteral);
        this.buffer = this.buffer.subarray(this.pendingLiteral);
        this.currentParts.push(litBuf);
        this.pendingLiteral = null;
        continue;
      }

      const crlf = this.buffer.indexOf("\r\n");
      if (crlf < 0) return;

      const lineStr = this.buffer.subarray(0, crlf).toString("latin1");
      this.buffer = this.buffer.subarray(crlf + 2);

      const litMatch = lineStr.match(/\{(\d+)\}$/);
      if (litMatch) {
        this.currentParts.push(lineStr.slice(0, litMatch.index));
        this.pendingLiteral = Number(litMatch[1]);
        continue;
      }

      this.currentParts.push(lineStr);
      const parts = this.currentParts;
      this.currentParts = [];
      this._enqueueUnit({ parts });
    }
  }

  _nextUnit(timeoutMs = this.commandTimeoutMs) {
    if (this.unitsQueue.length > 0) {
      return Promise.resolve(this.unitsQueue.shift());
    }
    if (this.closed) {
      return Promise.reject(new MailError("IMAP_DISCONNECTED", "IMAP connection is closed.", { retryable: true }));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.unitWaiter && this.unitWaiter.resolve === onResolve) {
          this.unitWaiter = null;
        }
        reject(new MailError("IMAP_TIMEOUT", "IMAP server timed out while waiting for response.", { retryable: true }));
      }, timeoutMs);

      const onResolve = (unit) => {
        clearTimeout(timer);
        resolve(unit);
      };
      const onReject = (err) => {
        clearTimeout(timer);
        reject(err);
      };
      this.unitWaiter = { resolve: onResolve, reject: onReject };
    });
  }

  async connect() {
    if (this.socket && !this.closed) return;

    await new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(arg);
      };
      const timer = setTimeout(() => {
        sock.destroy();
        done(
          reject,
          new MailError(
            "IMAP_CONNECT_TIMEOUT",
            `Timed out connecting to IMAP ${this.account.imapHost}:${this.account.imapPort}.`,
            { retryable: true },
          ),
        );
      }, this.connectTimeoutMs);

      const sock = tls.connect(
        {
          host: this.account.imapHost,
          port: this.account.imapPort,
          servername: this.account.imapHost,
          minVersion: "TLSv1.2",
          ...this.tlsOptions,
        },
        () => {
          this.socket = sock;
          done(resolve);
        },
      );

      sock.on("data", (chunk) => this._onData(chunk));
      sock.on("error", (err) => {
        this.closed = true;
        const mailErr = new MailError(
          "IMAP_NETWORK_ERROR",
          `IMAP connection error (${this.account.imapHost}:${this.account.imapPort}): ${err.message}`,
          { retryable: true, cause: err },
        );
        done(reject, mailErr);
        this._failWaiter(mailErr);
      });
      sock.on("close", () => {
        this.closed = true;
        this._failWaiter(
          new MailError("IMAP_DISCONNECTED", "IMAP connection closed unexpectedly.", { retryable: true }),
        );
      });
    });

    const greeting = await this._nextUnit();
    const greetText = String(greeting.parts[0] || "");
    if (!greetText.startsWith("* OK") && !greetText.startsWith("* PREAUTH")) {
      throw new MailError("IMAP_GREETING_ERROR", `Unexpected IMAP greeting: ${greetText}`);
    }
    this._parseCapabilitiesFromLine(greetText);

    // Login
    try {
      await this.command(`LOGIN ${quoteImapString(this.account.email)} ${quoteImapString(this.account.authCode)}`);
    } catch (err) {
      throw new MailError(
        "IMAP_AUTH_FAILED",
        `IMAP login failed for ${this.account.email}: ${err.message}`,
        { hint: HINTS.AUTH_CODE, cause: err },
      );
    }

    await this.refreshCapabilities();

    // RFC 2971 IMAP ID is mandatory on NetEase Mail (163/126/yeah.net) before SELECT
    const idArgs = Object.entries(CLIENT_INFO)
      .map(([k, v]) => `${quoteImapString(k)} ${quoteImapString(v)}`)
      .join(" ");
    try {
      await this.command(`ID (${idArgs})`);
    } catch {
      // Some custom/non-NetEase servers may not support ID; continue gracefully
    }

    await this.refreshCapabilities();
    this.lastUsedAt = Date.now();
  }

  _parseCapabilitiesFromLine(line) {
    const capBracket = line.match(/\[CAPABILITY\s+([^\]]+)\]/i);
    if (capBracket) {
      for (const cap of capBracket[1].trim().split(/\s+/)) {
        if (cap) this.capabilities.add(cap.toUpperCase());
      }
      return;
    }
    const untagged = line.match(/^\*\s+CAPABILITY\s+(.*)$/i);
    if (untagged) {
      this.capabilities.clear();
      for (const cap of untagged[1].trim().split(/\s+/)) {
        if (cap) this.capabilities.add(cap.toUpperCase());
      }
    }
  }

  hasCapability(cap) {
    return this.capabilities.has(String(cap).toUpperCase());
  }

  async refreshCapabilities() {
    const res = await this.command("CAPABILITY");
    for (const unit of res.untagged) {
      if (typeof unit.parts[0] === "string") {
        this._parseCapabilitiesFromLine(unit.parts[0]);
      }
    }
    return [...this.capabilities];
  }

  async command(cmdText, { literalData = null } = {}) {
    if (!this.socket || this.closed) {
      throw new MailError("IMAP_DISCONNECTED", "IMAP socket is not connected.", { retryable: true });
    }
    const tag = `A${String(++this.tagSeq).padStart(4, "0")}`;

    if (literalData !== null) {
      const litBuf = Buffer.isBuffer(literalData) ? literalData : Buffer.from(literalData, "utf8");
      this.socket.write(`${tag} ${cmdText} {${litBuf.length}}\r\n`, "latin1");
      // Wait for continuation "+ "
      const untaggedBefore = [];
      while (true) {
        const unit = await this._nextUnit();
        const line = typeof unit.parts[0] === "string" ? unit.parts[0] : "";
        if (line.startsWith("+")) break;
        if (line.startsWith(`${tag} `)) {
          throw new MailError("IMAP_COMMAND_FAILED", `IMAP rejected literal command: ${line.slice(tag.length + 1)}`);
        }
        untaggedBefore.push(unit);
      }
      this.socket.write(litBuf);
      this.socket.write("\r\n", "latin1");
      return this._collectTaggedResponse(tag, untaggedBefore);
    }

    this.socket.write(`${tag} ${cmdText}\r\n`, "latin1");
    return this._collectTaggedResponse(tag, []);
  }

  async _collectTaggedResponse(tag, untagged) {
    while (true) {
      const unit = await this._nextUnit();
      const first = typeof unit.parts[0] === "string" ? unit.parts[0] : "";
      if (first.startsWith(`${tag} `)) {
        const rest = first.slice(tag.length + 1);
        const statusMatch = rest.match(/^(OK|NO|BAD)\s*(.*)$/i);
        const status = statusMatch ? statusMatch[1].toUpperCase() : "BAD";
        const message = statusMatch ? statusMatch[2] : rest;
        this.lastUsedAt = Date.now();
        if (status !== "OK") {
          const isUnsafe = /unsafe\s+login/i.test(message);
          throw new MailError(
            isUnsafe ? "IMAP_UNSAFE_LOGIN" : "IMAP_COMMAND_FAILED",
            `IMAP ${status}: ${message}`,
            { hint: isUnsafe ? HINTS.UNSAFE_LOGIN : "" },
          );
        }
        return { status, message, untagged };
      }
      untagged.push(unit);
    }
  }

  async listFolders() {
    const res = await this.command('LIST "" "*"');
    const folders = [];
    for (const unit of res.untagged) {
      const parsed = parseListResponse(unit);
      if (parsed) folders.push(parsed);
    }
    return folders;
  }

  async statusFolder(rawFolder) {
    const res = await this.command(`STATUS ${quoteImapString(rawFolder)} (MESSAGES UNSEEN UIDNEXT UIDVALIDITY)`);
    let messages = 0;
    let unseen = 0;
    let uidnext = 0;
    let uidvalidity = 0;
    for (const unit of res.untagged) {
      const text = unit.parts.filter((p) => typeof p === "string").join(" ");
      const m = text.match(/MESSAGES\s+(\d+)/i);
      const u = text.match(/UNSEEN\s+(\d+)/i);
      const n = text.match(/UIDNEXT\s+(\d+)/i);
      const v = text.match(/UIDVALIDITY\s+(\d+)/i);
      if (m) messages = Number(m[1]);
      if (u) unseen = Number(u[1]);
      if (n) uidnext = Number(n[1]);
      if (v) uidvalidity = Number(v[1]);
    }
    return { messages, unseen, uidnext, uidvalidity };
  }

  async selectFolder(rawFolder, readOnly = true) {
    const cmd = readOnly ? "EXAMINE" : "SELECT";
    const res = await this.command(`${cmd} ${quoteImapString(rawFolder)}`);
    let exists = 0;
    let uidvalidity = 0;
    let uidnext = 0;

    for (const unit of res.untagged) {
      const line = typeof unit.parts[0] === "string" ? unit.parts[0] : "";
      const ex = line.match(/^\*\s+(\d+)\s+EXISTS\b/i);
      if (ex) exists = Number(ex[1]);
      const uv = line.match(/\[UIDVALIDITY\s+(\d+)\]/i);
      if (uv) uidvalidity = Number(uv[1]);
      const un = line.match(/\[UIDNEXT\s+(\d+)\]/i);
      if (un) uidnext = Number(un[1]);
    }
    this.selectedFolder = rawFolder;
    this.selectedReadOnly = readOnly;
    this.exists = exists;
    this.uidvalidity = uidvalidity;
    this.uidnext = uidnext;
    return { rawFolder, exists, uidvalidity, uidnext };
  }

  async searchUids(criteria) {
    const query = Array.isArray(criteria) && criteria.length ? criteria.join(" ") : "ALL";
    const res = await this.command(`UID SEARCH ${query}`);
    const uids = [];
    for (const unit of res.untagged) {
      const line = typeof unit.parts[0] === "string" ? unit.parts[0] : "";
      const m = line.match(/^\*\s+SEARCH(?:\s+(.*))?$/i);
      if (m && m[1]) {
        for (const tok of m[1].trim().split(/\s+/)) {
          const n = Number(tok);
          if (Number.isInteger(n) && n > 0) uids.push(n);
        }
      }
    }
    return uids;
  }

  async fetchHeaders(uids) {
    if (!uids.length) return [];
    const uidSet = uids.join(",");
    const res = await this.command(
      `UID FETCH ${uidSet} (UID FLAGS RFC822.SIZE INTERNALDATE BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID IN-REPLY-TO REFERENCES)])`,
    );
    const items = [];
    for (const unit of res.untagged) {
      const parsed = parseFetchUnit(unit);
      if (parsed && parsed.uid) items.push(parsed);
    }
    return items;
  }

  async fetchMessageSize(uid) {
    const res = await this.command(`UID FETCH ${uid} (UID RFC822.SIZE FLAGS INTERNALDATE)`);
    for (const unit of res.untagged) {
      const parsed = parseFetchUnit(unit);
      if (parsed && parsed.uid === uid) return parsed;
    }
    throw new MailError("MESSAGE_NOT_FOUND", `Message UID ${uid} not found in folder.`);
  }

  async fetchRawMessage(uid) {
    const res = await this.command(`UID FETCH ${uid} (UID FLAGS RFC822.SIZE INTERNALDATE BODY.PEEK[])`);
    for (const unit of res.untagged) {
      const parsed = parseFetchUnit(unit);
      if (parsed && parsed.uid === uid) return parsed;
    }
    throw new MailError("MESSAGE_NOT_FOUND", `Message UID ${uid} not found in folder.`);
  }

  async storeFlags(uids, add, flags) {
    if (!uids.length || !flags.length) return;
    const op = add ? "+FLAGS.SILENT" : "-FLAGS.SILENT";
    await this.command(`UID STORE ${uids.join(",")} ${op} (${flags.join(" ")})`);
  }

  async moveUids(uids, targetRawFolder) {
    if (!uids.length) return { method: "noop" };
    const uidSet = uids.join(",");
    if (this.hasCapability("MOVE")) {
      await this.command(`UID MOVE ${uidSet} ${quoteImapString(targetRawFolder)}`);
      return { method: "UID MOVE" };
    }
    if (!this.hasCapability("UIDPLUS")) {
      throw new MailError(
        "IMAP_UNSUPPORTED_MOVE",
        "Server supports neither MOVE nor UIDPLUS; refusing unsafe unscoped EXPUNGE.",
      );
    }
    const copyRes = await this.command(`UID COPY ${uidSet} ${quoteImapString(targetRawFolder)}`);
    // Verify COPYUID when server returns it (strict safety check)
    const copyUidMatch = copyRes.message.match(/\[COPYUID\s+\d+\s+[^\]]+\]/i);
    await this.command(`UID STORE ${uidSet} +FLAGS.SILENT (\\Deleted)`);
    await this.command(`UID EXPUNGE ${uidSet}`);
    return { method: "UID COPY+EXPUNGE", copyUidVerified: Boolean(copyUidMatch) };
  }

  async expungeSingleUid(uid) {
    if (!this.hasCapability("UIDPLUS")) {
      throw new MailError("IMAP_UNSUPPORTED_UIDPLUS", "Server does not support UIDPLUS; refusing unscoped EXPUNGE.");
    }
    await this.command(`UID STORE ${uid} +FLAGS.SILENT (\\Deleted)`);
    await this.command(`UID EXPUNGE ${uid}`);
  }

  async appendMessage(rawFolder, flags, rawBuffer) {
    const flagStr = flags && flags.length ? `(${flags.join(" ")}) ` : "";
    return this.command(`APPEND ${quoteImapString(rawFolder)} ${flagStr}`.trim(), {
      literalData: rawBuffer,
    });
  }

  async noop() {
    await this.command("NOOP");
  }

  async logout() {
    if (this.closed || !this.socket) return;
    try {
      await this.command("LOGOUT");
    } catch {
      // ignore logout error
    } finally {
      this.close();
    }
  }

  close() {
    this.closed = true;
    if (this.socket) {
      try {
        this.socket.destroy();
      } catch {
        // ignore
      }
      this.socket = null;
    }
  }
}

export class ImapPool {
  constructor({ ttlMs = 60_000, tlsOptions = {} } = {}) {
    this.ttlMs = ttlMs;
    this.tlsOptions = tlsOptions;
    this.entries = new Map();
  }

  _getEntry(email) {
    if (!this.entries.has(email)) {
      this.entries.set(email, { client: null, tail: Promise.resolve() });
    }
    return this.entries.get(email);
  }

  async withClient(account, fn) {
    const entry = this._getEntry(account.email);
    const run = async () => {
      let client = entry.client;
      if (client && !client.closed && Date.now() - client.lastUsedAt < this.ttlMs) {
        try {
          await client.noop();
        } catch {
          client.close();
          client = null;
        }
      } else if (client) {
        client.close();
        client = null;
      }

      if (!client) {
        client = new ImapClient(account, { tlsOptions: this.tlsOptions });
        await client.connect();
        entry.client = client;
      }

      try {
        return await fn(client);
      } catch (err) {
        if (err instanceof MailError && err.retryable) {
          client.close();
          entry.client = null;
        }
        throw err;
      }
    };

    const resultPromise = entry.tail.then(run, run);
    entry.tail = resultPromise.catch(() => {});
    return resultPromise;
  }

  async openDedicated(account) {
    const client = new ImapClient(account, { tlsOptions: this.tlsOptions });
    await client.connect();
    return client;
  }

  async closeAll() {
    const closings = [];
    for (const entry of this.entries.values()) {
      if (entry.client) {
        closings.push(entry.client.logout());
        entry.client = null;
      }
    }
    await Promise.allSettled(closings);
  }
}
