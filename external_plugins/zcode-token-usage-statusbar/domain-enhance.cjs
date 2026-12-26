"use strict";
/* 主进程业务域 enhance：模型拉取分发（model-pull-*）与增强提示词一族——供应商设置视图、保存 / 草稿供应商解析、
 * 风险目标的原生确认、会话上下文增强（策略归一、revision、目标解析、授权写动作、逐腿守卫）、提示词增强与取消、
 * 增强历史（内存常驻 + 条件落盘）、供应商列表 / 模型 / 保存、增强与建议开关、下一问建议
 * （原 inject-main.cjs 从 modelPullerProviderOk 到「取消在途增强」的一整段）。由 main-supervisor.cjs 按代际装配、
 * 经 ready 清单热换（specs/main-process-domains.md）。
 * 留在引导层的：请求入口的同名路由与两个同步视图（pushPluginState 每帧要读）、enhanceEnabled / suggestEnabled、
 * 配置缓存与 modelPuller 实例的归属（热模块，换实例时整体替换——域每次经取值函数现读，时序与抽取前一致）。
 * 域内状态：在途请求表（窗口 → 请求 → 中止控制器）、上下文写动作的串行链、增强历史、在途工作结算表。
 * 换代：排水等经路由受理的请求自然结算（网络改写、模型探测 / 拉取、供应商保存事务）；超时由监督核推迟换代，
 * 不打断在途请求，也不在写盘中途回收子进程。增强历史随代交接（saveHistory 关闭时它只在本进程内存里，换代不是重启）；
 * 在途表与写链不交接（切换时必为空）。
 * 下方实现逐字节取自内核，差异只有：modelPuller / modelPullerModule 经取值函数现读、updateConfig 经
 * pluginUpdaterModule() 取当前模块（plugin-updater.cjs 是热模块）、配置缓存失效经 invalidateCfgCache()、
 * 发完即返回的在途工作登记进结算表、供应商保存把覆盖整个子进程的 Promise 交给路由、文末补模块导出。 */
const {
  LOG, fs, path, execFile, createHash, dialog, BrowserWindow, scope,
  deps: { HERE, deliverPluginRequest, readCfgCached, pythonArgv, broadcastPluginState, enhanceEnabled, suggestEnabled,
    modelPullerNow, modelPullerModuleNow, pluginUpdaterModule, invalidateCfgCache },
} = __zusageBind(module);

function modelPullerProviderOk(v) {
  return typeof v === "string" && v.length > 0 && v.length <= 160 && !/[\x00-\x1f\x7f]/.test(v);
}
/* 在途工作的结算表：各处理器对外仍是发完即返回（取消与回执路径不变），但排水要等这些工作自然结算——
 * 路由只跟踪处理器自己返回的 Promise，覆盖不到发完就返回的网络改写、模型探测与拉取。 */
const enhanceSettling = new Set();
function enhanceTrack(work) {
  enhanceSettling.add(work);
  work.then(() => enhanceSettling.delete(work), () => enhanceSettling.delete(work));
  return work;
}
function handleModelPullRequest(req, wc) {
  const respond = (result) => deliverPluginRequest(wc, req.requestId, result);
  if (!modelPullerNow()) { respond({ ok: false, error: "model puller unavailable; fully restart ZCode to load it" }); return; }
  if (req.action === "model-pull-list") { respond(modelPullerNow().listProviders()); return; }
  if (!modelPullerProviderOk(req.providerId)) { respond({ ok: false, error: "invalid provider" }); return; }
  if (req.action === "model-pull-fetch") {
    enhanceTrack(modelPullerNow().fetchModels(req.providerId)
      .then(respond)
      .catch((e) => { LOG("model pull fetch failed:", e.message); respond({ ok: false, error: "fetch failed" }); }));
    return;
  }
  if (req.action === "model-pull-probe") {   // v309：确认添加前单模型探测（镜像宿主 URL 语义，主进程发 key 只到配置本域）；v312 caps=确认流能力实测
    const model = typeof req.model === "string" && req.model.length <= 200 && !/[\x00-\x1f\x7f]/.test(req.model) ? req.model : "";
    enhanceTrack(modelPullerNow().probeModel(req.providerId, model, { caps: req.caps === true })
      .then(respond)
      .catch((e) => { LOG("model pull probe failed:", e.message); respond({ ok: false, kind: "network", error: "probe failed" }); }));
    return;
  }
  enhanceTrack(modelPullerNow().applyModels(req.providerId, Array.isArray(req.models) ? req.models : [])
    .then(respond)
    .catch((e) => { LOG("model pull apply failed:", e.message); respond({ ok: false, error: "apply failed" }); }));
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
  return { capability: 1, allowDowngrade: d.allowDowngrade !== false, saveHistory: d.saveHistory !== false, available: !!modelPullerNow() && modelPullerNow().enhanceProviderVersion === 1, platformLimited: false, version: 1, revision: d.revision, mode: d.mode, unreadable: !!d.unreadable, source: d.source || "manual", providerId: d.providerId || "", target: d.target || "", baseUrl: d.baseUrl || "", protocol: d.protocol || "openai-chat-completions", model: d.model || "", keyConfigured: !!d.apiKey };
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
    const host = modelPullerNow().resolveEnhanceHost(String(draft.providerId));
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
  if (!d || d.mode !== "custom" || !modelPullerNow()) return null;
  let result;
  if (d.source === "host") {
    result = typeof modelPullerNow().resolveEnhanceHost === "function" ? modelPullerNow().resolveEnhanceHost(d.providerId) : null;
    if (!result || JSON.stringify([result.baseUrl, result.protocol]) !== d.target) return null;
  } else result = { baseUrl: d.baseUrl, protocol: d.protocol, apiKey: d.apiKey };
  return result && validEnhanceUrl(result.baseUrl) && result.apiKey && ["openai-chat-completions", "openai-responses", "anthropic-messages"].includes(result.protocol) ? result : null;
}

/* ---------- v521 会话上下文增强（issue #553）----------
 * 策略正本 = config.json 顶层 enhance_context 对象（经既有 updateConfig 的 merge 参数整键替换，
 * 先例 mobile_relay）；读取经 readCfgCached() 归一：缺失/非法逐字段取默认，任何非法值 →
 * readable:false 且 enabled 强制 false（状态可见，绝不自动开启）。
 * contextRevision = sha256(规范化 JSON{enabled,turns,maxChars,allowFallback,grants 键排序}).hex 前 16 位。
 * enabled 是唯一授权开关：开启即授权当前及备用增强路由，关闭即撤销；旧版 grants 仅为兼容保留，
 * 不再参与授权判定。routeId = JSON.stringify([account, protocol, base])，不含 Key/URL 明文凭据。 */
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
  return { capability: !!modelPullerNow() && modelPullerNow().contextCapability === 1 ? 1 : 0, readable: p.readable, enabled: p.readable && p.enabled, turns: p.turns, maxChars: p.maxChars, allowFallback: p.allowFallback, revision: p.revision, grantCount: Object.keys(p.grants).length };
}
/* puller 上下文助手定位：enhanceContextCheck/enhanceContextFixedTokens 是模块级导出
 * （实例挂 contextCapability/enhanceContextRoutes/enhanceText），实例同挂时优先实例。 */
function enhanceContextPullerFn(name) {
  if (modelPullerNow() && typeof modelPullerNow()[name] === "function") return modelPullerNow()[name];
  if (modelPullerModuleNow() && typeof modelPullerModuleNow()[name] === "function") return modelPullerModuleNow()[name];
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
    routes = modelPullerNow().enhanceContextRoutes("enhance-custom", { enhanceProvider: provider, ...(typeof settings.model === "string" && settings.model && settings.model.length <= 200 && !/[\x00-\x1f\x7f]/.test(settings.model) ? { modelId: settings.model } : {}) });
  } else {
    if (!modelPullerProviderOk(req.providerId)) return { ok: false, error: "invalid provider" };
    const cap = Number.isSafeInteger(req.capacityTokens) && req.capacityTokens >= 8192 && req.capacityTokens <= 1000000 ? req.capacityTokens : 0;
    routes = modelPullerNow().enhanceContextRoutes(req.providerId, { ...(cap ? { capacityTokens: cap } : {}), ...(typeof req.modelId === "string" && req.modelId && req.modelId.length <= 200 && !/[\x00-\x1f\x7f]/.test(req.modelId) ? { modelId: req.modelId } : {}) });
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
    targets.push({ id: id, route: r.route === "fallback" ? "fallback" : "primary", account: account, protocol: protocol, base: base, url: url, label: label, kind: kind, authorized: policy.enabled === true });
  }
  if (!targets.length) return { ok: false, error: "enhance provider unavailable" };
  return { ok: true, mode: settings.mode, targets: targets, routeUrls: routeUrls, capacityTokens: routes.capacityTokens, primary: targets.find(t => t.route === "primary") || null };
}
/* 上下文写动作进程内串行化（promise 链）；跨进程由 runtime_lock 配置锁兜底。
 * 策略变化/关闭总开关 → abort 全部上下文在途请求。 */
let enhanceContextWriteChain = Promise.resolve();
function abortEnhanceContextRequests() {
  for (const entries of enhanceInFlight.values()) {
    for (const item of entries.values()) {
      if (item.hasContext) { try { item.controller.abort(); } catch (e) { } }
    }
  }
}
/* 只中止建议通道（自动建议 + 其测试入口）的在途请求：关建议开关/撤销建议用途授权
 * 不应连带取消用户刚点的手动增强（手动增强不依赖 suggest_context.autoConsent）。 */
function abortSuggestRequests() {
  for (const entries of enhanceInFlight.values()) {
    for (const item of entries.values()) {
      if (item.isSuggest) { try { item.controller.abort(); } catch (e) { } }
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
    const { updateConfig } = pluginUpdaterModule();
    await updateConfig(HERE, {}, pythonArgv(), undefined, { enhance_context: next });
    invalidateCfgCache();
    const after = enhanceContextPolicy();
    if (!after.readable) throw new Error("enhance_context configuration was not saved; update or restart the desktop plugin");
    if (after.revision !== before.revision) abortEnhanceContextRequests();   // 策略变化 → abort 上下文在途
    broadcastPluginState();
    reply({ ok: true, context: enhanceContextView() });
    return;
  }
  if (req.action === "enhance-context-targets") {
    if (!modelPullerNow() || typeof modelPullerNow().enhanceContextRoutes !== "function" || !enhanceContextPullerFn("enhanceContextFixedTokens")) { reply({ ok: false, error: "restart required" }); return; }
    const resolved = resolveEnhanceContextTargets(req);
    if (!resolved.ok) { reply({ ok: false, error: resolved.error }); return; }
    let fixedTokens = 0;
    try { fixedTokens = enhanceContextPullerFn("enhanceContextFixedTokens")() | 0; } catch (e) { fixedTokens = 0; }
    const policy = enhanceContextPolicy();
    reply({ ok: true, mode: resolved.mode, targets: resolved.targets, capacityTokens: resolved.capacityTokens, fixedTokens: fixedTokens, revision: policy.revision, maxChars: policy.maxChars });
    return;
  }
  if (req.action !== "enhance-context-grant") return;
  /* 旧浮层兼容：enabled 是唯一授权开关。旧「授权」动作不再写 grants；旧「撤销」动作必须真实关闭总开关，
   * 否则混载时用户点了撤销仍会继续发送上下文。撤销不能被目标解析阻断：解析只服务回执里的 targets。 */
  const revoke = req.revoke === true;
  const before = enhanceContextPolicy();
  let resolved = null;
  const wantsTargets = req.providerId !== undefined || req.modelId !== undefined || req.capacityTokens !== undefined;
  if (!revoke || wantsTargets) {
    let targetError = "";
    if (!modelPullerNow() || typeof modelPullerNow().enhanceContextRoutes !== "function") targetError = "restart required";
    else {
      try { resolved = resolveEnhanceContextTargets(req); } catch (e) { resolved = null; }
      if (!resolved || !resolved.ok) { targetError = (resolved && resolved.error) || "enhance provider unavailable"; resolved = null; }
    }
    if (targetError && !revoke) { reply({ ok: false, error: targetError }); return; }
  }
  if (revoke) {
    try {
      if (before.enabled !== false || Object.keys(before.grants).length > 0) {
        const { updateConfig } = pluginUpdaterModule();
        await updateConfig(HERE, {}, pythonArgv(), undefined, { enhance_context: { enabled: false, turns: before.turns, maxChars: before.maxChars, allowFallback: before.allowFallback, grants: {} } });
        invalidateCfgCache();
        const after = enhanceContextPolicy();
        if (!after.readable || after.enabled !== false) throw new Error("enhance_context configuration was not saved; update or restart the desktop plugin");
      }
    } finally {
      abortEnhanceContextRequests();   // 用户已明确撤销：即使配置写失败，也先停掉全部在途上下文请求
    }
  }
  broadcastPluginState();
  const authorized = enhanceContextPolicy().enabled === true;
  reply({ ok: true, context: enhanceContextView(), targets: resolved ? resolved.targets.map(t => Object.assign({}, t, { authorized: authorized })) : [] });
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
  if (!modelPullerNow() || typeof modelPullerNow().enhanceText !== "function") { respond({ ok: false, kind: "unavailable", error: "model puller unavailable; fully restart ZCode to load it" }); return; }   // 含热换错位窗
  const settings = readEnhanceProvider();
  if (settings.unreadable) { respond({ ok: false, kind: "unavailable", error: "enhance settings unreadable" }); return; }
  /* v521 issue #553（C12 结构性拒绝先行）：带 context 而非 chat 来源、或带 form/formApiKey（设置页测试）的请求一律
   * context_invalid、零网络——放在表单供应商解析之前，无效表单夹带 context 也回固定码而不是 provider（真机验收偏差观察 B）。
   * 不信自报 source：这里只放行形状，来源/能力/策略/授权的完整白名单仍在下方 context 块。 */
  if (req.context !== undefined && (req.source !== "chat" || req.form !== undefined || req.formApiKey !== undefined)) { respond({ ok: false, kind: "context_invalid", error: "context rejected" }); return; }
  const custom = req.action === "prompt-enhance-v2";
  if (req.action === "prompt-enhance-v2" && (!modelPullerNow() || modelPullerNow().enhanceProviderVersion !== 1)) { respond({ ok: false, kind: "unavailable", error: "restart required" }); return; }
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
   * contextRevision 相符 ∧ 路由可解析 ∧ reason 规则与 enhanceContextCheck 通过。
   * enabled 即全部路由授权；固定错误码顺序，全部零网络、无 detail。 */
  let contextPlan = null;
  if (req.context !== undefined) {
    try {   // 有界拒绝：校验链任何意外抛错都按 context_invalid 收口，绝不外抛
      if (!modelPullerNow() || modelPullerNow().contextCapability !== 1 || typeof modelPullerNow().enhanceContextRoutes !== "function" || !enhanceContextPullerFn("enhanceContextCheck")) { respond({ ok: false, kind: "context_unsupported", error: "context unsupported" }); return; }
      if (req.source !== "chat" || req.form !== undefined || req.formApiKey !== undefined) { respond({ ok: false, kind: "context_invalid", error: "context rejected" }); return; }   // C12：按结构拒绝，不信自报 source
      const policy = enhanceContextPolicy();
      if (!policy.readable || !policy.enabled || req.contextRevision !== policy.revision) { respond({ ok: false, kind: "context_changed", error: "context policy changed" }); return; }
      const resolved = resolveEnhanceContextTargets(req);
      if (!resolved.ok) { respond({ ok: false, kind: "provider", error: "enhance provider unavailable" }); return; }
      if (!resolved.primary) { respond({ ok: false, kind: "provider", error: "enhance provider unavailable" }); return; }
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
  enhanceTrack(modelPullerNow().enhanceText(custom ? "enhance-custom" : req.providerId, model, req.text, {
    signal: controller.signal,
    ...(custom ? { enhanceProvider: provider } : {}),
    ...(contextPlan ? {   // v521 issue #553：上下文载荷原样透传 + 逐腿路由守卫 + 容量
      context: req.context,
      capacityTokens: contextPlan.resolved.capacityTokens,
      contextGuard: async (leg) => {
        const policy = enhanceContextPolicy();   // 每腿复读策略：revision 变或关闭 → 拒
        if (!policy.readable || !policy.enabled || policy.revision !== entry.contextRevision) return false;
        const routeId = leg && typeof leg.url === "string" ? entry.contextRouteUrls.get(leg.url) : null;   // enabled 授权全部预解析路由；未知 URL 仍拒
        if (!routeId) return false;
        return !controller.signal.aborted;
      },
    } : {}),
  })
    .then((result) => {
      if (controller.signal.aborted) { respond({ ok: false, kind: "cancelled" }); return; }   // 撤销/取消后即使 puller 忽略 signal 仍返回，也不得结算成功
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
    }));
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
  if (!modelPullerNow() || modelPullerNow().enhanceProviderVersion !== 1 || typeof modelPullerNow().listEnhanceHosts !== "function") { reply({ ok: false, error: "restart required" }); return; }
  if (req.action === "enhance-provider-list") {
    if (req.cached) {   // 硬盘缓存：设置页打开时秒出列表，随后仍会拉取新鲜数据并回写
      try {
        const cached = JSON.parse(fs.readFileSync(path.join(HERE, "enhance-providers-cache.json"), "utf8"));
        if (Array.isArray(cached.providers)) { reply({ ok: true, providers: cached.providers, cached: true }); return; }
      } catch (e) { }
    }
    const providers = modelPullerNow().listEnhanceHosts();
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
    const result = await modelPullerNow().listEnhanceModels(provider);
    const now = readEnhanceProvider();
    reply(now && !now.unreadable && now.revision === (req.revision != null ? req.revision : now.revision) ? result : { ok: false, error: "settings changed" });
    return;
  }
  if (req.action !== "enhance-provider-save" || !req.changes || typeof req.changes !== "object") return;
  /* issue #442：Windows 早退门移除——runtime_lock.update_enhance_provider 已支持 nt，
   * 全平台统一委托 python 事务（失败回执 save failed; refresh settings 不变）。 */
  const changes = req.changes;
  if (changes.source === "host") {
    const host = modelPullerNow().resolveEnhanceHost(changes.providerId);
    if (!host || !validEnhanceUrl(host.baseUrl)) { reply({ ok: false, error: "provider unavailable" }); return; }
    changes.target = JSON.stringify([host.baseUrl, host.protocol]);
    changes.baseUrl = host.baseUrl; changes.protocol = host.protocol; changes.keyAction = "clear";
  } else if (changes.baseUrl && !validEnhanceUrl(changes.baseUrl)) { reply({ ok: false, error: "invalid URL" }); return; }
  const paEnh = pythonArgv();
  return new Promise((resolve) => {   // 交给路由的 Promise 覆盖整个保存事务：换代排水等这个子进程退出（超时推迟换代），不在写盘中途回收它
    const child = execFile(paEnh.exe, paEnh.pre.concat([path.join(HERE, "runtime_lock.py"), "--update-enhance-provider", HERE]), { timeout: 15000, windowsHide: true }, (error) => {
      try {
        if (error) { reply({ ok: false, error: "save failed; refresh settings" }); return; }
        for (const entries of enhanceInFlight.values()) for (const item of entries.values()) item.controller.abort();
        broadcastPluginState(); reply({ ok: true, provider: enhanceProviderView() });
      } finally { resolve(); }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ revision: req.revision, changes }));
  });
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
    const { updateConfig } = pluginUpdaterModule();
    await updateConfig(HERE, { enhance_enabled: enabled }, pythonArgv());
    invalidateCfgCache();
    broadcastPluginState();
    deliverPluginRequest(wc, requestId, { ok: true });
  } catch (e) {
    LOG("enhance_enabled toggle failed:", e.message);
    deliverPluginRequest(wc, requestId, { ok: false, error: e.message });
  }
}

async function setSuggestEnabled(enabled, wc, requestId) {
  try {
    const { updateConfig } = pluginUpdaterModule();
    await updateConfig(HERE, { suggest_enabled: !!enabled }, pythonArgv());   // 与其余 updateConfig 调用点同走统一解析器（R3-F1）
    invalidateCfgCache();
    /* 关闭开关必须中止在途建议请求：渲染端的取消是 best-effort（换代时还会丢），
     * 主进程自己按开关收口才是权威；只中止建议通道，不波及用户手动增强。 */
    if (!enabled) abortSuggestRequests();
    broadcastPluginState();
    deliverPluginRequest(wc, requestId, { ok: true });
  } catch (e) {
    LOG("suggest_enabled toggle failed:", e.message);
    deliverPluginRequest(wc, requestId, { ok: false, error: e.message });
  }
}

/* 自动建议的用途授权：与「用户点增强按钮」是不同行为，必须单独确认。
 * 历史 suggest_enabled 默认开启不等于已授权——未授权时建议通道零网络。 */
function suggestContextConsent() {
  const raw = readCfgCached().suggest_context;
  if (raw === undefined || raw === null) return { readable: true, autoConsent: false };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { readable: false, autoConsent: false };
  const v = raw.autoConsent;
  if (v !== undefined && typeof v !== "boolean") return { readable: false, autoConsent: false };
  return { readable: true, autoConsent: v === true };
}

function suggestContextView() {
  const c = suggestContextConsent();
  const p = enhanceContextPolicy();
  return { readable: c.readable, autoConsent: c.autoConsent, revision: p.revision, enabled: p.readable && p.enabled, grantCount: Object.keys(p.grants).length };
}

async function handleSuggestContextAction(req, wc) {
  const reply = (result) => deliverPluginRequest(wc, req.requestId, result);
  if (req.action !== "suggest-context-consent") return;
  /* 授权动作不接受任何 URL 形字段（fail-closed 结构拒绝） */
  if (req.baseUrl !== undefined || req.url !== undefined || req.target !== undefined || req.form !== undefined || req.formApiKey !== undefined) { reply({ ok: false, error: "invalid request" }); return; }
  if (typeof req.consent !== "boolean") { reply({ ok: false, error: "invalid request" }); return; }
  const run = enhanceContextWriteChain.then(async () => {
    const { updateConfig } = pluginUpdaterModule();
    await updateConfig(HERE, {}, pythonArgv(), undefined, { suggest_context: { autoConsent: req.consent } });
    invalidateCfgCache();
    const after = suggestContextConsent();
    if (!after.readable || after.autoConsent !== req.consent) throw new Error("suggest context configuration was not saved");
    if (!req.consent) abortSuggestRequests();   // 撤销建议用途授权 → 只中止建议通道（手动增强不依赖它）
    broadcastPluginState();
    reply({ ok: true, suggestContext: suggestContextView() });
  });
  enhanceContextWriteChain = run.then(() => { }, () => { });
  return run.catch((e) => { LOG("suggest context action failed:", e.message); reply({ ok: false, error: "suggest context save failed; refresh settings" }); });
}

async function handlePromptSuggestRequest(req, wc) {
  let entry = null;
  let entries = enhanceInFlight.get(wc);
  if (entries && entries.has(req.requestId)) return;   // 重复 ID 会覆盖原请求并让其永不回执
  const respond = (result) => {
    let owned = false;
    if (entry && entries && entries.get(req.requestId) === entry) {
      owned = true;
      entries.delete(req.requestId);
      if (!entries.size) enhanceInFlight.delete(wc);
      if (wc && typeof wc.removeListener === "function" && entry.onDestroyed) wc.removeListener("destroyed", entry.onDestroyed);
    }
    if (!entry || owned) deliverPluginRequest(wc, req.requestId, result);
  };
  if (!suggestEnabled()) { respond({ ok: false, kind: "disabled", error: "prompt suggester is disabled" }); return; }
  if (!modelPullerNow() || typeof modelPullerNow().suggestNextPrompt !== "function") { respond({ ok: false, kind: "unavailable", error: "model puller unavailable; fully restart ZCode to load it" }); return; }
  if (typeof req.requestId !== "string" || !req.requestId) { respond({ ok: false, kind: "invalid_input", error: "invalid requestId" }); return; }
  const rawTurns = Array.isArray(req.turns) ? req.turns : [];
  if (!rawTurns.length || rawTurns.length > 12) { respond({ ok: false, kind: "invalid_input", error: "invalid turns" }); return; }
  const turns = [];
  for (let i = 0; i < rawTurns.length; i++) {
    const t = rawTurns[i];
    if (!t || (t.role !== "user" && t.role !== "assistant") || typeof t.content !== "string") {
      respond({ ok: false, kind: "invalid_input", error: "invalid turn item" }); return;
    }
    const c = t.content.trim();
    /* SUG21-m2：控制符拒收（渲染端采集层已滤，此处兜底直连 IPC 伪造；JSON 转义会放大线上体积） */
    if (c && /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(c)) { respond({ ok: false, kind: "invalid_input", error: "invalid characters" }); return; }
    /* 助手正文保结尾（结论与待确认问题在结尾），用户正文保开头；与渲染端采集同向，不做二次头部截断 */
    if (c) turns.push({ role: t.role, content: t.role === "assistant" ? c.slice(-4000) : c.slice(0, 4000) });
  }
  if (!turns.length || turns[turns.length - 1].role !== "assistant") { respond({ ok: false, kind: "invalid_input", error: "turns must end with assistant message" }); return; }
  /* SUG21-P1-01：完整轮次形状契约——首条 user、严格 user/assistant 交替、偶数条。
   * 渲染端不是安全边界：超出授权预算的请求明确拒绝（零网络），不静默截断伪装合法。 */
  if (turns.length % 2 !== 0 || turns[0].role !== "user") { respond({ ok: false, kind: "invalid_input", error: "turns must be complete user/assistant pairs" }); return; }
  for (let i = 0; i < turns.length; i++) {
    if (turns[i].role !== (i % 2 === 0 ? "user" : "assistant")) { respond({ ok: false, kind: "invalid_input", error: "turns must alternate user/assistant" }); return; }
  }
  /* SUG21-P1-05：风险端点对默认模式与 custom 同规则——在解析路由后统一判定（见下方 riskTargets）。 */
  const settings = readEnhanceProvider();
  const custom = !settings.unreadable && settings.mode === "custom";
  const provider = custom ? resolveEnhanceProvider(settings) : null;
  if (custom && (!provider || !settings.model)) { respond({ ok: false, kind: "provider", error: "enhance provider unavailable" }); return; }
  if (custom && enhanceTargetRisk(provider.baseUrl)) { respond({ ok: false, kind: "risk_target", error: "refusing auto-suggest to local or insecure endpoint" }); return; }
  if (!custom && !modelPullerProviderOk(req.providerId)) { respond({ ok: false, kind: "invalid_input", error: "invalid provider" }); return; }
  const model = custom ? settings.model : (typeof req.modelId === "string" && req.modelId.length <= 200 && !/[\x00-\x1f\x7f]/.test(req.modelId) ? req.modelId : "");
  if (!model) { respond({ ok: false, kind: "invalid_model", error: "invalid model" }); return; }
  /* 上下文外发授权链（零网络前全部完成）：能力 → 策略可读且启用 → revision 相符 →
   * 自动建议用途已单独授权 → 目标路由已授权。任一不满足即固定码回执，绝不发请求。 */
  let contextPlan = null;
  try {
    if (!modelPullerNow() || modelPullerNow().contextCapability !== 1 || typeof modelPullerNow().enhanceContextRoutes !== "function") { respond({ ok: false, kind: "context_unsupported", error: "context unsupported" }); return; }
    const policy = enhanceContextPolicy();
    if (!policy.readable) { respond({ ok: false, kind: "context_changed", error: "context policy unreadable" }); return; }
    if (req.contextRevision !== policy.revision) { respond({ ok: false, kind: "context_changed", error: "context policy changed" }); return; }
    if (!policy.enabled) { respond({ ok: false, kind: "context_policy_disabled", error: "context policy disabled" }); return; }
    const consent = suggestContextConsent();
    if (!consent.readable || consent.autoConsent !== true) { respond({ ok: false, kind: "context_consent_required", error: "suggest context consent required" }); return; }
    /* v744 起 enabled 即授权全部预解析增强路由（grants 只留兼容）：建议通道与增强通道同规则，
     * 用途授权（suggest_context.autoConsent）是本通道额外的独立闸。 */
    const resolved = resolveEnhanceContextTargets(req);
    if (!resolved.ok) { respond({ ok: false, kind: "provider", error: "enhance provider unavailable" }); return; }
    if (!resolved.primary) { respond({ ok: false, kind: "provider", error: "enhance provider unavailable" }); return; }
    /* 预算独立校验：轮数不得超过策略 turns，总 UTF-16 字符不得超过策略 maxChars
     * （policy.maxChars ≤ 20000 ⇒ 原始正文 UTF-8 上界约 60KB，JSON 转义放大有限且控制符已拒）。 */
    const maxTurns = ENHANCE_CONTEXT_TURNS.includes(policy.turns) ? policy.turns : 3;
    const maxChars = ENHANCE_CONTEXT_CHARS.includes(policy.maxChars) ? policy.maxChars : 12000;
    if (turns.length / 2 > maxTurns) { respond({ ok: false, kind: "context_budget_exceeded", error: "turns exceed context policy" }); return; }
    let totalChars = 0;
    for (const t of turns) totalChars += t.content.length;
    if (totalChars > maxChars) { respond({ ok: false, kind: "context_budget_exceeded", error: "context exceeds policy maxChars" }); return; }
    /* SUG21-P1-05：实际候选路由（主+备）统一风险判定——默认模式与 custom 同规则。 */
    for (const t of resolved.targets) {
      if (t && typeof t.base === "string" && enhanceTargetRisk(t.base)) { respond({ ok: false, kind: "risk_target", error: "refusing auto-suggest to local or insecure endpoint" }); return; }
    }
    contextPlan = { policy: policy, resolved: resolved };
  } catch (e) {
    LOG("prompt suggest context rejected");
    respond({ ok: false, kind: "context_invalid", error: "context invalid" });
    return;
  }
  if (!entries) { entries = new Map(); enhanceInFlight.set(wc, entries); }
  const controller = new AbortController();
  entry = { controller: controller, wc: wc, onDestroyed: null, hasContext: true, isSuggest: true,
            contextRevision: contextPlan.policy.revision, contextRouteUrls: contextPlan.resolved.routeUrls };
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
  enhanceTrack(modelPullerNow().suggestNextPrompt(custom ? "enhance-custom" : req.providerId, model, turns, {
    signal: controller.signal,
    lang: req.lang === "en" ? "en" : "zh-CN",
    ...(custom ? { enhanceProvider: provider } : {}),
    hasContext: true,   // 逐腿授权守卫（含重试腿与降级腿）在 puller 内生效
    contextGuard: async (leg) => {
      const policy = enhanceContextPolicy();
      if (!policy.readable || !policy.enabled || policy.revision !== entry.contextRevision) return false;
      if (suggestContextConsent().autoConsent !== true) return false;
      const routeId = leg && typeof leg.url === "string" ? entry.contextRouteUrls.get(leg.url) : null;   // enabled 授权全部预解析路由；未知 URL 仍拒（v744 同款）
      if (!routeId) return false;
      return !controller.signal.aborted;
    },
  })
    .then((result) => {
      /* 结算前复读策略、用途授权与供应商配置身份：任一变化按取消收口 */
      const policy = enhanceContextPolicy();
      if (!policy.readable || !policy.enabled || policy.revision !== entry.contextRevision || suggestContextConsent().autoConsent !== true) { respond({ ok: false, kind: "cancelled" }); return; }
      const currentSettings = readEnhanceProvider();
      if (currentSettings.unreadable || currentSettings.revision !== settings.revision || currentSettings.mode !== settings.mode) { respond({ ok: false, kind: "cancelled" }); return; }
      if (!result || result.ok !== true) {
        /* 安全回执：按允许字段构建，不透传上游对象（上下文请求的失败回执一律不带 detail/正文） */
        const failed = { ok: false, kind: (result && typeof result.kind === "string" && result.kind) || "network" };
        if (typeof result.error === "string") failed.error = result.error.slice(0, 200);
        respond(failed);
        return;
      }
      /* SUG21-P1-05 §7.4：沿用普通增强的 allowDowngrade 语义——不允许降级时，供应商实报模型
       * 与要求模型不一致即拒绝（未报告 serverModel 不视为已证明未降级，仅跳过该判定）。 */
      if (currentSettings.allowDowngrade === false && typeof result.serverModel === "string" && result.serverModel && result.serverModel !== model) { respond({ ok: false, kind: "downgraded", error: "model downgraded", serverModel: result.serverModel }); return; }
      respond(result);
    })
    .catch(() => respond({ ok: false, kind: "network", error: "suggest failed" })));
}

module.exports = { id: "enhance", abi: 1, dependencies: [], stateVersion: 1,
  create() {
    return {
      activate() { },
      quiesce() {   // 排水：路由跟踪的在途调用＋结算表里的在途工作；时限与超时策略由监督核按组登记——超时推迟换代，不打断在途请求与写盘事务
        return Promise.allSettled([scope.idle(), ...enhanceSettling]);
      },
      health() {   // 自检拿真逻辑说话，只验不落盘、不读用户配置的判定：风险目标（HTTP / 内网 / 回环要认得）、URL 白名单（带凭据 / 查询串 / 非 http(s) 要拒）、
        try {      // 上下文 revision 形状与 reason 合同——它们是「草稿与 Key 发往哪里」「带历史前是否已授权」的闸，坏了宁可不上线
          if (!enhanceTargetRisk("http://api.example.com/v1") || !enhanceTargetRisk("http://192.168.1.5/v1") || !enhanceTargetRisk("http://[::1]/v1") || enhanceTargetRisk("https://api.example.com/v1")) return { ok: false, detail: "target risk out of order" };
          if (!validEnhanceUrl("https://api.example.com/v1") || validEnhanceUrl("https://user@api.example.com/v1") || validEnhanceUrl("https://user:pw@api.example.com/v1") || validEnhanceUrl("https://api.example.com/v1?x=1") || validEnhanceUrl("ftp://api.example.com/v1")) return { ok: false, detail: "url whitelist out of order" };
          if (!/^[0-9a-f]{16}$/.test(enhanceContextRevisionOf({ enabled: true, turns: 3, maxChars: 12000, allowFallback: false, grants: {} }))) return { ok: false, detail: "context revision out of order" };
          if (enhanceContextReasonOk({ state: "partial" }) || !enhanceContextReasonOk({ state: "used" }) || !enhanceContextReasonOk({ state: "partial", reason: "window_truncated" })) return { ok: false, detail: "context reason contract out of order" };
          return { ok: true };
        } catch (e) { return { ok: false, detail: "enhance wiring missing" }; }
      },
      exportState() {   // 增强历史随代交接（监督核只在上下两代 stateVersion 相同时才转交）；在途表、写链与结算表不交接（切换时必为空）
        return { stateVersion: 1, history: enhanceHistory.slice(), historyLoaded: enhanceHistoryLoaded };
      },
      importState(prev) {
        if (prev && Array.isArray(prev.history)) {
          enhanceHistory.splice(0, enhanceHistory.length, ...prev.history);
          enhanceHistoryLoaded = prev.historyLoaded === true;
        }
      },
      dispose() {   // 被替换（排水后在途表必为空）或退出：在途请求全部中止、摘掉各窗口上的 destroyed 监听；不回执
        for (const [wc, entries] of Array.from(enhanceInFlight)) {
          enhanceInFlight.delete(wc);
          for (const entry of entries.values()) {
            if (entry.onDestroyed && wc && typeof wc.removeListener === "function") { try { wc.removeListener("destroyed", entry.onDestroyed); } catch (e) { } }
            try { entry.controller.abort(); } catch (e) { }
          }
        }
      },
      api: { handleModelPullRequest, handleEnhanceContextAction, handlePromptEnhanceRequest, handlePromptEnhanceCancel, handleEnhanceHistoryAction,
        handleEnhanceProviderAction, setEnhanceEnabled, setSuggestEnabled, handlePromptSuggestRequest, handleSuggestContextAction,
        enhanceProviderView, enhanceContextView, suggestContextView,
        state: () => ({ inflight: Array.from(enhanceInFlight.values()).reduce((n, entries) => n + entries.size, 0), settling: enhanceSettling.size, history: enhanceHistory.length }) },
    };
  },
};
