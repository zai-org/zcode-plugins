// v5 协议状态与集合检查器纯函数模块（无 DOM、无 Node 依赖，供页面与单测共用）。

const COLLECTION_PRIORITY = ["queue", "works", "interactions", "rows"];

/** 把任意 v5 值压成单行简短摘要，便于在列表里扫读 */
export function previewValue(value, maxLen = 72) {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  const kind = typeof value;
  if (kind === "boolean" || kind === "number") return String(value);
  if (kind === "string") {
    const flat = value.replace(/\s+/g, " ").trim();
    return flat.length > maxLen ? `"${flat.slice(0, maxLen - 3)}…"` : `"${flat}"`;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return `[${value.length}]`;
  }
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return "{}";
  const parts = [];
  for (const [k, v] of entries.slice(0, 4)) {
    const inner =
      v === null
        ? "null"
        : typeof v === "string"
          ? v.length > 24
            ? `${v.slice(0, 23)}…`
            : v
          : typeof v === "number" || typeof v === "boolean"
            ? String(v)
            : Array.isArray(v)
              ? `[${v.length}]`
              : "{…}";
    parts.push(`${k}: ${inner}`);
  }
  const suffix = entries.length > 4 ? `, +${entries.length - 4}` : "";
  const text = `{ ${parts.join(", ")}${suffix} }`;
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}

function safeJson(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function itemKey(item, index) {
  if (item && typeof item === "object" && typeof item.id === "string" && item.id.length > 0) return item.id;
  return `#${index}`;
}

function itemChanged(a, b) {
  if (a === b) return false;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return true;
  if (a.v !== b.v || a.status !== b.status || a.state !== b.state) return true;
  if ((a.text?.length ?? 0) !== (b.text?.length ?? 0)) return true;
  if ((a.inputText?.length ?? 0) !== (b.inputText?.length ?? 0)) return true;
  return safeJson(a) !== safeJson(b);
}

/**
 * 汇总当前会话的 v5 state 与 collections，供 v5 协议检查器顶栏摘要、State 树与 Collections 视图使用。
 */
export function summarizeV5State(state = {}, collections = {}) {
  const s = state && typeof state === "object" ? state : {};
  const c = collections && typeof collections === "object" ? collections : {};

  const control = s.control ?? {};
  const config = s.config ?? {};
  const admission = s.admission ?? null;
  const hookAdmission = s.hookAdmission ?? null;
  const mcpAdmission = s.mcpAdmission ?? null;
  const queuePolicy = s.queuePolicy ?? null;
  const rowsWindow = s.rowsWindow ?? null;
  const directory = s.directory ?? null;

  const queueItems = Array.isArray(c.queue) ? c.queue : [];
  const workItems = Array.isArray(c.works) ? c.works : [];
  const interactionItems = Array.isArray(c.interactions) ? c.interactions : [];
  const rowItems = Array.isArray(c.rows) ? c.rows : [];

  const runningWorks = workItems.filter((w) => w?.status === "running" || w?.state === "running").length;

  const stateKeys = Object.keys(s)
    .filter((key) => s[key] !== undefined)
    .sort((a, b) => a.localeCompare(b))
    .map((key) => {
      const value = s[key];
      const serialized = safeJson(value);
      return {
        key,
        value,
        preview: previewValue(value, 84),
        bytes: serialized ? serialized.length : 0,
      };
    });

  const colNameSet = new Set([...COLLECTION_PRIORITY, ...Object.keys(c)]);
  const colList = [...colNameSet]
    .filter((name) => Array.isArray(c[name]) || COLLECTION_PRIORITY.includes(name))
    .sort((a, b) => {
      const ia = COLLECTION_PRIORITY.indexOf(a);
      const ib = COLLECTION_PRIORITY.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    })
    .map((name) => {
      const items = Array.isArray(c[name]) ? c[name] : [];
      return { name, items, count: items.length };
    });

  return {
    control: {
      phase: control.phase ?? null,
      live: typeof control.live === "boolean" ? control.live : null,
      lastOutcome: control.lastOutcome ?? null,
      activeWorks: Array.isArray(control.activeWorks) ? control.activeWorks.length : 0,
      retrying: Boolean(control.apiRetry),
      hasError: Boolean(control.lastError),
    },
    config: {
      provider: config.provider ?? null,
      model: config.model ?? null,
      mode: config.mode ?? null,
      planEnabled: typeof config.planEnabled === "boolean" ? config.planEnabled : null,
      thought: config.thought ?? null,
    },
    admission,
    hookAdmission,
    mcpAdmission,
    queue: {
      autoDrain: typeof queuePolicy?.autoDrain === "boolean" ? queuePolicy.autoDrain : null,
      holdReason: queuePolicy?.reason ?? null,
      count: queueItems.length,
    },
    works: {
      total: workItems.length,
      running: runningWorks,
    },
    interactions: {
      count: interactionItems.length,
    },
    rows: {
      loaded: rowItems.length,
      hasMore: typeof rowsWindow?.hasMore === "boolean" ? rowsWindow.hasMore : null,
    },
    flags: {
      openElsewhere: Boolean(s.openElsewhere),
      pluginReloadWaiting: Boolean(s.pluginReloadWaiting),
      workflow: s.workflow ?? null,
      notices: Array.isArray(s.notices) ? s.notices.length : 0,
    },
    directory,
    stateKeys,
    collections: colList,
  };
}

/**
 * 对比前后两帧 v5 视图（{ state, collections }），产出变更条目；无实质变化时返回 null。
 */
export function diffV5View(prevView, nextView, atMs = Date.now()) {
  if (!nextView || nextView.status === "failed") return null;
  const nextState = nextView.state ?? {};
  const nextCols = nextView.collections ?? {};

  if (!prevView) {
    const colCounts = {};
    for (const [name, list] of Object.entries(nextCols)) {
      if (Array.isArray(list)) colCounts[name] = list.length;
    }
    return {
      atMs,
      initial: true,
      changes: [
        {
          kind: "snapshot",
          key: "session",
          op: "snapshot",
          summary: `${Object.keys(nextState).length} state · ${Object.entries(colCounts)
            .map(([k, n]) => `${k}:${n}`)
            .join(" ")}`,
          after: { stateKeys: Object.keys(nextState).sort(), collections: colCounts },
        },
      ],
    };
  }

  const prevState = prevView.state ?? {};
  const prevCols = prevView.collections ?? {};
  const changes = [];

  const allKeys = new Set([...Object.keys(prevState), ...Object.keys(nextState)]);
  for (const key of [...allKeys].sort((a, b) => a.localeCompare(b))) {
    const hasPrev = key in prevState && prevState[key] !== undefined;
    const hasNext = key in nextState && nextState[key] !== undefined;
    if (!hasPrev && hasNext) {
      changes.push({
        kind: "state",
        key,
        op: "added",
        before: undefined,
        after: nextState[key],
        summary: `+ ${previewValue(nextState[key], 72)}`,
      });
    } else if (hasPrev && !hasNext) {
      changes.push({
        kind: "state",
        key,
        op: "removed",
        before: prevState[key],
        after: undefined,
        summary: `− ${previewValue(prevState[key], 72)}`,
      });
    } else if (prevState[key] !== nextState[key] && safeJson(prevState[key]) !== safeJson(nextState[key])) {
      changes.push({
        kind: "state",
        key,
        op: "changed",
        before: prevState[key],
        after: nextState[key],
        summary: `${previewValue(prevState[key], 40)} → ${previewValue(nextState[key], 40)}`,
      });
    }
  }

  const allCols = new Set([...Object.keys(prevCols), ...Object.keys(nextCols)]);
  for (const col of [...allCols].sort((a, b) => a.localeCompare(b))) {
    const beforeList = Array.isArray(prevCols[col]) ? prevCols[col] : [];
    const afterList = Array.isArray(nextCols[col]) ? nextCols[col] : [];
    if (beforeList === afterList) continue;

    const beforeMap = new Map(beforeList.map((item, i) => [itemKey(item, i), item]));
    const afterMap = new Map(afterList.map((item, i) => [itemKey(item, i), item]));
    const added = [];
    const removed = [];
    const updated = [];
    for (const [id, item] of afterMap) {
      if (!beforeMap.has(id)) added.push(id);
      else if (itemChanged(beforeMap.get(id), item)) updated.push(id);
    }
    for (const id of beforeMap.keys()) {
      if (!afterMap.has(id)) removed.push(id);
    }
    if (added.length + removed.length + updated.length > 0) {
      const parts = [];
      if (added.length) parts.push(`+${added.length}`);
      if (updated.length) parts.push(`~${updated.length}`);
      if (removed.length) parts.push(`−${removed.length}`);
      changes.push({
        kind: "collection",
        key: col,
        op: "changed",
        added,
        removed,
        updated,
        countBefore: beforeList.length,
        countAfter: afterList.length,
        summary: `${parts.join(" ")} (${afterList.length})`,
      });
    }
  }

  if (changes.length === 0) return null;
  return { atMs, initial: false, changes };
}

/** 按关键词过滤 state 键列表（匹配键名、摘要或 JSON 内容） */
export function filterV5StateKeys(stateKeys, rawQuery) {
  const q = String(rawQuery ?? "").trim().toLowerCase();
  if (!q) return stateKeys;
  return stateKeys.filter(
    (entry) =>
      entry.key.toLowerCase().includes(q) ||
      entry.preview.toLowerCase().includes(q) ||
      safeJson(entry.value).toLowerCase().includes(q),
  );
}
