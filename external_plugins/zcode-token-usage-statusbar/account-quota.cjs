'use strict';
/* 账号管家额度面（官方凭据链签发短时令牌 → 按登录通道查各账号套餐额度）。
 *
 * 来源与许可：从 jyhua/zcode-account-hub（MIT，前身 smartlizi/zcode-account-switcher，MIT）
 * 的 scripts/lib/{channels 网络/凭据链部分, quota} 移植改造，见 THIRD_PARTY_NOTICES.md。
 * 主要改造：
 *   - appVersion 直接取宿主 app.getVersion()（引擎在主进程内），不再解析 app.asar（去掉 Windows 硬编码路径）。
 *   - 短时令牌缓存写入走 account-core 的明文 0600 缓存（解密与缓存读在 core）。
 *   - 订阅有效期 / 重置卡 / Start Plan 的归一化与 quota-client 同口径（复用它导出的纯函数）。
 *
 * 三种登录类型（bigmodel / zai_cn / zai）的额度端点路径相同、host 不同（通道注册表在 account-core）：
 *   主口径  GET {家族host}/api/monitor/usage/quota/limit   headers: authorization: <Coding Plan 凭据>
 *   兜底 B  GET zcode.z.ai/api/v1/zcode-plan/billing/balance（Start Plan 免费额度）
 *   兜底 C  GET zcode.z.ai/api/v1/mcp/usage（双头鉴权）
 * Coding Plan 凭据由 resolveQueryCredential 解析（手填 apiKey → 缓存的自动令牌 → 官方链路签发），
 * 绝不拿别的账号的 key 去试（串号根因）。
 * 团队套餐（GLM Coding Plan team）：宿主把「切到团队套餐」写在 setting.json 的
 * providerFamilyConnectionSelections（legacy modelProviderFamilySelectedKeys），账号管家据此走团队只读链
 * （getCustomerInfo 校验 org/project → zcode-team-api-key → 项目 PAT），配额 ?type=2 + 团队头，
 * 重置卡走网页控制台 TEAM 列表；口径与 quota-client 团队适配器同源（配方同 magpie zcode-team.go，MIT）。
 */
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const core = require("./account-core.cjs");
function quotaClient() { return require("./quota-client.cjs"); }   // 归一化与时间规则复用 quota-client 的导出；使用时才取，跟随其热换
const { AsyncLocalStorage } = require("async_hooks");
const requestScope = new AsyncLocalStorage();

function withSignal(signal, run) { return requestScope.run(signal, run); }
function checkActive() { requestScope.getStore()?.throwIfAborted(); }

/* 宿主 app 只在 ZCode 主进程内可用（纯 Node 调试/测试环境无 electron 模块，取兜底版本号） */
let _hostApp = null;
try { _hostApp = (require("electron") || {}).app || null; } catch (e) { _hostApp = null; }

const ZCODE_API_ORIGIN = "https://zcode.z.ai";
const ZCODE_KEY_NAME = "zcode-api-key";
const TEAM_KEY_NAME = "zcode-team-api-key";   // 团队套餐的密钥条目名（宿主在 App 内切换团队套餐时自建；本插件只读）
const TEAM_LIST_ORIGIN = "https://bigmodel.cn";   // 网页控制台重置卡列表端点基址（quota-client 团队分支同源；zai 家族团队同样用此端点）
const ORG_HINT = "默认机构";   // 官方 ProjectAccessTokenClient 选组织/项目的偏好名
const PROJ_HINT = "默认项目";
const REQUEST_TIMEOUT_MS = 15000;
const JWT_SAFETY_MS = 60 * 1000;   // 临期 1 分钟内的登录令牌不再外发（AGENTS.md §5）
const MAX_BODY_BYTES = 4 * 1024 * 1024;   // 响应体上限：异常大响应不能放大主进程内存
const PERMANENT_BACKOFF_MS = 30 * 60 * 1000;    // 登录过期 / 无 key 这类不会自愈的错误，30 分钟内不重试
const PERMANENT_ERRORS = new Set(["login_expired", "key_missing", "no_project"]);
// team_unavailable（团队套餐环境未就绪：org/project 不存在、没有 zcode-team-api-key）故意不进 PERMANENT_ERRORS：
// 宿主在 App 内切换团队套餐时会自建团队密钥，属可自愈错误——按普通失败处理，下轮刷新立即重试，不冻结 30 分钟。

/** 宿主客户端版本（签发令牌时作为 clientVersion 上报） */
function appVersion() {
  try { return (_hostApp && typeof _hostApp.getVersion === "function" && _hostApp.getVersion()) || "4.0.0"; }
  catch (e) { return "4.0.0"; }
}

/* ---------------- HTTP ---------------- */

function parseJson(s) { try { return JSON.parse(s); } catch (e) { return null; } }

function bodyTooLarge() { const err = new Error("响应体过大"); err.code = "body_too_large"; return err; }
/** 流式读体并按字节上限截断（超限即取消）；没有流式 body 的沙箱退回 text() 后再判长度 */
async function readBody(res) {
  if (!res.body || typeof res.body.getReader !== "function") {
    const whole = await res.text();
    if (Buffer.byteLength(whole, "utf8") > MAX_BODY_BYTES) throw bodyTooLarge();
    return whole;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) { try { await reader.cancel(); } catch (e) { } throw bodyTooLarge(); }
      chunks.push(Buffer.from(value));
    }
  } finally { try { reader.releaseLock(); } catch (e) { } }
  return Buffer.concat(chunks).toString("utf8");
}
async function httpJson(method, url, headers, body) {
  const owner = requestScope.getStore();
  checkActive();
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const signal = owner ? AbortSignal.any([timeout, owner]) : timeout;
  let res, text;
  try {
    res = await fetch(url, {
      method,
      redirect: "error",
      headers: Object.assign({ accept: "application/json, text/plain, */*", "content-type": "application/json" }, headers),
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
    text = await readBody(res);   // 读体与连接同在 try 内：读体超时 / 中断同样按网络错误，不抛原生异常
  } catch (e) {
    checkActive();
    if (e && e.code === "body_too_large") throw e;
    const err = new Error(e?.name === "TimeoutError" ? "请求超时" : "连接失败");
    err.code = "network";
    throw err;
  }
  checkActive();
  const payload = parseJson(text);
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  if (payload === null || typeof payload !== "object") {   // 200 但不是 JSON：按解析错误上抛，不能当成「无订阅」「无额度」
    const err = new Error("响应不是合法 JSON");
    err.code = "parse_error";
    throw err;
  }
  return payload;
}

/** 业务码：{code:0|200, success, msg, data}（bigmodel / z.ai 网关同款） */
function isBizOk(payload) {
  if (!payload || typeof payload !== "object") return false;
  if (payload.success === false) return false;
  return payload.code == null || payload.code === 0 || payload.code === 200;
}

function looksExpired(payload) {
  const n = payload && payload.code;
  const msg = String((payload && payload.msg) || "");
  return n === 401 || n === 403 || /过期|expired|unauthori[sz]ed|登录状态|未登录|invalid.?token/i.test(msg);
}

function bizError(payload, fallback, codeIfExpired) {
  const err = new Error(fallback);
  if (looksExpired(payload)) err.code = codeIfExpired;
  return err;
}

/* ---------------- ZCode 后端鉴权头与来源头 ---------------- */

/** ZCode 后端（zcode.z.ai）双头鉴权；任一头缺失返回 null */
function zcodeBackendHeaders(channel) {
  if (!channel || !channel.zcodeJwt || !channel.familyToken) return null;
  if (core.jwtExpiring(channel.zcodeJwt, JWT_SAFETY_MS) || core.jwtExpiring(channel.familyToken, JWT_SAFETY_MS)) return null;   // 临期 / 过期令牌不外发
  return {
    authorization: `Bearer ${channel.zcodeJwt}`,
    "x-bigmodel-authorization": `Bearer ${channel.familyToken}`,
  };
}

let deviceMidCache;
/** 设备标识：~/.zcode/v2/telemetry-state.json 的 deviceMid。billing/balance 校验 X-Device-Mid，缺了直接 400 parameter error */
function deviceMid() {
  if (deviceMidCache) return deviceMidCache;
  try {
    const s = core.readJsonFile(path.join(core.ZCODE_V2_DIR, "telemetry-state.json"));
    if (s && typeof s.deviceMid === "string" && s.deviceMid.trim()) deviceMidCache = s.deviceMid.trim();
  } catch (e) { }
  return deviceMidCache || null;
}

/** ZCode 后端「来源头」（官方 buildZCodeSourceHeaders；billing/balance、billing/preview 校验） */
function zcodeSourceHeaders(channel, extra) {
  if (!channel || !channel.zcodeJwt || core.jwtExpiring(channel.zcodeJwt, JWT_SAFETY_MS)) return null;
  const ver = appVersion();
  const h = Object.assign({
    authorization: `Bearer ${channel.zcodeJwt}`,
    "http-referer": ZCODE_API_ORIGIN,
    "user-agent": `ZCode/${ver}`,
    "x-zcode-app-version": ver,
    "x-title": "Z Code@electron",
    "x-platform": `${process.platform}-${process.arch}`,
    "x-client-language": "zh-CN",
    "x-client-timezone": Intl.DateTimeFormat().resolvedOptions().timeZone || "unknown",
    "x-os-category": process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux",
    "x-os-version": os.release(),
    "x-request-id": crypto.randomUUID(),
  }, extra || {});
  const mid = deviceMid();
  if (mid) h["x-device-mid"] = mid;
  return h;
}

/* ---------------- 官方凭据链（ProjectAccessTokenClient 同款复刻） ---------------- */

function pickOrgProject(customer) {
  const orgs = customer && Array.isArray(customer.organizations) ? customer.organizations : [];
  // 个人套餐：排除 projectType==='2' 的项目（官方规则），取「默认机构/默认项目」，没有则第一个
  const candidates = orgs
    .map((o) => Object.assign({}, o, { projects: (Array.isArray(o.projects) ? o.projects : []).filter((p) => String(p.projectType ?? "").trim() !== "2") }))
    .filter((o) => o.organizationId && o.projects.length);
  const org = candidates.find((o) => String(o.organizationName || "").includes(ORG_HINT)) || candidates[0];
  const proj = org ? (org.projects.find((p) => String(p.projectName || "").includes(PROJ_HINT)) || org.projects[0]) : null;
  if (!org || !proj) {
    const err = new Error("该账号没有可用的 Coding Plan 项目（未开通套餐？）");
    err.code = "no_project";
    throw err;
  }
  return { organizationId: String(org.organizationId), projectId: String(proj.projectId), organizationName: org.organizationName || "", projectName: proj.projectName || "" };
}

/* ---------------- 团队套餐（GLM Coding Plan team，口径与 quota-client 团队适配器同源） ---------------- */

/** legacy 选择串 team-plan:builtin:{fam}-coding-plan:{display}:{org}:{project}（各段 URL 编码）→ {org,project}；
 *  前缀不符 / 段数不对 / 解码失败 / 缺 org 或 project 一律返回 null（=未切团队）。宿主与 quota-client 同口径。 */
function legacyTeamSelection(legacy, fam) {
  const s = String(legacy || "").trim();
  const prefix = "team-plan:builtin:" + fam + "-coding-plan:";
  if (s.indexOf(prefix) !== 0) return null;
  const parts = s.slice(prefix.length).split(":");
  if (parts.length !== 3) return null;
  let org, project;
  try { org = decodeURIComponent(parts[1]); project = decodeURIComponent(parts[2]); } catch (e) { return null; }
  return org && project ? { org, project } : null;
}

/** 读宿主「切到团队套餐」的选择（setting.json 恒在 HOME/.zcode/v2，不随 dataBaseDir 迁移）。
 *  新式 providerFamilyConnectionSelections[fam]={kind:"team-coding-plan",organizationId,projectId}；
 *  legacy modelProviderFamilySelectedKeys[fam]="team-plan:builtin:{fam}-coding-plan:{display}:{org}:{project}"
 *  （org/project 各段 URL 编码）。无选择 / 形状不符 / 读文件异常一律返回 null（=未切团队，走个人链）。 */
function teamSelectionOf(fam) {
  try {
    const set = core.readJsonFile(core.SETTING_FILE);
    if (!set || typeof set !== "object") return null;
    const sel = (set.providerFamilyConnectionSelections || {})[fam];
    // 新式选择键：kind 必须是 team-coding-plan 才算团队（个人套餐的选择形状不同）
    if (sel && sel.kind === "team-coding-plan") {
      const org = String(sel.organizationId || "").trim();
      const project = String(sel.projectId || "").trim();
      return org && project ? { org, project } : null;
    }
    // 新式键不是团队形状（或没有）：与宿主读取口径一致，继续看 legacy 键
    return legacyTeamSelection((set.modelProviderFamilySelectedKeys || {})[fam], fam);
  } catch (e) { return null; }   // setting.json 读不到 / JSON 损坏：当未切团队，绝不因配置问题中断个人链
}

/** 快照记录的团队选择（account-core 存的最小还原形态）→ {org,project}；
 *  null / 旧快照 / 家族不符 / 形状不符 → null（按未切团队）。legacy 形态在快照里是原样整串，这里同口径解析。 */
function snapshotTeamSelection(rec, fam) {
  if (!rec || typeof rec !== "object") return null;
  if (rec.family && rec.family !== fam) return null;
  if (typeof rec.legacy === "string" && rec.legacy.trim()) return legacyTeamSelection(rec.legacy, fam);
  if (rec.kind === "team-coding-plan") {
    const org = String(rec.organizationId || "").trim();
    const project = String(rec.projectId || "").trim();
    return org && project ? { org, project } : null;
  }
  return null;
}

/** 按来源定团队选择：快照账号（source 带 teamSelection 字段，含显式 null＝未切团队）按快照记录算；
 *  当前登录账号（字段缺省）才读宿主 setting.json——否则宿主切到团队套餐时会把所有已保存账号一起拖进团队链。 */
function teamSelectionFor(source, fam) {
  if (source && Object.hasOwn(source, "teamSelection")) return snapshotTeamSelection(source.teamSelection, fam);
  return teamSelectionOf(fam);
}

/** 团队链路「环境未就绪」类错误（org/project 不存在、没有团队密钥）：宿主切换团队套餐后自愈，不进 PERMANENT_ERRORS */
function teamUnavailableError(message) {
  const err = new Error(message);
  err.code = "team_unavailable";
  return err;
}

/** 团队请求头（quota-client 团队适配器同款）：org/project 精确寻址 + 中文文案 */
function teamHeaders(sel) {
  return { "Bigmodel-Organization": sel.org, "Bigmodel-Project": sel.project, "set-language": "zh" };
}

/**
 * 团队只读链：资料校验 org/project 存在 → 找 zcode-team-api-key（keyType=2，缺条目不创建）→ 签发项目 PAT。
 * 失败抛错并带 code（team_unavailable / login_expired / network / …）。
 */
async function discoverTeamProjectToken(channel, sel) {
  const customer = await fetchCustomerInfo(channel);
  const orgs = Array.isArray(customer.organizations) ? customer.organizations : [];
  // 校验选择里的 org/project 在账号资料里存在（quota-client ensureTeamPat 同款判定），不存在按环境未就绪
  const orgHit = orgs.some((o) => o && String(o.organizationId) === sel.org &&
    Array.isArray(o.projects) && o.projects.some((p) => p && String(p.projectId) === sel.project));
  if (!orgHit) throw teamUnavailableError("团队套餐的机构/项目不存在或无权限（请在 ZCode 里重新选择团队套餐）");
  const loc = { organizationId: sel.org, projectId: sel.project };
  const { list } = await listKeys(channel, loc, teamHeaders(sel));
  // 团队密钥条目：name=zcode-team-api-key 且 keyType=2；缺条目不创建（宿主在 App 内切换团队套餐时自建），也不回退个人 key
  const teamKey = list.find((k) => k && k.name === TEAM_KEY_NAME && k.keyType === 2 && typeof k.apiKey === "string" && k.apiKey.trim());
  if (!teamKey) throw teamUnavailableError(`该账号还没有团队密钥 ${TEAM_KEY_NAME}（请先在 ZCode 里切换到该团队套餐）`);
  const teamKeyId = teamKey.apiKey.trim();
  // "." 与 ".." 是 URL 路径段保留写法（规范化会吃掉上一级路径段），按没有团队密钥处理（quota-client 同款）
  if (teamKeyId === "." || teamKeyId === "..") throw teamUnavailableError(`该账号还没有团队密钥 ${TEAM_KEY_NAME}（请先在 ZCode 里切换到该团队套餐）`);
  const minted = await mintProjectToken(channel, loc, teamKeyId);
  return Object.assign(minted, { customer, team: true });   // team 标记：下游 monitor/重置卡走团队口径，并随 rememberToken 落进令牌缓存
}

function keyListUrl(channel, loc) {
  return `${channel.host}/api/biz/v1/organization/${encodeURIComponent(loc.organizationId)}/projects/${encodeURIComponent(loc.projectId)}/api_keys`;
}

async function fetchCustomerInfo(channel) {
  if (core.jwtExpiring(channel.familyToken, JWT_SAFETY_MS)) throw Object.assign(new Error("登录凭据已过期"), { code: "login_expired" });
  const payload = await httpJson("GET", `${channel.host}/api/biz/customer/getCustomerInfo`, { authorization: channel.familyToken });
  if (!isBizOk(payload) || !payload.data || typeof payload.data !== "object") {
    const err = bizError(payload, "获取账号资料失败", "login_expired");
    if (!err.code) err.code = "customer_failed";
    throw err;
  }
  return payload.data;
}

/** 列出项目下的 API key（只读），返回 { list, zcodeKey }；extraHeaders 供团队链追加团队头（个人链不传） */
async function listKeys(channel, loc, extraHeaders) {
  // 官方：api_keys 列表 zai 家族用 Bearer，bigmodel 家族用裸 token
  const payload = await httpJson("GET", keyListUrl(channel, loc), Object.assign(
    { authorization: channel.family === "zai" ? `Bearer ${channel.familyToken}` : channel.familyToken }, extraHeaders || {}));
  if (!isBizOk(payload)) throw bizError(payload, "读取 API key 列表失败", "login_expired");
  const list = Array.isArray(payload.data) ? payload.data : Array.isArray(payload) ? payload : null;
  if (!list) throw new Error("API Key 列表格式无效");
  const zcodeKey = list.find((k) => k?.name === ZCODE_KEY_NAME) || null;
  // keyId 会进 URL 路径：encodeURIComponent 不转义 "."，只放行服务端自己的标识字符，防 ../ 穿越到别的路由
  if (zcodeKey && !/^[A-Za-z0-9_-]{1,64}$/.test(String(zcodeKey.apiKey || ""))) throw new Error("已有 zcode-api-key 的标识无效");
  return { list, zcodeKey };
}

async function mintProjectToken(channel, loc, keyId) {
  const payload = await httpJson("POST", `${keyListUrl(channel, loc)}/${encodeURIComponent(keyId)}/access_tokens`,
    { authorization: `Bearer ${channel.familyToken}` }, { clientType: "zcode", clientVersion: appVersion() });
  const data = payload && payload.data;
  const token = data && (data.accessToken || data.access_token || data.token);
  if (!isBizOk(payload) || data?.enabled === false || typeof token !== "string" || !token.trim()) throw bizError(payload, "签发访问令牌失败", "login_expired");
  const expiresIn = Number(data.expiresIn) || 0;
  // 过期时刻以服务端为准（缺失按 expiresIn / 1 小时兜底），上限 7 天：同 quota-client 对自动签发令牌的约束
  const expiresAt = Math.min(
    (Number(data.expiresAt) || 0) * (Number(data.expiresAt) > 1e12 ? 1 : 1000) || (expiresIn ? Date.now() + expiresIn * 1000 : Date.now() + 60 * 60 * 1000),
    Date.now() + 7 * 24 * 60 * 60 * 1000);
  return { accessToken: token, expiresAt, keyId, organizationId: loc.organizationId, projectId: loc.projectId };
}

/**
 * 走一遍官方链路：资料 → 定位项目 → 找 zcode-api-key → 签发短时令牌。
 * 失败抛错并带 code（login_expired / no_project / key_missing / network / …）。
 */
// opts.createKey：没有 zcode-api-key 时按官方方式创建一把（POST api_keys；对账号的写操作，只在用户明确要求时开）
async function discoverProjectToken(channel, { createKey = false, sel } = {}) {
  if (!channel || !channel.known) throw Object.assign(new Error("无法识别登录通道"), { code: "unknown_channel" });
  if (!channel.familyMaterial) throw Object.assign(new Error("该账号缺少套餐家族凭据（未关联 BigModel 账号）"), { code: "no_family_token" });
  // 宿主已切到团队套餐（或调用方按快照给出团队选择）：走团队只读链（createKey 被忽略——团队密钥由宿主自建，这里永远不写）。
  // sel 缺省（undefined）＝读宿主 setting.json；显式 null ＝ 按个人链（快照账号记录为未切团队）。
  const teamSel = sel === undefined ? teamSelectionOf(channel.family) : sel;
  if (teamSel) return discoverTeamProjectToken(channel, teamSel);
  const customer = await fetchCustomerInfo(channel);
  const loc = pickOrgProject(customer);
  let { zcodeKey } = await listKeys(channel, loc);
  if (!zcodeKey && createKey) {
    const payload = await httpJson("POST", keyListUrl(channel, loc),
      { authorization: channel.family === "zai" ? `Bearer ${channel.familyToken}` : channel.familyToken },
      { name: ZCODE_KEY_NAME, usageScene: 1 });
    if (!isBizOk(payload) || !payload.data || !payload.data.apiKey) throw bizError(payload, "创建 zcode-api-key 失败", "login_expired");
    zcodeKey = payload.data;
  }
  if (!zcodeKey) {
    const err = new Error(`该账号没有名为 ${ZCODE_KEY_NAME} 的 Coding Plan key（此账号从未在本机用过 ZCode？）`);
    err.code = "key_missing";
    throw err;
  }
  const minted = await mintProjectToken(channel, loc, zcodeKey.apiKey);
  return Object.assign(minted, { customer });
}

/**
 * 解析某个账号查额度用的凭据。优先级：
 *   1. 手填长效 apiKey（meta.apiKey）
 *   2. 缓存里未过期的自动令牌
 *   3. 官方链路签发新令牌（需要该账号登录 token 仍有效）
 *   4. config.json 的 provider apiKey —— 仅 bigmodel 家族、keyId 与该账号已知 keyId 一致才认
 */
async function resolveQueryCredential({ channel, manualKey = null, config = null, force = false, retry = false, sel }) {
  checkActive();
  const key = core.planKeyOf(channel);
  if (!key) return { ok: false, error: "无法确认套餐账号，请重新登录或检查账号关联" };
  // manualKey 只由已按账号校验的本地元数据提供。
  if (manualKey) return { ok: true, authorization: manualKey, via: "manual", expiresAt: null };

  // sel 缺省（undefined）＝读宿主 setting.json；显式 null ＝ 调用方判定该账号未切团队（快照账号按快照记录）。
  const teamSel = sel === undefined ? teamSelectionOf(channel.family) : sel;
  const state = core.readTokenCache()[key];
  const hit = !force ? core.cachedToken(key) : null;
  // 缓存令牌必须与当前口径匹配，否则重签（rememberToken 落 team 标记 + org/project）：
  // 团队模式要求是同一 org/project 下签发的团队 PAT；个人模式要求不是团队 PAT——切回个人后若继续复用团队 PAT，
  // 会拿它打个人 monitor 端点，而业务错误不算鉴权失败、不会触发重签，会一直错到令牌过期。
  const cachedUsable = !!hit && (teamSel
    ? (!!state && state.team === true && state.organizationId === teamSel.org && state.projectId === teamSel.project)
    : (!state || state.team !== true));
  if (cachedUsable) return { ok: true, authorization: hit.token, via: "project-token", expiresAt: hit.expiresAt, cachedToken: true, team: teamSel || undefined };

  let error, code;
  /* 退避只对同一份登录凭据生效：重新登录换了令牌（指纹不同）即解冻，不被旧的 login_expired 冻 30 分钟 */
  if (!retry && state && PERMANENT_ERRORS.has(state.lastError) && state.fp === core.credFingerprint(channel) &&
      Date.now() - (state.lastTriedAt || 0) < PERMANENT_BACKOFF_MS) {
    code = state.lastError;
  } else {
    try {
      const minted = await discoverProjectToken(channel, { sel: teamSel });
      core.rememberToken(key, channel, minted);
      return { ok: true, authorization: minted.accessToken, via: "project-token", expiresAt: minted.expiresAt, customer: minted.customer, team: teamSel || undefined };
    } catch (e) {
      checkActive();
      error = e;
      code = e.code || (e.status === 401 || e.status === 403 ? "login_expired" : "discover_failed");
      if (PERMANENT_ERRORS.has(code)) core.rememberFailure(key, channel, code);
    }
  }

  const cfgKey = channel.family === "bigmodel" ? core.pickConfigKey(config, key) : null;
  if (cfgKey) return { ok: true, authorization: cfgKey, via: "config-key", expiresAt: null };
  return { ok: false, reason: code, error: describeReason(code, channel, error) };
}

/** 必须先从目标账号取得 Key ID 的归属证据，再用同一把 Key 直接查询。 */
async function verifyManualKey(channel, manualKey) {
  const accountKey = core.planKeyOf(channel);
  if (!accountKey || !core.isApiKey(manualKey)) throw new Error("无法确认账号身份，或 apiKey 格式不正确");
  const id = manualKey.slice(0, 32);
  let ownershipSkipped = false;
  if (!core.ownsConfigKey(accountKey, manualKey)) {
    /* Bugfix（号2 实测 2026-12-10）：手动 apiKey 的存在意义就是登录凭据失效后的兜底，
     * 而归属校验恰恰依赖那份已失效的家族（登录）token——用户粘贴有效 key 保存时死锁在
     * 「获取账号资料失败」。登录侧不可用（家族 token 缺失 / 本地已判过期 / 服务端拒绝）
     * 时跳过归属校验，直接用粘贴的 key 查额度验证：查得动即保存，成功提示如实标注
     * 「归属未校验」。key 有效性与额度可用性仍被 fetchMonitorQuota 完整验证；
     * 登录侧可用时归属校验保持严格（外部 key 一律拒绝）。 */
    if (channel.familyMaterial) {
      try {
        const customer = await fetchCustomerInfo(channel);
        const { list } = await listKeys(channel, pickOrgProject(customer));
        if (!list.some((k) => k && k.apiKey === id)) throw new Error("无法确认此 apiKey 属于该账号的 Coding Plan 项目");
      } catch (e) {
        /* 登录侧以 HTTP 状态线 401 / 403 拒绝（网关、反代形态，不是 200 + 业务信封）时，httpJson 抛的错
         * 只带 .status——与 resolveQueryCredential 同口径算登录已失效。其余失败（网络、5xx、解析）照旧上抛：
         * 瞬时不可用不是「登录失效」，不得借此跳过归属校验。 */
        if (e.code !== "login_expired" && e.code !== "customer_failed" && !(e.status === 401 || e.status === 403)) throw e;
        ownershipSkipped = true;
      }
    } else {
      ownershipSkipped = true;
    }
  }
  const overview = await fetchMonitorQuota(channel.host, manualKey);
  if (overview.isEmpty) throw new Error("该 apiKey 没有可用的套餐额度");
  const result = decorate(overview, channel, { via: "manual" });
  result.ownershipSkipped = ownershipSkipped;
  return result;
}

/** 把失败原因翻译成可操作的话 */
function describeReason(code, channel, e) {
  const what = channel && channel.known ? channel.label : "该账号";
  const hint = "切到该账号后会自动恢复；或在账号设置里补充长效 apiKey";
  if (code === "login_expired") return `${what}登录凭据已过期，无法自动获取查询凭据。${hint}`;
  if (code === "key_missing") return `${what}没有 zcode-api-key（从未在本机用过 ZCode）。${hint}`;
  if (code === "no_project") return `${what}没有可用的 Coding Plan 项目（未开通套餐）`;
  // 团队环境未就绪：不是「从未用过 ZCode」，是宿主还没在该团队套餐下自建团队密钥——提示去切换，且下一轮会自动重试
  if (code === "team_unavailable") return `${what}的团队套餐尚未就绪：请先在 ZCode 里切换到该团队套餐（宿主会自动创建团队密钥），稍后自动重试`;
  if (code === "no_family_token") return `${what}缺少套餐家族凭据（未关联 BigModel 账号）`;
  if (code === "network") return "网络请求失败：" + ((e && e.message) || "");
  return ((e && e.message) || "自动获取查询凭据失败") + `。${hint}`;
}

/* ---------------- ZCode 后端：重置卡 / MCP 今日额度 / Start Plan / 订阅 ---------------- */

const secToMs = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? (n > 1e12 ? n : n * 1000) : null; };
const toNum = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const clampPct = (v) => Math.max(0, Math.min(100, v));

/* 机会数组的校验与秒 / 毫秒自适应复用 quota-client.normalizeResetStatus（单一实现）；这里只留未过期的卡 */
function resetCardsOf(payload, now) {
  const n = quotaClient().normalizeResetStatus(payload, now);
  const live = (list) => list.map((card) => card.expireAt).filter((ms) => ms > now);
  const d = payload.data || {};
  const usedAt = (x) => secToMs(x && typeof x === "object" ? x.used_at : null);
  return {
    fiveHour: live(n.fiveHour),
    week: live(n.week),
    lastFiveHour: usedAt(d.latest_five_hour_reset_history),
    lastWeek: usedAt(d.latest_week_reset_history),
    hasUnreadHistory: !!d.has_unread_history,
    serverTime: secToMs(d.server_time),
  };
}
/* 服务端 UTC+8 时间戳字符串（"2026-11-13 09:00:00"，列表端点的 lastXxxResetTime 形态）→ ms；解析不了返回 null */
function utc8StampMs(stamp) {
  const s = typeof stamp === "string" ? stamp.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) return null;
  const ms = Date.parse(s.replace(" ", "T") + "+08:00");
  return Number.isFinite(ms) ? ms : null;
}

/** 团队重置卡：GET bigmodel.cn/api/biz/customer-package-reset/list?targetType=TEAM（网页控制台 TEAM 列表，
 *  PAT 裸头 + 团队头；端点/头/归一化与 quota-client 团队分支同款，tests/quota-team-plan.test.cjs 覆盖该契约）。
 *  归一化复用 quota-client.normalizeResetList；形状与个人 resetCardsOf 对齐（fiveHour/week 为未过期卡的 ms 数组）。
 *  个人 status 端点的 hasUnreadHistory/serverTime 列表端点没有，省略。 */
async function fetchTeamResetList(sel, auth) {
  // 没有团队 PAT（凭据尚未签发）时无法按团队口径鉴权：跳过。调用方只在凭据是团队 PAT（cred.team）时才走到这里，
  // 手填 key / config-key 兜底按个人口径处理，绝不拿个人 key 去试团队端点。
  if (!auth) return null;
  const payload = await httpJson("GET", TEAM_LIST_ORIGIN + "/api/biz/customer-package-reset/list?targetType=TEAM",
    Object.assign({ authorization: auth }, teamHeaders(sel)));
  const parsed = quotaClient().normalizeResetList(payload, Date.now());
  // 形状不符按无卡处理：可选数据静默降级，绝不拖垮额度主链（同 quota-client 团队分支口径）
  if (!parsed || !parsed.list) return null;
  const live = (cards) => (cards || []).filter((c) => c && c.available !== false && typeof c.expireAt === "number" && c.expireAt > Date.now()).map((c) => c.expireAt);
  return { fiveHour: live(parsed.list.fiveHour), week: live(parsed.list.week), lastFiveHour: utc8StampMs(parsed.lastFiveHour), lastWeek: utc8StampMs(parsed.lastWeek) };
}

/** 重置卡：个人 = GET /api/v1/coding-plan/reset/status（只保留未过期的卡，按过期时间升序）；
 *  团队账号 = 上面的 TEAM 列表（auth 必须是团队 PAT）。
 *  sel 缺省（undefined）＝读宿主 setting.json；显式 null ＝ 按个人口径（调用方判定凭据不是团队 PAT：
 *  手填 apiKey / config-key 兜底、或快照账号记录为未切团队），绝不拿个人凭据去打团队端点。 */
async function fetchResetStatus(channel, auth, sel) {
  const teamSel = sel === undefined ? teamSelectionOf(channel.family) : sel;
  // 团队账号：个人 reset/status 不适用（quota-client 团队模式同样不发该端点），走 TEAM 列表
  if (teamSel) return fetchTeamResetList(teamSel, auth);
  const headers = zcodeBackendHeaders(channel);
  if (!headers) return null;
  const payload = await httpJson("GET", ZCODE_API_ORIGIN + "/api/v1/coding-plan/reset/status", Object.assign({}, headers, { "bigmodel-target-type": "PERSONAL" }));
  return resetCardsOf(payload, Date.now());
}

/** ZCode MCP 每日合计额度：GET /api/v1/mcp/usage；sel 语义同 fetchResetStatus */
async function fetchMcpDaily(channel, sel) {
  // 团队账号：MCP 今日额度的团队口径无契约依据（quota-client 团队适配器同样不查该端点），暂不请求个人口径
  if ((sel === undefined ? teamSelectionOf(channel.family) : sel)) return null;
  const headers = zcodeBackendHeaders(channel);
  if (!headers) return null;
  const payload = await httpJson("GET", ZCODE_API_ORIGIN + "/api/v1/mcp/usage", Object.assign({}, headers, { "bigmodel-target-type": "PERSONAL" }));
  if (!payload || payload.code !== 0 || !payload.data || !payload.data.total_usage) {
    throw new Error(`mcp/usage code ${payload && payload.code}`);
  }
  const tu = payload.data.total_usage;
  return {
    level: payload.data.level || null,
    used: Math.max(0, Number(tu.used) || 0),
    limit: Math.max(0, Number(tu.limit) || 0),
    remaining: Math.max(0, Number(tu.remaining) || 0),
    nextResetAt: secToMs(payload.data.next_refresh_at),
  };
}

/** Start Plan 归一化（与 quota-client.normalizeZcodeStartBalance 同款）：过期判定按 server_time 时钟——本机时钟偏移
 *  会让未到期的套餐被判成过期；status=active 但 ends_at 已过的套餐就地改判过期。只聚合 meter=model_usage 且总额为正的桶
 *  （当前接口只发放模型用量）；归属已知套餐时套餐须生效中，到期死桶不计入。 */
function normalizeStartPlan(payload) {
  const d = (payload && payload.data) || {};
  const now = secToMs(d.server_time) || Date.now();
  const versionOf = (p) => {
    const m = String((p && (p.id || p.name)) || "").match(/zcode-v(\d+)-|v(\d+)\s*$/i);
    return m ? ("V" + (m[1] || m[2])) : null;
  };
  const plans = (Array.isArray(d.plans) ? d.plans : []).map((p) => {
    const endsAt = secToMs(p.ends_at);
    const status = String(p.status || "").toLowerCase();
    const normalized = {
      id: p.plan_id || null,
      name: p.name || null,
      status: status === "active" && endsAt && endsAt <= now ? "expired" : status || null,
      startsAt: secToMs(p.starts_at),
      endsAt,
      userPlanId: p.user_plan_id || null,
    };
    normalized.version = versionOf(normalized);
    return normalized;
  });
  const planOf = (b) => plans.find((x) => (b.user_plan_id && x.userPlanId) ? x.userPlanId === b.user_plan_id : x.id === b.plan_id);
  const isStart = (p) => /start/.test(String(p.id || "").toLowerCase()) || /start/.test(String(p.name || "").toLowerCase());
  const plan = plans.find((p) => p.status === "active" && isStart(p)) || plans.find((p) => p.status === "active") || null;
  const buckets = (Array.isArray(d.balances) ? d.balances : [])
    .filter((b) => b && typeof b === "object" && String(b.meter || "") === "model_usage" && toNum(b.total_units) > 0)
    .filter((b) => {
      const bucketEnds = secToMs(b.expires_at);
      if (bucketEnds && bucketEnds <= now) return false;   // 已到期死桶
      if (b.plan_id == null && !b.user_plan_id) return true;
      const ownerPlan = planOf(b);
      return !!ownerPlan && ownerPlan.status === "active";   // 归属已知套餐时须生效中；对不上任何套餐的桶不聚合
    })
    .map((b) => {
      const models = (Array.isArray(b.capabilities) ? b.capabilities : []).map((c) => String(c).trim().replace(/^model:/i, "")).filter(Boolean);
      const total = toNum(b.total_units), used = toNum(b.used_units), remaining = toNum(b.remaining_units);
      const owner = planOf(b) || null;
      return {
        entitlementId: b.entitlement_id || null,
        showName: b.show_name || null,
        models: models.length ? models : (b.show_name ? [b.show_name] : []),
        unitType: b.unit_type || null,
        period: b.period || null,
        total, used, remaining,
        available: toNum(b.available_units),
        periodStart: secToMs(b.period_start),
        periodEnd: secToMs(b.period_end),
        expiresAt: secToMs(b.expires_at),
        planVersion: owner ? owner.version : null,
        usedPct: total != null && total > 0 && used != null ? clampPct(used / total * 100) : null,
      };
    });
  const sum = (k) => buckets.reduce((s, b) => s + (b[k] || 0), 0);
  return {
    status: plan ? plan.status : (plans.some((p) => p.status === "expired") ? "expired" : "none"),
    plan,
    plans,
    planVersion: plan ? plan.version : (buckets.find((b) => b.planVersion) || {}).planVersion || null,
    buckets,
    totalUnits: sum("total"),
    usedUnits: sum("used"),
    remainingUnits: sum("remaining"),
    serverTime: secToMs(d.server_time),
  };
}

/** 体验套餐余额（Start Plan = 每日免费额度）：GET /api/v1/zcode-plan/billing/balance */
async function fetchStartPlan(channel) {
  if (!channel || !channel.zcodeJwt) return null;
  const headers = zcodeSourceHeaders(channel);
  if (!headers) return null;
  const url = `${ZCODE_API_ORIGIN}/api/v1/zcode-plan/billing/balance?app_version=${encodeURIComponent(appVersion())}`;
  const payload = await httpJson("GET", url, headers);
  if (!payload || payload.code !== 0 || !payload.data) throw new Error(`balance code ${payload && payload.code}`);
  return normalizeStartPlan(payload);
}

/**
 * 主套餐订阅（GLM Coding Plan，含体验卡）：GET {家族host}/api/biz/subscription/list。
 * version 字段是官方套餐代际（GLM Coding Max → "V2"；体验卡 → null，由 Start Plan plan_id 兜底）。
 * 鉴权优先用签发的查询凭据（登录 token 在账号后台久置后会 401）。
 */
function subscriptionEntries(payload) {
  const data = payload && typeof payload === "object" && Array.isArray(payload.data) ? payload.data : null;
  return Array.isArray(data) ? data.filter((e) => e && typeof e === "object") : [];
}
/* 当前生效订阅的采信规则复用 quota-client.normalizeSubscriptionPlan（与宿主 pickCurrentSubscriptionExpireTime 同源且更严）：
 * 只认唯一的 VALID && inCurrentPeriod === true；nextRenewTime 非自动续费 = 当前权益结束日、自动续费 = 下次扣费日
 * （不声称最终到期）；valid 区间超前一个计费周期时只有包含当前时刻的才采信。绝不按 billingCycle 回退推算区间。 */
function currentSubscription(payload, now) {
  const plan = quotaClient().normalizeSubscriptionPlan(payload, now);
  if (!plan) return null;
  const current = subscriptionEntries(payload).filter((e) => e.status === "VALID" && e.inCurrentPeriod === true);
  return { plan, entry: current.length === 1 ? current[0] : null };
}
/* 服务端日历日（UTC+8）右开：续费日当天上午仍属当前权益，整天过后才清零 */
function subscriptionDaysLeft(day, now) {
  if (typeof day !== "string" || day.length < 10) return null;
  const y = Number(day.slice(0, 4)), mo = Number(day.slice(5, 7)), d = Number(day.slice(8, 10)) + 1;
  const endMs = Date.UTC(y, mo - 1, d) - 8 * 3600 * 1000;
  return Number.isFinite(endMs) ? Math.max(0, Math.ceil((endMs - now) / 86400000)) : null;
}
function subscriptionTags(s) {
  const name = (s && s.productName) || (s && s.productId) || "套餐";
  return {
    productName: name,
    productBigTitle: (s && s.productBigTitle) || null,
    version: typeof (s && s.version) === "string" && /^v\d+/i.test(s.version) ? s.version.toUpperCase() : null,
    isTrial: /体验|trial/i.test(String(name)) || (s && s.paymentChannel) === "TRIAL_CARD",
    autoRenew: !!(s && (s.autoRenew === 1 || s.autoRenew === true)),
    billingCycle: (s && s.billingCycle) || null,
  };
}
async function fetchSubscription(channel, auth, sel) {
  if (!channel || !channel.known) return null;
  // 团队账号：subscription/list 的团队口径（团队 PAT 是否被该端点接受）无契约依据，暂不请求——不拿团队 PAT 乱试。
  // sel 语义同 fetchResetStatus（缺省读宿主 setting.json，显式 null 按个人口径）。
  if ((sel === undefined ? teamSelectionOf(channel.family) : sel)) return null;
  const host = core.FAMILY_HOST[channel.family];
  const token = auth || channel.familyToken;
  if (!host || !token) return null;
  if (!auth && core.jwtExpiring(channel.familyToken, JWT_SAFETY_MS)) return null;
  const payload = await httpJson("GET", `${host}/api/biz/subscription/list`, { authorization: String(token) });
  const now = Date.now();
  const current = currentSubscription(payload, now);
  const boundary = current ? (current.plan.validEnd || current.plan.periodEnd || current.plan.renewAt) : null;
  const active = current ? Object.assign(subscriptionTags(current.entry || {}), {
    validStart: current.plan.validStart || null,
    validEnd: current.plan.validEnd || current.plan.periodEnd || null,   // 非自动续费 = 当前权益结束日；自动续费只给当前周期末端
    renewAt: current.plan.renewAt || null,
    daysLeft: subscriptionDaysLeft(boundary, now),
  }) : null;
  return { active: active ? [active] : [], all: subscriptionEntries(payload).map(subscriptionTags) };
}

/* ---------------- 额度查询三口径 ---------------- */

const { setTimeout: sleepTimer } = require("timers/promises");
const sleep = (ms) => sleepTimer(ms, undefined, { signal: requestScope.getStore() });
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

/** 429 退避重试（最多再试 2 次：1.5s / 3s）；网络错误不重试 */
async function getWithBackoff(urlPath, headers) {
  let attempt = 0;
  for (;;) {
    try {
      return await httpJson("GET", ZCODE_API_ORIGIN + urlPath, headers);
    } catch (e) {
      if (e.status === 429 && attempt < 2) {
        await sleep(1500 * (attempt + 1));
        attempt++;
        continue;
      }
      throw e;
    }
  }
}

function isAuthFailure(e) {
  return !!e && (e.status === 401 || e.status === 403 || /401|403|过期|expired|unauthori[sz]ed|登录状态/i.test(String(e.message || "")));
}

function isMonitorSuccess(payload) {
  // 以 isBizOk 为准：code 为 0/200 但 success:false 是业务失败，不能当成功
  return isBizOk(payload) && !!payload.data && typeof payload.data === "object" && !Array.isArray(payload.data);
}

function normalizeMonitorQuota(payload) {
  const data = payload.data || {};
  const rawLimits = Array.isArray(data.limits) ? data.limits : [];
  const limits = rawLimits
    .filter((l) => typeof l.type === "string" && l.type)
    .map((l) => ({
      type: l.type,
      // unit/number 标识额度窗口（TOKENS_LIMIT unit=3 number=5 → 5H；unit=6 → 周），胶囊标签依赖
      unit: typeof l.unit === "number" ? l.unit : null,
      number: typeof l.number === "number" ? l.number : null,
      usage: typeof l.usage === "number" ? l.usage : null,
      currentValue: typeof l.currentValue === "number" ? l.currentValue : null,
      remaining: typeof l.remaining === "number" ? l.remaining : null,
      percentage: typeof l.percentage === "number" ? l.percentage : null,
      nextResetTime: typeof l.nextResetTime === "number" && l.nextResetTime > 0 ? l.nextResetTime : null,
      usageDetails: Array.isArray(l.usageDetails)
        ? l.usageDetails.filter((d) => d && typeof d.modelCode === "string").map((d) => ({ modelCode: d.modelCode, usage: typeof d.usage === "number" ? d.usage : 0 }))
        : [],
    }));
  /* 主进度取窗口额度（5H / 周 / 积分）里已用最高的那条，没有窗口额度才退到工具额度——
   * 否则 5H / 周额度用尽时，胶囊状态点仍跟着占用很低的工具额度显绿 */
  const withPct = limits.filter((l) => (l.type === "TOKENS_LIMIT" || l.type === "CREDIT_LIMIT") && l.percentage != null);
  const primary =
    (withPct.length ? withPct.reduce((top, l) => (l.percentage > top.percentage ? l : top)) : null) ||
    limits.find((l) => l.type === "TIME_LIMIT") ||
    limits.find((l) => typeof l.remaining === "number") ||
    limits[0] || null;
  const level = typeof data.level === "string" && data.level.trim() ? data.level.trim() : null;
  return {
    source: "monitor",
    level,
    planLabel: level ? "GLM Coding " + level.charAt(0).toUpperCase() + level.slice(1).toLowerCase() : null,
    primary,
    limits,
    isEmpty: limits.length === 0 && !level,
  };
}

/** 主口径：个人 = GET /api/monitor/usage/quota/limit；团队（team={org,project}）= 同端点 ?type=2 + 团队头
 *  （quota-client 团队适配器同款）。authorization 两者都是签发的 Coding Plan 凭据（团队=项目 PAT，裸头不套 Bearer）。
 *  第三参数可选：不传即个人口径，既有调用/导出签名向后兼容。 */
async function fetchMonitorQuota(host, authorization, team) {
  // 团队口径：?type=2 + Bigmodel-Organization/Bigmodel-Project + set-language；个人形状不带任何团队痕迹
  const url = host + "/api/monitor/usage/quota/limit" + (team ? "?type=2" : "");
  const headers = team ? Object.assign({ authorization }, teamHeaders(team)) : { authorization };
  let payload;
  try {
    payload = await httpJson("GET", url, headers);
  } catch (e) {
    if (e.status === undefined && isAuthFailure(e)) e.status = 401;
    throw e;
  }
  if (!isMonitorSuccess(payload)) {
    const err = new Error("额度接口返回业务错误");
    err.status = [401, 403].includes(Number(payload?.code)) ? Number(payload.code) : undefined;
    throw err;
  }
  return normalizeMonitorQuota(payload);
}

async function tryMcpUsage(channel, sel) {
  // 团队账号：个人 MCP 口径不适用（团队口径无依据），跳过兜底——quotaForSource 会继续走 Start Plan / 空壳返回。
  // sel 语义同 fetchResetStatus（缺省读宿主 setting.json，显式 null 按个人口径）。
  if ((sel === undefined ? teamSelectionOf(channel.family) : sel)) return null;
  const headers = zcodeBackendHeaders(channel);
  if (!headers) throw new Error("缺少 ZCode 后端凭据（zcodejwttoken / 家族 token）");
  const payload = await getWithBackoff("/api/v1/mcp/usage", Object.assign({}, headers, { "bigmodel-target-type": "PERSONAL" }));
  if (payload.code !== 0 || !payload.data || !payload.data.total_usage) {
    throw new Error(`mcp/usage code ${payload.code}`);
  }
  const tu = payload.data.total_usage;
  const limit = Math.max(0, Number(tu.limit) || 0);
  const remaining = Math.min(Math.max(0, Number(tu.remaining) || 0), limit);
  const used = Math.max(0, Number(tu.used) || 0);
  const pct = limit > 0 ? clamp(100 - (remaining / limit) * 100, 0, 100) : null;
  const level = payload.data.level || null;
  const nextReset = secToMs(payload.data.next_refresh_at);
  return {
    source: "mcp-usage",
    limit, nextResetAt: nextReset,   // 供 mcpDailyFrom 复用（兜底路径不再重复请求 mcp/usage）
    level,
    planLabel: level ? "GLM Coding " + level.charAt(0).toUpperCase() + level.slice(1).toLowerCase() : null,
    limits: limit > 0 ? [{
      type: "MCP_USAGE_LIMIT", unit: null, number: null,
      usage: used, currentValue: used, remaining,
      percentage: pct != null ? Math.round(pct * 10) / 10 : null,
      nextResetTime: nextReset, usageDetails: [],
    }] : [],
    primary: null,
    isEmpty: limit <= 0,
  };
}

function decorate(overview, channel, cred, extra) {
  overview.refreshedAt = Date.now();
  overview.channel = { provider: channel.provider, label: channel.label, family: channel.family, host: channel.host };
  overview.via = cred.via || null;
  overview.credentialExpiresAt = cred.expiresAt || null;
  if (extra) Object.assign(overview, extra);
  return overview;
}

/** 顺带拉 ZCode 后端四项（重置卡/MCP 今日/Start Plan/订阅），各自 best-effort 不拖垮额度。
 *  sel = 该来源的团队选择（缺省读宿主 setting.json；显式 null = 按个人口径）。 */
async function enrichOverview(overview, channel, cred, knownStart, knownMcp, sel) {
  const [resetCards, mcpDaily, startPlan, subscription] = await Promise.all([
    // 重置卡：只有凭据确实是团队 PAT（cred.team）才走 TEAM 列表；手填 apiKey / config-key 兜底按个人口径，
    // 绝不拿个人凭据去打团队端点（auth 传 monitor 同款查询凭据，个人分支不用该参数）
    fetchResetStatus(channel, cred && cred.authorization, cred ? (cred.team || null) : null).catch(() => null),
    knownMcp === undefined ? fetchMcpDaily(channel, sel).catch(() => null) : knownMcp,
    knownStart === undefined ? fetchStartPlan(channel).catch(() => null) : knownStart,
    fetchSubscription(channel, cred && cred.authorization, sel).catch(() => null),
  ]);
  overview.resetCards = resetCards;
  overview.mcpDaily = mcpDaily;
  overview.startPlan = startPlan ? summarizeStartPlan(startPlan) : null;
  const sub = subscription && subscription.active && subscription.active[0];
  overview.subscription = sub ? { productName: sub.productName, version: sub.version, isTrial: sub.isTrial, autoRenew: sub.autoRenew, validEnd: sub.validEnd, daysLeft: sub.daysLeft } : null;
  return overview;
}

/** 体验套餐摘要（缓存/列表用）。planVersion = 套餐代际（V1/V2/V3） */
function summarizeStartPlan(sp) {
  return {
    status: sp.status,
    planName: sp.plan ? sp.plan.name : null,
    planVersion: sp.planVersion || null,
    endsAt: sp.plan ? sp.plan.endsAt : null,
    totalUnits: sp.totalUnits,
    usedUnits: sp.usedUnits,
    remainingUnits: sp.remainingUnits,
    models: [...new Set(sp.buckets.flatMap((b) => b.models))],
    buckets: sp.buckets.map((b) => ({ models: b.models, showName: b.showName, total: b.total, used: b.used, remaining: b.remaining, expiresAt: b.expiresAt, usedPct: b.usedPct })),
  };
}

/** tryMcpUsage 的额度壳 → fetchMcpDaily 的明细形状（兜底路径不重复请求 mcp/usage） */
function mcpDailyFrom(overview) {
  const l = overview && Array.isArray(overview.limits) ? overview.limits[0] : null;
  return l ? { level: overview.level || null, used: l.usage, limit: overview.limit, remaining: l.remaining, nextResetAt: overview.nextResetAt } : null;
}
/** 主口径查询：缓存的自动令牌被拒 → 作废并强制重签一次再查；手填 Key 失败直接抛。
 *  返回 { overview, cred, error }：overview 为 null 时看 error（被拒且重签后仍失败等）或 cred.ok。 */
async function monitorWithRenewal(options) {
  const { channel } = options;
  let cred = await resolveQueryCredential(options);
  let error = null;
  for (let attempt = 0; attempt < 2 && cred.ok; attempt++) {
    try {
      return { overview: decorate(await fetchMonitorQuota(channel.host, cred.authorization, cred.team), channel, cred), cred, error: null };
    } catch (e) {
      checkActive();
      error = e;
      if (cred.via === "manual") throw new Error("补充的 apiKey 查询失败：" + e.message);
      if (cred.via !== "project-token" || !isAuthFailure(e)) break;
      core.forgetToken(core.planKeyOf(channel), cred.authorization);
      if (attempt === 0 && cred.cachedToken) { cred = await resolveQueryCredential({ ...options, force: true, retry: true }); continue; }
      break;
    }
  }
  return { overview: null, cred, error };
}

/** 按登录通道查额度（不做跨账号兜底——那会查到别人的额度）。
 *  source 带 teamSelection（快照账号）时按快照记录定团队口径；缺省（当前登录账号）读宿主 setting.json。 */
async function quotaForSource(source, opts = {}) {
  const credentials = source.credentials || {};
  const channel = core.readChannel(credentials);
  if (!core.accountKeyOf(channel)) throw new Error("无法确认账号身份，请重新登录");

  const sel = teamSelectionFor(source, channel.family);
  const options = { channel, manualKey: source.apiKey || null, config: source.config || null, retry: !!opts.retry, sel };
  const main = await monitorWithRenewal(options);
  if (main.overview && !main.overview.isEmpty) return enrichOverview(main.overview, channel, main.cred, undefined, undefined, sel);
  const emptyOverview = main.overview;   // 监控口径成功但 limits 为空且无 level（只开了 Start Plan 的账号）：先看兜底

  // Start Plan 归 ZCode 登录账号，只向 ZCode 网关发送其会话 JWT。
  const [mcp, start] = await Promise.all([
    tryMcpUsage(channel, sel).catch(() => null),
    fetchStartPlan(channel).catch(() => null),
  ]);
  checkActive();
  if (mcp) return enrichOverview(decorate(mcp, channel, {}, { fallback: true }), channel, {}, start, mcpDailyFrom(mcp), sel);
  if (start?.plan || start?.buckets.length) {
    const summary = summarizeStartPlan(start);
    return decorate({ source: "balance", level: "start", planLabel: summary.planName || "Start Plan",
      limits: [], primary: null, isEmpty: false, startPlan: summary }, channel, {}, { fallback: true });
  }
  // 兜底也没有：监控口径的空壳原样返回（订阅等附带数据照常），调用方按 isEmpty 处理；
  // mcp/usage 上面刚试过，不再重复请求（规格 §6）
  if (emptyOverview) return enrichOverview(emptyOverview, channel, main.cred, start, mcp ? mcpDailyFrom(mcp) : null, sel);

  if (main.cred.ok) throw new Error("额度查询失败：" + (main.error && main.error.message ? main.error.message : "未知错误"));
  throw new Error(main.cred.error || "无法获取查询凭据");
}

/** 当前登录账号额度 */
async function getQuotaOverview(opts) {
  return quotaForSource({
    credentials: core.readJsonFile(core.CREDENTIALS_FILE) || {},
    config: core.readJsonFile(core.CONFIG_FILE),
  }, opts);
}

/* ---------------- 批量查询 + 缓存 ---------------- */

const QUOTA_CACHE_TTL_MS = 10 * 60 * 1000; // 10 分钟

function readQuotaCache() {
  return core.readJsonFile(core.QUOTA_CACHE_FILE) || {};
}

function writeQuotaCache(cache) {
  core.ensureDataDir();
  core.atomicWrite(core.QUOTA_CACHE_FILE, JSON.stringify(cache, null, 2));
}

function getCachedQuota(key, { force = false, sourceTag } = {}) {
  if (!key) return null;
  const entry = readQuotaCache()[key];
  if (!entry || (sourceTag !== undefined && entry.sourceTag !== sourceTag)) return null;
  const fresh = Date.now() - (entry.fetchedAt || 0) < QUOTA_CACHE_TTL_MS;
  if (!fresh && !force) return null;
  const { sourceTag: _internal, ...summary } = entry;
  return Object.assign(summary, { fresh });
}

function fingerprint(fields) { return crypto.createHash("sha256").update(JSON.stringify(fields)).digest("hex"); }

function savedQuotaSource(id, snapshot, apiKey) {
  const credentials = core.parseJsonText(snapshot?.credentials);
  const accountKey = core.accountKeyOf(core.readChannel(credentials));
  if (!accountKey) return null;
  // teamSelection 随快照走：查询时按快照记录的团队选择算，绝不借用宿主当前登录账号的团队选择（旧快照缺字段按个人）。
  const teamSelection = snapshot && Object.hasOwn(snapshot, "teamSelection") ? (snapshot.teamSelection ?? null) : null;
  return {
    key: "saved:" + accountKey + ":" + id,
    sourceTag: fingerprint([snapshot.credentials, snapshot.config || null, apiKey || null, teamSelection]),
    credentials,
    config: core.parseJsonText(snapshot.config),
    apiKey: apiKey || null,
    teamSelection,
  };
}

function getSavedQuota(id, snapshot, apiKey) {
  const source = savedQuotaSource(id, snapshot, apiKey);
  return source ? getCachedQuota(source.key, { force: true, sourceTag: source.sourceTag }) : null;
}

/** 缓存可序列化的摘要（overview 或 Error） */
function summarizeOverview(o) {
  return {
    fetchedAt: Date.now(),
    source: o.source,
    level: o.level,
    planLabel: o.planLabel,
    primary: o.primary,
    limits: o.limits,
    isEmpty: o.isEmpty,
    channel: o.channel || null,
    via: o.via || null,
    credentialExpiresAt: o.credentialExpiresAt || null,
    fallback: !!o.fallback,
    resetCards: o.resetCards || null,
    mcpDaily: o.mcpDaily || null,
    startPlan: o.startPlan || null,
    subscription: o.subscription || null,
  };
}

function setCachedQuota(key, overviewOrError, sourceTag) {
  checkActive();
  if (!key) return;
  const cache = readQuotaCache();
  const previous = cache[key];
  if (overviewOrError instanceof Error) {
    /* 失败不清上次成功：同一凭据来源的成功摘要保留并标 stale / error（AGENTS.md §5「失败保留最近成功值并标 stale」）；
     * fetchedAt 不动，非强制读取过了 TTL 仍会重查。来源变了（换了 Key / 更新了快照）才清。 */
    const kept = previous && (!previous.error || previous.stale) && Array.isArray(previous.limits) && previous.sourceTag === sourceTag ? previous : null;
    cache[key] = kept
      ? Object.assign({}, previous, { error: String(overviewOrError.message || "额度查询失败"), stale: true, errorAt: Date.now() })
      : { fetchedAt: Date.now(), error: overviewOrError.message, sourceTag };
  } else {
    cache[key] = Object.assign(summarizeOverview(overviewOrError), { sourceTag });
  }
  writeQuotaCache(cache);
}

function currentQuotaView(accountKey, planKey, savedAccounts) {
  if (!accountKey) return null;
  const apiKey = planKey ? savedAccounts.find((item) => item.planKey === planKey && item.apiKey)?.apiKey || null : null;
  return { key: "current:" + accountKey + ":" + (planKey || "unlinked"), sourceTag: fingerprint([apiKey]), apiKey };
}

async function getCurrentQuotaCached({ force = false, retry = false, savedAccounts = [] } = {}) {
  const credentials = core.readJsonFile(core.CREDENTIALS_FILE);
  const channel = core.readChannel(credentials);
  const view = currentQuotaView(core.accountKeyOf(channel), core.planKeyOf(channel), savedAccounts);
  if (!view) return { ok: false, error: "无法确认当前账号身份" };
  const { key, sourceTag, apiKey } = view;
  const cached = !force && getCachedQuota(key, { sourceTag });
  if (cached) return { ok: !cached.error, overview: cached.error ? null : cached, error: cached.error, cached: true };
  try {
    const overview = await quotaForSource({ credentials, config: core.readJsonFile(core.CONFIG_FILE), apiKey }, { retry });
    setCachedQuota(key, overview, sourceTag);
    return { ok: true, overview, cached: false };
  } catch (e) {
    setCachedQuota(key, e, sourceTag);
    return { ok: false, overview: null, error: e.message, cached: false };
  }
}

/** 批量查询，按快照和已验证的 Key 区分缓存，逐个请求以免过度并发。 */
async function queryAccountQuotas(accounts, { force = false, retry = false, active = () => true } = {}) {
  const results = [];
  for (const { id, snapshot, apiKey } of accounts) {
    if (!active()) break;
    const source = savedQuotaSource(id, snapshot, apiKey);
    if (!source) {
      results.push({ id, ok: false, error: "无法确认账号身份，请重新登录" });
      continue;
    }
    const cached = !force && getCachedQuota(source.key, { sourceTag: source.sourceTag });
    if (cached) {
      results.push({ id, ok: !cached.error, overview: cached.error ? null : cached, error: cached.error, cached: true });
      continue;
    }
    try {
      const overview = await quotaForSource(source, { retry });
      setCachedQuota(source.key, overview, source.sourceTag);
      results.push({ id, ok: true, overview, cached: false });
    } catch (e) {
      setCachedQuota(source.key, e, source.sourceTag);
      results.push({ id, ok: false, overview: null, error: e.message, cached: false });
    }
    if (results.length < accounts.length) await sleep(400);
  }
  return results;
}

/* ---------------- 账号详情（一次拉齐全部只读数据源，各段独立容错） ----------------
 * 端点口径与 account-hub 的 lib/detail.js 同源（官方 zai-org/ZCode out/host/index.js）：
 *   额度/订阅/资料/模型用量/工具用量 = {家族host}/api/monitor|biz/...（时间参数 yyyy-MM-dd HH:mm:ss 本地时间）
 *   重置卡/MCP 今日/体验套餐/套餐权益 = zcode.z.ai 双头鉴权
 * 缓存：主进程内存 Map（3 分钟 TTL；引擎常驻主进程，无需落盘）。 */

const DETAIL_TTL_MS = 3 * 60 * 1000;
const detailCache = new Map();
const detailRequests = new Map();

const pad2 = (n) => String(n).padStart(2, "0");
function fmtDateTime(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
/** 近 N 天时间范围（官方 resolveUsageTimeRange：起点 00:00:00、终点 23:59:59，本地时间） */
function rangeParams(days = 7) {
  const now = new Date();
  const end = new Date(now); end.setHours(23, 59, 59, 0);
  const start = new Date(end); start.setDate(end.getDate() - (days - 1)); start.setHours(0, 0, 0, 0);
  return `startTime=${encodeURIComponent(fmtDateTime(start))}&endTime=${encodeURIComponent(fmtDateTime(end))}`;
}

/** 业务 API GET（成功返回 data） */
async function getJson(url, authorization) {
  const payload = await httpJson("GET", url, { authorization });
  if (!isBizOk(payload)) throw new Error("服务返回业务错误");
  return payload && payload.data !== undefined ? payload.data : payload;
}

function maskPhone(s) {
  if (!s || typeof s !== "string") return s;
  return s.length >= 7 ? s.slice(0, 3) + "****" + s.slice(-4) : "***";
}

/** 订阅明细（detail 版：比列表摘要多 validStart/End、价格（initialPrice / actualPrice / renewPrice，单位元）、nextRenewTime）。
 *  当前期条目的有效期与续费边界沿用 normalizeSubscriptionPlan 的判定；其余条目原样取 valid 的首尾日期，不按 billingCycle 推算。 */
async function fetchSubscriptionsDetail(host, auth) {
  const payload = await httpJson("GET", `${host}/api/biz/subscription/list`, { authorization: auth });
  if (!isBizOk(payload)) throw new Error("服务返回业务错误");
  const now = Date.now();
  const current = currentSubscription(payload, now);
  const rawRange = (valid) => {
    const tokens = String(valid || "").match(/\d{4}-\d{2}-\d{2}/g) || [];
    return { start: tokens[0] || null, end: tokens.length > 1 ? tokens[tokens.length - 1] : null };
  };
  return subscriptionEntries(payload).map((s) => {
    const range = current && current.entry === s
      ? { start: current.plan.validStart || null, end: current.plan.validEnd || current.plan.periodEnd || null, renewAt: current.plan.renewAt || null }
      : Object.assign(rawRange(s.valid), { renewAt: null });
    return Object.assign(subscriptionTags(s), {
      status: s.status || null,
      validStart: range.start,
      validEnd: range.end,
      daysLeft: subscriptionDaysLeft(range.end, now),
      renewAt: range.renewAt,
      nextRenewTime: s.nextRenewTime || null,
      initialPrice: typeof s.initialPrice === "number" ? s.initialPrice : null,
      // 实付价与续费价（单位：元）：只在接口给的是数值时透传，渲染端各占一行
      actualPrice: typeof s.actualPrice === "number" ? s.actualPrice : null,
      renewPrice: typeof s.renewPrice === "number" ? s.renewPrice : null,
    });
  });
}

function normalizeCustomer(d) {
  if (!d || typeof d !== "object") return null;
  return {
    nickName: d.nickName || null,
    customerName: d.customerName || null,
    email: d.email || null,
    phone: maskPhone(d.phoneNumber),
    userType: d.userType || null,
    customerNumber: d.customerNumber || null,
  };
}

/** 逐小时序列按桶求和压缩（7d=168 点 → ≤28 点） */
function compactSeries(xTime, values, maxPoints = 28) {
  if (!Array.isArray(values) || !values.length) return [];
  const bucket = Math.max(1, Math.ceil(values.length / maxPoints));
  const out = [];
  for (let i = 0; i < values.length; i += bucket) {
    let sum = 0;
    for (let j = i; j < Math.min(i + bucket, values.length); j++) sum += Number(values[j]) || 0;
    out.push({ t: xTime && xTime[i] ? String(xTime[i]).slice(5, 10) : "", v: sum });
  }
  return out;
}

async function fetchModelUsage(host, auth) {
  const d = await getJson(`${host}/api/monitor/usage/model-usage?${rangeParams()}`, auth);
  const t = (d && d.totalUsage) || {};
  const byModel = Array.isArray(t.modelSummaryList)
    ? t.modelSummaryList.map((m) => ({ name: m.modelName, tokens: m.totalTokens || 0 })).sort((a, b) => b.tokens - a.tokens)
    : [];
  const totalTokens = t.totalTokensUsage || 0;
  const totalCalls = t.totalModelCallCount || 0;
  const daily = new Map();
  (d && d.x_time || []).forEach((x, i) => {
    const day = String(x).slice(0, 10);
    const sum = (d.modelDataList || []).reduce((s, m) => s + (Number(m.tokensUsage && m.tokensUsage[i]) || 0), 0);
    daily.set(day, (daily.get(day) || 0) + sum);
  });
  let peakDay = null, peakTokens = 0;
  for (const [day, tokens] of daily) if (tokens > peakTokens) { peakTokens = tokens; peakDay = day; }
  return {
    totalTokens, totalCalls, byModel,
    avgTokensPerCall: totalCalls ? Math.round(totalTokens / totalCalls) : null,
    peakDay, peakTokens,
    activeDays: daily.size,
    series: compactSeries(d && d.x_time, d && d.tokensUsage),
  };
}

async function fetchToolUsage(host, auth) {
  const d = await getJson(`${host}/api/monitor/usage/tool-usage?${rangeParams()}`, auth);
  const t = (d && d.totalUsage) || {};
  const tools = Array.isArray(t.toolSummaryList)
    ? t.toolSummaryList.map((x) => ({ code: x.toolCode, name: x.toolName, count: x.totalUsageCount || 0 })).sort((a, b) => b.count - a.count)
    : [];
  return {
    search: t.totalNetworkSearchCount || 0,
    webRead: t.totalWebReadMcpCount || 0,
    zread: t.totalZreadMcpCount || 0,
    total: t.totalSearchMcpCount || 0,
    tools,
  };
}

/** 平台高峰 Decode 速度（近 7 日，官方「系统健康度」；时间参数必须 yyyy-MM-dd HH:mm:ss） */
async function fetchPerformance(host, authorization, days = 7) {
  const now = new Date();
  const end = new Date(now); end.setHours(23, 59, 59, 0);
  const start = new Date(end); start.setDate(end.getDate() - (days - 1)); start.setHours(0, 0, 0, 0);
  const payload = await httpJson("GET", `${host}/api/monitor/usage/model-performance-day?startTime=${encodeURIComponent(fmtDateTime(start))}&endTime=${encodeURIComponent(fmtDateTime(end))}`, { authorization });
  if (!isBizOk(payload) || !payload.data || !Array.isArray(payload.data.x_time)) throw new Error("性能数据为空");
  const d = payload.data;
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return d.x_time.map((date, i) => ({
    date,
    proMaxDecodeSpeed: num(d.proMaxDecodeSpeed && d.proMaxDecodeSpeed[i]),
    liteDecodeSpeed: num(d.liteDecodeSpeed && d.liteDecodeSpeed[i]),
    proMaxSuccessRate: num(d.proMaxSuccessRate && d.proMaxSuccessRate[i]),
    liteSuccessRate: num(d.liteSuccessRate && d.liteSuccessRate[i]),
  }));
}

/** 套餐权益说明（client/configs 的静态产品按家族分组 + startPlanPreview 官方口径） */
async function fetchPlanProducts(channel) {
  if (!channel || !channel.zcodeJwt || core.jwtExpiring(channel.zcodeJwt, JWT_SAFETY_MS)) return null;
  const platformKey = `${process.platform === "win32" ? "windows" : process.platform}-${process.arch === "x64" ? "x86_64" : process.arch === "arm64" ? "aarch64" : process.arch}`;
  const url = `${ZCODE_API_ORIGIN}/api/v1/client/configs?app_version=${encodeURIComponent(appVersion())}&platform=${encodeURIComponent(platformKey)}`;
  // 官方 getClientConfigs：Authorization 直接放 zcodejwttoken 原文（无 Bearer）
  const payload = await httpJson("GET", url, { authorization: channel.zcodeJwt });
  if (!payload || (payload.code !== undefined && payload.code !== 0) || !payload.data) throw new Error("client configs 为空");
  const cfg = payload.data.configs || {};
  const key = channel.family === "zai" ? "builtin:zai-coding-plan" : "builtin:bigmodel-coding-plan";
  const list = Array.isArray(cfg.codingPlanStaticProducts && cfg.codingPlanStaticProducts[key]) ? cfg.codingPlanStaticProducts[key] : [];
  const text = (arr) => (Array.isArray(arr) ? arr.map((x) => (x && typeof x.text === "string" ? x.text.trim() : "")).filter(Boolean) : []);
  const products = list.map((p) => ({
    productId: p.productId || null,
    productName: p.productName || null,
    tier: /lite/i.test(p.productName || "") ? "lite" : /pro/i.test(p.productName || "") ? "pro" : /max/i.test(p.productName || "") ? "max" : null,
    equity: text(p.equity),
    monthlyPrice: typeof p.monthlyPayAmount === "number" ? p.monthlyPayAmount : null,
  }));
  const sp = cfg.startPlanPreview || null;
  const startPlanPreview = sp ? {
    planId: sp.planId || null,
    name: sp.name || null,
    entitlements: (Array.isArray(sp.entitlements) ? sp.entitlements : []).map((e) => ({
      showName: e && e.showName || null,
      grantUnits: e && typeof e.grantUnits === "number" ? e.grantUnits : null,
      unitType: e && e.unitType || null,
      period: e && e.period || null,
    })).filter((e) => e.showName),
  } : null;
  return { products, startPlanPreview };
}

/** 可领取的体验套餐预览（preview 接口有限流，只在详情页查，不进例行刷新） */
async function fetchStartPlanClaimable(channel) {
  if (!channel || !channel.zcodeJwt) return null;
  const headers = zcodeSourceHeaders(channel);
  if (!headers) return null;
  const url = `${ZCODE_API_ORIGIN}/api/v1/zcode-plan/billing/preview?app_version=${encodeURIComponent(appVersion())}&platform=${encodeURIComponent(`${process.platform}-${process.arch}`)}`;
  const payload = await httpJson("GET", url, headers);
  const d = payload && payload.data;
  if (!payload || payload.code !== 0 || !d) return { plans: [], serverTime: null };
  return {
    serverTime: secToMs(d.server_time),
    plans: (Array.isArray(d.plans) ? d.plans : []).map((p) => ({
      planId: p.plan_id || null,
      name: p.name || null,
      description: String(p.description || "").trim() || null,
      entitlements: (Array.isArray(p.entitlements) ? p.entitlements : []).map((e) => ({
        showName: e && e.showName || null,
        grantUnits: e && typeof e.grantUnits === "number" ? e.grantUnits : null,
        unitType: e && e.unit_type || null,
        period: e && e.period || null,
        models: (Array.isArray(e && e.capabilities) ? e.capabilities : []).map((c) => String(c).replace(/^model:/i, "")).filter(Boolean),
      })),
    })),
  };
}

/** 详情缓存：命中返回 {detail, fresh}；未命中/过期返回 null */
function getDetailCache(id) {
  const entry = detailCache.get(id);
  if (!entry) return null;
  return { detail: entry.detail, sourceTag: entry.sourceTag, fresh: Date.now() - entry.fetchedAt < DETAIL_TTL_MS };
}

/**
 * 拉取一个账号的完整详情（3 分钟内存缓存）。
 * @param {string} id 缓存键（快照账号 id）
 * @param {{credentials:object, config?:object, apiKey?:string|null}} source 凭据来源
 * @param {{force?:boolean, retry?:boolean}} opts
 * @returns detail + { cached, stale }
 */
async function fetchDetailCached(id, source, { force = false, retry = false } = {}) {
  const hit = force ? null : getDetailCache(id);
  if (hit && hit.fresh && hit.sourceTag === source.sourceTag) return Object.assign({}, hit.detail, { cached: true, stale: false });
  const request = Symbol();
  detailRequests.set(id, request);
  try {
    const d = await fetchDetail(source, { retry });
    checkActive();
    if (detailRequests.get(id) === request) detailCache.set(id, { detail: d, sourceTag: source.sourceTag, fetchedAt: Date.now() });
    return Object.assign({}, d, { cached: false, stale: false });
  } finally {
    if (detailRequests.get(id) === request) detailRequests.delete(id);
  }
}
/** 查询凭据变更（手填/清除 apiKey、重新签发、创建 key）后作废该账号的详情缓存——旧详情可能是拿失效凭据查的半截数据 */
function invalidateDetail(id) {
  if (id) { detailCache.delete(String(id)); detailRequests.delete(String(id)); }
  else { detailCache.clear(); detailRequests.clear(); }
}

/** 拉取详情本体：各段独立容错（单点失败不拖垮详情页，失败记进 errors） */
async function fetchDetail(source, opts = {}) {
  const credentials = source.credentials || {};
  const channel = core.readChannel(credentials);
  const base = {
    fetchedAt: Date.now(),
    loginProvider: channel.provider,
    family: channel.family,
    channel: channel.known ? { provider: channel.provider, label: channel.label, family: channel.family, host: channel.host } : null,
  };
  const empty = { quota: null, subscription: null, customer: null, modelUsage: null, toolUsage: null, resetCards: null, mcpUsage: null, planEquity: null, startPlan: null, startPlanOffer: null, performance: null, credential: null };
  if (!core.accountKeyOf(channel)) return Object.assign(base, empty, { errors: ["无法确认账号身份，请重新登录"] });

  // ZCode 后端四项（zcodejwttoken；全部 best-effort：后台账号 token 过期时为 null）。
  // 团队选择按来源定：快照账号按快照记录，当前登录账号读宿主 setting.json。
  const sel = teamSelectionFor(source, channel.family);
  const backendErrors = [];
  const [resetCards, mcpUsage, planProducts, startPlan] = await Promise.all([
    fetchResetStatus(channel, undefined, sel).catch((e) => { backendErrors.push("重置卡: " + e.message); return null; }),
    fetchMcpDaily(channel, sel).catch((e) => { backendErrors.push("MCP 今日额度: " + e.message); return null; }),
    fetchPlanProducts(channel).catch(() => null),
    // 体验套餐余额 + 可领取预览（preview 有限流，只在详情页查）
    fetchStartPlan(channel).then(async (sp) => Object.assign({}, sp, { claimable: await fetchStartPlanClaimable(channel).catch(() => null) }))
      .catch((e) => { backendErrors.push("体验套餐: " + e.message); return null; }),
  ]);

  const credOptions = { channel, manualKey: source.apiKey || null, config: source.config || null, retry: !!opts.retry, sel };
  const cred = await resolveQueryCredential(credOptions);
  const errors = [];
  if (!cred.ok) {
    errors.push(cred.error);
    // 查询凭据拿不到时，资料还能用登录 token 单独拉一次（若仍有效）
    let customer = null;
    if (channel.familyMaterial && !core.jwtExpiring(channel.familyToken, JWT_SAFETY_MS)) {
      try { customer = normalizeCustomer(await getJson(`${channel.host}/api/biz/customer/getCustomerInfo`, channel.familyToken)); }
      catch (e) { errors.push("资料: " + e.message); }
    }
    return Object.assign(base, empty, { customer, resetCards, mcpUsage, planEquity: planProducts ? planProducts.products : null, startPlanOffer: planProducts ? planProducts.startPlanPreview : null, startPlan, credential: { via: null, error: cred.error, reason: cred.reason || null }, errors: errors.concat(backendErrors) });
  }

  const host = channel.host;
  const one = async (fn) => { try { return { ok: true, data: await fn() }; } catch (e) { return { ok: false, error: e.message }; } };
  // 主口径走 monitorWithRenewal：缓存的自动令牌被拒时作废并重签一次（与列表刷新同款），其余各段沿用同一把查询凭据
  const main = await monitorWithRenewal(credOptions).catch((e) => ({ overview: null, cred, error: e }));
  const credUsed = main.cred && main.cred.ok ? main.cred : cred;
  const auth = credUsed.authorization;
  const [q, sub, cust, mu, tu, perf] = await Promise.all([
    main.overview ? Promise.resolve({ ok: true, data: main.overview }) : Promise.resolve({ ok: false, error: (main.error && main.error.message) || "额度查询失败" }),
    one(() => fetchSubscriptionsDetail(host, auth)),
    // 签发令牌时已顺带取过资料，直接复用省一次请求
    one(() => (credUsed.customer ? Promise.resolve(credUsed.customer) : getJson(`${host}/api/biz/customer/getCustomerInfo`, auth)).then(normalizeCustomer)),
    one(() => fetchModelUsage(host, auth)),
    one(() => fetchToolUsage(host, auth)),
    one(() => fetchPerformance(host, auth, 7)),
  ]);

  return Object.assign(base, {
    quota: q.ok ? q.data : null,
    subscription: sub.ok ? sub.data : null,
    customer: cust.ok ? cust.data : null,
    modelUsage: mu.ok ? mu.data : null,
    toolUsage: tu.ok ? tu.data : null,
    resetCards,
    mcpUsage,
    planEquity: planProducts ? planProducts.products : null,
    startPlanOffer: planProducts ? planProducts.startPlanPreview : null,
    startPlan,
    performance: perf.ok ? perf.data : null,
    credential: { via: credUsed.via, expiresAt: credUsed.expiresAt || null },
    errors: [q, sub, cust, mu, tu].filter((x) => !x.ok).map((x) => x.error).concat(backendErrors),
  });
}

module.exports = {
  httpJson, isBizOk, withSignal,
  discoverProjectToken, resolveQueryCredential, verifyManualKey, snapshotTeamSelection,
  fetchResetStatus, fetchMcpDaily, fetchStartPlan, fetchSubscription,
  quotaForSource, getQuotaOverview, getCurrentQuotaCached,
  getCachedQuota, getSavedQuota, savedQuotaSource, queryAccountQuotas, fetchMonitorQuota,
  fetchDetail, fetchDetailCached, getDetailCache, invalidateDetail,
  fetchSubscriptionsDetail, fetchModelUsage, fetchToolUsage, fetchPerformance, fetchPlanProducts, fetchStartPlanClaimable,
  QUOTA_CACHE_TTL_MS, DETAIL_TTL_MS, appVersion, zcodeBackendHeaders, currentQuotaView,
  normalizeStartPlan, resetCardsOf, currentSubscription, subscriptionDaysLeft, mcpDailyFrom, monitorWithRenewal,
  JWT_SAFETY_MS, MAX_BODY_BYTES,
};
