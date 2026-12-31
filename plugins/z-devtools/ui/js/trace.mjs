// Trace Waterfall 纯函数数据模型：无 DOM、无 Node 依赖，供页面与单测共用。
//
// 融合两条数据源（按优先级自动升级，旧 Server 无 telemetrySpans 时平滑降级）：
//   1. Phase 2 遥测 Span（extensions/telemetry，ctx.telemetry.spans）：主线程与全部子代理/孙代理的 step（含 segments）、
//      attempt（失败/重试）、tool（带 messageId）、interaction（审批等待）、compaction（压缩时长）、subagent、turn。
//   2. 会话行（rows 与按需加载的 childRowsBySession）+ extensions/context.steps：补充进行中（running）的实时行、
//      工具输入/错误/workId、Hook 及 executions、子代理标题与摘要、模型思考/正文文本预览，以及历史冷会话的回退展示。

const FAILED_TOOL = new Set(["error", "denied", "cancelled"]);
const SUBAGENT_COLORS = ["blue", "purple", "orange", "green"];
const TICK_STEPS = [25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000];

/** 紧凑时长：420ms / 3.6s / 17s / 2m 05s */
export function formatDuration(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m ${String(s).padStart(2, "0")}s`;
}

/** 紧凑 token 数：850 / 12.4k / 1.2M */
export function formatTokens(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return "—";
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

/** 标尺刻度：根据总时长自动选 4–7 条整齐的刻度线 */
export function computeTicks(totalMs) {
  const safe = Math.max(Number(totalMs) || 0, 1);
  const target = safe / 5;
  const step = TICK_STEPS.find((s) => s >= target) ?? Math.ceil(target / 60_000) * 60_000;
  const maxTick = Math.max(step, Math.ceil(safe / step) * step);
  const ticks = [];
  for (let ms = 0; ms <= maxTick; ms += step) {
    ticks.push({ ms, ratio: ms / maxTick, label: ms === 0 ? "0s" : formatDuration(ms) });
  }
  return { scaleMs: maxTick, ticks };
}

function isErrorStatus(status) {
  return status === "error" || status === "failed" || status === "denied" || status === "blocked";
}

function clampEnd(start, end) {
  return typeof end === "number" && Number.isFinite(end) ? Math.max(start, end) : start;
}

function snippet(text, max = 96) {
  if (typeof text !== "string") return "";
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function turnPromptOf(turnId, rows) {
  const row = rows.find((item) => item.kind === "userInput" && item.turnId === turnId);
  return row?.text ? snippet(row.text, 72) : "";
}

/**
 * 构建完整 Trace Waterfall 模型。
 * @param {{
 *   sessionId: string,
 *   rows?: any[],
 *   steps?: any[],
 *   telemetrySpans?: any[],
 *   childRowsBySession?: Map<string, any[]> | Record<string, any[]>,
 *   now?: number,
 *   scopeTurnId?: string | null,
 * }} input
 */
export function buildTraceModel({
  sessionId,
  rows = [],
  steps = [],
  telemetrySpans = [],
  childRowsBySession = new Map(),
  now = Date.now(),
  scopeTurnId = null,
}) {
  const childRowsMap =
    childRowsBySession instanceof Map
      ? childRowsBySession
      : new Map(Object.entries(childRowsBySession ?? {}));

  const allSessionRows = new Map();
  allSessionRows.set(sessionId, rows);
  for (const [sid, list] of childRowsMap) allSessionRows.set(sid, list ?? []);

  // 按 assistantResponseId 索引每个会话里的文本与思考预览（用于 LLM Span Popover）
  const responsePreviews = new Map();
  for (const [sid, list] of allSessionRows) {
    for (const row of list) {
      if (!row.assistantResponseId) continue;
      if (row.kind !== "assistantText" && row.kind !== "reasoning") continue;
      const key = `${sid}:${row.assistantResponseId}`;
      const entry = responsePreviews.get(key) ?? { text: "", reasoning: "" };
      if (row.kind === "assistantText" && row.text) entry.text = entry.text ? `${entry.text}\n${row.text}` : row.text;
      if (row.kind === "reasoning" && row.text) entry.reasoning = entry.reasoning ? `${entry.reasoning}\n${row.text}` : row.text;
      responsePreviews.set(key, entry);
    }
  }

  // 1. 收集可选回合清单（来自主会话 turnHeader 行 + 主会话遥测 turn span）
  const turnRows = rows.filter((r) => r.kind === "turnHeader");
  const telemetryTurns = telemetrySpans.filter((s) => s.kind === "turn" && (!s.session || s.session === sessionId));
  const turnMap = new Map();

  for (const row of turnRows) {
    const id = row.turnId || row.id;
    turnMap.set(id, {
      turnId: id,
      row,
      span: null,
      startedAt: typeof row.startedAt === "number" ? row.startedAt : typeof row.createdAt === "number" ? row.createdAt : null,
      endedAt: typeof row.endedAt === "number" ? row.endedAt : null,
      running: row.state === "running",
      status: row.state ?? "completed",
      prompt: turnPromptOf(id, rows),
    });
  }
  for (const span of telemetryTurns) {
    const id = span.turn || `turn-${span.seq}`;
    const existing = turnMap.get(id);
    if (existing) {
      existing.span = span;
      if (existing.startedAt === null) existing.startedAt = span.startedAtMs;
      if (existing.endedAt === null) existing.endedAt = span.endedAtMs;
    } else {
      turnMap.set(id, {
        turnId: id,
        row: null,
        span,
        startedAt: span.startedAtMs,
        endedAt: span.endedAtMs,
        running: false,
        status: span.status ?? "completed",
        prompt: "",
      });
    }
  }

  // 若尚未收到 turnHeader / turn span（例如仅授予 context.observe 或回合进行中），从已有遥测或上下文步合成虚拟回合
  if (turnMap.size === 0 && (telemetrySpans.length > 0 || steps.length > 0)) {
    const bucket = new Map();
    const touch = (turnKey, start, end) => {
      if (typeof start !== "number" || !Number.isFinite(start)) return;
      const cur = bucket.get(turnKey) ?? { start, end: clampEnd(start, end) };
      cur.start = Math.min(cur.start, start);
      cur.end = Math.max(cur.end, clampEnd(start, end));
      bucket.set(turnKey, cur);
    };
    for (const s of telemetrySpans) touch(s.turn || "live", s.startedAtMs, s.endedAtMs);
    for (const s of steps) touch(s.turn || "live", s.startedAtMs, s.startedAtMs + (s.durationMs ?? 0));
    for (const [id, range] of bucket) {
      turnMap.set(id, {
        turnId: id,
        row: null,
        span: null,
        startedAt: range.start,
        endedAt: range.end,
        running: false,
        status: "completed",
        prompt: "",
      });
    }
  }

  const allTurns = [...turnMap.values()]
    .filter((item) => typeof item.startedAt === "number")
    .sort((a, b) => a.startedAt - b.startedAt)
    .map((item, idx) => ({ ...item, index: idx + 1 }));

  const turnChoices = allTurns.map((item) => ({
    turnId: item.turnId,
    index: item.index,
    startedAt: item.startedAt,
    status: item.status,
    running: item.running,
    prompt: item.prompt,
  }));

  const activeTurns = scopeTurnId ? allTurns.filter((item) => item.turnId === scopeTurnId) : allTurns;

  // 如果连回合都没有但有零散遥测 span 或行，不崩溃，直接返回空模型
  if (activeTurns.length === 0) {
    return emptyModel(turnChoices, telemetrySpans.length > 0);
  }

  const activeTurnIds = new Set(activeTurns.map((item) => item.turnId));
  const minTurnStart = Math.min(...activeTurns.map((t) => t.startedAt));
  const maxTurnEnd = Math.max(
    ...activeTurns.map((t) => (typeof t.endedAt === "number" ? t.endedAt : t.running ? now : t.startedAt)),
  );

  // 当限定单回合/部分回合时，子代理/孙代理会话拥有各自独立的 turnId（不在父回合 activeTurnIds 中）。
  // 先从主会话行与 subagent span 递归算出属于当前作用域的子会话集合，再按归属过滤遥测 span。
  const inScopeChildSessions = new Set();
  const inScopeRootToolIds = new Set();
  if (scopeTurnId) {
    for (const row of rows) {
      if (row.turnId && !activeTurnIds.has(row.turnId)) continue;
      if (row.kind === "toolCall" && row.id) inScopeRootToolIds.add(row.id);
      if (row.kind === "subagent" && row.childSessionId) inScopeChildSessions.add(row.childSessionId);
    }
    const inTimeWindow = (span) => span.startedAtMs >= minTurnStart - 100 && span.startedAtMs <= maxTurnEnd + 100;
    let grew = true;
    while (grew) {
      grew = false;
      for (const span of telemetrySpans) {
        if (span.kind !== "subagent" || !span.childSession || inScopeChildSessions.has(span.childSession)) continue;
        const parentSid = span.parentSession ?? span.session;
        const inParent =
          parentSid === sessionId
            ? span.turn
              ? activeTurnIds.has(span.turn)
              : (span.toolUseId && inScopeRootToolIds.has(span.toolUseId)) || inTimeWindow(span)
            : inScopeChildSessions.has(parentSid);
        if (inParent) {
          inScopeChildSessions.add(span.childSession);
          grew = true;
        }
      }
      for (const sid of [...inScopeChildSessions]) {
        for (const row of childRowsMap.get(sid) ?? []) {
          if (row.kind === "subagent" && row.childSessionId && !inScopeChildSessions.has(row.childSessionId)) {
            inScopeChildSessions.add(row.childSessionId);
            grew = true;
          }
        }
      }
    }
  }

  // 判断一条遥测 span 是否属于当前作用域（主会话按 turnId/时间窗，子代理与孙代理按归属子会话）
  const inScopeSpan = (span) => {
    if (!scopeTurnId) return true;
    if (span.kind === "subagent" && span.childSession) return inScopeChildSessions.has(span.childSession);
    if (span.session && span.session !== sessionId) return inScopeChildSessions.has(span.session);
    if (span.turn) return activeTurnIds.has(span.turn);
    return span.startedAtMs >= minTurnStart - 100 && span.startedAtMs <= maxTurnEnd + 100;
  };
  const scopedTelemetry = telemetrySpans.filter(inScopeSpan);
  const hasTelemetrySteps = scopedTelemetry.some((s) => s.kind === "step");

  // 2. 按会话索引行与遥测数据
  const subagentColorMap = new Map();
  let colorCursor = 0;
  const colorOfSubagent = (key) => {
    if (!subagentColorMap.has(key)) {
      subagentColorMap.set(key, SUBAGENT_COLORS[colorCursor % SUBAGENT_COLORS.length]);
      colorCursor += 1;
    }
    return subagentColorMap.get(key);
  };

  // 子代理元信息：按 childSessionId（或 toolUseId）合并 rows 与 telemetrySpans
  const subagentsByChild = new Map();
  const subagentsByTool = new Map();

  for (const [parentSid, list] of allSessionRows) {
    for (const row of list) {
      if (row.kind !== "subagent") continue;
      if (parentSid === sessionId && scopeTurnId && row.turnId && !activeTurnIds.has(row.turnId)) continue;
      const key = row.childSessionId || `row:${row.id}`;
      const info = {
        key,
        childSessionId: row.childSessionId ?? null,
        parentSessionId: parentSid,
        parentToolCallId: row.parentToolCallId || null,
        turnId: row.turnId || null,
        subagentType: row.subagentType || "Subagent",
        summaryText: row.summaryText || "",
        status: row.status || "completed",
        backgrounded: Boolean(row.backgrounded),
        startedAt: typeof row.startedAt === "number" ? row.startedAt : typeof row.createdAt === "number" ? row.createdAt : null,
        endedAt: typeof row.endedAt === "number" ? row.endedAt : null,
        row,
        span: null,
        childLoaded: row.childSessionId ? childRowsMap.has(row.childSessionId) : true,
      };
      subagentsByChild.set(key, info);
      if (info.parentToolCallId) subagentsByTool.set(info.parentToolCallId, info);
    }
  }

  for (const span of scopedTelemetry) {
    if (span.kind !== "subagent") continue;
    const key = span.childSession || `span:${span.seq}`;
    const existing = subagentsByChild.get(key) ?? (span.toolUseId ? subagentsByTool.get(span.toolUseId) : null);
    if (existing) {
      existing.span = span;
      if (!existing.childSessionId && span.childSession) existing.childSessionId = span.childSession;
      if (!existing.parentSessionId && span.parentSession) existing.parentSessionId = span.parentSession;
      if (!existing.parentToolCallId && span.toolUseId) existing.parentToolCallId = span.toolUseId;
      if (existing.startedAt === null) existing.startedAt = span.startedAtMs;
      if (existing.endedAt === null) existing.endedAt = span.endedAtMs;
      if (span.background !== undefined) existing.backgrounded = Boolean(span.background);
      if (span.childSession && !subagentsByChild.has(span.childSession)) subagentsByChild.set(span.childSession, existing);
      if (span.toolUseId) subagentsByTool.set(span.toolUseId, existing);
    } else {
      const info = {
        key,
        childSessionId: span.childSession ?? null,
        parentSessionId: span.parentSession ?? span.session,
        parentToolCallId: span.toolUseId ?? null,
        turnId: span.turn ?? null,
        subagentType: "Subagent",
        summaryText: "",
        status: span.status ?? "completed",
        backgrounded: Boolean(span.background),
        startedAt: span.startedAtMs,
        endedAt: span.endedAtMs,
        row: null,
        span,
        childLoaded: span.childSession ? childRowsMap.has(span.childSession) : true,
      };
      subagentsByChild.set(key, info);
      if (info.parentToolCallId) subagentsByTool.set(info.parentToolCallId, info);
    }
  }

  // 如果子代理的 step 携带了 source name（agent_type，如 researcher/coder），补全子代理标题
  for (const span of scopedTelemetry) {
    if (span.kind === "step" && span.session !== sessionId && span.name) {
      const info = subagentsByChild.get(span.session);
      if (info && (!info.subagentType || info.subagentType === "Subagent")) info.subagentType = span.name;
    }
  }

  // 索引交互审批等待（按 toolUseId）与无锚点交互
  const interactionsByTool = new Map();
  const standaloneInteractions = [];
  for (const span of scopedTelemetry) {
    if (span.kind !== "interaction") continue;
    if (span.toolUseId) {
      const list = interactionsByTool.get(span.toolUseId) ?? [];
      list.push(span);
      interactionsByTool.set(span.toolUseId, list);
    } else {
      standaloneInteractions.push(span);
    }
  }

  // 索引 ModelAttemptEnded（按 messageId，并保留无 messageId 的旁路 attempt）
  const attemptsByMessage = new Map();
  const orphanAttempts = [];
  for (const span of scopedTelemetry) {
    if (span.kind !== "attempt") continue;
    if (span.messageId) {
      const list = attemptsByMessage.get(span.messageId) ?? [];
      list.push(span);
      attemptsByMessage.set(span.messageId, list);
    } else {
      orphanAttempts.push(span);
    }
  }

  // 构造单个会话（主会话或某个子代理会话）的节点列表
  const nodesById = new Map();
  const connectors = [];
  const stepNodeByMessage = new Map();
  const toolNodeByUseId = new Map();

  function register(node) {
    nodesById.set(node.id, node);
    return node;
  }

  // 工具节点构造：合并 rows 的 toolCall 与 telemetrySpans 的 tool
  function collectToolsFor(targetSid, turnFilter) {
    const merged = new Map();
    const sessionRows = allSessionRows.get(targetSid) ?? [];
    for (const row of sessionRows) {
      if (row.kind !== "toolCall") continue;
      if (turnFilter && row.turnId && !turnFilter(row.turnId)) continue;
      const start = typeof row.startedAt === "number" ? row.startedAt : typeof row.createdAt === "number" ? row.createdAt : null;
      if (start === null) continue;
      const running = row.status === "running" || row.status === "pendingApproval" || row.status === "inputStreaming";
      const end = typeof row.endedAt === "number" ? row.endedAt : running ? now : start;
      merged.set(row.id, {
        toolUseId: row.id,
        session: targetSid,
        turnId: row.turnId || null,
        messageId: row.assistantResponseId || null,
        toolName: row.toolName || "tool",
        status: row.status || "completed",
        running,
        startedAt: start,
        endedAt: clampEnd(start, end),
        input: row.input ?? row.inputText ?? null,
        error: row.error ?? null,
        errorCode: row.errorCode ?? null,
        workId: row.workId ?? null,
        outputBytes: null,
        row,
      });
    }
    for (const span of scopedTelemetry) {
      if (span.kind !== "tool" || span.session !== targetSid) continue;
      if (turnFilter && span.turn && !turnFilter(span.turn)) continue;
      const existing = span.toolUseId ? merged.get(span.toolUseId) : null;
      if (existing) {
        if (!existing.messageId && span.messageId) existing.messageId = span.messageId;
        if (!existing.turnId && span.turn) existing.turnId = span.turn;
        if (typeof span.outputBytes === "number") existing.outputBytes = span.outputBytes;
        // 若行未落盘时间而遥测有精确时间，优先用遥测起止
        if (existing.startedAt === existing.endedAt && span.endedAtMs > span.startedAtMs) {
          existing.startedAt = span.startedAtMs;
          existing.endedAt = span.endedAtMs;
        }
      } else {
        const key = span.toolUseId || `tool-span-${span.seq}`;
        merged.set(key, {
          toolUseId: span.toolUseId || key,
          session: targetSid,
          turnId: span.turn || null,
          messageId: span.messageId || null,
          toolName: span.name || "tool",
          status: span.status || "completed",
          running: false,
          startedAt: span.startedAtMs,
          endedAt: clampEnd(span.startedAtMs, span.endedAtMs),
          input: null,
          error: null,
          errorCode: null,
          workId: null,
          outputBytes: typeof span.outputBytes === "number" ? span.outputBytes : null,
          row: null,
        });
      }
    }
    return [...merged.values()].sort((a, b) => a.startedAt - b.startedAt);
  }

  // 收集某个会话里的 Hooks
  function collectHooksFor(targetSid, turnFilter) {
    const list = allSessionRows.get(targetSid) ?? [];
    return list
      .filter((row) => row.kind === "hookInvocation")
      .filter((row) => !turnFilter || !row.turnId || turnFilter(row.turnId))
      .filter((row) => typeof row.startedAt === "number" || typeof row.createdAt === "number")
      .map((row) => {
        const start = typeof row.startedAt === "number" ? row.startedAt : row.createdAt;
        const end =
          typeof row.endedAt === "number"
            ? row.endedAt
            : typeof row.durationMs === "number"
              ? start + row.durationMs
              : start;
        return {
          id: `hook:${targetSid}:${row.id}`,
          row,
          session: targetSid,
          turnId: row.turnId || null,
          anchorToolCallId: row.anchorToolCallId || null,
          startedAt: start,
          endedAt: clampEnd(start, end),
          failed: row.state === "failed" || row.state === "error" || row.state === "blocked",
        };
      })
      .sort((a, b) => a.startedAt - b.startedAt);
  }

  // 收集某个会话的 LLM Steps（遥测优先，主会话无遥测时回退 extensions/context.steps）
  function collectStepsFor(targetSid, turnFilter, turnBounds) {
    const fromTelemetry = scopedTelemetry
      .filter((s) => s.kind === "step" && s.session === targetSid)
      .filter((s) => {
        if (!turnFilter) return true;
        if (s.turn) return turnFilter(s.turn);
        return turnBounds ? s.startedAtMs >= turnBounds.start && s.startedAtMs <= turnBounds.end : true;
      })
      .sort((a, b) => a.startedAtMs - b.startedAtMs);

    if (fromTelemetry.length > 0 || (targetSid === sessionId && hasTelemetrySteps)) {
      return fromTelemetry.map((s, idx) => ({
        id: s.messageId ? `step:${s.messageId}` : `step:${targetSid}:${s.seq}`,
        seq: s.seq,
        index: idx + 1,
        session: targetSid,
        turnId: s.turn || null,
        messageId: s.messageId || null,
        source: s.source || (targetSid === sessionId ? "main_turn" : "subagent"),
        provider: s.provider || null,
        model: s.model || null,
        startedAt: s.startedAtMs,
        endedAt: clampEnd(s.startedAtMs, s.endedAtMs),
        ttftMs: typeof s.ttftMs === "number" ? s.ttftMs : null,
        firstContentMs: typeof s.firstContentMs === "number" ? s.firstContentMs : null,
        inputTokens: s.inputTokens ?? 0,
        outputTokens: s.outputTokens ?? 0,
        reasoningTokens: s.reasoningTokens ?? 0,
        cacheReadTokens: s.cacheReadTokens ?? 0,
        cacheCreationTokens: s.cacheCreationTokens ?? 0,
        toolCalls: s.toolCalls ?? 0,
        retries: s.retries ?? 0,
        status: s.status || "completed",
        errorCategory: s.errorCategory || null,
        detail: s.detail || null,
        segments: Array.isArray(s.segments) ? s.segments : null,
        fromTelemetry: true,
      }));
    }

    if (targetSid !== sessionId) return [];
    // 回退 Phase 1：extensions/context 的主线程步
    return steps
      .filter((step) => {
        if (!turnFilter) return true;
        if (step.turn) return turnFilter(step.turn);
        return turnBounds ? step.startedAtMs >= turnBounds.start && step.startedAtMs <= turnBounds.end : true;
      })
      .sort((a, b) => a.startedAtMs - b.startedAtMs)
      .map((step, idx) => ({
        id: `ctx-step:${step.seq}`,
        seq: step.seq,
        index: idx + 1,
        session: sessionId,
        turnId: step.turn || null,
        messageId: null,
        source: "main_turn",
        provider: null,
        model: null,
        startedAt: step.startedAtMs,
        endedAt: clampEnd(step.startedAtMs, step.startedAtMs + (step.durationMs ?? 0)),
        ttftMs: typeof step.ttftMs === "number" ? step.ttftMs : null,
        firstContentMs: null,
        inputTokens: step.inputTokens ?? 0,
        outputTokens: step.outputTokens ?? 0,
        reasoningTokens: 0,
        cacheReadTokens: step.cacheReadTokens ?? 0,
        cacheCreationTokens: step.cacheCreationTokens ?? 0,
        toolCalls: step.toolCalls ?? 0,
        retries: 0,
        status: step.status || "completed",
        errorCategory: null,
        detail: step.afterCompaction ? "after_compaction" : null,
        segments: null,
        fromTelemetry: false,
      }));
  }

  // 把一个 Hook 转成树节点（含多执行子项）
  function buildHookNode(hook, color) {
    const execs = Array.isArray(hook.row.executions) ? hook.row.executions : [];
    const execChildren = execs
      .filter((e) => typeof e.startedAt === "number")
      .map((e, i) =>
        register({
          id: `${hook.id}:exec:${e.hookRunId ?? i}`,
          kind: "hookExec",
          label: e.displayName || `Hook #${i + 1}`,
          sublabel: e.outcome || e.state || "",
          groupColor: color,
          session: hook.session,
          turnId: hook.turnId,
          startedAt: e.startedAt,
          endedAt: clampEnd(e.startedAt, e.endedAt ?? e.startedAt + (e.durationMs ?? 0)),
          running: false,
          failed: e.outcome === "failed" || e.outcome === "blocked" || e.outcome === "timed_out" || e.state === "failed",
          status: e.outcome || e.state || "completed",
          error: e.blockReason || null,
          metrics: { sourceKind: e.sourceKind, pluginName: e.pluginName, outcome: e.outcome },
          raw: e,
          children: [],
        }),
      );
    return register({
      id: hook.id,
      kind: "hook",
      label: hook.row.hookEventName || "Hook",
      sublabel: hook.row.lane || "",
      groupColor: color,
      session: hook.session,
      turnId: hook.turnId,
      startedAt: hook.startedAt,
      endedAt: hook.endedAt,
      running: false,
      failed: hook.failed,
      status: hook.row.state || "completed",
      metrics: { lane: hook.row.lane, hookCount: hook.row.hookCount ?? execs.length },
      raw: hook.row,
      children: execChildren.length > 1 ? execChildren : [],
    });
  }

  // 把一个 Step 转成树节点（若发生多次 attempt / 失败重试，把每次 attempt 挂为子节点并连线）
  function buildStepNode(step, color) {
    const promptTokens = step.inputTokens + step.cacheReadTokens + step.cacheCreationTokens;
    const cacheHitRate = promptTokens > 0 ? step.cacheReadTokens / promptTokens : null;
    const streamMs = step.ttftMs !== null ? Math.max(0, step.endedAt - step.startedAt - step.ttftMs) : 0;
    const tps = streamMs > 0 && step.outputTokens > 0 ? step.outputTokens / (streamMs / 1000) : null;
    const preview = step.messageId ? responsePreviews.get(`${step.session}:${step.messageId}`) ?? null : null;

    const attempts = step.messageId ? (attemptsByMessage.get(step.messageId) ?? []).slice().sort((a, b) => (a.attempt ?? 0) - (b.attempt ?? 0)) : [];
    const lastAttempt = attempts.at(-1) ?? null;
    const showAttempts = attempts.length > 1 || attempts.some((a) => isErrorStatus(a.status));

    const attemptNodes = showAttempts
      ? attempts.map((a, idx) =>
          register({
            id: `attempt:${step.messageId}:${a.attempt ?? idx + 1}`,
            kind: "attempt",
            label: (a.attempt ?? 1) > 1 ? `${step.model || "LLM"} (retry #${a.attempt - 1})` : `${step.model || "LLM"} (attempt #1)`,
            sublabel: a.httpStatus ? `HTTP ${a.httpStatus}` : a.detail || "",
            groupColor: color,
            session: a.session,
            turnId: step.turnId,
            messageId: step.messageId,
            startedAt: a.startedAtMs,
            endedAt: clampEnd(a.startedAtMs, a.endedAtMs),
            running: false,
            failed: isErrorStatus(a.status),
            isRetry: (a.attempt ?? 1) > 1,
            status: a.status,
            error: a.errorCategory || null,
            errorCategory: a.errorCategory || null,
            metrics: {
              attempt: a.attempt,
              httpStatus: a.httpStatus,
              retryDelayMs: a.retryDelayMs,
              requestId: a.requestId,
              provider: a.provider,
              model: a.model,
              inputTokens: a.inputTokens,
              outputTokens: a.outputTokens,
              reasoningTokens: a.reasoningTokens,
              cacheReadTokens: a.cacheReadTokens,
              cacheCreationTokens: a.cacheCreationTokens,
            },
            raw: a,
            children: [],
          }),
        )
      : [];

    // 失败 attempt → 下一次重试 attempt 的连线
    for (let i = 1; i < attemptNodes.length; i += 1) {
      connectors.push({
        fromId: attemptNodes[i - 1].id,
        toId: attemptNodes[i].id,
        fromMs: attemptNodes[i - 1].endedAt,
        toMs: attemptNodes[i].startedAt,
        color: attemptNodes[i - 1].failed ? "bad" : color,
        kind: "retry",
      });
    }

    const sourceLabel =
      step.source === "compact"
        ? "Compact LLM"
        : step.source && step.source !== "main_turn" && step.source !== "subagent"
          ? `${step.source} LLM`
          : `Step ${step.index}`;

    const node = register({
      id: step.id,
      kind: "step",
      label: step.model ? `${sourceLabel} · ${step.model}` : sourceLabel,
      sublabel: step.provider || "",
      groupColor: color,
      session: step.session,
      turnId: step.turnId,
      messageId: step.messageId,
      startedAt: step.startedAt,
      endedAt: step.endedAt,
      running: false,
      failed: isErrorStatus(step.status),
      isRetry: step.retries > 0,
      status: step.status,
      error: step.errorCategory,
      errorCategory: step.errorCategory,
      segments: buildStepBarSegments(step),
      metrics: {
        provider: step.provider,
        model: step.model,
        source: step.source,
        ttftMs: step.ttftMs,
        firstContentMs: step.firstContentMs,
        tps,
        cacheHitRate,
        inputTokens: step.inputTokens,
        outputTokens: step.outputTokens,
        reasoningTokens: step.reasoningTokens,
        cacheReadTokens: step.cacheReadTokens,
        cacheCreationTokens: step.cacheCreationTokens,
        totalTokens: promptTokens + step.outputTokens,
        toolCalls: step.toolCalls,
        retries: step.retries,
        stopReason: step.detail,
        httpStatus: typeof lastAttempt?.httpStatus === "number" ? lastAttempt.httpStatus : null,
        requestId: lastAttempt?.requestId || null,
        apiOperation: lastAttempt?.detail || null,
        attemptCount: attempts.length,
      },
      preview,
      raw: step,
      children: attemptNodes,
    });
    if (step.messageId) stepNodeByMessage.set(step.messageId, node);
    return node;
  }

  function buildStepBarSegments(step) {
    const start = step.startedAt;
    const end = step.endedAt;
    if (end <= start) return [];
    const segs = [];
    if (typeof step.ttftMs === "number" && step.ttftMs > 0) {
      segs.push({ kind: "ttft", start, end: Math.min(end, start + step.ttftMs) });
    }
    if (Array.isArray(step.segments) && step.segments.length > 0) {
      for (const s of step.segments) {
        if (s.endedAtMs > s.startedAtMs) {
          segs.push({ kind: s.kind, start: s.startedAtMs, end: s.endedAtMs, toolUseId: s.toolUseId ?? null });
        }
      }
    } else if (typeof step.ttftMs === "number") {
      const genStart = Math.min(end, start + step.ttftMs);
      if (end > genStart) segs.push({ kind: "generation", start: genStart, end });
    } else {
      segs.push({ kind: "generation", start, end });
    }
    return segs;
  }

  // 递归构建某个会话（主回合或子代理）下的全部子节点
  const visitedSubagents = new Set();

  function buildScopeChildren({ targetSid, turnFilter, turnBounds, color }) {
    const stepItems = collectStepsFor(targetSid, turnFilter, turnBounds);
    const toolItems = collectToolsFor(targetSid, turnFilter);
    const hookItems = collectHooksFor(targetSid, turnFilter);

    const children = [];

    for (const s of stepItems) {
      children.push(buildStepNode(s, color));
    }

    // 索引锚定在工具上的 Hook
    const hooksByTool = new Map();
    const unanchoredHooks = [];
    for (const hk of hookItems) {
      if (hk.anchorToolCallId) {
        const arr = hooksByTool.get(hk.anchorToolCallId) ?? [];
        arr.push(hk);
        hooksByTool.set(hk.anchorToolCallId, arr);
      } else {
        unanchoredHooks.push(hk);
      }
    }

    // 记录被某个 tool 吞并的子代理，避免重复挂
    const placedSubagents = new Set();

    for (const tool of toolItems) {
      const spawned = subagentsByTool.get(tool.toolUseId);
      const waits = (interactionsByTool.get(tool.toolUseId) ?? []).map((i) => ({
        start: i.startedAtMs,
        end: clampEnd(i.startedAtMs, i.endedAtMs),
        source: i.source || "permission",
        detail: i.detail || "",
        status: i.status,
      }));
      const anchoredHooks = (hooksByTool.get(tool.toolUseId) ?? []).map((hk) => buildHookNode(hk, color));

      // 若这个工具调用恰好派生了一个子代理，合并为一个高可读的 Subagent 分组节点（保留 toolUseId 仍可查 input/output）
      if (spawned && !visitedSubagents.has(spawned.key)) {
        placedSubagents.add(spawned.key);
        const subNode = buildSubagentNode(spawned, tool, anchoredHooks, waits);
        children.push(subNode);
        if (tool.messageId && stepNodeByMessage.has(tool.messageId)) {
          const fromStep = stepNodeByMessage.get(tool.messageId);
          connectors.push({
            fromId: fromStep.id,
            toId: subNode.id,
            fromMs: fromStep.endedAt,
            toMs: subNode.startedAt,
            color: subNode.groupColor,
            kind: "handoff",
          });
        }
        continue;
      }

      const toolNode = register({
        id: `tool:${tool.session}:${tool.toolUseId}`,
        kind: "tool",
        label: tool.toolName,
        sublabel: typeof tool.input === "string" ? snippet(tool.input, 48) : "",
        groupColor: color,
        session: tool.session,
        turnId: tool.turnId,
        messageId: tool.messageId,
        toolUseId: tool.toolUseId,
        workId: tool.workId,
        startedAt: tool.startedAt,
        endedAt: tool.endedAt,
        running: tool.running,
        failed: FAILED_TOOL.has(tool.status) || isErrorStatus(tool.status),
        status: tool.status,
        error: tool.error,
        errorCode: tool.errorCode,
        waitingRanges: waits,
        metrics: {
          toolName: tool.toolName,
          outputBytes: tool.outputBytes,
          waitMs: waits.reduce((acc, w) => acc + Math.max(0, w.end - w.start), 0),
        },
        input: tool.input,
        raw: tool.row ?? tool,
        children: anchoredHooks,
      });
      toolNodeByUseId.set(tool.toolUseId, toolNode);
      children.push(toolNode);

      if (tool.messageId && stepNodeByMessage.has(tool.messageId)) {
        const fromStep = stepNodeByMessage.get(tool.messageId);
        connectors.push({
          fromId: fromStep.id,
          toId: toolNode.id,
          fromMs: fromStep.endedAt,
          toMs: toolNode.startedAt,
          color,
          kind: "step-tool",
        });
      }
      for (const hkNode of anchoredHooks) {
        connectors.push({
          fromId: toolNode.id,
          toId: hkNode.id,
          fromMs: hkNode.startedAt,
          toMs: hkNode.startedAt,
          color: "hook",
          kind: "hook",
        });
      }
    }

    // 没关联到工具行的子代理（例如只有 telemetry subagent span 或后台子代理）
    for (const sub of subagentsByChild.values()) {
      if (placedSubagents.has(sub.key) || visitedSubagents.has(sub.key)) continue;
      if (sub.parentSessionId !== targetSid) continue;
      if (turnFilter && sub.turnId && !turnFilter(sub.turnId)) continue;
      if (turnFilter && !sub.turnId && turnBounds) {
        const s = sub.startedAt ?? 0;
        if (s < turnBounds.start - 100 || s > turnBounds.end + 100) continue;
      }
      children.push(buildSubagentNode(sub, null, [], []));
    }

    for (const hk of unanchoredHooks) {
      children.push(buildHookNode(hk, color));
    }

    // 压缩 Span（主会话）
    if (targetSid === sessionId) {
      for (const comp of scopedTelemetry) {
        if (comp.kind !== "compaction") continue;
        if (turnFilter && comp.turn && !turnFilter(comp.turn)) continue;
        children.push(
          register({
            id: `compaction:${comp.seq}`,
            kind: "compaction",
            label: `Compact (${comp.source || "auto"})`,
            sublabel:
              typeof comp.preTokens === "number"
                ? `${formatTokens(comp.preTokens)} → ${typeof comp.postTokens === "number" ? formatTokens(comp.postTokens) : "?"}`
                : "",
            groupColor: "compaction",
            session: comp.session,
            turnId: comp.turn || null,
            startedAt: comp.startedAtMs,
            endedAt: clampEnd(comp.startedAtMs, comp.endedAtMs),
            running: false,
            failed: isErrorStatus(comp.status),
            status: comp.status,
            metrics: {
              trigger: comp.source,
              provider: comp.provider,
              model: comp.model,
              preTokens: comp.preTokens,
              postTokens: comp.postTokens,
            },
            raw: comp,
            children: [],
          }),
        );
      }
      // 独立交互（如向用户提问、计划审批，无 toolUseId）
      for (const ask of standaloneInteractions) {
        if (turnFilter && ask.turn && !turnFilter(ask.turn)) continue;
        children.push(
          register({
            id: `interaction:${ask.seq}`,
            kind: "interaction",
            label: `Waiting · ${ask.source || "interaction"}`,
            sublabel: ask.detail || "",
            groupColor: "hook",
            session: ask.session,
            turnId: ask.turn || null,
            startedAt: ask.startedAtMs,
            endedAt: clampEnd(ask.startedAtMs, ask.endedAtMs),
            running: false,
            failed: ask.status === "cancelled",
            status: ask.status,
            metrics: { source: ask.source, detail: ask.detail },
            raw: ask,
            children: [],
          }),
        );
      }
      // 旁路无 messageId 的模型尝试（如标题生成等）
      for (const a of orphanAttempts) {
        if (turnFilter && a.turn && !turnFilter(a.turn)) continue;
        if (turnFilter && !a.turn && turnBounds && (a.startedAtMs < turnBounds.start || a.startedAtMs > turnBounds.end)) continue;
        children.push(
          register({
            id: `side-attempt:${a.seq}`,
            kind: "attempt",
            label: `${a.source || "Side LLM"}${a.model ? ` · ${a.model}` : ""}`,
            sublabel: a.httpStatus ? `HTTP ${a.httpStatus}` : "",
            groupColor: "root",
            session: a.session,
            turnId: a.turn || null,
            startedAt: a.startedAtMs,
            endedAt: clampEnd(a.startedAtMs, a.endedAtMs),
            running: false,
            failed: isErrorStatus(a.status),
            isRetry: (a.attempt ?? 1) > 1,
            status: a.status,
            error: a.errorCategory || null,
            metrics: {
              source: a.source,
              provider: a.provider,
              model: a.model,
              httpStatus: a.httpStatus,
              requestId: a.requestId,
              inputTokens: a.inputTokens,
              outputTokens: a.outputTokens,
              reasoningTokens: a.reasoningTokens,
              cacheReadTokens: a.cacheReadTokens,
              cacheCreationTokens: a.cacheCreationTokens,
            },
            raw: a,
            children: [],
          }),
        );
      }
    }

    children.sort((a, b) => a.startedAt - b.startedAt);
    return children;
  }

  function buildSubagentNode(sub, parentTool, anchoredHooks, waits) {
    visitedSubagents.add(sub.key);
    const groupColor = colorOfSubagent(sub.key);
    const childSid = sub.childSessionId;
    const nested = childSid
      ? buildScopeChildren({
          targetSid: childSid,
          turnFilter: null,
          turnBounds: null,
          color: groupColor,
        })
      : [];

    const allChildren = [...anchoredHooks, ...nested].sort((a, b) => a.startedAt - b.startedAt);
    const childStarts = allChildren.map((c) => c.startedAt);
    const childEnds = allChildren.map((c) => c.endedAt);

    const start =
      sub.startedAt ??
      parentTool?.startedAt ??
      (childStarts.length ? Math.min(...childStarts) : minTurnStart);
    const running = sub.status === "running" || parentTool?.running === true;
    const rawEnd = sub.endedAt ?? parentTool?.endedAt ?? (running ? now : start);
    const end = Math.max(clampEnd(start, rawEnd), ...(childEnds.length ? childEnds : [start]));

    const subLabel =
      sub.subagentType && sub.subagentType !== "Subagent"
        ? sub.subagentType
        : parentTool?.toolName || "Subagent";

    return register({
      id: `subagent:${sub.key}`,
      kind: "subagent",
      label: subLabel,
      sublabel: snippet(sub.summaryText, 64),
      groupColor,
      session: sub.parentSessionId,
      childSessionId: childSid,
      childLoaded: sub.childLoaded,
      turnId: sub.turnId ?? parentTool?.turnId ?? null,
      toolUseId: sub.parentToolCallId ?? parentTool?.toolUseId ?? null,
      workId: parentTool?.workId ?? sub.row?.workId ?? null,
      startedAt: start,
      endedAt: end,
      running,
      failed: isErrorStatus(sub.status) || Boolean(parentTool && FAILED_TOOL.has(parentTool.status)),
      status: sub.status,
      backgrounded: sub.backgrounded,
      waitingRanges: waits,
      input: parentTool?.input ?? null,
      summaryText: sub.summaryText,
      metrics: {
        subagentType: sub.subagentType,
        childSessionId: childSid,
        backgrounded: sub.backgrounded,
        stepCount: allChildren.length,
      },
      raw: sub.row ?? sub.span ?? parentTool,
      children: allChildren,
    });
  }

  // 3. 构建顶层 Turn 根节点
  const roots = [];
  for (const turn of activeTurns) {
    const turnFilter = (tid) => tid === turn.turnId;
    const provisionalEnd = typeof turn.endedAt === "number" ? turn.endedAt : turn.running ? now : turn.startedAt;
    const turnChildren = buildScopeChildren({
      targetSid: sessionId,
      turnFilter,
      turnBounds: { start: turn.startedAt, end: provisionalEnd },
      color: "root",
    });

    const childEnds = turnChildren.map((c) => c.endedAt);
    const childStarts = turnChildren.map((c) => c.startedAt);
    const start = Math.min(turn.startedAt, ...(childStarts.length ? childStarts : [turn.startedAt]));
    const end = Math.max(clampEnd(start, provisionalEnd), ...(childEnds.length ? childEnds : [start]));

    roots.push(
      register({
        id: `turn:${turn.turnId}`,
        kind: "turn",
        label: turn.prompt ? `Turn ${turn.index} · ${turn.prompt}` : `Turn ${turn.index}`,
        sublabel: turn.row?.origin && turn.row.origin !== "user" ? turn.row.origin : "",
        groupColor: "root",
        session: sessionId,
        turnId: turn.turnId,
        startedAt: start,
        endedAt: end,
        running: turn.running,
        failed: turn.status === "error",
        status: turn.status,
        metrics: {
          turnIndex: turn.index,
          totalMs: turn.row?.durations?.totalMs ?? end - start,
          activeMs: turn.span?.activeMs ?? turn.row?.durations?.activeMs ?? null,
          origin: turn.row?.origin ?? null,
        },
        raw: turn.row ?? turn.span,
        children: turnChildren,
      }),
    );
  }

  // 4. 计算全局时间基线、相对偏移、父行复合分段、最慢叶节点、汇总指标
  const originMs = Math.min(...roots.map((r) => r.startedAt));
  const endMs = Math.max(...roots.map((r) => r.endedAt));
  const durationMs = Math.max(1, endMs - originMs);

  let slowestNode = null;
  const allFlat = [];

  function finalize(node, depth, parentId) {
    node.depth = depth;
    node.parentId = parentId;
    node.startOffsetMs = Math.max(0, node.startedAt - originMs);
    node.endOffsetMs = Math.max(node.startOffsetMs, node.endedAt - originMs);
    node.durationMs = Math.max(0, node.endedAt - node.startedAt);
    allFlat.push(node);

    for (const child of node.children) finalize(child, depth + 1, node.id);

    if (node.children.length === 0) {
      if (node.durationMs > 0 && (!slowestNode || node.durationMs > slowestNode.durationMs)) {
        slowestNode = node;
      }
      node.compositeSegments = [];
    } else {
      // 父行复合条：直接子节点在父行轨道上的 mini-span 投影
      node.compositeSegments = node.children.map((c) => ({
        spanId: c.id,
        label: c.label,
        kind: c.kind,
        startOffsetMs: c.startOffsetMs,
        endOffsetMs: c.endOffsetMs,
        color: c.failed ? "bad" : c.kind === "subagent" ? c.groupColor : c.kind === "tool" ? "tool" : c.kind === "hook" ? "hook" : c.groupColor,
        hatched: c.kind === "subagent",
        failed: c.failed,
      }));
    }
  }

  for (const root of roots) finalize(root, 0, null);
  if (slowestNode) slowestNode.isSlowest = true;

  const summary = computeSummary(allFlat, durationMs);
  const { scaleMs, ticks } = computeTicks(durationMs);

  // 只保留两端节点都在模型里的连线，并换成相对毫秒偏移
  const validConnectors = connectors
    .filter((c) => nodesById.has(c.fromId) && nodesById.has(c.toId))
    .map((c) => ({
      ...c,
      fromOffsetMs: Math.max(0, c.fromMs - originMs),
      toOffsetMs: Math.max(0, c.toMs - originMs),
    }));

  return {
    originMs,
    endMs,
    durationMs,
    scaleMs,
    ticks,
    roots,
    nodesById,
    connectors: validConnectors,
    summary,
    slowestId: slowestNode?.id ?? null,
    turnChoices,
    hasTelemetry: telemetrySpans.length > 0,
    isLiveRunning: roots.some((r) => r.running),
  };
}

function emptyModel(turnChoices, hasTelemetry) {
  return {
    originMs: 0,
    endMs: 0,
    durationMs: 0,
    scaleMs: 1000,
    ticks: [{ ms: 0, ratio: 0, label: "0s" }, { ms: 1000, ratio: 1, label: "1.0s" }],
    roots: [],
    nodesById: new Map(),
    connectors: [],
    summary: { durationMs: 0, tokens: 0, inputTokens: 0, outputTokens: 0, cacheHitRate: null, llmCalls: 0, toolCalls: 0, errors: 0 },
    slowestId: null,
    turnChoices,
    hasTelemetry,
    isLiveRunning: false,
  };
}

function computeSummary(nodes, durationMs) {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheRead = 0;
  let promptTotal = 0;
  let llmCalls = 0;
  let toolCalls = 0;
  let errors = 0;

  for (const n of nodes) {
    if (n.kind === "step") {
      llmCalls += 1;
      const inp = n.metrics?.inputTokens ?? 0;
      const out = n.metrics?.outputTokens ?? 0;
      const cr = n.metrics?.cacheReadTokens ?? 0;
      const cw = n.metrics?.cacheCreationTokens ?? 0;
      inputTokens += inp + cr + cw;
      outputTokens += out;
      cacheRead += cr;
      promptTotal += inp + cr + cw;
      if (n.failed) errors += 1;
    } else if (n.kind === "tool") {
      toolCalls += 1;
      if (n.failed) errors += 1;
    } else if (n.kind === "attempt" && n.failed) {
      errors += 1;
    } else if ((n.kind === "hook" || n.kind === "compaction") && n.failed) {
      errors += 1;
    }
  }
  return {
    durationMs,
    tokens: inputTokens + outputTokens,
    inputTokens,
    outputTokens,
    cacheHitRate: promptTotal > 0 ? cacheRead / promptTotal : null,
    llmCalls,
    toolCalls,
    errors,
  };
}

/** 搜索过滤：保留匹配节点及其全部祖先，返回可见 ID 集合与直接命中集合 */
export function filterTraceTree(model, rawQuery) {
  const query = String(rawQuery ?? "").trim().toLowerCase();
  if (!query) return { visibleIds: null, matchedIds: new Set() };
  const visibleIds = new Set();
  const matchedIds = new Set();

  const matches = (node) => {
    const hay = [
      node.label,
      node.sublabel,
      node.kind,
      node.status,
      node.error,
      node.errorCode,
      node.errorCategory,
      node.metrics?.model,
      node.metrics?.provider,
      node.metrics?.toolName,
      node.metrics?.source,
      node.summaryText,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return hay.includes(query);
  };

  function walk(node) {
    const selfMatch = matches(node);
    let anyChild = false;
    for (const child of node.children) {
      if (walk(child)) anyChild = true;
    }
    if (selfMatch) matchedIds.add(node.id);
    if (selfMatch || anyChild) {
      visibleIds.add(node.id);
      return true;
    }
    return false;
  }

  for (const root of model.roots) walk(root);
  return { visibleIds, matchedIds };
}

/**
 * 回放裁剪：按时间游标 cursorMs（相对 originMs）裁剪可见节点、运行中状态与实时汇总。
 * cursorMs 为 null 或 >= model.durationMs 时直接返回完整模型。
 */
export function sliceTraceAt(model, cursorMs) {
  if (cursorMs === null || cursorMs === undefined || cursorMs >= model.durationMs) {
    return {
      roots: model.roots,
      summary: model.summary,
      scaleMs: model.scaleMs,
      ticks: model.ticks,
      cursorMs: model.durationMs,
      connectors: model.connectors,
      playingAt: null,
    };
  }
  const t = Math.max(0, cursorMs);
  const visibleFlat = [];
  const presentIds = new Set();

  function cloneNode(node) {
    if (node.startOffsetMs > t) return null;
    const inFlight = node.endOffsetMs > t;
    const visualEnd = inFlight ? t : node.endOffsetMs;
    const clonedChildren = [];
    for (const c of node.children) {
      const sub = cloneNode(c);
      if (sub) clonedChildren.push(sub);
    }
    const copy = {
      ...node,
      endOffsetMs: visualEnd,
      durationMs: Math.max(0, visualEnd - node.startOffsetMs),
      running: inFlight || node.running,
      playbackRunning: inFlight,
      isSlowest: !inFlight && node.isSlowest,
      compositeSegments: node.compositeSegments
        .filter((s) => s.startOffsetMs <= t)
        .map((s) => ({ ...s, endOffsetMs: Math.min(s.endOffsetMs, t) })),
      children: clonedChildren,
    };
    presentIds.add(copy.id);
    visibleFlat.push(copy);
    return copy;
  }

  const roots = model.roots.map(cloneNode).filter(Boolean);
  const summary = computeSummary(visibleFlat, t);
  const { scaleMs, ticks } = computeTicks(Math.max(t, Math.min(model.durationMs, 2000)));
  const connectors = model.connectors.filter(
    (c) => presentIds.has(c.fromId) && presentIds.has(c.toId) && c.fromOffsetMs <= t && c.toOffsetMs <= t,
  );
  return { roots, summary, scaleMs, ticks, cursorMs: t, connectors, playingAt: t };
}

function httpStatusTone(httpStatus, status) {
  if (isErrorStatus(status) || (typeof httpStatus === "number" && httpStatus >= 500)) return "bad";
  if (status === "cancelled" || status === "abandoned" || (typeof httpStatus === "number" && httpStatus >= 400)) return "warn";
  if ((typeof httpStatus === "number" && httpStatus >= 200 && httpStatus < 300) || status === "completed") return "ok";
  return "neutral";
}

/**
 * 从 extensions.telemetry 抽出每次模型 HTTP 发送（kind === "attempt"），供 HTTP 面板与汇总指标使用。
 */
export function collectHttpAttempts(telemetrySpans = [], { sessionId = null } = {}) {
  const raw = (telemetrySpans ?? [])
    .filter((span) => span && span.kind === "attempt")
    .slice()
    .sort((a, b) => (a.startedAtMs ?? 0) - (b.startedAtMs ?? 0) || (a.seq ?? 0) - (b.seq ?? 0));

  const statusMap = new Map();
  let okCount = 0;
  let errorCount = 0;
  let retryCount = 0;
  let durationSum = 0;
  let durationCount = 0;
  let maxDurationMs = 0;

  const items = raw.map((span, idx) => {
    const httpStatus = typeof span.httpStatus === "number" && Number.isFinite(span.httpStatus) ? span.httpStatus : null;
    const status = span.status || "completed";
    const tone = httpStatusTone(httpStatus, status);
    const failed = isErrorStatus(status) || (httpStatus !== null && httpStatus >= 400);
    const attempt = typeof span.attempt === "number" && span.attempt > 0 ? span.attempt : 1;
    const isRetry = attempt > 1;
    const startedAtMs = typeof span.startedAtMs === "number" ? span.startedAtMs : 0;
    const endedAtMs = clampEnd(startedAtMs, span.endedAtMs);
    const durationMs = Math.max(0, endedAtMs - startedAtMs);
    const inputTokens = typeof span.inputTokens === "number" ? span.inputTokens : null;
    const cacheReadTokens = typeof span.cacheReadTokens === "number" ? span.cacheReadTokens : null;
    const cacheCreationTokens = typeof span.cacheCreationTokens === "number" ? span.cacheCreationTokens : null;
    const outputTokens = typeof span.outputTokens === "number" ? span.outputTokens : null;
    const reasoningTokens = typeof span.reasoningTokens === "number" ? span.reasoningTokens : null;
    const hasPrompt = inputTokens !== null || cacheReadTokens !== null || cacheCreationTokens !== null;
    const promptTokens = hasPrompt ? (inputTokens ?? 0) + (cacheReadTokens ?? 0) + (cacheCreationTokens ?? 0) : null;
    const cacheHitRate =
      promptTokens !== null && promptTokens > 0 && cacheReadTokens !== null ? cacheReadTokens / promptTokens : null;

    if (failed) errorCount += 1;
    else if (tone === "ok") okCount += 1;
    if (isRetry) retryCount += 1;
    if (endedAtMs >= startedAtMs && startedAtMs > 0) {
      durationSum += durationMs;
      durationCount += 1;
      maxDurationMs = Math.max(maxDurationMs, durationMs);
    }

    const bucketKey = httpStatus !== null ? String(httpStatus) : status;
    const prev = statusMap.get(bucketKey) ?? { code: bucketKey, count: 0, tone };
    prev.count += 1;
    statusMap.set(bucketKey, prev);

    return {
      id: `attempt-${span.seq ?? idx + 1}`,
      index: idx + 1,
      seq: span.seq ?? idx + 1,
      session: span.session || sessionId || null,
      isSubagent: Boolean(sessionId && span.session && span.session !== sessionId),
      turn: span.turn || null,
      messageId: span.messageId || null,
      trace: span.trace || null,
      source: span.source || "main_turn",
      provider: span.provider || null,
      model: span.model || null,
      apiOperation: span.detail || null,
      attempt,
      isRetry,
      httpStatus,
      status,
      tone,
      failed,
      errorCategory: span.errorCategory || null,
      retryDelayMs: typeof span.retryDelayMs === "number" ? span.retryDelayMs : null,
      requestId: span.requestId || null,
      startedAtMs,
      endedAtMs,
      durationMs,
      inputTokens,
      cacheReadTokens,
      cacheCreationTokens,
      promptTokens,
      outputTokens,
      reasoningTokens,
      cacheHitRate,
      raw: span,
    };
  });

  const statusCounts = [...statusMap.values()].sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
  return {
    items,
    summary: {
      total: items.length,
      okCount,
      errorCount,
      retryCount,
      avgDurationMs: durationCount > 0 ? durationSum / durationCount : null,
      maxDurationMs: durationCount > 0 ? maxDurationMs : null,
      statusCounts,
    },
  };
}
