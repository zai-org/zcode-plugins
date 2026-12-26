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
const { createHash, randomBytes } = require("crypto");
/* 主题按需交付域的内核服务（specs/theme-on-demand.md §8）：验签（crypto）、解压（zlib）、
 * 下载（https）与 vm（themeExec 只编译不运行）。域经 __zusageBind 白名单取得。
 * 切片沙箱（测试接缝）可能没有这些模块：逐个惰性解析，缺了记 null——服务键恒在位，
 * 监督核登记不因此失败；缺模块时主题域在动作层失败（与 resmon 的 originalFs 同款降级）。 */
const themeKernelLibs = (() => {
  const out = {};
  for (const name of ["crypto", "zlib", "https", "vm"]) {
    try { out[name] = require(name); } catch (e) { out[name] = null; }
  }
  return out;
})();
const { app, BrowserWindow, webContents, dialog, nativeImage, Notification, systemPreferences, shell, clipboard } = require("electron");
/* Electron 未打补丁的原生 fs：读 app.asar 归档本身必须绕开 Electron 的归档感知 fs——主进程里 fs 把 *.asar 当目录
 * （stat 报 isDirectory / size 0，open 报 EISDIR；2026-11-29 在真实 Electron 45.2.3 与 ZCode 4.0.0 隔离实例上实测），
 * 用它扫描 app.asar 恒得 null，渲染端会把「未知」按存在计入冲突门、宿主补丁永远冲突暂停。普通 Node（单测 / 独立脚本）
 * 没有该模块 = null。以服务形式交给 resmon 域（lagfix 只读检测扫归档标记）。 */
const originalFs = (function () { try { return require("original-fs"); } catch (e) { return null; } })();
const { fileURLToPath } = require("url");
/* 账号管家（多账号快照/切换/额度）数据面与额度面，vendored 自 jyhua/zcode-account-hub（MIT），见 THIRD_PARTY_NOTICES.md */
let accountCore = null, accountQuota = null;
try {
  accountCore = require("./account-core.cjs");
  accountQuota = require("./account-quota.cjs");
} catch (e) { console.error("[zusage] account hub unavailable"); }

/* 远控身份桥（移动端远控，account-remote.cjs 冷模块）：官方 Web 远控以「当前登录账号」的
 * JWT 注册中继设备，手机须同账号才能配对；patch_install.py 的 getLogin 定向补丁优先调用
 * globalThis.__zusageRemoteLogin()，本钩子按设置（remote_control_enabled + remote_control_account_id）
 * 返回指定快照账号身份，让手机登录的其他账号可以远控本机。未启用/身份不可用一律返回
 * undefined fail-open 回官方原逻辑（以当前账号注册）。懒加载：首次调用才 require，
 * 未启用时除一次 mtime 缓存的配置读取外零开销（启动安全契约：无定时器无监听）。 */
let accountRemote = null;
globalThis.__zusageRemoteLogin = async () => {
  try {
    // 非主实例（深链短命实例）同样不读凭据：账号管家整体按未启用降级（issue #638）
    if (readCfgCached().account_hub_enabled !== true || !ahPrimaryInstance()) return undefined;
    if (!accountRemote) {
      accountRemote = require("./account-remote.cjs");
      accountRemote.init({ readCfg: readCfgCached, log: LOG, core: accountCore });
    }
    return await accountRemote.remoteLogin();
  } catch (e) { try { LOG("remote login bridge failed:", (e && e.message) || e); } catch (e2) { } return undefined; }
};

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
/* `_tracked` 是 loader 的重启契约，与本次是否算出摘要解耦：ack_restart 对
 * 「在契约里但读失败」的文件必须保留 marker，只剔除这个 loader 根本不会加载的
 * 文件（如旧 runtime inject-main.cjs 被 preserved 时新增的冷模块）。这里保留完整
 * 意图清单；loadedHashes 只放真正算出 digest 的文件。 */
const LOADER_TRACKED = ["inject-main.cjs", "plugin-updater.cjs", "plugin-release.cjs", "plugin-storage.cjs", "quota-client.cjs", "model-puller.cjs", "engine-patch.cjs", "mobile-relay.cjs", "sysmon-client.cjs", "python-runtime.cjs", "pet-library.cjs", "fastfetch-manager.cjs", "overlay.js", "zusage.py", "account-core.cjs", "account-quota.cjs", "account-remote.cjs", "main-supervisor.cjs", "domain-git.cjs", "domain-turn-text.cjs", "domain-release-notes.cjs", "domain-usage-detail.cjs", "domain-project-icons.cjs", "domain-market-settings.cjs", "domain-stats-pump.cjs", "domain-resmon.cjs", "domain-enhance.cjs", "domain-quota-detail.cjs", "domain-settings.cjs", "domain-sysmon.cjs", "domain-supporters.cjs", "domain-performance.cjs", "domain-theme.cjs", "theme-contract.cjs", "theme-json.cjs", "theme-store.cjs", "theme-store-worker.py", "theme-trust.cjs"];
const ACCOUNT_TRACKED = new Set(["account-core.cjs", "account-quota.cjs", "account-remote.cjs"]);
const loadedHashes = { _loadedAt: Date.now() - process.uptime() * 1000, _tracked: LOADER_TRACKED.slice() };
for (const name of LOADER_TRACKED) {
  if (ACCOUNT_TRACKED.has(name) && !(accountCore && accountQuota)) continue;
  try { loadedHashes[name] = createHash("sha256").update(fs.readFileSync(path.join(HERE, name))).digest("hex"); }
  catch (e) { LOG("startup fingerprint unavailable:", name, e.message); }
}
/* 主进程业务域监督核的实例（文件尾部「主进程业务域」一节创建）。声明前置：常驻查询泵的转发函数在模块求值期间
 * 就可能被调用（额度初始化会读最近一次成功快照），而实例要等域登记之后才创建。 */
let mainRuntime = null;
/* ---------- 统一 Python 运行时解析（python-runtime.cjs 热模块）----------
 * config python_path 过期/托管资源轮换后，旧口径（只读这一个值）会 ENOENT 永久卡死；解析器按
 * config → 托管稳定入口 → 平台默认 候选链探测并缓存，冷启动窗/解析器缺席时回退旧口径不变。 */
let pyRuntime = null;
function initPythonRuntime() {
  try {
    const { createPythonRuntime } = require("./python-runtime.cjs");
    pyRuntime = createPythonRuntime({ runtimeDir: HERE, configPath: CONFIG, log: (...a) => LOG("python-runtime:", ...a) });
  } catch (e) { pyRuntime = null; LOG("python runtime resolver unavailable:", e.message); }
  if (pyRuntime) { try { pyRuntime.resolve("boot").catch(() => { }); } catch (e) { } }   // 预热，不阻塞启动
  return pyRuntime;
}
/* 同步取当前应使用的解释器 argv 前缀；py -3 场景 exe=py、pre=["-3"]，调用方一律 concat 使用。 */
function pythonArgv() {
  const cur = pyRuntime && pyRuntime.currentSync();
  if (cur) return { exe: cur.executable, pre: cur.prefixArgs, source: cur.source, epoch: cur.epoch };
  const c = readCfg() || readCfgDefaults();   // 冷启动窗兜底（解析就绪时不走到这里；readCfgCached 在本函数之后定义，切片场景不可依赖）；读失败沿默认解释器
  return { exe: c.python_path || (process.platform === "win32" ? "python" : "python3"), pre: [], source: "config-fallback", epoch: 0 };
}
/* 业务 spawn 遇到「解释器未启动」类失败（ENOENT/9009 等 spawn 期错误）时的会话中期自愈：
 * 撤销当前解析（currentSync 立即回落旧口径）并异步重探一次（单飞在解析器内），托管资源
 * 会话中轮换 / SessionStart 改写 python_path 后无需重启即可恢复（A8-F1）。业务脚本已启动
 * 后的失败不走这里——不换解释器重放业务请求。 */
function reprobePython(reason) {
  if (!pyRuntime) return;
  try { pyRuntime.invalidate(reason); pyRuntime.resolve("reprobe").catch(() => { }); } catch (e) { }
}

function acknowledgeRestart(done) {
  const helper = path.join(HERE, "runtime_lock.py");
  const finish = () => {
    if (typeof done === "function") { try { done(); } catch (e) { LOG("restart ack callback failed:", e.message); } }
  };
  if (!fs.existsSync(helper)) { finish(); return Promise.resolve(); }
  return new Promise((resolve) => {
    const pa = pythonArgv();
    execFile(pa.exe, pa.pre.concat([helper, "--ack-restart", HERE, JSON.stringify(loadedHashes)]),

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
  /* 读失败/半截 JSON 返回 null（readCfgCached 沿用旧缓存），绝不把默认壳当成新配置缓存——
   * 否则杀软/配置替换间隙的一次 EBUSY 会让 account_hub_enabled 等扁平键「消失」几分钟：
   * 账号管家广播 enabled:false，设置分区勾选自己翻灰（2026-12-01 用户实测）。文件真缺失
   * （首次启动）由 readCfgCached 给默认壳。 */
  let txt;
  try { txt = fs.readFileSync(CONFIG, "utf8"); } catch (e) { return null; }
  let parsed;
  try { parsed = JSON.parse(txt); } catch (e) { return null; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;   // {} 是合法配置（全部默认）——半截写入的症状是解析失败，仍然拒
  const c = { resident: true };
  Object.assign(c, parsed);
  /* 缺省/空值统一按平台定解释器：Windows 无 python3，macOS/Linux 未必有 python；
     三个 spawn 点直接读 python_path，归一只能在这里做 */
  c.python_path = c.python_path || (process.platform === "win32" ? "python" : "python3");
  return c;
}
function readCfgDefaults() {
  const c = { resident: true };
  c.python_path = process.platform === "win32" ? "python" : "python3";
  return c;
}

/* config.json 内容缓存：热更新定时器按 hotTickMs 周期触发，改为 stat mtime 判变化后才读文件 */
let cfgMtime = 0;
let cfgCache = null;
function readCfgCached() {
  let m = 0;
  try { m = fs.statSync(CONFIG).mtimeMs; } catch (e) { }
  if (!cfgCache || m !== cfgMtime) {
    const c = readCfg();
    if (c) { cfgMtime = m; cfgCache = c; }   // 只有读到完整配置才更新缓存与 mtime
    else if (!cfgCache) { cfgCache = readCfgDefaults(); cfgMtime = 0; }   // 从未读到过（首次启动文件缺失）：默认壳，文件出现后再试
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

/* ---------- 主题按需交付：冷层只保留最薄注入（specs/theme-on-demand.md §8）----------
 * 业务全部在 domain-theme.cjs（按需下载/验签/锁/操作状态机）。这里只有：
 * 窗口销毁回调登记、两个执行原语（themeExec / pushThemeEvent）。
 * 旧 THEME_ENGINE 主世界交付链（deliverThemeEngine/kickThemeEngine/loadThemeEngine/热换块/
 * themeEngineCache）已整体删除：下载内容只经 themeExec 进隔离世界（world 1010）。 */
const THEME_WORLD_ID = 1010;
const themeGoneCallbacks = new Set();
function onWebContentsGone(cb) {
  themeGoneCallbacks.add(cb);
  return () => themeGoneCallbacks.delete(cb);
}
function themeWindowGone(wc) {   // destroyed / did-navigate：清除该窗的操作令牌、订阅与载入记账
  if (wc) themeDrainStop(wc.id);   // #32：该窗在途的定向取件一并停
  for (const cb of themeGoneCallbacks) { try { cb(wc); } catch (e) { } }
}
/* 位置卫兵：执行瞬间的主框架 URL 逐字比对——门检查与脚本执行之间的导航竞态把包字节落进
 * 外页时在这里拦下（与 isLocalHostPage 同口径，URL 全形比较跨平台同构，A09-02/R1a-01）。 */
function themeGuardFor(wc) {
  let expected = "";
  try { expected = String(wc.getURL() || "").split("#")[0].split("?")[0]; } catch (e) { }
  if (!expected) return 'if (typeof location === "undefined" || String(location.protocol) !== "file:") throw new Error("zusage theme: non-local document");\n';
  return 'if (typeof location === "undefined" || String(location.protocol) !== "file:" || String(location.href).split("#")[0].split("?")[0] !== ' + JSON.stringify(expected) + ') throw new Error("zusage theme: non-local document");\n';
}
/* 隔离世界执行原语：vm.Script 只编译不运行做语法校验，然后把同一份内存字符串交给
 * wc.executeJavaScriptInIsolatedWorld(1010, …)，20s 超时。成功 resolve {ok,result}，
 * 失败 resolve {ok:false,error}（unsupported_target / compile_failed / exec_timeout / exec_failed）。 */
function themeExec(wc, code, label) {
  if (!wc || wc.isDestroyed() || !isMainWindowState(wc) || !isLocalHostPage(wc)) return Promise.resolve({ ok: false, error: "unsupported_target" });
  const full = themeGuardFor(wc) + String(code);
  try { new themeKernelLibs.vm.Script(full, { filename: String(label || "zusage-theme-boot") }); } catch (e) { return Promise.resolve({ ok: false, error: "compile_failed" }); }
  let settled = false;
  let timer = null;
  return new Promise((resolve) => {
    const settle = (r) => { if (!settled) { settled = true; if (timer !== null) clearTimeout(timer); resolve(r); } };
    timer = setTimeout(() => settle({ ok: false, error: "exec_timeout" }), 20000);
    try {
      Promise.resolve(wc.executeJavaScriptInIsolatedWorld(THEME_WORLD_ID, [{ code: full, url: "zusage-theme://pkg" }], false)).then(
        (result) => settle({ ok: true, result }),
        (e) => {   // 回执只给分类；隔离世界里的真实异常只进主进程日志（截断、不外传）——否则真机上只剩一个 init_failed 无从排查
          LOG("theme exec failed:", String(e && e.message || e).slice(0, 300));
          settle({ ok: false, error: "exec_failed" });
        });
    } catch (e) { settle({ ok: false, error: "exec_failed" }); }
  });
}
/* 主题事件推送到渲染端主世界（progress / trial；specs §8.4）。 */
function pushThemeEvent(wc, evt) {
  if (!wc || wc.isDestroyed() || !isMainWindowState(wc) || !isLocalHostPage(wc) || !evt || typeof evt !== "object") return false;
  const payload = JSON.stringify(evt).replace(/[\u2028\u2029]/g, (c) => c === "\u2028" ? "\\u2028" : "\\u2029");
  try {
    Promise.resolve(wc.executeJavaScript("window.__zusageThemeEvent && window.__zusageThemeEvent(" + payload + ")", true)).catch(() => { });
  } catch (e) { return false; }
  if (evt.type === "trial") themeDrainStart(wc, evt);   // #32：试运行开始＝开始定向取件
  else if (evt.type === "progress") themeDrainFinish(wc, evt);   // 该操作的终态进度＝停
  return true;
}

/* 主题试运行期间的定向取件（#32）：规则 28 的常规轮询在窗口失焦时 5 s 一拍、每拍 8 条，试用实例的首帧回执
 * theme-ready 排在设置面板打开时入队的其他请求后面，域的 8 s 启动超时等不到它（2026-12-17 隔离实例实测：面板误报
 * 「场景初始化失败」，迟到的回执再被回 unknown_operation）。请求通道的节拍归内核管，所以取件循环也在这里：
 * trial 事件推出后每 THEME_DRAIN_MS 只取走该窗口 theme- 前缀的请求，经原路 domainInvoke("theme","handleRequest")
 * 进域（与 pollPluginRequests 的域路由同一出口、同一回执形状）；该操作的终态进度（done／failed／cancelled）一到即停，
 * 至多 THEME_DRAIN_TICKS 拍（12 s，盖过 8 s 启动超时）。窗口销毁、离开本地主页也停；同一窗口再次试运行以新的一次为准。
 * 域文件零改动。 */
const THEME_DRAIN_MS = 500, THEME_DRAIN_TICKS = 24;
const themeDrains = new Map();   // wc.id → { wc, operationId, timer, ticks }
function themeDrainStop(wcId) {
  const d = themeDrains.get(wcId);
  if (!d) return;
  themeDrains.delete(wcId);
  if (d.timer !== null) clearTimeout(d.timer);
}
function themeDrainArm(d) { d.timer = setTimeout(() => themeDrainTick(d), THEME_DRAIN_MS); }
function themeDrainStart(wc, evt) {
  themeDrainStop(wc.id);
  const d = { wc, operationId: evt.operationId, timer: null, ticks: THEME_DRAIN_TICKS };
  themeDrains.set(wc.id, d);
  themeDrainArm(d);
}
function themeDrainFinish(wc, evt) {
  const d = themeDrains.get(wc.id);
  if (d && d.operationId === evt.operationId && (evt.stage === "done" || evt.stage === "failed" || evt.stage === "cancelled")) themeDrainStop(wc.id);
}
function themeDrainTick(d) {
  d.timer = null;
  if (themeDrains.get(d.wc.id) !== d) return;
  if (d.wc.isDestroyed() || !isMainWindowState(d.wc) || !isLocalHostPage(d.wc) || d.ticks-- <= 0) { themeDrains.delete(d.wc.id); return; }   // 取满 THEME_DRAIN_TICKS 拍（下一拍只收尾不取）
  themeTakeRequests(d.wc).then((list) => {
    /* 取走即必须分发：请求已从队列摘除，常规轮询不会再见到它。取件在途时操作收尾（或窗口换了新的一次试运行）
     * 也照常进域——迟到的 theme-ready 由域按一次性令牌回 unknown_operation。是否续排下一拍才看取件是否仍在途。 */
    for (const req of list) {
      try { domainInvoke("theme", "handleRequest", [req, d.wc]).catch(() => deliverPluginRequest(d.wc, req.requestId, { ok: false, error: "unavailable", reason: "internal" })); } catch (e) { }
    }
    if (themeDrains.get(d.wc.id) === d) themeDrainArm(d);
  });
}
/* 主题试运行期间的定向取件（#32）：只取走该窗口请求队列里 theme- 前缀的请求，返回数组。规则 28 的常规轮询在窗口
 * 失焦时 5 s 一拍、每拍 8 条，试用实例的首帧回执 theme-ready 排在设置面板打开时入队的其他请求后面，8 s 启动超时
 * 等不到它（2026-12-17 隔离实例实测：误报「场景初始化失败」）。域只在一次试运行期间按短节拍调用，试运行一结束即停；
 * 页内一次性 splice，与 pollPluginRequests 的 splice(0,8) 互斥——同一条请求不会被两边各取一次。
 * 同过本地主页门；1 s 无果、抛错或非数组一律按空数组处理。 */
const THEME_TAKE_REQUESTS = '(function(){var q=window.__zusagePluginRequests;if(!Array.isArray(q))return [];var out=[];for(var i=q.length-1;i>=0;i--){if(q[i]&&typeof q[i].action==="string"&&q[i].action.indexOf("theme-")===0){out.unshift(q.splice(i,1)[0])}}return out})()';
function themeTakeRequests(wc) {
  if (!wc || wc.isDestroyed() || !isMainWindowState(wc) || !isLocalHostPage(wc)) return Promise.resolve([]);
  let timer = null;
  return new Promise((resolve) => {
    const done = (list) => { if (timer !== null) clearTimeout(timer); resolve(Array.isArray(list) ? list : []); };
    timer = setTimeout(() => done([]), 1000);
    try { Promise.resolve(wc.executeJavaScript(THEME_TAKE_REQUESTS, true)).then(done, () => done([])); } catch (e) { done([]); }
  });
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
  if (changed) {
    LOG("overlay assets changed, hot-reloading");
    for (const wc of webContents.getAllWebContents()) {
      if (!isMainWindowState(wc) || wc.isDestroyed()) continue;
      injectOverlay(wc, true);
    }
  }
}

function isMainWindowState(wc) {
  try { return wc.getType() === "window"; } catch (e) { return false; }
}

/* 规则 27：speed_history / all_projects / speed_days 推送指纹去重。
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
/* issue #926 T3：同一文档不重复传输 overlay（约 6.4MB）。dom-ready 与 did-finish-load 都会调 injectOverlay，
 * 第二次的脚本执行到开头就返回——主进程按 wc.id 记「本文档的注入在途或已成功」，有记录且非热更（reload !== true）时
 * 只补推、不再传脚本。记账必须在发起注入时同步写：两个事件可能都在第一次注入完成前到达，先探渲染端再决定会漏判。
 * 失效：注入失败（catch）、主框架新导航（did-navigate）、窗口销毁、已销毁窗口的兜底修剪。 */
const overlaySentByWc = new Map();
/* issue #1010：注入失败的有界退避重试。装载事件（dom-ready / did-finish-load）只在导航时来，冷启动
 * 一次失败原先要等下一次导航才有机会补注——这份文档可能永远不再导航，条就永远不在。按时间维度补试
 * 4 次（合计约 57 秒），跨过宿主启动慢、渲染层暂时不可执行这类瞬时故障。随窗生灭（destroyed / 兜底
 * 修剪），新文档（did-navigate）重置计数重新给满预算。 */
const OVERLAY_RETRY_DELAYS = [2000, 5000, 20000, 30000];
const overlayRetryTimerByWc = new Map();   // wc.id → 待触发的重试定时器（每窗至多一个，不叠加）
const overlayRetryCountByWc = new Map();   // wc.id → 本文档已重试次数
const overlaySkipLoggedByWc = new Set();   // 守卫跳过日志的「每文档至多一行」限流（同 issue #1010）
const hiddenWindows = new Set();
const pushGenerationByWc = new Map();
const restorePushByWc = new Map();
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

function pushOnce(wc, payload, onSettled) {
  if (!isMainWindowState(wc) || wc.isDestroyed() || !isLocalHostPage(wc) || !payload || typeof payload !== "object") return;
  const generation = (pushGenerationByWc.get(wc.id) || 0) + 1;
  pushGenerationByWc.set(wc.id, generation);
  if (windowHidden(wc)) { hiddenWindows.add(wc.id); return; }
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
  applyRevDedup(wc.id, obj);   // 可见性门之后登记：隐藏跳过不消费 rev
  /* U+2028/2029 转义：JSON.stringify 会输出裸字符，放进 executeJavaScript 字符串字面量
   * 有语法风险（zusage.py 侧 ensure_ascii 的同款考量；会话标题可能含任意文本） */
  const js = `window.__zusageUpdate && window.__zusageUpdate(${JSON.stringify(obj).replace(/[\u2028\u2029]/g, (c) => c === "\u2028" ? "\\u2028" : "\\u2029")})`;
  /* 恢复推送若被页面拒绝，保留 hiddenWindows 欠账；下一窗口事件/热节拍清 rev 后重试全帧。 */
  wc.executeJavaScript(js, true).then(() => {
    if (!webContents.getAllWebContents().includes(wc)) return;
    if (onSettled) onSettled(true);
    if (pushGenerationByWc.get(wc.id) !== generation) return;
    if (windowHidden(wc)) hiddenWindows.add(wc.id); else hiddenWindows.delete(wc.id);
  }).catch(() => {
    if (!webContents.getAllWebContents().includes(wc)) return;
    if (onSettled) onSettled(false);
  });
}

function pushWindowRestore(wc, payload) {
  const generation = (restorePushByWc.get(wc.id) || 0) + 1;
  restorePushByWc.set(wc.id, generation);
  hiddenWindows.add(wc.id);
  pushOnce(wc, payload, (succeeded) => {
    if (restorePushByWc.get(wc.id) !== generation) return;
    if (succeeded && !windowHidden(wc)) hiddenWindows.delete(wc.id);
    else hiddenWindows.add(wc.id);
  });
}

/* 规则 22 / 28：渲染端切回可见（300ms 槽）经插件请求通道请求立即补拉一帧。不等 activity_min_ms
 * 间隔，但仍受规则 16 的慢帧冷却约束（冷却期内保留请求，由到点的 scheduleRetry 补拍）；查询在途
 * 或正在收集 wants 时忽略——那一帧本来就会推。返回是否受理（回执给渲染端）。 */
/* 实现在常驻查询泵域（domain-stats-pump.cjs）：返回是否受理（回执给渲染端），域停用时回 false（回执 busy）。 */
function requestStatsWake() { return pumpSync("requestStatsWake") === true; }

/* 规则 28：主进程后台节奏按宿主窗口状态分档。判定只读宿主窗口状态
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
function windowHidden(wc) {
  const win = hostWindowOf(wc);
  if (!win) return false;
  try { return !win.isVisible() || win.isMinimized(); }
  catch (e) { return false; }
}
function invalidateWindowPush(wcId) {
  hiddenWindows.delete(wcId);
  pushGenerationByWc.delete(wcId);
  restorePushByWc.delete(wcId);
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
  pumpSync("visibilityChanged");
  /* 规则 29：系统状态采样器在全部窗口隐藏时放宽到 max(intervalMs, 30000)，恢复可见立即补采一拍 */
  sysmonSync("setHidden", mainPausedNow);
  if (mainPausedNow) return;
  for (const wc of webContents.getAllWebContents()) {
    if (isMainWindowState(wc) && !wc.isDestroyed() && isLocalHostPage(wc) && windowHidden(wc)) hiddenWindows.add(wc.id);
  }
  for (const wc of webContents.getAllWebContents()) restoreHiddenWindow(wc);
  if (!event) return;
  pluginPolledAt = 0;
  pollPluginRequests();
  if (wasPaused) { hotTickBody(true); maybeSpawn(); }
}
function restoreHiddenWindow(wc) {
  if (!hiddenWindows.has(wc.id) || windowHidden(wc) || !isMainWindowState(wc) || wc.isDestroyed() || !isLocalHostPage(wc)) return;
  sentRevByWc.delete(wc.id);
  const pumpState = pumpSync("state");
  const warm = Object.assign({}, quotaPushBase(), { stats_error: pumpState && pumpState.statsError || undefined });
  if (quotaClient && quotaDataEnabled()) {
    try { warm.quota = quotaClient.view(); } catch (e) { LOG("quota view failed during window restore:", e && e.message); }
  }
  pushWindowRestore(wc, warm);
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
    for (const ev of ["show", "restore", "focus", "hide", "minimize"]) win.on(ev, onHostWindowActivity);
    activityHooked.add(wc.id);
  } catch (e) { }
}

/* 规则 28：wants（各窗口上报的会话 id 集）5s 内复用，请求集未变不重算。缓存只存各窗口 wants 求值的
 * 原始返回串，按窗口 id 对齐；窗口集合变化、导航 / 重载 / 重注入、窗口 IPC（焦点会话 / 工作区 / 任务）
 * 变化即作废该窗——会话切换仍即时生效，渲染端自发的 pane 级切换（无 IPC）最晚 5s 被看到。
 * 主进程内存，不落盘。 */
const WANTS_REUSE_MS = 5000;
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
const windowQuotaSelections = new Map();   // webContents.id → {panes, fixedSourceIds: string[]}（issue 982：固定来源按窗口存数组，空数组＝明确无固定）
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

/* 远端粘性标记、待重试表与身份→目标键映射是常驻查询泵域的状态；isRemoteSid 留作转发（测试接缝用）。 */
function isRemoteSid(s) { return pumpSync("isRemoteSid", s) === true; }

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
/* 「ZCode 更新后自动重启一次以装载状态栏」（⚙ 面板，默认关）：config.json 的 heal_second_jump_enabled，
 * 只有显式 true 才开——修复链「自动修复后不替用户重启」是明文规则，开关即豁免凭据；
 * 真值消费方是 patch_install.py 的 second-jump 等待器（直接读同一份 config.json）。 */
function healSecondJumpEnabled() { return readCfgCached().heal_second_jump_enabled === true; }
/* v344 增强提示词开关：config.json 的 enhance_enabled（缺省开，显式 false 才关）。
 * 关闭即停按钮渲染与 prompt-enhance 动作入口（动作入口 fail-closed 双保险）；
 * 调用仍按用户主动点击发起，不加任何后台周期行为。 */
function enhanceEnabled() { return readCfgCached().enhance_enabled !== false; }
function suggestEnabled() { return readCfgCached().suggest_enabled !== false; }
function quotaDataEnabled() { return quotaEnabled() || resetBadgeEnabled(); }
/* 套餐额度消耗明细：config.json 的五个偏好键 + 保留天数 + 缓存时长。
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
    if (allowFixedSources) for (const sid of selection.fixedSourceIds || []) fixedSources.add(sid);   // issue 982：跨窗口按集合取并集（旧形状无该字段时为空）
  }
  const good = pumpSync("lastGoodPayload");   // 最近一次成功快照在常驻查询泵域里
  if (hasWindow && !hasSelections && good) {   // 旧渲染器未上报时，按各会话最近完成请求兼容
    for (const row of [good.session, ...(good.recent || [])]) {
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
  /* issue 982 多来源额度监控：固定来源按数组上报。fixedSourceIds 存在即为权威（空数组＝明确无固定，不把旧单值
   * 并回）；只有旧渲染器才单带 fixedSourceId，包成单元素。沿用单值时代的 valid / 长度 / 控制字符 / 格式校验，
   * 条数封顶；任一表项不合法整包原子拒绝（return：本窗口上一轮的选择原样保留，不写入半套）。
   * 合法但未知的来源放行到 quota-client（它按适配器存在性过滤，未知来源不发请求）。 */
  const sourceOk = (id) => typeof id === "string" && valid(id, 256) && !!id && /^[a-z0-9-]+(?::[\s\S]{1,160})?$/.test(id);
  let fixedSourceIds;
  if (req.fixedSourceIds !== undefined) {
    if (!Array.isArray(req.fixedSourceIds) || req.fixedSourceIds.length > 16) return;
    for (const id of req.fixedSourceIds) if (!sourceOk(id)) return;
    fixedSourceIds = Array.from(new Set(req.fixedSourceIds));
  } else {
    const fixedSourceId = req.fixedSourceId === undefined ? "" : req.fixedSourceId;
    if (!valid(fixedSourceId, 256) || (fixedSourceId && !/^[a-z0-9-]+(?::[\s\S]{1,160})?$/.test(fixedSourceId))) return;
    fixedSourceIds = fixedSourceId ? [fixedSourceId] : [];
  }
  for (const [pid, sel] of entries) {
    if (!/^[A-Za-z0-9_-]{1,96}$/.test(pid) || !sel || typeof sel !== "object" ||
        !valid(sel.sid, 80) || !valid(sel.providerId, 160) || !valid(sel.modelId, 160) ||
        (sel.sid && !/^[A-Za-z0-9_-]+$/.test(sel.sid))) return;
    panes[pid] = { sid: sel.sid, providerId: sel.providerId, modelId: sel.modelId };
  }
  windowQuotaSelections.set(wc.id, { panes, fixedSourceIds });   // 全量替换：关 pane/导航后旧选择不会残留
  syncQuotaProviders();
  webContents.getAllWebContents().forEach((target) => pushPluginState(target, pluginUpdater ? pluginUpdater.status() : {}));
  if (quotaClient && quotaDataEnabled()) {
    const payload = Object.assign({}, quotaPushBase(), { quota: quotaClient.view() });
    for (const target of webContents.getAllWebContents()) pushOnce(target, payload);
  }
}
/* 载荷处理（远端粘性与待重试表、额度合并、按窗口推送、diag 落盘门控）：实现在常驻查询泵域，这里只转发。 */
function handlePayload(payload) { return pumpSync("handlePayload", payload); }

/* 诊断落盘（每个窗口各自的 __zusageDiag 写 diag-<n>.json，多窗口互不覆盖）：实现在常驻查询泵域，这里只转发。
 * collectDiagIfPending 供 injectOverlay 成功后补探——首帧可能早于注入（读回 null 不落盘），而空闲会话的
 * 下一帧要等到第 16 次推送才来，install_monitor 会在 120 秒后才见不到注入证据。 */
function collectDiag() { return pumpSync("collectDiag"); }
function collectDiagIfPending() { return pumpSync("collectDiagIfPending"); }

/* ---------- 常驻查询泵（stats-pump 域）的稳定转发 ----------
 * 泵的实现（常驻 python 进程、一次性回退查询、调度、载荷处理、db 目录监听）在 domain-stats-pump.cjs，由
 * main-supervisor.cjs 按代际装配；本文件只留同名转发函数，内核与测试接缝照旧按名字调用。转发一律同步（泵的入口
 * 都是同步起停、异步结算）：经 pumpSync 交给此刻的在用代；域停用（装配失败、监督核缺席、宿主退出中）时回
 * undefined / false——状态条拿不到统计，宿主与其它功能照常。 */
let shuttingDown = false;
function hasWindows() {
  return webContents.getAllWebContents().some((wc) => isMainWindowState(wc) && !wc.isDestroyed());
}
function residentAllowed() { return pumpSync("residentAllowed") === true; }
function stopResident(restart = false) { return pumpSync("stopResident", restart); }
function startResident() { return pumpSync("startResident"); }
function killResidentForUpgrade() { return pumpSync("killResidentForUpgrade"); }

/* 统一查询入口（常驻 JSON 行协议 / 一次性回退）：实现在常驻查询泵域；这个转发只有测试接缝经 evalCode 直呼。 */
function runQuery(request) { return pumpSync("runQuery", request); }

/* 补拉：限频不满足时安排补拉，保证限频窗口结束后最后一笔写入的数据一定被取到。实现在常驻查询泵域。 */
function scheduleRetry(ms) { return pumpSync("scheduleRetry", ms); }
function maybeSpawn() {
  /* 泵域不在用（残缺安装 / 装配失败 / 已释放）时，窗口事实的兜底修剪由引导层自己扫——修剪不该取决于业务域是否可用；
   * 泵在用时由它在每轮查询前回调 pruneDeadWindows（位置与前置条件照旧），这里不重复扫。 */
  if (!(mainRuntime && mainRuntime.ready("stats-pump"))) sweepDeadWindows();
  return pumpSync("maybeSpawn");
}
/* 已销毁窗口的映射兜底修剪（原在 maybeSpawn 内）：窗口事实归引导层所有、跨代存活，泵在每轮查询前按活窗口集合回调。 */
function pruneDeadWindows(liveIds) {
  for (const id of activeSid.keys()) if (!liveIds.has(id)) activeSid.delete(id);
  for (const id of remoteEvidence.keys()) if (!liveIds.has(id)) remoteEvidence.delete(id);
  /* 已销毁窗口的映射一并修剪（destroyed 回调漏注册时兜底），防长进程内按死 wc.id 无界累积 */
  for (const id of windowWorkspaces.keys()) if (!liveIds.has(id)) windowWorkspaces.delete(id);
  for (const id of windowTasks.keys()) if (!liveIds.has(id)) windowTasks.delete(id);
  for (const id of scopeBindings.keys()) if (!liveIds.has(id)) scopeBindings.delete(id);
  for (const id of windowQuotaSelections.keys()) if (!liveIds.has(id)) windowQuotaSelections.delete(id);
  try { sysmonSync("pruneWindows", liveIds); } catch (e) { }   // v356：兜底清订阅（destroyed 常规路径之外），实现在 sysmon 域；域不在用时没有订阅可清
  /* 规则 27/28：已销毁窗口的 rev 记录与 wants 缓存一并修剪（destroyed 回调漏注册时兜底），防长进程内无界累积 */
  for (const id of sentRevByWc.keys()) if (!liveIds.has(id)) sentRevByWc.delete(id);
  for (const id of overlaySentByWc.keys()) if (!liveIds.has(id)) overlaySentByWc.delete(id);   // issue #926 T3：注入记账同款兜底
  for (const id of overlayRetryTimerByWc.keys()) if (!liveIds.has(id)) { clearTimeout(overlayRetryTimerByWc.get(id)); overlayRetryTimerByWc.delete(id); }   // issue #1010：死窗的待触发重试随修剪撤销
  for (const id of overlayRetryCountByWc.keys()) if (!liveIds.has(id)) overlayRetryCountByWc.delete(id);
  for (const id of overlaySkipLoggedByWc) if (!liveIds.has(id)) overlaySkipLoggedByWc.delete(id);
  for (const id of hiddenWindows) if (!liveIds.has(id)) hiddenWindows.delete(id);
  for (const id of pushGenerationByWc.keys()) if (!liveIds.has(id)) pushGenerationByWc.delete(id);
  for (const id of restorePushByWc.keys()) if (!liveIds.has(id)) restorePushByWc.delete(id);
  for (const id of wantsCache.keys()) if (!liveIds.has(id)) wantsCache.delete(id);
  for (const id of wantsGen.keys()) if (!liveIds.has(id)) wantsGen.delete(id);
}
/* 泵域不在用时的同款扫描：前置条件与原 maybeSpawn 头部一致（退出中 / 无窗 / 没有宿主本地页窗口时不扫）。 */
function sweepDeadWindows() {
  if (shuttingDown || !hasWindows()) return;
  const wcs = webContents.getAllWebContents().filter((wc) => isMainWindowState(wc) && !wc.isDestroyed());
  if (wcs.length) pruneDeadWindows(new Set(wcs.map((wc) => wc.id)));
}
/* 远端轮询间隔（config.remote.poll_ms，下限 1s）：常驻查询泵与手机中继共用的配置口径，留在引导层——泵经依赖取用。 */
function remotePollMs() {
  const r = readCfgCached().remote;
  return Math.max(1000, (r && r.poll_ms | 0) || 3000);
}

/* db 目录监听（规则 28 的按上帧耗时节流）与 db 事件分发：实现在常驻查询泵域（domain-stats-pump.cjs），这里只留同名转发函数。 */
function fireDbEvent() { return pumpSync("fireDbEvent"); }
function onDbEvent(ev, f) { return pumpSync("onDbEvent", ev, f); }
function watchDb() { return pumpSync("watchDb"); }

/* overlay / zusage.py 热更新检查（stat mtime，开销可忽略）；config.hot_reload=false 可关闭
 * （发布/稳定形态：改文件需重启 ZCode 才生效），开关改动随下次心跳生效。
 * zusage.py 变化时重启常驻进程（serve 进程驻内存的是旧代码）；顺带 stat config mtime。
 * 间隔启动时定死（仿下方 heartbeat 注册期读配置先例）：显式 true 是开发档 2s，缺省 5s
 * 收敛常驻 stat 开销（热更新最晚多等 3s 生效）；false 仍每次 tick 现读、即时禁用。 */
const hotTickMs = (readCfg() || readCfgDefaults()).hot_reload === true ? 2000 : 5000;   // 读失败沿用默认（5s）
/* ---------- v684 app.asar 换名（TCC「App Management」根治）----------
 * 安装链（Python，住在应用外的数据目录）写 /Applications 里的应用包＝「别的应用在改应用」，
 * 会被 TCC App Management 拦（2026-12-07 4.2.0 实测）；而运行中的 ZCode 改自己的包＝自我
 * 更新语义零授权（宿主自己的更新器同款）。Python 把待换包备好并在 RUNTIME 落
 * asar-swap-request.json 后，本节随热更节拍消费：形状/新鲜度/归属门（只认本进程
 * resourcesPath 的 app.asar）→ renameSync → 写 ack → 撤请求。任何校验失败 ack ok:false
 * 撤请求，Python 回退直改＋授权指引——宁可回退，不冒险换坏宿主。用 originalFs 绕开
 * Electron 对 *.asar 的归档感知 fs（rename/stat 语义要保持原生）；普通 Node 单测无该模块
 * 时回退普通 fs（无归档补丁，等价）。 */
function consumeAsarSwapRequest() {
  /* v684 审查：消费器挂在 heal_second_jump_enabled 显式 true 上——无门控常开＝把改自身
   * asar 的授权开放给本机任意用户级进程（伪造请求→换入任意文件→下次启动进程内执行）。
   * 开关即豁免凭据，与 second-jump 同一哲学；Python 侧同门，避免未开关时空等 25s。 */
  if (readCfgCached().heal_second_jump_enabled !== true) return;
  const reqPath = path.join(HERE, "asar-swap-request.json");
  const ackPath = path.join(HERE, "asar-swap-ack.json");
  const nodeFs = originalFs || fs;
  let req;
  try {
    req = JSON.parse(nodeFs.readFileSync(reqPath, "utf-8"));
  } catch (e) {
    return;   // 常态：无请求文件
  }
  const finish = (data) => {
    try { nodeFs.writeFileSync(ackPath, JSON.stringify(data)); } catch (e) { }
    try { nodeFs.unlinkSync(reqPath); } catch (e) { }
  };
  try {
    const now = Date.now();
    if (!req || req.version !== 1 || typeof req.id !== "string" || typeof req.stage !== "string"
        || typeof req.target !== "string" || typeof req.size !== "number"
        || !Number.isFinite(req.createdAt)) {
      return finish({ version: 1, id: String((req && req.id) || ""), ok: false, why: "invalid" });
    }
    /* createdAt 毫秒为契约单位；容错秒值（<1e11）自动 ×1000，防两侧单位漂移（v684 审查 BLOCKER）。
     * 新鲜度窗 2 分钟：Python 25s 等待＋撤请求是常态，窗只覆盖写方崩溃残留；同窗内同路径
     * 重写半成品且尺寸撞车的窗口随之收窄。 */
    const created = req.createdAt < 1e11 ? req.createdAt * 1000 : req.createdAt;
    if (now - created > 2 * 60 * 1000 || created - now > 60000) {
      return finish({ version: 1, id: req.id, ok: false, why: "stale" });
    }
    const ownAsar = path.join(process.resourcesPath, "app.asar");
    if (path.resolve(req.target) !== path.resolve(ownAsar)) {
      return finish({ version: 1, id: req.id, ok: false, why: "target mismatch" });
    }
    if (nodeFs.statSync(req.stage).size !== req.size) {
      return finish({ version: 1, id: req.id, ok: false, why: "size mismatch" });
    }
    nodeFs.renameSync(req.stage, req.target);
    finish({ version: 1, id: req.id, ok: true, swappedAt: now });
    LOG("[zusage] app.asar swapped in-process（App Management 零授权路径）");
  } catch (e) {
    finish({ version: 1, id: String((req && req.id) || ""), ok: false, why: String((e && e.message) || e).slice(0, 200) });
  }
}
function hotTickBody() {
  const recovered = arguments[0] === true;
  const cfg = readCfgCached();
  if (!residentAllowed()) stopResident();   // 常驻 Python 的启停守卫：不受规则 28 的隐藏暂停影响
  if (!recovered) syncMainCadence(false);    // 恢复直接执行本拍，不递归进入窗口对账
  if (cfg && typeof assetsFrameRefresh === "function") assetsFrameRefresh(cfg);   // 会话资源中心能力帧刷新点（specs/session-assets-invoke.md §2.3）：早于下面的热更门控，不受其暂停
  consumeAsarSwapRequest();   // v684：asar 换名请求早于热更门控消费，不受规则 28 的隐藏暂停影响（会话启动窗口必须能换）
  /* 规则 28：全部窗口隐藏且 hot_reload !== true（开发档不受影响）时暂停 mtime 轮询与 .cjs 热换；
   * 显式 false 仍是每次 tick 现读、即时禁用。 */
  if (cfg.hot_reload === false || mainPaused(cfg)) return;
    hotReloadIfChanged();
    if (typeof mainRuntime !== "undefined" && mainRuntime) mainRuntime.tick();   // 主进程业务域：核对 ready 清单与规范路径字节，按需换代
    hotReloadMainModules();   // v258：主进程 .cjs 子模块同拍热换（八个：六基础模块 + sysmon-client.cjs + mobile-relay.cjs；mtime 轮询，与 renderer 资产同节奏）
  pumpSync("checkScriptMtime");   // zusage.py / token_pricing.py 变了就重启常驻进程（实现在常驻查询泵域）
}
setInterval(hotTickBody, hotTickMs);
/* 兜底心跳：防文件事件丢失。规则 28：全部窗口隐藏且 hot_reload !== true 时暂停（恢复可见由
 * syncMainCadence 立即补一拍）；定时器拓扑不变，暂停只是该拍不查询。 */
setInterval(() => { if (!mainPaused(readCfgCached())) maybeSpawn(); }, Math.max(10000, (readCfg() || readCfgDefaults()).heartbeat_ms | 0 || 30000));

let modelPuller = null;
let modelPullerModule = null;   // v521 issue #553：puller 模块级导出（enhanceContextCheck/enhanceContextFixedTokens），随实例重建
let pluginUpdater = null;
let enginePatcher = null;   // v179：声明前置——updater createUpdater 同步 notify→pushPluginState 会读它（TDZ）
let pluginRequestBusy = false;
/* 最近一次成功的统计快照（lastGoodPayload）是常驻查询泵域的状态，经 pumpSync("lastGoodPayload") 取。
 * 补推基帧：优先最近一次成功快照；统计链一帧都没成功过时用空壳。
 * 额度由主进程独立查询，不随统计查询失败一起消失——此前各补推入口都以 lastGoodPayload 非空为前提，统计持续失败时
 * 已查成功的额度永远到不了界面（chip 被摘除，⚙ 面板却显示「查询成功」）。空壳只含四个空统计字段：不带 error
 * （渲染端对带 error 的帧整帧丢弃）、不带 rev 字段（触发不了 need-full-snapshot）。四处额度补推入口与统计失败
 * 通告一律经此取基帧。 */
function quotaPushBase() {
  return pumpSync("lastGoodPayload") || { recent: [], session: {}, last_turn: {}, today: {} };
}
let quotaClient = null;
/* 宠物素材库（specs/pet-library.md，v554）：主进程热模块 pet-library.cjs 的模块级实例。
 * 模块缺席/加载失败 = 能力不可用：插件状态旗标 petLibrary 为 false，渲染端据此不渲染入口、不发
 * pet-* 请求；pet-* 请求回 kind:"unavailable"，不静默降级。声明放在 pushPluginState 之前：
 * 那里读它组旗标（let 不提升初始值）。 */
let petLibrary = null;
function pushPluginState(wc, state) {
  if (!isMainWindowState(wc) || wc.isDestroyed() || !isLocalHostPage(wc)) return;
  /* v505：宿主（ZCode）版本随插件状态下发——资源中心宿主补丁的验收表按它查（键只有宿主版本一种）。
     读不到给空串，渲染端按「未登记」处理：旧版渲染端缺此键时补丁一律 unverified、均衡不可选。 */
  let hostVersion = "";
  try { hostVersion = String(app.getVersion() || ""); } catch (e) { hostVersion = ""; }
  /* rateLine / quotaEnabled / restartNotice / enginePatch 随插件状态一起推送：⚙ 面板开关的真值都来自 config.json */
  const payload = { ...state, rateLine: readCfgCached().answer_rate_line !== false, quotaEnabled: quotaEnabled(),
    resetBadgeEnabled: resetBadgeEnabled(), insightsEntryEnabled: insightsEntryEnabled(), healSecondJumpEnabled: healSecondJumpEnabled(), restartNotice: readCfgCached().restart_notice !== false,
    enhanceEnabled: enhanceEnabled(), suggestEnabled: suggestEnabled(), enhanceProvider: enhanceProviderView(), enhanceContext: enhanceContextView(),   // v521 issue #553：上下文策略/能力视图随状态广播
    /* 自动建议的上下文外发用途授权（与增强按钮的授权分开）。视图函数缺席时按「未授权」回——读不到绝不自动放行。 */
    suggestContext: typeof suggestContextView === "function" ? suggestContextView() : { readable: false, autoConsent: false, revision: "", enabled: false, grantCount: 0 },
    mobileRelayEnabled: mobileEnabled(), mobileRelaySupported: true,
    quotaSources: quotaClient ? quotaClient.sourcesConfig() : [], enginePatch: enginePatcher ? enginePatcher.status() : null, feedbackVersion: 1,
    /* 规则 26：诊断真值随插件状态下发——渲染端「每 5 秒同步 mount 诊断」只在显式 true 时执行；旧主进程缺键按 false。 */
    diag: readCfgCached().diag === true,
    hostVersion,
    relaunchSupported: true,
    /* 套餐额度消耗明细：能力标记 + 偏好真值随插件状态下发；缺标记 = 旧主进程没有 quota-detail-* 分支 */
    quotaDetail: (typeof quotaDetailPrefs === "function" ? Object.assign({ v: 1, supported: true }, quotaDetailPrefs(), typeof quotaDetailLocateCaps === "function" ? quotaDetailLocateCaps() : { locate: false, locateReason: "extension_unavailable", grantSupported: false, sessionsGranted: null }) : undefined),
    usageDetail: true,   // 统计详情中心能力标记：与 quotaDetail 同位，缺标记=旧主进程必然没有 usage-detail- 分支；v180 issue #158：能力标记与下方 relaunch 分支同文件（inject-main）
    /* issue 982：固定来源数组上报能力标记。与 handleQuotaProviders 的 fixedSourceIds 分支同文件（冷引导层）——
     * 渲染端缺本标记＝运行中的是旧引导层、只认单值 fixedSourceId，多选要等完全重启才完全生效（渲染端据此提示待重启）。 */
    quotaPinnedArray: true,
    usageChart: true,    // 图表与查询接线同版本提供；旧主桥缺字段时前端降级
    supporters: true,   // 鸣谢与支持能力标记：缺标记=旧主进程没有 supporters- 分支，渲染端不发现名单请求
    /* 主题按需交付能力标记（specs §8.6）：信任文件、存储与域自检（mainRuntime.ready）都就绪才下发；
     * channel = 下载通道是否已配置（占位态／test:true 信任根为 false，渲染端据此隐藏联网动作）。 */
    themeEngine: (typeof mainRuntime !== "undefined" && mainRuntime && mainRuntime.ready("theme") && themeServices)
      ? { protocol: 2, hostApi: 1, channel: !!(themeServices.trust && themeServices.trust.configured) } : undefined,
    /* 会话资源中心能力帧（specs/session-assets-invoke.md §2.3）：enabled=主进程读到的开关（严格 true）、
     * bridge 恒 true——字段存在本身说明主桥版本含 assets-open；extension=ext-status.json 的 sessionAssets
     * 且文件新鲜。渲染端三者全真才注入菜单入口；旧 loader 缺整个字段，含义不变（不注入入口）。
     * typeof 守卫：切片测试只取本函数求值，沙箱里没有模块级 assetsExtensionCaps。 */
    sessionAssets: {
      enabled: typeof readCfgCached === "function" ? readCfgCached().session_assets_enabled === true : false,
      bridge: true,
      extension: typeof assetsExtensionCaps === "function" ? assetsExtensionCaps() : false,
    },
    /* v554 宠物素材库能力标记（specs/pet-library.md §6）：仅 pet-library.cjs 已加载为 true；渲染端只认

     * 显式 true——旧冷 loader 没有本键、模块缺席时为 false，两种情况都不渲染「我的宠物」入口。 */
    /* typeof 守卫：VM 切片测试只取本函数求值，沙箱里没有模块级 petLibrary 绑定 */
    petLibrary: typeof petLibrary !== "undefined" && !!petLibrary,
    fastfetch: 1 };   // Fastfetch 硬件传感器组件接口能力标记
  wc.executeJavaScript(`window.__zusagePluginUpdate && window.__zusagePluginUpdate(${JSON.stringify(payload)})`, true).catch(() => { });
}
/* 最近一次成功快照的原样补推（含额度合并；quota 开关语义与 handlePayload / injectOverlay 的暖推同款）。
 * 规则 27 的 need-full-snapshot 用它在清掉 rev 记录后立即补一帧全量；无快照返回 false。 */
function pushLastGoodFull(wc) {
  const good = pumpSync("lastGoodPayload");
  if (!good) return false;
  const warm = (quotaClient && quotaEnabled())
    ? Object.assign({}, good, { quota: quotaClient.view() }) : good;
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
      onRuntimeSynced: async () => { await hotReloadMainModules({ domains: true }); },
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
      getPythonCmd: () => pythonArgv().exe,
      getPythonArgv: () => { const pa = pythonArgv(); return { exe: pa.exe, pre: pa.pre }; },
    });
    return mobileRelay;
  } catch (e) {
    mobileRelay = null;
    LOG("mobile relay unavailable:", e.message);
    return null;
  }
}
initMobileRelay();
initPythonRuntime();
/* v554 宠物素材库装配：pet-library.cjs 由 src/pet/*.cjs 拼接，是热模块——
 * 首装与热换规则同 sysmon-client.cjs（v356）：inject-main.cjs 是冷文件，旧 loader 上没有本段，
 * 需完全重启一次才有本能力；此后 pet-library.cjs 随 mtime 轮询热换（见 hotReloadMainModulesOnce）。
 * 推送与回执只经 petPush / deliverPluginRequest，二者都过 isLocalHostPage 门：外部页面与移动远控页
 * 收不到推送、发不出 pet-* 请求。Electron 能力（nativeImage/dialog/BrowserWindow）经 deps 注入，
 * 测试环境里为 undefined 时模块自行降级（头部校验照做，只少一道真实解码确认）。 */
function petPush(wc, msg) {
  if (!wc || wc.isDestroyed() || !isMainWindowState(wc) || !isLocalHostPage(wc)) return Promise.resolve(false);
  const js = "window.__zusagePetLib && window.__zusagePetLib(" + JSON.stringify(msg).replace(/[\u2028\u2029]/g, (c) => c === "\u2028" ? "\\u2028" : "\\u2029") + ")";
  return wc.executeJavaScript(js, true).then(() => true).catch(() => false);
}
/* Pet 3.0：宠物通知服务的受限 Python 调用——只跑 zusage.py 的只读子命令
 * pet-events。解释器解析与超时杀进程沿用 queryTurnText 的惯例；stdout 上限 256KiB；超时/失败/非零退出
 * 一律 reject 且不重试（重试节流在服务侧）。本函数是冷文件的一部分：旧 loader 没有它，宠物子系统据此
 * 把通知能力标为「需完全重启」。 */
function petRunPython(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    let py = null, killTimer = null, finished = false, out = "", err = "";
    const finish = (fn, v) => {
      if (finished) return;
      finished = true;
      if (killTimer && typeof clearTimeout === "function") clearTimeout(killTimer);
      killTimer = null;
      fn(v);
    };
    try {
      const pa = pythonArgv();
      py = spawn(pa.exe, pa.pre.concat(args), { windowsHide: true });
    } catch (e) { reject(new Error("spawn")); return; }
    killTimer = setTimeout(() => {
      try { py.kill(); } catch (e) { }
      finish(reject, new Error("timeout"));
    }, timeoutMs || 8000);
    if (killTimer && typeof killTimer.unref === "function") killTimer.unref();
    py.on("error", () => finish(reject, new Error("spawn")));
    py.stdout.setEncoding("utf8");
    py.stdout.on("data", (d) => {
      out += d;
      if (out.length > 262144) { try { py.kill(); } catch (e) { } finish(reject, new Error("too_large")); }
    });
    py.stderr.setEncoding("utf8");
    py.stderr.on("data", (d) => { err += d; if (err.length > 8192) err = err.slice(0, 8192); });
    py.on("close", (code) => {
      /* 成功回执 = stdout 字符串（通知服务的消费契约：typeof out !== "string" 即按失败保留水位）；
       * stderr 只进日志，不进回执。 */
      if (code === 0) finish(resolve, out);
      else { if (err) LOG("pet python stderr:", err.slice(0, 512)); finish(reject, new Error("exit_" + code)); }
    });
  });
}
/* Pet 3.0：通知点击只恢复可信主窗口——宿主没有经核实的「按会话导航」接口，不做任何跳转。 */
/* 通知点击只恢复**第一个**可信主窗口（还原/显示/置前即返回）：多主窗口时逐个置前会把用户正在用的
 * 其它窗口也抢到前台（roles/E-integration.md §2）。无会话导航接口，不做跳转。 */
function petFocusTrustedWindow() {
  for (const wc of webContents.getAllWebContents()) {
    if (!isMainWindowState(wc) || wc.isDestroyed()) continue;
    const win = hostWindowOf(wc);
    if (!win) continue;
    try { if (win.isMinimized()) win.restore(); if (!win.isVisible()) win.show(); win.focus(); return; } catch (e) { }
  }
}
function initPetLibrary() {
  if (typeof petLibrary !== "undefined" && petLibrary) { try { petLibrary.disposeAll(); } catch (e) { } }   // 热换：先取消在途任务、释放句柄，再重建
  petLibrary = null;
  try {
    const { createPetLibraryDefault } = require("./pet-library.cjs");
    if (typeof createPetLibraryDefault !== "function") throw new Error("pet-library exports missing");
    petLibrary = createPetLibraryDefault({
      /* webContents 交给模块做库/配置变更帧的扇出，每个目标仍各自经 petPush 的可信主窗口门（J-R1-MAIN-03） */
      electron: { nativeImage, dialog, BrowserWindow, webContents },
      push: petPush, deliver: deliverPluginRequest, log: LOG,
      /* Pet 3.0：只有本冷文件才拿得到的宿主能力，全部可选——缺任一项时
       * pet-library.cjs 把对应能力标 supported:false（reason:"restart-required"），不静默降级。
       * 通知/隐藏事件源/聊天模型通道走这里；行为配置、睡眠同步、额度情绪、天气不依赖它们（热换即用）。
       * Notification/zusagePy 单独 try 赋值：VM 切片沙箱（tests/inject-pet-library.test.cjs）没有这两个绑定，
       * 装配段求值不得因此抛错——缺键即「能力不可用」。 */
      deps: (() => {
        const d = {
          windowActivity: () => windowActivity(),
          notificationPermission: () => {
            try { return systemPreferences && typeof systemPreferences.getNotificationPermission === "function" ? String(systemPreferences.getNotificationPermission()) : "unknown"; }
            catch (e) { return "unknown"; }
          },
          runPython: (args, ms) => petRunPython(args, ms),
          dbFile: () => dbFile(),
          quotaView: () => { try { return quotaClient ? quotaClient.view() : null; } catch (e) { return null; } },
          chatComplete: (providerId, modelId, messages, opts) => (modelPuller && typeof modelPuller.chatComplete === "function"
            ? modelPuller.chatComplete(providerId, modelId, messages, opts) : Promise.reject(new Error("unavailable"))),
          /* 宠物聊天的可用模型白名单（同步、零联网）：聊天服务对每次 follow/fixed 请求
           * 都查它；缺 → 一律 model_unavailable（不猜模型、不给任意模型外发的口子） */
          chatModels: () => { try { return modelPuller && typeof modelPuller.chatModelCandidates === "function" ? modelPuller.chatModelCandidates() : []; } catch (e) { return []; } },
          focusTrustedWindow: () => petFocusTrustedWindow(),
          /* 系统通知文案语言（roles/E-integration.md §2）：跟随运行目录 config.json 的 lang，缺省中文 */
          lang: () => { try { const c = readCfgCached() || {}; return c.lang === "en" ? "en" : "zh"; } catch (e) { return "zh"; } },
          now: Date.now,
        };
        try { if (typeof Notification === "function") d.Notification = Notification; } catch (e) { }
        try { if (typeof path !== "undefined" && typeof HERE !== "undefined") d.zusagePy = path.join(HERE, "zusage.py"); } catch (e) { }
        return d;
      })(),
    });
    return petLibrary;
  } catch (e) {
    petLibrary = null;
    delete loadedHashes["pet-library.cjs"];   // 装配失败不留指纹：下次热换轮询会重试补齐
    LOG("pet library unavailable:", (e && e.message) || e);
    return null;
  }
}
function handlePetLibraryRequest(req, wc) {
  /* 模块缺席（文件未部署/加载失败/旧 loader 混载）：按合同回 kind:"unavailable"，渲染端提示需完全重启。 */
  if (typeof petLibrary === "undefined" || !petLibrary || typeof petLibrary.handle !== "function") {
    deliverPluginRequest(wc, req.requestId, { ok: false, kind: "unavailable", error: "restart required" });
    return;
  }
  Promise.resolve().then(() => petLibrary.handle(req, wc)).catch((e) => {
    LOG("pet library request failed:", (e && e.message) || e);
    deliverPluginRequest(wc, req.requestId, { ok: false, error: "io_error" });
  });
}
initPetLibrary();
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
      /* 团队 PAT 换发体 clientVersion 取宿主当前版本（issue #941 后续）：额度模块不依赖 electron，版本在这里注入；
       * 读不到给空串，模块回落改动前的固定值（新模块热换进仍在跑的旧引导层时拿不到这一项，也是同样回落） */
      hostVersion: (function () { try { return typeof app.getVersion === "function" ? String(app.getVersion() || "") : ""; } catch (e) { return ""; } })(),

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
 * Windows 走 NSIS 安装器，本就无 pending zip 链。
 * 主进程业务域取舍（main-hot 迁移）：本段保持冷、不迁 domain-*.cjs——它是更新/安装链的文件删除事务
 * （按 sha256 对账删宿主 pending 包，与 updater 共用忙态），近 30 天只有 3 个提交，热换收益低而误删面大；
 * 与更新/安装、账号切换、核销同列敏感事务（H3c）。 */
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
  const pa = pythonArgv();
  const py = spawn(pa.exe, pa.pre.concat([path.join(HERE, "pending_zip_patch.py"), "--zip", zip, "--runtime", HERE]),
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

/* ---------- v356 系统状态采样（issue #338 / statusbar-system-status.md（git 历史））：稳定路由 ----------
 * 实现已迁至 domain-sysmon.cjs（主进程业务域，由 main-supervisor.cjs 按代际装配、经 ready 清单热换，不必重启）：
 * 采样器实例、订阅表、多窗配置合并与按窗分发都在域里，采样器随代际重建。这里只留请求入口与几个同步视图
 * （规则 29 隐藏档、Tooltip 手动刷新、Fastfetch 定向失效、热换循环换入 sysmon-client.cjs、资源中心读能力表），
 * 域不在用时一律按「采样器缺席」处理。sysmon-sub 在域不在用时不记账：渲染端签名守卫不重发，补上域文件后要
 * 开关一次或重开窗口才恢复。设计说明见域文件头部。 */
function handleSysmonRequest(req, wc) {
  return domainInvoke("sysmon", "handleSysmonRequest", [req, wc])
    .catch(() => deliverPluginRequest(wc, req.requestId, { ok: false, error: "sysmon unavailable; fully restart ZCode to load it" }));
}
function sysmonSync(method, ...args) {   // 同步视图：域不在用回 undefined，调用方各自按「采样器缺席」处理
  return mainRuntime && mainRuntime.ready("sysmon") ? mainRuntime.callSync("sysmon", method, args) : undefined;
}
function sysmonRebuildClient() {   // 热换循环专用（sysmon-client.cjs 换入）：域在用时旧实例停表、由域重建并按现存订阅重放；域停用时只看模块本身能否加载，不牵连销账（同 initReleaseNotes）
  try { return !!domainSync("sysmon", "rebuildClient"); }
  catch (e) { try { return typeof require("./sysmon-client.cjs").createSysmonClient === "function"; } catch (e2) { return false; } }
}

/* ---------- 资源中心诊断日志 / 报告 / 外部 lagfix 只读检测（resource-performance-center.md（git 历史） §11）----------
 * 实现已迁至 domain-resmon.cjs（主进程业务域，由 main-supervisor.cjs 按代际装配、经 ready 清单热换，不必重启）。
 * 这里只留两样稳定层的东西：路径脱敏 resmonScrubPaths（资源中心日志 / 报告与 Fastfetch 日志共用同一份实现，域经依赖取用）
 * 与请求入口 handleResmonRequest 的稳定路由（在下方 Fastfetch 段尾）。日志安全纪律原文见域文件头。 */

/* 路径脱敏（资源中心诊断日志 / 报告与 Fastfetch 日志共用）：留在引导层，resmon 域经依赖取用。 */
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
/* ---------- Fastfetch 硬件传感器增强 IPC / 推送 / 原生对话适配----------
 * 全部 resmon-fastfetch-* 动作复用 handleResmonRequest 首行信任门；入参严格白名单（零额外键、禁原型键、
 * operationId/candidateId 128 位十六进制）；交互动作在调用 manager 前不做任何 await，保持 manager 内同步闸门；
 * 日志统一脱敏路径与 URL query，IPC 回复仅含枚举 errorCode，绝不回传 e.message/路径/URL/stderr。 */
const FASTFETCH_ACTIONS = {
  "resmon-fastfetch-status": [],
  "resmon-fastfetch-detect": [],
  "resmon-fastfetch-install": [],
  "resmon-fastfetch-update": [],
  "resmon-fastfetch-reinstall": [],
  "resmon-fastfetch-cancel": ["operationId"],
  "resmon-fastfetch-import": [],
  "resmon-fastfetch-use-external": ["candidateId"],
  "resmon-fastfetch-test": [],
  "resmon-fastfetch-uninstall": [],
};
const FASTFETCH_HEX_ID_RE = /^[0-9a-f]{32}$/;
const FASTFETCH_FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const FASTFETCH_ERROR_CODES = new Set([
  "network-timeout", "network-failed", "checksum-mismatch", "archive-invalid",
  "unsupported-platform", "architecture-mismatch", "version-mismatch",
  "execution-failed", "permission-limited", "cancelled", "user-declined",
  "too-late", "stale-operation", "busy", "disk-space", "read-only-path",
  "integrity-failed", "manifest-unapproved", "not-installed", "dependency-unavailable",
]);
let fastfetchOwnerWc = null;

function fastfetchScrubText(v) {
  let s = String(v == null ? "" : (v instanceof Error ? v.message : v));
  s = s.replace(/([A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s"'<>()]+?)[?#][^\s"'<>()]*/g, "$1");
  if (typeof resmonScrubPaths === "function") s = resmonScrubPaths(s);
  return s.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 300);
}
function fastfetchLog(...args) {
  LOG("[fastfetch]", ...args.map((a) => fastfetchScrubText(a)));
}
function fastfetchPlatformLabel() {
  const plat = typeof process !== "undefined" && process && process.platform ? process.platform : "unknown";
  const arch = typeof process !== "undefined" && process && process.arch ? process.arch : "unknown";
  const osName = plat === "darwin" ? "macOS" : plat === "win32" ? "Windows" : plat;
  return osName + " " + arch;
}
function pushFastfetchTo(wc, snapshot) {
  if (!wc || !isMainWindowState(wc) || wc.isDestroyed() || !isLocalHostPage(wc) || !snapshot || typeof snapshot !== "object") return;
  const js = `window.__zusageFastfetch && window.__zusageFastfetch(${JSON.stringify(snapshot).replace(/[\u2028\u2029]/g, (c) => c === "\u2028" ? "\\u2028" : "\\u2029")})`;
  wc.executeJavaScript(js, true).catch(() => { });
}
function broadcastFastfetch(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return;
  try {
    for (const wc of webContents.getAllWebContents()) pushFastfetchTo(wc, snapshot);
  } catch (e) { fastfetchLog("broadcast failed:", e); }
}
function fastfetchOwnerWindow(wc) {
  if (!wc || (typeof wc.isDestroyed === "function" && wc.isDestroyed())) return null;
  if (typeof BrowserWindow === "undefined" || !BrowserWindow || typeof BrowserWindow.fromWebContents !== "function") return null;
  try {
    const owner = BrowserWindow.fromWebContents(wc);
    if (!owner || (typeof owner.isDestroyed === "function" && owner.isDestroyed())) return null;
    return owner;
  } catch (e) { return null; }
}
async function fastfetchConfirm(kind, info) {
  const targetWc = fastfetchOwnerWc;
  if (typeof dialog === "undefined" || !dialog || typeof dialog.showMessageBox !== "function") return false;
  const owner = fastfetchOwnerWindow(targetWc);
  if (!owner) return false;
  const plat = fastfetchPlatformLabel();
  const ver = info && typeof info.version === "string" ? info.version.slice(0, 32) : "";
  const bytes = info && typeof info.bytes === "number" && Number.isFinite(info.bytes) && info.bytes > 0
    ? (info.bytes / (1024 * 1024)).toFixed(2) + " MB" : "";
  const label = info && typeof info.label === "string" ? info.label.slice(0, 48) : "";
  const source = info && typeof info.source === "string" ? info.source : "";
  /* 外部版真实路径：只在本地模态框里给物理用户看（管理器传 realpath），剥控制字符、截 260 字；绝不经 IPC 回传页面 */
  const realPath = info && typeof info.realpath === "string" ? info.realpath.replace(/[\x00-\x1f\x7f]/g, "").slice(0, 260) : "";
  let opts = null;
  if (kind === "install") {
    opts = {
      type: "question",
      buttons: ["取消", "安装"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      message: "确认将 Fastfetch 硬件传感器组件安装到本机（" + plat + "）？",
      detail: "将从官方 GitHub Release 下载固定版本" + (ver ? "（" + ver + (bytes ? "，约 " + bytes : "") + "）" : "") +
        "并校验 SHA256，仅安装到插件私有目录；不安装驱动、不提权、不修改系统 PATH。当前所有窗口与远端分栏共用同一本机主进程，该操作仅作用于本机。",
    };
  } else if (kind === "update" || kind === "reinstall") {
    /* 安全审查 R2-B1：更新/重装同样下载并执行文件，不得绕过原生确认；管理器侧另校验必须已安装 */
    opts = {
      type: "question",
      buttons: ["取消", kind === "update" ? "更新" : "重新安装"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      message: kind === "update"
        ? "确认更新本机（" + plat + "）的 Fastfetch 硬件传感器组件？"
        : "确认重新安装本机（" + plat + "）的 Fastfetch 硬件传感器组件？",
      detail: "将从官方 GitHub Release 下载固定版本" + (ver ? "（" + ver + (bytes ? "，约 " + bytes : "") + "）" : "") +
        "并校验 SHA256，替换插件私有目录中的托管文件；不安装驱动、不提权、不修改系统 PATH。当前所有窗口与远端分栏共用同一本机主进程，该操作仅作用于本机。",
    };
  } else if (kind === "use-external") {
    opts = {
      type: "warning",
      buttons: ["取消", "授权使用"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      message: "确认授权使用本机（" + plat + "）已安装的外部 Fastfetch？",
      detail: "授权后仅用于本机温度读取，并核验固定版本与文件完整性" + (label ? "（来源：" + label + "）" : "") +
        (realPath ? "。\n文件：" + realPath : "") +
        "；插件不会更新或删除外部程序。当前所有窗口与远端分栏共用同一本机主进程，该操作仅作用于本机。",
    };
  } else if (kind === "uninstall") {
    opts = {
      type: "warning",
      buttons: ["取消", "卸载"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      message: "确认卸载本机（" + plat + "）上的 Fastfetch 硬件传感器组件？",
      detail: source === "external"
        ? "仅取消插件对外部 Fastfetch 的授权记录，不会删除外部系统程序。"
        : "仅删除插件私有目录中的托管文件，不触碰外部系统程序。",
    };
  } else {
    return false;
  }
  try {
    const result = await dialog.showMessageBox(owner, opts);
    return !!(result && result.response === 1);
  } catch (e) {
    fastfetchLog("confirm failed:", e);
    return false;
  }
}
async function fastfetchPickFile() {
  const targetWc = fastfetchOwnerWc;
  if (typeof dialog === "undefined" || !dialog || typeof dialog.showOpenDialog !== "function") return null;
  const owner = fastfetchOwnerWindow(targetWc);
  if (!owner) return null;
  try {
    const result = await dialog.showOpenDialog(owner, {
      title: "选择官方 Fastfetch ZIP 压缩包（安装到本机：" + fastfetchPlatformLabel() + "）",
      properties: ["openFile"],
      filters: [{ name: "ZIP Archives", extensions: ["zip"] }],
    });
    if (!result || result.canceled || !Array.isArray(result.filePaths) || typeof result.filePaths[0] !== "string" || !result.filePaths[0]) {
      return null;
    }
    return result.filePaths[0];
  } catch (e) {
    fastfetchLog("pickFile failed:", e);
    return null;
  }
}
function fastfetchValidRequestId(req) {
  return !!(req && typeof req === "object" && !Array.isArray(req)
    && Object.prototype.hasOwnProperty.call(req, "requestId")
    && typeof req.requestId === "string"
    && req.requestId.length > 0 && req.requestId.length <= 120);
}
function fastfetchReqError(action, req) {
  if (!req || typeof req !== "object" || Array.isArray(req)) return "bad request";
  const proto = Object.getPrototypeOf(req);
  if (proto !== null && Object.getPrototypeOf(proto) !== null) return "bad request";
  const allowedExtra = Object.prototype.hasOwnProperty.call(FASTFETCH_ACTIONS, action) ? FASTFETCH_ACTIONS[action] : null;
  if (!allowedExtra) return "unknown resmon action";
  const allowed = new Set(["action", "requestId"].concat(allowedExtra));
  const ownKeys = Object.getOwnPropertyNames(req);
  for (let i = 0; i < ownKeys.length; i++) {
    const k = ownKeys[i];
    if (FASTFETCH_FORBIDDEN_KEYS.has(k) || !allowed.has(k)) return "bad request";
  }
  if (typeof Object.getOwnPropertySymbols === "function" && Object.getOwnPropertySymbols(req).length > 0) {
    return "bad request";
  }
  for (let i = 0; i < allowedExtra.length; i++) {
    const field = allowedExtra[i];
    if (!Object.prototype.hasOwnProperty.call(req, field)) return "bad request";
    const val = req[field];
    if (typeof val !== "string" || val.length > 64 || !FASTFETCH_HEX_ID_RE.test(val)) return "bad request";
  }
  return null;
}
function fastfetchErrorCode(r, fallback) {
  const code = r && typeof r === "object" && typeof r.errorCode === "string" ? r.errorCode : "";
  return FASTFETCH_ERROR_CODES.has(code) ? code : (fallback || "execution-failed");
}
function fastfetchCleanSample(s) {
  if (!s || typeof s !== "object") return null;
  const gpus = Array.isArray(s.gpus) ? s.gpus.slice(0, 16).map((g) => ({
    name: typeof (g && g.name) === "string" ? g.name.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 40) : "",
    c: typeof (g && g.c) === "number" && Number.isFinite(g.c) ? g.c : null,
  })) : [];
  return {
    ok: !!s.ok,
    cpu: typeof s.cpu === "number" && Number.isFinite(s.cpu) ? s.cpu : null,
    gpus,
    reason: typeof s.reason === "string" ? s.reason.slice(0, 32) : null,
    sensorState: typeof s.sensorState === "string" ? s.sensorState.slice(0, 32) : "unknown",
  };
}
function runFastfetchInteractive(wc, mgr, invoke) {
  /* 同步占用 owner 窗口槽：在调用 mgr 方法前绝不 await，确保同拍并发请求立即命中 manager 同步闸门 */
  const busyNow = typeof mgr.isBusy === "function" ? !!mgr.isBusy() : false;
  const claimed = !busyNow && fastfetchOwnerWc === null;
  if (claimed) fastfetchOwnerWc = wc;
  let promise;
  try {
    promise = Promise.resolve(invoke());
  } catch (e) {
    if (claimed && fastfetchOwnerWc === wc) fastfetchOwnerWc = null;
    return Promise.reject(e);
  }
  return promise.finally(() => {
    if (claimed && fastfetchOwnerWc === wc) fastfetchOwnerWc = null;
  });
}
async function handleFastfetchRequest(req, wc) {
  if (!wc || wc.isDestroyed() || !isMainWindowState(wc) || !isLocalHostPage(wc)) return;
  if (!fastfetchValidRequestId(req)) return;   // 无合法 requestId：静默丢弃、不回执
  const reply = (result) => deliverPluginRequest(wc, req.requestId, result);
  const a = req.action;
  const bad = fastfetchReqError(a, req);
  if (bad) { reply({ ok: false, error: bad }); return; }
  const mgr = typeof fastfetchManager !== "undefined" && fastfetchManager ? fastfetchManager : null;
  if (!mgr) {
    if (a === "resmon-fastfetch-cancel") { reply({ ok: false, errorCode: "stale-operation", cancelled: false }); return; }
    reply({ ok: false, errorCode: "dependency-unavailable" });
    return;
  }
  const ahArmed = typeof ahPendingSwitch !== "undefined" && !!(ahPendingSwitch && ahPendingSwitch.armed);
  if (a === "resmon-fastfetch-status") {
    try { reply({ ok: true, status: mgr.status() }); }
    catch (e) { fastfetchLog("status failed:", e); reply({ ok: false, errorCode: "execution-failed" }); }
    return;
  }
  if (a === "resmon-fastfetch-detect") {
    try {
      const r = await mgr.detect();
      if (r && r.ok) reply({ ok: true, status: r.status || mgr.status() });
      else reply({ ok: false, errorCode: fastfetchErrorCode(r) });
    } catch (e) { fastfetchLog("detect failed:", e); reply({ ok: false, errorCode: "execution-failed" }); }
    return;
  }
  if (a === "resmon-fastfetch-install" || a === "resmon-fastfetch-update" || a === "resmon-fastfetch-reinstall") {
    if (ahArmed) { reply({ ok: false, errorCode: "busy" }); return; }
    const kind = a === "resmon-fastfetch-update" ? "update" : a === "resmon-fastfetch-reinstall" ? "reinstall" : "install";
    try {
      const r = await runFastfetchInteractive(wc, mgr, () => mgr.install(kind));
      if (r && r.ok && typeof r.operationId === "string") reply({ ok: true, operationId: r.operationId });
      else reply({ ok: false, errorCode: fastfetchErrorCode(r) });
    } catch (e) { fastfetchLog("install failed:", e); reply({ ok: false, errorCode: "execution-failed" }); }
    return;
  }
  if (a === "resmon-fastfetch-import") {
    if (ahArmed) { reply({ ok: false, errorCode: "busy" }); return; }
    try {
      const r = await runFastfetchInteractive(wc, mgr, () => mgr.importZip());
      if (r && r.ok && typeof r.operationId === "string") reply({ ok: true, operationId: r.operationId });
      else reply({ ok: false, errorCode: fastfetchErrorCode(r) });
    } catch (e) { fastfetchLog("import failed:", e); reply({ ok: false, errorCode: "execution-failed" }); }
    return;
  }
  if (a === "resmon-fastfetch-use-external") {
    if (ahArmed) { reply({ ok: false, errorCode: "busy" }); return; }
    try {
      const r = await runFastfetchInteractive(wc, mgr, () => mgr.useExternal(req.candidateId));
      if (r && r.ok) reply({ ok: true, status: r.status || mgr.status() });
      else reply({ ok: false, errorCode: fastfetchErrorCode(r) });
    } catch (e) { fastfetchLog("use-external failed:", e); reply({ ok: false, errorCode: "execution-failed" }); }
    return;
  }
  if (a === "resmon-fastfetch-uninstall") {
    if (ahArmed) { reply({ ok: false, errorCode: "busy" }); return; }
    try {
      const r = await runFastfetchInteractive(wc, mgr, () => mgr.uninstall());
      if (r && r.ok) {
        const out = { ok: true, status: r.status || mgr.status() };
        if (r.partialCleanup) out.partialCleanup = true;
        reply(out);
      } else {
        reply({ ok: false, errorCode: fastfetchErrorCode(r) });
      }
    } catch (e) { fastfetchLog("uninstall failed:", e); reply({ ok: false, errorCode: "execution-failed" }); }
    return;
  }
  if (a === "resmon-fastfetch-cancel") {
    try {
      const r = await mgr.cancel(req.operationId);
      if (r && r.ok && r.cancelled === true) reply({ ok: true, cancelled: true });
      else reply({ ok: false, errorCode: (r && (r.errorCode === "too-late" || r.errorCode === "stale-operation")) ? r.errorCode : "stale-operation", cancelled: false });
    } catch (e) { fastfetchLog("cancel failed:", e); reply({ ok: false, errorCode: "stale-operation", cancelled: false }); }
    return;
  }
  if (a === "resmon-fastfetch-test") {
    try {
      const r = await mgr.test();
      if (r && r.ok) {
        // 「重新检测」拿到了真实读数：让 temp 组立刻重采。首拍 no-sensor 会给采样器留 600s 退避，
        // 不主动作废的话 Tooltip 要等退避到期才看得到新读数（第四轮复核 R4-4）；与热换同款，保留已有样本
        try { sysmonSync("invalidateGroup", "temp", { clearSample: false }); } catch (e) { fastfetchLog("re-test invalidate temp failed:", e); }
        reply({ ok: true, status: r.status || mgr.status(), sample: fastfetchCleanSample(r.sample) });
      }
      else reply({ ok: false, errorCode: fastfetchErrorCode(r) });
    } catch (e) { fastfetchLog("test failed:", e); reply({ ok: false, errorCode: "execution-failed" }); }
    return;
  }
  reply({ ok: false, error: "unknown resmon action" });
}
/* 资源中心请求的稳定路由：实现在 resmon 域（domain-resmon.cjs）。信任门照旧在这里——resmon-fastfetch-* 复用它，
 * 且必须同步进内核的 Fastfetch 处理器（manager 的同步闸门不许中间多一拍 await）；其余 resmon-* 动作恒转发给
 * resmon 域的在用代；域不可用回 resmon unavailable、域内抛错回 resmon action failed（都不另开执行面）。 */
async function handleResmonRequest(req, wc) {
  if (!wc || wc.isDestroyed() || !isMainWindowState(wc) || !isLocalHostPage(wc)) return;   // 与订阅链同款可信来源门
  if (typeof req.action === "string" && req.action.indexOf("resmon-fastfetch-") === 0) return handleFastfetchRequest(req, wc);   // 同步进入，不插入额外 await 维持 manager 同步闸门
  return domainInvoke("resmon", "handleResmonRequest", [req, wc])
    .catch(() => deliverPluginRequest(wc, req.requestId, { ok: false, error: mainRuntime && mainRuntime.ready("resmon") ? "resmon action failed" : "resmon unavailable" }));
}
/* ---------- v202 更新日志：⚙ 更新页按需拉取当前 Release 渠道的发布说明 ----------
 * 实现已迁至 domain-release-notes.cjs（主进程业务域，由 main-supervisor.cjs 按代际装配、经 ready 清单热换，不必重启）。
 * 这里只留稳定路由：热换 plugin-release.cjs 后内核经 initReleaseNotes 重建服务；请求分发恒转发给域的在用代。
 * 设计说明见域文件头部。 */
function initReleaseNotes() {   // 稳定路由：热换 plugin-release.cjs 后内核经此同步重建更新日志服务
  try { return domainSync("release-notes", "reinit"); }
  catch (e) {   // 域停用（残缺安装、候选装不起来）：热换成败只看模块本身能否加载，不牵连更新器组的销账
    try { return typeof require("./plugin-release.cjs").createNotesService === "function" ? { moduleOnly: true } : null; } catch (e2) { return null; }
  }
}

/* ---------- Fastfetch 硬件传感器组件管理器（fastfetch-manager.cjs 热模块）----------
 * 启动期零网络、零外部执行、零周期定时器；缺失模块或加载失败只停用该组件管理面，不拖垮主链。 */
let fastfetchManager = null;
function initFastfetchManager() {
  try {
    const { createFastfetchManager } = require("./fastfetch-manager.cjs");
    fastfetchManager = createFastfetchManager({
      runtimeDir: HERE,
      python: async () => {
        if (typeof pyRuntime === "undefined" || !pyRuntime || typeof pyRuntime.resolve !== "function") return null;
        try {
          const r = await pyRuntime.resolve("fastfetch-lock");
          if (!r || typeof r.executable !== "string" || !r.executable) return null;
          /* 只带一份前缀参数：acquireInstallLock 取 args；此前 pre/args 同值被同时展开，Windows `py -3` 拼成 `-3 -3` 致锁恒失败 */
          const pre = Array.isArray(r.prefixArgs) ? r.prefixArgs.slice() : [];
          return { cmd: r.executable, args: pre };
        } catch (e) {
          fastfetchLog("python resolve failed:", e);
          return null;
        }
      },
      parse: (stdout, platform) => {
        try {
          const mod = require("./sysmon-client.cjs");
          const fn = mod && mod._internals && mod._internals.rcFastfetchParse;
          if (typeof fn === "function") return fn(stdout, platform);
        } catch (e) { fastfetchLog("parse delegate failed:", e); }
        return { ok: false, cpu: null, gpus: [], reason: "parse-failed", sensorState: "error" };
      },
      confirm: (kind, info) => fastfetchConfirm(kind, info),
      pickFile: () => fastfetchPickFile(),
      onEvent: (snapshot) => broadcastFastfetch(snapshot),
      onRuntimeChanged: () => {
        try { sysmonSync("invalidateGroup", "temp", { clearSample: true }); } catch (e) { fastfetchLog("invalidate temp failed:", e); }
      },
      log: (...a) => fastfetchLog(...a),
    });
    return fastfetchManager;
  } catch (e) {
    fastfetchManager = null;
    delete loadedHashes["fastfetch-manager.cjs"];
    fastfetchLog("fastfetch manager unavailable:", e);
    return null;
  }
}
initFastfetchManager();

/* ---------- v258 主进程子模块热替换（G3：更新除 inject-main.cjs 引导壳以外的主进程
 * 模块后零重启生效、零红点闪烁）。冷文件名单里 overlay/turn-stats/zusage 之外的 .cjs
 * 在这里按 mtime 轮询热换（六基础模块自 v258；sysmon-client.cjs 自 v356、
 * mobile-relay.cjs 自 v331、python-runtime.cjs、fastfetch-manager.cjs 依次加入）：
 * 语法预检（读到半截/被 Windows 独占锁住则跳过本轮）→
 * dispose 旧实例 → 清 require.cache → 重建实例（依赖方向：quota-client 先落，重装
 * modelPuller 的 decryptValue 注入；release/storage 变更联动重建 updater 与 notes）→
 * 刷新 loadedHashes 与 _hotLoadedAt → acknowledgeRestart 销账 → 广播状态。
 * watcher/定时器一次注册：回调全部现读模块级实例变量，热换不需要也不得重建
 * （quotaWatchers 重复注册会翻倍）。engine-patch 热换后 syncStartup 幂等，
 * 已 applied 且引擎未变不重复写盘。inject-main.cjs 自身不在热换面内：
 * 它持有 ipcMain/web-contents-created 注册与常驻泵，只能随客户端完全重启生效。 */
const HOT_MAIN_MODULES = ["plugin-storage.cjs", "plugin-release.cjs", "plugin-updater.cjs", "quota-client.cjs", "model-puller.cjs", "engine-patch.cjs", "mobile-relay.cjs", "sysmon-client.cjs", "python-runtime.cjs", "pet-library.cjs", "fastfetch-manager.cjs"];
const hotModuleMtimes = {};
for (const name of HOT_MAIN_MODULES) {
  try { hotModuleMtimes[name] = fs.statSync(path.join(HERE, name)).mtimeMs; } catch (e) { }
}
let hotMainBusy = false;
function hotReloadMainModules(opts) {
  if (hotMainBusy) return Promise.resolve(false);   // 与在途热替换/销账互斥：顺延下一 tick
  if (shuttingDown) return Promise.resolve(false);   // 应用已开始退出：退出链拆掉的模块不再重建（轮询定时器可能还在跳）
  if (readCfgCached().hot_reload === false) return Promise.resolve(false);
  // 显式关闭热重载时一律回退为重启生效：mtime 轮询与更新链 onRuntimeSynced 两条路径都必须被门挡住
  hotMainBusy = true;
  let done;
  const finished = new Promise((resolve) => { done = resolve; });
  /* 可信同步的 onRuntimeSynced 路径（opts.domains）先处理已发布的业务域清单并等各组结论：域换代提交后
   * 自带销账（onCommitted），排在下面的主模块销账之前，只改了域文件的那次同步 ⚙ 红点不会先亮后灭。
   * 热更节拍不传 opts：它在调用前一刻已经 tick 过（见 hotTickBody），同一拍不核对两次。 */
  let domains = Promise.resolve(false);
  if (opts && opts.domains && typeof mainRuntime !== "undefined" && mainRuntime) {
    try {
      mainRuntime.tick();   // 先核对：在途事务由此登记，settleAll 才等得到它们
      domains = mainRuntime.settleAll().then((outcomes) => outcomes.includes("ACTIVE"));
    } catch (e) { LOG("main runtime tick failed:", e && e.message); domains = Promise.resolve(false); }
  }
  // hotReloadMainModulesOnce 是 async 函数：同步段的抛错同样落进 rejection 分支，没有同步抛出这条路。
  // 先放互斥再结算：调用方 await 恢复时互斥已经释放，可以立刻发起下一轮
  const modules = (domainsSwapped) => hotReloadMainModulesOnce().then((swapped) => swapped || domainsSwapped === true);
  domains.then(modules, () => modules(false)).then(
    (v) => { hotMainBusy = false; done(v); },
    (e) => { try { LOG("hot reload failed:", (e && e.message) || e); } catch { } hotMainBusy = false; done(false); },
  );
  return finished;
}
/* 热换结果落盘取证：主进程 stdout/stderr 指向 /dev/null，LOG 的成功/失败行读不回来；
 * 每个有变更的批次把结论追加进运行目录的 hot-reload.json（只留最近 10 批），供只读排查。
 * 写失败一律吞掉——取证不能影响热换本身。 */
const HOT_RELOAD_LOG = path.join(HERE, "hot-reload.json");
function noteHotReload(entry) {
  const writeAll = (rows) => {
    const tmp = HERE + "/.hot-reload.json.tmp";   // 原子写：半截内容留在临时名，rename 后读者只见完整 JSON
    fs.writeFileSync(tmp, JSON.stringify(rows));
    fs.renameSync(tmp, HOT_RELOAD_LOG);
  };
  try {
    let log = [];
    try { const raw = JSON.parse(fs.readFileSync(HOT_RELOAD_LOG, "utf8")); if (Array.isArray(raw)) log = raw; } catch (e) { }
    /* deferred/failed/skipped 都不动 mtime，每个轮询拍会原样重进：与末条同形（同结果、同模块集、同原因）
     * 就不追加，防刷满窗口把真正换入的证据挤掉；swapped 每次都是新字节，不参与去重。
     * 同形持续超 10 分钟时把末条的 at 向前推一档——持续数小时的状态否则只留首拍时刻，容易被读成
     * 「后来恢复了」；扩展宿主整目录监听这里，推档必须限频，卡住状态最多 10 分钟一次原子写。 */
    const shape = (r) => JSON.stringify([r.outcome, r.modules || [], r.reason || "", r.failed || [], r.deferred || []]);
    const last = log[log.length - 1];
    if (entry.outcome !== "swapped" && last && shape(last) === shape(entry)) {
      if (Date.now() - last.at >= 600000) { last.at = Date.now(); writeAll(log.slice(-10)); }
      return;
    }
    log.push(Object.assign({ at: Date.now(), pid: process.pid }, entry));
    writeAll(log.slice(-10));
  } catch (e) { }
}
async function hotReloadMainModulesOnce() {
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
      noteHotReload({ outcome: "skipped", modules: [name], reason: (e && e.message) || String(e) });
      return Promise.resolve(false);   // 不更新 mtime：保留旧实例，下轮重试
    }
  }
  if (changed.some((n) => n === "plugin-updater.cjs" || n === "plugin-release.cjs" || n === "plugin-storage.cjs") &&
      pluginUpdater && pluginUpdater.status().busy) {
    LOG("hot reload deferred: updater busy");   // 旧更新链还持有旧实例闭包，等 busy=false 再换
    noteHotReload({ outcome: "deferred", modules: changed, reason: "updater busy" });
    return Promise.resolve(false);
  }
  if (typeof fastfetchManager !== "undefined" && fastfetchManager && typeof fastfetchManager.isBusy === "function" && fastfetchManager.isBusy()) {
    LOG("hot reload deferred: fastfetch busy");   // Fastfetch 安装/卸载/授权事务进行中：整批顺延，防止双管理器并发写盘或破坏解析回调
    noteHotReload({ outcome: "deferred", modules: changed, reason: "fastfetch busy" });
    return Promise.resolve(false);
  }
  const purge = (name) => { try { delete require.cache[require.resolve("./" + name)]; } catch (e) { } };
  const ok = {};   // 模块名 -> 重建是否成功：销账与 mtime 只认成功换入者（防「语法过、装配炸」被销账成已加载）
  let deferred = [];   // 忙态推迟的更新器组；更早抛出时停在空数组，整批按失败取证
  try {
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
    if (changed.includes("sysmon-client.cjs")) {   // v356：purge → 旧实例停表 → 重建 → 按现存订阅重放（采样器实例归 sysmon 域，随代重建）
      purge("sysmon-client.cjs");
      ok["sysmon-client.cjs"] = sysmonRebuildClient();
    }
    if (changed.includes("fastfetch-manager.cjs") && typeof fastfetchManager !== "undefined") {   // Fastfetch 热换：dispose → purge → 重建 → 定向刷新 temp 组（保留已有样本）
      if (fastfetchManager && typeof fastfetchManager.dispose === "function") {
        /* 等旧实例收尾再重建（async 起 v559）：dispose() 已立即中止在途探测的子进程，栅栏等它退出（有上限）——
         * 新实例的首拍不会和正在退出的旧进程短暂并发（规格 §8）。上面的忙态门保证此刻没有安装/卸载/授权事务在途。 */
        try { await fastfetchManager.dispose(); } catch (e) { }
        // 等待期间应用开始退出：退出链已收走并置空旧实例，这里不再重建（否则退出清理之后又留下一个带定时器的新实例）
        if (shuttingDown) {
          noteHotReload({ outcome: "skipped", modules: changed, reason: "shutting down after fastfetch dispose" });
          return false;
        }
      }
      fastfetchManager = null;
      purge("fastfetch-manager.cjs");
      ok["fastfetch-manager.cjs"] = !!initFastfetchManager();
      if (ok["fastfetch-manager.cjs"]) {
        try { sysmonSync("invalidateGroup", "temp", { clearSample: false }); } catch (e) { fastfetchLog("hot reload invalidate temp failed:", e); }
      }
    }
    if (changed.includes("mobile-relay.cjs")) {
      purge("mobile-relay.cjs");
      ok["mobile-relay.cjs"] = !!initMobileRelay();
    }
    if (changed.includes("python-runtime.cjs")) {   // 解析器换入后立即重探（缓存随旧实例清空）
      purge("python-runtime.cjs");
      ok["python-runtime.cjs"] = !!initPythonRuntime();
    }
    if (changed.includes("pet-library.cjs")) {   // v554：取消在途任务并释放句柄 → 清缓存 → 重建（initPetLibrary 内已做 disposeAll）
      purge("pet-library.cjs");
      ok["pet-library.cjs"] = !!initPetLibrary();
    }
    const updaterWanted = changed.filter((n) => n === "plugin-updater.cjs" || n === "plugin-release.cjs" || n === "plugin-storage.cjs");
    // 顶部的忙态门之后可能跨过 await（Fastfetch 热换等旧实例退出）：更新链若在这期间转入忙态，这一轮不换它，留到空闲
    const updaterGroup = updaterWanted.length && pluginUpdater && pluginUpdater.status().busy ? [] : updaterWanted;
    deferred = updaterWanted.filter((n) => !updaterGroup.includes(n));   // 忙态推迟不是失败：不记 mtime、不销账，下一轮再换
    if (deferred.length) LOG("hot reload deferred: updater busy (turned busy while the batch was waiting)");
    if (updaterGroup.length) {
      // updater 顶层解构捕获 release/storage 导出（CJS 加载期绑定）：单改依赖时也必须
      // 让 updater 自身重求值，否则新实例仍绑旧导出、ok 传播与销账都会说谎。
      for (const name of ["plugin-updater.cjs", ...updaterGroup]) purge(name);
      ok["plugin-release.cjs"] = !!initReleaseNotes();
      ok["plugin-updater.cjs"] = !!initPluginUpdater();
      if (updaterGroup.includes("plugin-storage.cjs")) ok["plugin-storage.cjs"] = ok["plugin-updater.cjs"];
    }
  } catch (e) {
    /* 装配炸（purge/重建同步抛出）：本批作废、mtime 不动，下轮重试；先补取证再原样上抛，
     * 外层照旧 LOG——否则「语法过、装配炸」这种最该排查的批次不留任何盘面证据。
     * 抛错前可能已有模块换入新实例（只是没记账），所以说「不记账」而不是「保留旧实例」。 */
    noteHotReload({ outcome: "failed", modules: changed, reason: "装配抛错，整批不记账，下轮重试: " + ((e && e.message) || String(e)) });
    throw e;
  }
  const succeeded = changed.filter((name) => ok[name]);
  const failed = changed.filter((name) => !ok[name]);   // 含忙态推迟的更新器组：它们的 mtime 与 _hotLoadedAt 都不动
  const failedReal = failed.filter((name) => !deferred.includes(name));
  const deferredNote = deferred.length ? "（更新器忙，推迟到下一轮: " + deferred.join(", ") + "）" : "";
  if (!succeeded.length) {
    LOG("hot reload failed, keeping old instances:", failedReal.join(", ") + deferredNote);   // mtime 保留旧值：下轮重试
    noteHotReload({ outcome: "failed", modules: failedReal, deferred: deferred });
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
  LOG("hot reloaded main modules:", succeeded.join(", ") + (failedReal.length ? "（失败保留待重启: " + failedReal.join(", ") + "）" : "") + deferredNote);
  noteHotReload({ outcome: "swapped", modules: succeeded, failed: failedReal, deferred: deferred });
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
/* ---------- 模型拉取分发与增强提示词：稳定路由（实现在 domain-enhance.cjs，主进程业务域，由
 * main-supervisor.cjs 按代际装配、经 ready 清单热换，不必重启）----------
 * 这里只留三样稳定层的东西：请求入口的同名路由（pollPluginRequests 的分支名不变）、取消的即时转发、
 * pushPluginState 每帧要读的两个同步视图。各动作恒转发给 enhance 域的在用代；域不可用（缺文件、装配失败、
 * 旧 loader、已释放）或域内抛错时按该动作原有的「不可用」形状回执，不另开执行面。设计说明见域文件头部。 */
function enhanceRoute(method, req, wc, failure) {
  return domainInvoke("enhance", method, [req, wc]).catch(() => deliverPluginRequest(wc, req.requestId, failure));
}
function handleModelPullRequest(req, wc) {   // v129 / v309：模型拉取、探测、写回的请求分发
  return enhanceRoute("handleModelPullRequest", req, wc, { ok: false, error: "model puller unavailable; fully restart ZCode to load it" });
}
function handleEnhanceContextAction(req, wc) {   // v521 issue #553：上下文策略 / 目标 / 授权
  return enhanceRoute("handleEnhanceContextAction", req, wc, { ok: false, error: "restart required" });
}
function handlePromptEnhanceRequest(req, wc) {   // v344 增强提示词（含 v2 自定义供应商）
  return enhanceRoute("handlePromptEnhanceRequest", req, wc, { ok: false, kind: "unavailable", error: "model puller unavailable; fully restart ZCode to load it" });
}
function handleEnhanceHistoryAction(req, wc) {   // 增强历史：列表 / 添加 / 删除 / 清空
  return enhanceRoute("handleEnhanceHistoryAction", req, wc, { ok: false, error: "enhance history unavailable" });
}
function handleEnhanceProviderAction(req, wc) {   // 增强供应商：列表 / 模型 / 保存
  return enhanceRoute("handleEnhanceProviderAction", req, wc, { ok: false, error: "restart required" });
}
function handlePromptEnhanceCancel(req, wc) {   // 取消在途增强 / 建议（不回执）：清理类动作，不等在途的换代事务，立即交给此刻的在用代
  return domainInvokeNow("enhance", "handlePromptEnhanceCancel", [req, wc]).catch(() => { });
}
function setEnhanceEnabled(enabled, wc, requestId) {   // ⚙ 面板开关：失败回执让渲染端回滚勾选态
  return domainInvoke("enhance", "setEnhanceEnabled", [enabled, wc, requestId]).catch(() => deliverPluginRequest(wc, requestId, { ok: false, error: "enhance settings unavailable" }));
}
function setSuggestEnabled(enabled, wc, requestId) {
  return domainInvoke("enhance", "setSuggestEnabled", [enabled, wc, requestId]).catch(() => deliverPluginRequest(wc, requestId, { ok: false, error: "suggest settings unavailable" }));
}
function handlePromptSuggestRequest(req, wc) {   // 下一问建议
  return enhanceRoute("handlePromptSuggestRequest", req, wc, { ok: false, kind: "unavailable", error: "model puller unavailable; fully restart ZCode to load it" });
}
function handleSuggestContextAction(req, wc) {   // 自动建议的上下文外发用途授权（一次性）
  return enhanceRoute("handleSuggestContextAction", req, wc, { ok: false, error: "restart required" });
}
/* 同步视图（pushPluginState 每帧要读）：域不在用时回「不可用」视图——供应商设置按「读不到」、上下文策略按
 * 「不可读且不开启」，与 readEnhanceProvider / enhanceContextPolicy 读失败时的形状同款（不自动开启）。
 * 域 ready 但在用代没有该方法时（回退到上一代、或磁盘上混装着旧域文件）callSync 同步抛错：同样回不可用
 * 视图——读不到绝不自动放行，也不让一次状态广播整帧失败。 */
function enhanceProviderView() {
  var fallback = { capability: 1, allowDowngrade: true, saveHistory: true, available: false, platformLimited: false, version: 1, revision: 0, mode: "default", unreadable: true, source: "manual", providerId: "", target: "", baseUrl: "", protocol: "openai-chat-completions", model: "", keyConfigured: false };
  if (!mainRuntime || !mainRuntime.ready("enhance")) return fallback;
  try { return mainRuntime.callSync("enhance", "enhanceProviderView"); } catch (e) { return fallback; }
}
function enhanceContextView() {
  var fallback = { capability: 0, readable: false, enabled: false, turns: 3, maxChars: 12000, allowFallback: false, revision: "", grantCount: 0 };
  if (!mainRuntime || !mainRuntime.ready("enhance")) return fallback;
  try { return mainRuntime.callSync("enhance", "enhanceContextView"); } catch (e) { return fallback; }
}
/* 自动建议用途授权视图：域不在用时按「未授权」回（绝不因读不到而自动放行）。 */
function suggestContextView() {
  var fallback = { readable: false, autoConsent: false, revision: "", enabled: false, grantCount: 0 };
  if (!mainRuntime || !mainRuntime.ready("enhance")) return fallback;
  try { return mainRuntime.callSync("enhance", "suggestContextView"); } catch (e) { return fallback; }
}

/* 渠道门控、发布说明拉取与缓存已随实现迁入 domain-release-notes.cjs（主进程业务域，由 main-supervisor.cjs
 * 按代际装配、经 ready 清单热换，不必重启）；这里只留请求的稳定路由：恒转发给 release-notes 域的在用代。
 * （注释前缀「渠道门控」是其前方增强区测试切片的结束锚，保持不变。） */
function handleReleaseNotesRequest(req, wc) {   // 稳定路由：恒转发给 release-notes 域当前在用代
  return domainInvoke("release-notes", "handleReleaseNotesRequest", [req, wc])
    .catch(() => deliverPluginRequest(wc, req.requestId, { ok: false, reason: "unsupported" }));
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
  const js = "window.__zusagePluginResult && window.__zusagePluginResult(" + JSON.stringify(Object.assign({}, result || {}, { id: requestId })).replace(/[\u2028\u2029]/g, (c) => c === "\u2028" ? "\\u2028" : "\\u2029") + ")";
  return wc.executeJavaScript(js, true).then(() => true).catch(() => false);
}
/* ---------- ⚙ 设置开关：稳定路由（实现在 domain-settings.cjs，规格 specs/main-process-domains.md §2）----------
 * rate-line / restart-notice / quota-reset / auto-reset-card / session-assets / insights-entry 六个纯配置开关在域里；
 * 这里只留同名路由，域不可用时按原处理器的失败形状回执。牵动凭据、引擎补丁、手机中继与账号管家的开关不在此列。 */
function settingsRoute(method, args, wc, requestId) {
  return domainInvoke("settings", method, args).catch(() => deliverPluginRequest(wc, requestId, { ok: false, error: "settings unavailable; fully restart ZCode to load them" }));
}
function setAnswerRateLine(enabled, wc, requestId) { return settingsRoute("setAnswerRateLine", [enabled, wc, requestId], wc, requestId); }
function setRestartNotice(enabled, wc, requestId) { return settingsRoute("setRestartNotice", [enabled, wc, requestId], wc, requestId); }
/* 项目自定义图标（issue #549）：权威存储、锁协议与载荷校验在 domain-project-icons.cjs（主进程业务域，
 * 由 main-supervisor.cjs 按代际装配、经 ready 清单热换，不必重启）。这里只留稳定路由：请求恒转发给
 * project-icons 域的在用代，域不可用时按原处理器的失败形状回 io_error。设计说明与规格注释见域文件头部。 */
function handleProjectIconsRequest(req, wc) {   // 稳定路由：恒转发给 project-icons 域当前在用代
  const requestId = typeof req.requestId === "string" ? req.requestId : "";
  return domainInvoke("project-icons", "handleProjectIconsRequest", [req, wc])
    .catch(() => deliverPluginRequest(wc, requestId, { ok: false, error: "io_error" }));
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

/* ---------- 账号管家（数据与统计 ⚙ 分区 + 顶栏账号胶囊）----------
 * 多账号快照 / 优雅切换 / 各账号套餐额度。数据面与额度面在 account-core.cjs / account-quota.cjs
 * （vendored 自 jyhua/zcode-account-hub，MIT，见 THIRD_PARTY_NOTICES.md；快照存
 * ~/.zcode/zusage-accounts/，与该插件的数据互不读写）。
 * 切换链：读目标快照入内存（文件 I/O 在退出前完成）→ deliverPluginRequest 回执 →
 * app.quit() → 不可取消的 quit 事件 → 备份、切换登录态、安排 relaunch。
 * 状态帧推 window.__zuAhFrame（设置页分区与顶栏胶囊消费，pushSysmonTo 同款信任门）。 */
let ahPendingSwitch = null;
let ahRefreshing = false;
let ahRefreshTimer = null;
let ahRefreshGeneration = 0;
let ahWork = null;
let ahRefreshQueued = false;
const ahKeyOps = new Set();
let ahLastRefreshAt = 0;
let ahMessage = "";

/* 深链（zcode://oauth/callback）会拉起一个拿不到单实例锁的短命实例：宿主在入口顶部
 * requestSingleInstanceLock() 后对非主实例 app.quit()，但插件注入行在入口尾部，仍会跑完
 * 账号管家初始化。Windows 上数据目录 ACL 的 PowerShell 冷启会占住主线程，期间
 * credentials.json 的读句柄关不上，宿主 OAuth 写盘（renameWithRetry 总预算约 1.55 秒）
 * 全部 EPERM（issue #638）。非主实例没有界面、几秒内退出，账号管家整体按未启用降级：
 * 零定时器、零密钥预热、零凭据读取。
 * 宿主没暴露判据、或判据抛错时按主实例放行（不能因判据不可用就静默关掉账号管家）；
 * 真降级时记一次日志，避免「账号管家不显示」无从排查。 */
let ahPrimaryWarned = false;
function ahPrimaryInstance() {
  try {
    if (typeof app.hasSingleInstanceLock !== "function") return true;
    const primary = app.hasSingleInstanceLock();
    if (!primary && !ahPrimaryWarned) { ahPrimaryWarned = true; LOG("account hub disabled: secondary instance"); }
    return primary;
  } catch (e) { return true; }
}
/* 先看开关、再看实例：账号管家本来就没启用时不算降级，不在每个短命实例的日志里留「因非主实例而关闭」的误导行 */
function ahEnabled() { return !!(accountCore && accountQuota && readCfgCached().account_hub_enabled === true) && ahPrimaryInstance(); }
function ahSignal() {
  if (!ahWork) ahWork = new AbortController();
  return ahWork.signal;
}
function ahStopWork() {
  if (ahWork) ahWork.abort();
  ahWork = null;
}
function ahRefreshMinutes() {
  const n = Number(readCfgCached().account_hub_refresh_minutes);
  return n >= 1 && n <= 60 ? Math.round(n) : 3;
}
function isLocalWin(wc) {
  return !!(wc && !wc.isDestroyed() && isMainWindowState(wc) && isLocalHostPage(wc));
}
function ahBroadcastFrame() {
  ahBroadcastCall("__zuAhFrame", ahFrame());
}
/** 向本地窗口调用渲染端函数（可信窗口门控同 pushSysmonTo）：__zuAhFrame 状态帧按窗口送达。
 *  回执类（详情 / 凭据操作结果）走 deliverPluginRequest，不在这里。 */
function ahCallJs(fnName, payload) {
  return "window." + fnName + " && window." + fnName + "(" + JSON.stringify(payload).replace(/[\u2028\u2029]/g, (c) => (c === "\u2028" ? "\\u2028" : "\\u2029")) + ")";
}
function ahSendTo(wc, fnName, payload) {
  if (!isLocalWin(wc)) return;
  try { wc.executeJavaScript(ahCallJs(fnName, payload), true).catch(() => { }); } catch (e) { }
}
function ahBroadcastCall(fnName, payload) {
  for (const wc of webContents.getAllWebContents()) ahSendTo(wc, fnName, payload);
}
/** 浮层注入 / 重注入后给该窗口补推首帧：胶囊不自己发启动请求（默认关闭零请求），启用态由主进程递过去 */
function ahPushFrame(wc) {
  if (ahEnabled()) ahSendTo(wc, "__zuAhFrame", ahFrame());
}
function ahClock(ts) {
  try {
    const d = new Date(Number(ts));
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  } catch (e) { return "-"; }
}
/** 胶囊显示偏好（ahFrame.settings.capsule）：扁平键 ah_capsule_*，缺省全开 3 条（与旧版行为一致） */
function ahCapsulePrefs() {
  const cfg = readCfgCached();
  const bool = (v) => v !== false;   // 缺省 true
  const bars = typeof cfg.ah_capsule_bars === "number" && Number.isFinite(cfg.ah_capsule_bars) ? Math.max(0, Math.min(3, cfg.ah_capsule_bars | 0)) : 3;
  return { dot: bool(cfg.ah_capsule_dot), name: bool(cfg.ah_capsule_name), tier: bool(cfg.ah_capsule_tier), bars };
}
function ahFrame() {
  if (!ahEnabled()) return { enabled: false, at: Date.now() };   // at：渲染端按它丢弃乱序到达的旧帧
  const state = {
    enabled: true,
    at: Date.now(),
    settings: { refreshMinutes: ahRefreshMinutes(), capsule: ahCapsulePrefs() },
    refreshing: ahRefreshing,
    switching: !!ahPendingSwitch,
    lastRefreshAt: ahLastRefreshAt,
    message: ahMessage,
    dataDir: accountCore.DATA_DIR,
    remote: ahRemoteView(),
  };
  try {
    const current = accountCore.currentAccount();
    const listed = accountCore.listAccounts();
    const sources = listed.map((a) => ahSavedAccount(a.id));
    const view = accountQuota.currentQuotaView(current?.accountKey, current?.planKey, sources);
    return {
      ...state,
      current: current ? { accountKey: current.accountKey, shortId: current.shortId, label: current.label, email: current.email, channelLabel: current.channelLabel, family: current.family } : null,
      currentQuota: view ? accountQuota.getCachedQuota(view.key, { force: true, sourceTag: view.sourceTag }) : null,
      accounts: listed.map((a, i) => {
        const { snapshot, apiKey } = sources[i];
        return Object.assign(a, { quota: accountQuota.getSavedQuota(a.id, snapshot, apiKey), hasApiKey: !!apiKey, needsKeyVerification: a.hasApiKey && !apiKey });
      }),
      hasLast: accountCore.hasLastBackup(),
      lastSwitch: accountCore.readLastSwitch(),
    };
  } catch (e) {
    return { ...state, accounts: [], storageError: "无法读取账号数据，请检查数据目录及访问权限" };
  }
}

function ahSavedAccount(id) {
  let snapshot = null;
  try { snapshot = accountCore.loadSnapshot(id); } catch (e) { }
  const fp = accountCore.extractFingerprint({ credentialsText: snapshot?.credentials });
  return { id, snapshot, planKey: fp?.planKey, apiKey: accountCore.getApiKey(id, fp?.planKey) };
}

/** 远控身份桥取用：桥声明在 loader 顶部（懒加载），account-hub 测试沙箱只切 ahPendingSwitch
 * 起的账号段——必须 typeof 守卫，切片内未声明也不能炸（否则 ahFrame/首刷链路全体中断）。 */
function ahRemoteBridge() {
  return typeof accountRemote !== "undefined" && accountRemote ? accountRemote : null;
}

/** 远控身份桥投影（⚙ 设置分区展示）：开关与所选账号直接按配置算（桥懒加载，首次 getLogin
 * 才 require——不能因桥未加载就把已开启的设置显示成关）；state 是最近一次桥接判定（不含
 * JWT 等敏感字段），桥未加载时尚无判定，给 null 让设置分区显示「尚未生效」。 */
function ahRemoteView() {
  const cfg = readCfgCached();
  const id = typeof cfg.remote_control_account_id === "string" && cfg.remote_control_account_id.trim()
    ? cfg.remote_control_account_id.trim() : "current";
  const bridge = ahRemoteBridge();
  return { enabled: cfg.remote_control_enabled === true, accountId: id, state: bridge && id !== "current" ? bridge.remoteStatus(id) : null };
}

/** 自动刷新与普通手动刷新共用单飞。凭据改动期间可预约下一轮。 */
async function ahRefresh({ retry = false, auto = false } = {}) {
  const generation = ahRefreshGeneration;
  if (!ahEnabled() || ahRefreshing || ahPendingSwitch) return false;   // 切换待退出期间不起刷新
  const signal = ahSignal();
  const active = () => !signal.aborted && ahEnabled() && generation === ahRefreshGeneration;
  ahRefreshing = true;
  try {
    ahBroadcastFrame();
    const accounts = accountCore.listAccounts().filter((a) => a.complete).map((a) => ahSavedAccount(a.id));
    const results = await accountQuota.withSignal(signal, () => accountQuota.queryAccountQuotas(accounts, { force: true, retry, active }));
    const current = active() ? await accountQuota.withSignal(signal, () => accountQuota.getCurrentQuotaCached({ force: true, retry, savedAccounts: accounts })) : null;
    if (active()) {
      ahLastRefreshAt = Date.now();
      const count = results.filter((r) => r.ok).length + (current?.ok ? 1 : 0);
      if (!auto) ahMessage = `额度刷新完成：${count}/${results.length + (current ? 1 : 0)} 个账号成功`;
    }
    return true;
  } catch (e) {
    if (active() && !auto) ahMessage = "额度刷新失败";
    return false;
  } finally {
    ahRefreshing = false;
    if (ahEnabled()) {
      ahBroadcastFrame();
      if (ahRefreshQueued) {
        ahRefreshQueued = false;
        ahRefresh({ auto: true, retry: true }).catch(() => { });
      }
    }
  }
}

function ahRefreshAfterChange() {
  if (ahRefreshing) ahRefreshQueued = true;
  else ahRefresh({ auto: true, retry: true }).catch(() => { });
}

/* 主进程侧的兜底 / 轮询定时器：不阻止进程退出（unref）；沙箱里的数字句柄按原样返回 */
function ahUnref(timer) {
  if (timer && typeof timer === "object" && typeof timer.unref === "function") timer.unref();
  return timer;
}
function ahTimer(fn, ms) { return ahUnref(setTimeout(fn, ms)); }
function ahApplyAutoRefresh() {
  const generation = ++ahRefreshGeneration;
  if (ahRefreshTimer !== null) { clearTimeout(ahRefreshTimer); ahRefreshTimer = null; }
  ahRefreshQueued = false;
  if (!ahEnabled()) { ahStopWork(); return; }
  let started = false;
  const start = () => {
    // disposePluginOnQuit 退出时会递增 ahRefreshGeneration：迟到的 key-warm / tick 闭包在这里按代际作废
    if (started || generation !== ahRefreshGeneration || !ahEnabled()) return;
    started = true;
    clearTimeout(ahRefreshTimer);
    ahRefreshTimer = null;
    // 上次切换停在写盘中途（待决记录没收尾）：先按已落盘的登录态补齐套餐家族，再开始刷新
    try {
      const healed = accountCore.reconcileLastSwitch();
      if (healed && healed.repaired) ahMessage = "上次切换被中断，已按当前登录态补齐套餐家族";
      else if (healed && (healed.failed || healed.conflict)) ahMessage = "上次切换被中断，对账未完成，下次启动再试";
    } catch (e) { }
    ahRefreshAfterChange();
    const tick = () => {
      if (generation !== ahRefreshGeneration || !ahEnabled()) { ahRefreshTimer = null; return; }
      ahRefresh({ auto: true }).catch(() => { });
      ahRefreshTimer = ahTimer(tick, ahRefreshMinutes() * 60 * 1000);
    };
    ahRefreshTimer = ahTimer(tick, ahRefreshMinutes() * 60 * 1000);
  };
  ahRefreshTimer = ahTimer(start, 10000);
  try { Promise.resolve(accountCore.ensureV2KeyWarm()).then(start, start); }
  catch (e) { start(); }
}

function ahSwitchBlocked() {
  const status = pluginUpdater?.status();
  const ffBusy = !!(typeof fastfetchManager !== "undefined" && fastfetchManager && typeof fastfetchManager.isBusy === "function" && fastfetchManager.isBusy());
  return status?.busy || status?.installActive || ffBusy || !!pendingAsarPath();
}

function ahCancelSwitch(pending, message) {
  if (ahPendingSwitch !== pending) return;
  ahPendingSwitch = null;
  clearTimeout(pending.expiry);
  for (const timer of pending.timers || []) clearTimeout(timer);   // 回执后的 30ms / 800ms 兜底一并清掉
  if (pending.timers) pending.timers.length = 0;
  for (const stop of pending.unwatch) { try { stop(); } catch (e) { } }
  if (message) {
    ahMessage = message;
    ahBroadcastFrame();
  }
}

function ahQuitForSwitch(pending) {
  if (ahPendingSwitch !== pending) return;
  if (!ahEnabled() || ahSwitchBlocked()) {
    ahCancelSwitch(pending, "更新或安装正在进行，暂不能切换账号");
    return;
  }
  // 这是同步的宿主确认框。宿主也可能因异步会话清理拦截第一拍 before-quit，
  // 只看 defaultPrevented 会把正常的两阶段退出误判为取消。
  const hostPrompt = dialog?.showMessageBoxSync;
  const hostPromptAsync = dialog?.showMessageBox;
  let declined = false;
  function captureQuitAnswer(...args) {
    const answer = hostPrompt.apply(this, args);
    const opts = args[args.length - 1];
    if (opts?.type === "question" && opts.cancelId === answer) declined = true;
    return answer;
  }
  // 宿主用异步确认框拦截退出时：选了取消项同样立即取消切换，不让待切换状态挂到 30s 超时
  // （期间用户主动退出会触发它）。包装在 app.quit() 返回后即还原，已发出的 Promise 由闭包继续接。
  function captureQuitAnswerAsync(...args) {
    const answer = hostPromptAsync.apply(this, args);
    const opts = args[args.length - 1];
    Promise.resolve(answer).then((r) => {
      if (r && opts?.type === "question" && r.response === opts.cancelId) ahCancelSwitch(pending, "账号切换已取消");
    }, () => { });
    return answer;
  }
  try {
    if (typeof hostPrompt === "function") dialog.showMessageBoxSync = captureQuitAnswer;
    if (typeof hostPromptAsync === "function") dialog.showMessageBox = captureQuitAnswerAsync;
    for (const win of BrowserWindow.getAllWindows()) {
      const wc = win.webContents;
      const onUnload = (event) => queueMicrotask(() => {
        if (!event.defaultPrevented) ahCancelSwitch(pending, "账号切换已取消");
      });
      const onClose = (event) => queueMicrotask(() => {
        if (event.defaultPrevented) ahCancelSwitch(pending, "账号切换已取消");
      });
      if (win.on && win.removeListener) {
        win.on("close", onClose);
        pending.unwatch.push(() => win.removeListener("close", onClose));
      }
      if (wc?.on && wc.removeListener) {
        wc.on("will-prevent-unload", onUnload);
        pending.unwatch.push(() => wc.removeListener("will-prevent-unload", onUnload));
      }
    }
    pending.armed = true;
    app.quit();
  } catch (e) {
    ahCancelSwitch(pending, "无法退出 ZCode，账号切换已取消");
  } finally {
    if (dialog?.showMessageBoxSync === captureQuitAnswer) dialog.showMessageBoxSync = hostPrompt;
    if (dialog?.showMessageBox === captureQuitAnswerAsync) dialog.showMessageBox = hostPromptAsync;
  }
  if (declined) ahCancelSwitch(pending, "账号切换已取消");
  else if (ahPendingSwitch === pending) {
    pending.expiry = ahTimer(() => ahCancelSwitch(pending, "账号切换超时，请重试"), 30000);
  }
}

function ahStartSwitch(mode, wc, requestId, id) {
  const respond = (result) => deliverPluginRequest(wc, requestId, result);
  if (ahPendingSwitch || ahSwitchBlocked()) { respond({ ok: false, error: "已有切换或更新正在进行" }); return; }
  let snap, label;
  try {
    accountCore.hostSettingsForSwitch();
    snap = mode === "rollback" ? accountCore.readLastBackup() : accountCore.loadSnapshot(id);
    accountCore.validateSwitchTarget(snap);
    label = mode === "rollback" ? "回滚到切换前的账号" : accountCore.accountMeta(id).label;
  } catch (e) {
    respond({ ok: false, error: e.message });
    return;
  }
  ahStopWork();   // 切换受理即中止在途额度查询：待退出期间不再有写缓存的链路在跑
  const pending = { mode, id, label, snap, armed: false, expiry: null, unwatch: [], timers: [] };
  ahPendingSwitch = pending;
  const track = (timer) => { pending.timers.push(timer); return ahUnref(timer); };
  // 渲染端可能已关闭或无法回执。仍需有界地完成已确认的退出请求。
  const finish = () => { clearTimeout(fallback); if (!pending.armed) ahQuitForSwitch(pending); };
  const fallback = track(setTimeout(finish, 800));
  ahBroadcastFrame();
  Promise.resolve(respond({ ok: true, switching: true, mode })).then(() => {
    if (!pending.armed && ahPendingSwitch === pending) track(setTimeout(finish, 30));
  }, finish);
}

function ahApplyPendingSwitch(exitCode) {
  const pending = ahPendingSwitch;
  if (!pending?.armed) return;
  ahCancelSwitch(pending);
  const record = { mode: pending.mode, id: pending.id, label: pending.label };
  const skipped = exitCode !== 0 ? "exit-code" : !ahEnabled() ? "disabled" : ahSwitchBlocked() ? "busy" : "";
  if (skipped) {
    // 用户已确认退出却没写盘：留一条失败记录，重启后在设置分区看得到「切换失败」。
    // 盘上仍是待决记录（上次切换写盘中断、对账还没完成）时不覆盖：它是下次启动补齐套餐家族的唯一依据
    let last = null;
    try { last = accountCore.readLastSwitch(); } catch (e) { }
    if (!last || last.state !== "pending") {
      accountCore.writeLastSwitch(Object.assign({}, record, { state: "done", ok: false, error: "switch not applied: " + skipped }));
    }
    return;
  }
  let requestedRestart = false;
  try {
    // 待决记录 → 备份 → 凭据 → 套餐家族 → 终态记录都在 switchSnapshot 内（写盘中断由下次启动的 reconcileLastSwitch 收尾）
    accountCore.switchSnapshot(pending.snap, () => { requestedRestart = true; return app.relaunch(); }, record);
  } catch (e) {
    if (!requestedRestart) { try { app.relaunch(); } catch (restartError) { } }
    LOG("account switch failed");
  }
}
try { ahApplyAutoRefresh(); } catch (e) { }

/* 只读/操作白名单处理（account-hub- 前缀分发）。设置写走 config.json（扁平键），改完即广播新帧。 */
async function handleAccountHubRequest(req, wc) {
  const respond = (result) => deliverPluginRequest(wc, req.requestId, result);
  if (req.action === "account-hub-state") {
    respond(Object.assign({ ok: true }, ahFrame()));
    return;
  }
  // 开关自身不受 disabled 门拦截——它是唯一解锁入口（否则开了立即被门弹回，死循环）。
  // 非主实例没有渲染端、不产生这条请求；真到达时写 config.json 也无害（下次主实例启动即生效）。
  if (req.action === "account-hub-set" && req.key === "enabled" && accountCore && accountQuota) {
    if (typeof req.value !== "boolean") { respond({ ok: false, error: "启用开关须为布尔值" }); return; }
    await setAccountHubConfig({ account_hub_enabled: req.value }, wc, req.requestId);
    return;
  }
  if (!ahEnabled()) { respond({ ok: false, error: "disabled", frame: ahFrame() }); return; }
  if (req.action === "account-hub-capture") {
    if (req.name != null && typeof req.name !== "string") { respond({ ok: false, error: "账号备注名必须是文本" }); return; }
    const name = String(req.name || "").trim();
    if (name.length > accountCore.LABEL_MAX) { respond({ ok: false, error: "账号备注名不能超过 24 个字符" }); return; }
    try {
      const r = accountCore.captureSnapshot({ label: name || undefined });
      accountQuota.invalidateDetail(r.id);
      const remoteBridge = ahRemoteBridge(); if (remoteBridge) remoteBridge.invalidate();   // 重捕可能刷新该账号凭据，桥缓存按 id 失效
      ahMessage = (r.updated ? "已更新「" : "已保存「") + r.label + "」";
      respond({ ok: true, accountId: r.id, updated: r.updated, message: ahMessage, frame: ahFrame() });
      ahBroadcastFrame();
      ahRefreshAfterChange();
    } catch (e) {
      respond({ ok: false, error: String((e && e.message) || e).slice(0, 200) });
    }
    return;
  }
  if (req.action === "account-hub-use") {
    ahStartSwitch("switch", wc, req.requestId, req.id);
    return;
  }
  if (req.action === "account-hub-rollback") {
    ahStartSwitch("rollback", wc, req.requestId, null);
    return;
  }
  if (req.action === "account-hub-refresh") {
    if (ahRefreshing) { respond({ ok: false, error: "额度正在刷新" }); return; }
    ahRefresh({ retry: req.retry === true }).catch(() => { });
    respond({ ok: true, pending: true });
    return;
  }
  if (req.action === "account-hub-detail") {
    // 详情：快照账号按 id；各数据源独立容错（fetchDetailCached 3 分钟内存缓存，单段失败记 errors 不拖垮整页）。
    // 成功与失败都经 deliverPluginRequest 回执发起方（胶囊面板与设置页都带 requestId）；失败不回执会让「正在拉取详情…」一直挂着。
    const id = String(req.id || "");
    try {
      const { snapshot, apiKey } = ahSavedAccount(id);
      const source = accountQuota.savedQuotaSource(id, snapshot, apiKey);
      if (!source) throw new Error("无法确认快照账号，请重新登录后更新");
      const signal = ahSignal();
      const detail = await accountQuota.withSignal(signal, () => accountQuota.fetchDetailCached(id, source, { force: req.force === true, retry: true }));
      const latest = ahSavedAccount(id);
      if (signal.aborted || !ahEnabled() || accountQuota.savedQuotaSource(id, latest.snapshot, latest.apiKey)?.sourceTag !== source.sourceTag) {
        throw new Error("账号状态已更新，请重试");
      }
      respond({ ok: true, accountId: id, detail });
    } catch (e) {
      const error = String((e && e.message) || e).slice(0, 200);
      respond({ ok: false, error });
    }
    return;
  }
  if (req.action === "account-hub-set" && req.key === "refreshMinutes") {
    const n = Number(req.value);
    if (!Number.isFinite(n) || n < 1 || n > 60) { respond({ ok: false, error: "刷新间隔须为 1 到 60 分钟" }); return; }
    await setAccountHubConfig({ account_hub_refresh_minutes: Math.round(n) }, wc, req.requestId);
    return;
  }
  if (req.action === "account-hub-set" && req.key === "remoteControl") {
    if (req.value !== true) { const bridge = ahRemoteBridge(); if (bridge) bridge.invalidate(); }
    await setAccountHubConfig({ remote_control_enabled: req.value === true }, wc, req.requestId);
    return;
  }
  if (req.action === "account-hub-set" && req.key === "remoteAccount") {
    const v = String(req.value || "current").trim() || "current";
    if (v !== "current" && !/^[A-Za-z0-9_-]{1,80}$/.test(v)) {
      respond({ ok: false, error: "远控账号标识不合法" });
      return;
    }
    const bridge = ahRemoteBridge();
    if (bridge) bridge.invalidate();
    await setAccountHubConfig({ remote_control_account_id: v }, wc, req.requestId);
    return;
  }
  if (req.action === "account-hub-set" && req.key === "capsuleScheme" && (req.value === "minimal" || req.value === "standard")) {
    // 预设一键写全四个键；custom 不落键（只是前端高亮态，以逐项控件为准）
    const patch = req.value === "minimal"
      ? { ah_capsule_dot: true, ah_capsule_name: true, ah_capsule_tier: false, ah_capsule_bars: 0 }
      : { ah_capsule_dot: true, ah_capsule_name: true, ah_capsule_tier: true, ah_capsule_bars: 3 };
    await setAccountHubConfig(patch, wc, req.requestId);
    return;
  }
  if (req.action === "account-hub-set" && /^capsule(Dot|Name|Tier|Bars)$/.test(String(req.key || ""))) {
    const item = String(req.key).slice(7).toLowerCase();
    const patch = item === "bars" ? { ah_capsule_bars: Math.max(0, Math.min(3, Number(req.value) | 0)) } : { ["ah_capsule_" + item]: req.value === true };
    await setAccountHubConfig(patch, wc, req.requestId);
    return;
  }
  if (req.action === "account-hub-delete") {
    try {
      const removed = accountCore.removeSnapshot(String(req.id || ""));
      respond(removed ? { ok: true, frame: ahFrame() } : { ok: false, error: "account not found" });
      if (removed) { accountQuota.invalidateDetail(String(req.id || "")); const bridge = ahRemoteBridge(); if (bridge) bridge.invalidate(); ahBroadcastFrame(); }
    } catch (e) { respond({ ok: false, error: String((e && e.message) || e).slice(0, 200) }); }
    return;
  }
  if (req.action === "account-hub-rename") {
    try {
      if (req.label != null && typeof req.label !== "string") throw new Error("账号备注名必须是文本");
      const label = String(req.label == null ? "" : req.label).trim();
      if (label.length > accountCore.LABEL_MAX) throw new Error("账号备注名不能超过 24 个字符");
      accountCore.renameAccount(String(req.id || ""), label || undefined);
      respond({ ok: true, frame: ahFrame() });
      ahBroadcastFrame();
    } catch (e) { respond({ ok: false, error: String((e && e.message) || e).slice(0, 200) }); }
    return;
  }
  if (req.action === "account-hub-apikey" || req.action === "account-hub-keyauto" || req.action === "account-hub-keycreate") {
    await handleAccountHubKey(req, wc);
    return;
  }
  respond({ ok: false, error: "unknown account-hub action" });
}

/** 异步验证期间保留旧值，同一账号同一时间只允许一个凭据操作。 */
async function handleAccountHubKey(req, wc) {
  const id = String(req.id || "");
  const respond = (result) => deliverPluginRequest(wc, req.requestId, result);
  if (ahKeyOps.has(id)) { respond({ ok: false, error: "该账号的查询凭据正在操作" }); return; }
  ahKeyOps.add(id);
  try {
    const label = accountCore.accountMeta(id).label || id;
    const snap = accountCore.loadSnapshot(id);
    const channel = accountCore.readChannel(accountCore.parseJsonText(snap.credentials));
    const planKey = accountCore.planKeyOf(channel);
    // 已保存账号按快照记录的团队选择算（缺字段＝未切团队），不借用宿主当前登录账号的选择
    const teamSel = accountQuota.snapshotTeamSelection(snap.teamSelection, channel.family);
    const signal = ahSignal();
    const checkCurrent = () => {
      if (signal.aborted || !ahEnabled() || accountCore.loadSnapshot(id).credentials !== snap.credentials) throw new Error("账号状态已更新，请重试");
    };
    let message;
    if (req.action === "account-hub-apikey" && req.clear === true) {
      accountCore.setApiKey(id, "");
      message = "已清除「" + label + "」的补充 apiKey";
    } else {
      if (!planKey) throw new Error("无法确认套餐账号，请重新登录或检查账号关联");
      if (req.action === "account-hub-keyauto") {
        const r = await accountQuota.withSignal(signal, () => accountQuota.resolveQueryCredential({ channel, force: true, retry: true, sel: teamSel }));
        if (!r.ok) throw new Error(r.error);
        checkCurrent();
        message = "已获取「" + label + "」的查询凭据，有效至 " + ahClock(r.expiresAt);
      } else if (req.action === "account-hub-keycreate") {
        const minted = await accountQuota.withSignal(signal, () => accountQuota.discoverProjectToken(channel, { createKey: true, sel: teamSel }));
        checkCurrent();
        accountCore.rememberToken(planKey, channel, minted);
        message = "已为「" + label + "」签发查询凭据，有效至 " + ahClock(minted.expiresAt);
      } else {
        const key = String(req.key || "").trim();
        if (key.length > 200) throw new Error("apiKey 过长");
        const verified = await accountQuota.withSignal(signal, () => accountQuota.verifyManualKey(channel, key));
        checkCurrent();
        accountCore.setApiKey(id, key, planKey);
        // 登录凭据不可用时的兜底路径：额度查询已验证 key 可用，但归属没法对账，如实告知
        message = "已为「" + label + "」保存 apiKey" + (verified && verified.ownershipSkipped
          ? "（该账号登录凭据不可用，跳过归属校验，已按额度查询验证 key 可用）"
          : "，验证归属通过");
      }
    }
    accountQuota.invalidateDetail(id);
    ahMessage = message;
    respond({ ok: true, message, frame: ahFrame() });
    ahBroadcastFrame();
    ahRefreshAfterChange();
  } catch (e) {
    respond({ ok: false, error: String(e.message).slice(0, 200) });
  } finally {
    ahKeyOps.delete(id);
  }
}
/** 账号设置写（config.json 扁平键）+ 即时生效 + 回执 */
async function setAccountHubConfig(patch, wc, requestId) {
  try {
    const { updateConfig } = require("./plugin-updater.cjs");
    await updateConfig(HERE, patch, pythonArgv());
    cfgCache = null;   // 下一次 readCfgCached 立即重读
    if (patch.account_hub_enabled === false && ahPendingSwitch) ahCancelSwitch(ahPendingSwitch);
    ahApplyAutoRefresh();   // 内部按 enabled 决定起停：关开关即清定时器，开/改间隔即重设
    ahBroadcastFrame();
    deliverPluginRequest(wc, requestId, { ok: true, frame: ahFrame() });
  } catch (e) {
    LOG("account hub config write failed:", e.message);
    deliverPluginRequest(wc, requestId, { ok: false, error: e.message });
  }
}

/* 套餐额度开关（⚙ 面板）：原子写 config.json 的 quota_enabled（v111 起缺省开）。开启即刻 tick
 * 一次（结算后经 onUpdate 补推）；关闭后 handlePayload 不再 tick/附加，chip 随之隐藏。 */
async function setQuotaEnabled(enabled, wc, requestId) {
  try {
    const { updateConfig } = require("./plugin-updater.cjs");
    await updateConfig(HERE, { quota_enabled: enabled }, pythonArgv());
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
function setResetBadgeEnabled(enabled, wc, requestId) { return settingsRoute("setResetBadgeEnabled", [enabled, wc, requestId], wc, requestId); }
function setAutoResetCardPrefs(patch, wc, requestId) { return settingsRoute("setAutoResetCardPrefs", [patch, wc, requestId], wc, requestId); }
function setSessionAssetsEnabled(enabled, wc, requestId) { return settingsRoute("setSessionAssetsEnabled", [enabled, wc, requestId], wc, requestId); }
function setInsightsEntryEnabled(enabled, wc, requestId) { return settingsRoute("setInsightsEntryEnabled", [enabled, wc, requestId], wc, requestId); }
function setHealSecondJumpEnabled(enabled, wc, requestId) { return settingsRoute("setHealSecondJumpEnabled", [enabled, wc, requestId], wc, requestId); }
/* ---------- 请求路由登记：action 前缀 → 域（表驱动，实现在各 domain-<组>.cjs 的 handleRequest）----------
 * 每项 [前缀, 域组, 域不可用形状, 处理器抛错形状]。pollPluginRequests 在白名单分支末尾按表转发，
 * 域内加子动作不改内核；新上一个带固定前缀的域 = MAIN_DOMAINS 一行 + 这里一行。前缀互不重叠、
 * 也不与白名单动作重叠；未知动作仍走「unknown action」兜底。不按字符串动态执行：分发的组名来自
 * 这张登记表，方法名恒为 handleRequest。 */
const DOMAIN_ACTION_PREFIXES = [
  ["quota-detail-", "quota-detail", { ok: false, status: "unavailable", reason: "restart_required" }, { ok: false, status: "unavailable", reason: "internal" }],
  ["theme-", "theme", { ok: false, error: "unavailable", reason: "restart_required" }, { ok: false, error: "unavailable", reason: "internal" }],   // 主题域回执形状用 error 键（与 theme 客户端协议一致）；行序无语义，quota-detail 行保持首位（tests/inject-quota-detail.test.cjs S01 锁定）
  ["supporters-", "supporters", { ok: false, status: "unavailable", reason: "restart_required" }, { ok: false, status: "unavailable", reason: "internal" }],   // 前缀不与白名单动作重叠：supporters-get 是固定 action，supporters-<其它> 进域后按 invalid_request 拒
  ["perf-", "performance", { ok: false, status: "unavailable", reason: "restart_required" }, { ok: false, status: "unavailable", reason: "internal" }],   // HUD 性能快照：perf-snapshot 之外的前缀动作进域按 unsupported/unknown_action 裁决
];
function domainActionRoute(action) {
  for (const entry of DOMAIN_ACTION_PREFIXES) if (action.indexOf(entry[0]) === 0) return entry;
  return null;
}
function quotaDetailLocateCaps() {   // 同步视图：域不在用时与域内「扩展不可用」的形状一致（locate false，不自动放开定位与授权）
  var fallback = { locate: false, locateReason: "extension_unavailable", grantSupported: false, sessionsGranted: null };
  if (!mainRuntime || !mainRuntime.ready("quota-detail")) return fallback;
  /* 域 ready 但在用代没有该方法（回退到上一代、或磁盘上混装着旧域文件）时 callSync 同步抛错：与上方三个
   * 增强视图同款兜底——同样回「不可用」形状，不让每帧的 pushPluginState 整帧失败（不自动放开定位与授权）。 */
  try { return mainRuntime.callSync("quota-detail", "quotaDetailLocateCaps"); } catch (e) { return fallback; }
}

/* ---------- 会话资源中心 P2：assets-open 动作（specs/session-assets-invoke.md §4，冷文件接线） ----------
 * 主进程只做受理：scope 形状校验（不解释含义，归属权威只在扩展进程）、受信主窗口计数（SA-09 两道，
 * 多于 1 个 fail-closed）、同窗在途归并、容量清理、原子落盘、有界等待应答并回执。文件名与内容形状是
 * 渲染端 / 主桥 / 扩展进程三方契约，逐字照规格（assets-req-<seq 12 位>-<requestId 32 位十六进制>.json，
 * 应答 assets-ack-<requestId>.json）。本段只做受理；票据的监听与赎回在同一区块末尾的 P4 段。日志只记 requestId 与状态码，
 * 不记 scope 字段（workspaceKey 在本机就是工作目录路径）与窗口标题。 */
const ASSETS_REQ_TTL_MS = 15000;           // 请求有效期（分册 §1）
const ASSETS_ACK_TTL_MS = 60000;           // 应答有效期；未读走的由本进程处理 assets-open 时顺带清理
const ASSETS_REQ_MAX = 32;                 // 运行目录里请求文件容量
const ASSETS_ACK_WAIT_MS = 5000;           // 有界等待应答上限
const ASSETS_ACK_POLL_MS = 50;             // 应答短轮询节拍
const ASSETS_SCOPE_MAX_BYTES = 2048;       // scope 序列化上限（2 KiB）
const ASSETS_EXT_STATUS_FRESH_MS = 60000;  // ext-status.json 新鲜度（quotaDetailLocateCaps 同款）
const ASSETS_SESSION_ID_RE = /^(?:sess|session)_[A-Za-z0-9._-]{1,120}$/;
const ASSETS_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ASSETS_REQ_FILE_RE = /^assets-req-(\d{12})-([0-9a-f]{32})\.json$/;
/* 四族瞬态文件（分册 §1；票据 / 结果 P4 才写，形状一并登记供启动清理） */
const ASSETS_STARTUP_FILE_RES = [/^assets-req-(\d{12})-([0-9a-f]{32})\.json$/, /^assets-ack-([0-9a-f]{32})\.json$/,
  /^assets-ticket-([0-9a-f]{32})\.json$/, /^assets-result-([0-9a-f]{32})\.json$/];
/* 总纲 §8 错误码全集：failed 应答的 error 必须在集合内，否则按没有应答处理 */
const ASSETS_ERROR_CODES = ["scope_unbound", "scope_mismatch", "stale_generation", "denied", "remote_unsupported",
  "schema_unsupported", "artifact_missing", "local_missing", "changed", "unsupported_mime", "too_large", "busy",
  "timeout", "cancelled", "unavailable", "navigation_unsupported", "ambiguous_instance", "binding_unverified",
  "multi_window", "expired", "invalid_input"];
const ASSETS_SCOPE_KEYS = ["kind", "host", "hostId", "projectId", "sessionId", "workspaceKey"];
const ASSETS_CTRL_RE = /[\u0000-\u001f\u007f\ud800-\udfff]/;   // 控制字符与代理项（分册 §4.2）
const ASSETS_BOOT_AT = Date.now();     // 模块级启动时刻：上一代四族文件一律视为过期
let assetsSeqCounter = 0;              // 主进程内存单调序号（从 1 起，生命周期内不回绕）
const assetsInflightByWindow = new Map();   // wc.id → 在途登记 { requestId, cancelled }（同窗归并）
/* 启动清理（分册 §4.5）：删除上一代留下的请求 / 应答 / 票据 / 结果四族文件——都早于本次启动、一律视为过期。
 * 不匹配四族正则的文件（含其它功能的瞬态文件）一律不碰；读目录失败静默（fail-safe，零足迹启动）。 */
(function assetsStartupSweep() {
  try {
    for (const name of fs.readdirSync(HERE)) {
      if (!ASSETS_STARTUP_FILE_RES.some((re) => re.test(name))) continue;
      try { fs.unlinkSync(path.join(HERE, name)); } catch (e) { }
    }
  } catch (e) { }
  /* 上一代留下的暂存目录（文件动作分册 §6）：里面一律是派生文件，启动时整目录删除；删不掉（Windows 上文件被占用）忽略 */
  try { fs.rmSync(path.join(HERE, "assets-staging"), { recursive: true, force: true }); } catch (e) { }
  /* 自己写到一半的结果临时文件（.assets-result.tmp.*）：改名之前进程就没了，谁都不会再来认领；别的写入方的临时文件不归本段清 */
  try {
    for (const name of fs.readdirSync(HERE)) {
      if (name.indexOf(".assets-result.tmp.") === 0) { try { fs.unlinkSync(path.join(HERE, name)); } catch (e2) { } }   // 只清本进程自己写的结果临时文件
    }
  } catch (e) { }
})();
function assetsScopeValid(scope) {
  if (!scope || typeof scope !== "object" || Array.isArray(scope)) return false;
  for (const key of Object.keys(scope)) {
    if (ASSETS_SCOPE_KEYS.indexOf(key) < 0) return false;
    if (typeof scope[key] !== "string" || ASSETS_CTRL_RE.test(scope[key])) return false;
  }
  if ((scope.kind !== "project" && scope.kind !== "session") || scope.host !== "zcode" || scope.hostId !== "local") return false;
  if (scope.kind === "project") {
    if (typeof scope.projectId !== "string" || scope.projectId.length < 1 || scope.projectId.length > 200) return false;
    if (scope.sessionId !== undefined || scope.workspaceKey !== undefined) return false;
  } else {
    if (typeof scope.sessionId !== "string" || !ASSETS_SESSION_ID_RE.test(scope.sessionId)) return false;
    if (typeof scope.workspaceKey !== "string" || scope.workspaceKey.length < 1 || scope.workspaceKey.length > 4096) return false;
    if (scope.projectId !== undefined) return false;
  }
  try { if (Buffer.byteLength(JSON.stringify(scope), "utf8") > ASSETS_SCOPE_MAX_BYTES) return false; } catch (e) { return false; }   // 2 KiB 按 UTF-8 字节
  return true;
}
function assetsRequestValid(req) {   // 请求对象除 action / requestId / scope 外不带其它键（分册 §4.2）
  if (!req || typeof req !== "object" || Array.isArray(req)) return false;
  for (const key of Object.keys(req)) {
    if (key !== "action" && key !== "requestId" && key !== "scope") return false;
  }
  return assetsScopeValid(req.scope);
}
function assetsTrustedWindowCount() {   // SA-09：受信主窗口数（主窗口状态 + 未销毁 + 宿主本地页）
  let n = 0;
  for (const target of webContents.getAllWebContents()) {
    if (isMainWindowState(target) && !target.isDestroyed() && isLocalHostPage(target)) n++;
  }
  return n;
}
/* 原子写一个请求族文件：同目录临时文件以 "." 开头（不匹配请求文件名正则）+ 改名（分册 §1） */
function assetsWriteRequestFile(body) {
  fs.mkdirSync(HERE, { recursive: true });
  const reqPath = path.join(HERE, "assets-req-" + body.seq + "-" + body.requestId + ".json");
  const tmpPath = path.join(HERE, ".assets-req.tmp." + process.pid + "." + Date.now() + "." + Math.random().toString(36).slice(2));
  fs.writeFileSync(tmpPath, JSON.stringify(body), "utf8");
  fs.renameSync(tmpPath, reqPath);
}
/* 处理 assets-open 时顺带清理已过期的应答与票据（60 秒，按 mtime），不新增定时器（分册 §4.5） */
function assetsSweepStaleAcks() {
  try {
    const now = Date.now();
    for (const name of fs.readdirSync(HERE)) {
      if (name.indexOf("assets-ack-") !== 0 && name.indexOf("assets-ticket-") !== 0) continue;
      let mtime = 0;
      try { mtime = fs.statSync(path.join(HERE, name)).mtimeMs; } catch (e) { continue; }
      if (now - mtime > ASSETS_ACK_TTL_MS) { try { fs.unlinkSync(path.join(HERE, name)); } catch (e2) { } }
    }
  } catch (e) { }
}
/* 容量（分册 §4.3 第 4 步）：请求文件已达上限 → 只逐出已过期（createdAt+ttlMs）或已有应答的；
 * 仍满则调用方回 busy。返回逐出后的剩余个数。 */
function assetsPruneRequestFiles() {
  let names;
  try { names = fs.readdirSync(HERE).filter((n) => ASSETS_REQ_FILE_RE.test(n)); } catch (e) { return 0; }
  if (names.length < ASSETS_REQ_MAX) return names.length;
  const now = Date.now();
  const kept = [];
  for (const name of names) {
    let evict = false;
    const m = ASSETS_REQ_FILE_RE.exec(name);
    if (m) {
      try {
        const body = JSON.parse(fs.readFileSync(path.join(HERE, name), "utf8").replace(/^\uFEFF/, ""));
        if (body && typeof body.createdAt === "number" && typeof body.ttlMs === "number" && body.createdAt + body.ttlMs < now) evict = true;
      } catch (e) { }
      if (!evict) {   // 已有应答 = 该请求已有结果，请求文件可逐出
        try { fs.statSync(path.join(HERE, "assets-ack-" + m[2] + ".json")); evict = true; } catch (e2) { }
      }
    }
    if (evict) { try { fs.unlinkSync(path.join(HERE, name)); } catch (e3) { kept.push(name); continue; } }
    else kept.push(name);
  }
  return kept.length;
}
/* 应答校验（分册 §4.3 末段）：v===1、requestId 逐字相等、state ∈ {bound, failed, superseded}；bound 必带
 * UUID 形状 instanceId、failed 必带 §8 错误码。不合规按没有应答处理，不把畸形内容回给渲染端。 */
function assetsAckNormalize(ack, requestId) {
  if (!ack || typeof ack !== "object" || Array.isArray(ack)) return null;
  if (ack.v !== 1 || ack.requestId !== requestId) return null;
  if (ack.state === "bound" && typeof ack.instanceId === "string" && ASSETS_UUID_RE.test(ack.instanceId)) {
    return { state: "bound", instanceId: ack.instanceId };
  }
  if (ack.state === "failed" && typeof ack.error === "string" && ASSETS_ERROR_CODES.indexOf(ack.error) >= 0) {
    return { state: "failed", error: ack.error };
  }
  if (ack.state === "superseded") return { state: "superseded" };
  return null;
}
/* 有界等待应答（分册 §4.3 第 6 步）：≤5 秒、50 毫秒节拍短轮询（定时器 unref、finally 清理），读到即删；
 * 到期判定前的每拍都先做一次同步读取兜底。reg.cancelled（同窗被新请求归并）时立即结束返回 null，
 * 回执由归并方发出。 */
function assetsWaitForAck(requestId, reg, timeoutMs) {
  const ackPath = path.join(HERE, "assets-ack-" + requestId + ".json");
  const deadline = Date.now() + timeoutMs;
  let timer = null;
  return new Promise((resolve) => {
    const check = () => {
      timer = null;
      if (reg.cancelled) return resolve(null);
      let ack = null;
      try { ack = assetsAckNormalize(JSON.parse(fs.readFileSync(ackPath, "utf8").replace(/^\uFEFF/, "")), requestId); } catch (e) { }
      if (ack) {
        try { fs.unlinkSync(ackPath); } catch (e2) { }
        return resolve(ack);
      }
      if (Date.now() >= deadline) return resolve(null);
      timer = setTimeout(check, ASSETS_ACK_POLL_MS);
      if (timer && typeof timer.unref === "function") timer.unref();
    };
    timer = setTimeout(check, ASSETS_ACK_POLL_MS);
    if (timer && typeof timer.unref === "function") timer.unref();
  }).finally(() => {
    if (timer && typeof clearTimeout === "function") clearTimeout(timer);
  });
}
/* 插件状态帧的 extension 位（分册 §2.3）：ext-status.json 的 sessionAssets === true 且文件新鲜
 * （quotaDetailLocateCaps 同款判定）；文件缺失 / 过期 / 扩展进程不支持时为 false。 */
function assetsExtensionCaps() {
  try {
    const st = JSON.parse(fs.readFileSync(path.join(HERE, "ext-status.json"), "utf8").replace(/^\uFEFF/, ""));
    if (st && typeof st === "object" && typeof st.ts === "number" && st.ts >= ASSETS_BOOT_AT - ASSETS_EXT_STATUS_FRESH_MS) {
      return st.sessionAssets === true;
    }
  } catch (e) { }
  return false;
}
/* 能力帧刷新点（分册 §2.3）：插件状态只在事件发生时推送，而 extension 位取自扩展进程写的 ext-status.json——
 * 浮层先注入、扩展后激活是常态，那一帧里 extension 必然为假，此后没有事件再推，入口就永远不出现。
 * 由热更节拍 hotTickBody 每拍调用（不新增定时器、不受 hot_reload 与窗口隐藏门控）：开关开着时每拍 stat 一次
 * ext-status.json（mtime + size），文件变了、或开关刚打开 / 刚关闭，才向全部受信窗口补推一帧；开关关闭且
 * 上一帧也是关时不 stat、不推（零足迹）。帧本身仍只是「是否值得显示入口」的提示，校验不因这里的推送而放宽。 */
let assetsExtStatusStamp = null;   // 上次看到的 ext-status.json 的 "mtime:size"；缺席记 ""
let assetsFrameOn = false;         // 上一次经本函数推帧（或登记）时的开关值
function assetsFrameRefresh(cfg) {
  const on = !!(cfg && cfg.session_assets_enabled === true);
  assetsTicketWatchSync(on);   // 票据目录监听的启停（文件动作分册 §5.1）：与能力帧同一拍，不新增定时器
  if (!on && !assetsFrameOn) return;
  let stamp = "";
  try { const st = fs.statSync(path.join(HERE, "ext-status.json")); stamp = st.mtimeMs + ":" + st.size; } catch (e) { }
  if (on === assetsFrameOn && stamp === assetsExtStatusStamp) return;
  assetsExtStatusStamp = stamp;
  assetsFrameOn = on;
  broadcastPluginState();
}
/* 同批归并（分册 §4.3 第 3 步）：泵一批取走的请求里若有多条 assets-open，只有最后一条进入分发，
 * 其余立即回 superseded 并置 null（各分发分支与未知动作兜底都跳过 null）。 */
function assetsMergeBatchRequests(wc, requests) {
  let last = -1;
  for (let i = requests.length - 1; i >= 0; i--) {
    const r = requests[i];
    if (r && r.action === "assets-open" && typeof r.requestId === "string") {
      if (last < 0) { last = i; continue; }
      deliverPluginRequest(wc, r.requestId, { ok: false, status: "superseded" });
      requests[i] = null;
    }
  }
}
async function handleAssetsOpenRequest(req, wc) {
  const reply = (result) => deliverPluginRequest(wc, req.requestId, result);
  if (!wc || wc.isDestroyed() || !isMainWindowState(wc) || !isLocalHostPage(wc)) return;
  /* 入参校验最先（分册 §4.2）：形状不对回 bad_request 且不落盘 */
  if (!assetsRequestValid(req)) {
    LOG("assets-open", typeof req.requestId === "string" ? req.requestId : "?", "-> bad_request");
    return reply({ ok: false, status: "bad_request", reason: "invalid_input" });
  }
  /* 开关未开 → unavailable/disabled：直接返回，不读运行目录（关闭时的足迹见分册 §2.2） */
  if (readCfgCached().session_assets_enabled !== true) {
    LOG("assets-open", req.requestId, "-> unavailable");
    return reply({ ok: false, status: "unavailable", reason: "disabled" });
  }
  assetsSweepStaleAcks();   // 过期的应答与票据：开关开着才顺带清理（分册 §4.5），不新增定时器
  /* 窗口计数（SA-09 第一道）多于 1 → multi_window，不落盘 */
  if (assetsTrustedWindowCount() > 1) {
    LOG("assets-open", req.requestId, "-> multi_window");
    return reply({ ok: false, status: "multi_window" });
  }
  /* 同窗在途归并：旧的立即回 superseded 并结束等待（等待循环按 cancelled 退出，不再回执）。
   * 回执用登记里保存的渲染端 requestId（prior.deliveryId），不是主进程生成的文件 requestId。 */
  const prior = assetsInflightByWindow.get(wc.id);
  if (prior) {
    prior.cancelled = true;
    assetsInflightByWindow.delete(wc.id);
    deliverPluginRequest(wc, prior.deliveryId, { ok: false, status: "superseded" });
    LOG("assets-open", prior.requestId, "-> superseded");
  }
  /* 容量：满 32 先逐出已过期或已有应答的，仍满回 busy（不落盘） */
  if (assetsPruneRequestFiles() >= ASSETS_REQ_MAX) {
    LOG("assets-open", req.requestId, "-> busy");
    return reply({ ok: false, status: "busy" });
  }
  /* 落盘（分册 §4.3 第 5 步）：requestId 高熵随机、seq 主进程单调零填充 12 位、windowKey 只用于扩展侧同窗归并 */
  const requestId = randomBytes(16).toString("hex");
  const seq = String(++assetsSeqCounter).padStart(12, "0");
  try {
    assetsWriteRequestFile({ v: 1, requestId, seq, createdAt: Date.now(), ttlMs: ASSETS_REQ_TTL_MS, windowKey: String(wc.id), scope: req.scope });
  } catch (e) {
    LOG("assets-open", requestId, "-> unavailable");
    return reply({ ok: false, status: "unavailable", reason: "internal" });
  }
  const reg = { requestId, deliveryId: req.requestId, cancelled: false };
  assetsInflightByWindow.set(wc.id, reg);
  let result;
  try {
    const ack = await assetsWaitForAck(requestId, reg, ASSETS_ACK_WAIT_MS);
    if (reg.cancelled) return;   // 已被同窗新请求归并：superseded 回执由归并方发出
    if (ack && ack.state === "bound" && assetsTrustedWindowCount() > 1) {
      /* SA-09 第二道（投递前再数窗口）：多于 1 个不投递 bound，改回 multi_window，并为该窗口补写撤销请求
       * （新 requestId 与 seq、scope:null、revokeOf=本次 requestId），让扩展进程释放这次绑定 */
      const revokeId = randomBytes(16).toString("hex");
      try {
        assetsWriteRequestFile({ v: 1, requestId: revokeId, seq: String(++assetsSeqCounter).padStart(12, "0"),
          createdAt: Date.now(), ttlMs: ASSETS_REQ_TTL_MS, windowKey: String(wc.id), scope: null, revokeOf: requestId });
      } catch (e) { LOG("assets-open revoke write failed:", requestId); }
      LOG("assets-open", requestId, "-> multi_window");
      result = { ok: false, status: "multi_window" };
    } else if (ack && ack.state === "bound") {
      LOG("assets-open", requestId, "-> bound");
      result = { ok: true, status: "bound", instanceId: ack.instanceId };
    } else if (ack && ack.state === "failed") {
      LOG("assets-open", requestId, "-> failed");
      result = { ok: false, status: "failed", reason: ack.error };
    } else if (ack && ack.state === "superseded") {
      LOG("assets-open", requestId, "-> superseded");
      result = { ok: false, status: "superseded" };
    } else {
      LOG("assets-open", requestId, "-> timeout");
      result = { ok: false, status: "timeout" };
    }
  } finally {
    if (assetsInflightByWindow.get(wc.id) === reg) assetsInflightByWindow.delete(wc.id);
  }
  return deliverPluginRequest(wc, req.requestId, result);
}
/* ---------- 会话资源中心 P4：文件动作的票据赎回（specs/session-assets-actions.md §5，冷文件接线） ----------
 * 扩展进程校验资源之后写一次性票据 assets-ticket-<ticket>.json（定位符只在票据里）；本进程在开关打开且 shell / dialog /
 * clipboard 可用期间保持一个运行目录监听（fs.watch，无定时器；启停挂在每拍一次的能力帧刷新上），读到票据即删，
 * 再校验一遍——形状、时效、重放、开关、受信主窗口数、路径、所在根、真实文件类型与大小——通过才用 Electron 执行，
 * 并把结果原子写回 assets-result-<ticket>.json。资源归属只在扩展进程解释（这里没有那份权威），本进程只信自己校验过的
 * 文件。日志只记票据号与结果码：路径、文件名、系统接口的错误串（可能含路径）都不进日志。 */
const ASSETS_TICKET_RE = /^assets-ticket-([0-9a-f]{32})\.json$/;
const ASSETS_TICKET_TTL_MS = 60000;              // 票据有效期（票据自带的 ttlMs 必须等于它）
const ASSETS_TICKET_MAX_BYTES = 4096;            // 票据文件大小上限
const ASSETS_FILE_MAX_BYTES = 32 * 1024 * 1024;  // 单个资源的字节上限（与数据层 FILE_MAX_BYTES 同值，契约用例核对）
const ASSETS_NAME_MAX = 120;                     // suggestedName 的码元上限（宿主另存为同款）
const ASSETS_PATH_MAX = 4096;
const ASSETS_CLOCK_SKEW_MS = 5000;               // 票据的创建时刻允许领先本进程时钟的量
const ASSETS_WATCH_RETRY_MS = 10000;             // 监听报错后的重建冷却（防「报错 → 重建 → 报错」忙循环）
const ASSETS_REDEEM_REMEMBER_MS = 60000;         // 已赎回票据的记忆时长（防重放）
const ASSETS_REDEEM_REMEMBER_MAX = 128;
const ASSETS_ACTIONS = ["ping", "open", "reveal", "export", "copy-path"];
const ASSETS_PING_KEYS = "action,createdAt,ticket,ttlMs,v";                                   // Object.keys 排序后的键形状
const ASSETS_TICKET_KEYS = "action,createdAt,path,sizeBytes,source,suggestedName,ticket,ttlMs,v";
/* 可执行 / 脚本后缀（按平台分表；文件动作分册 §5.6）：宿主同名清单逐字照搬，Windows 另加 py / pyw（装了 Python 的机器上
 * 双击就是运行，宿主清单里没有）。与宿主不同，命中即拒绝、不弹确认。扩展进程留同一张表（写票据之前就拒），
 * 契约用例核对两处逐字相同。 */
const ASSETS_EXEC_EXTENSIONS = Object.freeze({
  darwin: Object.freeze(["app", "command", "tool", "terminal", "scpt", "scptd", "applescript", "workflow", "action", "pkg", "mpkg", "fileloc", "inetloc", "webloc", "mobileconfig", "jar", "osax", "prefpane"]),
  win32: Object.freeze(["exe", "com", "bat", "cmd", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "hta", "lnk", "url", "scr", "pif", "msi", "msp", "reg", "cpl", "inf", "appref-ms", "settingcontent-ms", "jar", "py", "pyw"]),
  linux: Object.freeze(["desktop", "sh", "run", "appimage", "jar"]),
});
/* 网页类文件：交给系统默认应用（通常是浏览器）就是执行其中的脚本，「打开」之前先问用户一次（分册 §5.3） */
const ASSETS_ACTIVE_EXTENSIONS = Object.freeze(["html", "htm", "xhtml", "xht", "shtml", "svg", "svgz", "mht", "mhtml", "webarchive"]);
/* 引用路径的拒绝清单：数据层路径策略（数据分册 §7.3）的镜像——数据层先判一次，这里对文件引用再判一次；
 * 契约用例核对它与数据层的常量逐字相同。比较一律小写；Windows 的每一段先去掉尾部的点与空格（系统会吞掉它们）。 */
const ASSETS_DENY_HOME_DIRS = Object.freeze([".zcode", ".ssh", ".gnupg", ".aws", ".azure", ".config/gcloud", ".kube", ".docker", "Library/Keychains", ".local/share/keyrings"]);
const ASSETS_DENY_SYSTEM_DIRS = Object.freeze(["/dev", "/proc", "/sys"]);
const ASSETS_DENY_WIN_CREDENTIAL_DIRS = Object.freeze([["APPDATA", "Microsoft/Credentials"], ["APPDATA", "Microsoft/Protect"], ["LOCALAPPDATA", "Microsoft/Credentials"], ["LOCALAPPDATA", "Microsoft/Protect"]]);
const ASSETS_DENY_FILE_SUFFIXES = Object.freeze([".pem", ".key", ".p12", ".pfx", ".kdbx"]);
const ASSETS_DENY_FILE_PREFIXES = Object.freeze(["id_rsa", "id_ed25519", "id_ecdsa", ".env"]);
const ASSETS_DENY_FILE_NAMES = Object.freeze([".netrc", "credentials"]);
const ASSETS_WIN_RESERVED_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;   // Windows 保留设备名（按第一个点之前、去掉尾部的点与空格之后判）
let assetsTicketWatcher = null;                  // 票据目录监听：开关开着时存在，关闭即撤销
let assetsTicketWatchFailedAt = 0;               // 监听建立失败或报错的时刻：冷却期内不再试
let assetsTicketSweepAt = 0;                     // 建监听之后的补扫时刻（0 = 不欠）：见 assetsTicketWatchSync
const assetsRedeemedTickets = new Map();         // ticket → 赎回时刻（记忆期内同一票据再出现按重放处理）
let assetsActionChain = Promise.resolve();       // 动作串行：一次只执行一个（另存为的对话框开着时后面的排队）
function assetsPathImpl() { return process.platform === "win32" ? path.win32 : path.posix; }
function assetsActionsSupported() {
  return typeof shell !== "undefined" && !!shell && typeof shell.openPath === "function" && typeof shell.showItemInFolder === "function"
    && typeof dialog !== "undefined" && !!dialog && typeof dialog.showSaveDialog === "function" && typeof dialog.showMessageBox === "function"
    && typeof clipboard !== "undefined" && !!clipboard && typeof clipboard.writeText === "function";
}
function assetsHomeDir() {   // 家目录只问宿主；取不到就不按家目录判（系统目录与文件名规则照判），不猜
  try {
    if (typeof app !== "undefined" && app && typeof app.getPath === "function") {
      const home = app.getPath("home");
      return typeof home === "string" && home ? home : null;
    }
  } catch (e) { }
  return null;
}
function assetsNameBad(name) {
  if (typeof name !== "string" || name.length < 1 || name.length > ASSETS_NAME_MAX) return true;
  if (name === "." || name === "..") return true;
  if (name.indexOf("/") >= 0 || name.indexOf("\\") >= 0) return true;
  if (name.indexOf(":") >= 0) return true;   // 冒号：Windows 的盘符 / 备用数据流语法，票据名要跨平台落暂存
  return ASSETS_CTRL_RE.test(name);
}
/* 路径字符串的形状（两套平台规则；pathImpl 作为入参，同一张用例表在 POSIX 与 win32 下各跑一遍）：绝对、规范化后与自身
 * 逐字相同（不含 . / .. 段与重复分隔符）、结尾不带分隔符、无控制字符；POSIX 不以 // 开头；Windows 只认「盘符 + 分隔符」的
 * 绝对路径，拒绝 UNC、设备命名空间、备用数据流与保留设备名。allowUnc 为真（另存为的目标）时另接受 UNC 路径——网络共享
 * 是用户在系统面板里选的正常去处；其余规则对目标照样适用（备用数据流与设备名写不得）。通过回 null，否则回 "invalid_path"。 */
function assetsPathCheck(p, pathImpl, allowUnc) {
  if (typeof p !== "string" || p.length < 1 || p.length > ASSETS_PATH_MAX) return "invalid_path";
  if (ASSETS_CTRL_RE.test(p)) return "invalid_path";
  const win = pathImpl === path.win32;
  if (win) {
    if (/^[\\/]{2}/.test(p)) {
      if (allowUnc !== true || /^[\\/]{2}[.?][\\/]/.test(p)) return "invalid_path";
    } else if (!/^[A-Za-z]:[\\/]/.test(p)) return "invalid_path";
    if (p.slice(2).indexOf(":") >= 0) return "invalid_path";
  } else {
    if (p.charAt(0) !== "/") return "invalid_path";
    if (p.slice(0, 2) === "//") return "invalid_path";
  }
  if (pathImpl.isAbsolute(p) !== true || pathImpl.normalize(p) !== p) return "invalid_path";
  if (p.length > pathImpl.parse(p).root.length && p.endsWith(pathImpl.sep)) return "invalid_path";   // 结尾带分隔符是目录的写法
  if (win) {
    const parts = p.split("\\");
    for (let i = 1; i < parts.length; i += 1) {
      const stem = parts[i].split(".")[0].replace(/[ ]+$/, "");
      if (ASSETS_WIN_RESERVED_RE.test(stem)) return "invalid_path";
    }
  }
  return null;
}
/* 比对键：小写、正斜杠分隔；Windows 的每一段（首段盘符除外）去掉尾部的点与空格 */
function assetsCompareKey(p, pathImpl) {
  const win = pathImpl === path.win32;
  const parts = p.split(win ? "\\" : "/").map((segment) => segment.toLowerCase());
  if (win) {
    for (let i = 1; i < parts.length; i += 1) parts[i] = parts[i].replace(/[. ]+$/, "") || parts[i];
  }
  return parts.join("/");
}
function assetsUnder(target, base) { return target === base || target.indexOf(base + "/") === 0; }
/* 文件引用路径的拒绝清单（数据层同一份清单的镜像）。回 "deny_list" 或 null。 */
function assetsDenyCheck(p, pathImpl, env, home) {
  const win = pathImpl === path.win32;
  const key = assetsCompareKey(p, pathImpl);
  if (typeof home === "string" && home && pathImpl.isAbsolute(home)) {
    const homeKey = assetsCompareKey(home, pathImpl);
    for (const dir of ASSETS_DENY_HOME_DIRS) {
      if (assetsUnder(key, homeKey + "/" + dir.toLowerCase())) return "deny_list";
    }
  }
  if (!win) {
    for (const dir of ASSETS_DENY_SYSTEM_DIRS) {
      if (assetsUnder(key, dir)) return "deny_list";
    }
  } else {
    const vars = env || {};
    for (const pair of ASSETS_DENY_WIN_CREDENTIAL_DIRS) {
      const base = vars[pair[0]];
      if (typeof base === "string" && base.trim() && pathImpl.isAbsolute(base.trim())
        && assetsUnder(key, assetsCompareKey(base.trim(), pathImpl) + "/" + pair[1].toLowerCase())) return "deny_list";
    }
  }
  const stem = key.slice(key.lastIndexOf("/") + 1);
  if (ASSETS_DENY_FILE_SUFFIXES.some((suffix) => stem.endsWith(suffix))) return "deny_list";
  if (ASSETS_DENY_FILE_PREFIXES.some((prefix) => stem.startsWith(prefix))) return "deny_list";
  if (ASSETS_DENY_FILE_NAMES.indexOf(stem) >= 0) return "deny_list";
  return null;
}
/* 真实文件：存在、是常规文件且不是符号链接（目录、管道、套接字、设备同样拒绝）；暂存文件的真实路径必须就是
 * <暂存根的真实路径>/<ticket>/<name>（任何一级被换成符号链接都会对不上）；大小与票据一致且不超上限 */
function assetsFileCheck(filePath, sizeBytes, opts) {
  let st;
  try { st = fs.lstatSync(filePath); } catch (e) { return { error: "local_missing" }; }
  if (st.isSymbolicLink() || !st.isFile()) return { error: "unavailable", reason: "not_regular_file" };
  let real;
  try { real = fs.realpathSync(filePath); } catch (e2) { return { error: "local_missing" }; }
  if (opts && opts.staged) {
    let expected = null;
    try { expected = path.join(fs.realpathSync(opts.stagingRoot), opts.ticket, opts.name); } catch (e3) { expected = null; }
    if (expected === null || real !== expected) return { error: "denied", reason: "outside_staging" };
  }
  if (st.size !== sizeBytes) return { error: "changed", reason: "size_mismatch" };
  if (st.size > ASSETS_FILE_MAX_BYTES) return { error: "too_large" };
  return { ok: true, real, size: st.size, ino: st.ino, dev: st.dev, mode: st.mode };
}
/* 后缀取法比宿主多两步收紧：基本文件名先按 NFKC 归一（全角的「．ＥＸＥ」等于 .EXE，宿主同款），再去掉尾部的点与空格
 * （「x.command 」「x.command.」交不出扩展名，不能让它们绕过判断）。只查本平台的表。 */
function assetsPathExt(p, pathImpl) {
  const base = pathImpl.basename(p).normalize("NFKC").replace(/[. ]+$/, "").toLowerCase();
  const dot = base.lastIndexOf(".");
  return dot < 0 ? "" : base.slice(dot + 1);
}
function assetsIsExecutablePath(p, pathImpl) {
  const table = ASSETS_EXEC_EXTENSIONS[process.platform];
  const ext = assetsPathExt(p, pathImpl);
  return !!table && ext.length > 0 && table.indexOf(ext) >= 0;
}
/* 票据形状（文件动作分册 §4）：键集逐动作精确、类型与取值、时效。ping 只有五个键；其余四种九个键。
 * 形状不对回 invalid_input/bad_ticket；过期或来自未来回 expired/ticket_ttl；通过回 {ok: true}。 */
function assetsTicketValid(body, ticket, nowMs) {
  const bad = () => ({ error: "invalid_input", reason: "bad_ticket" });
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad();
  if (body.v !== 1 || body.ticket !== ticket) return bad();
  if (ASSETS_ACTIONS.indexOf(body.action) < 0) return bad();
  if (!Number.isInteger(body.createdAt) || !Number.isInteger(body.ttlMs) || body.ttlMs !== ASSETS_TICKET_TTL_MS) return bad();
  if (body.createdAt > nowMs + ASSETS_CLOCK_SKEW_MS) return { error: "expired", reason: "ticket_ttl" };
  if (nowMs - body.createdAt > body.ttlMs) return { error: "expired", reason: "ticket_ttl" };
  const keys = Object.keys(body).sort().join(",");
  if (body.action === "ping") return keys === ASSETS_PING_KEYS ? { ok: true } : bad();
  if (keys !== ASSETS_TICKET_KEYS) return bad();
  if (body.source !== "reference" && body.source !== "staged") return bad();
  if (typeof body.path !== "string") return bad();
  if (!Number.isInteger(body.sizeBytes) || body.sizeBytes < 0) return bad();
  if (assetsNameBad(body.suggestedName)) return bad();
  if (body.action === "copy-path" && body.source !== "reference") return bad();
  return { ok: true };
}
/* 另存为的目标是用户在系统面板里选的路径：形状规则与引用路径同一套（assetsPathCheck），只多放开 UNC。回 null 或 "invalid_path"。 */
function assetsDestCheck(p, pathImpl) {
  return assetsPathCheck(p, pathImpl, true);
}
function assetsTrustedMainWindow() {   // 受信主窗口恰好一个时返回它（SA-09 同款计数），否则 null
  let found = null;
  let count = 0;
  for (const target of webContents.getAllWebContents()) {
    if (isMainWindowState(target) && !target.isDestroyed() && isLocalHostPage(target)) {
      count += 1;
      found = target;
    }
  }
  return count === 1 ? found : null;
}
function assetsDialogOwner(wc) {
  try {
    if (typeof BrowserWindow === "undefined" || typeof BrowserWindow !== "function" || typeof BrowserWindow.fromWebContents !== "function") return null;
    return BrowserWindow.fromWebContents(wc) || null;
  } catch (e) { return null; }
}
/* 结果原子写回（同目录点开头的临时文件 + 改名）。写不出只能由扩展进程按超时收尾。结果里不出现路径。 */
function assetsWriteResult(ticket, state, error, reason) {
  const body = { v: 1, ticket, state };
  if (error) body.error = error;
  if (reason) body.reason = reason;
  body.at = Date.now();
  try {
    fs.mkdirSync(HERE, { recursive: true });
    const tmp = path.join(HERE, ".assets-result.tmp." + process.pid + "." + Math.random().toString(36).slice(2));
    fs.writeFileSync(tmp, JSON.stringify(body), "utf8");
    fs.renameSync(tmp, path.join(HERE, "assets-result-" + ticket + ".json"));
    return true;
  } catch (e) { return false; }
}
function assetsFinish(ticket, state, error, reason) {
  LOG("assets-action", ticket, "-> " + state + (error ? ":" + error + (reason ? "/" + reason : "") : ""));
  assetsWriteResult(ticket, state, error, reason);
}
function assetsActionIdle() { return assetsActionChain; }
/* 监听的启停（分册 §5.1）：开关打开且接口齐备时保持一个运行目录监听；关闭即撤销。每次热更节拍都会调到这里，
 * 已有监听时不做事。建立失败或之后报错进入冷却，冷却期内不重建——不新增定时器。
 * 建立之后的下一拍补扫一次：fs.watch 刚返回时登记未必已经生效，那一瞬落盘的文件事件可能丢（macOS 上实测约百分之几，
 * 隔 20 毫秒以上再写就没有丢过）；建立当时已经扫过一遍，补扫只管这两者之间落盘的票据。此后不再周期扫描。 */
function assetsTicketWatchSync(on) {
  if (!on) { assetsTicketWatchClose(); return; }
  if (assetsTicketWatcher) {
    if (assetsTicketSweepAt !== 0 && Date.now() >= assetsTicketSweepAt) { assetsTicketSweepAt = 0; assetsSweepTickets(); }
    return;
  }
  if (!assetsActionsSupported()) return;
  if (assetsTicketWatchFailedAt && Date.now() - assetsTicketWatchFailedAt < ASSETS_WATCH_RETRY_MS) return;
  try {
    fs.mkdirSync(HERE, { recursive: true });
    const watcher = fs.watch(HERE, (_eventType, filename) => {
      const name = typeof filename === "string" ? filename : "";
      if (name === "") assetsSweepTickets();   // 个别平台不带文件名：退化为扫一遍（只在这种事件上）
      else if (ASSETS_TICKET_RE.test(name)) assetsRedeemTicket(name);
    });
    watcher.on("error", () => {
      assetsTicketWatchFailedAt = Date.now();
      if (assetsTicketWatcher === watcher) assetsTicketWatcher = null;
      try { watcher.close(); } catch (e) { }
    });
    assetsTicketWatcher = watcher;
    assetsTicketSweepAt = Date.now() + 500;
  } catch (e) {
    assetsTicketWatchFailedAt = Date.now();
    return;
  }
  assetsSweepTickets();   // 刚建立监听：把错过的票据补赎一遍
}
function assetsTicketWatchClose() {
  assetsTicketSweepAt = 0;
  if (!assetsTicketWatcher) return;
  try { assetsTicketWatcher.close(); } catch (e) { }
  assetsTicketWatcher = null;
}
function assetsSweepTickets() {
  try {
    for (const name of fs.readdirSync(HERE)) {
      if (ASSETS_TICKET_RE.test(name)) assetsRedeemTicket(name);
    }
  } catch (e) { }
}
/* 赎回：打开票据核对（不是普通文件或超过 4 KiB：删除、不读、不写结果）→ 有界读出 → 立即删除（单次有效）→ 校验 → 串行执行。
 * 校验不过的也写 failed（页面据此拿到确定的结果，不用等超时）。 */
function assetsRedeemTicket(name) {
  const match = ASSETS_TICKET_RE.exec(name);
  if (!match) return;
  const ticket = match[1];
  const ticketPath = path.join(HERE, name);
  /* 打开后按 fd 核对（不跟随符号链接）：不是普通文件、或超过 4 KiB，删除、不读、不写结果；读取量以打开时的大小为界 */
  let raw = null;
  let fd = null;
  try {
    fd = fs.openSync(ticketPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const opened = fs.fstatSync(fd);
    if (opened.isFile() && opened.size <= ASSETS_TICKET_MAX_BYTES) {
      const buffer = Buffer.alloc(opened.size + 1);
      raw = buffer.toString("utf8", 0, fs.readSync(fd, buffer, 0, buffer.length, 0));
    }
  } catch (e) { raw = null; }   // 已经被读走，或是目录 / 符号链接
  if (fd !== null) { try { fs.closeSync(fd); } catch (e2) { } }
  try { fs.unlinkSync(ticketPath); } catch (e3) { return; }   // 读不出也删；删不掉就不执行：留着也不该再被读到
  if (raw === null || raw.length > ASSETS_TICKET_MAX_BYTES) return;
  let body = null;
  try { body = JSON.parse(raw.replace(/^\uFEFF/, "")); } catch (e5) { body = null; }
  const now = Date.now();
  const verdict = body ? assetsTicketValid(body, ticket, now) : { error: "invalid_input", reason: "bad_ticket" };
  const replayed = assetsRedeemedTickets.has(ticket);
  if (verdict.ok) assetsRedeemedTickets.set(ticket, now);   // 只记通过形状与时效校验的票据：畸形票重放本就会被拒，不占容量（R2 审查 P3-2）
  for (const [key, at] of assetsRedeemedTickets) {
    if (now - at > ASSETS_REDEEM_REMEMBER_MS) assetsRedeemedTickets.delete(key);
  }
  while (assetsRedeemedTickets.size > ASSETS_REDEEM_REMEMBER_MAX) {
    assetsRedeemedTickets.delete(assetsRedeemedTickets.keys().next().value);   // 满员逐出最旧（Map 保插入序）：容量是 DoS 防护，洪峰下最早超出容量的票据失去重放保护
  }
  const rejected = replayed ? { error: "expired", reason: "replayed" } : verdict;
  assetsActionChain = assetsActionChain
    .then(() => (rejected.ok ? assetsRunAction(body) : assetsFinish(ticket, "failed", rejected.error, rejected.reason)))
    .catch(() => assetsFinish(ticket, "failed", "unavailable", "internal"));
}
/* 执行（分册 §5.3）：开关、窗口数、路径、所在根、拒绝清单、真实文件逐项过表，再按动作交给系统接口。 */
async function assetsRunAction(body) {
  const done = (state, error, reason) => assetsFinish(body.ticket, state, error, reason);
  if (Date.now() - body.createdAt > body.ttlMs) return done("failed", "expired", "ticket_ttl");   // 排队期间过期
  if (readCfgCached().session_assets_enabled !== true) return;   // 中途被关闭：票据已删，关闭态不写任何文件（扩展进程同样已停）
  if (body.action === "ping") return done("succeeded");   // 能力探测：不碰文件、不看窗口
  const wc = assetsTrustedMainWindow();
  if (!wc) return done("failed", "multi_window");
  const pathImpl = assetsPathImpl();
  const pathBad = assetsPathCheck(body.path, pathImpl);
  if (pathBad) return done("failed", "denied", pathBad);
  if (body.source === "staged") {
    if (body.action === "reveal") return done("failed", "denied", "no_original_file");   // 附件类没有原文件可定位
  } else if (assetsDenyCheck(body.path, pathImpl, process.env, assetsHomeDir())) {
    return done("failed", "denied", "deny_list");
  }
  const file = assetsFileCheck(body.path, body.sizeBytes, body.source === "staged"
    ? { staged: true, stagingRoot: path.join(HERE, "assets-staging"), ticket: body.ticket, name: body.suggestedName }
    : null);
  if (file.error) return done("failed", file.error, file.reason);
  if (body.action === "open") {
    /* 可执行的一律不碰：后缀命中（路径本身与真实路径各查一次），或 POSIX 上带可执行位的文件——没有扩展名的二进制与脚本
     * 后缀表看不到，「打开」会把它们交给终端运行。扩展进程按后缀先拒过一次，这里是最后一道。 */
    if (assetsIsExecutablePath(body.path, pathImpl) || assetsIsExecutablePath(file.real, pathImpl)
      || (process.platform !== "win32" && (file.mode & 0o111) !== 0)) return done("failed", "denied", "executable_file");
    /* 网页类文件交给默认应用就是执行其中的脚本：先在宿主窗口上问一次，默认按钮与 Esc 都是取消 */
    if (ASSETS_ACTIVE_EXTENSIONS.indexOf(assetsPathExt(body.path, pathImpl)) >= 0
      || ASSETS_ACTIVE_EXTENSIONS.indexOf(assetsPathExt(file.real, pathImpl)) >= 0) {
      let answer = null;
      try {
        const confirm = { type: "warning", buttons: ["Cancel", "Open"], defaultId: 0, cancelId: 0, noLink: true,
          message: "Open this web page file with the default app?",
          detail: "It is an HTML or SVG file. Its scripts run in the app that opens it (usually a browser)." };
        const owner = assetsDialogOwner(wc);
        answer = owner ? await dialog.showMessageBox(owner, confirm) : await dialog.showMessageBox(confirm);
      } catch (e) { return done("cancelled"); }
      if (!answer || answer.response !== 1) return done("cancelled");
    }
    let result = "";
    try { result = await shell.openPath(file.real); } catch (e) { result = "error"; }   // 接口是异步的：成功回空串，失败回错误串
    return result === "" ? done("succeeded") : done("failed", "unavailable", "open_failed");
  }
  if (body.action === "reveal") {
    try { shell.showItemInFolder(file.real); } catch (e2) { return done("failed", "unavailable", "open_failed"); }
    return done("succeeded");   // 接口不返回结果：调用返回即记成功，不谎报失败
  }
  if (body.action === "copy-path") {
    try { clipboard.writeText(file.real); } catch (e3) { return done("failed", "unavailable", "write_failed"); }
    return done("succeeded");
  }
  return assetsExportFile(body, file, wc, pathImpl);
}
/* 另存为（分册 §5.4）：保存面板 → 目标校验 → 目标已存在时自己再确认一次 → 同目录临时文件 + 改名。
 * 取消时磁盘上没有任何新文件；改名替换的是目录项本身，不会顺着符号链接写穿；任何一步失败都删临时文件。 */
async function assetsExportFile(body, file, wc, pathImpl) {
  const done = (state, error, reason) => assetsFinish(body.ticket, state, error, reason);
  const owner = assetsDialogOwner(wc);
  const options = { defaultPath: body.suggestedName.slice(0, ASSETS_NAME_MAX), properties: ["createDirectory", "showOverwriteConfirmation"] };
  let picked = null;
  try { picked = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options); } catch (e) { return done("failed", "unavailable", "write_failed"); }
  const dest = picked && typeof picked.filePath === "string" ? picked.filePath : "";
  if (!dest || picked.canceled === true) return done("cancelled");
  const destBad = assetsDestCheck(dest, pathImpl);
  if (destBad) return done("failed", "denied", destBad);
  let prior = null;
  try { prior = fs.lstatSync(dest); } catch (e2) { prior = null; }
  if (prior) {
    if (!prior.isFile()) return done("failed", "denied", "unsafe_destination");   // lstat：符号链接、目录都过不了
    let priorReal = null;
    try { priorReal = fs.realpathSync(dest); } catch (e3) { priorReal = null; }
    const same = (file.ino !== 0 && prior.ino === file.ino && prior.dev === file.dev)
      || (pathImpl === path.win32 ? typeof priorReal === "string" && priorReal.toLowerCase() === file.real.toLowerCase() : priorReal === file.real);
    if (same) return done("failed", "denied", "same_file");
    /* 不依赖各平台保存面板自带的覆盖提示：目标已存在就再问一次，默认按钮与 Esc 都是取消 */
    let answer = null;
    try {
      const confirm = { type: "warning", buttons: ["Cancel", "Replace"], defaultId: 0, cancelId: 0, noLink: true,
        message: "A file with this name already exists. Replace it?",
        detail: "The existing file will be overwritten by the copy you are saving." };
      answer = owner ? await dialog.showMessageBox(owner, confirm) : await dialog.showMessageBox(confirm);
    } catch (e4) { return done("cancelled"); }
    if (!answer || answer.response !== 1) return done("cancelled");
  }
  const dir = pathImpl.dirname(dest);
  const tmp = pathImpl.join(dir, "." + pathImpl.basename(dest).slice(0, 80) + ".assets-export." + process.pid + "." + randomBytes(6).toString("hex") + ".tmp");
  let tmpFd = null;
  let srcFd = null;
  let renamed = false;
  try {
    tmpFd = fs.openSync(tmp, "wx", 0o600);
    srcFd = fs.openSync(file.real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const opened = fs.fstatSync(srcFd);   // 打开后再核对一次：还是同一个文件，大小与票据一致
    if (!opened.isFile() || opened.ino !== file.ino || opened.dev !== file.dev || opened.size !== body.sizeBytes) return done("failed", "changed", "size_mismatch");
    const buffer = Buffer.alloc(1 << 20);
    let remaining = opened.size;
    while (remaining > 0) {
      const chunk = fs.readSync(srcFd, buffer, 0, Math.min(buffer.length, remaining), null);
      if (chunk <= 0) break;
      let written = 0;
      while (written < chunk) written += fs.writeSync(tmpFd, buffer, written, chunk - written);
      remaining -= chunk;
    }
    if (remaining > 0) return done("failed", "changed", "size_mismatch");   // 没读满：源文件在拷贝途中被截短
    fs.fsyncSync(tmpFd);
    fs.closeSync(tmpFd);
    tmpFd = null;
    fs.closeSync(srcFd);
    srcFd = null;
    if (prior) {   // 覆盖：沿用原文件的权限位
      try { fs.chmodSync(tmp, prior.mode & 0o777); } catch (e5) { }
    } else {
      let appeared = null;
      try { appeared = fs.lstatSync(dest); } catch (e6) { appeared = null; }
      if (appeared) return done("failed", "denied", "unsafe_destination");   // 面板关闭之后才冒出来的目标：没经用户确认，不覆盖
    }
    fs.renameSync(tmp, dest);
    renamed = true;
    return done("succeeded");
  } catch (e7) {
    return done("failed", "unavailable", "write_failed");
  } finally {
    if (tmpFd !== null) { try { fs.closeSync(tmpFd); } catch (e8) { } }
    if (srcFd !== null) { try { fs.closeSync(srcFd); } catch (e9) { } }
    if (!renamed) { try { fs.unlinkSync(tmp); } catch (e10) { } }
  }
}
/* ---------- 统计详情中心（specs/usage-detail-query.md）：usage-detail-<view> 的请求分发 ----------
 * 实现已迁至 domain-usage-detail.cjs（主进程业务域，由 main-supervisor.cjs 按代际装配、经 ready 清单热换，不必重启）。
 * 这里只留稳定路由：请求分发恒转发给 usage-detail 域的在用代；窗口销毁时的在途清理见 hook（同一域的 forgetWindow）。
 * 设计说明见域文件头部。 */
function handleUsageDetailRequest(req, wc) {   // 稳定路由：恒转发给 usage-detail 域当前在用代
  return domainInvoke("usage-detail", "handleUsageDetailRequest", [req, wc])
    .catch(() => deliverPluginRequest(wc, req.requestId, { ok: false, status: "error", reason: "internal" }));
}
/* 移动端推送开关：锁内只合并 enabled；关闭时撤销代际、回收中继查询，不干预宿主远控。 */
async function setMobileRelayEnabled(enabled, wc, requestId) {
  try {
    const { updateConfig } = require("./plugin-updater.cjs");
    await updateConfig(HERE, {}, pythonArgv(), undefined, { mobile_relay: { enabled } });   // 与其余 updateConfig 调用点同走统一解析器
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
    await updateConfig(HERE, { auto_compact_patch: enabled }, pythonArgv());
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
/* ---------- market settings (D07′)：行情配置的主进程桥 ----------
 * 实现已迁至 domain-market-settings.cjs（主进程业务域，由 main-supervisor.cjs 按代际装配、经 ready 清单热换，
 * 不必重启）。这里只留稳定路由：market-config-get/set/reset 恒转发给 market-settings 域的在用代，
 * 域不可用时路由拒绝、由请求分发处按原失败形状回执。目录监听随域的 activate 建立、随代际作用域释放。
 * 设计说明见域文件头部。 */
function handleMarketSettingsRequest(req, wc) {   // 稳定路由：恒转发给 market-settings 域当前在用代
  return domainInvoke("market-settings", "handleMarketSettingsRequest", [req, wc]);
}
/* ---------- 确定性历史行的富文本旁路查询（v75/v343/v458）：实现已迁至 domain-turn-text.cjs ----------
 * 主进程业务域，由 main-supervisor.cjs 按代际装配、经 ready 清单热换，不必重启。这里只留稳定路由：请求分发
 * 恒转发给 turn-text 域的在用代，换代不改本文件。设计说明见域文件头部。 */
function queryTurnText(sid, wc, plainUnits, forceKmb, unitEpoch, noCost, turnRef, lang) {   // 稳定路由：恒转发给 turn-text 域当前在用代
  return domainInvoke("turn-text", "queryTurnText", [sid, wc, plainUnits, forceKmb, unitEpoch, noCost, turnRef, lang]).catch((e) => LOG("turn text query unavailable:", e.message));
}

/* ---------- Git 状态旁路查询（v96）：工具行 Git chip 的数据源 ----------
 * 实现已迁至 domain-git.cjs（主进程业务域，由 main-supervisor.cjs 按代际装配、经 ready 清单热换，不必重启）。
 * 这里只留稳定路由：gitTick 与 __zusageTest 导出的解析函数恒转发给 git 域的在用代，换代不改本文件。
 * isLocalHostPage 是内核十余处共用的宿主页面判定，属于稳定适配层，留在原处。 */
function isLocalHostPage(wc) {   // 与 pollPluginRequests 同口径：只信宿主本地 file: 页面上的渲染端全局
  try {
    const url = wc.getURL();
    if (!url.startsWith("file:")) return false;
    const relative = path.relative(process.resourcesPath, fileURLToPath(url));
    return !relative.startsWith("..") && !path.isAbsolute(relative);
  } catch (e) { return false; }
}
function gitTick(fromRefresh, requestId, requestWc, requestPath) {   // 稳定路由：恒转发给 git 域当前在用代
  return domainInvoke("git", "gitTick", [fromRefresh, requestId, requestWc, requestPath]);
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
      /* 会话资源中心同批归并（specs/session-assets-invoke.md §4.3 第 3 步）：一批取走的请求里若有多条
       * assets-open，只有最后一条进入下方分发，其余就地回 superseded。typeof 守卫：切片测试只装载本函数体。 */
      if (typeof assetsMergeBatchRequests === "function") assetsMergeBatchRequests(wc, requests);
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
        } else if (req && req.action === "session-assets" && typeof req.enabled === "boolean") {
          setSessionAssetsEnabled(req.enabled, wc, req.requestId);
        } else if (req && req.action === "insights-entry" && typeof req.enabled === "boolean") {
          setInsightsEntryEnabled(req.enabled, wc, req.requestId);
        } else if (req && req.action === "heal-second-jump" && typeof req.enabled === "boolean") {
          setHealSecondJumpEnabled(req.enabled, wc, req.requestId);
        } else if (req && req.action === "auto-reset-card" && req.patch && typeof req.patch === "object") {
          setAutoResetCardPrefs(req.patch, wc, req.requestId);   // v613：⚙ 自动使用重置卡参数写入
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
        } else if (req && req.action === "prompt-suggest") {
          handlePromptSuggestRequest(req, wc);
        } else if (req && req.action === "suggest-context-consent" && typeof req.requestId === "string") {   // 自动建议用途授权（一次性）
          handleSuggestContextAction(req, wc);
        } else if (req && req.action === "prompt-suggest-cancel" && typeof req.requestId === "string") {
          handlePromptEnhanceCancel(req, wc);
        } else if (req && req.action === "suggest" && typeof req.enabled === "boolean") {
          setSuggestEnabled(req.enabled, wc, req.requestId);
        } else if (req && (req.action === "release-notes" || req.action === "release-notes-list")) {   // v202 ⚙ 更新日志：按需拉取当前 Release 渠道的发布说明
          handleReleaseNotesRequest(req, wc);
        } else if (req && typeof req.action === "string" && req.action.indexOf("account-hub-") === 0 && typeof req.requestId === "string") {   // 账号管家（⚙ 数据与统计分区 + 顶栏账号胶囊）：白名单动作在 handleAccountHubRequest 内逐个校验
          handleAccountHubRequest(req, wc).catch(() => deliverPluginRequest(wc, req.requestId, { ok: false, error: "account hub action failed" }));
        } else if (req && req.action === "quota-refresh") {   // ⚙/chip 手动刷新：绕过 TTL 与软冻结
          const started = quotaClient && quotaEnabled() && (typeof req.sourceId === "string" && req.sourceId.length <= 256
            ? quotaClient.refreshSource(req.sourceId, req.exact === true) : quotaClient.refresh());
          deliverPluginRequest(wc, req.requestId, started ? { ok: true, pending: true } : { ok: false, error: "quota query already running or unavailable" });
        } else if (req && req.action === "quota-poke") {   // v361 重置卡软强刷（窗口恢复可见）：30s 防抖，门控与退避语义在 pokeReset 内；v616 悬停 tooltip（reason:"hover"）走 pokeHover：60s 事件防抖并同刷额度源与重置卡族
          const poked = !quotaClient ? 0
            : (req.reason === "hover" && typeof quotaClient.pokeHover === "function") ? quotaClient.pokeHover()
            : quotaClient.pokeReset();   // 旧调度器无 pokeHover（热换竞窗/旧包）：降级为 reset 族 poke，无害
          deliverPluginRequest(wc, req.requestId, { ok: true, poked });
        } else if (req && req.action === "turn-text" && typeof req.sid === "string") {
          queryTurnText(req.sid, wc, req.cn === 0, req.forceKmb === true, req.unitEpoch, req.cost === 0,
            typeof req.turnRef === "string" ? req.turnRef : "", req.lang);   // v458：子代理窗格按页面轮号定位（其它 sid 忽略）；issue #607：第八参 = 渲染端 ⚙ 语言
        } else if (req && req.action === "git-refresh") {   // v96：Git chip 点击 / 快照后节流：立即重查全部已关注路径
          gitTick(true, req.requestId, wc, req.path).catch(() => { });
        } else if (req && req.action === "sysmon-sub") {   // v356：系统状态订阅（want+cfg+projectPath 合一）
          handleSysmonRequest(req, wc);
        } else if (req && req.action === "sysmon-refresh") {   // v356：Tooltip 手动刷新（仅订阅中生效）
          const refreshed = !!sysmonSync("refreshNow");
          deliverPluginRequest(wc, req.requestId, refreshed ? { ok: true, pending: true } : { ok: false, error: "sysmon not subscribed" });
        } else if (req && req.action === "stats-wake") {   // 规则 22/28：切回可见，立即补拉一帧（不等 activity_min_ms，仍受规则 16 冷却）
          deliverPluginRequest(wc, req.requestId, requestStatsWake() ? { ok: true } : { ok: false, error: "busy" });
        } else if (req && req.action === "need-full-snapshot") {   // 规则 27：渲染端 _ref 缓存缺失 → 清记录并立即补推全量
          sentRevByWc.delete(wc.id);
          const pushed = pushLastGoodFull(wc);
          deliverPluginRequest(wc, req.requestId, pushed ? { ok: true } : { ok: false, error: "no snapshot" });
        } else if (req && typeof req.action === "string" && req.action.indexOf("resmon-") === 0) {   // 资源中心（冷文件接线）：固定白名单动作在 handleResmonRequest 内逐个校验，未知动作 ok:false
          handleResmonRequest(req, wc).catch(() => deliverPluginRequest(wc, req.requestId, { ok: false, error: "resmon action failed" }));
        } else if (req && typeof req.action === "string" && req.action.indexOf("usage-detail-") === 0 && typeof req.requestId === "string") {   // 统计详情中心（Issue #574 P3 冷接线）：固定前缀，九视图子动作在 handleUsageDetailRequest 内逐个校验
          handleUsageDetailRequest(req, wc).catch(() => deliverPluginRequest(wc, req.requestId, { ok: false, status: "error", reason: "internal" }));
        } else if (req && typeof req.action === "string" && req.action.indexOf("market-") === 0 && typeof req.requestId === "string") {   // 行情设置（D07′ 冷接线）：market-config-get/set/reset 在 handleMarketSettingsRequest 内逐个校验
          handleMarketSettingsRequest(req, wc).catch(() => deliverPluginRequest(wc, req.requestId, { ok: false, error: "market settings action failed" }));
        } else if (req && req.action === "assets-open" && typeof req.requestId === "string") {   // 会话资源中心 P2（冷接线，specs/session-assets-invoke.md §4）：受理、落盘、有界等待应答并回执；5 秒等待不阻塞泵的后续请求
          handleAssetsOpenRequest(req, wc).catch(() => deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "internal" }));
        } else if (req && req.action === "open-ext-view") {   // 实现在 market-settings 域（v669 起与行情桥同段）；域不可用按行情动作失败形状回执
          domainInvoke("market-settings", "handleOpenExtViewRequest", [req, wc])
            .catch(() => deliverPluginRequest(wc, req.requestId, { ok: false, error: "market settings action failed" }));
        } else if (req && typeof req.action === "string" && (req.action.indexOf("pet-lib-") === 0 || req.action.indexOf("pet-config-") === 0) && typeof req.requestId === "string") {   // v554 宠物素材库：固定前缀，子动作、键集白名单与 fail-closed 语义在 pet-library.cjs 的 handle 内
          handlePetLibraryRequest(req, wc);
        } else if (req && (req.action === "project-icons-read" || req.action === "project-icon-set" || req.action === "project-icon-reset" || req.action === "project-icons-enable")) {   // issue #549 项目自定义图标：载荷校验与 fail-closed 语义在 handleProjectIconsRequest 内
          handleProjectIconsRequest(req, wc);
        } else if (req && req.action === "relaunch") {   // v172：⚙ 更新页「重启 ZCode」按钮（浮层已二次确认）
          /* 更新进行中拒绝重启：quit 会打断下载/安装。issue #548：busy 只表示本更新器实例有操作在途，
           * 恢复阶段里上一个实例留下的安装进程仍存活时 busy 已清零——installActive 是更新器读取时
           * 现探的跨实例信号，受理前与真正退出前（quitNow）各核验一次。
           * v577：busy 只在下载/安装阶段（phase=downloading/updating，两条路径都先置 phase 再动文件）
           * 拦重启；纯检查阶段放行——检查被重启打断无害（下轮 tick 重来），慢网下检查可卡数分钟，
           * 待重启场景恰在重启后头几分钟，与浮层 syncUpdate 的按钮禁用门同款语义。 */
          const restartBlocked = () => {
            const status = pluginUpdater ? pluginUpdater.status() : null;
            if (status && (status.installActive || (status.busy && (status.phase === "downloading" || status.phase === "updating")))) return true;
            return !!(typeof fastfetchManager !== "undefined" && fastfetchManager && typeof fastfetchManager.isBusy === "function" && fastfetchManager.isBusy());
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
        } else if (req && typeof req.action === "string" && typeof req.requestId === "string" && typeof domainActionRoute === "function" && domainActionRoute(req.action)) {   // 域动作（表驱动的前缀路由）：实现在各域的 handleRequest，域内加子动作不改内核；域不可用按登记形状回执。typeof 守卫：本分支是新引入的间接层，unknown-action 兜底（v180）不得因旧切片沙箱没有这个符号而整批掉底
          const entry = domainActionRoute(req.action);
          domainInvoke(entry[1], "handleRequest", [req, wc])
            .catch(() => deliverPluginRequest(wc, req.requestId, Object.assign({}, mainRuntime && mainRuntime.ready(entry[1]) ? entry[3] : entry[2])));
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
/* ---------- 主进程业务域（domain-<组>.cjs，main-supervisor.cjs 代际监督）----------
 * inject-main.cjs 是稳定引导层：业务实现按域拆成独立文件，这里只登记各域的文件、内核服务与依赖白名单，
 * 创建监督核并启动。监督核与域文件都是 LOADER_TRACKED 契约成员：监督核是冷文件（变更需完全重启），
 * 域文件经部署工具发布 ready 清单后热换。监督核缺席（残缺安装/旧夹具）时各域停用、宿主照常运行。
 * 域只拿得到这里登记过的内核服务与依赖；登记之外的依赖在域装配时抛错，候选被拒、旧代继续。 */
function compileDomainSource(text, name) {
  /* 在内核所在 realm 编译：域代码看到的 process 与全局和内核一致。CJS 形参，require 恒抛错；
   * 域模块堆栈行号 = 文件行号 + 2。 */
  return new Function("module", "exports", "__dirname", "__filename", "require", "__zusageBind", text + "\n//# sourceURL=" + name);
}
/* Theme data is isolated in the host userData directory and never initialized
 * on disk until an explicit apply. Missing files or userData fail closed.
 * 信任根（theme-trust.cjs，运行目录文件）在此装配：占位态／test:true／形状不对一律
 * 按通道未配置处理（configured:false），不抛错、不影响已安装主题离线运行（specs §4.3）。 */
function loadThemeTrust() {
  try {
    const t = require("./theme-trust.cjs");
    if (!isThemeTrustShaped(t) || t.placeholder === true || t.test === true) return { configured: false };
    return { configured: true, trust: t };
  } catch (e) { return { configured: false }; }
}
function isThemeTrustShaped(t) {
  if (!t || typeof t !== "object" || t.schema !== 1 || typeof t.channel !== "string" || !t.channel) return false;
  if (!Array.isArray(t.sources) || !t.sources.length) return false;
  for (const s of t.sources) {
    if (!s || typeof s !== "object" || typeof s.id !== "string" || !s.id) return false;
    if (typeof s.catalog !== "string" || s.catalog.indexOf("https://") !== 0) return false;
    if (typeof s.objects !== "string" || s.objects.indexOf("https://") !== 0) return false;
    if (!Array.isArray(s.redirectHosts)) return false;
  }
  return true;
}
const themeServices = (() => {
  try {
    const contract = require("./theme-contract.cjs").zuThemeContract();
    const themeJson = require("./theme-json.cjs");
    const data = app.getPath("userData");
    if (typeof data !== "string" || !path.isAbsolute(data)) return null;
    const root = path.join(data, "raxbox-theme");
    const store = require("./theme-store.cjs").createThemeStore({ root, contract, python: pythonArgv });
    return { contract, store, assetsRoot: path.join(root, "assets"), trust: loadThemeTrust(), parseThemeJson: themeJson.parseThemeJson };
  } catch (e) { return null; }
})();
function broadcastTheme(doc) {
  const payload = JSON.stringify(doc).replace(/[\u2028\u2029]/g, c => c === "\u2028" ? "\\u2028" : "\\u2029");
  for (const wc of webContents.getAllWebContents()) {
    try {
      if (!isMainWindowState(wc) || wc.isDestroyed() || !isLocalHostPage(wc)) continue;
      Promise.resolve(wc.executeJavaScript("window.__zusageThemeSnapshot && window.__zusageThemeSnapshot(" + payload + ")", true)).catch(() => {});
    } catch (e) { /* closed windows are ignored */ }
  }
}
const MAIN_DOMAINS = [
  { id: "theme", files: ["domain-theme.cjs"], services: ["LOG", "fs", "path", "zlib", "crypto", "https"], drainMs: 6000, drainTimeout: "defer",   // 按需交付域：下载/验签/锁/操作状态机全在域内（specs §8）；排水等在途操作走完（opTimeout 在排水期照常触发）
    deps: { themeStore: themeServices && themeServices.store, themeContract: themeServices && themeServices.contract,
      assetsRoot: themeServices && themeServices.assetsRoot, themeTrust: themeServices && themeServices.trust,
      parseThemeJson: themeServices && themeServices.parseThemeJson, transport: undefined,   // transport 是下载通道注入点（测试替身）；生产缺省用 https 服务自建
      deliverPluginRequest, broadcastTheme, themeExec, pushThemeEvent, onWebContentsGone, themeTakeRequests } },
  { id: "git", files: ["domain-git.cjs"], services: ["LOG", "fs", "path", "execFile"], drainMs: 800, drainTimeout: "fence",   // 只读域：排水超时不等在途 git 子进程
    deps: { isMainWindowState, isLocalHostPage, hasWindows, webContents } },
  { id: "turn-text", files: ["domain-turn-text.cjs"], services: ["LOG", "spawn"], drainMs: 1500, drainTimeout: "fence",   // 只读旁路查询：排水等在途查询回完（悬停富文本是短查询）；超时仍在途的随旧代回收，渲染端限流重试
    deps: { TOKEN_RATE, pythonArgv, isLocalHostPage } },
  { id: "release-notes", files: ["domain-release-notes.cjs"], services: ["LOG", "path"],   // 无定时器无子进程：换代即重建服务
    deps: { HERE, app, deliverPluginRequest, pluginRelease: () => require("./plugin-release.cjs") } },
  { id: "usage-detail", files: ["domain-usage-detail.cjs"], services: ["spawn"], drainMs: 3000,   // 一次性只读查询：排水等它跑完，超时则推迟换代
    deps: { ZUSAGE, REMOTE_IDENTITY_RE, pythonArgv, deliverPluginRequest } },
  { id: "project-icons", files: ["domain-project-icons.cjs"], services: ["LOG", "fs", "path"], drainMs: 4500,   // 条件写：排水等已受理的写走完（含 ≤4s 等锁），超时推迟换代
    deps: { HERE, webContents, isMainWindowState, isLocalHostPage, deliverPluginRequest } },
  { id: "market-settings", files: ["domain-market-settings.cjs"], services: ["LOG", "fs", "path"], drainMs: 3000,   // 配置写：排水等已受理的写走完（含 ≤2s 等锁），超时推迟换代；监听面随代际重建
    deps: { randomBytes, HERE, webContents, isMainWindowState, isLocalHostPage, deliverPluginRequest, pushPluginState } },
  { id: "stats-pump", files: ["domain-stats-pump.cjs"], services: ["LOG", "fs", "path", "spawn"], drainMs: 5000, drainTimeout: "defer",   // 常驻查询泵：排水等在途查询与 wants 收集结算；超时推迟换代、不打断查询（常驻进程随旧代回收，新代惰性重启）
    deps: { CONFIG, ZUSAGE, HERE, app, webContents, readCfgCached, pythonArgv, reprobePython, pushOnce, isMainWindowState, isLocalHostPage, hasWindows, dbFile, dbDir,
      REV_FIELDS, WANTS_REUSE_MS, REMOTE_IDENTITY_RE, activeSid, windowWorkspaces, windowTasks, scopeBindings, remoteEvidence, wantsCache, wantsGen, invalidateWants, pruneDeadWindows, remotePollMs,
      wantsGenAll: () => wantsGenAll, isShuttingDown: () => shuttingDown, quotaDataEnabled, quotaPushBase, syncQuotaProviders,
      quotaClientNow: () => quotaClient, mobileRelayNow: () => mobileRelay, petLibraryNow: () => petLibrary,
      visibility: {
        windowActivity: () => (typeof windowActivity === "function" ? windowActivity() : "focused"),
        windowHidden,
      },
      enginePatchStatus: () => (typeof enginePatcher !== "undefined" && enginePatcher ? enginePatcher.status() : null) } },
  { id: "resmon", files: ["domain-resmon.cjs"], services: ["LOG", "fs", "path", "execFile", "app", "BrowserWindow", "originalFs"], drainMs: 3000, drainTimeout: "defer",   // 资源中心诊断：排水等已受理的请求回完（探针一次可达数十秒，超时推迟换代、不杀探针）
    deps: { HERE, deliverPluginRequest, isMainWindowState, isLocalHostPage, resmonScrubPaths, sysmonClientNow: () => sysmonSync("clientNow") || null } },
  { id: "enhance", files: ["domain-enhance.cjs"], services: ["LOG", "fs", "path", "execFile", "createHash", "dialog", "BrowserWindow"], drainMs: 5000, drainTimeout: "defer",   // 增强提示词与模型拉取分发：排水等在途请求（网络改写、模型探测 / 拉取、供应商保存事务）自然结算；超时推迟换代，不在写盘中途回收子进程
    deps: { HERE, deliverPluginRequest, readCfgCached, pythonArgv, broadcastPluginState, enhanceEnabled, suggestEnabled,
      modelPullerNow: () => modelPuller, modelPullerModuleNow: () => modelPullerModule,
      pluginUpdaterModule: () => require("./plugin-updater.cjs"), invalidateCfgCache: () => { cfgCache = null; } } },
  { id: "quota-detail", files: ["domain-quota-detail.cjs"], services: ["LOG", "fs", "path", "spawn"], drainMs: 3000, drainTimeout: "defer",   // 额度消耗明细：排水等已受理的本机查询、扩展握手与配置写走完；超时推迟换代，不杀在途查询
    deps: { HERE, ZUSAGE, pythonArgv, deliverPluginRequest, broadcastPluginState, quotaDetailPrefs, quotaClientNow: () => quotaClient,
      pluginUpdaterModule: () => require("./plugin-updater.cjs"), invalidateCfgCache: () => { cfgCache = null; } } },
  { id: "settings", files: ["domain-settings.cjs"], services: ["LOG"], drainMs: 3000, drainTimeout: "defer",   // ⚙ 纯配置开关：排水等已受理的写走完；超时推迟换代，不在写盘中途切换
    deps: { HERE, readCfgCached, pythonArgv, broadcastPluginState, deliverPluginRequest, quotaClientNow: () => quotaClient,
      pluginUpdaterModule: () => require("./plugin-updater.cjs"), invalidateCfgCache: () => { cfgCache = null; } } },
  { id: "supporters", files: ["domain-supporters.cjs"], services: ["LOG", "fs", "path"], drainMs: 6000, drainTimeout: "defer",   // 只读公开名单：排水等在途 GET+缓存写走完（网络 ≤5s）；超时推迟换代，不在写盘中途切换
    deps: { HERE, deliverPluginRequest, httpsLib: (() => { try { return require("https"); } catch (e) { return { request: () => { throw new Error("https unavailable"); } }; } })(),   // 生产恒是真 https 模块；切片沙箱没有它时给「即用即抛」替身，装配照常（与 netOnline 同款兜底）
      netOnline: () => { try { return require("electron").net.isOnline(); } catch (e) { return true; } } } },
  { id: "sysmon", files: ["domain-sysmon.cjs"], services: ["LOG", "path"], drainMs: 1500, drainTimeout: "defer",   // 系统状态采样：处理器全是同步簿记，排水无在途可等；采样器实例随代重建，订阅/配置/协商/项目卷随代交接
    deps: { deliverPluginRequest, isMainWindowState, isLocalHostPage, webContents, hostDbFile: () => dbFile(),
      fastfetchManagerNow: () => fastfetchManager, hiddenNow: () => mainPausedNow,
      sysmonClientModule: () => require("./sysmon-client.cjs"), forgetModuleHash: (name) => { delete loadedHashes[name]; } } },
  { id: "performance", files: ["domain-performance.cjs"], services: ["spawn"], drainMs: 3000,   // HUD 性能快照（perf- 前缀动作，接口冻结 §2）：一次性只读查询，排水等它跑完，超时则推迟换代
    deps: { ZUSAGE, REMOTE_IDENTITY_RE, pythonArgv, deliverPluginRequest } },
];
function domainInvoke(groupId, method, args) {   // 稳定路由：监督核缺席按不可用处理（返回拒绝的 Promise，不抛同步错）
  return mainRuntime ? mainRuntime.invoke(groupId, method, args)
    : Promise.reject(new Error("主进程监督核未加载：" + groupId + "." + method));
}
function domainSync(groupId, method, args) {
  if (!mainRuntime) throw new Error("主进程监督核未加载：" + groupId + "." + method);
  return mainRuntime.callSync(groupId, method, args);
}
function domainInvokeNow(groupId, method, args) {   // 清理类路由（窗口销毁）：不等在途的换代事务，立即交给在用代
  return mainRuntime ? mainRuntime.invokeNow(groupId, method, args)
    : Promise.reject(new Error("主进程监督核未加载：" + groupId + "." + method));
}
function pumpSync(method, ...args) {   // 常驻查询泵（stats-pump 域）的同步路由：域停用（装配失败、监督核缺席、宿主退出中）回 undefined，域内抛错照常上抛（与抽取前同一条调用栈）
  return mainRuntime && mainRuntime.ready("stats-pump") ? mainRuntime.callSync("stats-pump", method, args) : undefined;
}
function syncDomainHashes(ev) {   // 重启契约只认各域在用代真正持有的字节：没有在用代就不持有摘要（不许销账）
  const hotAt = Date.now();
  const prevHot = Object.assign({}, loadedHashes._hotLoadedAt);
  for (const group of MAIN_DOMAINS) {
    const state = ev && ev.groups ? ev.groups[group.id] : null;
    for (const name of group.files) {
      const held = state && Array.isArray(state.files) ? state.files.find((f) => f.name === name) : null;
      if (held) { loadedHashes[name] = held.sha256; prevHot[name] = hotAt; }
      else { delete loadedHashes[name]; delete prevHot[name]; }
    }
  }
  loadedHashes._hotLoadedAt = prevHot;
}
try {
  mainRuntime = require("./main-supervisor.cjs").createMainRuntime({
    here: HERE, fs, log: LOG, compile: compileDomainSource,
    services: { LOG, fs, path, execFile, spawn, app, BrowserWindow, originalFs, createHash, dialog, zlib: themeKernelLibs.zlib, crypto: themeKernelLibs.crypto, https: themeKernelLibs.https, vm: themeKernelLibs.vm },
    timers: { setTimeout, clearTimeout, setInterval, clearInterval },
    identity: () => ({ pid: process.pid, startedAt: loadedHashes._loadedAt }),
    /* 忙态：安装/更新、Fastfetch 事务、已武装的账号切换、退出流程——任一在途就不换代（会写运行目录或有
     * 不可逆副作用）。旧式主模块热换（hotMainBusy）不算：它与域换代互不相干，而且同一节拍里排在域核对
     * 之后才置位，算进去会让每个事务都在排水后被误判成忙。 */
    isBusy: () => shuttingDown
      || !!(pluginUpdater && pluginUpdater.status && pluginUpdater.status().busy)
      || !!(typeof fastfetchManager !== "undefined" && fastfetchManager && typeof fastfetchManager.isBusy === "function" && fastfetchManager.isBusy())
      || !!(ahPendingSwitch && ahPendingSwitch.armed),
    hotReloadAllowed: () => readCfgCached().hot_reload !== false,
    groups: MAIN_DOMAINS,
    onCommitted: (groupId, generation) => {   // 销账不早于提交：换代成功后才更新摘要并确认重启标记
      syncDomainHashes(mainRuntime.evidence());
      return acknowledgeRestart(() => {
        if (pluginUpdater && typeof pluginUpdater.noteRuntimeAcked === "function") {
          try { pluginUpdater.noteRuntimeAcked(); } catch (e) { }
        }
        broadcastPluginState();
      });
    },
  });
  syncDomainHashes(mainRuntime.boot());
} catch (e) {   // 装配失败不留指纹：监督核是冷文件，重启标记照常保留
  mainRuntime = null;
  delete loadedHashes["main-supervisor.cjs"];
  LOG("main runtime unavailable (domains disabled):", e.message);
}

/* 启动先拉一次：泵在 stats-pump 域里，监督核启动（上方的 boot）之后才有在用代，所以排在这里。
 * 自带 try：泵自己抛错只打日志，既不该被当成「装配失败」而停掉全部域，也不该炸掉整个引导层。 */
try { maybeSpawn(); } catch (e) { LOG("stats pump start failed:", e && e.message); }

function injectOverlay(wc, reload = false, track = true) {
  if (!overlaySrc || !isMainWindowState(wc) || wc.isDestroyed() || !isLocalHostPage(wc)) {
    /* issue #1010：主窗在、overlay 源在，却因「不是宿主本地页」整段跳过时也留一行日志——这是
     * 「doctor 全绿但渲染层从未挂载」的另一类静默路径。每个文档至多一行（did-navigate 重置）；
     * 挂钩早于首次 loadURL 的瞬时空 URL 是每个新窗口的必经正常态，静默不记，外页才值得一行。 */
    let url = "";
    if (overlaySrc && isMainWindowState(wc) && !wc.isDestroyed() && !isLocalHostPage(wc)) {
      try { url = String(wc.getURL() || ""); } catch (e) { }
      if (url && !overlaySkipLoggedByWc.has(wc.id)) {
        overlaySkipLoggedByWc.add(wc.id);
        LOG("overlay inject skipped on wc#" + wc.id + ": not a host page (" + url.split("#")[0].split("?")[0] + ")");
      }
    }
    return;   // 外部页面不注入（数据面门控，同 pollPluginRequests）
  }
  /* 规则 27：首注入 / 重注入 = 渲染端全局缓存换代，rev 记录作废，下一帧必为全量（下方暖推即全量）。
   * 规则 28：页面可能是重载后的新文档，wants 缓存作废；窗口句柄此刻必已就绪，补挂可见性事件。 */
  sentRevByWc.delete(wc.id);
  invalidateWindowPush(wc.id);
  invalidateWants(wc.id);
  hookHostWindowActivity(wc);
  const cleanup = '(function(){if(window.__zusageDispose)window.__zusageDispose();else{document.querySelectorAll(".zusage-root,.zusage-tip-root,.zusage-exc").forEach(function(e){e.remove()});if(window.__zusageRateCleanup)window.__zusageRateCleanup()}window.__zusageOverlay=false;})();\n';
  /* turn-stats.js 先于 overlay.js 注入（IIFE 幂等，重复执行只是重挂 ZUsageTurnStats）：
   * overlay 启动即读取该全局做实时/确定性统计；overlay 缺它时自动降级为 DB 轮询路径。 */
  /* v0.4.6：注入代码尾部拼一行 //# sourceURL=zusage-overlay.js——LoAF 长帧明细的脚本来源里能直接认出
   * 本插件（否则显示的是宿主页面 URL 的 basename，分不清 zusage、宿主注入片段还是本插件自己）。 */
  const afterInject = () => {
    /* 无条件推送：updater 不可用时也要让面板拿到 rateLine 真值（缺省开） */
    pushPluginState(wc, pluginUpdater ? pluginUpdater.status() : {});
    ahPushFrame(wc);   // 账号管家启用时补推首帧（未启用零开销）
    /* 注入即补推最近一次成功快照（v13）：maybeSpawn 的去重在 wants/db mtime 均未变化时
     * 直接短路，新窗口/整页重载后若无新写入就没有下一次推送，条只能停在零值。overlay
     * 装好立刻喂上一帧，数据随后由正常查询链刷新；quota 合并与 onUpdate 补推同款。无统计快照时只要额度开着也推
     * （空壳 + quota），否则统计持续失败期间新注入的页面永远等不到额度。 */
    const warmBase = pumpSync("lastGoodPayload");   // 最近成功快照在常驻查询泵域里；泵域停用时没有快照，只要额度开着仍推空壳 + quota
    if (warmBase || (quotaClient && quotaEnabled())) {
      let warm = warmBase;
      if (quotaClient && quotaEnabled()) {
        try { warm = Object.assign({}, quotaPushBase(), { quota: quotaClient.view() }); }
        catch (e) { warm = quotaPushBase(); }
      }
      pushOnce(wc, warm);
    }
    /* 规则 26：首份 diag 还没落盘（首帧早于注入）时，渲染端既已就绪就立即补探一次 */
    collectDiagIfPending();
    /* 规则 28：注入入口那次作废只管得住它之前发起的求值（代际对不上会丢弃）。注入在途期间发起的求值排在注入
     * 脚本之后执行，读到的是浮层首个有效 refreshWants 之前的空回退串（输入框未就绪），而它算「成功读」会缓存 5s——
     * 新窗口 / 整页重载后，分栏里的非聚焦会话与远端绑定要等下一个触发点才被看到（聚焦会话恒由 activeSid 带上，
     * 不受影响）。注入脚本完成后再作废一次（换代，丢弃那批在途求值）并安排补拍。 */
    invalidateWants(wc.id);
    scheduleRetry(300);
  };
  /* issue #926 T3：本文档已注入或在途 → 只补推（上面的 afterInject），不再传一遍 6.4MB 脚本。
   * 补推照旧经 Promise 跑：里面出错与原路径一样被吞掉，不会冒到窗口事件处理器；这条分支不动记账。
   * track=false 只给挂钩时的首注入用：那一刻文档可能还没开始装载（dom-ready 才是本文档的第一次注入），
   * 它不记账，同文档随后的 dom-ready 照旧注入——既有的「dom-ready 注入」断言与行为都不变。 */
  if (track && !reload && overlaySentByWc.get(wc.id)) { Promise.resolve().then(afterInject).catch(() => { }); return; }
  if (track) overlaySentByWc.set(wc.id, true);   // 同步记账：不能等 executeJavaScript 完成
  /* 核心串只含 turn-stats + overlay：主题代码不再由冷层交付——按需下载的主题包在隔离世界
   * 由 theme 域经 themeExec 交付（specs §8）；native 用户全程零读取零执行。 */
  wc.executeJavaScript((reload ? cleanup : "") + turnStatsSrc + "\n" + overlaySrc + "\n//# sourceURL=zusage-overlay.js\n", true)
    .then(() => {
      const pendingRetry = overlayRetryTimerByWc.get(wc.id);   // 成功即撤销在途重试：装载事件在退避窗内先成功时，别把刚挂好的健康实例又摘了重挂
      if (pendingRetry !== undefined) { clearTimeout(pendingRetry); overlayRetryTimerByWc.delete(wc.id); }
      overlayRetryCountByWc.delete(wc.id);
      /* 补推链的错不算注入失败：脚本已在渲染层执行过，误入下方 catch 会白付最多 4 次带 cleanup 的重挂 */
      try { afterInject(); } catch (e) { LOG("overlay post-inject push failed:", e && e.message); }
    })
    /* issue #1010：注入失败原先只清记账（等下一次导航），静默且无时限——失败来得比 did-finish-load
     * 还晚时本文档已没有装载事件，冷启动注入失败就永远无条，doctor 也查不到。现在落一行日志（带错误
     * 摘要），并按 OVERLAY_RETRY_DELAYS 有界退避重试；重试带 cleanup 前缀走热更同款路径：上一回失败
     * 若半途执行过（脚本异常发生在串中段），先摘旧实例再重挂，干净重试；什么都没执行到时 cleanup
     * 本来就是无害空操作。 */
    .catch((e) => {
      overlaySentByWc.delete(wc.id);   // 之后的装载事件仍按未注入处理
      const n = (overlayRetryCountByWc.get(wc.id) || 0) + 1;
      overlayRetryCountByWc.set(wc.id, n);
      const detail = e && e.message ? String(e.message) : String(e);
      if (n > OVERLAY_RETRY_DELAYS.length) { LOG("overlay inject failed on wc#" + wc.id + " x" + n + ": " + detail + "; retry budget exhausted, waiting for the next page load"); return; }
      const delay = OVERLAY_RETRY_DELAYS[n - 1];
      LOG("overlay inject failed on wc#" + wc.id + " x" + n + ": " + detail + "; retrying in " + delay + "ms");
      if (overlayRetryTimerByWc.has(wc.id)) return;   // 已有待触发的重试：只递增计数，不叠加定时器
      overlayRetryTimerByWc.set(wc.id, setTimeout(() => {
        overlayRetryTimerByWc.delete(wc.id);
        if (!wc.isDestroyed() && !shuttingDown) injectOverlay(wc, true);   // 守卫自会挡外页；退出中不再重建（与 maybeSpawn 同约定）；带 cleanup 的干净重试
      }, delay));
    });
}

const hook = (wc) => {
  if (!isMainWindowState(wc)) return;
  startResident();   // 首个主窗出现即预热常驻 python：与其后 ≤1s 的 wants-eval/页面装载重叠，
                     // 省重启后首查的串行解释器启动；pyRes 已在/无窗/不稳定时内部自拒，
                     // 预热后无查询则随 30s 空闲自停回收（空闲零进程契约不变）。
  wc.on("destroyed", () => {
    /* 规则 27/28：随窗口销毁释放本窗的 rev 记录、wants 缓存与窗口事件挂载标记 */
    sentRevByWc.delete(wc.id);
    overlaySentByWc.delete(wc.id);   // issue #926 T3：本窗的注入记账随窗释放
    const pendingRetry = overlayRetryTimerByWc.get(wc.id);   // issue #1010：随窗撤销待触发重试与计数
    if (pendingRetry !== undefined) { clearTimeout(pendingRetry); overlayRetryTimerByWc.delete(wc.id); }
    overlayRetryCountByWc.delete(wc.id);
    overlaySkipLoggedByWc.delete(wc.id);
    themeWindowGone(wc);   // 主题按需交付：本窗的操作令牌、订阅与载入记账随窗释放（域在 activate 时登记回调）
    invalidateWindowPush(wc.id);
    invalidateWants(wc.id);
    activityHooked.delete(wc.id);
    activeSid.delete(wc.id);
    windowWorkspaces.delete(wc.id);
    windowTasks.delete(wc.id);
    scopeBindings.delete(wc.id);
    remoteEvidence.delete(wc.id);
    windowQuotaSelections.delete(wc.id);
    if (typeof petLibrary !== "undefined" && petLibrary) { try { petLibrary.cancelByWc(wc.id); } catch (e) { } }   // v554：本窗在途的宠物安装任务与计划令牌随窗终止
    if (typeof domainInvokeNow === "function") domainInvokeNow("quota-detail", "forgetWindow", [wc.id]).catch(() => { });   // 套餐额度明细：本窗在途的只读查询随窗终止，实现在 quota-detail 域；清理不等换代事务
    if (typeof domainInvokeNow === "function") domainInvokeNow("usage-detail", "forgetWindow", [wc.id]).catch(() => { });   // 统计详情（Issue #574）：本窗在途的只读查询随窗终止，实现在 usage-detail 域；清理不等换代事务
    if (typeof domainInvokeNow === "function") domainInvokeNow("sysmon", "forgetWindow", [wc.id]).catch(() => { });   // v356：窗口销毁摘订阅
    if (typeof domainInvokeNow === "function") domainInvokeNow("performance", "forgetWindow", [wc.id]).catch(() => { });   // RaxBox Performance：本窗在途 perf 查询随窗终止（A08 F1：P1 起漏接，drain 语义同 usage-detail）；清理不等换代事务
    invalidateMobileTarget(wc.id);
    syncQuotaProviders();
    if (!hasWindows()) pumpSync("onWindowsGone");   // 末窗关闭：撤补拉定时器、清去重键、停常驻进程（实现在常驻查询泵域）
  });
  wc.on("did-start-navigation", (event, url, inPlace, isMainFrame) => {
    if (isMainFrame === false || inPlace) return;
    if (typeof petLibrary !== "undefined" && petLibrary) { try { petLibrary.cancelByWc(wc.id); } catch (e) { } }   // v554：主文档换新 = 渲染端全局状态清空，本窗在途的宠物任务/计划令牌一并作废
    if (mobileTarget && mobileTarget.wc === wc) { mobileDiscovery++; revokeMobileTarget(); }
    /* 规则 27/28：主文档即将换新（渲染端全局缓存随之清空）——rev 记录与 wants 缓存先行作废 */
    sentRevByWc.delete(wc.id);
    invalidateWindowPush(wc.id);
    invalidateWants(wc.id);
    windowQuotaSelections.set(wc.id, { panes: {} });
    syncQuotaProviders();
  });
  /* 规则 27/28：主文档导航完成（整页重载 / 跳转；SPA 的 pushState 属 did-navigate-in-page，不触发）。
   * did-start-navigation 后导航被取消时这里多删一次记录，代价只是下一帧全量，安全方向。 */
  wc.on("did-navigate", () => { sentRevByWc.delete(wc.id); invalidateWindowPush(wc.id); invalidateWants(wc.id); overlaySentByWc.delete(wc.id); overlayRetryCountByWc.delete(wc.id); overlaySkipLoggedByWc.delete(wc.id); themeWindowGone(wc); });   // 新文档：重置注入记账与 issue #1010 的重试预算/跳过日志限流；主题按需交付的试用实例与载入记账随之失效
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
  injectOverlay(wc, false, false);   // issue #926 T3：挂钩首注入不记账（见 injectOverlay 的 track 说明）
};
app.on("web-contents-created", (e, wc) => hook(wc));
for (const wc of webContents.getAllWebContents()) hook(wc);
/* 规则 28：app 级窗口焦点变化也补一拍（窗口自身的 focus 事件之外的双保险） */
app.on("browser-window-focus", onHostWindowActivity);

/* 测试接缝：vm 沙箱加载后取内部引用复现真实控制流；生产加载方（asar 动态 import）不用它。 */
if (typeof module === "object" && module && module.exports) {
  module.exports.__zusageTest = {
    themeExec, pushThemeEvent, themeTakeRequests, themeWindowGone,   // 主题按需交付：冷层执行原语（隔离世界交付链的测试入口）
    themeWorldId: THEME_WORLD_ID,
    handlePayload, maybeSpawn, isRemoteSid,   // 常驻查询泵：内核留的是同名转发函数
    remoteSids: () => pumpSync("remoteSids"), pendingSids: () => pumpSync("pendingSids"),   // 活的 Map（在 stats-pump 域里）
    targetByIdentity: () => pumpSync("targetByIdentity"),
    statsState: () => pumpSync("state"), statsSet: (patch) => pumpSync("testSet", patch),   // 泵内状态的读 / 改写（测试接缝）
    gitTick,
    parseGitPorcelain: (...a) => domainSync("git", "parseGitPorcelain", a),
    parseNumstat: (...a) => domainSync("git", "parseNumstat", a),
    mergeNumstat: (...a) => domainSync("git", "mergeNumstat", a),
    queryGitStatus: (...a) => domainSync("git", "queryGitStatus", a),
    discoverChildRepos: (...a) => domainSync("git", "discoverChildRepos", a),
    detectGitOp: (...a) => domainSync("git", "detectGitOp", a),
    mainRuntimeEvidence: () => (mainRuntime ? mainRuntime.evidence() : null),   // 主进程代际监督：证据（在用代/摘要/状态/资源）
    mainRuntimeTick: () => { if (mainRuntime) mainRuntime.tick(); },            // 主进程代际监督：手动推进一拍（热换集成测试用）
    ipcState: () => ({ activeSid, windowWorkspaces, windowTasks, scopeBindings, remoteEvidence }),
    hotReloadMainModules,   // v258：热替换循环测试入口
    initPetLibrary, petLibraryState: () => (petLibrary ? petLibrary.status() : null),   // v554：宠物素材库装配与状态测试入口
    disposeQuotaSubsystem,   // v258：退出清理测试入口（watcher 关闭断言）
    quotaWatcherCount: () => quotaWatchers.length,
    hotModuleState: () => ({ mtimes: { ...hotModuleMtimes }, busy: hotMainBusy, hashes: { ...loadedHashes } }),
    fastfetchState: () => ({ manager: typeof fastfetchManager !== "undefined" ? fastfetchManager : null, sysmon: sysmonSync("clientNow") || null }),
    ensureSysmonClient: () => sysmonSync("ensureClient"), initFastfetchManager, disposePluginOnQuit,   // 采样器实例归 sysmon 域：取现有实例，没有就建（域不在用回 undefined）
    /* F-01（specs/perf-lag-reduction.md 规则 26–28）主进程侧测试入口 */
    pollPluginRequests, pushOnce, requestStatsWake, pushLastGoodFull, hotTickBody, onDbEvent, fireDbEvent,
    handleResmonRequest,   // resmon 域的稳定路由（信任门与 Fastfetch 同步分发的测试入口）
    windowActivity, syncMainCadence, pluginPollDue,
    perfState: () => { const ps = pumpSync("state") || {}; return { sentRevByWc, wantsCache, overlaySentByWc, sent: (id) => ({ ...(sentRevByWc.get(id) || {}) }), mainPausedNow,
      overlayRetryTimerByWc, overlayRetryCountByWc, overlaySkipLoggedByWc,   // issue #1010：注入重试记账的测试读口
      wakePending: !!ps.wakePending, pushCount: ps.pushCount | 0, diagBootPending: ps.diagBootPending !== false }; },   // 后三项是常驻查询泵域的状态
  };
}

LOG("injected v15 (dom-ready inject + snapshot warm-push after injection, auto remote targets + per-sid multi-server routing, per-pane wants array, resident query mode with idle shutdown + first-window warm-up, renderer bridge probe, answer_rate_line config write, plugin request polling, quota entitlement client, git status chip, diag config switch + default 5s hot tick, plugin request/response protocol with per-request result delivery and quota source feedback, git refresh busy lifecycle)");

function disposePluginOnQuit() {
  if (shuttingDown) return;
  if (ahRefreshTimer !== null) clearTimeout(ahRefreshTimer);
  ahRefreshTimer = null;
  ahStopWork();
  ahRefreshGeneration++;   // 迟到的 key-warm / tick 闭包按代际作废
  if (ahPendingSwitch && !ahPendingSwitch.armed) ahCancelSwitch(ahPendingSwitch);   // 还没走到退出确认的待切换随普通退出作废
  shuttingDown = true;
  mobileDiscovery++;
  mobileTarget = null;
  if (mobileRelay) { try { mobileRelay.dispose(); } catch (e) { } mobileRelay = null; }
  if (typeof fastfetchManager !== "undefined" && fastfetchManager && typeof fastfetchManager.dispose === "function") {   // 先停组件管理器（含在途事务），再停采样器
    try { fastfetchManager.dispose(); } catch (e) { }
    fastfetchManager = null;
  }
  if (typeof sysmonSync === "function") sysmonSync("disposeClient");   // 采样器实例归 sysmon 域：先于业务域整体停机显式停表（次序照旧：组件管理器 → 采样器）；typeof 守卫同 domainInvokeNow——本函数会被 account-hub 等切片夹具单独搬走
  clearTimeout(pendingZipDebounce);
  disposeQuotaSubsystem();   // v258：连同凭据目录 watcher 一并释放（此前 watcher 从不关闭）
  if (typeof petLibrary !== "undefined" && petLibrary) { try { petLibrary.disposeAll(); } catch (e) { } petLibrary = null; }   // v554：在途下载中止、锁与临时目录按模块自身规则收尾
  if (pendingZipWatcher) { try { pendingZipWatcher.close(); } catch (e) { } pendingZipWatcher = null; }
  if (pendingZipTimer) { clearInterval(pendingZipTimer); pendingZipTimer = null; }
  if (typeof mainRuntime !== "undefined" && mainRuntime) mainRuntime.shutdown();   // 主进程业务域（git 等）：定时器、watcher、子进程随代际作用域一并释放
}
app.on("before-quit", () => {
  // 账号切换的第一拍可能被宿主取消。它的清理随最终退出执行。
  if (!ahPendingSwitch?.armed) disposePluginOnQuit();
});
app.on("quit", (_event, exitCode) => {
  // 先停常驻进程、监听与定时器再落盘：写盘期间没有别的链路在动账号与宿主文件
  disposePluginOnQuit();
  ahApplyPendingSwitch(exitCode);
});
