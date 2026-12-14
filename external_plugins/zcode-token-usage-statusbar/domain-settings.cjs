"use strict";
/* 主进程业务域 settings：⚙ 面板的纯配置开关——逐问速率行（rate-line）、重启提醒（restart-notice）、重置卡徽标
 * （quota-reset）、自动使用重置卡的偏好（auto-reset-card）、会话资源入口（session-assets）、上下文洞察入口
 * （insights-entry）。原 inject-main.cjs 两处的六个处理器：setAnswerRateLine / setRestartNotice（原紧随
 * deliverPluginRequest）与 setResetBadgeEnabled / AUTO_RESET_CARD_KEYS + setAutoResetCardPrefs /
 * setSessionAssetsEnabled / setInsightsEntryEnabled（原在 setQuotaEnabled 之后）。由 main-supervisor.cjs 按代际装配、
 * 经 ready 清单热换（specs/main-process-domains.md）。
 * 只迁「写配置 → 失效配置缓存 → 广播 →（可选）让额度客户端立即重评 → 回执」这一类。牵动凭据、引擎补丁、手机中继、
 * 账号管家的开关（quota、autocompact-*、mobile-relay、account-hub-*、千问登录）仍留在引导层，不在此域。
 * 域内无状态：偏好真值在内核的 readCfgCached，额度客户端归内核持有（域经取值函数现读）。
 * 换代：排水等经路由受理的写走完（配置事务；超时由监督核推迟换代，不在写盘中途切换）；没有定时器、子进程与监听。
 * 下方实现逐字节取自内核，差异只有：updateConfig 经 pluginUpdaterModule() 取当前模块（plugin-updater.cjs 是热模块）、
 * 配置缓存失效经 invalidateCfgCache()、额度客户端经 quotaClientNow() 现读、文末补模块导出。 */
const { LOG, scope, deps: { HERE, readCfgCached, pythonArgv, broadcastPluginState, deliverPluginRequest, quotaClientNow, pluginUpdaterModule, invalidateCfgCache } } = __zusageBind(module);

async function setAnswerRateLine(enabled, wc, requestId) {
  try {
    const { updateConfig } = pluginUpdaterModule();
    await updateConfig(HERE, { answer_rate_line: enabled }, pythonArgv());
    invalidateCfgCache();   // 写后置空，下一次 readCfgCached 立即重读（mtime 判变的双保险）
    broadcastPluginState();
    deliverPluginRequest(wc, requestId, { ok: true });
  } catch (e) {
    LOG("answer_rate_line toggle failed:", e.message);
    deliverPluginRequest(wc, requestId, { ok: false, error: e.message });
  }
}
/* 重启提醒开关（⚙ 面板，issue #139）：原子写运行时 config.json 的 restart_notice（缺省=开启）。
   v172 起该键只门控 ⚙ 红点（不再有任何会话文字出口）：写回后 broadcastPluginState() 即时生效，
   无需等新会话。 */
async function setRestartNotice(enabled, wc, requestId) {
  try {
    const { updateConfig } = pluginUpdaterModule();
    await updateConfig(HERE, { restart_notice: enabled }, pythonArgv());
    invalidateCfgCache();
    broadcastPluginState();
    deliverPluginRequest(wc, requestId, { ok: true });
  } catch (e) {
    LOG("restart_notice toggle failed:", e.message);
    deliverPluginRequest(wc, requestId, { ok: false, error: e.message });
  }
}
/* v135 重置卡徽标开关（⚙ 面板）：原子写 config.json 的 reset_badge_enabled（缺省开）。
 * 与 quota_enabled 独立——额度关 + 本开关开时仍解密凭据仅查 reset/status。 */
async function setResetBadgeEnabled(enabled, wc, requestId) {
  try {
    const { updateConfig } = pluginUpdaterModule();
    await updateConfig(HERE, { reset_badge_enabled: enabled }, pythonArgv());
    invalidateCfgCache();
    broadcastPluginState();
    const client = quotaClientNow();   // 额度客户端归内核持有（热换时整体替换）：每次现读
    if (enabled && client) client.tick();
    deliverPluginRequest(wc, requestId, { ok: true });
  } catch (e) {
    LOG("reset_badge_enabled toggle failed:", e.message);
    deliverPluginRequest(wc, requestId, { ok: false, error: e.message });
  }
}
/* v613 自动使用 5 小时重置卡（⚙ ZCode 增强·设置 UI）：渲染端提交
 * auto_reset_card 增量补丁。键白名单 5 个（未知键静默丢弃，防渲染端先行加键被旧主进程卡死）+ 类型/范围
 * 校验（非法值整包拒绝、不部分落盘——与 quota-client 读侧 fail-closed 同向），与现有对象合并后经
 * updateConfig 顶层 changes 整键替换；cfgCache 失效、广播、tick 立即重评。读路径零改动（quota-client 自读 config.json，
 * updateConfig 原子替换即 mtime 失效）。 */
/* min_reset_remain_min（「距重置超过」）已整键移除（引擎不再读取），白名单收窄为 5 键。
 * min_used_percent 是「主动核销」门槛（已用达到即核销，不看卡到期），下限 50 与界面校验、
 * 输入框 min、引擎归一化四层同值；本文件属冷文件——完全重启前旧主进程仍按 1~100 放行，
 * 届时由引擎归一化 fail-closed 兜底（面板显「配置无效已暂停」）。 */
const AUTO_RESET_CARD_KEYS = {
  enabled: "bool",
  min_used_percent: [50, 100], max_card_expire_min: [1, 43200],
  expire_gate_mode: ["or", "and"],
  cooldown_min: [1, 300], high_water_poll_sec: [30, 600],
};
async function setAutoResetCardPrefs(patch, wc, requestId) {
  try {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("bad payload");
    const curCfg = readCfgCached();
    const cur = curCfg.auto_reset_card && typeof curCfg.auto_reset_card === "object" ? curCfg.auto_reset_card : {};
    const next = Object.assign({}, cur);
    let touched = 0;
    let paramSave = false;   // v625：补丁含数值键=参数保存（区别于只拨 enabled 开关）
    for (const k of Object.keys(patch)) {
      /* v623：只认自有键。AUTO_RESET_CARD_KEYS[k] 对 constructor / __proto__ 这类原型链名字取到真值
       * （函数与对象都真），曾让 {constructor: 5} 绕过白名单落进 config.json。 */
      if (!Object.prototype.hasOwnProperty.call(AUTO_RESET_CARD_KEYS, k)) continue;
      const rule = AUTO_RESET_CARD_KEYS[k];
      const v = patch[k];
      if (rule === "bool") { if (typeof v !== "boolean") throw new Error("bad " + k); }
      else if (Array.isArray(rule) && typeof rule[0] === "string") { if (typeof v !== "string" || !rule.includes(v)) throw new Error("bad " + k); }
      else if (typeof v !== "number" || !Number.isFinite(v) || Math.round(v) !== v || v < rule[0] || v > rule[1]) throw new Error("bad " + k);
      next[k] = v;
      touched++;
      if (k !== "enabled") paramSave = true;
    }
    if (!touched) throw new Error("no valid keys");
    /* v625：参数保存顺带清掉存量 dry_run（v617 已移除的试运行键；开关开着时引擎会判配置损坏，
     * auto-reset-card.md（git 历史） §2）。只拨开关（补丁只有 enabled）不清：拨关再拨开仍是暂停，
     * 「恢复真实核销」只认显式的保存动作。 */
    /* 已移除键的存量残留随参数保存清掉（同 dry_run 先例；只拨开关的补丁不动）。 */
    if (paramSave) { delete next.dry_run; delete next.min_reset_remain_min; }
    /* 落盘必须走顶层 changes（auto_reset_card 整键替换），不能走 merge：runtime_lock.update_config 的 merge
     * 是一层合并（磁盘上已有的子键全部保留），上面 delete 掉的旧键经 merge 永远到不了磁盘——存量
     * dry_run:true 的用户点多少次「保存」都恢复不了（12-06 实测：保存后 min_reset_remain_min 仍在文件里；
     * 此前用例把 updateConfig 换成记录桩，只断言了传参，没碰过磁盘）。
     * 已知取舍：next 取自配置缓存，整键替换会盖掉「读缓存到锁内写入之间」别的写方对 auto_reset_card 的
     * 改动（毫秒级窗口；仓内没有别的子键写方，盖掉的也只是刚保存的合法值）。解释器走统一解析器
     * pythonArgv()（与其余 updateConfig 调用点同款）：此前只读 config 的 python_path，该值过期或托管
     * 资源轮换后这条保存路径会 ENOENT 一直「保存失败」。 */
    const { updateConfig } = pluginUpdaterModule();
    await updateConfig(HERE, { auto_reset_card: next }, pythonArgv());
    invalidateCfgCache();
    broadcastPluginState();
    const client = quotaClientNow();   // 同上：每次现读
    if (client) client.tick();
    deliverPluginRequest(wc, requestId, { ok: true, applied: next });
  } catch (e) {
    LOG("auto-reset-card prefs failed:", e.message);
    deliverPluginRequest(wc, requestId, { ok: false, error: e.message });
  }
}
/* 侧边栏「上下文洞察」入口开关（⚙ 面板）：原子写 config.json 的 insights_entry_enabled（缺省开）。
 * 扩展进程监听运行目录的 config.json，写入后自行重打 nav.primary 条目的可见性，这里不用通知它。 */
async function setSessionAssetsEnabled(enabled, wc, requestId) {
  try {
    const { updateConfig } = pluginUpdaterModule();
    await updateConfig(HERE, { session_assets_enabled: enabled }, pythonArgv());
    invalidateCfgCache();
    broadcastPluginState();
    deliverPluginRequest(wc, requestId, { ok: true });
  } catch (e) {
    LOG("session_assets_enabled toggle failed:", e.message);
    deliverPluginRequest(wc, requestId, { ok: false, error: e.message });
  }
}
async function setInsightsEntryEnabled(enabled, wc, requestId) {
  try {
    const { updateConfig } = pluginUpdaterModule();
    await updateConfig(HERE, { insights_entry_enabled: enabled }, pythonArgv());
    invalidateCfgCache();
    broadcastPluginState();
    deliverPluginRequest(wc, requestId, { ok: true });
  } catch (e) {
    LOG("insights_entry_enabled toggle failed:", e.message);
    deliverPluginRequest(wc, requestId, { ok: false, error: e.message });
  }
}

/* 「ZCode 更新后自动重启一次以装载状态栏」开关（⚙ 面板，默认关——修复链「不替用户重启」
 * 是明文规则，显式 true 即豁免凭据；patch_install.py 的 second-jump 等待器直接读此键）。 */
async function setHealSecondJumpEnabled(enabled, wc, requestId) {
  try {
    const { updateConfig } = pluginUpdaterModule();
    await updateConfig(HERE, { heal_second_jump_enabled: enabled }, pythonArgv());
    invalidateCfgCache();
    broadcastPluginState();
    deliverPluginRequest(wc, requestId, { ok: true });
  } catch (e) {
    LOG("heal_second_jump_enabled toggle failed:", e.message);
    deliverPluginRequest(wc, requestId, { ok: false, error: e.message });
  }
}

module.exports = { id: "settings", abi: 1, dependencies: [], stateVersion: 1,
  create() {
    return {
      activate() { },
      health() {   // 自检拿真逻辑说话：自动重置卡的白名单是「渲染端补丁能写进 config.json 的全部入口」——只认这五个自有键；
        try {      // 已用额度门槛与界面校验 / 输入框下限 / 引擎归一化四层同值（下限 50）。候选坏了宁可不上线
          const expected = ["enabled", "min_used_percent", "max_card_expire_min", "expire_gate_mode", "cooldown_min", "high_water_poll_sec"];
          const own = Object.keys(AUTO_RESET_CARD_KEYS);
          if (own.length !== expected.length || expected.some((k) => !Object.prototype.hasOwnProperty.call(AUTO_RESET_CARD_KEYS, k))) return { ok: false, detail: "auto-reset whitelist out of order" };
          if (AUTO_RESET_CARD_KEYS.enabled !== "bool" || AUTO_RESET_CARD_KEYS.min_used_percent[0] !== 50 || AUTO_RESET_CARD_KEYS.min_used_percent[1] !== 100) return { ok: false, detail: "auto-reset thresholds out of order" };
          return typeof pythonArgv === "function" && typeof pluginUpdaterModule === "function" ? { ok: true } : { ok: false, detail: "settings wiring missing" };
        } catch (e) { return { ok: false, detail: "settings wiring missing" }; }
      },
      quiesce() { return scope.idle(); },   // 排水：经路由受理的配置写；时限与超时策略由监督核按组登记——超时推迟换代，不在写盘中途切换
      api: { setAnswerRateLine, setRestartNotice, setResetBadgeEnabled, setAutoResetCardPrefs, setSessionAssetsEnabled, setInsightsEntryEnabled, setHealSecondJumpEnabled },
    };
  },
};
