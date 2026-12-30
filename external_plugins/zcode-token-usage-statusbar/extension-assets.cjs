"use strict";
/* 会话资源中心 · 扩展挂载模块（P2 唤起与绑定，specs/session-assets-invoke.md §5；P3 工具层增量，
 * specs/session-assets-ui.md §4；P4 文件动作，specs/session-assets-actions.md）。
 * 职责：视图 session-assets 的注册与启动器可见性、运行目录 assets-req/ack 瞬态文件的接收与应答、
 * 原生 sessions 门面的权威校验（总纲 §4）、实例绑定与撤销、按绑定实例一对一的
 * assets_query.py serve worker 生命周期（SA-10）、视图工具层（§5.10）：快照与透传、
 * 手动选择范围（进程内句柄表的不透明令牌）、内容转发（thumbnail/preview）、授权重试、扫描推进泵、
 * 文件动作（P4）：主桥能力探测（ping 票据三态）、四个动作工具的一次性票据、动作账本与结果处理、
 * 附件的暂存落盘与清理、换绑 / 关闭时的作废；宿主内的会话级导航（assets_open_session，经
 * ctx.sessions.openSession，总纲 §7 / 宿主事实 §8）。
 * 失败边界：任何异常吞在本模块内 →「模块禁用 + 原因」，activate()/deactivate() 绝不向外抛
 * （与行情挂载模块同款，分册 §5.1）；deactivate 同步、幂等、≤300 毫秒；
 * 工具处理器任何路径都不抛（宿主把 throw 包成 isError 文本，页面识别不了，一律回结构化结果）。
 * 隐私纪律：日志只记 requestId 与错误码 / 原因码，绝不记路径、标题、成员与 scope 字段
 * （workspaceKey 在本机就是工作目录路径）；定位符、令牌的工作区键、票据与暂存路径只存在于
 * worker、句柄表与本模块内存，不进任何应答、通知与日志。 */

const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const STATE_URI = "ui://zusage/session-assets/state";
const VIEW_ID = "session-assets";
const LAUNCHER_ITEM_ID = "session-assets";
const HOST_BRIDGE_MARKER = "inject-main.cjs";   // Zero-Patch 判定：与 extension-main writeExtStatus 同款
const CONFIG_FILE = "config.json";
const WORKER_SCRIPT = "assets_query.py";

/* ---------- 瞬态文件族（分册 §1）：文件名是协议的一部分，读取方按严格正则筛 ---------- */
const REQ_RE = /^assets-req-(\d{12})-([0-9a-f]{32})\.json$/;
const ACK_RE = /^assets-ack-([0-9a-f]{32})\.json$/;
const REQ_PREFIX = "assets-req-";
const ACK_PREFIX = "assets-ack-";
const TICKET_PREFIX = "assets-ticket-";
const RESULT_PREFIX = "assets-result-";
const FAMILY_PREFIXES = [REQ_PREFIX, ACK_PREFIX, TICKET_PREFIX, RESULT_PREFIX];
const REQ_TTL_MS = 15000;
const ACK_TTL_MS = 60000;
const RESULT_TTL_MS = 60000;
const MAX_REQS = 32;
const MAX_ACKS = 64;
/* createdAt 允许比当前时刻晚 5 秒（分册 §5.4：不晚于当前时刻 5 秒以上才算有效） */
const CREATED_AT_SLACK_MS = 5000;
const WINDOW_KEY_MAX = 64;
const ACK_POLL_MS = 10000;   // 自建监听的兜底轮询周期（与 ext-open-request 同款；有共享事件源时不再自建）

/* ---------- 身份与校验（总纲 §4；与主桥 assets-open 的形状校验同源） ---------- */
const SESSION_ID_RE = /^(?:sess|session)_[A-Za-z0-9._-]{1,120}$/;
const PROJECT_ID_MAX = 200;
const WORKSPACE_KEY_MAX = 4096;
const SCOPE_SERIALIZED_MAX = 2 * 1024;
const SCOPE_KEYS = ["kind", "host", "hostId", "projectId", "sessionId", "workspaceKey"];
/* 展示标签清洗时剥掉的字符：控制字符、零宽 / 双向标记、行 / 段分隔符与代理项。只用于 sanitizeText */
const BAD_CHARS_RE = /[\u0000-\u001f\u007f\u200b\u200e\u200f\u2028\u2029\ud800-\udfff]/g;
/* scope 字符串的拒收字符：控制字符与代理项，与主桥 assets-open、渲染端行身份同一口径（分册 §4.2）。
 * 不带 g 标志：带 g 的正则用 test() 会记住 lastIndex，交替调用会漏判 */
const SCOPE_BAD_CHARS_RE = /[\u0000-\u001f\u007f\ud800-\udfff]/;

/* ---------- 门面翻页与成员上限（数据分册 §4：成员 ≤20000；单页 200 → 翻页上限由此派生） ---------- */
const LIST_SESSIONS_LIMIT = 200;
const MEMBER_MAX = 20000;
const LIST_PAGES_MAX = MEMBER_MAX / LIST_SESSIONS_LIMIT;
const LABEL_MAX = 512;
const STATUS_MAX = 64;

/* ---------- worker（SA-10）：候选链、空闲退出、单次调用总超时、并发 ≤2 ---------- */
const IDLE_EXIT_MS = 5 * 60 * 1000;
const CALL_TIMEOUT_MS = 10000;   // 数据分册 §9 的单成员预算（5s）之上再加一个总超时
const PING_TIMEOUT_MS = 5000;
const WORKER_CONCURRENCY = 2;
const GEN_MAX = 2147483647;      // worker 协议的代际上限（数据分册 §3）
const PROCESSED_MAX = 256;       // 已处理 requestId 的有界集合
/* failed 应答的 error 只取总纲 §8 的错误码全集——主桥按同一张表校验应答，表外的码一律当「没有应答」：等满
 * 有界等待才回 timeout，提示跟着错、应答文件也没被读走（把视图状态名 permission-denied 写进应答就会这样，
 * 真机 4.1.2 实测）。授权未授予或被拒在 §8 里是 denied；permission-denied 只是 §8 的视图状态名。 */
const ACK_ERROR_CODES = new Set(["scope_unbound", "scope_mismatch", "stale_generation", "denied", "remote_unsupported",
  "schema_unsupported", "artifact_missing", "local_missing", "changed", "unsupported_mime", "too_large", "busy",
  "timeout", "cancelled", "unavailable", "navigation_unsupported", "ambiguous_instance", "binding_unverified",
  "multi_window", "expired", "invalid_input"]);

const NOTIFY_DEBOUNCE_MS = 30;
/* capabilities（分册 §5.10、动作分册 §7）：P3 起预览与手动选择可用；P4 起 actions 按主桥探测状态给出
 * （只在探测成功时为真），不再用模块级冻结常量 */

/* ---------- P3 工具层增量（界面分册 §4） ---------- */
/* 进程内句柄表（§4.2）：令牌与游标都是 128 位随机数的十六进制 id，本身不含任何标识；
 * 页位置、项目 id、会话 id 与工作区键只存在表里。表满先清过期项，仍满淘汰最旧。 */
const HANDLE_TTL_MS = 10 * 60 * 1000;
const HANDLE_MAX = 1000;
const HANDLE_ID_RE = /^[0-9a-f]{32}$/;
const TARGETS_PAGE_MAX = 60;
/* content 在途上限（§4.4）：超出回 busy（页面自己也会限流，这是兜底） */
const THUMBNAIL_INFLIGHT_MAX = 3;
const PREVIEW_INFLIGHT_MAX = 1;
const PREVIEW_MODES = new Set(["image", "text", "metadata"]);
/* content 失败回包的 state 与 reason 只能是数据分册 §7 / §3 列出的，其余归一成 unavailable / 剔除 */
const CONTENT_ERROR_CODES = new Set(["unsupported_mime", "too_large", "artifact_missing", "denied", "unavailable"]);
const CONTENT_ERROR_REASONS = new Set([
  "database_not_found", "database_locked", "database_error", "io_error", "internal_error", "not_authorized",
  "part_unavailable", "no_copy", "no_embedded_preview", "reference_only", "read_failed", "placeholder",
  "invalid_data_url", "invalid_uri", "no_artifact_root", "ambiguous_entry", "not_regular_file", "changed",
  "relative_path", "unc_path", "device_path", "unresolvable_path",
  "deny_host_data", "deny_sensitive_dir", "deny_sensitive_file", "deny_device_dir", "outside_root",
  "mime_mismatch", "not_image", "not_text", "unknown_image_format", "invalid_dimensions",
  "too_large", "artifact_missing", "session_mismatch",
]);
/* locator 失败的 reason 白名单：数据分册 §3 的静态标记（content 不回 local_missing / 代际类标记，
 * 动作的定位符会回，页面要按 §9 映射出具体文案） */
const ACTION_LOCATOR_REASONS = new Set([...CONTENT_ERROR_REASONS, "local_missing", "generation_mismatch",
  "unknown_asset", "unknown_reference"]);
/* worker 应答一行可达约 28 MiB（原图 20 MiB 的 base64）：读取侧按「上限 + 1 字节」有界缓冲，超限不无限累积 */
const WORKER_LINE_MAX_BYTES = 28 * 1024 * 1024 + 1;
/* 扫描推进泵（§4.7）：worker 每次被调用只推进一片，没人调用扫描就停住；推进由扩展进程负责 */
const PUMP_INTERVAL_MS = 40;
const PUMP_NOTIFY_MIN_MS = 1000;   // 推进期间「已发现资源数」变化的通知至多每秒一次

/* ---------- P4 文件动作（动作分册 §4 / §5.6 / §6 / §7 / §8） ---------- */
const TICKET_RE = /^assets-ticket-([0-9a-f]{32})\.json$/;
const RESULT_RE = /^assets-result-([0-9a-f]{32})\.json$/;
const TICKET_TTL_MS = 60000;      // 票据有效期 60 秒，单次有效（动作分册 §4）
const TICKET_MAX_BYTES = 4 * 1024;   // 票据大小 ≤ 4 KiB
/* 可执行 / 脚本后缀表（动作分册 §5.6：宿主清单逐字照搬，Windows 另加 py / pyw；只在 process.platform 对应的表里查）。
 * 主进程留同一张表（契约用例核对两处逐字相同），写票据之前这里先拒一次。 */
const ASSETS_EXEC_EXTENSIONS = Object.freeze({
  darwin: Object.freeze(["app", "command", "tool", "terminal", "scpt", "scptd", "applescript", "workflow",
    "action", "pkg", "mpkg", "fileloc", "inetloc", "webloc", "mobileconfig", "jar", "osax", "prefpane"]),
  win32: Object.freeze(["exe", "com", "bat", "cmd", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh",
    "hta", "lnk", "url", "scr", "pif", "msi", "msp", "reg", "cpl", "inf", "appref-ms", "settingcontent-ms", "jar", "py", "pyw"]),
  linux: Object.freeze(["desktop", "sh", "run", "appimage", "jar"]),
});
/* 结果文件的状态与字段集合（动作分册 §4 / §5.5）：error 在总纲 §8 码表内，reason 只能是本分册 §5.5 的标记 */
const RESULT_STATES = new Set(["succeeded", "cancelled", "failed"]);
const RESULT_KEYS = new Set(["v", "ticket", "state", "error", "reason", "at"]);
const RESULT_REASONS = new Set(["bad_ticket", "ticket_ttl", "replayed", "disabled", "invalid_path", "outside_staging",
  "deny_list", "not_regular_file", "size_mismatch", "executable_file", "no_original_file", "unsafe_destination",
  "same_file", "write_failed", "open_failed", "internal"]);
/* ---------- 会话导航（总纲 §7 工具表 assets_open_session；宿主事实 §8） ----------
 * refId 是 worker 铸的不透明 id（数据分册 §5.6：HMAC-SHA256 截断的 32 位十六进制 + 种类前缀 r）。
 * worker 协议没有「按 refId 查引用」的 op（数据分册 §3），扩展进程在透传 references 应答时把
 * refId → sessionId 登记进实例内的有界映射，assets_open_session 只认这里登记过的引用。 */
const REF_ID_RE = /^r[0-9a-f]{32}$/;
const REF_INDEX_MAX = 1024;
/* 动作账本与在途上限（动作分册 §8）：每实例在途 ≤4；待定超过 65 秒（另存为以外）按 failed/timeout 结算；
 * 删除只发生在账本清扫：定稿 10 分钟后删，待定的另存为等 60 分钟、其余 10 分钟（状态查询不删条目） */
const ACTION_INFLIGHT_MAX = 4;
const ACTION_SETTLE_MS = 65000;
const ACTION_LEDGER_MS = 10 * 60 * 1000;
const ACTION_PING_MISSES_MAX = 3;   // 连续 3 次快照没有等到 ping 结果 → stale（动作分册 §7）
/* 暂存文件（动作分册 §6）：打开的暂存保留至多 8 份、60 分钟；清理只在「新建暂存」「激活」「关闭」三个时机做 */
const STAGING_DIR_NAME = "assets-staging";
const STAGING_KEEP_MAX = 8;
const STAGING_OPEN_TTL_MS = 60 * 60 * 1000;
const SUGGESTED_NAME_MAX = 120;   // 票据与暂存的文件名上限（动作分册 §4 / §6）

function defaultRuntimeDir() {
  return process.env.ZUSAGE_PLUGIN_RUNTIME || path.join(os.homedir(), ".zcode", "zcode-token-usage-statusbar");
}

/* ---------- 通用小工具 ---------- */
function readJsonSafe(filePath) {
  try {
    // 带字节序标记的 JSON 直接 parse 会整份读成 null：与 extension-main 同款先去掉开头的 U+FEFF
    return JSON.parse(fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

function errCode(code, reason) {
  const e = new Error(code);
  e.code = code;
  if (reason) e.reason = reason;
  return e;
}

/* 应答里的错误码：表外的（含 undefined）一律降为 unavailable——宁可提示不可用，也不写一份主桥不认的应答 */
function ackErrorCode(code) {
  return typeof code === "string" && ACK_ERROR_CODES.has(code) ? code : "unavailable";
}

/* 同目录临时文件 + rename 原子替换（行情挂载同款）；临时文件名以 "." 开头，
 * 不匹配任何一族文件名正则，读取方永远不会把它当协议文件。 */
function atomicWriteText(dir, name, text) {
  const dst = path.join(dir, name);
  const tmp = path.join(dir, "." + name + ".tmp." + process.pid + "." + Date.now());
  fs.writeFileSync(tmp, text, "utf8");
  try {
    fs.renameSync(tmp, dst);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
}

function sanitizeText(raw, max) {
  if (typeof raw !== "string") return "";
  return raw.replace(BAD_CHARS_RE, "").replace(/\s+/g, " ").trim().slice(0, max);
}

function hasBadChars(s) {
  return SCOPE_BAD_CHARS_RE.test(s);
}

/* ---------- 开关（分册 §2.1）：严格等于 true 才启用，缺省 / false / 非布尔一律关闭 ---------- */
function enabledFromConfig(cfg) {
  return Boolean(cfg && typeof cfg === "object" && cfg.session_assets_enabled === true);
}

/* ---------- 请求文件包络校验（分册 §5.4 第 2 步） ----------
 * 返回 null（合法）或 "malformed"。scope 的形状另由 validateScopeShape 把关。 */
function validateRequestEnvelope(req, seq, requestId) {
  if (!req || typeof req !== "object" || Array.isArray(req)) return "malformed";
  if (req.v !== 1) return "malformed";
  if (req.requestId !== requestId) return "malformed";
  // seq 在线上是主桥写的 12 位零填充串（分册 §4.3）；给整数的写入方也认：数值必须等于文件名那一段
  const seqOk = (Number.isInteger(req.seq) && req.seq === seq) ||
    (typeof req.seq === "string" && /^\d{12}$/.test(req.seq) && parseInt(req.seq, 10) === seq);
  if (!seqOk) return "malformed";
  if (typeof req.createdAt !== "number" || !Number.isFinite(req.createdAt)) return "malformed";
  if (req.createdAt > Date.now() + CREATED_AT_SLACK_MS) return "malformed";
  if (!Number.isInteger(req.ttlMs) || req.ttlMs < 1 || req.ttlMs > 60000) return "malformed";
  if (typeof req.windowKey !== "string" || req.windowKey.length < 1 || req.windowKey.length > WINDOW_KEY_MAX) return "malformed";
  if (req.scope !== null && (typeof req.scope !== "object" || Array.isArray(req.scope))) return "malformed";
  if (req.scope === null && typeof req.revokeOf !== "string") return "malformed";   // 撤销请求必须带 revokeOf
  return null;
}

/* ---------- scope 形状（总纲 §4.2 同一道门的镜像：主桥已校验，这里对文件边界重做一遍） ---------- */
function validateScopeShape(scope) {
  if (!scope || typeof scope !== "object" || Array.isArray(scope)) return false;
  const keys = Object.keys(scope);
  if (keys.some((k) => !SCOPE_KEYS.includes(k))) return false;
  for (const k of keys) if (typeof scope[k] !== "string") return false;
  if (scope.kind !== "project" && scope.kind !== "session") return false;
  if (scope.host !== "zcode" || scope.hostId !== "local") return false;
  if (scope.kind === "project") {
    if (scope.sessionId !== undefined || scope.workspaceKey !== undefined) return false;
    const pid = scope.projectId;
    if (typeof pid !== "string" || pid.length < 1 || pid.length > PROJECT_ID_MAX || hasBadChars(pid)) return false;
  } else {
    if (scope.projectId !== undefined) return false;
    if (!SESSION_ID_RE.test(scope.sessionId || "")) return false;
    const wk = scope.workspaceKey;
    if (typeof wk !== "string" || wk.length < 1 || wk.length > WORKSPACE_KEY_MAX || hasBadChars(wk)) return false;
  }
  try {
    if (JSON.stringify(scope).length > SCOPE_SERIALIZED_MAX) return false;
  } catch {
    return false;
  }
  return true;
}

/* ---------- 本机判定（分册 §5.5：sourceServerId 缺席或等于 "local"；kind 恒 app） ---------- */
function isLocalAppRef(ref) {
  if (!ref || typeof ref !== "object") return false;
  if (ref.kind !== "app") return false;
  const srv = ref.sourceServerId;
  return srv === undefined || srv === null || srv === "local";
}

/* ---------- 门面错误 → 错误码（分册 §5.5） ---------- */
function facadeErrorCode(err) {
  const code = err && err.code;
  if (code === "not-granted" || code === "permission-denied") return "denied";
  if (code === "forbidden" || code === "invalid-input") return "scope_mismatch";
  return "unavailable";   // host-unavailable 与其它一律 unavailable
}

/* worker 的 invalid_input 是协议层错误，不进页面（总纲 §8）；其余原样透传 */
function workerErrorCode(err) {
  const code = err && err.code;
  if (code === "invalid_input") return "unavailable";
  return typeof code === "string" && code ? code : "unavailable";
}

/* ping 应答的 py 版本 ≥3.8（分册 §5.9；sqlite3 由 assets_query 的 import 链自证） */
function interpreterVersionOk(py) {
  const m = typeof py === "string" ? /^(\d+)\.(\d+)$/.exec(py) : null;
  if (!m) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return major > 3 || (major === 3 && minor >= 8);
}

/* ---------- P4 纯函数（动作分册 §5.6 / §4） ---------- */
/* 可执行 / 脚本后缀判定：NFKC 归一、转小写、去掉结尾的点与空格（与主进程同一套取法，§5.6）后只在 process.platform
 * 对应的那张表里查（别平台表里的后缀在本平台不命中）。对真实文件路径与 suggestedName 各查一次。 */
function isExecName(p) {
  if (typeof p !== "string" || !p) return false;
  const base = (p.normalize("NFKC").toLowerCase().replace(/[\\/]/g, "/").split("/").pop() || "").replace(/[. ]+$/, "");
  const dot = base.lastIndexOf(".");
  if (dot < 0) return false;   // 没有扩展名：不命中
  const table = ASSETS_EXEC_EXTENSIONS[process.platform] || [];
  return table.includes(base.slice(dot + 1));
}

/* suggestedName 再收紧一次（动作分册 §6）：只取基本文件名（去两侧路径分隔符）、剥控制字符与代理项、
 * ≤120 个码元、不是 "." / ".." ；收紧后不可用回 null（调用方按「定位不到可用目标」收口）。 */
function tightenName(raw) {
  if (typeof raw !== "string") return null;
  let name = raw.replace(/[\\/]/g, "/").split("/").pop() || "";
  name = name.replace(BAD_CHARS_RE, "_").replace(/:/g, "_").slice(0, SUGGESTED_NAME_MAX);   // 冒号：Windows 盘符 / ADS 语法，与控制字符同等处理
  if (!name || name === "." || name === "..") return null;
  return name;
}

/* 引用路径写进票据时的分隔符方言（动作分册 §4：path 须「规范化后与自身逐字相同」，主进程按本平台的 path 实现
 * 校验）。数据层 locator 给的 win 形态是跨平台规范形——盘符 + 正斜杠（数据分册 §7.3）；Windows 主进程用
 * path.win32 规范化会把正斜杠折成反斜杠，与自身不等即 invalid_path，引用类的打开 / 定位 / 复制路径整类被拒
 * （每日巡检 WDA-119）。扩展进程是票据的生产方，由它把这种形态换成本平台的原生分隔符：只认「盘符 + 正斜杠」、
 * 只动分隔符——别的字符一个不碰（备用数据流的冒号原样留着，照样过不了主进程的形状门），不是这种形态的输入
 * （POSIX 绝对路径、UNC、设备命名空间、盘符相对）一个字符都不动，交给主进程的形状规则去拒。 */
function ticketPathForm(p) {
  if (process.platform !== "win32" || typeof p !== "string" || !/^[A-Za-z]:\//.test(p)) return p;
  return p.replace(/\//g, "\\");
}

/* 结果文件的形状校验（动作分册 §4）：v、ticket 与文件名一致、state ∈ 三态、error 在总纲 §8 码表内
 * （failed 必带）、reason 是 §5.5 的短标记且只跟 error 同在；畸形结果删除并忽略。 */
function validResultShape(payload, ticket) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const keys = Object.keys(payload);
  if (keys.some((k) => !RESULT_KEYS.has(k))) return false;
  if (payload.v !== 1) return false;
  if (payload.ticket !== ticket || !/^[0-9a-f]{32}$/.test(String(payload.ticket))) return false;
  if (!RESULT_STATES.has(payload.state)) return false;
  if (payload.at !== undefined && typeof payload.at !== "number") return false;
  const hasError = payload.error !== undefined;
  const hasReason = payload.reason !== undefined;
  if (payload.state === "failed") {
    if (!hasError || typeof payload.error !== "string" || !ACK_ERROR_CODES.has(payload.error)) return false;
    if (hasReason && (typeof payload.reason !== "string" || !RESULT_REASONS.has(payload.reason))) return false;
    return true;
  }
  return !hasError && !hasReason;
}

/* ---------- createAssetsMount(ctx, deps) ----------
 * deps（全部可选，测试注入面）：runtimeDir、onRuntimeDirEvent、onStatusChange、pythonCandidates、
 * spawnWorker、isSessionsGranted、idleExitMs、callTimeoutMs、pingTimeoutMs。生产路径由入口传入 onRuntimeDirEvent（宿主共享
 * 事件源）、onStatusChange、runtimeDir 与 pythonCandidates（入口导出的候选链函数，见 candidateChain）；
 * 没传候选链时才从 ./extension-main.cjs 的导出取（激活时才 require：extension-main 挂载本模块在 activate
 * 内惰性 require，此刻它已完整加载；测试直起本模块时同样安全——它顶层只有定义）。 */
function createAssetsMount(ctx, deps) {
  const d = deps || {};
  const runtimeDir = d.runtimeDir || defaultRuntimeDir();
  const pluginPath = (ctx.extension && ctx.extension.path) || "";
  const log = ctx.log || { info() {}, warn() {}, error() {} };
  const now = () => Date.now();
  let pythonCandidates = d.pythonCandidates || null;   // 入口导出的同款函数，或测试直接给的数组
  const spawnFn = d.spawnWorker || spawn;
  const idleExitMs = Number.isFinite(d.idleExitMs) ? d.idleExitMs : IDLE_EXIT_MS;
  const callTimeoutMs = Number.isFinite(d.callTimeoutMs) ? d.callTimeoutMs : CALL_TIMEOUT_MS;
  const pumpIntervalMs = Number.isFinite(d.pumpIntervalMs) && d.pumpIntervalMs >= 0 ? d.pumpIntervalMs : PUMP_INTERVAL_MS;
  const pumpNotifyMinMs = Number.isFinite(d.pumpNotifyMinMs) && d.pumpNotifyMinMs >= 0 ? d.pumpNotifyMinMs : PUMP_NOTIFY_MIN_MS;
  // ping 预算（默认 5s）与 idleExitMs / callTimeoutMs 同款可注入：慢机器（macos-13 Intel runner 实证）
  // 冷启动一次候选可能超过 5s，真子进程用例按环境放宽，生产行为不变。
  const pingTimeoutMs = Number.isFinite(d.pingTimeoutMs) ? d.pingTimeoutMs : PING_TIMEOUT_MS;
  const isSessionsGranted = typeof d.isSessionsGranted === "function" ? d.isSessionsGranted : null;

  /* ---------- 状态 ---------- */
  let activated = false;
  let deactivated = false;
  let state = "inactive";
  let unsupportedReason = null;
  let enabled = false;
  let viewRegistered = false;
  let zeroPatch = false;
  /* 主桥能力探测（动作分册 §7）：不能靠「运行目录里有没有主桥文件」推断——插件更新后文件是新的、
   * 宿主里跑着的还是旧主进程（冷文件要完全重启才换代），那时票据写了没人赎回。做法是一次 ping 往返。 */
  let bridgeState = "unknown";   // zero | unknown | probing | ok | stale
  let probeTicket = null;        // 当前在等的 ping 票据号
  let probeMisses = 0;           // probing 起没有等到结果的快照计数
  let grantDenied = false;
  let genCounter = 0;
  const instances = new Map();     // instanceId → 实例记录（§5.7）
  const handleTable = new Map();   // targets/select_scope 的令牌与游标（§4.2）：进程内存，换代即整体废弃
  const pending = new Map();       // windowKey → { req, validated, expiresAt }
  const processedIds = new Set();  // 已处理 requestId（有界）
  const disposables = [];
  const diagCounts = {};
  const workerProxies = new Set(); // 全部存活 worker（停用时统一收口）

  let unsubRuntimeEvents = null;
  let ownWatcher = null;
  let ownPollTimer = null;
  let notifyTimer = null;
  let configDebounce = null;
  let reqDebounce = null;
  let lastWatcherErrorPollAt = 0;
  let processingChain = Promise.resolve();

  const configPath = path.join(runtimeDir, CONFIG_FILE);
  const workerScriptPath = pluginPath ? path.join(pluginPath, WORKER_SCRIPT) : "";

  function diag(key) {
    diagCounts[key] = (diagCounts[key] || 0) + 1;
  }

  /* 候选链：入口把它自己 CLI 调用的那条候选链函数原样传入——每次启动 worker 时才调用（之后改了 python_path
   * 也读得到），入参是运行目录；测试可以直接给数组。都没给时才从 extension-main 的导出取（惰性 require
   * 避免顶层环）。真机首验抓到过两侧形状对不上：入口传函数、这里按数组遍历，启动 worker 时抛
   * TypeError: cands is not iterable（未处理拒绝），视图页永远停在加载态，而两侧各自的测试都是绿的。
   * 所以这里对形状归一：函数就调用、数组就用，拿不到「数组的数组」就用平台缺省链，永不抛出。 */
  function candidateChain() {
    let chain = null;
    try {
      if (pythonCandidates === null || pythonCandidates === undefined) {
        const main = require("./extension-main.cjs");
        chain = typeof main.pythonCandidates === "function" ? main.pythonCandidates(runtimeDir) : main.pythonCandidates;
      } else {
        chain = typeof pythonCandidates === "function" ? pythonCandidates(runtimeDir) : pythonCandidates;
      }
    } catch { chain = null; }
    if (!Array.isArray(chain)) {
      chain = process.platform === "win32"
        ? [["zcode-python"], ["python"], ["python3"], ["py", "-3"]]
        : [["zcode-python"], ["python3"], ["python"]];
    }
    return chain;
  }

  /* ---------- 通知合并（30ms 去抖，行情挂载同款） ---------- */
  function scheduleNotify() {
    if (deactivated || notifyTimer) return;
    notifyTimer = setTimeout(() => {
      notifyTimer = null;
      for (const rec of instances.values()) {
        if (rec.view && typeof rec.view.notify === "function") {
          try { rec.view.notify(STATE_URI); } catch { /* ignore */ }
        }
      }
    }, NOTIFY_DEBOUNCE_MS);
    if (typeof notifyTimer.unref === "function") notifyTimer.unref();
  }

  /* ---------- 清理与容量（分册 §5.11） ---------- */
  function cleanupAllFamilies() {
    // 启动时删除上一代留下的四族文件：都早于本次激活，一律视为过期，不重放
    let names;
    try { names = fs.readdirSync(runtimeDir); } catch { return; }
    for (const name of names) {
      if (!FAMILY_PREFIXES.some((p) => name.startsWith(p))) continue;
      if (name.startsWith(".")) continue;   // 写入方的临时文件不是协议文件，但也不归本模块清
      try { fs.unlinkSync(path.join(runtimeDir, name)); } catch { /* ignore */ }
    }
  }

  function sweepTransientFiles() {
    // 每轮处理顺带：过期请求（ttl ≤60s，mtime 年龄超 60s 必然过期）与过期结果（60s）。
    // 应答与票据由主进程读走并在它的节拍里清理，本模块只管容量判定（写应答前）。
    let names;
    try { names = fs.readdirSync(runtimeDir); } catch { return; }
    const t = now();
    for (const name of names) {
      let expired = false;
      if (REQ_RE.test(name)) {
        try {
          const st = fs.statSync(path.join(runtimeDir, name));
          expired = t - st.mtimeMs > REQ_TTL_MS + CREATED_AT_SLACK_MS;
        } catch { /* 刚被并发删掉：忽略 */ }
      } else if (name.startsWith(RESULT_PREFIX) && name.endsWith(".json")) {
        try {
          const st = fs.statSync(path.join(runtimeDir, name));
          expired = t - st.mtimeMs > RESULT_TTL_MS;
        } catch { /* ignore */ }
      } else {
        continue;
      }
      if (expired) {
        try { fs.unlinkSync(path.join(runtimeDir, name)); } catch { /* ignore */ }
      }
    }
  }

  /* 写应答前的容量判定（分册 §5.11：满时只逐出已过期的；未过期的已满 → 停止写出） */
  function ackCapacityHasRoom() {
    let names;
    try { names = fs.readdirSync(runtimeDir); } catch { return false; }
    const acks = names.filter((n) => ACK_RE.test(n));
    if (acks.length < MAX_ACKS) return true;
    const t = now();
    let live = 0;
    for (const name of acks) {
      let expired = true;
      try {
        const st = fs.statSync(path.join(runtimeDir, name));
        expired = t - st.mtimeMs > ACK_TTL_MS;
      } catch { expired = true; }
      if (expired) {
        try { fs.unlinkSync(path.join(runtimeDir, name)); } catch { /* ignore */ }
      } else {
        live += 1;
      }
    }
    return live < MAX_ACKS;
  }

  /* ---------- 应答（分册 §5.8）：一次性最终记录，写出后不改写；过期不写；关闭时不写 ---------- */
  function writeAck(req, stateName, instanceId, error, opts) {
    if (!req) return false;
    const gates = !(opts && opts.ignoreGates);
    if (gates && (deactivated || !enabled)) return false;
    const t = now();
    if (typeof req.createdAt === "number" && typeof req.ttlMs === "number" && req.createdAt + req.ttlMs < t) {
      return false;   // 请求已过期：主进程等不到应答自然回 timeout
    }
    const ackPath = path.join(runtimeDir, ACK_PREFIX + req.requestId + ".json");
    try {
      if (fs.existsSync(ackPath)) return false;   // 一次性：已写出过就不改写
    } catch { /* ignore */ }
    if (!ackCapacityHasRoom()) {
      diag("ack_capacity_full");
      return false;
    }
    const payload = { v: 1, requestId: req.requestId, state: stateName, at: t };
    if (instanceId) payload.instanceId = instanceId;
    if (error) payload.error = ackErrorCode(error);
    try {
      atomicWriteText(runtimeDir, ACK_PREFIX + req.requestId + ".json", JSON.stringify(payload));
      return true;
    } catch {
      diag("ack_write_failed");
      return false;
    }
  }

  /* ---------- worker 代理（分册 §5.9）：一个绑定实例一个子进程，惰性启动 ---------- */
  function createWorkerProxy(rec) {
    let child = null;
    let alive = false;
    let intentionalKill = false;
    let starting = null;
    let buffer = "";
    let skippingLine = false;   // 超长行的余下部分：读到行尾丢弃，不保留
    let nextId = 1;
    let idleTimer = null;
    let readyGeneration = 0;   // 该子进程已登记的范围代际（0 = 未登记）
    let stderrCount = 0;
    const inflight = new Map();   // id → { resolve, reject, timer }
    const queue = [];             // 并发满时的排队调用
    let activeCount = 0;

    function armIdle() {
      if (idleTimer) clearTimeout(idleTimer);
      if (deactivated || !alive) return;
      idleTimer = setTimeout(() => {
        idleTimer = null;
        if (!alive) return;
        if (inflight.size || queue.length) { armIdle(); return; }   // 还有在途工作：不退出
        kill();   // 空闲退出：下次调用重启并按换绑处理
        if (rec && rec.bound && !deactivated) {
          rec.workerLost = true;
          scheduleNotify();
        }
      }, idleExitMs);
      if (typeof idleTimer.unref === "function") idleTimer.unref();
    }

    function rejectAll(reason) {
      for (const entry of inflight.values()) {
        if (entry.timer) clearTimeout(entry.timer);
        try { entry.reject(errCode(reason.code, reason.reason)); } catch { /* ignore */ }
      }
      inflight.clear();
      for (const thunk of queue.splice(0)) {
        try { thunk.reject(errCode(reason.code, reason.reason)); } catch { /* ignore */ }
      }
      activeCount = 0;
    }

    function kill() {
      // 显式 kill 都是「有意终止」（换绑 / 撤销 / 授权失效 / 关闭 / 空闲退出）：exit 事件不再按意外退出处理；
      // 空闲退出的 workerLost 标记由调用方在 kill 之前补上
      intentionalKill = true;
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
      const c = child;
      child = null;
      alive = false;
      readyGeneration = 0;
      rejectAll({ code: "unavailable", reason: "worker_dead" });
      if (c) {
        try { c.kill(); } catch { /* ignore */ }
        try { c.unref && c.unref(); } catch { /* ignore */ }
      }
    }

    function handleLine(line) {
      if (!line) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (!msg || typeof msg !== "object") return;
      const entry = inflight.get(msg.id);
      if (!entry) return;   // 已超时取消的在途应答：到达后按 id 丢弃
      inflight.delete(msg.id);
      if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
      activeCount = Math.max(0, activeCount - 1);
      try { entry.resolve(msg); } catch { /* ignore */ }
      pumpQueue();
    }

    /* 一行超过上限：协议把 id 放在行首，按头部提取出在途 id 精确拒绝（unavailable），其余部分
     * 按块读到行尾丢弃、不保留；提取不到 id 时该行整体丢弃，对应调用按既有超时收口。 */
    function failOverlongLine(partialHead) {
      diag("worker_line_too_large");
      const m = /"id"\s*:\s*(\d+)/.exec(partialHead.slice(0, 128));
      if (!m) return;
      const entry = inflight.get(Number(m[1]));
      if (!entry) return;
      inflight.delete(Number(m[1]));
      if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
      activeCount = Math.max(0, activeCount - 1);
      try { entry.reject(errCode("unavailable", "line_too_large")); } catch { /* ignore */ }
      pumpQueue();
    }

    function pumpQueue() {
      while (queue.length && activeCount < WORKER_CONCURRENCY) {
        const thunk = queue.shift();
        try { thunk.go(); } catch { /* ignore */ }
      }
    }

    function attachStreamGuard(stream) {
      // spawn 失败与向已死子进程写流都是异步 error 事件（tests 规则 §2）：没有监听就是未捕获异常
      if (stream && typeof stream.on === "function") stream.on("error", () => { /* 只计数，不外传 */ });
    }

    /* 单个候选：spawn → ping 应答为准（v===1 且 py ≥3.8）。任何失败（ENOENT / 退出 / 超时 / 应答不合格）
     * 让位下一个候选；候选链耗尽 → 抛 unavailable。 */
    function tryCandidate(cand) {
      const cmd = Array.isArray(cand) ? cand[0] : cand;
      const preArgs = Array.isArray(cand) ? cand.slice(1) : [];
      return new Promise((resolve) => {
        if (!cmd || !workerScriptPath) { resolve(null); return; }
        let c;
        try {
          c = spawnFn(cmd, [...preArgs, "-B", workerScriptPath, "serve"],
            { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
        } catch {
          resolve(null);
          return;
        }
        let settled = false;
        let startupBuf = "";
        attachStreamGuard(c.stdin);
        attachStreamGuard(c.stdout);
        attachStreamGuard(c.stderr);
        const finish = (ok) => {
          if (settled) return;
          settled = true;
          if (pingTimer) { clearTimeout(pingTimer); pingTimer = null; }
          if (!ok) {
            try { c.kill(); } catch { /* ignore */ }
            resolve(null);
          }
        };
        // pingTimer 用 let：应答到达后要置 null（const 会被赋值抛 TypeError，异常被流机制吞掉、
        // 候选启动就此卡死——这是 2026-12-06 夹具实测抓到的真 bug，不是风格问题）
        let pingTimer = setTimeout(() => finish(false), pingTimeoutMs);
        if (typeof pingTimer.unref === "function") pingTimer.unref();
        c.on("error", () => finish(false));   // ENOENT / EACCES / EINVAL / 9009 一律让位
        c.on("exit", () => finish(false));
        try { c.stdout.setEncoding("utf8"); } catch { /* ignore */ }
        c.stdout.on("data", (chunk) => {
          if (settled) return;   // 启动阶段只认 ping 应答；余下交给正式接管
          startupBuf += chunk;
          if (startupBuf.length > 65536) { finish(false); return; }   // ping 应答很小：超大有界即放弃该候选
          let idx;
          while ((idx = startupBuf.indexOf("\n")) >= 0) {
            const line = startupBuf.slice(0, idx).replace(/\r$/, "");
            startupBuf = startupBuf.slice(idx + 1);
            let msg = null;
            try { msg = JSON.parse(line); } catch { continue; }
            if (msg && msg.id === 1) {
              const ok = msg.ok === true && msg.v === 1 && interpreterVersionOk(msg.py);
              if (ok) { settled = true; if (pingTimer) { clearTimeout(pingTimer); pingTimer = null; } resolve(c); }
              else finish(false);
              return;
            }
          }
        });
        c.stderr.on("data", () => { stderrCount += 1; });   // stderr 只进错误计数，不写日志
        try {
          c.stdin.write(JSON.stringify({ id: 1, op: "ping" }) + "\n");
        } catch {
          finish(false);
        }
      });
    }

    function start() {
      if (alive) return Promise.resolve();
      if (starting) return starting;
      starting = (async () => {
        const cands = candidateChain();
        for (const cand of cands) {
          const c = await tryCandidate(cand);
          if (c) {
            child = c;
            alive = true;
            intentionalKill = false;
            buffer = "";
            skippingLine = false;
            nextId = 2;   // id 1 已被启动 ping 用掉
            try { c.stdout.setEncoding("utf8"); } catch { /* ignore */ }
            c.stdout.on("data", (chunk) => {
              // 有界读行（界面分册 §4.4）：一行可达约 28 MiB（原图 20 MiB 的 base64），
              // 保留量按「上限 + 1」收口，超限拒绝对应在途调用并丢弃余下部分，不无限缓冲
              let text = chunk;
              if (skippingLine) {
                const nl = text.indexOf("\n");
                if (nl < 0) return;
                skippingLine = false;
                text = text.slice(nl + 1);
              }
              buffer += text;
              let idx;
              while ((idx = buffer.indexOf("\n")) >= 0) {
                const line = buffer.slice(0, idx).replace(/\r$/, "");
                buffer = buffer.slice(idx + 1);
                // 完整行同样按上限收口（一行整体到达时保留量检查来不及触发）
                if (line.length > WORKER_LINE_MAX_BYTES) failOverlongLine(line);
                else handleLine(line);
              }
              if (buffer.length > WORKER_LINE_MAX_BYTES) {
                failOverlongLine(buffer);
                buffer = "";
                skippingLine = true;
              }
            });
            attachStreamGuard(c.stdout);
            c.on("exit", () => {
              // 意外退出：在途全部失败，下次调用重启并按换绑处理（分册 §5.9）
              const wasAlive = alive;
              alive = false;
              child = null;
              readyGeneration = 0;
              if (intentionalKill) { rejectAll({ code: "unavailable", reason: "worker_dead" }); return; }
              rejectAll({ code: "unavailable", reason: "worker_dead" });
              if (wasAlive && rec && rec.bound && !deactivated) {
                rec.workerLost = true;
                scheduleNotify();
              }
            });
            armIdle();
            return;
          }
        }
        throw errCode("unavailable", "interpreter_unavailable");
      })();
      // .finally() 会派生一个无人消费的新 promise：starting 一旦拒绝（三候选全失败的既定降级路径），
      // 派生 promise 必拒且没有处理器 → unhandledRejection（Node 默认 throw 会把异常打进宿主主进程；
      // 2026-12-06 macos-x64 CI 实证的迟到 Error: unavailable 即来自这里）。改在原 promise 上双路消费：
      const p = starting;
      const clear = () => { if (starting === p) starting = null; };
      p.then(clear, clear);
      return starting;
    }

    function call(op, params) {
      return new Promise((resolve, reject) => {
        const thunk = {
          reject,
          go: () => {
            if (!alive || !child) { reject(errCode("unavailable", "worker_dead")); return; }
            const id = nextId++;
            const timer = setTimeout(() => {
              // 超时即取消：从队列移除（已在途的应答到达后按 id 丢弃）
              if (inflight.delete(id)) activeCount = Math.max(0, activeCount - 1);
              reject(errCode("timeout", "call_timeout"));
              pumpQueue();
            }, callTimeoutMs);
            if (typeof timer.unref === "function") timer.unref();
            inflight.set(id, { resolve, reject, timer });
            activeCount += 1;
            try {
              child.stdin.write(JSON.stringify(Object.assign({ id, op }, params)) + "\n");
            } catch {
              inflight.delete(id);
              if (timer) clearTimeout(timer);
              activeCount = Math.max(0, activeCount - 1);
              reject(errCode("unavailable", "worker_dead"));
            }
            armIdle();
          },
        };
        if (activeCount >= WORKER_CONCURRENCY) { queue.push(thunk); armIdle(); return; }
        thunk.go();
      });
    }

    return {
      call,
      start,
      kill,
      get alive() { return alive; },
      get readyGeneration() { return readyGeneration; },
      set readyGeneration(v) { readyGeneration = v; },
      get stderrCount() { return stderrCount; },
    };
  }

  function killWorker(rec) {
    if (!rec.worker) return;
    clearPump(rec);   // worker 进程释放：推进链立即清掉（界面分册 §4.7）
    workerProxies.delete(rec.worker);
    try { rec.worker.kill(); } catch { /* ignore */ }
    rec.worker = null;
  }

  /* 惰性启动（分册 §5.9）：没有活着的 worker 才启动；意外退出 / 空闲退出后的重启按换绑处理
   * （代际自增 + 通知，页面整页重取）。 */
  async function ensureWorker(rec) {
    if (rec.denied) throw errCode("denied");
    if (!rec.worker) {
      rec.worker = createWorkerProxy(rec);
      workerProxies.add(rec.worker);
    }
    const w = rec.worker;
    if (!w.alive) {
      await w.start();
      workerProxies.add(w);
      if (rec.workerLost) {
        rec.workerLost = false;
        rec.generation = Math.min(GEN_MAX, rec.generation + 1);
        if (rec.generation > genCounter) genCounter = rec.generation;
        scheduleNotify();
      }
    }
    return w;
  }

  /* 就绪（分册 §5.10）：只在 worker 还没登记当前代际时才发 open_scope——同代际再发会触发
   * worker 的刷新语义（数据分册 §4），不能每次工具调用都发。返回 null 表示早已就绪。 */
  async function ensureWorkerReady(rec) {
    const w = await ensureWorker(rec);
    if (w.readyGeneration === rec.generation) return null;
    const resp = await w.call("open_scope",
      { generation: rec.generation, scope: rec.scope, sessions: rec.members });
    if (!resp || resp.ok !== true) {
      const e = resp && resp.error ? resp.error : {};
      throw errCode(workerErrorCode(e), e.reason);
    }
    w.readyGeneration = rec.generation;
    return resp;
  }

  /* ---------- 实例绑定（分册 §5.6 / §5.7） ---------- */
  function cancelInflight(rec) {
    // 在途查询随换绑 / 撤销 / 授权失效 / 关闭取消：worker.kill 内部已拒绝全部在途与排队
    clearPump(rec);   // 推进链与绑定同生命周期：换代 / 解绑 / 授权被撤立即清掉（界面分册 §4.7）
    killWorker(rec);
  }

  /* ---------- 扫描推进泵（界面分册 §4.7；数据分册 §2「推进由请求驱动」） ----------
   * worker 每次被调用只推进固定一片，没人调用扫描就停住；页面只在收到通知时取数，
   * 所以推进是扩展进程的责任。每个 worker 代理至多一条推进链：约 40ms 一次 snapshot
   * （只为推进扫描，结果丢弃），直到 complete、worker 出错或链被清掉。定时器 unref，不阻塞退出。 */
  function pumpAfterProgress(rec, resp) {
    if (deactivated || !rec || !rec.bound || rec.denied) return;
    const prog = resp && resp.progress && typeof resp.progress === "object" ? resp.progress : null;
    if (!prog) return;
    if (prog.state === "complete") {
      // 页面自己的调用已经拿到完整数据：清掉残余推进链即可，不再通知
      clearPump(rec);
      return;
    }
    schedulePump(rec, prog);
  }

  function schedulePump(rec, prog) {
    if (deactivated || !rec.bound || rec.denied || rec.pump) return;
    const w = rec.worker;
    if (!w || !w.alive || w.readyGeneration !== rec.generation) return;
    const chain = {
      timer: null,
      generation: rec.generation,
      worker: w,
      lastDiscovered: typeof prog.discoveredAssets === "number" ? prog.discoveredAssets : null,
      lastNotifyAt: now(),
    };
    rec.pump = chain;
    chain.timer = setTimeout(() => {
      chain.timer = null;
      void pumpTick(rec, chain);
    }, pumpIntervalMs);
    if (typeof chain.timer.unref === "function") chain.timer.unref();
  }

  function clearPump(rec) {
    if (rec && rec.pump) {
      if (rec.pump.timer) { clearTimeout(rec.pump.timer); rec.pump.timer = null; }
      rec.pump = null;
    }
  }

  async function pumpTick(rec, chain) {
    if (deactivated || rec.pump !== chain || !rec.bound || rec.denied
      || rec.generation !== chain.generation || rec.worker !== chain.worker || !chain.worker.alive
      || chain.worker.readyGeneration !== chain.generation) {
      clearPump(rec);   // 解绑 / 换代 / 授权被撤 / worker 没了：链立即停止
      return;
    }
    let resp = null;
    try {
      resp = await chain.worker.call("snapshot", { generation: chain.generation });   // 结果丢弃，只为推进
    } catch {
      rec.pump = null;   // worker 出错（含超时）：链停止，下次工具调用自会重启 worker
      return;
    }
    if (deactivated || rec.pump !== chain || rec.generation !== chain.generation) {
      clearPump(rec);
      return;
    }
    if (!resp || resp.ok !== true || !resp.progress || typeof resp.progress !== "object"
      || resp.progress.state === "complete") {
      rec.pump = null;
      if (resp && resp.ok === true && resp.progress && resp.progress.state === "complete") {
        scheduleNotify();   // 扫描完成：唤醒页面重取
      }
      return;
    }
    const discovered = typeof resp.progress.discoveredAssets === "number" ? resp.progress.discoveredAssets : null;
    const t = now();
    if (discovered !== null && discovered !== chain.lastDiscovered && t - chain.lastNotifyAt >= pumpNotifyMinMs) {
      chain.lastDiscovered = discovered;
      chain.lastNotifyAt = t;
      scheduleNotify();   // 「已发现 N」变化：至多每秒一次
    }
    chain.timer = setTimeout(() => {
      chain.timer = null;
      void pumpTick(rec, chain);
    }, pumpIntervalMs);
    if (typeof chain.timer.unref === "function") chain.timer.unref();
  }

  /* 换绑的公共部分（请求路径与手动选择同一条）：先取消在途查询与推进链、终止旧 worker、
   * 作废未赎回的待定动作（动作分册 §8 末段），再代际自增、清旧对象与旧 ID（分册 §5.7）。 */
  function rebindInstance(rec, validated) {
    cancelInflight(rec);
    invalidateInstanceActions(rec);
    rec.bound = true;
    rec.denied = false;
    rec.workerLost = false;
    rec.requestId = null;
    rec.windowKey = null;
    rec.refSessions = new Map();   // 换绑清空旧对象与旧 ID（总纲 §5 第 6 步）：旧 refId 必然失效
    rec.scope = validated.scope;
    rec.generation = Math.min(GEN_MAX, genCounter + 1);
    genCounter = rec.generation;
    rec.boundAt = now();
    rec.label = validated ? validated.label : "";
    rec.members = validated ? validated.members : [];
    rec.partial = validated ? validated.partial : false;
    rec.projectRef = validated && validated.projectRef ? validated.projectRef : null;
    scheduleNotify();
  }

  function bindInstance(rec, req, validated) {
    rebindInstance(rec, validated);
    rec.requestId = req.requestId;
    rec.windowKey = req.windowKey;
    // 绑定落定的收尾：同窗口其余尚未应答的请求（撤销请求除外）一律回 superseded
    for (const [wk, entry] of Array.from(pending.entries())) {
      if (entry.req.scope !== null && entry.req.windowKey === rec.windowKey && entry.req.requestId !== rec.requestId) {
        pending.delete(wk);
        writeAck(entry.req, "superseded");
      }
    }
    pending.delete(rec.windowKey);
    writeAck(req, "bound", rec.instanceId);
  }

  function unbindInstance(rec) {
    cancelInflight(rec);
    invalidateInstanceActions(rec);
    rec.bound = false;
    rec.denied = false;
    rec.requestId = null;
    rec.windowKey = null;
    rec.refSessions = new Map();
    rec.scope = null;
    rec.label = "";
    rec.members = [];
    rec.partial = false;
    rec.projectRef = null;
    rec.generation = Math.min(GEN_MAX, rec.generation + 1);
    if (rec.generation > genCounter) genCounter = rec.generation;
    scheduleNotify();
  }

  function releaseInstance(instanceId) {
    const rec = instances.get(instanceId);
    if (!rec) return;
    cancelInflight(rec);
    instances.delete(instanceId);
    scheduleNotify();
  }

  /* 撤销请求（分册 §5.6）：只释放 revokeOf 指向的绑定，不写应答，没有匹配则忽略 */
  function releaseByRevoke(revokeOf) {
    if (typeof revokeOf !== "string" || !revokeOf) return;
    for (const rec of instances.values()) {
      if (rec.bound && rec.requestId === revokeOf) {
        unbindInstance(rec);
        return;
      }
    }
  }

  /* 授权失效（分册 §5.7）：全部实例进入 permission-denied，清空绑定数据与成员清单、停 worker、
   * 代际自增、通知；不读 CLI 库，不以本机数据充数 */
  function applyDenyAll() {
    grantDenied = true;
    let touched = false;
    for (const rec of instances.values()) {
      if (!rec.bound && !rec.denied) continue;
      cancelInflight(rec);
      rec.denied = true;
      invalidateInstanceActions(rec);   // 进入拒绝态：未赎回的待定动作立即作废（动作分册 §8 末段）
      rec.refSessions = new Map();   // 清空绑定数据：拒绝态下没有任何 refId 可解析
      rec.members = [];
      rec.label = "";
      rec.partial = false;
      rec.generation = Math.min(GEN_MAX, rec.generation + 1);
      if (rec.generation > genCounter) genCounter = rec.generation;
      touched = true;
    }
    if (touched) scheduleNotify();
  }

  /* ---------- 权威校验（分册 §5.5，总纲 §4） ---------- */
  function extractSessionRow(res) {
    // readSession 的 summary 视图与列表行同形（宿主事实 §5）；兼容 {session:…} 与 {summary:{session:…}} 两种解包
    if (res && res.session && typeof res.session === "object") return res;
    if (res && res.summary && typeof res.summary === "object" && res.summary.session) return res.summary;
    return null;
  }

  function memberFromRow(row, fallbackSessionId) {
    const s = row && row.session;
    if (!s || typeof s.sessionId !== "string" || !SESSION_ID_RE.test(s.sessionId)) return null;
    const updatedAt = typeof row.updatedAt === "number" && Number.isFinite(row.updatedAt) && row.updatedAt >= 0
      ? Math.floor(row.updatedAt) : undefined;
    return {
      sessionId: fallbackSessionId || s.sessionId,
      title: sanitizeText(row.title, LABEL_MAX),
      archived: row.archived === true,
      status: sanitizeText(row.status, STATUS_MAX),
      updatedAt,
    };
  }

  async function validateScope(scope) {
    // 不因上次被拒就短路：用户重新授权后，下一次门面读必须能重新成功（分册 §5.7「门面读成功即授权仍在」）
    if (isSessionsGranted && isSessionsGranted() === false) {
      applyDenyAll();
      return { ok: false, error: "denied" };
    }
    try {
      let result;
      if (scope.kind === "project") {
        result = await validateProjectScope(scope);
      } else {
        result = await validateSessionScope(scope);
      }
      if (result.ok) {
        grantDenied = false;   // 门面读成功即授权仍在
        result.scope = scope;   // 绑定记录里存的就是这次校验过的 Scope（请求路径与手动选择共用）
      }
      return result;
    } catch (e) {
      const code = facadeErrorCode(e);
      if (code === "denied") applyDenyAll();
      return { ok: false, error: code };
    }
  }

  async function validateProjectScope(scope) {
    const lp = await ctx.sessions.listProjects({});
    const projects = lp && Array.isArray(lp.projects) ? lp.projects : [];
    let hit = null;
    for (const p of projects) {
      const ref = p && p.project;
      if (ref && ref.projectId === scope.projectId) {
        hit = { ref, title: sanitizeText(p.title, LABEL_MAX) };
        break;
      }
    }
    if (!hit) return { ok: false, error: "scope_mismatch" };       // 项目不存在
    if (!isLocalAppRef(hit.ref)) return { ok: false, error: "remote_unsupported" };   // 存在但不是本机
    // 成员 = listSessions 翻完所有游标页；成员级反向校验（同 cwd 两个项目互不可见）
    const members = [];
    let partial = false;
    let cursor;
    for (let page = 0; page < LIST_PAGES_MAX; page++) {
      const input = { project: hit.ref, archived: "include", limit: LIST_SESSIONS_LIMIT };
      if (cursor) input.cursor = cursor;
      const res = await ctx.sessions.listSessions(input);
      const rows = res && Array.isArray(res.sessions) ? res.sessions : [];
      for (const row of rows) {
        const s = row && row.session;
        const okMember = s && isLocalAppRef(s) && s.project && s.project.projectId === scope.projectId;
        if (!okMember) { partial = true; continue; }   // 剔除非本成员或不合格的行
        if (members.length >= MEMBER_MAX) { partial = true; break; }
        const m = memberFromRow(row);
        if (m) members.push(m);
      }
      cursor = res && typeof res.nextCursor === "string" && res.nextCursor ? res.nextCursor : null;
      if (!cursor) break;
      if (page === LIST_PAGES_MAX - 1) partial = true;   // 页数用尽仍有游标：截断并标 partial
    }
    return { ok: true, members, label: hit.title, partial };
  }

  async function validateSessionScope(scope) {
    let res;
    try {
      res = await ctx.sessions.readSession({ sessionId: scope.sessionId, view: "summary" });
    } catch (e) {
      return { ok: false, error: facadeErrorCode(e) };   // 未知会话 forbidden → scope_mismatch
    }
    const row = extractSessionRow(res);
    const s = row && row.session;
    if (!s || typeof s.workspacePath !== "string") return { ok: false, error: "scope_mismatch" };
    // workspaceKey 必须逐字等于 workspacePath；它不参与任何路径解析（总纲 §4）
    if (s.workspacePath !== scope.workspaceKey) return { ok: false, error: "scope_mismatch" };
    if (!isLocalAppRef(s)) return { ok: false, error: "remote_unsupported" };
    const m = memberFromRow(row, scope.sessionId);
    if (!m) return { ok: false, error: "scope_mismatch" };
    // 所属项目原样保留（宿主行里的 project 引用），只给 assets_targets {parent:true} 铸项目令牌用；
    // 为空表示「未归属项目」，不进任何应答
    const projectRef = s.project && typeof s.project === "object" && typeof s.project.projectId === "string"
      ? s.project : null;
    return { ok: true, members: [m], label: sanitizeText(row.title, LABEL_MAX), partial: false, projectRef };
  }

  /* ---------- 请求接收与处理（分册 §5.4 → §5.6） ---------- */
  function readReqFile(name) {
    const m = REQ_RE.exec(name);
    if (!m) return null;
    const seq = parseInt(m[1], 10);
    const requestId = m[2];
    const req = readJsonSafe(path.join(runtimeDir, name));
    if (validateRequestEnvelope(req, seq, requestId)) {
      try { fs.unlinkSync(path.join(runtimeDir, name)); } catch { /* ignore */ }
      diag("req_malformed");
      return null;
    }
    req.seq = seq;   // 统一成数值：同窗归并按数值比较
    return req;
  }

  function rememberProcessed(requestId) {
    processedIds.add(requestId);
    while (processedIds.size > PROCESSED_MAX) {
      const oldest = processedIds.values().next().value;
      if (oldest === undefined) break;
      processedIds.delete(oldest);
    }
  }

  /* 处理一条已合并的请求：权威校验 → 打开或重绑（撤销请求在归并之前就已逐条处理完） */
  async function handleRequest(req) {
    const validated = await validateScope(req.scope);
    if (!validated.ok) {
      writeAck(req, "failed", null, validated.error);
      return;
    }
    const alive = Array.from(instances.values());
    if (alive.length === 0) {
      const existing = pending.get(req.windowKey);
      if (existing && existing.req.requestId !== req.requestId) {
        pending.delete(req.windowKey);
        writeAck(existing.req, "superseded");
      }
      pending.set(req.windowKey, { req, validated, expiresAt: req.createdAt + req.ttlMs });
      try {
        await ctx.views.open(VIEW_ID, "app");
      } catch {
        pending.delete(req.windowKey);
        writeAck(req, "failed", null, "unavailable");
      }
      return;
    }
    if (alive.length === 1) {
      bindInstance(alive[0], req, validated);   // 直接重绑：代际自增、notify、回 bound
      return;
    }
    writeAck(req, "failed", null, "ambiguous_instance");   // ≥2 个存活实例：不猜
  }

  /* 处理链入链：防御性预挂 no-op catch。审查实证（2026-12-06）：runProcessRequests 与既有链点全部有护，
   * 该链自身构造不出拒绝，此 catch 当前属死防御，保留作链式组合的深度防护（后续链点引入裸 reject 时
   * 也不至于 unhandledRejection）。catch 只标记已处理，返回值不变：debugProcessRequests 的等待方照常
   * 拿到这一环的拒绝。CI 实证的迟到 Error: unavailable 真实来源是 worker start() 里被丢弃的 .finally()
   * 派生 promise（starting 拒绝时它必拒且无消费者），已在 start() 改为 then(clear, clear) 双路消费。 */
  function chainProcessRequests() {
    const link = processingChain.then(runProcessRequests, runProcessRequests);
    link.catch(() => {});
    return link;
  }

  async function runProcessRequests() {
    if (deactivated || !enabled || zeroPatch || state === "unsupported") return;
    processResultFiles();   // 运行目录事件管线里优先处理结果文件（读出即删；动作分册 §4）
    sweepTransientFiles();
    let names;
    try { names = fs.readdirSync(runtimeDir); } catch { return; }
    const reqNames = names.filter((n) => REQ_RE.test(n)).sort((a, b) => {
      const sa = parseInt(REQ_RE.exec(a)[1], 10);
      const sb = parseInt(REQ_RE.exec(b)[1], 10);
      return sa - sb;
    });
    if (!reqNames.length) return;
    const t = now();
    const valid = [];
    for (const name of reqNames) {
      const req = readReqFile(name);
      if (!req) continue;
      if (processedIds.has(req.requestId)) {
        // 同一条被事件重放：不再处理，文件也不该还在——删掉
        try { fs.unlinkSync(path.join(runtimeDir, name)); } catch { /* ignore */ }
        continue;
      }
      if (req.createdAt + req.ttlMs < t) {
        try { fs.unlinkSync(path.join(runtimeDir, name)); } catch { /* ignore */ }
        continue;   // 过期：删除，不写应答
      }
      if (req.scope !== null && !validateScopeShape(req.scope)) {
        // 包络合规但 scope 形状不对：回 failed 让主进程与用户立刻得到结论（静默删除只会让对端等到超时）
        try { fs.unlinkSync(path.join(runtimeDir, name)); } catch { /* ignore */ }
        writeAck(req, "failed", null, "scope_mismatch");
        rememberProcessed(req.requestId);
        diag("req_bad_scope");
        continue;
      }
      valid.push({ req, name });
    }
    /* 撤销请求（scope 为 null）不参与同窗归并，也不写应答（总纲 §5 第 3 步）：它先于本批的其它请求逐条执行。
     * 主进程在投递前发现多窗口时补写的撤销，可能与同一窗口后来的请求落在同一批里——按 seq 归并会把它挤掉，
     * 被撤销的绑定就一直留着；先撤销再处理后来的请求，顺序才是「释放旧的 → 绑定新的」。 */
    for (const item of valid) {
      if (item.req.scope !== null) continue;
      if (deactivated) return;
      try { releaseByRevoke(item.req.revokeOf); } catch { diag("req_handle_failed"); }
      try { fs.unlinkSync(path.join(runtimeDir, item.name)); } catch { /* ignore */ }
      rememberProcessed(item.req.requestId);
    }
    // 同窗归并：每组只有 seq 最大的那条进入处理，其余删除并写 superseded
    const bestByWindow = new Map();
    for (const item of valid) {
      if (item.req.scope === null) continue;
      const prev = bestByWindow.get(item.req.windowKey);
      if (!prev || prev.req.seq < item.req.seq) bestByWindow.set(item.req.windowKey, item);
    }
    for (const item of valid) {
      if (item.req.scope === null) continue;
      if (bestByWindow.get(item.req.windowKey) !== item) {
        try { fs.unlinkSync(path.join(runtimeDir, item.name)); } catch { /* ignore */ }
        writeAck(item.req, "superseded");
        rememberProcessed(item.req.requestId);
      }
    }
    // 过期的 pending（等实例等过自身有效期）先丢弃
    for (const [wk, entry] of Array.from(pending.entries())) {
      if (entry.expiresAt < now()) pending.delete(wk);
    }
    for (const item of bestByWindow.values()) {
      if (deactivated) return;
      try {
        await handleRequest(item.req);
      } catch (e) {
        diag("req_handle_failed");
        try { log.warn("assets request failed:", item.req.requestId, e && e.code ? e.code : "unknown"); } catch { /* ignore */ }
      }
      try { fs.unlinkSync(path.join(runtimeDir, item.name)); } catch { /* ignore */ }
      rememberProcessed(item.req.requestId);
    }
  }

  function scheduleProcessRequests() {
    if (deactivated) return;
    if (reqDebounce) clearTimeout(reqDebounce);
    reqDebounce = setTimeout(() => {
      reqDebounce = null;
      processingChain = chainProcessRequests();
    }, NOTIFY_DEBOUNCE_MS);
    if (typeof reqDebounce.unref === "function") reqDebounce.unref();
  }

  /* ---------- onDidOpen / onDidClose（分册 §5.6） ---------- */
  function handleViewOpened(view) {
    const rec = {
      instanceId: view.id,
      view,
      bound: false,
      denied: false,
      workerLost: false,
      requestId: null,
      windowKey: null,
      scope: null,
      generation: 0,
      grantRevision: 0,
      membershipRevision: 0,
      boundAt: 0,
      label: "",
      members: [],
      partial: false,
      projectRef: null,
      worker: null,
      pump: null,
      refSessions: new Map(),   // refId → sessionId（assets_open_session 的解析面；随换绑 / 解绑清空）
      thumbInflight: 0,
      previewInflight: 0,
      actionInflight: 0,   // 在途文件动作（动作分册 §8：每实例上限 4）
    };
    instances.set(view.id, rec);
    if (typeof view.onDidClose === "function") {
      try { view.onDidClose(() => releaseInstance(view.id)); } catch { /* ignore */ }
    }
    // 过期的 pending 先丢弃（等实例等过自身有效期：丢弃，主进程自然回 timeout）
    const t = now();
    for (const [wk, entry] of Array.from(pending.entries())) {
      if (entry.expiresAt < t) pending.delete(wk);
    }
    if (pending.size === 1) {
      const entry = pending.values().next().value;
      bindInstance(rec, entry.req, entry.validated);
    } else if (pending.size > 1) {
      // 多于一个：实例保持未绑定，全部回 ambiguous_instance
      for (const entry of pending.values()) writeAck(entry.req, "failed", null, "ambiguous_instance");
      pending.clear();
    }
    // 没有 pending：用户从启动器手动打开，实例保持未绑定
    scheduleNotify();
  }

  /* ---------- 工具层（分册 §5.10，总纲 §7） ---------- */
  function instanceFor(call) {
    const id = call && call.view && call.view.id;
    return typeof id === "string" ? instances.get(id) || null : null;
  }

  /* 入参除列出的字段外一律拒绝；畸形入参不回 invalid_input（总纲 §8：协议层错误不进页面） */
  function checkInput(input, allowed, required) {
    if (input === undefined || input === null) input = {};
    if (typeof input !== "object" || Array.isArray(input)) return false;
    for (const k of Object.keys(input)) {
      if (!allowed.includes(k)) return false;
    }
    if (required) {
      for (const k of required) {
        if (!(k in input)) return false;
      }
    }
    return true;
  }

  function checkGeneration(rec, input) {
    if (!rec || !rec.bound) return "scope_unbound";
    if (rec.denied) return "denied";
    const g = input ? input.generation : undefined;
    if (!Number.isInteger(g) || g < 1 || g > GEN_MAX || g !== rec.generation) return "stale_generation";
    return null;
  }

  /* scope 投影（界面分册 §4.1 的两个加性字段）：sessions = 成员会话数（会话范围恒 1），
   * membersComplete = 权威会话清单取全了（validateScope 的 partial / 授权清空都算没取全） */
  function scopeProjection(rec) {
    if (!rec.scope) return { kind: "", label: "", sessions: 0, membersComplete: true };
    return {
      kind: rec.scope.kind,
      label: rec.label,
      sessions: rec.members.length,
      membersComplete: !rec.partial && !rec.denied,
    };
  }

  /* capabilities 按状态给出（动作分册 §7）：actions 只在探测成功（ok）时为真；为假时带 actionsReason
   * 三个取值之一（zero_patch / bridge_probing / bridge_unavailable），页面据此写禁用原因。 */
  function capabilitiesOut() {
    const cap = { actions: false, preview: true, manualScope: true };
    if (!enabled) return cap;   // 开关关闭：actions 为假、不写原因（动作工具本就回 disabled）
    if (bridgeState === "ok") {
      cap.actions = true;
    } else {
      cap.actionsReason = bridgeState === "zero" ? "zero_patch"
        : bridgeState === "probing" ? "bridge_probing" : "bridge_unavailable";
    }
    return cap;
  }

  /* ---------- 主桥能力探测（动作分册 §7） ----------
   * 每次快照驱动一拍：unknown → 写一张 ping 票据转 probing；probing 起每次快照计数，
   * 连续 3 次快照还没等到结果 → stale。用户点「刷新」时 stale 退回 unknown（唯一的重试入口）。
   * 零补丁恒 zero、不写任何文件；不新增定时器。 */
  function probeBridgeTick() {
    if (deactivated || !enabled || bridgeState === "zero" || bridgeState === "ok" || bridgeState === "stale") return;
    if (bridgeState === "unknown") {
      const ticket = crypto.randomBytes(16).toString("hex");
      const payload = { v: 1, ticket, action: "ping", createdAt: now(), ttlMs: TICKET_TTL_MS };
      try {
        atomicWriteText(runtimeDir, TICKET_PREFIX + ticket + ".json", JSON.stringify(payload));
      } catch {
        return;   // 写不出来：状态停在 unknown，下一次快照再试
      }
      probeTicket = ticket;
      bridgeState = "probing";
      probeMisses = 0;
      return;
    }
    // probing：这一拍没有等到结果
    probeMisses += 1;
    if (probeMisses >= ACTION_PING_MISSES_MAX) {
      bridgeState = "stale";   // 旧主进程或主桥没响应；refresh 退回 unknown 后才再探
      probeMisses = 0;
    }
  }

  function unboundSnapshot() {
    // 未绑定是正常应答不是错误（界面分册 §4.1）；entry.contextMenu = 运行目录里有主桥（非零补丁模式）
    return {
      status: "unbound",
      scope: { kind: "", label: "", sessions: 0, membersComplete: true },
      generation: 0,
      capabilities: capabilitiesOut(),
      entry: { contextMenu: !zeroPatch },
      progress: null,
      counts: null,
    };
  }

  function snapshotProjection(rec, snap) {
    // status：绑定 partial 恒压为 partial（成员被截断 / 剔除过），其余按 worker 口径
    let status = snap && typeof snap.status === "string" ? snap.status : "loading";
    if (rec.partial && (status === "ready" || status === "empty")) status = "partial";
    return {
      status,
      scope: scopeProjection(rec),
      generation: rec.generation,
      capabilities: capabilitiesOut(),
      progress: snap && snap.progress ? snap.progress : null,
      counts: snap && snap.counts ? snap.counts : null,
    };
  }

  async function toolSnapshot(input, call) {
    if (!checkInput(input, [])) return { error: { code: "unavailable" } };
    probeBridgeTick();   // 每次快照驱动一拍主桥能力探测（绑定与未绑定同样驱动；动作分册 §7）
    const rec = instanceFor(call);
    if (!rec || !rec.bound) return unboundSnapshot();
    if (rec.denied) {
      // permission-denied 照实返回（分册 §5.10），不带任何本地数据
      const out = snapshotProjection(rec, null);
      out.status = "permission-denied";
      return out;
    }
    try {
      const opened = await ensureWorkerReady(rec);
      const w = rec.worker;
      const snap = opened || await w.call("snapshot", { generation: rec.generation });
      if (!snap || snap.ok !== true) {
        const e = snap && snap.error ? snap.error : {};
        return { error: { code: workerErrorCode(e), ...(e.reason ? { reason: e.reason } : {}) } };
      }
      pumpAfterProgress(rec, snap);
      return snapshotProjection(rec, snap);
    } catch (e) {
      return { error: { code: workerErrorCode(e), ...(e && e.reason ? { reason: e.reason } : {}) } };
    }
  }

  /* 透传工具（list / sessions / detail / references）：先本地校验（同步、不触 worker），再确保 worker
   * 与范围就绪、转发、投影。注意这里返回的是处理函数本身，不能加 async（否则 tools.run 是 Promise）。 */
  function toolPassthrough(op, buildParams, projectResult) {
    return (input, call) => {
      if (!checkInput(input, projectResult.allowed, projectResult.required)) return { error: { code: "unavailable" } };
      const rec = instanceFor(call);
      const genErr = checkGeneration(rec, input);
      if (genErr) return { error: { code: genErr } };
      return (async () => {
        try {
          await ensureWorkerReady(rec);
          // worker 意外退出 / 空闲退出后的重启按换绑处理：代际在 ensureWorker 里自增，带着旧代际来的
          // 这次调用按 stale_generation 拒绝（分册 §5.7 只接受带当前代际的调用，页面整页重取）
          if (input.generation !== undefined && input.generation !== rec.generation) {
            return { error: { code: "stale_generation" } };
          }
          const resp = await rec.worker.call(op, buildParams(rec, input));
          if (!resp || resp.ok !== true) {
            const e = resp && resp.error ? resp.error : {};
            return { error: { code: workerErrorCode(e), ...(e.reason ? { reason: e.reason } : {}) } };
          }
          pumpAfterProgress(rec, resp);   // 带 progress 且未完成的应答为该 worker 代理排一次推进
          return Object.assign({}, projectResult.project(resp, rec), { generation: rec.generation });
        } catch (e) {
          return { error: { code: workerErrorCode(e), ...(e && e.reason ? { reason: e.reason } : {}) } };
        }
      })();
    };
  }

  async function toolRefresh(input, call) {
    if (!checkInput(input, ["generation"], ["generation"])) return { error: { code: "unavailable" } };
    const rec = instanceFor(call);
    const genErr = checkGeneration(rec, input);
    if (genErr) return { error: { code: genErr } };
    if (bridgeState === "stale") {
      // 用户点「刷新」是能力探测唯一的重试入口（动作分册 §7）：stale 退回 unknown，下一次快照再探一次
      bridgeState = "unknown";
      probeTicket = null;
      probeMisses = 0;
    }
    try {
      const w = await ensureWorker(rec);   // refresh 显式走 open_scope（同代际同范围 = 刷新语义，数据分册 §4）
      const resp = await w.call("open_scope",
        { generation: rec.generation, scope: rec.scope, sessions: rec.members });
      if (!resp || resp.ok !== true) {
        const e = resp && resp.error ? resp.error : {};
        return { error: { code: workerErrorCode(e), ...(e.reason ? { reason: e.reason } : {}) } };
      }
      w.readyGeneration = rec.generation;
      pumpAfterProgress(rec, resp);   // 刷新触发的重建同样要由推进泵接力，否则大范围停在「扫描中」
      return {
        ok: true,
        status: typeof resp.status === "string" ? resp.status : null,
        progress: resp.progress || null,
        revision: typeof resp.revision === "number" ? resp.revision : null,
        refreshing: resp.refreshing === true,
        generation: rec.generation,
      };
    } catch (e) {
      return { error: { code: workerErrorCode(e), ...(e && e.reason ? { reason: e.reason } : {}) } };
    }
  }

  /* ---------- 进程内句柄表（界面分册 §4.2） ----------
   * 令牌与游标都是 128 位随机数的十六进制 id，本身不含任何标识（不编码、不签名、不可还原）；
   * 页位置、项目 id、会话 id 与工作区键只存在表里。页面伪造或改写 id 只会得到 expired。 */
  let handleSeq = 0;
  function mintHandle(entry) {
    const t = now();
    if (handleTable.size >= HANDLE_MAX) {
      // 先清过期项，仍满则淘汰最旧的（Map 的插入序）
      for (const [id, e] of handleTable) {
        if (e.expiresAt < t) handleTable.delete(id);
      }
      while (handleTable.size >= HANDLE_MAX) {
        const oldest = handleTable.keys().next().value;
        if (oldest === undefined) break;
        handleTable.delete(oldest);
      }
    }
    let id;
    do {
      id = crypto.randomBytes(16).toString("hex");
    } while (handleTable.has(id));
    handleSeq += 1;
    entry.expiresAt = t + HANDLE_TTL_MS;
    entry.seq = handleSeq;
    handleTable.set(id, entry);
    return id;
  }

  /* 句柄一律先 peek：到期即删并回 null；调用方验明类属（令牌 / 游标）之后再决定要不要消费。
   * 令牌用后即删（一次有效）；游标从不消费（翻页后旧游标按自身到期时间存活）。
   * 不做成「先删再验类」：那样把游标误传给 select_scope 也会把它烧掉，「加载更多」随之静默失效。
   * 动作条目例外：句柄期的 10 分钟比另存为待定的 60 分钟先到，查询若按句柄期删条目，长对话框会在
   * 「面板刚关、结果在途」的窗口里被误报 expired——动作的生死只归 sweepExpiredActions（R2 审查 P2-1） */
  function peekHandle(id) {
    if (typeof id !== "string" || !HANDLE_ID_RE.test(id)) return null;
    const entry = handleTable.get(id);
    if (!entry) return null;
    if (entry.type !== "action" && entry.expiresAt < now()) {
      handleTable.delete(id);
      return null;
    }
    return entry;
  }

  function projectTokenFromRow(p) {
    const ref = p && p.project && typeof p.project === "object" ? p.project : null;
    if (!ref || typeof ref.projectId !== "string" || !ref.projectId) return null;
    const remote = !isLocalAppRef(ref);   // 远程项目照列并标 remote:true；真去选它是 remote_unsupported
    const token = mintHandle({
      type: "token-project",
      projectId: ref.projectId,
      ref,   // listSessions 的 project 入参按宿主引用原样回放（分册 §5.5）
      remote,
      scope: { kind: "project", host: "zcode", hostId: "local", projectId: ref.projectId },
    });
    return { token, kind: "project", label: sanitizeText(p.title, LABEL_MAX), remote };
  }

  function sessionTokenFromRow(row) {
    const s = row && row.session;
    if (!s || !SESSION_ID_RE.test(typeof s.sessionId === "string" ? s.sessionId : "")) return null;
    const wk = s.workspacePath;   // 本机会话的工作区键就是它（总纲 §4）；只进句柄表
    if (typeof wk !== "string" || wk.length < 1 || wk.length > WORKSPACE_KEY_MAX) return null;
    const token = mintHandle({
      type: "token-session",
      sessionId: s.sessionId,
      workspaceKey: wk,
      scope: { kind: "session", host: "zcode", hostId: "local", sessionId: s.sessionId, workspaceKey: wk },
    });
    return { token, kind: "session", label: sanitizeText(row.title, LABEL_MAX), archived: row.archived === true };
  }

  async function targetsProjectPage(offset) {
    const lp = await ctx.sessions.listProjects({});
    const projects = lp && Array.isArray(lp.projects) ? lp.projects : [];
    const items = [];
    for (const p of projects.slice(offset, offset + TARGETS_PAGE_MAX)) {
      const item = projectTokenFromRow(p);
      if (item) items.push(item);
    }
    const nextOffset = offset + TARGETS_PAGE_MAX;
    return nextOffset < projects.length
      ? { items, nextCursor: mintHandle({ type: "cursor-projects", offset: nextOffset }) }
      : { items };
  }

  async function targetsSessionPage(ref, facadeCursor) {
    const input = { project: ref, archived: "include", limit: TARGETS_PAGE_MAX };
    if (facadeCursor) input.cursor = facadeCursor;
    const res = await ctx.sessions.listSessions(input);
    const rows = res && Array.isArray(res.sessions) ? res.sessions : [];
    const items = [];
    for (const row of rows) {
      const item = sessionTokenFromRow(row);
      if (item) items.push(item);
    }
    const next = res && typeof res.nextCursor === "string" && res.nextCursor ? res.nextCursor : null;
    return next
      ? { items, nextCursor: mintHandle({ type: "cursor-sessions", ref, facadeCursor: next }) }
      : { items };
  }

  /* `session:<成员会话 id>`：当前范围是项目范围且该会话是其成员时，为它铸一枚会话令牌。
   * workspaceKey 取权威来源（readSession 的 summary），只进句柄表，不进任何应答。 */
  async function targetsForMemberSession(rec, sessionId) {
    if (typeof sessionId !== "string" || !SESSION_ID_RE.test(sessionId)) return { error: { code: "scope_mismatch" } };
    if (!rec.bound || !rec.scope || rec.scope.kind !== "project") return { error: { code: "scope_mismatch" } };
    if (!rec.members.some((m) => m.sessionId === sessionId)) return { error: { code: "scope_mismatch" } };
    let res;
    try {
      res = await ctx.sessions.readSession({ sessionId, view: "summary" });
    } catch (e) {
      return { error: { code: facadeErrorCode(e) } };
    }
    const row = extractSessionRow(res);
    const s = row && row.session;
    // 双向核对：仍是本机 app 会话、仍归属当前项目，才铸令牌（真正绑定另有 select 时的完整权威校验）
    if (!s || !isLocalAppRef(s) || !(s.project && s.project.projectId === rec.scope.projectId)) {
      return { error: { code: "scope_mismatch" } };
    }
    const wk = s.workspacePath;
    if (typeof wk !== "string" || wk.length < 1 || wk.length > WORKSPACE_KEY_MAX) {
      return { error: { code: "scope_mismatch" } };
    }
    const token = mintHandle({
      type: "token-session",
      sessionId,
      workspaceKey: wk,
      scope: { kind: "session", host: "zcode", hostId: "local", sessionId, workspaceKey: wk },
    });
    return { items: [{ token, kind: "session", label: sanitizeText(row.title, LABEL_MAX), archived: row.archived === true }] };
  }

  /* `parent:true`：当前范围是会话范围且它有所属项目时，为该项目铸一枚项目令牌 */
  async function targetsForParentProject(rec) {
    if (!rec.bound || !rec.scope || rec.scope.kind !== "session" || !rec.projectRef) {
      return { error: { code: "scope_mismatch" } };   // 前提不成立（「该会话未归属项目」）
    }
    const lp = await ctx.sessions.listProjects({});
    const projects = lp && Array.isArray(lp.projects) ? lp.projects : [];
    const hit = projects.find((p) => p && p.project && p.project.projectId === rec.projectRef.projectId);
    if (!hit) return { error: { code: "scope_mismatch" } };   // 所属项目已不在项目列表里
    const item = projectTokenFromRow(hit);
    if (!item) return { error: { code: "scope_mismatch" } };
    return { items: [item] };
  }

  async function toolTargets(input, call) {
    if (!enabled) return { error: { code: "unavailable" } };
    if (!checkInput(input, ["cursor", "project", "session", "parent"])) return { error: { code: "unavailable" } };
    const rec = instanceFor(call);
    if (!rec) return { error: { code: "unavailable" } };
    const provided = ["cursor", "project", "session", "parent"].filter((k) => input[k] !== undefined);
    if (provided.length > 1) return { error: { code: "unavailable" } };   // 四键互斥
    try {
      if (input.cursor !== undefined) {
        if (typeof input.cursor !== "string") return { error: { code: "unavailable" } };
        const entry = peekHandle(input.cursor);
        if (!entry) return { error: { code: "expired" } };
        if (entry.type === "cursor-projects") return await targetsProjectPage(entry.offset);
        if (entry.type === "cursor-sessions") return await targetsSessionPage(entry.ref, entry.facadeCursor);
        return { error: { code: "expired" } };
      }
      if (input.project !== undefined) {
        if (typeof input.project !== "string") return { error: { code: "unavailable" } };
        const entry = peekHandle(input.project);
        if (!entry || entry.type !== "token-project") return { error: { code: "expired" } };
        return await targetsSessionPage(entry.ref, null);
      }
      if (input.session !== undefined) {
        if (typeof input.session !== "string") return { error: { code: "unavailable" } };
        return await targetsForMemberSession(rec, input.session);
      }
      if (input.parent !== undefined) {
        if (input.parent !== true) return { error: { code: "unavailable" } };
        return await targetsForParentProject(rec);
      }
      return await targetsProjectPage(0);
    } catch (e) {
      return { error: { code: facadeErrorCode(e) } };
    }
  }

  /* ---------- assets_select_scope（界面分册 §4.3） ----------
   * 查句柄表、验到期 → 取回 Scope → 与右键入口完全相同的权威校验（分册 §5.5）→
   * 绑定发起调用的这个实例：代际自增、清空旧状态与旧 ID、view.notify。令牌用后即删；
   * 不写应答文件（没有等待方）；手动选择在多窗口下照常允许，不做窗口计数。 */
  async function toolSelectScope(input, call) {
    if (!enabled) return { error: { code: "unavailable" } };
    if (!checkInput(input, ["scopeToken"], ["scopeToken"]) || typeof input.scopeToken !== "string") {
      return { error: { code: "unavailable" } };
    }
    const rec = instanceFor(call);
    if (!rec) return { error: { code: "unavailable" } };
    const entry = peekHandle(input.scopeToken);
    if (!entry || (entry.type !== "token-project" && entry.type !== "token-session")) {
      return { error: { code: "expired" } };   // 不是令牌（含误传的游标）：不消费，原样留在表里
    }
    handleTable.delete(input.scopeToken);   // 令牌到此才消费：权威校验通不过也算用过
    const validated = await validateScope(entry.scope);
    if (!validated.ok) return { error: { code: validated.error } };
    if (deactivated) return { error: { code: "unavailable" } };
    rebindInstance(rec, validated);
    return { generation: rec.generation, status: "loading", scope: scopeProjection(rec) };
  }

  /* ---------- assets_thumbnail / assets_preview（界面分册 §4.4） ----------
   * 都转 worker 的 content：thumbnail → mode:"thumbnail"；preview 的 mode 原样透传（page 接受但不落地）。
   * 回包 = worker 应答去掉内部字段、加 generation；失败 {generation, state:"<错误码>", reason?}，
   * 错误码与 reason 只能是数据分册 §7 列出的，其余归一成 unavailable。 */
  function contentFailure(generation, code, reason) {
    const known = typeof code === "string" && CONTENT_ERROR_CODES.has(code);
    const out = { generation, state: known ? code : "unavailable" };
    if (known && typeof reason === "string" && CONTENT_ERROR_REASONS.has(reason)) out.reason = reason;
    return out;
  }

  function contentSuccess(generation, resp) {
    // 显式投影：worker 应答的内部字段（id、ok 等）不进页面
    const out = { generation, state: "ok", mode: typeof resp.mode === "string" ? resp.mode : "" };
    if (typeof resp.data === "string") out.data = resp.data;
    if (typeof resp.text === "string") out.text = resp.text;
    if (typeof resp.mime === "string") out.mime = resp.mime;
    if (typeof resp.sizeBytes === "number") out.sizeBytes = resp.sizeBytes;
    if (typeof resp.width === "number") out.width = resp.width;
    if (typeof resp.height === "number") out.height = resp.height;
    if (resp.truncated === true) out.truncated = true;
    return out;
  }

  function contentTool(kind) {   // "thumbnail" | "preview"
    const allowed = kind === "thumbnail" ? ["assetId", "generation"] : ["assetId", "generation", "mode", "page"];
    const maxInflight = kind === "thumbnail" ? THUMBNAIL_INFLIGHT_MAX : PREVIEW_INFLIGHT_MAX;
    const inflightKey = kind === "thumbnail" ? "thumbInflight" : "previewInflight";
    return (input, call) => {
      if (!checkInput(input, allowed, ["assetId", "generation"])) return { error: { code: "unavailable" } };
      if (typeof input.assetId !== "string" || !input.assetId) return { error: { code: "unavailable" } };
      let workerMode = kind;
      if (kind === "preview") {
        if (typeof input.mode !== "string" || !PREVIEW_MODES.has(input.mode)) return { error: { code: "unavailable" } };
        if (input.page !== undefined && !Number.isInteger(input.page)) return { error: { code: "unavailable" } };
        workerMode = input.mode;   // image / text / metadata 原样透传
      }
      const rec = instanceFor(call);
      const genErr = checkGeneration(rec, input);
      if (genErr) return { error: { code: genErr } };
      if (rec[inflightKey] >= maxInflight) return { error: { code: "busy" } };   // 兜底限流
      rec[inflightKey] += 1;
      return (async () => {
        try {
          await ensureWorkerReady(rec);
          // worker 重启按换绑处理：代际已自增，带着旧代际来的这次调用不再有效
          if (input.generation !== rec.generation) return contentFailure(rec.generation, "unavailable");
          const resp = await rec.worker.call("content",
            { generation: rec.generation, assetId: input.assetId, mode: workerMode });
          if (!resp || resp.ok !== true) {
            const e = resp && resp.error ? resp.error : {};
            return contentFailure(rec.generation, e.code, e.reason);
          }
          /* 内容层的失败不走 error 通道：worker 只在整帧抛错时才 ok:false，读不出内容是 ok:true + state:"<错误码>"
           * （数据层把 content 的结果原样摊在应答上）。漏掉这一支等于把失败当成功回给页面——页面拿不到字节，
           * 只能按解码失败兜底（2026-12-06 真机取证：SVG 的缩略图位写着解码失败，而不是「暂不支持这种图片格式」） */
          if (resp.state !== "ok") return contentFailure(rec.generation, resp.state, resp.reason);
          return contentSuccess(rec.generation, resp);
        } catch (e) {
          // 超时 / worker 没了：state 只用数据分册 §7 的集合，一律收口为 unavailable
          return contentFailure(rec.generation, e && e.code, e && e.reason);
        } finally {
          rec[inflightKey] = Math.max(0, rec[inflightKey] - 1);
        }
      })();
    };
  }

  /* ---------- assets_request_grant（界面分册 §4.5） ----------
   * 请宿主弹授权框（H12 `grants.request`），再用一次最小的门面读取（listProjects({})）确认授权仍然有效。
   * 模块不自己做授权界面、不写授权文件。为真且该实例已绑定过范围时，对原范围重新做一次
   * 权威校验并按换绑处理（代际自增、view.notify），页面随后重取即可恢复。 */
  async function toolRequestGrant(input, call) {
    if (!checkInput(input, [])) return { error: { code: "unavailable" } };
    if (!enabled) return { error: { code: "unavailable" } };
    const rec = instanceFor(call);
    if (!rec) return { error: { code: "unavailable" } };
    if (!(ctx.sessions && typeof ctx.sessions.listProjects === "function")) {
      return { error: { code: "unavailable", reason: "unsupported" } };   // 宿主能力缺失
    }
    /* 宿主 H12 `ctx.grants.request()`：请持有本视图的窗口弹授权对话框并等用户决定——只弹清单声明的档位；已授予时不弹、
     * 直接回生效档位；用户取消不是错误（回不含新档位的 granted）；没有窗口在听时报 host-unavailable。
     * 门面读取不会弹框：未授权时直接报 not-granted（2026-12-06 真机取证：点「去授权」只看到「未获得授权」）。
     * 较旧的宿主没有这个入口：退回只做门面读取（不弹框，只探测）。授予与否仍以随后的门面读取为准。 */
    const grantsApi = ctx.grants;
    if (grantsApi && typeof grantsApi.request === "function") {
      try {
        await grantsApi.request();
      } catch (e) {
        return { error: { code: facadeErrorCode(e) } };
      }
    }
    let granted;
    try {
      await ctx.sessions.listProjects({});
      granted = true;
    } catch (e) {
      const code = facadeErrorCode(e);
      if (code === "denied") return { granted: false };   // 被拒或取消
      return { error: { code } };
    }
    if (granted && !deactivated && rec.bound && rec.scope) {
      const validated = await validateScope(rec.scope);
      if (validated.ok) {
        rebindInstance(rec, validated);
      } else if (validated.error !== "denied") {
        unbindInstance(rec);   // 原范围已不在权威归属内：回到未绑定态，页面重取显示选择遮罩
      }
      // denied：validateScope 内的 applyDenyAll 已清空并置拒绝态，页面重取照实显示 permission-denied
    }
    return { granted: true };
  }

  /* ---------- assets_open_session（总纲 §7 工具表；宿主事实 §8；唤起分册 §5.10「P4 接入」） ----------
   * 「打开来源会话」：宿主内的会话级导航（动作分册 §1：宿主内会话跳转不在文件动作分册内）。
   * 宿主 preload 桥没有 openSession，会话导航只能经扩展进程的 ctx.sessions.openSession，且只有会话级
   * （宿主事实 §8）——不承诺消息级定位，也不写任何票据。
   * refId 的解析面是实例内的 refSessions 映射（只有 references 应答登记过的引用；换绑 / 解绑 / 拒绝态清空，
   * 与代际绑定同生共死）：映射里没有 = 当前代际解析不到，与 worker 对未知 refId 的口径一致
   * （数据分册 §3：stale_generation/unknown_reference）。
   * 「已授权的」：门面是授权的唯一权威（分册 §5.7）——导航前用目标会话的一次 summary 读取确认授权仍有效
   * （未授权时宿主直接抛 not-granted、不弹框，宿主事实 §5），顺带核对目标仍是本机 app 会话；
   * openSession 本身只接受会话级、按 ext-open-request 路径的同款入参 {sessionId}。
   * 宿主没有 openSession 入口（较旧版本）→ navigation_unsupported（总纲 §8 错误码表内的导航专用码）。 */
  function rememberRefSession(rec, refId, sessionId) {
    const m = rec.refSessions;
    if (!m) return;
    if (!m.has(refId) && m.size >= REF_INDEX_MAX) {
      const oldest = m.keys().next().value;   // 满员淘汰最旧（Map 插入序）
      if (oldest !== undefined) m.delete(oldest);
    }
    m.set(refId, sessionId);
  }

  async function toolOpenSession(input, call) {
    if (!enabled) return { error: { code: "unavailable" } };   // 与 targets / select_scope 同口径
    if (!checkInput(input, ["refId", "generation"], ["refId", "generation"])) {
      return { error: { code: "unavailable" } };
    }
    if (typeof input.refId !== "string" || !REF_ID_RE.test(input.refId)) {
      return { error: { code: "unavailable" } };
    }
    const rec = instanceFor(call);
    const genErr = checkGeneration(rec, input);
    if (genErr) return { error: { code: genErr } };
    const sessionId = rec.refSessions.get(input.refId);
    if (!sessionId) return { error: { code: "stale_generation", reason: "unknown_reference" } };
    if (!(ctx.sessions && typeof ctx.sessions.openSession === "function")) {
      return { error: { code: "navigation_unsupported" } };   // 宿主导航能力缺失：按规格码降级
    }
    try {
      const row = extractSessionRow(await ctx.sessions.readSession({ sessionId, view: "summary" }));
      const s = row && row.session;
      if (!s || !isLocalAppRef(s)) return { error: { code: "scope_mismatch" } };   // 目标已不是本机 app 会话
      grantDenied = false;   // 门面读成功即授权仍在（分册 §5.7 的同一纪律）
      await ctx.sessions.openSession({ sessionId });
      return { ok: true, generation: rec.generation, sessionId };
    } catch (e) {
      const code = facadeErrorCode(e);
      if (code === "denied") applyDenyAll();   // 门面明确没授权：全部实例进入拒绝态（分册 §5.7）
      return { error: { code } };
    }
  }

  /* ---------- P4 文件动作（动作分册 §4 / §6 / §8） ---------- */

  /* 票据原子写（动作分册 §4）：票据号由调用方铸好（登记账本与暂存路径用的是同一个号）；
   * ping 只有五个键，其余动作是全部九个；≤4 KiB；写不出回 null */
  function writeTicketFile(ticket, fields) {
    const payload = { v: 1, ticket, action: fields.action, createdAt: now(), ttlMs: TICKET_TTL_MS };
    if (fields.action !== "ping") {
      payload.source = fields.source;
      payload.path = fields.path;
      payload.sizeBytes = fields.sizeBytes;
      payload.suggestedName = fields.suggestedName;
    }
    const text = JSON.stringify(payload);
    if (Buffer.byteLength(text, "utf8") > TICKET_MAX_BYTES) return null;
    try {
      atomicWriteText(runtimeDir, TICKET_PREFIX + ticket + ".json", text);
    } catch {
      return null;
    }
    return ticket;
  }

  /* 动作账本（动作分册 §8）：actionRef 是句柄表里类型 action 的条目，只读不消费——
   * 页面在结果到达前后反复查状态；条目记票据号、动作、所属实例、代际、状态与结果。 */
  function registerAction(entry) {
    return mintHandle(Object.assign({ type: "action" }, entry));
  }

  function decInflight(instanceId) {
    const rec = instances.get(instanceId);
    if (rec) rec.actionInflight = Math.max(0, rec.actionInflight - 1);
  }

  function settleAction(id, entry, status, error, reason) {
    entry.status = status;
    if (error) entry.error = error;
    if (reason) entry.reason = reason;
    entry.settledAt = now();
    entry.expiresAt = entry.settledAt + ACTION_LEDGER_MS;   // 定稿 10 分钟后删除
    decInflight(entry.instanceId);
    scheduleNotify();
  }

  /* 待定超 65 秒的结算与过期条目清理（动作分册 §8）：不新增定时器，在状态查询、结果处理与
   * 登记新动作时惰性做。另存为以外的待定动作按 failed/timeout 结算——另存为的对话框可以开很久，等主进程的结果。 */
  function sweepExpiredActions() {
    const t = now();
    for (const [id, e] of Array.from(handleTable)) {
      if (e.type !== "action") continue;
      if (e.status === "pending") {
        if (e.action !== "export" && t - e.createdAt > ACTION_SETTLE_MS) {
          settleAction(id, e, "failed", "timeout");
        } else if (t - e.createdAt > (e.action === "export" ? STAGING_OPEN_TTL_MS : HANDLE_TTL_MS)) {
          handleTable.delete(id);   // 待定过期删除：另存为的对话框可以开很久，等 60 分钟（与暂存 TTL 对齐），其余 10 分钟
          decInflight(e.instanceId);
        }
        continue;
      }
      if (e.expiresAt < t) handleTable.delete(id);
    }
  }

  /* ---------- 暂存文件（动作分册 §6） ---------- */
  function rmStagingRoot() {
    try { fs.rmSync(path.join(runtimeDir, STAGING_DIR_NAME), { recursive: true, force: true }); } catch { /* ignore */ }
  }

  function rmStagingTicket(ticket) {
    try { fs.rmSync(path.join(runtimeDir, STAGING_DIR_NAME, ticket), { recursive: true, force: true }); } catch { /* ignore */ }
  }

  /* 打开的暂存顺带清理：超过 60 分钟的整份删；仍多于 8 份的按最旧删。
   * 只在「新建暂存」「激活」「关闭」三个时机调用，不新增定时器。 */
  function sweepStaging() {
    const root = path.join(runtimeDir, STAGING_DIR_NAME);
    let names;
    try { names = fs.readdirSync(root); } catch { return; }
    const dirs = [];
    for (const name of names) {
      let st = null;
      try { st = fs.statSync(path.join(root, name)); } catch { continue; }
      if (!st.isDirectory()) continue;
      if (now() - st.mtimeMs > STAGING_OPEN_TTL_MS) { rmStagingTicket(name); continue; }
      dirs.push({ name, mtimeMs: st.mtimeMs });
    }
    dirs.sort((a, b) => a.mtimeMs - b.mtimeMs);
    while (dirs.length > STAGING_KEEP_MAX) {
      rmStagingTicket(dirs.shift().name);
    }
  }

  /* 落暂存：<运行目录>/assets-staging/<ticket>/<suggestedName>，目录 0o700、文件 0o600，
   * 先写同目录点开头的临时文件再改名。任何一步失败清掉这份目录并回 null。 */
  function stageAttachment(ticket, name, data) {
    const dir = path.join(runtimeDir, STAGING_DIR_NAME, ticket);
    try {
      fs.mkdirSync(path.join(runtimeDir, STAGING_DIR_NAME), { recursive: true, mode: 0o700 });
      fs.mkdirSync(dir, { mode: 0o700 });
      fs.chmodSync(path.join(runtimeDir, STAGING_DIR_NAME), 0o700);
      fs.chmodSync(dir, 0o700);
      const bytes = Buffer.from(String(data), "base64");
      const tmp = path.join(dir, "." + name + ".tmp." + process.pid + "." + now());
      fs.writeFileSync(tmp, bytes, { mode: 0o600 });
      try {
        fs.chmodSync(tmp, 0o600);
        fs.renameSync(tmp, path.join(dir, name));
      } catch (e) {
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        throw e;
      }
      return bytes.length;
    } catch {
      rmStagingTicket(ticket);
      return null;
    }
  }

  /* ---------- 结果处理（动作分册 §4）：运行目录事件管线里优先处理 assets-result-*.json（读出即删） ---------- */
  function applyResult(payload) {
    if (payload.ticket === probeTicket && (bridgeState === "probing" || bridgeState === "stale")) {
      // ping 的结果驱动能力状态（动作分册 §7）：结果文件只出自主进程的赎回链（先校验后原子写），所以任何
      // 合形结果都证明桥在——succeeded 是直接应答，failed（排队过期、multi_window 被拒）同样是活着的证据
      probeTicket = null;
      bridgeState = "ok";
      scheduleNotify();
      return;
    }
    let entryId = null;
    let entry = null;
    for (const [id, e] of handleTable) {
      if (e.type === "action" && e.ticket === payload.ticket) { entryId = id; entry = e; break; }
    }
    if (!entry || entry.status !== "pending") return;   // 未知票据 / 已结算（一次性）：忽略
    if (payload.state === "succeeded") settleAction(entryId, entry, "succeeded");
    else if (payload.state === "cancelled") settleAction(entryId, entry, "cancelled");
    else settleAction(entryId, entry, "failed", payload.error, payload.reason);
    if (entry.action === "export" && entry.staged) rmStagingTicket(entry.ticket);   // 另存为的暂存结果到达即删
  }

  function processResultFiles() {
    let names;
    try { names = fs.readdirSync(runtimeDir); } catch { return; }
    for (const name of names) {
      const m = RESULT_RE.exec(name);
      if (!m) continue;
      const full = path.join(runtimeDir, name);
      const payload = readJsonSafe(full);
      try { fs.unlinkSync(full); } catch { /* ignore */ }   // 读出即删
      if (!validResultShape(payload, m[1])) {
        diag("result_malformed");   // 畸形结果删除并忽略，不影响账本
        continue;
      }
      applyResult(payload);
    }
  }

  /* 作废（动作分册 §8 末段）：换绑、解绑、进入拒绝态、关闭开关时，这些实例上尚未被赎回的待定动作
   * （票据文件还在）立即作废——删票据与暂存、结算 cancelled/scope_changed；已被主进程读走的
   * 留给主进程收尾（另存为可能正开着对话框，暂存不能删），结果到达后照常入账，只是不再有页面来取。 */
  function invalidateInstanceActions(rec) {
    if (!rec) return;
    for (const [id, e] of Array.from(handleTable)) {
      if (e.type !== "action" || e.instanceId !== rec.instanceId || e.status !== "pending") continue;
      const ticketPath = path.join(runtimeDir, TICKET_PREFIX + e.ticket + ".json");
      let present = false;
      try { present = fs.existsSync(ticketPath); } catch { /* ignore */ }
      if (!present) continue;
      try { fs.unlinkSync(ticketPath); } catch { /* ignore */ }
      if (e.staged) rmStagingTicket(e.ticket);
      settleAction(id, e, "cancelled", undefined, "scope_changed");
    }
  }

  /* ---------- 四个动作工具（动作分册 §8） ----------
   * 写票据之前的同步失败表：开关与能力 → 实例与代际 → 在途上限 → worker locator →
   * 选目标（file 优先；附件类走暂存）→ changed 确认 → open 的可执行后缀 → 需要暂存的落暂存 →
   * 登记账本 → 原子写票据。任何工具应答、通知、日志里都不出现路径或文件名。 */
  function actionGateError() {
    if (!enabled) return { code: "unavailable", reason: "disabled" };
    if (bridgeState === "zero") return { code: "unavailable", reason: "zero_patch" };
    if (bridgeState === "probing") return { code: "unavailable", reason: "bridge_probing" };
    if (bridgeState !== "ok") return { code: "unavailable", reason: "bridge_unavailable" };
    if (!capabilitiesOut().actions) return { code: "unavailable", reason: "actions_unsupported" };
    return null;
  }

  /* worker 的调用失败（ok:false 整帧抛错）与内容层失败（ok:true + state 不是 ok）都按既有
   * 「内容层失败」纪律收口：码只出数据分册 §7 的集合，reason 只出数据分册 §3 列出的短标记；
   * 不把失败当成功。 */
  function actionLocatorError(e) {
    const code = workerErrorCode(e);
    const knownReason = e && typeof e.reason === "string" && ACTION_LOCATOR_REASONS.has(e.reason) ? e.reason : null;
    return { error: { code: ACK_ERROR_CODES.has(code) ? code : "unavailable", ...(knownReason ? { reason: knownReason } : {}) } };
  }

  function actionContentFailure(code, reason) {
    const known = typeof code === "string" && CONTENT_ERROR_CODES.has(code);
    const knownReason = typeof reason === "string" && CONTENT_ERROR_REASONS.has(reason) ? reason : null;
    return { error: { code: known ? code : "unavailable", ...(knownReason ? { reason: knownReason } : {}) } };
  }

  function actionTool(action) {   // "open" | "reveal" | "export" | "copy-path"
    return (input, call) => {
      if (!checkInput(input, ["assetId", "generation", "viewCurrent"], ["assetId", "generation"])) {
        return { error: { code: "unavailable" } };
      }
      if (typeof input.assetId !== "string" || !input.assetId) return { error: { code: "unavailable" } };
      if (input.viewCurrent !== undefined && typeof input.viewCurrent !== "boolean") {
        return { error: { code: "unavailable" } };
      }
      const gate = actionGateError();
      if (gate) return { error: gate };
      const rec = instanceFor(call);
      const genErr = checkGeneration(rec, input);
      if (genErr) return { error: { code: genErr } };
      if (rec.actionInflight >= ACTION_INFLIGHT_MAX) return { error: { code: "busy" } };
      rec.actionInflight += 1;   // 同步占位：登记成功前失败都在 finally 归还
      return (async () => {
        let claimReleased = false;
        try {
          await ensureWorkerReady(rec);
          // worker 意外退出 / 空闲退出后的重启按换绑处理：代际已自增，带着旧代际来的这次调用不再有效
          if (input.generation !== rec.generation) return { error: { code: "stale_generation" } };
          const resp = await rec.worker.call("locator", { generation: rec.generation, assetId: input.assetId });
          if (!resp || resp.ok !== true) {
            return actionLocatorError(resp && resp.error ? resp.error : {});
          }
          const file = resp.file && typeof resp.file === "object" && typeof resp.file.path === "string" && resp.file.path
            ? resp.file : null;
          const suggestedName = tightenName(resp.suggestedName);
          let target;
          if (file) {
            target = {
              source: "reference",
              path: file.path,
              sizeBytes: typeof file.sizeBytes === "number" && Number.isFinite(file.sizeBytes) && file.sizeBytes >= 0
                ? Math.floor(file.sizeBytes) : 0,
              changed: file.changed === true,
            };
          } else if (resp.kind === "artifact" || resp.kind === "inline") {
            target = { source: "staged" };   // 附件类没有可直接打开的真实文件，走暂存（动作分册 §6）
          } else {
            return { error: { code: "unavailable", reason: "no_target" } };   // 引用类没有 file：定位不到可用目标
          }
          if ((action === "reveal" || action === "copy-path") && target.source === "staged") {
            return { error: { code: "unavailable", reason: "no_original_file" } };   // 保存在会话记录里，没有原文件
          }
          if (target.source === "reference" && target.changed && input.viewCurrent !== true) {
            return { error: { code: "changed", reason: "view_current_required" } };
          }
          if (!suggestedName) return { error: { code: "unavailable", reason: "no_target" } };
          if (action === "open" && (isExecName(target.path) || isExecName(resp.suggestedName))) {
            return { error: { code: "denied", reason: "executable_file" } };   // 写票据之前就拒，页面立刻得到原因
          }
          const ticket = crypto.randomBytes(16).toString("hex");
          let stagedSize = 0;
          if (target.source === "staged") {
            const content = await rec.worker.call("content",
              { generation: rec.generation, assetId: input.assetId, mode: "file" });
            if (!content || content.ok !== true || content.state !== "ok") {
              const e = content && content.ok === true
                ? { code: content.state, reason: content.reason }
                : (content && content.error ? content.error : {});
              return actionContentFailure(e.code, e.reason);
            }
            if (typeof content.data !== "string") return actionContentFailure("unavailable");
            stagedSize = stageAttachment(ticket, suggestedName, content.data);
            if (stagedSize === null) return { error: { code: "unavailable", reason: "no_target" } };
            sweepStaging();   // 新建暂存时机顺带清理（动作分册 §6：只在这三个时机做，不新增定时器）
          }
          claimReleased = true;   // 登记起在途计数归账本管（结算时归还）
          const actionRef = registerAction({
            ticket, action, instanceId: rec.instanceId, generation: rec.generation,
            status: "pending", createdAt: now(), staged: target.source === "staged",
          });
          const written = writeTicketFile(ticket, {
            action,
            source: target.source,
            path: target.source === "reference"
              ? ticketPathForm(target.path)   // 数据层的正斜杠规范形 → 本平台原生分隔符（主进程按 path.win32 校验形状）
              : path.join(runtimeDir, STAGING_DIR_NAME, ticket, suggestedName),
            sizeBytes: target.source === "reference" ? target.sizeBytes : stagedSize,
            suggestedName,
          });
          if (!written) {
            // 票据写不出来：这个动作永远跑不了，按失败结算并清掉刚落的暂存
            if (target.source === "staged") rmStagingTicket(ticket);
            settleAction(actionRef, handleTable.get(actionRef), "failed", "unavailable");
            return { error: { code: "unavailable" } };
          }
          sweepExpiredActions();   // 新动作登记时顺带惰性结算与清理
          return { ok: true, actionRef, action, generation: rec.generation };
        } catch (e) {
          const knownReason = e && typeof e.reason === "string"
            && (ACTION_LOCATOR_REASONS.has(e.reason) || e.reason === "call_timeout") ? e.reason : null;
          return { error: { code: workerErrorCode(e), ...(knownReason ? { reason: knownReason } : {}) } };
        } finally {
          if (!claimReleased) rec.actionInflight = Math.max(0, rec.actionInflight - 1);
        }
      })();
    };
  }

  /* ---------- assets_action_status（动作分册 §8） ----------
   * 只认类型 action 的句柄；应答 {ok, actionRef, action, status, error?, generation}：
   * failed 时 error 是 {code, reason?}（与同步失败同形），cancelled/scope_changed 只带 reason。 */
  function toolActionStatus(input, call) {
    if (!checkInput(input, ["actionRef"], ["actionRef"]) || typeof input.actionRef !== "string") {
      return { error: { code: "unavailable" } };
    }
    const rec = instanceFor(call);
    if (!rec) return { error: { code: "unavailable" } };
    sweepExpiredActions();   // 惰性结算与清理（没有定时器）
    const entry = peekHandle(input.actionRef);
    if (!entry || entry.type !== "action" || entry.instanceId !== rec.instanceId) {
      return { error: { code: "expired" } };   // 未知、过期或不属于本实例；句柄只读不消费
    }
    const out = { ok: true, actionRef: input.actionRef, action: entry.action, status: entry.status,
      generation: entry.generation };
    if (entry.status === "failed") {
      out.error = { code: entry.error || "unavailable", ...(entry.reason ? { reason: entry.reason } : {}) };
    } else if (entry.reason) {
      out.reason = entry.reason;
    }
    return out;
  }

  /* ---------- 处理器防抛（界面分册 §2 第 5 条 / §4） ----------
   * 宿主把处理器 throw 包成 {isError:true, content:[{type:"text"}]}（无错误码），页面识别不了：
   * 任何路径都不得 throw，一律回结构化结果；invalid_input 是协议层错误，同样不进页面。 */
  function toolCrashResult(e) {
    diag("tool_handler_failed");
    return { error: { code: workerErrorCode(e) } };
  }

  function safeTool(fn) {
    return (input, call) => {
      try {
        const r = fn(input, call);
        if (r && typeof r.then === "function") return r.catch(toolCrashResult);
        return r;
      } catch (e) {
        return toolCrashResult(e);
      }
    };
  }

  function viewTools() {
    const listTool = toolPassthrough("list",
      (rec, input) => {
        const params = { generation: rec.generation };
        if (input.filter !== undefined) params.filter = input.filter;
        if (input.sort !== undefined) params.sort = input.sort;
        if (input.cursor !== undefined) params.cursor = input.cursor;
        if (input.limit !== undefined) params.limit = input.limit;
        return params;
      },
      {
        allowed: ["filter", "sort", "cursor", "limit", "generation"],
        required: ["generation"],
        project: (resp) => ({
          items: Array.isArray(resp.items) ? resp.items : [],
          ...(resp.nextCursor !== undefined && resp.nextCursor !== null ? { nextCursor: resp.nextCursor } : {}),
          filteredCount: typeof resp.filteredCount === "number" ? resp.filteredCount : 0,
          counts: resp.counts || null,
          complete: resp.complete === true,
        }),
      });
    const sessionsTool = toolPassthrough("sessions",
      (rec, input) => {
        const params = { generation: rec.generation };
        if (input.cursor !== undefined) params.cursor = input.cursor;
        if (input.limit !== undefined) params.limit = input.limit;
        return params;
      },
      {
        allowed: ["cursor", "limit", "generation"],
        required: ["generation"],
        project: (resp) => ({
          items: Array.isArray(resp.items) ? resp.items : [],
          ...(resp.nextCursor !== undefined && resp.nextCursor !== null ? { nextCursor: resp.nextCursor } : {}),
          complete: resp.complete === true,
        }),
      });
    const detailTool = toolPassthrough("detail",
      (rec, input) => ({ generation: rec.generation, assetId: input.assetId }),
      {
        allowed: ["assetId", "cursor", "generation"],
        required: ["assetId", "generation"],
        project: (resp) => ({ asset: resp.asset || null }),
      });
    const referencesTool = toolPassthrough("references",
      (rec, input) => {
        const params = { generation: rec.generation, assetId: input.assetId };
        if (input.cursor !== undefined) params.cursor = input.cursor;
        return params;
      },
      {
        allowed: ["assetId", "cursor", "generation"],
        required: ["assetId", "generation"],
        project: (resp, rec) => {
          const items = Array.isArray(resp.items) ? resp.items : [];
          // 登记本实例引用页出现过的 refId → sessionId（assets_open_session 的解析面）；
          // refId 与 sessionId 都按 worker 投影的原样值、过一遍形状门（坏条目不登记，宁可在导航时拒绝）
          if (rec) {
            for (const it of items) {
              if (it && typeof it.refId === "string" && REF_ID_RE.test(it.refId)
                && typeof it.sessionId === "string" && SESSION_ID_RE.test(it.sessionId)) {
                rememberRefSession(rec, it.refId, it.sessionId);
              }
            }
          }
          return {
            items,
            ...(resp.nextCursor !== undefined && resp.nextCursor !== null ? { nextCursor: resp.nextCursor } : {}),
          };
        },
      });
    const withGeneration = (schema) => Object.assign({}, schema, { generation: { type: "number" } });
    const strict = (properties) => ({ type: "object", properties, additionalProperties: false });
    return {
      assets_snapshot: {
        description: "Read session assets snapshot (status, scope label, generation, capabilities, progress, counts)",
        inputSchema: strict({}),
        run: safeTool(toolSnapshot),
      },
      assets_list: {
        description: "List assets in the bound scope (keyset paging)",
        inputSchema: strict(withGeneration({
          filter: { type: "object" }, sort: { type: "string" }, cursor: { type: "string" }, limit: { type: "number" },
        })),
        run: safeTool(listTool),
      },
      assets_sessions: {
        description: "List member sessions of the bound project scope",
        inputSchema: strict(withGeneration({ cursor: { type: "string" }, limit: { type: "number" } })),
        run: safeTool(sessionsTool),
      },
      assets_targets: {
        description: "List selectable scopes as opaque tokens (projects, member sessions, parent project)",
        inputSchema: strict({
          cursor: { type: "string" }, project: { type: "string" }, session: { type: "string" }, parent: { type: "boolean" },
        }),
        run: safeTool(toolTargets),
      },
      assets_select_scope: {
        description: "Rebind this view instance to the scope a targets token stands for (authoritative re-validation)",
        inputSchema: strict({ scopeToken: { type: "string" } }),
        run: safeTool(toolSelectScope),
      },
      assets_refresh: {
        description: "Refresh the bound scope index",
        inputSchema: strict(withGeneration({})),
        run: safeTool(toolRefresh),
      },
      assets_detail: {
        description: "Read one asset's metadata projection",
        inputSchema: strict(withGeneration({ assetId: { type: "string" }, cursor: { type: "string" } })),
        run: safeTool(detailTool),
      },
      assets_references: {
        description: "List references of one asset (keyset paging)",
        inputSchema: strict(withGeneration({ assetId: { type: "string" }, cursor: { type: "string" } })),
        run: safeTool(referencesTool),
      },
      assets_thumbnail: {
        description: "Bounded original bytes of one asset for page-side scaling",
        inputSchema: strict(withGeneration({ assetId: { type: "string" } })),
        run: safeTool(contentTool("thumbnail")),
      },
      assets_preview: {
        description: "Bounded content of one asset (image bytes, text prefix, or metadata only)",
        inputSchema: strict(withGeneration({ assetId: { type: "string" }, mode: { type: "string" }, page: { type: "number" } })),
        run: safeTool(contentTool("preview")),
      },
      assets_request_grant: {
        description: "Trigger one minimal facade read so the host can show its grant dialog; reports the user's decision",
        inputSchema: strict({}),
        run: safeTool(toolRequestGrant),
      },
      assets_open: {
        description: "Open one asset's real file with the system default app (ticketed; executables are refused)",
        inputSchema: strict(withGeneration({ assetId: { type: "string" }, viewCurrent: { type: "boolean" } })),
        run: safeTool(actionTool("open")),
      },
      assets_reveal: {
        description: "Reveal one asset's original file in the file manager (ticketed)",
        inputSchema: strict(withGeneration({ assetId: { type: "string" }, viewCurrent: { type: "boolean" } })),
        run: safeTool(actionTool("reveal")),
      },
      assets_export: {
        description: "Save one asset's bytes via the host save dialog (ticketed; never overwrites silently)",
        inputSchema: strict(withGeneration({ assetId: { type: "string" }, viewCurrent: { type: "boolean" } })),
        run: safeTool(actionTool("export")),
      },
      assets_copy_path: {
        description: "Copy one asset's original file path to the clipboard (ticketed; attachments have no original)",
        inputSchema: strict(withGeneration({ assetId: { type: "string" }, viewCurrent: { type: "boolean" } })),
        run: safeTool(actionTool("copy-path")),
      },
      assets_open_session: {
        description: "Open the session owning one reference in the host sidebar (grant-checked, session-level)",
        inputSchema: strict(withGeneration({ refId: { type: "string" } })),
        run: safeTool(toolOpenSession),
      },
      assets_action_status: {
        description: "Read a registered file action's real result (pending / succeeded / cancelled / failed)",
        inputSchema: strict({ actionRef: { type: "string" } }),
        run: safeTool(toolActionStatus),
      },
    };
  }

  /* ---------- 视图与启动器（分册 §5.3） ---------- */
  function ensureRegistered() {
    if (viewRegistered || deactivated) return;
    try {
      disposables.push(ctx.views.register(VIEW_ID, {
        entry: "./extension-view-assets.js",
        onDidOpen(view) {
          try { handleViewOpened(view); } catch { diag("open_handler_failed"); }
        },
        tools: viewTools(),
        resources: {
          [STATE_URI]: {
            mimeType: "application/json",
            read: async () => JSON.stringify({ ts: now() }),
          },
        },
      }));
      viewRegistered = true;
    } catch (e) {
      diag("register_failed");
      try { log.warn("assets view register failed:", e && e.code ? e.code : "unknown"); } catch { /* ignore */ }
    }
  }

  function applyLauncherVisibility() {
    try {
      // 开 → visible:null 恢复清单默认；关 → visible:false（分册 §5.3）
      ctx.slots.update(LAUNCHER_ITEM_ID, { visible: enabled ? null : false }, "app");
    } catch { diag("slot_update_failed"); }
  }

  /* ---------- 配置重读（分册 §2.1：运行目录事件里 config.json 变化时重读） ---------- */
  function readEnabled() {
    return enabledFromConfig(readJsonSafe(configPath));
  }

  function applyConfigChange() {
    if (deactivated) return;
    const was = enabled;
    enabled = readEnabled();
    if (enabled === was) return;
    if (enabled) {
      enableNow();
      scheduleNotify();
      notifyStatusChange();
    } else {
      // 关闭：零足迹——不处理请求文件、不写任何文件；已注册的视图保持注册但不再做任何工具工作；
      // 实例全部解绑（代际自增 + 通知）、worker 终止、pending 丢弃（不写应答）；
      // 未赎回的待定动作作废、整个暂存目录删除（动作分册 §6 / §8 末段）
      for (const rec of instances.values()) {
        cancelInflight(rec);
        rec.bound = false;
        rec.denied = false;
        invalidateInstanceActions(rec);
        rec.requestId = null;
        rec.windowKey = null;
        rec.scope = null;
        rec.label = "";
        rec.members = [];
        rec.partial = false;
        rec.projectRef = null;
        rec.generation = Math.min(GEN_MAX, rec.generation + 1);
        if (rec.generation > genCounter) genCounter = rec.generation;
      }
      pending.clear();
      rmStagingRoot();
      applyLauncherVisibility();
      state = viewRegistered ? "disabled" : "inactive";
      scheduleNotify();
      notifyStatusChange();
    }
  }

  function scheduleConfigReload() {
    if (deactivated) return;
    if (configDebounce) clearTimeout(configDebounce);
    configDebounce = setTimeout(() => {
      configDebounce = null;
      applyConfigChange();
    }, NOTIFY_DEBOUNCE_MS);
    if (typeof configDebounce.unref === "function") configDebounce.unref();
  }

  /* ---------- 运行目录事件（共享事件源；无共享源时自建监听 + 轮询，行情挂载同款） ---------- */
  function onSharedRuntimeEvent(filename) {
    if (deactivated) return;
    const name = filename === null || filename === undefined ? "" : String(filename);
    if (name === "" || name === CONFIG_FILE) scheduleConfigReload();
    if (name === "" || name.startsWith("assets-")) scheduleProcessRequests();
  }

  function ensureOwnWatch() {
    if (ownWatcher || deactivated || unsubRuntimeEvents) return;
    try {
      fs.mkdirSync(runtimeDir, { recursive: true });
      const w = fs.watch(runtimeDir, (_eventType, filename) => {
        onSharedRuntimeEvent(filename);
      });
      w.on("error", () => {
        // 报 error 后 watcher 不再派发：关掉，留给轮询重建（防 error → 重建 → error 忙循环）
        if (ownWatcher === w) ownWatcher = null;
        try { w.close(); } catch { /* ignore */ }
        if (now() - lastWatcherErrorPollAt >= ACK_POLL_MS) {
          lastWatcherErrorPollAt = now();
          onSharedRuntimeEvent("");
        }
      });
      ownWatcher = w;
    } catch { /* 目录暂不可用：轮询时再试 */ }
  }

  function stopWatches() {
    if (configDebounce) { clearTimeout(configDebounce); configDebounce = null; }
    if (reqDebounce) { clearTimeout(reqDebounce); reqDebounce = null; }
    if (ownPollTimer) { clearInterval(ownPollTimer); ownPollTimer = null; }
    if (ownWatcher) { try { ownWatcher.close(); } catch { /* ignore */ } ownWatcher = null; }
    if (unsubRuntimeEvents) {
      try { unsubRuntimeEvents(); } catch { /* ignore */ }
      unsubRuntimeEvents = null;
    }
  }

  /* ---------- 宿主能力检测（分册 §5.2） ---------- */
  function capabilityMissing() {
    const s = ctx.sessions;
    if (!(s && typeof s.listProjects === "function" && typeof s.listSessions === "function"
      && typeof s.readSession === "function")) return "sessions";
    if (!(ctx.views && typeof ctx.views.register === "function" && typeof ctx.views.open === "function")) return "views";
    if (!(ctx.slots && typeof ctx.slots.update === "function")) return "slots";
    // 没有共享事件源时本模块会自建监听（行情挂载同款回退），不算缺能力
    return null;
  }

  /* ---------- 清单声明门（行情挂载同款）：清单没有本视图贡献时完全静默 ---------- */
  function manifestDeclaresAssets() {
    try {
      if (!pluginPath) return true;
      for (const rel of [".zcode-plugin/plugin.json", ".claude-plugin/plugin.json"]) {
        let raw = null;
        try { raw = JSON.parse(fs.readFileSync(path.join(pluginPath, rel), "utf8")); } catch { continue; }
        const views = raw && raw.extension && raw.extension.contributes && raw.extension.contributes.views;
        const slots = raw && raw.slots;
        const hasView = Array.isArray(views) && views.some((v) => v && v.id === VIEW_ID);
        const hasLauncher = Array.isArray(slots && slots["sidePane.launcher"])
          && slots["sidePane.launcher"].some((x) => x && x.id === LAUNCHER_ITEM_ID);
        return Boolean(hasView || hasLauncher);
      }
      return true;   // 两份清单都读不到：照常挂载（宿主裁决）
    } catch {
      return true;
    }
  }

  /* ---------- activate / deactivate（分册 §5.1 / §5.12） ---------- */
  /* 状态变化通知入口：extension-main 据此重写 ext-status.json，主桥才读得到新的 sessionAssets（分册 §2.3） */
  function notifyStatusChange() {
    if (typeof d.onStatusChange === "function") {
      try { d.onStatusChange(); } catch { /* ignore */ }
    }
  }
  /* 订阅运行目录事件（共享事件源优先；没有就自建监听 + 轮询，行情挂载同款）。开关关闭时也保留这一份订阅：
   * 它是感知「开关在运行期打开」的唯一来源——关闭状态下轮询拍每 10 秒读一次 config.json，此外没有任何动作 */
  function subscribeRuntimeEvents() {
    if (unsubRuntimeEvents || ownWatcher || deactivated) return;
    if (d.onRuntimeDirEvent) {
      unsubRuntimeEvents = d.onRuntimeDirEvent(onSharedRuntimeEvent);
    } else {
      ensureOwnWatch();
      ownPollTimer = setInterval(() => onSharedRuntimeEvent(""), ACK_POLL_MS);
      if (typeof ownPollTimer.unref === "function") ownPollTimer.unref();
    }
  }
  /* 开关打开（激活时或运行期）：查宿主能力 → 清上一代文件 → 注册视图与启动器。可重复调用 */
  function enableNow() {
    const missing = capabilityMissing();
    if (missing) {
      state = "unsupported";
      unsupportedReason = "unsupported-version";
      diag("unsupported:" + missing);
      try { ctx.slots.update(LAUNCHER_ITEM_ID, { visible: false }, "app"); } catch { /* 能隐藏就隐藏，失败吞掉 */ }
      // 只有用户开着开关才记这一条：旧宿主缺门面是预期情形，缺省关闭的用户不该在日志里看到它
      try { log.warn("assets mount disabled: unsupported-version"); } catch { /* ignore */ }
      return;
    }
    // Zero-Patch（运行目录没有主桥）下仍可原生激活：只有启动器入口、页面未绑定态、不读请求文件
    zeroPatch = (() => {
      try { return !fs.existsSync(path.join(runtimeDir, HOST_BRIDGE_MARKER)); } catch { return true; }
    })();
    cleanupAllFamilies();   // 上一代四族文件都早于本次启用，一律视为过期，不重放
    rmStagingRoot();   // 激活时清掉上一代留下的整个暂存目录（动作分册 §6）
    bridgeState = zeroPatch ? "zero" : "unknown";   // 探测状态随这次启用重算（动作分册 §7）
    probeTicket = null;
    probeMisses = 0;
    ensureRegistered();
    applyLauncherVisibility();
    state = viewRegistered ? "active" : "inactive";
  }
  async function activate() {
    if (activated || deactivated) return;
    activated = true;
    try {
      if (!manifestDeclaresAssets()) {
        diag("manifest_not_declared");   // 零注册、零订阅：清单没有会话资源中心贡献（旧清单 / 未整合的安装）
        state = "inactive";
        return;
      }
      enabled = readEnabled();
      if (enabled) {
        enableNow();
      } else {
        // 关闭（缺省）：零足迹——不查宿主能力、不清文件、不注册、不写任何文件；只把启动器条目藏起来
        state = "disabled";
        try { ctx.slots.update(LAUNCHER_ITEM_ID, { visible: false }, "app"); } catch { /* 能隐藏就隐藏，失败吞掉 */ }
      }
      subscribeRuntimeEvents();
    } catch (e) {
      // 任何失败吞在模块内：「模块禁用 + 原因」，activate 绝不抛；日志只记错误码，不记异常文本
      state = "inactive";
      diag("activate_failed");
      try { log.error("assets mount disabled:", e && e.code ? e.code : "activate_failed"); } catch { /* ignore */ }
    }
    notifyStatusChange();
  }

  /* 同步、幂等、≤300ms（分册 §5.12） */
  function deactivate() {
    if (deactivated) return;
    deactivated = true;
    state = "inactive";
    // 逐实例取消在途查询、终止 worker；仍在 pending 的请求写 failed/unavailable
    // （停用是内部收尾，不走「关闭态不写文件」的门——此刻开关仍开着，这些应答是给主进程的最后交代）
    for (const rec of instances.values()) cancelInflight(rec);
    for (const entry of pending.values()) {
      if (entry.req.scope !== null) writeAck(entry.req, "failed", null, "unavailable", { ignoreGates: true });
    }
    pending.clear();
    for (const w of Array.from(workerProxies)) {
      try { w.kill(); } catch { /* ignore */ }
    }
    workerProxies.clear();
    stopWatches();
    try { if (notifyTimer) { clearTimeout(notifyTimer); notifyTimer = null; } } catch { /* ignore */ }
    try { ctx.slots.update(LAUNCHER_ITEM_ID, { visible: null }, "app"); } catch { /* 恢复清单默认值，失败吞掉 */ }
    for (const dsp of disposables.splice(0)) {
      try { if (dsp && typeof dsp.dispose === "function") dsp.dispose(); } catch { /* ignore */ }
    }
    viewRegistered = false;
    instances.clear();
    handleTable.clear();   // 句柄表与动作账本随扩展进程消失（动作分册 §8：换代即全部失效）
  }

  return {
    activate,
    deactivate,
    /* ext-status.json 口径（负责人接线）：sessionAssets 只在 state === "active" 时为 true */
    status: () => {
      const out = { state, viewRegistered };
      if (state === "unsupported") out.reason = unsupportedReason;
      return out;
    },
    /* 观测面（诊断 / 测试）：只含 id、代际与绑定形状，绝无路径 / 标题 / 成员 */
    debugState: () => ({
      state,
      enabled,
      viewRegistered,
      zeroPatch,
      grantDenied,
      generation: genCounter,
      handleCount: handleTable.size,
      bridge: bridgeState,   // 主桥能力探测状态（动作分册 §7）：zero | unknown | probing | ok | stale
      instances: Array.from(instances.entries()).map(([id, rec]) => ({
        instanceId: id,
        bound: rec.bound,
        denied: rec.denied,
        workerLost: rec.workerLost,
        requestId: rec.bound ? rec.requestId : null,
        windowKey: rec.bound ? rec.windowKey : null,
        generation: rec.generation,
        memberCount: rec.members.length,
        workerAlive: Boolean(rec.worker && rec.worker.alive),
        pumpActive: Boolean(rec.pump),
        thumbInflight: rec.thumbInflight,
        previewInflight: rec.previewInflight,
        actionInflight: rec.actionInflight,
      })),
      pending: Array.from(pending.keys()),
      processedCount: processedIds.size,
      diagCounts: Object.assign({}, diagCounts),
    }),
    debugReloadConfig: applyConfigChange,   // 测试接缝：手动跑一次「读盘 → 应用」
    debugProcessRequests: () => { processingChain = chainProcessRequests(); return processingChain; },
    /* extension-main 在授权被拒（not-granted）时调用：全部实例进入 permission-denied（分册 §5.7） */
    revokeGrant: () => { if (!deactivated && enabled) applyDenyAll(); },
    STATE_URI,
  };
}

module.exports = {
  createAssetsMount,
  // 纯函数导出（测试锚点）
  enabledFromConfig,
  validateScopeShape,
  validateRequestEnvelope,
  facadeErrorCode,
  workerErrorCode,
  ackErrorCode,
  ACK_ERROR_CODES,
  interpreterVersionOk,
  isLocalAppRef,
  sanitizeText,
  STATE_URI,
  VIEW_ID,
  REQ_RE,
  ACK_RE,
  REQ_TTL_MS,
  ACK_TTL_MS,
  MAX_REQS,
  MAX_ACKS,
  // P3 工具层常量（测试锚点）
  HANDLE_TTL_MS,
  HANDLE_MAX,
  TARGETS_PAGE_MAX,
  THUMBNAIL_INFLIGHT_MAX,
  PREVIEW_INFLIGHT_MAX,
  WORKER_LINE_MAX_BYTES,
  CONTENT_ERROR_CODES,
  // P4 动作层常量与纯函数（测试锚点；契约用例核对 ASSETS_EXEC_EXTENSIONS 两处逐字相同）
  ASSETS_EXEC_EXTENSIONS,
  TICKET_TTL_MS,
  ACTION_INFLIGHT_MAX,
  ACTION_SETTLE_MS,
  ACTION_LEDGER_MS,
  STAGING_KEEP_MAX,
  STAGING_OPEN_TTL_MS,
  SUGGESTED_NAME_MAX,
  RESULT_REASONS,
  isExecName,
  tightenName,
  ticketPathForm,
  validResultShape,
};
