// z-devtools 底部多插槽与 userConfig 开关接线测试（零外部依赖，仅用 node:test）。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Devtools } from "../plugins/z-devtools/lib/devtools.mjs";
import {
  DEFAULT_FOOTER_SETTINGS,
  FOOTER_SLOTS,
  footerSettingsFrom,
  footerSlotsOf,
  sameStatus,
  sessionCacheSummary,
  statusOf,
} from "../plugins/z-devtools/ui/js/derive.mjs";

const T0 = 1_700_000_000_000;

function makeLiveView({ used = 307_208, max = 1_000_000, compactAt = 907_000, phase = "running", tool = "Bash", apiRetry = null, lastError = null, interactions = [] } = {}) {
  return {
    status: "live",
    state: {
      usage: { contextWindow: { used, max, autoCompactThreshold: compactAt } },
      control: { phase, apiRetry, lastError },
      config: { model: "glm-5.4-fast", mode: "build" },
    },
    collections: {
      interactions,
      rows: tool ? [{ kind: "toolCall", id: "tc-1", toolName: tool, status: "running" }] : [],
    },
  };
}

function makeStep(overrides = {}) {
  return {
    seq: 38,
    tps: 123.4,
    cacheHitRate: 1,
    ttftMs: 7073,
    inputTokens: 10,
    outputTokens: 6367,
    cacheReadTokens: 300_000,
    cacheCreationTokens: 0,
    ...overrides,
  };
}

test("plugin.json 的插槽与 userConfig 与 FOOTER_SLOTS 保持唯一来源一致", async () => {
  const manifest = JSON.parse(
    await readFile(new URL("../plugins/z-devtools/.zcode-plugin/plugin.json", import.meta.url), "utf8"),
  );
  assert.equal(manifest.name, "z-devtools");
  const launcherSlot = manifest.extension.slots.find((slot) => slot.id === "launcher");
  assert.equal(launcherSlot?.title, "Z DevTools");
  assert.equal(manifest.extension.pages?.[0]?.title, "Z DevTools");
  const allSlots = manifest.extension.slots;
  assert.ok(allSlots.length <= 8, "插槽总数不能超过宿主上限 8");

  const footerDecls = allSlots.filter((slot) => slot.surface === "composer.footer");
  assert.deepEqual(
    footerDecls.map((slot) => slot.id),
    FOOTER_SLOTS.map((item) => item.slotId),
  );
  // 确认清单 id 的字典序与展示顺序一致（UI 按 <plugin>/<slot> 排序）
  const sortedIds = footerDecls.map((slot) => slot.id).sort((a, b) => a.localeCompare(b));
  assert.deepEqual(
    footerDecls.map((slot) => slot.id),
    sortedIds,
  );

  for (const item of FOOTER_SLOTS) {
    const option = manifest.userConfig?.[item.configKey];
    assert.ok(option, `缺少 userConfig.${item.configKey}`);
    assert.equal(option.type, "boolean");
    assert.equal(option.default, item.defaultEnabled);
  }
});

test("footerSettingsFrom 规范化布尔与字符串配置，并对非法值回退缺省", () => {
  const defaults = footerSettingsFrom({});
  assert.deepEqual(defaults.settings, DEFAULT_FOOTER_SETTINGS);
  assert.deepEqual(defaults.problems, []);

  const parsed = footerSettingsFrom({
    footer_show_context: false,
    footer_show_tps: "false",
    footer_show_ttft: true,
    footer_show_cache: "true",
    footer_show_activity: "bogus",
  });
  assert.deepEqual(parsed.settings, {
    context: false,
    tps: false,
    cache: true,
    ttft: true,
    activity: false,
  });
  assert.equal(parsed.problems.length, 1);
  assert.match(parsed.problems[0], /footer_show_activity/);
});

test("footerSlotsOf 按配置分别计算 5 个插槽的文案、语义色与悬停提示", () => {
  const view = makeLiveView({ used: 850_000, max: 1_000_000, phase: "running", tool: "Bash" });
  const step = makeStep({ ttftMs: 7073 });

  // 默认配置：ctx / tps / cache 开启，ttft / activity 关闭
  const def = footerSlotsOf(view, step);
  assert.equal(def["footer-01-ctx"].text, "ctx 85%");
  assert.equal(def["footer-01-ctx"].tone, "warning");
  assert.match(def["footer-01-ctx"].tooltip, /^Z DevTools · /);
  assert.match(def["footer-01-ctx"].tooltip, /850000\/1000000/);
  assert.equal(def["footer-02-tps"].text, "123 tok/s");
  assert.equal(def["footer-02-tps"].tone, null);
  assert.equal(def["footer-03-cache"].text, "cache 100%");
  assert.match(def["footer-03-cache"].tooltip, /read 300000/);
  assert.equal(def["footer-04-ttft"], null);
  assert.equal(def["footer-05-activity"], null);

  // 开启 ttft 与 activity，关闭 context，并校验毫秒与分钟格式
  const withTtftAndActivity = footerSlotsOf(view, makeStep({ ttftMs: 420 }), {
    settings: { ...DEFAULT_FOOTER_SETTINGS, context: false, ttft: true, activity: true },
  });
  assert.equal(withTtftAndActivity["footer-01-ctx"], null);
  assert.equal(withTtftAndActivity["footer-04-ttft"].text, "TTFT 420ms");
  assert.equal(withTtftAndActivity["footer-05-activity"].text, "▶ Bash");
  assert.equal(withTtftAndActivity["footer-05-activity"].tone, null);

  const longTtft = footerSlotsOf(null, makeStep({ ttftMs: 65_000 }), {
    settings: { ...DEFAULT_FOOTER_SETTINGS, ttft: true },
  });
  assert.equal(longTtft["footer-04-ttft"].text, "TTFT 1m05s");

  // 开启 activity 时的重试与错误语义色
  const withActivity = { ...DEFAULT_FOOTER_SETTINGS, activity: true };
  const retryView = makeLiveView({ phase: "running", tool: null, apiRetry: { attempt: 2, max: 5, reason: "429" } });
  const retrySlots = footerSlotsOf(retryView, step, { settings: withActivity });
  assert.equal(retrySlots["footer-05-activity"].text, "retry 2/5");
  assert.equal(retrySlots["footer-05-activity"].tone, "warning");
  assert.match(retrySlots["footer-05-activity"].tooltip, /429/);

  const errView = makeLiveView({ phase: "error", tool: null, lastError: { code: "rate_limit", message: "slow down" } });
  const errSlots = footerSlotsOf(errView, step, { settings: withActivity });
  assert.equal(errSlots["footer-05-activity"].text, "error");
  assert.equal(errSlots["footer-05-activity"].tone, "danger");
  assert.match(errSlots["footer-05-activity"].tooltip, /rate_limit/);

  // idle 时不显示活动，合并 statusOf 仍保持兼容
  const idleSlots = footerSlotsOf(view, step, { idle: true, settings: withActivity });
  assert.equal(idleSlots["footer-05-activity"], null);
  assert.equal(statusOf(view, step, { idle: true }).text, "ctx 85% · 123 tok/s · cache 100%");

  assert.equal(sameStatus(null, null), true);
  assert.equal(sameStatus(null, { text: null, tone: null, tooltip: null }), false);
});

function createHarness(dir, { initialConfig, deferConfigGet = false, omitConfig = false } = {}) {
  const handlers = new Map();
  const slotCalls = [];
  const published = new Map();
  const watchListeners = new Map();
  const contextListeners = new Set();
  const configListeners = new Set();

  let sessions = [{ sessionId: "sess-1", updatedAtMs: T0 }];
  const stepsBySession = new Map([["sess-1", [makeStep()]]]);

  let resolveConfigGet = null;
  const configApi = omitConfig
    ? undefined
    : {
        get() {
          if (!deferConfigGet) return Promise.resolve(initialConfig ?? {});
          return new Promise((resolve) => {
            resolveConfigGet = resolve;
          });
        },
        onDidChange(fn) {
          configListeners.add(fn);
          return { dispose() { configListeners.delete(fn); } };
        },
      };

  const ctx = {
    plugin: { id: "z-devtools", version: "0.3.1", dataPath: dir },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    slots: {
      async set(slot, value, options) {
        const session = options?.session ?? null;
        slotCalls.push({ slot, value, session });
        const key = `${session}:${slot}`;
        if (value === null) published.delete(key);
        else published.set(key, value);
      },
    },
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
    ...(configApi ? { config: configApi } : {}),
    sessions: {
      watch(target, listener) {
        assert.deepEqual(target, { sessionId: target.sessionId });
        watchListeners.set(target.sessionId, listener);
        return {
          dispose() {
            if (watchListeners.get(target.sessionId) === listener) watchListeners.delete(target.sessionId);
          },
        };
      },
      query: async () => [],
    },
    context: {
      sessions: () => sessions,
      steps: (sid) => stepsBySession.get(sid) ?? [],
      dropped: () => 0,
      onDidChange(fn) {
        contextListeners.add(fn);
        return { dispose() { contextListeners.delete(fn); } };
      },
      usage: async () => ({ totalTokens: 0, maxTokens: 1_000_000, percentage: 0, model: "m", autoCompact: true, categories: [] }),
      totals: async () => ({ inputTokens: 0, outputTokens: 0 }),
    },
    subscriptions: [],
  };

  return {
    ctx,
    handlers,
    slotCalls,
    published,
    emitWatch(sessionId, view) {
      watchListeners.get(sessionId)?.(view);
    },
    emitConfig(values) {
      for (const fn of configListeners) fn(values);
    },
    resolveDeferredConfig(values) {
      resolveConfigGet?.(values);
    },
    setContextData(nextSessions, nextStepsEntries) {
      sessions = nextSessions;
      stepsBySession.clear();
      for (const [sid, list] of nextStepsEntries) stepsBySession.set(sid, list);
      for (const fn of contextListeners) fn(nextSessions.map((item) => item.sessionId));
    },
  };
}

test("Devtools 接线：启动先读 userConfig、按差异写入与清除插槽、配置变更实时同步（含已淘汰会话）", async () => {
  const dir = await mkdtemp(join(tmpdir(), "z-devtools-footer-"));
  try {
    const h = createHarness(dir, {
      initialConfig: { footer_show_cache: false, footer_show_ttft: true, footer_show_activity: true },
    });
    const dev = new Devtools(h.ctx);
    await dev.start();

    // 启动前已读配置：不会先闪出被禁用的 cache 插槽
    assert.equal(h.slotCalls.some((call) => call.slot === "footer-03-cache"), false);
    assert.equal(h.published.get("sess-1:footer-02-tps")?.text, "123 tok/s");
    assert.equal(h.published.get("sess-1:footer-04-ttft")?.text, "TTFT 7.1s");

    // 会话 watch 推来 ctx 与运行中活动
    h.emitWatch("sess-1", makeLiveView({ used: 307_208, max: 1_000_000, phase: "running", tool: "Bash" }));
    assert.equal(h.published.get("sess-1:footer-01-ctx")?.text, "ctx 31%");
    assert.equal(h.published.get("sess-1:footer-05-activity")?.text, "▶ Bash");

    // 同一帧重复到达不重复发 slots.set
    const countBeforeDup = h.slotCalls.length;
    h.emitWatch("sess-1", makeLiveView({ used: 307_208, max: 1_000_000, phase: "running", tool: "Bash" }));
    assert.equal(h.slotCalls.length, countBeforeDup);

    // 活动结束变为 completed：应清除 footer-05-activity（发 null），其余插槽不动
    h.emitWatch("sess-1", makeLiveView({ used: 307_208, max: 1_000_000, phase: "completed", tool: null }));
    assert.equal(h.published.has("sess-1:footer-05-activity"), false);
    assert.equal(h.slotCalls.at(-1).slot, "footer-05-activity");
    assert.equal(h.slotCalls.at(-1).value, null);
    assert.equal(h.published.get("sess-1:footer-01-ctx")?.text, "ctx 31%");

    // 推入另外 4 个更活跃会话，让 sess-1 被淘汰出跟踪集合（untrack），但它的已发布插槽仍在
    h.setContextData(
      [
        { sessionId: "sess-1", updatedAtMs: T0 },
        { sessionId: "sess-2", updatedAtMs: T0 + 1 },
        { sessionId: "sess-3", updatedAtMs: T0 + 2 },
        { sessionId: "sess-4", updatedAtMs: T0 + 3 },
        { sessionId: "sess-5", updatedAtMs: T0 + 4 },
      ],
      [
        ["sess-1", [makeStep()]],
        ["sess-2", [makeStep()]],
        ["sess-3", [makeStep()]],
        ["sess-4", [makeStep()]],
        ["sess-5", [makeStep()]],
      ],
    );

    // 打开 sess-2 的页面并挂起 wait，随后修改配置：关闭 context/ttft、开启 cache
    const snap = await h.handlers.get("attach")({}, { session: "sess-2" });
    assert.equal(snap.footerSettings.cache, false);
    assert.equal(snap.footerSettings.ttft, true);
    const waiting = h.handlers.get("wait")({ epoch: snap.epoch, after: snap.revision }, { session: "sess-2" });

    h.emitConfig({ footer_show_context: false, footer_show_cache: true, footer_show_ttft: false });
    const woke = await waiting;
    assert.ok(woke.revision > snap.revision);

    const nextSnap = await h.handlers.get("snapshot")({}, { session: "sess-2" });
    assert.equal(nextSnap.footerSettings.context, false);
    assert.equal(nextSnap.footerSettings.cache, true);
    assert.equal(nextSnap.footerSettings.ttft, false);

    // 正在跟踪的 sess-2 与已被淘汰的 sess-1 均已同步更新
    assert.equal(h.published.has("sess-1:footer-01-ctx"), false);
    assert.equal(h.published.has("sess-1:footer-04-ttft"), false);
    assert.equal(h.published.get("sess-1:footer-03-cache")?.text, "cache 100%");
    assert.equal(h.published.get("sess-2:footer-03-cache")?.text, "cache 100%");
    assert.equal(h.published.has("sess-2:footer-04-ttft"), false);

    dev.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("启动竞态与旧运行时：晚到的 config.get 不覆盖较新的 onDidChange，无 ctx.config 时用缺省", async () => {
  const dir = await mkdtemp(join(tmpdir(), "z-devtools-race-"));
  try {
    // 竞态：config.get() 挂起期间收到 onDidChange，后解析的旧 config.get() 不得覆盖
    const h = createHarness(dir, { deferConfigGet: true });
    const dev = new Devtools(h.ctx);
    const starting = dev.start();
    h.emitConfig({ footer_show_tps: false, footer_show_ttft: true });
    h.resolveDeferredConfig({ footer_show_tps: true, footer_show_ttft: false });
    await starting;

    assert.equal(h.published.has("sess-1:footer-02-tps"), false);
    assert.equal(h.published.get("sess-1:footer-04-ttft")?.text, "TTFT 7.1s");
    dev.stop();

    // 旧运行时没有 ctx.config：同步启动不抛错，使用缺省开关
    const legacy = createHarness(dir, { omitConfig: true });
    const legacyDev = new Devtools(legacy.ctx);
    legacyDev.start();
    assert.equal(legacy.published.get("sess-1:footer-02-tps")?.text, "123 tok/s");
    assert.equal(legacy.published.get("sess-1:footer-03-cache")?.text, "cache 100%");
    assert.equal(legacy.published.has("sess-1:footer-04-ttft"), false);
    legacyDev.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("sessionCacheSummary 优先按 session.usage.requestStats 算累计命中率并兼容回退", () => {
  // 真实 Rust 服务端形态：顶层跳过 main_turn 的 cacheReadTokens（为 0），主循环累计在 requestStats 里
  const realTotals = {
    inputTokens: 107_910,
    outputTokens: 25_000,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    requestStats: {
      requests: 12,
      inputTokens: 884_866,
      cacheReadTokens: 706_368,
      unknownCacheUsage: false,
    },
  };
  const real = sessionCacheSummary(realTotals);
  assert.ok(Math.abs(real.hitRate - 706_368 / 884_866) < 1e-9);
  assert.equal(real.cacheReadTokens, 706_368);

  // 旁路请求也有缓存读时，cacheReadTokens 合并互斥两部分，命中率沿用主循环 requestStats 口径
  const withSide = sessionCacheSummary({
    ...realTotals,
    cacheReadTokens: 500,
  });
  assert.ok(Math.abs(withSide.hitRate - 706_368 / 884_866) < 1e-9);
  assert.equal(withSide.cacheReadTokens, 706_868);

  // 真实的 0% 命中与未知缓存用量区分开
  const genuineZero = sessionCacheSummary({
    inputTokens: 50_000,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    requestStats: { requests: 3, inputTokens: 50_000, cacheReadTokens: 0, unknownCacheUsage: false },
  });
  assert.equal(genuineZero.hitRate, 0);

  const unknown = sessionCacheSummary({
    inputTokens: 50_000,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    requestStats: { requests: 3, inputTokens: 50_000, cacheReadTokens: 0, unknownCacheUsage: true },
  });
  assert.equal(unknown.hitRate, null);

  // 无 requestStats 时依次回退到 liveState.usage.cacheHit、旧版顶层 totals、以及 steps 累计
  const fromLive = sessionCacheSummary(null, { liveState: { usage: { cacheHit: { hitRate: 0.74 } } } });
  assert.equal(fromLive.hitRate, 0.74);

  const fromLegacyTop = sessionCacheSummary({ inputTokens: 1_000, cacheReadTokens: 3_000, cacheCreationTokens: 0 });
  assert.equal(fromLegacyTop.hitRate, 0.75);
  assert.equal(fromLegacyTop.cacheReadTokens, 3_000);

  const fromSteps = sessionCacheSummary(
    { inputTokens: 100_000, cacheReadTokens: 0, cacheCreationTokens: 0 },
    {
      steps: [
        { inputTokens: 7_075, cacheReadTokens: 20_736, cacheCreationTokens: 0 },
        { inputTokens: 5_483, cacheReadTokens: 72_896, cacheCreationTokens: 0 },
      ],
    },
  );
  assert.ok(Math.abs(fromSteps.hitRate - (20_736 + 72_896) / (27_811 + 78_379)) < 1e-9);
  assert.equal(fromSteps.cacheReadTokens, 20_736 + 72_896);
});

test("Devtools.recordChanges 只在压缩标记成功时记录变化，不把 running/failed/noop 误记为压缩", async () => {
  const dir = await mkdtemp(join(tmpdir(), "z-devtools-compact-"));
  try {
    const h = createHarness(dir);
    const dev = new Devtools(h.ctx);
    await dev.start();

    const frameWith = (rows) => ({
      status: "live",
      state: {
        usage: { contextWindow: { used: 100_000, max: 1_000_000 } },
        control: { phase: "running" },
        config: { model: "glm-5.4-fast", mode: "build" },
      },
      collections: { interactions: [], rows },
    });

    // 首帧建基线
    h.emitWatch("sess-1", frameWith([]));
    // 压缩进行中占位行与失败/noop 标记不应计入 changes
    h.emitWatch("sess-1", frameWith([
      { id: "c-1", kind: "timelineMarker", marker: "compact", createdAt: T0 + 100, detail: { type: "compact", status: "running" } },
      { id: "c-fail", kind: "timelineMarker", marker: "compact", createdAt: T0 + 200, detail: { type: "compact", status: "failed" } },
      { id: "c-noop", kind: "timelineMarker", marker: "compact", createdAt: T0 + 300, detail: { type: "compact", status: "noop" } },
    ]));
    let snap = await h.handlers.get("snapshot")({}, { session: "sess-1" });
    assert.equal(snap.changes.length, 0);

    // 同一行 c-1 变为 success 后应准确记录一次，后续重复帧不重复记录
    const doneRow = { id: "c-1", kind: "timelineMarker", marker: "compact", createdAt: T0 + 400, detail: { type: "compact", status: "success" } };
    h.emitWatch("sess-1", frameWith([doneRow]));
    h.emitWatch("sess-1", frameWith([doneRow]));
    snap = await h.handlers.get("snapshot")({}, { session: "sess-1" });
    assert.equal(snap.changes.length, 1);
    assert.equal(snap.changes[0].kind, "compaction");
    assert.equal(snap.changes[0].detail.status, "success");

    dev.stop();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
