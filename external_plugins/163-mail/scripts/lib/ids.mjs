import { MailError, normalizeEmail } from "./providers.mjs";

function toBase64Url(text) {
  return Buffer.from(text, "utf8").toString("base64url");
}

function fromBase64Url(encoded, field) {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) {
    throw new MailError("INVALID_MESSAGE_ID", `Malformed ${field} segment in message id.`);
  }
  return Buffer.from(encoded, "base64url").toString("utf8");
}

/**
 * Encode an opaque MessageRef: `<b64url(account)>.<b64url(rawFolder)>.<uidvalidity>.<uid>`
 */
export function encodeMessageRef({ account, folder, uidvalidity, uid }) {
  const email = normalizeEmail(account);
  if (typeof folder !== "string" || !folder) {
    throw new MailError("INVALID_MESSAGE_ID", "Folder is required to build a message id.");
  }
  const uv = Number(uidvalidity);
  const u = Number(uid);
  if (!Number.isInteger(uv) || uv <= 0 || !Number.isInteger(u) || u <= 0) {
    throw new MailError("INVALID_MESSAGE_ID", "uidvalidity and uid must be positive integers.");
  }
  return `${toBase64Url(email)}.${toBase64Url(folder)}.${uv}.${u}`;
}

export function decodeMessageRef(id) {
  if (typeof id !== "string" || !id.trim()) {
    throw new MailError("INVALID_MESSAGE_ID", "Message id must be a non-empty string.");
  }
  const parts = id.trim().split(".");
  if (parts.length !== 4) {
    throw new MailError("INVALID_MESSAGE_ID", "Invalid message id format.");
  }
  const [rawAccount, rawFolder, rawUv, rawUid] = parts;
  const account = normalizeEmail(fromBase64Url(rawAccount, "account"));
  const folder = fromBase64Url(rawFolder, "folder");
  if (!folder) {
    throw new MailError("INVALID_MESSAGE_ID", "Empty folder in message id.");
  }
  if (!/^\d+$/.test(rawUv) || !/^\d+$/.test(rawUid)) {
    throw new MailError("INVALID_MESSAGE_ID", "Invalid numeric UID segments in message id.");
  }
  const uidvalidity = Number(rawUv);
  const uid = Number(rawUid);
  if (!Number.isSafeInteger(uidvalidity) || uidvalidity <= 0 || !Number.isSafeInteger(uid) || uid <= 0) {
    throw new MailError("INVALID_MESSAGE_ID", "Out-of-range UID values in message id.");
  }
  return { account, folder, uidvalidity, uid };
}
