export const CLIENT_INFO = Object.freeze({
  name: "163-mail",
  version: "0.3.4",
  vendor: "zcode-community",
  "support-url": "https://github.com/zai-org/zcode-plugins",
});

export const PERSONAL_DOMAINS = new Set([
  "163.com",
  "126.com",
  "yeah.net",
  "188.com",
  "vip.163.com",
  "vip.126.com",
]);

export const ENTERPRISE_PRESETS = Object.freeze({
  hz: {
    label: "网易企业邮（华东/默认）",
    imapHost: "imaphz.qiye.163.com",
    imapPort: 993,
    smtpHost: "smtphz.qiye.163.com",
    smtpPort: 465,
  },
  global: {
    label: "网易企业邮（通用）",
    imapHost: "imap.qiye.163.com",
    imapPort: 993,
    smtpHost: "smtp.qiye.163.com",
    smtpPort: 465,
  },
  ym: {
    label: "网易免费企业邮（ym.163.com）",
    imapHost: "imap.ym.163.com",
    imapPort: 993,
    smtpHost: "smtp.ym.163.com",
    smtpPort: 465,
  },
});

export const HINTS = Object.freeze({
  AUTH_CODE:
    "网易邮箱必须使用「客户端授权码」而非网页登录密码。请登录网页版网易邮箱 → 设置 → POP3/SMTP/IMAP → 开启 IMAP/SMTP 服务并生成授权码。(NetEase Mail requires a client authorization code, not your web password.)",
  UNSAFE_LOGIN:
    "网易服务器返回 Unsafe Login：请确认已在网页端开启 IMAP/SMTP 服务、授权码未失效，且账号未被风控；如为企业邮箱，请确认 IMAP 主机与企业管理员策略。(NetEase returned Unsafe Login; verify IMAP/SMTP is enabled and the auth code is active.)",
  RECEIVE_WINDOW:
    "提示：网易邮箱网页端「设置 → 客户端设置 → 收取选项」默认可能仅允许收取近 30 天邮件，如需检索更早邮件请在网页端改为「收取全部邮件」。",
  SETUP_GUIDE:
    "尚未配置网易邮箱账号。可调用 open_setup_wizard 打开本地安全配置页（授权码不经过对话），或设置环境变量 NETEASE_MAIL_USER 与 NETEASE_MAIL_AUTH_CODE。",
});

export class MailError extends Error {
  constructor(code, message, { hint = "", retryable = false, cause = undefined } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = "MailError";
    this.code = code;
    this.hint = hint;
    this.retryable = retryable;
  }

  toJSON() {
    const out = { code: this.code, message: this.message };
    if (this.hint) out.hint = this.hint;
    if (this.retryable) out.retryable = true;
    return out;
  }
}

const EMAIL_RE = /^[^\s@<>",;\\]+@[^\s@<>",;\\]+\.[^\s@<>",;\\]+$/;

export function normalizeEmail(address) {
  if (typeof address !== "string") {
    throw new MailError("INVALID_EMAIL", "Email address must be a string.");
  }
  const trimmed = address.trim().toLowerCase();
  if (!trimmed || trimmed.length > 254 || !EMAIL_RE.test(trimmed)) {
    throw new MailError("INVALID_EMAIL", `Invalid email address: ${address}`);
  }
  return trimmed;
}

export function domainOf(address) {
  const email = normalizeEmail(address);
  return email.slice(email.lastIndexOf("@") + 1);
}

export function validateHost(host, fieldName = "host") {
  if (typeof host !== "string" || !host.trim()) {
    throw new MailError("INVALID_CONFIG", `${fieldName} must be a non-empty hostname.`);
  }
  const value = host.trim();
  if (value.length > 253 || /[\s/\\:@\r\n]/.test(value)) {
    throw new MailError("INVALID_CONFIG", `Invalid ${fieldName}: ${value}`);
  }
  return value;
}

export function validatePort(port, fallback) {
  if (port === undefined || port === null || port === "") return fallback;
  const num = Number(port);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new MailError("INVALID_CONFIG", `Invalid port number: ${port}`);
  }
  return num;
}

export function resolveServerConfig(account) {
  const email = normalizeEmail(account.email);
  const domain = domainOf(email);
  const isPersonal = PERSONAL_DOMAINS.has(domain) && account.provider !== "enterprise";

  let defaultImapHost;
  let defaultSmtpHost;
  let providerKind;

  if (isPersonal) {
    defaultImapHost = `imap.${domain}`;
    defaultSmtpHost = `smtp.${domain}`;
    providerKind = "personal";
  } else {
    const presetKey =
      account.enterprisePreset && ENTERPRISE_PRESETS[account.enterprisePreset]
        ? account.enterprisePreset
        : "hz";
    const preset = ENTERPRISE_PRESETS[presetKey];
    defaultImapHost = preset.imapHost;
    defaultSmtpHost = preset.smtpHost;
    providerKind = "enterprise";
  }

  return {
    email,
    domain,
    provider: providerKind,
    imapHost: validateHost(account.imapHost || defaultImapHost, "imapHost"),
    imapPort: validatePort(account.imapPort, 993),
    smtpHost: validateHost(account.smtpHost || defaultSmtpHost, "smtpHost"),
    smtpPort: validatePort(account.smtpPort, 465),
    smtpFallbackPort: validatePort(account.smtpFallbackPort, 25),
    allowStartTlsFallback: account.allowStartTlsFallback !== false,
  };
}
