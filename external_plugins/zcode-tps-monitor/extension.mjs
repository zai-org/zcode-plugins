import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { snapshot } from "./scripts/lib/collect-core.mjs";
import { bridgeLastError, fetchBridgeSessions, pollBridge } from "./scripts/lib/bridge.mjs";

const numbers = new Intl.NumberFormat("en-US");
// 速率只展示整数:千以下四舍五入,千以上沿用 k/M/B 缩写但不再保留小数位。
const compactRates = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 0 });
const rateValue = (value) => {
  const rounded = Math.round(value);
  return rounded < 1000 ? String(rounded) : compactRates.format(rounded).replace(/K$/, "k");
};
const countText = (value) => value == null ? "—" : numbers.format(value);
// 桥接轮询:取到数据每秒一次;探不到服务(会话主机不是远端、钩子还没跑过)时 5 秒一次
const BRIDGE_INTERVAL_MS = 1000;
const BRIDGE_RETRY_MS = 5000;

const chinese = {
  header: "会话统计",
  steps: (turns, steps) => `${countText(turns)} 轮 ${countText(steps)} 步`,
  model: "模型用时",
  tool: "工具调用用时",
  ttft: "首 token 平均（TTFT）",
  tps: "输出速度（TPS）",
  open: "📊 点击打开监控面板 →",
  seconds: (ms) => `${(ms / 1000).toFixed(1)}秒`,
  minutes: (minutes, seconds) => seconds ? `${minutes}分${seconds}秒` : `${minutes}分`,
};

const english = {
  header: "Session stats",
  steps: (turns, steps) => `${countText(turns)} ${turns === 1 ? "turn" : "turns"} · ${countText(steps)} ${steps === 1 ? "step" : "steps"}`,
  model: "Model time",
  tool: "Tool time",
  ttft: "Avg TTFT",
  tps: "Output speed (TPS)",
  open: "📊 Open TPS monitor →",
  seconds: (ms) => `${(ms / 1000).toFixed(1)}s`,
  minutes: (minutes, seconds) => seconds ? `${minutes}m ${seconds}s` : `${minutes}m`,
};

const copyForLocale = (locale) => /^zh(?:[-_]|$)/i.test(locale) ? chinese : english;

function durationText(ms, copy) {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 60_000) return copy.seconds(ms);
  const totalSeconds = Math.round(ms / 1000);
  return copy.minutes(Math.floor(totalSeconds / 60), totalSeconds % 60);
}

// 纯文本 tooltip 没有表格能力:按 CJK 双宽估算列宽,用空格把数值推到右侧。
function displayWidth(text) {
  let width = 0;
  for (const char of text) {
    width += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/u.test(char) ? 2 : 1;
  }
  return width;
}

function panelLine(label, value, width) {
  const gap = Math.max(1, width - displayWidth(label) - displayWidth(value));
  return label + " ".repeat(gap) + value;
}

// Fit a card in the 200-character slot without cutting a value or the monitor action.
function fitLines(lines, open) {
  const tooltip = [...lines, "", open].join("\n");
  if (tooltip.length <= 200) return tooltip;
  const body = lines.filter(Boolean).join("\n");
  const limit = 199 - open.length;
  const end = body.length <= limit ? body.length : Math.max(0, body.lastIndexOf("\n", limit));
  return `${body.slice(0, end)}\n${open}`;
}

// ZCode closes the tooltip whenever its content grows taller under the pointer, so the
// card always has the same rows: a value that does not exist yet shows "—".
function statsTooltip(summary, copy) {
  const { sessionTurns, turn } = summary ?? {};
  const dash = "—";
  const width = 28;
  const row = (label, value) => panelLine(label, value ?? dash, width);
  const lines = [
    panelLine(copy.header, copy.steps(sessionTurns, turn?.requests), width),
    "─".repeat(24),
    row(copy.model, durationText(turn?.modelMs, copy)),
    row(copy.tool, durationText(turn?.toolMs, copy)),
    row(copy.ttft, durationText(turn?.ttftAvgMs, copy)),
    row(copy.tps, turn?.tokPerSec == null ? dash : `${rateValue(turn.tokPerSec)} tok/s`),
  ];
  return fitLines(lines, copy.open);
}

function supportsDesktopVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:\+[\w.-]+)?$/.exec(version);
  if (!match) return false;
  const [major, minor, patch] = match.slice(1).map(Number);
  return major > 3 || (major === 3 && (minor > 18 || (minor === 18 && patch >= 2)));
}

// 扩展停用(重载/禁用/更新)时停掉桥接轮询:否则旧实例的定时器会一直对着已失效的上下文写底栏
let stopCurrent = null;
export function deactivate() {
  stopCurrent?.();
  stopCurrent = null;
}

export async function activate(ctx) {
  // The extension API version is also 1.4.0 on ZCode 3.18.0 and 3.18.1.
  let version;
  try {
    const manifest = join(process.resourcesPath, "app.asar", "package.json");
    ({ version } = JSON.parse(readFileSync(manifest, "utf8")));
  } catch {
    ctx.log.warn("Could not determine the ZCode Desktop version. TPS requires ZCode 3.18.2 or later.");
    return;
  }
  if (!supportsDesktopVersion(version)) {
    ctx.log.warn(`TPS requires ZCode 3.18.2 or later (installed: ${version}).`);
    return;
  }

  const directory = join(ctx.extension.dataPath, "rates");
  const completed = new Map();
  const estimates = new Map();
  const summaries = new Map();
  let copy = copyForLocale(Intl.DateTimeFormat().resolvedOptions().locale);
  const fileFor = (sessionId) => join(directory, `${encodeURIComponent(sessionId)}.json`);

  function show(sessionId) {
    const estimate = estimates.get(sessionId);
    const summary = summaries.get(sessionId);
    // 空闲时默认显示本轮均速(与悬停卡片一致);本轮还没有有效样本时回退到最近一段读数。
    const average = summary?.turn?.tokPerSec ?? null;
    const rate = estimate?.rate ?? average ?? completed.get(sessionId);
    const text = rate == null ? "— tok/s" : `${rateValue(rate)} tok/s`;
    const tooltip = statsTooltip(summary, copy);
    ctx.slots.update("tps", { text, tooltip }, sessionId ? { sessionId } : "app");
  }

  async function refreshStats(sessionId, current = false) {
    try {
      const { queryTurn } = await import("./scripts/token-rate.mjs");
      current ||= estimates.has(sessionId);
      summaries.set(sessionId, { ...queryTurn(sessionId, { current, composer: true }), current });
      show(sessionId);
    } catch (error) {
      ctx.log.warn("Could not refresh TPS details", error);
    }
  }

  function restore(sessionId) {
    if (!completed.has(sessionId)) {
      let rate = null;
      try {
        const saved = JSON.parse(readFileSync(fileFor(sessionId), "utf8"));
        if (Number.isFinite(saved) && saved > 0) rate = saved;
      } catch (error) {
        if (error.code !== "ENOENT") ctx.log.warn("Could not read saved token rate", error);
      }
      completed.set(sessionId, rate);
    }
    show(sessionId);
    return refreshStats(sessionId);
  }

  function restoreVisible(sessions) {
    return Promise.all(sessions
      .filter(({ sessionId }) => !estimates.has(sessionId))
      .map(({ sessionId }) => restore(sessionId)));
  }

  // 远程工作区桥接(WSL 等,见 scripts/lib/bridge.mjs):桌面端只把本地工作区的会话登记
  // 给扩展,登记不到的会话改由桥接数据驱动。底栏按「应用 → 工作区 → 会话」叠加取值,
  // 会话级只要有会话 ID 就能生效,不需要会话被登记。
  const workbench = new Set();
  const trackWorkbench = (sessions) => {
    workbench.clear();
    for (const { sessionId } of sessions) workbench.add(sessionId);
    return sessions;
  };
  let bridgeLanes = [];
  const bridgeShown = new Map(); // sessionId -> 已写进底栏的 { text, tooltip },变了才再写
  // 排障开关:数据目录里放一个空的 bridge.debug 文件(或设 TPS_BRIDGE_DEBUG)才写
  // bridge.debug.log,只记状态变化与实际写入;超过 64 KB 截掉前一半
  const bridgeDebug = join(ctx.extension.dataPath, "bridge.debug");
  const bridgeDebugLog = `${bridgeDebug}.log`;
  function bridgeLog(event, detail = {}) {
    if (!process.env.TPS_BRIDGE_DEBUG && !existsSync(bridgeDebug)) return;
    try {
      if (existsSync(bridgeDebugLog) && statSync(bridgeDebugLog).size > 64 * 1024) {
        writeFileSync(bridgeDebugLog, readFileSync(bridgeDebugLog, "utf8").split("\n").slice(-200).join("\n"));
      }
      appendFileSync(bridgeDebugLog, `${JSON.stringify({ time: new Date().toISOString(), event, ...detail })}\n`);
    } catch {}
  }
  async function showBridge() {
    if (stopped) return;
    for (const lane of bridgeLanes) {
      // 工作台里的会话由生成事件驱动,桥接不抢
      if (workbench.has(lane.sessionId)) continue;
      const average = lane.turn?.tokPerSec ?? null;
      const rate = average ?? lane.latest?.tokPerSec;
      const text = rate == null ? "— tok/s" : `${rateValue(rate)} tok/s`;
      const summary = { sessionTurns: lane.turns, turn: lane.turn ?? null };
      const tooltip = statsTooltip(summary, copy);
      const previous = bridgeShown.get(lane.sessionId);
      if (previous?.text === text && previous.tooltip === tooltip) continue;
      ctx.slots.update("tps", { text, tooltip }, { sessionId: lane.sessionId });
      bridgeShown.set(lane.sessionId, { text, tooltip });
      bridgeLog("show", { sessionId: lane.sessionId, text });
    }
  }
  const refreshBridge = () => showBridge().catch((error) => ctx.log.warn("Could not show the TPS bridge", error));
  let bridgeUp = false;
  let bridgeError = null;
  let bridgeTimer;
  let stopped = false;
  const stopBridge = () => {
    stopped = true;
    if (bridgeTimer) clearTimeout(bridgeTimer);
  };
  stopCurrent = stopBridge;
  async function pollBridgeTick() {
    if (stopped) return;
    // 取不到就沿用上一轮数据;探不到服务(会话主机不是远端、钩子还没跑过)时放慢重试
    let lanes = null;
    let failed = false;
    try {
      lanes = await fetchBridgeSessions();
      if (stopped) return;
      if (lanes) {
        bridgeLanes = lanes;
        await showBridge();
      }
    } catch (error) {
      if (stopped) return;
      failed = true;
      ctx.log.warn("Could not read the TPS bridge", error);
    }
    // 只在状态变化时记日志:连上、断开,或断开期间失败原因变了
    const error = lanes ? null : bridgeLastError();
    if (!!lanes !== bridgeUp || (error && error !== bridgeError)) {
      bridgeUp = !!lanes;
      bridgeError = error;
      bridgeLog(bridgeUp ? "up" : "down", { sessions: lanes?.length ?? 0, ...(error ? { error } : {}) });
    }
    if (stopped) return;
    bridgeTimer = setTimeout(pollBridgeTick, lanes && !failed ? BRIDGE_INTERVAL_MS : BRIDGE_RETRY_MS);
    bridgeTimer.unref?.();
  }
  if (pollBridge()) {
    bridgeTimer = setTimeout(pollBridgeTick, 0);
    bridgeTimer.unref?.();
  }
  show(null);
  ctx.env?.onDidChange?.(({ locale }) => {
    const next = copyForLocale(locale);
    if (next === copy) return;
    copy = next;
    show(null);
    for (const sessionId of new Set([...completed.keys(), ...estimates.keys()])) show(sessionId);
    refreshBridge();
  });
  ctx.views.register("dashboard", {
    entry: "./dashboard/index.html",
    tools: {
      sessions: {
        async run(_input, { view }) {
          const { querySessions } = await import("./scripts/token-rate.mjs");
          const data = querySessions();
          const sessions = data.sessions.map((session) => {
            const estimate = estimates.get(session.sessionId)?.rate;
            const requestRate = estimate ?? completed.get(session.sessionId);
            if (requestRate == null) return session;
            return { ...session, requestRate, requestRateEstimated: estimate != null };
          });
          // 远端会话只存在于会话主机的 usage 库,并入泳道;同 ID 时以本机数据为准
          const lanes = new Map(bridgeLanes.map((lane) => [lane.sessionId, lane]));
          for (const session of sessions) lanes.set(session.sessionId, session);
          const merged = [...lanes.values()].sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0));
          const total = (data.total ?? data.sessions.length) + merged.length - sessions.length;
          return { ...data, sessions: merged, total, focusedSessionId: view.sessionId };
        },
      },
      metrics: { run: () => snapshot({}) },
    },
  });
  ctx.commands.register("open-dashboard", ({ scope }) => {
    const target = scope.kind === "session" ? { sessionId: scope.sessionId }
      : scope.kind === "workspace" ? { workspace: scope.workspace }
        : "app";
    return ctx.views.open("dashboard", target);
  });
  ctx.workbench.onDidChange(({ sessions }) => restoreVisible(trackWorkbench(sessions)));
  ctx.models.onDidGenerate(({ sessionId, requestId, phase, outputTokensPerSecond: rate }) => {
    if (!Number.isFinite(rate) || rate <= 0) return;
    const previous = estimates.get(sessionId);
    const newRequest = !previous || previous.requestId !== requestId;
    if (phase === "streaming") {
      estimates.set(sessionId, { requestId, rate });
      show(sessionId);
      return newRequest ? refreshStats(sessionId, true) : undefined;
    }

    estimates.delete(sessionId);
    completed.set(sessionId, rate);
    show(sessionId);
    const destination = fileFor(sessionId);
    try {
      mkdirSync(directory, { recursive: true });
      writeFileSync(`${destination}.tmp`, JSON.stringify(rate), { mode: 0o600 });
      renameSync(`${destination}.tmp`, destination);
    } catch (error) {
      ctx.log.warn("Could not save completed token rate", error);
    }
    return refreshStats(sessionId, true);
  });
  await restoreVisible(trackWorkbench(await ctx.workbench.visibleSessions()));
}
