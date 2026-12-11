import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const numbers = new Intl.NumberFormat("en-US");
const compactRates = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 0 });
const rateValue = (value) => {
  const rounded = Math.round(value);
  return rounded < 1000 ? String(rounded) : compactRates.format(rounded).replace(/K$/, "k");
};
const countText = (value) => value == null ? "—" : numbers.format(value);

const chinese = {
  header: "会话统计",
  steps: (turns, steps) => `${countText(turns)} 轮 ${countText(steps)} 步`,
  model: "模型用时",
  tool: "工具调用用时",
  ttft: "首 token 平均（TTFT）",
  tps: "输出速度（TPS）",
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

function statsTooltip(summary, copy) {
  const { sessionTurns, turn } = summary ?? {};
  const dash = "—";
  const width = 28;
  const row = (label, value) => panelLine(label, value ?? dash, width);
  return [
    panelLine(copy.header, copy.steps(sessionTurns, turn?.requests), width),
    "─".repeat(24),
    row(copy.model, durationText(turn?.modelMs, copy)),
    row(copy.tool, durationText(turn?.toolMs, copy)),
    row(copy.ttft, durationText(turn?.ttftAvgMs, copy)),
    row(copy.tps, turn?.tokPerSec == null ? dash : `${rateValue(turn.tokPerSec)} tok/s`),
  ].join("\n");
}

function supportsDesktopVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:\+[\w.-]+)?$/.exec(version);
  if (!match) return false;
  const [major, minor, patch] = match.slice(1).map(Number);
  return major > 3 || (major === 3 && (minor > 18 || (minor === 18 && patch >= 2)));
}

export async function activate(ctx) {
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
    const average = summary?.turn?.tokPerSec ?? null;
    const rate = estimate?.rate ?? average ?? completed.get(sessionId);
    const text = rate == null ? "— tok/s" : `${rateValue(rate)} tok/s`;
    const tooltip = statsTooltip(summary, copy);
    ctx.slots.update("tps", { text, tooltip }, sessionId ? { sessionId } : "app");
  }

  async function refreshStats(sessionId) {
    try {
      const { queryTurn } = await import("./scripts/token-rate.mjs");
      summaries.set(sessionId, queryTurn(sessionId, { composer: true }));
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

  const workbench = new Set();
  const trackWorkbench = (sessions) => {
    workbench.clear();
    for (const { sessionId } of sessions) workbench.add(sessionId);
    return sessions;
  };

  show(null);
  ctx.env?.onDidChange?.(({ locale }) => {
    const next = copyForLocale(locale);
    if (next === copy) return;
    copy = next;
    show(null);
    for (const sessionId of new Set([...completed.keys(), ...estimates.keys(), ...summaries.keys()])) show(sessionId);
  });

  // composer.status 必须绑定一个命令;点击状态位时刷新当前会话的悬停统计。
  ctx.commands.register("refresh", ({ scope }) => {
    const sessionId = scope.kind === "session" ? scope.sessionId : [...workbench][0];
    return sessionId ? refreshStats(sessionId) : undefined;
  });
  ctx.workbench.onDidChange(({ sessions }) => restoreVisible(trackWorkbench(sessions)));
  ctx.models.onDidGenerate(({ sessionId, requestId, phase, outputTokensPerSecond: rate }) => {
    if (!Number.isFinite(rate) || rate <= 0) return;
    if (phase === "streaming") {
      estimates.set(sessionId, { requestId, rate });
      show(sessionId);
      return;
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
    return refreshStats(sessionId);
  });
  await restoreVisible(trackWorkbench(await ctx.workbench.visibleSessions()));
}
