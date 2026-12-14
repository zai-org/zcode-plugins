"use strict";
/* 主进程业务域 quota-detail：套餐额度消耗明细（quota-detail-* 动作）——偏好读写、本机调用记录查询（一次性只读
 * Python）、会话定位与授权（与扩展进程的文件握手）、其余转交额度客户端。原 inject-main.cjs 从
 * 「套餐额度消耗明细：quota-detail-* 前缀动作的唯一冷接线」到 quotaDetailLocal 的一整段。由 main-supervisor.cjs
 * 按代际装配、经 ready 清单热换（specs/main-process-domains.md）。
 * 只迁「可读采样、展示」这一半：服务端类动作转交的额度客户端仍归内核持有（凭据、解密、自动续跑 / 核销不随本域
 * 搬迁），域经取值函数现读；偏好真值 quotaDetailPrefs 也在内核（状态帧与额度客户端的创建同样要读）。
 * 留在引导层的：请求入口的同名路由、pushPluginState 每帧要读的能力标记（同步视图 quotaDetailLocateCaps，
 * 域不在用时回「扩展不可用」形状）、窗口销毁钩子里的一行转发（forgetWindow）。
 * 域内状态：每窗在途查询表；跨代只交接启动时刻（扩展状态文件的「新鲜」判定以它为基准，换代不是重启）。
 * 换代：排水等已受理的查询、扩展握手与配置事务自然结束（超时由监督核推迟换代，不杀在途）。
 * 定时器绑定的是作用域的操作定时器（opTimeout）：20s 看门狗与握手的 50ms 轮询都属于已受理的操作，排水期照常有效。
 * 下方实现逐字节取自内核，差异只有：会话 id 形状提成常量、启动时刻改成可交接的变量、额度客户端经取值函数现读、
 * updateConfig 经 pluginUpdaterModule() 取当前模块、配置缓存失效经 invalidateCfgCache()、排水通知、
 * 域自己终止的子进程出册、窗口销毁清理挪成 forgetWindow、退出时域先收尾在途查询（不回执）、文末补模块导出。 */
const { LOG, fs, path, spawn, opTimeout: setTimeout, clearTimeout, scope,
  deps: { HERE, ZUSAGE, pythonArgv, deliverPluginRequest, broadcastPluginState, quotaDetailPrefs, quotaClientNow, pluginUpdaterModule, invalidateCfgCache } } = __zusageBind(module);

/* 套餐额度消耗明细：quota-detail-* 前缀动作的唯一接线。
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
const QUOTA_DETAIL_SESSION_ID_RE = /^sess_[A-Za-z0-9_-]{1,120}$/;   // 定位会话只认这个形状（原内联在 quotaDetailLocate；健康检查自检的是同一份）
let quotaDetailBootAt = Date.now();   // 启动时刻：扩展状态文件「新鲜」判定的基准，跨代交接（换代不是重启）
const quotaDetailWaiters = new Set();   // 排水等待者（监督核 quiesce）：在途清零时逐个兑现
function quotaDetailCheckIdle() {
  if (quotaDetailLocalInflight.size || !quotaDetailWaiters.size) return;
  const waiters = Array.from(quotaDetailWaiters);
  quotaDetailWaiters.clear();
  for (const resolve of waiters) resolve();
}
function quotaDetailIdle() {   // 没有在途就立即放行；有则等它们自然结束（时限由监督核把关）
  if (!quotaDetailLocalInflight.size) return undefined;
  return new Promise((resolve) => { quotaDetailWaiters.add(resolve); });
}
function quotaDetailStop(py) {   // 域自己终止的子进程同步出册：作用域只对没出册的兜底 kill，换代与退出不重复杀
  scope.releaseChild(py);
  try { py.kill(); } catch (e) { }
}
function forgetQuotaDetailWindow(wcId) {   // 窗口销毁（原在内核 hook 里）：本窗全部在途的只读查询随窗终止，不留到超时
  const qdInflight = quotaDetailLocalInflight.get(wcId);
  if (qdInflight) {
    for (const qdChild of qdInflight.values()) { qdChild.__zuQdSuperseded = true; quotaDetailStop(qdChild); }
    qdInflight.clear();
    quotaDetailLocalInflight.delete(wcId);
  }
  quotaDetailCheckIdle();
}
function quotaDetailLocateCaps() {
  try {
    const stPath = path.join(HERE, "ext-status.json");
    const st = JSON.parse(fs.readFileSync(stPath, "utf8").replace(/^\uFEFF/, ""));
    if (st && typeof st === "object" && typeof st.ts === "number" && st.ts >= quotaDetailBootAt - 60000) {
      const grantSupported = st.grantRequest === true;
      const sessionsGranted = typeof st.sessionsGranted === "boolean" ? st.sessionsGranted : null;
      if (st.openSession === true) return { locate: true, locateReason: null, grantSupported, sessionsGranted };
      return { locate: false, locateReason: "no_verified_navigation", grantSupported, sessionsGranted };
    }
  } catch (e) { }
  return { locate: false, locateReason: "extension_unavailable", grantSupported: false, sessionsGranted: null };
}
async function writeExtOpenAndWaitAck(payload, timeoutMs, onAck, onTimeout) {
  const id = Date.now() + "-" + Math.random().toString(36).slice(2);
  try {
    fs.mkdirSync(HERE, { recursive: true });
    const reqPath = path.join(HERE, "ext-open-request.json");
    const tmpPath = path.join(HERE, ".ext-open-request.tmp." + process.pid + "." + Date.now());
    fs.writeFileSync(tmpPath, JSON.stringify(Object.assign({ id, ts: Date.now() }, payload)), "utf8");
    fs.renameSync(tmpPath, reqPath);
  } catch (e) {
    return { ok: false, status: "unavailable", reason: "internal" };
  }
  const ackPath = path.join(HERE, "ext-open-ack.json");
  const deadline = Date.now() + timeoutMs;
  let timer = null;
  return new Promise((resolve) => {
    const check = () => {
      timer = null;
      try {
        const ack = JSON.parse(fs.readFileSync(ackPath, "utf8").replace(/^\uFEFF/, ""));
        if (ack && ack.id === id) return resolve(onAck(ack));
      } catch (e) { }
      if (Date.now() >= deadline) return resolve(onTimeout());
      timer = setTimeout(check, 50);
      if (timer && typeof timer.unref === "function") timer.unref();
    };
    timer = setTimeout(check, 50);
    if (timer && typeof timer.unref === "function") timer.unref();
  }).finally(() => {
    if (timer && typeof clearTimeout === "function") clearTimeout(timer);
  });
}
async function quotaDetailLocate(req, wc) {
  const caps = quotaDetailLocateCaps();
  if (!caps.locate) {
    return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: caps.locateReason || "extension_unavailable" });
  }
  const rawSid = typeof req.sessionId === "string" ? req.sessionId.trim() : "";
  if (!QUOTA_DETAIL_SESSION_ID_RE.test(rawSid)) {
    return deliverPluginRequest(wc, req.requestId, { ok: false, status: "bad_request", reason: "invalid_session_id" });
  }
  const result = await writeExtOpenAndWaitAck(
    { viewId: "session", sessionId: rawSid },
    1500,
    (ack) => {
      if (ack.ok === true || ack.error === "not-granted") {
        try { if (typeof broadcastPluginState === "function") broadcastPluginState(); } catch (e) { }
      }
      if (ack.ok === true) return { ok: true, sessionId: rawSid };
      return { ok: false, status: "unavailable", reason: ack.error || "open_failed" };
    },
    () => ({ ok: true, pending: true, sessionId: rawSid }),
  );
  return deliverPluginRequest(wc, req.requestId, result);
}
async function quotaDetailGrant(req, wc) {
  const caps = quotaDetailLocateCaps();
  if (!caps.locate) {
    return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: caps.locateReason || "extension_unavailable" });
  }
  if (!caps.grantSupported) {
    return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "grant_unsupported" });
  }
  const result = await writeExtOpenAndWaitAck(
    { viewId: "grant" },
    30000,
    (ack) => {
      try { if (typeof broadcastPluginState === "function") broadcastPluginState(); } catch (e) { }
      if (ack.ok === true) return { ok: true, granted: ack.granted === true };
      return { ok: false, status: "unavailable", reason: ack.error || "grant_failed" };
    },
    () => ({ ok: false, status: "unavailable", reason: "timeout" }),
  );
  return deliverPluginRequest(wc, req.requestId, result);
}
async function handleQuotaDetailRequest(req, wc) {
  const sub = String(req.action).slice("quota-detail-".length);
  if (sub === "prefs") return setQuotaDetailPrefs(req, wc, req.requestId);
  if (sub === "local") return quotaDetailLocal(req, wc);
  if (sub === "locate") return quotaDetailLocate(req, wc);
  if (sub === "grant") return quotaDetailGrant(req, wc);
  /* quota_enabled 的门控在控制器内按动作判定（caps / 快照列表不联网，额度总开关关时照常） */
  const client = quotaClientNow();   // 额度客户端归内核持有（热换时整体替换）：每次现读
  if (!client || typeof client.detailRequest !== "function") {
    return deliverPluginRequest(wc, req.requestId, { ok: false, status: "unavailable", reason: "restart_required" });
  }
  let result;
  try { result = await client.detailRequest(req); } catch (e) { result = { ok: false, status: "unavailable", reason: "internal" }; }
  if (sub === "caps" && result && result.ok && result.caps) Object.assign(result.caps, quotaDetailLocateCaps());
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
    const { updateConfig } = pluginUpdaterModule();
    await updateConfig(HERE, patch, pythonArgv());
    invalidateCfgCache();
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
    quotaDetailStop(oldest);
    deliverPluginRequest(wc, oldestId, { ok: false, status: "unavailable", reason: "busy" });
  }
  const key = req.requestId;
  let py;
  const pa = pythonArgv();
  try { py = spawn(pa.exe, pa.pre.concat(["-B", "-m", "zusage", "tool-usage", arg]), { windowsHide: true, cwd: kernelDir(ZUSAGE) }); }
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
    quotaDetailCheckIdle();   // 排水等待：在途清零（窗桶已摘）即通知监督核可以切换（H3 迁移时新增的唯一一行）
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
  const killTimer = setTimeout(() => { quotaDetailStop(py); finish({ ok: false, status: "unavailable", reason: "timeout" }); }, 20000);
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
    const qc = quotaClientNow();
    try { ep = qc && typeof qc.detailEpoch === "function" ? qc.detailEpoch() : undefined; } catch (e) { ep = undefined; }
    finish(typeof ep === "number" ? Object.assign({}, parsed, { epoch: ep }) : parsed);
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
module.exports = { id: "quota-detail", abi: 1, dependencies: [], stateVersion: 1,
  create() {
    return {
      activate() { },
      health() {   // 自检拿真逻辑说话：本机查询的请求体只挑白名单键进 Python 参数（键名必须是普通小驼峰标识符，路径 / URL / SQL 这类入口不许混进来）、
        try {      // 定位会话只认 sess_ 前缀的 id（会写进发给扩展进程的打开请求）、能力标记的形状（状态帧每帧读它）——候选坏了宁可不上线
          if (!QUOTA_DETAIL_LOCAL_KEYS.length || QUOTA_DETAIL_LOCAL_KEYS.some((k) => !/^[a-z][A-Za-z]{0,15}$/.test(k)) || QUOTA_DETAIL_LOCAL_MAX < 1) return { ok: false, detail: "local query whitelist out of order" };
          if (!QUOTA_DETAIL_SESSION_ID_RE.test("sess_abc-123") || QUOTA_DETAIL_SESSION_ID_RE.test("bad_id") || QUOTA_DETAIL_SESSION_ID_RE.test("../sess_abc") || QUOTA_DETAIL_SESSION_ID_RE.test("sess_" + "a".repeat(121))) return { ok: false, detail: "session id shape out of order" };
          const caps = quotaDetailLocateCaps();
          if (!caps || typeof caps.locate !== "boolean" || typeof caps.grantSupported !== "boolean" || !("locateReason" in caps) || !("sessionsGranted" in caps)) return { ok: false, detail: "locate caps out of order" };
          return typeof ZUSAGE === "string" && typeof quotaClientNow === "function" ? { ok: true } : { ok: false, detail: "quota detail wiring missing" };
        } catch (e) { return { ok: false, detail: "quota detail wiring missing" }; }
      },
      quiesce() {   // 排水：路由跟踪的在途调用（偏好写、扩展握手）＋本机查询的在途表；时限与超时策略由监督核按组登记——超时推迟换代，不杀在途查询与握手
        return Promise.all([scope.idle(), quotaDetailIdle()]);
      },
      exportState() { return { stateVersion: 1, bootAt: quotaDetailBootAt }; },   // 启动时刻随代交接（监督核只在上下两代 stateVersion 相同时才转交）
      importState(prev) { if (prev && Number.isFinite(prev.bootAt)) quotaDetailBootAt = prev.bootAt; },
      dispose() {   // 退出（或被替换——排水后在途表必为空）：在途查询按「已终止」收尾，子进程由域自己 kill 一次并出册；之后的 close 只收尾不回包
        for (const wcId of Array.from(quotaDetailLocalInflight.keys())) forgetQuotaDetailWindow(wcId);
      },
      api: { handleRequest: handleQuotaDetailRequest, quotaDetailLocateCaps, forgetWindow: forgetQuotaDetailWindow,
        state: () => ({ inflight: quotaDetailLocalInflight.size, waiters: quotaDetailWaiters.size, bootAt: quotaDetailBootAt }) },
    };
  },
};
