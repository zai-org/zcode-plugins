"use strict";
/* 主进程业务域 usage-detail：统计详情中心（specs/usage-detail-query.md，Issue #574）。原 inject-main.cjs 的
 * 常量块与 handleUsageDetailRequest / usageDetailLocal，由 main-supervisor.cjs 按代际装配、经 ready 清单热换。
 * 域内状态只有「每窗在途查询表」：全部是一次性只读 Python，拿不到需要跨代交接的东西。
 * 换代：排水等已受理的查询自然结束（上限 3 秒，超时整个换代推迟，不杀在途查询）；窗口销毁时的在途清理
 * （原 hook 里的一段）挪成 forgetWindow，由内核稳定路由调用。
 * 定时器绑定的是作用域的操作定时器（opTimeout）：20s 看门狗属于已受理的查询，排水期照常有效。
 * 下方实现逐字节取自内核，差异只有：release() 末尾加一行排水通知、文末补模块导出。 */
const { spawn, opTimeout: setTimeout, clearTimeout, deps: { ZUSAGE, REMOTE_IDENTITY_RE, pythonArgv, deliverPluginRequest } } = __zusageBind(module);

/* 统计详情中心（usage-detail-query.md（git 历史） §1.2，Issue #574 P3）：usage-detail-<view> 前缀动作的冷接线
 * 常量——视图后缀（含 turns 历史轮次）精确白名单、scope/filters 内部键逐键校验、每窗并发上限 2。
 * view 由渲染端放进请求体并与 action 后缀精确相等。全部走一次性只读 Python，
 * 无配置开关（usage-detail-center.md §1.2：首版不新增配置键）；远端身份 scope 在 spawn 之前拒；不附账号 epoch。 */
const USAGE_DETAIL_KEYS = ["view", "scope", "filters", "limit", "cursor", "ua"];   // 顶层键白名单：未知键丢弃（收窄不拒绝，与 quota-local 一致）；无 v——spawn body 不带 v。ua=Issue #862 P2 统一范围内部能力键（非用户开关）
const USAGE_DETAIL_VIEWS = ["overview", "requests", "models", "sessions", "projects", "cost", "turns", "trend", "percentiles", "chart"];
const USAGE_DETAIL_SCOPES = ["turn", "session", "today", "project", "all_projects"];
const USAGE_DETAIL_SORTS = { overview: [], requests: ["time_desc", "token_desc"], models: ["token_desc", "requests_desc"], sessions: ["token_desc", "requests_desc", "last_desc"], projects: ["token_desc", "requests_desc"], cost: ["token_desc"], turns: [], trend: ["time_desc"], percentiles: [], chart: [] };
const USAGE_DETAIL_LIMITS = [20, 50, 100];
const USAGE_DETAIL_MAX = 2;
const usageDetailInflight = new Map();   // wc.id → Map(requestId → 在途子进程)
const usageDetailWaiters = new Set();   // 排水等待者（监督核 quiesce）：在途清零时逐个兑现
function usageDetailCheckIdle() {
  if (usageDetailInflight.size || !usageDetailWaiters.size) return;
  const waiters = Array.from(usageDetailWaiters);
  usageDetailWaiters.clear();
  for (const resolve of waiters) resolve();
}
function usageDetailIdle() {   // 没有在途就立即放行；有则等它们自然结束（时限由监督核把关）
  if (!usageDetailInflight.size) return undefined;
  return new Promise((resolve) => { usageDetailWaiters.add(resolve); });
}
function forgetUsageDetailWindow(wcId) {   // 窗口销毁：本窗全部在途的只读查询随窗终止并同步清 20s 定时器，不留到超时
  const udInflight = usageDetailInflight.get(wcId);
  if (udInflight) {
    for (const udChild of udInflight.values()) { udChild.__zuUdSuperseded = true; if (typeof udChild.__zuUdAbandon === "function") udChild.__zuUdAbandon(); try { udChild.kill(); } catch (e) { } }
    udInflight.clear();
    usageDetailInflight.delete(wcId);
  }
  usageDetailCheckIdle();
}

/* ---------- 统计详情中心（specs/usage-detail-query.md）：usage-detail-<view> 的唯一冷接线 ----------

 * 与 quota-detail-local 同构：单 JSON 位置参数（无 shell）、上限 4KB（按 UTF-8 字节）、每窗并发 USAGE_DETAIL_MAX=2
 * （超限终止最早一条并回 busy，__zuUdSuperseded 防二次回包）、20s kill timer + unref、stdout 上限 4MB、
 * stderr 只排空、信封必须 v===1 且 ok 为布尔否则 bad_output。
 * 合成回执的 status 归属按规格 §7（与 quota 先例「全 unavailable」刻意不同，P3-A09-F2）：
 * timeout/too_large/spawn_failed/bad_output/busy/internal → status:"error"（UI 可重试）；
 * remote_scope/bad_request → status:"unavailable"（bad_request 回执保持 {ok:false,status:"bad_request"} 形态）。
 * 主进程不推导 pane 归属（窗级信任门 + 格式校验 + 远端拒，§1.2 已知边界）；不附账号 epoch
 * （本地统计不随账号走，上方 :3866 同款论证），旧回包由渲染端会话令牌（MY_GEN+seq）拒（DEC-10/DEC-12）。
 * 回执盖主进程规范化的 scopeKey（local:<kind>:<sid 或 directory>），渲染端不匹配即丢弃。 */
const USAGE_DETAIL_SID_RE = /^[A-Za-z0-9_-]{1,120}$/;
const USAGE_DETAIL_CTRL_RE = /[\u0000-\u001f\u007f]/g;
function usageDetailCleanText(v) {   // null/undefined → ""；字符串 → 去控制字符 + 去首尾空白；其余类型 → null（调用方回 bad_request）
  if (v == null) return "";
  if (typeof v !== "string") return null;
  return v.replace(USAGE_DETAIL_CTRL_RE, "").trim();
}
function usageDetailScopeKey(kind, sid, dir) {
  return "local:" + kind + ":" + (sid || dir || "");
}
async function handleUsageDetailRequest(req, wc) {
  const view = String(req.action).slice("usage-detail-".length);
  /* 后缀必须精确命中视图枚举；未命中按未知动作忽略（不 spawn、不回执，与其它未知动作一致），不做前缀 / 长度式弱判定 */
  if (USAGE_DETAIL_VIEWS.indexOf(view) < 0) return;
  const bad = () => deliverPluginRequest(wc, req.requestId, { ok: false, status: "bad_request", reason: "bad_request" });
  const narrow = {};
  for (const key of USAGE_DETAIL_KEYS) if (req[key] !== undefined) narrow[key] = req[key];   // 未知顶层键丢弃（收窄不拒绝）
  /* 视图由渲染端放进请求体，必须与 action 后缀精确相等；缺失 / 不一致 → bad_request（规格修订 v2） */
  if (narrow.view !== view) return bad();
  const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
  if (narrow.scope != null && !isObj(narrow.scope)) return bad();   // 字段类型错一律 bad_request（规格修订 v2）；null 等同缺席
  if (narrow.filters != null && !isObj(narrow.filters)) return bad();
  const scopeIn = isObj(narrow.scope) ? narrow.scope : {};
  const filtersIn = isObj(narrow.filters) ? narrow.filters : {};
  const kind = typeof scopeIn.kind === "string" ? scopeIn.kind : "";
  if (USAGE_DETAIL_SCOPES.indexOf(kind) < 0) return bad();
  const sid = usageDetailCleanText(scopeIn.sessionId);
  if (sid === null) return bad();
  /* 远端 fail-closed：只对 turn / session 是双层防线（这里是主进程正则层，Python 侧另有归属校验）；
   * today / all_projects / project（sessionId 恒空）只靠渲染端 UI 态单层拦截（远端窗格不渲染入口，
   * usage-detail-center.md §1.2），勿宣称双保险。远端身份带「:」本就过不了 SID 正则，但要回专用枚举 remote_scope（§7），不 spawn。 */
  if (sid && REMOTE_IDENTITY_RE.test(sid)) return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "remote_scope" });
  if ((kind === "turn" || kind === "session") ? !USAGE_DETAIL_SID_RE.test(sid) : sid !== "") return bad();
  const chartProjectExact = scopeIn.chartProjectExact === true;
  if (Object.prototype.hasOwnProperty.call(scopeIn, "chartProjectExact") && (!chartProjectExact || kind !== "project")) return bad();
  const exactDir = kind === "project" && (view === "chart" || filtersIn.chartRange === true || chartProjectExact);
  const dir = exactDir
    ? (typeof scopeIn.directory === "string" && !/[\u0000-\u001f\u007f-\u009f]/.test(scopeIn.directory) ? scopeIn.directory : null)
    : usageDetailCleanText(scopeIn.directory);
  if (dir === null) return bad();
  if (dir ? kind !== "project" || Buffer.byteLength(dir, "utf8") > 1024 : kind === "project") return bad();
  if (exactDir) { try { encodeURIComponent(dir); } catch (e) { return bad(); } }   // 拒绝孤立代理字符，合法代理对保留
  const pid = usageDetailCleanText(scopeIn.projectId);
  if (pid === null) return bad();
  if (pid && (kind !== "project" || !USAGE_DETAIL_SID_RE.test(pid))) return bad();
  if (chartProjectExact && !pid) return bad();
  const scope = { kind };
  if (sid) scope.sessionId = sid;
  if (dir) scope.directory = dir;
  if (pid) scope.projectId = pid;
  if (chartProjectExact) scope.chartProjectExact = true;
  const tem = scopeIn.turnEndedMs;
  if (tem != null) {   // null 等同缺席；仅 turn 允许非空且必须为安全正整数，类型 / scope / 上界错一律 bad_request
    if (kind !== "turn" || !Number.isSafeInteger(tem) || tem <= 0) return bad();
    scope.turnEndedMs = tem;
  }
  const filters = {};
  const fromMs = filtersIn.fromMs, toMs = filtersIn.toMs;
  const badMs = (v) => v != null && (!Number.isSafeInteger(v) || v <= 0);
  if (badMs(fromMs)) return bad();
  if (badMs(toMs)) return bad();
  if (fromMs != null && toMs != null && fromMs >= toMs) return bad();
  if (fromMs != null) filters.fromMs = fromMs;
  if (toMs != null) filters.toMs = toMs;
  if (filtersIn.chartRange != null) {
    if (typeof filtersIn.chartRange !== "boolean" || (filtersIn.chartRange && view !== "requests")) return bad();
    if (filtersIn.chartRange) filters.chartRange = true;
  }
  if (scopeIn.chartTurnId != null) {
    if (kind !== "turn" || !(view === "chart" || (view === "requests" && filters.chartRange)) ||
        typeof scopeIn.chartTurnId !== "string" || !USAGE_DETAIL_SID_RE.test(scopeIn.chartTurnId)) return bad();
    scope.chartTurnId = scopeIn.chartTurnId;
  }
  if (view === "chart" && kind === "turn" && !scope.chartTurnId) return bad();
  /* 跨度 ≤366 天不是主进程硬门：Python clamp 到 366 天并回 warnings:["range_clamped"]（§4.2，不报错） */
  const q = usageDetailCleanText(filtersIn.q);
  if (q === null || q.length > 120) return bad();
  if (q) filters.q = q;
  const model = usageDetailCleanText(filtersIn.model);
  if (model === null || model.length > 120) return bad();
  if (model) filters.model = model;
  for (const key of ["provider", "agent", "source"]) {   // v642.2（review F-R2-02）：来源筛选与 Python _ud_parse 白名单同链
    const value = usageDetailCleanText(filtersIn[key]);
    if (value === null || value.length > 120 || (value && view !== "requests")) return bad();
    if (value) filters[key] = value;
  }
  const sort = filtersIn.sort;
  if (sort != null && sort !== "") {
    if (typeof sort !== "string" || USAGE_DETAIL_SORTS[view].indexOf(sort) < 0) return bad();
    filters.sort = sort;
  }
  const payload = { view, scope, filters };   // spawn body 按顶层白名单窄化：不带 v / action / requestId
  if (narrow.limit != null) {
    if (USAGE_DETAIL_LIMITS.indexOf(narrow.limit) < 0) return bad();
    payload.limit = narrow.limit;
  }
  if (narrow.cursor != null) {   // 游标 {tv,key,f,endMs,turnId} 由 Python 解析，主进程只查类型与长度（§4.3）；null/undefined/"" 归一为缺席，非字符串（含 false/0）一律 bad_request
    if (typeof narrow.cursor !== "string" || narrow.cursor.length > 256) return bad();
    if (narrow.cursor) payload.cursor = narrow.cursor;
  }
  if (narrow.ua != null) {   // Issue #862 P2：统一范围能力键，只透传布尔 true（false/null 与缺席同义——Python 侧默认 legacy）；非布尔 bad_request（chartRange 同风格）
    if (typeof narrow.ua !== "boolean") return bad();
    if (narrow.ua) payload.ua = true;
  }
  let arg = "";
  try { arg = JSON.stringify(payload); } catch (e) { arg = ""; }
  if (!arg || Buffer.byteLength(arg, "utf8") > 4096) return deliverPluginRequest(wc, req.requestId, { ok: false, status: "bad_request", reason: "bad_request" });   // 上限 4KB 按 UTF-8 字节计（规格 §1.2；A09-F1：arg.length 是 UTF-16 码元数，多字节目录可字符数≤4096 而字节超限）
  return usageDetailLocal(req, wc, arg, usageDetailScopeKey(kind, sid, dir));
}
async function usageDetailLocal(req, wc, arg, scopeKey) {
  if (!arg || Buffer.byteLength(arg, "utf8") > 4096) return deliverPluginRequest(wc, req.requestId, { ok: false, status: "bad_request", reason: "bad_request" });   // 上限 4KB 按 UTF-8 字节（同上；handler 全字段字节帽合计 <2.8KB，此检查只在直调兜底路径可达，属纵深防御）
  let inflight = usageDetailInflight.get(wc.id);
  if (!inflight) { inflight = new Map(); usageDetailInflight.set(wc.id, inflight); }
  while (inflight.size >= USAGE_DETAIL_MAX) {   // 到上限：终止最早的一条，同步清 20s kill 定时器并如实回 busy（不留永久加载）；busy 是可重试错误 → status:"error"（§7，与 quota 先例「全 unavailable」刻意不同）
    /* v639 调度优先级：显式详情/筛选/翻页 > 图表（趋势/排行）。
     * 受害者优先取在途的 chart 档（Inspector 3.0 起图表只在用户显式打开趋势/排行时查询，
     * 同窗在途若有 chart 档，新请求挤杀它而不动显式查询；全显式或全 chart 时维持最早优先），
     * 修复旧「最早任务终止」策略让后台图表抢占显式查询的竞争面。 */
    let victimId = null;
    for (const id of inflight.keys()) {
      if (inflight.get(id).__zuUdChart) { victimId = id; break; }
    }
    if (victimId == null) victimId = inflight.keys().next().value;
    const oldest = inflight.get(victimId);
    inflight.delete(victimId);
    oldest.__zuUdSuperseded = true;
    if (typeof oldest.__zuUdAbandon === "function") oldest.__zuUdAbandon(true);
    try { oldest.kill(); } catch (e) { }
    deliverPluginRequest(wc, victimId, { ok: false, status: "error", reason: "busy" });
  }
  const key = req.requestId;
  /* requestId 重复（渲染端 seq 恒增、同窗唯一，正常不可达）：按「最新取代」处理——先挤杀旧条目（kill + 置位 +
   * 同步清 20s kill 定时器 + 只回一次 busy）再登记新进程，避免 set 覆盖让旧子进程脱离监管、kill 兜底对同 id 多投回包（A09-F6）。
   * 渲染端回调按 id 一次性消费：旧 busy 先到消费回调，随后同 id 的真实结果被静默丢弃，无二次回调面。 */
  if (inflight.has(key)) {
    const stale = inflight.get(key);
    inflight.delete(key);
    stale.__zuUdSuperseded = true;
    if (typeof stale.__zuUdAbandon === "function") stale.__zuUdAbandon(true);
    try { stale.kill(); } catch (e) { }
    deliverPluginRequest(wc, key, { ok: false, status: "error", reason: "busy" });
  }
  let py;
  const pa = pythonArgv();
  try { py = spawn(pa.exe, pa.pre.concat(["-B", "-m", "zusage", "usage-detail", arg]), { windowsHide: true, cwd: kernelDir(ZUSAGE) }); }
  catch (e) {
    if (!inflight.size) usageDetailInflight.delete(wc.id);
    return deliverPluginRequest(wc, key, { ok: false, status: "error", reason: "spawn_failed" });
  }
  inflight.set(key, py);
  py.__zuUdChart = req && req.view === "chart";   // v639 优先级标记：图表档可被新请求挤杀，显式查询保护
  let finished = false;
  const chunks = []; let size = 0;
  const release = () => {   // 只摘自己那一项；窗内没有在途了再把窗摘掉
    if (inflight.get(key) === py) inflight.delete(key);
    if (!inflight.size && usageDetailInflight.get(wc.id) === inflight) usageDetailInflight.delete(wc.id);
    usageDetailCheckIdle();   // 排水等待：在途清零（窗桶已摘）即通知监督核可以切换（H3 迁移时新增的唯一一行）
  };
  const finish = (result) => {
    if (finished) return;
    if (py.__zuUdSuperseded) return abandon();   // 已被终止的那条不回第二次：超限终止时已回过 busy，窗口销毁时不回
    finished = true;
    clearTimeout(killTimer);
    release();
    deliverPluginRequest(wc, key, result);
  };
  const abandon = (keepBucket) => {   // 只收尾不回包：窗口已销毁；或因超限/同 id 被终止（终止时已经回过 busy）；keepBucket 保留当前窗桶供新进程复用
    if (finished) return;
    finished = true;
    clearTimeout(killTimer);
    if (keepBucket) {
      if (inflight.get(key) === py) inflight.delete(key);
    } else {
      release();
    }
  };
  const killTimer = setTimeout(() => { try { py.kill(); } catch (e) { } finish({ ok: false, status: "error", reason: "timeout" }); }, 20000);
  if (killTimer && typeof killTimer.unref === "function") killTimer.unref();
  py.__zuUdAbandon = abandon;
  py.stdout.on("data", (d) => { size += d.length; if (size <= 4 * 1024 * 1024) chunks.push(d); });
  py.stderr.on("data", () => { });   // 只排空：诊断信息不进回包
  py.on("error", () => finish({ ok: false, status: "error", reason: "spawn_failed" }));
  py.on("close", (code) => {
    if (py.__zuUdSuperseded || (typeof wc.isDestroyed === "function" && wc.isDestroyed())) return abandon();
    if (size > 4 * 1024 * 1024) return finish({ ok: false, status: "error", reason: "too_large" });
    let parsed = null;
    try {
      const text = Buffer.concat(chunks).toString("utf8");
      const nl = text.indexOf("\n");
      parsed = JSON.parse(nl >= 0 ? text.slice(0, nl) : text);
    } catch (e) { parsed = null; }
    if (code !== 0 || !parsed || typeof parsed !== "object" || parsed.v !== 1 || typeof parsed.ok !== "boolean") {
      return finish({ ok: false, status: "error", reason: "bad_output" });
    }
    /* requestId / scopeKey 由主进程回显（Python 不感知二者）；无 epoch 键——本地统计不随账号走 */
    parsed.requestId = key;
    parsed.scopeKey = scopeKey;
    finish(parsed);
  });
}

/* 内核启动方式（2026-12-12）：模块方式 `python -B -m zusage <子命令>…`，工作目录＝内核所在目录（兄弟模块
   token_pricing 等靠它才找得到）。脚本方式 `python zusage.py …` 对主脚本从不用字节码缓存——每次现场编译
   1.9 万行（实测加载峰值 102MB／一次性查询 292ms）；模块方式读部署时刷新的缓存（29MB／201ms）。
   域文件不得自行加载 path 模块（内核静态守卫），目录从路径串里切；没有目录分隔符就当当前目录。 */
function kernelDir(file) {
  const i = Math.max(String(file).lastIndexOf("/"), String(file).lastIndexOf("\\"));
  return i > 0 ? String(file).slice(0, i) : ".";
}
module.exports = { id: "usage-detail", abi: 1, dependencies: [], stateVersion: 1,
  create() {
    return {
      activate() { },
      health() { return Array.isArray(USAGE_DETAIL_VIEWS) && typeof ZUSAGE === "string" ? { ok: true } : { ok: false, detail: "usage detail wiring missing" }; },
      quiesce() { return usageDetailIdle(); },
      api: { handleUsageDetailRequest, forgetWindow: forgetUsageDetailWindow },
    };
  },
};
