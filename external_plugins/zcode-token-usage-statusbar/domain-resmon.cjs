"use strict";
/* 主进程业务域 resmon：资源中心诊断——持久诊断日志、报告落盘、外部 lagfix 只读检测、Windows 消息泵探针，以及
 * handleResmonRequest 的 resmon-* 分支（原 inject-main.cjs「资源中心诊断日志」段 + Fastfetch 段尾的分发函数）。
 * 由 main-supervisor.cjs 按代际装配、经 ready 清单热换（specs/main-process-domains.md）。
 * 留在引导层的：路径脱敏 resmonScrubPaths（资源中心日志 / 报告与 Fastfetch 日志共用同一份实现，本域经依赖取用——
 * 脱敏规则不许出两份）；请求入口 handleResmonRequest 的信任门与 resmon-fastfetch-* 的同步分发（Fastfetch 处理器在内核）。
 * 域内状态：日志配置（进程内，不落盘）、归档身份缓存、探针频控表、在途探针表。换代：排水等已受理的请求回完
 * （探针一次可达数十秒，超时推迟换代、不杀探针）；日志配置与缓存在上下两代 stateVersion 相同时转交，在途探针表在切换时必为空。
 * 探针子进程经作用域跟踪（execFile 是代际跟踪版服务）：取消时域自己 kill 并出册，作用域只对没出册的兜底。
 * 下方实现逐字节取自内核，差异只有：original-fs 由内核以服务 originalFs 提供（域内不能 require）、resmon-caps 经取值函数读
 * 采样器实例、Fastfetch 分支不在域内、取消探针后出册、文末补模块导出。 */
const {
  LOG, fs, path, execFile, app, BrowserWindow, originalFs, scope,
  deps: { HERE, deliverPluginRequest, isMainWindowState, isLocalHostPage, resmonScrubPaths, sysmonClientNow },
} = __zusageBind(module);

/* ---------- 资源中心诊断日志 / 报告 / 外部 lagfix 只读检测（冷文件接线；resource-performance-center.md（git 历史） §11、
 * phase0/10-compat-security-ledger.md §4 日志安全六条纪律与 §7 授权边界）。
 * 只经 pollPluginRequests 可信入口（isMainWindowState + 宿主本地 file: 页 + resourcesPath 内）进入，
 * 入参逐字段校验，非法即 ok:false 且不落任何副作用；目录与文件名全部固定，绝不接受页面提供的路径。
 * 持久诊断日志默认关；开启后只写 HERE/resmon-log/ 白名单文件名，预算/保留清理绝不碰宿主 DB、
 * 项目文件或其它插件文件。实现在本域文件：整组部署后在原进程里热换生效。 */
const RESMON_LOG_BUDGETS = [20, 50, 100, 200];
const RESMON_LOG_ROTATE_BYTES = 5 * 1024 * 1024;   // 每文件 5MB 轮转
const RESMON_LOG_MAX_LINES = 50, RESMON_LOG_MAX_LINE_CHARS = 512;
const RESMON_LOG_MIN_AGE_MS = 10 * 60 * 1000;      // mtime 距今 < 10 分钟不删
const RESMON_LOG_SWEEP_MS = 60 * 1000;             // 每 60s 至多一次预算/保留清理
const RESMON_LINE_DIRTY = /[\x00-\x1f\x7f]|http:\/\/|https:\/\/|token|Bearer |api_key|secret/i;   // 整行丢弃兜底：控制字符/URL/凭据痕迹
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
/* v0.4.6：归档序号只增不复用——预算清理删掉最旧的 .1 之后，新的归档不会再占用 .1。
 * 首次进入某天（或进程重启）时扫一次目录取已有最大序号；之后走内存游标。只读白名单文件名。 */
function resmonLogMaxSeq(dir, day) {
  let max = 0;
  try {
    const prefix = "resmon-" + day + ".jsonl";
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      if (!e || !e.isFile || !e.isFile()) continue;
      const name = e.name;
      if (name === prefix || name.indexOf(prefix + ".") !== 0) continue;
      const n = Number(name.slice(prefix.length + 1));
      if (Number.isInteger(n) && n > max) max = n;
    }
  } catch (e) { }
  return max;
}
/* 脱敏兜底（ledger §5）：日志行绝不出现 URL/用户路径/凭据痕迹——渲染端已脱敏，这里兜底：
 * 控制字符/URL/凭据痕迹整行丢弃，绝对路径（类 Unix/盘符/UNC/~/）替换为占位符 */
function resmonLogTarget(dir, day, pendingBytes) {
  const s = resmonLogState;
  let seq = s.day === day ? s.seq : resmonLogMaxSeq(dir, day);
  let keepPath = null;   // 候选里最新的一代常规文件（超限）：序号耗尽时不再轮转，继续写它（v0.4.6 上游同语义）
  let keepSeq = 0;
  for (let i = 0; i < 100; i++) {
    const name = "resmon-" + day + ".jsonl" + (seq > 0 ? "." + seq : "");
    const fp = path.join(dir, name);
    const st = resmonLstat(fp);
    if (st && !(st.isFile() && !st.isSymbolicLink() && typeof st.size === "number")) { seq++; continue; }   // 目标位被符号链接/目录占据：跳过该序号，绝不跟随
    const size = st ? st.size : 0;
    if (!st || size + pendingBytes <= RESMON_LOG_ROTATE_BYTES) { s.day = day; s.seq = seq; s.activePath = fp; return fp; }
    keepPath = fp; keepSeq = seq;
    seq++;
  }
  if (keepPath) {   // 上游口径：继续写当前文件（最新一代归档超限也照写），不丢样本；每进程只告警一次
    resmonWarnOnce("log-rotate", new Error("rotation slots exhausted; keeping current archive"));
    s.day = day; s.seq = keepSeq; s.activePath = keepPath;
    return keepPath;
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
/* original-fs（Electron 未打补丁的原生 fs；为什么必须绕开归档感知 fs 见内核顶部 originalFs 的说明）由内核以服务提供——
 * 域内不能 require。普通 Node / 单测下它是 null，退回 fs。 */
function resmonRawFs() {
  try { return originalFs && originalFs.promises ? originalFs : fs; } catch (e) { return fs; }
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
  if (cur.child) scope.releaseChild(cur.child);   // 域自己杀过的子进程出册：换代 / 退出时作用域不再对它重复 kill（所有权在域，作用域只兜底）
  cur.finish({ ok: false, error: "cancelled" });   // 立即结算，不等子进程退出回调
  return { ok: true, cancelled: true };
}

async function handleResmonRequest(req, wc) {
  const reply = (result) => deliverPluginRequest(wc, req.requestId, result);
  if (!wc || wc.isDestroyed() || !isMainWindowState(wc) || !isLocalHostPage(wc)) return;   // 与订阅链同款可信来源门（内核路由已挡一道；域自己再挡，防被别的入口直接调用）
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
    const sysmon = sysmonClientNow();   // 采样器实例归 sysmon 域（随代重建）：经内核的同步视图现读，sysmon 域不在用时为 null
    if (!sysmon || typeof sysmon.capabilities !== "function") { reply({ ok: false, error: "sysmon unavailable; fully restart ZCode to load it" }); return; }
    let caps = {};
    try { caps = sysmon.capabilities() || {}; } catch (e) { }
    reply({ ok: true, caps, log: resmonLogStatus() });
    return;
  }
  /* resmon-fastfetch-* 不会进到这里：内核的稳定路由把它们同步交给 Fastfetch 处理器（manager 的同步闸门不许中间多一拍 await）。
   * 万一到了，按未知动作回执，不另开执行面。 */
  reply({ ok: false, error: "unknown resmon action" });
}

module.exports = { id: "resmon", abi: 1, dependencies: [], stateVersion: 1,
  create() {
    return {
      activate() { },
      quiesce() { return scope.idle(); },   // 排水：等经路由受理的请求回完（在途探针一次可达数十秒；时限与超时策略由监督核按组登记——超时推迟换代，不杀探针）
      health() {   // 自检拿真逻辑说话：路径脱敏（内核依赖）要真的脱敏；日志文件名白名单要认得合法名、拒得掉非法名——清理只碰白名单，它坏了宁可不上线
        try {
          if (typeof resmonScrubPaths !== "function" || resmonScrubPaths("a /Users/alice/x").indexOf("/Users/alice") >= 0) return { ok: false, detail: "path scrubbing out of order" };
          if (!resmonLogNameParse("resmon-20261207.jsonl") || resmonLogNameParse("resmon-20261301.jsonl") || resmonLogNameParse("../resmon-20261207.jsonl")) return { ok: false, detail: "log name whitelist out of order" };
          return RESMON_LOG_BUDGETS.indexOf(50) >= 0 ? { ok: true } : { ok: false, detail: "log budgets out of order" };
        } catch (e) { return { ok: false, detail: "resmon wiring missing" }; }
      },
      exportState() {   // 交给下一代（监督核只在上下两代 stateVersion 相同时才转交）：日志配置与两项缓存；在途探针表不转交（切换时必为空）
        return { stateVersion: 1, log: Object.assign({}, resmonLogState), asarCache: RESMON_ASAR_CACHE, probeLastAt: Array.from(resmonProbeLastAt) };
      },
      importState(prev) {
        if (prev && prev.log && typeof prev.log === "object") {   // 含 warned：「每键每进程告警一次」是进程级事实，跟着上一代走
          Object.keys(resmonLogState).forEach((key) => { delete resmonLogState[key]; });
          Object.assign(resmonLogState, prev.log);
        }
        if (prev && prev.asarCache && typeof prev.asarCache.key === "string") RESMON_ASAR_CACHE = prev.asarCache;
        if (prev && Array.isArray(prev.probeLastAt)) for (const [key, at] of prev.probeLastAt) if (Number.isFinite(at)) resmonProbeLastAt.set(key, at);
      },
      dispose() {   // 退出 / 回收：在途探针按取消结算并出册（迟到回调被各自的 done 标记丢弃）
        for (const [key, cur] of Array.from(resmonProbeInflight)) {
          resmonProbeInflight.delete(key);
          try { if (cur.child && typeof cur.child.kill === "function") cur.child.kill(); } catch (e) { }
          if (cur.child) scope.releaseChild(cur.child);
          cur.finish({ ok: false, error: "cancelled" });
        }
      },
      api: { handleResmonRequest, resmonLogStatus, state: () => ({ log: resmonLogState, inflight: resmonProbeInflight.size }) },
    };
  },
};
