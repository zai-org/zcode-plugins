import { execFile } from "node:child_process";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { MailError, normalizeEmail, resolveServerConfig } from "./providers.mjs";
import { normalizeMode } from "./safety.mjs";

const execFileAsync = promisify(execFile);

const KEYCHAIN_SERVICE = "netease-mail-assistant";

export function defaultConfigDir() {
  if (process.platform === "win32" && process.env.APPDATA) {
    return join(process.env.APPDATA, "netease-mail-assistant");
  }
  return join(homedir(), ".config", "netease-mail-assistant");
}

export function getConfigFilePath() {
  if (process.env.NETEASE_MAIL_CONFIG && process.env.NETEASE_MAIL_CONFIG.trim()) {
    return resolve(process.env.NETEASE_MAIL_CONFIG.trim());
  }
  return join(defaultConfigDir(), "config.json");
}

export function getSecretsFilePath() {
  return join(dirname(getConfigFilePath()), "secrets.json");
}

export function getDownloadDir() {
  if (process.env.NETEASE_MAIL_DOWNLOAD_DIR && process.env.NETEASE_MAIL_DOWNLOAD_DIR.trim()) {
    return resolve(process.env.NETEASE_MAIL_DOWNLOAD_DIR.trim());
  }
  return join(homedir(), ".netease-mail-assistant", "downloads");
}

export function getAttachmentRoots() {
  const raw = process.env.NETEASE_MAIL_ATTACHMENT_ROOTS;
  if (!raw || !raw.trim()) return [];
  const sep = process.platform === "win32" ? ";" : ":";
  return raw
    .split(sep)
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => resolve(item));
}

export function envKeyForEmail(email) {
  return `NETEASE_MAIL_AUTH_CODE__${normalizeEmail(email).replace(/[^a-z0-9]/g, "_").toUpperCase()}`;
}

async function ensurePrivateDir(dirPath) {
  await mkdir(dirPath, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") {
    try {
      await chmod(dirPath, 0o700);
    } catch {
      // ignore chmod failures on restricted filesystems
    }
  }
}

async function atomicWriteJson(filePath, data) {
  await ensurePrivateDir(dirname(filePath));
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmpPath, JSON.stringify(data, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  if (process.platform !== "win32") {
    try {
      await chmod(tmpPath, 0o600);
    } catch {
      // ignore
    }
  }
  await rename(tmpPath, filePath);
}

async function readJsonIfExists(filePath) {
  try {
    const raw = await readFile(filePath, "utf8");
    return JSON.parse(raw);
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw new MailError("INVALID_CONFIG", `Failed to read ${filePath}: ${err.message}`);
  }
}

async function runWithStdin(command, args, stdinText) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = execFile(command, args, { windowsHide: true, timeout: 15000 }, (err, stdout, stderr) => {
      if (err) {
        rejectPromise(new Error(stderr?.trim() || err.message));
        return;
      }
      resolvePromise(stdout);
    });
    if (child.stdin) {
      child.stdin.write(stdinText, "utf8");
      child.stdin.end();
    }
  });
}

async function dpapiProtect(plaintext) {
  const script = [
    "Add-Type -AssemblyName System.Security;",
    "$raw = [Console]::In.ReadToEnd();",
    "$bytes = [System.Text.Encoding]::UTF8.GetBytes($raw);",
    "$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);",
    "[Console]::Out.Write([Convert]::ToBase64String($enc));",
  ].join(" ");
  const out = await runWithStdin(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    plaintext,
  );
  return `dpapi:${out.trim()}`;
}

async function dpapiUnprotect(encoded) {
  const b64 = encoded.slice("dpapi:".length);
  const script = [
    "Add-Type -AssemblyName System.Security;",
    "$b64 = [Console]::In.ReadToEnd().Trim();",
    "$enc = [Convert]::FromBase64String($b64);",
    "$bytes = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);",
    "[Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($bytes));",
  ].join(" ");
  return runWithStdin("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], b64);
}

async function macKeychainSet(email, secret) {
  const escapedEmail = email.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const escapedSecret = secret.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const cmd = `add-generic-password -U -s "${KEYCHAIN_SERVICE}" -a "${escapedEmail}" -w "${escapedSecret}"\n`;
  await runWithStdin("/usr/bin/security", ["-i"], cmd);
}

async function macKeychainGet(email) {
  try {
    const { stdout } = await execFileAsync("/usr/bin/security", [
      "find-generic-password",
      "-s",
      KEYCHAIN_SERVICE,
      "-a",
      email,
      "-w",
    ]);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

export async function saveSecret(email, authCode) {
  const normalized = normalizeEmail(email);
  if (typeof authCode !== "string" || !authCode.trim()) {
    throw new MailError("INVALID_CONFIG", "Authorization code cannot be empty.");
  }
  const cleanSecret = authCode.trim();

  if (process.platform === "darwin") {
    try {
      await macKeychainSet(normalized, cleanSecret);
      return { backend: "macos-keychain" };
    } catch {
      // fall through to private file
    }
  }

  const secretsPath = getSecretsFilePath();
  const store = (await readJsonIfExists(secretsPath)) || { version: 1, secrets: {} };
  if (!store.secrets || typeof store.secrets !== "object") store.secrets = {};

  if (process.platform === "win32") {
    try {
      store.secrets[normalized] = await dpapiProtect(cleanSecret);
      await atomicWriteJson(secretsPath, store);
      return { backend: "windows-dpapi" };
    } catch {
      // fall back to local private JSON file with warning
    }
  }

  store.secrets[normalized] = `plain:${cleanSecret}`;
  await atomicWriteJson(secretsPath, store);
  return { backend: "private-file" };
}

export async function loadSecret(email) {
  const normalized = normalizeEmail(email);

  // 1. Per-account env override
  const perAccountEnv = process.env[envKeyForEmail(normalized)];
  if (perAccountEnv && perAccountEnv.trim()) {
    return { authCode: perAccountEnv.trim(), source: "env" };
  }

  // 2. Single-account env convenience
  if (
    process.env.NETEASE_MAIL_USER &&
    process.env.NETEASE_MAIL_USER.trim().toLowerCase() === normalized &&
    process.env.NETEASE_MAIL_AUTH_CODE &&
    process.env.NETEASE_MAIL_AUTH_CODE.trim()
  ) {
    return { authCode: process.env.NETEASE_MAIL_AUTH_CODE.trim(), source: "env" };
  }

  // 3. macOS Keychain
  if (process.platform === "darwin") {
    const kc = await macKeychainGet(normalized);
    if (kc) return { authCode: kc, source: "macos-keychain" };
  }

  // 4. Local secrets store (Windows DPAPI or 0600 file)
  const store = await readJsonIfExists(getSecretsFilePath());
  const entry = store?.secrets?.[normalized];
  if (typeof entry === "string" && entry) {
    if (entry.startsWith("dpapi:")) {
      const value = await dpapiUnprotect(entry);
      return { authCode: value, source: "windows-dpapi" };
    }
    if (entry.startsWith("plain:")) {
      return { authCode: entry.slice("plain:".length), source: "private-file" };
    }
  }

  return { authCode: null, source: "missing" };
}

export async function readConfigFile() {
  const existing = await readJsonIfExists(getConfigFilePath());
  if (!existing) {
    return { version: 1, mode: "draft", defaultAccount: null, accounts: [] };
  }
  return {
    version: 1,
    mode: normalizeMode(existing.mode, "draft"),
    defaultAccount: existing.defaultAccount ? normalizeEmail(existing.defaultAccount) : null,
    accounts: Array.isArray(existing.accounts) ? existing.accounts : [],
  };
}

export async function upsertAccountConfig(accountInput, authCode, { mode = undefined, setDefault = true } = {}) {
  const resolved = resolveServerConfig(accountInput);
  const config = await readConfigFile();
  if (mode) config.mode = normalizeMode(mode, config.mode);

  const record = {
    email: resolved.email,
    provider: resolved.provider,
    enterprisePreset: accountInput.enterprisePreset || undefined,
    imapHost: resolved.imapHost,
    imapPort: resolved.imapPort,
    smtpHost: resolved.smtpHost,
    smtpPort: resolved.smtpPort,
    label: typeof accountInput.label === "string" ? accountInput.label.trim() || undefined : undefined,
  };

  const idx = config.accounts.findIndex((item) => normalizeEmail(item.email) === resolved.email);
  if (idx >= 0) config.accounts[idx] = record;
  else config.accounts.push(record);

  if (setDefault || !config.defaultAccount) {
    config.defaultAccount = resolved.email;
  }

  let secretResult = null;
  if (authCode) {
    secretResult = await saveSecret(resolved.email, authCode);
  }
  await atomicWriteJson(getConfigFilePath(), config);
  return { configPath: getConfigFilePath(), account: record, mode: config.mode, secretBackend: secretResult?.backend || "unchanged" };
}

export async function removeAccount(email) {
  const target = normalizeEmail(email);
  const config = await readConfigFile();
  const before = config.accounts.length;
  config.accounts = config.accounts.filter((item) => normalizeEmail(item.email) !== target);
  if (config.accounts.length === before) {
    throw new MailError("ACCOUNT_NOT_FOUND", `Account "${target}" is not configured.`);
  }
  if (config.defaultAccount === target) {
    config.defaultAccount = config.accounts[0] ? config.accounts[0].email : null;
  }
  await atomicWriteJson(getConfigFilePath(), config);

  // Best-effort secret removal from every backend
  const removedBackends = [];
  if (process.platform === "darwin") {
    try {
      await execFileAsync("/usr/bin/security", [
        "delete-generic-password",
        "-s",
        KEYCHAIN_SERVICE,
        "-a",
        target,
      ]);
      removedBackends.push("macos-keychain");
    } catch {
      // not present
    }
  }
  const store = await readJsonIfExists(getSecretsFilePath());
  if (store && store.secrets && typeof store.secrets[target] === "string") {
    delete store.secrets[target];
    await atomicWriteJson(getSecretsFilePath(), store);
    removedBackends.push(process.platform === "win32" ? "windows-dpapi" : "private-file");
  }
  return { removed: target, defaultAccount: config.defaultAccount, remaining: config.accounts.length, secretRemovedFrom: removedBackends };
}

export async function setDefaultAccount(email) {
  const target = normalizeEmail(email);
  const config = await readConfigFile();
  const found = config.accounts.some((item) => normalizeEmail(item.email) === target);
  if (!found) {
    throw new MailError("ACCOUNT_NOT_FOUND", `Account "${target}" is not configured.`);
  }
  config.defaultAccount = target;
  await atomicWriteJson(getConfigFilePath(), config);
  return { defaultAccount: target };
}

export async function listAccountsWithCredentialStatus() {
  const config = await readConfigFile();
  const out = [];
  for (const item of config.accounts) {
    const resolved = resolveServerConfig(item);
    const { source } = await loadSecret(resolved.email);
    out.push({
      email: resolved.email,
      provider: resolved.provider,
      imapHost: `${resolved.imapHost}:${resolved.imapPort}`,
      smtpHost: `${resolved.smtpHost}:${resolved.smtpPort}`,
      label: item.label || "",
      isDefault: config.defaultAccount === resolved.email,
      credentialSource: source,
      hasCredential: source !== "missing",
    });
  }
  return {
    mode: config.mode,
    defaultAccount: config.defaultAccount,
    accounts: out,
    configPath: getConfigFilePath(),
  };
}

export async function loadRuntimeConfig() {
  const fileConfig = await readConfigFile();
  const mode = normalizeMode(process.env.NETEASE_MAIL_MODE || fileConfig.mode, "draft");

  const accountsMap = new Map();
  for (const item of fileConfig.accounts) {
    const resolved = resolveServerConfig(item);
    accountsMap.set(resolved.email, { ...resolved, label: item.label || "", configSource: "file" });
  }

  // Merge single-account env configuration
  if (process.env.NETEASE_MAIL_USER && process.env.NETEASE_MAIL_USER.trim()) {
    const envResolved = resolveServerConfig({
      email: process.env.NETEASE_MAIL_USER,
      provider: process.env.NETEASE_MAIL_PROVIDER || undefined,
      enterprisePreset: process.env.NETEASE_MAIL_ENTERPRISE_PRESET || undefined,
      imapHost: process.env.NETEASE_MAIL_IMAP_HOST || undefined,
      imapPort: process.env.NETEASE_MAIL_IMAP_PORT || undefined,
      smtpHost: process.env.NETEASE_MAIL_SMTP_HOST || undefined,
      smtpPort: process.env.NETEASE_MAIL_SMTP_PORT || undefined,
    });
    accountsMap.set(envResolved.email, { ...envResolved, label: "env", configSource: "env" });
  }

  const accounts = [];
  for (const acc of accountsMap.values()) {
    const { authCode, source } = await loadSecret(acc.email);
    accounts.push({ ...acc, authCode, credentialSource: source, hasCredential: Boolean(authCode) });
  }

  let defaultAccount = fileConfig.defaultAccount;
  if (process.env.NETEASE_MAIL_USER && process.env.NETEASE_MAIL_USER.trim()) {
    defaultAccount = normalizeEmail(process.env.NETEASE_MAIL_USER);
  }
  if (!defaultAccount || !accountsMap.has(defaultAccount)) {
    defaultAccount = accounts[0]?.email || null;
  }

  return {
    mode,
    defaultAccount,
    accounts,
    configPath: getConfigFilePath(),
    downloadDir: getDownloadDir(),
    attachmentRoots: getAttachmentRoots(),
  };
}

export function selectAccount(runtimeConfig, requestedAccount) {
  if (!runtimeConfig.accounts.length) {
    throw new MailError(
      "NOT_CONFIGURED",
      "No NetEase Mail account is configured.",
      { hint: "请先运行 open_setup_wizard 打开本地配置页，或配置环境变量 NETEASE_MAIL_USER 与 NETEASE_MAIL_AUTH_CODE。" },
    );
  }
  const targetEmail = requestedAccount
    ? normalizeEmail(requestedAccount)
    : runtimeConfig.defaultAccount;
  const found = runtimeConfig.accounts.find((a) => a.email === targetEmail);
  if (!found) {
    throw new MailError(
      "ACCOUNT_NOT_FOUND",
      `Account "${requestedAccount}" is not configured.`,
      { hint: `当前已配置账号：${runtimeConfig.accounts.map((a) => a.email).join(", ")}` },
    );
  }
  if (!found.authCode) {
    throw new MailError(
      "MISSING_CREDENTIAL",
      `No authorization code found for ${found.email}.`,
      { hint: `请通过 open_setup_wizard 重新保存授权码，或设置环境变量 ${envKeyForEmail(found.email)}。` },
    );
  }
  return found;
}
