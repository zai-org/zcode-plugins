

















"use strict";
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ENC_PREFIX = "enc:v1:";
const QUOTA_PATH = "/api/monitor/usage/quota/limit";
const TTL_MS = 5 * 60 * 1000;             
const TTL_BALANCE_MS = 5 * 60 * 1000;     
const FETCH_TIMEOUT_MS = 10 * 1000;
const BODY_LIMIT = 256 * 1024;
const BACKOFF_MS = [30 * 1000, 2 * 60 * 1000, 10 * 60 * 1000, 10 * 60 * 1000];
const PARSE_BACKOFF_MS = 30 * 60 * 1000;
const NOT_CONFIGURED_RETRY_MS = 60 * 1000;
const EXP_SOON_MS = 2 * 60 * 1000;
const EXP_RETRY_MS = 5 * 60 * 1000;


const RESET_PATH = "/api/v1/coding-plan/reset/status";
const RESET_TTL_MS = 2 * 60 * 1000;       
const RESET_LIST_TTL_MS = RESET_TTL_MS;   
const RESET_POKE_GAP_MS = 30 * 1000;      
const HOVER_POKE_GAP_MS = 60 * 1000;      
const RESET_PARSE_BACKOFF_MS = 15 * 60 * 1000;

 
function sha16(v) { return crypto.createHash("sha256").update(String(v)).digest("hex").slice(0, 16); }
function qErr(code, message, extra) {
  return Object.assign(new Error(message), Object.assign({ code }, extra || {}));
}
function clampPct(x) { return Number.isNaN(x) ? 0 : Math.max(0, Math.min(100, x)); }   
 
function isTeamProviderId(p) { return /(^|[-:])team([-:]|$)/.test(String(p || "")); }
 
function teamFamilyOf(p) {
  const s = String(p || "");
  if (s === "account:bigmodel-team-coding-plan") return "bigmodel";
  if (s === "account:zai-team-coding-plan") return "zai";
  return null;
}
function parseRetryAfterMs(v) {
  if (v == null) return null;
  const sec = Number(v);
  if (isFinite(sec) && sec >= 0) return Math.min(Math.max(sec * 1000, 30 * 1000), 10 * 60 * 1000);
  return 60 * 1000;
}
function jwtExpMs(token) {
  try {
    const payload = String(token).split(".")[1];
    if (!payload) return null;
    const json = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return typeof json.exp === "number" && json.exp > 0 ? json.exp * 1000 : null;
  } catch (e) { return null; }
}

 
function deriveSecret(env) {
  const conf = env.ZCODE_CREDENTIAL_SECRET;
  if (conf) return conf;
  let username = "unknown";
  try { username = os.userInfo().username; } catch (e) {   }
  return `zcode-credential-fallback:${os.platform()}:${os.homedir()}:${username}`;
}
function deriveCipherKey(env) { return crypto.createHash("sha256").update(deriveSecret(env)).digest(); }
function decryptV1Value(value, key) {
  if (typeof value !== "string") return value;
   
  if (value.startsWith("enc:") && !value.startsWith(ENC_PREFIX)) return null;
  if (!value.startsWith(ENC_PREFIX)) return value;
  const parts = value.slice(ENC_PREFIX.length).split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || parts[2] === undefined) return null;
  let iv, tag, ct;
  try {
    iv = Buffer.from(parts[0], "base64url");
    tag = Buffer.from(parts[1], "base64url");
    ct = Buffer.from(parts[2], "base64url");
  } catch (e) { return null; }
  if (iv.length !== 12 || tag.length !== 16) return null;
  try {
    const d = crypto.createDecipheriv("aes-256-gcm", key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
  } catch (e) { return null; }
}







const ENC_V2_PFX = "enc:v2:";
const V2_SERVICE = "ZCode Credential Encryption";
const V2_KEY_RE = /^[A-Za-z0-9_-]{43}$/;   

function keyIdOf(key) { return crypto.createHash("sha256").update(key).digest("hex").slice(0, 24); }

function openV2Seal(seal, key) {
  const parts = seal.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || parts[2] === undefined) return null;
  let iv, tag, ct;
  try {
    iv = Buffer.from(parts[0], "base64url");
    tag = Buffer.from(parts[1], "base64url");
    ct = Buffer.from(parts[2], "base64url");
  } catch (e) { return null; }
  if (iv.length !== 12 || tag.length !== 16) return null;
  try {
    const d = crypto.createDecipheriv("aes-256-gcm", key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]).toString("utf8");
  } catch (e) { return null; }
}

 
const hostKeyringByDir = new Map();
function loadHostKeyring(resourcesDir) {
  const dir = String(resourcesDir || "");
  if (!dir) return null;
  if (hostKeyringByDir.has(dir)) return hostKeyringByDir.get(dir);
  let mod = null;
  const tries = [];
   
  tries.push(() => require(path.join(dir, "app.asar", "node_modules", "@napi-rs", "keyring")));
  try {   
    const scope = path.join(dir, "app.asar.unpacked", "node_modules", "@napi-rs");
    for (const name of fs.readdirSync(scope)) {
      if (!/^keyring-/.test(name)) continue;
      const pdir = path.join(scope, name);
      for (const f of fs.readdirSync(pdir)) {
        if (f.endsWith(".node")) tries.push(((p, f2) => () => require(path.join(p, f2)))(pdir, f));
      }
    }
  } catch (e) {   }
  for (const t of tries) {
    try {
      const m = t();
      if (m && (m.AsyncEntry || m.Entry)) { mod = m; break; }
    } catch (e) {   }
  }
  hostKeyringByDir.set(dir, mod);
  return mod;
}





function readManagedSecret(ctx) {
  const env = ctx.env || {};
  if (env.ZCODE_CREDENTIAL_SECRET && env.ZCODE_CREDENTIAL_SECRET_FILE) { ctx.lastError = "managed secret misconfigured"; return null; }
  if (env.ZCODE_CREDENTIAL_SECRET) return env.ZCODE_CREDENTIAL_SECRET;
  if (env.ZCODE_CREDENTIAL_SECRET_FILE) {
    try { return (ctx.readFileRaw || ((p) => fs.readFileSync(p, "utf8")))(env.ZCODE_CREDENTIAL_SECRET_FILE); }
    catch (e) { ctx.lastError = "managed secret file unreadable"; return null; }
  }
  if (ctx.credsDir) {
    try {
      const p = path.join(ctx.credsDir, "credential-secret");
      const st = fs.statSync(p);
      if (st.isFile() && st.size >= 32 && st.size <= 4096 &&
          (process.platform === "win32" || (st.mode & 63) === 0)) {
        return (ctx.readFileRaw || ((q) => fs.readFileSync(q, "utf8")))(p);
      }
    } catch (e) {   }
  }
  return null;
}

async function ensureV2Key(ctx, force) {
  const cur = ctx.cache.get(ctx.credsPath) || null;
  if (cur && !force) return cur;   
  if (ctx.keyFailedAt && Date.now() - ctx.keyFailedAt < 60000) return cur;   
  ctx.lastError = "";   
  const env = ctx.env || process.env;
  let secret = readManagedSecret(ctx), source = "";
  if (ctx.lastError) { ctx.keyFailedAt = ctx.retryNow ? 0 : Date.now(); ctx.retryNow = false; return cur; }   
  let key;
  if (secret !== null) {
    

    const blen = Buffer.byteLength(secret, "utf8");
    if (env.ZCODE_CREDENTIAL_SECRET_FILE && (blen < 32 || blen > 4096)) { ctx.lastError = "managed secret file length invalid"; ctx.keyFailedAt = Date.now(); return cur; }
    key = crypto.createHash("sha256").update(secret).digest();
    source = "env";
  } else {
    const mod = ctx.keyringMod !== undefined ? ctx.keyringMod : loadHostKeyring(ctx.resourcesDir);
    if (!mod || !(mod.AsyncEntry || mod.Entry)) { ctx.lastError = "host keyring unavailable"; ctx.keyFailedAt = ctx.retryNow ? 0 : Date.now(); ctx.retryNow = false; return cur; }
    try {
      const E = mod.AsyncEntry || mod.Entry;
      const account = crypto.createHash("sha256").update(String(ctx.credsPath)).digest("hex");
      secret = await new E(V2_SERVICE, account, { linux: { store: "secret-service" } }).getPassword();
    } catch (e) { ctx.lastError = "keychain read failed"; ctx.keyFailedAt = ctx.retryNow ? 0 : Date.now(); ctx.retryNow = false; return cur; }
    source = "os";
    if (typeof secret !== "string" || !V2_KEY_RE.test(secret)) { ctx.lastError = "key shape invalid"; ctx.keyFailedAt = ctx.retryNow ? 0 : Date.now(); ctx.retryNow = false; return cur; }
    key = Buffer.from(secret, "base64url");
    if (key.length !== 32) { ctx.lastError = "key length invalid"; ctx.keyFailedAt = ctx.retryNow ? 0 : Date.now(); ctx.retryNow = false; return cur; }
  }
  const ent = { key, keyId: keyIdOf(key), source };
  ctx.cache.set(ctx.credsPath, ent);   
  ctx.lastError = "";
  ctx.keyFailedAt = 0;
  ctx.retryNow = false;   
  return ent;
}

function makeHostDecryptor(opts) {
  const o = opts || {};
  const ctx = {
    credsPath: o.credsPath || "",
    credsDir: o.credsDir || "",
    resourcesDir: o.resourcesDir !== undefined ? o.resourcesDir : ((typeof process !== "undefined" && process.resourcesPath) || ""),
    env: o.env || process.env,
    readFileRaw: o.readFileRaw,
    keyringMod: o.keyringMod,   
    cache: new Map(), lastError: "", pending: 0, ensuring: null, keyFailedAt: 0, mismatchAt: 0, retryNow: false,
  };
  function ensureKey(force) {
    if (ctx.ensuring) return ctx.ensuring;
    ctx.ensuring = ensureV2Key(ctx, force).finally(() => { ctx.ensuring = null; ctx.pending = 0; });
    return ctx.ensuring;
  }
  function decrypt(enc, legacyKey) {
    if (typeof enc !== "string") return enc;
    if (!enc.startsWith(ENC_V2_PFX)) return decryptV1Value(enc, legacyKey);
    const parts = enc.slice(ENC_V2_PFX.length).split(":");
    if (parts.length !== 3 || !/^(os|env)$/.test(parts[0]) || !/^[a-f0-9]{24}$/.test(parts[1])) return null;
    const ent = ctx.cache.get(ctx.credsPath);
    if (!ent || parts[0] !== ent.source || parts[1] !== ent.keyId) {
      

      const now = Date.now();
      


      const mismatchDue = !ctx.mismatchAt || now - ctx.mismatchAt >= 60000;
      const cooldownDue = !ctx.keyFailedAt || now - ctx.keyFailedAt >= 60000;
      if (mismatchDue && cooldownDue) {
        ctx.mismatchAt = now;
        ctx.keyFailedAt = 0;
        try { void ensureKey(true); } catch (e) {   }
        ctx.pending = 1;
      }
      return null;
    }
    return openV2Seal(parts[2], ent.key);
  }
  return { ctx, ensureKey, decrypt, keyPending: () => !!ctx.pending };
}



let defaultDec = makeHostDecryptor({ env: process.env });
function setDefaultDecryptCtx(opts) { defaultDec = makeHostDecryptor(opts || {}); }
function ensureDefaultV2Key() { return defaultDec.ensureKey(); }
function v2KeyPending() { return defaultDec.keyPending(); }


function v2KeyRetryNow() {
  const ctx = defaultDec.ctx;
  if (ctx.ensuring) { ctx.retryNow = true; return; }
  ctx.keyFailedAt = 0;
  ctx.mismatchAt = 0;
}
function decryptValue(value, key) {
  if (typeof value === "string" && value.startsWith(ENC_V2_PFX)) return defaultDec.decrypt(value, key);
  return decryptV1Value(value, key);
}











const HOST_ALT_CRED_KEYS = {
  bigmodel: [{ key: "oauth:linked_bigmodel", field: "accessToken" }],
  zai: [{ key: "oauth:zai_cn:access_token" }],
};





function hostCredDecrypt(raw, fam, credKey, env, decrypt, altFirst) {
  if (!raw || typeof raw !== "object") return null;
  let enc = null, field = null, usedKey = credKey;
  if (altFirst) {
    for (const alt of HOST_ALT_CRED_KEYS[fam] || []) {
      const e = raw[alt.key];
      if (typeof e === "string" && e) { enc = e; field = alt.field || null; usedKey = alt.key; break; }
    }
  }
  if (!enc && typeof raw[credKey] === "string" && raw[credKey]) { enc = raw[credKey]; usedKey = credKey; field = null; }
  if (!enc && !altFirst) {
    for (const alt of HOST_ALT_CRED_KEYS[fam] || []) {
      const e = raw[alt.key];
      if (typeof e === "string" && e) { enc = e; field = alt.field || null; usedKey = alt.key; break; }
    }
  }
  if (!enc) return null;   
  const dec = typeof decrypt === "function" ? decrypt : decryptValue;
  let token = dec(enc, deriveCipherKey(env));
  if (token && field) {
    try {
      const obj = JSON.parse(token);
      token = typeof obj[field] === "string" && obj[field] ? obj[field] : null;
    } catch (e) { token = null; }
  }
  return { token: token || null, enc, key: usedKey };   
}

 
function isNoPlanMessage(msg) {
  const m = String(msg || "").toLowerCase();
  const compact = m.replace(/[\s_-]/g, "");
  return compact.indexOf("codingplan") >= 0 &&
    ["不存在", "没有", "未开通", "not exist", "not found", "not have", "doesn't have", "no coding plan", "not subscribed"]
      .some((kw) => m.indexOf(kw) >= 0);
}
function pctOf(limit) {
  if (typeof limit.percentage === "number" && limit.percentage >= 0) {
    if (typeof limit.currentValue === "number" && typeof limit.usage === "number" &&
        limit.usage > 0 && limit.currentValue >= 0) {
      return Math.round(clampPct((limit.currentValue / limit.usage) * 100) * 10) / 10;
    }
    return Math.round(clampPct(limit.percentage) * 10) / 10;
  }
  if (typeof limit.currentValue === "number" && typeof limit.usage === "number" &&
      limit.usage > 0 && limit.currentValue >= 0) {
    return Math.round(clampPct((limit.currentValue / limit.usage) * 100) * 10) / 10;
  }
  return null;
}
function resetOf(v) {
  if (typeof v === "number" && isFinite(v)) {
    if (v <= 0) return null;
    return v < 1e12 ? v * 1000 : v;
  }
  if (typeof v === "string" && v) return v;
  return null;
}
function usageDetailsOf(limit) {
  const out = [];
  if (Array.isArray(limit && limit.usageDetails)) {
    for (const u of limit.usageDetails) {
      if (u && typeof u === "object" && typeof u.modelCode === "string" && u.modelCode) {
        out.push({ modelCode: u.modelCode, displayName: typeof u.displayName === "string" ? u.displayName : "", usage: typeof u.usage === "number" ? u.usage : null });
      }
    }
  }
  return out;
}




function isAuthExpiredEnvelope(body, msg) {
  if (body && body.code === 401) return true;
  const m = String(msg || "").toLowerCase();
  return ["登录状态已过期", "登录已过期", "请先登录", "未登录", "登录失效", "token已过期", "token 已过期",
    "not logged in", "login expired", "login state expired", "unauthorized"].some((kw) => m.indexOf(kw) >= 0);
}
function normalizeQuotaBody(body) {
  if (!body || typeof body !== "object") throw qErr("parse_error", "non-object body");
  if (body.success === false) {
    const msg = String(body.msg || "");
    if (isNoPlanMessage(msg)) return { noPlan: true };
    if (isAuthExpiredEnvelope(body, msg)) throw qErr("auth_failed", "business " + num(body.code) + ": " + msg.slice(0, 80));
    throw qErr("network_error", "business error: " + msg.slice(0, 80));
  }
  const data = body.data;
  if (!data || typeof data !== "object" || !Array.isArray(data.limits)) {
    throw qErr("parse_error", "missing data.limits");
  }
  const windows = { fiveHour: null, weekly: null };
  let tools = null;
  const toolLimits = [];   
  const unknownUnits = [];
  const unclassified = [];
  const models = [];
  const seenModel = {};
  for (const limit of data.limits) {
    if (!limit || typeof limit !== "object") continue;
    const type = String(limit.type || "").toUpperCase();
    if (type === "TIME_LIMIT") {
      toolLimits.push({ type: "TIME_LIMIT", unit: num(limit.unit), number: num(limit.number), usage: num(limit.usage), currentValue: num(limit.currentValue),
        remaining: num(limit.remaining), percentage: num(limit.percentage), nextResetTime: resetOf(limit.nextResetTime), details: usageDetailsOf(limit) });
      if (!tools) {
        tools = {
          used: typeof limit.currentValue === "number" ? limit.currentValue : null,
          total: typeof limit.usage === "number" ? limit.usage : null,
          resetsAt: resetOf(limit.nextResetTime),
        };
      }
      continue;
    }
    if (type !== "TOKENS_LIMIT" && type !== "CREDIT_LIMIT") continue;
    const entry = { percent: pctOf(limit), resetsAt: resetOf(limit.nextResetTime), details: usageDetailsOf(limit) };
    for (const m of entry.details) {
      const key = m.displayName || m.modelCode;
      if (!seenModel[key]) { seenModel[key] = 1; models.push(key); }
    }
    const u = typeof limit.unit === "number" ? limit.unit : null;
    

    entry.unit = u;
    if (u === 3) { if (!windows.fiveHour) { entry.classified = true; windows.fiveHour = entry; } }
    else if (u === 6) { if (!windows.weekly) { entry.classified = true; windows.weekly = entry; } }
    else if (u === null) unclassified.push(entry);
    else unknownUnits.push(u);
  }
  unclassified.sort((a, b) => {
    const ra = a.resetsAt == null ? -1 : (typeof a.resetsAt === "string" ? 0 : a.resetsAt);
    const rb = b.resetsAt == null ? -1 : (typeof b.resetsAt === "string" ? 0 : b.resetsAt);
    return ra - rb;
  });
  for (const entry of unclassified) {
    if (!windows.fiveHour) { entry.classified = false; windows.fiveHour = entry; }
    else if (!windows.weekly) { entry.classified = false; windows.weekly = entry; }
  }
  const normalized = { level: typeof data.level === "string" ? data.level : "", windows, tools, models, unknownUnits };
  return toolLimits.length ? Object.assign(normalized, { toolLimits }) : normalized;
}






function zcodeStartTs(v) {
  const n = typeof v === "number" && isFinite(v) && v > 0 ? (v < 1e12 ? v * 1000 : v) : 0;
  return n || null;
}
function zcodeStartStamp(ms) {   
  const d = new Date(ms);
  const pad = (n) => (n < 10 ? "0" : "") + n;
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
}
function normalizeZcodeStartBalance(body, nowMs) {
  if (!body || typeof body !== "object") throw qErr("parse_error", "non-object body");
  



  if (body.success === false || (body.code !== undefined && body.code !== 0 && body.code !== 200)) {
    throw qErr("network_error", "business error: " + String(body.msg || "").slice(0, 80));
  }
  const data = body.data;
  if (!data || typeof data !== "object") throw qErr("parse_error", "missing data");
  const serverMs = zcodeStartTs(data.server_time);   
  const t = serverMs || (typeof nowMs === "number" && isFinite(nowMs) ? nowMs : Date.now());
  const plans = Array.isArray(data.plans) ? data.plans : [];
  const activePlans = [];
  for (const p of plans) {
    if (!p || typeof p !== "object") continue;
    const endMs = zcodeStartTs(p.ends_at);
    if (String(p.status || "").toLowerCase() === "active" && endMs && endMs > t) activePlans.push(p);
  }
  if (!activePlans.length) return { noPlan: true };
  activePlans.sort((a, b) => (typeof b.priority === "number" ? b.priority : -1) - (typeof a.priority === "number" ? a.priority : -1));
  const top = activePlans[0];
  const planIds = new Set(activePlans.map((p) => String(p.plan_id || "")));
  const buckets = [];
  for (const b of (Array.isArray(data.balances) ? data.balances : [])) {
    if (!b || typeof b !== "object") continue;
    if (String(b.meter || "") !== "model_usage") continue;
    if (b.plan_id != null && !planIds.has(String(b.plan_id))) continue;
    const total = typeof b.total_units === "number" && isFinite(b.total_units) && b.total_units > 0 ? b.total_units : null;
    if (!total) continue;
    const expiresAt = zcodeStartTs(b.expires_at);
    if (expiresAt && expiresAt <= t) continue;   
    const used = typeof b.used_units === "number" && isFinite(b.used_units) && b.used_units >= 0 ? b.used_units : 0;
    buckets.push({
      name: typeof b.show_name === "string" && b.show_name ? b.show_name : "",
      used,
      total,
      expiresAt: expiresAt || 0,
    });
  }
  buckets.sort((a, b) => b.total - a.total);
  const sumOf = (k) => buckets.reduce((acc, x) => acc + x[k], 0);
  let expiresMax = 0;
  for (const x of buckets) if (x.expiresAt > expiresMax) expiresMax = x.expiresAt;
  const models = [];
  const seen = {};
  for (const x of buckets) if (x.name && !seen[x.name]) { seen[x.name] = 1; models.push(x.name); }
  const windows = { daily: null, fiveHour: null, weekly: null, monthly: null, plan: null };
  if (buckets.length) {
    const totalAll = sumOf("total");
    

    windows.plan = {
      percent: Math.round(clampPct((sumOf("used") / totalAll) * 100) * 10) / 10,   
      resetsAt: expiresMax || null,
      expires: true,   
    };
  }
  return {
    level: "Start",
    plan: {
      productName: top.name && typeof top.name === "string" ? top.name : "ZCode Start Plan",
      validStart: zcodeStartTs(top.starts_at) ? zcodeStartStamp(zcodeStartTs(top.starts_at)) : null,
      validEnd: zcodeStartTs(top.ends_at) ? zcodeStartStamp(zcodeStartTs(top.ends_at)) : null,
    },
    windows,
    models,
  };
}






function resetExpireMs(v) {
  if (typeof v !== "number" || !isFinite(v) || v <= 0) return null;
  return v < 1e12 ? v * 1000 : v;
}
function normalizeResetStatus(body, nowMs) {
  if (!body || typeof body !== "object") throw qErr("parse_error", "non-object body");
  if (typeof body.code !== "number" || !isFinite(body.code)) throw qErr("parse_error", "invalid reset code");
  if (body.code !== 0 || body.success === false) throw qErr("network_error", "business error: " + String(body.msg || "").slice(0, 80));
  const data = body.data;
  if (!data || typeof data !== "object" || !Array.isArray(data.available_five_hour_resets) || !Array.isArray(data.available_week_resets))
    throw qErr("parse_error", "missing reset arrays");
  const t = typeof nowMs === "number" && isFinite(nowMs) ? nowMs : Date.now();
  const pick = (arr) => {
    const out = [];
    for (const it of arr) {
      const ms = it && typeof it === "object" ? resetExpireMs(it.expire_at) : null;
      if (ms == null) throw qErr("parse_error", "invalid reset expire_at");
      if (ms >= t - 7 * 24 * 60 * 60 * 1000) out.push({ expireAt: ms });
    }
    out.sort((a, b) => a.expireAt - b.expireAt);
    return out;
  };
  const fiveHour = pick(data.available_five_hour_resets);
  const week = pick(data.available_week_resets);
  const valid = fiveHour.concat(week).filter((card) => card.expireAt > t);
  

  const hist = data.latest_five_hour_reset_history;
  const lastUsedAt = hist && typeof hist === "object" ? resetExpireMs(hist.used_at) : null;
  return {
    fiveHour, week,
    count: valid.length,
    expireAt: valid.length ? Math.min(...valid.map((card) => card.expireAt)) : 0,
    lastUsedAt: lastUsedAt || 0,
  };
}




function normalizeResetList(body, nowMs) {
  if (!body || typeof body !== "object") return null;
  if ((body.code !== 0 && body.code !== 200) || body.success === false) return null;
  const data = body.data;
  if (!data || typeof data !== "object" || !Array.isArray(data.fiveHourResets) || !Array.isArray(data.weekResets)) return null;
  const t = typeof nowMs === "number" && isFinite(nowMs) ? nowMs : Date.now();
  

  const pickCards = (arr) => {
    const out = [];
    for (const it of arr) {
      if (!it || typeof it !== "object") continue;
      const stamp = subscriptionTimestamp(it.expireTime);
      const ms = stamp && stamp.at != null ? stamp.at : null;
      if (ms == null) continue;
      const available = it.available === true;
      if (!available && t - ms > 7 * 24 * 60 * 60 * 1000) continue;
      out.push({ expireAt: ms, grantType: typeof it.grantType === "string" ? it.grantType.slice(0, 24) : "",
        available });
    }
    out.sort((a, b) => a.expireAt - b.expireAt);
    return out;
  };
  const cleanStamp = (v) => (typeof v === "string" && subscriptionTimestamp(v) ? v : null);
  return {
    list: { fiveHour: pickCards(data.fiveHourResets), week: pickCards(data.weekResets) },
    lastFiveHour: cleanStamp(data.lastFiveHourResetTime),
    lastWeek: cleanStamp(data.lastWeekResetTime),
  };
}











const SUB_TZ_OFFSET_MS = 8 * 3600 * 1000;   
function serviceDayMs(day, endExclusive) {
  const y = Number(day.slice(0, 4)), mo = Number(day.slice(5, 7));
  const d = Number(day.slice(8, 10)) + (endExclusive ? 1 : 0);
  return Date.UTC(y, mo - 1, d) - SUB_TZ_OFFSET_MS;   
}


function subscriptionTimestamp(value) {
  if (typeof value !== "string") return null;
  const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})?)?$/);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  const day = m[1] + "-" + m[2] + "-" + m[3];
  if (m[4] === undefined) return { day: day, at: null };
  const hh = Number(m[4]), mi = Number(m[5]);
  const ss = m[6] === undefined ? 0 : Number(m[6]);
  if (hh > 23 || mi > 59 || ss > 59) return null;
  let at = Date.UTC(y, mo - 1, d, hh, mi, ss);
  if (m[7] === undefined) at -= SUB_TZ_OFFSET_MS;   
  else if (m[7] !== "Z") {
    const offsetHour = Number(m[7].slice(1, 3)), offsetMinute = Number(m[7].slice(-2));
    
    if (offsetMinute > 59 || offsetHour > 14 || (offsetHour === 14 && offsetMinute > 0)) return null;
    at += (m[7][0] === "+" ? -1 : 1) * (offsetHour * 60 + offsetMinute) * 60000;
  }
  return { day: day, at: at };
}
function parseValidPeriod(value, now) {
  if (typeof value !== "string") return null;
  

  const tokens = value.match(/\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})?)?/g);
  if (!tokens || tokens.length < 2) return null;
  const start = subscriptionTimestamp(tokens[0]);
  const end = subscriptionTimestamp(tokens[tokens.length - 1]);
  if (!start || !end || start.day > end.day) return null;
  const startMs = start.at != null ? start.at : serviceDayMs(start.day, false);
  const endMs = end.at != null ? end.at : serviceDayMs(end.day, false);   
   
  return { start: start.day, end: end.day, current: startMs <= now && now < endMs, startMs };
}
function normalizeSubscriptionPlan(body, nowMs) {
  const data = body && typeof body === "object" && Array.isArray(body.data) ? body.data : null;
  if (!data) return null;
  const active = data.filter((e) => e && typeof e === "object" && e.status === "VALID" && e.inCurrentPeriod === true);
  if (active.length !== 1) return null;
  const s = active[0];
  const now = typeof nowMs === "number" && isFinite(nowMs) ? nowMs : Date.now();
  const autoRenew = s.autoRenew === true || s.autoRenew === 1;
  const nextRenew = subscriptionTimestamp(s.nextRenewTime);
  const currentRenew = subscriptionTimestamp(s.currentRenewTime);
  const valid = parseValidPeriod(s.valid, now);
  const out = {
    version: typeof s.version === "string" ? s.version.slice(0, 8) : "",
    productName: typeof s.productName === "string" ? s.productName.slice(0, 40) : "",
    validStart: "",
    validEnd: "",
  };
  

  const renewBoundary = nextRenew && (nextRenew.at != null ? nextRenew.at : serviceDayMs(nextRenew.day, true)) > now
    ? nextRenew : null;
  

  if (renewBoundary) out.renewBoundaryMs = renewBoundary.at != null ? renewBoundary.at : serviceDayMs(renewBoundary.day, true);
  if (renewBoundary && currentRenew && currentRenew.day <= renewBoundary.day) {
    out.validStart = currentRenew.day;
    out.validStartMs = currentRenew.at != null ? currentRenew.at : serviceDayMs(currentRenew.day, false);
  } else if (renewBoundary && valid && valid.current) {
    out.validStart = valid.start;
    if (valid.startMs != null) out.validStartMs = valid.startMs;
  }
  if (renewBoundary) {
    if (autoRenew) {
      out.renewAt = renewBoundary.day;   
    } else {
      out.validEnd = renewBoundary.day;   
    }
    return out;
  }
  if (valid && valid.current) {
    out.validStart = valid.start;
    if (valid.startMs != null) out.validStartMs = valid.startMs;
    if (!autoRenew) out.validEnd = valid.end;
    else out.periodEnd = valid.end;   
  }
  return out;
}

 
 
function parseCurrencyAmount(v, currencyHint) {
  if (typeof v === "number" && isFinite(v)) return { amount: v, currency: currencyHint || "" };
  if (typeof v !== "string") return null;
  const m = v.trim().match(/^([A-Z]{3}|¥|\$)?\s*([\d,]+(?:\.\d+)?)$/);
  if (!m) return null;
  const cur = m[1] === "¥" ? "CNY" : m[1] === "$" ? "USD" : (m[1] || currencyHint || "");
  return { amount: parseFloat(m[2].replace(/,/g, "")), currency: cur };
}
function num(v) {
  if (typeof v === "number" && isFinite(v)) return v;
  if (typeof v === "string" && /^[+-]?(\d+(\.\d+)?|\.\d+)([eE][+-]?\d+)?$/.test(v.trim())) {
    const value = Number(v);
    return Number.isFinite(value) ? value : null;
  }
  return null;
}
 
function collectWindows(list, defs) {
  const out = {};
  if (!Array.isArray(list)) return out;
  const names = new Map(defs.map((d) => (Array.isArray(d) ? [d[0], d[1]] : [d.match, d.name])));
  for (const e of list) {
    if (!e || typeof e !== "object") continue;
    const key = String(e.type || e.period || e.window || "").toLowerCase().replace(/[\s_-]/g, "");
    const name = names.get(key);
    if (!name || out[name]) continue;
    let pct = num(e.percentUsed);
    if (pct == null) pct = num(e.percent);
    if (pct == null) pct = num(e.utilization);
    
    if (pct == null && e.usage_percentage != null) pct = e.usage_percentage <= 1 ? e.usage_percentage * 100 : e.usage_percentage;
    if (pct == null || !isFinite(pct) || pct < 0) continue;
    out[name] = { percent: Math.round(clampPct(pct) * 10) / 10, resetsAt: resetOf(e.resetsAt != null ? e.resetsAt : (e.resets_at != null ? e.resets_at : e.resetTime)) };
  }
  return out;
}

 
function resolveQuotaPaths(opts) {
  const o = opts || {}, env = o.env || process.env;
  const home = o.defaultHome || os.homedir();
  
  const pathOf = (p) => o.pathImpl || (/^(?:[a-z]:[\\/]|\\\\)/i.test(p) ? path.win32 : path);
  const absolute = (p) => {
    if (p === "~") p = home;
    else if (/^~[\\/]/.test(p)) p = pathOf(home).join(home, p.slice(2));
    return pathOf(p).resolve(p);
  };
  const base = absolute(o.dataBaseDir || env.ZCODE_DATA_BASE_DIR || o.desktopHome || env.ZCODE_DESKTOP_HOME_DIR || home);
  const root = pathOf(base).join(base, ".zcode", "v2");
  const credsPath = absolute(o.credsPath || pathOf(root).join(root, "credentials.json"));
  const customCfgPath = absolute(o.customCfgPath || env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE || pathOf(root).join(root, "provider_config.json"));
  
  const builtin = o.builtinCfgPath || env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE;
  const builtinCfgPath = builtin ? absolute(builtin) : "";
  return { credsPath, customCfgPath, builtinCfgPath,
    credsDir: pathOf(credsPath).dirname(credsPath),
    customCfgDir: pathOf(customCfgPath).dirname(customCfgPath),
    builtinCfgDir: builtinCfgPath ? pathOf(builtinCfgPath).dirname(builtinCfgPath) : "" };
}
let providerCfgCache = null;
function loadProviderCfg(readFile2, cfgPath, builtinCfgPath) {
  const paths = [builtinCfgPath, cfgPath].filter(Boolean);
  let stamp = null;
  



  try { stamp = JSON.stringify(paths.map((p) => { const s = fs.statSync(p); return [p, s.mtimeMs, s.size, s.ino, s.dev, s.birthtimeMs]; })); }
  catch (e) { providerCfgCache = null;   }
  if (stamp !== null && providerCfgCache && providerCfgCache.stamp === stamp && providerCfgCache.readFile === readFile2) {
    return providerCfgCache.byId;
  }
  const templates = new Map();
  const rules = new Map();
  for (const p of paths) {
    try {
      const d = readFile2(p);
      const pcr = (d.config || {}).providerConfigRules || {};
       
      for (const t of Array.isArray(pcr.templateRules) ? pcr.templateRules : []) {
        if (!t || !t.templateId) continue;
        const old = templates.get(String(t.templateId)) || {}, cfg = t.config || {};
        templates.set(String(t.templateId), {
          access: Object.assign({}, old.access, cfg.access),
          api: Object.assign({}, old.api, cfg.api),
        });
      }
      for (const r of pcr.providerRules || []) {
        if (!r || !r.providerId) continue;
        const old = rules.get(String(r.providerId)) || {}, cfg = r.config || {};
        rules.set(String(r.providerId), {
          name: r.providerName == null ? old.name : String(r.providerName),
          templateId: r.templateId == null ? old.templateId : String(r.templateId),
          access: Object.assign({}, old.access, cfg.access),
          api: Object.assign({}, old.api, cfg.api),
        });
      }
    } catch (e) {   }
  }
  const byId = new Map();
  for (const [id, cfg] of rules) {
    

    const tpl = cfg.templateId ? templates.get(cfg.templateId) : null;
    const api = Object.assign({}, tpl && tpl.api, cfg.api);
    const access = Object.assign({}, tpl && tpl.access, cfg.access);
    if (!api.baseUrl && tpl && tpl.api) api.baseUrl = tpl.api.baseUrl;
    

    const rawKey = String(access.apiKey || "").trim();
    byId.set(id, { baseUrl: String(api.baseUrl || "").replace(/\/+$/, ""), apiKey: rawKey.indexOf("enc:") === 0 ? "" : rawKey, name: cfg.name || "",
      accessType: String(access.type || "") });
  }
  if (stamp !== null) providerCfgCache = { stamp, readFile: readFile2, byId };
  return byId;
}
function resolveCustomProvider(providerId, readFile2, cfgPath, builtinCfgPath) {
  const e = loadProviderCfg(readFile2, cfgPath, builtinCfgPath).get(String(providerId));
  return e ? { baseUrl: e.baseUrl, apiKey: e.apiKey, name: e.name } : null;
}





const API_KEY_PROVIDER_RE = /^(bigmodel|zai)-api(?:-\d+)?$/;
const FAMILY_HOST_RE = { bigmodel: /(^|\.)bigmodel\.cn$/i, zai: /(^|\.)z\.ai$/i };
function apiKeyFamilyOf(providerId) {
  const m = API_KEY_PROVIDER_RE.exec(String(providerId || ""));
  return m ? m[1] : "";
}
function resolveFamilyApiKey(family, providerId, readFile2, cfgPath, builtinCfgPath) {
  const usable = [];
  for (const [id, e] of loadProviderCfg(readFile2, cfgPath, builtinCfgPath)) {
    if (apiKeyFamilyOf(id) !== family || !e.apiKey) continue;
    if (e.baseUrl) {
      let host = "";
      try { host = new URL(e.baseUrl).hostname; } catch (err) { continue; }
      if (!FAMILY_HOST_RE[family].test(host)) continue;
    }
    usable.push({ id, key: e.apiKey, plan: /coding-plan-api-key$/.test(e.accessType) });
  }
  const pick = usable.find((u) => u.plan && u.id === providerId) || usable.find((u) => u.plan) ||
    usable.find((u) => u.id === providerId) || usable[0];
  return pick ? pick.key : "";
}













const ADAPTERS = [];

 
for (const fam of ["bigmodel", "zai"]) {
  const conf = fam === "bigmodel"
    ? { credKey: "oauth:bigmodel:access_token", origin: "https://bigmodel.cn", bearer: false,
        envKeys: ["ZCODE_BIGMODEL_USAGE_API_KEY", "BIGMODEL_USAGE_API_KEY"], envUrl: "ZCODE_BIGMODEL_USAGE_QUOTA_URL", subPath: "/api/biz/subscription/list" }
    : { credKey: "oauth:zai:access_token", origin: "https://api.z.ai", bearer: true,
        envKeys: [], envUrl: "", subPath: null };
  ADAPTERS.push({
    id: fam, label: fam === "bigmodel" ? "BigModel" : "Z.ai", kind: "plan", defaultOn: false, tier: fam === "bigmodel" ? "verified" : "experimental", envKeys: conf.envKeys,
    detect(j, providerId) {
      if (providerId.indexOf("account:") !== 0) return null;
      if (isTeamProviderId(providerId)) return { team: true };
      if (providerId.indexOf("account:" + fam) === 0) return { family: fam };
      return null;
    },
    resolveCred(j, ctx) {
      for (const k of conf.envKeys) {
        const v = j.env[k];
        if (v) return { token: v, fingerprint: "env:" + sha16(v), source: "env" };
      }
      const configured = ((j.secrets.sources || {})[fam] || {}).apiKey;
      if (typeof configured === "string" && configured) return { token: configured, fingerprint: "sec:" + sha16(configured), source: "secrets" };
      if (ctx.apiKeyProvider) {
        const key = j.familyApiKeyOf(fam, ctx.apiKeyProvider);
        if (key) return { token: key, fingerprint: "cfg:" + sha16(key), source: "provider_config" };
      }
      let raw = null;
      try { raw = j.readFile(j.credsPath); } catch (e) { return null; }
      


      const altFirst = !!(j.altPreferredFams && j.altPreferredFams.has(fam));
      const hit = hostCredDecrypt(raw, fam, conf.credKey, j.env, undefined, altFirst);
      if (!hit) return null;
      



      let altTail = "";
      for (const alt of HOST_ALT_CRED_KEYS[fam] || []) {
        const e = raw[alt.key];
        if (typeof e === "string" && e) { altTail = "|" + sha16(e); break; }
      }
      if (!hit.token) return { decryptFailed: true, fingerprint: "host:" + sha16(hit.enc) };
      return { token: hit.token, fingerprint: "host:" + sha16(hit.enc) + altTail, source: "host", key: hit.key };
    },
    async fetchOne(j, ctx, cred, ctl) {
      const url = (conf.envUrl && j.env[conf.envUrl]) || conf.origin + QUOTA_PATH;
      const queryWith = async (tok) => {
         
        const subFetch = (conf.subPath && ctx.family === "bigmodel")
          ? j.http.maybeGetJson(conf.origin + conf.subPath, { authorization: tok }, ctl) : Promise.resolve(null);
        subFetch.catch(() => { });
        const body = await j.http.getJson(url, { authorization: (conf.bearer ? "Bearer " : "") + tok }, ctl);
        const value = normalizeQuotaBody(body);
        if (value && value.noPlan) return { noPlan: true };
        const plan = await subFetch;
        const sub = plan ? normalizeSubscriptionPlan(plan, j.now()) : null;
        return sub ? Object.assign({}, value, { plan: sub }) : value;
      };
      try {
        return await queryWith(cred.token);
      } catch (e) {
        





        if (e && e.code === "auth_failed" && cred.source === "host" && cred.key === conf.credKey &&
            !ctx.team && !(j.altPreferredFams && j.altPreferredFams.has(fam))) {
          let raw = null;
          try { raw = j.readFile(j.credsPath); } catch (err) { raw = null; }
          const hit = raw ? hostCredDecrypt(raw, fam, conf.credKey, j.env, undefined, true) : null;
          if (hit && hit.token && hit.key !== cred.key) {
            const value = await queryWith(hit.token);
            if (!j.altPreferredFams) j.altPreferredFams = new Set();
            j.altPreferredFams.add(fam);
            return value;
          }
        }
        throw e;
      }
    },
  });
}










function teamSelectionOf(j, fam) {
  try {
    const set = j.readFile(j.settingPath || path.join(os.homedir(), ".zcode", "v2", "setting.json"));
    if (!set || typeof set !== "object") return null;
    let org = "", project = "";
    const sel = (set.providerFamilyConnectionSelections || {})[fam];
    if (sel && sel.kind === "team-coding-plan") {
      org = String(sel.organizationId || "").trim();
      project = String(sel.projectId || "").trim();
    } else {
      const legacy = String((set.modelProviderFamilySelectedKeys || {})[fam] || "").trim();
      const prefix = "team-plan:builtin:" + fam + "-coding-plan:";
      if (legacy.indexOf(prefix) === 0) {
        const parts = legacy.slice(prefix.length).split(":");
        if (parts.length === 3) {
          try { org = decodeURIComponent(parts[1]); project = decodeURIComponent(parts[2]); } catch (e) { return null; }
        }
      }
    }
    if (!org || !project) return null;
    return { org, project };
  } catch (e) { return null; }
}










const TEAM_PAT_REFRESH_LEAD = 120 * 1000;
const teamPatCache = new Map();   
function teamPatCacheGet(key, now) {
  const c = teamPatCache.get(key);
  if (c && c.expiresAt - TEAM_PAT_REFRESH_LEAD > now) return c;
  return null;
}



const TEAM_PAT_CLIENT_VERSION_FALLBACK = "3.18.0";
function teamPatBody(j) {
  const hostVersion = String((j && j.hostVersion) || "").trim();
  return JSON.stringify({ clientType: "zcode", clientVersion: hostVersion || TEAM_PAT_CLIENT_VERSION_FALLBACK });
}
async function ensureTeamPat(j, fam, sel, loginToken, ctl) {
  const bizOrigin = fam === "bigmodel" ? "https://bigmodel.cn" : "https://api.z.ai";
  const cacheKey = fam + "|" + sel.org + "|" + sel.project;
  const now = typeof j.now === "function" ? j.now() : Date.now();
  const hit = teamPatCacheGet(cacheKey, now);
  if (hit) return hit.pat;
  const teamHeaders = {
    "Bigmodel-Organization": sel.org,
    "Bigmodel-Project": sel.project,
    "set-language": "zh",
  };
   
  const info = await j.http.getJson(bizOrigin + "/api/biz/customer/getCustomerInfo",
    { authorization: loginToken }, ctl);
  const orgs = info && info.data && Array.isArray(info.data.organizations) ? info.data.organizations : [];
  const orgHit = orgs.some((o) => o && o.organizationId === sel.org &&
    Array.isArray(o.projects) && o.projects.some((pj) => pj && pj.projectId === sel.project));
  if (!orgHit) throw qErr("unsupported", "team project unavailable");
   
  const keysUrl = bizOrigin + "/api/biz/v1/organization/" + encodeURIComponent(sel.org) +
    "/projects/" + encodeURIComponent(sel.project) + "/api_keys";
  const keys = await j.http.getJson(keysUrl, { authorization: loginToken, ...teamHeaders }, ctl);
  const keyList = keys && keys.data && Array.isArray(keys.data) ? keys.data : [];
  const teamKey = keyList.find((k) => k && k.name === "zcode-team-api-key" &&
    k.keyType === 2 && typeof k.apiKey === "string" && k.apiKey.trim());
  if (!teamKey) throw qErr("unsupported", "team api key missing");
  

  const teamKeyId = teamKey.apiKey.trim();
  if (teamKeyId === "." || teamKeyId === "..") throw qErr("unsupported", "team api key missing");
  


  let raw = null, lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      raw = await j.http.post(keysUrl + "/" + encodeURIComponent(teamKeyId) + "/access_tokens", {
        authorization: "Bearer " + loginToken,
        "content-type": "application/json",
      }, ctl, teamPatBody(j));
      lastErr = null;    
      break;
    } catch (e) {
      lastErr = e;
      const retryable = e && (e.code === "network_error" || e.code === "rate_limited");
      if (attempt >= 2 || !retryable) throw e;
      await new Promise((r2) => setTimeout(r2, 500));
    }
  }
  if (lastErr) throw lastErr;
  const patData = raw && raw.data && typeof raw.data === "object" ? raw.data : null;
  const pat = patData && patData.enable !== false && typeof patData.accessToken === "string" &&
    patData.accessToken.trim() ? patData.accessToken.trim() : null;
  if (!pat) throw qErr("unsupported", "team pat missing");
  



  const maxTtlMs = 7 * 24 * 3600 * 1000;
  

  const settledAt = typeof j.now === "function" ? j.now() : Date.now();
  const at = typeof patData.expiresAt === "number" ? patData.expiresAt : 0;
  const atMs = at > 0 ? (at < 1e12 ? at * 1000 : at) : 0;
  const ttlSec = typeof patData.expiresIn === "number" && patData.expiresIn > 0 && patData.expiresIn * 1000 <= maxTtlMs ? patData.expiresIn : 3600;
  const expiresAt = atMs && atMs - settledAt <= maxTtlMs ? atMs : settledAt + ttlSec * 1000;
  const cachedEntry = { pat, expiresAt, apiKey: teamKeyId };
  teamPatCache.set(cacheKey, cachedEntry);
  return cachedEntry.pat;
}
for (const teamFam of ["bigmodel", "zai"]) {
  const teamOrigin = teamFam === "bigmodel" ? "https://bigmodel.cn" : "https://api.z.ai";
  const teamBearer = teamFam === "zai";   
  const teamCredKey = teamFam === "bigmodel" ? "oauth:bigmodel:access_token" : "oauth:zai:access_token";
  ADAPTERS.push({
    id: teamFam + "-team", label: teamFam === "bigmodel" ? "BigModel 团队套餐" : "Z.ai 团队套餐", kind: "plan", defaultOn: false, tier: "experimental", envKeys: [],
    detect(j, providerId) { return teamFamilyOf(providerId) === teamFam ? { family: teamFam, team: true } : null; },
    resolveCred(j, ctx) {
      const sel = teamSelectionOf(j, teamFam);
      if (!sel) return null;   
      let raw = null;
      try { raw = j.readFile(j.credsPath); } catch (e) { return null; }
      const hit = hostCredDecrypt(raw, teamFam, teamCredKey, j.env);   
      if (!hit) return null;
      const enc = hit.enc;
      const token = hit.token;
      if (!token) return { decryptFailed: true, fingerprint: "host:" + sha16(enc) };
      if (teamFam === "bigmodel") {
        const jwtEnc = raw["zcodejwttoken"];
        if (typeof jwtEnc === "string" && jwtEnc) {
          const jwt = decryptValue(jwtEnc, deriveCipherKey(j.env));
          if (jwt && jwt.trim() === token.trim()) return null;   
        }
      }
      return { token: token.trim(), fingerprint: "team:" + sha16(JSON.stringify([teamFam, sel.org, sel.project, enc])),
               source: "host", team: { org: sel.org, project: sel.project } };
    },
    async fetchOne(j, ctx, cred, ctl) {
      

      const pat = await ensureTeamPat(j, teamFam, cred.team, cred.token, ctl);
      const body = await j.http.getJson(teamOrigin + QUOTA_PATH + "?type=2", {
        authorization: pat,
        "Bigmodel-Organization": cred.team.org,
        "Bigmodel-Project": cred.team.project,
        "set-language": "zh",
      }, ctl);
      const value = normalizeQuotaBody(body);
      if (value && value.noPlan) return { noPlan: true };
      return value;
    },
  });
}






const ZCODE_START_BALANCE_URL = "https://zcode.z.ai/api/v1/zcode-plan/billing/balance";
function zcodeStartDetectOf(providerId) {
  return providerId.indexOf("account:bigmodel-start-plan") === 0 || providerId.indexOf("account:zai-start-plan") === 0;
}
function readZcodeDeviceMid(j) {   
  const dir = path.dirname(j.credsPath);
  for (const name of ["telemetry-state.json", "onboarding-record.json"]) {
    let d = null;
    try { d = j.readFile(path.join(dir, name)); } catch (e) { }
    const v = d && typeof d === "object" ? d.deviceMid : null;
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}
ADAPTERS.push({
  id: "zcode-start", label: "ZCode Start Plan", kind: "plan", defaultOn: false, tier: "verified", envKeys: [],
  detect(j, providerId) {
    return zcodeStartDetectOf(providerId) ? { family: "zcode-start" } : null;
  },
  resolveCred(j, ctx) {
    const sec = (j.secrets.sources || {})["zcode-start"] || {};
    const apiKey = typeof sec.apiKey === "string" && sec.apiKey.trim() ? sec.apiKey.trim() : "";
    let token = "", source = "";
    if (apiKey) { token = apiKey; source = "secrets"; } else {
      let raw = null;
      try { raw = j.readFile(j.credsPath); } catch (e) { return null; }
      const enc = raw && typeof raw === "object" ? raw["zcodejwttoken"] : null;
      if (typeof enc !== "string" || !enc) return null;
      token = decryptValue(enc, deriveCipherKey(j.env));
      if (!token) return { decryptFailed: true, fingerprint: "host:" + sha16(enc) };
      source = "host";
    }
    const deviceMid = readZcodeDeviceMid(j);
    if (!deviceMid) return null;   
    return { token, deviceMid, fingerprint: sha16(JSON.stringify([token, deviceMid])), source };   
  },
  async fetchOne(j, ctx, cred, ctl) {
    const body = await j.http.getJson(ZCODE_START_BALANCE_URL,
      { authorization: "Bearer " + cred.token, "X-Device-Mid": cred.deviceMid }, ctl);
    return normalizeZcodeStartBalance(body, j.now());
  },
});

 
ADAPTERS.push({
  id: "minimax", label: "MiniMax", kind: "plan", defaultOn: false, tier: "experimental", unverified: true,
  envKeys: ["MINIMAX_API_KEY"],
  detect(j, providerId) {
    if (providerId.indexOf("account:") === 0) return null;
    const cp = j.customProviderOf(providerId);
    if (!cp) return null;
    if (!cp.baseUrl && providerId === "minimax") return { domain: "https://api.minimaxi.com", key: cp.apiKey, origin: "cfg" };
    let host = "";
    try { host = new URL(cp.baseUrl).hostname; } catch (e) { return null; }
    if (host === "api.minimaxi.com" || host === "api.minimax.cn") return { domain: "https://api.minimaxi.com", key: cp.apiKey, origin: "cfg" };
    if (host === "api.minimax.io") return { domain: "https://api.minimax.io", key: cp.apiKey, origin: "cfg" };
    return null;
  },
  resolveCred(j, ctx) {
    for (const k of this.envKeys) {
      const v = j.env[k];
      if (v) return { token: v, fingerprint: "env:" + sha16(v), source: "env" };
    }
    const sec = (j.secrets.sources || {}).minimax || {};
    if (sec.apiKey) return { token: sec.apiKey, fingerprint: "sec:" + sha16(sec.apiKey), source: "secrets" };
    if (ctx.key) return { token: ctx.key, fingerprint: "cfg:" + sha16(ctx.key), source: "provider_config" };
    return null;
  },
  async fetchOne(j, ctx, cred, ctl) {
    const rawDomain = ((j.secrets.sources || {}).minimax || {}).baseUrl || "";
    let host = "";
    try { host = rawDomain ? new URL(rawDomain).hostname : ""; } catch (e) { host = ""; }
    const trusted = host === "api.minimaxi.com" || host === "api.minimax.cn" || host === "api.minimax.io";   
    const domain = trusted ? rawDomain.replace(/\/+$/, "") : (ctx.domain || "https://api.minimaxi.com");
    let body;
    try {
      body = await j.http.getJson(domain + "/v1/api/openplatform/coding_plan/remains", { authorization: "Bearer " + cred.token }, ctl);
    } catch (e) {
      if (e && e.code !== "parse_error") throw e;
      body = await j.http.getJson("https://www." + (domain.indexOf(".io") >= 0 ? "minimax.io" : "minimaxi.com") + "/v1/token_plan/remains", { authorization: "Bearer " + cred.token }, ctl);   
    }
    const br = body && body.base_resp;
    if (br && num(br.status_code) !== 0) throw qErr(br.status_code === 401 || br.status_code === 403 ? "auth_failed" : "parse_error", "minimax base_resp " + br.status_code);
    const rows = Array.isArray(body && body.model_remains) ? body.model_remains : (Array.isArray(body && body.data && body.data.model_remains) ? body.data.model_remains : []);
    const row = rows.find((r) => r && String(r.model_name || "").toLowerCase() === "general") ||
      rows.find((r) => /^minimax-m/i.test(String((r || {}).model_name || ""))) ||
      rows.find((r) => r && (num(r.current_interval_remaining_percent) != null || num(r.current_weekly_remaining_percent) != null));
    if (!row) throw qErr("parse_error", "no general row");
    const windows = {};
    const five = num(row.current_interval_remaining_percent);
    if (five != null) windows.fiveHour = { percent: Math.round(clampPct(100 - five) * 10) / 10, resetsAt: resetOf(row.end_time) };
    if (num(row.current_weekly_status) === 1) {   
      const wk = num(row.current_weekly_remaining_percent);
      if (wk != null) windows.weekly = { percent: Math.round(clampPct(100 - wk) * 10) / 10, resetsAt: resetOf(row.weekly_end_time) };
    }
    if (!Object.keys(windows).length) throw qErr("parse_error", "no minimax windows");
    return { windows };
  },
});











function kimiResetOf(d) {
  if (!d || typeof d !== "object") return null;
  for (const k of ["resetTime", "resetAt", "reset_at", "reset_time"]) {
    if (d[k] != null) {
      const r = resetOf(d[k]);
      if (r != null) return r;
    }
  }
  return null;
}
function kimiWindowMinutes(win) {   
  if (!win || typeof win !== "object") return 0;
  const unit = String(win.timeUnit || "").toUpperCase();
  const n = num(win.duration);
  if (!unit || n == null || n <= 0) return 0;
  return unit.indexOf("MINUTE") >= 0 ? n : unit.indexOf("HOUR") >= 0 ? n * 60
    : unit.indexOf("DAY") >= 0 ? n * 1440 : unit.indexOf("WEEK") >= 0 ? n * 10080 : 0;
}
function kimiLimitKey(e) {
  const win = e && typeof e === "object" ? e.window : null;
  if (!win || typeof win !== "object") return "fiveHour";   
  const unit = String(win.timeUnit || "").toUpperCase();
  if (unit.indexOf("MONTH") >= 0) return "monthly";
  const minutes = kimiWindowMinutes(win);
  if (minutes === 300) return "fiveHour";
  if (minutes === 10080) return "weekly";
  return "";
}
ADAPTERS.push({
  id: "kimi", label: "Kimi", kind: "plan", defaultOn: false, tier: "experimental", unverified: true,
  envKeys: ["KIMI_CODING_API_KEY", "MOONSHOT_API_KEY", "KIMI_API_KEY"],
  detect(j, providerId) {
    if (providerId.indexOf("account:") === 0) return null;
    const cp = j.customProviderOf(providerId);
    if (!cp) return null;
    let u = "";
    try { u = new URL(cp.baseUrl); } catch (e) { return null; }
    if (u.hostname === "api.kimi.com" || u.hostname === "api.kimi.ai") {
      return { key: cp.apiKey, origin: "cfg", host: u.hostname };   
    }
    if (u.hostname === "api.moonshot.cn") {
      return { key: cp.apiKey, origin: "cfg" };   
    }
    return null;
  },
  resolveCred(j, ctx) {
    for (const k of this.envKeys) {
      const v = j.env[k];
      if (v) return { token: v, fingerprint: "env:" + sha16(v), source: "env" };
    }
    const sec = (j.secrets.sources || {}).kimi || {};
    if (sec.apiKey) return { token: sec.apiKey, fingerprint: "sec:" + sha16(sec.apiKey), source: "secrets" };
    if (ctx.key) return { token: ctx.key, fingerprint: "cfg:" + sha16(ctx.key), source: "provider_config" };
    return null;
  },
  async fetchOne(j, ctx, cred, ctl) {
    const host = (ctx && typeof ctx.host === "string" && ctx.host) || "api.kimi.com";
    const headers = { authorization: "Bearer " + cred.token, "user-agent": "KimiCLI/1.6" };
    let body = null;
    let authish = false;
    let lastErr = null;
    for (const p of ["/coding/v1/usages", "/coding/v1/usage"]) {
      try {
        body = await j.http.getJson("https://" + host + p, headers, ctl);
        break;
      } catch (e) {
        if (e && (e.code === "auth_failed")) { authish = true; break; }   
        lastErr = e;
        if (e && e.code !== "network_error" && e.code !== "parse_error") throw e;
      }
    }
    if (body && !authish) {
      const windows = {};
      const limits = Array.isArray(body.limits) ? body.limits : [];
      for (const e of limits) {   
        if (!e || typeof e !== "object") continue;
        const key = kimiLimitKey(e);
        if (!key || windows[key]) continue;   
        const d = (e.detail && typeof e.detail === "object" ? e.detail : null)
          || (e.window && typeof e.window === "object" ? e.window : null) || e;
        const limit = num(d.limit), remaining = num(d.remaining), used = num(d.used);
        if (limit == null || limit <= 0) continue;
        let pct = null;
        if (used != null) pct = clampPct((used / limit) * 100);
        else if (remaining != null) pct = clampPct(((limit - remaining) / limit) * 100);
        if (pct == null) continue;
        windows[key] = { percent: Math.round(pct * 10) / 10, resetsAt: kimiResetOf(d) };
        

        const minutes = kimiWindowMinutes(e.window);
        if (minutes > 0) windows[key].durationMs = minutes * 60000;
      }
      const u = body.usage && typeof body.usage === "object" ? body.usage : null;
      if (u && !windows.weekly) {   
        const limit = num(u.limit), remaining = num(u.remaining), used = num(u.used);
        if (limit != null && limit > 0) {
          let pct = null;
          if (used != null) pct = clampPct((used / limit) * 100);
          else if (remaining != null) pct = clampPct(((limit - remaining) / limit) * 100);
          if (pct != null) windows.weekly = { percent: Math.round(pct * 10) / 10, resetsAt: kimiResetOf(u) };
        }
      }
      const usages = body.usages && typeof body.usages === "object" && !Array.isArray(body.usages) ? body.usages : null;
      if (usages) {
        let monthSeen = false;
        for (const pair of [["limit_5h", "fiveHour"], ["limit_7d", "weekly"], ["limit_month_total", "monthly"], ["limit_month_code", "monthly"]]) {
          if (pair[1] === "monthly" && monthSeen) continue;
          const camel = pair[0].replace(/_([a-z0-9])/g, (m, c) => c.toUpperCase());
          const raw = usages[pair[0]] != null ? usages[pair[0]] : usages[camel];
          const d = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
          if (!d) continue;
          const ratio = num(d.used_ratio != null ? d.used_ratio : d.usedRatio);
          if (ratio == null) continue;
          windows[pair[1]] = { percent: Math.round(clampPct(ratio * 100) * 10) / 10, resetsAt: kimiResetOf(d) };
          if (pair[1] === "monthly") monthSeen = true;
        }
      }
      if (Object.keys(windows).length) return { windows };
    }
    


    if (!body && !authish) throw (lastErr && lastErr.code) ? lastErr : qErr("network_error", "kimi subscription unreachable");
    const bal = await j.http.getJson("https://api.moonshot.cn/v1/users/me/balance", { authorization: "Bearer " + cred.token }, ctl);
    

    const raw = bal && (bal.available_balance != null ? bal.available_balance
      : bal.balance != null ? bal.balance
      : (bal.data && bal.data.available_balance != null) ? bal.data.available_balance
      : (bal.data && bal.data.balance !== undefined) ? bal.data.balance : null);
    const v = num(raw);
    if (v == null) throw qErr("parse_error", "kimi payg shape");
    const yuan = v >= 100 ? v / 100 : v;   
    return { balance: { amount: Math.round(yuan * 100) / 100, currency: "CNY" }, note: "PAYG" };
  },
});

 
ADAPTERS.push({
  id: "commandcode", label: "CommandCode", kind: "plan", defaultOn: false, tier: "experimental", unverified: true,
  envKeys: ["COMMANDCODE_API_KEY"],
  detect(j, providerId) {
    if (providerId.indexOf("account:") === 0) return null;
    const cp = j.customProviderOf(providerId);
    if (!cp) return null;
    let u = "";
    try { u = new URL(cp.baseUrl); } catch (e) { return null; }
    if (u.hostname === "api.commandcode.ai") return { key: cp.apiKey, origin: "cfg" };
    return null;
  },
  resolveCred(j, ctx) {
    for (const k of this.envKeys) {
      const v = j.env[k];
      if (v) return { token: v, fingerprint: "env:" + sha16(v), source: "env" };
    }
    const sec = (j.secrets.sources || {}).commandcode || {};
    if (sec.apiKey) return { token: sec.apiKey, fingerprint: "sec:" + sha16(sec.apiKey), source: "secrets" };
    if (ctx.key) return { token: ctx.key, fingerprint: "cfg:" + sha16(ctx.key), source: "provider_config" };
    return null;
  },
  async fetchOne(j, ctx, cred, ctl) {
    const H = { authorization: "Bearer " + cred.token };
    const who = await j.http.getJson("https://api.commandcode.ai/alpha/whoami?limits=1", H, ctl);
    
    const org = who && who.org;
    const orgId = org && org.id ? String(org.id) : "";
    if (org != null && !orgId) throw qErr("parse_error", "bad org shape");
    const scope = orgId ? "?orgId=" + encodeURIComponent(orgId) : "";
    const cred8 = await j.http.getJson("https://api.commandcode.ai/alpha/billing/credits" + scope, H, ctl);
    const c = (cred8 && (cred8.credits || cred8)) || {};
    const wl = (cred8 && (cred8.windowLimits || (cred8.credits && cred8.credits.windowLimits))) || null;
    const windows = {};
    if (wl && wl.limited) {
      for (const [k, name] of [["fiveHour", "fiveHour"], ["weekly", "weekly"]]) {
        const w = wl[k];
        const used = num(w && w.used), cap = num(w && w.cap);
        if (w && cap != null && cap > 0 && used != null) {
          windows[name] = { percent: Math.round(clampPct((used / cap) * 100) * 10) / 10, resetsAt: resetOf(w.resetAt) };
        }
      }
    }
    const subs = await j.http.getJson("https://api.commandcode.ai/alpha/billing/subscriptions" + scope, H, ctl);
    const sd = (subs && (subs.data || subs)) || {};
    const periodStart = sd.currentPeriodStart, periodEnd = sd.currentPeriodEnd;
    let monthly = null;
    const sum = await j.http.getJson("https://api.commandcode.ai/alpha/usage/summary?since=" + encodeURIComponent(String(periodStart || "")) + (orgId ? "&orgId=" + encodeURIComponent(orgId) : ""), H, ctl);
    const totalCost = num(sum && sum.totalCost);
    const parts = [
      ["monthly", num(c.monthlyCredits)], ["purchased", num(c.purchasedCredits)], ["free", num(c.freeCredits)],
    ].filter(([, v]) => v != null);
    const remainTotal = parts.reduce((a, [, v]) => a + v, 0);
    if (totalCost != null && (totalCost > 0 || remainTotal > 0)) {
      monthly = { percent: Math.round(clampPct((totalCost / Math.max(totalCost + remainTotal, 1e-9)) * 100) * 10) / 10, resetsAt: resetOf(periodEnd) };
      

      const ccStart = resetOf(periodStart);
      if (ccStart != null && (typeof ccStart === "number" || isFinite(Date.parse(ccStart)))) monthly.startsAt = ccStart;
    }
    if (monthly) windows.monthly = monthly;
    const out = {};
    if (Object.keys(windows).length) out.windows = windows;
    if (parts.length) {
      out.balance = { amount: Math.round(remainTotal * 100) / 100, currency: "CR",
        parts: parts.map(([label, v]) => ({ label: { monthly: "月度", purchased: "购买", free: "免费" }[label] || label, amount: v })) };
    }
    if (!out.windows && !out.balance) throw qErr("parse_error", "commandcode empty");
    if (sd.planId) out.plan = { version: "", productName: String(sd.planId).slice(0, 40), validStart: "", validEnd: "" };
    return out;
  },
});

 
ADAPTERS.push({
  id: "cline", label: "Cline Pass", kind: "plan", defaultOn: false, tier: "experimental", unverified: true,
  envKeys: ["CLINE_API_KEY"],
  detect() { return null; },
  resolveCred(j) {
    for (const k of this.envKeys) {
      const v = j.env[k];
      if (v) return { token: v, fingerprint: "env:" + sha16(v), source: "env" };
    }
    const sec = (j.secrets.sources || {}).cline || {};
    if (sec.apiKey) return { token: sec.apiKey, fingerprint: "sec:" + sha16(sec.apiKey), source: "secrets" };
    return null;
  },
  async fetchOne(j, ctx, cred, ctl) {
    const body = await j.http.getJson("https://api.cline.bot/api/v1/users/me/plan/usage-limits", { authorization: "Bearer " + cred.token }, ctl);
    const windows = collectWindows(body && body.data && body.data.limits,
      [["five_hour", "fiveHour"], ["fivehour", "fiveHour"], ["weekly", "weekly"], ["monthly", "monthly"]]);
    if (!Object.keys(windows).length) throw qErr("parse_error", "cline empty");
    return { windows };
  },
});

 
ADAPTERS.push({
  

  id: "anthropic", label: "Anthropic", kind: "plan", defaultOn: false, tier: "experimental", unverified: true,
  envKeys: ["ANTHROPIC_OAUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"],
  detect() { return null; },
  resolveCred(j) {
    for (const k of this.envKeys) {
      const v = j.env[k];
      if (v) return { token: v, fingerprint: "env:" + sha16(v), source: "env" };
    }
    const sec = (j.secrets.sources || {}).anthropic || {};
    if (sec.token) return { token: sec.token, fingerprint: "sec:" + sha16(sec.token), source: "secrets" };
    try {   
      const p = path.join(os.homedir(), ".claude", ".credentials.json");
      const d = j.readFile(p);
      const tok = d && d.claudeAiOauth && d.claudeAiOauth.accessToken;
      if (typeof tok === "string" && tok) return { token: tok, fingerprint: "claude:" + sha16(tok), source: "claude-file" };
    } catch (e) {   }
    return null;
  },
  async fetchOne(j, ctx, cred, ctl) {
    const body = await j.http.getJson("https://api.anthropic.com/api/oauth/usage", { authorization: "Bearer " + cred.token }, ctl);
    const windows = {};
    for (const [src, name] of [["five_hour", "fiveHour"], ["seven_day", "weekly"]]) {
      const w = body && body[src];
      if (!w || typeof w !== "object") continue;
      let pct = num(w.utilization);
      if (pct == null) pct = num(w.used_percentage);
      if (pct == null || !isFinite(pct) || pct < 0) continue;
      windows[name] = { percent: Math.round(clampPct(pct) * 10) / 10, resetsAt: resetOf(w.resets_at != null ? w.resets_at : w.reset_at) };
    }
    if (!Object.keys(windows).length) throw qErr("parse_error", "anthropic empty");
    return { windows };   
  },
});










const QIANWEN_UA = "qianwen-cli/1.11.0";
const QIANWEN_REGION = "cn-beijing";
const QIANWEN_USAGE_API = "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage";
const QIANWEN_CLI_TOKEN_TTL = 20 * 60 * 1000;   
const QIANWEN_POLL_MAX_MS = 30 * 1000;   
const qianwenCliTokens = new Map();   
const QIANWEN_WIN_RE = /^per(\d+)(Hour|Day|Week|Month)(Percentage|ResetTime)$/;
function qianwenUuid() {
  const b = crypto.randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
}
function qianwenPkce() {   
  const verifier = crypto.randomBytes(32).toString("base64url");
  return { verifier, challenge: crypto.createHash("sha256").update(verifier).digest("base64url") };
}
function qianwenExpiryMs(v) {   
  if (typeof v === "number" && isFinite(v) && v > 0) return v < 1e12 ? v * 1000 : v;
  if (typeof v === "string" && v) {
    const n = Number(v);
    if (isFinite(n) && n > 0) return n < 1e12 ? n * 1000 : n;
    const t = Date.parse(v);
    return isFinite(t) && t > 0 ? t : 0;
  }
  return 0;
}


function qianwenReadSigninReply(rep) {
  if (!rep || typeof rep !== "object" || Array.isArray(rep)) return null;
  const data = rep.Data && typeof rep.Data === "object" && !Array.isArray(rep.Data) ? rep.Data : null;
  const creds = data && data.Credentials && typeof data.Credentials === "object" ? data.Credentials : null;
  const alt = rep.credentials && typeof rep.credentials === "object" ? rep.credentials : null;
  const status = String((data && data.Status != null ? data.Status : rep.status) || "authorization_pending").toLowerCase();
  const access = String((creds && creds.AccessToken) || (alt && alt.access_token) || "");
  const expires = creds && creds.ExpireTime != null ? creds.ExpireTime : (alt && alt.expire_time != null ? alt.expire_time : null);
  const u = creds && creds.User && typeof creds.User === "object" ? creds.User
    : (alt && alt.user && typeof alt.user === "object" ? alt.user : null);
  const user = u ? String(u.Id != null ? u.Id : (u.id != null ? u.id : "")) : "";
  const email = u ? String(u.Email || u.email || "") : "";
  return { status, access, expires, account: email || user };
}
function qianwenStatusWordOf(rep) {   
  let hay = "";
  if (rep && typeof rep === "object") {
    const data = rep.Data && typeof rep.Data === "object" ? rep.Data : null;
    hay = String((data && data.Status) || rep.status || JSON.stringify(rep).slice(0, 500)).toLowerCase();
  }
  if (hay.indexOf("expired") >= 0) return "expired_token";
  if (hay.indexOf("access_denied") >= 0) return "access_denied";
  if (hay.indexOf("slow_down") >= 0) return "slow_down";
  return "";
}


async function qianwenPost(j, ctl, url) {
  const res = await j.fetchImpl(url, {
    method: "POST",
    headers: { accept: "application/json", "user-agent": QIANWEN_UA },
    signal: ctl ? ctl.signal : undefined, redirect: "manual",
  });
  const text = await res.text();
  if (text.length > BODY_LIMIT) throw qErr("network_error", "qianwen reply too large");
  let parsed = null;
  try { parsed = JSON.parse(text.replace(/^\uFEFF/, "")); } catch (e) { parsed = null; }
  if (res.status < 200 || res.status >= 300) {
    const err = qErr("network_error", "qianwen HTTP " + res.status);
    err.body = parsed;
    throw err;
  }
  return parsed;
}
async function qianwenMintCliToken(j, access, fp, ctl) {
  const hit = qianwenCliTokens.get(fp);
  const t = j.now();
  if (hit && t - hit.at < QIANWEN_CLI_TOKEN_TTL) return hit.token;
  const body = JSON.stringify({ product: "ModelStudioRegional", action: "GenerateCLIAccessToken",
    region: QIANWEN_REGION, params: {}, version: "2026-02-10" });
  const r = await j.http.post("https://cli.qianwenai.com/data/v2/api.json", {
    "content-type": "application/json", authorization: "Bearer " + access, "user-agent": QIANWEN_UA,
  }, ctl, body);
  const code = String((r && r.code) != null ? r.code : "");
  const tok = r && r.data && typeof r.data === "object" ? String(r.data.cliAccessToken || "").trim() : "";
  if (code === "200" && r.successResponse === true && tok && tok !== access) {
    qianwenCliTokens.set(fp, { token: tok, at: t });
    return tok;
  }
  qianwenCliTokens.delete(fp);
  if (/NeedLogin|NotLogined|NotLogin/i.test(code)) throw qErr("auth_failed", "qianwen session expired");
  if (code || (r && r.message)) throw qErr("network_error", ("qianwen mint " + (code || "error")).slice(0, 60));
  throw qErr("parse_error", "qianwen mint shape");
}
async function qianwenAskUsage(j, cliToken, ctl) {
  const url = "https://cs-data.qianwenai.com/cli/api.json?action=BroadScopeAspnGateway&product=sfm_bailian&api=" +
    encodeURIComponent(QIANWEN_USAGE_API);
  const params = JSON.stringify({ Api: QIANWEN_USAGE_API, V: "1.0", Data: { cornerstoneParam: {
    protocol: "V2", console: "ONE_CONSOLE", productCode: "p_efm", switchUserType: 3, consoleSite: "QIANWENAI" } } });
  const form = "params=" + encodeURIComponent(params) + "&region=" + QIANWEN_REGION;
  const r = await j.http.post(url, {
    "content-type": "application/x-www-form-urlencoded", authorization: "Bearer " + cliToken, "user-agent": QIANWEN_UA,
  }, ctl, form);
  const d = r && r.data && typeof r.data === "object" && !Array.isArray(r.data) ? r.data : null;
  if (d && d.success === false) {
    const code = String(d.errorCode != null ? d.errorCode : "");
    if (/NotLogined|NeedLogin|NotLogin/i.test(code)) throw qErr("auth_failed", "qianwen session expired");
    throw qErr("network_error", ("qianwen console " + (code || "error")).slice(0, 80));   
  }
  let node = d && d.DataV2 != null ? d.DataV2 : null;   
  for (let i = 0; i < 2; i++) {
    if (node && typeof node === "object" && !Array.isArray(node) && node.data && typeof node.data === "object" && !Array.isArray(node.data)) node = node.data;
    else break;
  }
  return node;
}
function qianwenReadWindows(node) {
  const wins = {};
  if (!node || typeof node !== "object" || Array.isArray(node)) return wins;
  for (const k of Object.keys(node)) {
    const m = QIANWEN_WIN_RE.exec(k);
    if (!m) continue;
    const key = m[1] + m[2];
    const w = wins[key] || (wins[key] = { reset: null, used: null });
    if (m[3] === "ResetTime") w.reset = num(node[k]);
    else { const v = num(node[k]); if (v != null) w.used = v; }
  }
  const nameOf = { "5Hour": "fiveHour", "1Day": "daily", "1Week": "weekly", "1Month": "monthly" };
  const out = {};
  for (const key of Object.keys(wins)) {
    const w = wins[key];
    if (w.used == null || !isFinite(w.used) || w.used < 0) continue;
    const name = nameOf[key];
    if (!name || out[name]) continue;   
    out[name] = { percent: Math.round(clampPct(w.used * 100) * 10) / 10, resetsAt: resetOf(w.reset) };
  }
  return out;
}
ADAPTERS.push({
  id: "qianwen", label: "千问 Token Plan", kind: "plan", defaultOn: false, tier: "experimental", unverified: true,
  envKeys: ["ZCODE_QIANWEN_ACCESS_TOKEN"],
  


  detect(j, providerId) {
    if (providerId.indexOf("account:") === 0) return null;
    const cp = j.customProviderOf(providerId);
    if (!cp) return null;
    let host = "";
    try { host = new URL(cp.baseUrl).hostname.toLowerCase(); } catch (e) { host = ""; }
    if (host === "token-plan.maas.qianwenaiapi.com") return { config: true, family: "qianwen" };
    if (host.endsWith(".qianwenaiapi.com") && String(cp.apiKey || "").indexOf("sk-sp-") === 0) return { config: true, family: "qianwen" };
    return null;
  },
  resolveCred(j, ctx) {
    for (const k of this.envKeys) {
      const v = j.env[k];
      if (v) return { token: v, fingerprint: "env:" + sha16(v), source: "env" };
    }
    const sec = (j.secrets.sources || {}).qianwen || {};
    const token = typeof sec.token === "string" ? sec.token.trim() : "";
    if (!token) return null;
    const exp = num(sec.tokenExpiresAt);   
    if (exp > 0 && j.now() > exp) return null;
    return { token, fingerprint: "sec:" + sha16(token), source: "secrets" };
  },
  async fetchOne(j, ctx, cred, ctl) {
    const fp = cred.fingerprint;
    let cliToken = await qianwenMintCliToken(j, cred.token, fp, ctl);
    let node;
    try {
      node = await qianwenAskUsage(j, cliToken, ctl);
    } catch (e) {
      

      if (e && e.code === "auth_failed" && qianwenCliTokens.has(fp)) {
        qianwenCliTokens.delete(fp);
        cliToken = await qianwenMintCliToken(j, cred.token, fp, ctl);
        node = await qianwenAskUsage(j, cliToken, ctl);
      } else throw e;
    }
    const windows = qianwenReadWindows(node);
    if (!Object.keys(windows).length) throw qErr("parse_error", "qianwen: no personal plan windows");   
    return { label: "千问 Token Plan", kind: "plan", windows };
  },
});






function installQianwenFlow(client, j, o) {
  const flow = { state: "idle", error: "", url: "", account: "", gen: 0, timer: 0 };
  const armTimer = (ms, fn) => {
    flow.timer = setTimeout(() => { flow.timer = 0; fn(); }, ms);
    if (flow.timer && typeof flow.timer.unref === "function") flow.timer.unref();
  };
  const armPoll = (ctl, url) => {   
    const kill = setTimeout(() => { try { ctl.abort(); } catch (e) { } }, 15 * 1000);
    if (kill && typeof kill.unref === "function") kill.unref();
    return qianwenPost(j, ctl, url).finally(() => { clearTimeout(kill); });
  };
  function finish(state, error) {
    flow.state = state;
    flow.error = error || "";
    flow.url = "";   
  }
  function flowCancel() {
    flow.gen += 1;
    if (flow.timer) { clearTimeout(flow.timer); flow.timer = 0; }
    flow.state = "idle"; flow.error = ""; flow.url = ""; flow.account = "";
  }
  client.qianwenSignInState = () => ({ ok: true, state: flow.state, error: flow.error, url: flow.url, account: flow.account });
  client.qianwenSignInCancel = () => flowCancel();
  client.disposeQianwenFlow = () => flowCancel();
  client.qianwenSignInStart = async () => {
    if (!o || typeof o.saveSecrets !== "function") return { ok: false, error: "sign-in unavailable" };
    flowCancel();
    const gen = flow.gen;
    const clientID = qianwenUuid();
    const pk = qianwenPkce();
    let codeRep = null, codeErr = null;
    const startCtl = new AbortController();
    try {
      codeRep = await armPoll(startCtl, "https://t.qianwenai.com/cli/device/code?client_id=" + encodeURIComponent(clientID) +
        "&code_challenge=" + encodeURIComponent(pk.challenge) + "&code_challenge_method=S256");
    } catch (e) { codeErr = e; }
    if (gen !== flow.gen) return { ok: false, error: "cancelled" };
    const d = codeRep && codeRep.Data && typeof codeRep.Data === "object" ? codeRep.Data : null;
    const deviceToken = d && typeof d.Token === "string" ? d.Token : "";
    


    let url = "";
    if (d && typeof d.VerificationUrl === "string") {
      try {
        const u = new URL(d.VerificationUrl);
        url = u.protocol === "https:" && !u.username && !u.password &&
          u.hostname.toLowerCase().endsWith(".qianwenai.com") ? u.href : "";
      } catch (e) { url = ""; }
    }
    if (codeErr && codeErr.body) {   
      const word = qianwenStatusWordOf(codeErr.body);
      if (word === "expired_token") { finish("failed", "设备码已过期，请重试"); return { ok: false, error: flow.error }; }
    }
    if (!codeRep || !d || !deviceToken || !url) {
      finish("failed", "无法发起千问登录" + (codeErr ? "（" + String(codeErr.message || "network").slice(0, 40) + "）" : ""));
      return { ok: false, error: flow.error };
    }
    const everyMs = Math.min(Math.max((num(d.Interval) > 0 ? num(d.Interval) : 2) * 1000, 100), 2000);
    const deadline = j.now() + Math.min(Math.max((num(d.ExpiresIn) > 0 ? num(d.ExpiresIn) : 300) * 1000, 30 * 1000), 15 * 60 * 1000);
    let curMs = everyMs;
    flow.state = "pending";
    flow.url = url;
    const poll = async () => {
      if (gen !== flow.gen) return;
      if (j.now() >= deadline) { finish("failed", "登录页已过期，请重新登录"); return; }
      const ctl = new AbortController();
      let rep = null, netErr = null;
      try { rep = await armPoll(ctl, "https://t.qianwenai.com/cli/device/token?client_id=" + encodeURIComponent(clientID) +
        "&token=" + encodeURIComponent(deviceToken) + "&code_verifier=" + encodeURIComponent(pk.verifier)); }
      catch (e) { netErr = e; }
      if (gen !== flow.gen) return;
      let parsed = rep ? qianwenReadSigninReply(rep) : null;
      if (netErr && netErr.body) {   
        parsed = { status: qianwenStatusWordOf(netErr.body) || "http_error", access: "", expires: null, account: "" };
      } else if (netErr) {
        parsed = { status: "authorization_pending", access: "", expires: null, account: "" };   
      } else if (rep && !parsed) {
        finish("failed", "平台返回未知形态，请重试");
        return;
      }
      

      if (parsed.status === "authorization_pending") { armTimer(curMs, poll); return; }
      if (parsed.status === "slow_down") { curMs = Math.min(curMs * 2, QIANWEN_POLL_MAX_MS); armTimer(curMs, poll); return; }
      if (parsed.status === "complete") {
        if (!parsed.access) { finish("failed", "平台未返回令牌，请重试"); return; }
        const expMs = qianwenExpiryMs(parsed.expires);
        try {
          o.saveSecrets((sec) => {
            sec.qianwen = Object.assign({}, sec.qianwen || {}, { token: parsed.access, account: parsed.account });
            if (expMs > 0) sec.qianwen.tokenExpiresAt = expMs; else delete sec.qianwen.tokenExpiresAt;
          });
        } catch (e) { finish("failed", "登录态保存失败"); return; }
        if (gen !== flow.gen) return;   
        flow.account = parsed.account;
        finish("done", "");
        return;
      }
      if (parsed.status === "expired_token") { finish("failed", "登录页已过期，请重新登录"); return; }
      if (parsed.status === "access_denied") { finish("failed", "授权被拒绝"); return; }
      if (parsed.status === "http_error") { armTimer(curMs, poll); return; }   
      finish("failed", "平台返回未知状态，请重试");   
    };
    armTimer(everyMs, poll);
    return { ok: true, url, state: "pending" };
  };
}

 
ADAPTERS.push({
  id: "deepseek", label: "DeepSeek", kind: "balance", defaultOn: true, tier: "experimental",
  envKeys: ["DEEPSEEK_API_KEY", "DEEPSEEK_BALANCE_API_KEY"],
  detect(j, providerId) {
    if (providerId.indexOf("account:") === 0) return null;
    const cp = j.customProviderOf(providerId);
    if (!cp) return null;
    let host = "";
    try { host = new URL(cp.baseUrl).hostname; } catch (e) { return null; }
    if (host === "api.deepseek.com") return { key: cp.apiKey, origin: "cfg" };
    return null;
  },
  resolveCred(j, ctx) {
    for (const k of this.envKeys) {
      const v = j.env[k];
      if (v) return { token: v, fingerprint: "env:" + sha16(v), source: "env" };
    }
    const sec = (j.secrets.sources || {}).deepseek || {};
    if (sec.apiKey) return { token: sec.apiKey, fingerprint: "sec:" + sha16(sec.apiKey), source: "secrets" };
    if (ctx.key) return { token: ctx.key, fingerprint: "cfg:" + sha16(ctx.key), source: "provider_config" };
    return null;
  },
  async fetchOne(j, ctx, cred, ctl) {
    const body = await j.http.getJson("https://api.deepseek.com/user/balance", { authorization: "Bearer " + cred.token }, ctl);
    const infos = Array.isArray(body && body.balance_infos) ? body.balance_infos : [];
    if (!infos.length) {
      

      if (body && body.is_available === false) return { balance: { amount: 0, currency: "CNY" } };
      throw qErr("parse_error", "no balance_infos");
    }
    const parsed = infos
      .map((x) => {
        const total = parseCurrencyAmount(x.total_balance, x.currency);
        const granted = parseCurrencyAmount(x.granted_balance, x.currency);
        const topped = parseCurrencyAmount(x.topped_up_balance, x.currency);
        if (!total) return null;
        return { currency: x.currency || total.currency, total, granted, topped };
      })
      .filter(Boolean);
    if (!parsed.length) throw qErr("parse_error", "balance_infos unparsable");
    const best = parsed.sort((a, b) => b.total.amount - a.total.amount)[0];
    const out = { balance: { amount: Math.round(best.total.amount * 100) / 100, currency: best.currency || "CNY" } };
    if (best.granted && best.granted.amount > 0) {   
      out.balance.parts = [
        { label: "赠送", amount: best.granted.amount },
        { label: "充值", amount: best.topped ? best.topped.amount : Math.max(0, best.total.amount - best.granted.amount) },
      ];
    }
    return out;
  },
});

 
ADAPTERS.push({
  id: "openrouter", label: "OpenRouter", kind: "balance", defaultOn: true, tier: "experimental",
  envKeys: ["OPENROUTER_MANAGEMENT_KEY"],
  detect(j, providerId) {
    if (providerId.indexOf("account:") === 0) return null;
    const cp = j.customProviderOf(providerId);
    if (!cp) return null;
    let host = "";
    try { host = new URL(cp.baseUrl).hostname; } catch (e) { return null; }
    if (host === "openrouter.ai") return { key: cp.apiKey, origin: "cfg" };
    return null;
  },
  resolveCred(j, ctx) {
    for (const k of this.envKeys) {
      const v = j.env[k];
      if (v) return { token: v, fingerprint: "env:" + sha16(v), source: "env" };
    }
    const sec = (j.secrets.sources || {}).openrouter || {};
    if (sec.apiKey) return { token: sec.apiKey, fingerprint: "sec:" + sha16(sec.apiKey), source: "secrets" };
    return null;
  },
  async fetchOne(j, ctx, cred, ctl) {
    const body = await j.http.getJson("https://openrouter.ai/api/v1/credits", { authorization: "Bearer " + cred.token }, ctl);
    const d = body && body.data;
    const total = num(d && d.total_credits), used = num(d && d.total_usage);
    if (total == null || used == null) throw qErr("parse_error", "openrouter shape");
    return { balance: { amount: Math.round((total - used) * 100) / 100, currency: "USD" } };
  },
});

 
ADAPTERS.push({
  id: "siliconflow", label: "SiliconFlow", kind: "balance", defaultOn: true, tier: "experimental",
  envKeys: ["SILICONFLOW_API_KEY"],
  detect(j, providerId) {
    if (providerId.indexOf("account:") === 0) return null;
    const cp = j.customProviderOf(providerId);
    if (!cp) return null;
    let host = "";
    try { host = new URL(cp.baseUrl).hostname; } catch (e) { return null; }
    if (host === "api.siliconflow.cn" || host === "api.siliconflow.com") return {
      key: cp.apiKey, origin: "cfg", apiOrigin: "https://" + host, currency: host.endsWith(".com") ? "USD" : "CNY" };

    return null;
  },
  resolveCred(j, ctx) {
    for (const k of this.envKeys) {
      const v = j.env[k];
      if (v) return { token: v, fingerprint: "env:" + sha16(v), source: "env" };
    }
    const sec = (j.secrets.sources || {}).siliconflow || {};
    if (sec.apiKey) return { token: sec.apiKey, fingerprint: "sec:" + sha16(sec.apiKey), source: "secrets" };
    if (ctx.key) return { token: ctx.key, fingerprint: "cfg:" + sha16(ctx.key), source: "provider_config" };
    return null;
  },
  async fetchOne(j, ctx, cred, ctl) {
    let body;
    

    const rawBase = ((j.secrets.sources || {}).siliconflow || {}).baseUrl || "";
    let baseHost = "";
    try { baseHost = rawBase ? new URL(rawBase).hostname : ""; } catch (e) { baseHost = ""; }
    const trustedBase = baseHost === "api.siliconflow.cn" || baseHost === "api.siliconflow.com";
    const baseOrigin = trustedBase ? rawBase.replace(/\/+$/, "") : (ctx.apiOrigin || "https://api.siliconflow.cn");
    const baseCurrency = baseHost === "api.siliconflow.com" ? "USD" : baseHost === "api.siliconflow.cn" ? "CNY" : "";
    try { body = await j.http.getJson(baseOrigin + "/v1/user/info", { authorization: "Bearer " + cred.token }, ctl); }
    catch (e) { if (e && e.httpStatus === 410) throw qErr("unsupported", "siliconflow quota endpoint retired", { reason: "endpoint_retired" }); throw e; }
    const d = (body && body.data) || {};
    const v = parseCurrencyAmount(d.totalBalance != null ? d.totalBalance : d.balance, d.currency || baseCurrency || ctx.currency || "CNY");
    if (!v) throw qErr("parse_error", "siliconflow shape");
    return { balance: { amount: Math.round(v.amount * 100) / 100, currency: v.currency || "CNY" } };
  },
});

 
function normalizeMimoCookie(raw) {
  let s = String(raw || "").trim().replace(/^Cookie:\s*/i, "").replace(/^["']|["']$/g, "").replace(/\s*\n\s*/g, "; ").replace(/;\s*;+/g, ";");
  if (!/userId=/.test(s)) return null;
  if (!/(api-platform_)?serviceToken=/.test(s)) return null;
  return s;
}
ADAPTERS.push({
  id: "mimo", label: "小米 MiMo", kind: "plan", defaultOn: false, tier: "experimental", unverified: true,
  envKeys: ["MIMO_COOKIE", "XIAOMI_MIMO_COOKIE"],
  detect() { return null; },
  resolveCred(j) {
    let raw = null;
    for (const k of this.envKeys) { if (j.env[k]) { raw = j.env[k]; break; } }
    if (!raw) raw = ((j.secrets.sources || {}).mimo || {}).cookie;
    if (!raw) return null;
    const cookie = normalizeMimoCookie(raw);
    if (!cookie) return { decryptFailed: true, fingerprint: "sec:" + sha16(raw), missing: "mimoCookieFields" };
    return { cookie, fingerprint: "sec:" + sha16(cookie), source: "secrets" };
  },
  async fetchOne(j, ctx, cred, ctl) {
    const H = { cookie: cred.cookie };
    const base = "https://platform.xiaomimimo.com/api/v1";
    const usage = await j.http.getJson(base + "/tokenPlan/usage", H, ctl);
    const ud = (usage && usage.data) || {};
    const items = Array.isArray(ud.monthUsage && ud.monthUsage.items) ? ud.monthUsage.items : [];
    const windows = {};
    const pick = (names, name) => {
      for (const it of items) {
        if (!it) continue;
        const key = String(it.name || "");
        if (!names.some((n) => key === n)) continue;
        const used = num(it.used), limit = num(it.limit);
        let pct = num(it.percent);
        if ((used != null && limit != null && limit > 0)) pct = (used / limit) * 100;
        if (pct == null || !isFinite(pct) || pct < 0) continue;
        if (!windows[name]) windows[name] = { percent: Math.round(clampPct(pct) * 10) / 10, resetsAt: null };
      }
    };
    pick(["month_total_token", "plan_total_token"], "monthly");
    pick(["compensation_total_token"], "compensation");
    let out = {};
    if (Object.keys(windows).length) out.windows = windows;
     
    const detP = j.http.maybeGetJson(base + "/tokenPlan/detail", H, ctl).catch(() => null);
    const balP = j.http.maybeGetJson(base + "/balance", H, ctl).catch(() => null);
    const det = await detP;
    const dd = (det && det.data) || {};
    const end = typeof dd.currentPeriodEnd === "string" ? dd.currentPeriodEnd : "";
    if (end) {
      const m = end.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/);
      if (m && out.windows && out.windows.monthly) out.windows.monthly.resetsAt = m[1] + " " + m[2] + " +08:00";
    }
    const bal = await balP;
    const bd = (bal && bal.data) || {};
    const b = parseCurrencyAmount(bd.balance != null ? bd.balance : bd.cashBalance, bd.currency || "CNY");
    if (b) {
      out.balance = { amount: Math.round(b.amount * 100) / 100, currency: b.currency || "CNY" };
      const cash = parseCurrencyAmount(bd.cashBalance, bd.currency), gift = parseCurrencyAmount(bd.giftBalance, bd.currency);
      if (cash && gift && (gift.amount > 0 || cash.amount > 0)) {
        out.balance.parts = [{ label: "充值", amount: cash.amount || 0 }, { label: "赠送", amount: gift.amount || 0 }];
      }
    }
    if (!out.windows && !out.balance) throw qErr("parse_error", "mimo empty");
    return out;
  },
});

 
function hmac(key, data) { return crypto.createHmac("sha256", key).update(data).digest(); }
async function volcCall(http, host, action, region, ak, sk) {
  const now = new Date();
  const xDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");   
  const query = "Action=" + action + "&Region=" + region + "&Version=2024-01-01";   
  const payload = "";
  const payloadHash = crypto.createHash("sha256").update(payload).digest("hex");
  const headers = "host:" + host + "\nx-date:" + xDate + "\nx-content-sha256:" + payloadHash + "\ncontent-type:application/json; charset=utf-8\n";
  const signed = "host;x-date;x-content-sha256;content-type";
  const canonical = "POST\n/\n" + query + "\n" + headers + "\n" + signed + "\n" + payloadHash;
  const date = xDate.slice(0, 8);
  const scope = date + "/" + region + "/ark/request";   
  const stringToSign = "HMAC-SHA256\n" + xDate + "\n" + scope + "\n" + crypto.createHash("sha256").update(canonical).digest("hex");
  let k = hmac(sk, date);                       
  k = hmac(k, region); k = hmac(k, "ark"); k = hmac(k, "request");
  const signature = crypto.createHmac("sha256", k).update(stringToSign).digest("hex");
  const res = await http.post("https://" + host + "/?" + query, {
    "x-date": xDate,
    "x-content-sha256": payloadHash,
    "content-type": "application/json; charset=utf-8",
    authorization: "HMAC-SHA256 Credential=" + ak + "/" + scope + ", SignedHeaders=" + signed + ", Signature=" + signature,
  });
  return res;
}
ADAPTERS.push({
  id: "volcano", label: "火山方舟", kind: "plan", defaultOn: false, tier: "experimental", unverified: true,
  envKeys: ["VOLCENGINE_ACCESS_KEY_ID", "VOLCENGINE_SECRET_ACCESS_KEY"],
  



  detect(j, providerId) {
    if (providerId.indexOf("account:") === 0) return null;
    const cp = j.customProviderOf(providerId);
    if (!cp) return null;
    let u = null;
    try { u = new URL(cp.baseUrl); } catch (e) { return null; }
    if (u.protocol !== "https:" || u.hostname.toLowerCase() !== "ark.cn-beijing.volces.com") return null;
    const p = u.pathname.toLowerCase().replace(/\/+$/, "");
    if (p !== "/api/plan" && !p.startsWith("/api/plan/")) return null;
    return { config: true, family: "volcano" };
  },
  resolveCred(j) {
    const sec = (j.secrets.sources || {}).volcano || {};
    const ak = j.env.VOLCENGINE_ACCESS_KEY_ID || sec.accessKeyId || sec.ak;
    const sk = j.env.VOLCENGINE_SECRET_ACCESS_KEY || sec.secretAccessKey || sec.sk;
    if (!ak || !sk) return null;
    return { ak, sk, fingerprint: "sec:" + sha16(ak + "|" + sk), source: "secrets" };
  },
  async fetchOne(j, ctx, cred, ctl) {
    const rawRegion = ((j.secrets.sources || {}).volcano || {}).region;
    const region = typeof rawRegion === "string" && /^[a-z0-9-]{2,32}$/.test(rawRegion) ? rawRegion : "cn-beijing";   
    const host = "open.volcengineapi.com";
     
    let body = null, tag = "";
    try {
      body = await volcCall(j.http, host, "GetAFPUsage", region, cred.ak, cred.sk);
      tag = "Agent Plan";
    } catch (e) {
      if (e && e.code === "auth_failed") throw e;
      body = null;
    }
    const afp = body && body.Result;
    const windows = {};
    if (afp && typeof afp === "object") {
      for (const [k, name] of [["AFPFiveHour", "fiveHour"], ["AFPWeekly", "weekly"], ["AFPMonthly", "monthly"]]) {   
        const q = num(afp[k] && afp[k].Quota), used = num(afp[k] && afp[k].Used);
        if (q != null && q > 0 && used != null) {
          windows[name] = { percent: Math.round(clampPct((used / q) * 100) * 10) / 10, resetsAt: resetOf(afp[k].ResetTime) };
        }
      }
    }
    if (Object.keys(windows).length) return { label: "火山方舟", kind: "plan", plan: { productName: tag }, windows, planName: tag };
    const cp = await volcCall(j.http, host, "GetCodingPlanUsage", region, cred.ak, cred.sk);
    const arr = (cp && cp.Result && (cp.Result.QuotaUsage || cp.Result.Usages || cp.Result.Details)) || [];
    for (const e of arr) {
      if (!e || typeof e !== "object") continue;
      const lvl = String(e.Level || e.Type || e.Period || e.Label || e.Window || "").toLowerCase().replace(/[\s_-]/g, "");
      const name = /session|^5h|fivehour|rolling5h/.test(lvl) ? "fiveHour" : /weekly|week|7d/.test(lvl) ? "weekly" : /monthly|month/.test(lvl) ? "monthly" : null;
      if (!name || windows[name]) continue;
      let pct = num(e.Percent);
      if (pct == null) pct = num(e.UsedPercent);
      if (pct == null) pct = num(e.UsagePercent);
      if (pct == null || pct < 0) continue;
      windows[name] = { percent: Math.round(clampPct(pct) * 10) / 10, resetsAt: resetOf(e.ResetTime != null ? e.ResetTime : e.ResetTimestamp) };
    }
    if (!Object.keys(windows).length) throw qErr("parse_error", "volcano empty");
    return { label: "火山方舟", kind: "plan", plan: { productName: "Coding Plan" }, windows };
  },
});

 
ADAPTERS.push({
  id: "scnet", label: "SCNet", kind: "ledger", defaultOn: false, tier: "experimental", unverified: true,
  envKeys: [],
  detect() { return null; },
  resolveCred(j) {
    const sec = (j.secrets.sources || {}).scnet || {};
    if (!sec.enabled || !(num(sec.planCredits) > 0)) return null;
    return { none: true, fingerprint: "sec:scnet:" + sha16(JSON.stringify([sec.planCredits, sec.planStart || "", sec.modelPatterns || {}])), source: "secrets" };
  },
  async fetchOne(j) {
    const ex = j.extras && j.extras.scnet;
    if (!ex || ex.source === "none" || ex.credits_used == null) return { noPlan: true };   
    return {
      windows: { monthly: { percent: Math.round(clampPct((ex.credits_used / ex.plan_credits) * 100) * 10) / 10, resetsAt: ex.resets_at || null } },
      ledger: { used: ex.credits_used, total: ex.plan_credits, source: ex.source },
    };
  },
});



function normalizeSub2api(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  if (body.isValid === false) throw qErr("auth_failed", "sub2api key unavailable");
  if (!("isValid" in body) && !("mode" in body)) return null;
  if (body.isValid !== true || !["balance", "subscription", "unrestricted", "quota", "quota_limited"].includes(body.mode)) {
    throw qErr("parse_error", "sub2api mode invalid");
  }
  const unit = body.unit == null && body.mode === "quota_limited" ? "USD" : body.unit;
  if (!["USD", "CNY", "credits"].includes(unit)) throw qErr("parse_error", "sub2api unit invalid");
  if (body.subscription != null && (typeof body.subscription !== "object" || Array.isArray(body.subscription))) {
    throw qErr("parse_error", "sub2api subscription invalid");
  }
  const currency = unit === "credits" ? "CR" : unit;
  if (body.mode === "quota" || body.mode === "quota_limited") {
    const value = { label: "sub2api", kind: "plan" };
    if (body.quota != null) {
      const quota = body.quota;
      const limit = num(quota.limit), used = num(quota.used), remaining = num(quota.remaining);
      if (typeof quota !== "object" || Array.isArray(quota) || limit == null || limit <= 0 ||
          used == null || used < 0 || remaining == null || (quota.unit != null && quota.unit !== "USD")) {
        throw qErr("parse_error", "sub2api quota invalid");
      }
      value.quotaSummary = { limit, used, remaining, currency: "USD" };
    }
    if (body.rate_limits != null) {
      if (!Array.isArray(body.rate_limits)) throw qErr("parse_error", "sub2api rate limits invalid");
      const windows = {};
      for (const entry of body.rate_limits) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw qErr("parse_error", "sub2api rate limit invalid");
        const key = entry.window === "5h" ? "fiveHour" : entry.window === "1d" ? "daily" : entry.window === "7d" ? "weekly" : null;
        if (!key) continue;
        const total = num(entry.limit), used = num(entry.used), remaining = num(entry.remaining);
        if (total == null || total <= 0 || used == null || used < 0 || remaining == null ||
            (entry.unit != null && entry.unit !== "USD")) throw qErr("parse_error", "sub2api rate limit invalid");
        windows[key] = { percent: Math.round(clampPct(used / total * 100) * 10) / 10,
          used, total, remaining, currency: "USD", resetsAt: resetOf(entry.reset_at) };
      }
      if (Object.keys(windows).length) value.windows = windows;
    }
    if (!value.quotaSummary && !value.windows) throw qErr("parse_error", "sub2api quota missing");
    return value;
  }
  const sub = body.subscription;
  if (sub && typeof sub === "object" && !Array.isArray(sub)) {
    const windows = {};
    for (const [period, key] of [["daily", "daily"], ["weekly", "weekly"], ["monthly", "monthly"]]) {
      const total = num(sub[period + "_limit_usd"]);
      const used = num(sub[period + "_usage_usd"]);
      if (total == null || total <= 0 || used == null || used < 0) continue;
      const reset = sub[period + "_reset_at"] || sub[period + "_resets_at"];
      windows[key] = { percent: Math.round(clampPct(used / total * 100) * 10) / 10,
        used: used, total: total, remaining: total - used, currency: "USD", resetsAt: resetOf(reset) };
    }
    if (!Object.keys(windows).length) throw qErr("parse_error", "sub2api subscription windows missing");
    const expires = typeof sub.expires_at === "string" && Number.isFinite(Date.parse(sub.expires_at)) ? sub.expires_at : "";
    return { label: "sub2api", kind: "plan", windows: windows,
      subscription: { name: typeof body.planName === "string" ? body.planName.slice(0, 100) : "", expiresAt: expires } };
  }
  if (body.mode !== "balance" && body.mode !== "unrestricted") throw qErr("parse_error", "sub2api balance scope unknown");
  const remaining = num(body.mode === "unrestricted" ? body.balance : body.remaining);
  if (remaining == null) throw qErr("parse_error", "sub2api balance missing");
  return { label: "sub2api", kind: "balance", balance: { amount: remaining, currency: currency } };
}

function relayQuotaUrls(baseUrl) {
  
  let url;
  try { url = new URL(baseUrl); } catch (e) { throw qErr("unsupported", "bad baseUrl"); }
  if (url.protocol !== "https:" && !(url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) throw qErr("parse_error", "untrusted query scheme");
  if (url.username || url.password) throw qErr("parse_error", "baseUrl userinfo rejected");
  const prefix = url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "");
  return { sub2api: url.origin + prefix + "/v1/usage", legacy: url.origin + url.pathname.replace(/\/+$/, "") };
}












const OPENCODE_GO_STATUS_URL = "https://opencode.ai/console/api/go/status";
const OPENCODE_GO_USAGE_URL = "https://opencode.ai/zen/go/v1/usage";
const OPENCODE_MICROCENTS_PER_USD = 1e8;
const OPENCODE_STATUS_TIMEOUT_MS = Math.min(3000, FETCH_TIMEOUT_MS);
function opencodeLinkedAbort(parent) {
  const ctl = new AbortController();
  const signal = parent && parent.signal;
  if (!signal) return ctl;
  if (signal.aborted) { try { ctl.abort(); } catch (e) { } return ctl; }
  try { signal.addEventListener("abort", () => { try { ctl.abort(); } catch (e) { } }, { once: true }); }
  catch (e) {   }
  return ctl;
}
function opencodeUsdOf(v) {
  const n = num(v);
  return n == null || n < 0 ? null : n / OPENCODE_MICROCENTS_PER_USD;
}



function normalizeOpencodeGoStatus(body) {
  const access = body && typeof body === "object" && !Array.isArray(body) &&
    body.access && typeof body.access === "object" && !Array.isArray(body.access) ? body.access : null;
  const meters = access && access.meters && typeof access.meters === "object" &&
    !Array.isArray(access.meters) ? access.meters : null;
  if (!meters) return null;
  const windows = {};
  for (const pair of [["fiveHour", "fiveHour"], ["week", "weekly"], ["month", "monthly"]]) {
    const m = meters[pair[0]] && typeof meters[pair[0]] === "object" && !Array.isArray(meters[pair[0]])
      ? meters[pair[0]] : null;
    if (!m) continue;
    const limitMc = num(m.limitMicroCents), usedMc = num(m.usedMicroCents);
    if (limitMc == null || !(limitMc > 0) || usedMc == null || usedMc < 0) continue;
    const total = opencodeUsdOf(limitMc), used = opencodeUsdOf(usedMc);
    windows[pair[1]] = {
      percent: Math.round(clampPct((usedMc / limitMc) * 100) * 100) / 100,
      resetsAt: resetOf(m.resetsAt) || (pair[0] === "month" ? resetOf(access.endsAt) : null),
      used, total, remaining: total != null && used != null ? Math.max(0, total - used) : null,
      currency: "USD",
    };
    

    const startsAt = resetOf(m.startsAt);
    if (startsAt != null) windows[pair[1]].startsAt = startsAt;
  }
  

  if (!Object.keys(windows).length) return null;
  const out = { label: "OpenCode Go", kind: "plan", windows: windows };
  

  const apStart = resetOf(access.startsAt), apEnd = resetOf(access.endsAt);
  const asMs = typeof apStart === "number" ? apStart : apStart != null ? Date.parse(apStart) : NaN;
  const aeMs = typeof apEnd === "number" ? apEnd : apEnd != null ? Date.parse(apEnd) : NaN;
  if (isFinite(asMs) && isFinite(aeMs) && aeMs > asMs) out.accessPeriod = { startsAt: apStart, endsAt: apEnd };
  return out;
}
function normalizeOpencodeGo(body) {
  const usage = body && typeof body === "object" && !Array.isArray(body) &&
    body.usage && typeof body.usage === "object" && !Array.isArray(body.usage) ? body.usage : null;
  if (!usage) throw qErr("parse_error", "opencode usage shape");
  const windows = {};
  for (const pair of [["rolling", "fiveHour"], ["weekly", "weekly"], ["monthly", "monthly"]]) {
    const w = usage[pair[0]] && typeof usage[pair[0]] === "object" && !Array.isArray(usage[pair[0]]) ? usage[pair[0]] : null;
    const pct = w ? num(w.percent) : null;
    if (pct == null || pct < 0) continue;   
    windows[pair[1]] = {
      percent: Math.round(clampPct(pct) * 10) / 10,   
      

      resetsAt: pct > 0 ? resetOf(w.resetsAt) : null,
    };
  }
  if (!Object.keys(windows).length) throw qErr("parse_error", "opencode windows missing");
  return { label: "OpenCode Go", kind: "plan", windows: windows };
}

ADAPTERS.push({
  id: "opencode", label: "OpenCode Go", kind: "plan", defaultOn: true, tier: "verified",
  envKeys: ["OPENCODE_API_KEY"],
  detect(j, providerId) {
    if (providerId.indexOf("account:") === 0) return null;
    const cp = j.customProviderOf(providerId);
    if (!cp) return null;
    let u = null;
    try { u = new URL(cp.baseUrl); } catch (e) { return null; }
    if (u.protocol !== "https:" || u.hostname.toLowerCase() !== "opencode.ai") return null;
    const p = u.pathname.toLowerCase().replace(/\/+$/, "");
    if (p !== "/zen/go" && !p.startsWith("/zen/go/")) return null;   
    return { key: cp.apiKey, origin: "cfg" };
  },
  resolveCred(j, ctx) {
    for (const k of this.envKeys) {
      const v = j.env[k];
      if (v) return { token: v, fingerprint: "env:" + sha16(v), source: "env" };
    }
    const sec = (j.secrets.sources || {}).opencode || {};
    if (sec.apiKey) return { token: sec.apiKey, fingerprint: "sec:" + sha16(sec.apiKey), source: "secrets" };
    if (ctx.key) return { token: ctx.key, fingerprint: "cfg:" + sha16(ctx.key), source: "provider_config" };
    return null;
  },
  async fetchOne(j, ctx, cred, ctl) {
    const headers = { authorization: "Bearer " + cred.token };
    



    const statusCtl = opencodeLinkedAbort(ctl);
    const usageCtl = opencodeLinkedAbort(ctl);
    const statusTimer = setTimeout(() => { try { statusCtl.abort(); } catch (e) { } }, OPENCODE_STATUS_TIMEOUT_MS);
    if (statusTimer && typeof statusTimer.unref === "function") statusTimer.unref();
    const statusP = j.http.getJson(OPENCODE_GO_STATUS_URL, headers, statusCtl)
      .then((body) => normalizeOpencodeGoStatus(body))
      .catch(() => null)
      .finally(() => clearTimeout(statusTimer));
     
    const usageP = j.http.getJson(OPENCODE_GO_USAGE_URL, headers, usageCtl)
      .then((body) => ({ ok: true, value: normalizeOpencodeGo(body) }))
      .catch((error) => ({ ok: false, error }));
    const rich = await statusP;
    if (rich) {
      try { usageCtl.abort(); } catch (e) { }   
      return rich;
    }
    const usage = await usageP;
    if (!usage.ok) {
      

      if (usage.error && usage.error.httpStatus === 403) return { noPlan: true };
      throw usage.error;
    }
    return usage.value;
  },
});







const R4_API_ORIGIN = "https://api.r4.codes";
function r4WindowName(seconds) {
  if (!(seconds > 0)) return "";
  if (seconds <= 6 * 3600) return "fiveHour";
  if (seconds <= 36 * 3600) return "daily";
  if (seconds <= 8 * 86400) return "weekly";
  if (seconds <= 32 * 86400) return "monthly";
  return "";   
}
function r4Day(value) {
  const m = typeof value === "string" ? value.match(/^(\d{4}-\d{2}-\d{2})/) : null;
  return m ? m[1] : "";
}


function r4Usd(value) { return Math.round(value * 1e6) / 1e6; }
function normalizeR4(keyBody, metaBody) {
  const key = keyBody && typeof keyBody === "object" && !Array.isArray(keyBody) ? keyBody : null;
  const meta = metaBody && typeof metaBody === "object" && !Array.isArray(metaBody) ? metaBody : null;
  if (!key && !meta) throw qErr("parse_error", "r4 empty");
  const out = { label: "R4 Coder", kind: "plan" };
  const windows = {};
  let hasQuota = false;
  const plan = meta && meta.plan && typeof meta.plan === "object" && !Array.isArray(meta.plan) ? meta.plan : null;
  if (plan) {
    const total = num(plan.total_usd), remaining = num(plan.remaining_usd);
    if (total != null && total > 0 && remaining != null && remaining >= 0) {
      const used = Math.max(0, total - remaining);
      windows.plan = {
        percent: Math.round(clampPct((used / total) * 100) * 10) / 10,
        used: r4Usd(used), total: r4Usd(total), remaining: r4Usd(Math.min(remaining, total)),
        currency: "USD", resetsAt: resetOf(plan.expires_at), expires: true,
      };
      hasQuota = true;
    }
    const list = Array.isArray(plan.limit_windows) ? plan.limit_windows : [];
    for (const lw of list) {
      if (!lw || typeof lw !== "object" || Array.isArray(lw)) continue;
      const ceiling = num(lw.ceiling_usd), consumed = num(lw.consumed_usd);
       
      if (ceiling == null || !(ceiling > 0) || consumed == null || consumed < 0) continue;
      const left = num(lw.remaining_usd);
      const durSec = num(lw.duration_seconds);
      const name = r4WindowName(durSec);
      if (!name) continue;
      const win = {
        percent: Math.round(clampPct((consumed / ceiling) * 100) * 10) / 10,
        used: consumed, total: ceiling,
        remaining: left != null && left >= 0 ? left : Math.max(0, ceiling - consumed),
        currency: "USD", resetsAt: resetOf(lw.resets_at),
      };
      

      if (durSec != null && durSec > 0 && isFinite(durSec)) win.durationMs = Math.round(durSec * 1000);
       
      if (!windows[name] || win.percent > windows[name].percent) windows[name] = win;
      hasQuota = true;
    }
    const pkg = typeof plan.package_name === "string" ? plan.package_name.trim() : "";
    if (pkg) out.plan = { productName: pkg.slice(0, 60) };
    const end = r4Day(plan.expires_at);
    if (end && out.plan) out.plan.validEnd = end;
  }
  if (key) {
    const limit = num(key.limit_usd), spent = num(key.spent_usd), held = num(key.held_usd);
    const remaining = num(key.remaining_usd);
    if (limit != null && limit >= 0 && (remaining != null || spent != null)) {
      const used = spent != null ? spent + (held != null ? held : 0) : Math.max(0, limit - remaining);
      out.quotaSummary = {
        limit: r4Usd(limit), used: r4Usd(used),
        remaining: r4Usd(remaining != null ? remaining : Math.max(0, limit - used)),
        currency: "USD",
      };
      hasQuota = true;
    }
  }
  if (Object.keys(windows).length) out.windows = windows;
  if (!hasQuota) {
    const wallet = meta && meta.wallet && typeof meta.wallet === "object" && !Array.isArray(meta.wallet) ? meta.wallet : null;
    const balance = wallet ? num(wallet.balance_usd) : null;
    if (balance == null || balance < 0) return { noPlan: true };   
    out.kind = "balance";
    out.balance = { amount: balance, currency: "USD" };
  }
  return out;
}
function r4KeyUsable(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  if (!("limit_usd" in body) && !("spent_usd" in body) && !("remaining_usd" in body)) return false;
  for (const k of ["limit_usd", "spent_usd", "held_usd", "remaining_usd"]) {
    if (body[k] != null && num(body[k]) == null) return false;   
  }
  return true;
}
function r4MetaUsable(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  if (!("plan" in body) && !("wallet" in body)) return false;
  for (const k of ["plan", "wallet"]) {
    if (body[k] != null && (typeof body[k] !== "object" || Array.isArray(body[k]))) return false;
  }
  return true;
}
ADAPTERS.push({
  id: "r4", label: "R4 Coder", kind: "plan", defaultOn: true, tier: "verified",
  envKeys: ["R4_API_KEY", "R4_CODER_API_KEY", "R4CODES_API_KEY"],
  detect(j, providerId) {
    if (providerId.indexOf("account:") === 0) return null;
    const cp = j.customProviderOf(providerId);
    if (!cp) return null;
    let u = null;
    try { u = new URL(cp.baseUrl); } catch (e) { return null; }
    if (u.protocol !== "https:") return null;
    const host = u.hostname.toLowerCase();
    

    if (host === "api.r4.codes") return { key: cp.apiKey, origin: "cfg", apiOrigin: R4_API_ORIGIN };
    if (host === "r4.codes" || host === "www.r4.codes") return { key: cp.apiKey, origin: "cfg", apiOrigin: "https://" + host };
    return null;
  },
  resolveCred(j, ctx) {
    for (const k of this.envKeys) {
      const v = j.env[k];
      if (v) return { token: v, fingerprint: "env:" + sha16(v), source: "env" };
    }
    const sec = (j.secrets.sources || {}).r4 || {};
    if (sec.apiKey) return { token: sec.apiKey, fingerprint: "sec:" + sha16(sec.apiKey), source: "secrets" };
    if (ctx.key) return { token: ctx.key, fingerprint: "cfg:" + sha16(ctx.key), source: "provider_config" };
    return null;
  },
  async fetchOne(j, ctx, cred, ctl) {
    const origin = ctx.apiOrigin || R4_API_ORIGIN;
    const headers = { authorization: "Bearer " + cred.token };
    const got = (p) => p.then((body) => ({ ok: true, body }), (error) => ({ ok: false, error }));
    const [keyR, metaR] = await Promise.all([
      got(j.http.getJson(origin + "/v1/cli/key", headers, ctl)),
      got(j.http.getJson(origin + "/v1/cli/meta", headers, ctl)),
    ]);
    const key = keyR.ok && r4KeyUsable(keyR.body) ? keyR.body : null;
    const meta = metaR.ok && r4MetaUsable(metaR.body) ? metaR.body : null;
    if (!key && !meta) throw (keyR.error || metaR.error || qErr("parse_error", "r4 shape"));
    const out = normalizeR4(key, meta);
    

    if (out && out.noPlan && (!meta || !key)) {
      throw (keyR.error || metaR.error || qErr("parse_error", "r4 shape"));
    }
    return out;
  },
});










function normalizeOllama(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw qErr("parse_error", "ollama shape");
  const included = body.included && typeof body.included === "object" && !Array.isArray(body.included) ? body.included : null;
  const purchased = body.purchased && typeof body.purchased === "object" && !Array.isArray(body.purchased) ? body.purchased : null;
  if (!included && !purchased) throw qErr("parse_error", "ollama empty");
  const windows = {};
  

  const pctWin = (l) => {
    if (!l || typeof l !== "object" || Array.isArray(l)) return null;
    const left = num(l.remaining_percent);
    if (left == null) return null;
    return { percent: Math.round(clampPct(100 - left) * 10) / 10, resetsAt: resetOf(l.resets_at) };
  };
  const s = pctWin(included && included.session);
  if (s) windows.fiveHour = s;
  const w = pctWin(included && included.weekly);
  if (w) windows.weekly = w;
  


  if (included) {
    const allowance = num(included.allowance_usd);
    const left = num(included.balance_usd);
    if (allowance != null && allowance > 0 && left != null) {
      const used = Math.min(allowance, Math.max(0, allowance - left));
      const win = {
        percent: Math.round(clampPct((used / allowance) * 100) * 10) / 10,
        used, total: allowance,
        remaining: Math.min(Math.max(0, left), allowance),
        currency: "USD",
      };
      const period = included.period && typeof included.period === "object" && !Array.isArray(included.period) ? included.period : null;
      



      const untilRaw = period ? resetOf(period.until) : null;
      let until = null;
      if (typeof untilRaw === "number") until = untilRaw >= 1e11 ? untilRaw : null;
      else if (typeof untilRaw === "string") {
        

        if (/^\d+$/.test(untilRaw)) { const n = Number(untilRaw); until = Number.isFinite(n) && n >= 1e11 ? n : null; }   
        else if (!Number.isNaN(Date.parse(untilRaw))) until = untilRaw;
      }
      if (until) { win.resetsAt = until; windows.monthly = win; }
      else windows.plan = win;
    }
  }
  const out = { label: "Ollama Cloud", kind: "plan" };
  if (Object.keys(windows).length) { out.windows = windows; return out; }
  const bought = purchased ? num(purchased.balance_usd) : null;
  if (bought != null && bought >= 0) {
    out.kind = "balance";
    out.balance = { amount: bought, currency: "USD" };
  }
  

  return out;
}
ADAPTERS.push({
  id: "ollama", label: "Ollama Cloud", kind: "plan", defaultOn: false, tier: "experimental", unverified: true,
  envKeys: ["OLLAMA_API_KEY"],
  detect(j, providerId) {
    if (providerId.indexOf("account:") === 0) return null;
    const cp = j.customProviderOf(providerId);
    if (!cp) return null;
    let u = null;
    try { u = new URL(cp.baseUrl); } catch (e) { return null; }
    if (u.protocol !== "https:" || u.hostname.toLowerCase() !== "ollama.com") return null;
    return { key: cp.apiKey, origin: "cfg" };
  },
  resolveCred(j, ctx) {
    for (const k of this.envKeys) {
      const v = j.env[k];
      if (v) return { token: v, fingerprint: "env:" + sha16(v), source: "env" };
    }
    const sec = (j.secrets.sources || {}).ollama || {};
    if (sec.apiKey) return { token: sec.apiKey, fingerprint: "sec:" + sha16(sec.apiKey), source: "secrets" };
    if (ctx.key) return { token: ctx.key, fingerprint: "cfg:" + sha16(ctx.key), source: "provider_config" };
    return null;
  },
  async fetchOne(j, ctx, cred, ctl) {
    return normalizeOllama(await j.http.getJson("https://ollama.com/api/balance", { authorization: "Bearer " + cred.token }, ctl));
  },
});











const STEPFUN_USAGE_URL = "https://api.stepfun.com/step_plan/v1/usage";




function stepfunStamp(v, allowDate) {
  const raw = resetOf(v);
  if (typeof raw === "number") return raw >= 1e11 ? raw : null;   
  if (typeof raw !== "string") return null;
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    return Number.isFinite(n) && n >= 1e11 ? n : null;
  }
  return allowDate && !Number.isNaN(Date.parse(raw)) ? raw : null;
}
function normalizeStepfun(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw qErr("parse_error", "stepfun non-object body");
  const plan = body.plan, quota = body.quota;
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) throw qErr("parse_error", "stepfun missing plan");
  if (!quota || typeof quota !== "object" || Array.isArray(quota)) throw qErr("parse_error", "stepfun missing quota");
  const buckets = (Array.isArray(quota.credit_buckets) ? quota.credit_buckets : [])
    .filter((b) => b && typeof b === "object" && !Array.isArray(b) && num(b.total) > 0 && num(b.remaining) >= 0);
  if (!buckets.length) return { noPlan: true };   
  



  const pick = buckets.find((b) => b.type === "subscription")
    || buckets.find((b) => num(b.remaining) != null) || buckets[0];
  const total = num(pick.total), remaining = num(pick.remaining);
  if (total == null || remaining == null || remaining > total) throw qErr("parse_error", "stepfun bucket shape invalid");
  const usedPct = num(pick.used_percent);
  const pct = usedPct != null ? usedPct : ((total - remaining) / total) * 100;
  



  const resetsAt = stepfunStamp(pick.resets_at_ms, true);
  const out = { label: "StepFun", kind: "plan",
    

    windows: { monthly: { percent: Math.round(clampPct(pct) * 10) / 10, resetsAt } } };
  const name = typeof plan.name === "string" ? plan.name.slice(0, 40) : "";
  const sub = plan.subscription;
  const expiresMs = (sub && typeof sub === "object" && !Array.isArray(sub)) ? stepfunStamp(sub.expires_at_ms, false) : null;
  if (name || expiresMs) {
    out.plan = { version: "", productName: name, validStart: "",
      validEnd: expiresMs != null ? zcodeStartStamp(expiresMs).slice(0, 10) : "" };
  }
  return out;
}
ADAPTERS.push({
  id: "stepfun", label: "StepFun", kind: "plan", defaultOn: true, tier: "verified",
  envKeys: ["STEPFUN_API_KEY"],
  detect(j, providerId) {
    if (providerId.indexOf("account:") === 0) return null;
    const cp = j.customProviderOf(providerId);
    if (!cp) return null;
    let u = null;
    try { u = new URL(cp.baseUrl); } catch (e) { return null; }
    if (u.protocol !== "https:" || u.hostname.toLowerCase() !== "api.stepfun.com") return null;
    return { key: cp.apiKey, origin: "cfg" };
  },
  resolveCred(j, ctx) {
    for (const k of this.envKeys) {
      const v = j.env[k];
      if (v) return { token: v, fingerprint: "env:" + sha16(v), source: "env" };
    }
    const sec = (j.secrets.sources || {}).stepfun || {};
    if (sec.apiKey) return { token: sec.apiKey, fingerprint: "sec:" + sha16(sec.apiKey), source: "secrets" };
    if (ctx.key) return { token: ctx.key, fingerprint: "cfg:" + sha16(ctx.key), source: "provider_config" };
    return null;
  },
  async fetchOne(j, ctx, cred, ctl) {
    return normalizeStepfun(await j.http.getJson(STEPFUN_USAGE_URL, { authorization: "Bearer " + cred.token }, ctl));
  },
});

 
ADAPTERS.push({
  id: "custom", label: "中转站", kind: "balance", defaultOn: false, tier: "verified",
  envKeys: [],
  detect(j, providerId) {
    if (providerId.indexOf("account:") === 0) return null;
    const cp = j.customProviderOf(providerId);
    return cp ? { cp } : null;
  },
  resolveCred(j, ctx) { return { token: ctx.cp.apiKey, fingerprint: "cfg:" + sha16(JSON.stringify([ctx.cp.apiKey, ctx.cp.baseUrl])), source: "provider_config" }; },   
  async fetchOne(j, ctx, cred, ctl) {
    const cp = ctx.cp;
    const urls = relayQuotaUrls(cp.baseUrl);
    const headers = { authorization: "Bearer " + cred.token };
    let usage = null;
    try { usage = await j.http.getJson(urls.sub2api, headers, ctl); }
    catch (e) {
      if (!e || (e.code !== "parse_error" && e.httpStatus !== 404 && e.httpStatus !== 405)) throw e;
    }
    const detected = normalizeSub2api(usage);
    if (detected) return detected;
    const sub = await j.http.maybeGetJson(urls.legacy + "/dashboard/billing/subscription", headers, ctl);
    if (!sub) return null;   
    const hard = num(sub.hard_limit_usd);
    if (hard == null || hard >= 1e8) return null;   
    const billed = await j.http.getJson(urls.legacy + "/dashboard/billing/usage", headers, ctl);
    const cents = billed && num(billed.total_usage);
    if (cents == null || cents < 0) throw qErr("parse_error", "legacy usage missing");
    return { balance: { amount: Math.round((hard - cents / 100) * 100) / 100, currency: "USD" } };
  },
});
const ADAPTER_BY_ID = new Map(ADAPTERS.map((a) => [a.id, a]));





const SOURCE_PRESETS = {
  minimax: {
    keyUrl: "https://platform.minimaxi.com",
    presets: [
      { label: "国内站", labelEn: "China", value: "https://api.minimaxi.com" },
      { label: "国际站", labelEn: "Global", value: "https://api.minimax.io" },
    ],
  },
  siliconflow: {
    keyUrl: "https://cloud.siliconflow.cn/account/ak",
    presets: [
      { label: "中国站 ¥", labelEn: "China ¥", value: "https://api.siliconflow.cn" },
      { label: "国际站 $", labelEn: "Global $", value: "https://api.siliconflow.com" },
    ],
  },
  deepseek: { keyUrl: "https://platform.deepseek.com/api_keys" },
  stepfun: { keyUrl: "https://platform.stepfun.com/account-overview" },
  openrouter: { keyUrl: "https://openrouter.ai/settings/keys" },
  r4: { keyUrl: "https://r4.codes/dashboard/api-keys" },
  kimi: { keyUrl: "https://platform.moonshot.cn/console/api-keys" },
  anthropic: { keyUrl: "https://console.anthropic.com/settings/keys" },
  mimo: { keyUrl: "https://platform.xiaomimimo.com" },
  volcano: { keyUrl: "https://console.volcengine.com/ark" },
  qianwen: { keyUrl: "https://platform.qianwenai.com" },
  ollama: { keyUrl: "https://ollama.com/settings/keys" },
};









const AUTO_CARD_SAFETY_MS = 5000;          
const AUTO_MIN_USED_PERCENT = 50;          
const AUTO_END_MS = 3 * 60 * 1000;         
const AUTO_DEADLINE_MS = 30 * 60 * 1000;   
const AUTO_MIN_GAIN_PERCENT = 1;           
const AUTO_POLL_LEAD_MS = 10 * 60 * 1000;  
const AUTO_POLL_FLOOR_MS = 30 * 1000;     
const AUTO_USE_TIMEOUT_MS = 15 * 1000;     
const AUTO_RETRY_BASE_MS = 2 * 60 * 1000;  
const AUTO_GIVEUP_MS = 10 * 60 * 1000;     
const AUTO_CONSEC_FAILS_FREEZE = 3;        
const AUTO_RESTART_SLACK_MS = 60 * 1000;   

function clampAutoInt(v, lo, hi, def) {
  if (typeof v !== "number" || !Number.isFinite(v) || Math.round(v) !== v) return def;
  return Math.max(lo, Math.min(hi, v));
}








function normalizeAutoResetCfg(raw) {
  const out = { enabled: false, minUsedPercent: 98,
    maxCardExpireMin: 30, expireGateMode: "and", cooldownMin: 10, highWaterPollSec: 60, thresholdsValid: true, configError: "" };   
  if (raw === null || raw === undefined) return out;
  if (typeof raw !== "object") return Object.assign(out, { configError: "auto_reset_card not an object", thresholdsValid: false });
  out.enabled = raw.enabled === true;
  const bad = (v, lo, hi) => v !== undefined && v !== null &&
    (typeof v !== "number" || !Number.isFinite(v) || Math.round(v) !== v || v < lo || v > hi);
  const badGate = raw.expire_gate_mode !== undefined && raw.expire_gate_mode !== null &&
    raw.expire_gate_mode !== "or" && raw.expire_gate_mode !== "and";
  

  

  if (bad(raw.min_used_percent, AUTO_MIN_USED_PERCENT, 100) || bad(raw.max_card_expire_min, 1, 43200) || badGate) {
    out.thresholdsValid = false;
    out.configError = "threshold invalid";
  }
  



  if (raw.dry_run === true && out.enabled && !out.configError) {
    out.thresholdsValid = false;
    out.configError = "dry_run removed";
  }
  out.minUsedPercent = clampAutoInt(raw.min_used_percent, AUTO_MIN_USED_PERCENT, 100, 98);
  out.maxCardExpireMin = clampAutoInt(raw.max_card_expire_min, 1, 43200, 30);
  out.expireGateMode = raw.expire_gate_mode === "or" ? "or" : "and";
  out.cooldownMin = clampAutoInt(raw.cooldown_min, 1, 300, 10);
  out.highWaterPollSec = clampAutoInt(raw.high_water_poll_sec, 30, 600, 60);
  return out;
}



function createAutoResetConfigReader(runtimeDirOf, readFile) {
  let stamp = null, value = null;
  return function readAutoResetConfig() {
    const dir = typeof runtimeDirOf === "function" ? runtimeDirOf() : "";
    const p = dir ? dir + "/config.json" : "";
    if (!p) return normalizeAutoResetCfg(null);
    let st = null;
    try { st = fs.statSync(p); } catch (e) { }
    const cur = st ? st.mtimeMs + ":" + st.size : "";
    if (value && cur === stamp) return value;
    let raw = null, broken = false;
    try {
      let obj = readFile(p);
      if (typeof obj === "string") obj = JSON.parse(obj);
      raw = obj && typeof obj === "object" ? obj.auto_reset_card : null;
    } catch (e) { broken = true; }
    value = broken
      ? Object.assign(normalizeAutoResetCfg(null), { configError: "config unreadable", thresholdsValid: false })
      : normalizeAutoResetCfg(raw);
    stamp = cur;
    return value;
  };
}



function autoFirstCardRemainMs(cards, nowMs) {
  let min = null;
  for (const card of cards || []) {
    if (!card || typeof card.expireAt !== "number" || !Number.isFinite(card.expireAt)) continue;
    const rem = card.expireAt - nowMs;
    if (rem > AUTO_CARD_SAFETY_MS && (min === null || rem < min)) min = rem;   
  }
  return min;
}




















function evaluateAutoReset(input) {
  const c = input && input.cfg ? input.cfg : {};
  if (!c.enabled) return { ok: false, reason: "disabled" };
  if (c.thresholdsValid === false) return { ok: false, reason: "config_error" };
  if (input.quotaOn !== true || input.resetOn !== true) return { ok: false, reason: "gates_off" };
  const g = input.guard || {};
  if (g.frozen) return { ok: false, reason: "frozen" };
  if (g.inFlight) return { ok: false, reason: "busy" };
  const q = input.quota, r = input.reset, t = input.nowMs;
  if (!q || q.status !== "ok" || q.stale || !q.fiveHour) return { ok: false, reason: "stale_data" };
  if (!r || r.status !== "ok" || r.stale) return { ok: false, reason: "stale_data" };
  if (q.credSource !== "host" || q.isTeam || r.isTeam || r.hasOauthJwt !== true) return { ok: false, reason: "cred_source" };
  const cd = Math.max(1, c.cooldownMin || 10) * 60000;
  if (typeof g.cooldownUntil === "number" && t < g.cooldownUntil) return { ok: false, reason: "cooldown" };
  if (r.lastUsedAt > 0 && t - r.lastUsedAt < cd) return { ok: false, reason: "cooldown" };
  const fh = q.fiveHour;
  if (typeof fh.percent !== "number" || !Number.isFinite(fh.percent))
    return { ok: false, reason: "below_percent" };
  if (typeof fh.resetsAt !== "number" || !Number.isFinite(fh.resetsAt))
    return { ok: false, reason: "no_reset_time" };   
  const resetRemainMs = fh.resetsAt - t;
   
  if (!(resetRemainMs > 0)) return { ok: false, reason: "reset_passed" };
  const cardRemainMs = autoFirstCardRemainMs(r.cards, t);
  if (cardRemainMs === null) return { ok: false, reason: "no_card" };
  const inExpireGate = cardRemainMs < c.maxCardExpireMin * 60000;
  let via = "";
  if (fh.percent >= c.minUsedPercent && (c.expireGateMode !== "and" || inExpireGate)) via = "used";
  else if (fh.percent >= AUTO_MIN_GAIN_PERCENT) {
    if (inExpireGate && resetRemainMs <= AUTO_END_MS) via = "end";
    else if (cardRemainMs < AUTO_DEADLINE_MS) via = "deadline";
  }
  if (!via) return { ok: false, reason: "below_percent" };
  return { ok: true, decision: { percent: fh.percent, resetRemainMs, cardRemainMs, via } };
}





function autoHighWaterPollMs(cfg, nowMs, percent, cards, blocked, cooldownActive, resetsAt) {
  if (!cfg || !cfg.enabled || cfg.thresholdsValid === false || blocked || cooldownActive) return 0;
  if (typeof percent !== "number" || !Number.isFinite(percent)) return 0;
  const cardRemainMs = autoFirstCardRemainMs(cards, nowMs);
  if (cardRemainMs === null) return 0;   
  const resetRemainMs = typeof resetsAt === "number" && Number.isFinite(resetsAt) ? resetsAt - nowMs : NaN;
  const inExpireGate = cardRemainMs < cfg.maxCardExpireMin * 60000;
  const nearUsed = (cfg.expireGateMode !== "and" || inExpireGate) && percent >= Math.max(0, cfg.minUsedPercent - 8);
  const nearEnd = resetRemainMs > 0 && resetRemainMs <= AUTO_END_MS + AUTO_POLL_LEAD_MS && inExpireGate;
  if (!nearUsed && !nearEnd && cardRemainMs >= AUTO_DEADLINE_MS + AUTO_POLL_LEAD_MS) return 0;
  return Math.max(AUTO_POLL_FLOOR_MS, Math.min(cfg.highWaterPollSec * 1000, TTL_MS));   
}





function classifyAutoUseFailure(err) {
  const code = err && err.code;
  if (code === "auth_failed") return "A";
  if (code === "rate_limited" || code === "network_error" || code === "parse_error" || code === "timeout") return "C";
  const msg = String((err && err.envelope && err.envelope.msg) || (err && err.message) || "");
  if (/登录|token|凭据|鉴权|未授权|forbidden/i.test(msg)) return "A";
  if (/不可用|已使用|过期|不存在|刷新/.test(msg)) return "B";
  return "C";
}





const MU_7D_MS = 7 * 86400 * 1000;
const MU_BUCKET_MS = 300000;   
const MU_ROW_KEYS = ["fiveHour", "daily", "weekly", "monthly", "plan"];
const MU_ROW_NOMINAL_MS = { fiveHour: 5 * 3600 * 1000, daily: 24 * 3600 * 1000, weekly: MU_7D_MS, monthly: 30 * 86400 * 1000, plan: null };
const MU_FALLBACK_ID = { fiveHour: "recent5h", daily: "recent24h", weekly: "recent7d", monthly: "recent30d", plan: "localSince" };
const MU_TAB_ORDER = { fiveHour: 100, recent5h: 100, daily: 150, recent24h: 150, today: 160,
  weekly: 200, recent7d: 200, monthly: 250, recent30d: 250, thisMonth: 260,
  plan: 295, subscription: 300, localSince: 305, keyLifetime: 310, all: 320 };


const MU_BIGMODEL_FAMILY = { bigmodel: true, zai: true, "bigmodel-team": true, "zai-team": true };



function muTimeMs(v) {
  if (typeof v === "number" && isFinite(v)) {
    if (v <= 0) return null;
    return v < 1e12 ? v * 1000 : v;
  }
  if (typeof v === "string" && v && !/^\d{4}-\d{2}-\d{2}$/.test(v.trim())) {
    const t = Date.parse(v);
    return isFinite(t) ? t : null;
  }
  return null;
}
 
function muLocalDayStartMs(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0).getTime();
}
function muLocalMonthStartMs(ms) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0, 0).getTime();
}
function muInstanceClosed(id, startMs, endMs) { return id + ":" + startMs + "-" + endMs; }
function muInstanceOpen(id, startMs) { return id + ":" + startMs; }
function muInstanceRolling(id, asOf) { return id + ":" + Math.floor(asOf / MU_BUCKET_MS); }
function muEvidence(method, authority, asOf) { return { method: method, authority: authority, observedAtMs: asOf }; }

 
function muUnavailableReason(input, adapterId, entry) {
  const given = input && typeof input.statsUnavailableReason === "string" ? input.statsUnavailableReason.trim() : "";
  if (given) return given.slice(0, 60);
  if (MU_BIGMODEL_FAMILY[adapterId] && /-team$/.test(adapterId)) return "team";   
  const status = entry && typeof entry.status === "string" ? entry.status : "";
  if (!entry || typeof entry !== "object") return "no_entry";
  if (status && status !== "ok" && status !== "idle") return status;   
  return null;
}
 
function muFallbackPeriod(rowKey, asOf) {
  const id = MU_FALLBACK_ID[rowKey];
  if (id === "localSince") {
    return { id: id, instanceId: muInstanceOpen(id, null), kind: "localRange", quotaWindowKey: rowKey, link: "approximate",
      startAtMs: null, endAtMs: asOf, exactness: "approximate", available: true,
      evidence: muEvidence("local fallback (boundary unconfirmed)", "plan row present, only expiry semantics", asOf) };
  }
  const span = MU_ROW_NOMINAL_MS[rowKey];
  return { id: id, instanceId: muInstanceRolling(id, asOf), kind: "localRange", quotaWindowKey: rowKey, link: "approximate",
    startAtMs: asOf - span, endAtMs: asOf, durationMs: span, exactness: "approximate", available: true,
    evidence: muEvidence("local fallback (boundary unconfirmed)", "window row present, start unprovable", asOf) };
}


function muWindowActive(w) {
  return (typeof w.percent === "number" && w.percent > 0) || (typeof w.used === "number" && w.used > 0);
}


function muFixedPeriod(rowKey, w, startMs, endMs, asOf, method, authority) {
  if (!muWindowActive(w)) return muFallbackPeriod(rowKey, asOf);   
  if (!(endMs > startMs)) return muFallbackPeriod(rowKey, asOf);   
   
  const nominal = MU_ROW_NOMINAL_MS[rowKey];
  if (nominal != null && endMs - startMs > 2 * nominal) return muFallbackPeriod(rowKey, asOf);
  if (startMs > asOf) return muFallbackPeriod(rowKey, asOf);       
  const expired = endMs <= asOf;
  const p = { id: rowKey, instanceId: muInstanceClosed(rowKey, startMs, endMs), kind: "fixedWindow",
    quotaWindowKey: rowKey, link: "confirmed", startAtMs: startMs, endAtMs: endMs,
    resetAtMs: endMs, durationMs: endMs - startMs, exactness: "confirmed", available: !expired,
    evidence: muEvidence(method, authority, asOf) };
  if (expired) p.reason = "awaiting_refresh";   
  const models = muModelsOf(w);
  if (models) p.models = models;
  return p;
}
function muModelsOf(w) {
  if (!Array.isArray(w.models)) return null;
  const list = w.models.filter((m) => typeof m === "string" && m);
  return list.length ? list : null;
}
 
function muRowPeriod(adapterId, rowKey, w, asOf) {
  const resetMs = muTimeMs(w.resetsAt);
  const family = MU_BIGMODEL_FAMILY[adapterId];
   
  if (family && rowKey === "fiveHour") return muFallbackPeriod(rowKey, asOf);
   
  if (family && rowKey === "weekly") {
    if (w.classified !== true || w.unit !== 6 || resetMs == null) return muFallbackPeriod(rowKey, asOf);
    if (!muWindowActive(w)) return muFallbackPeriod(rowKey, asOf);
    const startMs = resetMs - MU_7D_MS;
    if (startMs > asOf) return muFallbackPeriod(rowKey, asOf);   
    return muFixedPeriod(rowKey, w, startMs, resetMs, asOf, "resetAt-7d(docs.z.ai/devpack/overview)", "docs.z.ai/devpack/overview: resets every 7 days");
  }
  if (resetMs == null || resetMs <= 0 || resetMs <= asOf) {
     
    if (resetMs != null && resetMs <= asOf) {
      const pastStart = muPastStartOf(w, resetMs);
      if (pastStart != null) return muFixedPeriod(rowKey, w, pastStart, resetMs, asOf, muStartMethod(w), "response window fields");
    }
    return muFallbackPeriod(rowKey, asOf);
  }
  const start = muStartOf(w, resetMs, asOf);
  if (start == null) return muFallbackPeriod(rowKey, asOf);
  return muFixedPeriod(rowKey, w, start.ms, resetMs, asOf, start.method, "response window fields");
}
function muStartMethod(w) {
  return muTimeMs(w.startsAt) != null ? "startsAt(response)" : "resetAt-durationMs(response)";
}
function muPastStartOf(w, resetMs) {   
  const s = muStartOf(w, resetMs, Infinity);
  return s && s.ms <= resetMs ? s.ms : null;
}
 
function muStartOf(w, resetMs, asOf) {
  const wStart = muTimeMs(w.startsAt);
  if (wStart != null) return { ms: wStart, method: "startsAt(response)" };
  const dur = typeof w.durationMs === "number" && isFinite(w.durationMs) && w.durationMs > 0 ? w.durationMs : null;
  if (dur != null) {
    const calc = resetMs - dur;
    if (calc <= asOf) return { ms: calc, method: "resetAt-durationMs(response)" };
  }
  return null;
}


function muSubscriptionPeriod(entry, asOf) {
  const plan = entry.plan && typeof entry.plan === "object" && !Array.isArray(entry.plan) ? entry.plan : null;
  const s = plan && typeof plan.validStartMs === "number" && isFinite(plan.validStartMs) ? plan.validStartMs : null;
  const e = plan && typeof plan.renewBoundaryMs === "number" && isFinite(plan.renewBoundaryMs) ? plan.renewBoundaryMs : null;
  if (s != null && e != null && e > s && s <= asOf && asOf < e) {
    return { id: "subscription", instanceId: muInstanceClosed("subscription", s, e), kind: "subscription", link: "confirmed",
      startAtMs: s, endAtMs: e, timeZone: "Asia/Shanghai", exactness: "confirmed", available: true,
      evidence: muEvidence("subscription-plan", "server calendar Asia/Shanghai (currentRenewTime/nextRenewTime)", asOf) };
  }
   
  const ap = entry.accessPeriod && typeof entry.accessPeriod === "object" && !Array.isArray(entry.accessPeriod) ? entry.accessPeriod : null;
  const as0 = ap ? muTimeMs(ap.startsAt) : null, ae = ap ? muTimeMs(ap.endsAt) : null;
  if (as0 != null && ae != null && ae > as0 && as0 <= asOf && asOf < ae) {
    return { id: "subscription", instanceId: muInstanceClosed("subscription", as0, ae), kind: "subscription", link: "confirmed",
      startAtMs: as0, endAtMs: ae, exactness: "confirmed", available: true,
      evidence: muEvidence("subscription-plan", "console access window", asOf) };
  }
  return null;
}
 
function muLocalTab(id, startMs, endMs, asOf) {
  return { id: id, instanceId: startMs == null ? muInstanceRolling(id, asOf) : muInstanceClosed(id, startMs, endMs),
    kind: "localRange", startAtMs: startMs, endAtMs: endMs, exactness: "approximate", available: true,
    evidence: muEvidence("local calendar", "client local time; no official window row", asOf) };
}
 
function muDefaultOf(periods) {
  const linked = periods.filter((p) => p.link);
  if (!linked.length) {
    const pref = periods.find((p) => p.id === "thisMonth" && p.available);
    return pref ? pref.id : (periods.find((p) => p.available) || {}).id || null;
  }
  const spanOf = (p) => (p.startAtMs != null && p.endAtMs != null ? p.endAtMs - p.startAtMs : Infinity);
  const avail = periods.filter((p) => p.available);
  const confirmed = avail.filter((p) => p.link === "confirmed").sort((a, b) => spanOf(a) - spanOf(b));
  if (confirmed.length) return confirmed[0].id;
  avail.sort((a, b) => spanOf(a) - spanOf(b));
  return avail.length ? avail[0].id : null;
}



const MODEL_USAGE_CAPABILITIES = [
  { id: "bigmodel", runtimeKind: "plan", ids: ["recent5h", "weekly", "recent7d", "subscription"], confirmed: ["weekly", "subscription"],
    note: "5h 按消耗量滚动恢复（docs.z.ai）不 confirmed；weekly unit=6 文档 7 天；tools 永不出 Tab", fixture: "tests/quota-client.test.cjs:170 形状" },
  { id: "zai", runtimeKind: "plan", ids: ["recent5h", "weekly", "recent7d"], confirmed: ["weekly"],
    note: "同 bigmodel（不查订阅端点）", fixture: "tests/quota-client.test.cjs:627 形状" },
  { id: "bigmodel-team", runtimeKind: "plan", ids: [], confirmed: [], unavailable: "team",
    note: "渲染端既有静态提示分支（§2.2 E）", fixture: "tests/quota-team-plan.test.cjs:134 形状" },
  { id: "zai-team", runtimeKind: "plan", ids: [], confirmed: [], unavailable: "team",
    note: "同 bigmodel-team", fixture: "tests/quota-team-plan.test.cjs:178 形状" },
  { id: "zcode-start", runtimeKind: "plan", ids: ["localSince"], confirmed: [],
    note: "权益池只有到期时刻（expires:true）→ plan 行 approximate 回退，不叫本套餐", fixture: "tests/quota-zcode-start.test.cjs:89 形状" },
  { id: "minimax", runtimeKind: "plan", ids: ["recent5h", "recent7d"], confirmed: [],
    note: "窗长不在响应", fixture: "tests/quota-client.test.cjs:788 形状" },
  { id: "kimi", runtimeKind: "plan（PAYG 回落 balance）", ids: ["fiveHour", "weekly", "recent30d", "recent5h", "recent7d", "today", "thisMonth", "all"], confirmed: ["fiveHour", "weekly"],
    note: "limits 链 duration+timeUnit 协议确认窗长 → resetAt−durationMs confirmed；usages 占比窗/月窗与 PAYG 回退近似", fixture: "tests/quota-client.test.cjs:874 形状" },
  { id: "commandcode", runtimeKind: "plan", ids: ["recent5h", "recent7d", "recent30d", "monthly"], confirmed: ["monthly"],
    note: "月窗 currentPeriodStart 可解析时透传 startsAt 走 A.1（v1.2）；格式未验证的值不给键", fixture: "tests/quota-client.test.cjs:926 形状" },
  { id: "cline", runtimeKind: "plan", ids: ["recent5h", "recent7d", "recent30d"], confirmed: [],
    note: "只有 resetAt", fixture: "tests/quota-client.test.cjs:999 形状" },
  { id: "anthropic", runtimeKind: "plan", ids: ["recent5h", "recent7d"], confirmed: [],
    note: "seven_day 命名≠7d 硬窗", fixture: "tests/quota-client.test.cjs:1015 形状" },
  { id: "qianwen", runtimeKind: "plan", ids: ["recent24h", "recent7d", "recent30d", "recent5h"], confirmed: [],
    note: "窗长在键名，reset 单位未验证", fixture: "tests/quota-client.test.cjs:3112 形状" },
  { id: "deepseek", runtimeKind: "balance", ids: ["today", "thisMonth", "all"], confirmed: [],
    note: "余额无周期 → 纯本地 Tab", fixture: "tests/quota-client.test.cjs:671 形状" },
  { id: "openrouter", runtimeKind: "balance", ids: ["today", "thisMonth", "all"], confirmed: [],
    note: "total_usage 为累计非窗口", fixture: "tests/quota-client.test.cjs:1865 形状" },
  { id: "siliconflow", runtimeKind: "balance", ids: ["today", "thisMonth", "all"], confirmed: [],
    note: "余额无周期", fixture: "tests/quota-client.test.cjs:1865 形状" },
  { id: "mimo", runtimeKind: "plan", ids: ["recent30d"], confirmed: [],
    note: "月历 +08:00 仅终点；compensation 无 reset 不出 Tab", fixture: "tests/quota-client.test.cjs:1072 形状" },
  { id: "volcano", runtimeKind: "plan", ids: ["recent5h", "recent7d", "recent30d"], confirmed: [],
    note: "ResetTime 格式未验证", fixture: "tests/quota-client.test.cjs:1097 形状" },
  { id: "scnet", runtimeKind: "ledger", ids: ["today", "thisMonth", "all"], confirmed: [],
    note: "本地估算非官方账单 → 本地 Tab，不当官方周期", fixture: "tests/quota-client.test.cjs:1199 形状" },
  { id: "opencode", runtimeKind: "plan", ids: ["fiveHour", "weekly", "recent30d", "recent5h", "recent7d", "subscription"], confirmed: ["fiveHour", "weekly", "subscription"],
    note: "console meters startsAt 起止俱备 + accessPeriod 订阅周期（v1.2）；月无 startsAt 回退；public percent=0 占位不造窗", fixture: "tests/opencode-quota.test.cjs:178 形状" },
  { id: "r4", runtimeKind: "plan（钱包兜底 balance）", ids: ["localSince", "fiveHour", "daily", "weekly", "monthly"], confirmed: ["fiveHour", "daily", "weekly", "monthly"],
    note: "limit_windows duration_seconds 协议给出 → confirmed；plan expires:true → localSince；quotaSummary（keyLifetime）不产 Tab", fixture: "tests/quota-r4.test.cjs:83 形状" },
  { id: "ollama", runtimeKind: "plan（purchased 兜底 balance）", ids: ["recent5h", "recent7d", "recent30d", "localSince", "today", "thisMonth", "all"], confirmed: [],
    note: "session→fiveHour 映射自认近似", fixture: "tests/quota-ollama.test.cjs:58 形状" },
  { id: "stepfun", runtimeKind: "plan", ids: ["recent30d"], confirmed: [],
    note: "validEnd（到期）与 resets_at_ms（重置）互斥，缺失不拿到期冒充", fixture: "tests/quota-stepfun.test.cjs:76 形状" },
  { id: "custom", runtimeKind: "balance（运行时按 mode: plan/balance）", ids: ["recent5h", "recent24h", "recent7d", "recent30d", "today", "thisMonth", "all"], confirmed: [],
    note: "sub2api 五 mode 按响应形态；*_reset_at 缺省 null 不推断", fixture: "tests/quota-client.test.cjs:1355 形状" },
];
function modelUsageCapabilities() { return MODEL_USAGE_CAPABILITIES.map((c) => Object.assign({}, c)); }



function buildModelUsagePeriods(input) {
  const asOf = typeof (input && input.now) === "number" && isFinite(input.now) ? input.now : Date.now();
  const adapterId = String((input && input.adapterId) || "").split(":")[0];
  const entry = input && typeof input.entry === "object" ? input.entry : null;
  const generation = input && typeof input.generation === "string" && input.generation ? input.generation : "g0";
  const mu = { v: 1, asOfMs: asOf, generation: generation, statsAvailable: false, statsUnavailableReason: null,
    defaultId: null, periods: [] };
  const reason = muUnavailableReason(input, adapterId, entry);
  if (reason) { mu.statsUnavailableReason = reason; return mu; }
  mu.statsAvailable = true;
  try {
    const periods = muPeriodsOf(adapterId, entry, asOf);
    periods.sort((a, b) => (MU_TAB_ORDER[a.id] || 400) - (MU_TAB_ORDER[b.id] || 400));   
    mu.periods = periods;
    mu.defaultId = muDefaultOf(periods);
  } catch (e) { mu.periods = []; mu.defaultId = null; }   
  return mu;
}
function muPeriodsOf(adapterId, entry, asOf) {
  const periods = [];
  const windows = entry.windows && typeof entry.windows === "object" && !Array.isArray(entry.windows) ? entry.windows : null;
  const rows = [];
  if (windows) for (const key of MU_ROW_KEYS) {
    const w = windows[key];
    if (w && typeof w === "object" && !Array.isArray(w)) rows.push([key, w]);
  }
  

  if (rows.length && adapterId !== "scnet") {
    for (const [key, w] of rows) periods.push(muRowPeriod(adapterId, key, w, asOf));
    const sub = muSubscriptionPeriod(entry, asOf);
    if (sub) periods.push(sub);
  } else {
    const dayStart = muLocalDayStartMs(asOf), monthStart = muLocalMonthStartMs(asOf);
    const day = new Date(asOf);
    const nextDayStart = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1, 0, 0, 0, 0).getTime();
    const nextMonthStart = new Date(day.getFullYear(), day.getMonth() + 1, 1, 0, 0, 0, 0).getTime();
    periods.push(muLocalTab("today", dayStart, nextDayStart, asOf));
    periods.push(muLocalTab("thisMonth", monthStart, nextMonthStart, asOf));
    periods.push(muLocalTab("all", null, asOf, asOf));
  }
  return periods;
}














const QD_MCP_USAGE_URL = "https://zcode.z.ai/api/v1/mcp/usage";
const QD_MCP_TTL_MS = 5 * 60 * 1000;
const QD_HIST_TTL_MS = 10 * 60 * 1000;
const QD_SNAPSHOT_VV = 1;   
const QD_PARSE_RETRY_MS = 30 * 60 * 1000;
const QD_SNAPSHOT_FILE = "quota-mcp-snapshots.json";
const QD_SNAPSHOT_MAX = 2000;
const QD_SNAPSHOT_OBS_MAX = 48;   
const QD_EXPORT_MAX_ROWS = 5000;
const QD_PLAN_IDS = ["bigmodel", "zai", "bigmodel-team", "zai-team"];
const QD_PLAN_ORIGIN = { bigmodel: "https://bigmodel.cn", zai: "https://api.z.ai" };
const QD_RANGES = { today: { days: 1, granularity: "hour" }, "7d": { days: 7, granularity: "day" }, "30d": { days: 30, granularity: "day" } };
 
const QD_TOOL_LABELS = { "search-prime": ["联网搜索", "Web search"], "web-reader": ["网页读取", "Web reader"], zread: ["开源仓库", "Repo reader"] };
function qdNum(v) { return typeof v === "number" && Number.isFinite(v) ? v : null; }
function qdIsPlanState(st) { return !!(st && st.ctx && QD_PLAN_IDS.indexOf(String(st && st.id).split(":")[0]) >= 0); }
function qdFamilyOf(st) {
  const id = String((st && st.id) || "").split(":")[0];
  if (id === "bigmodel" || id === "bigmodel-team") return "bigmodel";
  if (id === "zai" || id === "zai-team") return "zai";
  return "";
}
function qdIsTeam(st) { return /-team$/.test(String((st && st.id) || "").split(":")[0]) || !!(st && st.ctx && st.ctx.team); }
function qdPad2(n) { return (n < 10 ? "0" : "") + n; }
function qdDayKey(d) { return d.getFullYear() + "-" + qdPad2(d.getMonth() + 1) + "-" + qdPad2(d.getDate()); }





function qdToolSummary(limit) {
  if (!limit || typeof limit !== "object") return null;
  const used = qdNum(limit.currentValue), rawTotal = qdNum(limit.usage), rawRemaining = qdNum(limit.remaining);
  let total = null, remaining = rawRemaining;
  if (rawTotal != null && rawTotal >= 0) {
    const consistent = used != null &&
      ((rawRemaining != null && used + rawRemaining === rawTotal) || (rawRemaining == null && used === 0));
    if (consistent) total = rawTotal;
  }
  if (total != null && remaining == null && used != null) remaining = total - used;
  let usedPct = qdNum(limit.percentage);
  if (usedPct != null && (usedPct < 0 || usedPct > 100) && !(used != null && total > 0 && used > total)) usedPct = null;
  if (usedPct == null && used != null && total != null && total > 0) usedPct = (used / total) * 100;
  const over = !!(used != null && total != null && total > 0 && used > total);
  const ra = resetOf(limit.nextResetTime);
  return { used, limit: total, remaining, usedPct, resetAtMs: typeof ra === "number" ? ra : null,
    details: Array.isArray(limit.details) ? limit.details : usageDetailsOf(limit),   
    over, unit: "calls", period: "month" };
}


function qdSelectToolLimit(limits) {
  const all = (Array.isArray(limits) ? limits : []).filter((l) => l && typeof l === "object" && String(l.type || "").toUpperCase() === "TIME_LIMIT");
  const hits = all.filter((l) => l.unit === 5 && l.number === 1);
  if (!hits.length) return { limit: null, ambiguous: false, others: all.length };
  return { limit: hits[0], ambiguous: hits.length > 1, others: all.length - hits.length };
}

 
function normalizeMcpUsageBody(body) {
  if (!body || typeof body !== "object") throw qErr("parse_error", "non-object body");
  const code = body.code;
  if (code !== undefined && code !== 0 && code !== 200) {
    if (code === 401 || code === 403) throw qErr("auth_failed", "business " + code);
    throw qErr("network_error", "business " + qdNum(code));
  }
  if (body.success === false) throw qErr("network_error", "business error");
  const d = body.data;
  if (!d || typeof d !== "object" || !d.total_usage) throw qErr("parse_error", "missing total_usage");
  const t = d.total_usage;
  const used = qdNum(t.used), limit = qdNum(t.limit), remaining = qdNum(t.remaining);
  if (used == null || limit == null || remaining == null) throw qErr("parse_error", "invalid total_usage");
  const serverTime = qdNum(d.server_time);
  const refresh = qdNum(d.next_refresh_at);
  return {
    used, limit, remaining,
     
    usedPct: limit > 0 ? Math.max(0, Math.min(100, 100 - (Math.min(Math.max(0, remaining), limit) / limit) * 100)) : null,
    resetAtMs: refresh != null && refresh > 0 ? (refresh < 1e12 ? refresh * 1000 : refresh) : null,
    serverTimeMs: serverTime != null && serverTime > 0 ? (serverTime < 1e12 ? serverTime * 1000 : serverTime) : null,
    level: typeof d.level === "string" && d.level.trim() ? d.level.trim().slice(0, 32) : null,
    noQuota: limit <= 0,
    inconsistent: !(Math.abs(used + remaining - limit) < 0.000001),
    unit: "calls", period: "day",
  };
}



function normalizeCreditUsageDetail(body) {
  if (!body || typeof body !== "object") throw qErr("parse_error", "non-object body");
  if (body.success === false) {
    if (isNoPlanMessage(String(body.msg || ""))) return { noPlan: true };
    throw qErr("network_error", "business error: " + String(body.msg || "").slice(0, 80));
  }
  const code = body.code;
  if (code !== undefined && code !== 0 && code !== 200) {
    if (code === 401 || code === 403) throw qErr("auth_failed", "business " + code);
    throw qErr("network_error", "business " + qdNum(code));
  }
  const d = body.data;
  const mu = d && typeof d === "object" ? d.mcpUsage : null;
  if (!mu || typeof mu !== "object" || !Array.isArray(mu.xTime)) throw qErr("parse_error", "missing mcpUsage");
  const rows = [];
  for (const r of (Array.isArray(mu.mcpDataList) ? mu.mcpDataList : [])) {
    if (!r || typeof r !== "object") continue;
    const toolCode = typeof r.toolCode === "string" && r.toolCode ? r.toolCode.slice(0, 64) : "";
    const toolName = typeof r.toolName === "string" ? r.toolName.slice(0, 64) : "";
    if (!toolCode && !toolName) continue;
    rows.push({
      toolCode, toolName,
      usageCount: Array.isArray(r.usageCount) ? r.usageCount.map(qdNum) : null,
      totalUsageCount: qdNum(r.totalUsageCount),
    });
  }
  return { xTime: mu.xTime.map((x) => (typeof x === "string" ? x.slice(0, 32) : "")).slice(0, 400), rows };
}
 
function qdAxisMs(labels, win) {
  return labels.map((label) => {
    if (!win || !label) return null;
    if (win.granularity === "hour") {
      const m = /^(\d{2}):(\d{2}):(\d{2})$/.exec(label);
      if (!m) return null;
      const p = win.endKey.split("-").map(Number);
      return new Date(p[0], p[1] - 1, p[2], +m[1], +m[2], +m[3], 0).getTime();
    }
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(label);
    return m ? new Date(+m[1], +m[2] - 1, +m[3], 0, 0, 0, 0).getTime() : null;
  });
}



function qdJwtClaims(token) {
  const part = String(token || "").split(".")[1];
  if (!part || part.length > 8192) return null;
  try {
    const b = Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    const o = JSON.parse(b);
    return o && typeof o === "object" ? o : null;
  } catch (e) { return null; }
}
function qdAccountKeyOf(fam, cred) {
  const claims = qdJwtClaims(cred && cred.token);
  let id = "";
  for (const k of ["zcode_user_id", "zcodeUserId", "user_id", "userId", "customer_id", "customerId", "sub", "uid", "id"]) {
    const v = claims ? claims[k] : undefined;
    if ((typeof v === "string" && v) || typeof v === "number") { id = String(v); break; }
  }
  if (!fam || !id) return "";
  const team = cred && cred.team ? "|" + cred.team.org + "|" + cred.team.project : "";
  return "acct:" + sha16(fam + team + "|" + id);
}

 
function createQuotaDetailController(deps) {
  const j = deps.j, states = deps.states, now = deps.now;
  const mcp = { status: "idle", reason: "", value: null, fetchedAt: 0, nextAt: 0, backoffIdx: 0, inFlight: null,
    fingerprint: "", scopeStamp: "", observed: 0 };
  const hist = new Map();
  const inflight = new Set();   
  let scopeStamp = "", epoch = 1, accountKey = "";
  let snap = { path: "", loaded: false, data: { v: 1, days: {} } };

  function prefs() {
    try { return deps.prefs() || {}; } catch (e) { return {}; }
  }
  function quotaOn() { try { return !!deps.quotaOn(); } catch (e) { return false; } }
   
  function planState() {
    const prim = (() => { try { return deps.primaryId(); } catch (e) { return ""; } })();
    const ps = prim ? states.get(prim) : null;
    if (qdIsPlanState(ps)) return ps;
    let first = null;
    for (const id of QD_PLAN_IDS) {
      for (const st of states.values()) {
        if (String(st.id).split(":")[0] !== id || !qdIsPlanState(st)) continue;
        if (!first) first = st;
        if (st.status === "ok" && st.cred) return st;
      }
    }
    return first && first.cred ? first : null;
  }
  

  function credStamp() {
    try { const st = fs.statSync(j.credsPath); if (st) return st.mtimeMs + ":" + st.size; } catch (e) { }
    try { return "c:" + sha16(JSON.stringify(j.readFile(j.credsPath) || null)); } catch (e) { return ""; }
  }
  function resetAccountState() {
     
    mcp.value = null; mcp.fetchedAt = 0; mcp.nextAt = 0; mcp.backoffIdx = 0; mcp.inFlight = null;
    mcp.status = "idle"; mcp.reason = ""; mcp.fingerprint = ""; mcp.scopeStamp = "";
  }
  function reScope() {
    const st = planState();
    if (!st) {
      if (scopeStamp) { scopeStamp = ""; epoch += 1; accountKey = ""; hist.clear(); resetAccountState(); }
      return epoch;
    }
    const cs = credStamp();
    const stamp = st.id + "|" + (cs || ((st.cred && st.cred.fingerprint) || ""));
    if (stamp !== scopeStamp) {
      scopeStamp = stamp;
      epoch += 1;
      let cred = st.cred || null;
      if (cs && st.ctx) {
        try {
          const a = ADAPTER_BY_ID.get(String(st.id).split(":")[0]);
          const c = a && typeof a.resolveCred === "function" ? a.resolveCred(j, st.ctx) : null;
          if (c && c.token) cred = c;
        } catch (e) { }
      }
      accountKey = qdAccountKeyOf(qdFamilyOf(st), cred);
      hist.clear();
      resetAccountState();
    }
    return epoch;
  }
   
  function ttlScale() { const m = qdNum(prefs().cacheMinutes); return m === 5 ? 0.5 : m === 30 ? 3 : 1; }
  function mcpTtl() { return QD_MCP_TTL_MS * ttlScale(); }
  function histTtl() { return QD_HIST_TTL_MS * ttlScale(); }
  function staleAt(fetchedAt) { return !!(fetchedAt && now() - fetchedAt > Math.max(mcpTtl(), histTtl())); }

   
  function mcpView() {
    const v = mcp.value;
    const stale = !!(v && mcp.fetchedAt && now() - mcp.fetchedAt > mcpTtl());
    const status = mcp.status === "ready"
      ? (v.noQuota ? "no_quota" : (stale ? "stale" : "ready"))
      : (mcp.status === "error" && v ? "stale" : mcp.status);
    return { status, reason: mcp.reason || null, fetchedAt: mcp.fetchedAt || null, stale,
      summary: v ? Object.assign({}, v, { stale }) : null, pending: !!mcp.inFlight };
  }
  function mcpCredOf(st) {
    if (!st || !st.cred) return { ok: false, reason: "not_configured" };
    const fam = qdFamilyOf(st), team = qdIsTeam(st);
    let raw;
    try { raw = j.readFile(j.credsPath); } catch (e) { raw = null; }
    const enc = raw && typeof raw === "object" ? raw.zcodejwttoken : null;
    const jwt = typeof enc === "string" && enc ? decryptValue(enc, deriveCipherKey(j.env)) : "";
    if (!jwt) return { ok: false, reason: "decrypt" };
    const jwtExp = jwtExpMs(jwt);
    if (jwtExp && jwtExp - now() < EXP_SOON_MS) return { ok: false, reason: "jwt_expiring" };
    if (!team && st.cred.source !== "host") return { ok: false, reason: "unsupported_auth" };   
    const planToken = String(st.cred.token || "").trim();
    if (!planToken) return { ok: false, reason: "not_configured" };
    const headers = { authorization: "Bearer " + jwt, "X-Bigmodel-Authorization": "Bearer " + planToken };
    if (team) {
      headers["Bigmodel-Target-Type"] = "TEAM";
      headers["Bigmodel-Organization"] = st.cred.team.org;
      headers["Bigmodel-Project"] = st.cred.team.project;
    } else {
      headers["Bigmodel-Target-Type"] = "PERSONAL";
    }
    return { ok: true, headers, fam, team, fingerprint: st.cred.fingerprint };
  }
  function settleMcpError(e, fp) {
    const code = (e && e.code) || "network_error";
    const t = now();
    mcp.fingerprint = fp;
    mcp.reason = code;
    if (code === "auth_failed" || code === "parse_error") {
       
      mcp.status = code === "auth_failed" ? "auth_failed" : "error";
      mcp.value = null; mcp.fetchedAt = 0; mcp.backoffIdx = 0;
      mcp.nextAt = code === "auth_failed" ? Infinity : t + QD_PARSE_RETRY_MS;
      if (code === "parse_error") mcp.reason = "parse_error";
      return;
    }
    mcp.status = "error";
    mcp.nextAt = code === "rate_limited" ? t + (qdNum(e.retryAfterMs) || 60 * 1000) : t + BACKOFF_MS[Math.min(mcp.backoffIdx++, BACKOFF_MS.length - 1)];
  }
   
  async function refreshMcpUsage(mode, force) {
    reScope();
    if (!quotaOn()) return Object.assign(mcpView(), { status: "disabled", reason: "quota_disabled" });
    const st = planState();
    if (!st) return Object.assign(mcpView(), { status: "unavailable", reason: "not_configured" });
    const t = now();
    if (mcp.inFlight) { await mcp.inFlight; return mcpView(); }
    if (mcp.status === "auth_failed" && mcp.fingerprint === (st.cred && st.cred.fingerprint)) return mcpView();
     
    if (t < mcp.nextAt) return mcpView();
    if (mode === "demand" && !force && mcp.value && mcp.fetchedAt && t - mcp.fetchedAt < mcpTtl() && mcp.scopeStamp === scopeStamp) return mcpView();
    const cred = mcpCredOf(st);
    if (!cred.ok) {
      mcp.status = "unavailable"; mcp.reason = cred.reason; mcp.value = null; mcp.fetchedAt = 0;
      mcp.nextAt = t + QD_MCP_TTL_MS; mcp.fingerprint = "";
      return mcpView();
    }
    const ep = epoch;
    const ctl = new AbortController();
    inflight.add(ctl);
    const kill = setTimeout(() => { try { ctl.abort(); } catch (e) { } }, deps.fetchTimeoutMs || FETCH_TIMEOUT_MS);
    if (kill && typeof kill.unref === "function") kill.unref();
    if (ctl.signal && typeof ctl.signal.addEventListener === "function") ctl.signal.addEventListener("abort", () => clearTimeout(kill), { once: true });
    const fp = st.cred.fingerprint;
    const me = (async () => {
      try {
        const body = await j.http.getJson(QD_MCP_USAGE_URL, cred.headers, ctl);
        const value = normalizeMcpUsageBody(body);
        if (ep !== epoch) return;
        mcp.value = value; mcp.status = "ready"; mcp.reason = ""; mcp.fetchedAt = now();
        mcp.nextAt = 0; mcp.backoffIdx = 0; mcp.fingerprint = fp; mcp.scopeStamp = scopeStamp;
        mcp.observed += 1;
        if (prefs().snapshot) recordSnapshot(value, mcp.fetchedAt);
      } catch (e) {
        if (ep !== epoch) return;
        settleMcpError(e, fp);
      } finally { clearTimeout(kill); inflight.delete(ctl); if (mcp.inFlight === me) mcp.inFlight = null; }
    })();
    mcp.inFlight = me;
    await me;
    return mcpView();
  }

   
  function rangeWindow(rangeKey, t) {
    const spec = QD_RANGES[rangeKey];
    if (!spec) return null;
    const end = new Date(t), start = new Date(t);
    start.setDate(start.getDate() - (spec.days - 1));
    const sp = [start.getFullYear(), start.getMonth(), start.getDate()];
    return { startKey: qdDayKey(start), endKey: qdDayKey(end), granularity: spec.granularity,
      fromMs: new Date(sp[0], sp[1], sp[2], 0, 0, 0, 0).getTime(),
      toMsExclusive: new Date(sp[0], sp[1], sp[2] + spec.days, 0, 0, 0, 0).getTime(), rangeKey };
  }
  

  function qdCustomWindow(fromMs, toMs) {
    const f = qdNum(fromMs), e = qdNum(toMs);
    if (!(f > 0) || !(e > f)) return null;
    const fd = new Date(f), ed = new Date(e - 1);
    if (isNaN(fd.getTime()) || isNaN(ed.getTime())) return null;
    const y = ed.getFullYear(), m = ed.getMonth(), d = ed.getDate();
    const fy = fd.getFullYear(), fm = fd.getMonth(), fday = fd.getDate();
    const days = Math.round((Date.UTC(y, m, d) - Date.UTC(fy, fm, fday)) / 86400000) + 1;   
    const start = days > 30 ? new Date(y, m, d + 1 - 30) : new Date(fy, fm, fday);
    return { startKey: qdDayKey(start), endKey: qdDayKey(ed), granularity: days === 1 ? "hour" : "day",
      fromMs: start.getTime(), toMsExclusive: new Date(y, m, d + 1).getTime(), rangeKey: "custom", clamped: days > 30 };
  }
  function histView(h, win) {
    const v = h.value;
    const stale = !!(v && h.fetchedAt && now() - h.fetchedAt > histTtl());
    return { status: h.status === "ok" ? (stale ? "stale" : (v && v.series.length ? "ready" : "empty")) : (h.status === "error" && v ? "stale" : h.status),
      reason: h.reason || null, fetchedAtMs: h.fetchedAt || null, stale,
      coverage: v ? { fromMs: win.fromMs, toMsExclusive: win.toMsExclusive, granularity: win.granularity, coverage: "complete", source: "server" } : null,
      granularity: win.granularity, xTime: v ? v.xTime : [], xStartMs: v ? v.xStartMs : [],
      series: v ? v.series : [], pending: !!h.inFlight };
  }
  async function fetchHistory(rangeKey, force, customWin) {
    reScope();
    if (!quotaOn()) return { status: "disabled", reason: "quota_disabled", series: [], xTime: [], xStartMs: [] };
    const st = planState();
    const win = rangeKey === "custom" ? customWin : rangeWindow(rangeKey, now());   
    if (!st || !st.cred) return { status: "unavailable", reason: "not_configured", series: [], xTime: [], xStartMs: [] };   
    if (!win) return { status: "unavailable", reason: "bad_range", series: [], xTime: [], xStartMs: [] };
    const key = scopeStamp + "|" + (rangeKey === "custom" ? "custom:" + win.startKey + ":" + win.endKey : rangeKey + "|" + win.endKey);
    let h = hist.get(key);
    if (!h) {
      h = { value: null, status: "idle", reason: "", fetchedAt: 0, nextAt: 0, backoffIdx: 0, inFlight: null, fingerprint: "" };
      hist.set(key, h);
      while (hist.size > 8) hist.delete(hist.keys().next().value);
    }
    const t = now();
    if (h.inFlight) { await h.inFlight; return histView(h, win); }
    if (h.status === "auth_failed" && h.fingerprint === st.cred.fingerprint) return histView(h, win);
    if (t < h.nextAt) return histView(h, win);
    if (!force && h.value && h.fetchedAt && t - h.fetchedAt < histTtl()) return histView(h, win);
    const fam = qdFamilyOf(st), team = qdIsTeam(st);
    const ep = epoch, fp = st.cred.fingerprint;
    const ctl = new AbortController();
    inflight.add(ctl);
    const kill = setTimeout(() => { try { ctl.abort(); } catch (e) { } }, deps.fetchTimeoutMs || FETCH_TIMEOUT_MS);
    if (kill && typeof kill.unref === "function") kill.unref();
    if (ctl.signal && typeof ctl.signal.addEventListener === "function") ctl.signal.addEventListener("abort", () => clearTimeout(kill), { once: true });
    const me = (async () => {
      try {
         
        const envUrl = fam === "bigmodel" ? String(j.env.ZCODE_BIGMODEL_USAGE_QUOTA_URL || "") : "";
        const base = /\/usage\/quota\/limit$/.test(envUrl) ? envUrl : QD_PLAN_ORIGIN[fam] + QUOTA_PATH;
        const url = base.replace(/\/usage\/quota\/limit$/, "/credit-usage/usage-detail") +
          "?type=" + (team ? "3" : "1") + "&startTime=" + encodeURIComponent(win.startKey + " 00:00:00") +
          "&endTime=" + encodeURIComponent(win.endKey + " 23:59:59") + "&usageType=MCP";
        let headers;
        if (team) {
          const pat = await ensureTeamPat(j, fam, st.cred.team, st.cred.token, ctl);
          if (ep !== epoch) return;
          headers = { authorization: pat, "Bigmodel-Organization": st.cred.team.org, "Bigmodel-Project": st.cred.team.project, "set-language": "zh" };
        } else {
          headers = { authorization: (fam === "zai" ? "Bearer " : "") + st.cred.token, "set-language": "zh" };
        }
        const body = await j.http.getJson(url, headers, ctl);
        const norm = normalizeCreditUsageDetail(body);
        if (ep !== epoch) return;
        if (norm.noPlan) { h.status = "no_plan"; h.reason = "no_plan"; h.value = null; h.nextAt = Infinity; return; }
        const n = norm.xTime.length;
        const map = new Map();
        for (const row of norm.rows) {
          const id = row.toolCode || row.toolName || "unknown";
          if (map.has(id)) throw qErr("parse_error", "duplicate toolCode");
          let s = map.get(id);
          if (!s) { s = { id, zh: (QD_TOOL_LABELS[id] || [row.toolName || id, row.toolName || id])[0], en: (QD_TOOL_LABELS[id] || [row.toolName || id, row.toolName || id])[1], unit: "calls", values: [], totalUsageCount: row.totalUsageCount }; map.set(id, s); }
          const src = row.usageCount || [];
          for (let i = 0; i < n; i++) s.values.push(i < src.length ? src[i] : null);
          if (!s.values.length && n) s.values = new Array(n).fill(null);
        }
        h.value = { xTime: norm.xTime, xStartMs: qdAxisMs(norm.xTime, win), series: Array.from(map.values()), unverified: team };
        h.status = "ok"; h.reason = ""; h.fetchedAt = now(); h.backoffIdx = 0; h.fingerprint = fp;
        h.nextAt = 0;
      } catch (e) {
        if (ep !== epoch) return;
        const code = (e && e.code) || "network_error";
        h.fingerprint = fp; h.reason = code;
        if (code === "auth_failed" || code === "no_plan") { h.status = code; h.value = null; h.nextAt = Infinity; h.backoffIdx = 0; return; }
        if (code === "parse_error") { h.status = "error"; h.value = null; h.nextAt = now() + QD_PARSE_RETRY_MS; return; }
        h.status = "error";
        h.nextAt = now() + (code === "rate_limited" ? (qdNum(e.retryAfterMs) || 60 * 1000) : BACKOFF_MS[Math.min(h.backoffIdx++, BACKOFF_MS.length - 1)]);
      } finally { clearTimeout(kill); inflight.delete(ctl); if (h.inFlight === me) h.inFlight = null; }
    })();
    h.inFlight = me;
    await me;
    return histView(h, win);
  }

   
  function snapshotPath() { try { return deps.runtimeDir ? path.join(String(deps.runtimeDir()), QD_SNAPSHOT_FILE) : ""; } catch (e) { return ""; } }
  function loadSnapshots() {
    const p = snapshotPath();
    if (!p) return null;
    if (!snap.loaded || snap.path !== p) {
      let data = { v: 1, days: {} };
      try {
        const raw = JSON.parse(fs.readFileSync(p, "utf8"));
        if (raw && raw.v === 1 && raw.days && typeof raw.days === "object" && !Array.isArray(raw.days)) data = { v: 1, days: raw.days };
      } catch (e) { }
      snap = { path: p, loaded: true, data };
      pruneSnapshots(prefs().retentionDays);
    }
    return snap.data;
  }
  function pruneSnapshots(retentionDays) {
    const days = Math.min(365, Math.max(7, qdNum(retentionDays) || 90));
    const cutoff = now() - days * 24 * 3600 * 1000;
    const keys = Object.keys(snap.data.days);
    for (const k of keys) {
      const row = snap.data.days[k];
      if (!row || typeof row !== "object" || !(qdNum(row.fetchedAtMs) > cutoff)) delete snap.data.days[k];
    }
    const keep = Object.keys(snap.data.days).sort((a, b) => (snap.data.days[a].fetchedAtMs || 0) - (snap.data.days[b].fetchedAtMs || 0));
    while (keep.length > QD_SNAPSHOT_MAX) delete snap.data.days[keep.shift()];
    return keys.length !== Object.keys(snap.data.days).length;
  }
  function saveSnapshots() {
    if (!snap.path) return false;
    let tmp = "";
    try {
      pruneSnapshots(prefs().retentionDays);
      tmp = snap.path + ".tmp." + process.pid + "." + now();
      fs.writeFileSync(tmp, JSON.stringify(snap.data), { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, snap.path);
      return true;
    } catch (e) {
      

      if (tmp) { try { fs.unlinkSync(tmp); } catch (e2) { } }
      return false;
    }
  }
  

  function recordSnapshot(value, fetchedAt) {
    if (!accountKey || !value || value.noQuota) return false;
    loadSnapshots();
    if (!snap.path) return false;
    const periodKey = value.resetAtMs ? String(value.resetAtMs) : "day:" + qdDayKey(new Date(fetchedAt));
    const key = accountKey + "|" + periodKey;
    const prev = snap.data.days[key];
    const row = { used: value.used, limit: value.limit, remaining: value.remaining, resetAtMs: value.resetAtMs || null,
      serverTimeMs: value.serverTimeMs || null, fetchedAtMs: fetchedAt, level: value.level,
      samples: prev ? Math.min(9999, (qdNum(prev.samples) || 0) + 1) : 1, anomaly: false, vv: QD_SNAPSHOT_VV,
      obs: Array.isArray(prev && prev.obs) ? prev.obs.filter((p) => Array.isArray(p) && qdNum(p[0]) != null && qdNum(p[1]) != null).slice(-QD_SNAPSHOT_OBS_MAX) : [] };
    if (qdNum(value.used) != null) {
      row.obs.push([fetchedAt, value.used]);
      if (row.obs.length > QD_SNAPSHOT_OBS_MAX) row.obs.splice(1, 1);
    }
    if (prev && qdNum(prev.used) != null && (value.used < prev.used || value.limit !== prev.limit)) row.anomaly = true;
    snap.data.days[key] = row;
    return saveSnapshots();
  }
  

  function qdPeriodDayKey(pk, row, fetchedAt) {
    if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(pk)) return pk;
    const resetAt = qdNum(row.resetAtMs);
    if (resetAt > 0) return qdDayKey(new Date(resetAt - 1));
    const m = /^day:(\d{4}-\d{1,2}-\d{1,2})$/.exec(pk);
    return m ? m[1] : qdDayKey(new Date(fetchedAt || now()));
  }
  function snapshotsList(fromMs, toMs) {
    const data = loadSnapshots();
    if (!data) return [];
    const days = [];
    for (const key of Object.keys(data.days)) {
      const r = data.days[key];
      if (!r || typeof r !== "object" || key.indexOf(accountKey + "|") !== 0) continue;   
      if (r.vv !== QD_SNAPSHOT_VV) continue;                                              
      const f = qdNum(r.fetchedAtMs) || 0;
      if ((fromMs && f < fromMs) || (toMs && f >= toMs)) continue;
      days.push({ periodKey: qdPeriodDayKey(key.slice(accountKey.length + 1), r, f), used: qdNum(r.used), limit: qdNum(r.limit), remaining: qdNum(r.remaining),
        resetAtMs: qdNum(r.resetAtMs), serverTimeMs: qdNum(r.serverTimeMs), fetchedAtMs: f, level: typeof r.level === "string" ? r.level : null,
        samples: qdNum(r.samples) || 1, anomaly: !!r.anomaly, vv: QD_SNAPSHOT_VV,
        obs: (Array.isArray(r.obs) ? r.obs : []).filter((p) => Array.isArray(p) && qdNum(p[0]) != null && qdNum(p[1]) != null).map((p) => ({ t: p[0], used: p[1] })) });
    }
    days.sort((a, b) => a.fetchedAtMs - b.fetchedAtMs);
    return days;
  }

   
  function toolDetailView() {
    if (!quotaOn()) return { status: "disabled", reason: "quota_disabled", summary: null };
    reScope();
    const st = planState();
    if (!st) return { status: "unavailable", reason: "not_configured", summary: null };
    const base = { fetchedAt: st.fetchedAt || null, level: st.value && typeof st.value.level === "string" ? st.value.level : null,
      plan: st.value && st.value.plan ? { productName: st.value.plan.productName || null, version: st.value.plan.version || null } : null,
      unverified: qdIsTeam(st) };
    if (st.status !== "ok" || !st.value) return Object.assign(base, { status: st.status === "no_plan" || st.status === "auth_failed" ? st.status : (st.status === "not_configured" ? "not_configured" : (st.value ? "stale" : "unavailable")), reason: st.reason || null, summary: null });
    const sel = qdSelectToolLimit(st.value.toolLimits);
    const summary = qdToolSummary(sel.limit);
    return Object.assign(base, { status: summary ? (staleAt(st.fetchedAt) ? "stale" : "ready") : "unavailable",
      reason: summary ? null : "no_tool_limit", ambiguous: sel.ambiguous, others: sel.others, summary });
  }

  async function detailRequest(req, io) {
    try { deps.tick(); } catch (e) { }   
    const action = String((req && req.action) || "").slice("quota-detail-".length);
    const ep = reScope();
    const p = prefs();
    const caps = { v: 1, tool: p.tool !== false, mcp: p.mcp !== false, local: p.local !== false, compare: p.compare !== false,
      snapshot: p.snapshot === true, retentionDays: qdNum(p.retentionDays) || 90, cacheMinutes: qdNum(p.cacheMinutes) || 10, quotaEnabled: quotaOn(),
      locate: false, locateReason: "no_verified_navigation" };
    try {
      if (action === "caps") return { ok: true, v: 1, epoch: ep, caps, prefs: Object.assign({}, p) };
      if (action === "summary") {
        const kind = req.kind === "mcp" ? "mcp" : req.kind === "tool" ? "tool" : null;
        if (!kind) return { ok: false, status: "bad_request", reason: "bad_kind", epoch: ep };
        if (kind === "tool") {
          if (p.tool === false) return { ok: true, epoch: ep, kind, status: "disabled", reason: "entry_disabled", summary: null };
          const v = toolDetailView(); return { ok: true, epoch: ep, kind, status: v.status, reason: v.reason || null, summary: v.summary, meta: { fetchedAt: v.fetchedAt, level: v.level, plan: v.plan, unverified: v.unverified, ambiguous: !!v.ambiguous } }; }
        if (p.mcp === false) return { ok: true, epoch: ep, kind, status: "disabled", reason: "entry_disabled", summary: null };
        const v = await refreshMcpUsage("demand", req.force === true);
        return { ok: true, epoch: ep, kind, status: v.status, reason: v.reason, summary: v.summary, fetchedAt: v.fetchedAt, stale: v.stale };
      }
      if (action === "mcp-usage") {
        if (p.mcp === false) return { ok: true, epoch: ep, mcpUsage: { status: "disabled", reason: "entry_disabled", summary: null, stale: false, fetchedAt: null, pending: false } };
        const v = await refreshMcpUsage("demand", req.force === true);
        return { ok: true, epoch: ep, mcpUsage: v };
      }
      if (action === "history") {
        let winArg = null;
        if (req.range === "custom") {
          winArg = qdCustomWindow(req.fromMs, req.toMs);
          if (!winArg) return { ok: false, status: "bad_request", reason: "bad_range", epoch: ep };
        } else if (!QD_RANGES[req.range]) return { ok: false, status: "bad_request", reason: "bad_range", epoch: ep };
        if (p.tool === false) return { ok: true, epoch: ep, status: "disabled", reason: "entry_disabled", series: [], xTime: [], xStartMs: [] };
        const v = await fetchHistory(req.range, req.force === true, winArg);
        return Object.assign({ ok: true, epoch: ep, range: req.range }, winArg ? { clamped: winArg.clamped } : null, v);
      }
      if (action === "snapshots") {
        const op = req.op === "clear" ? "clear" : req.op === "export" ? "export" : "list";
        const fromMs = qdNum(req.fromMs), toMs = qdNum(req.toMs);
        if (op === "list") {
          const days = snapshotsList(fromMs, toMs);
          return { ok: true, epoch: ep, days, recording: p.snapshot === true, retentionDays: caps.retentionDays,
            persistent: !!accountKey, scopeKnown: !!accountKey };
        }
        if (op === "export") {
          const days = snapshotsList(fromMs, toMs).slice(0, QD_EXPORT_MAX_ROWS);
          return { ok: true, epoch: ep, name: "zcode-mcp-quota-snapshots.json", text: JSON.stringify({ v: 1, unit: "calls", note: "Last observed value per period; cumulative snapshots, do not sum.", days }, null, 2) };
        }
         
        loadSnapshots();
        let removed = 0;
        if (snap.path && accountKey) {
          for (const k of Object.keys(snap.data.days)) if (k.indexOf(accountKey + "|") === 0) { delete snap.data.days[k]; removed += 1; }
          saveSnapshots();
        }
        return { ok: true, epoch: ep, removed };
      }
      return { ok: false, status: "bad_request", reason: "unknown_action", epoch: ep };
    } catch (e) {
      const code = (e && e.code) === "bad_request" ? "bad_request" : "internal";
      return { ok: code === "bad_request", status: code === "bad_request" ? "bad_request" : "unavailable", reason: code, epoch: ep };
    }
  }

  return {
    detailRequest, refreshMcpUsage, fetchHistory,
    epochValue() { return reScope(); },   
    toolDetailView,
    mcpUsageView() { reScope(); return quotaOn() ? mcpView() : { status: "disabled", reason: "quota_disabled", summary: null }; },
     
    noteSettle(st) {
      if (!qdIsPlanState(st) || st.status !== "ok" || !prefs().snapshot || !quotaOn()) return;
      if (st !== planState()) return;   
      try { const p = refreshMcpUsage("settle", false); if (p && typeof p.catch === "function") p.catch(() => { }); } catch (e) { }
    },
    credentialsChanged() {   
      epoch += 1;
      resetAccountState();
      for (const h of hist.values()) { h.fingerprint = ""; h.nextAt = 0; }
      reScope();
    },
    dispose() {   
      epoch += 1;
      for (const c of inflight) { try { c.abort(); } catch (e) { } }
      inflight.clear();
      mcp.inFlight = null; for (const h of hist.values()) h.inFlight = null;
    },
  };
}
 



const CIRCUIT_THRESHOLD = 3;
const CIRCUIT_MS = [15 * 60 * 1000, 60 * 60 * 1000, 6 * 60 * 60 * 1000];
const FIXED_PLAN_PROVIDERS = new Map([
  ["bigmodel", "account:bigmodel-individual-coding-plan"], ["zai", "account:zai-individual-coding-plan"],
  ["bigmodel-team", "account:bigmodel-team-coding-plan"], ["zai-team", "account:zai-team-coding-plan"],
  ["zcode-start", "account:bigmodel-start-plan"],
]);
function createQuotaClient(opts) {
  const o = opts || {};
  const env = o.env || process.env;
  const now = o.now || (() => Date.now());
  const fetchImpl = o.fetchImpl || (typeof fetch === "function" ? fetch : null);
  

  const quotaOn = o.quotaEnabled || (() => true);
  

  const resetOn = o.resetEnabled || (() => false);
  

  const resetListOn = typeof o.resetList === "function" ? o.resetList : (o.resetList ? () => true : () => false);
  const { credsPath, customCfgPath, builtinCfgPath, credsDir } = resolveQuotaPaths(o);
  

  setDefaultDecryptCtx({ credsPath, credsDir, resourcesDir: o.resourcesDir, env });
  void ensureDefaultV2Key();
  const secretsPath = o.secretsPath || path.join(path.dirname(credsPath), "quota-secrets.json");
  const readFile = o.readFile || ((p) => JSON.parse(fs.readFileSync(p, "utf8")));
  const log = o.log || (() => {});
  const onUpdate = o.onUpdate || null;

   
  let secretsMtime = -2, secrets = { sources: {} };
  function readSecrets() {
    let m = -1;
    try { m = fs.statSync(secretsPath).mtimeMs; }
    catch (e) { m = -1; }   
    if (m !== secretsMtime) {
      try {
        const d = readFile(secretsPath);
        secrets = d && typeof d === "object" && d.sources && typeof d.sources === "object" ? d : { sources: {} };
      } catch (e) { secrets = { sources: {} }; }
      if (m >= 0) secretsMtime = m; else return secrets;
    }
    return secrets;
  }
  const extras = {};   

  

  function classifyStatus(status, headers) {
    if (status === 401 || status === 403) return qErr("auth_failed", "HTTP " + status, { httpStatus: status });
    if (status === 429) {
      const ra = headers && typeof headers.get === "function" ? headers.get("retry-after") : null;
      return qErr("rate_limited", "HTTP 429", { retryAfterMs: parseRetryAfterMs(ra) });
    }
    return qErr("network_error", "HTTP " + status, { httpStatus: status });
  }
  async function rawFetch(url, headers, ctl, method, body) {
    


    const resmon = globalThis.__zusageResmon;
    const resmonTx = resmon && typeof resmon.tx === "function" ? (n) => { try { resmon.tx(n); } catch (e) { } } : null;
    const resmonRx = resmon && typeof resmon.rx === "function" ? (n) => { try { resmon.rx(n); } catch (e) { } } : null;
    if (resmonTx && body != null) {
       
      resmonTx(typeof body === "string" ? Buffer.byteLength(body, "utf8") : JSON.stringify(body).length);
    }
    const res = await fetchImpl(url, {
      method: method || "GET",
      headers: Object.assign({ accept: "application/json", "accept-encoding": "identity" }, headers),
      signal: ctl ? ctl.signal : undefined, redirect: "manual",
      body: body == null ? undefined : body,
    });
    let text = "";
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const chunks = []; let size = 0;
      for (;;) {
        const step = await reader.read();
        if (step.done) break;
        chunks.push(step.value); size += step.value.length;
        if (resmonRx) resmonRx(step.value.length);
        if (size > BODY_LIMIT) { try { ctl.abort(); } catch (e) { } throw qErr("parse_error", "response too large"); }
      }
      const buf = Buffer.alloc(size); let off = 0;
      for (const c of chunks) { buf.set(c, off); off += c.length; }
      text = buf.toString("utf8");
    } else {
      text = await res.text();
      if (resmonRx) resmonRx(Buffer.byteLength(text, "utf8"));
      if (text.length > BODY_LIMIT) throw qErr("parse_error", "response too large");
    }
    return { status: res.status, headers: res.headers, text };
  }
  const http = {
    async getJson(url, headers, ctl) {
      const r = await rawFetch(url, headers, ctl);
      if (r.status < 200 || r.status >= 300) throw classifyStatus(r.status, r.headers);
      try { return JSON.parse(r.text); } catch (e) { throw qErr("parse_error", "invalid json"); }
    },
    async maybeGetJson(url, headers, ctl) {
      try { return await http.getJson(url, headers, ctl); } catch (e) { return null; }
    },
    async post(url, headers, ctl, body) {   
      const r = await rawFetch(url, headers, ctl, "POST", body);
      let json = null;
      try { json = JSON.parse(r.text); } catch (e) { json = null; }
      const meta = json && json.ResponseMetadata && json.ResponseMetadata.Error;   
      if (meta && meta.Code) {
        const c = String(meta.Code);
        if (/auth|signature|accessdenied|denied|unauthorized|forbidden|credential|token/i.test(c)) throw qErr("auth_failed", c.slice(0, 60));
        throw qErr("network_error", c.slice(0, 60));
      }
      if (json && json.Error && json.Error.Code) {
        const c = String(json.Error.Code);
        if (/auth|signature|denied|unauthorized|forbidden/i.test(c)) throw qErr("auth_failed", c.slice(0, 60));
        throw qErr("network_error", c.slice(0, 60));
      }
      if (r.status < 200 || r.status >= 300) {
        


        throw classifyStatus(r.status, r.headers);
      }
      if (!json) throw qErr("parse_error", "invalid json");
      return json;
    },
  };

   
  const settingPath = o.settingPath || path.join(os.homedir(), ".zcode", "v2", "setting.json");
  


  const hostVersion = String(o.hostVersion || "").trim();
  const j = {
    env, now, fetchImpl, readFile, secrets: { sources: {} }, customCfgPath, log, http, extras,
    credsPath, settingPath, hostVersion,
    customProviderOf: (pid) => resolveCustomProvider(pid, readFile, customCfgPath, builtinCfgPath),
    familyApiKeyOf: (family, pid) => resolveFamilyApiKey(family, pid, readFile, customCfgPath, builtinCfgPath),
    altPreferredFams: new Set(),   
  };

   
  const states = new Map();
  const byProvider = {};   
  let wantedProviders = null;   
  let fixedSourceIds = new Set(), fixedSourceSig = "", fixedContextIds = new Set();

  function adapterOf(id) { return ADAPTER_BY_ID.get(String(id).split(":")[0]); }
  let primaryId = "";        
  let primaryProvider = "";  
  let seq = 0;
  let isolatedSettled = false;   
  

  const qd = createQuotaDetailController({
    j, states, now, quotaOn,
    prefs: () => (typeof o.quotaDetailPrefs === "function" ? o.quotaDetailPrefs() : {}),
    primaryId: () => primaryId,
    runtimeDir: () => o.runtimeDir || "",
    fetchTimeoutMs: FETCH_TIMEOUT_MS,
    tick: () => tick(false),
  });

  function stateOf(id) {
    let st = states.get(id);
    if (!st) {
      st = { id, status: "idle", reason: "", value: null, fetchedAt: 0, nextAt: 0, backoffIdx: 0,
        fingerprint: "", epoch: 0, inFlight: null, ctl: null, lastError: "", ctx: null,
        consecutiveFails: 0, circuitUntil: 0 };
      states.set(id, st);
    }
    return st;
  }
  function setState(st, fields) {
    Object.assign(st, fields);
    if (onUpdate) onUpdate();
  }
  

  function secretsKeyOf(id, adapterId) {
    return typeof id === "string" && id.indexOf("custom:") === 0 ? id : adapterId;
  }

   
  function resolvePrimary(providerId) {
    const p = String(providerId || "");
    if (!p) return { id: "" };
    if (p.indexOf("account:") === 0) {
      const teamFam = teamFamilyOf(p);
      if (teamFam) return { id: teamFam + "-team", ctx: { family: teamFam, team: true } };
      if (zcodeStartDetectOf(p)) return { id: "zcode-start", ctx: { family: "zcode-start" } };
      if (p.indexOf("account:bigmodel") === 0) return { id: "bigmodel", ctx: { family: "bigmodel" } };
      if (p.indexOf("account:zai") === 0) return { id: "zai", ctx: { family: "zai" } };
      return { id: "" };
    }
    const keyFam = apiKeyFamilyOf(p);
    if (keyFam) return { id: keyFam, ctx: { family: keyFam, apiKeyProvider: p }, provider: p };
    j.secrets = readSecrets();   
    for (const a of ADAPTERS) {
      if (a.id === "custom" || a.id === "bigmodel" || a.id === "zai") continue;
      try {
        const ctx = a.detect(j, p);
        if (ctx) return { id: a.id, ctx, provider: p };
      } catch (e) {   }
    }
    const ctx = ADAPTER_BY_ID.get("custom").detect(j, p);
    

    return { id: "custom:" + p, ctx, provider: p };
  }

   
  function isCircuitOpen(st, t) {
    return (st.consecutiveFails || 0) >= CIRCUIT_THRESHOLD && t < (st.circuitUntil || 0);
  }
  

  function settleError(st, ep, err, notify) {
    if (ep !== st.epoch) return;   
    const code = err && err.code || "network_error";
    const t = now();
    st.lastError = String(err && err.message || code).slice(0, 120);
    st.status = code;
    if (code === "network_error" || code === "parse_error") st.consecutiveFails = (st.consecutiveFails || 0) + 1;
    else { st.consecutiveFails = 0; st.circuitUntil = 0; }   
    if (code === "auth_failed" || code === "no_plan") st.nextAt = Infinity;
    else if (code === "rate_limited") st.nextAt = t + (err.retryAfterMs || 60 * 1000);
    else if (st.consecutiveFails >= CIRCUIT_THRESHOLD) {   
      st.circuitUntil = t + CIRCUIT_MS[Math.min(st.consecutiveFails - CIRCUIT_THRESHOLD, CIRCUIT_MS.length - 1)];
      st.nextAt = st.circuitUntil;
    } else if (code === "parse_error") st.nextAt = t + PARSE_BACKOFF_MS;
    else st.nextAt = t + BACKOFF_MS[Math.min(st.backoffIdx++, BACKOFF_MS.length - 1)];
    log("quota settle:", st.id, code, st.lastError);
    if (onUpdate && notify !== false) onUpdate();
  }
  




  var OFFICIAL_ORIGIN = "https://bigmodel.cn";
  var OFFICIAL_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
  var OFFICIAL_MIN_MS = 5 * 60 * 1000, OFFICIAL_AUTH_FAIL_MS = 30 * 60 * 1000;
  var OFFICIAL_CHUNK_MS = 30 * 86400 * 1000, OFFICIAL_DONE_TTL_MS = 24 * 3600 * 1000;
  function officialIso(ms) {
    var d = new Date(ms);
    function p2(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()) + " " + p2(d.getHours()) + ":" + p2(d.getMinutes()) + ":" + p2(d.getSeconds());
  }
  function officialDayEnd(ms) {   
    var d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999).getTime();
  }
  function officialAggregate(parts, startMs, endMs, fetchedAtMs) {
    var models = {}, order = [], i, j;
    var total = 0, input = 0, output = 0, cached = 0, uncached = 0;
    for (i = 0; i < parts.length; i++) {
      var mu = parts[i] && parts[i].data && parts[i].data.modelUsage;
      var list = (mu && mu.modelDataList) || [];
      for (j = 0; j < list.length; j++) {
        var m = list[j], row = models[m.modelCode];
        if (!row) { row = models[m.modelCode] = { code: m.modelCode, name: m.modelName || m.modelCode, totalTokens: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, uncachedInputTokens: 0 }; order.push(m.modelCode); }
        var add = function (arr, f) { row[f] += arr.reduce(function (x, y) { return x + (y || 0); }, 0); };
        if (m.totalTokensUsage) add(m.totalTokensUsage, "totalTokens");
        if (m.inputTokensUsage) add(m.inputTokensUsage, "inputTokens");
        if (m.outputTokensUsage) add(m.outputTokensUsage, "outputTokens");
        if (m.cachedInputTokensUsage) add(m.cachedInputTokensUsage, "cachedInputTokens");
        if (m.uncachedInputTokensUsage) add(m.uncachedInputTokensUsage, "uncachedInputTokens");
      }
    }
    for (i = 0; i < order.length; i++) { var r = models[order[i]]; total += r.totalTokens; input += r.inputTokens; output += r.outputTokens; cached += r.cachedInputTokens; uncached += r.uncachedInputTokens; }
    return { v: 1, totalTokens: total, inputTokens: input, outputTokens: output, cachedInputTokens: cached,
      uncachedInputTokens: uncached, cacheHitRate: input > 0 ? Math.round((1 - uncached / input) * 1000) / 1000 : null,
      models: order.map(function (c) { return models[c]; }), startMs: startMs, endMs: endMs, fetchedAtMs: fetchedAtMs };
  }
  function refreshOfficialPlan(st) {
    

    var cands = [];
    var webToken = ((j.secrets.sources || {}).bigmodel || {}).webToken;
    if (typeof webToken === "string" && webToken) cands.push(webToken);
    if (st.cred && st.cred.source === "host" && typeof st.cred.token === "string" && st.cred.token &&
        cands.indexOf(st.cred.token) < 0) cands.push(st.cred.token);
    if (!cands.length) { st.official = null; return; }
    var t = now();
    st.official = st.official || { chunks: new Map(), nextTry: 0, inFlight: false, data: null };
    if (st.official.inFlight || t < st.official.nextTry) return;
    var planStart = typeof st.value.plan.validStartMs === "number" ? st.value.plan.validStartMs : null;
    if (!planStart || planStart > t) return;
    st.official.inFlight = true;
    (async () => {
      var endMs = t, usedKind = "";
      for (var ci = 0; ci < cands.length; ci++) {
        try {
          var headers = { authorization: cands[ci], accept: "application/json", "user-agent": OFFICIAL_UA };
          var parts = [], refetch = 0;
          var s = planStart;
          while (s <= endMs) {
            var dayEnd = officialDayEnd(s + OFFICIAL_CHUNK_MS);
            var ce = Math.min(dayEnd, endMs);
            var key = officialIso(s).slice(0, 10);
            var cached = st.official.chunks.get(key);
            if (cached && (ce < t - 48 * 3600 * 1000 ? t - cached.at < OFFICIAL_DONE_TTL_MS : t - cached.at < OFFICIAL_MIN_MS)) {
              parts.push(cached.body);
            } else {
              var body = await j.http.getJson(OFFICIAL_ORIGIN + "/api/monitor/token-usage/usage-detail?startTime=" +
                encodeURIComponent(officialIso(s)) + "&endTime=" + encodeURIComponent(officialIso(ce)) +
                "&type=1&usageType=MODEL", headers);
              if (!body || body.success !== true || !body.data) {
                 
                if (body && body.code === 401) throw qErr("auth_failed", "official usage 401");
                throw qErr("network_error", "official usage " + (body && body.msg || "bad body"));
              }
              st.official.chunks.set(key, { at: t, body: body });
              parts.push(body); refetch += 1;
            }
            s = ce + 1;
          }
          usedKind = ci === 0 ? "web" : "host";
          break;
        } catch (e) {
           
          if (!(e && e.code === "auth_failed") || ci >= cands.length - 1) {
            st.official.nextTry = t + (e && e.code === "auth_failed" ? OFFICIAL_AUTH_FAIL_MS : OFFICIAL_MIN_MS);
            return;
          }
        }
      }
      var agg = officialAggregate(parts, planStart, endMs, now());
      agg.refetchedChunks = refetch;
      agg.tokenKind = usedKind;   
      st.official.data = agg;
      st.official.nextTry = t + OFFICIAL_MIN_MS;
      st.muOfficialStamp = agg.fetchedAtMs;   
      if (onUpdate) onUpdate();
    })().catch(() => { st.official.nextTry = now() + OFFICIAL_MIN_MS; }).finally(() => { st.official.inFlight = false; });
  }
  function settleOk(st, ep, value) {
    if (ep !== st.epoch) return;
    st.value = value;
    st.fetchedAt = now();
    st.status = "ok";
    st.lastError = "";
    st.backoffIdx = 0;
    st.consecutiveFails = 0;
    st.circuitUntil = 0;   
    const a = adapterOf(st.id);
    st.nextAt = now() + (a && a.kind === "balance" ? TTL_BALANCE_MS : TTL_MS);
    if (st.id === "bigmodel") {   
      autoRestoreFill(value);
      try { refreshOfficialPlan(st); } catch (eOff) { }   
      const hw = autoHighWaterCall();
      if (hw > 0) st.nextAt = Math.min(st.nextAt, now() + hw);
      maybeAutoReset("quota_settle");
    }
    qd.noteSettle(st);   
    if (onUpdate) onUpdate();
  }

  





  function isolateTick(adapter, st, force) {
    try { return tickSource(adapter, st, force); }
    catch (e) { isolateThrow(st, true, force); return false; }
  }
  function isolateThrow(st, notify, force) {
    if (!notify && now() < st.nextAt) return false;
    


    if (!force && isCircuitOpen(st, now())) { st.nextAt = st.circuitUntil; return false; }
    settleError(st, st.epoch, qErr("network_error", "internal error"), notify);
    if (!notify) isolatedSettled = true;
    return true;
  }
  function startFetch(adapter, st) {
    st.epoch += 1;
    const ep = st.epoch;
    const ctl = new AbortController();
    st.ctl = ctl;
    const kill = setTimeout(() => { try { ctl.abort(); } catch (e) { } }, FETCH_TIMEOUT_MS);
    if (kill && typeof kill.unref === "function") kill.unref();
    if (ctl.signal && typeof ctl.signal.addEventListener === "function") {
      ctl.signal.addEventListener("abort", () => clearTimeout(kill), { once: true });
    }
    const p = (async () => {
      const value = await adapter.fetchOne(j, st.ctx, st.cred, ctl);
      if (value && value.noPlan) { const e = qErr("no_plan", "no plan"); e.st = st; throw e; }
      if (value == null) { const e = qErr("unsupported", "gateway"); e.st = st; throw e; }   
      settleOk(st, ep, value);
    })()
      .catch((e) => {
        const target = e && e.st || st;
        if (e && e.code === "no_plan") { if (ep === target.epoch) { target.status = "no_plan"; target.consecutiveFails = 0; target.circuitUntil = 0; target.nextAt = Infinity; target.lastError = "no plan"; if (onUpdate) onUpdate(); } return; }
        if (e && e.code === "unsupported") { if (ep === target.epoch) { target.status = "unsupported"; target.reason = e.reason || "gateway"; target.value = null; target.lastError = ""; target.consecutiveFails = 0; target.circuitUntil = 0; target.nextAt = now() + PARSE_BACKOFF_MS; if (onUpdate) onUpdate(); } return; }
        settleError(target, ep, e);
      })
      .finally(() => { clearTimeout(kill); });
    st.inFlight = p;
    const q = p;
    if (onUpdate) onUpdate();
    p.then(() => {
      if (st.inFlight !== q) return;
      st.inFlight = null;
      if (onUpdate) onUpdate();
    });   
  }

  function tickSource(adapter, st, force) {
    j.secrets = readSecrets();
    if (((j.secrets.sources || {})[secretsKeyOf(st.id, adapter.id)] || {}).enabled === false) return false;
    const t = now();
    if (st.inFlight) return false;
    if (force) { st.consecutiveFails = 0; st.circuitUntil = 0; }   
    if (!force && t < st.nextAt) return false;
    const ctx = st.ctx;
    if (!ctx) {
      if (adapter.id === "custom") {   
        if (st.status !== "unsupported" || st.reason !== "provider") setState(st, { status: "unsupported", reason: "provider", value: null });
      } else if (st.status !== "not_configured") setState(st, { status: "not_configured", reason: "", lastError: "" });
      st.nextAt = t + NOT_CONFIGURED_RETRY_MS;
      return false;
    }
    const cred = adapter.resolveCred(j, ctx);
    if (!cred) {
      if (st.status !== "not_configured") setState(st, { status: "not_configured", reason: "", lastError: "" });
      st.nextAt = t + NOT_CONFIGURED_RETRY_MS;
      return false;
    }
    if (cred.decryptFailed) {
      if (st.status !== "not_configured") setState(st, { status: "not_configured", reason: "decrypt", lastError: "credential decrypt failed" });
       
      st.nextAt = t + (v2KeyPending() ? 1000 : NOT_CONFIGURED_RETRY_MS);
      return false;
    }
    if (cred.fingerprint !== st.fingerprint) {
      st.fingerprint = cred.fingerprint;
      st.backoffIdx = 0;
      st.consecutiveFails = 0;   
      st.circuitUntil = 0;
      if (st.status === "auth_failed" || st.status === "no_plan" || (st.status === "unsupported" && st.reason === "gateway")) st.status = "idle";
      st.nextAt = 0;
    }
    if (!force && (st.status === "auth_failed" || st.status === "no_plan")) return false;
    if (!force && isCircuitOpen(st, t)) { st.nextAt = st.circuitUntil; return false; }   
    

    if (st.status === "not_configured") { st.status = "idle"; st.reason = ""; st.lastError = ""; }
    if (cred.source === "host" || cred.source === "env") {
      const exp = jwtExpMs(cred.token || "");
      if (exp && exp - t < EXP_SOON_MS) { st.nextAt = t + EXP_RETRY_MS; return false; }
    }
    st.cred = cred;
    startFetch(adapter, st);
    return true;
  }

   
  function deactivateSource(st, status) {
    if (st.status === status && !st.value && !st.inFlight && !st.fingerprint) return;
    st.epoch += 1;
    if (st.ctl) { try { st.ctl.abort(); } catch (e) { } }
    Object.assign(st, { status, reason: "", value: null, fetchedAt: 0, nextAt: 0,
      backoffIdx: 0, fingerprint: "", cred: null, ctl: null, inFlight: null, lastError: "", consecutiveFails: 0, circuitUntil: 0 });
  }

   
  function activeSet() {
    j.secrets = readSecrets();
    const set = new Map();
    const wanted = wantedProviders === null ? [primaryProvider] : wantedProviders;
    const wantedIds = new Set(wanted.map((providerId) => byProvider[providerId] || ""));
    for (const id of fixedContextIds) wantedIds.add(id);
    const keepAlive = autoKeepAliveBigmodel();   
    if (keepAlive) wantedIds.add("bigmodel");
    for (const id of wantedIds) {
      if (id === "team") {
        const st = stateOf(id);
        if (st.status !== "unsupported") setState(st, { status: "unsupported", reason: "team" });
        continue;
      }
      const a = adapterOf(id);
      if (!a) continue;
      const st = stateOf(id);
      const cfg = (j.secrets.sources || {})[secretsKeyOf(id, a.id)] || {};
      if (cfg.enabled === false) continue;
      if (a.id === "anthropic" && cfg.enabled !== true) continue;   
      if (id === "bigmodel" && keepAlive && !st.ctx) st.ctx = { family: "bigmodel" };   
      set.set(id, { a, st });
    }
    for (const a of ADAPTERS) {
      if (a.id === "custom" || set.has(a.id)) continue;   
      

      let vendorCovered = false;
      for (const k of set.keys()) if (k.indexOf(a.id + ":") === 0) { vendorCovered = true; break; }
      if (vendorCovered && !fixedSourceIds.has(a.id)) continue;
      const secCfg = (j.secrets.sources || {})[a.id] || {};
      const enabledCfg = secCfg.enabled === true;
      const hasEnv = a.envKeys.some((key) => !!j.env[key]);
      const hasConfigured = !!(secCfg.apiKey || secCfg.cookie || secCfg.token || secCfg.accessKeyId);
      if (secCfg.enabled !== false && (enabledCfg || (a.defaultOn && (hasEnv || hasConfigured)))) {
        const st = stateOf(a.id);
        if (!st.ctx) {
          const auto = hasEnv || secCfg.apiKey || secCfg.cookie || secCfg.token || (a.id === "scnet" && num(secCfg.planCredits) > 0) ||
            (a.id === "anthropic") || (a.id === "volcano" && (j.env.VOLCENGINE_ACCESS_KEY_ID || secCfg.accessKeyId));
          if (auto || a.id === "scnet") st.ctx = { config: true, family: a.id };   
        }
        if (st.ctx) set.set(a.id, { a, st });
        else if (a.defaultOn) {
           
        }
      }
    }
    for (const [id, st] of states) {
      const a = adapterOf(id);   
      if (!a) continue;
      const cfg = (j.secrets.sources || {})[secretsKeyOf(id, a.id)] || {};
      if (cfg.enabled === false) {
        deactivateSource(st, "disabled");
      } else if (a.id !== "custom" && !set.has(id)) {
        

        if (id.indexOf(":") < 0) deactivateSource(st, "not_configured");
      } else if (set.has(id) && st.ctx) {
        let cred = null, threw = false;
        try { cred = a.resolveCred(j, st.ctx); }
        catch (e) {
          

          threw = true;
          isolateThrow(st, false);
        }
        if (threw) {   }
        else if (!cred || cred.decryptFailed) {
          deactivateSource(st, "not_configured");
          if (cred && cred.decryptFailed) {
            st.reason = "decrypt";
            st.lastError = "credential decrypt failed";
          }
        } else if (st.status === "disabled") st.status = "idle";
      }
    }
    return set;
  }

  let primaryCtx = null;

  function tick(force) {
    let started = 0;
    void ensureDefaultV2Key();   
    const qOn = quotaOn();
    const set = activeSet();   
    const settledInSet = isolatedSettled;   
    isolatedSettled = false;
    if (qOn) for (const { a, st } of set.values()) if (isolateTick(a, st, force)) started++;   
    tickReset(force);
    if (settledInSet && onUpdate) onUpdate();
    return started;
  }

  function resolvedProviderSource(providerId) {
    const r = resolvePrimary(providerId);
    if (r.id && providerId.indexOf("account:") !== 0 && r.id.indexOf(":") < 0) {
      r.id += ":" + providerId;
    }
    return r;
  }

  function rememberProvider(providerId) {
    const source = resolvedProviderSource(providerId);
    byProvider[providerId] = source.id || "";
    return rememberSource(source);
  }

  function rememberFixedSources() {
    fixedContextIds = new Set();
    for (const id of fixedSourceIds) {
      const colon = id.indexOf(":");
      const provider = colon < 0 ? FIXED_PLAN_PROVIDERS.get(id) : id.slice(colon + 1);
      if (!provider) continue;   
      const source = resolvedProviderSource(provider);
      if (source.id === id && source.ctx) {
        rememberSource(source);
        fixedContextIds.add(id);
        continue;
      }
      const previous = states.get(id);
      if (previous) {
        deactivateSource(previous, "unsupported");
        previous.ctx = null;
        previous.contextStamp = "";
      }
    }
  }

  function rememberSource(r) {
    if (!r.id || r.id === "team") return r;
    const st = stateOf(r.id);
    const contextStamp = sha16(JSON.stringify(r.ctx || null));
    if (st.contextStamp !== contextStamp) {
      st.epoch += 1;
      if (st.ctl) st.ctl.abort();
      st.inFlight = null;
      st.ctx = r.ctx || null;
      st.contextStamp = contextStamp;
      st.value = null;
      st.fetchedAt = 0;
      st.status = "idle";
      st.reason = "";
      st.lastError = "";
      st.fingerprint = "";
      st.backoffIdx = 0;
      st.consecutiveFails = 0;
      st.circuitUntil = 0;
      st.nextAt = 0;
    }
    return r;
  }

   
  const muGenByStamp = new Map();   
  let muGenSeq = 0;
  

  function modelUsageGeneration(st) {
    const fam = String(st.id).split(":")[0];
    let accountKey = "";
    try { accountKey = st.cred ? qdAccountKeyOf(fam, st.cred) : ""; } catch (e) { accountKey = ""; }
    const stamp = st.id + "|" + (accountKey || st.fingerprint || "");
    let g = muGenByStamp.get(stamp);
    if (!g) { muGenSeq += 1; g = "g" + muGenSeq; muGenByStamp.set(stamp, g); }
    return g;
  }
  

  function muViewOf(st, v) {
    const t = now();
    const bucket = Math.floor(t / 300000);
    const offStamp = st.official && st.official.data ? st.official.data.fetchedAtMs : 0;
    if (st.muCache && st.muStamp === st.value && st.muBucket === bucket && st.muOfficialStamp === offStamp) return st.muCache;
    const mu = buildModelUsagePeriods({ sourceId: st.id, adapterId: String(st.id).split(":")[0],
      entry: v, now: t, generation: modelUsageGeneration(st) });
     
    if (st.official && st.official.data) mu.officialPlan = st.official.data;
    st.muStamp = st.value; st.muBucket = bucket; st.muOfficialStamp = offStamp; st.muCache = mu;
    return mu;
  }
  function entryView(st) {
    const t = now();
    const a = adapterOf(st.id);
    const ttl = a && a.kind === "balance" ? TTL_BALANCE_MS : TTL_MS;
    const cfg = a ? ((j.secrets.sources || {})[secretsKeyOf(st.id, a.id)] || {}) : {};
    const v = { status: cfg.enabled === false ? "disabled" : st.status, reason: st.reason, fetchedAt: st.fetchedAt,
      stale: !!(st.fetchedAt && t - st.fetchedAt > ttl), error: st.lastError };
     
    v.tier = (a && a.tier) || "experimental";
    v.consecutiveFails = st.consecutiveFails || 0;
    v.circuitUntil = st.circuitUntil || 0;
    v.circuitOpen = isCircuitOpen(st, t);
    if (cfg.enabled === false) return v;
    v.busy = !!st.inFlight;
    if (st.value) {
      v.level = st.value.level;
      v.plan = st.value.plan || null;
      v.balance = st.value.balance || null;
      v.windows = st.value.windows;
      v.tools = st.value.tools;
      v.models = st.value.models;
      v.ledger = st.value.ledger || null;
      if (st.value.label) v.label = st.value.label;
      if (st.value.kind) v.kind = st.value.kind;
      if (st.value.subscription) v.subscription = st.value.subscription;
      if (st.value.accessPeriod) v.accessPeriod = st.value.accessPeriod;   
      if (st.value.quotaSummary) v.quotaSummary = st.value.quotaSummary;
       
      if (v.status === "ok" || v.status === "idle") v.modelUsage = muViewOf(st, v);
    }
    return v;
  }

  





  const RESET_ORIGIN = "https://zcode.z.ai";
  const RESET_LIST_ORIGIN = "https://bigmodel.cn";
  const RESET_USE_PATH = "/api/v1/coding-plan/reset/use";   
  const AUTO_QUOTA_ORIGIN = "https://bigmodel.cn";          
  const RESET_FAMILIES = [
    { fam: "bigmodel", credKey: "oauth:bigmodel:access_token", listPath: "/api/biz/customer-package-reset/list?targetType=PERSONAL" },
    { fam: "zai", credKey: "oauth:zai:access_token" },
  ];
  const resetStates = new Map();
  function resetStateOf(fam) {
    let st = resetStates.get(fam);
    if (!st) {
      st = { status: "idle", value: null, fetchedAt: 0, listFetchedAt: 0, nextAt: 0, backoffIdx: 0,
        fingerprint: "", epoch: 0, inFlight: null, ctl: null, lastError: "" };
      resetStates.set(fam, st);
    }
    return st;
  }
  function resolveResetCred(famConf) {
    let raw = null;
    try { raw = j.readFile(j.credsPath); } catch (e) { return null; }
    





    const altFirst = !!(j.altPreferredFams && j.altPreferredFams.has(famConf.fam));
    const hit = hostCredDecrypt(raw, famConf.fam, famConf.credKey, j.env, undefined, altFirst);
    if (!hit) return null;
    const oauthEnc = hit.enc;
    const oauth = hit.token;
    if (!oauth) return { decryptFailed: true, fingerprint: "host:" + sha16(oauthEnc) };
    if (!oauth.trim()) return null;
    const sel = teamSelectionOf(j, famConf.fam);
    if (sel) {
       
      return { oauth: oauth.trim(), team: sel,
        fingerprint: sha16(JSON.stringify([famConf.fam, sel.org, sel.project, oauthEnc])) };
    }
    const jwtEnc = raw["zcodejwttoken"];
    if (typeof jwtEnc !== "string" || !jwtEnc) return null;
    const jwt = decryptValue(jwtEnc, deriveCipherKey(j.env));
    if (!jwt || !jwt.trim()) return { decryptFailed: true, fingerprint: "host:" + sha16(oauthEnc + "\n" + jwtEnc) };
    return { oauth: oauth.trim(), jwt: jwt.trim(), fingerprint: sha16(JSON.stringify([oauthEnc, jwtEnc])) };
  }
   
  function resetGateOpen() {
    if (resetOn()) return true;
    for (const st of resetStates.values()) {
      st.epoch += 1;
      if (st.ctl) { try { st.ctl.abort(); } catch (e) { } }
    }
    resetStates.clear();
    return false;
  }
   
  function syncResetCredential(st, cred) {
    const fingerprint = cred && !cred.decryptFailed && cred.oauth && (cred.jwt || cred.team) ? cred.fingerprint : "";
    const error = cred && cred.decryptFailed ? "credential decrypt failed" : "";
    if (fingerprint === st.fingerprint && (fingerprint || (st.status === "not_configured" && st.lastError === error))) return false;
    st.epoch += 1;
    if (st.ctl) { try { st.ctl.abort(); } catch (e) { } }
    Object.assign(st, { ctl: null, inFlight: null, value: null, fetchedAt: 0, listFetchedAt: 0,
      fingerprint, backoffIdx: 0, nextAt: 0, status: fingerprint ? "idle" : "not_configured", lastError: error });
    return true;
  }
  function tickReset(force) {
    if (!resetGateOpen()) return;
    const t = now();
    for (const famConf of RESET_FAMILIES) {
      if (!resetGateOpen()) return;
      const st = resetStateOf(famConf.fam);
      let cred = resolveResetCred(famConf);
      const changed = syncResetCredential(st, cred);
      if (changed && onUpdate) onUpdate();
      if (!resetGateOpen() || resetStates.get(famConf.fam) !== st) return;
      if (!st.fingerprint || st.inFlight) continue;
      if (changed && onUpdate) {   
        cred = resolveResetCred(famConf);
        if (syncResetCredential(st, cred)) { onUpdate(); continue; }
      }
      if (!force && t < st.nextAt) continue;
      if (!force && st.status === "auth_failed") continue;
      if (!cred.team) {
        const exp = jwtExpMs(cred.jwt);
        if (exp && exp - t < EXP_SOON_MS) { st.nextAt = t + EXP_RETRY_MS; continue; }   
      }
      st.epoch += 1;
      const ep = st.epoch;
      const ctl = new AbortController();
      st.ctl = ctl;
      const kill = setTimeout(() => { try { ctl.abort(); } catch (e) { } }, FETCH_TIMEOUT_MS);
      if (kill && typeof kill.unref === "function") kill.unref();
      if (ctl.signal && typeof ctl.signal.addEventListener === "function") {
        ctl.signal.addEventListener("abort", () => clearTimeout(kill), { once: true });
      }
      let listAttempted = false;   
      let listFailed = false;      
      const p = (async () => {
        if (cred.team) {
          


          const pat = await ensureTeamPat(j, famConf.fam, cred.team, cred.oauth, ctl);
          const teamList = await j.http.getJson(RESET_LIST_ORIGIN + "/api/biz/customer-package-reset/list?targetType=TEAM", {
            authorization: pat,
            "Bigmodel-Organization": cred.team.org,
            "Bigmodel-Project": cred.team.project,
            "set-language": "zh",
          }, ctl);
          const parsed = normalizeResetList(teamList, now());
          if (!parsed || !parsed.list) throw qErr("parse_error", "invalid team reset list");
          const live = (cards) => (cards || []).filter((c) => c && c.available !== false &&
            typeof c.expireAt === "number" && c.expireAt > now()).map((c) => ({ expireAt: c.expireAt, grantType: c.grantType || "" }));
          return { fiveHour: live(parsed.list.fiveHour), week: live(parsed.list.weekly), list: parsed.list };
        }
        const body = await j.http.getJson(RESET_ORIGIN + RESET_PATH, {
          authorization: /^Bearer\s/i.test(cred.jwt) ? cred.jwt : "Bearer " + cred.jwt,
          "X-Bigmodel-Authorization": cred.oauth,   
          "Bigmodel-Target-Type": "PERSONAL",
        }, ctl);
        const value = normalizeResetStatus(body, now());
        if (famConf.listPath && resetListOn() &&
            (force || t - st.listFetchedAt >= RESET_LIST_TTL_MS)) {
          




          listAttempted = true;
          const listBody = await j.http.maybeGetJson(RESET_LIST_ORIGIN + famConf.listPath,
            { authorization: cred.oauth, "set-language": "zh" }, ctl);
          const extra = listBody ? normalizeResetList(listBody, now()) : null;
          if (extra) {
            value.list = extra.list;
            if (extra.lastFiveHour) value.lastFiveHour = extra.lastFiveHour;
            if (extra.lastWeek) value.lastWeek = extra.lastWeek;
          } else {
            listFailed = true;
          }
        }
        return value;
      })().then((value) => {
        if (!resetGateOpen() || resetStates.get(famConf.fam) !== st || ep !== st.epoch) return;
        if (syncResetCredential(st, resolveResetCred(famConf))) { if (onUpdate) onUpdate(); return; }
        



        if (!cred.team && (!listAttempted || listFailed) && st.value) {
          if (st.value.list) value.list = st.value.list;
          if (st.value.lastFiveHour) value.lastFiveHour = st.value.lastFiveHour;
          if (st.value.lastWeek) value.lastWeek = st.value.lastWeek;
        }
        st.value = value;
        

        const doneAt = now();
        st.fetchedAt = doneAt;
        st.status = "ok";
        st.lastError = "";
        st.backoffIdx = 0;
        st.nextAt = doneAt + RESET_TTL_MS;
        if (listAttempted) st.listFetchedAt = doneAt;
        if (famConf.fam === "bigmodel") maybeAutoReset("reset_settle");   
      }).catch((e) => {
        if (!resetGateOpen() || resetStates.get(famConf.fam) !== st || ep !== st.epoch) return;
        if (syncResetCredential(st, resolveResetCred(famConf))) { if (onUpdate) onUpdate(); return; }
        const code = e && e.code || "network_error";
        st.lastError = String(e && e.message || code).slice(0, 120);
        st.status = code;
        if (code === "auth_failed") st.nextAt = Infinity;   
        else if (code === "parse_error") st.nextAt = now() + RESET_PARSE_BACKOFF_MS;
        else if (code === "rate_limited") st.nextAt = now() + (e.retryAfterMs || 60 * 1000);
        else st.nextAt = now() + BACKOFF_MS[Math.min(st.backoffIdx++, BACKOFF_MS.length - 1)];
        log("quota reset:", famConf.fam, code, st.lastError);
      }).finally(() => {
        clearTimeout(kill);
        if (!resetGateOpen() || resetStates.get(famConf.fam) !== st || st.inFlight !== p) return;
        st.inFlight = null;
        st.ctl = null;
        if (onUpdate) onUpdate();
      });
      st.inFlight = p;
    }
  }
  




  function pokeReset() {
    if (!resetGateOpen()) return 0;
    const t = now();
    let poked = 0;
    for (const st of resetStates.values()) {
      if (st.status !== "ok") continue;
      if (!st.fingerprint || st.inFlight) continue;   
      if (t - st.fetchedAt < RESET_POKE_GAP_MS) continue;
      st.nextAt = 0;
      poked += 1;
    }
    if (poked) tickReset(false);
    return poked;
  }
  








  let lastHoverPokeAt = 0;
  function pokeHover() {
    const qOn = quotaOn(), rOn = resetGateOpen();
    if (!qOn && !rOn) return 0;
    const t = now();
    if (t - lastHoverPokeAt < HOVER_POKE_GAP_MS) return 0;
    lastHoverPokeAt = t;
    let poked = 0;
    if (qOn) for (const { st } of activeSet().values()) {
      if (st.status !== "ok" || !st.fingerprint || st.inFlight) continue;   
      st.nextAt = 0;
      poked += 1;
    }
    if (rOn) for (const st of resetStates.values()) {
      if (st.status !== "ok" || !st.fingerprint || st.inFlight) continue;
      st.nextAt = 0;
      poked += 1;
    }
    if (poked) tick(false);
    return poked;
  }

  






  const autoCfgRead = createAutoResetConfigReader(() => (o.runtimeDir || ""), readFile);   
  const autoSt = { inFlight: 0, inFlightSeq: 0, ctl: null, disposed: false, cooldownUntil: 0,
    frozen: false, frozenReason: "", consecFails: 0, nextRetryAt: 0, idemKey: "",
    lastDecision: null, lastResult: null, log: [], pendingOk: null,
    seenResetsAt: 0, seenUsedAt: 0,   
    cfgEnabled: false, reopenArmed: false };   
  const ARC_LOG_CAP = 100;
  







  const arcLogPath = o.runtimeDir ? o.runtimeDir + "/arc-log.json" : "";
  function arcLogLoadEntry(e) {   
    if (!e || typeof e !== "object" || !Number.isFinite(e.at) || typeof e.k !== "string") return null;
    const out = { at: e.at, k: e.k.slice(0, 24), p: Number.isFinite(e.p) ? e.p : null,
      x: typeof e.x === "string" ? e.x.slice(0, 80) : "" };
    let n = 0;
    for (const ek of Object.keys(e)) {   
      if (ek in out || n >= 8) continue;
      const v = e[ek];
      if (typeof v === "string") { out[ek] = v.slice(0, 80); n += 1; }
      else if (typeof v === "number" && Number.isFinite(v)) { out[ek] = v; n += 1; }
    }
    return out;
  }
  function arcPersist() {
    if (!arcLogPath) return;
    try {
      const tmp = arcLogPath + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(autoSt.log), { mode: 0o600 });
      fs.renameSync(tmp, arcLogPath);
    } catch (e) { }
  }
  if (arcLogPath) {   
    try {
      const raw = JSON.parse(fs.readFileSync(arcLogPath, "utf8"));
      if (Array.isArray(raw)) autoSt.log = raw.map(arcLogLoadEntry).filter(Boolean).slice(-ARC_LOG_CAP);
    } catch (e) { }
  }
  function arcLog(kind, percent, detail, extra) {
    const e = { at: now(), k: String(kind).slice(0, 24), p: typeof percent === "number" && Number.isFinite(percent) ? percent : null,
      x: String(detail || "").slice(0, 80) };
    if (extra && typeof extra === "object") for (const ek of Object.keys(extra)) e[ek] = extra[ek];   
    autoSt.log.push(e);
    if (autoSt.log.length > ARC_LOG_CAP) autoSt.log.splice(0, autoSt.log.length - ARC_LOG_CAP);
    arcPersist();
    return e;
  }
  function autoRestoreFill(value) {   
    const e = autoSt.pendingOk;
    if (!e) return;
    const pct = value && value.windows && value.windows.fiveHour && typeof value.windows.fiveHour.percent === "number" ? value.windows.fiveHour.percent : null;
    if (pct === null) return;
    e.af = 100 - pct;
    autoSt.pendingOk = null;
    arcPersist();   
  }
  function autoRawCfg() {   
    const p = o.runtimeDir ? o.runtimeDir + "/config.json" : "";
    if (!p) return null;
    try {
      let obj = readFile(p);
      if (typeof obj === "string") obj = JSON.parse(obj);
      const raw = obj && typeof obj === "object" ? obj.auto_reset_card : null;
      if (!raw || typeof raw !== "object") return null;
      const out = {};
      for (const k of ["min_used_percent", "max_card_expire_min", "expire_gate_mode", "cooldown_min", "high_water_poll_sec"]) {   
        if (raw[k] !== undefined) out[k] = raw[k];
      }
      return out;
    } catch (e) { return null; }
  }
  function autoQuotaSnapshot(t) {
    const st = states.get("bigmodel");
    if (!st) return null;
    return { status: st.status, stale: !!(st.fetchedAt && t - st.fetchedAt > TTL_MS),
      credSource: st.cred ? st.cred.source : "", isTeam: !!(st.ctx && st.ctx.team),
      fiveHour: st.value && st.value.windows ? st.value.windows.fiveHour || null : null };
  }
  function autoResetSnapshot(t) {
    const famConf = RESET_FAMILIES[0];
    const st = resetStates.get(famConf.fam);
    const cred = resolveResetCred(famConf);
    return {
      status: st ? st.status : "idle",
      stale: !!(st && st.fetchedAt && t - st.fetchedAt > RESET_TTL_MS),
      isTeam: !!(cred && cred.team), hasOauthJwt: !!(cred && !cred.decryptFailed && cred.oauth && cred.jwt),
      cards: st && st.value ? st.value.fiveHour || [] : [],
      lastUsedAt: st && st.value && st.value.lastUsedAt ? st.value.lastUsedAt : 0,
    };
  }
  




  function autoKeepAliveBigmodel() {
    if (autoSt.disposed) return false;
    const cfg = autoCfgRead();
    autoCfgEdge(cfg);   
    if (cfg.enabled !== true || !quotaOn() || !resetOn()) return false;
    const cred = resolveResetCred(RESET_FAMILIES[0]);
    return !!(cred && !cred.decryptFailed && cred.oauth && cred.jwt && !cred.team);
  }
  function autoThaw() {   
    if (autoSt.frozen || autoSt.consecFails || autoSt.nextRetryAt) arcLog("thaw");
    autoSt.frozen = false; autoSt.frozenReason = ""; autoSt.consecFails = 0;
    autoSt.nextRetryAt = 0; autoSt.idemKey = "";
  }
  




  function autoCfgEdge(cfg) {
    if (autoSt.disposed) return;
    if (autoSt.cfgEnabled && cfg.enabled !== true) autoSt.reopenArmed = true;   
    if (autoSt.reopenArmed && cfg.enabled === true) { autoSt.reopenArmed = false; autoThaw(); }   
    autoSt.cfgEnabled = cfg.enabled === true;
  }
  










  function autoSyncExternalReset(q, r) {
    const qs = states.get("bigmodel");
    const rs = resetStates.get(RESET_FAMILIES[0].fam);
    if (q && q.status === "ok" && q.fiveHour && typeof q.fiveHour.resetsAt === "number" &&
        Number.isFinite(q.fiveHour.resetsAt)) {
      if (autoSt.seenResetsAt && q.fiveHour.resetsAt > autoSt.seenResetsAt + AUTO_RESTART_SLACK_MS &&
          rs && rs.status === "ok" && rs.fetchedAt && qs && qs.fetchedAt && rs.fetchedAt < qs.fetchedAt) {
        rs.nextAt = 0;
        tickReset();
      }
      autoSt.seenResetsAt = q.fiveHour.resetsAt;
    }
    if (r && r.status === "ok" && r.lastUsedAt > 0 && r.lastUsedAt > autoSt.seenUsedAt) {
      autoSt.seenUsedAt = r.lastUsedAt;   
      

      if (qs && qs.status === "ok" && qs.fetchedAt && rs && rs.fetchedAt && qs.fetchedAt < rs.fetchedAt) {
        qs.nextAt = 0;
        tick();
      }
    }
  }
  function maybeAutoReset(trigger) {
    if (autoSt.disposed || autoSt.inFlight) return;
    const cfg = autoCfgRead();
    const t = now();
    const q = autoQuotaSnapshot(t), r = autoResetSnapshot(t);   
    autoSyncExternalReset(q, r);
    



    if (cfg.configError) {
      autoSt.lastDecision = { at: t, trigger: trigger || "", ok: false, reason: "config_error",
        percent: null, resetRemainMs: null, cardRemainMs: null };
      return;
    }
    if (now() < autoSt.nextRetryAt) return;
    const input = { cfg, nowMs: t, quotaOn: quotaOn(), resetOn: resetOn(),
      quota: q, reset: r,
      guard: { cooldownUntil: autoSt.cooldownUntil, frozen: autoSt.frozen, inFlight: !!autoSt.inFlight } };
    const d = evaluateAutoReset(input);
    if (d.ok) arcLog("hit", d.decision.percent, "", { ce: t + (d.decision.cardRemainMs || 0), w: "5h", via: d.decision.via });   
    autoSt.lastDecision = { at: t, trigger: trigger || "", ok: d.ok === true, reason: d.reason || "",
      percent: d.decision ? d.decision.percent : null,
      resetRemainMs: d.decision ? d.decision.resetRemainMs : null,
      cardRemainMs: d.decision ? d.decision.cardRemainMs : null };
    if (!d.ok) return;
    const cred = resolveResetCred(RESET_FAMILIES[0]);
    if (!cred || cred.decryptFailed || cred.team || !cred.oauth || !cred.jwt) {   
      autoSt.lastResult = { ok: false, at: t, veto: "cred_unavailable" };
        arcLog("veto", null, "cred_unavailable");
      if (onUpdate) onUpdate();
      return;
    }
    const exp = jwtExpMs(cred.jwt);
    if (exp && exp - t < EXP_SOON_MS) return;   
    fireAutoReset(d.decision, cfg, cred);
  }
  async function fireAutoReset(decision, cfg, cred) {
    const ep = ++autoSt.inFlightSeq;
    autoSt.inFlight = ep;
    if (!autoSt.idemKey) autoSt.idemKey = crypto.randomUUID();   
    const idemKey = autoSt.idemKey;
    const ctl = new AbortController();
    autoSt.ctl = ctl;
    const kill = setTimeout(() => { try { ctl.abort(); } catch (e) { } }, AUTO_USE_TIMEOUT_MS);
    if (kill && typeof kill.unref === "function") kill.unref();
    try {
      const qBody = await j.http.getJson(AUTO_QUOTA_ORIGIN + QUOTA_PATH, { authorization: cred.oauth }, ctl);
      const qv = normalizeQuotaBody(qBody);
      const rBody = await j.http.getJson(RESET_ORIGIN + RESET_PATH, {
        authorization: /^Bearer\s/i.test(cred.jwt) ? cred.jwt : "Bearer " + cred.jwt,
        "X-Bigmodel-Authorization": cred.oauth,   
        "Bigmodel-Target-Type": "PERSONAL",
      }, ctl);
      const rv = normalizeResetStatus(rBody, now());
      const cfg2 = autoCfgRead();
      const d2 = evaluateAutoReset({
        cfg: cfg2, nowMs: now(), quotaOn: quotaOn(), resetOn: resetOn(),
        quota: { status: "ok", stale: false, credSource: "host", isTeam: false,
          fiveHour: qv && qv.windows ? qv.windows.fiveHour || null : null },
        reset: { status: "ok", stale: false, isTeam: false, hasOauthJwt: true,
          cards: rv.fiveHour || [], lastUsedAt: rv.lastUsedAt || 0 },
        guard: { cooldownUntil: autoSt.cooldownUntil, frozen: autoSt.frozen, inFlight: false },
      });
      if (!d2.ok) {   
        autoSt.lastResult = { ok: false, at: now(), veto: d2.reason };
        arcLog("veto", d2.decision ? d2.decision.percent : null, d2.reason);
        autoSt.idemKey = "";
        autoSt.consecFails = 0;
        if (onUpdate) onUpdate();
        return;
      }
      const cred2 = resolveResetCred(RESET_FAMILIES[0]);   
      if (!cred2 || cred2.decryptFailed || cred2.team || !cred2.oauth || !cred2.jwt || cred2.fingerprint !== cred.fingerprint) {
        autoSt.lastResult = { ok: false, at: now(), veto: "cred_changed" };
        arcLog("veto", null, "cred_changed");
        autoSt.idemKey = "";
        if (onUpdate) onUpdate();
        return;
      }
      const useRes = await j.http.post(RESET_ORIGIN + RESET_USE_PATH, {
        authorization: /^Bearer\s/i.test(cred2.jwt) ? cred2.jwt : "Bearer " + cred2.jwt,
        "X-Bigmodel-Authorization": cred2.oauth,   
        "Bigmodel-Target-Type": "PERSONAL",
        "content-type": "application/json",
      }, ctl, JSON.stringify({ idempotency_key: idemKey, reset_type: "FIVE_HOUR" }));
      if (!useRes || typeof useRes !== "object" || (useRes.code !== 0 && useRes.code !== 200) || useRes.success === false ||
          !useRes.data || typeof useRes.data !== "object" || useRes.data.used !== true) {
        throw qErr("use_rejected", String(useRes && useRes.msg || "invalid use envelope").slice(0, 80), { envelope: useRes || null });
      }
       
      autoSt.cooldownUntil = now() + Math.max(1, cfg2.cooldownMin) * 60000;
      autoSt.consecFails = 0;
      autoSt.nextRetryAt = 0;
      autoSt.idemKey = "";
      autoSt.lastResult = { ok: true, at: now(), resetType: "FIVE_HOUR" };
      const qs = states.get("bigmodel");
      if (qs) qs.nextAt = 0;
      const rs = resetStates.get(RESET_FAMILIES[0].fam);
      if (rs) rs.nextAt = 0;
      tick();
      log("quota auto-reset: 5h reset card used");
        autoSt.pendingOk = arcLog("ok", decision && decision.percent, "", { ce: now() + ((decision && decision.cardRemainMs) || 0), w: "5h", via: decision && decision.via });
        if (autoSt.pendingOk && decision && typeof decision.percent === "number") { autoSt.pendingOk.bf = 100 - decision.percent; arcPersist(); }   
    } catch (e) {
      if (autoSt.disposed) return;
      const cls = classifyAutoUseFailure(e);
      const t = now();
      if (cls === "A") {
        autoSt.frozen = true;
        autoSt.frozenReason = String(e && e.message || "auth").slice(0, 80);
        autoSt.idemKey = "";
        autoSt.nextRetryAt = 0;
        autoSt.lastResult = { ok: false, at: t, frozen: true, reason: autoSt.frozenReason };
        arcLog("freeze", null, autoSt.frozenReason);
      } else if (cls === "B") {
        autoSt.idemKey = "";
        autoSt.consecFails = 0;
        autoSt.nextRetryAt = t + AUTO_RETRY_BASE_MS;
        autoSt.lastResult = { ok: false, at: t, reason: "card_unavailable" };
        arcLog("fail", decision && decision.percent, "B:card_unavailable");
        const qs = states.get("bigmodel");
        if (qs) qs.nextAt = 0;
        const rs = resetStates.get(RESET_FAMILIES[0].fam);
        if (rs) rs.nextAt = 0;   
        tick();
      } else {   
        autoSt.consecFails += 1;
        if (autoSt.consecFails >= AUTO_CONSEC_FAILS_FREEZE) {
          autoSt.frozen = true;
          autoSt.frozenReason = "consecutive failures";
          autoSt.idemKey = "";
          autoSt.nextRetryAt = 0;
        } else {
          autoSt.nextRetryAt = t + (autoSt.consecFails >= 2 ? AUTO_GIVEUP_MS : AUTO_RETRY_BASE_MS);
        }
        autoSt.lastResult = { ok: false, at: t, reason: "network_or_unknown" };
        arcLog("fail", null, "C:" + (e && e.code || "unknown"));
      }
      log("quota auto-reset: use failed", cls, autoSt.lastResult.reason);
    } finally {
      clearTimeout(kill);
      if (autoSt.inFlight === ep) { autoSt.inFlight = 0; autoSt.ctl = null; }
    }
  }
  function autoHighWaterCall() {
    const cfg = autoCfgRead();
    const t = now();
    const q = autoQuotaSnapshot(t);
    const rs = autoResetSnapshot(t);
    const cooldownActive = t < autoSt.cooldownUntil ||
      (rs.lastUsedAt > 0 && t - rs.lastUsedAt < Math.max(1, cfg.cooldownMin) * 60000);
    return autoHighWaterPollMs(cfg, t, q && q.fiveHour ? q.fiveHour.percent : null, rs.cards,
      autoSt.frozen || !!autoSt.inFlight || t < autoSt.nextRetryAt || !rs.hasOauthJwt || rs.isTeam, cooldownActive,
      q && q.fiveHour ? q.fiveHour.resetsAt : null);
  }
  function autoResetView() {
    const cfg = autoCfgRead();
    return { enabled: cfg.enabled === true, frozen: autoSt.frozen,
      frozenReason: autoSt.frozenReason || "", configError: cfg.configError || "",
      cooldownSec: Math.max(0, Math.ceil((autoSt.cooldownUntil - now()) / 1000)),
      



      cfg: cfg.configError ? autoRawCfg() : { min_used_percent: cfg.minUsedPercent,
        max_card_expire_min: cfg.maxCardExpireMin, expire_gate_mode: cfg.expireGateMode, cooldown_min: cfg.cooldownMin, high_water_poll_sec: cfg.highWaterPollSec },
      lastDecision: autoSt.lastDecision, lastResult: autoSt.lastResult, log: autoSt.log.slice() };
  }

  const client = {
    tick,
    refresh() {   
      v2KeyRetryNow();
      const started = tick(true) > 0;
      try { const p = qd.refreshMcpUsage("manual", false); if (p && typeof p.catch === "function") p.catch(() => { }); } catch (e) { }
      return started;
    },
     
    detailRequest(req, io) { return qd.detailRequest(req, io); },
    detailEpoch() { return qd.epochValue(); },   
     
    modelUsageView(sourceId) {
      const st = states.get(String(sourceId || ""));
      if (!st) return null;
      return entryView(st).modelUsage || null;
    },
    resolveModelUsageSource(providerId) {   
      const r = resolvedProviderSource(providerId);
      return r && r.id ? { sourceId: r.id } : null;
    },
    modelUsageGenerationOf(sourceId) {
      const st = states.get(String(sourceId || ""));
      return st ? modelUsageGeneration(st) : "";
    },
    pokeReset,
    pokeHover,   
    

    qianwenSignInStart: () => Promise.resolve({ ok: false, error: "sign-in unavailable" }),
    qianwenSignInState: () => ({ ok: false, error: "sign-in unavailable" }),
    qianwenSignInCancel: () => { },
    refreshSource(id, exact) {   
      const a = adapterOf(id);
      if (!a) return false;
      v2KeyRetryNow();
      let started = false;
      if (exact === true || String(id).indexOf(":") >= 0) {
        const st = states.get(id);
        if (st) started = isolateTick(a, st, true);
      } else {
        for (const st of states.values()) if (adapterOf(st.id) === a) started = isolateTick(a, st, true) || started;
      }
      return started;
    },
    noteProvider(providerId) {
      const p = String(providerId || "");
      if (p === primaryProvider && wantedProviders === null) return;
      wantedProviders = null;
      primaryProvider = p;
      if (!p) { primaryId = ""; primaryCtx = null; return; }
      const r = rememberProvider(p);
      primaryId = r.id;
      primaryCtx = r.ctx || null;
    },
    setProviders(providerIds, pinnedSourceIds) {
      const next = Array.from(new Set((Array.isArray(providerIds) ? providerIds : [])
        .filter((p) => typeof p === "string" && p.length > 0 && p.length <= 160 && !/[\x00-\x1f\x7f]/.test(p))));
      const fixed = new Set((Array.isArray(pinnedSourceIds) ? pinnedSourceIds : [])
        .filter((id) => typeof id === "string" && id.length <= 256 && !/[\x00-\x1f\x7f]/.test(id) &&
          /^[a-z0-9-]+(?::[\s\S]{1,160})?$/.test(id) && adapterOf(id)));
      const fixedSig = JSON.stringify(Array.from(fixed).sort());
      if (fixedSourceSig !== fixedSig) {
        fixedSourceSig = fixedSig;
        fixedSourceIds = fixed;
        rememberFixedSources();
      }
      const ids = new Set();
      for (const p of next) ids.add(rememberProvider(p).id);
      for (const p of Object.keys(byProvider)) if (!next.includes(p)) delete byProvider[p];
      if (!next.includes(primaryProvider)) primaryProvider = next[0] || "";
      primaryId = byProvider[primaryProvider] || "";
      primaryCtx = primaryId ? stateOf(primaryId).ctx : null;
      wantedProviders = next;
      for (const [id, st] of states) {
        if (id.indexOf(":") < 0 || ids.has(id) || fixedContextIds.has(id) || !st.inFlight) continue;
        st.epoch += 1;
        if (st.ctl) st.ctl.abort();
        st.inFlight = null;
      }
    },
    credentialsChanged() {   
      v2KeyRetryNow();
      

      const registered = new Set(Object.keys(byProvider));
      if (primaryProvider) registered.add(primaryProvider);
      


      for (const provider of registered) rememberProvider(provider);
      rememberFixedSources();
      if (primaryProvider) {
        primaryId = byProvider[primaryProvider] || "";
        const st = primaryId ? states.get(primaryId) : null;
        primaryCtx = st ? st.ctx : null;
      }
      activeSet();   
      


      for (const st of states.values()) {
        if (st.nextAt === Infinity || st.status === "not_configured" || (st.cred && st.cred.source === "host")) st.nextAt = 0;
        if (isCircuitOpen(st, now())) st.nextAt = 0;   
      }
      qd.credentialsChanged();
      autoThaw();   
      if (resetGateOpen()) for (const famConf of RESET_FAMILIES) {
        const st = resetStates.get(famConf.fam);
        if (!st) continue;
        if (!syncResetCredential(st, resolveResetCred(famConf)) &&
            (st.nextAt === Infinity || st.status === "not_configured")) st.nextAt = 0;
      }
    },
    noteSnapshotExtras(data) {   
      const prevScnet = extras.scnet;
      Object.assign(extras, data || {});
      if (data && data.scnet !== undefined && JSON.stringify(data.scnet) !== JSON.stringify(prevScnet)) {
        const st = states.get("scnet");
        if (st && (st.status === "no_plan" || st.status === "network_error")) {
          st.status = "idle";
          st.nextAt = 0;   
          st.consecutiveFails = 0;   
          st.circuitUntil = 0;
        }
      }
    },
    view() {
      activeSet();   
      const sources = {};
      for (const [id, st] of states) sources[id] = entryView(st);
      const out = { active: primaryId || "", byProvider: Object.assign({}, byProvider), sources };
      const prim = primaryId ? sources[primaryId] : null;   
      if (prim) Object.assign(out, {
        status: prim.status, reason: prim.reason, providerId: primaryProvider,
        fetchedAt: prim.fetchedAt, stale: prim.stale, error: prim.error,
        level: prim.level, plan: prim.plan, balance: prim.balance,
        windows: prim.windows, tools: prim.tools, models: prim.models, ledger: prim.ledger,
        label: prim.label, kind: prim.kind, subscription: prim.subscription, quotaSummary: prim.quotaSummary,
        tier: prim.tier, circuitOpen: prim.circuitOpen, circuitUntil: prim.circuitUntil, consecutiveFails: prim.consecutiveFails,
      });
       
      if (quotaOn()) { out.toolDetail = qd.toolDetailView(); out.mcpUsage = qd.mcpUsageView(); }
      if (resetGateOpen()) {   
        const t = now(), resets = {};
        for (const famConf of RESET_FAMILIES) {
          const fam = famConf.fam, st = resetStates.get(fam);
          if (!st) continue;
          syncResetCredential(st, resolveResetCred(famConf));
          resets[fam] = Object.assign({
            status: st.status, fetchedAt: st.fetchedAt,
            stale: !!(st.fetchedAt && t - st.fetchedAt > RESET_TTL_MS),
            error: st.lastError, busy: !!st.inFlight,
          }, st.value || {});
        }
        out.resets = resets;
      }
      out.autoReset = autoResetView();   
      return out;
    },
    sourcesConfig() {   
      resetGateOpen();   
      const active = activeSet();
      const list = [];
      for (const a of ADAPTERS) {
        if (a.id === "custom") continue;
        const cfg = (j.secrets.sources || {})[a.id] || {};
        const accounts = Array.from(states.values()).filter((st) => adapterOf(st.id) === a && st.ctx);
        const st = accounts.find((entry) => entry.status === "ok") || accounts[0] || states.get(a.id);
        


        const circuitSt = accounts.reduce((latest, entry) => (
          isCircuitOpen(entry, now()) && (!latest || entry.circuitUntil > latest.circuitUntil) ? entry : latest), null) || st;
        list.push({
          id: a.id, label: a.label, kind: a.kind, defaultOn: a.defaultOn, unverified: !!a.unverified,
           
          tier: a.tier || "experimental",
          active: Array.from(active.keys()).some((key) => adapterOf(key) === a),
          circuitOpen: !!(circuitSt && isCircuitOpen(circuitSt, now())),
          circuitUntil: (circuitSt && circuitSt.circuitUntil) || 0,
          consecutiveFails: (circuitSt && circuitSt.consecutiveFails) || 0,
          enabled: cfg.enabled !== false && (a.defaultOn || cfg.enabled === true),
          credentialFields: a.id === "mimo" ? ["cookie"] : a.id === "volcano" ? ["accessKeyId", "secretAccessKey"] : a.id === "scnet" ? ["planCredits", "planStart"] : (a.id === "anthropic" || a.id === "qianwen") ? ["token"] : ["apiKey"],
          keyConfigured: !!(cfg.apiKey || cfg.cookie || cfg.token || cfg.accessKeyId ||
            accounts.some((entry) => !!entry.cred) || (a.id === "scnet" && num(cfg.planCredits) > 0)),
          keySource: st && st.cred ? st.cred.source : "",
          

          status: cfg.enabled === false ? "disabled" : (st ? st.status : "idle"),
          busy: cfg.enabled !== false && accounts.some((entry) => !!entry.inFlight),
          fetchedAt: st ? st.fetchedAt : 0,
          

          presets: (SOURCE_PRESETS[a.id] || {}).presets,
          keyUrl: (SOURCE_PRESETS[a.id] || {}).keyUrl,
          baseUrl: cfg.baseUrl || "",
        });
      }
      


      const PLAN_FAM_LABEL = { bigmodel: "BigModel Coding Plan", zai: "BigModel Start Plan" };
      for (const [pid, hp] of loadProviderCfg(readFile, customCfgPath, builtinCfgPath)) {
        const fam = apiKeyFamilyOf(pid);
        if (!fam || !PLAN_FAM_LABEL[fam] || !hp || !hp.apiKey) continue;
         
        let host = "";
        try { host = new URL(hp.baseUrl).hostname; } catch (eHost) { continue; }
        if (!FAMILY_HOST_RE[fam] || !FAMILY_HOST_RE[fam].test(host)) continue;
        const native = list.find((x) => x.id === fam);
        if (native) { native.keyConfigured = true; native.planLabel = PLAN_FAM_LABEL[fam]; }
      }
      


      try {
        const hostProviders = loadProviderCfg(readFile, customCfgPath, builtinCfgPath);
        for (const [pid, hp] of hostProviders) {
          if (!hp || !hp.baseUrl || !hp.apiKey) continue;
          const planFam = apiKeyFamilyOf(pid);
          if (planFam && PLAN_FAM_LABEL[planFam]) continue;   
          const id = "custom:" + pid;
          const cfg = (j.secrets.sources || {})[id] || {};
          const st = states.get(id);
          list.push({
            id: id, label: hp.name || pid, kind: "custom", defaultOn: false,
            active: false, circuitOpen: st ? isCircuitOpen(st, now()) : false, circuitUntil: st ? st.circuitUntil : 0,
            consecutiveFails: st ? (st.consecutiveFails || 0) : 0,
            enabled: cfg.enabled === true,
            credentialFields: ["apiKey"],
            keyConfigured: true, keySource: "provider_config",
            status: st ? st.status : "idle", busy: st ? !!st.inFlight : false, fetchedAt: st ? st.fetchedAt : 0,
            presets: [], keyUrl: "", baseUrl: hp.baseUrl || "",
          });
        }
      } catch (eReg) { }
      return list;
    },
    secretsPath,
    dispose() {
      autoSt.disposed = true;
      if (autoSt.ctl) { try { autoSt.ctl.abort(); } catch (e) { } }
      qd.dispose();
      client.disposeQianwenFlow();   
      for (const st of states.values()) {
        if (st.ctl) { try { st.ctl.abort(); } catch (e) { } }
        st.inFlight = null;
      }
      for (const st of resetStates.values()) {
        st.epoch += 1;
        if (st.ctl) { try { st.ctl.abort(); } catch (e) { } }
        st.inFlight = null;
      }
    },
    get _state() { return states.get(primaryId) || states.get("custom") || {}; },   
    _states: states,
    _adapters: ADAPTERS,
  };
  installQianwenFlow(client, j, o);   
  return client;
}

module.exports = {
  createQuotaClient,
  resolveQuotaPaths,
  resolveCustomProvider,
  decryptValue,
  deriveCipherKey,
  hostCredDecrypt,   
  evaluateAutoReset,       
  normalizeAutoResetCfg,
  classifyAutoUseFailure,
  autoHighWaterPollMs,
  makeHostDecryptor,
  setDefaultDecryptCtx,
  ensureDefaultV2Key,
  v2KeyPending,
  v2KeyRetryNow,
  jwtExpMs,
  normalizeQuotaBody,
  buildModelUsagePeriods,      
  modelUsageCapabilities,      
  normalizeMcpUsageBody,       
  normalizeCreditUsageDetail,
  qdSelectToolLimit,
  qdToolSummary,
  createQuotaDetailController,   
  QD_RANGES,
  normalizeZcodeStartBalance,
  normalizeResetStatus,
  normalizeResetList,
  normalizeSubscriptionPlan,
  normalizeSub2api,
  normalizeR4,
  normalizeOllama,
  normalizeStepfun,
  relayQuotaUrls,
  isNoPlanMessage,
  normalizeMimoCookie,
  parseCurrencyAmount,
  collectWindows,
  resolveWanted(providerId) {   
    const p = String(providerId || "");
    if (apiKeyFamilyOf(p)) return { family: apiKeyFamilyOf(p) };
    if (p.indexOf("account:") !== 0) return null;
    const teamFam = teamFamilyOf(p);
    if (teamFam) return { family: teamFam, team: true };
    if (zcodeStartDetectOf(p)) return { family: "zcode-start" };
    if (p.indexOf("account:bigmodel") === 0) return { family: "bigmodel" };
    if (p.indexOf("account:zai") === 0) return { family: "zai" };
    return null;
  },
  TTL_MS,
  TTL_BALANCE_MS,
  CIRCUIT_THRESHOLD,
  CIRCUIT_MS,
  RESET_TTL_MS,
  RESET_LIST_TTL_MS,
  RESET_POKE_GAP_MS,
  HOVER_POKE_GAP_MS,
};
