const REDACT_PATTERNS = [
  // Fenced code blocks often carry private code, logs, or secrets.
  [/```[\s\S]*?```/g, " [code omitted] "],
  // Common provider and bearer tokens.
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer [redacted]"],
  [/\b(?:sk|ts|pk|rk|ghp|gho|glpat|xoxb|xoxp|AIza)[-_A-Za-z0-9]{12,}\b/g, "[redacted-key]"],
  // Key-value assignments for credentials.
  [/\b([A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD|PASSWD|AUTH)[A-Z0-9_]*)\s*[:=]\s*["']?[^\s"'`]{6,}["']?/gi, "$1=[redacted]"],
  // Sensitive URL query params.
  [/([?&](?:api_?key|token|secret|key|auth|password|sig)=)[^&\s]+/gi, "$1[redacted]"],
  // Long opaque hex or base64-like tokens.
  [/\b[a-f0-9]{32,}\b/gi, "[redacted-hex]"],
  [/\b[A-Za-z0-9+/=_-]{48,}\b/g, "[redacted-secret]"],
  // Strip local OS username from absolute paths.
  [/([A-Za-z]:[\\/]+Users[\\/]+)[^\\/\s]+/gi, "$1[user]"],
  [/(\/(?:home|Users)\/)[^/\s]+/g, "$1[user]"],
];

export function sanitizePromptForExternal(rawPrompt, maxChars = 500) {
  if (typeof rawPrompt !== "string") return "";
  let text = rawPrompt;
  for (const [pattern, replacement] of REDACT_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  text = text.replace(/\s+/g, " ").trim();
  if (text.length <= maxChars) return text;
  const head = text.slice(0, Math.floor(maxChars * 0.72)).trimEnd();
  const tail = text.slice(-Math.floor(maxChars * 0.22)).trimStart();
  return `${head} ... ${tail}`.slice(0, maxChars);
}

export function isLowSignalPrompt(rawPrompt) {
  if (typeof rawPrompt !== "string") return true;
  const compact = rawPrompt.replace(/[\s,.!?;:，。！？；：、'"`()（）[\]【】]+/g, "").trim();
  if (!compact) return true;
  if (/^(?:好的|好|行|可以|嗯|收到|继续|谢谢|感谢|明白|了解|知道了|ok|okay|yes|no|thanks|thx|continue|go|sure|yep|nope)$/iu.test(compact)) {
    return true;
  }
  return compact.length < 4 && !/[A-Za-z0-9_-]{3,}/.test(compact);
}
