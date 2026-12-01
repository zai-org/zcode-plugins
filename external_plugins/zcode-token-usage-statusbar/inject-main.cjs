/* ZCode token 用量注入 loader v2（主进程）。
 * 由 patch_install.py 在 app.asar 入口尾部追加一行 import 引入。
 * 职责：1) 向每个窗口注入 turn-stats.js + overlay.js（前者先注入：renderer 会话
 *          store 的只读投影统计，overlay 读 globalThis.ZUsageTurnStats；mtime 热更新）；
 *       2) 触发式拉取：fs.watch 监听 db 目录，db.sqlite/-wal 一有写入（按上帧耗时 300/800/1500ms
 *          节流，规则 28）就
 *          查询并推送。限频 config.activity_min_ms（默认 1500ms），限频到点
 *          自动补拉，最后一笔写入不漏；完全空闲时零进程零轮询，仅兜底心跳
 *          （config.heartbeat_ms，默认 30s）防文件事件丢失（Node 官方文档：fs.watch
 *          事件不保证送达）。任何失败只打日志，不影响客户端。
 *       3) 每窗口当前会话（v6）：渲染端 workspace shell 把焦点会话 id 经 IPC
 *          "zcode:sync-active-task-session" 推给主进程（客户端自带通道，实测见 app bundle），
 *          这里追加监听记录 webContents.id → 会话 id：查询时把全部窗口的会话强制纳入快照，
 *          推送时给每个窗口注入 mine 字段 —— 多窗口各自显示自己的会话，不再猜"全局最近活跃"。 *
 *  v8：查询改常驻 python（zusage.py serve，stdin/stdout 行协议）——省每次 ~60-100ms 的
 *      解释器启动费；意外退出自动重启（30s 内连续 3 次判不稳定则回退一次性 spawn）；
 *      zusage.py mtime 变化自动重启（升级生效）；stdin EOF = 泵退出，常驻进程自清理。 */
"use strict";
const path = require("path");
const fs = require("fs");
const { spawn, execFile } = require("child_process");
const { createHash } = require("crypto");
const { app, BrowserWindow, webContents, dialog } = require("electron");
const { fileURLToPath } = require("url");

const HERE = __dirname;   // 本 loader 被 asar 注入行按绝对 file:// URL import，__dirname 即真实目录（克隆到任意路径无需改代码）
const CONFIG = path.join(HERE, "config.json");
const OVERLAY = path.join(HERE, "overlay.js");
const TURN_STATS = path.join(HERE, "turn-stats.js");
const ZUSAGE = path.join(HERE, "zusage.py");
const TOKEN_RATE = path.join(HERE, "token_rate.py");
const LOG = (...a) => console.error("[zusage]", ...a);
/* CDP 调试口：正式包宿主仅 !app.isPackaged 开 9229（宿主 index.ts），这里 ready 前强制补开。
 * 尊重两类既有出口：宿主同款逃生口 env ZCODE_DISABLE_FIXED_REMOTE_DEBUGGING_PORT=1，
 * 以及用户显式传入的 --remote-debugging-port（Chromium 同名 switch 后者覆盖，append 前查
 * hasSwitch 不抢用户值）。守卫与 append 一并收在 try 内：宿主缺失 commandLine/hasSwitch
 * 的极端形态退回既有的 catch 日志路径，不改变 VM/stub 测试环境下的可加载性。
 * 注入行是入口尾部浮动 import，loader 顶层先于 app ready 执行（Electron 45 实证 LOADER-TOP
 * isReady=false 且 /json/version 可达）；端口被占（如同跑开发实例）时静默放弃绑定，不影响启动。 */
try {
  let cdpSkip = process.env.ZCODE_DISABLE_FIXED_REMOTE_DEBUGGING_PORT === "1";
  if (!cdpSkip && app.commandLine && typeof app.commandLine.hasSwitch === "function" && app.commandLine.hasSwitch("remote-debugging-port")) cdpSkip = true;
  if (!cdpSkip) app.commandLine.appendSwitch("remote-debugging-port", "9229");
}
catch (e) { LOG("cdp remote-debugging-port switch failed:", e.message); }
const loadedHashes = { _loadedAt: Date.now() - process.uptime() * 1000 };
for (const name of ["inject-main.cjs", "plugin-updater.cjs", "plugin-release.cjs", "plugin-storage.cjs", "quota-client.cjs", "model-puller.cjs", "engine-patch.cjs", "mobile-relay.cjs", "sysmon-client.cjs", "overlay.js", "zusage.py"]) {
  try { loadedHashes[name] = createHash("sha256").update(fs.readFileSync(path.join(HERE, name))).digest("hex"); }
  catch (e) { LOG("startup fingerprint unavailable:", name, e.message); }
}
function acknowledgeRestart(done) {
  const helper = path.join(HERE, "runtime_lock.py");
  const finish = () => {
    if (typeof done === "function") { try { done(); } catch (e) { LOG("restart ack callback failed:", e.message); } }
  };
  if (!fs.existsSync(helper)) { finish(); return Promise.resolve(); }
  return new Promise((resolve) => {
    execFile(readCfg().python_path || (process.platform === "win32" ? "python" : "python3"),
      [helper, "--ack-restart", HERE, JSON.stringify(loadedHashes)],
      { windowsHide: true, timeout: 15000, maxBuffer: 65536 },
      (error) => {
        if (error) LOG("restart acknowledgement failed:", error.message);
        // v258：可选回调——热替换完成后等销账落定再广播状态（红点即时撤下）。
        finish();
        resolve();
      });
  });
}

function readCfg() {
  const c = { resident: true };
  try { Object.assign(c, JSON.parse(fs.readFileSync(CONFIG, "utf8"))); } catch (e) { }
  /* 缺省/空值统一按平台定解释器：Windows 无 python3，macOS/Linux 未必有 python；
     三个 spawn 点直接读 python_path，归一只能在这里做 */
  c.python_path = c.python_path || (process.platform === "win32" ? "python" : "python3");
  return c;
}

/* config.json 内容缓存：热更新定时器按 hotTickMs 周期触发，改为 stat mtime 判变化后才读文件 */
let cfgMtime = 0;
let cfgCache = null;
function readCfgCached() {
  let m = 0;
  try { m = fs.statSync(CONFIG).mtimeMs; } catch (e) { }
  if (!cfgCache || m !== cfgMtime) {
    cfgMtime = m;
    cfgCache = readCfg();
  }
  return cfgCache;
}

/* ---------- issue #372：待收尾 asar 的应用内重启交接 ---------- */
const RELAUNCH_REQUEST = path.join(HERE, "relaunch-request.json");

/* 待收尾 install 包的 asar 路径；没有合法 TMP+sidecar 时返回空串。 */
function pendingAsarPath() {
  try {
    const configured = readCfgCached().asar_path;
    const asar = typeof configured === "string" && configured ? configured : path.join(process.resourcesPath, "app.asar");
    const tmp = asar + ".zusage.tmp";
    const metaFile = tmp + ".json";
    if (!fs.existsSync(tmp) || !fs.existsSync(metaFile)) return "";
    const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
    if (!meta || meta.operation !== "install" || meta.validated !== true) return "";
    return path.resolve(asar);
  } catch (e) { return ""; }
}

/* 写重启交接请求；返回 createdAt（0=失败，调用方回退原 app.relaunch 路径）。 */
function writeRelaunchRequest(asar) {
  try {
    const payload = {
      version: 1,
      asar: path.resolve(asar),
      argv: [process.execPath].concat(process.argv.slice(1)),
      cwd: process.cwd(),
      pid: process.pid,
      createdAt: Date.now(),
    };
    const tmp = RELAUNCH_REQUEST + ".tmp";
    // 0600（POSIX；Windows 继承目录 ACL）：argv/cwd/pid 是宿主运行环境信息，
    // 与 quota-secrets.json 同级的最小暴露面（review 安全审查）。
    fs.writeFileSync(tmp, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, RELAUNCH_REQUEST);
    return payload.createdAt;
  } catch (e) {
    LOG("relaunch request write failed:", e.message);
    return 0;
  }
}

/* 清请求；带 createdAt 时只清同一代（旧 15s 哨兵不得误删用户新点的请求）。 */
function clearRelaunchRequest(createdAt) {
  try {
    if (typeof createdAt === "number") {
      let current = null;
      try { current = JSON.parse(fs.readFileSync(RELAUNCH_REQUEST, "utf8")); } catch (e) { current = null; }
      if (current && current.createdAt !== createdAt) return;
    }
    fs.unlinkSync(RELAUNCH_REQUEST);
  } catch (e) {
    if (e.code !== "ENOENT") LOG("relaunch request clear failed:", e.message);
  }
}

/* 启动即清掉上一进程可能遗留的交接请求：用户手动重开时 monitor 不应再拉起第二个实例。 */
clearRelaunchRequest();
/* ---------- issue #372 交接结束 ---------- */

/* 页面注入源 + 热更新：mtime 变了就重注入（移除旧条+复位守卫）。
 * 载入前用 new Function 校验语法，避免把写到一半的文件载入页面。
 * turn-stats.js（renderer 会话 store 的只读投影统计）必须先于 overlay.js 注入：
 * overlay 启动时读 globalThis.ZUsageTurnStats。两资产任一 mtime 变化即整体重注入；
 * 都不变时零动作（overlay 无需重建）。 */
function loadValidatedAsset(file) {
  try {
    const m = fs.statSync(file).mtimeMs;
    const src = fs.readFileSync(file, "utf8");
    new Function(src);
    return { mtime: m, src: src };
  } catch (e) { return null; }
}
let overlaySrc = "";
let overlayMtime = 0;
let turnStatsSrc = "";
let turnStatsMtime = 0;
{
  const ov = loadValidatedAsset(OVERLAY);
  if (ov) { overlaySrc = ov.src; overlayMtime = ov.mtime; }
  else LOG("overlay.js missing");
  const ts = loadValidatedAsset(TURN_STATS);
  if (ts) { turnStatsSrc = ts.src; turnStatsMtime = ts.mtime; }
  else LOG("turn-stats.js missing (live/deterministic stats disabled)");
}

function hotReloadIfChanged() {
  let changed = false;
  for (const asset of [{ file: TURN_STATS, srcKey: "turnStats" }, { file: OVERLAY, srcKey: "overlay" }]) {
    let m = 0;
    try { m = fs.statSync(asset.file).mtimeMs; } catch (e) { continue; }
    const known = asset.srcKey === "turnStats" ? turnStatsMtime : overlayMtime;
    if (m === known) continue;   // mtime 未变：不读文件（心跳零读盘）
    const loaded = loadValidatedAsset(asset.file);
    if (!loaded) continue;       // 语法没写完：保留旧 mtime，下轮重试
    if (asset.srcKey === "turnStats") { turnStatsMtime = loaded.mtime; turnStatsSrc = loaded.src; }
    else { overlayMtime = loaded.mtime; overlaySrc = loaded.src; }
    changed = true;
  }
  if (!changed) return;
  LOG("overlay assets changed, hot-reloading");
  for (const wc of webContents.getAllWebContents()) {
    if (!isMainWindowState(wc) || wc.isDestroyed()) continue;
    injectOverlay(wc, true);
  }
}

function isMainWindowState(wc) {
  try { return wc.getType() === "window"; } catch (e) { return false; }
}

/* 规则 27（specs/perf-lag-reduction.md）：speed_history / all_projects / speed_days 推送指纹去重。
 * zusage.py 给这些字段各带一个不透明 rev（同一常驻进程内值被重算才变）；sentRevByWc 记每个
 * 窗口「上一次实际发出的」rev（webContents.id → {字段: rev}）。本次载荷的 rev 与之相同 → 把该
 * 字段换成 {_ref:"unchanged", rev}，渲染端复用本代缓存的对象引用；rev 不同或缺失（旧 zusage.py /
 * 降级省略）→ 原样发送。全部推送路径都经 pushOnce，无一例外。
 * 失效：窗口 destroyed / did-navigate / 重注入（injectOverlay）时删除——渲染端的全局缓存随页面与
 * 代际清空，删记录保证下一帧必为全量；渲染端发现缓存缺失也会回发 need-full-snapshot。
 * 只读载荷、只写 pushOnce 的浅拷贝：同一份 payload 推给多个窗口时不得改写共用对象。
 * 随主进程生灭，不落盘。 */
const REV_FIELDS = ["speed_history", "all_projects", "speed_days"];
const sentRevByWc = new Map();
function applyRevDedup(wcId, obj) {
  const sent = sentRevByWc.get(wcId);
  const next = {};
  for (let i = 0; i < REV_FIELDS.length; i++) {
    const field = REV_FIELDS[i];
    const val = obj[field];
    const rev = obj[field + "_rev"];
    /* 字段缺失 / null / 无 rev：不记录（该字段上次的记录一并作废），原样发送 */
    if (val === null || typeof val !== "object" || typeof rev !== "string" || !rev) continue;
    /* 空轮表不去重、不记录：渲染端的轮表粘性链对空表不建缓存（不把「无数据」冒充历史），_ref 到了
     * 只会换来一次 need-full-snapshot 再推全量、再登记，新库用户每帧多一次往返。空表本来就小。 */
    if (field === "speed_history" && !(Array.isArray(val.turns) && val.turns.length)) continue;
    /* speed_days 空日桶帧（days 非数组或空）同款不去重：渲染端粘性链对空帧不建缓存 */
    if (field === "speed_days" && !(Array.isArray(val.days) && val.days.length)) continue;
    if (sent && sent[field] === rev) obj[field] = { _ref: "unchanged", rev };
    next[field] = rev;
  }
  if (next.speed_history !== undefined || next.all_projects !== undefined || next.speed_days !== undefined) sentRevByWc.set(wcId, next);
  else sentRevByWc.delete(wcId);
}

function pushOnce(wc, payload) {
  if (!isMainWindowState(wc) || wc.isDestroyed() || !isLocalHostPage(wc) || !payload || typeof payload !== "object") return;
  /* isLocalHostPage：用量快照是数据出口，与 pollPluginRequests 的信任边界同口径——
   * 主窗导航到外部页面后不再注入/推送（外部页不可读取本机用量与插件状态）。 */
  /* 按窗口注入 mine（本窗口焦点会话 id，可为空串 = 该窗口当前无会话）：
   * overlay 收到 mine 字段就优先显示它，不再多窗口共享同一个猜测。
   * 必须对象合并后序列化，禁止对 JSON 字符串做括号手术——v34 首版 slice 掐尾少补一个
   * 右括号，生成语法错误代码且失败只进静默 catch，全部窗口停在初始零值（实测翻车）。 */
  const obj = Object.assign({}, payload, {
    ...(activeSid.has(wc.id) ? { mine: activeSid.get(wc.id) || "" } : {}),
    scope_bindings: scopeBindings.get(wc.id) || {},
    /* 未收集过按“可能有远端”处理（保守 fail-closed）；收集后无任何远端证据才是 false。 */
    remote_evidence: remoteEvidence.get(wc.id) !== false,
  });
  applyRevDedup(wc.id, obj);   // 规则 27：只改上面这份浅拷贝
  /* U+2028/2029 转义：JSON.stringify 会输出裸字符，放进 executeJavaScript 字符串字面量
   * 有语法风险（zusage.py 侧 ensure_ascii 的同款考量；会话标题可能含任意文本） */
  const js = `window.__zusageUpdate && window.__zusageUpdate(${JSON.stringify(obj).replace(/[\u2028\u2029]/g, (c) => c === "\u2028" ? "\\u2028" : "\\u2029")})`;
  wc.executeJavaScript(js, true).catch(() => { });
}

/* 规则 22 / 28：渲染端切回可见（300ms 槽）经插件请求通道请求立即补拉一帧。不等 activity_min_ms
 * 间隔，但仍受规则 16 的慢帧冷却约束（冷却期内保留请求，由到点的 scheduleRetry 补拍）；查询在途
 * 或正在收集 wants 时忽略——那一帧本来就会推。返回是否受理（回执给渲染端）。 */
let wakePending = false;
function requestStatsWake() {
  if (shuttingDown || busy || collectingWants || wakePending) return false;
  wakePending = true;
  maybeSpawn();
  return true;
}

/* 规则 28（specs/perf-lag-reduction.md）：主进程后台节奏按宿主窗口状态分档。判定只读宿主窗口状态
 * （BrowserWindow 的可见 / 最小化 / 焦点），不落盘。取不到窗口句柄的窗口（极简桩、非 BrowserWindow
 * 载体）按「可见且聚焦」计：判不出来时退回旧版最勤的档位，绝不因为判不出而把插件请求通道冻住；
 * 只有明确「全部隐藏」才暂停。 */
function hostWindowOf(wc) {
  try {
    if (typeof BrowserWindow !== "function" || typeof BrowserWindow.fromWebContents !== "function") return null;
    return BrowserWindow.fromWebContents(wc) || null;
  } catch (e) { return null; }
}
function windowActivity() {   // "focused"（有窗口聚焦）| "visible"（全部失焦但仍有可见窗口）| "hidden"
  let visible = false;
  for (const wc of webContents.getAllWebContents()) {
    if (!isMainWindowState(wc) || wc.isDestroyed()) continue;
    const win = hostWindowOf(wc);
    if (!win) return "focused";
    let shown = true, min = false, focused = false;
    try { shown = win.isVisible(); min = win.isMinimized(); focused = win.isFocused(); } catch (e) { }
    if (!shown || min) continue;
    visible = true;
    if (focused) return "focused";
  }
  return visible ? "visible" : "hidden";
}
const PLUGIN_POLL_VISIBLE_MS = 5000;
let pluginPolledAt = 0;
/* 插件请求通道是否到拍：定时器拓扑不变（仍是 1s 节拍、回调仍是 pollPluginRequests），任务回调按
 * 窗口状态限频——聚焦时每拍执行（节拍即 1000ms）；全部失焦但仍可见 5s 一次；全部隐藏不执行
 * （每拍只剩这一次宿主窗口状态判定，零 executeJavaScript）。直接调用 pollPluginRequests（测试 /
 * 窗口事件补拍）不经本门。 */
function pluginPollDue(now) {
  const activity = windowActivity();
  if (activity === "hidden") return false;
  if (activity === "focused") { pluginPolledAt = now; return true; }
  if (now - pluginPolledAt < PLUGIN_POLL_VISIBLE_MS - 20) return false;
  pluginPolledAt = now;
  return true;
}
/* 热更轮询与兜底心跳的隐藏暂停态。mainPausedNow 记最近一次判定是否「全部隐藏」；
 * hot_reload === true（开发档）不受影响。 */
let mainPausedNow = false;
function mainPaused(cfg) { return mainPausedNow && !(cfg && cfg.hot_reload === true); }
/* 窗口状态对账。event 为真表示来自窗口事件（show / restore / focus）：立即补一拍请求通道轮询；
 * 若此前处于全隐藏暂停态，再把暂停期间欠下的一拍热更与心跳补上（「恢复可见立即执行一拍」）。
 * event 为假（热更节拍内）只更新档位：它是窗口事件丢失时的恢复哨兵——下一拍（≤ hotTickMs）自己对账，
 * 不会永久暂停。 */
function syncMainCadence(event) {
  const next = windowActivity();
  const wasPaused = mainPausedNow;
  mainPausedNow = next === "hidden";
  /* 规则 29：系统状态采样器在全部窗口隐藏时放宽到 max(intervalMs, 30000)，恢复可见立即补采一拍 */
  if (sysmonClient && typeof sysmonClient.setHidden === "function") sysmonClient.setHidden(mainPausedNow);
  if (mainPausedNow || !event) return;
  pluginPolledAt = 0;
  pollPluginRequests();
  if (wasPaused) { hotTickBody(); maybeSpawn(); }
}
function onHostWindowActivity() {
  if (shuttingDown) return;
  syncMainCadence(true);
}
const activityHooked = new Set();   // 已挂窗口事件监听的 webContents.id
function hookHostWindowActivity(wc) {
  if (activityHooked.has(wc.id)) return;
  try {
    const win = hostWindowOf(wc);
    if (!win || typeof win.on !== "function") return;   // 窗口句柄尚未就绪：injectOverlay / 下一拍再试
    for (const ev of ["show", "restore", "focus"]) win.on(ev, onHostWindowActivity);
    activityHooked.add(wc.id);
  } catch (e) { }
}

/* 规则 28：wants（各窗口上报的会话 id 集）5s 内复用，请求集未变不重算。缓存只存各窗口 wants 求值的
 * 原始返回串，按窗口 id 对齐；窗口集合变化、导航 / 重载 / 重注入、窗口 IPC（焦点会话 / 工作区 / 任务）
 * 变化即作废该窗——会话切换仍即时生效，渲染端自发的 pane 级切换（无 IPC）最晚 5s 被看到。
 * 主进程内存，不落盘。 */
const WANTS_REUSE_MS = 5000;
let wantsCacheAt = 0;
const wantsCache = new Map();   // webContents.id → wants 求值返回串
/* 作废代际：在途的 wants 求值结算时对不上就丢弃。作废缓存的那一刻可能正有一次求值在途——页面加载时渲染进程忙，
 * 求值会排在注入脚本之后执行，读到的是新浮层尚未认领输入框时的空回退串；它若在作废之后才结算，会把空串当
 * 「成功读」写回缓存并复用 5s，作废等于白做。每窗一个代际，整表作废另有总代际（clear 会抹掉逐窗记录）。 */
const wantsGen = new Map();     // webContents.id → 该窗的作废代际
let wantsGenAll = 0;
function invalidateWants(wcId) {
  if (wcId === undefined) { wantsCache.clear(); wantsGen.clear(); wantsGenAll++; }
  else { wantsCache.delete(wcId); wantsGen.set(wcId, (wantsGen.get(wcId) || 0) + 1); }
}

/* 每窗口焦点会话：客户端渲染端把 activeTaskId 经此通道同步给主进程（CUA PiP 所用通道），
 * 追加监听器不影响原有处理。值为 "" = 窗口已同步但当前无会话（新空会话/非任务页）；
 * 不在表里 = 该窗口从未同步（辅助窗口），推送时不带 mine，overlay 走本地键启发式。 */
const IPC_ACTIVE_SID = "zcode:sync-active-task-session";
const activeSid = new Map();   // webContents.id → 会话 id 或 ""
const windowWorkspaces = new Map();
const windowTasks = new Map();
const scopeBindings = new Map();
const windowQuotaSelections = new Map();   // webContents.id → {panes, fixedSourceId}
const sysmonSubs = new Map();   // v356 系统状态订阅：webContents.id → true（want）；声明前置——maybeSpawn 启动首拉（:866 附近）早于模块尾部声明会踩 TDZ
const sysmonConfigs = new Map();
const sysmonPaths = new Map();
/* 资源中心 V2（specs/resource-performance-center.md §4.2）按窗协商记录：webContents.id → 1|2。
 * proto!==2 的窗口只收剥掉 v2 成员的 V1 信封；退订与窗口销毁同步清理（sweep/destroy 钩子处的
 * typeof 守卫仅为兼容只含 sysmon 段的切片单测沙箱，生产恒已声明）。本文件是冷文件：需完全重启生效。 */
const sysmonRcProto = new Map();
let sysmonAdmittedPaths = [];
let sysmonClient = null;        // v356 系统状态采样器实例（onFrame 闭包读它做存活判断）
let sysmonSubMeta = null;       // v358 最近一次 want 请求的 {cfg, hasProjectPath, projectPath}：采样器缺席（热模块未部署）时也保留，实例建好/热换重建时回放，格自愈不丢配置与项目卷标注。单例「最后写者胜」——与 v356 既有 applyConfig 每次覆盖实例配置的语义一致，跨热换延续同一限制
/* 本窗是否出现过任何远端工作区/任务证据：issue #40 的无桥本地兜底只在确认
 * “本窗只能查本地”时启用，有远端证据时 overlay 仍 fail-closed。 */
const remoteEvidence = new Map();
/* 可信远端身份白名单：ssh（3.15.x）/ wsl、docker（直接传输）/ server（v3.16 起所有传输
 * 连接握手后统一升级为 remote:server:<serverId>:<path>，remote:wsl: 等只留作 legacy）。
 * 前缀只决定“是否远端”，路由键是整串身份；未知前缀仍 fail-closed 按本地处理。 */
const REMOTE_IDENTITY_RE = /^remote:(?:ssh|wsl|docker|server):/;
function trustedSender(e) {
  try {
    if (!e || !e.sender || e.sender.isDestroyed() || !isMainWindowState(e.sender)) return false;
    const url = e.sender.getURL();
    if (!url.startsWith("file:")) return false;
    const relative = path.relative(process.resourcesPath, fileURLToPath(url));
    return !relative.startsWith("..") && !path.isAbsolute(relative);
  } catch (e) { return false; }
}
try {
  const { ipcMain } = require("electron");
  // 只旁听宿主公开的单向同步，不读取凭据或 Electron 私有 handler 状态。
  ipcMain.on("zcode:sync-web-remote-control-workspaces", (e, rows) => {
    if (!trustedSender(e) || !Array.isArray(rows)) return;
    const normalized = rows.filter((r) => r && typeof r.workspacePath === "string")
      .map((r) => ({ kind: r.kind, identity: typeof r.workspaceIdentity === "string" ? r.workspaceIdentity.trim() : "" }));
    windowWorkspaces.set(e.sender.id, normalized);
    invalidateMobileTarget(e.sender.id);
    /* 远端证据立即生效：不等下一轮 wants 收集，缩小“查询在途时推送旧 false”的窗口。 */
    if (normalized.some((r) => r.kind === "remote" && REMOTE_IDENTITY_RE.test(r.identity))) {
      remoteEvidence.set(e.sender.id, true);
    }
    invalidateWants(e.sender.id);   // 规则 28：该窗 wants 缓存作废，下一拍重新求值
    scheduleRetry(300);
  });
  ipcMain.on("zcode:sync-web-remote-control-tasks", (e, rows) => {
    if (!trustedSender(e) || !Array.isArray(rows)) return;
    const tasks = new Map();
    for (const r of rows) {
      if (!r || typeof r.taskId !== "string") continue;
      const identity = r.workspaceKind === "remote" && typeof r.workspaceIdentity === "string" ? r.workspaceIdentity.trim() : "";
      if (!tasks.has(r.taskId)) tasks.set(r.taskId, new Set());
      tasks.get(r.taskId).add(identity);
    }
    windowTasks.set(e.sender.id, tasks);
    invalidateMobileTarget(e.sender.id);
    invalidateWants(e.sender.id);
    let remoteTask = false;
    for (const scopes of tasks.values()) {
      if ([...scopes].some((id) => REMOTE_IDENTITY_RE.test(id))) { remoteTask = true; break; }
    }
    if (remoteTask) remoteEvidence.set(e.sender.id, true);
    scheduleRetry(300);
  });
  ipcMain.on(IPC_ACTIVE_SID, (e, sid) => {
    if (!trustedSender(e)) return;   // 同源宿主通道同款门控：非主窗口/外部页面不得改写本窗会话归属
    const s = typeof sid === "string" ? sid.trim() : "";
    const val = s && s.length <= 255 && /^[A-Za-z0-9_-]+$/.test(s) ? s : "";
    const prev = activeSid.get(e.sender.id);
    activeSid.set(e.sender.id, val);
    invalidateWants(e.sender.id);
    if (prev !== val) scheduleRetry(800);   // 会话切换/窗口就绪：尽快按新会话拉一次（限频器仍生效）
  });
} catch (e) { LOG("ipc hook failed:", e.message); }

/* db 活动戳：db.sqlite / -wal / -shm 的最新 mtime。WAL 模式下写入主要落在 -wal。
 * v279 及查漏补缺：dbDir 镜像宿主 agent 会话库解析（v3.17.1
 * onboarding/localUsageEvidence.resolveAgentSessionDbPath——写库方是 agent 进程，
 * 其链不消费 dataBaseDir）：env ZCODE_SESSION_DB_PATH / ZCODE_SESSION_DB（宿主双
 * 别名按 env 键序取后；~/ 展开与绝对采纳，相对不可镜像忽略）→
 * <home>/.zcode/cli/config.json 的 storage.sessionDbPath（CLI config 恒在 HOME
 * 不随迁）→ dataBaseDir 迁移目录存在性兼容（setting.json 恒在 <home>/.zcode/v2
 * 不随迁移，dataBaseDir 绝对值优先于 ZCODE_DATA_BASE_DIR env；copyDataDirectory
 * 不搬 .zcode/cli）+ issue #294 陈旧候选仲裁——3.18.0 宿主源码复核写库方恒写
 * HOME，候选「存在」不等于「真实写入位」，与 HOME 默认库并存时按 db.sqlite/-
 * wal 最新 mtime 取舍（-shm 只读连接也会更新不算）：候选不落后才采纳，HOME 库
 * 未建仍采纳（#279 真迁移）；Python 侧 _adopt_migration_candidate 内联同款
 * → 默认 <home>/.zcode/cli/db。解析一次随进程生效；运行期变更需完全重启。 */
function dbWriteFreshMs(db) {
  let m = 0;
  for (const f of [db, db + "-wal"]) {
    try { m = Math.max(m, fs.statSync(f).mtimeMs); } catch (e) { }
  }
  return m;
}
function adoptsMigrationCandidate(db, home) {
  const homeDb = path.join(home, ".zcode", "cli", "db", "db.sqlite");
  if (!fs.existsSync(homeDb)) return true;   // #279 真迁移：候选是唯一数据源
  return dbWriteFreshMs(db) >= dbWriteFreshMs(homeDb);
}
function resolveHostDbDir() {
  const env = process.env || {};
  const home = env.ZCODE_DESKTOP_HOME_DIR || app.getPath("home");
  const mirrored = (v) => {   // 宿主 resolveMirroredSessionDbPath 同款：~/ 展开与绝对采纳
    const s = String(v || "").trim();
    if (!s) return "";
    if (s.startsWith("~/")) return path.join(home, s.slice(2));
    return (/^(?:[a-z]:[\\/]|\\\\)/i.test(s) || s.startsWith("/")) ? s : "";
  };
  let picked = "";
  for (const [k, v] of Object.entries(env)) {
    if (k === "ZCODE_SESSION_DB_PATH" || k === "ZCODE_SESSION_DB") picked = v || "";   // 键序取后（含空值，空即弃用）
  }
  const fromEnv = mirrored(picked);
  if (fromEnv) return path.dirname(fromEnv);
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(home, ".zcode", "cli", "config.json"), "utf8").replace(/^\uFEFF/, ""));
    const fromCfg = mirrored(cfg && typeof cfg === "object" && cfg.storage && cfg.storage.sessionDbPath);
    if (fromCfg) return path.dirname(fromCfg);
  } catch (e) { }
  try {
    const file = path.join(home, ".zcode", "v2", "setting.json");
    if (fs.existsSync(file)) {
      const s = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
      let v = String((s && typeof s === "object" && s.dataBaseDir) || "").trim();
      if (v && (/^(?:[a-z]:[\\/]|\\\\)/i.test(v) || v.startsWith("/"))) {
        const db = path.join(v, ".zcode", "cli", "db", "db.sqlite");
        if (fs.existsSync(db) && adoptsMigrationCandidate(db, home)) return path.dirname(db);
      }
    }
  } catch (e) { LOG("[db] setting.json unreadable:", e && e.message); }
  let envBase = String(env.ZCODE_DATA_BASE_DIR || "").trim();   // 宿主与 Python 侧同款 trim 后判空
  if (envBase && (/^(?:[a-z]:[\\/]|\\\\)/i.test(envBase) || envBase.startsWith("/"))) {
    const db = path.join(envBase, ".zcode", "cli", "db", "db.sqlite");
    if (fs.existsSync(db) && adoptsMigrationCandidate(db, home)) return path.dirname(db);
  }
  return path.join(home, ".zcode", "cli", "db");
}
/* issue #314 同源契约补齐：主进程 dbDir/dbStamp 叠一层 config.json 的 hosts.zcode.db_path
 * 覆盖（两跳：脚本同目录 CONFIG → <home>/.zcode/zcode-token-usage-statusbar/config.json，
 * 先到者整段胜出，支持 ~ 与 $VAR/${VAR}/%VAR% 展开，UTF-8 BOM 按损坏忽略），与
 * zusage.zcode_db_path() 及 token_rate._configured_db_path() 完全对齐；resolveHostDbDir()
 * 保持纯净的四层宿主会话库镜像不变。 */
function expandDbPathVars(raw, env, home) {
  let s = String(raw || "").trim();
  if (!s) return "";
  s = s.replace(/\$\{([^}]+)\}|\$([A-Za-z_][A-Za-z0-9_]*)|%([^%]+)%/g, (m, b, u, w) => {
    const k = b || u || w;
    return Object.prototype.hasOwnProperty.call(env, k) && env[k] != null ? String(env[k]) : m;
  });
  let out;
  if (s === "~") out = home;
  else if (s.startsWith("~/") || s.startsWith("~\\")) out = path.join(home, s.slice(2));
  else if (s.startsWith("~")) return "";   // ~otheruser 在无 passwd 解析时按不可展开忽略（同 token_rate 规则 4）
  else out = s;
  /* 归一分隔符对齐 Python 端 Path(expandvars(...)) 的字符串化语义：模板字面量 "/" 混入
   * Windows 展开值（反斜杠）时三端同形，否则 zusage/token_rate 与本端解析出异形同文件路径。
   * normalize 亦折叠 `..`（Python 保留），无符号链接时指向同一文件，仅 dbStamp/watch 对
   * 不存在路径得空/落空，不产生错误数据。 */
  return out ? path.normalize(out) : "";
}
function resolveConfiguredDbPath(scriptConfigPath) {
  const env = process.env || {};
  const home = env.ZCODE_DESKTOP_HOME_DIR || env.HOME || env.USERPROFILE || app.getPath("home");
  const firstHop = typeof scriptConfigPath === "string" && scriptConfigPath
    ? scriptConfigPath
    : (typeof CONFIG === "string" && CONFIG ? CONFIG : "");
  const secondHop = path.join(home, ".zcode", "zcode-token-usage-statusbar", "config.json");
  const candidates = firstHop ? [firstHop, secondHop] : [secondHop];
  for (const file of candidates) {
    let text;
    try { text = fs.readFileSync(file, "utf8"); } catch (e) { continue; }
    if (!text || text.charCodeAt(0) === 0xFEFF) continue;   // UTF-8 BOM 按损坏跳过（同 Python utf-8 严格解码）
    let data;
    try { data = JSON.parse(text); } catch (e) { continue; }
    if (!data || typeof data !== "object" || Array.isArray(data)) continue;
    const hosts = data.hosts;
    if (!hosts || typeof hosts !== "object" || Array.isArray(hosts)) continue;
    const zcode = hosts.zcode;
    if (!zcode || typeof zcode !== "object" || Array.isArray(zcode)) continue;
    const raw = zcode.db_path;
    if (typeof raw !== "string" || !raw.trim()) return "";   // 先到者整段胜出：空值也遮蔽第二跳
    return expandDbPathVars(raw, env, home);
  }
  return "";
}
let DB_FILE = null;
function dbFile() {
  if (!DB_FILE) {
    const configured = resolveConfiguredDbPath();
    DB_FILE = configured || path.join(resolveHostDbDir(), "db.sqlite");
  }
  return DB_FILE;
}
let DB_DIR = null;
function dbDir() {
  if (!DB_DIR) DB_DIR = path.dirname(dbFile());
  return DB_DIR;
}
function dbStamp() {
  let m = 0;
  const file = dbFile();
  const dir = path.dirname(file);
  const base = path.basename(file) || "db.sqlite";
  for (const f of [base, base + "-wal", base + "-shm"]) {
    try { m = Math.max(m, fs.statSync(path.join(dir, f)).mtimeMs); } catch (e) { }
  }
  return m;
}

/* 远端状态按 (sid, workspaceIdentity) 隔离；显式可信 scope 首查失败也续查。
 * 请求直接携带 identity，不依赖上一份 payload 的临时目标序号。
 * 最后成功 remote 标记保留 10 分钟，pending 保证失败后持续恢复。 */
const REMOTE_STICKY_MS = 10 * 60 * 1000;
const remoteSids = new Map();      // sid → lastSeen ms
const pendingSids = new Map();     // sid → next attempt ms
let targetByIdentity = new Map();  // workspaceIdentity → 目标键（最近一次 payload）
function isRemoteSid(s) {
  const t = remoteSids.get(s);
  if (t === undefined) return false;
  if (Date.now() - t > REMOTE_STICKY_MS) { remoteSids.delete(s); return false; }
  return true;
}
function remotePollMs() {
  const r = readCfgCached().remote;
  return Math.max(1000, (r && r.poll_ms | 0) || 3000);
}

let busy = false;
let pushCount = 0;
let diagBootPending = true;   // 规则 26：首个成功落盘的 diag 之前为真（见 handlePayload）
let lastSpawn = 0;    // 上次发起查询时刻（activity_min_ms 限频用）
let lastQueryMs = 0;  // 上一帧实际耗时（规则 16：慢帧自适应冷却，占空比封顶约 50%）
let lastDoneAt = 0;   // 上一帧结算时刻（冷却从结算起算：从发起起算时慢帧结算瞬间间隔已满，仍会无缝连发）
let lastStamp = 0;    // 上次拉取时的 db mtime（去重：无新写入不拉）
let lastWants = "";   // 上次查询用的会话 id 集合（变化即拉，防"会话切了但 db 没写入"滞留旧数据）
let lastRequest = { sids: [], scopes: [] };
let lastSourceStamp = "";
function scopeKey(sid, identity) { return JSON.stringify([sid, identity || ""]); }
function requestKeys(request) {
  return request.sids.map((sid) => scopeKey(sid, "")).concat(request.scopes.map((s) => scopeKey(s.sid, s.workspaceIdentity)));
}
function sourceStamp() {
  const home = (process.env && process.env.ZCODE_DESKTOP_HOME_DIR) || app.getPath("home");
  const files = [CONFIG, path.join(home, ".zcode", "v2", "setting.json")];
  return files.map((file) => { try { const s = fs.statSync(file); return `${s.mtimeMs}:${s.size}`; } catch (e) { return "missing"; } }).join("|");
}
let lastHadRemote = false;

function remoteDisabled() {
  const remote = readCfgCached().remote || {};
  return remote.auto === false && remote.enabled === false;
}
/* 额度开关真值：config.json 的 quota_enabled（v111 起缺省开，显式 false 才关）——与
 * answer_rate_line 同款真值方向。凭据仍只在内存、只发官方域，关闭即停解密与联网。 */
function quotaEnabled() { return readCfgCached().quota_enabled !== false; }
/* v135 重置卡徽标开关：config.json 的 reset_badge_enabled（缺省开，显式 false 才关）。
 * 独立于 quota_enabled——额度 chip 关闭时本开关仍允许主进程解密凭据、仅查询
 * reset/status 只读端点维护徽标（联网语义已在 ⚙ 面板披露）。 */
function resetBadgeEnabled() { return readCfgCached().reset_badge_enabled !== false; }
/* 侧边栏「上下文洞察」入口开关（⚙ 面板，issue #541）：config.json 的 insights_entry_enabled（缺省开，显式
 * false 才关）。本进程只读写这一份真值——条目的隐藏由扩展进程按同一份配置执行，见
 * specs/context-insights-extension.md §12。 */
function insightsEntryEnabled() { return readCfgCached().insights_entry_enabled !== false; }
/* v344 增强提示词开关：config.json 的 enhance_enabled（缺省开，显式 false 才关）。
 * 关闭即停按钮渲染与 prompt-enhance 动作入口（动作入口 fail-closed 双保险）；
 * 调用仍按用户主动点击发起，不加任何后台周期行为。 */
function enhanceEnabled() { return readCfgCached().enhance_enabled !== false; }
function quotaDataEnabled() { return quotaEnabled() || resetBadgeEnabled(); }
/* 套餐额度消耗明细（specs/quota-usage-details.md）：config.json 的五个偏好键 + 保留天数 + 缓存时长。
   入口 / 本机统计 / 对照三个布尔键缺省开（显式 false 才关）；quota_detail_snapshot 缺省关——
   记录官方 MCP 额度快照属于新增联网采集，由用户显式开启；quota_detail_retention_days 只认
   30 / 90 / 180，其余回落 90。主进程与渲染端都读本函数的下发值，渲染端不自判缺省。 */
function quotaDetailPrefs() {
  const c = readCfgCached();
  const days = c.quota_detail_retention_days;
  const cacheMin = c.quota_detail_cache_min;   // 只认 5 / 30，其余（含缺省）按 10 = 现状
  return { tool: c.quota_detail_tool !== false, mcp: c.quota_detail_mcp !== false, local: c.quota_detail_local !== false,
    compare: c.quota_detail_compare !== false, snapshot: c.quota_detail_snapshot === true,
    retentionDays: days === 30 || days === 180 ? days : 90, cacheMinutes: cacheMin === 5 || cacheMin === 30 ? cacheMin : 10 };
}
function clearRemoteRecovery() {
  remoteSids.clear();
  pendingSids.clear();
  lastHadRemote = false;
  clearTimeout(retryTimer);
  retryTimer = 0;
}
function syncQuotaProviders() {
  if (shuttingDown || !quotaClient || !quotaDataEnabled()) return;
  const providers = new Set();
  const fixedSources = new Set();
  const allowFixedSources = quotaEnabled();
  let hasSelections = false, hasWindow = false;
  for (const wc of webContents.getAllWebContents()) {
    if (!isMainWindowState(wc) || wc.isDestroyed()) continue;
    hasWindow = true;
    const selection = windowQuotaSelections.get(wc.id);
    if (!selection) continue;
    hasSelections = true;
    for (const sel of Object.values(selection.panes)) {
      if (sel.providerId) providers.add(sel.providerId);
    }
    if (allowFixedSources && selection.fixedSourceId) fixedSources.add(selection.fixedSourceId);
  }
  if (hasWindow && !hasSelections && lastGoodPayload) {   // 旧渲染器未上报时，按各会话最近完成请求兼容
    for (const row of [lastGoodPayload.session, ...(lastGoodPayload.recent || [])]) {
      const id = row && row.last && row.last.provider_id;
      if (id) providers.add(id);
    }
  }
  quotaClient.setProviders(Array.from(providers), Array.from(fixedSources));
  if (hasWindow) quotaClient.tick();
}
function handleQuotaProviders(wc, req) {
  const raw = req.panes;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const entries = Object.entries(raw);
  if (entries.length > 4) return;
  const panes = Object.create(null);
  const valid = (v, max) => typeof v === "string" && v.length <= max && !/[\x00-\x1f\x7f]/.test(v);
  const fixedSourceId = req.fixedSourceId === undefined ? "" : req.fixedSourceId;
  if (!valid(fixedSourceId, 256) || (fixedSourceId && !/^[a-z0-9-]+(?::[\s\S]{1,160})?$/.test(fixedSourceId))) return;
  for (const [pid, sel] of entries) {
    if (!/^[A-Za-z0-9_-]{1,96}$/.test(pid) || !sel || typeof sel !== "object" ||
        !valid(sel.sid, 80) || !valid(sel.providerId, 160) || !valid(sel.modelId, 160) ||
        (sel.sid && !/^[A-Za-z0-9_-]+$/.test(sel.sid))) return;
    panes[pid] = { sid: sel.sid, providerId: sel.providerId, modelId: sel.modelId };
  }
  windowQuotaSelections.set(wc.id, { panes, fixedSourceId });   // 全量替换：关 pane/导航后旧选择不会残留
  syncQuotaProviders();
  webContents.getAllWebContents().forEach((target) => pushPluginState(target, pluginUpdater ? pluginUpdater.status() : {}));
  if (quotaClient && quotaDataEnabled()) {
    const payload = Object.assign({}, quotaPushBase(), { quota: quotaClient.view() });
    for (const target of webContents.getAllWebContents()) pushOnce(target, payload);
  }
}
function handlePayload(payload) {
  const disabled = remoteDisabled();
  if (disabled) clearRemoteRecovery();
  // serve 的 error 是查询失败，不是空快照；不可清掉重试状态和最后成功数据显示。
  if (!payload || typeof payload !== "object" || payload.error) return;
  lastGoodPayload = payload;
  if (quotaClient && quotaDataEnabled()) {
    /* 额度三步与统计推送隔离（specs/stats-query-failure-visibility.md §2）：任一步抛错只记日志，本帧按
     * 不含 quota 的原快照继续推送——额度模块异常不得让状态条停在零值。 */
    try {
      if (payload.scnet_estimate !== undefined) quotaClient.noteSnapshotExtras({ scnet: payload.scnet_estimate });
      syncQuotaProviders();
      payload = Object.assign({}, payload, { quota: quotaClient.view() });
    } catch (e) { LOG("quota update failed; pushing stats without quota:", e && e.message); }
  }
  const now = Date.now();
  const marks = new Set();
  for (const r of (payload.recent || [])) if (r && r.remote && r.sid && !r.remote_error && !r.remote_missing) {
    const key = scopeKey(r.sid, r.workspace_identity);
    marks.add(key);
    remoteSids.set(key, now);
  }
  const idents = new Map();
  for (const t of (payload.remote_targets || [])) {
    if (!t || !t.key) continue;
    for (const id of (t.identities || [])) if (id) idents.set(String(id), String(t.key));
  }
  targetByIdentity = idents;
  const notLocal = new Set(Array.isArray(payload.not_local) ? payload.not_local : []);
  const poll = remotePollMs();
  const keys = requestKeys(lastRequest);
  for (const key of keys) {
    const [sid, identity] = JSON.parse(key);
    if (marks.has(key)) { pendingSids.delete(key); continue; }
    const remote = readCfgCached().remote || {};
    if (identity && !(remote.auto === false && remote.enabled === false) || (notLocal.has(sid) && payload.remote_enabled && remote.enabled === true)) pendingSids.set(key, now + poll);
    else { pendingSids.delete(key); remoteSids.delete(key); }
  }
  for (const key of pendingSids.keys()) if (!keys.includes(key)) pendingSids.delete(key);
  if (disabled) clearRemoteRecovery(); // 关闭期间返回的迟到成功快照也不能重建粘性标记。
  else lastHadRemote = keys.some((key) => isRemoteSid(key) || pendingSids.has(key));
  for (const wc of webContents.getAllWebContents()) pushOnce(wc, payload);
  /* 定位诊断：收集每个窗口各自的 __zusageDiag，附加泵侧证据后写 diag-<n>.json（多窗口互不覆盖）。
   * 规则 26（specs/perf-lag-reduction.md）诊断落盘门控：首个推送帧（pushCount === 1）恒写——
   * install_monitor.py 只靠 diag-<n>.json 的更新时间确认注入链路已加载；此后仅 config.diag === true
   * （显式开启）时按原节奏（每 15 次推送）收集，diag 缺省 / false / 非布尔一律关闭（缺省由开改关，
   * 省掉常驻 executeJavaScript + 同步写盘）。
   * diagBootPending：首帧时渲染端可能尚未注入（__zusageDiag 不存在，读回 "null" 不落盘）——这不算
   * 「首帧已写」，否则默认关的用户 monitor 永远等不到注入证据；于是沿每 15 次的节奏续探，直到首次
   * 成功落盘为止（失败探测只多一次 evaluate，不写盘）。 */
  pushCount++;
  const diagOn = readCfgCached().diag === true;
  if (pushCount === 1 || (pushCount % 15 === 1 && (diagOn || diagBootPending))) collectDiag();
}

/* 收集每个窗口各自的 __zusageDiag 写 diag-<n>.json（多窗口互不覆盖）。泵侧按上面的门控调用；
 * injectOverlay 成功后若首份 diag 还没落盘也补探一次——首帧可能早于注入（读回 null），而空闲会话
 * 的下一帧要等到第 16 次推送才来，install_monitor 会在 120 秒后才见不到注入证据。 */
function collectDiag() {
  let idx = 0;
  for (const wc of webContents.getAllWebContents()) {
    if (!isMainWindowState(wc) || wc.isDestroyed()) continue;
    const file = path.join(HERE, "diag-" + idx + ".json");
    idx++;
    /* 只读宿主本地页（与 pushOnce / pollPluginRequests 同口径）：外部页面既没有 __zusageDiag，
     * 也不能把它返回的任意内容落盘。文件序号仍按窗口顺序编，不受跳过影响。 */
    if (!isLocalHostPage(wc)) continue;
    wc.executeJavaScript("JSON.stringify(window.__zusageDiag||null)", true)
      .then((s) => {
        if (s && s !== "null") {
          diagBootPending = false;
          try {
            const obj = JSON.parse(s);
            obj.pump = {
              version: 10,
              resident: !!pyRes,
              activeMap: Array.from(activeSid.entries()).slice(0, 12),
              wants: lastWants,
            };
            obj.enginePatch = enginePatcher ? enginePatcher.status() : null;
            fs.writeFileSync(file, JSON.stringify(obj));
          } catch (e2) {
            try { fs.writeFileSync(file, s); } catch (e) { }
          }
        }
      })
      .catch(() => { });
  }
}

/* ---------- 常驻查询进程（v8）：zusage.py serve，stdin 请求行 / stdout 响应行 ---------- */
let pyRes = null;        // { proc, buf, waiters: [fn], born }
let pyFail = 0;          // 启动 30s 内退出次数（>=3 判不稳定，回退一次性 spawn）
let pyBackoff = 1000;
let residentRestartTimer = 0, residentIdleTimer = 0;
let shuttingDown = false;
function hasWindows() {
  return webContents.getAllWebContents().some((wc) => isMainWindowState(wc) && !wc.isDestroyed());
}
function residentAllowed() {
  return !shuttingDown && readCfgCached().resident !== false && pyFail < 3 && hasWindows();
}
function stopResident(restart = false) {
  clearTimeout(residentRestartTimer);
  clearTimeout(residentIdleTimer);
  const state = pyRes;
  if (!state) return;
  state.intentional = true;
  state.restart = restart;
  /* 有意停掉常驻进程（热更重启 / 升级 / 配置 / 退出）时，在途请求在同一调用栈里被作废结算：
   * statsStopIntentional 只在这段同步窗口内为真，runQuery 据此不作失败通告（specs/stats-query-failure-visibility.md §1）。 */
  statsStopIntentional = true;
  try {
    try { state.proc.kill(); } catch (e) { }
    state.finish();
  } finally { statsStopIntentional = false; }
}
function armResidentIdle() {
  clearTimeout(residentIdleTimer);
  if (pyRes) residentIdleTimer = setTimeout(() => stopResident(), 30000);
}
function startResident() {
  if (pyRes || !residentAllowed()) return;
  let proc;
  try { proc = spawn(readCfgCached().python_path, [ZUSAGE, "serve"], { windowsHide: true }); }
  catch (e) { LOG("resident spawn failed:", e.message); pyFail++; return; }
  const state = { proc, buf: "", waiters: [], born: Date.now(), finished: false, intentional: false, restart: false };
  pyRes = state;
  LOG("resident python starting");
  /* 资源中心（specs/resource-center-interfaces.md §A.3）：登记自有常驻子进程——只记 pid 与出生
   * 时刻，不记命令行；中继由 sysmon-client.cjs 提供，采样器未部署时 undefined 零开销直通。 */
  const resmonRelay = globalThis.__zusageResmon;
  if (resmonRelay && typeof resmonRelay.track === "function") { try { resmonRelay.track(proc, { id: "serve" }); } catch (e) { } }
  state.finish = () => {
    if (state.finished) return;
    state.finished = true;
    if (resmonRelay && typeof resmonRelay.untrack === "function" && proc.pid > 0) { try { resmonRelay.untrack(proc.pid); } catch (e) { } }
    if (pyRes === state) pyRes = null;
    clearTimeout(residentIdleTimer);
    const pending = state.waiters;
    state.waiters = [];
    pending.forEach((w) => w(null));
    if (state.intentional) {
      if (state.restart && residentAllowed()) residentRestartTimer = setTimeout(startResident, 0);
      return;
    }
    if (Date.now() - state.born < 30000) {
      pyFail++;
      if (pyFail >= 3) { LOG("resident unstable (3 early exits), fallback to one-shot spawn"); return; }
      if (residentAllowed()) residentRestartTimer = setTimeout(startResident, pyBackoff);
      pyBackoff = Math.min(pyBackoff * 2, 30000);
    } else {
      pyFail = 0;
      pyBackoff = 1000;
      if (residentAllowed()) residentRestartTimer = setTimeout(startResident, 0);
    }
  };
  const fail = (e) => {
    LOG("resident failed:", e.message);
    try { proc.kill(); } catch (e2) { }
    state.finish();
  };
  proc.on("error", fail);
  proc.stdin.on("error", fail);
  proc.on("close", state.finish);
  proc.stdout.on("data", (d) => {
    if (state.finished) return;
    state.buf += d.toString("utf8");
    if (state.buf.length > 8 * 1024 * 1024) {   // 无 newline 的异常输出不再无界累积（超时哨兵兜底前先止血）
      LOG("resident stdout overflow, dropping buffer");
      state.buf = "";
      return;
    }
    let i;
    while ((i = state.buf.indexOf("\n")) >= 0) {
      const line = state.buf.slice(0, i);
      state.buf = state.buf.slice(i + 1);
      const w = state.waiters.shift();
      if (!w) continue;
      let payload = null;
      try { payload = JSON.parse(line); } catch (e) { }
      w(payload);
    }
  });
  proc.stderr.on("data", () => { });
  armResidentIdle();
  /* 进程级错误处理在 startResident 体内统一走 fail/close（state.finish 带退避重启与
   * intentional 标记），main 侧旧版分段处理不再需要 */
}
function killResidentForUpgrade() { stopResident(true); }

/* 统一查询入口：resident 可用走 JSON 行协议（scopes 路由请求），否则一次性 spawn。
 * 每笔请求只结算一次；error 载荷转 pendingSids 由远端重试链兜底。 */
function runQuery(request) {
  busy = true;
  const startedAt = Date.now();
  let settled = false;
  const done = (payload, cancelled) => {
    if (settled) return;
    settled = true;
    busy = false;
    /* 规则 16（specs/perf-lag-reduction.md）：记录本帧实耗与结算时刻，供 maybeSpawn 做慢帧冷却。
     * 大库/长会话单帧可能远慢于 activity_min_ms：限频若只从「发起」起算，慢帧结算瞬间间隔
     * 已满，下一帧零间隔紧接着发出，serve 连续执行把单核占满（占空比 ≈100%）。上限 15s
     * 防异常值把刷新频率永久拖死。 */
    const nowDone = Date.now();
    const spent = nowDone - startedAt;
    if (spent >= 0) { lastQueryMs = Math.min(15000, spent); lastDoneAt = nowDone; }
    const keys = requestKeys(request);
    if (payload && !payload.error) {
      statsError = null;
      /* 成功帧无条件成为补推基线（没有窗口时不推送）：否则上一份带 stats_error 的通告帧会在
       * 重开窗口后被补推 / 暖推重放成假徽标，直到下一次成功查询。判空口径与 handlePayload 的
       * 入口一致（只收对象）：真值标量行进不了基线。 */
      if (payload && typeof payload === "object") lastGoodPayload = payload;
      if (!shuttingDown && hasWindows()) handlePayload(payload);
    } else {
      /* 统计查询失败通告（specs/stats-query-failure-visibility.md §1）：只负责可见性，下面的远端重试链照旧。
       * cancelled：在途请求被有意停掉常驻进程作废（热更重启 / 升级 / 退出），不是查询失败，不通告。 */
      if (!cancelled) noteStatsError(payload);
      if (remoteDisabled()) {
        clearRemoteRecovery();
      } else {
        for (const key of keys) pendingSids.set(key, Date.now() + remotePollMs());
        lastHadRemote = keys.length > 0;
      }
    }
    if (!shuttingDown && lastHadRemote && hasWindows()) scheduleRetry(remotePollMs());
    armResidentIdle();
  };
  const line = JSON.stringify(request);
  if (residentAllowed()) {
    clearTimeout(residentRestartTimer);
    if (!pyRes) startResident();
    if (pyRes && pyRes.proc.stdin.writable) {
      clearTimeout(residentIdleTimer);
      const state = pyRes;
      let timedOut = false;   // 超时哨兵杀进程属于查询失败（与有意重启区分），结算时仍要通告
      const waiter = (payload) => { clearTimeout(timer); done(payload, !payload && !timedOut && statsStopIntentional); };
      /* 规则 16：慢帧场景下 15s 硬超时会杀掉仍在正常计算（但更慢）的常驻进程，
       * 连带丢掉全部内存缓存、下一帧从冷启动重来（8,237 条消息的会话可达此量级）。
       * 放宽到 max(15s, 2×上帧耗时)；lastQueryMs 封顶 15s，故上限实为 30s；快帧时仍是原 15000ms。 */
      const timer = setTimeout(() => {
        timedOut = true;
        LOG("resident query timeout, restarting it");
        stopResident(true);
      }, Math.max(15000, lastQueryMs * 2));
      state.waiters.push(waiter);
      try {
        state.proc.stdin.write(line + "\n", (error) => {
          if (error && !state.finished) {
            LOG("resident write failed:", error.message);
            try { state.proc.kill(); } catch (e) { }
            state.finish();
          }
        });
      } catch (e) {
        LOG("resident write failed:", e.message);
        try { state.proc.kill(); } catch (e2) { }
        state.finish();
      }
      return;
    }
  }
  legacySpawn(line, done);
}

/* 回退路径：沿用同款 JSON scope 请求（resident=false 不丢隔离），error/close/timeout 共用单次结算。 */
function legacySpawn(line, done) {
  const args = [ZUSAGE, "json"];
  if (line) args.push(line);
  let py;
  try { py = spawn(readCfgCached().python_path, args, { windowsHide: true }); }
  catch (e) { LOG("spawn failed:", e.message); done(null); return; }
  let out = "", finished = false;   // out 上限 8MB：异常输出止血（15s 超时兜底前不无界累积）
  const finish = (payload) => {
    if (finished) return;
    finished = true;
    clearTimeout(killTimer);
    done(payload);
  };
  const killTimer = setTimeout(() => {
    LOG("query timeout, killing");
    try { py.kill(); } catch (e) { }
    finish(null);
  }, 15000);
  py.stdout.on("data", (d) => { if (out.length < 8 * 1024 * 1024) out += d; });
  py.stderr.on("data", () => { });
  py.on("error", (e) => { LOG("spawn failed:", e.message); finish(null); });
  py.on("close", () => {
    let payload = null;
    try { payload = JSON.parse(out); } catch (e) { }
    finish(payload);
  });
}

/* 触发式拉取：db 有新写入（mtime 变化）才 spawn 查询；限频不满足时安排补拉，
 * 保证限频窗口结束后最后一笔写入的数据一定被取到。 */
let retryTimer = 0;
function scheduleRetry(ms) {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(maybeSpawn, ms);
}
let collectingWants = false;
function maybeSpawn() {
  if (shuttingDown) return;
  if (!hasWindows()) {
    clearTimeout(retryTimer);
    lastHadRemote = false;
    stopResident();
    activeSid.clear();
    lastWants = "";
    lastStamp = 0;
    wakePending = false;      // 规则 22/28：无窗时丢弃未消费的唤醒请求
    invalidateWants();
    return;
  }
  if (busy || collectingWants) { scheduleRetry(300); return; }
  const st = dbStamp();
  const cfg = readCfgCached();
  if (remoteDisabled()) clearRemoteRecovery();
  const wait = Math.max(300, cfg.activity_min_ms | 0 || 1500);
  /* 先取各窗口的"当前会话 id"：主进程 IPC 映射（应用自己上报的焦点会话，v6）优先，
   * overlay 从 localStorage 键读出的 __zusageWantSid 兜底；无窗口时直接短路（空闲零进程的
   * 设计意图）；executeJavaScript 挂 1s 超时，防渲染进程卡死导致泵永不 settle。
   * v8：全部窗口都已在 IPC 映射表里（含"已同步但无会话"的空串）时跳过整轮 eval ——
   * mine 模式下 WantSid 已非主数据源，省掉活跃期每 1.5s × N 窗口的页面求值。 */
  const wcs = webContents.getAllWebContents().filter((wc) => isMainWindowState(wc) && !wc.isDestroyed());
  if (!wcs.length) return;
  const liveIds = new Set(wcs.map((wc) => wc.id));
  for (const id of activeSid.keys()) if (!liveIds.has(id)) activeSid.delete(id);
  for (const id of remoteEvidence.keys()) if (!liveIds.has(id)) remoteEvidence.delete(id);
  /* 已销毁窗口的映射一并修剪（destroyed 回调漏注册时兜底），防长进程内按死 wc.id 无界累积 */
  for (const id of windowWorkspaces.keys()) if (!liveIds.has(id)) windowWorkspaces.delete(id);
  for (const id of windowTasks.keys()) if (!liveIds.has(id)) windowTasks.delete(id);
  for (const id of scopeBindings.keys()) if (!liveIds.has(id)) scopeBindings.delete(id);
  for (const id of windowQuotaSelections.keys()) if (!liveIds.has(id)) windowQuotaSelections.delete(id);
  let sysmonPruned = false;   // v356：兜底清订阅（destroyed 常规路径之外）；删过要补一次同步，否则渲染端请求在队列中时窗口销毁会留下泄漏订阅
  for (const id of sysmonSubs.keys()) if (!liveIds.has(id)) { sysmonSubs.delete(id); sysmonConfigs.delete(id); sysmonPaths.delete(id); if (typeof sysmonRcProto === "object" && sysmonRcProto) sysmonRcProto.delete(id); sysmonPruned = true; }
  if (sysmonPruned) sysmonSyncSubscribed();
  /* 规则 27/28：已销毁窗口的 rev 记录与 wants 缓存一并修剪（destroyed 回调漏注册时兜底），防长进程内无界累积 */
  for (const id of sentRevByWc.keys()) if (!liveIds.has(id)) sentRevByWc.delete(id);
  for (const id of wantsCache.keys()) if (!liveIds.has(id)) wantsCache.delete(id);
  for (const id of wantsGen.keys()) if (!liveIds.has(id)) wantsGen.delete(id);
  /* 规则 28：wants 5s 内复用——全部窗口都有 5s 内的成功求值串时跳过本轮页面求值（每窗一次
   * executeJavaScript 是泵在渲染端的主进程外开销），直接用缓存拼请求；请求集未变仍由下方短路
   * 不重算。窗口集合变化 / 导航重载 / 窗口 IPC（焦点会话、工作区、任务）已各自作废对应缓存。 */
  const wantsFresh = Date.now() - wantsCacheAt < WANTS_REUSE_MS && wcs.every((wc) => wantsCache.has(wc.id));
  const withTimeout = (p, ms) => {
    let timer;
    return Promise.race([p, new Promise((r) => { timer = setTimeout(() => r(""), ms); })])
      .finally(() => clearTimeout(timer));
  };
  /* 各窗口的 pane 会话 id（v10，__zusageWantSids 数组，分屏多实例状态条用）+ 旧单值兜底；
   * v12 附带 __zusageSidWs（sid→workspaceIdentity）与 __zusagePaneScopes（pane 绑定，
   * 多服务器路由）。 */
  collectingWants = true;
  const readWantsJs = '(function(){var a=window.__zusageWantSids;if(!a||!a.length){a=window.__zusageWantSid?[window.__zusageWantSid]:[]}return JSON.stringify({s:a,w:window.__zusageSidWs||{},p:window.__zusagePaneScopes||{}})})()';
  /* 发起时的作废代际：结算时对不上（求值期间该窗被重注入 / 导航 / 窗口 IPC 作废）就不进缓存 */
  const genAll = wantsGenAll, genOf = new Map(wcs.map((wc) => [wc.id, wantsGen.get(wc.id) || 0]));
  /* Promise.resolve().then 包裹：renderer 同步销毁时 executeJavaScript 直接 throw，
   * 转成 rejected promise 交给 catch 吞掉，别把整轮收集锁死 */
  Promise.all(wcs.map((wc) => wantsFresh
    ? Promise.resolve(wantsCache.get(wc.id))
    : withTimeout(Promise.resolve().then(() => wc.executeJavaScript(readWantsJs, true)).catch(() => ""), 1000)))
    .then((vals) => {
      if (!wantsFresh) {   // 规则 28：真实求值的结果进缓存；读失败的空串不缓存（下一拍重读）
        let kept = false;
        for (let i = 0; i < wcs.length; i++) {
          if (wantsGenAll !== genAll || (wantsGen.get(wcs[i].id) || 0) !== genOf.get(wcs[i].id)) continue;   // 求值期间已作废：结果是作废前的页面状态，丢弃
          if (vals[i]) wantsCache.set(wcs[i].id, vals[i]); else wantsCache.delete(wcs[i].id);
          kept = true;
        }
        if (kept) wantsCacheAt = Date.now();   // 有窗口被丢弃时它没有缓存项，下一拍 wantsFresh 不成立、重新求值
      }
      if (shuttingDown || !hasWindows()) { stopResident(); return; }
      /* 汇总全部窗口的全部 pane 会话（去重）：request.sids 无 identity、
       * request.scopes 带 workspaceIdentity（远端路由键）；add 的去重按 (sid, identity) 对。 */
      const request = { sids: [], scopes: [] };
      const add = (sid, identity) => {
        if (identity) {
          if (!request.scopes.some((s) => s.sid === sid && s.workspaceIdentity === identity)) request.scopes.push({ sid, workspaceIdentity: identity });
        } else if (!request.sids.includes(sid)) request.sids.push(sid);
      };
      wcs.forEach((wc, i) => {
        let parsed = {};
        try { parsed = JSON.parse(vals[i] || "{}"); } catch (e) { }
        const wants = Array.isArray(parsed.s) ? parsed.s.slice() : [];
        if (activeSid.get(wc.id)) wants.push(activeSid.get(wc.id));
        const workspaces = windowWorkspaces.get(wc.id) || [];
        const trusted = new Set(workspaces.filter((w) => w.kind === "remote" && REMOTE_IDENTITY_RE.test(w.identity)).map((w) => w.identity));
        const tasks = windowTasks.get(wc.id);
        const bindings = {};
        for (const [pid, pane] of Object.entries(parsed.p || {})) {
          if (!pane || !wants.includes(pane.sid) || typeof pane.sid !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(pane.sid)) continue;
          bindings[pid] = ""; // 本地/未知 pane 显式隔离，不能从同 sid 远端绑定继承。
          if (pane.identity === "" || (pid === "workspace-main" && !Object.prototype.hasOwnProperty.call(pane, "identity"))) {
            // 工作区同步可能只含 connected remotes，不能证明主 pane 当前属于远端。
            add(pane.sid, "");
            continue;
          }
          if (!trusted.has(pane.identity)) continue;
          const taskScopes = tasks && tasks.get(pane.sid);
          if (taskScopes && !taskScopes.has(pane.identity)) continue;
          bindings[pid] = pane.identity;
          add(pane.sid, pane.identity);
        }
        for (const sid of wants) {
          if (typeof sid !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(sid)) continue;
          const raw = parsed.w && parsed.w[sid];
          const candidates = (Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : []).filter((id) => trusted.has(id));
          const taskScopes = tasks && tasks.get(sid);
          const eligible = [...new Set(candidates)].filter((id) => !taskScopes || taskScopes.has(id));
          const primary = parsed.p && parsed.p["workspace-main"];
          if (primary && primary.sid === sid && !Object.prototype.hasOwnProperty.call(primary, "identity")) continue;
          if (eligible.length === 1) {
            bindings[sid] = eligible[0];
            add(sid, eligible[0]);
          } else if (!request.scopes.some((s) => s.sid === sid)) {
            // 本地/未知不能自动借唯一历史SSH通道；Python JSON无scope默认只查本地。
            add(sid, "");
          }
        }
        scopeBindings.set(wc.id, bindings);
        /* 远端任务证据只取本窗 wants 里的 sid：无关 sid 的远端任务不能把本地 pane 一并判死。 */
        let evidence = trusted.size > 0;
        if (!evidence && tasks) {
          for (const sid of wants) {
            const scopes = tasks.get(sid);
            if (scopes && [...scopes].some((id) => REMOTE_IDENTITY_RE.test(id))) { evidence = true; break; }
          }
        }
        remoteEvidence.set(wc.id, evidence);
      });
      request.sids.sort();
      request.scopes.sort((a, b) => scopeKey(a.sid, a.workspaceIdentity).localeCompare(scopeKey(b.sid, b.workspaceIdentity)));
      const key = JSON.stringify(request);
      const src = sourceStamp();
      const keys = requestKeys(request);
      const now = Date.now();
      const remoteActive = keys.some((s) => isRemoteSid(s));
      const pendingDue = keys.some((s) => { const t = pendingSids.get(s); return t !== undefined && t <= now; });
      /* 规则 22/28：stats-wake 置位的 wakePending 让本帧越过「请求集未变」短路与 activity_min_ms
       * 限频（切回可见立即补拉一帧）；下面的规则 16 冷却门仍生效。 */
      const forced = wakePending;
      if (!forced && key === lastWants && src === lastSourceStamp && st && st === lastStamp && !remoteActive && !pendingDue) return;
      const effWait = (remoteActive || pendingDue) ? remotePollMs() : wait;
      /* 规则 16 慢帧冷却：结算后须再等 ≥ 上帧实耗才放行 → 占空比 T/(T+T) ≤ 50%。对所有帧生效、
       * 不设「T > 有效间隔」门槛：真库实测冷帧 ~1.05s 低于 activity_min_ms(1.5s)，有门槛时冷却不介入，
       * 占空比仍达 ~70%（T 贴近间隔时近 100%），且在 T 跨过间隔处从 ~100% 骤降到 50%（不连续）。
       * T ≤ 有效间隔/2 时该门被上面的旧限频门覆盖（下一帧 ≥ 发起+间隔 ≥ 结算+T），行为逐字不变。 */
      const cool = lastDoneAt + lastQueryMs - now;
      if (cool > 0) { scheduleRetry(cool + 50); return; }   // 冷却期内 wakePending 保留：到点的补拍即唤醒帧
      if (!forced && now - lastSpawn < effWait) { scheduleRetry(effWait - (now - lastSpawn) + 50); return; }
      wakePending = false;
      lastWants = key;
      lastSourceStamp = src;
      lastRequest = request;
      lastHadRemote = remoteActive || pendingDue || request.scopes.length > 0;
      if (st) lastStamp = st;
      lastSpawn = now;
      runQuery(request);
    })
    .catch(() => { })
    .finally(() => { collectingWants = false; });
}

/* 监听 db 目录：WAL/主库一有写入就触发拉取；完全空闲时零进程零轮询。
 * 规则 28（specs/perf-lag-reduction.md）：事件触发的对账间隔按上一帧实耗动态退避——
 * lastQueryMs < 300 → 300ms，< 800 → 800ms，否则 1500ms（慢帧用户不再被每次写入立刻拖进下一帧）。
 * 实现是「突发首事件起一个档位时长内必对账、后到事件不顺延」的节流，不是尾随去抖：去抖间隔拉长后，
 * 流式期持续写入（事件间隔恒小于去抖）会把定时器无限重置、泵被饿死；节流保证任一写入之后 ≤ 一个
 * 档位时长必有 maybeSpawn（其内 activity_min_ms 限频与规则 16 冷却照旧），突发结束后的最后一笔
 * 同样不漏。 */
let debounceTimer = 0;
let dbWatcher = null;
function dbEventDelayMs() {
  const t = lastQueryMs;
  return t >= 800 ? 1500 : t >= 300 ? 800 : 300;
}
function fireDbEvent() {
  debounceTimer = 0;
  maybeSpawn();
  /* v348：远控页面用量与桌面用量采用相同的刷新触发条件——DB 写入（每次请求落库）即对账推送，
   * 不再由 mobile-relay 自己 1.5s 轮询；查询节流在其内部（MIN_PUSH_INTERVAL_MS）。 */
  try { if (mobileRelay) mobileRelay.pump(); } catch (e) { }
}
function onDbEvent(ev, f) {
  const base = path.basename(dbFile()) || "db.sqlite";
  if (f && !String(f).startsWith(base)) return;
  if (debounceTimer) return;   // 本突发已排程：不顺延（见上）
  debounceTimer = setTimeout(fireDbEvent, dbEventDelayMs());
  if (debounceTimer && typeof debounceTimer.unref === "function") debounceTimer.unref();
}
function watchDb() {
  if (dbWatcher) return;
  try {
    dbWatcher = fs.watch(dbDir(), onDbEvent);
    dbWatcher.on("error", () => {
      LOG("db watcher error, re-arm in 5s");
      try { dbWatcher.close(); } catch (e) { }
      dbWatcher = null;
      setTimeout(watchDb, 5000);
    });
    LOG("watching", dbDir());
  } catch (e) {
    LOG("fs.watch failed, retry in 5s:", e.message);
    setTimeout(watchDb, 5000);
  }
}

/* overlay / zusage.py 热更新检查（stat mtime，开销可忽略）；config.hot_reload=false 可关闭
 * （发布/稳定形态：改文件需重启 ZCode 才生效），开关改动随下次心跳生效。
 * zusage.py 变化时重启常驻进程（serve 进程驻内存的是旧代码）；顺带 stat config mtime。
 * 间隔启动时定死（仿下方 heartbeat 注册期读配置先例）：显式 true 是开发档 2s，缺省 5s
 * 收敛常驻 stat 开销（热更新最晚多等 3s 生效）；false 仍每次 tick 现读、即时禁用。 */
let overlayMtimeKnown = false;
let zusageMtime = 0;
let pricingMtime = 0;
const hotTickMs = readCfg().hot_reload === true ? 2000 : 5000;
function hotTickBody() {
  const cfg = readCfgCached();
  if (!residentAllowed()) stopResident();   // 常驻 Python 的启停守卫：不受规则 28 的隐藏暂停影响
  syncMainCadence(false);                    // 规则 28：窗口状态对账（窗口事件丢失时的恢复哨兵）
  /* 规则 28：全部窗口隐藏且 hot_reload !== true（开发档不受影响）时暂停 mtime 轮询与 .cjs 热换；
   * 显式 false 仍是每次 tick 现读、即时禁用。 */
  if (cfg.hot_reload === false || mainPaused(cfg)) return;
    hotReloadIfChanged();
    hotReloadMainModules();   // v258：主进程 .cjs 子模块同拍热换（八个：六基础模块 + sysmon-client.cjs + mobile-relay.cjs；mtime 轮询，与 renderer 资产同节奏）
  try {
    const m = fs.statSync(ZUSAGE).mtimeMs;
    if (overlayMtimeKnown && m !== zusageMtime && pyRes) {
      LOG("zusage.py changed, restarting resident python");
      killResidentForUpgrade();
    }
    zusageMtime = m;
    // v202：token_pricing.py 被 zusage.py import（常驻进程驻内存旧代码），同款热重启
    try {
      const pm = fs.statSync(path.join(path.dirname(ZUSAGE), "token_pricing.py")).mtimeMs;
      if (overlayMtimeKnown && pricingMtime !== 0 && pm !== pricingMtime && pyRes) {
        LOG("token_pricing.py changed, restarting resident python");
        killResidentForUpgrade();
      }
      pricingMtime = pm;
    } catch (e2) {
      pricingMtime = 0;   // 文件未部署（旧运行目录）：随 zusage.py 重启自然加载
    }
    overlayMtimeKnown = true;
  } catch (e) { }
}
setInterval(hotTickBody, hotTickMs);
/* 兜底心跳：防文件事件丢失。规则 28：全部窗口隐藏且 hot_reload !== true 时暂停（恢复可见由
 * syncMainCadence 立即补一拍）；定时器拓扑不变，暂停只是该拍不查询。 */
setInterval(() => { if (!mainPaused(readCfgCached())) maybeSpawn(); }, Math.max(10000, readCfg().heartbeat_ms | 0 || 30000));
watchDb();
maybeSpawn();   // 启动先拉一次

let modelPuller = null;
let modelPullerModule = null;   // v521 issue #553：puller 模块级导出（enhanceContextCheck/enhanceContextFixedTokens），随实例重建
let pluginUpdater = null;
let enginePatcher = null;   // v179：声明前置——updater createUpdater 同步 notify→pushPluginState 会读它（TDZ）
let pluginRequestBusy = false;
let lastGoodPayload = null;   // 补推基帧：最近一次成功的统计快照（原始载荷，不含 quota），补推时再合并当时的额度视图
/* 补推基帧（specs/quota-independent-of-stats.md）：优先最近一次成功快照；统计链一帧都没成功过时用空壳。
 * 额度由主进程独立查询，不随统计查询失败一起消失——此前各补推入口都以 lastGoodPayload 非空为前提，统计持续失败时
 * 已查成功的额度永远到不了界面（chip 被摘除，⚙ 面板却显示「查询成功」）。空壳只含四个空统计字段：不带 error
 * （渲染端对带 error 的帧整帧丢弃）、不带 rev 字段（触发不了 need-full-snapshot）。四处额度补推入口与统计失败
 * 通告一律经此取基帧。 */
function quotaPushBase() {
  return lastGoodPayload || { recent: [], session: {}, last_turn: {}, today: {} };
}
/* 统计查询失败记录（specs/stats-query-failure-visibility.md §1）：{ message, at }，成功帧清空、不落盘。
 * 通告载荷并入 lastGoodPayload（数据部分是 quotaPushBase()：上一次成功快照或空壳），额度重推 / 补推 / 重注入暖推自然带上。 */
let statsError = null;
/* stopResident 的同步调用栈内为真：在途请求被有意作废（热更重启 / 升级 / 配置 / 退出），不算查询失败。 */
let statsStopIntentional = false;
function noteStatsError(payload) {
  if (shuttingDown || !hasWindows()) return;
  const message = String((payload && payload.error) || "no response").slice(0, 160);
  if (statsError && statsError.message === message) return;   // 同一条失败不重推（远端重试链约 3 秒一次）
  statsError = { message, at: Date.now() };
  /* 通告帧同时带上额度（specs/quota-independent-of-stats.md）：统计一帧未成功时，界面上的额度 chip 只靠额度补推帧
   * 维持，通告若不带 quota，渲染端会按「帧无 quota 即隐藏」把 chip 摘掉，直到下一次额度结算。开关口径与 handlePayload
   * 相同；额度视图取不到只记日志、通告照发（同 handlePayload 的额度隔离）。 */
  const extra = {};
  if (quotaClient && quotaDataEnabled()) {
    try { extra.quota = quotaClient.view(); } catch (e) { LOG("quota view failed; announcing stats error without quota:", e && e.message); }
  }
  const notice = Object.assign({}, quotaPushBase(), extra, { stats_error: statsError });
  lastGoodPayload = notice;
  LOG("stats query failed:", message);
  for (const wc of webContents.getAllWebContents()) pushOnce(wc, notice);
}
let quotaClient = null;
function pushPluginState(wc, state) {
  if (!isMainWindowState(wc) || wc.isDestroyed() || !isLocalHostPage(wc)) return;
  /* v505：宿主（ZCode）版本随插件状态下发——资源中心宿主补丁的验收表按它查（键只有宿主版本一种）。
     读不到给空串，渲染端按「未登记」处理：旧版渲染端缺此键时补丁一律 unverified、均衡不可选。 */
  let hostVersion = "";
  try { hostVersion = String(app.getVersion() || ""); } catch (e) { hostVersion = ""; }
  /* rateLine / quotaEnabled / restartNotice / enginePatch 随插件状态一起推送：⚙ 面板开关的真值都来自 config.json */
  const payload = { ...state, rateLine: readCfgCached().answer_rate_line !== false, quotaEnabled: quotaEnabled(),
    resetBadgeEnabled: resetBadgeEnabled(), insightsEntryEnabled: insightsEntryEnabled(), restartNotice: readCfgCached().restart_notice !== false,
    enhanceEnabled: enhanceEnabled(), enhanceProvider: enhanceProviderView(), enhanceContext: enhanceContextView(),   // v521 issue #553：上下文策略/能力视图随状态广播
    mobileRelayEnabled: mobileEnabled(), mobileRelaySupported: true,
    quotaSources: quotaClient ? quotaClient.sourcesConfig() : [], enginePatch: enginePatcher ? enginePatcher.status() : null, feedbackVersion: 1,
    /* 规则 26：诊断真值随插件状态下发——渲染端「每 5 秒同步 mount 诊断」只在显式 true 时执行；旧主进程缺键按 false。 */
    diag: readCfgCached().diag === true,
    hostVersion,
    relaunchSupported: true,
    /* 套餐额度消耗明细：能力标记 + 偏好真值随插件状态下发；缺标记 = 旧主进程没有 quota-detail-* 分支 */
    quotaDetail: (typeof quotaDetailPrefs === "function" ? Object.assign({ v: 1, supported: true }, quotaDetailPrefs()) : undefined) };   // v180 issue #158：能力标记与下方 relaunch 分支同文件（inject-main），缺标记=旧主进程必然没有该动作分支
  wc.executeJavaScript(`window.__zusagePluginUpdate && window.__zusagePluginUpdate(${JSON.stringify(payload)})`, true).catch(() => { });
}
/* 最近一次成功快照的原样补推（含额度合并；quota 开关语义与 handlePayload / injectOverlay 的暖推同款）。
 * 规则 27 的 need-full-snapshot 用它在清掉 rev 记录后立即补一帧全量；无快照返回 false。 */
function pushLastGoodFull(wc) {
  if (!lastGoodPayload) return false;
  const warm = (quotaClient && quotaEnabled())
    ? Object.assign({}, lastGoodPayload, { quota: quotaClient.view() }) : lastGoodPayload;
  pushOnce(wc, warm);
  return true;
}
/* ack 必须先于更新器初始化：createUpdater 会在创建瞬间快照 marker 状态并作为首帧
 * 推送——若 ack 后跑，已清除的「待重启」会在重启后的第一分钟被误报（实测 2026-11-01）。 */
acknowledgeRestart();
/* v258：初始化提炼为可重入函数——同名热替换循环（文件尾 hotReloadMainModules）复用
 * 同一套装配代码重建实例；require 失败时模块级变量保留旧实例，行为与首装失败一致。 */
function initPluginUpdater() {
  try {
    const prevState = pluginUpdater && typeof pluginUpdater.status === "function" ? pluginUpdater.status() : null;
    const { createUpdater } = require("./plugin-updater.cjs");
    pluginUpdater = createUpdater({ runtime: HERE, home: app.getPath("home"),
      resourcesPath: process.resourcesPath, executable: process.execPath,
      initialState: prevState,
      notify: (state) => webContents.getAllWebContents().forEach((wc) => pushPluginState(wc, state)),
      /* v258：安装同步落盘且 busy 释放后先把变更模块热换进内存并销账 marker，再让更新器
       * 发布终态——已热加载的模块不再要求重启，⚙ 红点零闪烁（G3）。 */
      onRuntimeSynced: async () => { await hotReloadMainModules(); },
    });
    return pluginUpdater;
  } catch (e) {
    pluginUpdater = null;
    delete loadedHashes["plugin-updater.cjs"];
    delete loadedHashes["plugin-release.cjs"];
    delete loadedHashes["plugin-storage.cjs"];
    LOG("plugin updater unavailable:", e.message);
    return null;
  }
}
initPluginUpdater();

/* ---------- v179 自动压缩阈值引擎补丁：默认关。开启后启动时按 ENGINE_TARGETS 的
 * SHA256 白名单给 <resources>/glm/zcode.cjs 打阈值改道补丁（fail-open/fail-closed
 * 语义详见 engine-patch.cjs 头注）。补丁冷生效（引擎子进程下次 spawn 起用，已运行
 * 会话保持旧阈值）；阈值数值走 autocompact.json 热生效（引擎每轮决策读该文件）。
 * 关闭开关=还原引擎字节。加载失败只少该功能，不拖垮主链。 */
function initEnginePatcher() {
  try {
    const { createEnginePatcher } = require("./engine-patch.cjs");
    enginePatcher = createEnginePatcher({
      runtime: HERE,
      resourcesPath: process.resourcesPath,
      appVersion: app.getVersion(),   // issue #191：引擎 sha 漂移时按桌面 build 判"引擎被单独热更"
      isEnabled: () => readCfgCached().auto_compact_patch !== false,   // v188：缺省开（验收反馈），显式 false 关闭
      log: (...a) => LOG("[engine-patch]", ...a),
    });
    enginePatcher.syncStartup();   // 幂等：已 applied 且引擎未变时只重读字节设状态，不重复写盘
    return enginePatcher;
  } catch (e) {
    enginePatcher = null;
    LOG("engine patcher unavailable:", e.message);
    return null;
  }
}
initEnginePatcher();
/* v331：mobile-relay（移动端远程控制中继，热换模块 #7）。stash 由 patch_install.py
 * 合并注入主 bundle；本模块只消费——加载失败只少推送，不拖垮主链。
 * 目标发现与发送前复验均读取宿主 mobileTaskView，并绑定唯一官方 live 桥；
 * config mobile_relay.enabled 仅显式 true 开启。 */
let mobileRelay = null;
let mobileTarget = null;
let mobileDiscovery = 0;
function mobileEnabled() {
  const cfg = readCfgCached().mobile_relay;
  return !!(cfg && typeof cfg === "object" && !Array.isArray(cfg) && cfg.enabled === true);
}
function mobileWindows() {
  return webContents.getAllWebContents().filter((wc) => trustedSender({ sender: wc }));
}
function mobileBridgeBinding() {
  const stash = Array.isArray(globalThis.__zusageRelayStash) ? globalThis.__zusageRelayStash : [];
  const bridges = stash.filter((e) => e && e.p && e.b && e.b.readyAnnounced === true &&
    !e.b.degraded && !e.b.closed && !e.b.destroyed && e.b.relayProtocol && e.b.relayProtocol.protocol === e.p);
  if (bridges.length !== 1) return null;
  const { b, p } = bridges[0];
  let identity;
  if (b.kind === "local" && (b.workspaceIdentity === undefined || b.workspaceIdentity === "")) identity = "";
  else if (b.kind === "remote" && typeof b.workspaceIdentity === "string" && REMOTE_IDENTITY_RE.test(b.workspaceIdentity)) identity = b.workspaceIdentity;
  else return null;
  if (typeof b.workspacePath !== "string") return null;
  const remoteSessionId = b.remoteSessionId;
  if (remoteSessionId !== undefined && (typeof remoteSessionId !== "string" || !remoteSessionId)) return null;
  return { workspacePath: b.workspacePath, workspaceIdentity: identity, remoteSessionId,
    bridge: p, bridgeState: b, relay: b.relayProtocol };
}
function resolveMobileTarget(target) {
  if (!target || typeof target.taskId !== "string" || typeof target.workspacePath !== "string") return null;
  const binding = mobileBridgeBinding();
  if (!binding || binding.workspacePath !== target.workspacePath) return null;
  if (target.workspaceIdentity !== binding.workspaceIdentity &&
      !(binding.workspaceIdentity === "" && target.workspaceIdentity === undefined)) return null;
  if (target.remoteSessionId !== binding.remoteSessionId) return null;
  return { taskId: target.taskId, ...binding };
}
function sameMobileTarget(a, b) {
  return !!a && !!b && a.taskId === b.taskId && a.workspacePath === b.workspacePath &&
    a.workspaceIdentity === b.workspaceIdentity && a.remoteSessionId === b.remoteSessionId &&
    a.bridge === b.bridge && a.bridgeState === b.bridgeState && a.relay === b.relay;
}
function resolveMobileStatus(raw) {
  let status;
  try { status = JSON.parse(raw || "null"); } catch (e) { return null; }
  return resolveMobileTarget(status && status.mobileConnected === true ? status.mobileTaskView : null);
}
function mobileTargetTrusted(wc, target) {
  if (shuttingDown || !mobileEnabled() || !wc || !trustedSender({ sender: wc })) return false;
  const windows = mobileWindows();
  if (windows.length !== 1 || windows[0] !== wc) return false;
  if (!target || typeof target.taskId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(target.taskId) ||
      typeof target.workspaceIdentity !== "string" || typeof target.workspacePath !== "string" ||
      target.workspaceIdentity.length > 2048 || target.workspacePath.length > 4096) return false;
  if (!sameMobileTarget(resolveMobileTarget(target), target)) return false;
  const tasks = windowTasks.get(wc.id);
  const scopes = tasks && tasks.get(target.taskId);
  /* 远控页面可打开未出现在桌面 tabs 的动态项目；身份由官方 live 桥确认，任务明确矛盾仍拒绝。
   * 普通桌面 pane 继续使用 maybeSpawn 中的 windowWorkspaces 白名单。 */
  return !scopes || scopes.has(target.workspaceIdentity);
}
function revokeMobileTarget() {
  mobileTarget = null;
  if (mobileRelay) { try { mobileRelay.push({ zm: 1, target: null }); } catch (e) { } }
}
function invalidateMobileTarget(id) {
  if (mobileTarget && mobileTarget.wc.id === id && !mobileTargetTrusted(mobileTarget.wc, mobileTarget.target)) {
    mobileDiscovery++;
    revokeMobileTarget();
  }
}
function initMobileRelay() {
  if (mobileRelay) { try { mobileRelay.dispose(); } catch (e) { } mobileRelay = null; }
  mobileTarget = null;
  mobileDiscovery++;
  try {
    const { createMobileRelay } = require("./mobile-relay.cjs");
    mobileRelay = createMobileRelay({
      getMinIntervalMs: () => readCfgCached().activity_min_ms | 0 || 1500,
      getRemotePollMs: remotePollMs,
      strictOptIn: true, // 旧 cold loader 缺此能力时，新 relay 必须关闭。
      isEnabled: mobileEnabled,
      getPythonCmd: () => readCfgCached().python_path,
    });
    return mobileRelay;
  } catch (e) {
    mobileRelay = null;
    LOG("mobile relay unavailable:", e.message);
    return null;
  }
}
initMobileRelay();
/* 目标发现独立于 DB 事件，重复目标的查询去重由 relay 负责。 */
const MOBILE_VERIFY_JS = `(async () => {
  try {
    if (!window.zcode || typeof window.zcode.getWebRemoteControlStatus !== "function") return null;
    return JSON.stringify(await window.zcode.getWebRemoteControlStatus());
  } catch (e) { return null; }
})()`;
const MOBILE_PUMP_MS = 1500;
setInterval(() => {
  try {
    if (shuttingDown || !mobileRelay) return;
    const seq = ++mobileDiscovery;
    if (!mobileEnabled()) { revokeMobileTarget(); return; }
    const windows = mobileWindows();
    if (windows.length !== 1 || !trustedSender({ sender: windows[0] })) { revokeMobileTarget(); return; }
    const wc = windows[0], relay = mobileRelay, binding = mobileBridgeBinding();
    if (!binding) { revokeMobileTarget(); return; }
    Promise.resolve().then(() => wc.executeJavaScript(MOBILE_VERIFY_JS, true))
      .then((v) => {
        if (seq !== mobileDiscovery || relay !== mobileRelay || shuttingDown || !mobileEnabled()) return;
        const target = resolveMobileStatus(v);
        if (!sameMobileTarget(binding, mobileBridgeBinding()) || !mobileTargetTrusted(wc, target)) { revokeMobileTarget(); return; }
        const old = mobileTarget;
        if (!old || old.wc !== wc || !sameMobileTarget(old.target, target)) mobileTarget = { wc, target };
        const current = mobileTarget;
        const validate = () => relay === mobileRelay && mobileTarget === current && mobileTargetTrusted(wc, current.target);
        const verifyTarget = async () => {
          try {
            if (!validate()) return false;
            const verified = resolveMobileStatus(await wc.executeJavaScript(MOBILE_VERIFY_JS, true));
            return sameMobileTarget(verified, current.target) && validate();
          } catch (e) { return false; }
        };
        try { relay.push({ zm: 1, target: current.target }, validate, verifyTarget); } catch (e) { }
      })
      .catch(() => { if (seq === mobileDiscovery && relay === mobileRelay) revokeMobileTarget(); });
  } catch (e) { }
}, MOBILE_PUMP_MS);


/* ---------- v229 宿主路径解析（额度 / 模型拉取共用，issue #205）：主进程 env 没有
 * ZCODE_*（宿主只注入 CLI 子进程），数据目录迁移（setting.json dataBaseDir）后
 * ~/.zcode/v2 下读不到 provider_config/credentials。与宿主 bootstrap 同源解析：
 * setting.json 恒在 <home>/.zcode/v2（不跟随迁移，desktopDataBaseDirBootstrap.ts），
 * dataBaseDir 只采纳绝对路径（宿主对相对值无稳定基准）且优先于 ZCODE_DATA_BASE_DIR
 * env（同宿主 setDataBaseDir > env）；builtin 模板回落打包副本
 * resources/config/provider/zcode-builtin.json（模板创建供应商 baseUrl 的唯一来源），
 * 宿主显式指定 ZCODE_BUILTIN_PROVIDER_CONFIG_FILE 时让位。运行期迁移与其它冷路径
 * 一样需完全重启生效。 */
function resolveHostQuotaPaths() {
  const env = process.env || {};
  const home = env.ZCODE_DESKTOP_HOME_DIR || app.getPath("home");
  let dataBaseDir = "";
  try {   // 缺文件静默（默认用户恒走此路）；损坏只丢该字段并留一条诊断，不拖垮额度链
    const file = path.join(home, ".zcode", "v2", "setting.json");
    if (fs.existsSync(file)) {
      const s = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
      const v = String((s && typeof s === "object" && s.dataBaseDir) || "").trim();
      if (v && (/^(?:[a-z]:[\\/]|\\\\)/i.test(v) || v.startsWith("/"))) dataBaseDir = v;
    }
  } catch (e) { LOG("[quota] setting.json unreadable:", e && e.message); }
  let bundled = "";
  try {
    if (!env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE) {
      const p = path.join(process.resourcesPath || "", "config", "provider", "zcode-builtin.json");
      if (fs.existsSync(p)) bundled = p;
    }
  } catch (e) { }
  const { resolveQuotaPaths } = require("./quota-client.cjs");
  return resolveQuotaPaths({ env, defaultHome: home,
    dataBaseDir: dataBaseDir || undefined, builtinCfgPath: bundled || undefined });
}

/* ---------- v96 额度客户端（BigModel/Z.ai 个人编码套餐）：解密宿主 OAuth 凭据 →
 * monitor 端点 → 归一化 → 快照 quota 字段。独立模块，加载失败只少额度不拖垮主链
 * （overlay 收不到 quota 字段即隐藏 chip）。凭据只在 quota-client 进程内存流转；
 * 诊断只记 status/HTTP code/错误摘要，token 与请求头绝不进日志。 */
/* ---------- v96 额度客户端（BigModel/Z.ai 个人编码套餐）：解密宿主 OAuth 凭据 →
 * monitor 端点 → 归一化 → 快照 quota 字段。独立模块，加载失败只少额度不拖垮主链
 * （overlay 收不到 quota 字段即隐藏 chip）。凭据只在 quota-client 进程内存流转；
 * 诊断只记 status/HTTP code/错误摘要，token 与请求头绝不进日志。
 * v258：装配提炼为 createQuotaClientInstance()（热替换循环复用）；凭据目录 watcher
 * 一次注册（initQuotaWatchers），回调现读模块级 quotaClient——热替换实例无需重建
 * watcher，重绑自动生效；disposeQuotaSubsystem 供退出与清理。 */
const QUOTA_SECRETS = path.join(HERE, "quota-secrets.json");
let quotaWatchers = [];   // 全部凭据目录 fs.watch 句柄
let quotaCredDebounce = 0;
let quotaInited = false;
let quotaWatchGeneration = 0;   // disposeQuotaSubsystem 递增：让在途的 5s 重试定时器不再复活 watcher
function createQuotaClientInstance() {
  try {
    const { createQuotaClient } = require("./quota-client.cjs");
    const quotaPaths = resolveHostQuotaPaths();
    quotaClient = createQuotaClient({
      ...quotaPaths,
      secretsPath: QUOTA_SECRETS,
      quotaEnabled,
      resetEnabled: resetBadgeEnabled,
      resetList: true,   // v135：bigmodel 族并行查网页控制台列表端点（近 7 天过期卡 + 上次重置）
      quotaDetailPrefs: (typeof quotaDetailPrefs === "function" ? quotaDetailPrefs : undefined), runtimeDir: HERE,   // 套餐额度消耗明细：偏好真值与快照文件目录（typeof 守卫：切片沙箱无该函数）
      saveSecrets: (mutate) => writeQuotaSecrets(mutate),   // issue #399 千问登录完成持久化（内部自带 credentialsChanged+tick+补推）

      log: (...a) => LOG("[quota]", ...a),
      onUpdate: () => {   // 刷新开始/结算及解冻时同步源状态与最近成功快照
        broadcastPluginState();
        if (!quotaClient) return;   // dispose 在途 settle 竞窗：旧实例回调到已置空引用
        const withQuota = Object.assign({}, quotaPushBase(), { quota: quotaClient.view() });
        for (const wc of webContents.getAllWebContents()) pushOnce(wc, withQuota);
      },
    });
    return quotaPaths;
  } catch (e) {
    quotaClient = null;   // 热换路径旧实例已 dispose：不留僵尸引用（冷启动本就是 null）
    delete loadedHashes["quota-client.cjs"];
    LOG("quota client unavailable:", e.message);
    return null;
  }
}
function initQuotaWatchers(quotaPaths) {
  /* 监听实际凭据与 builtin/personal 目录（原子替换文件也能收到），配置变更重判归属并解冻。 */
  const generation = quotaWatchGeneration;
  const retryWatch = (watchQuotaCredentials) => setTimeout(() => {
    if (generation === quotaWatchGeneration) watchQuotaCredentials();
  }, 5000);
  const quotaWatchDirs = new Map();
  for (const [file, dir] of [[quotaPaths.credsPath, quotaPaths.credsDir],
    [quotaPaths.customCfgPath, quotaPaths.customCfgDir], [quotaPaths.builtinCfgPath, quotaPaths.builtinCfgDir]]) {
    if (!file) continue;
    if (!quotaWatchDirs.has(dir)) quotaWatchDirs.set(dir, new Set());
    const filePath = /^(?:[a-z]:[\\/]|\\\\)/i.test(file) ? path.win32 : path.posix;
    quotaWatchDirs.get(dir).add(filePath.basename(file));
  }
  for (const [dir, names] of quotaWatchDirs) {
    const watchQuotaCredentials = () => {
      try {
        const watcher = fs.watch(dir, (ev, f) => {
          if (f && !names.has(String(f))) return;
          clearTimeout(quotaCredDebounce);
          quotaCredDebounce = setTimeout(() => {
            if (!quotaClient || !quotaDataEnabled()) return;
            quotaClient.credentialsChanged();
            syncQuotaProviders();   // 重读配置后重判 provider 绑定（内含 tick）
          }, 300);
        });
        watcher.on("error", () => {
          quotaWatchers = quotaWatchers.filter((w) => w !== watcher);
          try { watcher.close(); } catch (e) { }
          retryWatch(watchQuotaCredentials);
        });
        quotaWatchers.push(watcher);
      } catch (e) { retryWatch(watchQuotaCredentials); }
    };
    watchQuotaCredentials();
  }
  setInterval(() => {   // 兜底：not_configured 低频重探/退避到点补拉（活跃时 handlePayload 也会 tick）
    if (hasWindows() && quotaDataEnabled()) syncQuotaProviders();
  }, 60000);
}
function initQuotaSubsystem() {
  if (quotaInited) return;
  quotaInited = true;
  const quotaPaths = createQuotaClientInstance();
  if (quotaPaths) initQuotaWatchers(quotaPaths);
}
function disposeQuotaSubsystem() {
  quotaWatchGeneration += 1;   // 取消在途 watcher 重试定时器（退出瞬间触发不再重建）
  clearTimeout(quotaCredDebounce);
  for (const watcher of quotaWatchers) { try { watcher.close(); } catch (e) { } }
  quotaWatchers = [];
  if (quotaClient) quotaClient.dispose();
}
initQuotaSubsystem();

/* ---------- v129 模型拉取：自定义供应商 /models 一键拉取并写回 provider_config.json。
 * 独立模块独立 try：拉取失败只少该功能，不拖垮额度链与主泵。
 * v258：装配提炼为 initModelPuller()——decryptValue 来自 quota-client（本文件注入，
 * model-puller 不自带），热替换 quota-client 后必须重建本实例以换用新解密函数。 */
function initModelPuller() {
  if (modelPuller && typeof modelPuller.dispose === "function") modelPuller.dispose();
  try {
    const pullerModule = require("./model-puller.cjs");
    const { createModelPuller } = pullerModule;
    const { decryptValue, deriveCipherKey } = require("./quota-client.cjs");
    const pullPaths = resolveHostQuotaPaths();
    modelPullerModule = pullerModule;   // v521：模块级上下文助手随实例登记（热换后同步更换）
    modelPuller = createModelPuller({
      customCfgPath: pullPaths.customCfgPath,
      builtinCfgPath: pullPaths.builtinCfgPath,   // 模板供应商（如 opencode-go-chat）的 baseUrl/protocol 在打包 templateRules
      credentialsPath: pullPaths.credsPath,   // v229：迁移后 ~/.zcode/v2/credentials.json 是宿主不读的死目录（issue #205）
      decryptValue: (enc) => decryptValue(enc, deriveCipherKey(process.env)),   // 套餐源：内存解密，同额度链纪律
      cachePath: path.join(__dirname, "model-efforts-cache.json"),   // #236：档位索引落运行目录（pricing-cache.json 同款先例），跨重启复用
      log: (...a) => LOG("[model-pull]", ...a),
    });
    return modelPuller;
  } catch (e) {
    modelPuller = null;
    modelPullerModule = null;
    LOG("model puller unavailable:", e.message);
    return null;
  }
}
initModelPuller();

/* ---------- v339 pending 更新包清理自愈（macOS，issue #298）：旧 v228 预注入（Squirrel
 * 取包前改写 pending zip 内 app.asar）废除——宿主 electron-updater 6.8.10 +
 * autoInstallOnAppQuit=false 下，Squirrel 经 MacUpdater 本地代理按「下载完成时固化的
 * 官方 Content-Length」拉流，改写后的 zip 总大小必然偏离该长度（实测 3.18.0 官方
 * 305,360,451 B → 重写后 317,024,560 B），拉包被截断即 Squirrel 解析失败，宿主静默
 * relaunch 回旧版；restage 缓存命中同一坏包，连续重试全部复现。现反转为清理：
 * 旧版改写留有运行目录 pending-zip-patch.json 账本，这里只在「账本有记录且 zip 仍在
 * pending」时触发 pending_zip_patch.py 按 sha256 对账删除（宿主自动重下官方字节），
 * 无记录的 zip（含官方包）绝不触碰。清理是纠错自愈，恒开；没有候选时零 spawn。
 * Windows 走 NSIS 安装器，本就无 pending zip 链。 */
let pendingZipWatcher = null;
let pendingZipTimer = null;
let pendingZipDebounce = 0;
let pendingZipBusy = false;
let pendingZipFails = 0;
let pendingZipLastFailAt = 0;
function updaterCacheDirName() {
  try {
    const yml = fs.readFileSync(path.join(process.resourcesPath, "app-update.yml"), "utf8");
    const m = yml.match(/^updaterCacheDirName:\s*(.+?)\s*$/m);
    if (m) return m[1].replace(/^["']|["']$/g, "");
  } catch (e) { }
  return "@zcodedesktop-updater";   // 官方 app-update.yml 实测值；读不到时兜底
}
function pendingZipDir() {
  return path.join(app.getPath("home"), "Library", "Caches", updaterCacheDirName(), "pending");
}
function pendingZipCandidate() {
  let state = null;
  try {
    state = JSON.parse(fs.readFileSync(path.join(HERE, "pending-zip-patch.json"), "utf8"));
  } catch (e) { return null; }
  const files = state && typeof state === "object" ? state.files : null;
  if (!files || typeof files !== "object") return null;
  let names = [];
  try { names = fs.readdirSync(pendingZipDir()); } catch (e) { return null; }
  for (const name of Object.keys(files)) {
    // 账本是本插件写的，仍按防御处理：带路径分隔符/相对段的记录名绝不解析出 pending 目录
    if (typeof name !== "string" || !name.endsWith(".zip")) continue;
    if (name.includes("/") || name.includes("\\") || name.includes("..")) continue;
    if (!names.includes(name)) continue;
    const rec = files[name];
    if (!rec || typeof rec !== "object" || rec.runtime !== HERE) continue;   // 他运行目录名下的记录归他清
    return path.join(pendingZipDir(), name);
  }
  return null;
}
function cleanupPendingZip() {
  if (pendingZipBusy || shuttingDown) return;
  if (process.platform !== "darwin") return;
  if (pendingZipFails >= 3 && Date.now() - pendingZipLastFailAt < 600000) return;   // 失败退避 10 分钟
  const zip = pendingZipCandidate();
  if (!zip) return;
  pendingZipBusy = true;
  const py = spawn(readCfgCached().python_path,
    [path.join(HERE, "pending_zip_patch.py"), "--zip", zip, "--runtime", HERE],
    { windowsHide: true, timeout: 900000 });   // 看门狗：300MB zip 慢盘 sha256 余量取 15 分钟，卡死不再占住 in-flight
  let out = "";
  py.stdout.on("data", (d) => { out += d; if (out.length > 4000) out = out.slice(-4000); });
  py.stderr.on("data", (d) => { out += d; if (out.length > 4000) out = out.slice(-4000); });
  py.on("error", (e) => {
    pendingZipBusy = false; pendingZipFails++; pendingZipLastFailAt = Date.now();
    LOG("pending zip cleanup spawn failed:", e.message);
  });
  py.on("close", (code) => {
    pendingZipBusy = false;
    if (code === 0) { pendingZipFails = 0; LOG("pending update zip cleanup:", path.basename(zip)); return; }
    pendingZipFails++; pendingZipLastFailAt = Date.now();
    LOG("pending zip cleanup failed (exit " + code + "):", out.trim().slice(-400));
  });
}
{
  if (process.platform === "darwin") {
    pendingZipTimer = setInterval(cleanupPendingZip, 60000);   // 兜底轮询：fs.watch 事件不保证送达
    try {
      pendingZipWatcher = fs.watch(pendingZipDir(), () => {
        clearTimeout(pendingZipDebounce);
        pendingZipDebounce = setTimeout(cleanupPendingZip, 3000);   // 宿主清缓存/重下落盘的去抖
      });
      pendingZipWatcher.on("error", () => {
        try { pendingZipWatcher.close(); } catch (e) { }
        pendingZipWatcher = null;   // 缓存目录被清后由 60s 兜底轮询接管
      });
    } catch (e) { /* 目录尚不存在：等 60s 兜底轮询 */ }
  }
}

/* ---------- v356 系统状态采样（issue #338 / specs/statusbar-system-status.md）：主进程单例
 * 采样器（sysmon-client.cjs 热模块），订阅制轮询——渲染端经 pluginRequest sysmon-sub 声明兴趣
 * {want, cfg, projectPath}，want>0 才轮询；帧经 pushOnce 同款信任门推 window.__zusageSysmon。
 * 只推订阅窗口：未订阅窗口不收帧，收帧的信任边界与 pushOnce/isLocalHostPage 同口径。 */
function pushSysmonTo(wc, frame) {
  if (!isMainWindowState(wc) || wc.isDestroyed() || !isLocalHostPage(wc) || !frame || typeof frame !== "object") return;
  /* U+2028/2029 转义同 pushOnce：卷名/挂载点可能含任意文本 */
  const js = `window.__zusageSysmon && window.__zusageSysmon(${JSON.stringify(frame).replace(/[\u2028\u2029]/g, (c) => c === "\u2028" ? "\\u2028" : "\\u2029")})`;
  wc.executeJavaScript(js, true).catch(() => { });
}
function sysmonWantAny() {
  for (const v of sysmonSubs.values()) { if (v) return true; }
  return false;
}
function sysmonSyncSubscribed() {
  const client = sysmonClient || createSysmonClientInstance();
  if (client) {
    const want = sysmonWantAny();
    if (!want) client.setSubscribed(false);
    const configs = Array.from(sysmonConfigs.values());
    if (configs.length) {
      const merged = Object.assign({}, configs[configs.length - 1]);
      merged.metrics = { cpu: false, mem: false, disk: false };
      for (const cfg of configs) {
        for (const key of ["cpu", "mem", "disk"]) if (!cfg.metrics || (cfg.metrics[key] !== false && cfg.metrics[key] !== 0)) merged.metrics[key] = true;
      }
      for (const key of ["intervalMs", "diskIntervalMs"]) {
        const values = configs.map((cfg) => Number(cfg[key])).filter((value) => Number.isFinite(value) && value > 0);
        if (values.length) merged[key] = Math.min(...values);
      }
      /* 资源中心 V2：多窗 rc 并集必须覆盖 Object.assign({}, last) 带进来的「最后加入窗口」残留——
       * 无人协商时显式置 null，避免旧窗口残留需求被当成全局需求。unionRc 取自热模块
       * （sysmon-client.cjs 可能缺席或为旧版：无导出则保持原合并结果不改，行为与 V1 一致）。 */
      try {
        const mod = require("./sysmon-client.cjs");
        if (mod && typeof mod.unionRc === "function") merged.rc = mod.unionRc(configs.map((cfg) => cfg && cfg.rc));
      } catch (e) { /* 热模块缺席：保留原合并结果 */ }
      /* 兼容窗成本（review 2026-11-28）：旧版采样器无 setProjectPaths，applyConfig 每次都
       * 全量重采——热换完成前每次 sync 会重复起采，速率受渲染端签名守卫约束，属可容忍
       * 过渡面；新模块按归一化未变不重采。 */
      client.applyConfig(merged, undefined);
    }
    if (typeof client.setProjectPaths === "function") {
      sysmonAdmittedPaths = Array.from(new Set(Array.from(sysmonPaths.values()).flat())).sort().slice(0, 32);
      client.setProjectPaths(sysmonAdmittedPaths);
    }
    if (want) client.setSubscribed(true);
  }
}
function createSysmonClientInstance() {
  try {
    const { createSysmonClient } = require("./sysmon-client.cjs");
    sysmonClient = createSysmonClient({
      log: (...a) => LOG("[sysmon]", ...a),
      /* 宿主用量库：与统计链 dbFile() 同一个解析（config.json 的 hosts.zcode.db_path 覆盖优先，否则四层宿主会话库
       * 镜像 resolveHostDbDir——inject-db-dir 与 token_rate 覆盖用例锁定），采样器不另抄一份。只走镜像会绕过用户配置的
       * db_path：那一行 stat 的是默认库，报出的大小是错的（2026-11-30 最终审查） */
      hostDbFile: () => dbFile(),
      onFrame: (frame) => {
        if (!sysmonClient) return;   // dispose 在途竞窗：旧实例回调不再外发
        let v2Stripped;   // 帧只 build 一次：首个 proto!==2 窗口才构造剥 v2 的浅拷贝（V1 信封不变）
        for (const wc of webContents.getAllWebContents()) {
          if (sysmonSubs.get(wc.id) !== true) continue;
          const proto = (typeof sysmonRcProto === "object" && sysmonRcProto) ? sysmonRcProto.get(wc.id) : undefined;
          let out = frame;
          if (proto !== 2) {
            if (v2Stripped === undefined) {
              v2Stripped = frame && typeof frame === "object" && Object.prototype.hasOwnProperty.call(frame, "v2")
                ? Object.assign({}, frame) : frame;
              if (v2Stripped !== frame) delete v2Stripped.v2;
            }
            out = v2Stripped;
          }
          const paths = sysmonPaths.get(wc.id) || [];
          const scopedFrame = out && out.disk && Array.isArray(out.disk.projects)
            ? Object.assign({}, out, { disk: Object.assign({}, out.disk, { projects: out.disk.projects.filter((project) => project && paths.includes(project.path)).concat(paths.filter((project) => !sysmonAdmittedPaths.includes(project)).map((project) => ({ path: project, mount: null }))) }) })
            : out;
          pushSysmonTo(wc, scopedFrame);
        }
      },
    });
    if (sysmonSubMeta) {   // v358 热换重建/缺席后补建：回放最近一次 want 请求的 cfg 与项目卷（未订阅态只写字段，不触发采样）
      try { sysmonClient.applyConfig(sysmonSubMeta.cfg, sysmonSubMeta.hasProjectPath ? sysmonSubMeta.projectPath : undefined); } catch (e) { LOG("sysmon meta replay failed:", (e && e.message) || e); }
    }
    /* 规则 29：实例（重）建时对齐当前窗口状态——全部隐藏期间热换/补建的采样器直接进隐藏档 */
    if (sysmonClient && typeof sysmonClient.setHidden === "function" && typeof mainPausedNow !== "undefined" && mainPausedNow) sysmonClient.setHidden(true);
    return sysmonClient;
  } catch (e) {
    sysmonClient = null;   // 热换路径旧实例已 dispose：不留僵尸引用（冷启动本就是 null）
    delete loadedHashes["sysmon-client.cjs"];
    LOG("sysmon client unavailable:", e.message);
    return null;
  }
}
function handleSysmonRequest(req, wc) {
  const want = req.want === true;
  if (!want) {   // 退订先于字段校验：取消订阅不该被无关的路径字段否决（review 2026-11-28）
    sysmonConfigs.delete(wc.id);
    sysmonPaths.delete(wc.id);
    if (typeof sysmonRcProto === "object" && sysmonRcProto) sysmonRcProto.delete(wc.id);   // 资源中心 V2：协商记录随退订清理
    sysmonSubs.set(wc.id, false);
    sysmonSyncSubscribed();
    deliverPluginRequest(wc, req.requestId, { ok: true });
    return;
  }
  const validPath = (value) => typeof value === "string" && value.length <= 4096 && value.length > 0 && !/[\x00-\x1f\x7f]/.test(value) && path.isAbsolute(value);
  if (typeof req.projectPath === "string" && req.projectPath !== "" && !validPath(req.projectPath)) {
    deliverPluginRequest(wc, req.requestId, { ok: false, error: "invalid project path" });
    return;
  }
  if (req.projectPaths !== undefined && (!Array.isArray(req.projectPaths) || req.projectPaths.length > 32 || req.projectPaths.some((value) => !validPath(value)))) {
    deliverPluginRequest(wc, req.requestId, { ok: false, error: "invalid project paths" });
    return;
  }
  {
    sysmonConfigs.set(wc.id, req.cfg && typeof req.cfg === "object" && !Array.isArray(req.cfg) ? req.cfg : {});
    if (typeof sysmonRcProto === "object" && sysmonRcProto) {
      const rc = sysmonConfigs.get(wc.id) && sysmonConfigs.get(wc.id).rc;
      sysmonRcProto.set(wc.id, rc && typeof rc === "object" && rc.proto === 2 ? 2 : 1);   // 按窗协商：只把完整帧（含 v2）发给声明 proto:2 的窗口
    }
    if (Array.isArray(req.projectPaths)) sysmonPaths.set(wc.id, Array.from(new Set(req.projectPaths)));
    else if (typeof req.projectPath === "string") sysmonPaths.set(wc.id, req.projectPath ? [req.projectPath] : []);
    /* v358 先留档再建实例：sysmon-client.cjs 是热模块，运行目录尚未部署（或热换前）时
     * require 失败——此时仍把 want 记进 sysmonSubs 并返回 ok:false。否则热换路径
     * 「按现存订阅重放」永远等不到订阅者，渲染端签名守卫又不重发，格停在 loading
     * 直到用户开关一次或重开窗口（Windows 实测：部署采样器后格不自愈的根因）。 */
    sysmonSubMeta = {
      cfg: req.cfg && typeof req.cfg === "object" && !Array.isArray(req.cfg) ? req.cfg : null,
      hasProjectPath: typeof req.projectPath === "string",
      projectPath: typeof req.projectPath === "string" ? req.projectPath : "",
    };
    const client = sysmonClient || createSysmonClientInstance();
    if (!client) {
      sysmonSubs.set(wc.id, true);   // 记账先于可用性：热模块补上后 sysmonWantAny() 即为真，自动采样补帧
      deliverPluginRequest(wc, req.requestId, { ok: false, error: "sysmon unavailable; fully restart ZCode to load it" });
      return;
    }
    if (typeof client.setProjectPaths !== "function") client.applyConfig(null, sysmonSubMeta.hasProjectPath ? sysmonSubMeta.projectPath : undefined);
  }
  sysmonSubs.set(wc.id, true);
  sysmonSyncSubscribed();
  deliverPluginRequest(wc, req.requestId, { ok: true });
}

/* ---------- 资源中心诊断日志 / 报告 / 外部 lagfix 只读检测（冷文件接线；specs/resource-performance-center.md §11、
 * phase0/10-compat-security-ledger.md §4 日志安全六条纪律与 §7 授权边界）。
 * 只经 pollPluginRequests 可信入口（isMainWindowState + 宿主本地 file: 页 + resourcesPath 内）进入，
 * 入参逐字段校验，非法即 ok:false 且不落任何副作用；目录与文件名全部固定，绝不接受页面提供的路径。
 * 持久诊断日志默认关；开启后只写 HERE/resmon-log/ 白名单文件名，预算/保留清理绝不碰宿主 DB、
 * 项目文件或其它插件文件。本段是冷代码：需完全重启生效。 */
const RESMON_LOG_BUDGETS = [20, 50, 100, 200];
const RESMON_LOG_ROTATE_BYTES = 5 * 1024 * 1024;   // 每文件 5MB 轮转
const RESMON_LOG_MAX_LINES = 50, RESMON_LOG_MAX_LINE_CHARS = 512;
const RESMON_LOG_MIN_AGE_MS = 10 * 60 * 1000;      // mtime 距今 < 10 分钟不删
const RESMON_LOG_SWEEP_MS = 60 * 1000;             // 每 60s 至多一次预算/保留清理
const RESMON_LINE_DIRTY = /[\x00-\x1f\x7f]|http:\/\/|https:\/\/|token|Bearer |api_key|secret/i;   // 整行丢弃兜底：控制字符/URL/凭据痕迹
/* 绝对路径起点（类 Unix / ~/ / 盘符 / UNC）：匹配到的起点连同其后的含空格段整体替换成占位符。
 * 含空格路径：起点之后的「空格 + 段名」只要该段或紧随的下一段带分隔符就继续并入
 * （"/Users/a b/App Support/ZCode/logs/x.log" 整体替换；紧随分隔符结尾的单个末段也并入），
 * 后面没有分隔符的散文词保留（宁可多删，方向是脱敏）。
 * 末尾分支是任意绝对路径（2026-11-30 审查：只认 /Users、/home、/private 时 /tmp、/Volumes、/opt、/var 下的路径原样落盘）：
 * 斜杠须在起始边界（行首 / 空白 / 引号 / = ( [ : |，以及常见全角标点（）：【】「」『』、；，。）且后面至少一个路径字符
 * ——散文里的 and/or、I/O、读/写、12/5、
 * 「A / B」的斜杠前面是文字或后面是空白，不匹配；边界字符保留，只替换路径本体；路径本体遇到全角标点即止
 * （「存储（/Volumes/x/db.sqlite）完成」只替换到右括号前，2026-11-30 最终审查）。前四个分支不变（仍认词中位置）；
 * ~\/ 扩为 ~[\\/]（Windows 波浪线反斜杠形态 2026-11-30 审查实测漏过）；盘符分支加 \b 左边界
 * （file:///C:/ 的尾字母 e 曾被当盘符吞成 fil<path>——多删方向无害但损坏兜底日志文本）。 */
const RESMON_PATH_RE = /(\/(?:Users|home|private)\/[^\s"']*|~[\\/][^\s"']*|\b[A-Za-z]:[\\/][^\s"']*|\\\\[^\s\\]+\\[^\s"']*|(^|[\s"'=(\[:|（）：【】「」『』、；，。])\/[^\s"'<>|*?\[\]{}(),;:（）：【】「」『』、；，。]+)/g;
function resmonScrubPaths(line) {
  let out = "", last = 0, m;
  RESMON_PATH_RE.lastIndex = 0;
  while ((m = RESMON_PATH_RE.exec(line)) !== null) {
    const lead = m[2] || "";   // 任意绝对路径分支把起始边界字符吃进了匹配：边界保留
    let end = m.index + m[0].length;
    const sep = m[0].indexOf("\\") >= 0 && m[0].indexOf("/") < 0 ? /\\/ : /\//;
    let prevEndsWithSep = sep.test(m[0].slice(-1));
    for (;;) {
      const rest = line.slice(end);
      const t = /^ ([^\s"']+)/.exec(rest);
      if (!t) break;
      const tokHas = sep.test(t[1]);
      const next = /^ [^\s"']+ ([^\s"']+)/.exec(rest);
      const nextHas = !!(next && sep.test(next[1]));
      if (!(tokHas || nextHas || (prevEndsWithSep && !tokHas && !nextHas))) break;
      end += t[0].length;
      prevEndsWithSep = sep.test(t[1].slice(-1));
    }
    out += line.slice(last, m.index + lead.length) + RESMON_PATH_PLACEHOLDER;
    last = end;
    RESMON_PATH_RE.lastIndex = end;
  }
  return out + line.slice(last);
}
const RESMON_PATH_PLACEHOLDER = "<path>";
const RESMON_PROBE_SAMPLES = 12;
const RESMON_PROBE_MIN_INTERVAL_MS = 1000;         // 同一来源窗最小探测间隔（超频明确拒绝，不再起进程）
const RESMON_REPORT_MAX_BYTES = 2 * 1024 * 1024;   // 单份报告上限：超限拒写
const RESMON_REPORT_KEEP = 20;                     // resmon-reports/ 最多保留最近 N 份
const RESMON_REPORT_NAME = /^resource-report-\d{8}-\d{6}(-\d+)?\.txt$/;   // 报告清理白名单：只碰本插件命名规则内的文件
const RESMON_REPORT_TMP = /^\.tmp-\d+-\d+-resource-report-\d{8}-\d{6}(-\d+)?\.txt$/;   // 保存中断（临时文件写完、替换前退出）留下的半成品
const RESMON_REPORT_TMP_MIN_AGE_MS = 10 * 60 * 1000;      // 10 分钟内的不碰：可能是另一个实例正在写
let resmonLogState = { enabled: false, budgetMB: 50, retentionDays: 14, day: "", seq: 0, activePath: "", lastSweepAt: 0, dropped: 0, warned: {} };
function resmonWarnOnce(key, e) {
  if (resmonLogState.warned[key]) return;
  resmonLogState.warned[key] = true;
  LOG("[resmon]", key, (e && e.message) || e);
}
function resmonLstat(p) { try { return fs.lstatSync(p); } catch (e) { return null; } }
function resmonHomeDir() { try { return app.getPath("home"); } catch (e) { return ""; } }
function resmonLogDir() { return path.join(HERE, "resmon-log"); }
function resmonDayString(ms) {
  const d = new Date(ms), p = (n) => (n < 10 ? "0" + n : "" + n);
  return "" + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate());
}
function resmonTsString(ms) {
  const d = new Date(ms), p = (n) => (n < 10 ? "0" + n : "" + n);
  return "" + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}
/* 白名单文件名：resmon-YYYYMMDD.jsonl[.N]，日期必须真实（年 2020–2100、合法月日含闰年）→ { dayMs }；否则 null */
function resmonLogNameParse(name) {
  const m = /^resmon-(\d{8})\.jsonl(\.\d+)?$/.exec(name);
  if (!m) return null;
  const y = Number(m[1].slice(0, 4)), mo = Number(m[1].slice(4, 6)), da = Number(m[1].slice(6, 8));
  if (y < 2020 || y > 2100 || mo < 1 || mo > 12 || da < 1) return null;
  const dayMs = Date.UTC(y, mo - 1, da);
  const d = new Date(dayMs);
  if (d.getUTCMonth() !== mo - 1 || d.getUTCDate() !== da) return null;
  return { dayMs };
}
/* 脱敏兜底（ledger §5）：日志行绝不出现 URL/用户路径/凭据痕迹——渲染端已脱敏，这里兜底：
 * 控制字符/URL/凭据痕迹整行丢弃，绝对路径（类 Unix/盘符/UNC/~/）替换为占位符 */
function resmonLogTarget(dir, day, pendingBytes) {
  const s = resmonLogState;
  let seq = s.day === day ? s.seq : 0;
  for (let i = 0; i < 100; i++) {
    const name = "resmon-" + day + ".jsonl" + (seq > 0 ? "." + seq : "");
    const fp = path.join(dir, name);
    const st = resmonLstat(fp);
    if (st && !(st.isFile() && !st.isSymbolicLink() && typeof st.size === "number")) { seq++; continue; }   // 目标位被符号链接/目录占据：跳过该序号，绝不跟随
    const size = st ? st.size : 0;
    if (!st || size + pendingBytes <= RESMON_LOG_ROTATE_BYTES) { s.day = day; s.seq = seq; s.activePath = fp; return fp; }
    seq++;
  }
  return null;
}
function resmonLogAppend(lines) {
  const s = resmonLogState;
  if (!s.enabled) return null;
  const dir = resmonLogDir();
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { resmonWarnOnce("log-dir", e); return null; }
  const clean = [];
  let dropped = 0;
  for (const line of lines) {
    if (RESMON_LINE_DIRTY.test(line)) { dropped++; continue; }
    clean.push(resmonScrubPaths(line));   // 绝对路径替换占位符（渲染端已脱敏，此处兜底）
  }
  let written = 0;
  if (clean.length) {
    const batch = clean.join("\n") + "\n";
    const fp = resmonLogTarget(dir, resmonDayString(Date.now()), Buffer.byteLength(batch, "utf8"));
    if (!fp) { resmonWarnOnce("log-rotate", new Error("rotation exhausted")); s.dropped += clean.length; return { written: 0, dropped: dropped + clean.length }; }
    try { fs.appendFileSync(fp, batch, "utf8"); written = clean.length; }
    catch (e) { resmonWarnOnce("log-write", e); return null; }
  }
  s.dropped += dropped;
  return { written, dropped };
}
/* 预算/保留清理（每 60s ≤1 次）：只删 resmon-log/ 下白名单直接子项；根 lstat 为符号链接/非目录
 * 整体跳过；mtime 升序；活动文件与 10 分钟内写入不删；删前二次 lstat 复核身份与大小；
 * 失败跳过、每文件每进程告警一次；宁可超额。绝不递归、不调用外部 rm。 */
function resmonLogSweep(now) {
  const s = resmonLogState;
  if (!s.enabled || !(now - s.lastSweepAt >= RESMON_LOG_SWEEP_MS)) return;
  s.lastSweepAt = now;
  try {
    const dir = resmonLogDir();
    const root = resmonLstat(dir);
    if (!root || !root.isDirectory() || root.isSymbolicLink()) { resmonWarnOnce("log-root", new Error("log dir missing or not a plain directory; sweep skipped")); return; }
    const keepMs = now - RESMON_LOG_MIN_AGE_MS;
    const retentionMs = s.retentionDays * 86400000;
    const items = [];
    for (const name of fs.readdirSync(dir)) {
      if (name === "." || name === ".." || name.indexOf("/") >= 0 || name.indexOf("\\") >= 0) continue;
      const parsed = resmonLogNameParse(name);
      if (!parsed) continue;   // 白名单外一律不碰（宿主 DB、其它插件日志、锁文件等）
      const fp = path.join(dir, name);
      const st = resmonLstat(fp);
      if (!st || !st.isFile() || st.isSymbolicLink() || typeof st.size !== "number") continue;
      items.push({ name, path: fp, size: st.size, mtimeMs: st.mtimeMs, ageMs: Math.max(0, now - parsed.dayMs) });
    }
    let total = 0;
    for (const it of items) if (it.path !== s.activePath) total += it.size;   // 预算口径只统计白名单内非活动文件
    const candidates = items.slice().sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const it of candidates) {
      if (total <= s.budgetMB * 1024 * 1024 && it.ageMs <= retentionMs) break;
      if (it.path === s.activePath) continue;      // 活动日志永不删
      if (it.mtimeMs > keepMs) continue;           // 10 分钟内写入不删
      const re = resmonLstat(it.path);             // 删前二次 lstat 复核身份与大小（TOCTOU）
      if (!re || !re.isFile() || re.isSymbolicLink() || re.size !== it.size) continue;
      try { fs.unlinkSync(it.path); total -= it.size; }
      catch (e) { resmonWarnOnce("del:" + it.name, e); }   // 失败跳过、宁可超额
    }
  } catch (e) { resmonWarnOnce("log-sweep", e); }
}
function resmonLogStatus() {
  const s = resmonLogState;
  let bytes = 0, files = 0;
  try {
    const dir = resmonLogDir();
    for (const name of fs.readdirSync(dir)) {
      if (!resmonLogNameParse(name)) continue;
      const st = resmonLstat(path.join(dir, name));
      if (st && st.isFile() && !st.isSymbolicLink() && typeof st.size === "number") { bytes += st.size; files++; }
    }
  } catch (e) { /* 目录未建：0 字节 0 文件 */ }
  return { enabled: s.enabled, bytes, files, dropped: s.dropped, budgetMB: s.budgetMB, retentionDays: s.retentionDays };
}
/* 报告目录保留策略：只清 resource-report-YYYYMMDD-HHMMSS[-N].txt 白名单直接子项，保留最近 N 份；
 * 命名规则外的文件（宿主/其它插件文件、临时文件）、符号链接与目录一律不碰；失败静默跳过。
 * 根目录与日志清理同款守卫：不是普通目录或本身是符号链接 → 整体跳过，不跟随链接去删别处的文件。 */
function resmonReportRootOk(dir) {
  const root = resmonLstat(dir);
  return !!(root && root.isDirectory() && !root.isSymbolicLink());
}
function resmonReportSweep(dir) {
  try {
    if (!resmonReportRootOk(dir)) return;
    const items = [];
    for (const name of fs.readdirSync(dir)) {
      if (name === "." || name === ".." || name.indexOf("/") >= 0 || name.indexOf("\\") >= 0) continue;
      const stale = RESMON_REPORT_TMP.test(name);
      if (!stale && !RESMON_REPORT_NAME.test(name)) continue;
      const st = resmonLstat(path.join(dir, name));
      if (!st || !st.isFile() || st.isSymbolicLink()) continue;
      if (stale) {   // 中断留下的临时文件：过龄才删（正在写的临时文件 mtime 就是现在）
        if (typeof st.mtimeMs === "number" && Date.now() - st.mtimeMs > RESMON_REPORT_TMP_MIN_AGE_MS) { try { fs.unlinkSync(path.join(dir, name)); } catch (e) { } }
        continue;
      }
      if (typeof st.size !== "number") continue;
      items.push({ path: path.join(dir, name), mtimeMs: st.mtimeMs });
    }
    items.sort((a, b) => b.mtimeMs - a.mtimeMs);   // 新→旧
    for (let i = RESMON_REPORT_KEEP; i < items.length; i++) { try { fs.unlinkSync(items[i].path); } catch (e) { } }
  } catch (e) { /* 目录读不到：跳过清理，不影响本次保存 */ }
}
function resmonReportSave(text) {
  const dir = path.join(HERE, "resmon-reports");
  /* 与日志链同强度的兜底脱敏（2026-11-30 审查）：渲染端 zuRcScrub 是单层且弱于主进程版（缺 UNC/正斜杠
   * 盘符/含空格续并），落盘前统一再过一遍主进程 resmonScrubPaths；已脱敏文本幂等无害。 */
  const clean = resmonScrubPaths(String(text));
  if (Buffer.byteLength(clean, "utf8") > RESMON_REPORT_MAX_BYTES) throw new Error("report too large");   // 门落在实际写盘的字节上（占位符可能比被替换段长；入参原文门已在 handleResmonRequest 拦过）
  fs.mkdirSync(dir, { recursive: true });
  if (!resmonReportRootOk(dir)) throw new Error("report dir is not a plain directory");   // 被符号链接占据：不往别处写
  const stamp = resmonTsString(Date.now());
  let fp = path.join(dir, "resource-report-" + stamp + ".txt");
  for (let n = 2; n < 100 && resmonLstat(fp); n++) fp = path.join(dir, "resource-report-" + stamp + "-" + n + ".txt");
  const tmp = path.join(dir, ".tmp-" + process.pid + "-" + Date.now() + "-" + path.basename(fp));
  fs.writeFileSync(tmp, clean, { encoding: "utf8", flag: "wx" });   // O_EXCL 临时文件 + 原子替换（bounded_mkstemp 精神，不用裸 mkdtemp）
  try { fs.renameSync(tmp, fp); }
  catch (e) { try { fs.unlinkSync(tmp); } catch (e2) { } throw e; }
  resmonReportSweep(dir);
  return fp;
}
/* 外部 lagfix 只读检测（ledger §7）：三项信号全部只读核对，读不到/解析失败的项返回 null=未知，绝不当 false。
 * installed=宿主插件登记命中或运行目录 lagfix-main.cjs 在场；pending=待收尾包或锁在场；
 * optout=.lagfix-optout；asarMarked=app.asar 含 lagfix-main.cjs 字节串（有界流式读，上限 512MB）。
 * 2026-11-30 零同步 FS：存在性核对与登记文件读取走 fs.promises（渲染端每 30 秒随冲突检测拍请求一次，
 * 同步 lstat/read 在慢盘/杀软扫描下会整段阻塞主进程事件循环）；三条语义逐字不变——ENOENT → false、
 * 其它错误 → null（未知）、登记文件「非常规文件 / 符号链接 / >1MB」→ null，调用方拿到的结果形状不变。 */
async function resmonExistsFlag(p) {
  try { await fs.promises.lstat(p); return true; }
  catch (e) { return e && e.code === "ENOENT" ? false : null; }
}
async function resmonLagfixRegistryHit(home) {
  const p = path.join(home, ".zcode", "cli", "plugins", "installed_plugins.json");
  let text;
  try {
    const st = await fs.promises.lstat(p);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 1024 * 1024) return null;   // 异常形态/超大登记文件按未知，不全量读入
    text = await fs.promises.readFile(p, "utf8");
  } catch (e) { return e && e.code === "ENOENT" ? false : null; }
  let data;
  try { data = JSON.parse(text); } catch (e) { return null; }
  let hit = false, nodes = 0;
  const walk = (v, depth) => {
    if (hit || nodes > 512 || depth > 4 || !v || typeof v !== "object") return;
    nodes++;
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    if (typeof v.id === "string" && v.id.indexOf("zcode-lagfix@") === 0) { hit = true; return; }
    for (const k of Object.keys(v)) walk(v[k], depth + 1);
  };
  walk(data, 0);
  return hit;
}
function resmonAsarPath() {
  if (typeof process.resourcesPath === "string" && process.resourcesPath) return path.join(process.resourcesPath, "app.asar");
  return "/Applications/ZCode.app/Contents/Resources/app.asar";
}
/* 读归档本身必须绕开 Electron 的归档感知 fs：Electron 主进程里 fs 把 *.asar 当目录——stat 报 isDirectory /
 * size 0，open 报 EISDIR（2026-11-29 在真实 Electron 45.2.3 与 ZCode 4.0.0 隔离实例上实测），用它扫描 app.asar
 * 恒得 null，渲染端会把「未知」按存在计入冲突门、宿主补丁永远冲突暂停。original-fs 是未打补丁的原生 fs；
 * 普通 Node（单测 / 独立脚本）没有该模块，退回 fs。 */
const RESMON_RAW_FS = (function () { try { return require("original-fs"); } catch (e) { return null; } })();   // 普通 Node 没有该模块 = null
function resmonRawFs() {
  try { return (typeof RESMON_RAW_FS !== "undefined" && RESMON_RAW_FS && RESMON_RAW_FS.promises) ? RESMON_RAW_FS : fs; } catch (e) { return fs; }
}
/* 归档身份缓存：扫一遍要把整个 asar 读完（ZCode 4.0.0 是 384MB，实测约 200ms 主进程时间），而渲染端每 30 秒
   随冲突检测拍请求一次——系统状态格开着就有帧、有帧就会请求。归档只在宿主更新或外部工具改写时才变（大小 /
   mtime 随之变），身份（路径 + 大小 + mtime）不变就复用上次结论，请求只剩一次 stat。归档打不开 / 不是文件时不留缓存。 */
let RESMON_ASAR_CACHE = null;
async function resmonScanAsarBytes(fh, size) {
  const needle = Buffer.from("lagfix-main.cjs", "utf8");
  const cap = Math.min(size, 512 * 1024 * 1024);
  const room = needle.length - 1, chunkSize = 1024 * 1024;
  const buf = Buffer.allocUnsafe(room + chunkSize);
  let held = 0, pos = 0;
  while (pos < cap) {
    const want = Math.min(chunkSize, cap - pos);
    const { bytesRead } = await fh.read(buf, held, want, pos);
    if (!(bytesRead > 0)) break;
    if (buf.subarray(0, held + bytesRead).indexOf(needle) >= 0) return true;
    const keep = Math.min(room, bytesRead);   // 保留跨块边界的 needle-1 字节
    buf.copy(buf, 0, held + bytesRead - keep, held + bytesRead);
    held = keep;
    pos += bytesRead;
  }
  return false;
}
async function resmonScanAsarMarked() {
  const raw = resmonRawFs(), asarPath = resmonAsarPath();
  let fh;
  try { fh = await raw.promises.open(asarPath, "r"); } catch (e) { return null; }   // 无 asar（未装/异构布局）= 未知
  try {
    const st = await fh.stat();
    if (!st.isFile() || !(st.size > 0)) { RESMON_ASAR_CACHE = null; return null; }
    const key = asarPath + "|" + st.size + "|" + st.mtimeMs;
    if (RESMON_ASAR_CACHE && RESMON_ASAR_CACHE.key === key) return { marked: RESMON_ASAR_CACHE.marked, cached: true };
    const marked = await resmonScanAsarBytes(fh, st.size);   // 只有 true / false；读不出结论的路径都在上面提前返回了
    RESMON_ASAR_CACHE = { key: key, marked: marked };
    return { marked: marked, cached: false };
  } catch (e) { return null; } finally { try { await fh.close(); } catch (e) { } }
}
function resmonMigrateRead() {
  const home = resmonHomeDir();
  const p = home ? path.join(home, ".zcode", "zcode-lagfix", "settings.json") : "";
  try {
    const st = resmonLstat(p);
    if (!st || !st.isFile() || st.isSymbolicLink() || st.size > 64 * 1024) return { ok: false, error: "settings unreadable or too large" };
    const settings = JSON.parse(fs.readFileSync(p, "utf8"));   // 只读：绝不写该文件
    return { ok: true, settings };
  } catch (e) { return { ok: false, error: "settings not found or invalid" }; }
}
/* Windows 消息泵探针（非 win32 恒 windows-only）：PowerShell P/Invoke SendMessageTimeout 对本应用
 * 主窗口句柄发 WM_NULL（SMTO_ABORTIFHUNG），只测消息泵响应时延——不注入脚本、不读窗口内容。
 * 句柄优先取发起探针的窗口自身（多窗时各窗一个 renderer 消息泵，测 wins[0] 会测错目标，
 * 2026-11-30 审查），取不到回退首窗。int32 读数即符号扩展语义：微软 IPC 文档约定 USER 句柄的
 * 64 位形式是符号扩展的 32 位值，readUInt32LE 的零扩展在 bit31=1 的句柄上会拼出错误指针，
 * SendMessageTimeout 立即失败而探针仍以 ok:true 上报假 0ms 样本。超时由 execFile timeout 兜底；
 * 同一来源窗同时只跑一个探针，在途的可以经 resmon-probe-cancel 手动取消（按窗隔离）。 */
function resmonMainHwnd(wc) {
  try {
    let win = null;
    try { win = wc && typeof BrowserWindow.fromWebContents === "function" ? BrowserWindow.fromWebContents(wc) : null; } catch (e) { win = null; }
    if (!win) {
      const wins = BrowserWindow.getAllWindows();
      win = wins.length ? wins[0] : null;
    }
    const buf = win && typeof win.getNativeWindowHandle === "function" ? win.getNativeWindowHandle() : null;
    return buf && buf.length >= 4 ? buf.readInt32LE(0) : 0;
  } catch (e) { return 0; }
}
function resmonProbePercentile(values, p) {
  const s = values.slice().sort((a, b) => a - b);
  if (!s.length) return 0;
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}
const resmonProbeLastAt = new Map();   // 来源窗 id → 上次探测起始时刻（进程内频控；条目数随窗数有界）
const resmonProbeInflight = new Map();   // 来源窗 id → { child, finish }：在途探针，每窗至多一项。主防线是 finish 里的「结算即删」；取消里的前置删除与身份校验是冗余防线
function resmonProbeRun(timeoutMs, srcKey, wc) {
  if (process.platform !== "win32") return Promise.resolve({ ok: false, error: "windows-only" });
  if (!(typeof timeoutMs === "number" && isFinite(timeoutMs) && timeoutMs >= 50 && timeoutMs <= 2000)) return Promise.resolve({ ok: false, error: "invalid timeoutMs" });
  const hwnd = resmonMainHwnd(wc);
  if (!hwnd) return Promise.resolve({ ok: false, error: "no window handle" });
  const now = Date.now();
  if (now - (resmonProbeLastAt.get(srcKey) || 0) < RESMON_PROBE_MIN_INTERVAL_MS) return Promise.resolve({ ok: false, error: "probe rate limited: min " + RESMON_PROBE_MIN_INTERVAL_MS + "ms between probes" });
  const perCall = Math.round(timeoutMs);
  const script = [
    "$sig='[DllImport(\"user32.dll\")] public static extern IntPtr SendMessageTimeout(IntPtr h,uint m,UIntPtr w,IntPtr l,uint f,uint t,out IntPtr r);'",
    "$t=Add-Type -MemberDefinition $sig -Name ResmonProbe -Namespace Win32 -PassThru",
    "$out=@()",
    "for($i=0;$i -lt " + RESMON_PROBE_SAMPLES + ";$i++){ $r=[IntPtr]::Zero; $sw=[Diagnostics.Stopwatch]::StartNew(); $null=$t::SendMessageTimeout([IntPtr]" + hwnd + ",0,[UIntPtr]::Zero,[IntPtr]::Zero,2," + perCall + ",[ref]$r); $sw.Stop(); $out+=$sw.ElapsedMilliseconds }",
    "$out -join ','",
  ].join("; ");
  const budget = Math.min(60000, RESMON_PROBE_SAMPLES * perCall + 20000);
  if (resmonProbeInflight.has(srcKey)) return Promise.resolve({ ok: false, error: "probe already running" });   // 被拒的尝试不盖频控戳：取消 / 结算后立刻重跑不必再多等 1 秒
  resmonProbeLastAt.set(srcKey, now);
  return new Promise((resolve) => {
    let child = null, done = false;
    const finish = (result) => {
      if (done) return;
      done = true;   // 取消后迟到的子进程回调、超时与正常退出只认第一次结算
      const cur = resmonProbeInflight.get(srcKey);
      if (cur && cur.finish === finish) resmonProbeInflight.delete(srcKey);   // 只删自己那一项：同窗至多一项的前提下不会误删别人的
      resolve(result);
    };
    try {
      child = execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script],
        { timeout: budget, windowsHide: true }, (error, stdout) => {
          if (error) { finish({ ok: false, error: error.killed ? "probe timed out" : "probe failed: " + String((error && error.message) || error).slice(0, 80) }); return; }
          const values = String(stdout || "").trim().split(",").map((v) => Number(v)).filter((v) => Number.isFinite(v) && v >= 0);
          if (!values.length) { finish({ ok: false, error: "probe returned no samples" }); return; }
          finish({ ok: true, p50Ms: resmonProbePercentile(values, 50), maxMs: resmonProbePercentile(values, 100), samples: values });
        });
      if (!done) resmonProbeInflight.set(srcKey, { child: child, finish: finish });   // 回调同步就结算了的（替身）不留残项
    } catch (e) { finish({ ok: false, error: "probe failed: " + String((e && e.message) || e).slice(0, 80) }); }
  });
}
function resmonProbeCancel(srcKey) {
  const cur = resmonProbeInflight.get(srcKey);
  if (!cur) return { ok: false, error: "no probe in flight" };
  resmonProbeInflight.delete(srcKey);   // 冗余防线：下一行 finish 里的结算也会删；留着是防 finish 实现变动时在途表卡死
  try { if (cur.child && typeof cur.child.kill === "function") cur.child.kill(); } catch (e) { }   // 杀失败不回滚取消结论：子进程最晚在总预算内自行结束，迟到回调被丢弃
  cur.finish({ ok: false, error: "cancelled" });   // 立即结算，不等子进程退出回调
  return { ok: true, cancelled: true };
}
async function handleResmonRequest(req, wc) {
  const reply = (result) => deliverPluginRequest(wc, req.requestId, result);
  if (!wc || wc.isDestroyed() || !isMainWindowState(wc) || !isLocalHostPage(wc)) return;   // 与订阅链同款可信来源门
  const a = req.action;
  if (a === "resmon-log-config") {
    if (typeof req.enabled !== "boolean" || RESMON_LOG_BUDGETS.indexOf(req.budgetMB) < 0 ||
        !Number.isSafeInteger(req.retentionDays) || req.retentionDays < 1 || req.retentionDays > 30) { reply({ ok: false, error: "invalid resmon log config" }); return; }
    resmonLogState.enabled = req.enabled;
    resmonLogState.budgetMB = req.budgetMB;
    resmonLogState.retentionDays = req.retentionDays;
    if (!req.enabled) resmonLogState.activePath = "";   // 关闭：不再有活动文件，下次开启续写新段
    reply({ ok: true, log: resmonLogStatus() });
    return;
  }
  if (a === "resmon-log-append") {
    if (!Array.isArray(req.lines) || req.lines.length < 1 || req.lines.length > RESMON_LOG_MAX_LINES ||
        req.lines.some((line) => typeof line !== "string" || line.length < 1 || line.length > RESMON_LOG_MAX_LINE_CHARS)) { reply({ ok: false, error: "invalid log lines" }); return; }
    if (!resmonLogState.enabled) { reply({ ok: false, error: "resmon log disabled" }); return; }   // 未启用拒写（零副作用）
    let r = null;
    try { r = resmonLogAppend(req.lines); } catch (e) { resmonWarnOnce("log-append", e); }
    if (!r) { reply({ ok: false, error: "resmon log write failed" }); return; }
    resmonLogSweep(Date.now());
    reply({ ok: true, written: r.written, dropped: r.dropped });
    return;
  }
  if (a === "resmon-log-status") { reply(Object.assign({ ok: true }, resmonLogStatus())); return; }
  if (a === "resmon-report-save") {
    if (typeof req.text !== "string" || req.text.length < 1 || Buffer.byteLength(req.text, "utf8") > 256 * 1024) { reply({ ok: false, error: "invalid report text" }); return; }
    try { reply({ ok: true, path: resmonReportSave(req.text) }); }
    catch (e) { resmonWarnOnce("report-save", e); reply({ ok: false, error: "report save failed" }); }
    return;
  }
  if (a === "resmon-lagfix-scan") {
    const home = resmonHomeDir();
    if (!home) { reply({ ok: false, error: "home unavailable" }); return; }
    const runtimeDir = path.join(home, ".zcode", "zcode-lagfix");
    /* 2026-11-30 零同步 FS：五项存在性/内容核对并发发出、一次 await 收齐（结果形状与逐项一致） */
    const [registry, mainFile, pendingTmp, pendingLock, optout] = await Promise.all([
      resmonLagfixRegistryHit(home),
      resmonExistsFlag(path.join(runtimeDir, "lagfix-main.cjs")),
      resmonExistsFlag(path.join(runtimeDir, "app.asar.lagfix.tmp")),
      resmonExistsFlag(path.join(runtimeDir, "app.asar.lagfix.lock")),
      resmonExistsFlag(path.join(runtimeDir, ".lagfix-optout")),
    ]);
    const asar = await resmonScanAsarMarked();
    const installed = registry === true || mainFile === true ? true
      : registry === null || mainFile === null ? null : false;
    const pending = pendingTmp === true || pendingLock === true ? true
      : pendingTmp === null || pendingLock === null ? null : false;
    /* asarCached：本次是复用了归档身份缓存的结论（true）还是真的扫了一遍（false） */
    reply({ ok: true, installed, pending, optout, asarMarked: asar ? asar.marked : null, asarCached: !!(asar && asar.cached) });
    return;
  }
  if (a === "resmon-migrate-read") {
    if (req.source !== "lagfix-settings") { reply({ ok: false, error: "invalid source" }); return; }
    reply(resmonMigrateRead());
    return;
  }
  if (a === "resmon-probe") { reply(await resmonProbeRun(req.timeoutMs, wc && wc.id != null ? wc.id : 0, wc)); return; }
  if (a === "resmon-probe-cancel") { reply(resmonProbeCancel(wc && wc.id != null ? wc.id : 0)); return; }   // 只取消本窗自己的在途探针；入参一律不看
  if (a === "resmon-caps") {
    if (!sysmonClient || typeof sysmonClient.capabilities !== "function") { reply({ ok: false, error: "sysmon unavailable; fully restart ZCode to load it" }); return; }
    let caps = {};
    try { caps = sysmonClient.capabilities() || {}; } catch (e) { }
    reply({ ok: true, caps, log: resmonLogStatus() });
    return;
  }
  reply({ ok: false, error: "unknown resmon action" });
}

/* ---------- v202 更新日志：⚙ 更新页按需拉取当前 Release 渠道的发布说明。独立 try：
 * 拉取/缓存失败只少日志卡片，不拖垮更新链。渲染进程只传 version/force，flavor 与
 * repository 一律取自主进程读到的注册渠道，绝不接收页面提供的地址。缓存落运行目录
 * plugin-notes-cache.json（身份键 flavor|repo|version，TTL 1h，非发布素材不进分发链）。 */
let releaseNotes = null;
function initReleaseNotes() {
  try {
    const { createNotesService, createNotesCache } = require("./plugin-release.cjs");
    releaseNotes = createNotesService({ cache: createNotesCache({ file: path.join(HERE, "plugin-notes-cache.json") }) });
    return releaseNotes;
  } catch (e) {
    releaseNotes = null;
    LOG("release notes unavailable:", e.message);
    return null;
  }
}
initReleaseNotes();

/* ---------- v258 主进程子模块热替换（G3：更新除 inject-main.cjs 引导壳以外的主进程
 * 模块后零重启生效、零红点闪烁）。冷文件名单里 overlay/turn-stats/zusage 之外的 .cjs
 * 在这里按 mtime 轮询热换（六基础模块自 v258；sysmon-client.cjs 自 v356、
 * mobile-relay.cjs 自 v331 加入）：
 * 语法预检（读到半截/被 Windows 独占锁住则跳过本轮）→
 * dispose 旧实例 → 清 require.cache → 重建实例（依赖方向：quota-client 先落，重装
 * modelPuller 的 decryptValue 注入；release/storage 变更联动重建 updater 与 notes）→
 * 刷新 loadedHashes 与 _hotLoadedAt → acknowledgeRestart 销账 → 广播状态。
 * watcher/定时器一次注册：回调全部现读模块级实例变量，热换不需要也不得重建
 * （quotaWatchers 重复注册会翻倍）。engine-patch 热换后 syncStartup 幂等，
 * 已 applied 且引擎未变不重复写盘。inject-main.cjs 自身不在热换面内：
 * 它持有 ipcMain/web-contents-created 注册与常驻泵，只能随客户端完全重启生效。 */
const HOT_MAIN_MODULES = ["plugin-storage.cjs", "plugin-release.cjs", "plugin-updater.cjs", "quota-client.cjs", "model-puller.cjs", "engine-patch.cjs", "mobile-relay.cjs", "sysmon-client.cjs"];
const hotModuleMtimes = {};
for (const name of HOT_MAIN_MODULES) {
  try { hotModuleMtimes[name] = fs.statSync(path.join(HERE, name)).mtimeMs; } catch (e) { }
}
let hotMainBusy = false;
function hotReloadMainModules() {
  if (hotMainBusy) return Promise.resolve(false);   // 与在途热替换/销账互斥：顺延下一 tick
  if (readCfgCached().hot_reload === false) return Promise.resolve(false);
  // 显式关闭热重载时一律回退为重启生效：mtime 轮询与更新链 onRuntimeSynced 两条路径都必须被门挡住
  hotMainBusy = true;
  let done;
  const finished = new Promise((resolve) => { done = resolve; });
  let result;
  try {
    result = hotReloadMainModulesOnce();
  } catch (e) {
    LOG("hot reload failed:", (e && e.message) || e);
    hotMainBusy = false;
    done(false);
    return finished;
  }
  Promise.resolve(result)
    .then((v) => done(v), (e) => { LOG("hot reload failed:", (e && e.message) || e); done(false); })
    .then(() => { hotMainBusy = false; });
  return finished;
}
function hotReloadMainModulesOnce() {
  const changed = [], mtimes = {};
  for (const name of HOT_MAIN_MODULES) {
    let m = 0;
    try { m = fs.statSync(path.join(HERE, name)).mtimeMs; } catch (e) { continue; }
    if (hotModuleMtimes[name] === m) continue;
    changed.push(name);
    mtimes[name] = m;   // 启动时缺文件后来补齐的也会进 changed：热换路径顺带恢复缺失的子系统
  }
  if (!changed.length) return Promise.resolve(false);
  const sources = {};
  for (const name of changed) {
    try {
      const src = fs.readFileSync(path.join(HERE, name), "utf8");
      new Function(src);   // 语法预检：半截文件/独占锁（EBUSY/EPERM）留到下轮重试
      sources[name] = src;
    } catch (e) {
      LOG("hot reload skipped (unreadable or invalid):", name, (e && e.message) || e);
      return Promise.resolve(false);   // 不更新 mtime：保留旧实例，下轮重试
    }
  }
  if (changed.some((n) => n === "plugin-updater.cjs" || n === "plugin-release.cjs" || n === "plugin-storage.cjs") &&
      pluginUpdater && pluginUpdater.status().busy) {
    LOG("hot reload deferred: updater busy");   // 旧更新链还持有旧实例闭包，等 busy=false 再换
    return Promise.resolve(false);
  }
  const purge = (name) => { try { delete require.cache[require.resolve("./" + name)]; } catch (e) { } };
  const ok = {};   // 模块名 -> 重建是否成功：销账与 mtime 只认成功换入者（防「语法过、装配炸」被销账成已加载）
  if (changed.includes("quota-client.cjs")) {
    if (quotaClient) { try { quotaClient.dispose(); } catch (e) { } }   // watcher 保留（回调现读模块级变量）
    purge("quota-client.cjs");
    ok["quota-client.cjs"] = !!createQuotaClientInstance();
    purge("model-puller.cjs");
    ok["model-puller.cjs"] = !!initModelPuller();   // 联动重建：decryptValue 注入须跟随新 quota-client
    if (ok["quota-client.cjs"]) syncQuotaProviders();   // 新实例从零起步：立即重建 provider 绑定并触发首轮查询
  } else if (changed.includes("model-puller.cjs")) {
    purge("model-puller.cjs");
    ok["model-puller.cjs"] = !!initModelPuller();
  }
  if (changed.includes("engine-patch.cjs")) {
    purge("engine-patch.cjs");
    ok["engine-patch.cjs"] = !!initEnginePatcher();
  }
  if (changed.includes("sysmon-client.cjs")) {   // v356：dispose 停定时器 → purge → 重建 → 按现存订阅重放
    if (sysmonClient) { try { sysmonClient.dispose(); } catch (e) { } }
    sysmonClient = null;
    purge("sysmon-client.cjs");
    ok["sysmon-client.cjs"] = !!createSysmonClientInstance();
    if (ok["sysmon-client.cjs"] && sysmonWantAny()) sysmonSyncSubscribed();
  }
  if (changed.includes("mobile-relay.cjs")) {
    purge("mobile-relay.cjs");
    ok["mobile-relay.cjs"] = !!initMobileRelay();
  }
  const updaterGroup = changed.filter((n) => n === "plugin-updater.cjs" || n === "plugin-release.cjs" || n === "plugin-storage.cjs");
  if (updaterGroup.length) {
    // updater 顶层解构捕获 release/storage 导出（CJS 加载期绑定）：单改依赖时也必须
    // 让 updater 自身重求值，否则新实例仍绑旧导出、ok 传播与销账都会说谎。
    for (const name of ["plugin-updater.cjs", ...updaterGroup]) purge(name);
    ok["plugin-release.cjs"] = !!initReleaseNotes();
    ok["plugin-updater.cjs"] = !!initPluginUpdater();
    if (updaterGroup.includes("plugin-storage.cjs")) ok["plugin-storage.cjs"] = ok["plugin-updater.cjs"];
  }
  const succeeded = changed.filter((name) => ok[name]);
  const failed = changed.filter((name) => !ok[name]);
  if (!succeeded.length) {
    LOG("hot reload failed, keeping old instances:", failed.join(", "));   // mtime 保留旧值：下轮重试
    return Promise.resolve(false);
  }
  const hotAt = Date.now();
  const prevHot = Object.assign({}, loadedHashes._hotLoadedAt);
  for (const key of Object.keys(prevHot)) {
    if (!failed.includes(key)) prevHot[key] = hotAt;   // 多轮热换：刷新既有已热加载条目的证据戳，使其跨过合并 marker 的 createdAt
  }
  for (const name of succeeded) {
    hotModuleMtimes[name] = mtimes[name];
    try { loadedHashes[name] = createHash("sha256").update(sources[name]).digest("hex"); } catch (e) { }
    prevHot[name] = hotAt;
  }
  loadedHashes._hotLoadedAt = prevHot;
  LOG("hot reloaded main modules:", succeeded.join(", ") + (failed.length ? "（失败保留待重启: " + failed.join(", ") + "）" : ""));
  if (failed.length) {
    // 部分失败：不销账（marker 原样保留，重启兜底仍在），只广播让 UI 用上已换入的模块
    broadcastPluginState();
    return Promise.resolve(true);
  }
  // 销账先行完成再广播：runtime_lock ack_restart 凭 _hotLoadedAt+digest 清除已热加载
  // 条目的 marker；noteRuntimeAcked（新更新器）同步撤下红点，旧更新器自然衰减到下轮。
  return acknowledgeRestart(() => {
    if (pluginUpdater && typeof pluginUpdater.noteRuntimeAcked === "function") {
      try { pluginUpdater.noteRuntimeAcked(); } catch (e) { }
    }
    broadcastPluginState();
  }).then(() => true);
}
function modelPullerProviderOk(v) {
  return typeof v === "string" && v.length > 0 && v.length <= 160 && !/[\x00-\x1f\x7f]/.test(v);
}
function handleModelPullRequest(req, wc) {
  const respond = (result) => deliverPluginRequest(wc, req.requestId, result);
  if (!modelPuller) { respond({ ok: false, error: "model puller unavailable; fully restart ZCode to load it" }); return; }
  if (req.action === "model-pull-list") { respond(modelPuller.listProviders()); return; }
  if (!modelPullerProviderOk(req.providerId)) { respond({ ok: false, error: "invalid provider" }); return; }
  if (req.action === "model-pull-fetch") {
    modelPuller.fetchModels(req.providerId)
      .then(respond)
      .catch((e) => { LOG("model pull fetch failed:", e.message); respond({ ok: false, error: "fetch failed" }); });
    return;
  }
  if (req.action === "model-pull-probe") {   // v309：确认添加前单模型探测（镜像宿主 URL 语义，主进程发 key 只到配置本域）；v312 caps=确认流能力实测
    const model = typeof req.model === "string" && req.model.length <= 200 && !/[\x00-\x1f\x7f]/.test(req.model) ? req.model : "";
    modelPuller.probeModel(req.providerId, model, { caps: req.caps === true })
      .then(respond)
      .catch((e) => { LOG("model pull probe failed:", e.message); respond({ ok: false, kind: "network", error: "probe failed" }); });
    return;
  }
  modelPuller.applyModels(req.providerId, Array.isArray(req.models) ? req.models : [])
    .then(respond)
    .catch((e) => { LOG("model pull apply failed:", e.message); respond({ ok: false, error: "apply failed" }); });
}

/* v344 增强提示词：渲染端按钮 → 一次性非流式改写。开关在动作入口 fail-closed（渲染端
 * 显隐只是第一层）；负载 {providerId, modelId, text} 形状校验同 model-pull 域口径。
 * draft 只进当前供应商请求体，凭据/响应摘要不进日志。 */
function enhanceRequestTextOk(v) {
  return typeof v === "string" && v.trim().length > 0 && v.length <= 20000;
}
const enhanceInFlight = new Map();   // webContents → Map<requestId, entry>，不同窗口的请求身份隔离
function readEnhanceProvider() {
  try {
    const file = path.join(HERE, "enhance-provider.json");
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || (process.platform !== "win32" && (st.mode & 0o077))) return { version: 1, revision: 0, mode: "default", unreadable: true };
    const d = JSON.parse(fs.readFileSync(file, "utf8"));
    return d && d.version === 1 && Number.isSafeInteger(d.revision) && ["default", "custom"].includes(d.mode) ? d : { version: 1, revision: 0, mode: "default", unreadable: true };
  } catch (e) { return e.code === "ENOENT" ? { version: 1, revision: 0, mode: "default" } : { version: 1, revision: 0, mode: "default", unreadable: true }; }
}
function enhanceProviderView() {
  const d = readEnhanceProvider();
  /* issue #442：Windows 平台门移除——runtime_lock.update_enhance_provider 已支持 nt
   * （uid/0600 语义 POSIX 专属，Windows 随 profile 目录 ACL，quota-secrets.json 同款取舍）。
   * platformLimited 字段保留供旧渲染端兼容（旧主进程才发 true），本主进程恒 false。 */
  return { capability: 1, allowDowngrade: d.allowDowngrade !== false, saveHistory: d.saveHistory !== false, available: !!modelPuller && modelPuller.enhanceProviderVersion === 1, platformLimited: false, version: 1, revision: d.revision, mode: d.mode, unreadable: !!d.unreadable, source: d.source || "manual", providerId: d.providerId || "", target: d.target || "", baseUrl: d.baseUrl || "", protocol: d.protocol || "openai-chat-completions", model: d.model || "", keyConfigured: !!d.apiKey };
}
function validEnhanceUrl(value) {
  try {
    const u = new URL(value);
    return ["http:", "https:"].includes(u.protocol) && !!u.hostname && !u.username && !u.password && !u.search && !u.hash;
  } catch (e) { return false; }
}
function enhanceTargetRisk(value) {
  try {
    const u = new URL(value);
    let h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (h.startsWith("::ffff:")) h = h.slice(7);   // IPv4-mapped IPv6 还原为点分四段再判私网
    const parts = h.split(".").map(Number);
    return u.protocol === "http:" || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || !h.includes(".") || h === "::1" || /^(fc|fd|fe[89ab])/i.test(h) || (parts.length === 4 && parts.every(n => Number.isInteger(n) && n >= 0 && n <= 255) && (parts[0] === 10 || parts[0] === 127 || parts[0] === 192 && parts[1] === 168 || parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31 || parts[0] === 169 && parts[1] === 254));
  } catch (_) { return false; }
}
async function confirmEnhanceTarget(wc, provider, withContext) {
  if (!enhanceTargetRisk(provider.baseUrl)) return true;
  if (!dialog || typeof dialog.showMessageBox !== "function") return false;
  const owner = BrowserWindow.fromWebContents(wc);
  if (!owner) return false;
  /* v521 issue #553：带会话上下文时披露范围扩为「近期对话」——风险目标的原生确认框是 HTTP/内网目的地发历史前的最后一道明示 */
  const result = await dialog.showMessageBox(owner, { type: "warning", buttons: ["Cancel", "Continue"], defaultId: 0, cancelId: 0, noLink: true, message: "Send data to this HTTP or local network service?", detail: provider.baseUrl + "\nThe service may receive your API key or draft" + (withContext ? " and recent conversation history" : "") + ". Continue only if you trust it." });
  return result.response === 1;
}
function resolveEnhanceDraftProvider(settings, draft, formApiKey) {
  if (!draft || typeof draft !== "object") return null;
  if (draft.source === "host" && draft.providerId) {
    const host = modelPuller.resolveEnhanceHost(String(draft.providerId));
    return host && host.baseUrl === draft.baseUrl && host.protocol === draft.protocol && validEnhanceUrl(host.baseUrl) && host.apiKey && ["openai-chat-completions", "openai-responses", "anthropic-messages"].includes(host.protocol) ? host : null;
  }
  if (draft.source === "manual") {
    const sameTarget = settings.source !== "host" && settings.baseUrl === draft.baseUrl && settings.protocol === draft.protocol;
    const apiKey = typeof formApiKey === "string" && formApiKey ? formApiKey : (sameTarget ? settings.apiKey || "" : "");
    return validEnhanceUrl(draft.baseUrl) && apiKey && ["openai-chat-completions", "openai-responses", "anthropic-messages"].includes(draft.protocol) ? { baseUrl: draft.baseUrl, protocol: draft.protocol, apiKey: apiKey } : null;
  }
  return null;
}
function resolveEnhanceProvider(d) {
  if (!d || d.mode !== "custom" || !modelPuller) return null;
  let result;
  if (d.source === "host") {
    result = typeof modelPuller.resolveEnhanceHost === "function" ? modelPuller.resolveEnhanceHost(d.providerId) : null;
    if (!result || JSON.stringify([result.baseUrl, result.protocol]) !== d.target) return null;
  } else result = { baseUrl: d.baseUrl, protocol: d.protocol, apiKey: d.apiKey };
  return result && validEnhanceUrl(result.baseUrl) && result.apiKey && ["openai-chat-completions", "openai-responses", "anthropic-messages"].includes(result.protocol) ? result : null;
}

/* ---------- v521 会话上下文增强（issue #553）----------
 * 策略正本 = config.json 顶层 enhance_context 对象（经既有 updateConfig 的 merge 参数整键替换，
 * 先例 mobile_relay）；读取经 readCfgCached() 归一：缺失/非法逐字段取默认，任何非法值 →
 * readable:false 且 enabled 强制 false（状态可见，绝不自动开启）。
 * contextRevision = sha256(规范化 JSON{enabled,turns,maxChars,allowFallback,grants 键排序}).hex 前 16 位。
 * 授权记录 grants 只含 routeId → grantedAtMs（routeId = JSON.stringify([account, protocol, base])），
 * 不含 Key/URL 明文凭据；授权动作不接受任何 URL 形字段。 */
const ENHANCE_CONTEXT_TURNS = [1, 3, 5, 10];
const ENHANCE_CONTEXT_CHARS = [4000, 8000, 12000, 20000];
function enhanceContextRevisionOf(policy) {
  const grants = {};
  for (const key of Object.keys(policy.grants).sort()) grants[key] = policy.grants[key];   // 规范化：grants 键排序
  const canonical = JSON.stringify({ enabled: policy.enabled === true, turns: policy.turns, maxChars: policy.maxChars, allowFallback: policy.allowFallback === true, grants: grants });
  try { return createHash("sha256").update(canonical, "utf8").digest("hex").slice(0, 16); } catch (e) { return "0000000000000000"; }
}
function enhanceContextPolicy() {
  const raw = readCfgCached().enhance_context;
  const base = { enabled: false, turns: 3, maxChars: 12000, allowFallback: false, grants: {}, readable: true, revision: "" };
  if (raw === undefined || raw === null) { base.revision = enhanceContextRevisionOf(base); return base; }   // 缺失 → 全默认
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) { base.readable = false; base.revision = enhanceContextRevisionOf(base); return base; }
  let bad = false;
  const enabled = raw.enabled === undefined ? false : raw.enabled;
  if (typeof enabled !== "boolean") bad = true;
  const turns = raw.turns === undefined ? 3 : raw.turns;
  if (!ENHANCE_CONTEXT_TURNS.includes(turns)) bad = true;
  const maxChars = raw.maxChars === undefined ? 12000 : raw.maxChars;
  if (!ENHANCE_CONTEXT_CHARS.includes(maxChars)) bad = true;
  const allowFallback = raw.allowFallback === undefined ? false : raw.allowFallback;
  if (typeof allowFallback !== "boolean") bad = true;
  const grants = {};
  if (raw.grants !== undefined) {
    if (!raw.grants || typeof raw.grants !== "object" || Array.isArray(raw.grants)) bad = true;
    else for (const key of Object.keys(raw.grants)) {
      const at = raw.grants[key];
      if (!Number.isSafeInteger(at) || at < 0) { bad = true; break; }
      grants[key] = at;
    }
  }
  if (bad) { base.readable = false; base.revision = enhanceContextRevisionOf(base); return base; }
  base.enabled = enabled; base.turns = turns; base.maxChars = maxChars; base.allowFallback = allowFallback; base.grants = grants;
  base.revision = enhanceContextRevisionOf(base);
  return base;
}
function enhanceContextView() {
  const p = enhanceContextPolicy();
  return { capability: !!modelPuller && modelPuller.contextCapability === 1 ? 1 : 0, readable: p.readable, enabled: p.readable && p.enabled, turns: p.turns, maxChars: p.maxChars, allowFallback: p.allowFallback, revision: p.revision, grantCount: Object.keys(p.grants).length };
}
/* puller 上下文助手定位：enhanceContextCheck/enhanceContextFixedTokens 是模块级导出
 * （实例挂 contextCapability/enhanceContextRoutes/enhanceText），实例同挂时优先实例。 */
function enhanceContextPullerFn(name) {
  if (modelPuller && typeof modelPuller[name] === "function") return modelPuller[name];
  if (modelPullerModule && typeof modelPullerModule[name] === "function") return modelPullerModule[name];
  return null;
}
/* 合同 v1.1：reason 收口（state∈{used,partial} 载荷的主进程侧规则，puller enhanceContextCheck
 * 同款双保险）：reason ∈ {undefined, "window_truncated", "budget"}；partial ⇒ window_truncated；
 * used ⇒ 非 window_truncated；used 且 truncated ⇒ budget。不符 → context_invalid（零网络）。 */
function enhanceContextReasonOk(context) {
  if (!context || typeof context !== "object") return false;
  const reason = context.reason;
  if (reason !== undefined && reason !== "window_truncated" && reason !== "budget") return false;
  if (context.state === "partial") return reason === "window_truncated";
  if (context.state === "used") {
    if (reason === "window_truncated") return false;
    if (context.truncated === true) return reason === "budget";
  }
  return true;
}
function enhanceContextRouteId(account, protocol, base) { return JSON.stringify([account, protocol, base]); }
/* 目标解析（enhance-context-targets/grant 与带 context 请求共用）：纯本地零网络，委托 puller
 * enhanceContextRoutes；已保存 custom 模式忽略入参按已保存配置解析。 */
function resolveEnhanceContextTargets(req) {
  const settings = readEnhanceProvider();
  if (!settings || settings.unreadable) return { ok: false, error: "enhance settings unreadable" };
  let routes = null;
  /* modelId（默认模式取请求、custom 取已保存模型）一并交给 puller：目录里已知 contextWindow 时作容量依据（合同 §4）；无目录数据时回传入容量或 0 */
  if (settings.mode === "custom") {
    const provider = resolveEnhanceProvider(settings);
    if (!provider) return { ok: false, error: "enhance provider unavailable" };
    routes = modelPuller.enhanceContextRoutes("enhance-custom", { enhanceProvider: provider, ...(typeof settings.model === "string" && settings.model && settings.model.length <= 200 && !/[\x00-\x1f\x7f]/.test(settings.model) ? { modelId: settings.model } : {}) });
  } else {
    if (!modelPullerProviderOk(req.providerId)) return { ok: false, error: "invalid provider" };
    const cap = Number.isSafeInteger(req.capacityTokens) && req.capacityTokens >= 8192 && req.capacityTokens <= 1000000 ? req.capacityTokens : 0;
    routes = modelPuller.enhanceContextRoutes(req.providerId, { ...(cap ? { capacityTokens: cap } : {}), ...(typeof req.modelId === "string" && req.modelId && req.modelId.length <= 200 && !/[\x00-\x1f\x7f]/.test(req.modelId) ? { modelId: req.modelId } : {}) });
  }
  if (!routes || routes.ok !== true || !Array.isArray(routes.routes) || !routes.routes.length) return { ok: false, error: "enhance provider unavailable" };
  const policy = enhanceContextPolicy();
  const account = typeof routes.account === "string" ? routes.account : "";
  const protocol = typeof routes.protocol === "string" ? routes.protocol : "";
  const kind = account === "manual" ? "manual" : account.slice(0, 5) === "plan:" ? "plan" : "host";
  const planLabel = typeof routes.label === "string" ? routes.label : "";   // puller 在 routes 顶层带套餐名（与 PLAN_SOURCES 同源）
  const routeUrls = new Map();
  const targets = [];
  for (const r of routes.routes) {
    if (!r || typeof r !== "object") continue;
    const base = typeof r.base === "string" ? r.base : "";
    const url = typeof r.url === "string" ? r.url : "";
    if (!base || !url) continue;
    const id = enhanceContextRouteId(account, protocol, base);
    if (!routeUrls.has(url)) routeUrls.set(url, id);
    /* label：套餐名（puller routes 顶层 label）＞ host 来源的 providerId（custom 取已保存值）＞ plan 归一 id；
     * manual 主进程只回 kind，由渲染端本地化「自定义/Custom」。 */
    const hostId = settings.mode === "custom" ? String(settings.providerId || "") : String(req.providerId || "");
    const label = planLabel || (kind === "host" ? hostId : kind === "plan" ? account.slice(5) : "");
    targets.push({ id: id, route: r.route === "fallback" ? "fallback" : "primary", account: account, protocol: protocol, base: base, url: url, label: label, kind: kind, authorized: Object.prototype.hasOwnProperty.call(policy.grants, id) });
  }
  if (!targets.length) return { ok: false, error: "enhance provider unavailable" };
  return { ok: true, mode: settings.mode, targets: targets, routeUrls: routeUrls, capacityTokens: routes.capacityTokens, primary: targets.find(t => t.route === "primary") || null };
}
/* 上下文写动作进程内串行化（promise 链）防并发读改写 grants；跨进程由 runtime_lock 配置锁兜底。
 * 策略变化/撤销授权 → abort 全部上下文在途请求；新增授权不 abort。 */
let enhanceContextWriteChain = Promise.resolve();
function abortEnhanceContextRequests() {
  for (const entries of enhanceInFlight.values()) {
    for (const item of entries.values()) {
      if (item.hasContext) { try { item.controller.abort(); } catch (e) { } }
    }
  }
}
async function handleEnhanceContextActionInner(req, wc, reply) {
  /* 授权/目标动作不接受任何 URL 形字段（fail-closed 结构拒绝；渲染端只传 providerId/modelId/capacityTokens/revoke/policy）。 */
  if (req.baseUrl !== undefined || req.url !== undefined || req.target !== undefined || req.form !== undefined || req.formApiKey !== undefined) { reply({ ok: false, error: "invalid request" }); return; }
  if (req.action === "enhance-context-save") {
    const p = req.policy && typeof req.policy === "object" && !Array.isArray(req.policy) ? req.policy : null;
    if (!p) { reply({ ok: false, error: "invalid policy" }); return; }
    let bad = p.enabled === undefined && p.turns === undefined && p.maxChars === undefined && p.allowFallback === undefined;
    if (p.enabled !== undefined && typeof p.enabled !== "boolean") bad = true;
    if (p.turns !== undefined && !ENHANCE_CONTEXT_TURNS.includes(p.turns)) bad = true;
    if (p.maxChars !== undefined && !ENHANCE_CONTEXT_CHARS.includes(p.maxChars)) bad = true;
    if (p.allowFallback !== undefined && typeof p.allowFallback !== "boolean") bad = true;
    if (bad) { reply({ ok: false, error: "invalid policy" }); return; }   // 失败回执让渲染端回滚
    const before = enhanceContextPolicy();
    const next = { enabled: p.enabled === undefined ? before.enabled : p.enabled, turns: p.turns === undefined ? before.turns : p.turns, maxChars: p.maxChars === undefined ? before.maxChars : p.maxChars, allowFallback: p.allowFallback === undefined ? before.allowFallback : p.allowFallback, grants: before.grants };
    const { updateConfig } = require("./plugin-updater.cjs");
    await updateConfig(HERE, {}, readCfgCached().python_path || (process.platform === "win32" ? "python" : "python3"), undefined, { enhance_context: next });
    cfgCache = null;
    const after = enhanceContextPolicy();
    if (!after.readable) throw new Error("enhance_context configuration was not saved; update or restart the desktop plugin");
    if (after.revision !== before.revision) abortEnhanceContextRequests();   // 策略变化 → abort 上下文在途
    broadcastPluginState();
    reply({ ok: true, context: enhanceContextView() });
    return;
  }
  if (req.action === "enhance-context-targets") {
    if (!modelPuller || typeof modelPuller.enhanceContextRoutes !== "function" || !enhanceContextPullerFn("enhanceContextFixedTokens")) { reply({ ok: false, error: "restart required" }); return; }
    const resolved = resolveEnhanceContextTargets(req);
    if (!resolved.ok) { reply({ ok: false, error: resolved.error }); return; }
    let fixedTokens = 0;
    try { fixedTokens = enhanceContextPullerFn("enhanceContextFixedTokens")() | 0; } catch (e) { fixedTokens = 0; }
    const policy = enhanceContextPolicy();
    reply({ ok: true, mode: resolved.mode, targets: resolved.targets, capacityTokens: resolved.capacityTokens, fixedTokens: fixedTokens, revision: policy.revision, maxChars: policy.maxChars });
    return;
  }
  if (req.action !== "enhance-context-grant") return;
  const revoke = req.revoke === true;
  const before = enhanceContextPolicy();
  let resolved = null, nextGrants = before.grants, removed = false;
  if (!revoke || req.providerId !== undefined || req.modelId !== undefined || req.capacityTokens !== undefined) {
    if (!modelPuller || typeof modelPuller.enhanceContextRoutes !== "function") { reply({ ok: false, error: "restart required" }); return; }
    resolved = resolveEnhanceContextTargets(req);
    if (!resolved.ok) { reply({ ok: false, error: resolved.error }); return; }
  }
  if (!revoke) {   // 授权：把当前目标集全部 routeId 写入 grants
    nextGrants = Object.assign({}, before.grants);
    const now = Date.now();
    for (const t of resolved.targets) nextGrants[t.id] = now;
  } else if (resolved) {   // 撤销带 provider 入参：只删该目标集
    nextGrants = Object.assign({}, before.grants);
    for (const t of resolved.targets) {
      if (Object.prototype.hasOwnProperty.call(nextGrants, t.id)) { delete nextGrants[t.id]; removed = true; }
    }
  } else {   // 撤销无入参：清空 grants
    nextGrants = {};
    removed = Object.keys(before.grants).length > 0;
  }
  const keySet = (g) => Object.keys(g).sort().join("\n");
  if (keySet(nextGrants) !== keySet(before.grants)) {
    const { updateConfig } = require("./plugin-updater.cjs");
    await updateConfig(HERE, {}, readCfgCached().python_path || (process.platform === "win32" ? "python" : "python3"), undefined, { enhance_context: { enabled: before.enabled, turns: before.turns, maxChars: before.maxChars, allowFallback: before.allowFallback, grants: nextGrants } });
    cfgCache = null;
    const after = enhanceContextPolicy();
    if (!after.readable) throw new Error("enhance_context configuration was not saved; update or restart the desktop plugin");
  }
  if (removed) abortEnhanceContextRequests();   // 撤销 → abort 在途；新增授权不 abort
  broadcastPluginState();
  const targets = resolved ? resolved.targets.map(t => Object.assign({}, t, { authorized: Object.prototype.hasOwnProperty.call(enhanceContextPolicy().grants, t.id) })) : [];
  reply({ ok: true, context: enhanceContextView(), targets: targets });
}
function handleEnhanceContextAction(req, wc) {
  const reply = (result) => deliverPluginRequest(wc, req.requestId, result);
  const run = enhanceContextWriteChain.then(() => handleEnhanceContextActionInner(req, wc, reply));
  enhanceContextWriteChain = run.then(() => { }, () => { });
  return run.catch((e) => { LOG("enhance context action failed:", e.message); reply({ ok: false, error: "enhance context save failed; refresh settings" }); });
}
async function handlePromptEnhanceRequest(req, wc) {
  let entry = null;
  let entries = enhanceInFlight.get(wc);
  if (entries && entries.has(req.requestId)) return;   // 同 ID 回执会误消费原请求的回调
  const respond = (result) => {
    const entries = enhanceInFlight.get(wc);
    const owned = !!(entry && entries && entries.get(req.requestId) === entry);
    if (owned) {
      entries.delete(req.requestId);
      if (!entries.size) enhanceInFlight.delete(wc);
      if (entry.onDestroyed && typeof wc.removeListener === "function") wc.removeListener("destroyed", entry.onDestroyed);
    }
    if (!entry || owned) deliverPluginRequest(wc, req.requestId, result);
  };
  if (!enhanceEnabled()) { respond({ ok: false, kind: "disabled", error: "prompt enhance is disabled" }); return; }
  if (!modelPuller || typeof modelPuller.enhanceText !== "function") { respond({ ok: false, kind: "unavailable", error: "model puller unavailable; fully restart ZCode to load it" }); return; }   // 含热换错位窗
  const settings = readEnhanceProvider();
  if (settings.unreadable) { respond({ ok: false, kind: "unavailable", error: "enhance settings unreadable" }); return; }
  /* v521 issue #553（C12 结构性拒绝先行）：带 context 而非 chat 来源、或带 form/formApiKey（设置页测试）的请求一律
   * context_invalid、零网络——放在表单供应商解析之前，无效表单夹带 context 也回固定码而不是 provider（真机验收偏差观察 B）。
   * 不信自报 source：这里只放行形状，来源/能力/策略/授权的完整白名单仍在下方 context 块。 */
  if (req.context !== undefined && (req.source !== "chat" || req.form !== undefined || req.formApiKey !== undefined)) { respond({ ok: false, kind: "context_invalid", error: "context rejected" }); return; }
  const custom = req.action === "prompt-enhance-v2";
  if (req.action === "prompt-enhance-v2" && (!modelPuller || modelPuller.enhanceProviderVersion !== 1)) { respond({ ok: false, kind: "unavailable", error: "restart required" }); return; }
  if (req.action === "prompt-enhance-v2" && req.revision !== settings.revision) { respond({ ok: false, kind: "unavailable", error: "enhance provider settings changed" }); return; }
  if (req.action !== "prompt-enhance-v2" && settings && settings.mode === "custom") { respond({ ok: false, kind: "unavailable", error: "restart required" }); return; }
  const draftForm = custom && req.form && typeof req.form === "object" ? req.form : null;   // 设置页测试：允许未保存的表单快照（不要求已保存模式），凭据仅本次请求在主进程解析
  let provider = custom && settings.mode === "custom" ? resolveEnhanceProvider(settings) : null;
  if (draftForm) provider = resolveEnhanceDraftProvider(settings, draftForm, typeof req.formApiKey === "string" ? req.formApiKey : "");
  if (custom && (!provider || !(draftForm ? draftForm.model : settings.model))) { respond({ ok: false, kind: "provider", error: "enhance provider unavailable" }); return; }
  if (!custom && !modelPullerProviderOk(req.providerId)) { respond({ ok: false, kind: "invalid_input", error: "invalid provider" }); return; }
  const model = custom ? (draftForm ? draftForm.model : settings.model) : (typeof req.modelId === "string" && req.modelId.length <= 200 && !/[\x00-\x1f\x7f]/.test(req.modelId) ? req.modelId : "");
  if (!enhanceRequestTextOk(req.text)) { respond({ ok: false, kind: "invalid_input", error: "draft length out of range" }); return; }
  if (typeof req.requestId !== "string" || !req.requestId) { respond({ ok: false, kind: "invalid_input", error: "invalid requestId" }); return; }   // 与 cancel 分支口径一致
  /* v521 issue #553：context 字段存在（≠ undefined）即默认拒绝，白名单全过才接受——
   * source==="chat" ∧ 无 form/formApiKey ∧ contextCapability===1 ∧ 策略可读且启用 ∧
   * contextRevision 相符 ∧ 路由可解析 ∧ primary 已授权 ∧ reason 规则与 enhanceContextCheck 通过。
   * 固定错误码顺序，全部零网络、无 detail。 */
  let contextPlan = null;
  if (req.context !== undefined) {
    try {   // 有界拒绝：校验链任何意外抛错都按 context_invalid 收口，绝不外抛
      if (!modelPuller || modelPuller.contextCapability !== 1 || typeof modelPuller.enhanceContextRoutes !== "function" || !enhanceContextPullerFn("enhanceContextCheck")) { respond({ ok: false, kind: "context_unsupported", error: "context unsupported" }); return; }
      if (req.source !== "chat" || req.form !== undefined || req.formApiKey !== undefined) { respond({ ok: false, kind: "context_invalid", error: "context rejected" }); return; }   // C12：按结构拒绝，不信自报 source
      const policy = enhanceContextPolicy();
      if (!policy.readable || !policy.enabled || req.contextRevision !== policy.revision) { respond({ ok: false, kind: "context_changed", error: "context policy changed" }); return; }
      const resolved = resolveEnhanceContextTargets(req);
      if (!resolved.ok) { respond({ ok: false, kind: "provider", error: "enhance provider unavailable" }); return; }
      if (!resolved.primary || !Object.prototype.hasOwnProperty.call(policy.grants, resolved.primary.id)) { respond({ ok: false, kind: "context_consent", error: "context consent required", targets: resolved.targets }); return; }
      if (!enhanceContextReasonOk(req.context)) { respond({ ok: false, kind: "context_invalid", error: "context reason" }); return; }   // 合同 v1.1：reason 收口
      const check = enhanceContextPullerFn("enhanceContextCheck")(req.context, req.text, resolved.capacityTokens, policy.maxChars);
      if (!check || check.ok !== true) { respond({ ok: false, kind: "context_invalid", error: check && typeof check.error === "string" ? check.error : "context invalid" }); return; }
      contextPlan = { policy: policy, resolved: resolved };
    } catch (e) {
      LOG("prompt enhance context rejected");
      respond({ ok: false, kind: "context_invalid", error: "context invalid" });
      return;
    }
  }
  if (!entries) { entries = new Map(); enhanceInFlight.set(wc, entries); }
  const controller = new AbortController();
  entry = { controller: controller, wc: wc, onDestroyed: null, hasContext: !!contextPlan };
  if (contextPlan) {   // v521：守卫证据随 entry 冻结（策略 revision + 预解析 routes 的 url→routeId 精确映射）
    entry.contextRevision = contextPlan.policy.revision;
    entry.contextRouteUrls = contextPlan.resolved.routeUrls;
  }
  entry.onDestroyed = () => {
    const current = enhanceInFlight.get(wc);
    if (current && current.get(req.requestId) === entry) {
      current.delete(req.requestId);
      if (!current.size) enhanceInFlight.delete(wc);
      controller.abort();
    }
  };
  entries.set(req.requestId, entry);
  if (wc && typeof wc.once === "function") wc.once("destroyed", entry.onDestroyed);
  if (custom && enhanceTargetRisk(provider.baseUrl)) {
    let confirmed = false;
    try { confirmed = await confirmEnhanceTarget(wc, provider, !!contextPlan); } catch (_) { }
    if (controller.signal.aborted || enhanceInFlight.get(wc)?.get(req.requestId) !== entry) return;
    if (!confirmed) { respond({ ok: false, kind: "cancelled" }); return; }
    const current = readEnhanceProvider(), latest = draftForm ? resolveEnhanceDraftProvider(current, draftForm, typeof req.formApiKey === "string" ? req.formApiKey : "") : resolveEnhanceProvider(current);
    if (!current || current.revision !== settings.revision || !latest || latest.baseUrl !== provider.baseUrl || latest.protocol !== provider.protocol || latest.apiKey !== provider.apiKey) { respond({ ok: false, kind: "unavailable", error: "enhance provider settings changed" }); return; }
  }
  modelPuller.enhanceText(custom ? "enhance-custom" : req.providerId, model, req.text, {
    signal: controller.signal,
    ...(custom ? { enhanceProvider: provider } : {}),
    ...(contextPlan ? {   // v521 issue #553：上下文载荷原样透传 + 逐腿授权守卫 + 容量
      context: req.context,
      capacityTokens: contextPlan.resolved.capacityTokens,
      contextGuard: async (leg) => {
        const policy = enhanceContextPolicy();   // 每腿复读策略：revision 变或关闭 → 拒
        if (!policy.readable || !policy.enabled || policy.revision !== entry.contextRevision) return false;
        const routeId = leg && typeof leg.url === "string" ? entry.contextRouteUrls.get(leg.url) : null;   // 按实际 leg.url 精确匹配预解析 routes（含备用腿）
        if (!routeId || !Object.prototype.hasOwnProperty.call(policy.grants, routeId)) return false;
        return !controller.signal.aborted;
      },
    } : {}),
  })
    .then((result) => {
      const current = readEnhanceProvider();
      if (!current || current.revision !== settings.revision || current.mode !== settings.mode) { respond({ ok: false, kind: "cancelled" }); return; }
      if (entry.hasContext) {   // v521：结算前复读策略 revision，变了按取消收口
        const policy = enhanceContextPolicy();
        if (!policy.readable || !policy.enabled || policy.revision !== entry.contextRevision) { respond({ ok: false, kind: "cancelled" }); return; }
      }
      if (result.ok && current.allowDowngrade === false && typeof result.serverModel === "string" && result.serverModel && result.serverModel !== model) { respond({ ok: false, kind: "downgraded", error: "model downgraded", detail: result.serverModel }); return; }
      if (entry.hasContext && !result.ok) delete result.detail;   // v521：上下文请求失败回执一律不带 detail（上游正文只在 puller 内存分类）
      respond(result);
    })
    .catch((e) => {
      if (entry.hasContext) { LOG("prompt enhance failed (context)"); respond({ ok: false, kind: "network", error: "enhance failed" }); }   // v521：固定串，不带 e.message/stack
      else { LOG("prompt enhance failed:", e.message); respond({ ok: false, kind: "network", error: "enhance failed", detail: String((e && e.message) || "").slice(0, 500) }); }
    });
}
/* ---------- 增强历史（spec: 增强历史记录）---------- */
const enhanceHistory = [];   // 内存常驻；saveHistory 开启时才落盘 enhance-history.json
let enhanceHistoryLoaded = false;
function loadEnhanceHistoryDisk() {
  if (enhanceHistoryLoaded) return;
  if (readEnhanceProvider().saveHistory === false) return;   // 显式关闭时不读盘：契约=关闭态重启即清空（缺省视为开启，v363）
  enhanceHistoryLoaded = true;
  try {
    const st = fs.lstatSync(path.join(HERE, "enhance-history.json"));
    /* 0600 语义 POSIX 专属：Windows 宿主 fs 恒 0o666，mode 门跳过（issue #442，
     * readEnhanceProvider 同款平台守卫；落盘保护随 profile 目录 ACL） */
    if (!st.isFile() || st.isSymbolicLink() || (process.platform !== "win32" && st.mode & 0o077)) return;
    const arr = JSON.parse(fs.readFileSync(path.join(HERE, "enhance-history.json"), "utf8"));
    if (Array.isArray(arr)) {
      // 读回同走 30 天/100 条裁剪（v363 review：缺省开启后该文件对全体用户生效，清理时机不再依赖下一次成功增强）
      const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
      const trimmed = arr.filter(r => { if (!r || typeof r !== "object") return false; const t = Date.parse(r.createdAt || ""); return !(t && t < cutoff); }).slice(0, 100);
      enhanceHistory.push(...trimmed);
      if (trimmed.length !== arr.length) persistEnhanceHistory();
    }
  } catch (e) { }
}
function persistEnhanceHistory() {
  if (readEnhanceProvider().saveHistory === false) return;   // issue #442：Windows 落盘门移除（读盘链同批）
  try {
    const file = path.join(HERE, "enhance-history.json");
    const tmp = file + ".tmp";
    fs.rmSync(tmp, { force: true });   // 防预置符号链接重定向写入
    fs.writeFileSync(tmp, JSON.stringify(enhanceHistory), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) { LOG("enhance history persist failed:", e.message); }
}
/* v521 issue #553 历史上下文 meta 白名单：仅受限计数元数据落盘；任何不符 → 省略该字段
 * （不拒整条记录）。绝不持久化历史原文/请求体/scope/路径/token。 */
function enhanceContextMetaOf(record) {
  const c = record && typeof record === "object" && !Array.isArray(record) ? record.context : undefined;
  if (!c || typeof c !== "object" || Array.isArray(c)) return null;
  const mode = c.mode, state = c.state, truncated = c.truncated;
  const turns = c.requestedTurns, actual = c.actualTurns, count = c.messageCount, chars = c.contextChars;
  if ((mode !== "context" && mode !== "draft") || !["used", "partial", "empty", "budget_exhausted", "disabled", "fallback"].includes(state)) return null;
  if (!Number.isInteger(turns) || turns < 0 || turns > 10) return null;
  if (!Number.isInteger(actual) || actual < 0 || actual > 10) return null;
  if (!Number.isInteger(count) || count < 0 || count > 20) return null;
  if (!Number.isInteger(chars) || chars < 0 || chars > 20000) return null;
  if (typeof truncated !== "boolean") return null;
  if (mode === "context" && (state !== "used" && state !== "partial" || actual < 1)) return null;   // context 模式要求 used/partial 且实际轮数 ≥1
  if (mode === "draft" && (state === "used" || state === "partial")) return null;   // draft 模式不冒充带历史（used/partial 只属于 context 模式）
  return { mode: mode, state: state, requestedTurns: turns, actualTurns: actual, messageCount: count, contextChars: chars, truncated: truncated };
}
function addEnhanceHistory(record) {
  loadEnhanceHistoryDisk();
  if (!record || typeof record !== "object") return { ok: false, error: "invalid record" };
  const clean = {
    id: typeof record.id === "string" && record.id ? record.id.slice(0, 80) : "h-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8),
    requestId: typeof record.requestId === "string" ? record.requestId.slice(0, 120) : "",
    source: record.source === "test" ? "test" : "chat",
    status: "success",
    providerName: typeof record.providerName === "string" ? record.providerName.slice(0, 160) : "",
    modelId: typeof record.modelId === "string" ? record.modelId.slice(0, 200) : "",
    originalText: typeof record.originalText === "string" ? record.originalText.slice(0, 20000) : "",
    enhancedText: typeof record.enhancedText === "string" ? record.enhancedText.slice(0, 40000) : "",
    usage: record.usage && typeof record.usage === "object" ? { inputTokens: Number.isFinite(record.usage.inputTokens) ? record.usage.inputTokens : null, outputTokens: Number.isFinite(record.usage.outputTokens) ? record.usage.outputTokens : null, totalTokens: Number.isFinite(record.usage.totalTokens) ? record.usage.totalTokens : null } : { inputTokens: null, outputTokens: null, totalTokens: null },
    createdAt: typeof record.createdAt === "string" ? record.createdAt : new Date().toISOString(),
    durationMs: Number.isFinite(record.durationMs) ? record.durationMs : null
  };
  if (clean.source === "chat") {   // v521：chat 来源接受受限上下文 meta（不符即省略）；test 恒省略
    const ctxMeta = enhanceContextMetaOf(record);
    if (ctxMeta) clean.context = ctxMeta;
  }
  if (clean.requestId && enhanceHistory.some(r => r.requestId === clean.requestId && r.source === clean.source)) return { ok: true, deduped: true };
  enhanceHistory.unshift(clean);
  const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
  for (let i = enhanceHistory.length - 1; i >= 0; i--) {
    const t = Date.parse(enhanceHistory[i].createdAt || "");
    if (enhanceHistory.length > 100 || (t && t < cutoff)) enhanceHistory.splice(i, 1);
  }
  persistEnhanceHistory();
  return { ok: true, record: clean };
}
function handleEnhanceHistoryAction(req, wc) {
  const reply = result => deliverPluginRequest(wc, req.requestId, result);
  if (req.action === "enhance-history-list") {
    loadEnhanceHistoryDisk();
    const limit = Number.isFinite(req.limit) && req.limit > 0 ? Math.min(req.limit, 100) : enhanceHistory.length;
    reply({ ok: true, records: enhanceHistory.slice(0, limit), total: enhanceHistory.length, saveHistory: readEnhanceProvider().saveHistory !== false });
    return;
  }
  if (req.action === "enhance-history-add") { reply(addEnhanceHistory(req.record)); return; }
  if (req.action === "enhance-history-delete") {
    loadEnhanceHistoryDisk();
    const id = typeof req.id === "string" ? req.id : "";
    const idx = enhanceHistory.findIndex(r => r.id === id);
    if (idx >= 0) { enhanceHistory.splice(idx, 1); persistEnhanceHistory(); }
    reply({ ok: true, deleted: idx >= 0 });
    return;
  }
  if (req.action === "enhance-history-clear") {
    loadEnhanceHistoryDisk();
    enhanceHistory.length = 0;
    persistEnhanceHistory();
    reply({ ok: true });
    return;
  }
}
/* 取消在途增强（fire-and-forget，不回执）：abort 后 enhanceText 以 kind:"cancelled" 收口，
 * 渲染端在取消时已置 settled 并丢弃回执，两侧状态各自收敛。 */
async function handleEnhanceProviderAction(req, wc) {
  const reply = result => deliverPluginRequest(wc, req.requestId, result);
  if (!modelPuller || modelPuller.enhanceProviderVersion !== 1 || typeof modelPuller.listEnhanceHosts !== "function") { reply({ ok: false, error: "restart required" }); return; }
  if (req.action === "enhance-provider-list") {
    if (req.cached) {   // 硬盘缓存：设置页打开时秒出列表，随后仍会拉取新鲜数据并回写
      try {
        const cached = JSON.parse(fs.readFileSync(path.join(HERE, "enhance-providers-cache.json"), "utf8"));
        if (Array.isArray(cached.providers)) { reply({ ok: true, providers: cached.providers, cached: true }); return; }
      } catch (e) { }
    }
    const providers = modelPuller.listEnhanceHosts();
    try {
      const cacheFile = path.join(HERE, "enhance-providers-cache.json");
      fs.writeFileSync(cacheFile, JSON.stringify({ providers: providers, at: Date.now() }), { mode: 0o600 });
    } catch (e) { LOG("enhance provider cache write failed:", e.message); }
    reply({ ok: true, providers: providers });
    return;
  }
  if (req.action === "enhance-provider-models") {
    const settings = readEnhanceProvider();
    /* issue #442 review A/D：win32 恒拒门随 save 门一并移除——Windows custom 模式已激活，
     * 保留会让「拉取模型」按钮恒报 provider unavailable（listEnhanceModels 无平台依赖）。 */
    if (!settings || settings.unreadable) { reply({ ok: false, error: "provider unavailable" }); return; }
    const draft = req.form && typeof req.form === "object" ? req.form : null;
    let provider = draft ? resolveEnhanceDraftProvider(settings, draft, typeof req.formApiKey === "string" ? req.formApiKey : "") : resolveEnhanceProvider(settings);
    if (!provider) { reply({ ok: false, error: "provider unavailable" }); return; }
    if (req.revision !== settings.revision) { reply({ ok: false, error: "settings changed" }); return; }
    if (enhanceTargetRisk(provider.baseUrl)) {
      if (!await confirmEnhanceTarget(wc, provider)) { reply({ ok: false, error: "cancelled" }); return; }
      const current = readEnhanceProvider();
      if (!current || current.unreadable || current.revision !== settings.revision) { reply({ ok: false, error: "settings changed" }); return; }
      if (draft) {
        const latest = resolveEnhanceDraftProvider(current, draft, typeof req.formApiKey === "string" ? req.formApiKey : "");
        if (!latest || latest.baseUrl !== provider.baseUrl || latest.protocol !== provider.protocol || latest.apiKey !== provider.apiKey) { reply({ ok: false, error: "provider changed" }); return; }
      }
    }
    const result = await modelPuller.listEnhanceModels(provider);
    const now = readEnhanceProvider();
    reply(now && !now.unreadable && now.revision === (req.revision != null ? req.revision : now.revision) ? result : { ok: false, error: "settings changed" });
    return;
  }
  if (req.action !== "enhance-provider-save" || !req.changes || typeof req.changes !== "object") return;
  /* issue #442：Windows 早退门移除——runtime_lock.update_enhance_provider 已支持 nt，
   * 全平台统一委托 python 事务（失败回执 save failed; refresh settings 不变）。 */
  const changes = req.changes;
  if (changes.source === "host") {
    const host = modelPuller.resolveEnhanceHost(changes.providerId);
    if (!host || !validEnhanceUrl(host.baseUrl)) { reply({ ok: false, error: "provider unavailable" }); return; }
    changes.target = JSON.stringify([host.baseUrl, host.protocol]);
    changes.baseUrl = host.baseUrl; changes.protocol = host.protocol; changes.keyAction = "clear";
  } else if (changes.baseUrl && !validEnhanceUrl(changes.baseUrl)) { reply({ ok: false, error: "invalid URL" }); return; }
  const python = readCfgCached().python_path || (process.platform === "win32" ? "python" : "python3");
  const child = execFile(python, [path.join(HERE, "runtime_lock.py"), "--update-enhance-provider", HERE], { timeout: 15000, windowsHide: true }, (error) => {
    if (error) { reply({ ok: false, error: "save failed; refresh settings" }); return; }
    for (const entries of enhanceInFlight.values()) for (const item of entries.values()) item.controller.abort();
    broadcastPluginState(); reply({ ok: true, provider: enhanceProviderView() });
  });
  child.stdin.on("error", () => {});
  child.stdin.end(JSON.stringify({ revision: req.revision, changes }));
}
function handlePromptEnhanceCancel(req, wc) {
  const entries = enhanceInFlight.get(wc);
  const entry = entries && entries.get(req.requestId);
  if (entry) {
    entries.delete(req.requestId);
    if (!entries.size) enhanceInFlight.delete(wc);
    if (entry.onDestroyed && typeof wc.removeListener === "function") wc.removeListener("destroyed", entry.onDestroyed);
    try { entry.controller.abort(); } catch (e) { LOG("prompt enhance cancel failed:", e.message); }
  }
}
/* 增强开关（⚙ 面板）：原子写 config.json 的 enhance_enabled（缺省开）。参照
 * setQuotaEnabled 同款事务与广播；失败回执让渲染端回滚勾选态。 */
async function setEnhanceEnabled(enabled, wc, requestId) {
  try {
    const { updateConfig } = require("./plugin-updater.cjs");
    await updateConfig(HERE, { enhance_enabled: enabled }, readCfgCached().python_path || (process.platform === "win32" ? "python" : "python3"));
    cfgCache = null;
    broadcastPluginState();
    deliverPluginRequest(wc, requestId, { ok: true });
  } catch (e) {
    LOG("enhance_enabled toggle failed:", e.message);
    deliverPluginRequest(wc, requestId, { ok: false, error: e.message });
  }
}

/* 渠道门控：Release 渠道取本渠道 Release；market（源码）渠道取注册仓库的同号 Release，
 * 响应带 verified:false 由浮层标注「参考/未核实」；local 无仓库身份回 unsupported-channel。 */
async function handleReleaseNotesRequest(req, wc) {
  const respond = (result) => deliverPluginRequest(wc, req.requestId, result);
  try {
    if (!releaseNotes) { respond({ ok: false, reason: "unsupported" }); return; }
    let channel = null;
    try { channel = require("./plugin-release.cjs").readChannel(app.getPath("home")); } catch (e) { channel = null; }
    // release 渠道取本渠道 Release；market（源码）渠道取注册仓库的**同号 Release** 作参考正文
    // （响应带 verified:false，浮层据此标注「未核实与本渠道一致」）；local 无仓库身份仍拒绝。
    if (!channel || channel.kind === "local" || !channel.repository) { respond({ ok: false, reason: "unsupported-channel" }); return; }
    const flavor = channel.flavor === "gitcode" ? "gitcode" : "github";
    const repository = channel.repository || "";
    const verified = channel.kind === "release";
    if (req.action === "release-notes-list") {
      const result = await releaseNotes.getList({ flavor, repository, force: req.force === true });
      respond(result.ok ? { ...result, verified } : result);
      return;
    }
    const version = typeof req.version === "string" ? req.version.slice(0, 32) : "";
    const result = await releaseNotes.getNotes({ flavor, repository, version, force: req.force === true });
    respond(result.ok ? { ...result, verified } : result);
  } catch (e) {
    LOG("release notes request failed:", e.message);
    respond({ ok: false, reason: "error", message: String((e && e.message) || e).slice(0, 300) });
  }
}

/* 逐问速率行开关（⚙ 面板）：原子写运行时 config.json 的 answer_rate_line（缺省=开启）。
   prompt-submit hook 每次提问时读同一文件——开关下一问即生效，无需重启客户端。 */
function broadcastPluginState() {
  const base = pluginUpdater ? pluginUpdater.status() : {};
  webContents.getAllWebContents().forEach((wc) => pushPluginState(wc, base));
}
function deliverPluginRequest(wc, requestId, result) {
  /* v244：返回已处理的 promise（true=渲染端已执行回调），relaunch 分支据此在回执送达后尽快 quit；
   * 其余调用方忽略返回值，行为不变。 */
  if (!wc || wc.isDestroyed() || !isLocalHostPage(wc) || typeof requestId !== "string" || requestId.length > 120) return Promise.resolve(false);
  const js = "window.__zusagePluginResult && window.__zusagePluginResult(" + JSON.stringify(Object.assign({ id: requestId }, result || {})) + ")";
  return wc.executeJavaScript(js, true).then(() => true).catch(() => false);
}
async function setAnswerRateLine(enabled, wc, requestId) {
  try {
    const { updateConfig } = require("./plugin-updater.cjs");
    await updateConfig(HERE, { answer_rate_line: enabled }, readCfgCached().python_path || (process.platform === "win32" ? "python" : "python3"));
    cfgCache = null;   // 写后置空，下一次 readCfgCached 立即重读（mtime 判变的双保险）
    broadcastPluginState();
    deliverPluginRequest(wc, requestId, { ok: true });
  } catch (e) {
    LOG("answer_rate_line toggle failed:", e.message);
    deliverPluginRequest(wc, requestId, { ok: false, error: e.message });
  }
}
/* 重启提醒开关（⚙ 面板，issue #139）：原子写运行时 config.json 的 restart_notice（缺省=开启）。
   v172 起该键只门控 ⚙ 红点（不再有任何会话文字出口）：写回后 broadcastPluginState() 即时生效，
   无需等新会话。 */
async function setRestartNotice(enabled, wc, requestId) {
  try {
    const { updateConfig } = require("./plugin-updater.cjs");
    await updateConfig(HERE, { restart_notice: enabled }, readCfgCached().python_path || (process.platform === "win32" ? "python" : "python3"));
    cfgCache = null;
    broadcastPluginState();
    deliverPluginRequest(wc, requestId, { ok: true });
  } catch (e) {
    LOG("restart_notice toggle failed:", e.message);
    deliverPluginRequest(wc, requestId, { ok: false, error: e.message });
  }
}
/* 项目自定义图标（issue #549）：运行目录 project-icons.json 的权威存储与受限动作。
 * 渲染端只经本段 4 个 action 读写；文件损坏/未来 schema 一律 fail-closed（保留原文件字节，
 * 写动作报 corrupt/unsupported-schema），绝不按空配置覆盖。身份=(host,id) 复合键（host 取
 * 宿主 data-project-host 原值，本地恒 "local"）；revision 全局单调递增，条件写按 entry.rev
 * 校验期望（防删除再创建 ABA：条目 rev 恒等于最近一次触碰时的全局 revision）。
 * 写路径：单进程队列串行 + 锁文件互斥（O_EXCL；锁 mtime 超时视为崩溃残留，核对后接管；
 * 只释放内容核对本进程的锁，绝不误删他人新鲜锁）。校验集是渲染分片登记库的紧凑副本
 * （lucide key 全集 + emoji 原串全集，无 path/文案），两处集合由登记库一致性测试逐键锁定。 */
const ZUPICO_FILE = "project-icons.json";
const ZUPICO_LIMIT = { entries: 4096, field: 256, bytes: 1024 * 1024, lockWaitMs: 4000, lockStaleMs: 30000 };
const ZUPICO_ICON_KEYS = new Set(["activity", "alarm-clock", "app-window", "apple", "archive", "at-sign", "atom", "bell", "bike", "binary", "blend", "blocks", "book", "bookmark", "bot", "box", "braces", "brain", "brain-circuit", "brain-cog", "briefcase", "brush", "bug", "bus", "cable", "calculator", "calendar-clock", "calendar-days", "camera", "car", "chart-bar", "chart-column", "chart-line", "chart-network", "chart-pie", "chart-scatter", "chart-spline", "check", "check-circle", "circle-help", "circuit-board", "clipboard-check", "clock", "cloud", "cloud-lightning", "cloud-rain", "code", "coffee", "compass", "contrast", "copy", "cpu", "crop", "crown", "database", "database-backup", "dna", "download", "eraser", "external-link", "file-code", "file-text", "film", "flag", "flame", "flask-conical", "flower-2", "folder", "folder-git", "folder-open", "folders", "frame", "gamepad-2", "gauge", "git-branch", "git-commit", "git-compare", "git-fork", "git-merge", "git-pull-request", "grid-2x2", "hammer", "hard-drive", "hash", "headphones", "heart", "highlighter", "history", "hourglass", "house", "image", "images", "inbox", "info", "key-round", "keyboard", "layers", "layout-grid", "leaf", "library", "lightbulb", "list-checks", "list-todo", "list-tree", "locate-fixed", "lock", "mail", "map", "megaphone", "message-square", "messages-square", "mic", "microscope", "monitor", "moon", "music", "notepad-text", "orbit", "package", "paint-bucket", "paintbrush", "palette", "panel-right", "paperclip", "pen", "pen-tool", "pencil", "percent", "pin", "pipette", "pizza", "plane", "plug", "plus", "power", "puzzle", "rabbit", "radar", "refresh-cw", "rocket", "ruler", "save", "scan", "scissors", "search", "send", "server", "settings", "shapes", "shield-alert", "shield-check", "ship", "sigma", "sliders-horizontal", "smartphone", "snowflake", "sparkle", "sparkles", "square-code", "square-function", "square-terminal", "stamp", "star", "sticky-note", "store", "sun", "swatch-book", "table", "target", "telescope", "terminal", "thumbs-up", "tree-pine", "trees", "trending-down", "trending-up", "triangle-alert", "type", "umbrella", "upload", "upload-cloud", "usb", "user-round", "utensils", "video", "wand-sparkles", "webhook", "wind", "workflow", "wrench", "x", "x-circle", "zap"]); /* ZUPICO-KEYS-GENERATED —— 登记库紧凑校验集（整行由生成脚本替换，勿手改） */
const ZUPICO_EMOJI_VALUES = new Set(["#️⃣", "*️⃣", "0️⃣", "1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣", "9️⃣", "‼️", "⌨️", "⏰", "⏱️", "⏸️", "▶️", "☎️", "☑️", "♟️", "♾️", "⚖️", "⚙️", "⚛️", "⚠️", "⚽", "⛏️", "⛔", "⛰️", "⛵", "⛺", "✂️", "✅", "✈️", "✉️", "✏️", "✔️", "✨", "❌", "❓", "❗", "❤️", "❤️‍🔥", "❤️‍🩹", "➕", "⭐", "⭕", "🀄", "🆕", "🆗", "🇦🇺", "🇧🇷", "🇨🇦", "🇨🇳", "🇩🇪", "🇫🇷", "🇬🇧", "🇮🇳", "🇯🇵", "🇰🇷", "🇲🇽", "🇷🇺", "🇸🇬", "🇺🇸", "🌃", "🌅", "🌋", "🎁", "🎉", "🎙️", "🎚️", "🎛️", "🎞️", "🎤", "🎥", "🎧", "🎨", "🎬", "🎲", "🎵", "🎶", "🎼", "🏀", "🏃", "🏆", "🏍️", "🏎️", "🏔️", "🏕️", "🏖️", "🏗️", "🏝️", "🏠", "🏡", "🏢", "🏭", "🏰", "🏷️", "👁️", "👍", "👍🏻", "👍🏼", "👍🏽", "👍🏾", "👍🏿", "👨‍👩‍👧‍👦", "👩‍💻", "👮‍♀️", "👾", "💎", "💔", "💖", "💙", "💚", "💡", "💯", "💰", "💱", "💳", "💴", "💵", "💶", "💷", "💹", "💻", "💼", "💾", "📁", "📂", "📄", "📅", "📈", "📉", "📊", "📋", "📍", "📎", "📏", "📐", "📑", "📒", "📓", "📕", "📖", "📗", "📘", "📙", "📚", "📝", "📞", "📟", "📡", "📤", "📥", "📦", "📧", "📨", "📩", "📭", "📮", "📱", "📷", "📸", "📹", "📻", "📼", "🔁", "🔋", "🔌", "🔐", "🔑", "🔒", "🔔", "🔖", "🔗", "🔢", "🔧", "🔨", "🔩", "🔬", "🔭", "🔮", "🕵️‍♂️", "🕹️", "🖇️", "🖊️", "🖋️", "🖌️", "🖥️", "🖨️", "🖱️", "🖼️", "🗂️", "🗃️", "🗄️", "🗑️", "🗒️", "🗜️", "🗣️", "🗺️", "🗻", "🚀", "🚁", "🚂", "🚆", "🚇", "🚌", "🚑", "🚒", "🚕", "🚗", "🚚", "🚜", "🚢", "🚨", "🚫", "🚲", "🛠️", "🛡️", "🛫", "🛬", "🛰️", "🛵", "🛸", "🤖", "🥇", "🦾", "🧑‍⚕️", "🧑‍⚖️", "🧑‍🎨", "🧑‍🏫", "🧑‍💻", "🧑‍🔬", "🧑‍🚀", "🧑‍🤝‍🧑", "🧘", "🧠", "🧪", "🧬", "🧭", "🧮", "🧰", "🧲", "🧵", "🧶", "🧷", "🧾", "🪄", "🪙", "🪛", "🪞", "🪟", "🪡"]); /* ZUPICO-EMOJI-GENERATED —— 同上 */
function zupicoValidHostId(s) {
  return typeof s === "string" && s.length > 0 && s.length <= ZUPICO_LIMIT.field && !/[\u0000-\u001f\u007f]/.test(s);
}
function zupicoValidIcon(v) {
  if (typeof v !== "string" || v.length === 0 || v.length > ZUPICO_LIMIT.field) return false;
  if (ZUPICO_EMOJI_VALUES.has(v)) return true;
  return /^lucide:[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v) && ZUPICO_ICON_KEYS.has(v.slice(7));
}
/* 读 + 结构校验。缺文件=空配置（enabled=true、零条目，不强制创建）；条目形状非法=corrupt；
 * schemaVersion≠1 或根出现未知键=unsupported-schema（可能来自更新版本，保留原件不降级覆写）。
 * 重复 (host,id) 条目取最后一条；条目键必须恰为白名单四键（防污染键/未来键混入）。 */
function zupicoReadState() {
  const bad = (state) => ({ state, enabled: false, revision: 0, entries: [] });
  let text = null;
  try {
    text = fs.readFileSync(path.join(HERE, ZUPICO_FILE), "utf8");
  } catch (e) {
    /* 仅 ENOENT=「文件不存在」按空配置；其余读失败（Windows EBUSY/杀软占用、EACCES…）
     * 一律 fail-closed 按 corrupt——若当空配置继续，锁内写会用 rename 覆盖真实文件清掉
     * 全部既有条目（R1 审查 B-MAJOR2）。 */
    if (e && e.code === "ENOENT") return { state: "ok", enabled: true, revision: 0, entries: [] };
    LOG("project icons read failed:", e && e.message);
    return bad("corrupt");
  }
  if (text == null) return { state: "ok", enabled: true, revision: 0, entries: [] };
  if (text.length > ZUPICO_LIMIT.bytes) return bad("corrupt");
  let raw;
  try { raw = JSON.parse(text); } catch (e) { return bad("corrupt"); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return bad("corrupt");
  if (raw.schemaVersion !== 1) return bad("unsupported-schema");
  const rootKeys = Object.keys(raw);
  if (rootKeys.length !== 4 || !rootKeys.includes("schemaVersion") || !rootKeys.includes("revision")
    || !rootKeys.includes("enabled") || !rootKeys.includes("entries")) return bad("unsupported-schema");
  if (typeof raw.enabled !== "boolean" || !Number.isInteger(raw.revision) || raw.revision < 0
    || !Array.isArray(raw.entries)) return bad("corrupt");
  const seen = new Map();
  for (const e of raw.entries) {
    if (!e || typeof e !== "object" || Array.isArray(e)) return bad("corrupt");
    const ks = Object.keys(e);
    if (ks.length !== 4 || !ks.includes("host") || !ks.includes("id") || !ks.includes("icon") || !ks.includes("rev")) return bad("corrupt");
    if (!zupicoValidHostId(e.host) || !zupicoValidHostId(e.id) || !zupicoValidIcon(e.icon)
      || !Number.isInteger(e.rev) || e.rev < 0 || e.rev > raw.revision) return bad("corrupt");
    seen.set(JSON.stringify([e.host, e.id]), { host: e.host, id: e.id, icon: e.icon, rev: e.rev });
  }
  return { state: "ok", enabled: raw.enabled, revision: raw.revision, entries: Array.from(seen.values()) };
}
function zupicoView() {
  const st = zupicoReadState();
  return { gen: st.revision, state: st.state, enabled: st.enabled, revision: st.revision, entries: st.entries };
}
function zupicoSerialize(enabled, revision, entries) {
  return JSON.stringify({ schemaVersion: 1, revision, enabled, entries: entries.map((e) => ({ host: e.host, id: e.id, icon: e.icon, rev: e.rev })) }, null, 2) + "\n";
}
function zupicoWriteFile(enabled, revision, entries) {
  const file = path.join(HERE, ZUPICO_FILE);
  const text = zupicoSerialize(enabled, revision, entries);
  if (Buffer.byteLength(text, "utf8") > ZUPICO_LIMIT.bytes) return false;
  try {   // 清理崩溃残留的临时文件（仅限本文件前缀，best effort）
    for (const name of fs.readdirSync(HERE)) {
      if (name.indexOf(ZUPICO_FILE + ".tmp.") === 0) { try { fs.unlinkSync(path.join(HERE, name)); } catch (e) { } }
    }
  } catch (e) { }
  const tmp = file + ".tmp." + process.pid;
  try {
    fs.writeFileSync(tmp, text, "utf8");
    fs.renameSync(tmp, file);
    return true;
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) { }
    return false;
  }
}
const zupicoSleep = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); if (t && typeof t.unref === "function") t.unref(); });
/* 条件写：单进程队列串行 + 锁内重读最新文件再判定（不信任锁外读到的状态）。 */
let zupicoQueue = Promise.resolve();
function zupicoEnqueue(op) {
  const run = zupicoQueue.then(() => zupicoApply(op));
  zupicoQueue = run.then(() => { }, () => { });
  return run;
}
async function zupicoApply(op) {
  const lockPath = path.join(HERE, ZUPICO_FILE + ".lock");
  const marker = JSON.stringify({ pid: process.pid, ts: Date.now() });
  let locked = false;
  for (let i = 0; i < 40 && !locked; i++) {   // 有界等待 ≈4s；仍拿不到按 busy 返回，由调用方提示重试
    try {
      const fd = fs.openSync(lockPath, "wx");
      try { fs.writeFileSync(fd, marker); } finally { fs.closeSync(fd); }
      locked = true;
    } catch (e) {
      if (e.code !== "EEXIST") { LOG("project icons lock failed:", e.message); return { error: "io_error" }; }
      /* 接管判据=锁主人已死（kill(pid,0) ESRCH）或锁龄超 30s 天花板。只有年龄判据会把
       * 活写者的锁在有界等待里「等老」误接管（等待 4s > 阈值 3s 实测复现），pid 存活
       * 检查是主判据、年龄只兜进程清单不可得的场景。 */
      let stale = false;
      try {
        const owner = JSON.parse(fs.readFileSync(lockPath, "utf8"));
        const age = Date.now() - fs.statSync(lockPath).mtimeMs;
        let alive = true;
        if (typeof process.kill === "function" && Number.isFinite(owner.pid)) {
          try { process.kill(owner.pid, 0); alive = true; } catch (e4) { alive = e4 && e4.code === "EPERM"; }
        }
        stale = !alive || age > ZUPICO_LIMIT.lockStaleMs;
      } catch (e2) { }
      if (stale) {   // 崩溃残留接管：rename 原子覆盖死主锁；活主锁与 30s 内锁绝不覆盖
        try {
          const tmp = lockPath + ".tmp." + process.pid;
          fs.writeFileSync(tmp, marker);
          fs.renameSync(tmp, lockPath);
          /* 获取后核验（R1 审查 B-MAJOR3）：两个竞争等待者可先后 rename 同一把死锁，
           * 后写者覆盖前者的标记——锁内容不是自己的标记说明已被他人接管，回退继续重试，
           * 不进临界区（否则双持锁并发读改写，最后落盘者胜，丢对方的更新）。 */
          if (fs.readFileSync(lockPath, "utf8") === marker) locked = true;
        } catch (e3) { /* 覆盖失败再走普通重试 */ }
      }
    }
    if (!locked) await zupicoSleep(100);
  }
  if (!locked) return { error: "busy" };
  try {
    const st = zupicoReadState();
    if (st.state !== "ok") return { error: st.state === "unsupported-schema" ? "unsupported-schema" : "corrupt" };
    /* 禁用态写门（R1 审查 A-MIN3/B-MAJOR1，规格 §3.2）：set/reset 一律 disabled 拒绝，
     * 只有 enable 动作自身不受门控（否则关不掉也开不了）。锁内读取的 enabled 是提交
     * 时刻真值，防「渲染端拿到旧快照、关闭窗口里残留的写」竞态。 */
    if (op.kind !== "enable" && !st.enabled) return { error: "disabled" };
    if (op.kind === "enable") {
      if (op.expectedRevision !== st.revision) return { error: "conflict" };
      if (op.enabled === st.enabled) return { ok: true, revision: st.revision, noop: true };
      if (!zupicoWriteFile(op.enabled, st.revision + 1, st.entries)) return { error: "io_error" };
      return { ok: true, revision: st.revision + 1 };
    }
    const key = JSON.stringify([op.host, op.id]);
    const idx = st.entries.findIndex((e) => JSON.stringify([e.host, e.id]) === key);
    if (op.kind === "reset" && idx < 0) {
      if (op.expectedRev !== null) return { error: "conflict" };
      return { ok: true, revision: st.revision, noop: true };   // 复位不存在的映射=no-op，不因此落盘
    }
    if (op.kind === "set" && idx < 0 && op.expectedRev !== null) return { error: "conflict" };
    if (idx >= 0 && st.entries[idx].rev !== op.expectedRev) return { error: "conflict" };
    const entries = st.entries.slice();
    let entryOut = null;
    if (op.kind === "reset") entries.splice(idx, 1);
    else {
      if (idx < 0 && entries.length >= ZUPICO_LIMIT.entries) return { error: "limit" };
      entryOut = { host: op.host, id: op.id, icon: op.icon, rev: st.revision + 1 };
      if (idx >= 0) entries[idx] = entryOut; else entries.push(entryOut);
    }
    if (!zupicoWriteFile(st.enabled, st.revision + 1, entries)) return { error: "io_error" };
    return { ok: true, revision: st.revision + 1, entry: entryOut };
  } finally {
    try {   // 所有权核对后释放：锁内容是本进程标记才 unlink；崩溃残留留给下次接管
      if (fs.readFileSync(lockPath, "utf8") === marker) fs.unlinkSync(lockPath);
    } catch (e) { }
  }
}
function zupicoBroadcast() {
  const js = "window.__zusageProjectIcons && window.__zusageProjectIcons(" + JSON.stringify(zupicoView()) + ")";
  for (const wc of webContents.getAllWebContents()) {
    if (!isMainWindowState(wc) || wc.isDestroyed() || !isLocalHostPage(wc)) continue;
    wc.executeJavaScript(js, true).catch(() => { });
  }
}
const ZUPICO_REQ_KEYS = {
  "project-icons-read": new Set(["action", "requestId"]),
  "project-icon-set": new Set(["action", "requestId", "host", "id", "icon", "expectedRev"]),
  "project-icon-reset": new Set(["action", "requestId", "host", "id", "expectedRev"]),
  "project-icons-enable": new Set(["action", "requestId", "enabled", "expectedRevision"]),
};
async function handleProjectIconsRequest(req, wc) {
  const requestId = typeof req.requestId === "string" ? req.requestId : "";
  const respond = (result) => deliverPluginRequest(wc, requestId, result);
  const fail = (error) => respond({ ok: false, error });
  try {
    /* 载荷键集严格白名单（规格 §4「无多余键」；action/requestId 是泵传输层字段）：未知键
     * 按 invalid 拒绝，防未来字段静默漂移与拼凑载荷。 */
    const allowed = ZUPICO_REQ_KEYS[req.action];
    if (!allowed) { fail("invalid"); return; }
    const rk = Object.keys(req);
    for (let i = 0; i < rk.length; i++) {
      if (!allowed.has(rk[i])) { fail("invalid"); return; }
    }
    if (req.action === "project-icons-read") {
      const st = zupicoReadState();
      respond({ ok: true, protocol: 1, enabled: st.enabled, revision: st.revision, entries: st.entries, state: st.state });
      return;
    }
    if (req.action === "project-icons-enable") {
      if (typeof req.enabled !== "boolean" || !Number.isInteger(req.expectedRevision) || req.expectedRevision < 0) { fail("invalid"); return; }
      const r = await zupicoEnqueue({ kind: "enable", enabled: req.enabled, expectedRevision: req.expectedRevision });
      if (r.error) { fail(r.error); return; }
      zupicoBroadcast();
      respond({ ok: true, revision: r.revision, enabled: req.enabled });
      return;
    }
    if (!zupicoValidHostId(req.host) || !zupicoValidHostId(req.id)) { fail("invalid"); return; }
    const expectedRev = req.expectedRev == null ? null : req.expectedRev;   // 仅 null/undefined 视为「期望无条目」
    if (expectedRev !== null && (!Number.isInteger(expectedRev) || expectedRev < 0)) { fail("invalid"); return; }
    if (req.action === "project-icon-set") {
      if (!zupicoValidIcon(req.icon)) { fail("invalid"); return; }
      const r = await zupicoEnqueue({ kind: "set", host: req.host, id: req.id, icon: req.icon, expectedRev });
      if (r.error) { fail(r.error); return; }
      zupicoBroadcast();
      respond({ ok: true, revision: r.revision, entry: r.entry || null });
      return;
    }
    if (req.action === "project-icon-reset") {
      const r = await zupicoEnqueue({ kind: "reset", host: req.host, id: req.id, expectedRev });
      if (r.error) { fail(r.error); return; }
      zupicoBroadcast();
      respond({ ok: true, revision: r.revision });
      return;
    }
    fail("invalid");
  } catch (e) {
    LOG("project icons request failed:", e && e.message);
    fail("io_error");
  }
}
/* 阶段 3 源配置：quota-secrets.json（运行目录 0600，凭据只进此文件，不进 config.json/日志/诊断）。
 * 同目录原子替换（tmp+rename），字段白名单防任意键；写入后 credentialsChanged 解冻重读。 */
const QUOTA_SECRET_FIELDS = new Set(["apiKey", "cookie", "token", "accessKeyId", "secretAccessKey", "baseUrl", "planCredits", "planStart", "region", "modelPatterns"]);
function readQuotaSecrets() {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(HERE, "quota-secrets.json"), "utf8"));
    return d && typeof d === "object" && d.sources && typeof d.sources === "object" ? d : { sources: {} };
  } catch (e) { return { sources: {} }; }
}
function writeQuotaSecrets(mutate) {
  const d = readQuotaSecrets();
  mutate(d.sources);
  const file = path.join(HERE, "quota-secrets.json");
  const tmp = file + ".tmp";
  try {
    fs.writeFileSync(tmp, JSON.stringify(d, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, file);
    try { fs.chmodSync(file, 0o600); } catch (e2) { /* Windows/权限失败忽略：tmp 已按 0600 创建 */ }
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) { }
    const error = new Error("Unable to save quota settings");
    error.code = "quota_secrets_write_failed";
    throw error;
  }
  if (quotaClient) {
    quotaClient.credentialsChanged();
    if (quotaDataEnabled()) {
      quotaClient.tick();   // 总开关关闭时不触发联网（与手动刷新同口径）
      const withQuota = Object.assign({}, quotaPushBase(), { quota: quotaClient.view() });
      for (const wc of webContents.getAllWebContents()) pushOnce(wc, withQuota);
    }
  }
  broadcastPluginState();   // 面板状态无论开关都要刷新（写入结果回显）
}
function handleQuotaSourceRequest(req, wc) {
  const id = String(req.id || "");
  const requestId = req.requestId;
  const respond = (result) => deliverPluginRequest(wc, requestId, result);
  if (!id || !/^[a-z][a-z0-9-]{0,31}$/.test(id)) { respond({ ok: false, error: "invalid source" }); return; }
  if (req.action === "quota-src-refresh") {
    if (!quotaClient || !quotaEnabled()) { respond({ ok: false, error: "quota refresh unavailable" }); return; }
    if (!quotaClient.refreshSource(id)) { respond({ ok: false, error: "query already running or unavailable" }); return; }
    respond({ ok: true, pending: true });
    return;
  }
  try {
    if (req.action === "quota-src" && typeof req.enabled === "boolean") {
      writeQuotaSecrets((sec) => { sec[id] = Object.assign({}, sec[id] || {}, { enabled: req.enabled }); });
      respond({ ok: true });
      return;
    }
    if (req.action === "quota-src-key") {
      const field = String(req.field || "");
      if (!QUOTA_SECRET_FIELDS.has(field)) { respond({ ok: false, error: "invalid field" }); return; }
      const value = req.value == null ? "" : String(req.value).slice(0, 4096);
      writeQuotaSecrets((sec) => {
        sec[id] = Object.assign({}, sec[id] || {});
        /* 千问 token 手填/清空时，把设备码登录写入的 tokenExpiresAt 与 account 一并清掉：
         * 残留的到期时间会让之后手填的有效 token 被判「登录态已过」→ 未配置（面板也写不到
         * 这两个字段，用户无法自救）；「清空」即退出登录，邮箱不该留下。 */
        if (id === "qianwen" && field === "token") { delete sec[id].tokenExpiresAt; delete sec[id].account; }
        const isCred = field === "apiKey" || field === "cookie" || field === "token" || field === "secretAccessKey";
        if (value === "" && (isCred || field === "modelPatterns")) { delete sec[id][field]; return; }
        if (field === "planCredits") { if (value === "") delete sec[id][field]; else sec[id][field] = Number(value) || 0; }
        else if (field === "planStart" || field === "region" || field === "baseUrl") { if (value === "") delete sec[id][field]; else sec[id][field] = value; }
        else if (field === "modelPatterns") {
          try { const parsed = JSON.parse(value); if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) sec[id][field] = parsed; } catch (e) { /* 非法 JSON 忽略，保持字段原值 */ }
        }
        else sec[id][field] = value;
      });
      respond({ ok: true });
    }
  } catch (e) {
    LOG("quota source update failed");
    respond({ ok: false, error: "Unable to save quota settings" });
  }
}
/* issue #399 千问设备码登录（⚙ 面板「登录」按钮）：start 起流并回授权页 URL（渲染端走
 * openExternal 打开），渲染端每 2s 轮询 state 直至 done/failed；cancel 清理在途流。
 * 热换竞窗守卫：quotaClient 为 null（dispose 在途）时按不可用回执，不碰旧实例。 */
function handleQianwenSigninRequest(req, wc) {
  const respond = (result) => deliverPluginRequest(wc, req.requestId, result);
  const client = quotaClient;
  if (!client || typeof client.qianwenSignInStart !== "function") { respond({ ok: false, error: "restart required" }); return; }
  /* 总开关关闭时只挡发起：state 是纯本地读，关开关那一刻设置页的轮询还要靠它收到 idle（显示
   * 「登录已取消」）才能收尾；cancel 同为纯本地操作一并放行（当前渲染端没有取消入口，保留给 IPC 对称） */
  if (req.action === "quota-qianwen-signin" && !quotaEnabled()) { respond({ ok: false, error: "quota disabled" }); return; }
  try {
    if (req.action === "quota-qianwen-signin") {
      client.qianwenSignInStart().then((r) => respond(r), (e) => respond({ ok: false, error: String((e && e.message) || e).slice(0, 120) }));
    } else if (req.action === "quota-qianwen-signin-state") {
      respond(client.qianwenSignInState());
    } else if (req.action === "quota-qianwen-signin-cancel") {
      client.qianwenSignInCancel();
      respond({ ok: true });
    }
  } catch (e) {
    LOG("qianwen sign-in request failed:", e && e.message);
    respond({ ok: false, error: "sign-in unavailable" });
  }
}
/* 套餐额度开关（⚙ 面板）：原子写 config.json 的 quota_enabled（v111 起缺省开）。开启即刻 tick
 * 一次（结算后经 onUpdate 补推）；关闭后 handlePayload 不再 tick/附加，chip 随之隐藏。 */
async function setQuotaEnabled(enabled, wc, requestId) {
  try {
    const { updateConfig } = require("./plugin-updater.cjs");
    await updateConfig(HERE, { quota_enabled: enabled }, readCfgCached().python_path || (process.platform === "win32" ? "python" : "python3"));
    cfgCache = null;
    broadcastPluginState();
    /* 关额度即中止在途的千问设备码登录：否则轮询会继续打到 t.qianwenai.com 直到 deadline，
     * 完成后仍把 token 写进 quota-secrets.json（用户刚关掉的功能不该再联网落凭据） */
    if (!enabled && quotaClient && typeof quotaClient.qianwenSignInCancel === "function") {
      try { quotaClient.qianwenSignInCancel(); } catch (e) { LOG("qianwen sign-in cancel failed:", e && e.message); }
    }
    if (enabled && quotaClient) syncQuotaProviders();
    deliverPluginRequest(wc, requestId, { ok: true });
  } catch (e) {
    LOG("quota_enabled toggle failed:", e.message);
    deliverPluginRequest(wc, requestId, { ok: false, error: e.message });
  }
}
/* v135 重置卡徽标开关（⚙ 面板）：原子写 config.json 的 reset_badge_enabled（缺省开）。
 * 与 quota_enabled 独立——额度关 + 本开关开时仍解密凭据仅查 reset/status。 */
async function setResetBadgeEnabled(enabled, wc, requestId) {
  try {
    const { updateConfig } = require("./plugin-updater.cjs");
    await updateConfig(HERE, { reset_badge_enabled: enabled }, readCfgCached().python_path || (process.platform === "win32" ? "python" : "python3"));
    cfgCache = null;
    broadcastPluginState();
    if (enabled && quotaClient) quotaClient.tick();
    deliverPluginRequest(wc, requestId, { ok: true });
  } catch (e) {
    LOG("reset_badge_enabled toggle failed:", e.message);
    deliverPluginRequest(wc, requestId, { ok: false, error: e.message });
  }
}
/* 侧边栏「上下文洞察」入口开关（⚙ 面板）：原子写 config.json 的 insights_entry_enabled（缺省开）。
 * 扩展进程监听运行目录的 config.json，写入后自行重打 nav.primary 条目的可见性，这里不用通知它。 */
async function setInsightsEntryEnabled(enabled, wc, requestId) {
  try {
    const { updateConfig } = require("./plugin-updater.cjs");
    await updateConfig(HERE, { insights_entry_enabled: enabled }, readCfgCached().python_path || (process.platform === "win32" ? "python" : "python3"));
    cfgCache = null;
    broadcastPluginState();
    deliverPluginRequest(wc, requestId, { ok: true });
  } catch (e) {
    LOG("insights_entry_enabled toggle failed:", e.message);
    deliverPluginRequest(wc, requestId, { ok: false, error: e.message });
  }
}
/* 套餐额度消耗明细（specs/quota-usage-details.md）：quota-detail-* 前缀动作的唯一冷接线。
   - prefs：配置事务写 config.json（只合并传入的键）；
   - local：本机调用记录——这里直接起一次性只读 Python（zusage.py tool-usage），额度客户端受
     结构锁约束不得自带子进程 / 网络模块；请求体只挑白名单键、单个 JSON 位置参数（无 shell）、
     上限 4KB，枚举与范围由 Python 严格校验；同窗允许多条在途（每窗上限见 QUOTA_DETAIL_LOCAL_MAX：
     概览 / 会话分析 / 记录页各自同时发 2–3 条），超限才终止最早的一条并回 busy；
   - 其余：转交可热换额度客户端的 detailRequest（旧热模块没有该方法时如实回 restart_required）。
   本机统计开关关闭时不查库；结果只回请求所属窗口，不进全局快照 / 日志 / 中继。 */
const QUOTA_DETAIL_LOCAL_KEYS = ["kind", "view", "fromMs", "toMs", "q", "category", "status", "agent", "session", "project", "official", "limit", "cursor", "dim", "merge", "offset", "rankLimit"];
/* 每窗在途上限。原先「同窗只许一条、新查询顶掉旧的」会让同一页面并发的另一条查询永远不回包
   * （2026-12-01 真实数据实测：概览页的本机汇总被趋势查询顶掉，会话分析的两个 KPI 显示为空）。
   * 本机查询通常零点几秒即回，正常使用到不了上限；查询变慢（大库、锁等待）时连续切换筛选可能到上限——
   * 被终止的最早一条多半是已切走的旧筛选（渲染端按令牌丢弃），回 busy、界面写明原因。 */
const QUOTA_DETAIL_LOCAL_MAX = 6;
const quotaDetailLocalInflight = new Map();   // wc.id → Map(requestId → 在途子进程)
async function handleQuotaDetailRequest(req, wc) {
  const sub = String(req.action).slice("quota-detail-".length);
  if (sub === "prefs") return setQuotaDetailPrefs(req, wc, req.requestId);
  if (sub === "local") return quotaDetailLocal(req, wc);
  /* quota_enabled 的门控在控制器内按动作判定（caps / 快照列表不联网，额度总开关关时照常） */
  if (!quotaClient || typeof quotaClient.detailRequest !== "function") {
    return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "restart_required" });
  }
  let result;
  try { result = await quotaClient.detailRequest(req); } catch (e) { result = { ok: false, status: "unavailable", reason: "internal" }; }
  return deliverPluginRequest(wc, req.requestId, result);
}
async function setQuotaDetailPrefs(req, wc, requestId) {
  const patch = {};
  for (const key of ["tool", "mcp", "local", "compare", "snapshot"]) {
    if (req[key] === undefined) continue;
    if (typeof req[key] !== "boolean") return deliverPluginRequest(wc, requestId, { ok: false, error: "invalid " + key });
    patch["quota_detail_" + key] = req[key];
  }
  if (req.retentionDays !== undefined) {
    const days = req.retentionDays;
    if (days !== 30 && days !== 90 && days !== 180) return deliverPluginRequest(wc, requestId, { ok: false, error: "invalid retentionDays" });
    patch.quota_detail_retention_days = days;
  }
  if (req.cacheMinutes !== undefined) {
    const mins = req.cacheMinutes;
    if (mins !== 5 && mins !== 10 && mins !== 30) return deliverPluginRequest(wc, requestId, { ok: false, error: "invalid cacheMinutes" });
    patch.quota_detail_cache_min = mins;
  }
  if (!Object.keys(patch).length) return deliverPluginRequest(wc, requestId, { ok: true, prefs: quotaDetailPrefs() });   // 没有可写键：不碰 config.json
  try {
    const { updateConfig } = require("./plugin-updater.cjs");
    await updateConfig(HERE, patch, readCfgCached().python_path);
    cfgCache = null;
    broadcastPluginState();
    deliverPluginRequest(wc, requestId, { ok: true, prefs: quotaDetailPrefs() });
  } catch (e) {
    LOG("quota detail prefs failed:", e.message);
    deliverPluginRequest(wc, requestId, { ok: false, error: "config write failed" });
  }
}
async function quotaDetailLocal(req, wc) {
  const payload = { v: 1 };
  for (const key of QUOTA_DETAIL_LOCAL_KEYS) if (req[key] !== undefined) payload[key] = req[key];
  let arg = "";
  try { arg = JSON.stringify(payload); } catch (e) { arg = ""; }
  if (!arg || arg.length > 4096) return deliverPluginRequest(wc, req.requestId, { ok: false, status: "bad_request", reason: "bad_request" });
  if (!quotaDetailPrefs().local) return deliverPluginRequest(wc, req.requestId, { ok: true, status: "disabled", reason: "local_disabled" });
  let inflight = quotaDetailLocalInflight.get(wc.id);
  if (!inflight) { inflight = new Map(); quotaDetailLocalInflight.set(wc.id, inflight); }
  while (inflight.size >= QUOTA_DETAIL_LOCAL_MAX) {   // 到上限：终止最早的一条，并如实回 busy（不留永久加载）
    const oldestId = inflight.keys().next().value, oldest = inflight.get(oldestId);
    inflight.delete(oldestId);
    oldest.__zuQdSuperseded = true;
    try { oldest.kill(); } catch (e) { }
    deliverPluginRequest(wc, oldestId, { ok: false, status: "unavailable", reason: "busy" });
  }
  const key = req.requestId;
  let py;
  try { py = spawn(readCfgCached().python_path, ["-B", ZUSAGE, "tool-usage", arg], { windowsHide: true }); }
  catch (e) {
    if (!inflight.size) quotaDetailLocalInflight.delete(wc.id);
    return deliverPluginRequest(wc, key, { ok: false, status: "unavailable", reason: "spawn_failed" });
  }
  inflight.set(key, py);
  let finished = false;
  const chunks = []; let size = 0;
  const release = () => {   // 只摘自己那一项；窗内没有在途了再把窗摘掉
    if (inflight.get(key) === py) inflight.delete(key);
    if (!inflight.size && quotaDetailLocalInflight.get(wc.id) === inflight) quotaDetailLocalInflight.delete(wc.id);
  };
  const finish = (result) => {
    if (finished) return;
    if (py.__zuQdSuperseded) return abandon();   // 已被终止的那条不回第二次：超限终止时已回过 busy，窗口销毁时不回（error / 超时兜底也走这里）
    finished = true;
    clearTimeout(killTimer);
    release();
    deliverPluginRequest(wc, key, result);
  };
  const abandon = () => {   // 只收尾不回包：窗口已销毁；或因超限被终止（终止时已经回过 busy）
    if (finished) return;
    finished = true;
    clearTimeout(killTimer);
    release();
  };
  const killTimer = setTimeout(() => { try { py.kill(); } catch (e) { } finish({ ok: false, status: "unavailable", reason: "timeout" }); }, 20000);
  if (killTimer && typeof killTimer.unref === "function") killTimer.unref();
  py.stdout.on("data", (d) => { size += d.length; if (size <= 4 * 1024 * 1024) chunks.push(d); });
  py.stderr.on("data", () => { });   // 只排空：诊断信息不进回包
  py.on("error", () => finish({ ok: false, status: "unavailable", reason: "spawn_failed" }));
  py.on("close", (code) => {
    if (py.__zuQdSuperseded || (typeof wc.isDestroyed === "function" && wc.isDestroyed())) return abandon();
    if (size > 4 * 1024 * 1024) return finish({ ok: false, status: "unavailable", reason: "too_large" });
    let parsed = null;
    try {
      const text = Buffer.concat(chunks).toString("utf8");
      const nl = text.indexOf("\n");
      parsed = JSON.parse(nl >= 0 ? text.slice(0, nl) : text);
    } catch (e) { parsed = null; }
    if (code !== 0 || !parsed || typeof parsed !== "object" || parsed.v !== 1 || typeof parsed.ok !== "boolean") {
      return finish({ ok: false, status: "unavailable", reason: "bad_output" });
    }
    /* 本机数据是设备口径，不随账号走；仍盖当前账号代际，渲染端对整份弹框用同一套「旧代际回包丢弃」规则。
     * 方向性：子进程运行期间额度客户端若热换，这里取到的是新实例的代际——只会让渲染端多重取一次，不会留下别的账号的数据 */
    let ep;
    try { ep = quotaClient && typeof quotaClient.detailEpoch === "function" ? quotaClient.detailEpoch() : undefined; } catch (e) { ep = undefined; }
    finish(typeof ep === "number" ? Object.assign({}, parsed, { epoch: ep }) : parsed);
  });
}
/* 移动端推送开关：锁内只合并 enabled；关闭时撤销代际、回收中继查询，不干预宿主远控。 */
async function setMobileRelayEnabled(enabled, wc, requestId) {
  try {
    const { updateConfig } = require("./plugin-updater.cjs");
    await updateConfig(HERE, {}, readCfgCached().python_path, undefined, { mobile_relay: { enabled } });
    cfgCache = null;
    const saved = readCfgCached().mobile_relay;
    if (!saved || typeof saved !== "object" || Array.isArray(saved) || saved.enabled !== enabled) {
      throw new Error("mobile_relay configuration was not saved; update or restart the desktop plugin");
    }
    mobileDiscovery++;
    revokeMobileTarget();
    if (!mobileEnabled() && mobileRelay && typeof mobileRelay.disable === "function") mobileRelay.disable();
    broadcastPluginState();
    deliverPluginRequest(wc, requestId, { ok: true, mobileRelayEnabled: mobileEnabled() });
  } catch (e) {
    LOG("mobile_relay toggle failed:", e.message);
    deliverPluginRequest(wc, requestId, { ok: false, error: e.message });
  }
}
/* v179 自动压缩阈值开关（⚙ 面板）：写 config.json 的 auto_compact_patch（v188 起缺省开，显式 false 关闭），
 * 并即时打补丁/还原引擎——引擎子进程下次 spawn 起用，无需改 asar。 */
async function setAutoCompactPatch(enabled, wc, requestId) {
  try {
    const { updateConfig } = require("./plugin-updater.cjs");
    await updateConfig(HERE, { auto_compact_patch: enabled }, readCfgCached().python_path || (process.platform === "win32" ? "python" : "python3"));
    cfgCache = null;
    if (enginePatcher) { if (enabled) enginePatcher.ensure(); else enginePatcher.restore(); }
    broadcastPluginState();
    deliverPluginRequest(wc, requestId, { ok: true, enginePatch: enginePatcher ? enginePatcher.status() : null });
  } catch (e) {
    LOG("auto_compact_patch toggle failed:", e.message);
    deliverPluginRequest(wc, requestId, { ok: false, error: e.message });
  }
}
/* v179 阈值数值（⚙ 面板）：白名单归一后写运行目录 autocompact.json。引擎 hook
 * 每轮决策读该文件——写完下一轮即生效，无需重启。 */
function handleAutoCompactConfig(req, wc) {
  const respond = (result) => deliverPluginRequest(wc, req.requestId, result);
  if (!enginePatcher) { respond({ ok: false, error: "engine patcher unavailable; fully restart ZCode to load it" }); return; }
  try {
    const config = enginePatcher.writeConfig(String(req.mode || ""), req.value);
    broadcastPluginState();
    respond({ ok: true, config });
  } catch (e) {
    respond({ ok: false, error: e.message });
  }
}
/* 确定性历史行的数据库富文本（v75）：渲染端只从 turn 容器拿到 DOM turn id，
 * 桥接数据里没有首字延迟/分段/峰值/累计等字段，拼不出模型时代那行统计；这里按
 * turn 身份一次性查库（token_rate.py --turn --session --turn-id，纯文本），把结果
 * 推回请求它的那个渲染进程。用一次性 spawn 而非常驻泵：这是低频（每个完成的轮次
 * 至多几次重试）、与主数据泵完全并行的旁路查询，不能占用泵的 stdin 行协议。
 * 查不到（数据库还没追上）时回推空串，渲染端据此限流重试。 */
/* 确定性历史行的富文本旁路查询：桥接数据里没有首字延迟/分段/峰值/累计等字段，拼不出
 * 模型时代那行统计；数据库的 turn_id（turn_<uuid>）和渲染器投影的 turnId/productTurnId
 * （msg_<uuid>，DOM data-turn-id 同源）是两套互不相通的标识，前端没有、也查不到后者
 * 对应的数据库主键——不能按显式 turn-id 查库。改为复用 Hook 原本依赖的 --current 时间戳
 * 推断路径（token_rate.py 按 session 记录的"提问时刻"反查最新一轮，session 级映射，
 * 并行会话不串台），这正是模型以前实际在跑的同一条查询，口径已被验证过。
 * 用一次性 spawn 而非常驻泵：低频（每个完成的轮次至多几次重试）、与主数据泵完全并行
 * 的旁路查询，不占用泵的 stdin 行协议。查不到（数据库还没追上/没有有效提问时刻/
 * 这一轮已被新提问越过）时回推空串，不是错误，渲染端据此限流重试。
 * v343（issue #321）：空交付带原因标签（第 4 参："spawn"=解释器拉不起、"timeout"=15s
 * 超时、"pyerr"=Python 非零退出、"empty"=exit 0 空输出即「库没追上」），渲染端据此把
 * 失败层细分进 diag（旧渲染端忽略第 4 参，双向兼容）。 */
function queryTurnText(sid, wc, plainUnits, forceKmb, unitEpoch, noCost, turnRef) {
  const deliver = (text, reason) => {
    if (!wc || wc.isDestroyed() || !isLocalHostPage(wc)) return;
    wc.executeJavaScript("window.__zusageDeliverTurnText && window.__zusageDeliverTurnText(" +
      JSON.stringify(sid) + "," + JSON.stringify(text || "") + "," + JSON.stringify(typeof unitEpoch === "string" && /^\d{1,15}:\d{1,15}$/.test(unitEpoch) ? unitEpoch : null) + "," + JSON.stringify(reason || null) + ")", true).catch(() => { });
  };
  if (typeof sid !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(sid)) return;
  let py;
  try {
    /* --no-cn-units：渲染端万/亿开关（localStorage，主进程无真值）显式关闭时才传；
       缺省（含旧渲染端不带 cn 字段）与产品默认一致，Python 侧自行用万/亿。
       --no-cost：v376 预估费用开关（localStorage zusage3.cost）显式关闭时才传；
       缺省（含旧渲染端不带 cost 字段）保持产品默认开启，统计行带费用段。
       v458（specs/subagent-turn-stats-line.md）：子代理窗格按页面轮号精确定位。prompt-submit
       hook 只给用户提问记提问时刻，子会话带 --current 必然空输出；而按会话取「最新一轮」
       又会把别的轮的富文本挂到窗格里这一轮下面（该轮还在进行或库还没追上时，最新一轮
       是上一轮），进行中的轮还会取到半截统计。所以子代理 sid 且渲染端传来 turnRef
       （窗格里这一轮的 data-turn-id，即用量行上的 parent_user_message_id）时改走 --turn-ref：
       token_rate 只认该会话内该轮号对应的唯一一轮，且该轮已结束（turn_usage 有行：完成、
       取消或出错都算结束）才出数，否则空输出、渲染端按既有节奏重试。轮号缺席或不合法的子代理
       sid（旧渲染端不发子代理请求，所以没有轮号）与 sess_dwf-* 等其余 sid 一律维持 --current。
       轮号首字符不许 -：命令行按「--名字 值」解析，以 - 开头的值会被当成另一个开关（--json
       还会同时被当成输出开关）。后缀上界 72 与渲染端 zuSubDetEnsure 是同一条形状规则；主桥另加外层 80 字符总长门，所以后缀实际
       不超过 66——更长的 sid 渲染端照发请求，主桥整单拒绝、不回推，该轮不出行。 */
    const subAgentTurn = /^sess_subagent_[A-Za-z0-9_-]{1,72}$/.test(sid);
    const ref = subAgentTurn && typeof turnRef === "string" && /^[A-Za-z0-9_][A-Za-z0-9_-]{0,79}$/.test(turnRef) ? turnRef : "";
    py = spawn(readCfgCached().python_path,
      [TOKEN_RATE, "--turn"].concat(ref ? ["--turn-ref", ref] : ["--current"], ["--session", sid],
        plainUnits ? ["--no-cn-units"] : [], forceKmb ? ["--force-kmb"] : [], noCost ? ["--no-cost"] : []), { windowsHide: true });
  } catch (e) { LOG("turn text spawn failed:", e.message); deliver("", "spawn"); return; }
  let finished = false;
  const finish = (text, reason) => {
    if (finished) return;
    finished = true;
    clearTimeout(killTimer);
    deliver(text, reason);
  };
  const killTimer = setTimeout(() => {
    LOG("turn text query timeout, killing");
    try { py.kill(); } catch (e) { }
    finish("", "timeout");
  }, 15000);
  const chunks = [];
  py.stdout.on("data", (d) => { chunks.push(d); });   // Buffer 收集、close 时一次性解码：多字节字符跨 chunk 不截断
  py.stderr.on("data", () => { });
  py.on("error", (e) => { LOG("turn text spawn failed:", e.message); finish("", "spawn"); });
  py.on("close", (code) => {
    const text = Buffer.concat(chunks).toString("utf8").trim();
    // #321：空交付区分 Python 失败与「库没追上」；code 仅在正常退出时为 0，信号杀死
    //（外部 kill/OOM，非本方 timeout——那条路已先行 finish("timeout")）为 null，归 pyerr
    finish(text, text ? null : (code === 0 ? "empty" : "pyerr"));
  });   // 空串 = 库里还没这一轮，不是错误
}

/* ---------- Git 状态旁路查询（v96）：工具行 Git chip 的数据源 ----------
 * 渲染端把各 pane 的本地工作区路径写进 window.__zusageGitPaths（远端 pane 不上报；开关关闭为空），
 * 主进程对各窗声明路径并集建 fs.watch（v420 起对齐宿主原生 Git 胶囊刷新时机，弃 10s 轮询）：
 * 任一监听事件重置 60s 尾随防抖，静默满 60s 取并集逐路径跑 git（一次性 execFile，与 Python 泵
 * 无关，不占 stdin 行协议），结果按路径推回每个声明过该路径的窗口（window.__zusageGitState）。
 * 渲染端 git-refresh 请求（路径集变化首查 / chip 点击回退）立即重查。git 缺失 / 非仓库按 reason
 * 回推，渲染端据此不挂载；
 * 超时与其它错误也回推，渲染端保留最近成功态并标 stale。
 * 命令：status --porcelain --branch -z（分支/上游/ahead-behind/各类文件计数）+ diff HEAD --numstat -z
 * （每文件插入/删除行数，总量求和与原 --shortstat 等价——v425 起同一命令兼供 tooltip 逐文件
 * ±N 与状态标签→文件类型图标改造；HEAD 无效的无提交仓库退回 diff + diff --cached 的 numstat
 * 合并求和）。GIT_OPTIONAL_LOCKS=0 不写 index 锁（后台查询不与
 * 用户的 git 操作抢 index.lock），LC_ALL=C 让 shortstat 文案可解析，GIT_TERMINAL_PROMPT=0 杜绝交互。
 * 多仓聚合：workspace 自身非仓库（status 报 notrepo）时枚举直接子目录中的 git 仓库——0 仓维持
 * notrepo（chip 隐藏）；恰 1 仓对该子仓走完整单仓管线（成功结果附 repoPath）；≥2 仓每仓只跑一条
 * status --porcelain --branch（Promise.all 并行，不跑 diff 行数），按字母序聚合为 kind:"multi"，
 * 上限 GIT_REPO_CAP=32，超出折叠进 more；子仓失败只在对应项记 err，不拖垮整体与其余仓。 */
const GIT_TIMEOUT_MS = 8000, GIT_MAX_BUFFER = 4 * 1024 * 1024;
const GIT_ENV = Object.assign({}, process.env, { GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" });
const GIT_CONFLICT = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);
const GIT_REPO_CAP = 32;   // 多仓聚合上限：父目录非仓库时最多查询 32 个直接子仓库，超出折叠进 more
let gitTickBusy = false, gitRefreshPending = false, gitNoBinaryLogged = false;
const gitMissingNotified = new Set();   // 已补推 notrepo 的「窗口id\u0000路径」键（恢复后移除，再消失重新通知）
function gitRefreshResult(requestedPath, results) {
  if (typeof requestedPath !== "string" || !requestedPath) return { ok: false, error: "no paths" };
  if (!results || !results.has(requestedPath)) return { ok: false, error: "no paths" };
  const status = results.get(requestedPath);
  if (status.ok !== true || (status.kind === "multi" && status.repos.some(repo => repo.err || repo.stale))) {
    return { ok: false, error: "query failed" };
  }
  return { ok: true, pending: false };
}
const gitRefreshWaiters = [];
function finishGitRefreshWaiters(results) {
  for (const [wc, requestId, requestedPath] of gitRefreshWaiters.splice(0)) {
    pushGitRefreshResult(wc, requestId, gitRefreshResult(requestedPath, results));
  }
}

const GIT_FILES_CAP = 60;   // 逐文件明细帽：tooltip 列前 60 条，ft 承载真实总数
function fileLabel(x, y) {   // 展示标签：冲突 > 未跟踪 > 删除 > 改名 > 改（title 提示与冲突红保留，v425 起列首标签让位文件类型图标）
  if (GIT_CONFLICT.has(x + y)) return "conflict";
  if (x === "?" ) return "untracked";
  if (x === "D" || y === "D") return "deleted";
  if (x === "R" || y === "R") return "renamed";
  if (x === "A" || y === "A") return "added";
  return "modified";
}
/* v426：porcelain 路径 → 文件条目；numstatMap 命中即附 add/del（rename 的映射键 numKey 由
 * 调用方给 -z 的干净新名，显示串仍是 "old -> new" 组合形；未跟踪不在 numstat 里，天然无
 * 计数，行尾省略）。 */
function fileEntry(p, x, y, numKey, numstatMap) {
  const e = { p: p, s: fileLabel(x, y) };
  if (numstatMap) {
    const hit = numstatMap[numKey];
    if (hit) { e.add = hit.ins; e.del = hit.del; }
  }
  return e;
}
/* v433：porcelain 解析 -z 化（v425 的行式解析对含空格/引号路径失配——porcelain 非 -z 会给
 * 路径加 C 转义引号，与 numstat 的裸路径对不上，空格文件名整类丢 ±N）。-z 格式（实测 git
 * 2.x）：条目 "XY path\0"；rename/copy 为 "XY 新名\0旧名\0"——新名跟在 XY 后、旧名占下一
 * 个 NUL 段；分支头 "## ..." 同样以 NUL 结尾。显示串保持 "old -> new" 组合形（渲染端转义
 * 与图标按尾段取新名），映射键用 -z 干净新名。 */
function parseGitPorcelain(text, collectFiles, numstatMap) {
  const out = { branch: "", upstream: "", ahead: 0, behind: 0, detached: false, noCommits: false, staged: 0, unstaged: 0, untracked: 0, conflicts: 0, changed: 0 };
  if (collectFiles) { out.files = []; out.ft = 0; }
  const toks = String(text || "").split("\0");
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i];
    if (!tok) continue;
    if (tok.startsWith("## ")) {
      const head = tok.slice(3);
      if (head === "HEAD (no branch)") { out.detached = true; continue; }
      const fresh = head.match(/^(?:No commits yet|Initial commit) on (.+)$/);
      if (fresh) { out.noCommits = true; out.branch = fresh[1]; continue; }
      const m = head.match(/^(.+?)(?:\.\.\.(\S+))?(?: \[(.+)\])?$/);   // 分支名不含 ".."，按 "..." 切上游是安全的
      if (!m) continue;
      out.branch = m[1];
      out.upstream = m[2] || "";
      const a = m[3] && m[3].match(/ahead (\d+)/), b = m[3] && m[3].match(/behind (\d+)/);
      if (a) out.ahead = parseInt(a[1], 10);
      if (b) out.behind = parseInt(b[1], 10);
      continue;
    }
    if (tok.length < 4) continue;   // XY+空格+至少 1 字符路径
    const x = tok[0], y = tok[1];
    if (x === "!" && y === "!") continue;   // 仅 --ignored 时出现（-z 下不会出现，防御保留）
    let p, numKey;
    if ((x === "R" || x === "C") && i + 1 < toks.length) {
      numKey = tok.slice(3);   // 新名（映射键）
      p = toks[++i] + " -> " + numKey;   // 旧名占下一个 NUL 段，显示串拼回组合形
    } else {
      p = numKey = tok.slice(3);
    }
    if (x === "?" && y === "?") {
      out.untracked++;
      if (collectFiles && out.files.length < GIT_FILES_CAP) out.files.push(fileEntry(p, x, y, numKey, numstatMap));
      continue;
    }
    out.changed++;   // 非未跟踪/非忽略的条目计 1：MM 部分暂存也只算一条，不与 staged/unstaged 相加重复计
    if (collectFiles && out.files.length < GIT_FILES_CAP) out.files.push(fileEntry(p, x, y, numKey, numstatMap));
    if (GIT_CONFLICT.has(x + y)) { out.conflicts++; continue; }
    if (x !== " ") out.staged++;
    if (y !== " ") out.unstaged++;
  }
  if (collectFiles) out.ft = out.changed + out.untracked;   // 真实总条目数（含未入帽的）
  return out;
}
/* v433：numstat 解析 -z 化（与 porcelain -z 同动机：非 -z 的 rename "old => new" 花括号形
 * 与路径内箭头歧义、porcelain 引号串对不上键）。-z 格式（实测）：普通条目 "ins\tdel\tpath\0"，
 * 二进制 "-\t-\tpath\0" 计 0 且不入映射；rename 为三段 NUL："ins\tdel\t\0" + "<旧名>\0" +
 * "<新名>\0"——第三个 TAB 字段为空即信号，旧名在前、取后段新名为键。 */
function parseNumstat(text) {
  /* map 用无原型对象：路径可以是 "__proto__"/"constructor" 这类名字——普通对象上前者会
   * 改掉原型、后者查表命中函数，文件行就拿到幻影计数或丢计数（复盘 MINOR）。 */
  const out = { ins: 0, del: 0, map: Object.create(null) };
  const toks = String(text || "").split("\0");
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i].split("\t");
    if (t.length < 3) continue;
    const ins = t[0] === "-" ? 0 : parseInt(t[0], 10) || 0;
    const del = t[1] === "-" ? 0 : parseInt(t[1], 10) || 0;
    out.ins += ins;
    out.del += del;
    if (t[0] === "-" || t[1] === "-") continue;   // 二进制不入映射（行尾省略）
    let key = t.slice(2).join("\t");
    if (key === "" && i + 2 < toks.length) { key = toks[i + 2]; i += 2; }   // rename：跳过旧名段，取新名
    if (key) out.map[key] = { ins: ins, del: del };
  }
  return out;
}
function mergeNumstat(a, b) {
  const map = Object.create(null);   // 同 parseNumstat：路径名可能是 __proto__
  for (const k in a.map) map[k] = a.map[k];
  for (const k in b.map) {
    const v = map[k];
    map[k] = v ? { ins: v.ins + b.map[k].ins, del: v.del + b.map[k].del } : b.map[k];
  }
  return { ins: a.ins + b.ins, del: a.del + b.del, map: map };
}
function gitPathOk(p) {
  if (typeof p !== "string" || !p || p.length > 4096 || /[\x00-\x1f\x7f]/.test(p) || !path.isAbsolute(p)) return false;
  try { return fs.statSync(p).isDirectory(); } catch (e) { return false; }
}
function gitExec(cwd, args) {
  return new Promise((resolve) => {
    try {
      execFile("git", ["-C", cwd].concat(args), { timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, windowsHide: true, env: GIT_ENV },
        (error, stdout, stderr) => resolve({ error, stdout: String(stdout || ""), stderr: String(stderr || "") }));
    } catch (e) { resolve({ error: e, stdout: "", stderr: "" }); }
  });
}
function gitFailure(r) {   // null = 成功；否则渲染端可识别的 reason
  if (!r.error) return null;
  if (r.error.code === "ENOENT") return "nogit";
  if (r.error.killed || r.error.signal) return "timeout";
  if (/not a git repository/i.test(r.stderr)) return "notrepo";
  return "error";
}
/* 单仓管线（queryGitStatus 的原有主体）：status + diff HEAD --numstat（v425 替代 shortstat，
 * 总量等价、每文件 ±N 同命令产出），无提交仓库退回 diff + diff --cached 的 numstat 逐路径
 * 合并求和。成功返回统一附 repoPath（渲染端 tooltip 目录行用）与 ts（成功时刻）与 op（进行中
 * 的 Git 操作），失败形状不变。两条命令都带 -z（v433）：非 -z 的 porcelain 给含空格/引号路径加转义引号、
 * rename 是 "old -> new" 歧义串，numstat 的 rename 还有 "dir/{old => new}" 花括号形——-z 下全部为
 * NUL 分段的干净字段（porcelain rename=新名段+旧名段；numstat rename=ins\tdel\t\0旧名\0新名\0），
 * 与 quotepath 无关地逐条对上。 */
async function gitSingleStatus(cwd) {
  /* core.quotepath=false：v411 起本管线的文件路径直接进 tooltip 展示。v433 改 -z 之后路径
   * 已不经 quotepath 转义（带与不带该参数输出逐字节相同，中文文件名两态都是原始 UTF-8），
   * 这里保留是无害冗余——status 与 numstat 两条命令同带，argv 形状有多处测试锁定。渲染端
   * gitEsc 只做 HTML 转义，不做 unquotepath。 */
  const st = await gitExec(cwd, ["-c", "core.quotepath=false", "status", "--porcelain", "--branch", "-z"]);
  const bad = gitFailure(st);
  if (bad) {
    if (bad === "nogit" && !gitNoBinaryLogged) { gitNoBinaryLogged = true; LOG("git not found in PATH; git chip stays hidden"); }
    return { ok: false, reason: bad, ts: Date.now() };
  }
  const d1 = await gitExec(cwd, ["-c", "core.quotepath=false", "diff", "HEAD", "--numstat", "-z"]);
  let counts = null;
  if (!d1.error) counts = parseNumstat(d1.stdout);
  else if (gitFailure(d1) === "error") {   // HEAD 无效（无提交仓库）等非超时失败：退回两段式求和（同路径计数相加）
    const a = await gitExec(cwd, ["-c", "core.quotepath=false", "diff", "--numstat", "-z"]);
    const b = a.error ? a : await gitExec(cwd, ["-c", "core.quotepath=false", "diff", "--cached", "--numstat", "-z"]);
    if (!a.error && !b.error) counts = mergeNumstat(parseNumstat(a.stdout), parseNumstat(b.stdout));
  }
  if (!counts) return { ok: false, reason: gitFailure(d1) || "error", ts: Date.now() };
  return Object.assign({ ok: true, ts: Date.now(), ins: counts.ins, del: counts.del, repoPath: cwd, op: detectGitOp(cwd) }, parseGitPorcelain(st.stdout, true, counts.map));   // v411 收逐文件明细；v425 附每文件 ±N（多仓聚合不收）
}
/* 进行中的 Git 操作探测：解析 .git 目录（目录或 worktree 链接文件都认），按官方触发器文件
 * 存在性判操作类型。纯 fs 探针零子进程；rebase-apply 目录被 rebase --apply 与 git am 共用，
 * 以 applying 文件区分。探测不到返回空串（不代表没有操作，只代表本探测不可见）。 */
function gitDotDir(cwd) {
  const dot = path.join(cwd, ".git");
  try {
    const st = fs.statSync(dot);
    if (st.isDirectory()) return dot;
    const m = /^gitdir: (.+)\r?\n?$/.exec(fs.readFileSync(dot, "utf8"));
    return m ? m[1].trim() : null;
  } catch (e) { return null; }
}
function detectGitOp(cwd) {
  const g = gitDotDir(cwd);
  if (!g) return "";
  const has = (p) => { try { return fs.existsSync(path.join(g, p)); } catch (e) { return false; } };
  if (has("rebase-merge")) return "rebase";
  if (has("rebase-apply")) return has("applying") ? "am" : "rebase";
  if (has("MERGE_HEAD")) return "merge";
  if (has("CHERRY_PICK_HEAD")) return "cherry-pick";
  if (has("REVERT_HEAD")) return "revert";
  if (has("BISECT_LOG")) return "bisect";
  return "";
}
/* 父目录自身非仓库时枚举直接子目录中的 git 仓库：readdir/stat 异常返回空或跳过该项，不让异常
 * 穿出 git tick；子项 statSync 须为目录（跟随符号链接），其下存在 .git（目录或 worktree 链接
 * 文件都认）才算仓库。名字按 Array#sort() 默认码点序，前 GIT_REPO_CAP 个进入查询，剩余计入 more。 */
function discoverChildRepos(parent) {
  let names;
  try { names = fs.readdirSync(parent); } catch (e) { return { repos: [], more: 0 }; }
  names.sort();
  const repos = [];
  for (const name of names) {
    const child = path.join(parent, name);
    try { if (!fs.statSync(child).isDirectory()) continue; } catch (e) { continue; }
    if (!fs.existsSync(path.join(child, ".git"))) continue;
    repos.push({ name, path: child });
  }
  return { repos: repos.slice(0, GIT_REPO_CAP), more: Math.max(0, repos.length - GIT_REPO_CAP) };
}
/* 入口三分支：workspace 自身是仓库 → 单仓管线原样返回；status 判定 notrepo → 枚举直接子仓库
 * 聚合（0 仓维持 notrepo 语义、恰 1 仓对该子仓走完整单仓管线、≥2 仓每仓只跑一条 status 有界
 * 并行聚合）；nogit/timeout/error 等其余失败原样返回，不触发发现。
 * 逐仓失败携带最近一次成功快照（stale:true 标注历史属性，渲染端不把旧冲突算已确认）；
 * 逐仓成功附 ts（最近成功时刻），渲染端据此区分"最近尝试"与"最近成功"。 */
const GIT_REPO_CONCURRENCY = 6;   // 有界并发：一次 tick 最多同时 6 个 git 子进程
const gitRepoLastGood = new Map();   // repo path → 最近一次成功条目（不含 err）
async function queryGitStatus(cwd) {
  const first = await gitSingleStatus(cwd);
  if (first.ok !== false || first.reason !== "notrepo") return first;
  const found = discoverChildRepos(cwd);
  if (!found.repos.length) return first;   // 没有任何子仓库：维持 notrepo，chip 隐藏
  if (found.repos.length === 1) return await gitSingleStatus(found.repos[0].path);
  const repos = found.repos.slice();   // 已按名字码点序
  let cursor = 0;
  const runOne = async (r) => {
    const s = await gitExec(r.path, ["status", "--porcelain", "--branch", "-z"]);   // 多仓只跑 status，不跑 diff 行数
    const bad = gitFailure(s);
    if (bad) {
      const good = gitRepoLastGood.get(r.path);
      const entry = { name: r.name, path: r.path, err: bad, tsAttempt: Date.now() };
      if (good) return Object.assign({ name: r.name, path: r.path, err: bad, stale: true }, good);   // 失败携带旧快照（明确标注）
      return entry;
    }
    const entry = Object.assign({ name: r.name, path: r.path, ts: Date.now(), op: detectGitOp(r.path) }, parseGitPorcelain(s.stdout));
    gitRepoLastGood.set(r.path, entry);
    return entry;
  };
  const out = new Array(repos.length);
  const worker = async () => { while (cursor < repos.length) { const i = cursor++; out[i] = await runOne(repos[i]); } };
  await Promise.all(Array.from({ length: Math.min(GIT_REPO_CONCURRENCY, repos.length) }, worker));
  return { ok: true, kind: "multi", ts: Date.now(), more: found.more, repos: out };
}
function isLocalHostPage(wc) {   // 与 pollPluginRequests 同口径：只信宿主本地 file: 页面上的渲染端全局
  try {
    const url = wc.getURL();
    if (!url.startsWith("file:")) return false;
    const relative = path.relative(process.resourcesPath, fileURLToPath(url));
    return !relative.startsWith("..") && !path.isAbsolute(relative);
  } catch (e) { return false; }
}
async function readGitPaths(wc) {
  let timer;
  try {
    const raw = await Promise.race([
      wc.executeJavaScript('(function(){var p=window.__zusageGitPaths;return JSON.stringify(Array.isArray(p)?p.slice(0,8):[])})()', true),
      new Promise((resolve) => { timer = setTimeout(() => resolve("[]"), 1000); }),
    ]).finally(() => { if (typeof clearTimeout === "function") clearTimeout(timer); });
    const arr = JSON.parse(String(raw || "[]"));
    const ok = [], missing = [];
    if (Array.isArray(arr)) for (const p of arr) (gitPathOk(p) ? ok : missing).push(p);
    return { ok, missing };
  } catch (e) { return { ok: [], missing: [] }; }
}
function pushGitState(wc, p, st) {
  if (!wc || wc.isDestroyed()) return;
  const js = ("window.__zusageGitState && window.__zusageGitState(" + JSON.stringify(p) + "," + JSON.stringify(st) + ")")
    .replace(/[\u2028\u2029]/g, (c) => c === "\u2028" ? "\\u2028" : "\\u2029");
  wc.executeJavaScript(js, true).catch(() => { });
}
function pushGitRefreshResult(wc, requestId, result) {
  if (!wc || wc.isDestroyed() || typeof requestId !== "string" || requestId.length > 120) return;
  const js = "window.__zusagePluginResult && window.__zusagePluginResult(" + JSON.stringify(Object.assign({ id: requestId }, result || {})) + ")";
  wc.executeJavaScript(js, true).catch(() => { });
}
async function gitTick(fromRefresh, requestId, requestWc, requestPath) {
  if (fromRefresh && requestId) gitRefreshWaiters.push([requestWc, requestId, requestPath || ""]);
  if (gitTickBusy) {
    gitRefreshPending = true;   // v433：防抖 tick 撞在途也补跑——轮询已删，丢弃成本是「下次事件+60s」
    return;
  }   // 在途时的手动刷新/防抖 tick：结束后补跑一轮
  if (shuttingDown || !hasWindows()) {
    if (fromRefresh) finishGitRefreshWaiters(new Map());
    return;
  }
  gitTickBusy = true;
  try {
    const wants = [];   // [wc, paths]
    for (const wc of webContents.getAllWebContents()) {
      if (!isMainWindowState(wc) || wc.isDestroyed() || !isLocalHostPage(wc)) continue;
      const paths = await readGitPaths(wc);
      /* 声明了但目录已消失的路径（worktree 被删等）补推一次 notrepo：渲染端按「非仓库」
       * 摘 chip，不残留删除前的最后成功态；去重按「窗口×路径」（多窗声明同路径各推各的），
       * 路径在该窗口恢复即解除，再次消失重新通知。 */
      for (const p of paths.missing) {
        const key = wc.id + "\u0000" + p;
        if (!gitMissingNotified.has(key)) {
          gitMissingNotified.add(key);
          pushGitState(wc, p, { ok: false, reason: "notrepo", ts: Date.now() });
        }
      }
      for (const p of paths.ok) gitMissingNotified.delete(wc.id + "\u0000" + p);
      if (paths.ok.length) wants.push([wc, paths.ok]);
    }
    const all = new Set();
    for (const [, ps] of wants) for (const p of ps) all.add(p);
    gitWantPaths.clear();
    for (const p of all) gitWantPaths.add(p);
    syncGitWatchers(all);   // v420：监听面随路径并集增删（新路径建档、消失路径关闭）
    const results = new Map();
    await Promise.all([...all].map(async (p) => {   // 同一仓库多窗口/多 pane 只查一次，结果分发
      const st = await queryGitStatus(p);
      results.set(p, st);
      for (const [wc, ps] of wants) if (ps.includes(p)) pushGitState(wc, p, st);
    }));
    if (requestId && !gitRefreshWaiters.some(([, waiterId]) => waiterId === requestId)) {
      pushGitRefreshResult(requestWc, requestId, gitRefreshResult(requestPath, results));
    }
    if (!gitRefreshPending) finishGitRefreshWaiters(results);
  } catch (e) {
    LOG("git status tick failed:", e.message);
    if (!gitRefreshPending) finishGitRefreshWaiters(new Map());
  } finally {
    gitTickBusy = false;
    if (gitRefreshPending) {
      gitRefreshPending = false;
      gitTick(true).catch(() => { });
    }
  }
}
/* ---------- v420 fs watch 刷新链（对齐宿主原生 Git 胶囊 useGitAutoRefresh，specs/git-chip-host-sync.md）----------
 * 监听面：工作区目录（非 Linux 递归；Linux 宿主明确禁递归防慢挂载阻塞）+ 仓库 .git 元数据目录
 * （git rev-parse --absolute-git-dir / --git-common-dir 每路径一次性解析，恒递归——linked worktree
 * 的元数据在主仓库 .git 下，切分支/提交也能被看见；相对 commonDir 按工作区 resolve，重复目录去重）。
 * 任一事件重置 60s 尾随防抖（宿主 GIT_AUTO_REFRESH_DEBOUNCE_MS 同值同型），静默满 60s 跑一轮
 * gitTick 全路径查询；watcher 随 gitTick 的路径并集增删。watcher 创建失败仅记一次日志、保留首查/
 * 点击/路径变化链（宿主同策略，不回退轮询）；解析全失败的路径不登记，待后续 tick 触发重试。 */
const GIT_WATCH_DEBOUNCE_MS = 60000;
let gitWatchTimer = 0, gitWatchWarned = false;
const gitWatchers = new Map();   // 工作区路径 → [FSWatcher]
const gitWatchResolving = new Set();   // 元数据解析/建 watcher 在途的路径，防并发重复建
const gitWantPaths = new Set();   // v433：最近一轮 tick 的路径并集（在途解析完成时校验仍被需要）
function scheduleGitWatchTick() {
  if (shuttingDown) return;
  if (gitWatchTimer) clearTimeout(gitWatchTimer);
  gitWatchTimer = setTimeout(() => {
    gitWatchTimer = 0;
    if (!shuttingDown) gitTick(false).catch(() => { });
  }, GIT_WATCH_DEBOUNCE_MS);
}
function gitWatchOne(list, dir, recursive) {
  try {
    const w = fs.watch(dir, { recursive: recursive }, () => scheduleGitWatchTick());
    /* v433：运行期错误（目录被删重建/Windows 缓冲溢出/EMFILE）除关闭外，把所属路径从
     * 登记表摘除——否则 syncGitWatchers 见 has(p) 永远跳过，该路径自动刷新从此冻结。 */
    w.on("error", () => {
      try { w.close(); } catch (e) { }
      for (const [k, l] of gitWatchers) if (l.includes(w)) {
        for (const x of l) { try { x.close(); } catch (e) { } }   // v433：兄弟 watcher 一并关（防 EMFILE 抖动互喂泄漏）
        gitWatchers.delete(k);
        break;
      }
    });
    list.push(w);
  } catch (e) {
    if (!gitWatchWarned) { gitWatchWarned = true; LOG("git chip fs.watch unavailable (" + ((e && e.message) || e) + "); refresh falls back to path-change/manual triggers only"); }
  }
}
async function resolveGitMetaDirs(p) {
  const rp = await gitExec(p, ["rev-parse", "--absolute-git-dir", "--git-common-dir"]);
  if (rp.error) return [];
  const lines = String(rp.stdout || "").split("\n").map(s => s.trim()).filter(Boolean);
  if (!lines.length) return [];
  const gd = lines[0];
  let cd = lines[1] || gd;
  if (cd && !path.isAbsolute(cd)) cd = path.resolve(p, cd);
  const out = [];
  for (const d of [gd, cd]) if (d && path.isAbsolute(d) && out.indexOf(d) < 0) out.push(d);
  return out;
}
function syncGitWatchers(all) {
  if (shuttingDown) return;   // v433：退出清理后在途 tick 不得重建 watcher
  for (const p of [...gitWatchers.keys()]) {   // 路径离开并集：关闭并移除 watcher
    if (all.has(p)) continue;
    const list = gitWatchers.get(p);
    gitWatchers.delete(p);
    for (const w of list || []) { try { w.close(); } catch (e) { } }
  }
  for (const p of all) {
    if (gitWatchers.has(p) || gitWatchResolving.has(p)) continue;
    gitWatchResolving.add(p);
    (async () => {
      try {
        const meta = await resolveGitMetaDirs(p);
        if (!gitWantPaths.has(p)) return;   // v433：解析期间路径已离开并集，丢弃孤儿 watcher
        const list = [];
        gitWatchOne(list, p, process.platform !== "linux");
        for (const d of meta) if (d !== p) gitWatchOne(list, d, true);
        if (list.length) gitWatchers.set(p, list);
      } catch (e) { }
      finally { gitWatchResolving.delete(p); }
    })();
  }
}

async function pollPluginRequests() {
  /* 规则 28：1s 节拍内按窗口状态限频（聚焦每拍 / 失焦可见 5s / 全隐藏不执行）。typeof 守卫：切片
   * 测试只装载本函数体，没有 pluginPollDue 时按到拍处理。 */
  if (typeof pluginPollDue === "function" && !pluginPollDue(Date.now())) return;
  if (pluginRequestBusy) return;
  pluginRequestBusy = true;
  try {
    for (const wc of webContents.getAllWebContents()) {
      if (!isMainWindowState(wc) || wc.isDestroyed()) continue;
      // 仅在宿主本地窗口读取固定动作；外部网页不能触发插件更新或配置写入。
      const url = wc.getURL();
      if (!url.startsWith("file:")) continue;
      const local = fileURLToPath(url);
      const relative = path.relative(process.resourcesPath, local);
      if (relative.startsWith("..") || path.isAbsolute(relative)) continue;
      let reqTimer;
      const requests = await Promise.race([
        wc.executeJavaScript('(function(){var q=window.__zusagePluginRequests;return Array.isArray(q)?q.splice(0,8):[]})()', true),
        new Promise((resolve) => { reqTimer = setTimeout(() => resolve([]), 1000); }),
      ]).finally(() => { if (typeof clearTimeout === "function") clearTimeout(reqTimer); });
      if (!Array.isArray(requests)) continue;
      for (const req of requests) {
        if (req && ["auto", "check", "update"].includes(req.action)) {
          if (pluginUpdater) pluginUpdater.request(req).catch((e) => LOG("plugin update action failed:", e.message));
        } else if (req && req.action === "rate-line" && typeof req.enabled === "boolean") {
          setAnswerRateLine(req.enabled, wc, req.requestId);
        } else if (req && req.action === "restart-notice" && typeof req.enabled === "boolean") {
          setRestartNotice(req.enabled, wc, req.requestId);
        } else if (req && req.action === "quota-providers") {
          handleQuotaProviders(wc, req);
        } else if (req && req.action === "quota" && typeof req.enabled === "boolean") {
          setQuotaEnabled(req.enabled, wc, req.requestId);
        } else if (req && req.action === "quota-reset" && typeof req.enabled === "boolean") {
          setResetBadgeEnabled(req.enabled, wc, req.requestId);
        } else if (req && req.action === "insights-entry" && typeof req.enabled === "boolean") {
          setInsightsEntryEnabled(req.enabled, wc, req.requestId);
        } else if (req && req.action === "mobile-relay") {
          if (typeof req.enabled === "boolean") await setMobileRelayEnabled(req.enabled, wc, req.requestId);
          else deliverPluginRequest(wc, req.requestId, { ok: false, error: "invalid enabled" });
        } else if (req && req.action === "autocompact-patch" && typeof req.enabled === "boolean") {
          setAutoCompactPatch(req.enabled, wc, req.requestId);
        } else if (req && req.action === "autocompact-config") {
          handleAutoCompactConfig(req, wc);
        } else if (req && (req.action === "quota-src" || req.action === "quota-src-key" || req.action === "quota-src-refresh")) {
          handleQuotaSourceRequest(req, wc);
        } else if (req && ["quota-qianwen-signin", "quota-qianwen-signin-state", "quota-qianwen-signin-cancel"].includes(req.action)) {   // issue #399：千问设备码登录
          handleQianwenSigninRequest(req, wc);
        } else if (req && (req.action === "model-pull-list" || req.action === "model-pull-fetch" || req.action === "model-pull-apply" || req.action === "model-pull-probe")) {
          handleModelPullRequest(req, wc);
        } else if (req && (req.action === "prompt-enhance" || req.action === "prompt-enhance-v2")) {
          handlePromptEnhanceRequest(req, wc);
        } else if (req && ["enhance-history-list", "enhance-history-add", "enhance-history-delete", "enhance-history-clear"].includes(req.action)) {
          handleEnhanceHistoryAction(req, wc);
        } else if (req && ["enhance-provider-list", "enhance-provider-models", "enhance-provider-save"].includes(req.action)) {
          handleEnhanceProviderAction(req, wc).catch(() => deliverPluginRequest(wc, req.requestId, { ok: false, error: "provider operation failed" }));
        } else if (req && ["enhance-context-save", "enhance-context-targets", "enhance-context-grant"].includes(req.action)) {   // v521 issue #553：上下文策略/目标/授权
          handleEnhanceContextAction(req, wc).catch(() => deliverPluginRequest(wc, req.requestId, { ok: false, error: "context operation failed" }));
        } else if (req && req.action === "prompt-enhance-cancel" && typeof req.requestId === "string") {   // v344.1：增强中再点=取消在途请求
          handlePromptEnhanceCancel(req, wc);
        } else if (req && req.action === "enhance" && typeof req.enabled === "boolean") {   // ⚙ 面板开关（同 rate-line/quota 族命名）
          setEnhanceEnabled(req.enabled, wc, req.requestId);
        } else if (req && (req.action === "release-notes" || req.action === "release-notes-list")) {   // v202 ⚙ 更新日志：按需拉取当前 Release 渠道的发布说明
          handleReleaseNotesRequest(req, wc);
        } else if (req && req.action === "quota-refresh") {   // ⚙/chip 手动刷新：绕过 TTL 与软冻结
          const started = quotaClient && quotaEnabled() && (typeof req.sourceId === "string" && req.sourceId.length <= 256
            ? quotaClient.refreshSource(req.sourceId, req.exact === true) : quotaClient.refresh());
          deliverPluginRequest(wc, req.requestId, started ? { ok: true, pending: true } : { ok: false, error: "quota query already running or unavailable" });
        } else if (req && req.action === "quota-poke") {   // v361 重置卡软强刷（窗口恢复可见/悬停徽标）：30s 防抖，门控与退避语义在 pokeReset 内
          const poked = quotaClient ? quotaClient.pokeReset() : 0;
          deliverPluginRequest(wc, req.requestId, { ok: true, poked });
        } else if (req && req.action === "turn-text" && typeof req.sid === "string") {
          queryTurnText(req.sid, wc, req.cn === 0, req.forceKmb === true, req.unitEpoch, req.cost === 0,
            typeof req.turnRef === "string" ? req.turnRef : "");   // v458：子代理窗格按页面轮号定位（其它 sid 忽略）
        } else if (req && req.action === "git-refresh") {   // v96：Git chip 点击 / 快照后节流：立即重查全部已关注路径
          gitTick(true, req.requestId, wc, req.path).catch(() => { });
        } else if (req && req.action === "sysmon-sub") {   // v356：系统状态订阅（want+cfg+projectPath 合一）
          handleSysmonRequest(req, wc);
        } else if (req && req.action === "sysmon-refresh") {   // v356：Tooltip 手动刷新（仅订阅中生效）
          const refreshed = !!(sysmonClient && sysmonWantAny());
          if (refreshed) sysmonClient.refreshNow();
          deliverPluginRequest(wc, req.requestId, refreshed ? { ok: true, pending: true } : { ok: false, error: "sysmon not subscribed" });
        } else if (req && req.action === "stats-wake") {   // 规则 22/28：切回可见，立即补拉一帧（不等 activity_min_ms，仍受规则 16 冷却）
          deliverPluginRequest(wc, req.requestId, requestStatsWake() ? { ok: true } : { ok: false, error: "busy" });
        } else if (req && req.action === "need-full-snapshot") {   // 规则 27：渲染端 _ref 缓存缺失 → 清记录并立即补推全量
          sentRevByWc.delete(wc.id);
          const pushed = pushLastGoodFull(wc);
          deliverPluginRequest(wc, req.requestId, pushed ? { ok: true } : { ok: false, error: "no snapshot" });
        } else if (req && typeof req.action === "string" && req.action.indexOf("resmon-") === 0) {   // 资源中心（冷文件接线）：固定白名单动作在 handleResmonRequest 内逐个校验，未知动作 ok:false
          handleResmonRequest(req, wc).catch(() => deliverPluginRequest(wc, req.requestId, { ok: false, error: "resmon action failed" }));
        } else if (req && typeof req.action === "string" && req.action.indexOf("quota-detail-") === 0 && typeof req.requestId === "string") {   // 套餐额度消耗明细（冷接线）：固定前缀，子动作在 handleQuotaDetailRequest 内逐个校验
          handleQuotaDetailRequest(req, wc).catch(() => deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "internal" }));
        } else if (req && req.action === "open-ext-view") {   // Phase 1：弹层/设置快捷按钮唤起扩展视图
          const viewId = req.viewId === "insights" ? "insights" : req.viewId === "context" ? "context" : "";
          if (!viewId) {
            deliverPluginRequest(wc, req.requestId, { ok: false, error: "invalid viewId" });
          } else {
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
        } else if (req && (req.action === "project-icons-read" || req.action === "project-icon-set" || req.action === "project-icon-reset" || req.action === "project-icons-enable")) {   // issue #549 项目自定义图标：载荷校验与 fail-closed 语义在 handleProjectIconsRequest 内
          handleProjectIconsRequest(req, wc);
        } else if (req && req.action === "relaunch") {   // v172：⚙ 更新页「重启 ZCode」按钮（浮层已二次确认）
          /* 更新进行中拒绝重启：quit 会打断下载/安装。issue #548：busy 只表示本更新器实例有操作在途，
           * 恢复阶段里上一个实例留下的安装进程仍存活时 busy 已清零——installActive 是更新器读取时
           * 现探的跨实例信号，受理前与真正退出前（quitNow）各核验一次。 */
          const restartBlocked = () => {
            const status = pluginUpdater ? pluginUpdater.status() : null;
            return !!(status && (status.busy || status.installActive));
          };
          if (restartBlocked()) {
            deliverPluginRequest(wc, req.requestId, { ok: false, error: "update in progress" });
          } else {
            // v244：回执送达（executeJavaScript 已在渲染端执行回调）后 30ms 即退出，替代固定 300ms——
            // 真正的等待在宿主 app.quit 优雅退出链（关窗+逐个终止会话/扩展子进程），插件侧不再叠加固定延迟；
            // 渲染端无响应时 800ms 硬兜底也必须退出。quit 走 before-quit 清理钩子。
            let quitArmed = false;
            let relaunchRequestAt = 0;
            let relaunchQuitCancelled = false;   // 宿主 before-quit 会话保护 preventDefault 后置位（见 quitNow）
            /* v245 review 修复：quit 同步失败或被拦截时不能让窗口消失、进程还活着——
             * 恢复全部窗口可见性（渲染端 90s 还原兜底此时才对用户可见）。 */
            const unhideWindows = () => {
              try {
                for (const win of BrowserWindow.getAllWindows()) {
                  try { if (!win.isVisible()) win.show(); } catch (e2) { }
                }
              } catch (e2) { LOG("relaunch unhide windows failed:", e2.message); }
            };
            const quitNow = () => {
              if (quitArmed) return;
              quitArmed = true;
              /* issue #548：受理回执到这里只隔 30ms（渲染端无响应时 800ms），定时 tick 可能刚开一轮
               * 检查或安装、或刚发现仍存活的安装进程——此刻退出同样打断它。中止退出：窗口尚未隐藏、
               * 交接请求尚未写，无物可回滚；回执回调一次性、无法回传，渲染端由 90s 仍存活兜底还原按钮。 */
              if (restartBlocked()) { LOG("relaunch aborted: update in progress"); return; }
              /* issue #372：有合法待收尾 asar 时不能 app.relaunch()——Windows 的
               * relauncher 助手本身也是 ZCode.exe，monitor 的「全部进程退出」判据在
               * 应用内重启期间永不成立，TMP 永远不 rename、marker 永不销账。
               * 改为写交接请求 + quit-only：monitor 换包完成后按请求拉起新实例。
               * 该路径不隐藏窗口，宿主 before-quit 的「确认退出」弹窗需要可见父窗口。 */
              const pendingAsar = pendingAsarPath();
              relaunchRequestAt = pendingAsar ? writeRelaunchRequest(pendingAsar) : 0;
              if (relaunchRequestAt) {
                relaunchQuitCancelled = false;
                /* 宿主会话保护在 before-quit 里 showMessageBoxSync + preventDefault：
                 * 用户取消后 quit 中止、进程继续运行。once 监听捕获该事实，15s 哨兵
                 * 据此撤回交接请求——慢退出/弹窗阻塞没有 preventDefault，请求必须保留
                 * 给 monitor（退出链可超过 15s，届时清掉会让收尾后无人拉起，review MAJOR）。 */
                try { app.once("before-quit", (e) => { relaunchQuitCancelled = !!(e && e.defaultPrevented); }); } catch (e2) { LOG("relaunch cancel watch failed:", e2.message); }
                try { app.quit(); } catch (e) {
                  LOG("relaunch handover quit failed:", e.message);
                  clearRelaunchRequest(relaunchRequestAt);   // quit 未发生：撤回请求，防 monitor 收尾后误拉起
                  relaunchRequestAt = 0;
                  unhideWindows();
                }
                return;
              }
              /* v245：宿主退出屏障（prepareAppQuit 等 host 子进程树回收，macOS 7.5s 强杀/9s 上限）
               * 期间窗口全程可见——先隐藏全部窗口给出「立即退出」的视觉反馈，清理链后台照常，
               * relaunch 后由宿主重建窗口。 */
              try {
                for (const win of BrowserWindow.getAllWindows()) {
                  try { if (win.isVisible()) win.hide(); } catch (e2) { }
                }
              } catch (e2) { LOG("relaunch hide windows failed:", e2.message); }
              try { app.relaunch(); app.quit(); } catch (e) {
                LOG("relaunch failed:", e.message);
                unhideWindows();
              }
            };
            const quitFallback = setTimeout(quitNow, 800);
            /* v245 review 修复：屏障有硬上限（9s），15s 后进程仍在=quit 未发生——恢复窗口可见性；
             * unref 确保哨兵绝不拖住退出（正常路径随进程消亡，测试中不延滞事件循环）。
             * app.isQuitting 非 Electron 内建（宿主不设置）→ 条件恒真兜回 unhide；此时 relaunch
             * 标记已留存，用户随后手动退出会被宿主转成重启——与待重启语义一致，属已知取舍。
             * 交接请求只在「退出被会话保护取消」（relaunchQuitCancelled）时撤回：quit 请求撤回
             * 或 15s 哨兵对慢退出误判都会让 monitor 收尾后无人拉起（issue #372 review）。 */
            const unhideSentinel = setTimeout(() => {
              if (!app.isQuitting && quitArmed) {
                unhideWindows();
                if (relaunchRequestAt && relaunchQuitCancelled) {
                  clearRelaunchRequest(relaunchRequestAt);
                  relaunchRequestAt = 0;
                }
              }
            }, 15000);
            if (unhideSentinel && typeof unhideSentinel.unref === "function") unhideSentinel.unref();
            Promise.resolve(deliverPluginRequest(wc, req.requestId, { ok: true })).then(() => {
              clearTimeout(quitFallback);
              setTimeout(quitNow, 30);
            });
          }
        } else if (req && typeof req.requestId === "string") {   // v180 issue #158：白名单外动作兜底回执——
          // 浮层热更/主进程冷加载的版本错位窗口里，未知动作不再静默丢弃，浮层据此给出「主进程是旧版本」的明确指引
          deliverPluginRequest(wc, req.requestId, { ok: false, error: "unknown action: " + String(req.action).slice(0, 60) });
        }
      }
    }
  } catch (e) { LOG("plugin update request failed:", e.message); }
  finally { pluginRequestBusy = false; }
}
setInterval(pollPluginRequests, 1000);
setInterval(() => { if (pluginUpdater) pluginUpdater.tick().catch((e) => LOG("plugin auto update:", e.message)); }, 60000);
if (pluginUpdater) pluginUpdater.tick().catch((e) => LOG("plugin auto update:", e.message));

function injectOverlay(wc, reload = false) {
  if (!overlaySrc || !isMainWindowState(wc) || wc.isDestroyed() || !isLocalHostPage(wc)) return;   // 外部页面不注入（数据面门控，同 pollPluginRequests）
  /* 规则 27：首注入 / 重注入 = 渲染端全局缓存换代，rev 记录作废，下一帧必为全量（下方暖推即全量）。
   * 规则 28：页面可能是重载后的新文档，wants 缓存作废；窗口句柄此刻必已就绪，补挂可见性事件。 */
  sentRevByWc.delete(wc.id);
  invalidateWants(wc.id);
  hookHostWindowActivity(wc);
  const cleanup = '(function(){if(window.__zusageDispose)window.__zusageDispose();else{document.querySelectorAll(".zusage-root,.zusage-tip-root,.zusage-exc").forEach(function(e){e.remove()});if(window.__zusageRateCleanup)window.__zusageRateCleanup()}window.__zusageOverlay=false;})();\n';
  /* turn-stats.js 先于 overlay.js 注入（IIFE 幂等，重复执行只是重挂 ZUsageTurnStats）：
   * overlay 启动即读取该全局做实时/确定性统计；overlay 缺它时自动降级为 DB 轮询路径。 */
  wc.executeJavaScript((reload ? cleanup : "") + turnStatsSrc + "\n" + overlaySrc, true).then(() => {
    /* 无条件推送：updater 不可用时也要让面板拿到 rateLine 真值（缺省开） */
    pushPluginState(wc, pluginUpdater ? pluginUpdater.status() : {});
    /* 注入即补推最近一次成功快照（v13）：maybeSpawn 的去重在 wants/db mtime 均未变化时
     * 直接短路，新窗口/整页重载后若无新写入就没有下一次推送，条只能停在零值。overlay
     * 装好立刻喂上一帧，数据随后由正常查询链刷新；quota 合并与 onUpdate 补推同款。无统计快照时只要额度开着也推
     * （空壳 + quota），否则统计持续失败期间新注入的页面永远等不到额度。 */
    if (lastGoodPayload || (quotaClient && quotaEnabled())) {
      const warm = (quotaClient && quotaEnabled())
        ? Object.assign({}, quotaPushBase(), { quota: quotaClient.view() }) : lastGoodPayload;
      pushOnce(wc, warm);
    }
    /* 规则 26：首份 diag 还没落盘（首帧早于注入）时，渲染端既已就绪就立即补探一次 */
    if (diagBootPending) collectDiag();
    /* 规则 28：注入入口那次作废只管得住它之前发起的求值（代际对不上会丢弃）。注入在途期间发起的求值排在注入
     * 脚本之后执行，读到的是浮层首个有效 refreshWants 之前的空回退串（输入框未就绪），而它算「成功读」会缓存 5s——
     * 新窗口 / 整页重载后，分栏里的非聚焦会话与远端绑定要等下一个触发点才被看到（聚焦会话恒由 activeSid 带上，
     * 不受影响）。注入脚本完成后再作废一次（换代，丢弃那批在途求值）并安排补拍。 */
    invalidateWants(wc.id);
    scheduleRetry(300);
  }).catch(() => { });
}

const hook = (wc) => {
  if (!isMainWindowState(wc)) return;
  startResident();   // 首个主窗出现即预热常驻 python：与其后 ≤1s 的 wants-eval/页面装载重叠，
                     // 省重启后首查的串行解释器启动；pyRes 已在/无窗/不稳定时内部自拒，
                     // 预热后无查询则随 30s 空闲自停回收（空闲零进程契约不变）。
  wc.on("destroyed", () => {
    /* 规则 27/28：随窗口销毁释放本窗的 rev 记录、wants 缓存与窗口事件挂载标记 */
    sentRevByWc.delete(wc.id);
    invalidateWants(wc.id);
    activityHooked.delete(wc.id);
    activeSid.delete(wc.id);
    windowWorkspaces.delete(wc.id);
    windowTasks.delete(wc.id);
    scopeBindings.delete(wc.id);
    remoteEvidence.delete(wc.id);
    windowQuotaSelections.delete(wc.id);
    if (typeof quotaDetailLocalInflight !== "undefined") {   // 套餐额度明细：本窗全部在途的只读查询随窗终止，不留到超时
      const qdInflight = quotaDetailLocalInflight.get(wc.id);
      if (qdInflight) {
        for (const qdChild of qdInflight.values()) { qdChild.__zuQdSuperseded = true; try { qdChild.kill(); } catch (e) { } }
        qdInflight.clear();
        quotaDetailLocalInflight.delete(wc.id);
      }
    }
    sysmonConfigs.delete(wc.id);
    sysmonPaths.delete(wc.id);
    if (typeof sysmonRcProto === "object" && sysmonRcProto) sysmonRcProto.delete(wc.id);   // 资源中心 V2：协商记录随窗清理
    if (sysmonSubs.delete(wc.id)) sysmonSyncSubscribed();   // v356：窗口销毁摘订阅，末窗关闭即停采样
    invalidateMobileTarget(wc.id);
    syncQuotaProviders();
    if (!hasWindows()) {
      clearTimeout(retryTimer);
      lastHadRemote = false;
      lastWants = "";
      lastStamp = 0;
      stopResident();
    }
  });
  wc.on("did-start-navigation", (event, url, inPlace, isMainFrame) => {
    if (isMainFrame === false || inPlace) return;
    if (mobileTarget && mobileTarget.wc === wc) { mobileDiscovery++; revokeMobileTarget(); }
    /* 规则 27/28：主文档即将换新（渲染端全局缓存随之清空）——rev 记录与 wants 缓存先行作废 */
    sentRevByWc.delete(wc.id);
    invalidateWants(wc.id);
    windowQuotaSelections.set(wc.id, { panes: {} });
    syncQuotaProviders();
  });
  /* 规则 27/28：主文档导航完成（整页重载 / 跳转；SPA 的 pushState 属 did-navigate-in-page，不触发）。
   * did-start-navigation 后导航被取消时这里多删一次记录，代价只是下一帧全量，安全方向。 */
  wc.on("did-navigate", () => { sentRevByWc.delete(wc.id); invalidateWants(wc.id); });
  hookHostWindowActivity(wc);   // 规则 28：窗口可见性/焦点事件（句柄未就绪时由 injectOverlay 重试）
  /* dom-ready 即注入（v13）：did-finish-load 要等全部子资源（图片/字体/懒加载）结束才
   * 触发，重启后条晚出现数秒；dom-ready 在 DOM 可用时到达，overlay 自带输入框轮询等待，
   * 早注入无副作用；did-finish-load 保留兜底（SPA 内部导航后重新装载的情况）。 */
  /* 规则 27/28：页面装载完成 = 渲染端全局缓存换代。rev 记录与 wants 缓存先行作废再注入——injectOverlay
   * 自己也会删，但它对未就绪 / 外部页会早退，did-finish-load 与 dom-ready 必须是独立成立的失效点。 */
  const onLoad = () => { sentRevByWc.delete(wc.id); invalidateWants(wc.id); injectOverlay(wc); };
  wc.on("dom-ready", onLoad);
  wc.on("did-finish-load", onLoad);
  if (wc.isLoading()) return;
  injectOverlay(wc);
};
app.on("web-contents-created", (e, wc) => hook(wc));
for (const wc of webContents.getAllWebContents()) hook(wc);
/* 规则 28：app 级窗口焦点变化也补一拍（窗口自身的 focus 事件之外的双保险） */
app.on("browser-window-focus", onHostWindowActivity);

/* 测试接缝：vm 沙箱加载后取内部引用复现真实控制流；生产加载方（asar 动态 import）不用它。 */
if (typeof module === "object" && module && module.exports) {
  module.exports.__zusageTest = {
    handlePayload, maybeSpawn, isRemoteSid, remoteSids, pendingSids,
    targetByIdentity: () => targetByIdentity,
    parseGitPorcelain, parseNumstat, mergeNumstat, queryGitStatus, gitTick, discoverChildRepos, detectGitOp,
    ipcState: () => ({ activeSid, windowWorkspaces, windowTasks, scopeBindings, remoteEvidence }),
    hotReloadMainModules,   // v258：热替换循环测试入口
    disposeQuotaSubsystem,   // v258：退出清理测试入口（watcher 关闭断言）
    quotaWatcherCount: () => quotaWatchers.length,
    hotModuleState: () => ({ mtimes: { ...hotModuleMtimes }, busy: hotMainBusy, hashes: { ...loadedHashes } }),
    /* F-01（specs/perf-lag-reduction.md 规则 26–28）主进程侧测试入口 */
    pollPluginRequests, pushOnce, requestStatsWake, pushLastGoodFull, hotTickBody, onDbEvent, fireDbEvent,
    windowActivity, syncMainCadence, pluginPollDue,
    perfState: () => ({ sentRevByWc, wantsCache, sent: (id) => ({ ...(sentRevByWc.get(id) || {}) }),
      wakePending, mainPausedNow, pushCount, diagBootPending }),
  };
}

LOG("injected v15 (dom-ready inject + snapshot warm-push after injection, auto remote targets + per-sid multi-server routing, per-pane wants array, resident query mode with idle shutdown + first-window warm-up, renderer bridge probe, answer_rate_line config write, plugin request polling, quota entitlement client, git status chip, diag config switch + default 5s hot tick, plugin request/response protocol with per-request result delivery and quota source feedback, git refresh busy lifecycle)");

app.on("before-quit", () => {
  shuttingDown = true;
  mobileDiscovery++;
  mobileTarget = null;
  if (mobileRelay) { try { mobileRelay.dispose(); } catch (e) { } mobileRelay = null; }
  clearTimeout(retryTimer);
  clearTimeout(debounceTimer);
  debounceTimer = 0;
  wakePending = false;
  clearTimeout(pendingZipDebounce);
  stopResident();
  disposeQuotaSubsystem();   // v258：连同凭据目录 watcher 一并释放（此前 watcher 从不关闭）
  if (dbWatcher) { try { dbWatcher.close(); } catch (e) { } dbWatcher = null; }
  if (pendingZipWatcher) { try { pendingZipWatcher.close(); } catch (e) { } pendingZipWatcher = null; }
  if (pendingZipTimer) { clearInterval(pendingZipTimer); pendingZipTimer = null; }
  clearTimeout(gitWatchTimer);   // v433：git watch 链与其它监听器同款归属清理（进程将退，防御性对称）
  for (const list of gitWatchers.values()) for (const w of list) { try { w.close(); } catch (e) { } }
  gitWatchers.clear();
});
