/* 主进程业务域「git」：工具行 Git chip 的数据源（原在 inject-main.cjs，现迁出为独立域文件）。
 * 由 main-supervisor.cjs 按代际装配：顶层只有声明，依赖一律取自 __zusageBind(module)；业务改动经部署工具
 * 发布 ready 清单后热换，不需要重启 ZCode。相对原实现的差异（其余各行逐字节搬自 inject-main.cjs）：
 *   1. shuttingDown 改为本域的代际生命周期标志（排水/退出置位，回退复位），不再读内核全局；
 *   2. fs.watch 经 scope.watch 登记，watcher 随代释放；
 *   3. 异步续体处加 scope.alive() 存活检查：换代排水后旧代的迟到结果不推送、不重建 watcher；
 *   4. 新增 gitTickSettled：排水时等在途 tick 收尾。
 * isLocalHostPage 属于稳定宿主适配层（内核十余处共用），留在 inject-main.cjs，经 deps 提供。 */
"use strict";
const { LOG, fs, path, execFile, setTimeout, clearTimeout, scope, deps: { isMainWindowState, isLocalHostPage, hasWindows, webContents } } = __zusageBind(module);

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
let shuttingDown = false;   // 本域的代际生命周期标志：排水/退出置位，回退复位（原读内核全局）
let gitTickSettled = null;   // 热换排水用：在途 tick 结束时兑现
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
/* 每代最多同时 GIT_EXEC_CAP 个 git 子进程：status / diff / 元目录解析（rev-parse）共用一份许可，跨多个父目录
 * 不叠加（多窗口、多路径同时查询时原先按路径数无限并行）。排队先入先出；每条命令完成或同步抛错即释放许可；
 * 等待子任务的调用方不持有许可（gitSingleStatus 的 status → diff 两条命令各自取各自的）。
 * 排水（quiesce）时未启动的命令按失败结算、不再派发，在途的照常收尾——查询整体不悬挂。 */
const GIT_EXEC_CAP = 6;
let gitExecActive = 0;   // 在途 git 子进程数
const gitExecQueue = [];   // 待启动的命令（先入先出）
function gitDrainedError() { return Object.assign(new Error("git exec drained"), { code: "EGITDRAINED" }); }
function gitExec(cwd, args) {
  return new Promise((resolve) => {
    const run = () => {
      if (shuttingDown || !scope.alive()) { resolve({ error: gitDrainedError(), stdout: "", stderr: "" }); return; }   // 已排水：不启动
      gitExecActive++;
      const settle = (r) => { gitExecActive--; gitExecPump(); resolve(r); };
      try {
        execFile("git", ["-C", cwd].concat(args), { timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER, windowsHide: true, env: GIT_ENV },
          (error, stdout, stderr) => settle({ error, stdout: String(stdout || ""), stderr: String(stderr || "") }));
      } catch (e) { settle({ error: e, stdout: "", stderr: "" }); }
    };
    if (gitExecActive < GIT_EXEC_CAP) run(); else gitExecQueue.push(run);
  });
}
function gitExecPump() {
  while (gitExecActive < GIT_EXEC_CAP && gitExecQueue.length) gitExecQueue.shift()();
}
function gitDrainExecQueue() {   // 排水：排队的命令逐个结算（此时 shuttingDown 已置位，run 直接按失败结算、不启动）
  for (const run of gitExecQueue.splice(0)) run();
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
function gitCapRepos(parent, names, isRepo) {   // 排序后的名字 + 逐项是否仓库 → 前 GIT_REPO_CAP 个与 more（同步/异步发现共用的截取口径）
  const repos = [];
  for (let i = 0; i < names.length; i++) if (isRepo[i]) repos.push({ name: names[i], path: path.join(parent, names[i]) });
  return { repos: repos.slice(0, GIT_REPO_CAP), more: Math.max(0, repos.length - GIT_REPO_CAP) };
}
/* 同步版只留给测试出口（inject-main 的 __zusageTest 转发）与没有 fs.promises 的宿主：运行路径走下面的异步版。 */
function discoverChildRepos(parent) {
  let names;
  try { names = fs.readdirSync(parent); } catch (e) { return { repos: [], more: 0 }; }
  names.sort();
  const isRepo = names.map((name) => {
    const child = path.join(parent, name);
    try { if (!fs.statSync(child).isDirectory()) return false; } catch (e) { return false; }
    return fs.existsSync(path.join(child, ".git"));
  });
  return gitCapRepos(parent, names, isRepo);
}
/* 异步发现（运行路径）：readdir withFileTypes 一次拿全名字与类型——普通目录/文件靠 Dirent 判定、不额外 stat；符号链接
 * 与未知类型（个别平台不给类型）异步 stat（跟随链接）；.git 存在性异步判定（目录与 worktree 链接文件都认）。
 * 固定少量协程按码点序索引拉取，结果按索引落位，完成顺序不影响排序；跨多个父目录共享同一个在途 fs 操作上限；
 * 全量计数后才截取（more 准确）。withFileTypes 整批失败时退回名称枚举 + 逐项 stat；父目录不存在/无权限返回空。
 * 换代（shuttingDown / scope.alive 为假）后停止派发新检查，在途的结算完即返回。 */
const DISCOVER_FS_CAP = 8, DISCOVER_WORKERS = 4;
let discoverFsActive = 0;
const discoverFsWaiters = [];
function discoverFsSlot(fn) {
  const run = () => { discoverFsActive++; return Promise.resolve().then(fn).finally(() => { discoverFsActive--; const next = discoverFsWaiters.shift(); if (next) next(); }); };
  if (discoverFsActive < DISCOVER_FS_CAP) return run();
  return new Promise((resolve, reject) => { discoverFsWaiters.push(() => { run().then(resolve, reject); }); });
}
function discoverGone(e) { return !!e && (e.code === "ENOENT" || e.code === "ENOTDIR" || e.code === "EACCES" || e.code === "EPERM"); }
async function discoverChildReposAsync(parent) {
  const fsp = fs.promises;
  if (!fsp || typeof fsp.readdir !== "function" || typeof fsp.stat !== "function" || typeof fsp.access !== "function") return discoverChildRepos(parent);
  let entries = null, names = null;
  try {
    const dirents = await fsp.readdir(parent, { withFileTypes: true });
    entries = dirents.map((d) => ({ name: d.name, dirent: d }));
  } catch (e) {
    if (discoverGone(e)) return { repos: [], more: 0 };
    try { names = await fsp.readdir(parent); } catch (e2) { return { repos: [], more: 0 }; }   // 平台不支持 withFileTypes：名称枚举 + 逐项 stat
    entries = names.map((name) => ({ name, dirent: null }));
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));   // 与 Array#sort() 缺省同一套码点序
  const isRepo = new Array(entries.length).fill(false);
  let cursor = 0;
  const worker = async () => {
    while (cursor < entries.length) {
      if (shuttingDown || !scope.alive()) return;
      const i = cursor++;
      isRepo[i] = await discoverIsRepo(fsp, parent, entries[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(DISCOVER_WORKERS, entries.length) }, worker));
  return gitCapRepos(parent, entries.map((e) => e.name), isRepo);
}
async function discoverIsRepo(fsp, parent, entry) {
  const child = path.join(parent, entry.name), d = entry.dirent;
  if (d && d.isFile()) return false;
  if (!(d && d.isDirectory())) {
    let stat;
    try { stat = await discoverFsSlot(() => fsp.stat(child)); } catch (e) { return false; }
    if (!stat.isDirectory()) return false;
  }
  try { await discoverFsSlot(() => fsp.access(path.join(child, ".git"))); } catch (e) { return false; }
  return true;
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
  const found = await discoverChildReposAsync(cwd);
  if (!scope.alive()) return first;   // 换代排水：旧代不再往下查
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
  if (!scope.alive()) return;   // 本代已排水/释放：不再起查询（防抖回调与补跑都可能晚到）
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
  const settled = gitTickSettled = {};   // 排水用：quiesce 等它兑现
  settled.promise = new Promise((resolve) => { settled.resolve = resolve; });
  try {
    const wants = [];   // [wc, paths]
    for (const wc of webContents.getAllWebContents()) {
      if (!isMainWindowState(wc) || wc.isDestroyed() || !isLocalHostPage(wc)) continue;
      const paths = await readGitPaths(wc);
      if (!scope.alive()) return;   // 换代排水：本代已不在用，迟到的结果不再推送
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
      if (!scope.alive()) return;   // 换代排水：旧代结果不推送
      results.set(p, st);
      for (const [wc, ps] of wants) if (ps.includes(p)) pushGitState(wc, p, st);
    }));
    if (!scope.alive()) return;   // 换代排水：不再回执
    if (requestId && !gitRefreshWaiters.some(([, waiterId]) => waiterId === requestId)) {
      pushGitRefreshResult(requestWc, requestId, gitRefreshResult(requestPath, results));
    }
    if (!gitRefreshPending) finishGitRefreshWaiters(results);
  } catch (e) {
    LOG("git status tick failed:", e.message);
    if (!gitRefreshPending) finishGitRefreshWaiters(new Map());
  } finally {
    gitTickBusy = false;
    if (gitTickSettled) { const done = gitTickSettled; gitTickSettled = null; done.resolve(); }
    if (gitRefreshPending) {
      gitRefreshPending = false;
      gitTick(true).catch(() => { });
    }
  }
}
/* ---------- v420 fs watch 刷新链（对齐宿主原生 Git 胶囊 useGitAutoRefresh）----------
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
    const w = scope.watch(dir, { recursive: recursive }, () => scheduleGitWatchTick());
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
        if (!scope.alive()) return;   // 换代排水：旧代不重建 watcher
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

/* 代际生命周期（main-supervisor.cjs 约定）。本域只读：查询与推送都可重入、没有不可逆副作用，所以排水
 * 超时登记为 fence——旧代在途的 git 子进程不必等完，其迟到回调被存活检查与作用域拦下。 */
module.exports = { id: "git", abi: 1, dependencies: [], stateVersion: 1,
  create() {
    return {
      activate() { },
      health() {   // 关键行为探针：纯解析函数在位即可用，无副作用
        const p = parseGitPorcelain("## main\x00M  a.py\x00", true), n = parseNumstat("1\t2\ta.py\x00");
        return p.changed === 1 && p.files.length === 1 && n.ins === 1 && n.del === 2 ? { ok: true } : { ok: false, detail: "git parsers out of order" };
      },
      quiesce() {   // 排水：停防抖、关 watcher（新代 replay 或回退后的 resume 会重建），等在途 tick 收尾
        shuttingDown = true;
        gitDrainExecQueue();   // 排队未启动的 git 命令按失败结算：在途 tick 只剩已在跑的子进程，不再因排队拖长排水
        if (gitWatchTimer) clearTimeout(gitWatchTimer);
        gitWatchTimer = 0;
        scope.releaseWatchers();   // 冲突资源按可逆计划释放；新代 replay / 回退 resume 会重建
        gitWatchers.clear();
        return gitTickSettled ? gitTickSettled.promise : undefined;
      },
      resume() {   // 回退：旧代恢复工作并重建监听面
        shuttingDown = false;
        gitTick(false).catch(() => { });
      },
      exportState() {   // 白名单临时状态：在途刷新请求的回执对象（渲染端在等结果，不随换代丢失）
        return { stateVersion: 1, state: { waiters: gitRefreshWaiters.slice() } };
      },
      importState(pack) { for (const waiter of pack.state.waiters) gitRefreshWaiters.push(waiter); },
      replay() {   // 新代上线：立即全量刷新一遍，重建监听面并把当前状态推给各窗口
        gitTick(false).catch(() => { });
      },
      dispose() { },
      api: { gitTick, queryGitStatus, parseGitPorcelain, parseNumstat, mergeNumstat, detectGitOp, discoverChildRepos, discoverChildReposAsync },
    };
  },
};
