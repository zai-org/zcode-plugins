/* 主进程代际监督核（main-supervisor.cjs，冷文件：变更需完全重启 ZCode）。
 * inject-main.cjs 只保留启动契约、稳定事件路由与各业务域的转发函数；业务域各自成文件（domain-<组>.cjs），
 * 由本核按「代际」装配：一份源码字节 = 一代，验证 → 装配 → 排水 → 切换 → 验证 → 提交分步进行，
 * 任一步失败旧代继续工作或可证实回退。本核只管机制，不含任何业务逻辑。
 *
 * 域模块形态：顶层只有声明（无副作用、不 require），依赖一律取自 __zusageBind(module)——白名单之外的
 * 名字在装配期抛错。生命周期：module.exports = { id, abi, dependencies, stateVersion, create(context) }；
 * create(context) -> instance { prepare?, activate(scope), health?, quiesce?, resume?, exportState?, importState?,
 * replay?, dispose?, api }。activate 在门控关闭的作用域上装配资源，指针切换后才放行副作用。
 * 资源所有权：定时器、监听、watcher、子进程、在途操作登记在代际作用域上，释放时统一回收；域自己收尾过的子进程用
 * scope.releaseChild 出册——作用域只对没出册的兜底 kill，否则换代与退出会重复杀。
 *
 * 代际来源：启动读规范路径（失败回退上次可用快照）；运行期只认 ready 清单——部署工具先写文件、最后原子
 * 发布 <运行目录>/.main-gen/ready/<组>.json（schema、group、transactionId、epoch、files[{name, sha256}]）。
 * 没有清单的手工覆盖不热加载，如实记「待重启」。
 *
 * 编译：内核在其所在 realm 用 new Function 按 CJS 形参包装（域模块堆栈行号 = 文件行号 + 2），require 形参
 * 恒抛错；参与运行的正是校验过摘要的那份字节，不存在「校验后再读一次」的窗口。候选装配前后各核对一次
 * 规范路径摘要。本核不是任意 JS 的沙箱：来源、白名单、摘要与静态守卫是第一边界。 */
"use strict";
const crypto = require("crypto");
const nodePath = require("path");
const hardSetTimeout = setTimeout, hardClearTimeout = clearTimeout;

const ABI = 1;
const MAX_FILE_BYTES = 2 * 1024 * 1024;   // 单文件上限：域模块是源码，超出即视为异常输入
const RETAIN_SNAPSHOTS = 3;               // 每组保留的磁盘快照数（含在用代）
const TX_MEMORY = 64;                     // 每组记住的已处理事务数（重复的 ready 不再加载）
const FILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.cjs$/;   // 白名单文件名：单段，无路径分隔符
const GROUP_ID_RE = /^[a-z][a-z0-9-]*$/;
const TX_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const IMPLICIT = new Set(["scope", "deps", "runtimeDir", "abi", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "opTimeout"]);
const TRACKED_SERVICES = new Set(["execFile", "spawn"]);   // 声明后交给域的是代际跟踪版
const TERMINAL = "SHUTTING_DOWN";   // 终止态：不再激活、不再销账

function sha256(buf) { return crypto.createHash("sha256").update(buf).digest("hex"); }
function errText(e) { return e && e.message !== undefined ? String(e.message) : String(e); }
/* 失败原因进日志与证据前收口：用户目录折成 ~，换行压成空格，长度有界。 */
function redact(text) {
  return String(text === null || text === undefined ? "" : text)
    .replace(/"(?:\/[^"\s]+|[A-Za-z]:\\[^"\s]+)"|'(?:\/[^'\s]+|[A-Za-z]:\\[^'\s]+)'/g, "<path>")
    .replace(/\/(?:Users|home)\/[^/\s"']+/gi, "~")
    .replace(/[\r\n\t]+/g, " ").slice(0, 240);
}
class Reject extends Error {   // 候选自身的问题（清单、守卫、装配、健康）
  constructor(message) { super(message); this.kind = "reject"; }
}
class Deferred extends Error {   // 忙态 / 排水超时 / 退出竞争 / 热更关闭：旧代照常工作
  constructor(message, retry, pending) {
    super(message); this.kind = "defer"; this.retry = retry !== false;
    if (pending) this.pending = pending;
  }
}

/* ---------- 近似词法扫描：把注释、字符串、模板字面量（含 ${} 内插）与正则字面量抹成空白（保留换行） ----------
 * 供禁用写法与顶层语句检查使用，不是解析器。 */
const KEYWORDS_BEFORE_REGEX = new Set(["return", "typeof", "instanceof", "in", "of", "delete", "void", "throw", "new", "do", "else", "case", "yield", "await"]);
function stripForScan(src) {
  let out = "", i = 0, prev = "", word = "";
  const stack = [];
  const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1] || "";
    if (stack[stack.length - 1] === "tpl") {
      if (c === "\\") { out += "  "; i += 2; continue; }
      if (c === "`") { stack.pop(); out += " "; i++; prev = "`"; word = ""; continue; }
      if (c === "$" && d === "{") { stack.push("expr"); out += "  "; i += 2; continue; }
      out += c === "\n" ? "\n" : " "; i++; continue;
    }
    if (c === "/" && d === "/") { while (i < n && src[i] !== "\n") i++; continue; }
    if (c === "/" && d === "*") {
      const at = src.indexOf("*/", i + 2), end = at < 0 ? n : at + 2;
      out += src.slice(i, end).replace(/[^\n]/g, " "); i = end; continue;
    }
    if (c === "\"" || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== "\n") { if (src[j] === "\\") j++; j++; }
      out += " "; i = Math.min(j + 1, n); prev = "q"; word = ""; continue;
    }
    if (c === "`") { stack.push("tpl"); out += " "; i++; prev = "`"; word = ""; continue; }
    if (c === "/" && (!/[\w$)\]]/.test(prev) || KEYWORDS_BEFORE_REGEX.has(word))) {
      let j = i + 1, inClass = false;
      while (j < n) {
        const e = src[j];
        if (e === "\\") { j += 2; continue; }
        if (e === "[") inClass = true; else if (e === "]") inClass = false;
        else if (e === "/" && !inClass) break;
        else if (e === "\n") break;
        j++;
      }
      out += " "; i = Math.min(j + 1, n); prev = "/"; word = ""; continue;
    }
    if (stack.length && c === "{") stack.push("brace");
    else if (stack.length && c === "}" && stack[stack.length - 1] !== "tpl") stack.pop();
    out += c; i++;
    if (!/\s/.test(c)) { prev = c; word = /[\w$]/.test(c) ? word + c : ""; }
  }
  return out;
}
/* 禁用写法：require/eval/Function 由形参与守卫双重封死；监听与 watcher 必须经 scope 登记；不得写全局。 */
const FORBIDDEN = [
  [/(?<![\w$.])require\s*\(/, "require"],
  [/(?<![\w$.])eval\s*\(/, "eval"],
  [/(?<![\w$.])Function\s*\(/, "Function 构造"],
  [/(?<![\w$.])fs\s*\.\s*(watch|watchFile)\s*\(/, "fs.watch（请用 scope.watch）"],
  [/(?<![\w$.])ipcMain\s*\.\s*(on|once|handle|addListener)\s*\(/, "ipcMain 监听（请用 scope.on）"],
  [/(?<![\w$.])app\s*\.\s*(on|once|addListener)\s*\(/, "app 监听（请用 scope.on）"],
  [/(?<![\w$.])process\s*\.\s*(on|once|addListener)\s*\(/, "process 监听（请用 scope.on）"],
  [/(?<![\w$.])globalThis\s*\.\s*[A-Za-z_$][\w$]*\s*(?:=[^=]|\+\+|--|\+=|-=|\|\|=|&&=|\?\?=)/, "写 globalThis"],
];
const TOP_LEVEL_OK = /^(?:const\s|let\s|var\s|function\s|async\s+function\s|class\s|module\.exports|\})/;
/* 宿主能力必须经绑定取得：定时器归代际作用域回收，子进程入口归代际跟踪；直接用全局同名函数会绕开资源账本
 * （换代后定时器照跑、子进程成孤儿）。只有绑定语句 const { … } = __zusageBind(module); 里列出的名字才算已绑定。 */
const CAPABILITIES = ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "queueMicrotask",
  "execFile", "execFileSync", "exec", "execSync", "spawn", "spawnSync", "fork"];
function boundNames(stripped) {
  const m = /^[ \t]*(?:const|let|var)[ \t]*\{([^}]*(?:\{[^}]*\}[^}]*)*)\}[ \t]*=[ \t]*__zusageBind[ \t]*\([ \t]*module[ \t]*\)[ \t]*;/m.exec(stripped);
  const names = new Set();
  if (m) for (const token of m[1].match(/[A-Za-z_$][\w$]*\s*:?/g) || []) if (!token.endsWith(":")) names.add(token.trim());
  return names;
}
/* 静态守卫：首条语句必须是 "use strict"；顶层只允许声明；无禁用写法。返回违规说明或 null。 */
function staticGuard(file) {
  const head = file.text.replace(/^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*/, "");
  if (!/^(?:"use strict"|'use strict');/.test(head)) return "首条语句必须是 \"use strict\";";
  const stripped = stripForScan(file.text);
  for (const [re, what] of FORBIDDEN) if (re.test(stripped)) return "含禁用写法：" + what;
  const lines = stripped.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line && !/^\s/.test(line) && !TOP_LEVEL_OK.test(line)) return "顶层副作用语句（第 " + (i + 1) + " 行）";
  }
  const bound = boundNames(stripped);
  for (const cap of CAPABILITIES) {
    if (!bound.has(cap) && new RegExp("(?<![\\w$.])" + cap + "(?![\\w$])").test(stripped)) return "宿主能力未经绑定：" + cap;
  }
  return null;
}

/* ---------- 资源作用域：一代全部资源的唯一归属 ----------
 * 阶段：pending（activate 之前，登记资源即抛错）→ armed（装配期：可登记，alive() 为假）→ active
 * → quiesced（排水期：新登记被丢弃并计数）→ disposed（已释放，迟到的旧代回调同样被丢弃）。 */
function createScope(gen, env) {
  const r = { timeouts: new Set(), intervals: new Set(), watchers: new Set(), children: new Set(), listeners: new Set(), aborts: new Set(), disposers: [], ops: new Set() };
  const stat = { fenced: 0, early: 0 };
  let phase = "pending", why = null;
  const alive = () => phase === "active";
  const admit = (what) => {
    if (phase === "pending") { stat.early++; throw new Error("generation " + gen + ": " + what + " registered before activate"); }
    if (phase !== "active" && phase !== "armed") { stat.fenced++; return false; }
    return true;
  };
  const scope = {
    gen, alive,
    get phase() { return phase; },
    get reason() { return why; },
    get stats() { return { fenced: stat.fenced, early: stat.early }; },
    setTimeout(fn, ms, ...rest) {
      if (!admit("timer")) return 0;
      const id = env.timers.setTimeout(() => { r.timeouts.delete(id); if (alive()) fn(...rest); }, ms);
      r.timeouts.add(id);
      return id;
    },
    clearTimeout(id) { r.timeouts.delete(id); env.timers.clearTimeout(id); },
    /* 操作内定时器：已受理操作自己的有界等待（锁重试等）。排水期照常触发——在途操作必须走得完；
     * 仍登记在册，释放时一并清除。排新工作的定时器用 setTimeout。 */
    opTimeout(fn, ms, ...rest) {
      if (!admit("timer")) return 0;
      const id = env.timers.setTimeout(() => { r.timeouts.delete(id); fn(...rest); }, ms);
      r.timeouts.add(id);
      return id;
    },
    setInterval(fn, ms, ...rest) {
      if (!admit("interval")) return 0;
      const id = env.timers.setInterval(() => { if (alive()) fn(...rest); }, ms);
      r.intervals.add(id);
      return id;
    },
    clearInterval(id) { r.intervals.delete(id); env.timers.clearInterval(id); },
    watch(dir, opts, listener) {
      if (!admit("fs.watch")) return null;
      /* 回调按代际门控（与定时器、监听同款）：fs.watch 的事件不经过事件发射器，关门后旧代不应再被它唤醒 */
      const w = env.fs.watch(dir, opts, (a, b) => { if (alive()) listener(a, b); });
      r.watchers.add(w);
      return w;
    },
    /* 排水时主动释放 watcher（换代时冲突资源按可逆计划重建）；出册后 dispose 不再重复关。 */
    releaseWatchers() {
      for (const w of r.watchers) { try { w.close(); } catch (e) { } }
      r.watchers.clear();
    },
    trackChild(child) {
      if (!child || typeof child.on !== "function") return child;
      r.children.add(child);
      child.on("close", () => r.children.delete(child));
      return child;
    },
    /* 域已自行收尾的子进程出册：释放时不再对它重复 kill（与 releaseWatchers 同款——所有权在域，作用域只兜底）。 */
    releaseChild(child) { r.children.delete(child); },
    on(emitter, event, fn) {
      if (!admit("listener")) return () => { };
      /* 回调按代际门控：排水/释放后宿主事件再触发也不执行旧代逻辑 */
      const wrapped = (...a) => { if (alive()) fn(...a); };
      emitter.on(event, wrapped);
      const entry = { emitter, event, fn: wrapped };
      r.listeners.add(entry);
      return () => { r.listeners.delete(entry); try { emitter.removeListener(event, wrapped); } catch (e) { } };
    },
    once(emitter, event, fn) {
      let off = () => { };
      const wrapped = (...a) => { off(); fn(...a); };
      off = scope.on(emitter, event, wrapped);
      return off;
    },
    abortController() {
      if (!admit("AbortController")) return null;
      const ac = new AbortController();
      r.aborts.add(ac);
      return ac;
    },
    addDisposer(fn) {
      if (typeof fn !== "function") return;
      if (phase === "disposed") { fn(); return; }
      r.disposers.push(fn);
    },
    track(promise) {
      const p = Promise.resolve(promise);
      r.ops.add(p);
      p.then(() => r.ops.delete(p), () => r.ops.delete(p));
      return p;
    },
    idle() { return Promise.allSettled([...r.ops]); },
    counts() {
      return { timeouts: r.timeouts.size, intervals: r.intervals.size, watchers: r.watchers.size, children: r.children.size,
        listeners: r.listeners.size, abortControllers: r.aborts.size, disposers: r.disposers.length, operations: r.ops.size };
    },
    /* 释放全部资源，可重入；返回各步抛出的错误。此后仍在途的旧代回调再登记一律被丢弃。 */
    dispose(reason) {
      if (phase === "disposed") return [];
      why = reason || why;
      phase = "disposed";
      const errors = [];
      const safe = (fn) => { try { fn(); } catch (e) { errors.push(e); } };
      for (const id of r.timeouts) safe(() => env.timers.clearTimeout(id));
      for (const id of r.intervals) safe(() => env.timers.clearInterval(id));
      r.timeouts.clear(); r.intervals.clear();
      for (const w of r.watchers) safe(() => w.close());
      r.watchers.clear();
      for (const c of r.children) safe(() => c.kill());
      r.children.clear();
      for (const l of r.listeners) safe(() => l.emitter.removeListener(l.event, l.fn));
      r.listeners.clear();
      for (const a of r.aborts) safe(() => a.abort());
      r.aborts.clear();
      for (const d of r.disposers.splice(0).reverse()) safe(d);
      return errors;
    },
    _arm() { if (phase === "pending") phase = "armed"; },
    _open() { if (phase === "pending" || phase === "armed") phase = "active"; },
    _quiesce() { if (phase === "active") phase = "quiesced"; },
    _reopen() { if (phase === "quiesced") phase = "active"; },
    _fence() { stat.fenced++; },
  };
  return scope;
}
/* 交给域的子进程入口：跟踪到作用域，换代/退出时统一回收；已被栅栏的旧代不得再起新进程。 */
function trackedChildService(scope, raw, what) {
  return function tracked(...args) {
    if (scope.phase === "pending") throw new Error("generation " + scope.gen + ": " + what + " started before activate");
    if (scope.phase !== "active" && scope.phase !== "armed") { scope._fence(); throw new Error("generation " + scope.gen + " fenced: " + what + " dropped"); }
    return scope.trackChild(raw(...args));
  };
}
/* 域上下文：严格白名单。未登记的服务/依赖在解构那一刻抛错（装配期发现，不会带着缺依赖上线）。 */
function makeContext(rec, scope, env) {
  const base = Object.create(null);
  Object.assign(base, {
    scope, runtimeDir: env.here, abi: ABI,
    setTimeout: (fn, ms, ...a) => scope.setTimeout(fn, ms, ...a),
    opTimeout: (fn, ms, ...a) => scope.opTimeout(fn, ms, ...a),   // 已受理操作自己的有界等待：排水期照常触发
    clearTimeout: (id) => scope.clearTimeout(id),
    setInterval: (fn, ms, ...a) => scope.setInterval(fn, ms, ...a),
    clearInterval: (id) => scope.clearInterval(id),
  });
  for (const name of rec.services) {
    base[name] = TRACKED_SERVICES.has(name) ? trackedChildService(scope, env.services[name], name) : env.services[name];
  }
  base.deps = new Proxy(rec.deps, {
    get(t, k) {
      if (typeof k === "symbol") return undefined;
      if (!(k in t)) throw new Reject("域 " + rec.id + " 向内核索要了未登记的依赖：" + String(k));
      return t[k];
    },
  });
  return new Proxy(base, {
    get(t, k) {
      if (typeof k === "symbol") return undefined;
      if (!(k in t)) throw new Reject("域 " + rec.id + " 用到了白名单之外的依赖：" + String(k));
      return t[k];
    },
    set() { throw new Reject("域上下文只读"); },
    deleteProperty() { throw new Reject("域上下文只读"); },
  });
}
function forbiddenRequire(name) { throw new Reject("域模块不得 require(" + String(name) + ")：依赖一律取自 __zusageBind(module)"); }

/* ---------- 运行时 ---------- */
function createMainRuntime(env) {
  if (!env || typeof env.here !== "string" || !env.here) throw new Error("main runtime: here 必填");
  if (!env.fs || typeof env.compile !== "function" || !env.services || !Array.isArray(env.groups) || !env.groups.length) throw new Error("main runtime: fs/compile/services/groups 必填");
  const timers = env.timers || { setTimeout, clearTimeout, setInterval, clearInterval };
  const here = env.here;
  const fs = env.fs;
  const log = typeof env.log === "function" ? env.log : () => { };
  const canPersist = () => typeof fs.mkdirSync === "function" && typeof fs.writeFileSync === "function" && typeof fs.renameSync === "function";
  const runtimeInstanceId = crypto.randomBytes(8).toString("hex");
  const recs = [], byId = new Map(), owner = new Map();
  let seqCounter = 0, rtState = "ACTIVE", booted = false;   // seq：候选序号（全局）；在用代际号 gen 按组各数各的（切换时分配）
  for (const g of env.groups) {
    if (!g || typeof g.id !== "string" || !GROUP_ID_RE.test(g.id)) throw new Error("main runtime: 非法的组 id");
    if (byId.has(g.id)) throw new Error("main runtime: 组 id 重复：" + g.id);
    if (!Array.isArray(g.files) || !g.files.length) throw new Error("main runtime: 组 " + g.id + " 的 files 必填");
    for (const name of g.files) {
      if (typeof name !== "string" || !FILE_NAME_RE.test(name)) throw new Error("main runtime: 组 " + g.id + " 的文件名不在白名单形态内：" + name);
      if (owner.has(name)) throw new Error("main runtime: 文件 " + name + " 已属于组 " + owner.get(name));
      owner.set(name, g.id);
    }
    if (g.services && !Array.isArray(g.services)) throw new Error("main runtime: 组 " + g.id + " 的 services 必须是数组");
    for (const name of g.services || []) {
      if (IMPLICIT.has(name)) throw new Error("main runtime: 服务名与隐式名冲突：" + name);
      if (!(name in env.services)) throw new Error("main runtime: 内核未提供服务：" + name);
    }
    if (g.deps !== undefined && (g.deps === null || typeof g.deps !== "object")) throw new Error("main runtime: 组 " + g.id + " 的 deps 必须是对象");
    if (g.drainTimeout && g.drainTimeout !== "fence" && g.drainTimeout !== "defer") throw new Error("main runtime: 组 " + g.id + " 的 drainTimeout 只能是 fence 或 defer");
    const rec = { id: g.id, files: g.files.slice(), services: new Set(g.services || []), deps: g.deps || {},
      drainMs: g.drainMs > 0 ? g.drainMs : 10000, drainTimeout: g.drainTimeout || "defer",
      active: null, state: "DISABLED", disabledReason: "尚未启动", pending: null, tx: null, lastEpoch: 0, lastOutcome: null,
      failedTx: null, deferCount: 0, deferTicks: 0, seen: [], logKey: "", logUntil: 0, logBackoff: 15000, deployedDigest: null, genCounter: 0 };
    recs.push(rec); byId.set(g.id, rec);
  }
  const genRoot = nodePath.join(here, ".main-gen");
  const readyPath = (rec) => nodePath.join(genRoot, "ready", rec.id + ".json");
  const groupRoot = (rec) => nodePath.join(genRoot, rec.id);
  const lkgPath = (rec) => nodePath.join(groupRoot(rec), "lkg.json");
  const evidencePath = nodePath.join(genRoot, "evidence.json");

  const publicGen = (g) => g && ({ generation: g.gen, transactionId: g.transactionId, source: g.source, digest: g.digest,
    files: g.files.map((f) => ({ name: f.name, sha256: f.sha256, size: f.size })) });
  const digestOf = (files) => crypto.createHash("sha256").update(files.map((f) => f.name + "\0" + f.sha256).join("\n")).digest("hex");
  /* 有界等待：超时/抛错都按结果返回，不抛。 */
  function bounded(promise, ms) {
    return new Promise((resolve) => {
      let done = false;
      const timer = hardSetTimeout(() => { if (!done) { done = true; resolve({ timeout: true }); } }, ms);
      if (timer && typeof timer.unref === "function") timer.unref();
      Promise.resolve(promise).then(
        (value) => { if (!done) { done = true; hardClearTimeout(timer); resolve({ value }); } },
        (error) => { if (!done) { done = true; hardClearTimeout(timer); resolve({ error }); } },
      );
    });
  }
  /* 同一原因只打一条日志，重复出现按指数退避（上限 5 分钟），不刷日志。 */
  function note(rec, key, message) {
    const now = Date.now();
    if (rec.logKey === key && now < rec.logUntil) return;
    log(message);
    rec.logKey = key; rec.logUntil = now + rec.logBackoff; rec.logBackoff = Math.min(300000, rec.logBackoff * 2);
  }
  function writeAtomic(abs, text, mode) {
    try { fs.mkdirSync(nodePath.dirname(abs), { recursive: true }); } catch (e) { }
    const tmp = abs + ".tmp";
    fs.writeFileSync(tmp, text, { encoding: "utf8", mode: mode || 0o600 });
    fs.renameSync(tmp, abs);
  }
  function readJsonIfAny(abs) {
    try { return JSON.parse(fs.readFileSync(abs, "utf8")); } catch (e) { return null; }
  }
  /* Node 在 Windows 上 rmSync 撞只读文件直接 EPERM 且整树一个都不删（maxRetries 也无效）；快照文件
   * 恰恰故意写成 0o444（last-known-good 防改）。删除前先把树里的文件放开属主写位（0o200，Windows 上
   * 清掉只读属性；POSIX 上放开属主位即满足删除，不做全局放宽），目录的只读位一并清掉，然后照常
   * rmSync。符号链接跳过（chmod 会跟着链接改到目标），交给 rmSync 本身删。只处理本协议建的目录。 */
  function rmTree(dir) {
    let names;
    try { names = fs.readdirSync(dir); } catch (e) { return; }
    for (const name of names) {
      const abs = nodePath.join(dir, name);
      let st;
      try { st = fs.lstatSync(abs); } catch (e) { continue; }
      if (st.isSymbolicLink()) continue;   // chmod 会跟着链接改到目标；rmSync 对目录 junction 会顺链删目标内容（与改前基线一致，快照协议不产生 junction）
      if (st.isDirectory()) rmTree(abs);
      try { fs.chmodSync(abs, st.isDirectory() ? 0o700 : 0o200); } catch (e) { }
    }
    try { fs.chmodSync(dir, 0o700); } catch (e) { }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { }
  }
  function toBuffer(bytes) { return Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes), "utf8"); }
  /* 规范路径现状：读字节、算摘要，拒绝非普通文件（含符号链接）与超限文件。任一读不到即抛错。 */
  function scanCanonical(rec) {
    const files = [];
    for (const name of rec.files) {
      const abs = nodePath.join(here, name);
      if (typeof fs.lstatSync === "function") {
        const st = fs.lstatSync(abs);
        if (!st || typeof st.isFile !== "function" || !st.isFile()) throw new Reject("规范路径不是普通文件：" + name);
      }
      const buf = toBuffer(fs.readFileSync(abs));
      if (buf.length > MAX_FILE_BYTES) throw new Reject("文件超过上限：" + name);
      files.push({ name, sha256: sha256(buf), size: buf.length, text: buf.toString("utf8") });
    }
    return files;
  }
  function sameAsManifest(files, list) {
    const got = new Map(files.map((f) => [f.name, f.sha256]));
    if (!Array.isArray(list) || list.length !== got.size) return false;
    for (const it of list) {
      if (!it || got.get(it.name) !== it.sha256) return false;
    }
    return true;
  }
  function validateManifest(rec, m) {
    if (!m || typeof m !== "object" || Array.isArray(m)) return "清单不是对象";
    if (m.schema !== 1) return "清单 schema 不受支持";
    if (m.group !== rec.id) return "清单 group 与组不符";
    if (typeof m.transactionId !== "string" || !TX_RE.test(m.transactionId)) return "transactionId 不合法";
    if (!Number.isInteger(m.epoch) || m.epoch < 1) return "epoch 必须是 ≥ 1 的整数";
    if (m.abi !== undefined && m.abi !== ABI) return "清单 abi 与监督核不符";
    if (m.source !== undefined && !["deploy", "rollback", "dev"].includes(m.source)) return "source 不受支持";
    const names = new Set();
    for (const it of Array.isArray(m.files) ? m.files : []) {
      if (!it || typeof it.name !== "string" || !FILE_NAME_RE.test(it.name) || !rec.files.includes(it.name)) return "files 含组外或非法路径";
      if (names.has(it.name)) return "files 含重复路径：" + it.name;
      if (typeof it.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(it.sha256)) return "files 摘要格式不合法：" + it.name;
      names.add(it.name);
    }
    if (names.size !== rec.files.length) return "files 与组登记的文件集不一致";
    return null;
  }
  /* 消费清单：事务号进内存账（删不掉文件也不会被重复处理），再尽力删文件——只删仍是本事务的那份，
   * 在途期间发布的新事务清单留给下一拍。 */
  function consume(rec, m) {
    rec.seen.push(m.transactionId);
    if (rec.seen.length > TX_MEMORY) rec.seen.splice(0, rec.seen.length - TX_MEMORY);
    const current = readManifest(rec);
    if (current && !current.bad && current.manifest && current.manifest.transactionId === m.transactionId) {
      try { fs.unlinkSync(readyPath(rec)); } catch (e) { }
    }
  }
  function readManifest(rec) {
    let text;
    try { text = fs.readFileSync(readyPath(rec), "utf8"); } catch (e) { return null; }
    if (typeof text !== "string") return { bad: true };
    try { return { manifest: JSON.parse(text) }; } catch (e) { return { bad: true }; }
  }
  /* 快照落盘：逐文件写后回读核对摘要，再发布清单与 last-known-good 指针；保留数有界，只删本协议建的目录。 */
  function persistSnapshot(rec, cand, epoch) {
    if (!canPersist()) return "memory-only";
    try {
      const dir = nodePath.join(groupRoot(rec), cand.transactionId);
      const manifest = { schema: 1, group: rec.id, transactionId: cand.transactionId, epoch, createdAt: Date.now(),
        files: cand.files.map((f) => ({ name: f.name, sha256: f.sha256, size: f.size })) };
      for (const f of cand.files) {
        writeAtomic(nodePath.join(dir, f.name), f.text, 0o444);
        if (sha256(toBuffer(fs.readFileSync(nodePath.join(dir, f.name)))) !== f.sha256) throw new Error("snapshot digest mismatch: " + f.name);
      }
      writeAtomic(nodePath.join(dir, "manifest.json"), JSON.stringify(manifest));
      writeAtomic(lkgPath(rec), JSON.stringify(manifest));
      pruneSnapshots(rec, [cand.transactionId]);
      return "disk";
    } catch (e) {
      note(rec, "snapshot", "域 " + rec.id + " 快照落盘失败，本代只驻内存：" + redact(errText(e)));
      return "memory-only";
    }
  }
  function pruneSnapshots(rec, keep) {
    if (typeof fs.rmSync !== "function" || typeof fs.readdirSync !== "function") return;
    const root = groupRoot(rec);
    let names;
    try { names = fs.readdirSync(root); } catch (e) { return; }
    const mine = [];
    for (const name of names) {
      if (!TX_RE.test(name) || keep.includes(name) || (rec.active && rec.active.transactionId === name)) continue;
      try {
        const abs = nodePath.join(root, name);
        if (!fs.statSync(abs).isDirectory()) continue;
        const mf = readJsonIfAny(nodePath.join(abs, "manifest.json"));
        if (!mf || mf.schema !== 1 || mf.group !== rec.id) continue;
        mine.push({ name, at: fs.statSync(abs).mtimeMs });
      } catch (e) { continue; }
    }
    mine.sort((a, b) => b.at - a.at);
    for (const old of mine.slice(Math.max(0, RETAIN_SNAPSHOTS - keep.length))) {
      rmTree(nodePath.join(root, old.name));
    }
  }
  function loadLastKnownGood(rec) {
    if (!canPersist()) return null;
    try {
      const m = readJsonIfAny(lkgPath(rec));
      if (!m || m.schema !== 1 || m.group !== rec.id || typeof m.transactionId !== "string" || !TX_RE.test(m.transactionId)) return null;
      if (!Array.isArray(m.files) || m.files.length !== rec.files.length) return null;
      const dir = nodePath.join(groupRoot(rec), m.transactionId), files = [];
      for (const it of m.files) {
        if (!it || !rec.files.includes(it.name) || typeof it.sha256 !== "string") return null;
        const buf = toBuffer(fs.readFileSync(nodePath.join(dir, it.name)));
        if (buf.length > MAX_FILE_BYTES || sha256(buf) !== it.sha256) return null;
        files.push({ name: it.name, sha256: it.sha256, size: buf.length, text: buf.toString("utf8") });
      }
      return { files, epoch: Number.isInteger(m.epoch) ? m.epoch : 0, transactionId: m.transactionId };
    } catch (e) { return null; }
  }
  function groupEvidence(rec) {
    const g = rec.active;
    const broken = rec.state === "DISABLED" || rec.state === "DEGRADED";
    return { state: rec.state, reason: broken ? rec.disabledReason : "",
      generation: g ? g.gen : 0, transactionId: g ? g.transactionId : null, source: g ? g.source : null,
      digest: g ? g.digest : null, files: g ? g.files.map((f) => ({ name: f.name, sha256: f.sha256, size: f.size })) : [],
      deployedDigest: rec.deployedDigest, activeSince: g ? g.activeSince : null,
      resources: g && !g.disposed ? g.scope.counts() : null,
      pending: rec.pending ? Object.assign({}, rec.pending) : null,
      lastOutcome: rec.lastOutcome ? Object.assign({}, rec.lastOutcome) : null,
      epoch: rec.lastEpoch, deferred: rec.deferCount, snapshot: g ? g.snapshot : null };
  }
  function evidence() {
    return { schema: 1, abi: ABI, runtimeInstanceId, identity: env.identity ? env.identity() : null, writtenAt: Date.now(),
      state: rtState, reload: { allowed: env.hotReloadAllowed ? !!env.hotReloadAllowed() : true },
      snapshot: canPersist() ? "disk" : "memory-only",
      groups: Object.fromEntries(recs.map((rec) => [rec.id, groupEvidence(rec)])) };
  }
  function writeEvidence() {
    if (!canPersist()) return false;
    try { writeAtomic(evidencePath, JSON.stringify(evidence())); return true; } catch (e) { return false; }
  }
  /* 装配候选：静态守卫 → 编译求值 → 形状校验 → create → prepare。失败由调用方释放作用域。 */
  function assemble(rec, cand, prepared) {
    for (const f of cand.files) {
      const bad = staticGuard(f);
      if (bad) throw new Reject("域 " + rec.id + " 的 " + f.name + " 未通过静态守卫：" + bad);
    }
    cand.scope = createScope(cand.seq, env);
    cand.scope._arm();
    const ctx = makeContext(rec, cand.scope, env);
    let entry = null;
    for (const f of cand.files) {
      const mod = { exports: {} };
      const fn = env.compile(f.text, f.name + "#c" + cand.seq);
      fn.call(mod.exports, mod, mod.exports, here, nodePath.join(here, f.name), forbiddenRequire,
        (m) => { if (m !== mod) throw new Reject("__zusageBind 只能绑定正在装配的模块"); return ctx; });
      if (entry === null) entry = mod.exports;   // 入口 = 登记的首个文件
    }
    const ex = entry;
    if (!ex || typeof ex !== "object") throw new Reject("域 " + rec.id + " 没有导出");
    if (ex.id !== rec.id) throw new Reject("域 " + rec.id + " 导出的 id 不符：" + String(ex.id));
    if (ex.abi !== ABI) throw new Reject("域 " + rec.id + " 的 abi=" + String(ex.abi) + " 与监督核 abi=" + ABI + " 不符");
    if (typeof ex.create !== "function") throw new Reject("域 " + rec.id + " 缺少 create(context)");
    for (const dep of Array.isArray(ex.dependencies) ? ex.dependencies : []) {
      if (!byId.has(dep)) throw new Reject("域 " + rec.id + " 依赖了未登记的组：" + String(dep));
    }
    cand.exports = ex;
    if (prepared) prepared();
    cand.inst = ex.create(ctx);
    if (!cand.inst || typeof cand.inst.activate !== "function") throw new Reject("域 " + rec.id + " 的实例缺少 activate(scope)");
    if (cand.inst.prepare) cand.inst.prepare();
    return cand;
  }
  /* 同步抛错也折成拒绝的 Promise，交给有界等待统一结算。 */
  function guarded(fn) { try { return Promise.resolve(fn()); } catch (e) { return Promise.reject(e); } }
  const healthOf = (inst) => {
    const h = inst.health ? inst.health() : null;
    return !h || h.ok !== false ? { ok: true } : { ok: false, detail: redact(h.detail === undefined ? "" : h.detail) };
  };
  /* 切换：导入白名单状态（版本一致才导）→ 在门控关闭的作用域上 activate → 换指针 → 放行。 */
  function switchTo(rec, cand, prev) {
    if (cand.inst.importState && prev && prev.stateVersion === cand.exports.stateVersion) cand.inst.importState(prev);
    cand.scope._arm();
    cand.inst.activate(cand.scope);
    cand.gen = ++rec.genCounter;   // 各组的代际号只增不减；没走到切换的候选不占号
    rec.active = cand;
    cand.activeSince = Date.now();
    cand.scope._open();
  }
  /* 释放一代：实例自身的收尾在前，作用域兜底回收剩下的全部资源；返回残留计数（应全为 0）。 */
  function release(rec, gen, why) {
    gen.disposed = true;
    const errors = [];
    if (gen.inst && gen.inst.dispose) { try { gen.inst.dispose(why); } catch (e) { errors.push(e); } }
    errors.push(...gen.scope.dispose(why));
    if (errors.length) note(rec, "release:" + why, "域 " + rec.id + " 候选 " + gen.seq + " 释放时有步骤抛错（已忽略）：" + redact(errText(errors[0])));
    return gen.scope.counts();
  }
  function bootOne(rec) {
    let lastError = null;
    try {
      const files = scanCanonical(rec);
      const cand = { seq: ++seqCounter, gen: 0, transactionId: "boot-" + (env.identity ? env.identity().pid : 0) + "-" + Date.now().toString(36),
        source: "boot", files, snapshot: "memory-only" };
      cand.digest = digestOf(files);
      try {
        assemble(rec, cand);
        switchTo(rec, cand, null);
        const h = healthOf(cand.inst);
        if (!h.ok) throw new Reject("健康检查未通过：" + h.detail);
      } catch (e) {
        if (cand.scope) release(rec, cand, "boot-failed");
        rec.active = null;
        throw e;
      }
      cand.snapshot = persistSnapshot(rec, cand, rec.lastEpoch);
      rec.state = "ACTIVE";
      rec.disabledReason = "";
      return;
    } catch (e) { lastError = e; }
    const lkg = loadLastKnownGood(rec);
    if (!lkg) {
      rec.state = "DISABLED";
      rec.disabledReason = redact(errText(lastError));
      log("域 " + rec.id + " 未能装配，该功能停用（宿主照常运行）：" + rec.disabledReason);
      return;
    }
    try {
      const cand = { seq: ++seqCounter, gen: 0, transactionId: lkg.transactionId, source: "lkg", files: lkg.files, snapshot: "disk" };
      cand.digest = digestOf(cand.files);
      assemble(rec, cand);
      switchTo(rec, cand, null);
      const h = healthOf(cand.inst);
      if (!h.ok) throw new Reject("健康检查未通过：" + h.detail);
      rec.lastEpoch = lkg.epoch;
      rec.state = "ACTIVE";
      rec.disabledReason = "";
      rec.pending = { state: "RESTART_REQUIRED", transactionId: lkg.transactionId, reason: "规范路径不可用，正在使用上次可用快照" };
      log("域 " + rec.id + " 的规范路径不可用，已回退上次可用快照（第 " + cand.gen + " 代）：" + redact(errText(lastError)));
    } catch (e) {
      if (rec.active && rec.active.source === "lkg") release(rec, rec.active, "boot-failed");
      rec.active = null;
      rec.state = "DISABLED";
      rec.disabledReason = redact(errText(lastError)) + "；快照回退也失败：" + redact(errText(e));
      log("域 " + rec.id + " 未能装配，该功能停用（宿主照常运行）：" + rec.disabledReason);
    }
  }
  /* 记一条结论；结论（状态+事务号+原因）没变时返回 false，调用方据此决定要不要重写证据文件。 */
  function settle(rec, state, tx, reason, extra) {
    const prev = rec.lastOutcome;
    const next = Object.assign({ state, transactionId: tx, reason: redact(reason) }, extra || {});
    rec.lastOutcome = Object.assign({ at: Date.now() }, next);
    if (state !== "NO_CHANGE") note(rec, state + ":" + tx, "域 " + rec.id + " " + state + "（" + tx + "）" + (reason ? "：" + redact(reason) : ""));
    return !prev || prev.state !== next.state || prev.transactionId !== next.transactionId || prev.reason !== next.reason;
  }
  function setPending(rec, next) {
    const changed = JSON.stringify(rec.pending) !== JSON.stringify(next);
    rec.pending = next;
    return changed;
  }
  /* 用上次可用快照重建为新的一代（代际号只增不减）。 */
  function rebuildFromSnapshot(rec) {
    const lkg = loadLastKnownGood(rec);
    if (!lkg) return false;
    let cand = null;
    try {
      cand = { seq: ++seqCounter, gen: 0, transactionId: "rebuild." + lkg.transactionId, source: "rollback", files: lkg.files, snapshot: "disk" };
      cand.digest = digestOf(cand.files);
      assemble(rec, cand);
      switchTo(rec, cand, null);
      if (!healthOf(cand.inst).ok) throw new Reject("快照重建后健康检查未通过");
      rec.lastEpoch = Math.max(rec.lastEpoch, lkg.epoch);
      if (cand.inst.replay) cand.inst.replay(null);
      return true;
    } catch (e) {
      if (cand && cand.scope) release(rec, cand, "rebuild-failed");
      rec.active = null;
      return false;
    }
  }
  async function transact(rec, m, files) {
    const tx = m.transactionId, started = Date.now();
    const old = rec.active;
    const cand = { seq: ++seqCounter, gen: 0, transactionId: tx, source: m.source || "deploy", files, snapshot: "memory-only" };
    cand.digest = digestOf(files);
    let stage = "VALIDATING", prev = null, oldTouched = false;
    const prepared = () => { stage = "PREPARED"; rec.state = stage; };
    const finish = (state, reason, extra) => {
      rec.lastOutcome = Object.assign({ state, transactionId: tx, at: Date.now(), durationMs: Date.now() - started, stage, reason: redact(reason) }, extra || {});
    };
    rec.state = stage;
    try {
      assemble(rec, cand, prepared);
      if (env.isBusy && env.isBusy()) throw new Deferred("宿主忙（安装、更新、账号切换等事务进行中）");
      /* 装配后复核：准备期间规范路径不得变化（参与运行的是校验过的内存字节，这里防的是清单与磁盘脱节） */
      if (!sameAsManifest(scanCanonical(rec), m.files)) throw new Reject("装配期间规范路径文件被改写，放弃本事务");
      stage = "DRAINING"; rec.state = stage;
      if (old) {
        oldTouched = true;
        old.scope._quiesce();
        const q = await bounded(old.inst.quiesce ? guarded(() => old.inst.quiesce()) : null, rec.drainMs);
        if (rtState === TERMINAL) throw new Deferred("退出过程中不再切换代际", false);
        if (q.timeout) {
          /* 排水超时：缺省推迟；登记为 fence 的组（只读、无不可逆副作用）放行，旧代迟到回调被作用域与存活检查拦下 */
          if (rec.drainTimeout !== "fence") throw new Deferred("排水超时，旧代仍有在途操作");
          cand.oldFenced = true;
        } else if (q.error) {
          throw new Reject("旧代排水抛错：" + errText(q.error));
        }
        prev = old.inst.exportState ? old.inst.exportState() : null;
      }
      if (env.isBusy && env.isBusy()) throw new Deferred("排水期间宿主转入忙态");
      if (env.hotReloadAllowed && !env.hotReloadAllowed()) {   // 装配期间热更新被关掉：不切换，已部署的文件留给下次重启
        consume(rec, m);
        throw new Deferred("热更新已关闭（hot_reload=false），已部署待重启", false, { state: "DISABLED", reason: "热更关闭：文件已部署，重启后生效" });
      }
      stage = "SWITCHING"; rec.state = stage;
      switchTo(rec, cand, prev);
      stage = "VERIFYING"; rec.state = stage;
      const h = healthOf(cand.inst);
      if (!h.ok) throw new Reject("健康检查未通过：" + h.detail);
      stage = "ACTIVE"; rec.state = "ACTIVE";
      /* COMMIT：先落快照与 last-known-good，再销清单，最后释放旧代。 */
      cand.snapshot = persistSnapshot(rec, cand, m.epoch);
      rec.lastEpoch = m.epoch;
      consume(rec, m);
      rec.pending = null; rec.failedTx = null; rec.deferCount = 0; rec.deferTicks = 0;
      const remaining = old ? release(rec, old, "replaced") : null;
      finish("ACTIVE", "", { generation: cand.gen, oldResources: remaining });
      log("域 " + rec.id + " 已热加载为第 " + cand.gen + " 代（" + tx + "，" + (Date.now() - started) + "ms）");
      if (cand.inst.replay) {
        try { cand.inst.replay(prev); } catch (e) { note(rec, "replay", "域 " + rec.id + " 换代后的桥状态刷新抛错（已忽略）：" + redact(errText(e))); }
      }
      try { if (env.onCommitted) env.onCommitted(rec.id, publicGen(cand), publicGen(old)); } catch (e) { log("onCommitted 抛错（已忽略）：" + redact(errText(e))); }
      return "ACTIVE";
    } catch (e) {
      const kind = e && e.kind;
      const reason = redact(errText(e));
      if (rec.active === cand) rec.active = old;   // 撤回候选路由
      if (cand.scope && !cand.disposed) release(rec, cand, "discarded");
      if (rtState === TERMINAL) { rec.state = TERMINAL; return "ABORTED"; }
      if (kind === "defer") {
        if (oldTouched) { old.scope._reopen(); try { if (old.inst.resume) old.inst.resume(); } catch (e2) { } }
        rec.state = old ? "ACTIVE" : "DISABLED";
        rec.pending = Object.assign({ transactionId: tx, reason }, e.pending || { state: "DEFERRED_BUSY" });
        finish(e.pending ? e.pending.state : "DEFERRED_BUSY", reason);
        if (e.retry) { rec.deferCount++; rec.deferTicks = Math.min(8, Math.pow(2, rec.deferCount) - 1); }
        note(rec, "defer", "域 " + rec.id + " 暂缓热加载，旧代继续工作：" + reason);
        return "DEFERRED_BUSY";
      }
      consume(rec, m);
      rec.failedTx = tx;
      if (!oldTouched) {   // 候选在动旧代之前就被判不合格：旧代原样继续
        rec.state = old ? "ACTIVE" : "DISABLED";
        rec.pending = null;
        finish("REJECTED", reason);
        note(rec, "reject:" + tx, "域 " + rec.id + " 的候选被拒绝，旧代继续工作：" + reason);
        return "REJECTED";
      }
      rec.state = "ROLLING_BACK";
      let restored = false, how = "";
      if (old) {
        old.scope._reopen();
        try { if (old.inst.resume) old.inst.resume(); restored = healthOf(old.inst).ok; how = "resume"; } catch (e2) { restored = false; }
      }
      if (!restored) { how = "snapshot"; restored = rebuildFromSnapshot(rec); }
      if (restored) {
        rec.state = "ACTIVE";
        rec.pending = null;
        finish("ROLLED_BACK", reason, { restoredBy: how });
        note(rec, "rollback:" + tx, "域 " + rec.id + " 候选失败已回退（" + how + "），旧代继续工作：" + reason);
        return "ROLLED_BACK";
      }
      rec.active = null;
      rec.state = "DEGRADED";
      rec.disabledReason = "回退失败：" + reason;
      finish("ROLLBACK_FAILED", reason);
      note(rec, "degraded:" + tx, "域 " + rec.id + " 候选失败且回退未成功，该功能停用（宿主照常运行）：" + reason);
      return "ROLLBACK_FAILED";
    }
  }
  /* 例行扫描（复用内核热更节拍，由内核在 hot_reload 未关闭且窗口未全部隐藏时调用）：读清单、核字节、起事务。 */
  function scan() {
    if (!booted || rtState === TERMINAL) return;
    if (env.hotReloadAllowed && !env.hotReloadAllowed()) return;
    let dirty = false;
    for (const rec of recs) {
      if (rec.tx) continue;   // 在途事务：single-flight，后到的清单等下一拍
      if (rec.deferTicks > 0) { rec.deferTicks--; continue; }
      let files = null;
      try { files = scanCanonical(rec); } catch (e) { files = null; }
      rec.deployedDigest = files ? digestOf(files) : null;
      const ready = readManifest(rec);
      if (!ready) {
        const active = rec.active;
        const changed = !!active && (!files || digestOf(files) !== active.digest);
        if (setPending(rec, changed ? { state: "RESTART_REQUIRED", transactionId: null, reason: "规范路径文件已变化但没有就绪清单：手工覆盖不热加载" } : null)) dirty = true;
        continue;
      }
      if (ready.bad) {
        if (setPending(rec, { state: "WAITING_FILES", transactionId: null, reason: "就绪清单不可解析（等部署工具原子发布完成）" })) dirty = true;
        continue;
      }
      const m = ready.manifest;
      const bad = validateManifest(rec, m);
      const tx = m && typeof m.transactionId === "string" && TX_RE.test(m.transactionId) ? m.transactionId : "invalid";
      if (bad) {
        if (settle(rec, "REJECTED", tx, bad)) dirty = true;
        if (tx !== "invalid") consume(rec, { transactionId: tx });
        else { try { fs.unlinkSync(readyPath(rec)); } catch (e) { } }
        continue;
      }
      if (rec.seen.includes(tx) || rec.failedTx === tx) continue;   // 重复的 ready / 已处理过的同一事务
      if (!files) { if (settle(rec, "REJECTED", tx, "规范路径文件缺失或不可读")) dirty = true; consume(rec, m); continue; }
      if (!sameAsManifest(files, m.files)) {
        if (setPending(rec, { state: "WAITING_FILES", transactionId: tx, reason: "清单摘要与规范路径字节不一致（部署未写完或清单过期）" })) dirty = true;
        note(rec, "wait:" + tx, "域 " + rec.id + " 的就绪清单与规范路径字节不一致，等待部署完成（" + tx + "）");
        continue;
      }
      if (m.epoch <= rec.lastEpoch) {
        if (settle(rec, "REJECTED", tx, "清单 epoch 不大于已生效的 " + rec.lastEpoch + "（过期清单）")) dirty = true;
        consume(rec, m);
        continue;
      }
      if (rec.active && digestOf(files) === rec.active.digest) {   // 重复相同摘要：不重载
        rec.lastEpoch = m.epoch;
        consume(rec, m);
        setPending(rec, null);
        settle(rec, "NO_CHANGE", tx, "");
        dirty = true;
        continue;
      }
      dirty = true;
      rec.tx = transact(rec, m, files).then(
        (state) => { rec.tx = null; writeEvidence(); return state; },
        (e) => { rec.tx = null; writeEvidence(); log("域 " + rec.id + " 事务异常结束：" + redact(errText(e))); return "FAILED"; });
    }
    if (dirty) writeEvidence();
  }
  /* 等在途的换代事务结束（没有在途事务立即结束）：调用方刚 tick 过、要等各组的结论再决定后续动作时用。
   * （名字不叫 settle：上面记结论的 settle(rec, state, tx, reason) 与它同在一个函数作用域，同名会互相遮蔽。） */
  function awaitTransactions() {
    const running = recs.filter((rec) => rec.tx).map((rec) => rec.tx);
    return running.length ? Promise.all(running) : Promise.resolve([]);   // 没有在途事务：空结论表
  }
  /* 启动时清掉不属于任何登记组的就绪清单（上次运行的引导层登记过、这一版已移除的组；否则它永远不会被
   * 读取，一直躺在盘上）。只动文件名是组名形态、内容是本协议清单的文件，别的文件一律不碰。 */
  function sweepReady() {
    if (typeof fs.readdirSync !== "function") return;
    const dir = nodePath.join(genRoot, "ready");
    let names;
    try { names = fs.readdirSync(dir); } catch (e) { return; }
    for (const name of names) {
      if (!/^[a-z][a-z0-9-]*\.json$/.test(name) || byId.has(name.slice(0, -5))) continue;
      const abs = nodePath.join(dir, name);
      try {
        const m = JSON.parse(fs.readFileSync(abs, "utf8"));
        if (m && typeof m === "object" && m.schema === 1 && typeof m.group === "string") fs.unlinkSync(abs);
      } catch (e) { }
    }
  }
  const unavailable = (rec, id, method) => "主进程域 " + id + "." + method + " 不可用：" +
    (rec ? (rtState === TERMINAL ? "宿主正在退出" : (rec.state === "DEGRADED" ? rec.disabledReason : rec.state === "DISABLED" ? rec.disabledReason : "无在用代际")) : "组未登记");
  /* 把一次调用交给此刻的在用代。经路由进来的调用一律记为在用代的在途操作：域的 quiesce 返回
   * scope.idle() 即可等它们自然结束。 */
  function dispatch(rec, id, method, args) {
    if (rtState === TERMINAL) return Promise.reject(new Error(unavailable(rec, id, method)));
    const inst = rec && rec.active && !rec.active.disposed ? rec.active.inst : null;
    const fn = inst && inst.api ? inst.api[method] : undefined;
    if (typeof fn !== "function") return Promise.reject(new Error(unavailable(rec, id, method)));
    try {
      const p = Promise.resolve(fn.apply(inst.api, args || []));
      rec.active.scope.track(p);
      return p;
    } catch (e) { return Promise.reject(e); }
  }
  /* 稳定路由入口：恒转发给当前在用代；事务在途时等它结束（成功走新代，回退走旧代）。 */
  function invoke(id, method, args) {
    const rec = byId.get(id);
    return rec && rec.tx ? rec.tx.then(() => dispatch(rec, id, method, args), () => dispatch(rec, id, method, args)) : dispatch(rec, id, method, args);
  }
  /* 清理类路由（窗口销毁等）不等在途事务，立即交给此刻的在用代：排水中的旧代仍持有本域的在途表，
   * 排到事务之后才执行的话，已销毁窗口的查询会一直拖到排水时限。 */
  function invokeNow(id, method, args) {
    return dispatch(byId.get(id), id, method, args);
  }
  function callSync(id, method, args) {
    const rec = byId.get(id);
    const inst = rtState !== TERMINAL && rec && rec.active && !rec.active.disposed ? rec.active.inst : null;
    const fn = inst && inst.api ? inst.api[method] : undefined;
    if (typeof fn !== "function") throw new Error(unavailable(rec, id, method));
    return fn.apply(inst.api, args || []);
  }
  const runtime = {
    abi: ABI,
    runtimeInstanceId,
    boot() {
      if (!booted) { booted = true; for (const rec of recs) bootOne(rec); sweepReady(); writeEvidence(); }
      return evidence();
    },
    tick: scan,
    settleAll: awaitTransactions,
    shutdown() {
      if (rtState === TERMINAL) return;
      rtState = TERMINAL;
      for (const rec of recs) {
        if (rec.active && !rec.active.disposed) release(rec, rec.active, "shutdown");
        if (rec.state !== "DEGRADED" && rec.state !== "DISABLED") rec.state = TERMINAL;
      }
      writeEvidence();
    },
    invoke,
    invokeNow,
    callSync,
    status: (id) => { const rec = byId.get(id); if (!rec) throw new Error("组未登记：" + String(id)); return groupEvidence(rec); },
    /* 该组此刻有在用代且宿主未退出。内核的同步转发（callSync）据此先判「域不可用」，不必把域内抛错也当成不可用吞掉。 */
    ready: (id) => { const rec = byId.get(id); return rtState !== TERMINAL && !!(rec && rec.active && !rec.active.disposed); },
    evidence,
  };
  return runtime;
}

module.exports = { ABI, createMainRuntime, createScope, staticGuard, stripForScan };
