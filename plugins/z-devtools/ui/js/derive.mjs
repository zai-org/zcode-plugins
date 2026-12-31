// 纯函数：状态条、两份分项的差分、缓存诊断。没有状态、不碰 ctx、不用 Node 的模块：扩展（lib/devtools.mjs）与页面共用这一份（页面只能读 ui/ 下的文件）。

/** 状态条：窗口占用 ≥ 它时语义色是 warning */
export const CTX_WARNING_PERCENT = 80;
/** 缓存骤降：上一步至少这么高，这一步比它低这么多 */
export const DROP_FROM_RATE = 0.5;
export const DROP_BY = 0.3;
/** 两步之间空闲超过它：提示缓存常见的有效期 */
export const IDLE_LIMIT_MS = 5 * 60 * 1000;
/** 状态条文字与悬停说明的上限（契约里 text 至多 80 字符、tooltip 至多 200 字符） */
const SLOT_TEXT_MAX = 80;
const SLOT_TOOLTIP_MAX = 200;

/** 输入框底部插槽定义：唯一事实源（顺序与清单 id 字典序一致） */
export const FOOTER_SLOTS = Object.freeze([
  { key: "context", slotId: "footer-01-ctx", configKey: "footer_show_context", defaultEnabled: true },
  { key: "tps", slotId: "footer-02-tps", configKey: "footer_show_tps", defaultEnabled: true },
  { key: "cache", slotId: "footer-03-cache", configKey: "footer_show_cache", defaultEnabled: true },
  { key: "ttft", slotId: "footer-04-ttft", configKey: "footer_show_ttft", defaultEnabled: false },
  { key: "activity", slotId: "footer-05-activity", configKey: "footer_show_activity", defaultEnabled: false },
]);

export const DEFAULT_FOOTER_SETTINGS = Object.freeze(
  Object.fromEntries(FOOTER_SLOTS.map((item) => [item.key, item.defaultEnabled])),
);

/** 将 userConfig 键值规范化为各底部插槽的显示开关；不合法的项回退缺省并记入 problems */
export function footerSettingsFrom(values = {}) {
  const settings = { ...DEFAULT_FOOTER_SETTINGS };
  const problems = [];
  const source = values && typeof values === "object" ? values : {};
  for (const item of FOOTER_SLOTS) {
    const raw = source[item.configKey];
    if (raw === undefined || raw === "") continue;
    if (typeof raw === "boolean") settings[item.key] = raw;
    else if (raw === "true" || raw === "false") settings[item.key] = raw === "true";
    else problems.push(`${item.configKey} must be a boolean`);
  }
  return { settings, problems };
}

function clip(text, max) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** 首字延迟紧凑格式：420ms / 7.1s / 1m05s */
function formatTtft(ms) {
  if (ms < 0) return "0ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const tenths = Math.round(ms / 100) / 10;
  if (tenths < 60) return `${tenths.toFixed(1)}s`;
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m${String(seconds).padStart(2, "0")}s`;
}

/** 分项里会改变提示词前缀的明细（工具定义、提示词段、规则、skill、agent）；消息与工具结果每步都长，不算 */
const DEFINITION_LISTS = {
  promptSections: (item) => item.name,
  systemTools: (item) => item.name,
  deferredTools: (item) => item.name,
  mcpTools: (item) => `${item.server}/${item.name}`,
  memoryFiles: (item) => item.path,
  skills: (item) => (item.plugin ? `${item.plugin}:${item.name}` : item.name),
  agents: (item) => item.agentType,
};
const GROWING_LISTS = {
  messages: (item) => item.kind,
  toolResults: (item) => item.tool,
};
export const DETAIL_LISTS = { ...DEFINITION_LISTS, ...GROWING_LISTS };

/** 正在跑的工具：最后一个 running 的 toolCall 行 */
function runningTool(rows) {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i];
    if (row.kind === "toolCall" && row.status === "running") return row.toolName || "tool";
  }
  return null;
}

/** 从 watch 与最近一步抽出底部插槽和页面头摘要共用的原始事实 */
function extractStatusFacts(view, step, { idle = false } = {}) {
  const state = view?.status === "live" ? (view.state ?? {}) : {};
  const collections = view?.status === "live" ? (view.collections ?? {}) : {};
  const window = state.usage?.contextWindow ?? null;
  const percent = window && window.max > 0 ? Math.round((window.used / window.max) * 100) : null;
  const tps = typeof step?.tps === "number" && Number.isFinite(step.tps) ? step.tps : null;
  const cacheHitRate = typeof step?.cacheHitRate === "number" && Number.isFinite(step.cacheHitRate) ? step.cacheHitRate : null;
  const ttftMs = typeof step?.ttftMs === "number" && Number.isFinite(step.ttftMs) ? step.ttftMs : null;
  const control = state.control ?? {};
  let activity = null;
  if (!idle) {
    const interactions = collections.interactions ?? [];
    if (control.apiRetry) activity = `retry ${control.apiRetry.attempt}/${control.apiRetry.max}`;
    else if (interactions.length > 0)
      activity = interactions[0].kind === "permission" ? "approval" : interactions[0].kind === "question" ? "question" : interactions[0].kind;
    else if (control.phase === "running") {
      const tool = runningTool(collections.rows ?? []);
      activity = tool ? `▶ ${tool}` : "generating";
    } else if (control.phase === "error") activity = "error";
  }
  return { window, percent, tps, cacheHitRate, ttftMs, control, activity, idle };
}

/**
 * 合并状态摘要（用于页面顶栏与诊断包导出）。view 是扩展对这个会话的 watch，step 是最近一步。
 * idle 为真时不写活动（会话不再跟踪了，活动会过时）。没有任何数据时回 null。
 */
export function statusOf(view, step, { idle = false } = {}) {
  const { window, percent, tps, cacheHitRate, control, activity } = extractStatusFacts(view, step, { idle });
  const parts = [];
  if (percent !== null) parts.push(`ctx ${percent}%`);
  if (tps !== null) parts.push(`${Math.round(tps)} tok/s`);
  if (cacheHitRate !== null) parts.push(`cache ${Math.round(cacheHitRate * 100)}%`);
  if (activity) parts.push(activity);
  if (parts.length === 0) return null;
  const tone =
    control.phase === "error" && !idle
      ? "danger"
      : (percent !== null && percent >= CTX_WARNING_PERCENT) || (control.apiRetry && !idle)
        ? "warning"
        : null;
  const tips = ["Z DevTools"];
  if (window) tips.push(`context ${window.used}/${window.max}${window.autoCompactThreshold ? `, compacts at ${window.autoCompactThreshold}` : ""}`);
  if (step) tips.push(`step ${step.seq + 1}: TTFT ${step.ttftMs ?? "—"} ms, ${step.outputTokens} out`);
  tips.push("click to open");
  return {
    text: clip(parts.join(" · "), SLOT_TEXT_MAX),
    tone,
    tooltip: clip(tips.join(" · "), SLOT_TOOLTIP_MAX),
  };
}

/**
 * 输入框底部各独立插槽的值映射（slotId → SlotValue | null）。
 * 某项在设置里关闭或当前没有数据时返回 null，由扩展调用 slots.set(slotId, null, { session }) 清除。
 * 文字只用简短英文缩写与符号：扩展不知道 App 语言。
 */
export function footerSlotsOf(view, step, { idle = false, settings = DEFAULT_FOOTER_SETTINGS } = {}) {
  const { window, percent, tps, cacheHitRate, ttftMs, control, activity } = extractStatusFacts(view, step, { idle });
  const show = { ...DEFAULT_FOOTER_SETTINGS, ...settings };

  const contextValue =
    show.context && percent !== null
      ? {
          text: clip(`ctx ${percent}%`, SLOT_TEXT_MAX),
          tone: percent >= CTX_WARNING_PERCENT ? "warning" : null,
          tooltip: clip(
            `Z DevTools · context ${window.used}/${window.max}${window.autoCompactThreshold ? `, compacts at ${window.autoCompactThreshold}` : ""} · click to open`,
            SLOT_TOOLTIP_MAX,
          ),
        }
      : null;

  const tpsValue =
    show.tps && tps !== null
      ? {
          text: clip(`${Math.round(tps)} tok/s`, SLOT_TEXT_MAX),
          tone: null,
          tooltip: clip(
            `Z DevTools · step ${step.seq + 1}: ${Math.round(tps)} tok/s, ${step.outputTokens ?? 0} out${ttftMs !== null ? `, TTFT ${Math.round(ttftMs)} ms` : ""} · click to open`,
            SLOT_TOOLTIP_MAX,
          ),
        }
      : null;

  const cacheValue =
    show.cache && cacheHitRate !== null
      ? {
          text: clip(`cache ${Math.round(cacheHitRate * 100)}%`, SLOT_TEXT_MAX),
          tone: null,
          tooltip: clip(
            `Z DevTools · step ${step.seq + 1}: cache ${Math.round(cacheHitRate * 100)}% (read ${step.cacheReadTokens ?? 0}, write ${step.cacheCreationTokens ?? 0}, in ${step.inputTokens ?? 0}) · click to open`,
            SLOT_TOOLTIP_MAX,
          ),
        }
      : null;

  const ttftValue =
    show.ttft && ttftMs !== null
      ? {
          text: clip(`TTFT ${formatTtft(ttftMs)}`, SLOT_TEXT_MAX),
          tone: null,
          tooltip: clip(
            `Z DevTools · step ${step.seq + 1}: TTFT ${Math.round(ttftMs)} ms, ${step.outputTokens ?? 0} out · click to open`,
            SLOT_TOOLTIP_MAX,
          ),
        }
      : null;

  let activityValue = null;
  if (show.activity && activity) {
    const tone = control.phase === "error" ? "danger" : control.apiRetry ? "warning" : null;
    let detail = `activity: ${activity}`;
    if (control.apiRetry) {
      detail = `retrying ${control.apiRetry.attempt}/${control.apiRetry.max}${control.apiRetry.reason ? `: ${control.apiRetry.reason}` : ""}`;
    } else if (control.phase === "error" && control.lastError) {
      const code = control.lastError.code ? ` (${control.lastError.code})` : "";
      const message = control.lastError.message ? `: ${control.lastError.message}` : "";
      detail = `error${code}${message}`;
    }
    activityValue = {
      text: clip(activity, SLOT_TEXT_MAX),
      tone,
      tooltip: clip(`Z DevTools · ${detail} · click to open`, SLOT_TOOLTIP_MAX),
    };
  }

  return {
    "footer-01-ctx": contextValue,
    "footer-02-tps": tpsValue,
    "footer-03-cache": cacheValue,
    "footer-04-ttft": ttftValue,
    "footer-05-activity": activityValue,
  };
}

export function sameStatus(a, b) {
  if (!a || !b) return !a && !b;
  return (a.text ?? null) === (b.text ?? null) && (a.tone ?? null) === (b.tone ?? null) && (a.tooltip ?? null) === (b.tooltip ?? null);
}

/**
 * 会话累计平均缓存命中率与缓存读累计（与 ZCode 服务端 RequestStats::cache_hit_rate 口径一致）：
 * - session.usage 顶层的 cacheReadTokens / cacheCreationTokens 对主循环（main_turn / subagent / workflow_child）刻意跳过，
 *   因此优先读 totals.requestStats（其中 inputTokens 已含缓存读与缓存写）；
 * - 若 requestStats 不可用，依次回退到实时状态 state.usage.cacheHit.hitRate、旧版顶层 totals、以及内存中的 steps 累计。
 */
export function sessionCacheSummary(totals, { liveState = null, steps = [] } = {}) {
  const rs = totals?.requestStats;
  const topCacheRead =
    typeof totals?.cacheReadTokens === "number" && Number.isFinite(totals.cacheReadTokens) ? totals.cacheReadTokens : 0;
  const topCacheWrite =
    typeof totals?.cacheCreationTokens === "number" && Number.isFinite(totals.cacheCreationTokens)
      ? totals.cacheCreationTokens
      : 0;
  const topInput = typeof totals?.inputTokens === "number" && Number.isFinite(totals.inputTokens) ? totals.inputTokens : 0;

  // totals.requestStats 统计主循环完成请求，顶层 totals.cacheReadTokens 仅统计旁路请求，两者互斥。
  const rsCacheRead =
    typeof rs?.cacheReadTokens === "number" && Number.isFinite(rs.cacheReadTokens) ? rs.cacheReadTokens : 0;
  const cacheReadTokens = rs ? rsCacheRead + topCacheRead : topCacheRead;

  if (rs && typeof rs.requests === "number" && rs.requests > 0) {
    const hitRate =
      !rs.unknownCacheUsage && typeof rs.inputTokens === "number" && rs.inputTokens > 0
        ? rs.cacheReadTokens / rs.inputTokens
        : null;
    return { hitRate, cacheReadTokens };
  }

  const liveHit = liveState?.usage?.cacheHit?.hitRate;
  if (typeof liveHit === "number" && Number.isFinite(liveHit)) {
    return { hitRate: liveHit, cacheReadTokens };
  }

  // 兼容旧版服务端或未提供 requestStats 的响应：顶层确有缓存读/写时才用顶层比例，避免把跳过主循环的 0 误算成 0%
  const topPrompt = topInput + topCacheRead + topCacheWrite;
  if (!rs && (topCacheRead > 0 || topCacheWrite > 0) && topPrompt > 0) {
    return { hitRate: topCacheRead / topPrompt, cacheReadTokens };
  }

  let stepRead = 0;
  let stepPrompt = 0;
  for (const step of steps ?? []) {
    const cr =
      typeof step?.cacheReadTokens === "number" && Number.isFinite(step.cacheReadTokens) ? step.cacheReadTokens : 0;
    const cw =
      typeof step?.cacheCreationTokens === "number" && Number.isFinite(step.cacheCreationTokens)
        ? step.cacheCreationTokens
        : 0;
    const inp = typeof step?.inputTokens === "number" && Number.isFinite(step.inputTokens) ? step.inputTokens : 0;
    stepRead += cr;
    stepPrompt += inp + cr + cw;
  }
  if (stepPrompt > 0) {
    return {
      hitRate: stepRead / stepPrompt,
      cacheReadTokens: cacheReadTokens > 0 ? cacheReadTokens : stepRead,
    };
  }

  if (!rs && topPrompt > 0) {
    return { hitRate: topCacheRead / topPrompt, cacheReadTokens };
  }

  return { hitRate: null, cacheReadTokens };
}

function diffList(before, after, keyOf) {
  const old = new Map((before ?? []).map((item) => [keyOf(item), item.tokens]));
  const now = new Map((after ?? []).map((item) => [keyOf(item), item.tokens]));
  const added = [];
  const removed = [];
  const changed = [];
  for (const [id, tokens] of now) {
    if (!old.has(id)) added.push({ id, tokens });
    else if (old.get(id) !== tokens) changed.push({ id, before: old.get(id), after: tokens });
  }
  for (const [id, tokens] of old) if (!now.has(id)) removed.push({ id, tokens });
  return { added, removed, changed };
}

/** 两份 contextUsage 的差：总量、每一类、每一份明细（多了、少了、token 变了） */
export function contextDiff(before, after) {
  if (!before || !after) return null;
  const old = new Map(before.categories.map((item) => [item.name, item.tokens]));
  const categories = after.categories
    .map((item) => ({ name: item.name, before: old.get(item.name) ?? 0, after: item.tokens }))
    .concat(before.categories.filter((item) => !after.categories.some((next) => next.name === item.name)).map((item) => ({ name: item.name, before: item.tokens, after: 0 })))
    .map((item) => ({ ...item, delta: item.after - item.before }))
    .filter((item) => item.delta !== 0);
  const lists = {};
  for (const [name, keyOf] of Object.entries(DETAIL_LISTS)) {
    const diff = diffList(before[name], after[name], keyOf);
    if (diff.added.length + diff.removed.length + diff.changed.length > 0) lists[name] = diff;
  }
  return {
    total: after.totalTokens - before.totalTokens,
    model: before.model === after.model ? null : { before: before.model, after: after.model },
    categories,
    lists,
    /** 会改变提示词前缀的那几份明细变了哪些 */
    definitions: Object.keys(lists).filter((name) => name in DEFINITION_LISTS),
  };
}

/**
 * 缓存诊断：命中率骤降的每一步，列出「可能原因」（是推断）。
 * steps 按 seq 排；snapshots 是 [{ seq, usage }]（seq 是哪一步之后问的）；changes 是 [{ at, kind: model|mode|compaction, before, after }]
 */
export function diagnoseCache(steps, snapshots, changes) {
  const findings = [];
  for (let i = 1; i < steps.length; i += 1) {
    const prev = steps[i - 1];
    const cur = steps[i];
    if (typeof prev.cacheHitRate !== "number" || typeof cur.cacheHitRate !== "number") continue;
    if (prev.cacheHitRate < DROP_FROM_RATE || cur.cacheHitRate > prev.cacheHitRate - DROP_BY) continue;
    const reasons = [];
    if (cur.afterCompaction) reasons.push({ kind: "compaction" });
    const idleMs = cur.startedAtMs - (prev.startedAtMs + prev.durationMs);
    if (idleMs > IDLE_LIMIT_MS) reasons.push({ kind: "idle", minutes: Math.round(idleMs / 60_000) });
    for (const change of changes) {
      if (change.at <= prev.startedAtMs || change.at > cur.startedAtMs) continue;
      if (change.kind === "compaction" && cur.afterCompaction) continue;
      reasons.push({ kind: change.kind, before: change.before ?? null, after: change.after ?? null });
    }
    // 上一步的请求 ≈ 它之前那一步之后的分项；这一步的请求 ≈ 上一步之后的分项。两份的定义类明细不同，前缀就变了
    const before = [...snapshots].reverse().find((item) => item.seq < prev.seq);
    const after = [...snapshots].reverse().find((item) => item.seq >= prev.seq && item.seq < cur.seq);
    if (before && after) {
      const diff = contextDiff(before.usage, after.usage);
      if (diff?.definitions.length) reasons.push({ kind: "definitions", lists: diff.definitions.map((name) => ({ name, ...diff.lists[name] })) });
    }
    if (reasons.length === 0) reasons.push({ kind: before && after ? "unknown" : "noSnapshots" });
    findings.push({ seq: cur.seq, turn: cur.turn ?? null, prevRate: prev.cacheHitRate, rate: cur.cacheHitRate, reasons });
  }
  return findings;
}
