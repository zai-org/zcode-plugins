/* 系统状态采样域（domain-sysmon.cjs，主进程业务域）——v356 系统状态格（issue #338 / statusbar-system-status.md（git 历史））
 * 与资源中心 V2 的主进程侧：订阅簿记、多窗配置合并、按窗协商下发、采样器实例的装配与生命周期。
 *
 * 采样器实例（sysmon-client.cjs 热模块）归本域所有：首次需要时建立，域换代与退出时随代销毁。渲染端经
 * pluginRequest sysmon-sub 声明兴趣 {want, cfg, projectPath}，want>0 才轮询；帧经 pushOnce 同款信任门推
 * window.__zusageSysmon，只推订阅窗口（未订阅窗口不收帧，收帧的信任边界与 pushOnce/isLocalHostPage 同口径）。
 * - 换代：订阅表、各窗配置、项目卷、按窗协商记录与最近一次 want 的留档经 exportState / importState 交接；上一代
 *   有实例时新代在 activate 里重建并按现存订阅重放——与 sysmon-client.cjs 热换同一条路径，新实例立即真采一拍。
 *   隐藏档（规则 29）的真值在引导层，实例重建时经 hiddenNow() 对齐。
 * - 排水：处理器全是同步簿记，没有在途操作可等，quiesce 返回 scope.idle()。
 * - 采样器缺席（热模块未部署）时照常记账并回 ok:false：热换循环换入模块后重建实例、按现存订阅重放，格自愈（v358）。
 *
 * 留在引导层的（都经内核的同步视图或 invokeNow 到达本域）：sysmon-sub 的同名路由、sysmon-refresh 分支、规则 29 的
 * 隐藏档通知、Fastfetch 重新检测 / 组件换入的定向失效、热换循环里 sysmon-client.cjs 的换入、窗口销毁与兜底清扫的转发、
 * 资源中心诊断读取能力表。本域不 require：采样器模块经 sysmonClientModule() 现取（热换循环清缓存后拿到的是新模块）。 */
"use strict";
const { LOG, path, scope, deps: { deliverPluginRequest, isMainWindowState, isLocalHostPage, webContents, hostDbFile, fastfetchManagerNow, hiddenNow,
  sysmonClientModule, forgetModuleHash } } = __zusageBind(module);

const sysmonSubs = new Map();   // 系统状态订阅：webContents.id → true（want）/ false（已退订）
const sysmonConfigs = new Map();
const sysmonPaths = new Map();
/* 资源中心 V2 按窗协商记录：webContents.id → 1|2。
 * proto!==2 的窗口只收剥掉 v2 成员的 V1 信封；退订与窗口销毁同步清理。 */
const sysmonRcProto = new Map();
let sysmonAdmittedPaths = [];   // 最近一次下发给采样器的项目卷白名单（按窗分发时据此补上尚未被采样到的项目卷）
let sysmonClient = null;        // 系统状态采样器实例（onFrame 闭包读它做存活判断）
let sysmonSubMeta = null;       // v358 最近一次 want 请求的 {cfg, hasProjectPath, projectPath}：采样器缺席（热模块未部署）时也保留，实例建好/热换重建时回放，格自愈不丢配置与项目卷标注。单例「最后写者胜」——与 v356 既有 applyConfig 每次覆盖实例配置的语义一致，跨热换延续同一限制
let sysmonHadClient = false;    // 换代交接：上一代有采样器实例 → 新代 activate 时重建并重放

function pushSysmonTo(wc, frame) {
  if (!isMainWindowState(wc) || wc.isDestroyed() || !isLocalHostPage(wc) || !frame || typeof frame !== "object") return;
  /* U+2028/2029 转义同 pushOnce：卷名/挂载点可能含任意文本 */
  const js = `window.__zusageSysmon && window.__zusageSysmon(${JSON.stringify(frame).replace(/[\u2028\u2029]/g, (c) => c === "\u2028" ? "\\u2028" : "\\u2029")})`;
  wc.executeJavaScript(js, true).catch(() => { });
}
function sysmonWantAny() {
  for (const v of sysmonSubs.values()) { if (v) return true; }
  return false;
}
function sysmonSyncSubscribed() {
  const client = sysmonClient || createSysmonClientInstance();
  if (client) {
    const want = sysmonWantAny();
    if (!want) client.setSubscribed(false);
    const configs = Array.from(sysmonConfigs.values());
    if (configs.length) {
      const merged = Object.assign({}, configs[configs.length - 1]);
      merged.metrics = { cpu: false, mem: false, disk: false };
      for (const cfg of configs) {
        for (const key of ["cpu", "mem", "disk"]) if (!cfg.metrics || (cfg.metrics[key] !== false && cfg.metrics[key] !== 0)) merged.metrics[key] = true;
      }
      for (const key of ["intervalMs", "diskIntervalMs"]) {
        const values = configs.map((cfg) => Number(cfg[key])).filter((value) => Number.isFinite(value) && value > 0);
        if (values.length) merged[key] = Math.min(...values);
      }
      /* 资源中心 V2：多窗 rc 并集必须覆盖 Object.assign({}, last) 带进来的「最后加入窗口」残留——
       * 无人协商时显式置 null，避免旧窗口残留需求被当成全局需求。unionRc 取自热模块
       * （sysmon-client.cjs 可能缺席或为旧版：无导出则保持原合并结果不改，行为与 V1 一致）。 */
      try {
        const mod = sysmonClientModule();
        if (mod && typeof mod.unionRc === "function") merged.rc = mod.unionRc(configs.map((cfg) => cfg && cfg.rc));
      } catch (e) { /* 热模块缺席：保留原合并结果 */ }
      /* 兼容窗成本（review 2026-11-28）：旧版采样器无 setProjectPaths，applyConfig 每次都
       * 全量重采——热换完成前每次 sync 会重复起采，速率受渲染端签名守卫约束，属可容忍
       * 过渡面；新模块按归一化未变不重采。 */
      client.applyConfig(merged, undefined);
    }
    if (typeof client.setProjectPaths === "function") {
      sysmonAdmittedPaths = Array.from(new Set(Array.from(sysmonPaths.values()).flat())).sort().slice(0, 32);
      client.setProjectPaths(sysmonAdmittedPaths);
    }
    if (want) client.setSubscribed(true);
  }
}
function createSysmonClientInstance() {
  try {
    const { createSysmonClient } = sysmonClientModule();
    sysmonClient = createSysmonClient({
      log: (...a) => LOG("[sysmon]", ...a),
      /* 宿主用量库：与统计链 dbFile() 同一个解析（config.json 的 hosts.zcode.db_path 覆盖优先，否则四层宿主会话库
       * 镜像 resolveHostDbDir——inject-db-dir 与 token_rate 覆盖用例锁定），采样器不另抄一份。只走镜像会绕过用户配置的
       * db_path：那一行 stat 的是默认库，报出的大小是错的（2026-11-30 最终审查） */
      hostDbFile,
      /* Fastfetch 硬件传感器增强：注入受控 facade（组件管理器实例归引导层，经 fastfetchManagerNow() 每次现读，
       * 换入新管理器后自动切过去），绝不在 sysmon-client.cjs 内静态 require("./fastfetch-manager.cjs")。 */
      fastfetch: {
        getRuntime: () => { const manager = fastfetchManagerNow(); return manager && typeof manager.getRuntime === "function" ? manager.getRuntime() : null; },
        probe: (opts) => {
          const manager = fastfetchManagerNow();
          return manager && typeof manager.probe === "function"
            ? manager.probe(opts)
            : Promise.resolve({ ok: false, errorCode: "no-runtime", durationMs: 0 });
        },
        noteSensor: (parsed) => {
          const manager = fastfetchManagerNow();
          if (manager && typeof manager.noteSensor === "function") {
            try { manager.noteSensor(parsed); } catch (e) { }
          }
        },
        /* 可选成员：无运行时且管理器已标完整性失败时，采集器纯内存区分 integrity-failed 与未安装（零 probe） */
        status: () => { const manager = fastfetchManagerNow(); return manager && typeof manager.status === "function" ? manager.status() : null; },
      },
      onFrame: (frame) => {
        if (!sysmonClient) return;   // dispose 在途竞窗：旧实例回调不再外发
        let v2Stripped;   // 帧只 build 一次：首个 proto!==2 窗口才构造剥 v2 的浅拷贝（V1 信封不变）
        for (const wc of webContents.getAllWebContents()) {
          if (sysmonSubs.get(wc.id) !== true) continue;
          const proto = sysmonRcProto.get(wc.id);
          let out = frame;
          if (proto !== 2) {
            if (v2Stripped === undefined) {
              v2Stripped = frame && typeof frame === "object" && Object.prototype.hasOwnProperty.call(frame, "v2")
                ? Object.assign({}, frame) : frame;
              if (v2Stripped !== frame) delete v2Stripped.v2;
            }
            out = v2Stripped;
          }
          const paths = sysmonPaths.get(wc.id) || [];
          const scopedFrame = out && out.disk && Array.isArray(out.disk.projects)
            ? Object.assign({}, out, { disk: Object.assign({}, out.disk, { projects: out.disk.projects.filter((project) => project && paths.includes(project.path)).concat(paths.filter((project) => !sysmonAdmittedPaths.includes(project)).map((project) => ({ path: project, mount: null }))) }) })
            : out;
          pushSysmonTo(wc, scopedFrame);
        }
      },
    });
    if (sysmonSubMeta) {   // v358 热换重建/缺席后补建：回放最近一次 want 请求的 cfg 与项目卷（未订阅态只写字段，不触发采样）
      try { sysmonClient.applyConfig(sysmonSubMeta.cfg, sysmonSubMeta.hasProjectPath ? sysmonSubMeta.projectPath : undefined); } catch (e) { LOG("sysmon meta replay failed:", (e && e.message) || e); }
    }
    /* 规则 29：实例（重）建时对齐当前窗口状态——全部隐藏期间热换/补建的采样器直接进隐藏档 */
    if (sysmonClient && typeof sysmonClient.setHidden === "function" && hiddenNow()) sysmonClient.setHidden(true);
    return sysmonClient;
  } catch (e) {
    sysmonClient = null;   // 热换路径旧实例已 dispose：不留僵尸引用（冷启动本就是 null）
    forgetModuleHash("sysmon-client.cjs");
    LOG("sysmon client unavailable:", e.message);
    return null;
  }
}
const sysmonValidPath = (value) => typeof value === "string" && value.length <= 4096 && value.length > 0 && !/[\x00-\x1f\x7f]/.test(value) && path.isAbsolute(value);
function handleSysmonRequest(req, wc) {
  const want = req.want === true;
  if (!want) {   // 退订先于字段校验：取消订阅不该被无关的路径字段否决（review 2026-11-28）
    sysmonConfigs.delete(wc.id);
    sysmonPaths.delete(wc.id);
    sysmonRcProto.delete(wc.id);   // 资源中心 V2：协商记录随退订清理
    sysmonSubs.set(wc.id, false);
    sysmonSyncSubscribed();
    deliverPluginRequest(wc, req.requestId, { ok: true });
    return;
  }
  if (typeof req.projectPath === "string" && req.projectPath !== "" && !sysmonValidPath(req.projectPath)) {
    deliverPluginRequest(wc, req.requestId, { ok: false, error: "invalid project path" });
    return;
  }
  if (req.projectPaths !== undefined && (!Array.isArray(req.projectPaths) || req.projectPaths.length > 32 || req.projectPaths.some((value) => !sysmonValidPath(value)))) {
    deliverPluginRequest(wc, req.requestId, { ok: false, error: "invalid project paths" });
    return;
  }
  {
    sysmonConfigs.set(wc.id, req.cfg && typeof req.cfg === "object" && !Array.isArray(req.cfg) ? req.cfg : {});
    const rc = sysmonConfigs.get(wc.id) && sysmonConfigs.get(wc.id).rc;
    sysmonRcProto.set(wc.id, rc && typeof rc === "object" && rc.proto === 2 ? 2 : 1);   // 按窗协商：只把完整帧（含 v2）发给声明 proto:2 的窗口
    if (Array.isArray(req.projectPaths)) sysmonPaths.set(wc.id, Array.from(new Set(req.projectPaths)));
    else if (typeof req.projectPath === "string") sysmonPaths.set(wc.id, req.projectPath ? [req.projectPath] : []);
    /* v358 先留档再建实例：sysmon-client.cjs 是热模块，运行目录尚未部署（或热换前）时
     * require 失败——此时仍把 want 记进 sysmonSubs 并返回 ok:false。否则热换路径
     * 「按现存订阅重放」永远等不到订阅者，渲染端签名守卫又不重发，格停在 loading
     * 直到用户开关一次或重开窗口（Windows 实测：部署采样器后格不自愈的根因）。 */
    sysmonSubMeta = {
      cfg: req.cfg && typeof req.cfg === "object" && !Array.isArray(req.cfg) ? req.cfg : null,
      hasProjectPath: typeof req.projectPath === "string",
      projectPath: typeof req.projectPath === "string" ? req.projectPath : "",
    };
    const client = sysmonClient || createSysmonClientInstance();
    if (!client) {
      sysmonSubs.set(wc.id, true);   // 记账先于可用性：热模块补上后 sysmonWantAny() 即为真，自动采样补帧
      deliverPluginRequest(wc, req.requestId, { ok: false, error: "sysmon unavailable; fully restart ZCode to load it" });
      return;
    }
    if (typeof client.setProjectPaths !== "function") client.applyConfig(null, sysmonSubMeta.hasProjectPath ? sysmonSubMeta.projectPath : undefined);
  }
  sysmonSubs.set(wc.id, true);
  sysmonSyncSubscribed();
  deliverPluginRequest(wc, req.requestId, { ok: true });
}

/* ---------- 引导层的同步视图与清理路由（内核经监督核 callSync / invokeNow 到达；测试与域内也直接用） ---------- */
function disposeSysmonClient() {   // 停表并放掉实例：退出链、热换循环换入新模块、域销毁都走这里；重复调用无副作用
  if (sysmonClient && typeof sysmonClient.dispose === "function") { try { sysmonClient.dispose(); } catch (e) { } }
  sysmonClient = null;
}
function rebuildSysmonClient() {   // 热换循环换入 sysmon-client.cjs 后：旧实例停表 → 重建 → 按现存订阅重放
  disposeSysmonClient();
  const client = createSysmonClientInstance();
  if (client && sysmonWantAny()) sysmonSyncSubscribed();
  return !!client;
}
function forgetSysmonWindow(wcId) {   // 窗口销毁：摘本窗的配置、项目卷、协商与订阅；摘掉的是订阅中的窗口才补一次同步（末窗关闭即停采样）
  sysmonConfigs.delete(wcId);
  sysmonPaths.delete(wcId);
  sysmonRcProto.delete(wcId);   // 资源中心 V2：协商记录随窗清理
  if (sysmonSubs.delete(wcId)) sysmonSyncSubscribed();
}
function pruneSysmonWindows(liveIds) {   // 兜底清扫（destroyed 回调漏注册时）：死窗口的四张表一并摘；删过要补一次同步，否则渲染端请求在队列中时窗口销毁会留下泄漏订阅
  let pruned = false;
  for (const id of sysmonSubs.keys()) {
    if (liveIds.has(id)) continue;
    sysmonSubs.delete(id);
    sysmonConfigs.delete(id);
    sysmonPaths.delete(id);
    sysmonRcProto.delete(id);
    pruned = true;
  }
  if (pruned) sysmonSyncSubscribed();
}
function invalidateSysmonGroup(group, opts) {   // Fastfetch 重新检测 / 组件换入：让某个采集组立刻重采；采样器缺席或旧版无此方法时跳过
  if (sysmonClient && typeof sysmonClient.invalidateGroup === "function") sysmonClient.invalidateGroup(group, opts);
}
function refreshSysmonNow() {   // Tooltip 手动刷新：仅订阅中生效
  if (!sysmonClient || !sysmonWantAny()) return false;
  sysmonClient.refreshNow();
  return true;
}

module.exports = { id: "sysmon", abi: 1, dependencies: [], stateVersion: 1,
  create() {
    return {
      activate() {   // 上一代有采样器实例：新代立即重建并重放（渲染端的签名守卫不会重发订阅，不重建就从此没有帧）
        if (!sysmonHadClient) return;
        sysmonHadClient = false;
        sysmonSyncSubscribed();
      },
      health() {
        /* 真逻辑两处：渲染端可控的项目路径校验器（外部输入进采样器的唯一入口）、引导层接线。采样器模块缺席不算不健康——
         * v358 的自愈路径正要靠本域在缺席期照常记账。 */
        if (!sysmonValidPath(path.join(path.sep, "ok")) || sysmonValidPath("relative/path") || sysmonValidPath("") || sysmonValidPath(path.sep + "a\nb")) {
          return { ok: false, detail: "project path guard out of order" };
        }
        const wired = typeof hostDbFile === "function" && typeof fastfetchManagerNow === "function" && typeof hiddenNow === "function"
          && typeof sysmonClientModule === "function" && typeof forgetModuleHash === "function"
          && !!webContents && typeof webContents.getAllWebContents === "function";
        return wired ? { ok: true } : { ok: false, detail: "sampler wiring missing" };
      },
      quiesce() { return scope.idle(); },
      exportState() {
        return { stateVersion: 1, hadClient: !!sysmonClient,
          subs: Array.from(sysmonSubs), configs: Array.from(sysmonConfigs), paths: Array.from(sysmonPaths), rcProto: Array.from(sysmonRcProto),
          meta: sysmonSubMeta };
      },
      importState(prev) {
        if (!prev || !Array.isArray(prev.subs)) return;
        for (const [id, want] of prev.subs) sysmonSubs.set(id, want === true);
        for (const [id, cfg] of prev.configs || []) sysmonConfigs.set(id, cfg);
        for (const [id, paths] of prev.paths || []) sysmonPaths.set(id, paths);
        for (const [id, proto] of prev.rcProto || []) sysmonRcProto.set(id, proto);
        sysmonSubMeta = prev.meta && typeof prev.meta === "object" ? prev.meta : null;
        sysmonHadClient = prev.hadClient === true;
      },
      dispose() { disposeSysmonClient(); },
      api: { handleSysmonRequest, wantAny: sysmonWantAny, syncSubscribed: sysmonSyncSubscribed, refreshNow: refreshSysmonNow,
        invalidateGroup: invalidateSysmonGroup,
        setHidden: (hidden) => { if (sysmonClient && typeof sysmonClient.setHidden === "function") sysmonClient.setHidden(hidden); },
        clientNow: () => sysmonClient, ensureClient: () => sysmonClient || createSysmonClientInstance(),
        rebuildClient: rebuildSysmonClient, disposeClient: disposeSysmonClient,
        forgetWindow: forgetSysmonWindow, pruneWindows: pruneSysmonWindows },
    };
  },
};
