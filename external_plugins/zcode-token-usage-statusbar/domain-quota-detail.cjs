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
   - usage：模型用量周期查询（Period Sync）——主进程按自己当前帧的 modelUsage.periods 自算区间，
     起一次性只读 Python（zusage.py quota-usage），代际守卫 + 单飞缓存（15s 新鲜窗 / LRU 16）
     + 失败隔离；范围与 models 过滤都不由渲染端给；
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
  if (quotaDetailLocalInflight.size || usageJobs.size || !quotaDetailWaiters.size) return;
  const waiters = Array.from(quotaDetailWaiters);
  quotaDetailWaiters.clear();
  for (const resolve of waiters) resolve();
}
function quotaDetailIdle() {   // 没有在途就立即放行；有则等它们自然结束（时限由监督核把关）
  if (!quotaDetailLocalInflight.size && !usageJobs.size) return undefined;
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
  if (sub === "usage") return quotaDetailUsage(req, wc);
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
    if (oldest.__zuQdUsageJob) oldest.__zuQdUsageJob.ownerNotified = true;   // usage 子进程被超限终止：busy 由本循环投递，作业完成时不再向其属主重复回执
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

/* ---------- quota-detail-usage：模型用量周期查询（Period Sync · 协议 v1.2 §3.2/§4）----------
 * 渲染端 pluginRequest("quota-detail-usage", { sid?, providerId, generation, remote })。范围不由渲染端给：
 * 主进程按自己当前帧的 modelUsage.periods 重算（available !== false 的周期 → 半开区间 [start,end)，开区间
 * 端点钳当前时刻；相同 [start,end) 只送一条区间、回填到各自 id），起一次性只读 Python（zusage.py
 * quota-usage，单个 JSON 位置参数 ≤4KB、无 shell，键只允许 v/provider/asOfMs/ranges/models）。
 * 缓存键 = sourceId|providerId|generation|instancesHash（instanceId 只含类型键与毫秒时刻，无身份戳；
 * 域内禁 require，短哈希自算）。新鲜窗 15s、LRU 16、访问即清同源旧代际条目；同键并发共用一个子进程，
 * 回包逐请求投递。子进程记进与 quota-detail-local 同一张在途表（__zuQdUsageJob 标记）：关窗 / 超限 /
 * 换代照既有机制终止，共享作业终止时活着的等待者回 busy、被终止的窗口不回执。
 * 子进程回包时复核 generation 与 instancesHash（v1.3：asOf 取作业发起时刻，桶翻转不算变化）：
 * generation 变了回 stale_generation、周期实例集合变了回 stale_period，均不缓存（复核用当前视图）。
 * models 超限（v1.3 更正）：请求体超 4KB 整包 bad_request（零 spawn、不建作业）——这是 §3.1 上限组合的
 * 固有上限，选组规则下不存在可降级空间，用例钉住现状。
 * 零常驻定时器、零常驻进程：20s 看门狗之外没有任何轮询。 */
const QUOTA_DETAIL_USAGE_KEYS = ["sid", "providerId", "generation", "remote"];   // 请求白名单（action/requestId 由路由信封自带，另算）
const QUOTA_DETAIL_USAGE_SID_RE = /^(?:sess|session)_[A-Za-z0-9._-]{1,120}$|^draft$/;   // 可选键：新会话/草稿可整键缺席，给了才校验形状
const QUOTA_DETAIL_USAGE_PROVIDER_RE = /^[A-Za-z0-9:._-]{1,120}$/;   // 与 Python 侧 _QU_PROVIDER_RE 同形
const QUOTA_DETAIL_USAGE_GENERATION_RE = /^[A-Za-z0-9_-]{1,32}$/;    // 不透明代际令牌（g<N>），不含身份内容
const QUOTA_DETAIL_USAGE_RANGE_ID_RE = /^[a-z][A-Za-z0-9]{0,23}$/;   // 与 Python 侧 _QU_RANGE_ID_RE 同形
const QUOTA_DETAIL_USAGE_FRESH_MS = 15000;
const QUOTA_DETAIL_USAGE_CACHE_MAX = 16;
const usageCache = new Map();   // 缓存键 → { sourceId, providerId, generation, at, reply }（reply 固定带 cached:false，命中时覆盖为 true）
const usageJobs = new Map();    // 缓存键 → 在途共享作业（同键并发只起一个子进程）
function quotaDetailUsageHash(items) {   // FNV-1a 双种子 16 位十六进制：sha16 的无依赖等价物，只用于缓存键与代际复核
  const s = items.length + "\u0000" + items.slice().sort().join("\u0000");
  let h1 = 0x811c9dc5, h2 = 0x015f5f2b;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 + c, 2246822519) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}
function quotaDetailUsagePeriodRanges(view, now) {   // 当前帧 → Python 区间与可统计实例集（instancesHash 的输入）
  const statable = [];
  const periods = view && Array.isArray(view.periods) ? view.periods : [];
  for (const p of periods) {
    if (p && typeof p === "object" && typeof p.id === "string" && typeof p.instanceId === "string" && p.available !== false) statable.push(p);
  }
  const hash = quotaDetailUsageHash(statable.map((p) => p.instanceId));
  /* 单次调用只带一个顶层 models 过滤（§3.1）：models 签名不一致的周期不进本次查询（回 error 带警告，
   * 绝不拿别的口径的数冒充该周期）。真实注册表的 models 恒为空集（P0 实证），多签名只在合成形态出现。 */
  const sigs = new Map();
  const badModels = [];
  for (const p of statable) {
    const ms = Array.isArray(p.models) && p.models.length ? p.models : null;
    if (ms && !ms.every((m) => typeof m === "string" && m.length <= 128)) { badModels.push(p); continue; }   // 形坏的 models 无法可信过滤：不冒充
    const sig = ms ? JSON.stringify(ms.slice().sort()) : null;
    let g = sigs.get(sig);
    if (!g) { g = { models: ms ? ms.slice().sort() : null, items: [] }; sigs.set(sig, g); }
    g.items.push(p);
  }
  let chosen, chosenModels;
  if (sigs.size <= 1) { const g0 = sigs.values().next().value; chosen = g0 ? g0.items : []; chosenModels = g0 ? g0.models : null; }
  else {
    const groups = Array.from(sigs.values());
    const pick = sigs.get(null) || groups.slice().sort((a, b) => b.items.length - a.items.length)[0];   // 有无过滤组优先按无过滤；否则取周期最多的一组
    chosen = pick.items; chosenModels = pick.models;
  }
  const chosenSet = new Set(chosen);
  const skipped = badModels.map((p) => ({ id: p.id, instanceId: p.instanceId, warning: "models_scope_mismatch" }));
  const intervals = new Map();
  for (const p of statable) {
    if (!chosenSet.has(p)) { skipped.push({ id: p.id, instanceId: p.instanceId, warning: "models_scope_mismatch" }); continue; }
    if (!QUOTA_DETAIL_USAGE_RANGE_ID_RE.test(p.id)) { skipped.push({ id: p.id, instanceId: p.instanceId, warning: "range_invalid" }); continue; }
    let startMs = null, endMs = null, ok = true;
    if (p.startAtMs === null) startMs = null;   // 无下界（all / localSince）
    else if (typeof p.startAtMs === "number" && isFinite(p.startAtMs)) startMs = Math.floor(p.startAtMs);
    else ok = false;
    if (typeof p.endAtMs === "number" && isFinite(p.endAtMs)) endMs = Math.floor(Math.min(p.endAtMs, now));   // 开区间类钳当前时刻
    else ok = false;
    if (!ok || (startMs !== null && endMs <= startMs)) { skipped.push({ id: p.id, instanceId: p.instanceId, warning: "range_invalid" }); continue; }
    const kkey = (startMs === null ? "" : String(startMs)) + "\u0000" + String(endMs);
    let g = intervals.get(kkey);
    if (!g) { g = { startMs, endMs, reprId: p.id, members: [] }; intervals.set(kkey, g); }
    g.members.push({ id: p.id, instanceId: p.instanceId });
  }
  const all = Array.from(intervals.values());
  return { hash, models: chosenModels, ranges: all.slice(0, 12), overflow: all.length > 12 ? all.slice(12) : [], skipped };
}
function quotaDetailUsageErrorEntry(instanceId, warning) {   // 查询失败的周期（§3.2 error：带 warning；指标位零值 + null，不含任何猜测数）
  return { instanceId, status: "error",
    metrics: { requestCount: 0, totalTokens: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
      cacheHitRate: null, avgOutputTps: null, ratedRequests: 0, unratedRequests: 0,
      equivalentApiCost: { amount: null, currency: null, quality: "none", pricedTokenCoverage: 0, partial: false } },
    observedFromMs: null, observedToMs: null, warnings: [warning] };
}
function quotaDetailUsagePeriodEntry(instanceId, r) {   // Python 单区间 → 回执周期（协议 §3.2）
  const num = (v) => (typeof v === "number" && isFinite(v) ? v : 0);
  const obs = (v) => (typeof v === "number" && isFinite(v) ? v : null);
  const safe = r && typeof r === "object" ? r : {};
  const requests = num(safe.requests), input = num(safe.input), cacheRead = num(safe.cacheRead);
  const anomalyRows = num(safe.anomalyRows);
  const ratedRequests = num(safe.ratedRequests), ratedOutput = num(safe.ratedOutput), ratedGenMs = num(safe.ratedGenMs);
  const cacheHitRate = requests > 0 && input > 0 && anomalyRows === 0 ? cacheRead / input : null;
  let avgOutputTps = null;
  if (ratedGenMs > 0) {
    avgOutputTps = Math.round((ratedOutput / ratedGenMs) * 1000 * 10) / 10;   // 加权 = ΣratedOutput ÷ ΣratedGenMs × 1000，保留 1 位小数
    if (!isFinite(avgOutputTps)) avgOutputTps = null;
  }
  /* 费用分组（§3.2）：金额只并 exact+fuzzy 组之和（default 档不进金额与覆盖分子）；多币种不合并；
   * 派生值非有限一律回 null/0，绝不进回执 */
  const byCur = new Map();
  let hasExact = false, hasFuzzy = false, hasDefault = false, exactTokens = 0;
  const cost = Array.isArray(safe.cost) ? safe.cost : [];
  for (const c of cost) {
    if (!c || typeof c !== "object") continue;
    const tier = c.tier === "exact" || c.tier === "fuzzy" || c.tier === "default" ? c.tier : "";
    const cur = typeof c.currency === "string" && c.currency ? c.currency : "";
    if (tier === "exact" || tier === "fuzzy") {
      if (typeof c.amount === "number" && isFinite(c.amount)) byCur.set(cur, (byCur.get(cur) || 0) + c.amount);
    }
    if (tier === "exact") { hasExact = true; exactTokens += num(c.total); }
    else if (tier === "fuzzy") hasFuzzy = true;
    else if (tier === "default") hasDefault = true;
  }
  const currencies = Array.from(byCur.keys());
  const totalTokens = num(safe.total);
  const coverage = totalTokens > 0 ? exactTokens / totalTokens : 0;
  const quality = !hasExact && !hasFuzzy ? "none"
    : hasExact && !hasFuzzy && !hasDefault && totalTokens > 0 && exactTokens >= totalTokens ? "exact" : "partial";
  let amount = null;
  if (currencies.length === 1 && (hasExact || hasFuzzy)) {
    amount = Math.round(byCur.get(currencies[0]) * 1e8) / 1e8;   // 8 位小数
    if (!isFinite(amount)) amount = null;
  }
  const warnings = [];
  if (anomalyRows > 0) warnings.push("cache_fields_inconsistent");
  if (currencies.length > 1) warnings.push("multi_currency");
  return { instanceId, status: safe.status === "empty" ? "empty" : cacheHitRate === null || avgOutputTps === null ? "partial" : "ok",
    metrics: { requestCount: requests, totalTokens, inputTokens: input, outputTokens: num(safe.output),
      cacheReadTokens: cacheRead, cacheWriteTokens: num(safe.cacheWrite),
      cacheHitRate, avgOutputTps, ratedRequests, unratedRequests: Math.max(requests - ratedRequests, 0),
      equivalentApiCost: { amount, currency: currencies.length === 1 ? currencies[0] : null, quality,
        pricedTokenCoverage: isFinite(coverage) ? coverage : 0, partial: quality === "partial" } },
    observedFromMs: obs(safe.observedFromMs), observedToMs: obs(safe.observedToMs), warnings };
}
function quotaDetailUsageReply(job, built, parsed, now) {   // 整形（协议 §3.2 + §4.1）：回执只有指标与枚举——无路径、无 SQL、无凭据派生值、无身份戳
  const num = (v, f) => (typeof v === "number" && isFinite(v) ? v : f);
  const obs = (v) => (typeof v === "number" && isFinite(v) ? v : null);
  const ranges = parsed && typeof parsed === "object" && parsed.ranges && typeof parsed.ranges === "object" ? parsed.ranges : {};
  const periods = {};
  for (const g of built.ranges) {
    const r = ranges[g.reprId] && typeof ranges[g.reprId] === "object" ? ranges[g.reprId] : null;
    for (const member of g.members) periods[member.id] = r ? quotaDetailUsagePeriodEntry(member.instanceId, r) : quotaDetailUsageErrorEntry(member.instanceId, "bad_output");
  }
  for (const g of built.overflow) for (const member of g.members) periods[member.id] = quotaDetailUsageErrorEntry(member.instanceId, "range_limit_exceeded");
  for (const p of built.skipped) periods[p.id] = quotaDetailUsageErrorEntry(p.instanceId, p.warning);
  return { ok: true, v: 1, sourceId: job.sourceId, providerId: job.providerId, generation: job.generation,
    scope: "provider-local", asOfMs: num(parsed.asOfMs, now), computedAtMs: Date.now(), cached: false,
    providerRows: num(parsed.providerRows, 0), providerFirstAt: obs(parsed.providerFirstAt), providerLastAt: obs(parsed.providerLastAt), periods };
}
async function quotaDetailUsage(req, wc) {
  const reply = (result) => deliverPluginRequest(wc, req.requestId, result);
  /* 判定顺序（协议 §4.1）：local 偏好关 → remote → 入参形状 → 额度客户端 → provider → 源帧 → 源级统计不可用。
   * 统计总开关这道门不设：仓库里可查的开关只有 quota_detail_local（本函数第一门）与 quota_enabled——后者不在
   * 域绑定服务里，协议 §4.3 明文其门控由渲染端 pluginRequest 的既有正则承担，域内无可读真值（查证依据见
   * p3/A06-report.md：inject-main.cjs:686 / :713、src/overlay/00-boot-state-i18n.js:1694）。 */
  if (!quotaDetailPrefs().local) return reply({ ok: false, v: 1, status: "unavailable", reason: "local_disabled" });
  if (req.remote === true) return reply({ ok: false, v: 1, status: "unavailable", reason: "remote_ledger" });
  const shapeBad = { ok: false, v: 1, status: "bad_request", reason: "bad_request" };
  for (const k of Object.keys(req)) if (k !== "action" && k !== "requestId" && QUOTA_DETAIL_USAGE_KEYS.indexOf(k) < 0) return reply(shapeBad);
  if (req.sid !== undefined && (typeof req.sid !== "string" || !QUOTA_DETAIL_USAGE_SID_RE.test(req.sid))) return reply(shapeBad);
  if (typeof req.providerId !== "string" || !QUOTA_DETAIL_USAGE_PROVIDER_RE.test(req.providerId)) return reply(shapeBad);
  if (typeof req.generation !== "string" || !QUOTA_DETAIL_USAGE_GENERATION_RE.test(req.generation)) return reply(shapeBad);
  if (typeof req.remote !== "boolean") return reply(shapeBad);
  const client = quotaClientNow();   // 额度客户端归内核持有（热换时整体替换）：每次现读
  if (!client || typeof client.modelUsageView !== "function" || typeof client.resolveModelUsageSource !== "function" || typeof client.modelUsageGenerationOf !== "function") {
    return reply({ ok: false, v: 1, status: "unavailable", reason: "restart_required" });
  }
  let sourceId = "";
  try { const resolved = client.resolveModelUsageSource(req.providerId); sourceId = resolved && typeof resolved.sourceId === "string" ? resolved.sourceId : ""; }
  catch (e) { sourceId = ""; }
  if (!sourceId) return reply({ ok: false, v: 1, status: "unavailable", reason: "unknown_provider" });
  let view = null;
  try { view = client.modelUsageView(sourceId); } catch (e) { view = null; }
  if (!view || typeof view !== "object") return reply({ ok: false, v: 1, status: "unavailable", reason: "source_not_ready" });
  if (view.statsAvailable === false) {
    return reply({ ok: false, v: 1, status: "unavailable", reason: "stats_disabled",
      statsUnavailableReason: typeof view.statsUnavailableReason === "string" && view.statsUnavailableReason ? view.statsUnavailableReason : null });
  }
  const now = Date.now();
  const built = quotaDetailUsagePeriodRanges(view, now);
  for (const [k, e] of Array.from(usageCache)) if (e.sourceId === sourceId && e.generation !== req.generation) usageCache.delete(k);   // 访问即清同源旧代际
  const key = sourceId + "|" + req.providerId + "|" + req.generation + "|" + built.hash;
  const hit = usageCache.get(key);
  if (hit && now - hit.at < QUOTA_DETAIL_USAGE_FRESH_MS) {
    usageCache.delete(key); usageCache.set(key, hit);   // 命中刷新 LRU 位次
    return reply(Object.assign({}, hit.reply, { cached: true }));
  }
  if (hit) usageCache.delete(key);   // 过期条目即刻出册，走重建
  const existing = usageJobs.get(key);
  if (existing) { existing.waiters.set(req.requestId, { wc, replied: false }); return undefined; }   // 同键并发：随作业完成统一回执
  if (!built.ranges.length) return reply({ ok: false, v: 1, status: "unavailable", reason: "internal" });   // 无可送区间（可统计周期全缺端点）：没有可查的数据面
  const payload = { v: 1, provider: req.providerId, asOfMs: now, ranges: built.ranges.map((g) => ({ id: g.reprId, startMs: g.startMs, endMs: g.endMs })) };
  if (built.models) payload.models = built.models.slice(0, 32);
  let arg = "";
  try { arg = JSON.stringify(payload); } catch (e) { arg = ""; }
  /* models 超限（v1.3 更正）：§3.1 上限组合（12 区间 × 32 模型 × 128 字符）可超 4KB，属协议登记的固有上限——
   * 选组规则「无过滤组优先」意味着 payload 带 models 时必然没有无 models 的周期，不存在可降级空间，
   * 任何形态下超限都整包 bad_request（零 spawn、不建作业），用例钉住现状。 */
  if (!arg || arg.length > 4096) return reply(shapeBad);
  let inflight = quotaDetailLocalInflight.get(wc.id);
  if (!inflight) { inflight = new Map(); quotaDetailLocalInflight.set(wc.id, inflight); }
  while (inflight.size >= QUOTA_DETAIL_LOCAL_MAX) {   // 每窗在途上限沿用 quota-detail-local 语义：终止最早的一条并如实回 busy
    const oldestId = inflight.keys().next().value, oldest = inflight.get(oldestId);
    inflight.delete(oldestId);
    oldest.__zuQdSuperseded = true;
    if (oldest.__zuQdUsageJob) oldest.__zuQdUsageJob.ownerNotified = true;
    quotaDetailStop(oldest);
    deliverPluginRequest(wc, oldestId, { ok: false, status: "unavailable", reason: "busy" });
  }
  const job = { key, sourceId, providerId: req.providerId, generation: req.generation, hash: built.hash, owner: req.requestId, ownerNotified: false,
    waiters: new Map([[req.requestId, { wc, replied: false }]]) };
  usageJobs.set(key, job);
  let py;
  const pa = pythonArgv();
  try { py = spawn(pa.exe, pa.pre.concat(["-B", ZUSAGE, "quota-usage", arg]), { windowsHide: true }); }
  catch (e) {
    usageJobs.delete(key);
    if (!inflight.size) quotaDetailLocalInflight.delete(wc.id);
    quotaDetailCheckIdle();
    return reply({ ok: false, v: 1, status: "unavailable", reason: "spawn_failed" });
  }
  py.__zuQdUsageJob = job;   // 打标记：与 local 共用一张在途表，被超限 / 关窗 / 换代终止时作业能感知
  inflight.set(req.requestId, py);
  let finished = false;
  const chunks = []; let size = 0;
  const release = () => {   // 只摘自己那一项；窗内没有在途了再把窗摘掉
    if (inflight.get(req.requestId) === py) inflight.delete(req.requestId);
    if (!inflight.size && quotaDetailLocalInflight.get(wc.id) === inflight) quotaDetailLocalInflight.delete(wc.id);
    quotaDetailCheckIdle();   // 排水等待：在途清零（窗桶已摘）即通知监督核可以切换
  };
  const deliverAll = (result) => {   // 逐请求回执：窗口已销毁的不回（与 local 同口径）；属主已被超限终止的不再重复回 busy
    for (const [rid, w] of job.waiters) {
      w.replied = true;
      if (rid === job.owner && job.ownerNotified) continue;
      let dead = false;
      try { if (typeof w.wc.isDestroyed === "function") dead = w.wc.isDestroyed() === true; } catch (e) { dead = true; }
      if (dead) continue;
      deliverPluginRequest(w.wc, rid, result);
    }
  };
  const finishJob = (result, cacheable) => {
    if (finished) return;
    finished = true;
    clearTimeout(killTimer);
    usageJobs.delete(job.key);
    release();
    if (py.__zuQdSuperseded) return deliverAll({ ok: false, v: 1, status: "unavailable", reason: "busy" });   // 已被终止：终止者已回过 busy 或窗口已销毁
    if (cacheable === true && result && result.ok === true) {
      usageCache.delete(job.key); usageCache.set(job.key, { sourceId: job.sourceId, providerId: job.providerId, generation: job.generation, at: Date.now(), reply: result });
      while (usageCache.size > QUOTA_DETAIL_USAGE_CACHE_MAX) usageCache.delete(usageCache.keys().next().value);   // LRU 上限
    }
    deliverAll(result);
  };
  const killTimer = setTimeout(() => { quotaDetailStop(py); finishJob({ ok: false, v: 1, status: "unavailable", reason: "timeout" }); }, 20000);
  if (killTimer && typeof killTimer.unref === "function") killTimer.unref();
  py.stdout.on("data", (d) => { size += d.length; if (size <= 4 * 1024 * 1024) chunks.push(d); });
  py.stderr.on("data", () => { });   // 只排空：诊断信息不进回包
  py.on("error", () => finishJob({ ok: false, v: 1, status: "unavailable", reason: "spawn_failed" }));
  py.on("close", (code) => {
    if (py.__zuQdSuperseded) return finishJob(null);   // 被 kill（关窗/超限/换代）：活着的等待者回 busy，本条不回
    if (size > 4 * 1024 * 1024) return finishJob({ ok: false, v: 1, status: "unavailable", reason: "too_large" });
    let parsed = null;
    try {
      const text = Buffer.concat(chunks).toString("utf8");
      const nl = text.indexOf("\n");
      parsed = JSON.parse(nl >= 0 ? text.slice(0, nl) : text);
    } catch (e) { parsed = null; }
    if (code !== 0 || !parsed || typeof parsed !== "object" || parsed.v !== 1 || typeof parsed.ok !== "boolean") {
      return finishJob({ ok: false, v: 1, status: "unavailable", reason: "bad_output" });
    }
    if (parsed.ok !== true) {   // Python 处理不了的错误也走 JSON（§3.1）：status/reason 透传，bad_request 之外按 unavailable 面
      return finishJob({ ok: false, v: 1, status: parsed.status === "bad_request" ? "bad_request" : "unavailable",
        reason: typeof parsed.reason === "string" && parsed.reason ? parsed.reason : "internal" });
    }
    /* 代际复核（ID-04 · v1.3）：复核就用当前视图（滚动实例的 instanceId 由周期引擎按 asOf 派生，
     * 跨 5 分钟桶重算后当前视图即体现新桶——发起时刻的 asOf 对此无作用，见 QA-V1 复验）。
     * generation 变了 → 不缓存回 stale_generation；周期实例集合变了（帧刷新增减/重置窗口）→ 不缓存回 stale_period。 */
    let curGen = null, curHash = null;
    try {
      curGen = client.modelUsageGenerationOf(job.sourceId);
      curHash = quotaDetailUsagePeriodRanges(client.modelUsageView(job.sourceId), Date.now()).hash;
    } catch (e) { curGen = null; curHash = null; }
    if (curGen !== job.generation) return finishJob({ ok: false, v: 1, status: "unavailable", reason: "stale_generation" });
    if (curHash !== job.hash) return finishJob({ ok: false, v: 1, status: "unavailable", reason: "stale_period" });
    finishJob(quotaDetailUsageReply(job, built, parsed, now), true);
  });
}
module.exports = { id: "quota-detail", abi: 1, dependencies: [], stateVersion: 1,
  create() {
    return {
      activate() { },
      health() {   // 自检拿真逻辑说话：本机查询的请求体只挑白名单键进 Python 参数（键名必须是普通小驼峰标识符，路径 / URL / SQL 这类入口不许混进来）、
        try {      // 定位会话只认 sess_ 前缀的 id（会写进发给扩展进程的打开请求）、能力标记的形状（状态帧每帧读它）——候选坏了宁可不上线
          if (!QUOTA_DETAIL_LOCAL_KEYS.length || QUOTA_DETAIL_LOCAL_KEYS.some((k) => !/^[a-z][A-Za-z]{0,15}$/.test(k)) || QUOTA_DETAIL_LOCAL_MAX < 1) return { ok: false, detail: "local query whitelist out of order" };
          if (!QUOTA_DETAIL_SESSION_ID_RE.test("sess_abc-123") || QUOTA_DETAIL_SESSION_ID_RE.test("bad_id") || QUOTA_DETAIL_SESSION_ID_RE.test("../sess_abc") || QUOTA_DETAIL_SESSION_ID_RE.test("sess_" + "a".repeat(121))) return { ok: false, detail: "session id shape out of order" };
          if (!QUOTA_DETAIL_USAGE_KEYS.length || QUOTA_DETAIL_USAGE_KEYS.some((k) => !/^[a-z][A-Za-z]{0,15}$/.test(k)) || QUOTA_DETAIL_USAGE_FRESH_MS < 1 || QUOTA_DETAIL_USAGE_CACHE_MAX < 1) return { ok: false, detail: "usage request whitelist out of order" };
          if (!QUOTA_DETAIL_USAGE_SID_RE.test("sess_abc-123") || !QUOTA_DETAIL_USAGE_SID_RE.test("session_a.b-c_d1") || !QUOTA_DETAIL_USAGE_SID_RE.test("draft") || QUOTA_DETAIL_USAGE_SID_RE.test("") || QUOTA_DETAIL_USAGE_SID_RE.test("bad_id") || QUOTA_DETAIL_USAGE_SID_RE.test("../sess_abc") || QUOTA_DETAIL_USAGE_SID_RE.test("sess_" + "a".repeat(121))) return { ok: false, detail: "usage session id shape out of order" };
          if (!QUOTA_DETAIL_USAGE_PROVIDER_RE.test("bigmodel:main") || QUOTA_DETAIL_USAGE_PROVIDER_RE.test("") || QUOTA_DETAIL_USAGE_PROVIDER_RE.test("bad id") || QUOTA_DETAIL_USAGE_PROVIDER_RE.test("p".repeat(121))) return { ok: false, detail: "usage provider id shape out of order" };
          if (!QUOTA_DETAIL_USAGE_GENERATION_RE.test("g12") || QUOTA_DETAIL_USAGE_GENERATION_RE.test("") || QUOTA_DETAIL_USAGE_GENERATION_RE.test("g/1") || QUOTA_DETAIL_USAGE_GENERATION_RE.test("g".repeat(33))) return { ok: false, detail: "usage generation shape out of order" };
          if (!QUOTA_DETAIL_USAGE_RANGE_ID_RE.test("fiveHour") || !QUOTA_DETAIL_USAGE_RANGE_ID_RE.test("all") || QUOTA_DETAIL_USAGE_RANGE_ID_RE.test("FiveHour") || QUOTA_DETAIL_USAGE_RANGE_ID_RE.test("-x")) return { ok: false, detail: "usage range id shape out of order" };
          if (quotaDetailUsageHash(["a:1-2", "b:3"]) !== quotaDetailUsageHash(["b:3", "a:1-2"])) return { ok: false, detail: "usage instances hash out of order" };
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
        usageCache.clear();   // usage 短缓存不跨代：换代后按新帧重建
      },
      api: { handleRequest: handleQuotaDetailRequest, quotaDetailLocateCaps, forgetWindow: forgetQuotaDetailWindow,
        state: () => ({ inflight: quotaDetailLocalInflight.size, waiters: quotaDetailWaiters.size, bootAt: quotaDetailBootAt, usageCache: usageCache.size, usageInflight: usageJobs.size }) },
    };
  },
};
