"use strict";
/* 主进程业务域 project-icons：项目自定义图标（issue #549）。原 inject-main.cjs 的常量块（含两行生成段：
 * ZUPICO_ICON_KEYS / ZUPICO_EMOJI_VALUES 由生成脚本整行替换）与存储、锁协议、请求处理器，由
 * main-supervisor.cjs 按代际装配、经 ready 清单热换。持久状态全在运行目录 project-icons.json；域内状态只有
 * 串行写队列，没有需要跨代交接的东西。
 * 换代：排水等已受理的写走完锁内读改写（含至多 4 秒的等锁，上限 4.5 秒，超时推迟换代——写不能被打断，
 * 否则本进程留下的锁要等别的进程按残留接管）。
 * 等锁定时器绑定的是作用域的操作定时器（opTimeout）：属于已受理的写，排水期照常重试。
 * 下方实现逐字节取自内核，差异只有：文末补模块导出。 */
const { LOG, fs, path, opTimeout: setTimeout, scope, deps: { HERE, webContents, isMainWindowState, isLocalHostPage, deliverPluginRequest } } = __zusageBind(module);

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

module.exports = { id: "project-icons", abi: 1, dependencies: [], stateVersion: 1,
  create() {
    return {
      activate() { },
      health() { return typeof ZUPICO_FILE === "string" && typeof fs.readFileSync === "function" ? { ok: true } : { ok: false, detail: "project icons wiring missing" }; },
      quiesce() { return scope.idle(); },   // 排水：经路由受理的写在处理器里等到写队列走完才结算
      api: { handleProjectIconsRequest },
    };
  },
};
