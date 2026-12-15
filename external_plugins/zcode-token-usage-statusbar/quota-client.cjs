/* 额度客户端（主进程热换模块）v3：多厂商适配器 + 多源调度器。
 * 阶段 3（浮层 v96 线）：BigModel/Z.ai 内置套餐（解密宿主 OAuth 凭据直查 monitor 端点）
 * 之外，新增零配置官方域适配器（MiniMax/Kimi/CommandCode/DeepSeek/OpenRouter/SiliconFlow/
 * Anthropic OAuth/OpenCode Go/R4 Coder/千问/Ollama Cloud/StepFun）与显式配置适配器（Cline/MiMo
 * Cookie/火山 AK-SK/SCNet 账本）；清单仅为沿革，现行注册表以 ADAPTERS 为准。
 *
 * 调度语义：enabled 源全量低频刷新（供 tooltip 分家列全），chip 主显跟随本 pane 会话的
 * 模型归属（primary 源）。每源独立 nextAt/epoch/退避/凭据指纹；凭据只在内存，不落盘、
 * 不进日志与诊断；诊断只记 status/HTTP code/错误摘要；key 只发各适配器声明的域。
 *
 * 凭据发现优先级（契约）：环境变量 → quota-secrets.json（运行目录 0600）→ 自动发现
 * （宿主 provider_config.json 的自定义供应商 key；Anthropic 另读 ~/.claude/.credentials.json）。
 * 源码转写声明：MiniMax/Kimi/CommandCode/Cline/MiMo/火山/SCNet 的端点与字段转写自
 * dsh-cost-meter 与 cc-switch（MIT），其中无真实账号实测的家在适配器上标注 unverified。
 *
 * 输出协议：view() = { active, sources: {id: entry} }；为兼容本版浮层，active 源的
 * 字段同时镜像到顶层（下版移除）。entry 形状与 v96 单源一致（status/windows/tools/
 * models/level/plan/balance/stale/...），balance 扩展 parts[]（赠送/充值拆分）。 */
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ENC_PREFIX = "enc:v1:";
const QUOTA_PATH = "/api/monitor/usage/quota/limit";
const TTL_MS = 5 * 60 * 1000;             // 套餐窗默认（2026-12-05 用户规格 10min→5min 提鲜；原值对齐宿主 usageEntitlementCache）
const TTL_BALANCE_MS = 5 * 60 * 1000;     // 余额默认（2026-12-05 用户规格 15min→5min 与套餐窗同节奏；原 dsh 同款）
const FETCH_TIMEOUT_MS = 10 * 1000;
const BODY_LIMIT = 256 * 1024;
const BACKOFF_MS = [30 * 1000, 2 * 60 * 1000, 10 * 60 * 1000, 10 * 60 * 1000];
const PARSE_BACKOFF_MS = 30 * 60 * 1000;
const NOT_CONFIGURED_RETRY_MS = 60 * 1000;
const EXP_SOON_MS = 2 * 60 * 1000;
const EXP_RETRY_MS = 5 * 60 * 1000;
/* v135 重置卡（coding plan reset opportunity）：独立只读链，不复用 sources 调度器。
 * 与额度 monitor 是两条链——卡是账号级「立即恢复额度池」的核销机会，每张带 expire_at。 */
const RESET_PATH = "/api/v1/coding-plan/reset/status";
const RESET_TTL_MS = 2 * 60 * 1000;       // 稳态轮询（v361 提速：5min→2min，status 是只读查询）
const RESET_LIST_TTL_MS = RESET_TTL_MS;   // 网页列表增强子链与 status 同节奏：徽标张数读 status、tooltip 明细读 list，同轮刷新才对得上；结算同一时刻写 nextAt 与 listFetchedAt 保证 status 到期即 list 到期
const RESET_POKE_GAP_MS = 30 * 1000;      // pokeReset 软强刷最小间隔（visibility/hover 触发防抖）
const HOVER_POKE_GAP_MS = 60 * 1000;      // pokeHover 悬停查看即拉新的事件节流（v616 用户规格：1 分钟内只允许一次；与数据龄无关）
const RESET_PARSE_BACKOFF_MS = 15 * 60 * 1000;

/* ---------- 基础工具 ---------- */
function sha16(v) { return crypto.createHash("sha256").update(String(v)).digest("hex").slice(0, 16); }
function qErr(code, message, extra) {
  return Object.assign(new Error(message), Object.assign({ code }, extra || {}));
}
function clampPct(x) { return Number.isNaN(x) ? 0 : Math.max(0, Math.min(100, x)); }   // NaN→0 防御；±Infinity 按钳制方向处理（超限→100，fail-closed）
/* 团队套餐 id 判定：词边界匹配，含 "team" 子串的普通 id（如假想的 steam-promo）不误判 */
function isTeamProviderId(p) { return /(^|[-:])team([-:]|$)/.test(String(p || "")); }
/* 团队套餐 provider 的规范形 → 所属家族；其余（含近似串）null。 */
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

/* ---------- 宿主凭据解密（enc:v1 / enc:v2 双信封，按宿主语义重写） ---------- */
function deriveSecret(env) {
  const conf = env.ZCODE_CREDENTIAL_SECRET;
  if (conf) return conf;
  let username = "unknown";
  try { username = os.userInfo().username; } catch (e) { /* 拿不到用户名按占位 */ }
  return `zcode-credential-fallback:${os.platform()}:${os.homedir()}:${username}`;
}
function deriveCipherKey(env) { return crypto.createHash("sha256").update(deriveSecret(env)).digest(); }
function decryptV1Value(value, key) {
  if (typeof value !== "string") return value;
  /* 未知 enc: 版本按宿主 legacy 语义拒绝（null）：绝不把密文当明文 token 外发 */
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

/* ---------- v2 信封（宿主 3.18.0）：enc:v2:{os|env}:{keyId24}:{iv.tag.ct} ----------
 * 密钥是 32 字节随机值，OS 源存宿主 OS 凭据库（service "ZCode Credential Encryption"，
 * account=sha256(resolve(credentials.json)).hex），env 源=sha256(受管 secret)。信封内
 * keyId24=sha256(key).hex 前 24 位，解密前先比对指纹：密钥不在/换钥一律 null，绝不跨钥强解。
 * keychain 读取异步而解密调用点全同步：ensureKey() 异步预热缓存，decrypt 同步读缓存；
 * 未热/失配时置 pending 供调度器用 1 秒短重试（区别于真解密失败的 60 秒）。 */
const ENC_V2_PFX = "enc:v2:";
const V2_SERVICE = "ZCode Credential Encryption";
const V2_KEY_RE = /^[A-Za-z0-9_-]{43}$/;   // 32 字节 base64url（无填充）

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

/* 负缓存按 resourcesDir 分桶：一次空 dir/失败探测不再拖累其它目录（热换重建前的自愈路径） */
const hostKeyringByDir = new Map();
function loadHostKeyring(resourcesDir) {
  const dir = String(resourcesDir || "");
  if (!dir) return null;
  if (hostKeyringByDir.has(dir)) return hostKeyringByDir.get(dir);
  let mod = null;
  const tries = [];
  /* asar 内 wrapper（Electron fs 透传把 .node 指到 unpacked）；直接 require 失败不影响后续 */
  tries.push(() => require(path.join(dir, "app.asar", "node_modules", "@napi-rs", "keyring")));
  try {   // unpacked 原生 .node 兜底：扫描 @napi-rs/keyring-<triple> 目录
    const scope = path.join(dir, "app.asar.unpacked", "node_modules", "@napi-rs");
    for (const name of fs.readdirSync(scope)) {
      if (!/^keyring-/.test(name)) continue;
      const pdir = path.join(scope, name);
      for (const f of fs.readdirSync(pdir)) {
        if (f.endsWith(".node")) tries.push(((p, f2) => () => require(path.join(p, f2)))(pdir, f));
      }
    }
  } catch (e) { /* 无 unpacked 目录/受限读取 */ }
  for (const t of tries) {
    try {
      const m = t();
      if (m && (m.AsyncEntry || m.Entry)) { mod = m; break; }
    } catch (e) { /* 下一候选 */ }
  }
  hostKeyringByDir.set(dir, mod);
  return mod;
}

/* 受管 secret（v2:env 源）：镜像宿主 resolveManagedSecret——ZCODE_CREDENTIAL_SECRET env
 * → ZCODE_CREDENTIAL_SECRET_FILE env 指向的文件（不校验权限位，内容 32–4096 字节在 ensureV2Key 判）
 * → 凭据同目录 credential-secret（宿主在无 os 标记时以它派生 env 源：headless 部署靠它；常规文件、
 *   非 win32 须仅属主可读写、32–4096 字节）。前两者同设按配置错误处理（宿主同款 throw）。 */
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
    } catch (e) { /* 无固定路径文件或不可读：按未配置 */ }
  }
  return null;
}

async function ensureV2Key(ctx, force) {
  const cur = ctx.cache.get(ctx.credsPath) || null;
  if (cur && !force) return cur;   // 已热：不重读 keychain/secret（换钥由 decrypt 侧 keyId 失配限频 force 重读）
  if (ctx.keyFailedAt && Date.now() - ctx.keyFailedAt < 60000) return cur;   // 失败冷却：keychain 缺失时不做 1 秒风暴重试
  ctx.lastError = "";   // 只反映最近一次尝试，不跨调用短路
  const env = ctx.env || process.env;
  let secret = readManagedSecret(ctx), source = "";
  if (ctx.lastError) { ctx.keyFailedAt = ctx.retryNow ? 0 : Date.now(); ctx.retryNow = false; return cur; }   // 受管 secret 配置错误：与 keychain 失败同冷却
  let key;
  if (secret !== null) {
    /* 宿主 X1n：env 源密钥 = sha256(受管 secret) 原始 32 字节，对 secret 无 base64url 形状要求；
     * 文件路径的宿主校验是内容 32–4096 字节。 */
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
  ctx.cache.set(ctx.credsPath, ent);   // 重读成功才覆盖：失败路径不清旧钥（旧条目继续可解）
  ctx.lastError = "";
  ctx.keyFailedAt = 0;
  ctx.retryNow = false;   // 成功路径同样消费越窗意图：不留着把下一次无关失败放行出冷却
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
    keyringMod: o.keyringMod,   // undefined=自动探测；null/对象=显式指定（测试注入）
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
      /* 缓存钥与信封不符（宿主换钥/残留旧条目）：不清缓存（重读失败会把仍可解的条目一起打死，
       * 整桶最长 60 秒不可用），限频 force 重读自愈 */
      const now = Date.now();
      /* force 重读与失败冷却共用一条 60 秒节拍：失配限频与失败冷却**都**过期才发 force（盖新
       * 戳），pending 置位让调度器 1 秒短重试接住——「先失败后换钥」的序列在冷却过期的下一拍
       * 即自愈（约 61 秒），而冷却期内不发（防 1 秒风暴，上游防风暴语义保留）。 */
      const mismatchDue = !ctx.mismatchAt || now - ctx.mismatchAt >= 60000;
      const cooldownDue = !ctx.keyFailedAt || now - ctx.keyFailedAt >= 60000;
      if (mismatchDue && cooldownDue) {
        ctx.mismatchAt = now;
        ctx.keyFailedAt = 0;
        try { void ensureKey(true); } catch (e) { /* 同步段不抛 */ }
        ctx.pending = 1;
      }
      return null;
    }
    return openV2Seal(parts[2], ent.key);
  }
  return { ctx, ensureKey, decrypt, keyPending: () => !!ctx.pending };
}

/* 导出的 decryptValue 分发器：v2 信封走缺省宿主解密器（调用方无需感知上下文与缓存），
 * v1/明文维持原 (value, key) 语义。客户端装配时 setDefaultDecryptCtx 绑定真实路径。 */
let defaultDec = makeHostDecryptor({ env: process.env });
function setDefaultDecryptCtx(opts) { defaultDec = makeHostDecryptor(opts || {}); }
function ensureDefaultV2Key() { return defaultDec.ensureKey(); }
function v2KeyPending() { return defaultDec.keyPending(); }
/* 用户显式动作（chip 立即刷新/凭据变更/拉取模型点击）越过 v2 密钥的失败冷却与失配限频，
 * 对齐「点击立即刷新绕过一切间隔与冻结」；在途读取稍后失败时不开新冷却窗。 */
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

/* ---------- 宿主 3.18+ 新式登录态键回退（issue #391） ----------
 * 旧平铺键 oauth:{fam}:access_token 在新式登录态下可能整键缺席：业务 token 改存
 * oauth:linked_bigmodel（信封→JSON {userId,customerId,accessToken}，实测直查 monitor 200；
 * JWT 无 exp 走「无 exp 跳过临期守卫」语义）或 oauth:zai_cn:access_token（信封→token 本体，
 * 与旧键同构、键名带地区后缀；issue 的 401 对照是 bigmodel 端点，不代表 api.z.ai 不认）。
 * 旧键优先，缺失或空串才回退；指纹跟随实际命中的信封（宿主换发自动重拉）；
 * 回退信封解不出可用 token（非 JSON/字段缺失）按 decryptFailed 降级，零请求。
 * zcodejwttoken / oauth:active_provider 不是额度端点认的业务 token（实测 401），不作回退。
 * decrypt 可注入（issue #393）：model-puller 传自己的注入闭包（生产形态=同款分发器，
 * 测试 stub 由此进入）；缺省用本模块分发器，键序/字段提取逻辑单一。 */
const HOST_ALT_CRED_KEYS = {
  bigmodel: [{ key: "oauth:linked_bigmodel", field: "accessToken" }],
  zai: [{ key: "oauth:zai_cn:access_token" }],
};
/* altFirst（2026-12-10，宿主 4.x 登录态停更现场）：旧键在场但 token 已被服务端判死
 * （monitor 实测 HTTP 200 + {"code":401,"msg":"登录状态已过期"}，宿主把刷新后的登录态
 * 写 linked 键、旧键不再更新，重启也不恢复）。键的死活只有服务端能判，故查询链遇业务
 * auth 失败时按 altFirst=true 重解一次：新式键优先，缺席/空串回落旧键；返回带 key
 * （实际命中的键名）供调用方识别来源与记忆偏好。默认 false 维持 issue #391 旧键优先。 */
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
  if (!enc) return null;   // 旧键与新式键均缺席：未配置
  const dec = typeof decrypt === "function" ? decrypt : decryptValue;
  let token = dec(enc, deriveCipherKey(env));
  if (token && field) {
    try {
      const obj = JSON.parse(token);
      token = typeof obj[field] === "string" && obj[field] ? obj[field] : null;
    } catch (e) { token = null; }
  }
  return { token: token || null, enc, key: usedKey };   // token null = decryptFailed 语义（信封在但取不出可用 token）
}

/* ---------- BigModel/Z.ai monitor 归一化（v96 口径不变） ---------- */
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
/* 业务信封的登录态失效（2026-12-10 现场实测：HTTP 200 + {"code":401,"msg":"登录状态已过期"}，
 * 旧分类 network_error 让 tooltip 显示「网络错误」误导排障方向，且短退避反复打）。判定取
 * 业务 code（信封 code 字段沿用 HTTP 语义）+ 常见 msg 关键词双通道，宽严与 isNoPlanMessage
 * 同风格（命中才改判，其余业务错误维持 network_error 退避）。 */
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
  const toolLimits = [];   // 套餐额度消耗明细：TIME_LIMIT 原始条目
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
    /* 周期引擎（A03 additive）：unit 原样透出；classified=是否按 unit 归类（false=unclassified
     * 兜底塞入，周期长度未证实）。落位时才打标：未落位的条目不进 windows，无需标记。 */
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
/* Start Plan（ZCode 免费档，如 1024 Dev Day）归一化：zcode.z.ai billing/balance 的
 * plans[]（权益/订阅）+ balances[]（按模型分桶的 one_time 发放池）。过期判定与宿主
 * 3.16.3 实测行为同款（符号随版本轮换）：status=active 但 ends_at 已过（按 server_time
 * 时钟）就地改判过期；过期 plan 关联的桶一并过滤。只聚合 meter=model_usage 桶（当前
 * 接口只发放模型用量）；percent 自算（原始 units，比服务端整数百分比更准）。resetsAt
 * 语义是「到期」不是周期重置。 */
function zcodeStartTs(v) {
  const n = typeof v === "number" && isFinite(v) && v > 0 ? (v < 1e12 ? v * 1000 : v) : 0;
  return n || null;
}
function zcodeStartStamp(ms) {   // 展示契约 yyyy-MM-dd HH:mm（本地时区，同 overlay qTime）
  const d = new Date(ms);
  const pad = (n) => (n < 10 ? "0" : "") + n;
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
}
function normalizeZcodeStartBalance(body, nowMs) {
  if (!body || typeof body !== "object") throw qErr("parse_error", "non-object body");
  /* 错误信封判定（实测形状）：balance 端点失败时只带 code/msg（如 3001 parameter
   * error），没有 success:false 字段。code 非 0/200 或 success===false 一律按业务错误
   * 退避（network_error），未知业务码不作 no_plan 猜测——无套餐的结构信号是 code 0
   * 且 plans 无 active 项。 */
  if (body.success === false || (body.code !== undefined && body.code !== 0 && body.code !== 200)) {
    throw qErr("network_error", "business error: " + String(body.msg || "").slice(0, 80));
  }
  const data = body.data;
  if (!data || typeof data !== "object") throw qErr("parse_error", "missing data");
  const serverMs = zcodeStartTs(data.server_time);   // 秒/毫秒自适应（与 resetOf/zcodeStartTs 同款，防端点单位变化后全量误判过期）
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
    if (expiresAt && expiresAt <= t) continue;   // 已到期死桶不计入聚合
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
    /* 只出百分比与到期：tooltip 窗口行的金额明细是货币格式（quotaBalanceText），
     * token 绝对量进去会变成 500000000.00；宿主 tooltip 同样只展示百分比。 */
    windows.plan = {
      percent: Math.round(clampPct((sumOf("used") / totalAll) * 100) * 10) / 10,   // 服务端超耗时钳 100，与其余归一化路径同款
      resetsAt: expiresMax || null,
      expires: true,   // one_time 发放池：到期语义，渲染端按此切「到期」文案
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
/* ---------- 重置卡（reset opportunity）归一化 ----------
 * 宿主 packages/services bigmodelUsageQuotaProvider 的 reset status schema 转写：
 * 信封 { code: 0, data: { available_five_hour_resets: [{expire_at}], available_week_resets: [...],
 * latest_*_reset_history, has_unread_history } }。只采信两个机会数组（白名单字段
 * expire_at）；秒/毫秒自适应，保留最近七天过期及未来的记录，统计仅含严格未过期卡。
 * 数组及其中每条正有限数字时间戳均须合法；都为空数组是合法零卡。绝不调用领取端点。 */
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
  /* 服务端「上次核销」事实（latest_five_hour_reset_history.used_at，秒/毫秒自适应）：
   * 自动核销链的服务端冷却锚点；缺失/非法为 0。 */
  const hist = data.latest_five_hour_reset_history;
  const lastUsedAt = hist && typeof hist === "object" ? resetExpireMs(hist.used_at) : null;
  return {
    fiveHour, week,
    count: valid.length,
    expireAt: valid.length ? Math.min(...valid.map((card) => card.expireAt)) : 0,
    lastUsedAt: lastUsedAt || 0,
  };
}
/* 网页控制台的同族列表端点（bigmodel.cn /api/biz/customer-package-reset/list，实测宿主
 * OAuth 裸 authorization 可查，与 subscription 同款头；ZCode 桌面客户端未引用此端点）。
 * 只用于补充「未使用或近 7 天已过期」的逐卡列表与上次重置时间（status 端点没有过期历史）。
 * 信封 code 0/200；形状不符返回 null（可选数据静默降级，绝不拖累 status 主链），不抛错。 */
function normalizeResetList(body, nowMs) {
  if (!body || typeof body !== "object") return null;
  if ((body.code !== 0 && body.code !== 200) || body.success === false) return null;
  const data = body.data;
  if (!data || typeof data !== "object" || !Array.isArray(data.fiveHourResets) || !Array.isArray(data.weekResets)) return null;
  const t = typeof nowMs === "number" && isFinite(nowMs) ? nowMs : Date.now();
  /* 逐卡白名单：expireTime（服务端 UTC+8）+ grantType + available；过期超 7 天丢弃。
   * grantType 是行首展示值（用户规格 2026-10-28），列表端点有而 status 没有。 */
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
/* 订阅周期字段语义（与宿主 bigmodelUsageQuotaMapper.pickCurrentSubscriptionExpireTime 语义对齐且更严）：
 * - nextRenewTime：非自动续费=当前权益结束日；自动续费=下次扣费日（不是最终到期）。
 *   接受纯日期与宿主同款日期时间（空格/T 分隔、可选秒、Z 或 ±hh:mm 偏移；无偏移按
 *   服务端 UTC+8 解释）。
 * - valid 区间可能超前一个计费周期（issue：年度套餐显示 2028-03-14），只有包含
 *   "当前时刻"的区间才能作为权益边界回退；端点带时刻按精确时刻比较（续费日当天
 *   10:00 前未来区间不算生效），仅日期端点按服务端日历日左闭右开；未来/过期/反转/
 *   非法日历或非法时刻（25:99 等）一律整段不采信。
 * - 仅日期的续费边界覆盖整个服务端日：续费日当天上午不清除当前权益显示；
 *   带时刻的续费边界在时刻过后按陈旧数据处理（隐藏日期，不显示下一年）。
 * - currentRenewTime 是当前周期起点；缺失或非法时不暴露，不用未来 valid 起点冒充。 */
const SUB_TZ_OFFSET_MS = 8 * 3600 * 1000;   // BigModel 服务端日历 Asia/Shanghai
function serviceDayMs(day, endExclusive) {
  const y = Number(day.slice(0, 4)), mo = Number(day.slice(5, 7));
  const d = Number(day.slice(8, 10)) + (endExclusive ? 1 : 0);
  return Date.UTC(y, mo - 1, d) - SUB_TZ_OFFSET_MS;   // 服务端日的 00:00（endExclusive=次日 00:00）
}
/* 解析单个订阅时间值 → { day, at }；at=精确时刻 ms（值带时刻时），纯日期为 null。
 * 形状/日历/时刻任一非法返回 null（整值拒绝）。 */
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
  if (m[7] === undefined) at -= SUB_TZ_OFFSET_MS;   // 无偏移：服务端时区
  else if (m[7] !== "Z") {
    const offsetHour = Number(m[7].slice(1, 3)), offsetMinute = Number(m[7].slice(-2));
    // ISO 8601：分钟 00-59，小时上限 ±14:00；超界偏移视同非法值
    if (offsetMinute > 59 || offsetHour > 14 || (offsetHour === 14 && offsetMinute > 0)) return null;
    at += (m[7][0] === "+" ? -1 : 1) * (offsetHour * 60 + offsetMinute) * 60000;
  }
  return { day: day, at: at };
}
function parseValidPeriod(value, now) {
  if (typeof value !== "string") return null;
  /* 时刻 token 吸收时偏移必须带冒号（±hh:mm）：免冒号变体会把紧随的下一个日期
   * （"16:28:31-2027-02-28"）误吞成偏移。 */
  const tokens = value.match(/\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})?)?/g);
  if (!tokens || tokens.length < 2) return null;
  const start = subscriptionTimestamp(tokens[0]);
  const end = subscriptionTimestamp(tokens[tokens.length - 1]);
  if (!start || !end || start.day > end.day) return null;
  const startMs = start.at != null ? start.at : serviceDayMs(start.day, false);
  const endMs = end.at != null ? end.at : serviceDayMs(end.day, false);   // 仅日期末端：日粒度右开
  /* startMs（A03 additive）：周期引擎订阅 Tab 的精确起点（服务端日历 Asia/Shanghai） */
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
  /* 续费边界时刻：带时刻按精确时刻；纯日期覆盖整个服务端日（当天上午仍属当前权益，
   * 服务端 10:00 扣费惯例下不到时刻不清除；时刻已过=陈旧行，不采信）。 */
  const renewBoundary = nextRenew && (nextRenew.at != null ? nextRenew.at : serviceDayMs(nextRenew.day, true)) > now
    ? nextRenew : null;
  /* 周期引擎（A03 additive）：精确时刻透出。renewBoundaryMs=续费边界毫秒（纯日期按服务端
   * 日右开）；validStartMs=当前周期起点毫秒（仅 validStart 已给出时才有）。缺失不给键。 */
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
      out.renewAt = renewBoundary.day;   // 自动续费：下次扣费日，不声称最终到期
    } else {
      out.validEnd = renewBoundary.day;   // 非自动续费：nextRenewTime 即当前权益结束日
    }
    return out;
  }
  if (valid && valid.current) {
    out.validStart = valid.start;
    if (valid.startMs != null) out.validStartMs = valid.startMs;
    if (!autoRenew) out.validEnd = valid.end;
    else out.periodEnd = valid.end;   // 自动续费且无有效扣费日：仅记录当前周期末端
  }
  return out;
}

/* ---------- 余额工具 ---------- */
/* "CNY 110.00" / "¥110.00" / "$12.5" / 110.5 → {amount, currency}；解析不了返回 null */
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
/* 通用窗口行收集：[{period|type, percentUsed|percent|utilization|usage_percentage, resetsAt|reset_at|resets_at|resetTime}] */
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
    // usage_percentage（ZenMux 0-1 已用小数）：仅在前面字段都缺失时兜底，>1 视作已是百分数
    if (pct == null && e.usage_percentage != null) pct = e.usage_percentage <= 1 ? e.usage_percentage * 100 : e.usage_percentage;
    if (pct == null || !isFinite(pct) || pct < 0) continue;
    out[name] = { percent: Math.round(clampPct(pct) * 10) / 10, resetsAt: resetOf(e.resetsAt != null ? e.resetsAt : (e.resets_at != null ? e.resets_at : e.resetTime)) };
  }
  return out;
}

/* ---------- 宿主路径与供应商配置（builtin → personal） ---------- */
function resolveQuotaPaths(opts) {
  const o = opts || {}, env = o.env || process.env;
  const home = o.defaultHome || os.homedir();
  // 可独立注入 win32；非 Windows 测试/诊断也不能把 D:\\... 当 POSIX 相对路径。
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
  // Runtime builtin 文件由宿主按版本/endpoint 选择，不能扫描或猜测其它缓存副本。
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
  /* ino/dev + birthtime 进 stamp：Windows 文件隧道化下 15 秒内同名重建复用原 birthtime、同 mtime/size
   * 重建时旧 stamp 可逐位相同，文件实例 ID（ino/dev）重建必变；Linux（ext4 等）反向——刚释放的 inode
   * 会被立即复用，ino/dev 逐位相同，此时只有重建文件的 birthtime 能判别（Windows 隧道化 btime 复用、
   * Linux 复用 inode 时 btime 必新，两组正交互补；同 model-puller.readTemplateRules 纪律）。 */
  try { stamp = JSON.stringify(paths.map((p) => { const s = fs.statSync(p); return [p, s.mtimeMs, s.size, s.ino, s.dev, s.birthtimeMs]; })); }
  catch (e) { providerCfgCache = null; /* stat 失败仍现读，并撤销旧缓存，避免同时间戳重建后复活旧 key */ }
  if (stamp !== null && providerCfgCache && providerCfgCache.stamp === stamp && providerCfgCache.readFile === readFile2) {
    return providerCfgCache.byId;
  }
  const templates = new Map();
  const rules = new Map();
  for (const p of paths) {
    try {
      const d = readFile2(p);
      const pcr = (d.config || {}).providerConfigRules || {};
      /* Array.isArray 守卫：真值非数组的 templateRules 不能连累同文件 providerRules（基线行为） */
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
    } catch (e) { /* 损坏/缺失按无配置处理 */ }
  }
  const byId = new Map();
  for (const [id, cfg] of rules) {
    /* 模板创建的供应商（个人配置不含 baseUrl）从内置 templateRules 回填
     * baseUrl/access；显式配置仍优先，显式空串 baseUrl 按未填处理回落模板。 */
    const tpl = cfg.templateId ? templates.get(cfg.templateId) : null;
    const api = Object.assign({}, tpl && tpl.api, cfg.api);
    const access = Object.assign({}, tpl && tpl.access, cfg.access);
    if (!api.baseUrl && tpl && tpl.api) api.baseUrl = tpl.api.baseUrl;
    /* enc: 形态是宿主加密信封（或误贴的密文），不是可用凭据：按未配置处理、绝不随请求外发
     * （与 model-puller 规则路径同闸）。宿主 schema 是 z.string() 不 trim，先 trim 再判。 */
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

/* apiKey 模式的 BigModel/Z.ai 连接（provider bigmodel-api[-N] / zai-api[-N]）：额度端点与 OAuth 同属账号池，
 * 凭据取 provider_config 里同家族的 key，编码套餐 key（access.type 以 coding-plan-api-key 结尾）优先，
 * 其次当前 provider 自身，再其次同家族首个非空 key。baseUrl 若显式配置必须落在官方域，
 * 否则视为指向第三方中转的同名 provider，绝不把它的 key 发往官方域。 */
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

/* ---------- 适配器注册表 ----------
 * 契约：{id, label, kind, envKeys[], defaultOn, unverified?, tier,
 *   detect(j, providerId) → ctx|null   （providerId 驱动的零配置发现；返回 null=不命中）
 *   resolveCred(j, ctx) → {token|cookie|ak|sk|none, fingerprint, source} | null | {decryptFailed}
 *   fetchOne(j, ctx, cred, ctl) → value | {noPlan:true}   （抛 qErr 分类错误）}
 * j = {env, now, fetchImpl, readFile, secrets, customCfgPath, customProviderOf, log, http} */
/* tier = 证据等级（specs/quota-tier-circuit-breaker.md，依据见 docs/quota-support-audit.md）：
 *   "verified" = Tier 1，真账号实测；"experimental" = Tier 2，仅夹具/源码证据、未真账号实测。
 * tier 不是功能开关：Tier 2 适配器照常解析、照常展示，只在 ⚙ 面板带一枚中性徽标；它与既有
 * unverified 标记并存，tier 是面向调度与展示的唯一等级字段。改等级先补证据再改表。
 * defaultOn 只影响「凭据存在即自动激活」（仅 env 或 quota-secrets.json 填了 key）：false 的适配器
 * 须用户在 ⚙ 面板显式打开；primary 解析命中与显式 enabled:true 不受它影响。 */
const ADAPTERS = [];

/* --- BigModel / Z.ai 内置套餐（主链，v96 同款） --- */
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
      /* 旧平铺键缺席回退新式登录态键（issue #391）；判死后按实例偏好 altFirst
       * （2026-12-10 宿主 4.x 现场见 fetchOne failover 注释；偏好存 j.altPreferredFams，
       * ADAPTERS 是模块级单例、闭包变量会跨 createQuotaClient 实例泄漏，不能放这里）。 */
      const altFirst = !!(j.altPreferredFams && j.altPreferredFams.has(fam));
      const hit = hostCredDecrypt(raw, fam, conf.credKey, j.env, undefined, altFirst);
      if (!hit) return null;
      /* 指纹并上新式键信封（每日巡检 WDA-208）：auth_failed 的冻结按「凭据指纹没变」判定，而宿主 4.x 只刷新
       * 新式键、旧键停更——双键同轮俱死后若指纹只含旧键，宿主刷新多少次都不解冻，只能手动强刷或重启。
       * 并进来之后任一键被刷新都会解冻重查，下一拍的回退随即命中新式键；没有新式键的家族指纹不变。
       * 解密失败那条不走这里：它按「未配置」自己的节拍重试，不靠指纹解冻。 */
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
        /* 订阅元数据与额度并行（仅 bigmodel）；失败静默降级不拖累额度 */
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
        /* 旧键 token 被服务端判登录态失效（HTTP 200 + code 401「登录状态已过期」实测现场）：
         * 宿主 4.x 把刷新后的登录态写 oauth:linked_bigmodel、旧键停更，重启也不恢复——键的死活
         * 只有服务端能判，这里按 auth_failed 改用新式键重试一次（仅宿主凭据主键、非团队链），
         * 命中即把家族记入实例偏好（j.altPreferredFams；指纹随之变化，调度器自动解冻退避），
         * 后续 resolveCred 直接读新式键——宿主刷新写新式键，跟随始终是活 token。
         * 新式键也失败则原错误照抛。 */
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

/* --- 团队套餐（GLM Coding Plan team，配方转写自 magpie zcode_team.go，MIT） ---
 * 成员账号与个人套餐同端点服务，但鉴权用业务登录 token（oauth:{fam}:access_token）、
 * 必须带团队头 Bigmodel-Organization/Bigmodel-Project，配额走 ?type=2
 * （CREDIT_LIMIT unit3=5 小时、unit6=周，TIME_LIMIT=MCP 月度工具调用、不阻断模型）。
 * 选择读 setting.json（恒在 HOME/.zcode/v2，不随 dataBaseDir 迁移）：
 * providerFamilyConnectionSelections[fam]={kind:"team-coding-plan",organizationId,projectId}；
 * legacy modelProviderFamilySelectedKeys[fam]="team-plan:builtin:{fam}-coding-plan:{org}:{project}"
 * （org/project 各段 URL 编码）。无选择=未切团队：fail-closed 不发请求。BigModel 家族里
 * 业务 token 与 zcodejwttoken 解密相同视为陈旧令牌，跳过（ZCode 也不会用它，magpie 同款）。 */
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
/* 团队 PAT（项目访问令牌）交换链——宿主 ProjectAccessTokenClient 同款只读子集：
 * ① getCustomerInfo（裸业务 token）校验 org/project 存在；
 * ② api_keys 列表（裸业务 token + 团队头）找 name=zcode-team-api-key 且 keyType=2 的条目
 *    （缺条目不创建——宿主在 App 内切换团队套餐时自建，本插件只读）；
 * ③ POST api_keys/{id}/access_tokens（Bearer 业务 token，body clientType/clientVersion）
 *    → 项目级短期 PAT，用作 monitor?type=2 的 authorization（裸头，不套 Bearer）。
 *    {id} 就是条目的 apiKey 字段（线上条目没有 apiKeyId；宿主 ProjectAccessTokenClient 同款，
 *    issue #481）。
 * PAT 按 fam|org|project 缓存到过期前 2 分钟；密钥 ID 稳定一并缓存。链上任一环节失败
 * 按既有分类抛出（auth_failed/unsupported/network_error…），fail-closed 零请求降级。 */
const TEAM_PAT_REFRESH_LEAD = 120 * 1000;
const TEAM_PAT_CLIENT = { clientType: "zcode", clientVersion: "3.18.0" };
const teamPatCache = new Map();   // fam|org|project → { pat, expiresAt(ms), apiKey }
function teamPatCacheGet(key, now) {
  const c = teamPatCache.get(key);
  if (c && c.expiresAt - TEAM_PAT_REFRESH_LEAD > now) return c;
  return null;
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
  /* ① org/project 存在性（裸业务 token，不套 Bearer——宿主 getCustomerInfo 同款） */
  const info = await j.http.getJson(bizOrigin + "/api/biz/customer/getCustomerInfo",
    { authorization: loginToken }, ctl);
  const orgs = info && info.data && Array.isArray(info.data.organizations) ? info.data.organizations : [];
  const orgHit = orgs.some((o) => o && o.organizationId === sel.org &&
    Array.isArray(o.projects) && o.projects.some((pj) => pj && pj.projectId === sel.project));
  if (!orgHit) throw qErr("unsupported", "team project unavailable");
  /* ② api_keys 列表找 keyType=2 团队条目（只读，不创建——创建属宿主 App 内切换行为） */
  const keysUrl = bizOrigin + "/api/biz/v1/organization/" + encodeURIComponent(sel.org) +
    "/projects/" + encodeURIComponent(sel.project) + "/api_keys";
  const keys = await j.http.getJson(keysUrl, { authorization: loginToken, ...teamHeaders }, ctl);
  const keyList = keys && keys.data && Array.isArray(keys.data) ? keys.data : [];
  const teamKey = keyList.find((k) => k && k.name === "zcode-team-api-key" &&
    k.keyType === 2 && typeof k.apiKey === "string" && k.apiKey.trim());
  if (!teamKey) throw qErr("unsupported", "team api key missing");
  /* 密钥 ID 就是条目的 apiKey（issue #481）；`.` 与 `..` 是路径段保留写法——URL 规范化会吃掉上一级
   * 路径段（同源内，仍不该发），按没有团队密钥处理 */
  const teamKeyId = teamKey.apiKey.trim();
  if (teamKeyId === "." || teamKeyId === "..") throw qErr("unsupported", "team api key missing");
  /* ③ PAT 签发（Bearer 业务 token；429/5xx 一次重试，与宿主 MAX_TOKEN_ISSUE_ATTEMPTS 对齐） */
  let raw = null, lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      raw = await j.http.post(keysUrl + "/" + encodeURIComponent(teamKeyId) + "/access_tokens", {
        authorization: "Bearer " + loginToken,
        "content-type": "application/json",
      }, ctl);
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
  /* issue #481（线上样本来自报告者抓包）：expiresAt 是秒级时间戳（与 expiresIn 同单位）——< 1e12
   * 视为秒换成毫秒，再与毫秒时钟比较（此前秒级值直接比较，缓存永不命中、每轮都重签 PAT）。
   * 离谱值按缺失处理，否则 PAT 会被永久缓存：非有限值，换算后距今超过 7 天的 expiresAt，以及
   * 折算超过 7 天的 expiresIn；已过期的 expiresAt 原样保留。 */
  const maxTtlMs = 7 * 24 * 3600 * 1000;
  /* 时钟在三步往返之后重取（函数开头的 now 只服务缓存命中判断）：有效期恰好 7 天的 PAT 不因往返
   * 耗时被判成离谱值；增强链同样是在响应之后才取时钟 */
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
  const teamBearer = teamFam === "zai";   // BigModel 业务 token 裸 Authorization，Z.ai 走 Bearer
  const teamCredKey = teamFam === "bigmodel" ? "oauth:bigmodel:access_token" : "oauth:zai:access_token";
  ADAPTERS.push({
    id: teamFam + "-team", label: teamFam === "bigmodel" ? "BigModel 团队套餐" : "Z.ai 团队套餐", kind: "plan", defaultOn: false, tier: "experimental", envKeys: [],
    detect(j, providerId) { return teamFamilyOf(providerId) === teamFam ? { family: teamFam, team: true } : null; },
    resolveCred(j, ctx) {
      const sel = teamSelectionOf(j, teamFam);
      if (!sel) return null;   // 未切到团队套餐：按未配置 fail-closed
      let raw = null;
      try { raw = j.readFile(j.credsPath); } catch (e) { return null; }
      const hit = hostCredDecrypt(raw, teamFam, teamCredKey, j.env);   // 旧平铺键缺席回退新式登录态键（issue #391）
      if (!hit) return null;
      const enc = hit.enc;
      const token = hit.token;
      if (!token) return { decryptFailed: true, fingerprint: "host:" + sha16(enc) };
      if (teamFam === "bigmodel") {
        const jwtEnc = raw["zcodejwttoken"];
        if (typeof jwtEnc === "string" && jwtEnc) {
          const jwt = decryptValue(jwtEnc, deriveCipherKey(j.env));
          if (jwt && jwt.trim() === token.trim()) return null;   // 陈旧业务令牌：ZCode 也不会用
        }
      }
      return { token: token.trim(), fingerprint: "team:" + sha16(JSON.stringify([teamFam, sel.org, sel.project, enc])),
               source: "host", team: { org: sel.org, project: sel.project } };
    },
    async fetchOne(j, ctx, cred, ctl) {
      /* monitor 鉴权=项目 PAT（宿主 resolveAccountTeamPlanRuntimeMaterial 同款）；
       * 业务 token 只用于换 PAT。 */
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
/* --- ZCode Start Plan（免费档发放池：zcode.z.ai 账号级权益，OAuth zcodejwttoken 零配置） ---
 * 与 coding plan 是两条独立链：monitor/subscription 只返回编码套餐订阅，Start Plan 的
 * 权益/额度只在 zcode-plan billing/balance（宿主 getStartPlanSnapshot 同源端点）。
 * 鉴权必须用 zcodejwttoken（OAuth access_token 实测 401），且必须带 X-Device-Mid
 * （缺头实测 HTTP 400 code 3001 parameter error）；app_version 参数实测可省略。
 * bigmodel/zai 两个家族的 start-plan 走同一端点同一凭据键；zai 侧未实测真实账号。 */
const ZCODE_START_BALANCE_URL = "https://zcode.z.ai/api/v1/zcode-plan/billing/balance";
function zcodeStartDetectOf(providerId) {
  return providerId.indexOf("account:bigmodel-start-plan") === 0 || providerId.indexOf("account:zai-start-plan") === 0;
}
function readZcodeDeviceMid(j) {   // 宿主设备号：与 credentials.json 同目录的遥测状态文件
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
    if (!deviceMid) return null;   // 缺设备号必被服务端 3001 拒：fail-closed 不发请求
    return { token, deviceMid, fingerprint: sha16(JSON.stringify([token, deviceMid])), source };   // 定界拼接防 "|" 歧义撞指纹
  },
  async fetchOne(j, ctx, cred, ctl) {
    const body = await j.http.getJson(ZCODE_START_BALANCE_URL,
      { authorization: "Bearer " + cred.token, "X-Device-Mid": cred.deviceMid }, ctl);
    return normalizeZcodeStartBalance(body, j.now());
  },
});

/* --- MiniMax Token Plan（零配置：api.minimaxi.com/.cn/.io 自定义供应商；可信域可配） --- */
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
    const trusted = host === "api.minimaxi.com" || host === "api.minimax.cn" || host === "api.minimax.io";   // 可信查询域白名单：key 不发任意域
    const domain = trusted ? rawDomain.replace(/\/+$/, "") : (ctx.domain || "https://api.minimaxi.com");
    let body;
    try {
      body = await j.http.getJson(domain + "/v1/api/openplatform/coding_plan/remains", { authorization: "Bearer " + cred.token }, ctl);
    } catch (e) {
      if (e && e.code !== "parse_error") throw e;
      body = await j.http.getJson("https://www." + (domain.indexOf(".io") >= 0 ? "minimax.io" : "minimaxi.com") + "/v1/token_plan/remains", { authorization: "Bearer " + cred.token }, ctl);   // dsh 旧端点兜底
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
    if (num(row.current_weekly_status) === 1) {   // ==3 = 套餐无周限额（remaining 恒 100），必须跳过
      const wk = num(row.current_weekly_remaining_percent);
      if (wk != null) windows.weekly = { percent: Math.round(clampPct(100 - wk) * 10) / 10, resetsAt: resetOf(row.weekly_end_time) };
    }
    if (!Object.keys(windows).length) throw qErr("parse_error", "no minimax windows");
    return { windows };
  },
});

/* --- Kimi Code（订阅 usages，401/403 回落 moonshot PAYG 余额） ---
 * 窗口三来源（形状转写自 magpie planquota.go readKimiCode，MIT；kimi-cli / kimi-code 同源）：
 * ① limits[] 计数窗：window.duration+timeUnit 定跨度，5 小时→fiveHour、7 天→weekly、月→monthly
 *   （无 window 字段的 cc-switch 直挂形沿用旧行为归 5 小时窗；可识别但非这三档的跨度跳过）；
 * ② usage：全周 allowance → weekly（kimi-cli /usage 同义）；
 * ③ usages 占比窗（2026-09 起月度会员可能只给这份，此前解析不到即整源无窗口）：
 *   limit_5h / limit_7d / limit_month_total / limit_month_code（含 camelCase 变体），
 *   used_ratio（或 usedRatio）即已用占比；占比覆盖同键计数窗，limit_month_code 只在
 *   无 limit_month_total 时充当月窗（有 total 时是 code 分项，不覆盖）。
 * 重置时间 resetTime/resetAt/reset_at/reset_time 四写法，RFC3339 串或秒/毫秒数均收。 */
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
function kimiWindowMinutes(win) {   // window.duration+timeUnit → 分钟（可识别但无时长的返回 0）
  if (!win || typeof win !== "object") return 0;
  const unit = String(win.timeUnit || "").toUpperCase();
  const n = num(win.duration);
  if (!unit || n == null || n <= 0) return 0;
  return unit.indexOf("MINUTE") >= 0 ? n : unit.indexOf("HOUR") >= 0 ? n * 60
    : unit.indexOf("DAY") >= 0 ? n * 1440 : unit.indexOf("WEEK") >= 0 ? n * 10080 : 0;
}
function kimiLimitKey(e) {
  const win = e && typeof e === "object" ? e.window : null;
  if (!win || typeof win !== "object") return "fiveHour";   // cc-switch 直挂形：无 window 字段，沿用旧行为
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
      return { key: cp.apiKey, origin: "cfg", host: u.hostname };   // 订阅链跟随供应商 host（magpie 同款两站同构）
    }
    if (u.hostname === "api.moonshot.cn") {
      return { key: cp.apiKey, origin: "cfg" };   // 按量 Key：订阅链仍走 api.kimi.com，401 后回落 moonshot 余额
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
        if (e && (e.code === "auth_failed")) { authish = true; break; }   // 该 Key 非订阅 Key/无订阅 → 回落 PAYG
        lastErr = e;
        if (e && e.code !== "network_error" && e.code !== "parse_error") throw e;
      }
    }
    if (body && !authish) {
      const windows = {};
      const limits = Array.isArray(body.limits) ? body.limits : [];
      for (const e of limits) {   // 兼容 cc-switch（detail 直挂）与 dsh（window+detail）两形状
        if (!e || typeof e !== "object") continue;
        const key = kimiLimitKey(e);
        if (!key || windows[key]) continue;   // 同窗多行取首条有效
        const d = (e.detail && typeof e.detail === "object" ? e.detail : null)
          || (e.window && typeof e.window === "object" ? e.window : null) || e;
        const limit = num(d.limit), remaining = num(d.remaining), used = num(d.used);
        if (limit == null || limit <= 0) continue;
        let pct = null;
        if (used != null) pct = clampPct((used / limit) * 100);
        else if (remaining != null) pct = clampPct(((limit - remaining) / limit) * 100);
        if (pct == null) continue;
        windows[key] = { percent: Math.round(pct * 10) / 10, resetsAt: kimiResetOf(d) };
        /* 周期引擎（A03 additive）：协议确认的窗长（duration+timeUnit）毫秒透出，
         * resetAt−durationMs 可证起点；usage/usages 行无 window 字段不给键。 */
        const minutes = kimiWindowMinutes(e.window);
        if (minutes > 0) windows[key].durationMs = minutes * 60000;
      }
      const u = body.usage && typeof body.usage === "object" ? body.usage : null;
      if (u && !windows.weekly) {   // usage 是全周 allowance；limits 已给出周窗时以计数行为准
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
    /* PAYG 回落：moonshot 余额（人民币分）。仅订阅端点明确 401（authish）或已解析出订阅
     * 响应但无可展示窗口时回落；两端点都瞬时失败（network/parse_error）时不得拿 PAYG
     * 数据冒充套餐，按最后错误抛出走常规退避（2026-10-24 审计修复）。 */
    if (!body && !authish) throw (lastErr && lastErr.code) ? lastErr : qErr("network_error", "kimi subscription unreachable");
    const bal = await j.http.getJson("https://api.moonshot.cn/v1/users/me/balance", { authorization: "Bearer " + cred.token }, ctl);
    /* 余额字段逐级判 null 取值（零余额合法，不能用 || 短路——曾把 available_balance:0
     * 当解析失败打 30 分钟 parse_error 退避）。 */
    const raw = bal && (bal.available_balance != null ? bal.available_balance
      : bal.balance != null ? bal.balance
      : (bal.data && bal.data.available_balance != null) ? bal.data.available_balance
      : (bal.data && bal.data.balance !== undefined) ? bal.data.balance : null);
    const v = num(raw);
    if (v == null) throw qErr("parse_error", "kimi payg shape");
    const yuan = v >= 100 ? v / 100 : v;   // 分 → 元（≥100 视为分）
    return { balance: { amount: Math.round(yuan * 100) / 100, currency: "CNY" }, note: "PAYG" };
  },
});

/* --- CommandCode（控制面四连；credits 三分） --- */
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
    // 个人订阅账号 whoami 返回 org:null，省略 orgId 即用户作用域（issue #73）；组织账号仍带 orgId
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
      /* 周期引擎（A03 v1.2 additive）：账期起点 currentPeriodStart 可解析才给 startsAt（A.1 通用路径）；
       * 字符串须 Date.parse 通过（date-only 会被引擎拒绝），不放宽解析。 */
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

/* --- Cline Pass（配置型：独立 Key；三窗口已用%） --- */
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

/* --- Anthropic Claude Pro/Max（OAuth 自动发现 ~/.claude/.credentials.json） --- */
ADAPTERS.push({
  /* 显式启用（非零配置默认）：凭据自动发现读的是第三方应用 Claude Code 的凭据文件，
   * 属跨应用读取，必须用户在 ⚙ 单独打开（披露句随面板/README）。 */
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
    try {   // 自动发现：Claude Code 凭据文件（披露已列明）
      const p = path.join(os.homedir(), ".claude", ".credentials.json");
      const d = j.readFile(p);
      const tok = d && d.claudeAiOauth && d.claudeAiOauth.accessToken;
      if (typeof tok === "string" && tok) return { token: tok, fingerprint: "claude:" + sha16(tok), source: "claude-file" };
    } catch (e) { /* 未装 Claude Code / 文件不存在：按未配置 */ }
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
    return { windows };   // 子配额窗（seven_day_sonnet 等）整体丢弃，不覆盖主窗
  },
});

/* --- 千问 AI 平台 Token Plan（issue #399；端点与字段转写自 magpie qianwen_plan.go /
 * alibaba_usage.go（MIT），即官方 @qianwenai/qianwen-cli 1.11.0 的登录与用量读法） ---
 * 推理网关 token-plan.maas.qianwenaiapi.com（sk-sp- key）是纯推理入口：用量百分比只对
 * 平台登录态开放（sk-sp- key 查 cs-data 得 BailianGateway.Login.NotLogined）。链路：
 * 设备码（t.qianwenai.com）→ 浏览器授权 → access token（无 refresh，过期整链重登）→
 * 换控制台令牌（cli.qianwenai.com GenerateCLIAccessToken，按 access 指纹缓存 20 分钟）→
 * cs-data 网关查 per<N><Unit>Percentage 窗口（个人套餐=周/月两窗）。凭据只发 qianwen
 * 官方三域。阿里云百炼（token-plan.*.maas.aliyuncs.com）凭据是 AccessKey 签名链、
 * 本版不认领（落 custom 中转保持现状）；团队 seat 版的绝对 Credits 字段不解析。 */
const QIANWEN_UA = "qianwen-cli/1.11.0";
const QIANWEN_REGION = "cn-beijing";
const QIANWEN_USAGE_API = "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage";
const QIANWEN_CLI_TOKEN_TTL = 20 * 60 * 1000;   // magpie aliTokenTTL 同款
const QIANWEN_POLL_MAX_MS = 30 * 1000;   // 设备码轮询间隔经 slow_down 逐次翻长后的封顶
const qianwenCliTokens = new Map();   // access 指纹 → { token, at }（控制台令牌缓存）
const QIANWEN_WIN_RE = /^per(\d+)(Hour|Day|Week|Month)(Percentage|ResetTime)$/;
function qianwenUuid() {
  const b = crypto.randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
}
function qianwenPkce() {   // S256：verifier=32B base64url，challenge=sha256(verifier) base64url
  const verifier = crypto.randomBytes(32).toString("base64url");
  return { verifier, challenge: crypto.createHash("sha256").update(verifier).digest("base64url") };
}
function qianwenExpiryMs(v) {   // ExpireTime：秒/毫秒数、数字串、日期串自适应（magpie qianwenTime 子集）
  if (typeof v === "number" && isFinite(v) && v > 0) return v < 1e12 ? v * 1000 : v;
  if (typeof v === "string" && v) {
    const n = Number(v);
    if (isFinite(n) && n > 0) return n < 1e12 ? n * 1000 : n;
    const t = Date.parse(v);
    return isFinite(t) && t > 0 ? t : 0;
  }
  return 0;
}
/* device/token 轮询回复宽容解析（magpie readQianwenReply 同款两形状：Data.Credentials
 * 大写形与 credentials 小写形；数字/空值字段按缺省走，不连累整回复）。 */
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
function qianwenStatusWordOf(rep) {   // HTTP ≥3xx 错误体里的状态词（magpie 只认这三个，正文不进错误文案）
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
/* 设备端点原始 POST：绕过 j.http 的严格 JSON.parse（回复可能带 BOM 前缀，magpie 实测案例），
 * 剥 BOM 后宽容解析；失败只抛状态错误，响应体绝不进错误文案（可能含 token）。 */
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
    throw qErr("network_error", ("qianwen console " + (code || "error")).slice(0, 80));   // 只回 code：errorMsg 是服务端文本，不进错误链
  }
  let node = d && d.DataV2 != null ? d.DataV2 : null;   // 双层 {data:…} 剥壳（magpie 同款，缺层容忍）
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
    if (!name || out[name]) continue;   // 未知窗长丢弃，绝不冒充已知窗口
    out[name] = { percent: Math.round(clampPct(w.used * 100) * 10) / 10, resetsAt: resetOf(w.reset) };
  }
  return out;
}
ADAPTERS.push({
  id: "qianwen", label: "千问 Token Plan", kind: "plan", defaultOn: false, tier: "experimental", unverified: true,
  envKeys: ["ZCODE_QIANWEN_ACCESS_TOKEN"],
  /* 官方域精确命中，或 qianwenaiapi.com 域内 + sk-sp- key 前缀（token-plan key 被用于
   * 同族其它网关路径时仍认领）；不按 provider 名判定（模板名与实际套餐常不一致，issue
   * 明示），qwencloud/aliyuncs 等同族异域不认领。sk-sp- 推理 key 不作额度凭据。 */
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
    const exp = num(sec.tokenExpiresAt);   // 平台登录态已过：无 refresh token，归未配置引导重登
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
      /* 缓存的控制台令牌被网关拒（NotLogined）：重换一次新令牌；新令牌仍被拒=平台登录态
       * 已失效，auth_failed 冻结到重新登录（凭据指纹变化），绝不循环重试。 */
      if (e && e.code === "auth_failed" && qianwenCliTokens.has(fp)) {
        qianwenCliTokens.delete(fp);
        cliToken = await qianwenMintCliToken(j, cred.token, fp, ctl);
        node = await qianwenAskUsage(j, cliToken, ctl);
      } else throw e;
    }
    const windows = qianwenReadWindows(node);
    if (!Object.keys(windows).length) throw qErr("parse_error", "qianwen: no personal plan windows");   // 团队 seat 账号/未购个人套餐：不显示 0%
    return { label: "千问 Token Plan", kind: "plan", windows };
  },
});

/* ---------- 千问设备码登录流（⚙ 面板「登录」按钮驱动；每个 client 实例一条） ----------
 * 状态机 idle→pending→done/failed；gen 是唯一存活令牌（重开/取消/dispose 都 +1，在途
 * 轮询按 gen 自弃）。完成经 saveSecrets（注入侧 writeQuotaSecrets）持久化 token/account/
 * tokenExpiresAt → credentialsChanged → 解冻即查。错误文案绝不引用响应体（可能含 token，
 * magpie 有真实泄露事故）。 */
function installQianwenFlow(client, j, o) {
  const flow = { state: "idle", error: "", url: "", account: "", gen: 0, timer: 0 };
  const armTimer = (ms, fn) => {
    flow.timer = setTimeout(() => { flow.timer = 0; fn(); }, ms);
    if (flow.timer && typeof flow.timer.unref === "function") flow.timer.unref();
  };
  const armPoll = (ctl, url) => {   // 单次轮询 15s 超时兜底：挂死不至于冻结整流（重开即恢复）
    const kill = setTimeout(() => { try { ctl.abort(); } catch (e) { } }, 15 * 1000);
    if (kill && typeof kill.unref === "function") kill.unref();
    return qianwenPost(j, ctl, url).finally(() => { clearTimeout(kill); });
  };
  function finish(state, error) {
    flow.state = state;
    flow.error = error || "";
    flow.url = "";   // 终态一律清：授权页 URL 带设备码 auth_token，done/failed 后渲染端都不再需要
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
    /* 授权页 URL 域白名单（官方=account.qianwenai.com）：服务端可控串不经白名单不交 openExternal。
     * 交出去的是 URL 解析归一后的 href——原始串里的首尾空白/控制字符不随 openExternal
     * 出门；带 userinfo 的「evil.com@account.qianwenai.com」形（地址栏可误导）直接拒。 */
    let url = "";
    if (d && typeof d.VerificationUrl === "string") {
      try {
        const u = new URL(d.VerificationUrl);
        url = u.protocol === "https:" && !u.username && !u.password &&
          u.hostname.toLowerCase().endsWith(".qianwenai.com") ? u.href : "";
      } catch (e) { url = ""; }
    }
    if (codeErr && codeErr.body) {   // HTTP ≥3xx：只嗅状态词，正文不进文案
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
      if (netErr && netErr.body) {   // HTTP ≥3xx 错误体状态词（expired/access_denied/slow_down）
        parsed = { status: qianwenStatusWordOf(netErr.body) || "http_error", access: "", expires: null, account: "" };
      } else if (netErr) {
        parsed = { status: "authorization_pending", access: "", expires: null, account: "" };   // 掉线轮询重问（magpie 同款）
      } else if (rep && !parsed) {
        finish("failed", "平台返回未知形态，请重试");
        return;
      }
      /* 当前轮询间隔：slow_down 持续加长并沿用（RFC 8628 §3.5——加长后的间隔不回落，
       * 否则服务端要求的间隔高于客户端上限时会一直 slow_down 到 deadline），封顶 30s */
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
        if (gen !== flow.gen) return;   // 保存与取消竞窗：凭据已落盘无害（下次登录覆盖同字段）
        flow.account = parsed.account;
        finish("done", "");
        return;
      }
      if (parsed.status === "expired_token") { finish("failed", "登录页已过期，请重新登录"); return; }
      if (parsed.status === "access_denied") { finish("failed", "授权被拒绝"); return; }
      if (parsed.status === "http_error") { armTimer(curMs, poll); return; }   // 未知 HTTP 错误：按瞬时重问
      finish("failed", "平台返回未知状态，请重试");   // 服务端 Status 串不进错误链（与 usage 错误同口径）
    };
    armTimer(everyMs, poll);
    return { ok: true, url, state: "pending" };
  };
}

/* --- DeepSeek（官方域零配置；total/granted/topped_up 三分拆分） --- */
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
      /* is_available=false（官方语义：无余额可供调用）且无币种条目：按合法零余额显示，不判解析失败——
       * 文档不承诺无可用余额的账户仍返回 balance_infos 条目；币种无响应证据，沿用平台缺省 CNY。 */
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
    if (best.granted && best.granted.amount > 0) {   // 仅赠送≠0 才拆分展示
      out.balance.parts = [
        { label: "赠送", amount: best.granted.amount },
        { label: "充值", amount: best.topped ? best.topped.amount : Math.max(0, best.total.amount - best.granted.amount) },
      ];
    }
    return out;
  },
});

/* --- OpenRouter credits --- */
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

/* --- SiliconFlow（端点存在 410 废弃风险，失败中性引导） --- */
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
    /* v102：secrets.baseUrl（⚙ 预设模板写入）仅在可信域白名单内生效（minimax 同款，
     * key 不发任意域）；.com 币种随域。端点自带 currency 时仍以响应为准。 */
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

/* --- 小米 MiMo Token Plan（配置型：控制台 Cookie） --- */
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
    /* 周期截止与余额并行（均无依赖）；失败静默降级 */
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

/* --- 火山方舟（配置型 AK/SK；SigV4 火山变体） --- */
function hmac(key, data) { return crypto.createHmac("sha256", key).update(data).digest(); }
async function volcCall(http, host, action, region, ak, sk) {
  const now = new Date();
  const xDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");   // YYYYMMDDTHHMMSSZ
  const query = "Action=" + action + "&Region=" + region + "&Version=2024-01-01";   // 字母序 Action<Region<Version
  const payload = "";
  const payloadHash = crypto.createHash("sha256").update(payload).digest("hex");
  const headers = "host:" + host + "\nx-date:" + xDate + "\nx-content-sha256:" + payloadHash + "\ncontent-type:application/json; charset=utf-8\n";
  const signed = "host;x-date;x-content-sha256;content-type";
  const canonical = "POST\n/\n" + query + "\n" + headers + "\n" + signed + "\n" + payloadHash;
  const date = xDate.slice(0, 8);
  const scope = date + "/" + region + "/ark/request";   // 火山变体：结尾 request，非 aws4_request
  const stringToSign = "HMAC-SHA256\n" + xDate + "\n" + scope + "\n" + crypto.createHash("sha256").update(canonical).digest("hex");
  let k = hmac(sk, date);                       // SK 不加前缀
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
  /* Ark Agent Plan 自定义供应商认领（issue #261）：官方域 + /api/plan 前缀才命中（/api/v3
   * 按量版无套餐查询语义，不认领）。只解析 provider baseUrl，不查凭据、不发请求——无 AK/SK
   * 时归本源报 not_configured（chip 引导去 ⚙ 配置），比落 custom 报 unsupported 更可操作；
   * ⚙ 显式 enabled=false 时复合源报 disabled 隐藏 chip（尊重显式关闭）。 */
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
    const region = typeof rawRegion === "string" && /^[a-z0-9-]{2,32}$/.test(rawRegion) ? rawRegion : "cn-beijing";   // 非法 region 回默认，不让坏配置进签名串
    const host = "open.volcengineapi.com";
    /* 双 plan 探测：Agent Plan（GetAFPUsage）非空即返；Quota<=0 视为未订阅回落 Coding Plan */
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
      for (const [k, name] of [["AFPFiveHour", "fiveHour"], ["AFPWeekly", "weekly"], ["AFPMonthly", "monthly"]]) {   // AFPDaily 刻意跳过（历史默认值虚高）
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

/* --- SCNet（账本估算，无网络；数据由 zusage 快照侧聚合注入） --- */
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
    if (!ex || ex.source === "none" || ex.credits_used == null) return { noPlan: true };   // 快照未带估算（zusage 旧版/未配置）：软隐藏不报错
    return {
      windows: { monthly: { percent: Math.round(clampPct((ex.credits_used / ex.plan_credits) * 100) * 10) / 10, resetsAt: ex.resets_at || null } },
      ledger: { used: ex.credits_used, total: ex.plan_credits, source: ex.source },
    };
  },
});

/* sub2api 的 key 用量接口（与推理地址同源，非管理接口）。remaining 可能是最紧
 * 订阅窗口的剩余，不一定是钱包余额：存在 subscription 时仅输出套餐窗口。 */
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
  // 空/非法 baseUrl 是配置类不可用：按 unsupported 长退避（quota.md 契约），不是响应形状问题
  let url;
  try { url = new URL(baseUrl); } catch (e) { throw qErr("unsupported", "bad baseUrl"); }
  if (url.protocol !== "https:" && !(url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) throw qErr("parse_error", "untrusted query scheme");
  if (url.username || url.password) throw qErr("parse_error", "baseUrl userinfo rejected");
  const prefix = url.pathname.replace(/\/+$/, "").replace(/\/v1$/, "");
  return { sub2api: url.origin + prefix + "/v1/usage", legacy: url.origin + url.pathname.replace(/\/+$/, "") };
}

/* --- OpenCode Go（$10/月订阅；端点为第一方未文档化接口，2026-11-15 个人 Go 档实测） ---
 * 主链 GET https://opencode.ai/console/api/go/status（控制台 Go 页面同源；API key
 * 同样以 Authorization: Bearer 读取）：access.meters.{fiveHour,week,month} 各自带
 * {startsAt?,resetsAt,limitMicroCents,usedMicroCents}，金额单位 microcent
 * （1 USD = 1e8 microcent），percent 自算，可显示 $ 用量/额度明细。
 * 兜底 GET https://opencode.ai/zen/go/v1/usage（cc-switch coding_plan.rs 转写，MIT）：
 * {usage:{rolling|weekly|monthly:{status,percent(已用0-100),resetsAt(ISO)}}}；
 * 该端点只回整数已用百分比且向下取整（5 小时窗口用量 <1% 时恒为 0），也不回金额。
 * 两链同域 opencode.ai，凭据不出官方域。detect 较 cc-switch 的裸子串收严：host 精确
 * opencode.ai + 路径 /zen/go 或其子路径（两档预设），防外域伪装；Zen 按量版 /zen/v1
 * 无用量 API（cc-switch 实测 404）刻意不命中。 */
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
  catch (e) { /* 极简 signal 桩：仍可独立超时 */ }
  return ctl;
}
function opencodeUsdOf(v) {
  const n = num(v);
  return n == null || n < 0 ? null : n / OPENCODE_MICROCENTS_PER_USD;
}
/* 控制台 meters → 窗口；形状不符/全无有效窗返回 null（调用方回落 public usage 端点，
 * 不把一次控制台改版打成 parse_error 长退避）。percent 保留两位小数：public 端点的
 * 整数向下取整会把 0.67% 显示成 0%，正是 5 小时窗口「看起来查不到」的根因。 */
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
    /* 周期引擎（A03 additive）：控制台 meters 自带窗起点（2026-11-15 实测形状），
     * resetOf 透传（缺失/非法不给键）；month 档响应无 startsAt，维持现状不造。 */
    const startsAt = resetOf(m.startsAt);
    if (startsAt != null) windows[pair[1]].startsAt = startsAt;
  }
  /* 缺某窗（字段漂移/该档无此窗）时不拿兜底整数百分比补洞：避免不同来源/时刻的数据
   * 混在同一张卡上；全部窗都缺失才整源回落，下一拍控制台恢复即自愈。 */
  if (!Object.keys(windows).length) return null;
  const out = { label: "OpenCode Go", kind: "plan", windows: windows };
  /* 周期引擎（A03 v1.2 additive）：access 订阅周期两端都经 resetOf 可解析且 end>start
   * 才给 accessPeriod 键；Date.parse 拒绝 date-only，格式未验证的值不给键。 */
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
    if (pct == null || pct < 0) continue;   // 坏窗跳过不整体失败（端点上线当天改过一次形态）
    windows[pair[1]] = {
      percent: Math.round(clampPct(pct) * 10) / 10,   // 已用%直取（Go 语义即已用，非剩余）
      /* percent=0 时 public 端点的 resetsAt 是 now+窗长占位值（空闲窗），丢弃；
       * 子 1% 活跃窗由控制台 meters 主链给出精确 percent 与真实 resetsAt。 */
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
    if (p !== "/zen/go" && !p.startsWith("/zen/go/")) return null;   // 仅两档预设；/zen/v1 按量版与 /zen/gopher 类前缀不命中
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
    /* 两个端点并行、各自独立 AbortController（仅父信号联动）：控制台 meters 给出精确金额/
     * 子 1% 用量；public usage 端点作为独立兜底并负责 403 无订阅判定。控制台 3 秒宽限
     * 超时后单独中止，不拖住已就绪的兜底；控制台 401/403/网络/形态变化静默降级，不让
     * 一次控制台改版把整条链打成 parse_error 长退避。 */
    const statusCtl = opencodeLinkedAbort(ctl);
    const usageCtl = opencodeLinkedAbort(ctl);
    const statusTimer = setTimeout(() => { try { statusCtl.abort(); } catch (e) { } }, OPENCODE_STATUS_TIMEOUT_MS);
    if (statusTimer && typeof statusTimer.unref === "function") statusTimer.unref();
    const statusP = j.http.getJson(OPENCODE_GO_STATUS_URL, headers, statusCtl)
      .then((body) => normalizeOpencodeGoStatus(body))
      .catch(() => null)
      .finally(() => clearTimeout(statusTimer));
    /* 显式信封而非 instanceof Error：fetchImpl 是注入接缝，可能以字符串/普通对象拒绝。 */
    const usageP = j.http.getJson(OPENCODE_GO_USAGE_URL, headers, usageCtl)
      .then((body) => ({ ok: true, value: normalizeOpencodeGo(body) }))
      .catch((error) => ({ ok: false, error }));
    const rich = await statusP;
    if (rich) {
      try { usageCtl.abort(); } catch (e) { }   // 主链已够：取消多余兜底请求
      return rich;
    }
    const usage = await usageP;
    if (!usage.ok) {
      /* 403 EntitlementError：key 本身有效（Zen/Go 共用 workspace key）但无 Go 订阅——
       * 与 401 认证失败分开（classifyStatus 把 401/403 都归 auth_failed，此处按消息分流）。 */
      if (usage.error && usage.error.httpStatus === 403) return { noPlan: true };
      throw usage.error;
    }
    return usage.value;
  },
});

/* --- R4 Coder（r4.codes 中转；/v1/cli/key + /v1/cli/meta 同源只读） ---
 * 自定义供应商 baseUrl 指向 api.r4.codes 时零配置认领；普通 coder_ 推理 key 即查询
 * 凭据（文档：Authorization Bearer 与 x-api-key 等价，三端点共享 60 req/min 桶）。
 * key 给出调用 Key 的 limit/spent/held（reserve gate 口径），meta 给出套餐池、
 * limit_windows（如 5 小时 ceiling）、钱包余额与到期。两请求并行：meta 失败只损失
 * 套餐增强，key 限额仍可展示；两者都无可展示数据才 fail-closed。 */
const R4_API_ORIGIN = "https://api.r4.codes";
function r4WindowName(seconds) {
  if (!(seconds > 0)) return "";
  if (seconds <= 6 * 3600) return "fiveHour";
  if (seconds <= 36 * 3600) return "daily";
  if (seconds <= 8 * 86400) return "weekly";
  if (seconds <= 32 * 86400) return "monthly";
  return "";   // 未知长窗丢弃：绝不冒充套餐池（plan 只由 plan.total/remaining 产出）
}
function r4Day(value) {
  const m = typeof value === "string" ? value.match(/^(\d{4}-\d{2}-\d{2})/) : null;
  return m ? m[1] : "";
}
/* 金额是服务端字符串转来的十进制小数；减法会留下 1.392046999999998 这类尾差，
 * 统一收到 6 位再进快照（展示层只用到 2–4 位，不影响精度）。 */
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
      /* ceiling=null 是「该窗不限速」语义，不是 0 额度：跳过，绝不造 0% 假窗口。 */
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
      /* 周期引擎（A03 additive）：协议给出的窗长毫秒（resetAt−durationMs 可证起点）；
       * duration_seconds 缺失/非法不给键。 */
      if (durSec != null && durSec > 0 && isFinite(durSec)) win.durationMs = Math.round(durSec * 1000);
      /* 同标签多窗（字段漂移/多档叠加）取已用比例更高者，不让低窗掩盖受限状态。 */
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
    if (balance == null || balance < 0) return { noPlan: true };   // 钱包缺失/负值且无套餐/限额：无任何可展示额度（0 是合法零余额，照常显示）
    out.kind = "balance";
    out.balance = { amount: balance, currency: "USD" };
  }
  return out;
}
function r4KeyUsable(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  if (!("limit_usd" in body) && !("spent_usd" in body) && !("remaining_usd" in body)) return false;
  for (const k of ["limit_usd", "spent_usd", "held_usd", "remaining_usd"]) {
    if (body[k] != null && num(body[k]) == null) return false;   // 字段漂移/脏值不猜 0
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
    /* key 只发 r4 官方域；r4.codes 主站与 API 子域都只认这两个入口，路径不参与判定
     * （/v1、/v1/anthropic 等宿主 baseUrl 变体同域命中）。 */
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
    /* 无可展示额度且缺任一端点：只有两端都成功才判无订阅；请求失败按瞬时错误重试，
     * 绝不用 no_plan 把状态冻结到用户换 key。 */
    if (out && out.noPlan && (!meta || !key)) {
      throw (keyR.error || metaR.error || qErr("parse_error", "r4 shape"));
    }
    return out;
  },
});

/* --- Ollama Cloud（issue #410；官方 /api/balance 单端点，两代套餐形状） ---
 * 自定义供应商 baseUrl host 为 ollama.com 时零配置认领（路径不参与判定，/v1 等宿主
 * baseUrl 变体同域命中；本地 11434 非 https 不命中）。新套餐 included.balance_usd
 * （本期剩余）+ allowance_usd（总额）+ period → 月度额度池窗；旧套餐 included.session/
 * weekly 的 remaining_percent（剩余制）翻转为已用并映射 5 小时/周窗；purchased.
 * balance_usd 是套餐外充值余额——有窗口时不进顶层 balance（渲染端余额形态优先会挤掉
 * 窗口段），仅无窗口时退化为余额卡。端点与两代响应形状转写自 magpie（MIT）与官方
 * docs（docs.ollama.com/cloud/usage、/api/balance）；限流 10 req/min（issue 报告者
 * 转述，未实测），429 由调度器按 Retry-After 退避；未真账号实测（unverified）。 */
function normalizeOllama(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw qErr("parse_error", "ollama shape");
  const included = body.included && typeof body.included === "object" && !Array.isArray(body.included) ? body.included : null;
  const purchased = body.purchased && typeof body.purchased === "object" && !Array.isArray(body.purchased) ? body.purchased : null;
  if (!included && !purchased) throw qErr("parse_error", "ollama empty");
  const windows = {};
  /* 旧套餐：remaining_percent 是剩余制（75=还剩 75%），翻转为已用并钳 [0,100]；
   * 缺 remaining_percent 不猜 0，直接无窗。 */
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
  /* 新套餐：allowance<=0（含 0 档/字段为 0）无窗防除零；balance>allowance（超支后
   * 由充值余额垫付）钳满格。period.until 可解析才带 resetsAt 并入月窗，否则落 plan
   * 窗（「套餐」标签不带周期语义，不冒充月窗）。 */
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
      /* until 非空但非日期（端点改版回垃圾串）不得冒充月窗：resetOf 对非空字符串透传是
       * 全仓基线，此处单适配器内敛加 Date.parse 门，解析失败落 plan 窗。数字毫秒（及毫秒
       * 数字串——同 stepfun 的整数字符串写法）不经 Date.parse 直接作 resetsAt：此前只认
       * 日期串，数字形态会被误落 plan 窗（「套餐」标签、无重置时间）。 */
      const untilRaw = period ? resetOf(period.until) : null;
      let until = null;
      if (typeof untilRaw === "number") until = untilRaw >= 1e11 ? untilRaw : null;
      else if (typeof untilRaw === "string") {
        /* 纯数字串只当毫秒，不走 Date.parse：V8 会把 "12345" 当成公元 12345 年而放行。
         * 1e11（1973 年）下限挡玩具数值——resetOf 会把任何 <1e12 的数字当秒乘 1000。 */
        if (/^\d+$/.test(untilRaw)) { const n = Number(untilRaw); until = Number.isFinite(n) && n >= 1e11 ? n : null; }   // 超长数字串是 Infinity：同 stepfun 加有限性闸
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
  /* included 在但无任何可解析窗口且无/负 purchased：ok 空窗——纯 PAYG 账号合法形态，
   * 不判 no_plan 冻结（balance 端点对有效 key 恒回其账号数据，无「无订阅」信封可辨）。 */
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

/* --- StepFun Step Plan（订阅 Credit 池，2026-11-21 外部贡献） ---
 * 官方文档化端点：GET https://api.stepfun.com/step_plan/v1/usage（Bearer key），
 * 转写自 platform.stepfun.com/docs/zh/step-plan/usage（2026-11-20 抓取）并经真实账号
 * 实调验证（Pro/Max 两档快照 + createQuotaClient 全链 + 桌面 chip 挂载，2026-11-20/21）。
 * 响应是账号级套餐额度快照：plan.name / plan.subscription.expires_at_ms 为套餐名与
 * 订阅到期；quota.credit_buckets[] 为额度桶（type="subscription" 是套餐月池，加油包
 * 桶同构）。total/remaining 是整数字符串（官方防 JS 精度损失写法，Token Plan 档位
 * ≤ 2e10 Credit < 2^53，按 Number 解析安全）；used_percent 是服务端已算好的已用%，
 * 缺失时按 (total−remaining)/total 自算兜底。Credit 按订阅月发放、当期剩余到期清零
 * 不结转（1 元 = 1,000,000 Credit，档位见官方 pricing 文档）。 */
const STEPFUN_USAGE_URL = "https://api.stepfun.com/step_plan/v1/usage";
/* 毫秒时间戳归一（resets_at_ms / expires_at_ms 同一口径）：数字毫秒直传；全数字字符串转
 * Number 恢复（官方 total/remaining 用整数字符串防精度，毫秒值可能同款——isFinite 拦超长
 * 串的 Infinity，低于 1e11 视为非毫秒垃圾串丢弃）；其余字符串仅当 allowDate 时过
 * Date.parse 门（对齐 ollama 的单适配器内敛门——端点改版回垃圾串不冒充重置时间）。 */
function stepfunStamp(v, allowDate) {
  const raw = resetOf(v);
  if (typeof raw === "number") return raw >= 1e11 ? raw : null;   // 1e11 下限同 ollama：挡玩具数值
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
  if (!buckets.length) return { noPlan: true };   // 无有效额度桶 = 无在订套餐（fail-closed 冻结，不造 0%）
  /* 选桶（规格「无 subscription 桶时取首个有效桶兜底」）：subscription 桶优先；没有时取
   * 首个 remaining 可解析的桶——加油包桶列表里前几个桶缺 remaining 时不再被它们抢占
   * （此前 buckets[0] 会选中缺 remaining 的桶，让紧随其后的有效桶也报 parse_error）；
   * 全都解析不了才落 buckets[0]，走下方 parse_error 按 30 分钟退避自愈。 */
  const pick = buckets.find((b) => b.type === "subscription")
    || buckets.find((b) => num(b.remaining) != null) || buckets[0];
  const total = num(pick.total), remaining = num(pick.remaining);
  if (total == null || remaining == null || remaining > total) throw qErr("parse_error", "stepfun bucket shape invalid");
  const usedPct = num(pick.used_percent);
  const pct = usedPct != null ? usedPct : ((total - remaining) / total) * 100;
  /* remaining 为 null/undefined/空串的桶不被过滤（JS 里 null >= 0 为 true），落下面
   * remaining == null 的 parse_error 按 30 分钟退避自愈，优于对在订账号误冻结 noPlan；
   * total 为 null/空串（无法产出任何窗口）与负 remaining（透支形状，官方文档未载）在
   * 过滤条件被剔除 → noPlan。 */
  const resetsAt = stepfunStamp(pick.resets_at_ms, true);
  const out = { label: "StepFun", kind: "plan",
    /* resets_at_ms 是月度 Credit 重置（真重置语义才填 resetsAt）；缺失（实测 Max 快照
     * 不带该字段）不拿订阅到期冒充——到期时间单独落 plan.validEnd。 */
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

/* --- 自定义中转（sub2api / OpenAI legacy；仅查询配置地址的同源） --- */
ADAPTERS.push({
  id: "custom", label: "中转站", kind: "balance", defaultOn: false, tier: "verified",
  envKeys: [],
  detect(j, providerId) {
    if (providerId.indexOf("account:") === 0) return null;
    const cp = j.customProviderOf(providerId);
    return cp ? { cp } : null;
  },
  resolveCred(j, ctx) { return { token: ctx.cp.apiKey, fingerprint: "cfg:" + sha16(JSON.stringify([ctx.cp.apiKey, ctx.cp.baseUrl])), source: "provider_config" }; },   // 定界拼接防 "|" 歧义撞指纹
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
    if (!sub) return null;   // 识别不了的网关：无可展示余额（unsupported 由调度器标注）
    const hard = num(sub.hard_limit_usd);
    if (hard == null || hard >= 1e8) return null;   // 按量后付无固定池
    const billed = await j.http.getJson(urls.legacy + "/dashboard/billing/usage", headers, ctl);
    const cents = billed && num(billed.total_usage);
    if (cents == null || cents < 0) throw qErr("parse_error", "legacy usage missing");
    return { balance: { amount: Math.round((hard - cents / 100) * 100) / 100, currency: "USD" } };
  },
});
const ADAPTER_BY_ID = new Map(ADAPTERS.map((a) => [a.id, a]));

/* ---------- 预设模板（v102，⚙ 面板「预设模板」行） ----------
 * CC Switch / magpie 同款「选模板只填 Key」体验：presets 为官方域变体，选中值写入
 * secrets.sources.<id>.baseUrl（minimax 的可信域白名单机制，同款推广到 siliconflow）；
 * keyUrl 是控制台取 Key 页。纯静态白名单数据，key 绝不进预设；未列出的源无模板行。 */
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

/* ---------- 自动使用 5 小时重置卡：配置规范化 + 触发决策纯函数层 ----------
 * 规格 auto-reset-card.md（git 历史）。本分片无 I/O、无定时器、无网络；状态与执行器在
 * 05-scheduler-and-exports.cjs（两段新鲜复核、单飞、幂等键、A/B/C 分级止损）。
 * 端点为宿主同族 POST zcode.z.ai /api/v1/coding-plan/reset/use（body 只有 idempotency_key
 * + reset_type，服务端自选卡——总是核销最早到期的一张；与宿主
 * BigModelUsageQuotaProvider.useCodingPlanReset 同款），
 * 鉴权与既有 reset/status 完全同款（Bearer zcodejwttoken + 裸 X-Bigmodel-Authorization）。 */

const AUTO_CARD_SAFETY_MS = 5000;          // 到期安全缓冲：剩余 ≤5s 的卡不选（防在途过期）
const AUTO_MIN_USED_PERCENT = 50;          // 已用额度下限：一张卡至少换回半个窗口才值得主动核销
const AUTO_END_MS = 3 * 60 * 1000;         // 窗口末尾收割：距自然重置 ≤3 分钟时，本窗已用就是峰值
const AUTO_DEADLINE_MS = 30 * 60 * 1000;   // 临期兜底：卡只剩 30 分钟时不再等高水位
const AUTO_MIN_GAIN_PERCENT = 1;           // 收割/兜底的最低已用（0% 用卡等于白烧）
const AUTO_POLL_LEAD_MS = 10 * 60 * 1000;  // 提频提前量：收割/兜底窗口前 10 分钟转入快查
const AUTO_POLL_FLOOR_MS = 30 * 1000;     // 高水位提频地板（= high_water_poll_sec 的配置下限，v621 起 60s→30s）
const AUTO_USE_TIMEOUT_MS = 15 * 1000;     // /use 超时（对齐宿主 qi=15e3）
const AUTO_RETRY_BASE_MS = 2 * 60 * 1000;  // B 类短退避 / C 类首次同键重试退避
const AUTO_GIVEUP_MS = 10 * 60 * 1000;     // C 类连续 2 次后的长退避
const AUTO_CONSEC_FAILS_FREEZE = 3;        // C 类连续失败冻结阈值（止损，防异常风暴）
const AUTO_RESTART_SLACK_MS = 60 * 1000;   // 翻窗判定裕量：额度源 resetsAt 前跳超过它才算窗口重启（滤服务端秒级抖动）

function clampAutoInt(v, lo, hi, def) {
  if (typeof v !== "number" || !Number.isFinite(v) || Math.round(v) !== v) return def;
  return Math.max(lo, Math.min(hi, v));
}

/* config.json 顶层 auto_reset_card 规范化：缺省/非对象=全默认（关）。
 * 阈值两键（min_used_percent/max_card_expire_min）非法时
 * thresholdsValid=false → 决策 fail-closed 暂停触发，绝不静默回退默认值替用户烧卡；
 * cooldown/high_water 越界按范围钳位。
 * min_used_percent 现在是「主动核销」门槛（已用达到即核销，不看卡还有多久到期），下限 50：
 * 旧规则（只在卡临期时生效）下的 1~49 若照搬，升级后会在已用个位数时把卡烧掉——存量低值配置
 * 按阈值损坏 fail-closed 暂停并在面板提示，改到 50~100 保存即恢复。 */
function normalizeAutoResetCfg(raw) {
  const out = { enabled: false, minUsedPercent: 98,
    maxCardExpireMin: 30, expireGateMode: "and", cooldownMin: 10, highWaterPollSec: 60, thresholdsValid: true, configError: "" };   // 默认 98/30/and（默认且模式：只动 30 分钟内临期卡）
  if (raw === null || raw === undefined) return out;
  if (typeof raw !== "object") return Object.assign(out, { configError: "auto_reset_card not an object", thresholdsValid: false });
  out.enabled = raw.enabled === true;
  const bad = (v, lo, hi) => v !== undefined && v !== null &&
    (typeof v !== "number" || !Number.isFinite(v) || Math.round(v) !== v || v < lo || v > hi);
  const badGate = raw.expire_gate_mode !== undefined && raw.expire_gate_mode !== null &&
    raw.expire_gate_mode !== "or" && raw.expire_gate_mode !== "and";
  /* max_card_expire_min 下限为 1（「卡到期少于」原 0=不限 的语义随用户拍板移除）。存量配置里的 0 属阈值损坏，
   * 走 fail-closed 暂停并在状态行提示——绝不静默钳成 1 分钟（那会让卡只剩 <1 分钟才触发、功能悄悄失灵）。 */
  /* min_reset_remain_min（「距重置超过」）已整键移除（12-05 用户拍板）——存量配置里的残留键不读取、不判损坏（引擎直接无视），
   * 参数保存时由主进程写动作顺带清掉（同 dry_run 先例）。 */
  if (bad(raw.min_used_percent, AUTO_MIN_USED_PERCENT, 100) || bad(raw.max_card_expire_min, 1, 43200) || badGate) {
    out.thresholdsValid = false;
    out.configError = "threshold invalid";
  }
  /* v625：dry_run（试运行模式）v617 已整键移除、引擎不再读取。存量配置里留着 dry_run:true 且开关开着时
   * 同样按配置损坏 fail-closed——只是无视它，会让以为还在试运行的用户真实烧卡。
   * dry_run:false 不拦（本意就是真实模式）；开关关着时不判（功能本就没开，拨开那一刻才拦）；
   * 阈值同时损坏时保留 threshold invalid（先修阈值，保存动作会一并清掉 dry_run）。 */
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

/* 运行目录 config.json 自读（只读 + mtime:size 缓存）：quota-client 热换即可生效，
 * 不经 inject-main 冷文件（v1 形态；设置 UI 落地时再迁注入回调）。 */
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

/* 最早到期且未过期的卡（服务端 /use 总是核销它）距到期的毫秒数；没有可用卡返回 null。
 * 取最小剩余而不依赖数组升序：过期条目与非法条目混在列表里时结果仍然确定。 */
function autoFirstCardRemainMs(cards, nowMs) {
  let min = null;
  for (const card of cards || []) {
    if (!card || typeof card.expireAt !== "number" || !Number.isFinite(card.expireAt)) continue;
    const rem = card.expireAt - nowMs;
    if (rem > AUTO_CARD_SAFETY_MS && (min === null || rem < min)) min = rem;   // 已过期或安全缓冲内的不选
  }
  return min;
}

/* 触发决策（纯函数）。input = {
 *   cfg, nowMs, quotaOn, resetOn,
 *   quota: {status, stale, credSource, isTeam, fiveHour:{percent,resetsAt}|null}|null,
 *   reset: {status, stale, isTeam, hasOauthJwt, cards:[{expireAt}], lastUsedAt}|null,
 *   guard: {cooldownUntil, frozen, inFlight} }
 * 返回 {ok:true, decision:{percent, resetRemainMs, cardRemainMs, via}} 或 {ok:false, reason}。
 *
 * 一张卡换回的额度 = 核销那一刻的已用百分比（官方 FAQ：用卡后重置周期从使用时刻重新起算），
 * 所以三条规则都朝「尽量等已用高」排，任一满足即核销（via 记命中的那条，供记录弹框解释原因）：
 *   used     已用 ≥ min_used_percent：立即核销，不看卡还有多久到期（被限流时即刻解锁）；
 *   end      最早到期的卡进入盯盘窗口（剩余 < max_card_expire_min）且距自然重置 ≤ AUTO_END_MS：
 *            本窗已用是峰值，旧窗口反正要结束，此刻核销没有机会成本；
 *   deadline 最早到期的卡只剩 < AUTO_DEADLINE_MS：不再等高水位，先把卡用掉不让它作废。
 *   end 与 deadline 都要求已用 ≥ AUTO_MIN_GAIN_PERCENT（0% 用卡等于白烧）。
 * 两条外部前提（仓库内不可证伪，依据如下）：「用卡后重置周期从使用时刻重新起算」见官方 FAQ；
 * 「服务端 /use 总是核销最早到期的一张」见宿主重置弹窗规格（ZCode 宿主源码 docs/coding-plan-quota-reset-ui.md，
 * 其确认页即按此展示将用掉的到期日）。前提若变，只影响记录里标注的目标卡（cardRemainMs / 日志 ce）
 * 与收割时机的收益估计，不影响「是否核销」各道门的安全性。
 * 边界开闭固定：percent >=（闭）、resetsAt 严格 > now、盯盘窗口与兜底窗口严格 <、末尾窗口 ≤（闭）。 */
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
    return { ok: false, reason: "no_reset_time" };   // 刚重置完服务端省略 nextResetTime：恒不触发
  const resetRemainMs = fh.resetsAt - t;
  /* 「窗口必须仍未到期」的硬守卫——resetsAt 已过（服务端还没翻窗口、仍显示高用量）时烧卡毫无意义 */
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

/* 提频（返回 bigmodel 源的缩短轮询间隔毫秒或 0）。实际节拍仍由主桥既有
 * 60s 兜底 tick 与活跃推送驱动，这里只调 nextAt，不新增常驻定时器。
 * 三种时机需要分钟级新鲜度：接近主动阈值（已用 ≥ 阈值 − 8）、窗口末尾收割前 AUTO_POLL_LEAD_MS、
 * 临期兜底前 AUTO_POLL_LEAD_MS；其余时间走套餐窗稳态节奏。 */
function autoHighWaterPollMs(cfg, nowMs, percent, cards, blocked, cooldownActive, resetsAt) {
  if (!cfg || !cfg.enabled || cfg.thresholdsValid === false || blocked || cooldownActive) return 0;
  if (typeof percent !== "number" || !Number.isFinite(percent)) return 0;
  const cardRemainMs = autoFirstCardRemainMs(cards, nowMs);
  if (cardRemainMs === null) return 0;   // 没有可用卡：没什么可等
  const resetRemainMs = typeof resetsAt === "number" && Number.isFinite(resetsAt) ? resetsAt - nowMs : NaN;
  const inExpireGate = cardRemainMs < cfg.maxCardExpireMin * 60000;
  const nearUsed = (cfg.expireGateMode !== "and" || inExpireGate) && percent >= Math.max(0, cfg.minUsedPercent - 8);
  const nearEnd = resetRemainMs > 0 && resetRemainMs <= AUTO_END_MS + AUTO_POLL_LEAD_MS && inExpireGate;
  if (!nearUsed && !nearEnd && cardRemainMs >= AUTO_DEADLINE_MS + AUTO_POLL_LEAD_MS) return 0;
  return Math.max(AUTO_POLL_FLOOR_MS, Math.min(cfg.highWaterPollSec * 1000, TTL_MS));   // 地板须随配置下限：写死 60s 会让 30s 成为假开关
}

/* /use 失败分级（spec §4）：A=鉴权/权限（冻结到凭据变化或开关重开）；B=单卡状态变化
 * （短退避 + 立即刷 status 重判）；C=网络/超时/429/未知（同幂等键退避重试，连续失败止损）。
 * 2026-12-04 网页端点实测业务失败形状（HTTP 200 + code 400 + success:false，链路不采用该
 * 端点，形状知识用于分类器）：{"code":400,"msg":"指定的重置次数不可用，请刷新后重试"}。 */
function classifyAutoUseFailure(err) {
  const code = err && err.code;
  if (code === "auth_failed") return "A";
  if (code === "rate_limited" || code === "network_error" || code === "parse_error" || code === "timeout") return "C";
  const msg = String((err && err.envelope && err.envelope.msg) || (err && err.message) || "");
  if (/登录|token|凭据|鉴权|未授权|forbidden/i.test(msg)) return "A";
  if (/不可用|已使用|过期|不存在|刷新/.test(msg)) return "B";
  return "C";
}
/* ---------- 周期引擎（entry.modelUsage · A03 P1 纯函数） ----------
 * 输入 entryView 形状的额度条目，输出协议 PROTOCOL-FREEZE-v1 §2.1 的 modelUsage 对象。
 * 判定规则严格按 §2.2 A–G：证据不足即降级为本地近似，绝不冒充官方周期。
 * 本分片只含函数声明与常量表（拼接顺序在名字典序上先于 05-quota-detail/05-scheduler，
 * 不得在顶层引用其它分片的 const；函数经全局提升在调用期解析，跨分片安全）。 */
const MU_7D_MS = 7 * 86400 * 1000;
const MU_BUCKET_MS = 300000;   // 滚动实例 5 分钟桶（§2.4）
const MU_ROW_KEYS = ["fiveHour", "daily", "weekly", "monthly", "plan"];
const MU_ROW_NOMINAL_MS = { fiveHour: 5 * 3600 * 1000, daily: 24 * 3600 * 1000, weekly: MU_7D_MS, monthly: 30 * 86400 * 1000, plan: null };
const MU_FALLBACK_ID = { fiveHour: "recent5h", daily: "recent24h", weekly: "recent7d", monthly: "recent30d", plan: "localSince" };
const MU_TAB_ORDER = { fiveHour: 100, recent5h: 100, daily: 150, recent24h: 150, today: 160,
  weekly: 200, recent7d: 200, monthly: 250, recent30d: 250, thisMonth: 260,
  plan: 295, subscription: 300, localSince: 305, keyLifetime: 310, all: 320 };
/* BigModel/Z.ai 家族（含 team 变体）：weekly 7 天周期有官方文档背书（docs.z.ai/devpack/
 * overview「resets every 7 days」），5 小时额度按消耗量滚动恢复、非固定墙钟窗。 */
const MU_BIGMODEL_FAMILY = { bigmodel: true, zai: true, "bigmodel-team": true, "zai-team": true };

/* 时间值解析 → 毫秒：数字秒/毫秒自适应（正有限）；字符串仅收带时刻的日期时间
 * （Date.parse，含时区偏移按偏移算）；日期-only「yyyy-mm-dd」拒绝（不得当本地/UTC 午夜冒充边界）。 */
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
/* 本机时区自然日/月起点（D 类纯本地 Tab 用；不得用 UTC 硬套） */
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

/* E 门：不可用判定（§2.2 E）。返回 reason 字符串或 null（可用）。 */
function muUnavailableReason(input, adapterId, entry) {
  const given = input && typeof input.statsUnavailableReason === "string" ? input.statsUnavailableReason.trim() : "";
  if (given) return given.slice(0, 60);
  if (MU_BIGMODEL_FAMILY[adapterId] && /-team$/.test(adapterId)) return "team";   // 渲染端既有静态提示分支
  const status = entry && typeof entry.status === "string" ? entry.status : "";
  if (!entry || typeof entry !== "object") return "no_entry";
  if (status && status !== "ok" && status !== "idle") return status;   // disabled/not_configured/unsupported/no_plan/auth_failed…
  return null;
}
/* C 回退（§2.2 C）：有官方窗口行但边界不可证 → 按名义时长的本地近似（localSince 无界起点） */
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
/* v1.2 守卫一（活跃窗，QUI-C-07 对齐）：percent>0 或带金额窗 used>0；零用量（percent=0
 * 且无 used>0）的 reset/startsAt 可能是空闲占位，不制造 confirmed 周期。 */
function muWindowActive(w) {
  return (typeof w.percent === "number" && w.percent > 0) || (typeof w.used === "number" && w.used > 0);
}
/* A 确认固定窗（§2.2 A）：起点三来源（startsAt / resetAt−durationMs / BigModel weekly 文档 7 天），
 * 终点=可信 reset；过期实例走 F（available=false, awaiting_refresh 保留 Tab 位）。 */
function muFixedPeriod(rowKey, w, startMs, endMs, asOf, method, authority) {
  if (!muWindowActive(w)) return muFallbackPeriod(rowKey, asOf);   // 过期实例同理不占 awaiting_refresh 位
  if (!(endMs > startMs)) return muFallbackPeriod(rowKey, asOf);   // end<=start：非法边界不冒充
  /* v1.2 守卫二（时长合理）：派生时长超该行名义时长 2 倍视为字段错配（plan 名义无界不设上限） */
  const nominal = MU_ROW_NOMINAL_MS[rowKey];
  if (nominal != null && endMs - startMs > 2 * nominal) return muFallbackPeriod(rowKey, asOf);
  if (startMs > asOf) return muFallbackPeriod(rowKey, asOf);       // 未来起点：不是当前窗
  const expired = endMs <= asOf;
  const p = { id: rowKey, instanceId: muInstanceClosed(rowKey, startMs, endMs), kind: "fixedWindow",
    quotaWindowKey: rowKey, link: "confirmed", startAtMs: startMs, endAtMs: endMs,
    resetAtMs: endMs, durationMs: endMs - startMs, exactness: "confirmed", available: !expired,
    evidence: muEvidence(method, authority, asOf) };
  if (expired) p.reason = "awaiting_refresh";   // §2.2 F
  const models = muModelsOf(w);
  if (models) p.models = models;
  return p;
}
function muModelsOf(w) {
  if (!Array.isArray(w.models)) return null;
  const list = w.models.filter((m) => typeof m === "string" && m);
  return list.length ? list : null;
}
/* 单窗口行 → 0/1 个 descriptor：confirmed 固定窗或本地回退（同一行只出一个）。 */
function muRowPeriod(adapterId, rowKey, w, asOf) {
  const resetMs = muTimeMs(w.resetsAt);
  const family = MU_BIGMODEL_FAMILY[adapterId];
  /* BigModel/Z.ai 五小时窗：官方文档「按消耗量 5 小时后恢复」，非固定墙钟窗 → 一律本地近似 */
  if (family && rowKey === "fiveHour") return muFallbackPeriod(rowKey, asOf);
  /* BigModel/Z.ai 周窗：unit=6 归类且活跃窗（QUI-C-07：同守卫一析取）才可能 confirmed */
  if (family && rowKey === "weekly") {
    if (w.classified !== true || w.unit !== 6 || resetMs == null) return muFallbackPeriod(rowKey, asOf);
    if (!muWindowActive(w)) return muFallbackPeriod(rowKey, asOf);
    const startMs = resetMs - MU_7D_MS;
    if (startMs > asOf) return muFallbackPeriod(rowKey, asOf);   // reset−7d 晚于 asOf：7 天口径与观测不符
    return muFixedPeriod(rowKey, w, startMs, resetMs, asOf, "resetAt-7d(docs.z.ai/devpack/overview)", "docs.z.ai/devpack/overview: resets every 7 days");
  }
  if (resetMs == null || resetMs <= 0 || resetMs <= asOf) {
    /* 终点不可信或已过：有 startsAt/durationMs 证据时仍可判「过期实例」；否则本地回退 */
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
function muPastStartOf(w, resetMs) {   // 过期实例（F）的起点：与活窗同源，但须落在过去
  const s = muStartOf(w, resetMs, Infinity);
  return s && s.ms <= resetMs ? s.ms : null;
}
/* A.1/A.2 起点证据：响应自带 startsAt，或 resetAt−durationMs（须不晚于 asOf 才是当前窗） */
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
/* B 订阅 Tab（§2.2 B）：两端都来自服务端才出。当前注册表只有 BigModel 经
 * normalizeSubscriptionPlan 透出 validStartMs/renewBoundaryMs（服务端日历 Asia/Shanghai）。 */
function muSubscriptionPeriod(entry, asOf) {
  const plan = entry.plan && typeof entry.plan === "object" && !Array.isArray(entry.plan) ? entry.plan : null;
  const s = plan && typeof plan.validStartMs === "number" && isFinite(plan.validStartMs) ? plan.validStartMs : null;
  const e = plan && typeof plan.renewBoundaryMs === "number" && isFinite(plan.renewBoundaryMs) ? plan.renewBoundaryMs : null;
  if (s != null && e != null && e > s && s <= asOf && asOf < e) {
    return { id: "subscription", instanceId: muInstanceClosed("subscription", s, e), kind: "subscription", link: "confirmed",
      startAtMs: s, endAtMs: e, timeZone: "Asia/Shanghai", exactness: "confirmed", available: true,
      evidence: muEvidence("subscription-plan", "server calendar Asia/Shanghai (currentRenewTime/nextRenewTime)", asOf) };
  }
  /* v1.2：OpenCode console access 周期（两端来自服务端且包含 asOf 才出；并存时 BigModel 来源优先） */
  const ap = entry.accessPeriod && typeof entry.accessPeriod === "object" && !Array.isArray(entry.accessPeriod) ? entry.accessPeriod : null;
  const as0 = ap ? muTimeMs(ap.startsAt) : null, ae = ap ? muTimeMs(ap.endsAt) : null;
  if (as0 != null && ae != null && ae > as0 && as0 <= asOf && asOf < ae) {
    return { id: "subscription", instanceId: muInstanceClosed("subscription", as0, ae), kind: "subscription", link: "confirmed",
      startAtMs: as0, endAtMs: ae, exactness: "confirmed", available: true,
      evidence: muEvidence("subscription-plan", "console access window", asOf) };
  }
  return null;
}
/* D 纯本地时间 Tab（§2.2 D）：源没有任何官方窗口行；本机时区自然日/月，all 无界起点。 */
function muLocalTab(id, startMs, endMs, asOf) {
  return { id: id, instanceId: startMs == null ? muInstanceRolling(id, asOf) : muInstanceClosed(id, startMs, endMs),
    kind: "localRange", startAtMs: startMs, endAtMs: endMs, exactness: "approximate", available: true,
    evidence: muEvidence("local calendar", "client local time; no official window row", asOf) };
}
/* §2.3 默认选中：最短 confirmed 可统计窗 → 最短可用窗 → 纯本地 Tab 默认 thisMonth */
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

/* 能力证据表（22 个 adapter id，供测试与 p1/A03-capability-matrix.json 直接驱动；
 * ids=引擎可产出的 descriptor id，unavailable=源级不可用原因，fixture=A01 矩阵登记的夹具形状）。 */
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

/* 主入口：input = { sourceId, adapterId, providerId, entry, now, statsUnavailableReason?, generation? }
 * entry 为 entryView 形状（windows/plan/balance/quotaSummary/subscription/ledger/tools/models/kind/status）。 */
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
    periods.sort((a, b) => (MU_TAB_ORDER[a.id] || 400) - (MU_TAB_ORDER[b.id] || 400));   // 稳定排序：同秩保持短→长插入序
    mu.periods = periods;
    mu.defaultId = muDefaultOf(periods);
  } catch (e) { mu.periods = []; mu.defaultId = null; }   // 引擎永不拖垮额度帧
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
  /* G：entry.tools（MCP 工具窗）永不生成 Tab——只消费 MU_ROW_KEYS，天然忽略。
   * scnet 的 monthly 是本地账本估算（非官方周期），不当官方窗：走纯本地 Tab。 */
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
/* ===========================================================================
 * 套餐额度消耗明细
 * 「工具调用」「ZCode MCP」两格详情的数据面：当前额度摘要、官方 MCP 日额度、服务端历史
 * 与 MCP 额度观测快照。本分片只有纯函数与一个控制器工厂；装配在
 * createQuotaClient 内（refresh / view / detailRequest 三个入口），不新建常驻轮询。
 *   - 三个账本互相独立：工具额度 = quota/limit 的 TIME_LIMIT(unit 5, number 1)；ZCode MCP =
 *     zcode.z.ai /api/v1/mcp/usage 的 total_usage；本机记录 = zusage.py tool-usage 子命令。
 *     数字不相加，本机记录不标「已扣额度」。
 *   - 缺失 / 失败 / 无权限一律 null + status，不是 0；percentage 是已用占比。
 *   - 凭据只在内存：MCP 日额度用宿主 buildOfficialMcpAuthHeaders 同构的两个令牌
 *     （zcodejwttoken 与 oauth:<fam>:access_token），都经既有解密入口取得，不新增解密链；
 *     回渲染端、日志、快照文件都不含令牌、请求头与原始响应。
 *   - 账号代际（epoch）：套餐源身份或凭据指纹变化即递增，在途结果带旧代际一律丢弃。
 * =========================================================================== */
const QD_MCP_USAGE_URL = "https://zcode.z.ai/api/v1/mcp/usage";
const QD_MCP_TTL_MS = 5 * 60 * 1000;
const QD_HIST_TTL_MS = 10 * 60 * 1000;
const QD_SNAPSHOT_VV = 1;   // 快照行校验版本：读侧只认已知版本的行
const QD_PARSE_RETRY_MS = 30 * 60 * 1000;
const QD_SNAPSHOT_FILE = "quota-mcp-snapshots.json";
const QD_SNAPSHOT_MAX = 2000;
const QD_SNAPSHOT_OBS_MAX = 48;   // 每周期行保留的日内观测点上限（今日累计曲线用）
const QD_EXPORT_MAX_ROWS = 5000;
const QD_PLAN_IDS = ["bigmodel", "zai", "bigmodel-team", "zai-team"];
const QD_PLAN_ORIGIN = { bigmodel: "https://bigmodel.cn", zai: "https://api.z.ai" };
const QD_RANGES = { today: { days: 1, granularity: "hour" }, "7d": { days: 7, granularity: "day" }, "30d": { days: 30, granularity: "day" } };
/* 服务端工具类别展示名：原始 code 原样保留，不在名单里的用服务端 toolName */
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

/* 当前额度摘要：只认同一条目内的已确认不变量，不凭字段名把 usage 当总量。
 * usage 作总量须 currentValue + remaining === usage；remaining 缺失但 currentValue 为 0 时，
 * 「未用则剩余即总量」同样成立，按 total − 0 补 remaining（有意启发式，tests/quota-detail.test.cjs 有锁定）；
 * 其它情况总量与补数一律 null，只保留原始 used / remaining。 */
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
    details: Array.isArray(limit.details) ? limit.details : usageDetailsOf(limit),   // 归一化条目带 details；原始条目才现算
    over, unit: "calls", period: "month" };
}
/* 从 quota/limit 的 limits 里精确取工具月额度条目（TIME_LIMIT 且 unit 5 / number 1）。
 * 其它 TIME_LIMIT（未知 unit/number）不顶替；多条时取首条并标 ambiguous。 */
function qdSelectToolLimit(limits) {
  const all = (Array.isArray(limits) ? limits : []).filter((l) => l && typeof l === "object" && String(l.type || "").toUpperCase() === "TIME_LIMIT");
  const hits = all.filter((l) => l.unit === 5 && l.number === 1);
  if (!hits.length) return { limit: null, ambiguous: false, others: all.length };
  return { limit: hits[0], ambiguous: hits.length > 1, others: all.length - hits.length };
}

/* 官方 MCP 日额度信封：code 0/200（或缺省）且 data.total_usage 三个数有限才算成功。 */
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
    /* 与宿主 buildMcpQuotaAggregateLimit 同式：used% = 100 − remaining/limit×100 */
    usedPct: limit > 0 ? Math.max(0, Math.min(100, 100 - (Math.min(Math.max(0, remaining), limit) / limit) * 100)) : null,
    resetAtMs: refresh != null && refresh > 0 ? (refresh < 1e12 ? refresh * 1000 : refresh) : null,
    serverTimeMs: serverTime != null && serverTime > 0 ? (serverTime < 1e12 ? serverTime * 1000 : serverTime) : null,
    level: typeof d.level === "string" && d.level.trim() ? d.level.trim().slice(0, 32) : null,
    noQuota: limit <= 0,
    inconsistent: !(Math.abs(used + remaining - limit) < 0.000001),
    unit: "calls", period: "day",
  };
}

/* 服务端历史信封（credit-usage/usage-detail?usageType=MCP）：只取 mcpUsage；序列里的
 * null / 非数 / 长度不齐一律保留为 null（缺失），绝不补 0。 */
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
/* 轴标签 → 本地时刻毫秒：日粒度 "YYYY-MM-DD" 取本地零点，小时粒度 "HH:00:00" 配 endKey。 */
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

/* 账号标识：JWT 里的用户声明（sub / id / user_id …）→ 截断哈希。取不到返回空串（不落持久历史）。
 * 只在内存里算，不写令牌、不写令牌哈希。 */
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

/* 控制器：deps = { j, states, now, quotaOn, prefs(), primaryId(), fetchTimeoutMs } */
function createQuotaDetailController(deps) {
  const j = deps.j, states = deps.states, now = deps.now;
  const mcp = { status: "idle", reason: "", value: null, fetchedAt: 0, nextAt: 0, backoffIdx: 0, inFlight: null,
    fingerprint: "", scopeStamp: "", observed: 0 };
  const hist = new Map();
  const inflight = new Set();   // 在途请求的 AbortController：dispose 时统一中止
  let scopeStamp = "", epoch = 1, accountKey = "";
  let snap = { path: "", loaded: false, data: { v: 1, days: {} } };

  function prefs() {
    try { return deps.prefs() || {}; } catch (e) { return {}; }
  }
  function quotaOn() { try { return !!deps.quotaOn(); } catch (e) { return false; } }
  /* 详情所依附的套餐源：chip 主源是套餐源就用它；否则取首个成功的 BigModel / Z.ai 套餐源 */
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
  /* 账号身份戳：凭据文件 mtime+size（读不到就退回内容哈希；再不行用源状态里的凭据指纹）。
     身份戳一变即代际递增、清缓存，并直接重解析一次凭据得到新的账号标识——不等下一拍调度。 */
  function credStamp() {
    try { const st = fs.statSync(j.credsPath); if (st) return st.mtimeMs + ":" + st.size; } catch (e) { }
    try { return "c:" + sha16(JSON.stringify(j.readFile(j.credsPath) || null)); } catch (e) { return ""; }
  }
  function resetAccountState() {
    /* 账号 / 凭据切换：旧账号的值立刻退出当前视图 */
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
  /* 缓存时长设置（§8）：5 / 10 / 30 分钟按比例缩放两处 TTL（10 = 现状）；只管新鲜度，退避 / retry-after / 冻结不经过这里 */
  function ttlScale() { const m = qdNum(prefs().cacheMinutes); return m === 5 ? 0.5 : m === 30 ? 3 : 1; }
  function mcpTtl() { return QD_MCP_TTL_MS * ttlScale(); }
  function histTtl() { return QD_HIST_TTL_MS * ttlScale(); }
  function staleAt(fetchedAt) { return !!(fetchedAt && now() - fetchedAt > Math.max(mcpTtl(), histTtl())); }

  /* ---- 官方 MCP 日额度 ---- */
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
    if (!team && st.cred.source !== "host") return { ok: false, reason: "unsupported_auth" };   // API Key / env 模式没有 MaaS 登录令牌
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
      /* fail-closed：鉴权失败冻结到凭据指纹变化；结构不符 30 分钟后重试——两者都不留旧值 */
      mcp.status = code === "auth_failed" ? "auth_failed" : "error";
      mcp.value = null; mcp.fetchedAt = 0; mcp.backoffIdx = 0;
      mcp.nextAt = code === "auth_failed" ? Infinity : t + QD_PARSE_RETRY_MS;
      if (code === "parse_error") mcp.reason = "parse_error";
      return;
    }
    mcp.status = "error";
    mcp.nextAt = code === "rate_limited" ? t + (qdNum(e.retryAfterMs) || 60 * 1000) : t + BACKOFF_MS[Math.min(mcp.backoffIdx++, BACKOFF_MS.length - 1)];
  }
  /* mode：demand=弹框打开/刷新（TTL 内复用不发请求）；manual=chip 立即刷新顺带；settle=套餐源结算后（仅在开启快照记录时） */
  async function refreshMcpUsage(mode, force) {
    reScope();
    if (!quotaOn()) return Object.assign(mcpView(), { status: "disabled", reason: "quota_disabled" });
    const st = planState();
    if (!st) return Object.assign(mcpView(), { status: "unavailable", reason: "not_configured" });
    const t = now();
    if (mcp.inFlight) { await mcp.inFlight; return mcpView(); }
    if (mcp.status === "auth_failed" && mcp.fingerprint === (st.cred && st.cred.fingerprint)) return mcpView();
    /* 显式刷新只越过 TTL，不越过退避 / retry-after / 冻结 */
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

  /* ---- 服务端历史（工具调用） ---- */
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
  /* 自定义范围（§4）：渲染端给的边界不可信，按本机自然日重新对齐；超过 30 天保留最近 30 天并标 clamped；
     恰好 1 天按小时。返回 null = 非法（缺失 / 非有限数 / fromMs >= toMs），调用方回 bad_range、不发请求。 */
  function qdCustomWindow(fromMs, toMs) {
    const f = qdNum(fromMs), e = qdNum(toMs);
    if (!(f > 0) || !(e > f)) return null;
    const fd = new Date(f), ed = new Date(e - 1);
    if (isNaN(fd.getTime()) || isNaN(ed.getTime())) return null;
    const y = ed.getFullYear(), m = ed.getMonth(), d = ed.getDate();
    const fy = fd.getFullYear(), fm = fd.getMonth(), fday = fd.getDate();
    const days = Math.round((Date.UTC(y, m, d) - Date.UTC(fy, fm, fday)) / 86400000) + 1;   // 用日历日数判跨度，夏令时日不多不少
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
    const win = rangeKey === "custom" ? customWin : rangeWindow(rangeKey, now());   // custom 的窗口只认调用方校验过的 qdCustomWindow 结果
    if (!st || !st.cred) return { status: "unavailable", reason: "not_configured", series: [], xTime: [], xStartMs: [] };   // 凭据尚未解析不当 internal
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
        /* 环境变量只在仍是 quota/limit 端点时采纳，否则回落官方域 */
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

  /* ---- MCP 额度观测快照（只写插件自己的文件） ---- */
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
      /* 临时文件已经写出但没换上名（Windows 上目标被杀软 / 索引瞬时占用时 renameSync 报 EBUSY / EPERM）：
       * 删掉它，否则每次刷新都在运行目录残留一个 .tmp.<pid>.<ms>；没写出来时 unlink 报 ENOENT，同样吞掉。 */
      if (tmp) { try { fs.unlinkSync(tmp); } catch (e2) { } }
      return false;
    }
  }
  /* 日格每周期只留最后成功观测；同周期 used 下降或 limit 变化标 anomaly（不取最大、不算负增量）。
     行内另记日内观测点 obs（[fetchedAtMs, used]，升序）：满了删第二个点——留住所内起点与最近一段，形状不失真。 */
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
  /* 线上 periodKey 一律折算成本地日历日（渲染端 dayKeyOf 只认 "YYYY-MM-DD"）：落盘键是周期终点 resetAtMs，
     官方 MCP 日额度的终点在次日零点，所以取终点前 1ms 所在日——今天用的额度记在今天，不记在重置日。 */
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
      if (!r || typeof r !== "object" || key.indexOf(accountKey + "|") !== 0) continue;   // 账号隔离：只列当前账号
      if (r.vv !== QD_SNAPSHOT_VV) continue;                                              // 校验版本不符（未来格式）的行不展示，不当成 0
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

  /* ---- 入口 ---- */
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
    try { deps.tick(); } catch (e) { }   // 常规一拍（非强制）：套餐源尚未解析凭据时先就绪，仍受 TTL / 退避约束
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
        /* 清理只动插件自己的快照文件，且只清当前账号的条目 */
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
    epochValue() { return reScope(); },   // 主桥给本机查询回包盖同一个账号代际（规格 §6）
    toolDetailView,
    mcpUsageView() { reScope(); return quotaOn() ? mcpView() : { status: "disabled", reason: "quota_disabled", summary: null }; },
    /* 套餐源成功结算后：仅在用户开启快照记录时顺带取一次日额度（沿用既有节奏，不新建轮询） */
    noteSettle(st) {
      if (!qdIsPlanState(st) || st.status !== "ok" || !prefs().snapshot || !quotaOn()) return;
      if (st !== planState()) return;   // 只认详情当前依附的那个套餐源
      try { const p = refreshMcpUsage("settle", false); if (p && typeof p.catch === "function") p.catch(() => { }); } catch (e) { }
    },
    credentialsChanged() {   // 凭据文件 / 配置变更：代际立即递增，在途结果按旧代际丢弃；缓存与冻结一并复位
      epoch += 1;
      resetAccountState();
      for (const h of hist.values()) { h.fingerprint = ""; h.nextAt = 0; }
      reScope();
    },
    dispose() {   // 热换 / 卸载：旧实例的在途结果按代际丢弃，在途请求立即中止，不等超时
      epoch += 1;
      for (const c of inflight) { try { c.abort(); } catch (e) { } }
      inflight.clear();
      mcp.inFlight = null; for (const h of hist.values()) h.inFlight = null;
    },
  };
}
/* ---------- 多源调度器 ---------- */
/* 单源熔断：同一源连续 CIRCUIT_THRESHOLD 次 network_error /
 * parse_error 即熔断，按 CIRCUIT_MS 升档（15 分 → 1 小时 → 6 小时封顶）只暂停该源的自动查询，
 * 不拖慢、不阻塞其它源；限流、鉴权、无订阅与成功都清零计数。状态只在内存，随主进程生灭，不落盘。 */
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
  /* v135 双门控：quota_enabled 只关额度 chip 的查询链；reset_badge_enabled 独立控制重置卡。
   * 额度关 + 重置开时主进程仍解密凭据（仅查 reset/status 只读端点）——⚙ 面板已披露该联网语义。 */
  const quotaOn = o.quotaEnabled || (() => true);
  /* resetOn 缺省关：reset 链是注入侧显式启用的附加功能（inject-main 传 resetBadgeEnabled），
   * 库内默认关保证旧宿主装配/测试夹具零改动兼容，冷热混部时也只是少徽标不报错 */
  const resetOn = o.resetEnabled || (() => false);
  /* resetListOn 同理缺省关：bigmodel 族并行查网页控制台列表端点补充过期卡历史
   * （status 端点无过期历史）；请求量翻倍且属增强数据，由注入侧显式开启 */
  const resetListOn = typeof o.resetList === "function" ? o.resetList : (o.resetList ? () => true : () => false);
  const { credsPath, customCfgPath, builtinCfgPath, credsDir } = resolveQuotaPaths(o);
  /* v2 凭据（宿主 3.18.0 enc:v2:os）绑定真实路径上下文并预热 keychain 密钥缓存：
   * 异步预热、解密同步读缓存；未热时解密失败走 pending 短重试（见 tickSource）。 */
  setDefaultDecryptCtx({ credsPath, credsDir, resourcesDir: o.resourcesDir, env });
  void ensureDefaultV2Key();
  const secretsPath = o.secretsPath || path.join(path.dirname(credsPath), "quota-secrets.json");
  const readFile = o.readFile || ((p) => JSON.parse(fs.readFileSync(p, "utf8")));
  const log = o.log || (() => {});
  const onUpdate = o.onUpdate || null;

  /* quota-secrets.json：运行目录 0600（首读强制收紧权限）；损坏/缺失按空配置 */
  let secretsMtime = -2, secrets = { sources: {} };
  function readSecrets() {
    let m = -1;
    try { m = fs.statSync(secretsPath).mtimeMs; }
    catch (e) { m = -1; }   // stat 失败不短路：仍尝试读取（测试虚拟路径/权限受限）；-1 不缓存
    if (m !== secretsMtime) {
      try {
        const d = readFile(secretsPath);
        secrets = d && typeof d === "object" && d.sources && typeof d.sources === "object" ? d : { sources: {} };
      } catch (e) { secrets = { sources: {} }; }
      if (m >= 0) secretsMtime = m; else return secrets;
    }
    return secrets;
  }
  const extras = {};   // 快照侧注入的账本数据（scnet 估算等）：noteSnapshotExtras 写入

  /* HTTP 助手：分类错误（401/403 auth_failed、429 rate_limited、5xx/其它 network_error、
   * JSON 解析 parse_error）；maybeGetJson 任何失败返回 null（探测/可选端点用）。 */
  function classifyStatus(status, headers) {
    if (status === 401 || status === 403) return qErr("auth_failed", "HTTP " + status, { httpStatus: status });
    if (status === 429) {
      const ra = headers && typeof headers.get === "function" ? headers.get("retry-after") : null;
      return qErr("rate_limited", "HTTP 429", { retryAfterMs: parseRetryAfterMs(ra) });
    }
    return qErr("network_error", "HTTP " + status, { httpStatus: status });
  }
  async function rawFetch(url, headers, ctl, method, body) {
    /* 资源中心自有请求字节计量：采样器未部署时
     * globalThis.__zusageResmon 为 undefined，守卫直通零开销；只记方向与字节数，不记 URL/头/内容。
     * 钩子自吞异常：额度链路不依赖 relay 实现恒不抛。 */
    const resmon = globalThis.__zusageResmon;
    const resmonTx = resmon && typeof resmon.tx === "function" ? (n) => { try { resmon.tx(n); } catch (e) { } } : null;
    const resmonRx = resmon && typeof resmon.rx === "function" ? (n) => { try { resmon.rx(n); } catch (e) { } } : null;
    if (resmonTx && body != null) {
      /* body 契约为字符串；非字符串（异常调用方）按 JSON 长度近似字节数 */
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
    async post(url, headers, ctl, body) {   // body：可选请求体字符串（JSON/form；火山调用不传维持原状）
      const r = await rawFetch(url, headers, ctl, "POST", body);
      let json = null;
      try { json = JSON.parse(r.text); } catch (e) { json = null; }
      const meta = json && json.ResponseMetadata && json.ResponseMetadata.Error;   // 火山信封：HTTP 200 也可能带错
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
        /* 非 2xx：body 带 JSON 错误信封的已在上面按信封分类（签名错常 400 非 401）；
         * 剩下的（如网关 HTML 错误页）按状态分类——瞬时错误走 network_error 阶梯，
         * 不冒充 parse_error 的 30 分钟长退避（与 getJson 的状态优先同向，2026-10-24 审计修复）。 */
        throw classifyStatus(r.status, r.headers);
      }
      if (!json) throw qErr("parse_error", "invalid json");
      return json;
    },
  };

  /* 团队套餐选择所在的 setting.json：恒在 HOME/.zcode/v2（不随 dataBaseDir 迁移）；测试可注入 */
  const settingPath = o.settingPath || path.join(os.homedir(), ".zcode", "v2", "setting.json");
  const j = {
    env, now, fetchImpl, readFile, secrets: { sources: {} }, customCfgPath, log, http, extras,
    credsPath, settingPath,
    customProviderOf: (pid) => resolveCustomProvider(pid, readFile, customCfgPath, builtinCfgPath),
    familyApiKeyOf: (family, pid) => resolveFamilyApiKey(family, pid, readFile, customCfgPath, builtinCfgPath),
    altPreferredFams: new Set(),   // 实例级：宿主旧键判死后改读新式键的家族偏好（03 适配器 failover 写入）
  };

  /* 源状态：id → st（v96 单源状态机的每源实例） */
  const states = new Map();
  const byProvider = {};   // providerId → 源 id（同厂商不同 provider 也隔离）
  let wantedProviders = null;   // null 为旧渲染端单源模式；数组来自全部存活 pane 的实时选择
  let fixedSourceIds = new Set(), fixedSourceSig = "", fixedContextIds = new Set();

  function adapterOf(id) { return ADAPTER_BY_ID.get(String(id).split(":")[0]); }
  let primaryId = "";        // 本 pane 会话模型归属的源（chip 主显）
  let primaryProvider = "";  // 最近一次 noteProvider 的原始 provider 串
  let seq = 0;
  let isolatedSettled = false;   // activeSet 里发生过未通知的隔离结算：tick 循环后补一次通知
  /* 套餐额度消耗明细：控制器在本函数作用域内装配，
     偏好与运行目录由注入侧传入（缺省=功能开、快照记录关、不落盘）。 */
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

  /* provider → 源 id 解析（primary 专用；custom 匹配官方域适配器优先于 generic relay） */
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
    j.secrets = readSecrets();   // provider→adapter 探测前刷新配置
    for (const a of ADAPTERS) {
      if (a.id === "custom" || a.id === "bigmodel" || a.id === "zai") continue;
      try {
        const ctx = a.detect(j, p);
        if (ctx) return { id: a.id, ctx, provider: p };
      } catch (e) { /* detect 抛错按不命中 */ }
    }
    const ctx = ADAPTER_BY_ID.get("custom").detect(j, p);
    /* custom 源按 provider 隔离（custom:<pid>）：两个不同中转的窗口各持独立状态/key，
     * 互不覆盖、互不串显；未命中同样建独立空源（unsupported/provider）。 */
    return { id: "custom:" + p, ctx, provider: p };
  }

  /* 熔断判定：连续失败达阈值且仍在熔断期内（到期后的半开探测期间为 false）。 */
  function isCircuitOpen(st, t) {
    return (st.consecutiveFails || 0) >= CIRCUIT_THRESHOLD && t < (st.circuitUntil || 0);
  }
  /* 结算：network_error / parse_error 连续累计，达 CIRCUIT_THRESHOLD 即熔断并按档位置 nextAt；
   * notify=false 仅供 activeSet 的隔离结算（不触发 onUpdate，见 isolateThrow）。 */
  function settleError(st, ep, err, notify) {
    if (ep !== st.epoch) return;   // 代际守卫：源凭据/身份已切换，旧响应丢弃
    const code = err && err.code || "network_error";
    const t = now();
    st.lastError = String(err && err.message || code).slice(0, 120);
    st.status = code;
    if (code === "network_error" || code === "parse_error") st.consecutiveFails = (st.consecutiveFails || 0) + 1;
    else { st.consecutiveFails = 0; st.circuitUntil = 0; }   // 限流/鉴权/无订阅/其它结果清零，各自既有规则不变
    if (code === "auth_failed" || code === "no_plan") st.nextAt = Infinity;
    else if (code === "rate_limited") st.nextAt = t + (err.retryAfterMs || 60 * 1000);
    else if (st.consecutiveFails >= CIRCUIT_THRESHOLD) {   // 本次结算即达阈值：熔断，不再走原退避阶梯
      st.circuitUntil = t + CIRCUIT_MS[Math.min(st.consecutiveFails - CIRCUIT_THRESHOLD, CIRCUIT_MS.length - 1)];
      st.nextAt = st.circuitUntil;
    } else if (code === "parse_error") st.nextAt = t + PARSE_BACKOFF_MS;
    else st.nextAt = t + BACKOFF_MS[Math.min(st.backoffIdx++, BACKOFF_MS.length - 1)];
    log("quota settle:", st.id, code, st.lastError);
    if (onUpdate && notify !== false) onUpdate();
  }
  /* ---------- 官方套餐消耗（v788 additive）：bigmodel.cn 网页控制台用量接口 ----------
   * 凭据 = quota-secrets.json sources.bigmodel.webToken（网页 JWT，非 API Key；实测 org/project 头不必、
   * cookie 不必；HTTP 200 + body.code=401 = 令牌失效）。activity（≤366 天逐日 totalTokens）与
   * usage-detail（≤31 天，分模型 input/output/cached）两用；套餐期 >31 天按 30 天分块（日界对齐，
   * 已完块缓存 24h，当前块每轮刷新）。失败/缺 token 一律静默回退本机，绝不拖累额度主链。 */
  var OFFICIAL_ORIGIN = "https://bigmodel.cn";
  var OFFICIAL_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
  var OFFICIAL_MIN_MS = 5 * 60 * 1000, OFFICIAL_AUTH_FAIL_MS = 30 * 60 * 1000;
  var OFFICIAL_CHUNK_MS = 30 * 86400 * 1000, OFFICIAL_DONE_TTL_MS = 24 * 3600 * 1000;
  function officialIso(ms) {
    var d = new Date(ms);
    function p2(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()) + " " + p2(d.getHours()) + ":" + p2(d.getMinutes()) + ":" + p2(d.getSeconds());
  }
  function officialDayEnd(ms) {   // ms 所在本地日的最后一毫秒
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
    /* v790 凭据候选序：secrets bigmodel.webToken（手工网页 JWT，优先）→ zcode 自带的 bigmodel 登录态
     * （st.cred 即额度拉取同一把宿主令牌，同账号同源接口；零手工配置）。全候选 401 → 30 分钟冷却回退本机。 */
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
                /* 令牌失效：换下一候选；已成功块在缓存里，换候选重试当前块不重复计费 */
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
          /* 401 且还有候选：换下一个；非鉴权失败或候选用尽：冷却（保留旧数据）回退本机 */
          if (!(e && e.code === "auth_failed") || ci >= cands.length - 1) {
            st.official.nextTry = t + (e && e.code === "auth_failed" ? OFFICIAL_AUTH_FAIL_MS : OFFICIAL_MIN_MS);
            return;
          }
        }
      }
      var agg = officialAggregate(parts, planStart, endMs, now());
      agg.refetchedChunks = refetch;
      agg.tokenKind = usedKind;   // "web"=手工 webToken；"host"=zcode 自带登录态
      st.official.data = agg;
      st.official.nextTry = t + OFFICIAL_MIN_MS;
      st.muOfficialStamp = agg.fetchedAtMs;   // 让 muView 缓存失效，下一帧带上官方块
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
    st.circuitUntil = 0;   // 成功即闭合熔断
    const a = adapterOf(st.id);
    st.nextAt = now() + (a && a.kind === "balance" ? TTL_BALANCE_MS : TTL_MS);
    if (st.id === "bigmodel") {   // 自动核销：评估 + 高水位提频
      autoRestoreFill(value);
      try { refreshOfficialPlan(st); } catch (eOff) { }   // v788：官方套餐消耗（缺 webToken/失败静默，绝不拖累主链）
      const hw = autoHighWaterCall();
      if (hw > 0) st.nextAt = Math.min(st.nextAt, now() + hw);
      maybeAutoReset("quota_settle");
    }
    qd.noteSettle(st);   // 套餐额度消耗明细：仅用户开启快照记录时顺带取官方 MCP 日额度
    if (onUpdate) onUpdate();
  }

  /* 强隔离（单源熔断规格）：某源同步抛错（resolveCred 或调度内部）只记一条日志、按一次 network_error
   * 结算记到该源，循环继续处理其余源。异常原文可能夹带配置片段，不进 view 与日志（固定文案）。
   * isolateTick：tick 循环 / refreshSource 的逐源包装，本次就是一次尝试，无条件结算并通知；
   * isolateThrow：activeSet 重评路径（处在 view 推送内，不通知），只在到期的那次尝试计一次，
   * 防推送节奏累加计数；tick 循环后补一次通知。
   * 熔断期内的同步抛错不算一次请求尝试（见 isolateThrow 内注释）。 */
  function isolateTick(adapter, st, force) {
    try { return tickSource(adapter, st, force); }
    catch (e) { isolateThrow(st, true, force); return false; }
  }
  function isolateThrow(st, notify, force) {
    if (!notify && now() < st.nextAt) return false;
    /* 熔断期内不结算、不升档，按熔断门同款拦回到期探测：credentialsChanged 会把熔断中的源 nextAt 置 0，而下一拍
     * 先到 resolveCred 才到 tickSource 的熔断门（指纹要凭它才算得出），在这里结算会让没发请求的源一路升档到 6 小时。
     * 抛错时无从判定换没换 key，按指纹未变处理；force（手动刷新）与到期后的那次探测照常结算。 */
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
      if (value == null) { const e = qErr("unsupported", "gateway"); e.st = st; throw e; }   // custom：识别不了的网关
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
    });   // fetchOne 包装自身不 reject
  }

  function tickSource(adapter, st, force) {
    j.secrets = readSecrets();
    if (((j.secrets.sources || {})[adapter.id] || {}).enabled === false) return false;
    const t = now();
    if (st.inFlight) return false;
    if (force) { st.consecutiveFails = 0; st.circuitUntil = 0; }   // 手动刷新：清零熔断后立即发请求，绕过熔断与一切退避
    if (!force && t < st.nextAt) return false;
    const ctx = st.ctx;
    if (!ctx) {
      if (adapter.id === "custom") {   // 无配置的自定义供应商：unsupported/provider（v96 兼容语义）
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
      /* v2 密钥缓存未热是瞬态（预热在途）：1 秒短重试；真不可解（keychain 缺失等）维持低频 */
      st.nextAt = t + (v2KeyPending() ? 1000 : NOT_CONFIGURED_RETRY_MS);
      return false;
    }
    if (cred.fingerprint !== st.fingerprint) {
      st.fingerprint = cred.fingerprint;
      st.backoffIdx = 0;
      st.consecutiveFails = 0;   // 换 key 立即解冻熔断
      st.circuitUntil = 0;
      if (st.status === "auth_failed" || st.status === "no_plan" || (st.status === "unsupported" && st.reason === "gateway")) st.status = "idle";
      st.nextAt = 0;
    }
    if (!force && (st.status === "auth_failed" || st.status === "no_plan")) return false;
    if (!force && isCircuitOpen(st, t)) { st.nextAt = st.circuitUntil; return false; }   // 熔断期内非强制拍不发请求（挡住 credentialsChanged 等置 nextAt=0 的唤醒）；到期后放行一次探测，升降由结算定
    /* 凭据刚就绪（钥匙串密钥到位、用户补了 key）：离开「未配置」，无论 token 是否临期——
     * 否则临期早退会把上一拍的 decrypt 失败状态原样留在面板上 */
    if (st.status === "not_configured") { st.status = "idle"; st.reason = ""; st.lastError = ""; }
    if (cred.source === "host" || cred.source === "env") {
      const exp = jwtExpMs(cred.token || "");
      if (exp && exp - t < EXP_SOON_MS) { st.nextAt = t + EXP_RETRY_MS; return false; }
    }
    st.cred = cred;
    startFetch(adapter, st);
    return true;
  }

  /* 配置撤销清展示值并换代；不通知 onUpdate，避免 view/settings 重评递归推送。 */
  function deactivateSource(st, status) {
    if (st.status === status && !st.value && !st.inFlight && !st.fingerprint) return;
    st.epoch += 1;
    if (st.ctl) { try { st.ctl.abort(); } catch (e) { } }
    Object.assign(st, { status, reason: "", value: null, fetchedAt: 0, nextAt: 0,
      backoffIdx: 0, fingerprint: "", cred: null, ctl: null, inFlight: null, lastError: "", consecutiveFails: 0, circuitUntil: 0 });
  }

  /* 活跃源集合：primary + 全部可解析的零配置适配器 + secrets 显式启用的配置适配器 */
  function activeSet() {
    j.secrets = readSecrets();
    const set = new Map();
    const wanted = wantedProviders === null ? [primaryProvider] : wantedProviders;
    const wantedIds = new Set(wanted.map((providerId) => byProvider[providerId] || ""));
    for (const id of fixedContextIds) wantedIds.add(id);
    const keepAlive = autoKeepAliveBigmodel();   // 自动核销保活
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
      const cfg = (j.secrets.sources || {})[a.id] || {};
      if (cfg.enabled === false) continue;
      if (a.id === "anthropic" && cfg.enabled !== true) continue;   // anthropic 仅显式启用（终版契约）
      if (id === "bigmodel" && keepAlive && !st.ctx) st.ctx = { family: "bigmodel" };   // 保活进入：补 personal 上下文
      set.set(id, { a, st });
    }
    for (const a of ADAPTERS) {
      if (a.id === "custom" || set.has(a.id)) continue;   // custom 系只在 primary 分支进入
      /* 账户复合源（vendor:providerId）已入集时跳过裸厂商源：同一凭据两条状态
       * 会重复请求同一端点（secrets 键被两者共用），账户源已覆盖该厂商。 */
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
          if (auto || a.id === "scnet") st.ctx = { config: true, family: a.id };   // anthropic 已改显式启用：enabled+凭据可得才激活
        }
        if (st.ctx) set.set(a.id, { a, st });
        else if (a.defaultOn) {
          /* 零配置适配器但探测不到 provider：仅当 primary 是它时才标 not_configured，否则静默跳过 */
        }
      }
    }
    for (const [id, st] of states) {
      const a = adapterOf(id);   // 复合源 id（vendor:providerId）也须命中：禁用/撤销/解密检查不得跳过账户源
      if (!a) continue;
      const cfg = (j.secrets.sources || {})[a.id] || {};
      if (cfg.enabled === false) {
        deactivateSource(st, "disabled");
      } else if (a.id !== "custom" && !set.has(id)) {
        /* 复合账户源（id 含 ":"）随 pane 离开只视为不在集合：保留 TTL 内缓存供切回即用；
         * 禁用（enabled=false）与凭据失效（resolveCred 空）的撤销在各自分支执行。 */
        if (id.indexOf(":") < 0) deactivateSource(st, "not_configured");
      } else if (set.has(id) && st.ctx) {
        let cred = null, threw = false;
        try { cred = a.resolveCred(j, st.ctx); }
        catch (e) {
          /* 强隔离：单源 resolveCred 同步抛错只按一次 network_error 记到该源（不外抛、不撤销——凭据
           * 未必失效），循环继续处理其余源；重评路径不通知、只在到期的那次尝试计一次（见 isolateThrow）。 */
          threw = true;
          isolateThrow(st, false);
        }
        if (threw) { /* 已结算，保留在集 */ }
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
    void ensureDefaultV2Key();   // v2 密钥缓存预热：已缓存/在途时为廉价空转（memoize）
    const qOn = quotaOn();
    const set = activeSet();   // 撤销/禁用重评始终执行；额度关时只停联网查询
    const settledInSet = isolatedSettled;   // 本轮 activeSet 的隔离结算未通知：循环后补一次
    isolatedSettled = false;
    if (qOn) for (const { a, st } of set.values()) if (isolateTick(a, st, force)) started++;   // 强隔离：单源同步抛错只记到该源，循环继续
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
      if (!provider) continue;   // 裸配置源仍由 activeSet 的启用与凭据规则决定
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

  /* ---------- 周期引擎接线（A03 additive · 协议 §4.2/§4.4） ---------- */
  const muGenByStamp = new Map();   // 身份戳 → 进程内递增令牌；令牌不下发身份戳、不含凭据派生值
  let muGenSeq = 0;
  /* 代际令牌：身份戳 = 源 id + "|" + 账号稳定标识（qdAccountKeyOf 同源：JWT 用户声明派生，
   * OAuth 续期不变、换账号才变）缺失时回退凭据指纹。同戳恒返回同令牌。 */
  function modelUsageGeneration(st) {
    const fam = String(st.id).split(":")[0];
    let accountKey = "";
    try { accountKey = st.cred ? qdAccountKeyOf(fam, st.cred) : ""; } catch (e) { accountKey = ""; }
    const stamp = st.id + "|" + (accountKey || st.fingerprint || "");
    let g = muGenByStamp.get(stamp);
    if (!g) { muGenSeq += 1; g = "g" + muGenSeq; muGenByStamp.set(stamp, g); }
    return g;
  }
  /* entryView.modelUsage 组装：按 st.value 身份 + asOf 5 分钟桶缓存；桶未变且值未换直接复用，
   * 每拍 view 推送的热路径不做重活。 */
  function muViewOf(st, v) {
    const t = now();
    const bucket = Math.floor(t / 300000);
    const offStamp = st.official && st.official.data ? st.official.data.fetchedAtMs : 0;
    if (st.muCache && st.muStamp === st.value && st.muBucket === bucket && st.muOfficialStamp === offStamp) return st.muCache;
    const mu = buildModelUsagePeriods({ sourceId: st.id, adapterId: String(st.id).split(":")[0],
      entry: v, now: t, generation: modelUsageGeneration(st) });
    /* v788 additive：官方套餐消耗（bigmodel webToken 在场且拉取成功才有；旧渲染端判空忽略） */
    if (st.official && st.official.data) mu.officialPlan = st.official.data;
    st.muStamp = st.value; st.muBucket = bucket; st.muOfficialStamp = offStamp; st.muCache = mu;
    return mu;
  }
  function entryView(st) {
    const t = now();
    const a = adapterOf(st.id);
    const ttl = a && a.kind === "balance" ? TTL_BALANCE_MS : TTL_MS;
    const cfg = a ? ((j.secrets.sources || {})[a.id] || {}) : {};
    const v = { status: cfg.enabled === false ? "disabled" : st.status, reason: st.reason, fetchedAt: st.fetchedAt,
      stale: !!(st.fetchedAt && t - st.fetchedAt > ttl), error: st.lastError };
    /* 等级与熔断（additive，旧渲染端判空不渲染）：tier 取适配器等级，复合源经 adapterOf 解析，缺 tier 按 experimental */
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
      if (st.value.accessPeriod) v.accessPeriod = st.value.accessPeriod;   // 周期引擎订阅来源（A03 v1.2 additive）
      if (st.value.quotaSummary) v.quotaSummary = st.value.quotaSummary;
      /* 周期引擎（A03 additive）：源有值（ok/idle）时给 modelUsage；旧渲染端判空忽略 */
      if (v.status === "ok" || v.status === "idle") v.modelUsage = muViewOf(st, v);
    }
    return v;
  }

  /* ---------- v135 重置卡轮询器（独立链，账号族级） ----------
   * 端点在 ZCode API 基址 zcode.z.ai（宿主 dn(env, `${bP}/status`) 同款，与 OAuth token
   * 端点同源；实测 bigmodel.cn/api.z.ai 均 404 NOT_FOUND）。两族只差 X-Bigmodel-Authorization
   * 的凭据键（oauth:bigmodel / oauth:zai），各自持 OAuth+zcodejwttoken 才查该族。
   * apiKey-only 用户无此数据（reset 端点是宿主登录态契约）；失败保留最近成功值由 view 标
   * stale（同额度链口径），绝不构造假数据。 */
  const RESET_ORIGIN = "https://zcode.z.ai";
  const RESET_LIST_ORIGIN = "https://bigmodel.cn";
  const RESET_USE_PATH = "/api/v1/coding-plan/reset/use";   // 宿主 useCodingPlanReset 同族核销端点
  const AUTO_QUOTA_ORIGIN = "https://bigmodel.cn";          // 两段复核的实时额度来源（与 bigmodel 适配器同源同头）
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
    /* 旧平铺键缺席回退新式登录态键（issue #391）；额度链已把旧键判死时按实例偏好新式键优先——与个人额度链
     * resolveCred 同款（j.altPreferredFams 由 03 适配器 fetchOne failover 写入）。2026-12-13 现场：宿主 4.x 只
     * 刷新新式键，旧键在 bigmodel.cn 被判「登录状态已过期」而 zcode.z.ai 的 reset/status 仍放行——重置卡链
     * 若照旧取旧键，自动核销第一步复核（额度端点）必得业务 401 → A 类冻结、核销请求发不出去，明细列表端点
     * 也静默失败。指纹跟随实际命中的信封：偏好翻转即视为凭据变化，syncResetCredential 作废在途结果并按新键
     * 重查。额度查询关闭时无人替本链判死旧键（照旧旧键优先，明细列表维持降级）。 */
    const altFirst = !!(j.altPreferredFams && j.altPreferredFams.has(famConf.fam));
    const hit = hostCredDecrypt(raw, famConf.fam, famConf.credKey, j.env, undefined, altFirst);
    if (!hit) return null;
    const oauthEnc = hit.enc;
    const oauth = hit.token;
    if (!oauth) return { decryptFailed: true, fingerprint: "host:" + sha16(oauthEnc) };
    if (!oauth.trim()) return null;
    const sel = teamSelectionOf(j, famConf.fam);
    if (sel) {
      /* 团队模式：targetType=TEAM 列表只认业务身份——业务 token + org/project，个人 zcodejwttoken 不参与 */
      return { oauth: oauth.trim(), team: sel,
        fingerprint: sha16(JSON.stringify([famConf.fam, sel.org, sel.project, oauthEnc])) };
    }
    const jwtEnc = raw["zcodejwttoken"];
    if (typeof jwtEnc !== "string" || !jwtEnc) return null;
    const jwt = decryptValue(jwtEnc, deriveCipherKey(j.env));
    if (!jwt || !jwt.trim()) return { decryptFailed: true, fingerprint: "host:" + sha16(oauthEnc + "\n" + jwtEnc) };
    return { oauth: oauth.trim(), jwt: jwt.trim(), fingerprint: sha16(JSON.stringify([oauthEnc, jwtEnc])) };
  }
  /* 关闭门控时清除整个独立链；view/sourcesConfig 不发回调，避免推送时递归。 */
  function resetGateOpen() {
    if (resetOn()) return true;
    for (const st of resetStates.values()) {
      st.epoch += 1;
      if (st.ctl) { try { st.ctl.abort(); } catch (e) { } }
    }
    resetStates.clear();
    return false;
  }
  /* 在推送前或发请求前复核凭据；身份变化时清除旧账户值并废弃在途结果。 */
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
      if (changed && onUpdate) {   // 回调可能同步更换或撤销凭据
        cred = resolveResetCred(famConf);
        if (syncResetCredential(st, cred)) { onUpdate(); continue; }
      }
      if (!force && t < st.nextAt) continue;
      if (!force && st.status === "auth_failed") continue;
      if (!cred.team) {
        const exp = jwtExpMs(cred.jwt);
        if (exp && exp - t < EXP_SOON_MS) { st.nextAt = t + EXP_RETRY_MS; continue; }   // JWT 临期不发请求（个人链）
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
      let listAttempted = false;   // 个人链列表增强按 RESET_LIST_TTL_MS 计时（尝试即计时；v361 起独立计时，现与 status 同节奏）
      let listFailed = false;      // 本轮尝试了列表但未取到（传输失败/形状变化）：沿用旧 list 防天窗
      const p = (async () => {
        if (cred.team) {
          /* 团队模式：个人 reset/status 不适用，只打 targetType=TEAM 列表（成员可用的卡）。
           * 鉴权与配额链同款=项目 PAT（ensureTeamPat 换取并缓存）；值形与个人链对齐
           * （fiveHour/week 仅存未过期可用卡），供徽标同款消费。 */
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
          "X-Bigmodel-Authorization": cred.oauth,   // 宿主契约：裸 token，不套 Bearer
          "Bigmodel-Target-Type": "PERSONAL",
        }, ctl);
        const value = normalizeResetStatus(body, now());
        if (famConf.listPath && resetListOn() &&
            (force || t - st.listFetchedAt >= RESET_LIST_TTL_MS)) {
          /* 网页控制台列表端点：补充近 7 天过期卡与上次重置时间（status 无过期历史）。
           * 与 subscription 同款可选并行——失败/形状变化静默降级，不影响 status 主链。
           * 列表与 status 同节奏（RESET_LIST_TTL_MS = RESET_TTL_MS）：
           * 徽标张数读 status、tooltip 明细读 list，status 到期重查的同一轮必打列表，两边同轮落库；
           * TTL 内的 poke 轮只刷 status，force 仍必打；团队分支不走这里（团队 list 就是主链）。 */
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
        /* 列表增强按 RESET_LIST_TTL_MS 刷新：本轮未打列表（TTL 内 poke 轮）或尝试失败（listFailed）
         * 时沿用上一轮的 list/上次重置时间，否则这一轮 status 重查会把深度信息清掉，tooltip 开天窗；
         * 业务如实返回的空列表（extra 非 null）不沿用。仅限个人链——团队分支每轮 list 都是新鲜抓取
         * （listAttempted 恒 false），sticky 会把它冻结在首次抓取，tooltip 与 badge 张数从此不一致。 */
        if (!cred.team && (!listAttempted || listFailed) && st.value) {
          if (st.value.list) value.list = st.value.list;
          if (st.value.lastFiveHour) value.lastFiveHour = st.value.lastFiveHour;
          if (st.value.lastWeek) value.lastWeek = st.value.lastWeek;
        }
        st.value = value;
        /* 三个时刻同源：RESET_LIST_TTL_MS = RESET_TTL_MS 时「status 到期」恒推出「列表到期」；
         * 分两次取时钟会在边界毫秒上让列表隔一轮（tick 恰等于 nextAt 而 listFetchedAt 晚 1ms）。 */
        const doneAt = now();
        st.fetchedAt = doneAt;
        st.status = "ok";
        st.lastError = "";
        st.backoffIdx = 0;
        st.nextAt = doneAt + RESET_TTL_MS;
        if (listAttempted) st.listFetchedAt = doneAt;
        if (famConf.fam === "bigmodel") maybeAutoReset("reset_settle");   // 自动核销评估
      }).catch((e) => {
        if (!resetGateOpen() || resetStates.get(famConf.fam) !== st || ep !== st.epoch) return;
        if (syncResetCredential(st, resolveResetCred(famConf))) { if (onUpdate) onUpdate(); return; }
        const code = e && e.code || "network_error";
        st.lastError = String(e && e.message || code).slice(0, 120);
        st.status = code;
        if (code === "auth_failed") st.nextAt = Infinity;   // 冻结到凭据指纹变化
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
  /* v361 事件触发的软强刷：渲染端在窗口恢复可见时发 quota-poke（v616 起新渲染端悬停走下方 pokeHover，旧端降级仍落入本链）。
   * 与 force（chip 点击 refresh()）不同——只唤醒处于 ok 态且数据已旧于 RESET_POKE_GAP_MS
   * 的族（置 nextAt=0 借 tickReset 既有守卫拉新）：失败态（网络退避/rate retry-after/
   * parse 15min）与 auth 冻结族一律不唤醒，退避与冻结语义完全不被事件越过；未首发族
   * （idle，nextAt 本就是 0）也交给泵 tick，不占 poke 名额。返回实际唤醒的族数（门控关闭=0）。 */
  function pokeReset() {
    if (!resetGateOpen()) return 0;
    const t = now();
    let poked = 0;
    for (const st of resetStates.values()) {
      if (st.status !== "ok") continue;
      if (!st.fingerprint || st.inFlight) continue;   // ok 态下 fingerprint 必非空：纵深防御，防后续守卫组合演化漏保护
      if (t - st.fetchedAt < RESET_POKE_GAP_MS) continue;
      st.nextAt = 0;
      poked += 1;
    }
    if (poked) tickReset(false);
    return poked;
  }
  /* v616 悬停查看即拉新（用户规格：额度 chip 或重置卡徽标的 tooltip 弹出时立即更新一次，1 分钟防抖）。
   * 渲染端两处 tooltip 入口发 quota-poke 带 reason:"hover"，主桥分流到本函数。与 pokeReset 的差异：
   * ①60 秒「事件」节流（HOVER_POKE_GAP_MS，与数据龄无关）——节流先行：门关早退不消耗窗口，
   *   无可唤醒源（门开）消耗窗口；悬停重复触发（tooltip 开着时泵推送反复走到 show 入口）
   *   与两 chip 交替悬停共用同一窗口；
   * ②同时唤醒额度适配器源（activeSet 内 ok 态）与重置卡族，置 nextAt=0 后立即 tick(false) 拉新。
   * 唤醒纪律与 pokeReset 完全一致：失败态（网络退避/rate retry-after/parse）、auth 冻结、在途、
   * disabled 一律不唤醒——事件不越过退避与冻结；点击 chip 的 force 语义不变。
   * lastHoverPokeAt 是 createQuotaClient 闭包级状态：热换重建归零（首个悬停可立即拉新，无害）。返回实际唤醒数（节流内=0）。 */
  let lastHoverPokeAt = 0;
  function pokeHover() {
    const qOn = quotaOn(), rOn = resetGateOpen();
    if (!qOn && !rOn) return 0;
    const t = now();
    if (t - lastHoverPokeAt < HOVER_POKE_GAP_MS) return 0;
    lastHoverPokeAt = t;
    let poked = 0;
    if (qOn) for (const { st } of activeSet().values()) {
      if (st.status !== "ok" || !st.fingerprint || st.inFlight) continue;   // 与 pokeReset 同款纵深防御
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

  /* ---------- 自动使用 5 小时重置卡（auto-reset-card.md（git 历史），显式 opt-in，默认关） ----------
   * 决策纯函数与配置规范化在 05-auto-reset.cjs；本节持状态与执行器。端点为宿主同族
   * POST /api/v1/coding-plan/reset/use（body 只有 idempotency_key + reset_type，服务端
   * 自选卡），鉴权与 reset/status 完全同款（resolveResetCred 产物）。配置自读
   * runtimeDir/config.json 的 auto_reset_card 键（只读 + mtime/size 缓存，损坏 fail-closed）；
   * 两段复核：命中后实时重查额度与 status，
   * 复跑 evaluateAutoReset 仍命中才 POST——绝不拿缓存烧卡。 */
  const autoCfgRead = createAutoResetConfigReader(() => (o.runtimeDir || ""), readFile);   // 直接读 o：j 上无 runtimeDir（切片沙箱/旧装配缺省禁用，fail-closed）
  const autoSt = { inFlight: 0, inFlightSeq: 0, ctl: null, disposed: false, cooldownUntil: 0,
    frozen: false, frozenReason: "", consecFails: 0, nextRetryAt: 0, idemKey: "",
    lastDecision: null, lastResult: null, log: [], pendingOk: null,
    seenResetsAt: 0, seenUsedAt: 0,   // 外部重置同步的观察锚（只前进；热换随实例清零，首见重学）
    cfgEnabled: false, reopenArmed: false };   // v623：开关翻转解冻的边沿状态（cfgEnabled=上一拍是否开启；reopenArmed=关过待解冻）
  const ARC_LOG_CAP = 100;
  /* v613 记录日志（设置弹框排查用）：本地环 100 条，仅事件种类/当时 percent/短说明——无凭据、无幂等键、
   * 无服务端 id（同 view 隐私边界）；v619 降噪：只记使用前后与异常（命中/成功/复核凭据否决/失败/冻结解冻），
   * 三条件未达的节拍跳过不记（每拍都跳会刷屏，用户实拍 30 条全是「已用未达阈值」）。
   * 返回条目引用：核销成功行随后就地补 bf（重置前剩余），首次新鲜结算再补 af（重置后剩余）。
   * 落盘：环存 runtimeDir/arc-log.json（与 config.json 同目录），重启/热换后记录延续——每次记事件同步
   * 整环写回（tmp+rename 原子换、0600；调用点全是小时级事件，同步写免去丢尾与异步测试不确定性），
   * 任何失败静默吞掉：持久化只是排查增强，绝不影响核销主链；装配时读回播种（形状不对的条目剔除、
   * 截尾到上限，fail-open）；无 runtimeDir（切片沙箱/旧装配）退化为纯内存，缺目录只是少历史不碍功能。 */
  const arcLogPath = o.runtimeDir ? o.runtimeDir + "/arc-log.json" : "";
  function arcLogLoadEntry(e) {   // 读回逐条过滤：文件可能被手改/截断，形状越界直接丢弃
    if (!e || typeof e !== "object" || !Number.isFinite(e.at) || typeof e.k !== "string") return null;
    const out = { at: e.at, k: e.k.slice(0, 24), p: Number.isFinite(e.p) ? e.p : null,
      x: typeof e.x === "string" ? e.x.slice(0, 80) : "" };
    let n = 0;
    for (const ek of Object.keys(e)) {   // 附加键（via/ce/w/bf/af…）照写入侧回灌：字符串截 80、数字须有限，其余丢弃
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
  if (arcLogPath) {   // 启动读回：损坏/缺失按空环
    try {
      const raw = JSON.parse(fs.readFileSync(arcLogPath, "utf8"));
      if (Array.isArray(raw)) autoSt.log = raw.map(arcLogLoadEntry).filter(Boolean).slice(-ARC_LOG_CAP);
    } catch (e) { }
  }
  function arcLog(kind, percent, detail, extra) {
    const e = { at: now(), k: String(kind).slice(0, 24), p: typeof percent === "number" && Number.isFinite(percent) ? percent : null,
      x: String(detail || "").slice(0, 80) };
    if (extra && typeof extra === "object") for (const ek of Object.keys(extra)) e[ek] = extra[ek];   // v633：目标卡到期时间 ce / 额度窗口 w
    autoSt.log.push(e);
    if (autoSt.log.length > ARC_LOG_CAP) autoSt.log.splice(0, autoSt.log.length - ARC_LOG_CAP);
    arcPersist();
    return e;
  }
  function autoRestoreFill(value) {   // v619：核销成功后首次新鲜 bigmodel 结算，把重置后剩余百分比补进成功行
    const e = autoSt.pendingOk;
    if (!e) return;
    const pct = value && value.windows && value.windows.fiveHour && typeof value.windows.fiveHour.percent === "number" ? value.windows.fiveHour.percent : null;
    if (pct === null) return;
    e.af = 100 - pct;
    autoSt.pendingOk = null;
    arcPersist();   // af 同为 push 后就地补：补完再落盘，磁盘始终镜像内存环
  }
  function autoRawCfg() {   // v621：配置损坏时的回填用——5 个数值键的原始值白名单（无凭据无关字段）
    const p = o.runtimeDir ? o.runtimeDir + "/config.json" : "";
    if (!p) return null;
    try {
      let obj = readFile(p);
      if (typeof obj === "string") obj = JSON.parse(obj);
      const raw = obj && typeof obj === "object" ? obj.auto_reset_card : null;
      if (!raw || typeof raw !== "object") return null;
      const out = {};
      for (const k of ["min_used_percent", "max_card_expire_min", "expire_gate_mode", "cooldown_min", "high_water_poll_sec"]) {   // min_reset_remain_min 随参数移除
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
  /* 自动核销保活：auto_reset_card 开启、两开关都开、且本机有
   * BigModel 个人 OAuth + zcodejwttoken 时，即使焦点 pane 已切到别的模型也继续轮询 bigmodel
   * 额度源——否则「卡快到期就烧掉」在换模型时静默失效（2026-12-04 真机实证：切到 MiniMax 后
   * bigmodel 源被 deactivateSource 撤销，判定恒 stale_data）。⚙ 显式禁用（enabled:false）与
   * quota_enabled / reset_badge_enabled 关闭一律不保活；团队模式与无宿主 OAuth 不保活。 */
  function autoKeepAliveBigmodel() {
    if (autoSt.disposed) return false;
    const cfg = autoCfgRead();
    autoCfgEdge(cfg);   // v623：开关翻转的边沿处理（见该函数注释——必须挂这个不依赖结算成功的入口）
    if (cfg.enabled !== true || !quotaOn() || !resetOn()) return false;
    const cred = resolveResetCred(RESET_FAMILIES[0]);
    return !!(cred && !cred.decryptFailed && cred.oauth && cred.jwt && !cred.team);
  }
  function autoThaw() {   // 凭据变化或开关重开时重置止损态（A 类解冻契约，spec §4）
    if (autoSt.frozen || autoSt.consecFails || autoSt.nextRetryAt) arcLog("thaw");
    autoSt.frozen = false; autoSt.frozenReason = ""; autoSt.consecFails = 0;
    autoSt.nextRetryAt = 0; autoSt.idemKey = "";
  }
  /* v623：开关翻转的边沿处理——只做状态维护，不推帧、不触发执行。观察到「开启→关闭」只记一笔（reopenArmed），
   * 下一次观察到「关闭→开启」才解冻：spec §4「开关重开解冻」的无条件版（关闭期间若有在途核销补写了冻结，也一并解掉）。
   * 必须挂在 autoKeepAliveBigmodel：它在 activeSet() 里，tick() 与 view() 每拍必经，不依赖任何源结算成功。
   * 只挂在 maybeAutoReset 上不够：那个函数只在结算成功后被调，开关关闭期间保活失效、bigmodel 源不再轮询时，
   * 「关过」这个状态根本没机会被观察到，重开后边沿丢失，冻结就一直留着（R2 审查 MINOR）。幂等：重复调用无副作用。 */
  function autoCfgEdge(cfg) {
    if (autoSt.disposed) return;
    if (autoSt.cfgEnabled && cfg.enabled !== true) autoSt.reopenArmed = true;   // 记下「关过」
    if (autoSt.reopenArmed && cfg.enabled === true) { autoSt.reopenArmed = false; autoThaw(); }   // 开关重开：解冻（spec §4）
    autoSt.cfgEnabled = cfg.enabled === true;
  }
  /* 外部重置同步（12-07 用户报告「自动使用 5 小时重置卡后两张 chip 不刷新」）：5 小时重置卡不止本引擎会
   * 核销——宿主自己的 autoplay 也会（真机实证：宿主核销后弹「5 小时额度已重置」，本插件额度链靠高水位
   * 快查 25 秒后碰巧自愈、reset 链按 2 分钟 TTL 滞后 150 秒，横幅出现时重置卡 chip 与套餐额度 chip 仍是
   * 旧值）。我们自己核销成功本就有 nextAt=0 强刷两条链，外部核销缺同样的钩子。任一条链先观察到重置证据，
   * 就把另一条按需唤醒：
   *   额度源 resetsAt 前跳超 SLACK（翻窗：被核销或自然滚动）→ 唤醒 reset 链（其数据早于本次结算才唤）；
   *   reset 链 lastUsedAt 出现新值（有人核销了卡）→ 唤醒 bigmodel 额度源（其数据早于核销时刻才唤）。
   * 唤醒纪律对齐 pokeReset：只唤 ok 态（网络退避/rate/parse/auth 冻结的语义不被事件越过）；在途由既有
   * inFlight 守卫拦下；seen 只前进，同一事件至多各唤一次，互唤必收敛（唤起的结算再进来时 seen 已更新、
   * 数据已新鲜）。挂在 maybeAutoReset 顶部：它是两条链结算的唯一交汇点，且早退（configError/退避/冷却）
   * 都不影响 chip 一致性。与是否启用自动核销无关——展示层一致性是通用行为，零稳态新增请求。 */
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
      autoSt.seenUsedAt = r.lastUsedAt;   // 先记账再唤醒：同一 lastUsedAt 值至多唤一次（也挡服务端时钟略超前时的重复唤）
      /* 新鲜度门两端都用本地时钟（与上面 resetsAt 分支对称）：额度数据不早于 reset 链这次观察才视为已新鲜，
       * 服务端钟滞后不会漏唤（lastUsedAt 是服务端时间，跨钟直接比会漏）；代价是额度恰已新鲜时多一次幂等拉取。 */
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
    const q = autoQuotaSnapshot(t), r = autoResetSnapshot(t);   // 上提快照：外部重置同步与判定共用同一份
    autoSyncExternalReset(q, r);
    /* 配置损坏（阈值越界/不可读）也是一次判定：照常落 lastDecision（reason=config_error）并停下——不落的话
     * 视图里「最近决策」会停在上一拍的结果（存量 max=0 真机实证）。v623：排在退避早退之前，B/C 类退避窗
     * （最长 10 分钟）内配置变坏时这段也走得到。帧不在这里另推：两个调用点结算后各有一次常规推帧
     * （settleOk / tickReset 的 finally），视图字段都是现算的。 */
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
    if (d.ok) arcLog("hit", d.decision.percent, "", { ce: t + (d.decision.cardRemainMs || 0), w: "5h", via: d.decision.via });   // v619 降噪：只记使用前后与异常，节拍跳过（三条件未达）不记；v633：附目标卡到期与窗口；via=命中的那条规则
    autoSt.lastDecision = { at: t, trigger: trigger || "", ok: d.ok === true, reason: d.reason || "",
      percent: d.decision ? d.decision.percent : null,
      resetRemainMs: d.decision ? d.decision.resetRemainMs : null,
      cardRemainMs: d.decision ? d.decision.cardRemainMs : null };
    if (!d.ok) return;
    const cred = resolveResetCred(RESET_FAMILIES[0]);
    if (!cred || cred.decryptFailed || cred.team || !cred.oauth || !cred.jwt) {   // 评估已过，执行前再验一次；缺失可观测（不计数）
      autoSt.lastResult = { ok: false, at: t, veto: "cred_unavailable" };
        arcLog("veto", null, "cred_unavailable");
      if (onUpdate) onUpdate();
      return;
    }
    const exp = jwtExpMs(cred.jwt);
    if (exp && exp - t < EXP_SOON_MS) return;   // JWT 临期不发（同 reset 主链纪律）
    fireAutoReset(d.decision, cfg, cred);
  }
  async function fireAutoReset(decision, cfg, cred) {
    const ep = ++autoSt.inFlightSeq;
    autoSt.inFlight = ep;
    if (!autoSt.idemKey) autoSt.idemKey = crypto.randomUUID();   // C 类不确定失败保留同键重试（宿主 autoplay 同款）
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
        "X-Bigmodel-Authorization": cred.oauth,   // 宿主契约：裸 token，不套 Bearer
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
      if (!d2.ok) {   // 复核否决（数据已不满足）：本地否决不是上游错误，弃键不计失败；数据自愈清失败计数
        autoSt.lastResult = { ok: false, at: now(), veto: d2.reason };
        arcLog("veto", d2.decision ? d2.decision.percent : null, d2.reason);
        autoSt.idemKey = "";
        autoSt.consecFails = 0;
        if (onUpdate) onUpdate();
        return;
      }
      const cred2 = resolveResetCred(RESET_FAMILIES[0]);   // POST 前重解析：凭据已变化按本地否决处理（弃键不计失败，spec §4）
      if (!cred2 || cred2.decryptFailed || cred2.team || !cred2.oauth || !cred2.jwt || cred2.fingerprint !== cred.fingerprint) {
        autoSt.lastResult = { ok: false, at: now(), veto: "cred_changed" };
        arcLog("veto", null, "cred_changed");
        autoSt.idemKey = "";
        if (onUpdate) onUpdate();
        return;
      }
      const useRes = await j.http.post(RESET_ORIGIN + RESET_USE_PATH, {
        authorization: /^Bearer\s/i.test(cred2.jwt) ? cred2.jwt : "Bearer " + cred2.jwt,
        "X-Bigmodel-Authorization": cred2.oauth,   // 用复验后的 cred2：指纹算法未来变化也不会静默带上旧 jwt
        "Bigmodel-Target-Type": "PERSONAL",
        "content-type": "application/json",
      }, ctl, JSON.stringify({ idempotency_key: idemKey, reset_type: "FIVE_HOUR" }));
      if (!useRes || typeof useRes !== "object" || (useRes.code !== 0 && useRes.code !== 200) || useRes.success === false ||
          !useRes.data || typeof useRes.data !== "object" || useRes.data.used !== true) {
        throw qErr("use_rejected", String(useRes && useRes.msg || "invalid use envelope").slice(0, 80), { envelope: useRes || null });
      }
      /* 成功：冷却 + 摘要（无凭据/无服务端 id）+ 立即强刷两条链（冷却已设，随后评估只会 skip） */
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
        if (autoSt.pendingOk && decision && typeof decision.percent === "number") { autoSt.pendingOk.bf = 100 - decision.percent; arcPersist(); }   // 重置前剩余（push 后就地补，补完再落盘）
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
        if (rs) rs.nextAt = 0;   // 卡状态已变：立即刷 status 重判
        tick();
      } else {   // C：同幂等键退避重试；连续失败计数 → 10min → 3 次冻结止损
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
      /* v613 设置 UI 回填用数值摘要（加法；clamped 归一值，无凭据）。
       * v621：配置损坏时改为下发**原始**配置值（autoRawCfg）——钳位后的值（如存量 max=0 被钳成 1）
       * 会让面板显示一个「看起来合法」的数、掩盖真实配置；原值（那个 0）配 configError 提示，
       * 用户一眼知道错在哪、改成合法值保存即可。 */
      cfg: cfg.configError ? autoRawCfg() : { min_used_percent: cfg.minUsedPercent,
        max_card_expire_min: cfg.maxCardExpireMin, expire_gate_mode: cfg.expireGateMode, cooldown_min: cfg.cooldownMin, high_water_poll_sec: cfg.highWaterPollSec },
      lastDecision: autoSt.lastDecision, lastResult: autoSt.lastResult, log: autoSt.log.slice() };
  }

  const client = {
    tick,
    refresh() {   // 用户显式刷新：越过 v2 密钥冷却/失配限频；官方 MCP 日额度顺带刷新一次：manual 模式越过 TTL，仍受退避 / retry-after / 冻结约束
      v2KeyRetryNow();
      const started = tick(true) > 0;
      try { const p = qd.refreshMcpUsage("manual", false); if (p && typeof p.catch === "function") p.catch(() => { }); } catch (e) { }
      return started;
    },
    /* 套餐额度消耗明细：只读动作统一入口（主桥 quota-detail-* 前缀转发到这里；io 注入 Python 与路径） */
    detailRequest(req, io) { return qd.detailRequest(req, io); },
    detailEpoch() { return qd.epochValue(); },   // 本机查询（主桥起 Python）回包用的账号代际
    /* 周期引擎查询面（A03 · 协议 §4.4，供 quota-detail-usage 域与测试消费） */
    modelUsageView(sourceId) {
      const st = states.get(String(sourceId || ""));
      if (!st) return null;
      return entryView(st).modelUsage || null;
    },
    resolveModelUsageSource(providerId) {   // 复用 resolvedProviderSource 语义（byProvider 同源），未知/空回 null
      const r = resolvedProviderSource(providerId);
      return r && r.id ? { sourceId: r.id } : null;
    },
    modelUsageGenerationOf(sourceId) {
      const st = states.get(String(sourceId || ""));
      return st ? modelUsageGeneration(st) : "";
    },
    pokeReset,
    pokeHover,   // v616 悬停 tooltip 查看即拉新（60s 事件防抖；主桥 quota-poke reason:"hover" 分流到这里）
    /* 千问设备码登录（issue #399）：saveSecrets 由注入侧传入（writeQuotaSecrets），
     * 登录完成持久化并触发 credentialsChanged 解冻；未传（旧装配/测试）时 start 报不可用。 */
    qianwenSignInStart: () => Promise.resolve({ ok: false, error: "sign-in unavailable" }),
    qianwenSignInState: () => ({ ok: false, error: "sign-in unavailable" }),
    qianwenSignInCancel: () => { },
    refreshSource(id, exact) {   // 厂商按钮刷新各账户；浮窗与复合源只刷新所选账户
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
    credentialsChanged() {   // 凭据文件/配置变更（主桥 fs.watch 等）：v2 密钥也可能换了，允许马上重取
      v2KeyRetryNow();
      /* 同一 provider 的 key/baseURL 也可能被修改；重读实际配置并重判适配器，
       * 不能沿用旧 ctx 或让一次 unsupported 永久锁住后来补全的 MiniMax 规则。 */
      const registered = new Set(Object.keys(byProvider));
      if (primaryProvider) registered.add(primaryProvider);
      /* 经 rememberProvider 重判：复合源后缀（vendor:providerId）与代际失效/状态复位
       * 由它统一处理——直接用 resolvePrimary 裸写 byProvider 会把厂商内复合源坍缩成
       * 裸家族源，丢账户隔离（多账户中转串显，实测）。 */
      for (const provider of registered) rememberProvider(provider);
      rememberFixedSources();
      if (primaryProvider) {
        primaryId = byProvider[primaryProvider] || "";
        const st = primaryId ? states.get(primaryId) : null;
        primaryCtx = st ? st.ctx : null;
      }
      activeSet();   // 总开关关闭时也撤销旧额度；只重评本地配置，不发请求/回调
      /* 唤醒"值得重评"的源：冻结态（Infinity）重评后仍由 status 短路（指纹未变不复 fetch）；
       * not_configured 唤醒以承接 secrets/供应商配置刚启用；宿主凭据源即时重拉（token 刷新）。
       * ok 态保持 TTL——指纹在其自然到期重查时校验，避免一次 secrets 写入全源冗余刷新。 */
      for (const st of states.values()) {
        if (st.nextAt === Infinity || st.status === "not_configured" || (st.cred && st.cred.source === "host")) st.nextAt = 0;
        if (isCircuitOpen(st, now())) st.nextAt = 0;   // 熔断中：凭据/配置可能已换，交 tickSource 指纹分支判定（指纹未变仍被熔断门拦回）
      }
      qd.credentialsChanged();
      autoThaw();   // 凭据可能已换：自动核销的冻结/退避/幂等键一并重置（A 类解冻契约）
      if (resetGateOpen()) for (const famConf of RESET_FAMILIES) {
        const st = resetStates.get(famConf.fam);
        if (!st) continue;
        if (!syncResetCredential(st, resolveResetCred(famConf)) &&
            (st.nextAt === Infinity || st.status === "not_configured")) st.nextAt = 0;
      }
    },
    noteSnapshotExtras(data) {   // 快照侧注入（scnet 估算等）；ledger 源数据到位即解冻
      const prevScnet = extras.scnet;
      Object.assign(extras, data || {});
      if (data && data.scnet !== undefined && JSON.stringify(data.scnet) !== JSON.stringify(prevScnet)) {
        const st = states.get("scnet");
        if (st && (st.status === "no_plan" || st.status === "network_error")) {
          st.status = "idle";
          st.nextAt = 0;   // 估算就绪：立即重查（首次启用早于首个快照的自我冻结修复）
          st.consecutiveFails = 0;   // 新账本到位等同数据源更换：清零熔断
          st.circuitUntil = 0;
        }
      }
    },
    view() {
      activeSet();   // 配置撤销立即可见，不等待下一轮联网 tick
      const sources = {};
      for (const [id, st] of states) sources[id] = entryView(st);
      const out = { active: primaryId || "", byProvider: Object.assign({}, byProvider), sources };
      const prim = primaryId ? sources[primaryId] : null;   // 兼容镜像（本版保留，浮层迁移完成后移除）
      if (prim) Object.assign(out, {
        status: prim.status, reason: prim.reason, providerId: primaryProvider,
        fetchedAt: prim.fetchedAt, stale: prim.stale, error: prim.error,
        level: prim.level, plan: prim.plan, balance: prim.balance,
        windows: prim.windows, tools: prim.tools, models: prim.models, ledger: prim.ledger,
        label: prim.label, kind: prim.kind, subscription: prim.subscription, quotaSummary: prim.quotaSummary,
        tier: prim.tier, circuitOpen: prim.circuitOpen, circuitUntil: prim.circuitUntil, consecutiveFails: prim.consecutiveFails,
      });
      /* 套餐额度消耗明细：账号额度摘要随快照下发（与 chip 同一次 quota/limit 响应；旧渲染端忽略） */
      if (quotaOn()) { out.toolDetail = qd.toolDetailView(); out.mcpUsage = qd.mcpUsageView(); }
      if (resetGateOpen()) {   // v135：重置卡独立字段（关开关不暴露旧值，fail-closed）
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
      out.autoReset = autoResetView();   // 自动核销摘要（spec §6：无凭据无 id；旧渲染端判空忽略）
      return out;
    },
    sourcesConfig() {   // ⚙ 面板数据源列表（不回显凭据值）
      resetGateOpen();   // 宿主切换开关时先广播设置，及时中止关闭的 reset 链
      const active = activeSet();
      const list = [];
      for (const a of ADAPTERS) {
        if (a.id === "custom") continue;
        const cfg = (j.secrets.sources || {})[a.id] || {};
        const accounts = Array.from(states.values()).filter((st) => adapterOf(st.id) === a && st.ctx);
        const st = accounts.find((entry) => entry.status === "ok") || accounts[0] || states.get(a.id);
        /* 熔断字段取该适配器下正在熔断的源，不取上面那一个代表状态：复合源（同适配器多账户）里
         * 另一个账户熔断时，面板这一行同样要出提示与「立即重试」（按钮本来就刷新该厂商各账户）；
         * 多个账户同时熔断时取到期最晚的那个——提示写的是「全部恢复」的时间，不会先显示一个较早的再跳变 */
        const circuitSt = accounts.reduce((latest, entry) => (
          isCircuitOpen(entry, now()) && (!latest || entry.circuitUntil > latest.circuitUntil) ? entry : latest), null) || st;
        list.push({
          id: a.id, label: a.label, kind: a.kind, defaultOn: a.defaultOn, unverified: !!a.unverified,
          /* 等级/熔断/在集（additive）：⚙ 面板「实验性」徽标、熔断提示与列表排序（在用置顶）用；旧渲染端判空不渲染 */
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
          /* v104：显式关闭的源统一报 disabled（与 entryView 同口径）——原样透传 st.status 时
           * 从未激活过的关闭源会冒充 idle，面板出现「开关已关却显示待查询」的矛盾 */
          status: cfg.enabled === false ? "disabled" : (st ? st.status : "idle"),
          busy: cfg.enabled !== false && accounts.some((entry) => !!entry.inFlight),
          fetchedAt: st ? st.fetchedAt : 0,
          /* v102：预设模板（静态白名单）+ 当前 baseUrl（域名非凭据，仅用于面板高亮选中模板；
           * apiKey/cookie/token/AK/SK 照旧不回显） */
          presets: (SOURCE_PRESETS[a.id] || {}).presets,
          keyUrl: (SOURCE_PRESETS[a.id] || {}).keyUrl,
          baseUrl: cfg.baseUrl || "",
        });
      }
      return list;
    },
    secretsPath,
    dispose() {
      autoSt.disposed = true;
      if (autoSt.ctl) { try { autoSt.ctl.abort(); } catch (e) { } }
      qd.dispose();
      client.disposeQianwenFlow();   // 千问登录流随实例销毁（在途轮询按 gen 自弃）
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
    get _state() { return states.get(primaryId) || states.get("custom") || {}; },   // 测试接缝兼容（v96 单源形状）
    _states: states,
    _adapters: ADAPTERS,
  };
  installQianwenFlow(client, j, o);   // 覆写上面的 no-op 缺省：真登录流绑定本实例的 http 与 saveSecrets
  return client;
}

module.exports = {
  createQuotaClient,
  resolveQuotaPaths,
  resolveCustomProvider,
  decryptValue,
  deriveCipherKey,
  hostCredDecrypt,   // issue #393：model-puller 套餐 token 目录同走键名代际回退单一实现
  evaluateAutoReset,       // 自动核销纯函数（auto-reset-card.md（git 历史），测试直接驱动）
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
  buildModelUsagePeriods,      // 周期引擎纯函数（A03 P1，测试直接驱动）
  modelUsageCapabilities,      // 能力证据表（22 个 adapter id；函数声明导出，不直接引用顶层常量）
  normalizeMcpUsageBody,       // 套餐额度消耗明细
  normalizeCreditUsageDetail,
  qdSelectToolLimit,
  qdToolSummary,
  createQuotaDetailController,   // 供测试直接装配控制器（结算去重等内部路径）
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
  resolveWanted(providerId) {   // v96 兼容导出（单测在用）：内置 family 判定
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
