// z-devtools Trace Waterfall 数据模型与 Devtools 遥测接线测试（零外部依赖，仅用 node:test）。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Devtools } from "../plugins/z-devtools/lib/devtools.mjs";
import { sessionTopic } from "../plugins/z-devtools/ui/js/host.js";
import {
  buildTraceModel,
  collectHttpAttempts,
  computeTicks,
  filterTraceTree,
  formatDuration,
  formatTokens,
  sliceTraceAt,
} from "../plugins/z-devtools/ui/js/trace.mjs";
import { diffV5View, filterV5StateKeys, previewValue, summarizeV5State } from "../plugins/z-devtools/ui/js/v5.mjs";

const T0 = 1_700_000_000_000;

test("formatDuration 与 formatTokens 输出紧凑人类可读格式", () => {
  assert.equal(formatDuration(420), "420ms");
  assert.equal(formatDuration(3660), "3.7s");
  assert.equal(formatDuration(17_400), "17s");
  assert.equal(formatDuration(125_000), "2m 05s");
  assert.equal(formatDuration(-1), "—");

  assert.equal(formatTokens(850), "850");
  assert.equal(formatTokens(12_400), "12.4k");
  assert.equal(formatTokens(145_000), "145k");
  assert.equal(formatTokens(1_250_000), "1.25M");
});

test("computeTicks 为短/中/长耗时选择整齐刻度", () => {
  const short = computeTicks(480);
  assert.equal(short.ticks[0].label, "0s");
  assert.ok(short.scaleMs >= 480);
  assert.ok(short.ticks.length >= 4 && short.ticks.length <= 7);

  const long = computeTicks(92_000);
  assert.ok(long.scaleMs >= 92_000);
  assert.equal(long.ticks[0].ratio, 0);
  assert.equal(long.ticks.at(-1).ratio, 1);
});

test("Phase 2 完整遥测树：步骤分段、重试、工具审批等待、Hook、压缩、嵌套子代理与孙代理", () => {
  const rows = [
    { kind: "turnHeader", id: "th-1", turnId: "turn-1", state: "completed", startedAt: T0, endedAt: T0 + 12_000, origin: "user" },
    { kind: "userInput", id: "u-1", turnId: "turn-1", text: "Inspect architecture and run tests" },
    { kind: "reasoning", id: "r-1", turnId: "turn-1", assistantResponseId: "msg-1", text: "Plan steps carefully" },
    { kind: "assistantText", id: "a-1", turnId: "turn-1", assistantResponseId: "msg-1", text: "Running tools now." },
    {
      kind: "toolCall",
      id: "tu-bash",
      turnId: "turn-1",
      assistantResponseId: "msg-1",
      toolName: "Bash",
      status: "completed",
      startedAt: T0 + 2_200,
      endedAt: T0 + 5_200,
      input: { command: "pnpm test" },
      workId: "work-1",
    },
    {
      kind: "toolCall",
      id: "tu-agent",
      turnId: "turn-1",
      assistantResponseId: "msg-1",
      toolName: "Agent",
      status: "completed",
      startedAt: T0 + 2_300,
      endedAt: T0 + 10_500,
      input: { prompt: "Research docs" },
    },
    {
      kind: "subagent",
      id: "sub-row-1",
      turnId: "turn-1",
      parentToolCallId: "tu-agent",
      childSessionId: "child-1",
      subagentType: "Researcher",
      summaryText: "Found 3 specs",
      status: "completed",
      startedAt: T0 + 2_350,
      endedAt: T0 + 10_400,
    },
    {
      kind: "hookInvocation",
      id: "hk-1",
      turnId: "turn-1",
      anchorToolCallId: "tu-bash",
      hookEventName: "PreToolUse",
      lane: "blocking",
      state: "completed",
      startedAt: T0 + 2_200,
      endedAt: T0 + 2_450,
      executions: [
        { hookRunId: "hr-1", displayName: "lint-guard", outcome: "allowed", startedAt: T0 + 2_200, endedAt: T0 + 2_320 },
        { hookRunId: "hr-2", displayName: "policy-check", outcome: "allowed", startedAt: T0 + 2_320, endedAt: T0 + 2_450 },
      ],
    },
    {
      kind: "hookInvocation",
      id: "hk-unanchored",
      turnId: "turn-1",
      hookEventName: "Stop",
      lane: "async",
      state: "failed",
      startedAt: T0 + 11_500,
      endedAt: T0 + 11_800,
    },
  ];

  const childRowsBySession = new Map([
    [
      "child-1",
      [
        {
          kind: "toolCall",
          id: "tu-grand",
          toolName: "Agent",
          status: "completed",
          startedAt: T0 + 4_500,
          endedAt: T0 + 9_500,
        },
        {
          kind: "subagent",
          id: "sub-row-grand",
          parentToolCallId: "tu-grand",
          childSessionId: "grand-1",
          subagentType: "Verifier",
          status: "completed",
          startedAt: T0 + 4_600,
          endedAt: T0 + 9_400,
        },
      ],
    ],
  ]);

  const telemetrySpans = [
    {
      seq: 1,
      kind: "attempt",
      session: "sess-root",
      turn: "turn-1",
      messageId: "msg-1",
      attempt: 1,
      provider: "anthropic",
      model: "claude-sonnet",
      startedAtMs: T0 + 50,
      endedAtMs: T0 + 650,
      status: "error",
      httpStatus: 429,
      errorCategory: "rate_limit",
      retryDelayMs: 300,
    },
    {
      seq: 2,
      kind: "attempt",
      session: "sess-root",
      turn: "turn-1",
      messageId: "msg-1",
      attempt: 2,
      provider: "anthropic",
      model: "claude-sonnet",
      startedAtMs: T0 + 950,
      endedAtMs: T0 + 2_150,
      status: "completed",
      httpStatus: 200,
    },
    {
      seq: 3,
      kind: "step",
      session: "sess-root",
      turn: "turn-1",
      messageId: "msg-1",
      source: "main_turn",
      provider: "anthropic",
      model: "claude-sonnet",
      startedAtMs: T0 + 50,
      endedAtMs: T0 + 2_150,
      ttftMs: 400,
      inputTokens: 1_000,
      cacheReadTokens: 3_000,
      cacheCreationTokens: 0,
      outputTokens: 500,
      reasoningTokens: 120,
      toolCalls: 2,
      retries: 1,
      status: "completed",
      segments: [
        { kind: "reasoning", startedAtMs: T0 + 450, endedAtMs: T0 + 900 },
        { kind: "generation", startedAtMs: T0 + 900, endedAtMs: T0 + 1_700 },
        { kind: "tool", startedAtMs: T0 + 1_700, endedAtMs: T0 + 2_150, toolUseId: "tu-bash" },
      ],
    },
    {
      seq: 4,
      kind: "interaction",
      session: "sess-root",
      turn: "turn-1",
      toolUseId: "tu-bash",
      source: "permission",
      detail: "allow_once",
      startedAtMs: T0 + 2_500,
      endedAtMs: T0 + 3_700,
      status: "approved",
    },
    {
      seq: 5,
      kind: "tool",
      session: "sess-root",
      turn: "turn-1",
      messageId: "msg-1",
      toolUseId: "tu-bash",
      name: "Bash",
      startedAtMs: T0 + 2_200,
      endedAtMs: T0 + 5_200,
      outputBytes: 2048,
      status: "completed",
    },
    {
      seq: 6,
      kind: "step",
      session: "child-1",
      turn: "turn-1",
      messageId: "msg-c1",
      source: "subagent",
      name: "Researcher",
      provider: "anthropic",
      model: "claude-haiku",
      startedAtMs: T0 + 2_500,
      endedAtMs: T0 + 4_400,
      ttftMs: 200,
      inputTokens: 500,
      cacheReadTokens: 500,
      outputTokens: 200,
      status: "completed",
    },
    {
      seq: 7,
      kind: "step",
      session: "grand-1",
      turn: "turn-1",
      messageId: "msg-g1",
      source: "subagent",
      name: "Verifier",
      provider: "anthropic",
      model: "claude-haiku",
      startedAtMs: T0 + 4_800,
      endedAtMs: T0 + 9_300,
      ttftMs: 150,
      inputTokens: 400,
      cacheReadTokens: 600,
      outputTokens: 150,
      status: "completed",
    },
    {
      seq: 8,
      kind: "subagent",
      session: "child-1",
      parentSession: "child-1",
      childSession: "grand-1",
      toolUseId: "tu-grand",
      turn: "turn-1",
      startedAtMs: T0 + 4_600,
      endedAtMs: T0 + 9_400,
      status: "completed",
    },
    {
      seq: 9,
      kind: "subagent",
      session: "sess-root",
      parentSession: "sess-root",
      childSession: "child-1",
      toolUseId: "tu-agent",
      turn: "turn-1",
      startedAtMs: T0 + 2_350,
      endedAtMs: T0 + 10_400,
      status: "completed",
    },
    {
      seq: 10,
      kind: "compaction",
      session: "sess-root",
      turn: "turn-1",
      source: "auto",
      model: "claude-sonnet",
      preTokens: 120_000,
      postTokens: 32_000,
      startedAtMs: T0 + 10_600,
      endedAtMs: T0 + 11_400,
      status: "completed",
    },
    {
      seq: 11,
      kind: "turn",
      session: "sess-root",
      turn: "turn-1",
      startedAtMs: T0,
      endedAtMs: T0 + 12_000,
      activeMs: 10_800,
      status: "completed",
    },
  ];

  const model = buildTraceModel({
    sessionId: "sess-root",
    rows,
    telemetrySpans,
    childRowsBySession,
    now: T0 + 12_000,
  });

  assert.equal(model.hasTelemetry, true);
  assert.equal(model.durationMs, 12_000);
  assert.equal(model.roots.length, 1);

  const root = model.roots[0];
  assert.equal(root.kind, "turn");
  assert.match(root.label, /Turn 1 · Inspect architecture/);
  // Turn 直接子节点：step + tool(Bash) + subagent(Researcher) + compaction + unanchored hook
  assert.equal(root.children.length, 5);
  assert.equal(root.compositeSegments.length, 5);

  // Step 含分段、预览以及 2 个 attempt 子节点与 retry 连线
  const stepNode = model.nodesById.get("step:msg-1");
  assert.ok(stepNode);
  assert.equal(stepNode.isRetry, true);
  assert.equal(stepNode.segments.length, 4); // ttft + reasoning + generation + tool
  assert.equal(stepNode.preview.text, "Running tools now.");
  assert.equal(stepNode.preview.reasoning, "Plan steps carefully");
  assert.equal(stepNode.children.length, 2);
  assert.equal(stepNode.children[0].failed, true);
  assert.equal(stepNode.children[1].isRetry, true);

  // Bash 工具含审批等待、outputBytes、锚定 Hook（带 2 条执行子节点）
  const bashNode = model.nodesById.get("tool:sess-root:tu-bash");
  assert.ok(bashNode);
  assert.equal(bashNode.metrics.outputBytes, 2048);
  assert.equal(bashNode.metrics.waitMs, 1_200);
  assert.equal(bashNode.children.length, 1);
  assert.equal(bashNode.children[0].kind, "hook");
  assert.equal(bashNode.children[0].children.length, 2);

  // 子代理与孙代理递归合并，分配了不同的分组色
  const subNode = model.nodesById.get("subagent:child-1");
  assert.ok(subNode);
  assert.equal(subNode.label, "Researcher");
  const grandNode = model.nodesById.get("subagent:grand-1");
  assert.ok(grandNode);
  assert.equal(grandNode.label, "Verifier");
  assert.notEqual(subNode.groupColor, grandNode.groupColor);
  assert.equal(grandNode.children.length, 1);
  assert.equal(grandNode.children[0].id, "step:msg-g1");

  // 最慢叶节点应是孙代理里的 4500ms step（最长叶节点）
  assert.equal(model.slowestId, "step:msg-g1");
  assert.equal(grandNode.children[0].isSlowest, true);

  // 连线含 retry、step-tool、handoff、hook
  const connKinds = new Set(model.connectors.map((c) => c.kind));
  assert.ok(connKinds.has("retry"));
  assert.ok(connKinds.has("step-tool"));
  assert.ok(connKinds.has("handoff"));
  assert.ok(connKinds.has("hook"));

  // 汇总指标：3 次 LLM step，1 次非子代理 tool，2 个失败（attempt #1 + Stop hook）
  assert.equal(model.summary.llmCalls, 3);
  assert.equal(model.summary.toolCalls, 1);
  assert.equal(model.summary.errors, 2);
  // cacheRead = 3000 + 500 + 600 = 4100；promptTotal = 4000 + 1000 + 1000 = 6000
  assert.ok(Math.abs(model.summary.cacheHitRate - 4100 / 6000) < 1e-6);

  // 搜索过滤：搜孙代理名，保留整条祖先链
  const filtered = filterTraceTree(model, "verifier");
  assert.equal(filtered.matchedIds.has("subagent:grand-1"), true);
  assert.equal(filtered.visibleIds.has("turn:turn-1"), true);
  assert.equal(filtered.visibleIds.has("subagent:child-1"), true);
  assert.equal(filtered.visibleIds.has("subagent:grand-1"), true);
  assert.equal(filtered.visibleIds.has("tool:sess-root:tu-bash"), false);

  // 回放裁剪：在 +3000ms 时，step-1 已结束，Bash 正在进行中，compaction 尚未开始
  const mid = sliceTraceAt(model, 3_000);
  assert.equal(mid.playingAt, 3_000);
  const midRoot = mid.roots[0];
  assert.equal(midRoot.playbackRunning, true);
  const midBash = midRoot.children.find((n) => n.id === "tool:sess-root:tu-bash");
  assert.ok(midBash);
  assert.equal(midBash.playbackRunning, true);
  assert.equal(midBash.durationMs, 800); // 3000 - 2200
  assert.equal(midRoot.children.some((n) => n.kind === "compaction"), false);
  assert.equal(mid.summary.llmCalls, 2); // root step + child-1 step 已开始，grand-1 step 尚未开始
  assert.equal(mid.summary.toolCalls, 1);
});

test("旧 Server 无 telemetrySpans 时平滑回退到 extensions/context.steps 与 rows", () => {
  const rows = [
    { kind: "turnHeader", id: "th-1", turnId: "t1", state: "completed", startedAt: T0, endedAt: T0 + 3_000 },
    { kind: "toolCall", id: "tool-1", turnId: "t1", toolName: "Read", status: "completed", startedAt: T0 + 1_200, endedAt: T0 + 1_600 },
  ];
  const steps = [
    { seq: 1, turn: "t1", startedAtMs: T0 + 100, durationMs: 900, ttftMs: 250, inputTokens: 200, cacheReadTokens: 800, outputTokens: 100, status: "completed" },
  ];

  const model = buildTraceModel({ sessionId: "s1", rows, steps, telemetrySpans: [] });
  assert.equal(model.hasTelemetry, false);
  assert.equal(model.roots.length, 1);
  assert.equal(model.summary.llmCalls, 1);
  assert.equal(model.summary.toolCalls, 1);
  assert.equal(model.summary.cacheHitRate, 0.8);
});

test("仅授予 context.observe（无 turnHeader 行）时仍可由遥测 Span 合成时间线", () => {
  const telemetrySpans = [
    {
      seq: 1,
      kind: "step",
      session: "s-only-obs",
      turn: "t-live",
      messageId: "m-1",
      model: "claude-sonnet",
      startedAtMs: T0,
      endedAtMs: T0 + 1_500,
      inputTokens: 100,
      outputTokens: 50,
      status: "completed",
    },
  ];
  const model = buildTraceModel({ sessionId: "s-only-obs", rows: [], telemetrySpans });
  assert.equal(model.hasTelemetry, true);
  assert.equal(model.roots.length, 1);
  assert.equal(model.summary.llmCalls, 1);
});

test("Devtools 扩展接线：订阅 ctx.telemetry、暴露快照与导出、并兼容旧运行时无 ctx.telemetry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "z-devtools-test-"));
  try {
    const telemetryListeners = new Set();
    const spansBySession = new Map([
      [
        "sess-1",
        [
          {
            seq: 1,
            kind: "step",
            session: "sess-1",
            turn: "t1",
            startedAtMs: T0,
            endedAtMs: T0 + 800,
            status: "completed",
          },
        ],
      ],
    ]);
    let droppedCount = 0;

    const watchTargets = [];
    const queryTargets = [];
    const handlers = new Map();
    const ctx = {
      plugin: { id: "z-devtools", version: "0.3.1", dataPath: dir },
      log: { debug() {}, info() {}, warn() {}, error() {} },
      slots: { async set() {} },
      pages: {
        handle(method, fn) {
          handlers.set(method, fn);
          return { dispose() { handlers.delete(method); } };
        },
      },
      grants: {
        current: () => ["context.observe", "sessions.read"],
        onDidChange: () => ({ dispose() {} }),
      },
      sessions: {
        watch: (target) => {
          watchTargets.push(target);
          return { dispose() {} };
        },
        query: async (name, target) => {
          queryTargets.push({ name, target });
          return name === "rows.range" ? { rows: [], hasMore: false } : [];
        },
      },
      context: {
        sessions: () => [{ sessionId: "sess-1", updatedAtMs: T0 }],
        steps: () => [],
        dropped: () => 0,
        onDidChange: () => ({ dispose() {} }),
        usage: async () => ({ totalTokens: 0 }),
        totals: async () => ({ inputTokens: 0, outputTokens: 0 }),
      },
      telemetry: {
        sessions: () => [...spansBySession.keys()],
        spans: (sid) => spansBySession.get(sid) ?? [],
        dropped: () => droppedCount,
        onDidChange(listener) {
          telemetryListeners.add(listener);
          return { dispose() { telemetryListeners.delete(listener); } };
        },
      },
      subscriptions: [],
    };

    const dev = new Devtools(ctx);
    dev.start();

    const snap = await handlers.get("attach")({}, { session: "sess-1" });
    assert.equal(snap.telemetryAvailable, true);
    assert.equal(snap.telemetrySpans.length, 1);
    assert.equal(snap.telemetryDropped, 0);

    // 挂起 wait，随后推送新的 telemetry span，应唤醒 waiter 并更新快照
    const waiting = handlers.get("wait")({ epoch: snap.epoch, after: snap.revision }, { session: "sess-1" });
    spansBySession.get("sess-1").push({
      seq: 2,
      kind: "tool",
      session: "sess-1",
      turn: "t1",
      name: "Bash",
      startedAtMs: T0 + 850,
      endedAtMs: T0 + 1_200,
      status: "completed",
    });
    droppedCount = 2;
    for (const fn of telemetryListeners) fn(["sess-1"]);

    const woke = await waiting;
    assert.ok(woke.revision > snap.revision);

    const nextSnap = await handlers.get("snapshot")({}, { session: "sess-1" });
    assert.equal(nextSnap.telemetrySpans.length, 2);
    assert.equal(nextSnap.telemetryDropped, 2);

    // 导出诊断包里同样包含 telemetrySpans，且 W6 寻址只带 sessionId、不带 workspaceKey
    const exported = await handlers.get("export")({}, { session: "sess-1" });
    const bundle = JSON.parse(await readFile(exported.path, "utf8"));
    assert.equal(bundle.kind, "z-devtools.bundle");
    assert.equal(bundle.plugin.id, "z-devtools");
    assert.equal(bundle.telemetryAvailable, true);
    assert.equal(bundle.telemetrySpans.length, 2);
    assert.equal(bundle.telemetryDropped, 2);
    assert.deepEqual(watchTargets, [{ sessionId: "sess-1" }]);
    assert.deepEqual(
      queryTargets.map((item) => item.target),
      [{ sessionId: "sess-1" }, { sessionId: "sess-1" }],
    );
    assert.equal(sessionTopic("sess_abc"), "session/sess_abc");

    dev.stop();

    // 旧运行时无 ctx.telemetry：不抛错并标记 telemetryAvailable: false
    const legacyHandlers = new Map();
    const legacyCtx = {
      ...ctx,
      telemetry: undefined,
      pages: {
        handle(method, fn) {
          legacyHandlers.set(method, fn);
          return { dispose() {} };
        },
      },
      subscriptions: [],
    };
    const legacyDev = new Devtools(legacyCtx);
    legacyDev.start();
    const legacySnap = await legacyHandlers.get("attach")({}, { session: "sess-1" });
    assert.equal(legacySnap.telemetryAvailable, false);
    assert.deepEqual(legacySnap.telemetrySpans, []);
    assert.equal(legacySnap.telemetryDropped, 0);
    legacyDev.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("单回合作用域（scopeTurnId）保留拥有独立 turnId 的子代理与孙代理遥测 Span，并隔离其他回合", () => {
  const rows = [
    { kind: "turnHeader", id: "th-1", turnId: "turn-root-1", state: "completed", startedAt: T0, endedAt: T0 + 3_000 },
    { kind: "toolCall", id: "tu-old", turnId: "turn-root-1", toolName: "Agent", status: "completed", startedAt: T0 + 200, endedAt: T0 + 2_500 },
    { kind: "turnHeader", id: "th-2", turnId: "turn-root-2", state: "completed", startedAt: T0 + 5_000, endedAt: T0 + 12_000 },
    { kind: "toolCall", id: "tu-new", turnId: "turn-root-2", toolName: "Agent", status: "completed", startedAt: T0 + 5_500, endedAt: T0 + 11_000 },
  ];

  const telemetrySpans = [
    // 回合 1 的子代理（独立 turnId，且 subagent span 无 turn 字段，同 Rust trace.rs）
    { seq: 1, kind: "step", session: "child-old", turn: "turn-child-old", messageId: "m-old", source: "subagent", name: "OldAgent", startedAtMs: T0 + 300, endedAtMs: T0 + 2_000, inputTokens: 100, cacheReadTokens: 100, outputTokens: 50, status: "completed" },
    { seq: 2, kind: "subagent", session: "sess-root", parentSession: "sess-root", childSession: "child-old", toolUseId: "tu-old", startedAtMs: T0 + 200, endedAtMs: T0 + 2_400, status: "completed" },
    // 回合 2 的主线程步、子代理与孙代理（各自独立的 turnId）
    { seq: 3, kind: "step", session: "sess-root", turn: "turn-root-2", messageId: "m-root-2", source: "main_turn", startedAtMs: T0 + 5_100, endedAtMs: T0 + 5_400, inputTokens: 200, cacheReadTokens: 800, outputTokens: 80, status: "completed" },
    { seq: 4, kind: "step", session: "child-2", turn: "turn-child-2", messageId: "m-child-2", source: "subagent", name: "Researcher", startedAtMs: T0 + 5_700, endedAtMs: T0 + 7_000, inputTokens: 300, cacheReadTokens: 700, outputTokens: 90, status: "completed" },
    { seq: 5, kind: "tool", session: "child-2", turn: "turn-child-2", messageId: "m-child-2", toolUseId: "tu-child-read", name: "Read", startedAtMs: T0 + 7_100, endedAtMs: T0 + 7_600, status: "completed" },
    { seq: 6, kind: "step", session: "grand-2", turn: "turn-grand-2", messageId: "m-grand-2", source: "subagent", name: "Verifier", startedAtMs: T0 + 7_900, endedAtMs: T0 + 10_200, inputTokens: 150, cacheReadTokens: 450, outputTokens: 60, status: "completed" },
    { seq: 7, kind: "subagent", session: "child-2", parentSession: "child-2", childSession: "grand-2", toolUseId: "tu-grand-2", startedAtMs: T0 + 7_800, endedAtMs: T0 + 10_500, status: "completed" },
    { seq: 8, kind: "subagent", session: "sess-root", parentSession: "sess-root", childSession: "child-2", toolUseId: "tu-new", startedAtMs: T0 + 5_500, endedAtMs: T0 + 10_900, status: "completed" },
    // 若存在子会话的 turn span，不应污染主会话的 turnChoices
    { seq: 9, kind: "turn", session: "child-2", turn: "turn-child-2", startedAtMs: T0 + 5_500, endedAtMs: T0 + 10_900, status: "completed" },
    // 旁路 attempt 保留缓存 token 字段
    { seq: 10, kind: "attempt", session: "sess-root", turn: "turn-root-2", source: "session_title", startedAtMs: T0 + 5_050, endedAtMs: T0 + 5_100, inputTokens: 100, cacheReadTokens: 900, cacheCreationTokens: 0, outputTokens: 20, status: "completed" },
  ];

  const scoped = buildTraceModel({
    sessionId: "sess-root",
    rows,
    telemetrySpans,
    scopeTurnId: "turn-root-2",
    now: T0 + 12_000,
  });

  // 回合选择器只包含主会话的两个回合
  assert.deepEqual(scoped.turnChoices.map((c) => c.turnId), ["turn-root-1", "turn-root-2"]);
  assert.equal(scoped.roots.length, 1);
  assert.equal(scoped.roots[0].turnId, "turn-root-2");

  // 回合 2 的子代理、子代理内步与工具、孙代理及孙代理内步全部保留
  assert.ok(scoped.nodesById.has("subagent:child-2"));
  assert.ok(scoped.nodesById.has("step:m-child-2"));
  assert.ok(scoped.nodesById.has("tool:child-2:tu-child-read"));
  assert.ok(scoped.nodesById.has("subagent:grand-2"));
  assert.ok(scoped.nodesById.has("step:m-grand-2"));

  // 回合 1 的旧子代理及其步不混入回合 2
  assert.equal(scoped.nodesById.has("subagent:child-old"), false);
  assert.equal(scoped.nodesById.has("step:m-old"), false);

  // 旁路 attempt 指标保留 cacheReadTokens
  const sideAttempt = scoped.nodesById.get("side-attempt:10");
  assert.ok(sideAttempt);
  assert.equal(sideAttempt.metrics.cacheReadTokens, 900);
});

test("collectHttpAttempts 汇总每次模型 HTTP 发送状态并在单次 200 Step 上附带 HTTP/Request ID", () => {
  const telemetrySpans = [
    {
      seq: 1,
      kind: "attempt",
      session: "sess-root",
      turn: "turn-1",
      messageId: "msg-1",
      attempt: 1,
      source: "main_turn",
      provider: "anthropic",
      model: "claude-sonnet",
      detail: "messages",
      httpStatus: 429,
      status: "error",
      errorCategory: "rate_limit",
      retryDelayMs: 500,
      requestId: "req_429_aaa",
      startedAtMs: T0 + 10,
      endedAtMs: T0 + 210,
    },
    {
      seq: 2,
      kind: "attempt",
      session: "sess-root",
      turn: "turn-1",
      messageId: "msg-1",
      attempt: 2,
      source: "main_turn",
      provider: "anthropic",
      model: "claude-sonnet",
      detail: "messages",
      httpStatus: 200,
      status: "completed",
      requestId: "req_200_bbb",
      startedAtMs: T0 + 710,
      endedAtMs: T0 + 1_710,
      inputTokens: 1_000,
      cacheReadTokens: 3_000,
      cacheCreationTokens: 0,
      outputTokens: 400,
    },
    {
      seq: 3,
      kind: "step",
      session: "sess-root",
      turn: "turn-1",
      messageId: "msg-1",
      source: "main_turn",
      provider: "anthropic",
      model: "claude-sonnet",
      startedAtMs: T0 + 10,
      endedAtMs: T0 + 1_710,
      inputTokens: 1_000,
      cacheReadTokens: 3_000,
      outputTokens: 400,
      status: "completed",
    },
    {
      seq: 4,
      kind: "attempt",
      session: "child-1",
      turn: "turn-child",
      messageId: "msg-c1",
      attempt: 1,
      source: "subagent",
      provider: "openai",
      model: "gpt-5",
      detail: "responses",
      httpStatus: 200,
      status: "completed",
      requestId: "req_child_ccc",
      startedAtMs: T0 + 2_000,
      endedAtMs: T0 + 2_600,
      inputTokens: 500,
      cacheReadTokens: 500,
      outputTokens: 100,
    },
    {
      seq: 5,
      kind: "step",
      session: "sess-root",
      turn: "turn-1",
      messageId: "msg-single",
      source: "main_turn",
      provider: "anthropic",
      model: "claude-sonnet",
      startedAtMs: T0 + 3_000,
      endedAtMs: T0 + 3_900,
      inputTokens: 200,
      cacheReadTokens: 800,
      outputTokens: 120,
      status: "completed",
    },
    {
      seq: 6,
      kind: "attempt",
      session: "sess-root",
      turn: "turn-1",
      messageId: "msg-single",
      attempt: 1,
      source: "main_turn",
      provider: "anthropic",
      model: "claude-sonnet",
      detail: "messages",
      httpStatus: 200,
      status: "completed",
      requestId: "req_single_200",
      startedAtMs: T0 + 3_000,
      endedAtMs: T0 + 3_900,
    },
  ];

  const { items, summary } = collectHttpAttempts(telemetrySpans, { sessionId: "sess-root" });
  assert.equal(items.length, 4);
  assert.equal(summary.total, 4);
  assert.equal(summary.okCount, 3);
  assert.equal(summary.errorCount, 1);
  assert.equal(summary.retryCount, 1);
  assert.equal(summary.maxDurationMs, 1_000);
  assert.equal(items[0].tone, "bad");
  assert.equal(items[1].tone, "ok");
  assert.equal(items[1].promptTokens, 4_000);
  assert.equal(items[1].cacheHitRate, 0.75);
  assert.equal(items[2].isSubagent, true);
  assert.equal(summary.statusCounts[0].code, "200");
  assert.equal(summary.statusCounts[0].count, 3);

  // 单次 200 Step 不展开 attempt 子行，但 Step 节点指标仍带上 httpStatus/requestId/apiOperation
  const model = buildTraceModel({ sessionId: "sess-root", rows: [], telemetrySpans });
  const singleStep = model.nodesById.get("step:msg-single");
  assert.ok(singleStep);
  assert.equal(singleStep.children.length, 0);
  assert.equal(singleStep.metrics.httpStatus, 200);
  assert.equal(singleStep.metrics.requestId, "req_single_200");
  assert.equal(singleStep.metrics.apiOperation, "messages");
  assert.equal(singleStep.metrics.attemptCount, 1);
});

test("v5 检查器纯函数：summarizeV5State、diffV5View 与 filterV5StateKeys", () => {
  const view1 = {
    status: "live",
    state: {
      control: { phase: "idle", live: true, activeWorks: [] },
      admission: { allowed: true },
      queuePolicy: { autoDrain: true },
      directory: { cwd: "/repo/zcode-plugins" },
    },
    collections: {
      queue: [],
      works: [{ id: "w-1", status: "running", command: "pnpm test" }],
      interactions: [],
      rows: [{ id: "r-1", v: 1, kind: "userInput", text: "hi" }],
    },
  };
  const sum = summarizeV5State(view1.state, view1.collections);
  assert.equal(sum.control.phase, "idle");
  assert.equal(sum.works.running, 1);
  assert.equal(sum.works.total, 1);
  assert.equal(sum.queue.autoDrain, true);
  assert.equal(sum.stateKeys.length, 4);
  assert.equal(sum.collections[0].name, "queue");
  assert.match(previewValue(view1.state.control), /phase: idle/);

  // 初始帧记录 snapshot；无变化帧返回 null
  const initDiff = diffV5View(null, view1, T0);
  assert.equal(initDiff.initial, true);
  assert.equal(diffV5View(view1, view1, T0 + 10), null);

  // 状态键变更 + 新增键 + 移除键 + collection 增改
  const view2 = {
    status: "live",
    state: {
      control: { phase: "running", live: true, activeWorks: ["w-1"] },
      queuePolicy: { autoDrain: false, reason: "approval" },
      directory: { cwd: "/repo/zcode-plugins" },
      pluginReloadWaiting: true,
    },
    collections: {
      queue: [{ id: "q-1", status: "queued" }],
      works: [{ id: "w-1", status: "completed", command: "pnpm test" }],
      interactions: [],
      rows: [
        { id: "r-1", v: 1, kind: "userInput", text: "hi" },
        { id: "r-2", v: 1, kind: "assistantText", text: "hello" },
      ],
    },
  };
  const nextDiff = diffV5View(view1, view2, T0 + 500);
  assert.ok(nextDiff);
  assert.equal(nextDiff.initial, false);
  const byKey = new Map(nextDiff.changes.map((c) => [`${c.kind}:${c.key}`, c]));
  assert.equal(byKey.get("state:control")?.op, "changed");
  assert.equal(byKey.get("state:admission")?.op, "removed");
  assert.equal(byKey.get("state:pluginReloadWaiting")?.op, "added");
  assert.deepEqual(byKey.get("collection:queue")?.added, ["q-1"]);
  assert.deepEqual(byKey.get("collection:works")?.updated, ["w-1"]);
  assert.deepEqual(byKey.get("collection:rows")?.added, ["r-2"]);

  // 过滤 state 键
  const matched = filterV5StateKeys(summarizeV5State(view2.state, view2.collections).stateKeys, "approval");
  assert.deepEqual(matched.map((item) => item.key), ["queuePolicy"]);
});
