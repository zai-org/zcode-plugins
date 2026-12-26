"use strict";
/* 主进程业务域 market-settings：行情设置主进程桥（D07′；原 inject-main.cjs 的 market settings 区块）。
 * Market V4.0（契约 B，specs/market-v4-bridge-contract.md §8）：配置与状态文件都在运行目录
 * （market-v4-config.json / market-v4-status.json），与行情扩展共一把锁 market-v4-config.json.lock；
 * V3 文件（market-config.json 等）互不相干：不读、不写、不删除，临时文件前缀与目录监听过滤同切 V4。
 * 域内状态只有目录监听与去抖/重试定时器句柄，没有需要跨代交接的东西。由 main-supervisor.cjs 按代际装配、
 * 经 ready 清单热换。原内核顶层的启动调用 zuMarketWatchStart() 挪进 activate()。
 * 换代：排水先收监听面（去抖/重试定时器与 watcher），再等已受理的写走完锁内读改写（上限 3 秒，超时推迟
 * 换代——锁内读改写不能被打断，否则本进程留下的锁要等别的进程按残留接管）；换代推迟或回退时旧代 resume
 * 重建监听并补推一帧，新代 replay 补推一帧，排水窗口里漏掉的文件事件由此补齐。
 * 定时器口径：去抖与慢重试排的是新工作，用作用域定时器（排水期不触发）；锁等待是已受理操作自己的等待，
 * 用操作定时器 opTimeout（排水期照常重试）。
 * 配置归一口径照契约 §8.1（与挂载 normalizeMarketConfig 同口径，跨层一致性由 tests/market-settings-roundtrip.test.cjs
 * 对撞）；单键非法回该键默认（诊断归挂载 settings 分节的 config.diagnostics，域内不落日志避免推送期刷屏）。
 * 准入镜像与 src/market/providers/01-admission.cjs 的 16 条登记表同源（一致性由 inject-market-settings.test.cjs
 * 对构建产物 market-engine.cjs 的 PROVIDER_ADMISSION / PROVIDER_DEFAULTS 锁定）。 */
const { LOG, fs, path, setTimeout, opTimeout, clearTimeout, scope, deps: { randomBytes, HERE, webContents, isMainWindowState, isLocalHostPage, deliverPluginRequest, pushPluginState } } = __zusageBind(module);

/* ---------- market settings (D07′)：行情配置的主进程桥（Market V4.0，契约 B） ----------
 * 配置与状态落在运行目录 market-v4-config.json / market-v4-status.json（与 ext-open-request.json 同一 HERE），
 * 与行情扩展共一把锁 market-v4-config.json.lock（§2.2：独占创建写 pid，异步重试等待，残留按 mtime 判）。
 * V3 文件（market-config.json / market-status.json / market-credential-request.json 等）不读、不写、不删除。
 * 深度校验归行情扩展；这里只做浅校验与「文件里的值叠在默认值上」的回显，不认识的键不回显也不删。
 * 四张 V4 登记表用 var 声明：一致性用例经切片沙箱直读（const 不会落成沙箱全局）。 */
var MARKET_CFG_NAME = "market-v4-config.json";
var MARKET_STATUS_NAME = "market-v4-status.json";
var MARKET_LOCK_NAME = "market-v4-config.json.lock";
/* 准入登记镜像（V4-03）：与 src/market/providers/01-admission.cjs 的 18 条登记表同源——
 * 10 个免 key 且实测通过的 APPROVED 源、4 个需凭据的 APPROVED 源（tickflow/finnhub/jin10，金十 2026-12-12
 * 解禁；hithink 2026-12-12 接入，官方规范已核）。
 * bls / twelvedata 已于 2026-12-17 按用户令彻底退役（登记表删行、适配器留档不注册）。
 * 主进程不加载引擎，consent 记录的 admission 取这份镜像的当前登记状态。 */
var MARKET_PROVIDER_ADMISSION_MIRROR = {
  sina: "APPROVED", tencent: "APPROVED", eastmoney: "APPROVED",
  coingecko: "APPROVED", coinbase: "APPROVED", frankfurter: "APPROVED", ustreasury: "APPROVED",
  fred: "APPROVED", fednews: "APPROVED", "builtin-calendar": "APPROVED",
  tickflow: "APPROVED", finnhub: "APPROVED", jin10: "APPROVED", hithink: "APPROVED",
  /* LeekFund 线（2026-12-16）：两新源 APPROVED + 默认关闭（免 key、冒烟后转正）。 */
  tiantian: "APPROVED", "eastmoney-data": "APPROVED",
  "sina-boards": "APPROVED",
  /* 加固轮（2026-12-16）：牛熊风向标 APPROVED + 默认关闭（P3 冒烟通过、无 robots）。 */
  "eastmoney-emdatah5": "APPROVED",
};
/* 「APPROVED 且需凭据」的源：market-credential-write 只认这四个 id，其它 → invalid-input（契约 §4 credential.set）。 */
var MARKET_PROVIDER_NEEDS_CREDENTIAL = { tickflow: true, finnhub: true, jin10: true, hithink: true };
/* 「APPROVED 但默认关闭」的源（LeekFund 线 LK-06）：条款已审、受控冒烟未执行前不默认开启——
 * 与引擎 PROVIDER_DEFAULTS 同口径（转正时从这份集合摘除并同步引擎默认表）。 */
var MARKET_PROVIDER_DEFAULT_OFF = {};   // 2026-12-16 维护者决定：四源（tiantian/eastmoney-data/sina-boards/eastmoney-emdatah5）默认改为开启；机制保留给未来的「APPROVED 但默认关」源
/* 引擎能力清单（src/market/core/00-const.cjs MKT_CAPABILITIES_STAGE_A 同表镜像）：market_routes 能力名白名单。
 * LeekFund 线（2026-12-16）：13 个新能力名先行入册；贯通前无 provider 声明 → fail-closed。
 * 加固轮（2026-12-16）：+market.hotTheme（emdatah5 波，同波已接 provider 与挂载投影）。 */
var MARKET_CAPABILITIES = ["instrument.search", "quote.latest", "quote.batch", "chart.intraday", "chart.sparkline",
  "calendar.economic", "news.feed", "news.search", "chart.ohlc", "macro.series", "fundamental.snapshot",
  "calendar.trading", "trading.clock",
  "fund.search", "fund.nav.latest", "fund.nav.history", "fund.estimate",
  "fund.ranking", "fund.profile", "fund.holdings",
  "sector.list", "sector.members", "sector.flow",
  "market.breadth", "instrument.flow", "disclosure.list", "market.hotTheme"];
/* 自选精选预设（契约 §8「首次启动」；ADR §2 例）：8 项、highFreq [XAUUSD]、内置组 indices/metals/crypto。
 * 只在 market_watchlist 键缺失（首次启动）时用；键存在但结构非法 → 空自选（绝不静默换成预设覆盖用户数据）。
 * 声明为函数返回新副本：归一结果不与共享表别名（外部改了返回值不能污染预设）。 */
var MARKET_WATCHLIST_PRESET = {
  version: 4, revision: 0,
  groups: [
    { id: "indices", name: "指数", builtin: true },
    { id: "metals", name: "贵金属", builtin: true },
    { id: "crypto", name: "加密", builtin: true },
  ],
  items: [
    "commodity:spot:XAUUSD", "commodity:spot:XAGUSD", "index:SSE:000001",
    "index:HKEX:HSI", "index:US:SPX", "fx:USD:JPY", "crypto:spot:BTCUSD", "macro:US:DGS10",
  ],
  highFreq: ["commodity:spot:XAUUSD"],
  memberships: {
    indices: ["index:SSE:000001", "index:HKEX:HSI", "index:US:SPX"],
    metals: ["commodity:spot:XAUUSD", "commodity:spot:XAGUSD"],
    crypto: ["crypto:spot:BTCUSD"],
  },
};
var MARKET_PROVIDER_IDS = Object.keys(MARKET_PROVIDER_ADMISSION_MIRROR);
var MARKET_INSTRUMENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;   // 契约 §8.1 资产 ID 形状
var MARKET_GROUP_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;                 // 契约 §8.1 groupId 形状
var MARKET_GROUP_RESERVED = { all: true };                             // 保留字（__proto__/constructor/prototype 是原型链键，另行排除）
const MARKET_BOOL_KEYS = ["market_enabled", "market_nav_enabled", "market_chip_enabled", "market_chip_portfolio_summary"];
const MARKET_ENUM_KEYS = { market_chip_mode: ["fixed", "compact", "detail", "rotate", "multi", "hidden"], market_color_mode: ["cn", "intl", "neutral"] };   // neutral＝中性低干扰（LF-103）   // rotate＝轮播已关注资产；multi＝自选前 3 只静态拼接（LK-12，与挂载同口径）
const MARKET_WATCH_MS = 200;   // 目录事件去抖（§3 允许 150–300ms）
const MARKET_OBJ_MAX_CHARS = 64 * 1024;   // market_routes / market_watchlist 序列化后的字符上限（内容深度归扩展校验，这里只防超大对象）
const MARKET_CRED_REQ_NAME = "market-v4-credential-request.json";
const MARKET_CRED_ACK_NAME = "market-v4-credential-ack.json";
const MARKET_CRED_ACK_WAIT_MS = 5000;
/* Token 形状：与行情视图设置页、⚙ 面板、挂载 credential.set／凭据请求文件同一口径。
 * 2026-12-13 从 256 放宽到 4096：同花顺 API Key 是约 900 字符的 JWE（真机输入框里 930），旧上限让「保存」一直灰着。
 * 同日补字符门：首尾空白去掉后只含可见 ASCII（无空格）——凭据要放进 HTTP 请求头，中文、全角、空格、换行发不出去，
 * 只查长度会把一段中文备注当凭据收下，之后每次请求都报含糊的「网络异常」。 */
const MARKET_CRED_TOKEN_MAX = 4096;
const MARKET_CRED_TOKEN_RE = /^[\x21-\x7e]+$/;
function zuMarketCredentialTokenOk(token) {
  const t = typeof token === "string" ? token.trim() : "";
  return t.length >= 8 && t.length <= MARKET_CRED_TOKEN_MAX && MARKET_CRED_TOKEN_RE.test(t);
}
function zuMarketSleep(ms) { return new Promise((r) => opTimeout(r, ms)); }
function zuMarketCfgPath(dir) { return path.join(dir, MARKET_CFG_NAME); }
function zuMarketPidAlive(pid) {
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return !!(e && e.code === "EPERM"); }
}
/* 读锁内容：JSON {pid, token, createdAt}；旧格式（纯 pid 十进制文本）按 pid 兼容读取（ADR D25）。 */
function zuMarketReadLockOwner(lockPath) {
  let v;
  try { v = JSON.parse(fs.readFileSync(lockPath, "utf8")); } catch (e) { return null; }
  if (typeof v === "number") return { pid: v };
  return v && typeof v === "object" ? { pid: v.pid, token: v.token, createdAt: v.createdAt } : null;
}
async function zuMarketAcquireLock(opts) {
  const waitMs = opts && opts.waitMs !== undefined ? opts.waitMs : 2000;
  const staleMs = opts && opts.staleMs !== undefined ? opts.staleMs : 10000;
  const leaseMs = opts && opts.leaseMs !== undefined ? opts.leaseMs : 60000;
  const retryMs = opts && opts.retryMs !== undefined ? opts.retryMs : 25;
  const lockPath = path.join(opts.dir, MARKET_LOCK_NAME);
  fs.mkdirSync(opts.dir, { recursive: true });   // 运行目录可能还没建（全新安装）：取锁前先建，与写入侧同口径
  const deadline = Date.now() + waitMs;
  const token = randomBytes(8).toString("hex");
  for (;;) {
    let fd;
    try {
      fd = fs.openSync(lockPath, "wx");   // 独占创建
    } catch (e) {
      if (!e || e.code !== "EEXIST") throw e;   // 目录缺失等真错误不当竞争吞掉
      /* 残留回收（ADR D25，取代「mtime 超时即删」）：mtime 超过 staleMs 且（锁内 pid 已死——ESRCH 算死、
       * EPERM 算活；或租约超 leaseMs——有 createdAt 按 createdAt 算，旧格式退回 mtime 年龄）才删重试；
       * pid 活且租约未超 → 继续等（慢事务不被活持有者抢）。stat 与 unlink 之间可能被换新，删前双 stat 核 inode。 */
      try {
        const st = fs.statSync(lockPath);
        const age = Date.now() - st.mtimeMs;
        if (age > staleMs) {
          const owner = zuMarketReadLockOwner(lockPath);
          const pid = owner && typeof owner.pid === "number" && Number.isSafeInteger(owner.pid) ? owner.pid : null;
          const holderDead = pid !== null && !zuMarketPidAlive(pid);
          const leaseAge = owner && typeof owner.createdAt === "number" && Number.isFinite(owner.createdAt) ? Date.now() - owner.createdAt : age;
          if (holderDead || leaseAge > leaseMs) {
            try { const st2 = fs.statSync(lockPath); if (st2.ino === st.ino && st2.dev === st.dev) fs.unlinkSync(lockPath); } catch (e3) { /* 刚被别人处理：下一轮重取 */ }
          }
        }
      } catch (e2) { /* 恰好被删 → 下一轮重取 */ }
      if (Date.now() >= deadline) return { ok: false, error: { code: "busy" } };
      await zuMarketSleep(retryMs);
      continue;
    }
    try {
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }));   // 内容 {pid, token, createdAt}
      return { ok: true, token };
    } catch (e) {
      try { fs.unlinkSync(lockPath); } catch (e2) { /* ignore */ }   // 建好了却写不进：撤掉自己这把再抛
      throw e;
    } finally {
      try { fs.closeSync(fd); } catch (e2) { /* ignore */ }
    }
  }
}
/* 只放自己创建的那把锁（ADR D25）：读回 token 与自己一致才 unlink；不一致说明锁已被别人持有，不动它。 */
function zuMarketReleaseLock(dir, got) {
  const lockPath = path.join(dir, MARKET_LOCK_NAME);
  let owner = null;
  try {
    owner = zuMarketReadLockOwner(lockPath);
  } catch (e) {
    return;   // 已经不在了
  }
  if (!owner || !got || owner.token !== got.token) return;   // 外来锁（换内容 / 换文件）不删
  try { fs.unlinkSync(lockPath); } catch (e) { }
}
async function zuMarketWithLock(dir, fn, opts) {
  const got = await zuMarketAcquireLock(Object.assign({ dir: dir }, opts || {}));
  if (!got.ok) return got;
  try {
    return { ok: true, value: await fn() };
  } finally {
    zuMarketReleaseLock(dir, got);
  }
}
/* patch 浅校验（契约 §8.1 白名单收口为 12 键；M3 增 market_chip_template / market_chip_portfolio_summary）：未知键列入
 * invalidKeys 整体拒绝；类型/枚举/范围错误指名键。
 * 预警规则（market_alerts）、书签（market_bookmarks）、自定义资产（market_instruments_custom）、
 * 同意记录（market_provider_consents）不开放给面板直写——出现即整体 invalid-input。 */
function zuMarketValidatePatch(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { ok: false, status: "invalid-input", error: "patch must be an object" };
  const known = MARKET_BOOL_KEYS.concat(["market_chip_instrument", "market_chip_mode", "market_color_mode", "market_chip_template",
    "market_refresh_base_seconds", "market_providers", "market_routes", "market_watchlist"]);
  const invalidKeys = Object.keys(patch).filter((k) => known.indexOf(k) < 0);
  if (invalidKeys.length) return { ok: false, status: "invalid-input", error: "unknown market config keys", invalidKeys: invalidKeys };
  const bad = [];
  for (const k of MARKET_BOOL_KEYS) if (patch[k] !== undefined && typeof patch[k] !== "boolean") bad.push(k);
  for (const k of Object.keys(MARKET_ENUM_KEYS)) {
    if (patch[k] !== undefined && (typeof patch[k] !== "string" || MARKET_ENUM_KEYS[k].indexOf(patch[k]) < 0)) bad.push(k);
  }
  if (patch.market_refresh_base_seconds !== undefined &&
      (typeof patch.market_refresh_base_seconds !== "number" || !Number.isFinite(patch.market_refresh_base_seconds) ||
       patch.market_refresh_base_seconds < 30 || patch.market_refresh_base_seconds > 120)) bad.push("market_refresh_base_seconds");
  if (patch.market_chip_instrument !== undefined &&
      (typeof patch.market_chip_instrument !== "string" || !MARKET_INSTRUMENT_ID_RE.test(patch.market_chip_instrument))) bad.push("market_chip_instrument");
  if (patch.market_chip_template !== undefined &&
      (typeof patch.market_chip_template !== "string" || patch.market_chip_template.length > 120)) bad.push("market_chip_template");
  if (patch.market_providers !== undefined) {
    const prov = patch.market_providers;
    let badProv = !prov || typeof prov !== "object" || Array.isArray(prov);
    if (!badProv) {
      for (const id of Object.keys(prov)) {
        const v = prov[id];
        if (MARKET_PROVIDER_IDS.indexOf(id) < 0 || !v || typeof v !== "object" || Array.isArray(v) || typeof v.enabled !== "boolean") { badProv = true; break; }
      }
    }
    if (badProv) bad.push("market_providers");
  }
  if (patch.market_routes !== undefined) {
    const routes = patch.market_routes;
    if (!routes || typeof routes !== "object" || Array.isArray(routes)) bad.push("market_routes");
    else {
      let size = MARKET_OBJ_MAX_CHARS + 1;
      try { size = JSON.stringify(routes).length; } catch (e) { /* 超深嵌套序列化会抛：按超限处理 */ }
      let badRoutes = size > MARKET_OBJ_MAX_CHARS;
      if (!badRoutes) {
        for (const cap of Object.keys(routes)) {
          const arr = routes[cap];
          if (MARKET_CAPABILITIES.indexOf(cap) < 0 || !Array.isArray(arr) || arr.length > 8) { badRoutes = true; break; }
          for (let i = 0; i < arr.length; i++) {
            if (typeof arr[i] !== "string") { badRoutes = true; break; }
          }
          if (badRoutes) break;
        }
      }
      if (badRoutes) bad.push("market_routes");
    }
  }
  if (patch.market_watchlist !== undefined) {
    if (!patch.market_watchlist || typeof patch.market_watchlist !== "object" || Array.isArray(patch.market_watchlist)) bad.push("market_watchlist");
    else {
      let size = MARKET_OBJ_MAX_CHARS + 1;
      try { size = JSON.stringify(patch.market_watchlist).length; } catch (e) { /* 超深嵌套序列化会抛：按超限处理 */ }
      if (size > MARKET_OBJ_MAX_CHARS) bad.push("market_watchlist");
    }
  }
  if (bad.length) return { ok: false, status: "invalid-input", error: "invalid market config keys: " + bad.join(","), keys: bad };
  return null;
}
/* 自选浅投影（契约 §8.1 market_watchlist）：items ≤200 个 ID、highFreq ≤12 ⊂ items、
 * groups ≤24 个 {id,name,builtin?}（groupId 形状/保留字/组名去空白 ≤32）、memberships 组 id ⊆ groups、
 * 成员 ⊆ items；revision 整数 ≥0 否则 0。
 * missing=true（键缺失，首次启动）→ 精选预设；键存在但结构非法 → 空自选（绝不静默换成预设覆盖用户数据）。 */
function zuMarketWatchlistEmpty(rev) {
  return { version: 4, revision: rev >= 0 ? rev : 0, items: [], highFreq: [], groups: [], memberships: {} };
}
function zuMarketWatchlistPreset() {
  const p = MARKET_WATCHLIST_PRESET;
  const memberships = {};
  for (const k of Object.keys(p.memberships)) memberships[k] = p.memberships[k].slice();
  return {
    version: 4, revision: 0,
    groups: p.groups.map((g) => Object.assign({}, g)),
    items: p.items.slice(),
    highFreq: p.highFreq.slice(),
    memberships: memberships,
  };
}
function zuMarketNormalizeWatchlist(v, missing) {
  if (missing) return zuMarketWatchlistPreset();
  if (!v || typeof v !== "object" || Array.isArray(v)) return zuMarketWatchlistEmpty(0);
  const items = [];
  const inItems = {};
  if (Array.isArray(v.items)) {
    for (const it of v.items) {
      if (typeof it !== "string" || !MARKET_INSTRUMENT_ID_RE.test(it) || inItems[it]) continue;
      inItems[it] = true; items.push(it);
      if (items.length >= 200) break;
    }
  }
  const highFreq = [];
  if (Array.isArray(v.highFreq)) {
    for (const it of v.highFreq) {
      if (typeof it !== "string" || !inItems[it] || highFreq.indexOf(it) >= 0) continue;
      highFreq.push(it);
      if (highFreq.length >= 12) break;
    }
  }
  const groups = [];
  const groupIds = {};
  if (Array.isArray(v.groups)) {
    for (const g of v.groups) {
      if (!g || typeof g !== "object" || Array.isArray(g)) continue;
      const gid = typeof g.id === "string" ? g.id : "";
      /* 保留字按自有键判（hasOwnProperty）：不能让 "constructor" 等原型链键误命中，也不能漏掉它们 */
      if (!MARKET_GROUP_ID_RE.test(gid) || Object.prototype.hasOwnProperty.call(MARKET_GROUP_RESERVED, gid) ||
          gid === "__proto__" || gid === "constructor" || gid === "prototype" || groupIds[gid]) continue;
      const name = typeof g.name === "string" ? g.name.replace(/^\s+|\s+$/g, "") : "";
      if (!name || name.length > 32) continue;
      const out = { id: gid, name: name };
      if (g.builtin === true) out.builtin = true;
      groups.push(out); groupIds[gid] = true;
      if (groups.length >= 24) break;
    }
  }
  const memberships = {};
  const m = v.memberships;
  if (m && typeof m === "object" && !Array.isArray(m)) {
    for (const gid of Object.keys(m)) {
      if (!groupIds[gid]) continue;   // 悬空 memberships（组不存在）丢弃
      const arr = Array.isArray(m[gid]) ? m[gid] : [];
      const members = [];
      for (const it of arr) {
        if (typeof it !== "string" || !inItems[it] || members.indexOf(it) >= 0) continue;
        members.push(it);
      }
      memberships[gid] = members;
    }
  }
  const rev = typeof v.revision === "number" && Number.isInteger(v.revision) && v.revision >= 0 ? v.revision : 0;
  return { version: 4, revision: rev, items: items, highFreq: highFreq, groups: groups, memberships: memberships };
}
/* 回显归一（契约 §8.1「文件里的值叠在默认值上」，与挂载 normalizeMarketConfig 同口径）：
 * version 不是 4（含缺失）→ 整份按默认；schema 键只写不强制读；单键非法回该键默认；
 * 未知顶层键不回显（写入方写回时原样保留）。 */
function zuMarketNormalizeConfig(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) && raw.version === 4 ? raw : {};   // version 不是 4 → 整份按默认（契约 B）
  const boolKey = (k, dflt) => (typeof src[k] === "boolean" ? src[k] : dflt);
  const enumKey = (k, dflt) => (typeof src[k] === "string" && MARKET_ENUM_KEYS[k].indexOf(src[k]) >= 0 ? src[k] : dflt);
  const chipInstrument = typeof src.market_chip_instrument === "string" && MARKET_INSTRUMENT_ID_RE.test(src.market_chip_instrument)
    ? src.market_chip_instrument : "commodity:spot:XAUUSD";
  /* 自选先归一（契约 §6：multi 在自选 <2 时按 detail 生效，与挂载归一同口径；诊断归挂载 settings 分节）。 */
  const watchlist = zuMarketNormalizeWatchlist(src.market_watchlist, !("market_watchlist" in src));
  const chipMode = (() => {
    const v = src.market_chip_mode;
    if (MARKET_ENUM_KEYS.market_chip_mode.indexOf(v) >= 0) {
      if (v === "multi" && watchlist.items.length < 2) return "detail";   // 契约 §6：multi 的 <2 回退
      return v;
    }
    if (v === "events") return "fixed";   // V3 档位降级为 fixed（契约 §8.1）；rotate 自 V4 起是合法的轮播档
    return "detail";
  })();
  /* LF-101：chip 文案模板（string ≤120，缺省空=内置文案；非法回空与挂载同口径）。 */
  const chipTemplate = typeof src.market_chip_template === "string" && src.market_chip_template.length <= 120 ? src.market_chip_template : "";
  /* LF-104：chip 盈亏摘要开关（bool 缺省 false）。与 privacy 的联动归挂载深度归一（域不镜像 market_privacy_mode）。 */
  const portfolioSummary = boolKey("market_chip_portfolio_summary", false);
  /* 数据源默认启用（PROVIDER_DEFAULTS 同口径）：10 个免 key APPROVED 源开，tickflow/finnhub/jin10/hithink（需凭据）
   * 与 BLOCKED 源关；文件里的显式值照旧覆盖默认，手动关过的源不受影响。只认登记内 id，未知 id 忽略。 */
  const providers = {};
  for (const id of MARKET_PROVIDER_IDS) {
    providers[id] = { enabled: MARKET_PROVIDER_ADMISSION_MIRROR[id] === "APPROVED" && MARKET_PROVIDER_NEEDS_CREDENTIAL[id] !== true && MARKET_PROVIDER_DEFAULT_OFF[id] !== true };
  }
  const provRaw = src.market_providers;
  if (provRaw && typeof provRaw === "object" && !Array.isArray(provRaw)) {
    for (const id of MARKET_PROVIDER_IDS) {
      const v = provRaw[id];
      if (v && typeof v === "object" && !Array.isArray(v) && typeof v.enabled === "boolean") providers[id].enabled = v.enabled;
    }
  }
  /* 逐源同意记录：{"<源id>":{admission,at}}，写入方维护、页面不能直写；对象、源 id 白名单、
   * 值 {admission:非空 string ≤16, at:正有限数}，非法键忽略。 */
  const consents = {};
  const consentsRaw = src.market_provider_consents;
  if (consentsRaw && typeof consentsRaw === "object" && !Array.isArray(consentsRaw)) {
    for (const id of Object.keys(consentsRaw)) {
      if (MARKET_PROVIDER_IDS.indexOf(id) < 0) continue;
      const rec = consentsRaw[id];
      if (rec && typeof rec === "object" && !Array.isArray(rec) && typeof rec.admission === "string" &&
          rec.admission.length >= 1 && rec.admission.length <= 16 &&
          typeof rec.at === "number" && Number.isFinite(rec.at) && rec.at > 0) {
        consents[id] = { admission: rec.admission, at: rec.at };
      }
    }
  }
  const refresh = (() => {
    let v = src.market_refresh_base_seconds;
    if (v === undefined || v === null || v === "") return 30;
    v = typeof v === "number" ? v : Number(v);
    if (!Number.isFinite(v)) return 30;
    return Math.min(120, Math.max(30, v));   // 范围与挂载侧同款钳 [30,120]
  })();
  /* 路由（契约 §8.1）：能力名须在引擎 13 个能力内、数组 ≤8 个字符串；其余忽略。 */
  const routes = {};
  const routesRaw = src.market_routes;
  if (routesRaw && typeof routesRaw === "object" && !Array.isArray(routesRaw)) {
    for (const cap of Object.keys(routesRaw)) {
      if (MARKET_CAPABILITIES.indexOf(cap) < 0) continue;
      const arr = routesRaw[cap];
      if (!Array.isArray(arr) || arr.length > 8) continue;
      let ok = true;
      for (let i = 0; i < arr.length; i++) { if (typeof arr[i] !== "string") { ok = false; break; } }
      if (ok) routes[cap] = arr.slice();
    }
  }
  return {
    market_enabled: boolKey("market_enabled", false),
    market_nav_enabled: boolKey("market_nav_enabled", true),
    market_chip_enabled: boolKey("market_chip_enabled", true),
    market_chip_instrument: chipInstrument,
    market_chip_mode: chipMode,
    market_chip_template: chipTemplate,
    market_chip_portfolio_summary: portfolioSummary,
    market_color_mode: enumKey("market_color_mode", "cn"),
    market_refresh_base_seconds: refresh,
    market_providers: providers,
    market_provider_consents: consents,
    market_routes: routes,
    market_watchlist: watchlist,
  };
}
function zuMarketLoadRaw(dir) {
  let text;
  try { text = fs.readFileSync(zuMarketCfgPath(dir), "utf8"); } catch (e) { return { exists: false, corrupt: false, raw: null }; }
  try {
    const raw = JSON.parse(text.replace(/^\uFEFF/, ""));
    return { exists: true, corrupt: false, raw: raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null };
  } catch (e) {
    return { exists: true, corrupt: true, raw: null };
  }
}
function zuMarketRenameCorrupt(dir) {
  try {
    /* 目标名已占用就往后挪 1 毫秒：rename 会静默覆盖，同一毫秒的两份留证不能丢掉前一份 */
    let ts = Date.now();
    while (fs.existsSync(path.join(dir, MARKET_CFG_NAME + ".corrupt-" + ts))) ts += 1;
    fs.renameSync(zuMarketCfgPath(dir), path.join(dir, MARKET_CFG_NAME + ".corrupt-" + ts));
  } catch (e) { }   // 留证失败也要继续重建
}
function zuMarketWriteAtomic(dir, obj) {
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, ".market-v4-config.tmp." + process.pid + "." + Date.now());
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(obj), "utf8");
    fs.renameSync(tmpPath, zuMarketCfgPath(dir));
  } catch (e) {
    /* 写失败清掉自己那份临时文件再原样抛（与行情扩展侧 atomicWriteText 同款）：rename 会被杀软 / 索引器的
     * 瞬时占用或 Windows 只读属性拒掉，不清就在运行目录留一片带完整配置的残片。 */
    try { fs.unlinkSync(tmpPath); } catch (e2) { }
    throw e;
  }
}
function zuMarketReadConfig(dir) {
  const loaded = zuMarketLoadRaw(dir);
  return { config: zuMarketNormalizeConfig(loaded.raw), exists: loaded.exists, corrupt: loaded.corrupt };
}
/* 写入（§3）：锁内 读 → 合并 → 原子替换；坏文件先改名留证（§2.1）；文件里不认识的键原样保留。
 * schema/version 由写入方落笔（契约 B：schema:"raxbox.market.config/4"、version:4）。 */
function zuMarketApplyPatch(dir, patch) {
  return zuMarketWithLock(dir, () => {
    const loaded = zuMarketLoadRaw(dir);
    if (loaded.corrupt) zuMarketRenameCorrupt(dir);
    /* 用展开而不是 Object.assign：文件里的 __proto__ 只会落成自有数据键，不会改掉 out 的原型；
     * version 不对的旧键不沿用（与读取口径一致，整份按默认）。 */
    const out = { ...(loaded.raw && loaded.raw.version === 4 ? loaded.raw : {}) };
    for (const k of MARKET_BOOL_KEYS) if (patch[k] !== undefined) out[k] = patch[k];
    if (patch.market_chip_instrument !== undefined) out.market_chip_instrument = patch.market_chip_instrument;
    if (patch.market_chip_mode !== undefined) out.market_chip_mode = patch.market_chip_mode;
    if (patch.market_chip_template !== undefined) out.market_chip_template = patch.market_chip_template;
    if (patch.market_color_mode !== undefined) out.market_color_mode = patch.market_color_mode;
    if (patch.market_refresh_base_seconds !== undefined) out.market_refresh_base_seconds = patch.market_refresh_base_seconds;
    if (patch.market_routes !== undefined) out.market_routes = patch.market_routes;
    if (patch.market_watchlist !== undefined) {
      /* 自选整键写面与 watch 动作同款纪律（契约 §8.1）：浅投影升级为 V4 形状 + 丢弃客户端携带的 revision——
       * revision 由写入方维护：文件当前值（锁内归一读，非法按 0）+1，只增不清；结构非法按空自选落盘，
       * revision 同样 current+1。深度校验归行情扩展的归一层，这里只做浅结构投影。 */
      const curRev = zuMarketNormalizeConfig(loaded.raw).market_watchlist.revision;
      const projected = zuMarketNormalizeWatchlist(patch.market_watchlist, false);
      projected.revision = curRev + 1;
      out.market_watchlist = projected;
    }
    if (patch.market_providers) {
      let prov = out.market_providers;
      prov = prov && typeof prov === "object" && !Array.isArray(prov) ? { ...prov } : {};
      /* 同意记录：某个源 enabled:false→true 落盘的同一次写事务内，把 consent 记录写成
       * 该源当前登记状态（登记镜像）；关到 false 不删记录（保留历史），重新开启覆盖刷新。 */
      let consents = out.market_provider_consents;
      consents = consents && typeof consents === "object" && !Array.isArray(consents) ? { ...consents } : {};
      const prior = zuMarketNormalizeConfig(loaded.raw).market_providers;   // 文件现值的逐源启用（锁内读）
      for (const id of Object.keys(patch.market_providers)) {
        const enabled = patch.market_providers[id].enabled;
        const wasEnabled = !!(prior[id] && prior[id].enabled === true);
        prov[id] = { enabled };   // 补丁按源合并（§3）
        if (!wasEnabled && enabled === true) {
          consents[id] = { admission: MARKET_PROVIDER_ADMISSION_MIRROR[id] || "BLOCKED", at: Date.now() };
        }
      }
      out.market_providers = prov;
      out.market_provider_consents = consents;
    }
    out.schema = "raxbox.market.config/4";
    out.version = 4;
    zuMarketWriteAtomic(dir, out);
    return { config: zuMarketNormalizeConfig(out) };
  });
}
function zuMarketResetConfig(dir) {
  return zuMarketWithLock(dir, () => {
    const loaded = zuMarketLoadRaw(dir);
    if (loaded.corrupt) zuMarketRenameCorrupt(dir);
    const out = { schema: "raxbox.market.config/4", version: 4 };
    zuMarketWriteAtomic(dir, out);
    return { config: zuMarketNormalizeConfig(out) };
  });
}
/* 状态文件（契约 B：market-v4-status.json）只读：statusAt 取文件 mtime；pid 存活按 process.kill(pid,0)
 * （ESRCH 死 / EPERM 活）；文件缺失或解析失败三值全 null，不当 0 假值。形状（V4）由挂载写、整包透传。 */
function zuMarketReadStatus(dir) {
  let st = null, mtime = null;
  try {
    const fp = path.join(dir, MARKET_STATUS_NAME);
    mtime = fs.statSync(fp).mtimeMs;
    st = JSON.parse(fs.readFileSync(fp, "utf8").replace(/^\uFEFF/, ""));
  } catch (e) { return { status: null, statusAt: null, statusAlive: null }; }
  if (!st || typeof st !== "object" || Array.isArray(st)) return { status: null, statusAt: null, statusAlive: null };
  return { status: st, statusAt: mtime, statusAlive: zuMarketPidAlive(st.pid) };
}
/* 挂载失败原因（v661 三态自诊断）：扩展宿主激活事务把行情挂载的 require/激活异常写进
 * ext-status.json（marketMountError），主桥读出后随 get 回执与推帧下发——面板才能区分
 * 「文件缺失 / 启动失败 / 未运行」。文件缺失或形状不对按 null（旧扩展没有该键，行为同旧）。 */
function zuMarketReadMountError() {
  try {
    const es = JSON.parse(fs.readFileSync(path.join(HERE, "ext-status.json"), "utf8").replace(/^\uFEFF/, ""));
    if (es && typeof es === "object" && es.marketMountError && typeof es.marketMountError === "object") {
      return { missing: es.marketMountError.missing === true, message: String(es.marketMountError.message || "") };
    }
  } catch { /* ext-status.json 缺席（零补丁 / 旧扩展）＝无失败原因 */ }
  return null;
}
/* 四个动作（§3）：信任门与 resmon 同款（主窗 + 本地页）。主进程是冷文件：旧主进程上这些动作
 * 落到 pollPluginRequests 末尾的未知动作兜底回执 {ok:false,error:"unknown action: …"}。 */
async function handleMarketSettingsRequest(req, wc) {
  const reply = (result) => deliverPluginRequest(wc, req.requestId, result);
  if (!wc || wc.isDestroyed() || !isMainWindowState(wc) || !isLocalHostPage(wc)) return;
  const a = req.action;
  if (a === "market-config-get") {
    const cfg = zuMarketReadConfig(HERE);
    const st = zuMarketReadStatus(HERE);
    reply({ ok: true, config: cfg.config, exists: cfg.exists, corrupt: cfg.corrupt, status: st.status, statusAt: st.statusAt, statusAlive: st.statusAlive, mountError: zuMarketReadMountError() });
    return;
  }
  if (a === "market-config-set") {
    const invalid = zuMarketValidatePatch(req.patch);
    if (invalid) { reply(invalid); return; }
    try {
      const r = await zuMarketApplyPatch(HERE, req.patch);
      if (!r.ok) { reply(r); return; }   // 锁被占：{ok:false,error:{code:"busy"}} 原样回
      reply({ ok: true, config: r.value.config });
      zuMarketPushFrame();   // 写路径主动推送（§7 场景 7）：别处打开的面板不用等文件事件
    } catch (e) {
      LOG("market-config-set failed:", e.message);
      reply({ ok: false, error: (e && e.message) || "market config write failed" });
    }
    return;
  }
  if (a === "market-config-reset") {
    try {
      const r = await zuMarketResetConfig(HERE);
      if (!r.ok) { reply(r); return; }
      reply({ ok: true, config: r.value.config });
      zuMarketPushFrame();
    } catch (e) {
      LOG("market-config-reset failed:", e.message);
      reply({ ok: false, error: (e && e.message) || "market config write failed" });
    }
    return;
  }
  if (a === "market-credential-write") {   // V4 面板「按数据源凭据」：凭据不进配置（patch 白名单外），走请求文件交挂载执行
    const b = req.credential;
    /* providerId 必须是「APPROVED 且需凭据」的源（tickflow/finnhub/jin10/hithink），其它 → invalid-input（契约 §8 动作 5）；
     * token 形状见 zuMarketCredentialTokenOk（长度 8–4096＋只含可见 ASCII）。回执/超时逻辑不变。 */
    const okShape = !!b && typeof b === "object" && !Array.isArray(b) &&
      typeof b.providerId === "string" &&
      MARKET_PROVIDER_NEEDS_CREDENTIAL[b.providerId] === true &&
      MARKET_PROVIDER_ADMISSION_MIRROR[b.providerId] === "APPROVED" &&
      (b.action === "clear" || (b.action === "set" && zuMarketCredentialTokenOk(b.token)));
    if (!okShape) { reply({ ok: false, status: "invalid-input", keys: ["credential"] }); return; }
    try {
      const r = await zuMarketCredentialWrite(HERE, b);
      if (r.ok) zuMarketPushFrame();   // 状态文件随挂载消费更新：主动推一帧，面板与别处立即回填
      reply(r);
    } catch (e) {
      LOG("market-credential-write failed:", e.message);
      reply({ ok: false, error: (e && e.message) || "credential write failed" });
    }
    return;
  }
  reply({ ok: false, error: "unknown market action" });
}
/* 目录监听 → 推送（§3）：market-v4-config.json / market-v4-status.json 变化去抖一帧，推给全部受信窗口。
 * 监听目录本身（原子替换是同目录 rename，盯文件描述符会漏事件）；错误关掉慢重试，监听器只建一份。
 * V3 文件名不在过滤名单里：旧文件的变化不推帧（契约 B 互不相干）。 */
let zuMarketWatcher = null;
let zuMarketWatchTimer = null;
let zuMarketWatchRetryTimer = null;
function zuMarketPushFrame() {
  if (zuMarketWatchTimer) { clearTimeout(zuMarketWatchTimer); zuMarketWatchTimer = null; }   // 主动推送取代在途去抖
  const cfg = zuMarketReadConfig(HERE);
  const st = zuMarketReadStatus(HERE);
  const frame = { marketSettings: { config: cfg.config, status: st.status, statusAt: st.statusAt, mountError: zuMarketReadMountError(), at: Date.now() } };
  /* 走插件状态通道（__zusagePluginUpdate，浮层 01 分片消费 s.marketSettings，与 quotaDetail / enginePatch 同款）；
   * 不用 pushOnce——那是用量快照通道（__zusageUpdate），浮层不在那里消费本键。 */
  for (const wc of webContents.getAllWebContents()) pushPluginState(wc, frame);
}
function zuMarketWatchStart() {
  if (zuMarketWatcher) return;
  try {
    zuMarketWatcher = scope.watch(HERE, undefined, (_ev, name) => {
      /* 原子替换的 rename 事件在有的平台只报临时文件名，一并放行（那正是配置写入本身） */
      if (name && name !== MARKET_CFG_NAME && name !== MARKET_STATUS_NAME && String(name).indexOf(".market-v4-config.tmp.") !== 0) return;
      if (zuMarketWatchTimer) return;   // 去抖窗口内的后续事件合并成一帧
      zuMarketWatchTimer = setTimeout(zuMarketPushFrame, MARKET_WATCH_MS);
      if (zuMarketWatchTimer && typeof zuMarketWatchTimer.unref === "function") zuMarketWatchTimer.unref();
    });
    scope.on(zuMarketWatcher, "error", () => { zuMarketWatchStop(); zuMarketWatchRetry(); });   // 目录暂删/EMFILE 等一律关掉慢重试
  } catch (e) {
    zuMarketWatcher = null;
    zuMarketWatchRetry();
  }
}
function zuMarketWatchRetry() {
  if (zuMarketWatchRetryTimer) return;
  zuMarketWatchRetryTimer = setTimeout(() => { zuMarketWatchRetryTimer = null; zuMarketWatchStart(); }, 5000);
  if (zuMarketWatchRetryTimer && typeof zuMarketWatchRetryTimer.unref === "function") zuMarketWatchRetryTimer.unref();
}
function zuMarketWatchStop() {
  if (zuMarketWatchTimer) { clearTimeout(zuMarketWatchTimer); zuMarketWatchTimer = null; }
  if (zuMarketWatchRetryTimer) { clearTimeout(zuMarketWatchRetryTimer); zuMarketWatchRetryTimer = null; }   // 出错后的慢重试一并停掉：退出后不再重建监听
  if (zuMarketWatcher) { scope.releaseWatchers(); zuMarketWatcher = null; }   // 关掉并出册（只关一次；换代时由新代或 resume 重建）
}
function handleOpenExtViewRequest(req, wc) {
  const viewId = req.viewId === "insights" ? "insights" : req.viewId === "context" ? "context" : req.viewId === "market" ? "market" : req.viewId === "performance" ? "performance" : req.viewId === "performance-overview" ? "performance-overview" : req.viewId === "performance-models" ? "performance-models" : "";
  if (!viewId) {
    deliverPluginRequest(wc, req.requestId, { ok: false, error: "invalid viewId" });
    return;
  }
  try {
    const rawSid = typeof req.sessionId === "string" ? req.sessionId.trim() : "";
    const sid = /^sess_[A-Za-z0-9_-]{1,120}$/.test(rawSid) ? rawSid : "";
    const reqDir = HERE;
    fs.mkdirSync(reqDir, { recursive: true });
    const reqPath = path.join(reqDir, "ext-open-request.json");
    const tmpPath = path.join(reqDir, ".ext-open-request.tmp." + process.pid + "." + Date.now());
    const id = Date.now() + "-" + Math.random().toString(36).slice(2);
    fs.writeFileSync(tmpPath, JSON.stringify({ id, viewId, sessionId: sid, ts: Date.now() }), "utf8");
    fs.renameSync(tmpPath, reqPath);
    deliverPluginRequest(wc, req.requestId, { ok: true });
  } catch (e) {
    deliverPluginRequest(wc, req.requestId, { ok: false, error: (e && e.message) || "write failed" });
  }
}

async function zuMarketCredentialWrite(dir, cred) {
  fs.mkdirSync(dir, { recursive: true });
  const id = Date.now() + "-" + randomBytes(6).toString("hex");
  const body = { id, action: cred.action, providerId: cred.providerId, ts: Date.now() };
  if (cred.action === "set") body.token = cred.token;
  const reqPath = path.join(dir, MARKET_CRED_REQ_NAME);
  let tmpPath = "";
  try {
    for (let attempt = 0; ; attempt++) {
      tmpPath = path.join(dir, "." + MARKET_CRED_REQ_NAME + ".tmp." + process.pid + "." + Date.now() + "." + attempt);
      try {
        fs.writeFileSync(tmpPath, JSON.stringify(body), { encoding: "utf8", mode: 0o600, flag: "wx" });   // 独占创建：撞名（同毫秒并发）换下一名，不覆盖、不跟随预置 symlink
        break;
      } catch (e) {
        if (e && e.code === "EEXIST" && attempt < 3) continue;
        throw e;
      }
    }
    fs.renameSync(tmpPath, reqPath);
    tmpPath = "";   // rename 成功：tmp 已不存在
    try { fs.chmodSync(reqPath, 0o600); } catch (e) { /* tmp 已按 0600 建、权限随 rename 带过去；防 umask 差异再钉一道 */ }
  } finally {
    if (tmpPath) { try { fs.unlinkSync(tmpPath); } catch (e) { /* 已不在则忽略 */ } }   // 写/rename 失败：清掉含 Token 明文的半成品
  }
  const ackPath = path.join(dir, MARKET_CRED_ACK_NAME);
  const deadline = Date.now() + MARKET_CRED_ACK_WAIT_MS;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    let ack = null;
    try { ack = JSON.parse(fs.readFileSync(ackPath, "utf8")); } catch (e) { continue; }   // 无 ack/半拍：继续等自己的
    if (!ack || ack.id !== id) continue;   // 上一笔请求的旧回执：不认，继续等
    try { fs.unlinkSync(ackPath); } catch (e2) { /* ignore */ }
    return ack.ok === true ? { ok: true } : { ok: false, error: ack.error || "failed" };   // 错误码原样透传（expired / credential-store-failed / invalid-input），文案归面板 zuMktFailText
  }
  return { ok: false, error: "credential request timeout" };
}

/* end market settings */

module.exports = { id: "market-settings", abi: 1, dependencies: [], stateVersion: 1,
  create() {
    return {
      activate() { zuMarketWatchStart(); },   // 原内核顶层的启动调用：随主进程启动建一次监听
      health() { return typeof MARKET_CFG_NAME === "string" && typeof fs.readFileSync === "function" ? { ok: true } : { ok: false, detail: "market settings wiring missing" }; },
      quiesce() { zuMarketWatchStop(); return scope.idle(); },   // 排水：先收监听面，再等已受理的写走完
      resume() { zuMarketWatchStart(); zuMarketPushFrame(); },   // 换代推迟/回退：旧代继续工作，监听面重建并补推一帧
      replay() { zuMarketPushFrame(); },   // 新代接手：补推一帧，补齐排水窗口里漏掉的文件事件
      api: { handleMarketSettingsRequest, handleOpenExtViewRequest },
    };
  },
};
