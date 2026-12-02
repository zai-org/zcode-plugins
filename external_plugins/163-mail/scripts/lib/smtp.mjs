import net from "node:net";
import tls from "node:tls";
import { HINTS, MailError } from "./providers.mjs";

class SmtpSession {
  constructor(socket, commandTimeoutMs = 25000) {
    this.socket = socket;
    this.commandTimeoutMs = commandTimeoutMs;
    this.buffer = "";
    this.lines = [];
    this.waiter = null;
    this.closed = false;

    this._attach(socket);
  }

  _attach(socket) {
    this.socket = socket;
    socket.on("data", (chunk) => {
      this.buffer += chunk.toString("latin1");
      while (true) {
        const idx = this.buffer.indexOf("\r\n");
        if (idx < 0) break;
        const line = this.buffer.slice(0, idx);
        this.buffer = this.buffer.slice(idx + 2);
        if (this.waiter) {
          const resolve = this.waiter.resolve;
          this.waiter = null;
          resolve(line);
        } else {
          this.lines.push(line);
        }
      }
    });
    socket.on("error", (err) => {
      this.closed = true;
      if (this.waiter) {
        const reject = this.waiter.reject;
        this.waiter = null;
        reject(new MailError("SMTP_NETWORK_ERROR", `SMTP socket error: ${err.message}`, { cause: err }));
      }
    });
    socket.on("close", () => {
      this.closed = true;
      if (this.waiter) {
        const reject = this.waiter.reject;
        this.waiter = null;
        reject(new MailError("SMTP_DISCONNECTED", "SMTP connection closed unexpectedly."));
      }
    });
  }

  upgradeTls(servername, tlsOptions = {}) {
    const rawSocket = this.socket;
    rawSocket.removeAllListeners("data");
    rawSocket.removeAllListeners("error");
    rawSocket.removeAllListeners("close");

    return new Promise((resolve, reject) => {
      const tlsSock = tls.connect(
        {
          socket: rawSocket,
          servername,
          minVersion: "TLSv1.2",
          ...tlsOptions,
        },
        () => {
          this._attach(tlsSock);
          resolve();
        },
      );
      tlsSock.once("error", (err) => {
        reject(new MailError("SMTP_TLS_ERROR", `STARTTLS upgrade failed: ${err.message}`, { cause: err }));
      });
    });
  }

  _nextLine() {
    if (this.lines.length) return Promise.resolve(this.lines.shift());
    if (this.closed) {
      return Promise.reject(new MailError("SMTP_DISCONNECTED", "SMTP connection is closed."));
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiter && this.waiter.resolve === onResolve) this.waiter = null;
        reject(new MailError("SMTP_TIMEOUT", "SMTP server timed out."));
      }, this.commandTimeoutMs);

      const onResolve = (line) => {
        clearTimeout(timer);
        resolve(line);
      };
      const onReject = (err) => {
        clearTimeout(timer);
        reject(err);
      };
      this.waiter = { resolve: onResolve, reject: onReject };
    });
  }

  async readResponse() {
    const lines = [];
    let code = 0;
    while (true) {
      const line = await this._nextLine();
      lines.push(line);
      const m = line.match(/^(\d{3})([ -])(.*)$/);
      if (!m) continue;
      code = Number(m[1]);
      if (m[2] === " ") {
        return { code, lines, message: lines.join("\n") };
      }
    }
  }

  async command(cmd) {
    this.socket.write(`${cmd}\r\n`, "utf8");
    return this.readResponse();
  }

  writeRaw(buf) {
    this.socket.write(buf);
  }

  close() {
    this.closed = true;
    try {
      this.socket.destroy();
    } catch {
      // ignore
    }
  }
}

function connectTlsSocket(host, port, timeoutMs, tlsOptions = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, arg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(arg);
    };
    const timer = setTimeout(() => {
      sock.destroy();
      done(reject, new MailError("SMTP_CONNECT_TIMEOUT", `Timed out connecting to SMTP ${host}:${port}.`));
    }, timeoutMs);

    const sock = tls.connect(
      {
        host,
        port,
        servername: host,
        minVersion: "TLSv1.2",
        ...tlsOptions,
      },
      () => done(resolve, sock),
    );
    sock.once("error", (err) => {
      done(reject, new MailError("SMTP_CONNECT_ERROR", `Failed to connect to SMTP ${host}:${port}: ${err.message}`, { cause: err }));
    });
  });
}

function connectPlainSocket(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, arg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(arg);
    };
    const timer = setTimeout(() => {
      sock.destroy();
      done(reject, new MailError("SMTP_CONNECT_TIMEOUT", `Timed out connecting to SMTP ${host}:${port}.`));
    }, timeoutMs);

    const sock = net.connect({ host, port }, () => done(resolve, sock));
    sock.once("error", (err) => {
      done(reject, new MailError("SMTP_CONNECT_ERROR", `Failed to connect to SMTP ${host}:${port}: ${err.message}`, { cause: err }));
    });
  });
}

async function openAuthenticatedSmtp(account, { connectTimeoutMs = 20000, tlsOptions = {} } = {}) {
  let session;
  let transportMode = "implicit-tls";

  try {
    const tlsSock = await connectTlsSocket(account.smtpHost, account.smtpPort, connectTimeoutMs, tlsOptions);
    session = new SmtpSession(tlsSock);
  } catch (tlsErr) {
    if (!account.allowStartTlsFallback) throw tlsErr;
    transportMode = "starttls";
    const plainSock = await connectPlainSocket(account.smtpHost, account.smtpFallbackPort || 25, connectTimeoutMs);
    session = new SmtpSession(plainSock);
  }

  try {
    const greet = await session.readResponse();
    if (greet.code !== 220) {
      throw new MailError("SMTP_GREETING_ERROR", `Unexpected SMTP greeting: ${greet.message}`);
    }

    let ehlo = await session.command("EHLO netease-mail-assistant.local");
    if (ehlo.code !== 250) {
      throw new MailError("SMTP_EHLO_ERROR", `SMTP EHLO rejected: ${ehlo.message}`);
    }

    if (transportMode === "starttls") {
      if (!/STARTTLS/i.test(ehlo.message)) {
        throw new MailError("SMTP_STARTTLS_UNSUPPORTED", "SMTP fallback port does not advertise STARTTLS.");
      }
      const stls = await session.command("STARTTLS");
      if (stls.code !== 220) {
        throw new MailError("SMTP_STARTTLS_FAILED", `STARTTLS failed: ${stls.message}`);
      }
      await session.upgradeTls(account.smtpHost, tlsOptions);
      ehlo = await session.command("EHLO netease-mail-assistant.local");
      if (ehlo.code !== 250) {
        throw new MailError("SMTP_EHLO_ERROR", `Post-STARTTLS EHLO rejected: ${ehlo.message}`);
      }
    }

    // Prefer AUTH LOGIN (most universally accepted by NetEase SMTP), fallback to AUTH PLAIN
    const supportsLogin = /AUTH[^\r\n]*LOGIN/i.test(ehlo.message);
    if (supportsLogin) {
      const r1 = await session.command("AUTH LOGIN");
      if (r1.code !== 334) {
        throw new MailError("SMTP_AUTH_FAILED", `SMTP AUTH LOGIN rejected: ${r1.message}`, { hint: HINTS.AUTH_CODE });
      }
      const r2 = await session.command(Buffer.from(account.email, "utf8").toString("base64"));
      if (r2.code !== 334) {
        throw new MailError("SMTP_AUTH_FAILED", `SMTP username rejected: ${r2.message}`, { hint: HINTS.AUTH_CODE });
      }
      const r3 = await session.command(Buffer.from(account.authCode, "utf8").toString("base64"));
      if (r3.code !== 235) {
        throw new MailError("SMTP_AUTH_FAILED", `SMTP authentication failed: ${r3.message}`, { hint: HINTS.AUTH_CODE });
      }
    } else {
      const token = Buffer.from(`\0${account.email}\0${account.authCode}`, "utf8").toString("base64");
      const r = await session.command(`AUTH PLAIN ${token}`);
      if (r.code !== 235) {
        throw new MailError("SMTP_AUTH_FAILED", `SMTP AUTH PLAIN failed: ${r.message}`, { hint: HINTS.AUTH_CODE });
      }
    }

    return { session, transportMode };
  } catch (err) {
    session.close();
    throw err;
  }
}

export async function verifySmtpConnection(account, options = {}) {
  const { session, transportMode } = await openAuthenticatedSmtp(account, options);
  try {
    await session.command("QUIT").catch(() => {});
  } finally {
    session.close();
  }
  return { ok: true, transportMode, host: account.smtpHost, port: transportMode === "starttls" ? account.smtpFallbackPort : account.smtpPort };
}

function dotStuff(rawBuf) {
  const text = rawBuf.toString("binary").replace(/\r?\n/g, "\r\n").replace(/(^|\r\n)\./g, "$1..");
  return Buffer.from(`${text}\r\n.\r\n`, "binary");
}

export async function sendViaSmtp(account, { from, recipients, rawMessage, messageId, tlsOptions = {} }) {
  if (!recipients || !recipients.length) {
    throw new MailError("SMTP_NO_RECIPIENTS", "At least one recipient is required.");
  }
  const { session, transportMode } = await openAuthenticatedSmtp(account, { tlsOptions });
  let sending = false;

  try {
    const mailFrom = await session.command(`MAIL FROM:<${from}>`);
    if (mailFrom.code !== 250) {
      throw new MailError("SMTP_MAIL_FROM_FAILED", `MAIL FROM rejected: ${mailFrom.message}`);
    }

    const accepted = [];
    const refused = [];
    for (const rcpt of recipients) {
      const r = await session.command(`RCPT TO:<${rcpt}>`);
      if (r.code === 250 || r.code === 251) {
        accepted.push(rcpt);
      } else {
        refused.push({ address: rcpt, code: r.code, message: r.message });
      }
    }

    if (!accepted.length) {
      throw new MailError(
        "SMTP_RECIPIENTS_REFUSED",
        "All recipients were refused by SMTP server; nothing was sent.",
        { hint: JSON.stringify(refused) },
      );
    }

    const dataStart = await session.command("DATA");
    if (dataStart.code !== 354) {
      throw new MailError("SMTP_DATA_REJECTED", `SMTP DATA rejected before sending: ${dataStart.message}`);
    }

    sending = true;
    session.writeRaw(dotStuff(rawMessage));
    const dataDone = await session.readResponse();
    if (dataDone.code !== 250) {
      throw new MailError("SMTP_SEND_FAILED", `SMTP rejected message body: ${dataDone.message}`);
    }

    await session.command("QUIT").catch(() => {});
    return {
      status: refused.length ? "partially_accepted" : "accepted",
      transportMode,
      messageId,
      accepted,
      refused,
    };
  } catch (err) {
    if (sending && !(err instanceof MailError && err.code === "SMTP_SEND_FAILED")) {
      throw new MailError(
        "SMTP_OUTCOME_UNKNOWN",
        `SMTP delivery outcome is unknown (${err.message}). Do NOT automatically retry; inspect your Sent folder for Message-ID ${messageId}.`,
        { cause: err },
      );
    }
    throw err;
  } finally {
    session.close();
  }
}
