/* account-remote：移动端远控身份桥（主进程冷模块，inject-main.cjs 懒加载；重启生效）。
 * 背景：官方 Web 远控用「当前登录账号」的 JWT 注册中继设备（asar out/main/index.js 的
 * getLogin；patch_install.py 定向补丁将其改为优先调用 globalThis.__zusageRemoteLogin()），
 * 手机必须登录同一账号才能在设备列表看到本机并配对。本桥在设置开启且指定快照账号后，
 * 返回该账号的身份 {userId, jwt}：手机保持登录账号1 即可远控正在跑账号2 额度的桌面，
 * 模型调用仍走桌面当前登录账号，与远控身份互不影响（中继只认注册用的 JWT）。
 * 契约：
 *  - 纯拉取：无定时器无监听，只在宿主 getLogin 调用时工作（启动安全契约）
 *  - fail-open 回官方：未启用/账号缺失/JWT 过期一律返回 undefined，官方原逻辑兜底
 *    （以当前登录账号注册），绝不让远控停在 auth-required
 *  - JWT 无静默续期：官方两个 provider 适配器均未实现 refreshToken（桌面源码实测），
 *    快照 JWT 过期后由设置分区提示「切到该账号一次即可续期」（切换即重捕快照）
 *  - 身份快照写 remote-control-state.json（DATA_DIR，600）供设置分区展示，只落展示
 *    投影（ok/reason/label/时间戳），jwt 与 userId 绝不落盘；结果内存缓存 60s，状态
 *    落盘按内容投影节流，避免高频 getLogin 造成磁盘抖动
 *  - JWT 只交给官方中继端点（zcode.z.ai /api/v1/remote/*），不进日志、遥测或任何第三方 */
"use strict";

const fs = require("fs");
const path = require("path");

/* 由 inject-main 注入的依赖：readCfg（含缓存失效语义）、log、core（account-core.cjs）。
 * 未 init 时 remoteLogin 直接返回 undefined（fail-open）。 */
let deps = null;
let accountCore = null;
let epoch = 0;

/* JWT 剩余寿命低于该值按不可用处理：中继 token 一次性消费 + WS 建连需余量 */
const JWT_SAFETY_MS = 5 * 60 * 1000;
/* 身份缓存：同一账号的解密结果 60s 内复用（getLogin 在注册/每次建连/推送回执时都会被调） */
const IDENTITY_TTL_MS = 60 * 1000;
/* 状态文件落盘节流：内容没变且未到间隔就不写 */
const STATE_FLUSH_MS = 10 * 60 * 1000;

let identityCache = null;   // { accountId, at, result }
let lastStateJson = "";
let lastStateAt = 0;

function initStatePath() {
  try { return path.join(accountCore.DATA_DIR, "remote-control-state.json"); } catch (e) { return null; }
}

function readRemoteCfg() {
  let cfg = null;
  try { cfg = deps.readCfg() || null; } catch (e) { cfg = null; }
  const hub = cfg && typeof cfg === "object" ? cfg : null;
  return {
    hubEnabled: !!(hub && hub.account_hub_enabled === true),
    enabled: !!(hub && hub.remote_control_enabled === true),
    accountId: hub && typeof hub.remote_control_account_id === "string" ? hub.remote_control_account_id.trim() : "",
  };
}

/** 读取快照账号身份（解密 → userId + zcode JWT + 过期校验）。不缓存，调用方负责。 */
function identityOfSnapshot(accountId, now) {
  const snapshot = accountCore.loadSnapshot(accountId);   // 缺失/损坏会 throw，由调用方兜
  const credentials = accountCore.parseJsonText(snapshot && snapshot.credentials);
  const channel = accountCore.readChannel(credentials);
  if (!channel || !channel.userId || !channel.zcodeJwt) {
    return { ok: false, reason: "identity_missing", label: channel ? channel.label : "" };
  }
  const payload = accountCore.decodeJwt(channel.zcodeJwt);
  const expiresAt = payload && typeof payload.exp === "number" && Number.isFinite(payload.exp) ? payload.exp * 1000 : null;
  const issuedAt = payload && typeof payload.iat === "number" && Number.isFinite(payload.iat) ? payload.iat * 1000 : null;
  if (expiresAt !== null && expiresAt - now < JWT_SAFETY_MS) {
    return { ok: false, reason: "jwt_expired", label: channel.label, expiresAt, issuedAt };
  }
  return { ok: true, label: channel.label, userId: channel.userId, jwt: channel.zcodeJwt, expiresAt, issuedAt };
}

/** 状态文件只落展示投影：jwt/userId 绝不落盘（账号管家契约：凭据仅在内存），remoteStatus 同款键 */
function stateProjection(state) {
  return {
    ok: state.ok === true,
    reason: typeof state.reason === "string" ? state.reason : "",
    label: typeof state.label === "string" ? state.label : "",
    expiresAt: typeof state.expiresAt === "number" ? state.expiresAt : null,
    issuedAt: typeof state.issuedAt === "number" ? state.issuedAt : null,
  };
}

function writeState(state, accountId) {
  const file = initStatePath();
  if (!file) return;
  const aid = typeof accountId === "string" ? accountId : "";
  /* 节流按内容投影（含非敏感 accountId、不含 checkedAt，否则每次 getLogin 的时间戳都会让比对失效）：
   * 内容没变且未到间隔不写；超间隔重写一次以刷新 checkedAt 供设置分区展示 */
  let content = "";
  try { content = JSON.stringify(Object.assign({ accountId: aid }, stateProjection(state))); } catch (e) { return; }
  const now2 = Date.now();
  if (content === lastStateJson && now2 - lastStateAt < STATE_FLUSH_MS) return;
  try {
    if (typeof accountCore.ensureDataDir === "function") accountCore.ensureDataDir();
    accountCore.atomicWrite(file, JSON.stringify(Object.assign({ checkedAt: now2, accountId: aid }, stateProjection(state))));
    lastStateJson = content;
    lastStateAt = now2;
  } catch (e) {
    deps.log("remote state write failed:", (e && e.message) || e);
  }
}

/** getLogin 补丁入口（globalThis.__zusageRemoteLogin 实际委托）。任何路径都不抛错。 */
async function remoteLogin() {
  if (!deps || !accountCore) return undefined;
  const now = Date.now();
  const cfg = readRemoteCfg();
  if (!cfg.hubEnabled || !cfg.enabled || !cfg.accountId || cfg.accountId === "current") {
    return undefined;   // 官方行为（当前账号），不写状态文件
  }
  const hit = identityCache;
  if (hit && hit.accountId === cfg.accountId && now - hit.at < IDENTITY_TTL_MS) {
    writeState(hit.state, cfg.accountId);
    return hit.state.ok ? { userId: hit.state.userId, jwt: hit.state.jwt } : undefined;
  }
  const myEpoch = epoch;
  try {
    if (typeof accountCore.ensureV2KeyWarm === "function") await accountCore.ensureV2KeyWarm();
  } catch (e) { }
  if (epoch !== myEpoch) return undefined;   // 预热期间发生 invalidate/切换：丢弃本次结果，不回填过时状态
  const cfgNow = readRemoteCfg();
  if (!cfgNow.hubEnabled || !cfgNow.enabled || cfgNow.accountId !== cfg.accountId) return undefined;
  const nowAfter = Date.now();
  let state;
  try {
    state = identityOfSnapshot(cfg.accountId, nowAfter);
  } catch (e) {
    state = { ok: false, reason: "account_missing", label: "", error: String((e && e.message) || e).slice(0, 120) };
  }
  if (epoch !== myEpoch) return undefined;
  identityCache = { accountId: cfg.accountId, at: nowAfter, state };
  writeState(state, cfg.accountId);
  return state.ok ? { userId: state.userId, jwt: state.jwt } : undefined;
}

/** 设置分区展示用：最近一次桥接判定的投影（不含量敏感字段）。文件缺席或账号不匹配返回 null。 */
function remoteStatus(expectedAccountId) {
  if (!deps || !accountCore) return null;
  const file = initStatePath();
  if (!file) return null;
  let raw = null;
  try { raw = accountCore.readJsonFile(file); } catch (e) { return null; }
  if (!raw || typeof raw !== "object") return null;
  if (typeof expectedAccountId === "string" && expectedAccountId && typeof raw.accountId === "string" && raw.accountId && raw.accountId !== expectedAccountId) {
    return null;
  }
  return Object.assign(stateProjection(raw), {
    checkedAt: typeof raw.checkedAt === "number" ? raw.checkedAt : null,
  });
}

/** 供 inject-main 在账号删除/切换后清缓存与过时状态文件（identityCache 以 accountId 为键） */
function invalidate() {
  epoch++;
  identityCache = null;
  lastStateJson = "";
  lastStateAt = 0;
  const file = initStatePath();
  if (file) {
    try { fs.unlinkSync(file); } catch (e) { }
  }
}

/** inject-main 首次调用时装配依赖；重复调用只更新引用 */
function init(options) {
  deps = options && typeof options.readCfg === "function"
    ? { readCfg: options.readCfg, log: typeof options.log === "function" ? options.log : function () { } }
    : null;
  accountCore = deps ? options.core : null;
}

module.exports = { init, remoteLogin, remoteStatus, invalidate, JWT_SAFETY_MS };
