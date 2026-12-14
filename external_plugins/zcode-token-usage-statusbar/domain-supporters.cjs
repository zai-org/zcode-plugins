"use strict";
/* 鸣谢与支持名单域（domain-supporters.cjs，主进程业务域）——RaxBox supporters：渲染端经固定 action
 * supporters-get 取公开鸣谢名单，本域负责取数、严格校验、缓存与节流，是名单进主进程的唯一入口。
 *
 * 职责与信任模型：唯一数据源是硬编码的 raw.githubusercontent.com 清单 URL（仓库 supporters-data 分支上的
 * supporters.json）。固定 URL 是有意的信任边界：名单内容只认这个地址、这个 host+path，别处一律不是数据源；
 * 渲染端不能指定 URL，也没有任何配置能改它。HTTP 层只发 GET、不带 Cookie/Auth/UA 伪装/设备 ID，头白名单
 * 只有 Accept / Accept-Encoding: identity（和有旧 etag 时的 If-None-Match）；3xx 一律按 http 失败、绝不跟随
 * ——跟随重定向等于把「固定 URL」的承诺交还给对方（302 指哪打哪），宁可不展示也不能被换源。请求全程
 * 5s 预算（含读响应体，超时 destroy）、响应体先限长 256KiB 再解析，200 才解析（304 只续 checkedAt、
 * 404 → unpublished、429 → rate_limited 带 retryAfterMs、其余 → http、TLS/连接错误 → network）。
 *
 * 解析与校验：JSON.parse 不报重复键、不挡 __proto__/constructor/prototype，而数据源是远端仓库文件，
 * 所以域内自带白名单文法的 strictParse（重复键、保留键名、深度 >32、非有限数字、尾随内容一律抛错）。
 * 快照校验与 tools/validate_supporters.py 语义一致（根键集、schemaVersion、revision 安全整数、updatedAt
 * 真实日历且 ≤ 时钟+5min、行键集、UUIDv4 去重、anonymous 互斥、名字 NFC/长度/逐码点类别、月份、
 * rev0 空种子），对拍旧缓存拒绝三种换代违规：revision 回退、同 revision 内容不同、revision 更高但
 * updatedAt 更早（reason "rollback"）。校验通过即整体替换快照（替换非合并）。
 *
 * 缓存语义： supporters-cache.json（HERE 同目录），形状 {schemaVersion, data, etag, checkedAt,
 * validatedAt}；读时懒加载（首次请求才读）、容错（损坏按无缓存）且读后重新校验；写用 tmp+renameSync
 * 原子替换，失败清 tmp 只 LOG 不抛。validatedAt 5min 内且非 force 直接答缓存（零网络）；checkedAt 超
 * 7 天的缓存不再展示（按无可用缓存处理）。显式重试距上次失败尝试 <10s → rate_limited（retryAfterMs
 * 为剩余毫秒）；429 的 Retry-After 秒数钳 [0,300000]ms 记 retryNotBefore，期间 force 也回 rate_limited。
 * 离线（netOnline false）不发请求：offline_disabled，≤7 天缓存照常展示。失败但有 ≤7 天缓存回 stale
 * 形状（ok:true, stale:true, reason=失败原因），无缓存失败回 {ok:false,status:"error"}。
 *
 * 换代语义：module 级状态即一代；single-flight 在途请求跨窗口共享（第二个调用者等同一 Promise）；
 * quiesce 等 scope.idle() 与在途结算集；exportState/importState（stateVersion:1）只交接快照、etag、
 * checkedAt/validatedAt、lastAttemptAt、retryNotBefore 这些纯数据——绝不交接 Promise/timer；dispose
 * 丢弃在途等待者登记，旧代迟到的结算不再回执、不再写缓存（换代后写盘是越权）。
 *
 * 日志红线：名单是「谁支持了这个项目」的公开册页，但本域日志只记失败事实与原因码，绝不落请求正文、
 * 快照内容、名单名字或缓存文件内容。域内不 require：https 经 deps 注入 httpsLib，netOnline 经 deps
 * 注入；Date/URL 是内核 realm 全局；定时器用绑定行进来的操作定时器（opTimeout → setTimeout：5s 预算
 * 属于已受理请求自己的有界等待，排水期照常触发）。 */
const { LOG, fs, path, opTimeout: setTimeout, clearTimeout, scope, deps: { HERE, deliverPluginRequest, httpsLib, netOnline } } = __zusageBind(module);

const SNAPSHOT_URL = "https://raw.githubusercontent.com/ByteRax/zcode-token-usage-statusbar/supporters-data/supporters.json";
const URL_FROZEN = { protocol: "https:", host: "raw.githubusercontent.com", pathname: "/ByteRax/zcode-token-usage-statusbar/supporters-data/supporters.json" };
const ACTION = "supporters-get";
const MAX_BODY_BYTES = 256 * 1024;   // 响应体先限长再解析；缓存文件同限
const FETCH_BUDGET_MS = 5000;        // 单请求含响应体读取的全程预算
const REVALIDATE_MS = 5 * 60 * 1000;          // validatedAt 5min 内零网络（v702 用户指定：24h→5min，名单发布后几分钟内自动可见）
const SHOW_MS = 7 * 24 * 60 * 60 * 1000;      // checkedAt 超 7 天的缓存不再展示
const RETRY_GAP_MS = 10 * 1000;      // 距上次失败尝试的最小间隔
const RETRY_AFTER_MAX_MS = 5 * 60 * 1000;     // 429 Retry-After 的钳制上限
const MAX_SUPPORTERS = 1000;
const MAX_SAFE = 9007199254740991;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const STAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
/* v691：month 放宽为「YYYY-MM 或 YYYY-MM-DD」（用户要求显示到日）；日必须真实日历（2 月 30 拒）。 */
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?$/;
function realCalendarDay(stamp) {   // 已过 MONTH_RE 的串才进来：年月日逐字段回对
  const y = +stamp.slice(0, 4), mo = +stamp.slice(5, 7), d = +stamp.slice(8, 10);
  const back = new Date(Date.UTC(y, mo - 1, d));
  return back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d;
}
const CONTROLISH_RE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;   // U+200D（ZWJ，类别 Cf）单独豁免
const JSON_MAX_DEPTH = 32;
/* 头像 URL 白名单（v690）：只认本数据源同域同径的 .webp——头像与名单同一个信任边界，绝不放开任意图床。
 * 可选键：缺失=未授权头像（旧数据/旧版本完全兼容）；匿名行恒无头像。 */
const AVATAR_ORIGIN = "https://raw.githubusercontent.com";
const AVATAR_PATH_PREFIX = "/ByteRax/zcode-token-usage-statusbar/supporters-data/assets/";
const AVATAR_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.webp$/;
function validAvatarUrl(url) {
  if (typeof url !== "string" || url.length > 200) return false;
  let u;
  try { u = new URL(url); } catch (e) { return false; }
  return u.protocol === "https:" && u.origin === AVATAR_ORIGIN
    && u.pathname.startsWith(AVATAR_PATH_PREFIX)
    && AVATAR_RE.test(u.pathname.slice(AVATAR_PATH_PREFIX.length))
    && !u.search && !u.hash && !u.username && !u.password && !u.port;
}
/* 数字口径（A7 审查备案）：strictParse 按值语义（JSON.parse 同），"revision": 1.0 / 9e15 归一为有限数后由
 * 上面的整数与上界检查把关——参考实现 tools/validate_supporters.py 按 Python 语法整数拒绝同一输入。
 * 发布侧（Python CLI/参考工具）更严，运行时只会在发布侧放行后才见到该值，故运行时从宽无名单错误路径。 */

/* health 用的契约样本：tests/fixtures/supporters/valid-empty.json 的内嵌副本（域装配在运行目录，
 * 不回读仓库 fixture；校验器必须认它、必须拒被篡改的一份，两关同过才算校验器活着）。 */
const HEALTH_VALID_TEXT = '{\n  "schemaVersion": 1,\n  "revision": 0,\n  "updatedAt": "2026-12-07T00:00:00Z",\n  "supporters": []\n}\n';
const HEALTH_TAMPERED_TEXT = HEALTH_VALID_TEXT.replace('"schemaVersion": 1', '"schemaVersion": 2');

/* ---------- strictParse：白名单文法的严格 JSON 解析器 ----------
 * 只认对象/数组/字符串/数字/true/false/null；重复键、保留键名（__proto__/constructor/prototype）、
 * 深度超限、非有限数字、尾随内容一律抛错。远端数据源的 JSON 恶意程度按「故意构造」对待。 */
function isForbiddenKey(key) {
  return key === "__proto__" || key === "constructor" || key === "prototype";
}
function strictParse(text) {
  const src = typeof text === "string" ? text : "";
  const n = src.length;
  let i = 0;
  let depth = 0;
  const fail = (what) => { throw new Error("strictParse: " + what); };
  const ws = () => { while (i < n) { const c = src[i]; if (c !== " " && c !== "\t" && c !== "\n" && c !== "\r") break; i++; } };
  const digits = () => { const start = i; while (i < n && src[i] >= "0" && src[i] <= "9") i++; return i > start; };
  function string() {
    i++;   // 开引号
    let out = "";
    for (;;) {
      if (i >= n) fail("unterminated string");
      const c = src[i];
      if (c === '"') { i++; return out; }
      if (c === "\\") {
        const e = src[i + 1];
        if (e === '"') { out += '"'; i += 2; }
        else if (e === "\\") { out += "\\"; i += 2; }
        else if (e === "/") { out += "/"; i += 2; }
        else if (e === "b") { out += "\b"; i += 2; }
        else if (e === "f") { out += "\f"; i += 2; }
        else if (e === "n") { out += "\n"; i += 2; }
        else if (e === "r") { out += "\r"; i += 2; }
        else if (e === "t") { out += "\t"; i += 2; }
        else if (e === "u") {
          const hex = src.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail("bad \\u escape");
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
        } else fail("bad escape");
        continue;
      }
      if (src.charCodeAt(i) < 0x20) fail("raw control character");
      out += c;
      i++;
    }
  }
  function number() {
    const start = i;
    if (src[i] === "-") i++;
    if (src[i] === "0") i++;
    else if (!digits()) fail("bad number");
    if (src[i] === ".") { i++; if (!digits()) fail("bad number"); }
    if (src[i] === "e" || src[i] === "E") {
      i++;
      if (src[i] === "+" || src[i] === "-") i++;
      if (!digits()) fail("bad number");
    }
    const v = Number(src.slice(start, i));
    if (!Number.isFinite(v)) fail("non-finite number");
    return v;
  }
  function object() {
    if (++depth > JSON_MAX_DEPTH) fail("too deep");
    i++; ws();
    const out = {};
    if (src[i] === "}") { depth--; i++; return out; }
    for (;;) {
      ws();
      if (src[i] !== '"') fail("bad key");
      const key = string();
      ws();
      if (src[i] !== ":") fail("missing colon");
      i++;
      if (isForbiddenKey(key)) fail("forbidden key");
      if (Object.prototype.hasOwnProperty.call(out, key)) fail("duplicate key");
      out[key] = value();
      ws();
      if (src[i] === ",") { i++; continue; }
      if (src[i] === "}") { depth--; i++; return out; }
      fail("bad object");
    }
  }
  function array() {
    if (++depth > JSON_MAX_DEPTH) fail("too deep");
    i++; ws();
    const out = [];
    if (src[i] === "]") { depth--; i++; return out; }
    for (;;) {
      out.push(value());
      ws();
      if (src[i] === ",") { i++; continue; }
      if (src[i] === "]") { depth--; i++; return out; }
      fail("bad array");
    }
  }
  function value() {
    ws();
    if (i >= n) fail("unexpected end");
    const c = src[i];
    if (c === "{") return object();
    if (c === "[") return array();
    if (c === '"') return string();
    if (c === "t" && src.slice(i, i + 4) === "true") { i += 4; return true; }
    if (c === "f" && src.slice(i, i + 5) === "false") { i += 5; return false; }
    if (c === "n" && src.slice(i, i + 4) === "null") { i += 4; return null; }
    if (c === "-" || (c >= "0" && c <= "9")) return number();
    fail("unexpected character");
  }
  const parsed = value();
  ws();
  if (i !== n) fail("trailing content");
  return parsed;
}

/* ---------- 快照校验：与 tools/validate_supporters.py 语义一致 ----------
 * 单点失败全部 reason "invalid_data"；对拍旧缓存的三种换代违规 reason "rollback"。只抛「原因码 + 固定
 * 短语」，细节里没有名单内容。 */
function stampMs(stamp) {   // 已过 STAMP_RE 的串才进来：真实日历（2 月 30、13 月、0000 年）逐字段回对
  const y = +stamp.slice(0, 4), mo = +stamp.slice(5, 7), d = +stamp.slice(8, 10), h = +stamp.slice(11, 13), mi = +stamp.slice(14, 16), s = +stamp.slice(17, 19);
  const back = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  return back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d
    && back.getUTCHours() === h && back.getUTCMinutes() === mi && back.getUTCSeconds() === s ? back.getTime() : NaN;
}
function jsonEqual(a, b) {   // JSON 值的深比较：对象按键名集合比（与键序无关），语义同参考实现的 dict ==
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let k = 0; k < a.length; k++) if (!jsonEqual(a[k], b[k])) return false;
    return true;
  }
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  ka.sort(); kb.sort();
  for (let k = 0; k < ka.length; k++) if (ka[k] !== kb[k] || !jsonEqual(a[ka[k]], b[kb[k]])) return false;
  return true;
}
function validateSnapshot(data, opts) {
  const nowMs = opts && opts.now !== undefined ? opts.now : Date.now();
  const previous = opts && opts.previous;
  const bad = (detail, reason) => {
    const e = new Error("supporters snapshot rejected: " + detail);
    e.reason = reason || "invalid_data";
    throw e;
  };
  if (!data || typeof data !== "object" || Array.isArray(data)) bad("invalid root fields");
  if (Object.keys(data).sort().join(",") !== "revision,schemaVersion,supporters,updatedAt") bad("invalid root fields");
  const { schemaVersion, revision, updatedAt, supporters } = data;
  if (typeof schemaVersion !== "number" || !Number.isInteger(schemaVersion) || schemaVersion !== 1) bad("unsupported schema");
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 0 || revision > MAX_SAFE) bad("invalid revision");
  if (typeof updatedAt !== "string" || !STAMP_RE.test(updatedAt)) bad("invalid updatedAt format");
  const stamp = stampMs(updatedAt);
  if (!(stamp <= nowMs + 5 * 60 * 1000)) bad("updatedAt is in the future");
  if (!Array.isArray(supporters) || supporters.length > MAX_SUPPORTERS) bad("invalid supporters count/type");
  if (revision === 0 && supporters.length) bad("revision zero reserved for empty seed");
  const seen = new Set();
  for (const row of supporters) {
    const keys = Object.keys(row);
    const keySig = keys.sort().join(",");
    /* avatar 可选键（v690）：四键=旧形态（无头像），五键=带头像；其余键集一律拒绝 */
    if (!row || typeof row !== "object" || Array.isArray(row) ||
      (keySig !== "anonymous,id,month,name" && keySig !== "anonymous,avatar,id,month,name")) bad("invalid supporter fields");
    const { id, anonymous, name, month } = row;
    const avatar = row.avatar === undefined ? null : row.avatar;
    if (typeof id !== "string" || !UUID_RE.test(id) || seen.has(id)) bad("invalid supporter ID");
    seen.add(id);
    if (typeof anonymous !== "boolean") bad("invalid anonymous flag");
    if (anonymous) {
      if (name !== null || month !== null || avatar !== null) bad("anonymous record exposes fields");
      continue;
    }
    if (avatar !== null && !validAvatarUrl(avatar)) bad("invalid avatar url");
    if (typeof name !== "string" || name !== name.trim() || !name.trim()) bad("invalid name length/whitespace");
    const cps = [...name];
    if (cps.length < 1 || cps.length > 48) bad("invalid name length/whitespace");
    if (name.normalize("NFC") !== name) bad("name must be NFC");
    for (const ch of cps) {
      if (ch === "<" || ch === ">") bad("forbidden name character");
      if (ch !== "\u200d" && CONTROLISH_RE.test(ch)) bad("forbidden name character");
    }
    if (month !== null) {
      if (typeof month !== "string" || !MONTH_RE.test(month)) bad("invalid month");
      if (+month.slice(0, 4) < 1) bad("month after updatedAt or invalid year");
      if (month.length === 10 && !realCalendarDay(month)) bad("invalid month");
      /* ≤ updatedAt＋24h 时区宽容窗（v691.1 用户实报）：UTC 基准会让东八区维护者当天全天录不进本地当天。
       * 窗＝updatedAt UTC 日＋1 天（对东八即最多可录到本地「明天」16h/天，R1 审查纠正表述）；仍是有界反伪造。
       * YYYY-MM 月形态同用窗的年月：否则每月首日东八早间录不进当月（同款时区盲点，R1 发现 2）。 */
      const nextDay = stampMs(updatedAt) + 24 * 60 * 60 * 1000;
      const nextDayStamp = new Date(nextDay).toISOString().replace(/\.\d{3}Z$/, "Z");
      if (month > (month.length === 10 ? nextDayStamp : nextDayStamp.slice(0, 7))) bad("month after updatedAt or invalid year");
    }
  }
  if (previous !== undefined && previous !== null) {
    validateSnapshot(previous, { now: nowMs });
    if (revision < previous.revision) bad("revision rollback", "rollback");
    if (revision === previous.revision && !jsonEqual(data, previous)) bad("same revision with changed data", "rollback");
    if (revision !== previous.revision && stamp < stampMs(previous.updatedAt)) bad("updatedAt rollback", "rollback");
  }
  return supporters.length;
}

/* ---------- 缓存：懒加载、容错、读后重校验、tmp+renameSync 原子写 ---------- */
let cacheLoaded = false;      // 首次请求才读盘
let cache = null;             // { snapshot, etag, checkedAt, validatedAt }
let inflight = null;          // single-flight：当前在途网络尝试（所有窗口共享同一 Promise）
const inflightSet = new Set();   // quiesce 的在途结算集
let lastFailureAt = 0;        // 上次失败尝试时刻（10s 重试间隔的基准）
let retryNotBefore = 0;       // 429 钳制出的下一拍
let disposed = false;         // 旧代迟到结算的写盘与回执闸
const cachePath = () => path.join(HERE, "supporters-cache.json");
function loadCache() {
  if (cacheLoaded) return cache;
  cacheLoaded = true;
  try {
    const rawBytes = fs.readFileSync(cachePath());
    const raw = rawBytes.toString("utf8");
    if (rawBytes.length <= MAX_BODY_BYTES + 1024) {   // 按字节限长（A7 审查：string.length 是 UTF-16 code unit 口径）；信封自身很小，超界按损坏
      const env = strictParse(raw);
      if (env && typeof env === "object" && !Array.isArray(env) && env.schemaVersion === 1
        && env.data && typeof env.data === "object" && !Array.isArray(env.data)
        && (env.etag === null || typeof env.etag === "string")
        && typeof env.checkedAt === "string" && STAMP_RE.test(env.checkedAt)
        && typeof env.validatedAt === "string" && STAMP_RE.test(env.validatedAt)) {
        validateSnapshot(env.data, { now: Date.now() });   // 读后重新校验：坏数据按无缓存
        cache = { snapshot: env.data, etag: env.etag, checkedAt: env.checkedAt, validatedAt: env.validatedAt };
      }
    }
  } catch (e) { cache = null; }   // 缺文件与损坏一律按无缓存
  return cache;
}
function persistCache() {
  if (!cache) return;
  const tmp = cachePath() + ".tmp";
  try {
    /* mode 0600（specs §3「POSIX 0600 尽力」，quota-secrets 同款）：名单本身公开，但缓存不该比运行目录其它状态更宽 */
    fs.writeFileSync(tmp, JSON.stringify({ schemaVersion: 1, data: cache.snapshot, etag: cache.etag, checkedAt: cache.checkedAt, validatedAt: cache.validatedAt }), { mode: 0o600 });
    fs.renameSync(tmp, cachePath());
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) { }
    LOG("supporters cache write failed:", e && e.message);   // 只记失败事实；正文与名字不进日志
  }
}
function cacheAgeMs(entry, now) {
  const t = stampMs(entry.checkedAt);
  return Number.isFinite(t) ? now - t : Infinity;
}
function freshCache(now) {   // ≤7 天可展示；过期按无可用缓存
  const c = loadCache();
  return c && cacheAgeMs(c, now) <= SHOW_MS ? c : null;
}

/* ---------- 网络：固定 URL、头白名单、5s 预算、先限长再解析 ---------- */
function urlFrozen(url) {
  return !!url && url.protocol === URL_FROZEN.protocol && url.host === URL_FROZEN.host && url.pathname === URL_FROZEN.pathname
    && !url.search && !url.hash && !url.username && !url.password && !url.port;
}
function finishAttempt(outcome, at) {
  if (disposed) return { ok: false, status: "error", data: null, reason: "internal" };   // 旧代迟到结算：无人收，且绝不写盘
  const nowIso = isoStamp(at);
  if (outcome.kind === "ok") {
    cache = { snapshot: outcome.snapshot, etag: outcome.etag || null, checkedAt: nowIso, validatedAt: nowIso };
    persistCache();
    return { ok: true, status: outcome.snapshot.supporters.length ? "ready" : "empty", data: outcome.snapshot, checkedAt: nowIso, source: "network", stale: false };
  }
  if (outcome.kind === "not-modified") {   // 304 也是一次成功验证（specs/architecture §3）：checkedAt 与 validatedAt 同续，24h TTL 重启；快照内容与 updatedAt 原样
    cache.checkedAt = nowIso;
    cache.validatedAt = nowIso;
    persistCache();
    return { ok: true, status: cache.snapshot.supporters.length ? "ready" : "empty", data: cache.snapshot, checkedAt: nowIso, source: "network", stale: false };
  }
  lastFailureAt = at;
  if (outcome.reason === "rate_limited") retryNotBefore = at + (outcome.retryAfterMs || 0);
  LOG("supporters fetch failed:", outcome.reason);
  const fresh = freshCache(at);
  if (fresh) return { ok: true, status: "stale", data: fresh.snapshot, checkedAt: fresh.checkedAt, source: "cache", stale: true, reason: outcome.reason };
  const shape = { ok: false, status: "error", data: null, reason: outcome.reason };
  if (outcome.reason === "rate_limited") shape.retryAfterMs = outcome.retryAfterMs || 0;
  return shape;
}
function isoStamp(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}
function performFetch() {
  return new Promise((resolve) => {
    let settled = false;
    let body = "";
    let bodyBytes = 0;
    let req = null;
    let budget = null;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      if (budget !== null) clearTimeout(budget);
      try { if (req && typeof req.destroy === "function") req.destroy(); } catch (e) { }
      resolve(finishAttempt(outcome, Date.now()));
    };
    let parsed;
    try { parsed = new URL(SNAPSHOT_URL); } catch (e) { return finish({ kind: "fail", reason: "http" }); }
    if (!urlFrozen(parsed)) return finish({ kind: "fail", reason: "http" });   // 常量被改坏按编程错误拒发
    const cached = loadCache();
    const headers = { "Accept": "application/json, text/plain;q=0.8", "Accept-Encoding": "identity" };
    if (cached && typeof cached.etag === "string" && cached.etag) headers["If-None-Match"] = cached.etag;
    const onRes = (res) => {
      const code = res && res.statusCode;
      if (code >= 300 && code < 400 && code !== 304) return finish({ kind: "fail", reason: "http" });   // 拒绝重定向：绝不跟随（304 是缓存续期，不算跳转）
      try { if (typeof res.setEncoding === "function") res.setEncoding("utf8"); } catch (e) { }
      res.on("data", (chunk) => {
        if (settled) return;
        body += chunk;
        bodyBytes += Buffer.byteLength(chunk);
        if (bodyBytes > MAX_BODY_BYTES) finish({ kind: "fail", reason: "invalid_data" });   // 先限长再解析；finish 内 destroy
      });
      res.on("error", () => finish({ kind: "fail", reason: "network" }));
      res.on("end", () => {
        if (settled) return;
        if (code === 304) {
          return finish(cached && typeof cached.etag === "string" && cached.etag ? { kind: "not-modified" } : { kind: "fail", reason: "http" });
        }
        if (code === 200) {
          let snap;
          try {
            snap = strictParse(body);
            validateSnapshot(snap, { now: Date.now(), previous: cached ? cached.snapshot : null });
          } catch (e) {
            return finish({ kind: "fail", reason: e && e.reason === "rollback" ? "rollback" : "invalid_data" });
          }
          const etag = res.headers && typeof res.headers.etag === "string" ? res.headers.etag : null;
          return finish({ kind: "ok", snapshot: snap, etag });
        }
        if (code === 404) return finish({ kind: "fail", reason: "unpublished" });
        if (code === 429) {
          const ra = res.headers ? res.headers["retry-after"] : null;
          const sec = typeof ra === "string" && /^\d+$/.test(ra.trim()) ? parseInt(ra, 10) : 0;
          return finish({ kind: "fail", reason: "rate_limited", retryAfterMs: Math.min(Math.max(sec * 1000, 0), RETRY_AFTER_MAX_MS) });
        }
        return finish({ kind: "fail", reason: "http" });
      });
    };
    try {
      req = httpsLib.request(SNAPSHOT_URL, { method: "GET", headers }, onRes);
    } catch (e) {
      return finish({ kind: "fail", reason: "network" });
    }
    req.on("error", () => finish({ kind: "fail", reason: "network" }));
    budget = setTimeout(() => finish({ kind: "fail", reason: "timeout" }), FETCH_BUDGET_MS);
    req.end();
  });
}

/* ---------- 请求处理：形状裁决 → 离线 → TTL → 节流 → single-flight 网络 ---------- */
const INVALID_REQUEST = { ok: false, status: "error", data: null, reason: "invalid_request" };
async function serve(req) {
  if (!req || typeof req !== "object" || Array.isArray(req) || req.action !== ACTION) return INVALID_REQUEST;
  let force = false;
  for (const key of Object.keys(req)) {
    if (key === "action" || key === "requestId") continue;
    if (key === "force") {
      if (typeof req.force !== "boolean") return INVALID_REQUEST;
      force = req.force;
      continue;
    }
    return INVALID_REQUEST;   // 其它键一律拒绝：契约面上没有可协商的字段
  }
  const now = Date.now();
  const cached = loadCache();
  let online;
  try { online = netOnline(); } catch (e) { online = true; }
  if (online === false) {   // 离线不发请求：≤7 天缓存照常展示，过期只如实标 stale
    const fresh = freshCache(now);
    const shape = { ok: false, status: "offline_disabled", data: fresh ? fresh.snapshot : null, stale: cached ? cacheAgeMs(cached, now) > SHOW_MS : false, reason: "offline" };
    if (cached) shape.checkedAt = cached.checkedAt;
    return shape;
  }
  if (cached && !force) {
    const validated = stampMs(cached.validatedAt);
    if (Number.isFinite(validated) && now - validated < REVALIDATE_MS) {
      return { ok: true, status: cached.snapshot.supporters.length ? "ready" : "empty", data: cached.snapshot, checkedAt: cached.checkedAt, source: "cache", stale: false };
    }
  }
  if (inflight) return inflight;   // single-flight 先于节流：在途请求跨窗口共享（加入它不产生新 GET，不算绕过节流）
  if (retryNotBefore > now || now - lastFailureAt < RETRY_GAP_MS) {   // 节流：force 也不豁免
    const until = retryNotBefore > now ? retryNotBefore : lastFailureAt + RETRY_GAP_MS;
    const fresh = freshCache(now);
    const shape = { ok: false, status: "error", data: fresh ? fresh.snapshot : null, reason: "rate_limited", retryAfterMs: Math.max(0, until - now) };
    if (fresh) shape.checkedAt = fresh.checkedAt;   // F3（复审）：UI stale 行「最近检查」取真检查时刻，别回退显示 updatedAt
    return shape;
  }
  const attempt = performFetch();
  const tracked = attempt.finally(() => {
    inflightSet.delete(tracked);
    if (inflight === tracked) inflight = null;
  });
  inflight = tracked;
  inflightSet.add(tracked);
  return tracked;
}
async function handleRequest(req, wc) {
  let shape;
  try {
    shape = await serve(req);   // 网络 + 缓存写全部 await 完再 respond（路由跟踪的就是这个 Promise）
  } catch (e) {
    LOG("supporters request failed:", e && e.message);
    shape = { ok: false, status: "error", data: null, reason: "internal" };
  }
  deliverPluginRequest(wc, req && req.requestId, shape);
}

module.exports = { id: "supporters", abi: 1, dependencies: [], stateVersion: 1,
  create() {
    return {
      activate() { },   // 惰性：不预读缓存、不预发请求，首次 supporters-get 才动盘与网
      health() {   // 真逻辑自检：固定 URL 形状 + 校验器对契约样本一认一拒 + 接线在位
        try {
          if (!urlFrozen(new URL(SNAPSHOT_URL))) return { ok: false, detail: "snapshot url out of order" };
          validateSnapshot(strictParse(HEALTH_VALID_TEXT), { now: Date.now() });
          let rejected = false;
          try { validateSnapshot(strictParse(HEALTH_TAMPERED_TEXT), { now: Date.now() }); } catch (e) { rejected = true; }
          if (!rejected || HEALTH_TAMPERED_TEXT === HEALTH_VALID_TEXT) return { ok: false, detail: "snapshot validator out of order" };
          const wired = !!httpsLib && typeof httpsLib.request === "function" && typeof netOnline === "function" && typeof deliverPluginRequest === "function";
          return wired ? { ok: true } : { ok: false, detail: "supporters wiring missing" };
        } catch (e) { return { ok: false, detail: "supporters validator out of order" }; }
      },
      quiesce() {   // 排水等在途 GET 与其缓存写结算（网络 ≤5s 预算兜底）；时限与超时策略按组登记在内核
        return Promise.all([scope.idle()].concat(Array.from(inflightSet, (p) => p.catch(() => { }))));
      },
      exportState() {   // 只交接纯数据：快照 + etag + 三个时刻；Promise/timer 永不过代
        const c = loadCache();
        return { stateVersion: 1, snapshot: c ? c.snapshot : null, etag: c ? c.etag : null,
          checkedAt: c ? c.checkedAt : null, validatedAt: c ? c.validatedAt : null,
          lastAttemptAt: lastFailureAt || null, retryNotBefore: retryNotBefore || null };
      },
      importState(prev) {
        if (!prev || prev.stateVersion !== 1) return;
        if (prev.retryNotBefore) retryNotBefore = prev.retryNotBefore;
        if (prev.lastAttemptAt) lastFailureAt = prev.lastAttemptAt;
        if (prev.snapshot && typeof prev.checkedAt === "string" && STAMP_RE.test(prev.checkedAt)
          && typeof prev.validatedAt === "string" && STAMP_RE.test(prev.validatedAt)) {
          try {
            validateSnapshot(prev.snapshot, { now: Date.now() });   // 交接同样重校验：宁可重读盘也不接管坏数据
            cache = { snapshot: prev.snapshot, etag: typeof prev.etag === "string" ? prev.etag : null, checkedAt: prev.checkedAt, validatedAt: prev.validatedAt };
            cacheLoaded = true;
          } catch (e) { /* 无效交接：保持懒加载，首次请求按磁盘实况来 */ }
        }
      },
      dispose() {   // 丢弃在途等待者登记：旧代迟到的结算不再进换代排水，也绝不写缓存
        disposed = true;
        inflight = null;
        inflightSet.clear();
      },
      api: { handleRequest },
    };
  },
};
