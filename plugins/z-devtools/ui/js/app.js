// Z DevTools 的页面（开在右侧面板，z-code rust-cli/extensions.md §18）：标签绑定打开它时的会话。页面只画：扩展给 snapshot（步、分项、诊断、状态条），
// 会话的行与 state 由页面自己的只读连接订；更早的行点「加载更早的行」时用 rows.range 翻。
import { copyButton, h, isRestoringScroll, preserveScroll, replace, shortId } from "./dom.js";
import { boundSession, createPump, host, openSession, query, request, settle, subscribeSession } from "./host.js";
import { t, toggleLang } from "./i18n.js";
import { httpTab } from "./tabs-http.js";
import { errors, hooks, isFailedRow, subagents, timeline, tools } from "./tabs-rows.js";
import { cache, context, exporter, overview } from "./tabs-session.js";
import { v5Inspector } from "./tabs-v5.js";
import { collectHttpAttempts } from "./trace.mjs";
import { diffV5View } from "./v5.mjs";

const READ_GRANTS = ["sessions.read", "sessions.write", "sessions.fullAccess"];
const TAB_KEY = "z-devtools.tab";
const TABS = {
  overview,
  timeline,
  http: httpTab,
  cache,
  context,
  tools,
  subagents,
  hooks,
  v5: v5Inspector,
  errors,
  export: exporter,
};
const SNAPSHOT_TABS = new Set(["overview", "timeline", "http", "cache", "context"]);
const OLDER_PAGE = 200;
const LIVE_REFRESH_MS = 250;
const SCROLL_HOLD_MS = 320;
const V5_DIFF_MAX = 100;

const app = document.getElementById("app");
const ui = {
  model: null,
  pump: { state: "connecting", code: null },
  live: null,
  liveError: null,
  unsubscribe: null,
  older: new Map(),
  olderInfo: { hasMore: true, loading: false },
  v5Diffs: [],
  v5DiffSeq: 0,
  v5DiffPaused: false,
  v5DiffVersion: 0,
  prevLiveForDiff: null,
  tab: initialTab(),
  views: new Map(),
  /** 本地状态、扩展快照、会话订阅各自的渲染版本 */
  version: 0,
  snapshotVersion: 0,
  liveVersion: 0,
  drawn: null,
};

function initialTab() {
  try {
    const saved = window.localStorage.getItem(TAB_KEY);
    if (saved && saved in TABS) return saved;
  } catch {
    // 存储不可用时从概览开始
  }
  return "overview";
}

const byRowOrder = (a, b) => {
  const seq = Number(a.createdAtSeq ?? 0) - Number(b.createdAtSeq ?? 0);
  if (seq !== 0) return seq;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

const env = {
  model: () => ui.model,
  live: () => ui.live,
  liveError: () => ui.liveError,
  canRead: () => (ui.model?.granted ?? []).some((item) => READ_GRANTS.includes(item)),
  canObserve: () => (ui.model?.granted ?? []).includes("context.observe"),
  request,
  /** 页面自己的只读查询，结局是 { ok, value } 或 { ok: false, code, message }；可指定 sessionId（读子代理会话） */
  settleQuery: (type, params, sessionId = boundSession) => settle(query(type, params, sessionId)),
  openSession,
  boundSession: () => boundSession,
  v5Diffs: () => ui.v5Diffs,
  v5DiffPaused: () => ui.v5DiffPaused,
  setV5DiffPaused(paused) {
    ui.v5DiffPaused = Boolean(paused);
    ui.v5DiffVersion += 1;
  },
  clearV5Diffs() {
    ui.v5Diffs = [];
    ui.v5DiffVersion += 1;
  },
  /** 订到的行加上翻出来的更早的行（订到的优先：它们是最新的） */
  rows: () => {
    const merged = new Map(ui.older);
    for (const row of ui.live?.collections?.rows ?? []) merged.set(row.id, row);
    return [...merged.values()].sort(byRowOrder);
  },
  rowsInfo: () => ({ loaded: env.rows().length, ...ui.olderInfo }),
  async loadOlder() {
    if (ui.olderInfo.loading) return;
    const oldest = env.rows()[0];
    ui.olderInfo = { ...ui.olderInfo, loading: true };
    schedule();
    const page = await env.settleQuery("rows.range", { limit: OLDER_PAGE, ...(oldest ? { beforeId: oldest.id } : {}) });
    if (page.ok) {
      for (const row of page.value?.rows ?? []) ui.older.set(row.id, row);
      ui.olderInfo = { hasMore: Boolean(page.value?.hasMore) && (page.value?.rows ?? []).length > 0, loading: false };
    } else ui.olderInfo = { hasMore: true, loading: false };
    schedule();
  },
  rerender: () => schedule(),
};

const pump = createPump({
  onSnapshot(snapshot) {
    ui.model = snapshot;
    ensureLive();
    schedule("snapshot");
  },
  onStatus(status) {
    ui.pump = { state: status.state, code: status.code ?? null };
    schedule();
  },
});

/** 有读的授权时按 sessionId 订这个会话；授权撤掉时 Host 结束订阅（failed），重新授予之后再订 */
function ensureLive() {
  if (!boundSession || !env.canRead()) return;
  if (ui.unsubscribe && !ui.liveError) return;
  ui.unsubscribe?.();
  ui.liveError = null;
  ui.unsubscribe = subscribeSession((view) => {
    if (view.status === "failed") {
      ui.live = null;
      ui.liveError = view.error?.code ?? "failed";
      schedule("live");
      return;
    }
    if (!ui.v5DiffPaused) {
      const diff = diffV5View(ui.prevLiveForDiff, view);
      if (diff) {
        ui.v5DiffSeq += 1;
        ui.v5Diffs.push({ seq: ui.v5DiffSeq, ...diff });
        if (ui.v5Diffs.length > V5_DIFF_MAX) ui.v5Diffs.splice(0, ui.v5Diffs.length - V5_DIFF_MAX);
        ui.v5DiffVersion += 1;
      }
    }
    ui.prevLiveForDiff = view;
    ui.live = view;
    ui.liveError = null;
    schedule("live");
  });
}

let frame = 0;
let liveTimer = 0;
let scrollHoldTimer = 0;
let scrollHolding = false;
let lastRender = -Infinity;
let pending = false;
const pressedPointers = new Set();

// 合并流式更新，始终使用最新数据。用户操作走下一帧，不等实时更新或滚动暂缓的间隔。
function schedule(kind) {
  if (kind === "live") ui.liveVersion += 1;
  else if (kind === "snapshot") ui.snapshotVersion += 1;
  else ui.version += 1;
  pending = true;
  if (!kind) {
    // 主动点击/交互立刻解除滚动暂缓，保证响应不卡顿
    clearTimeout(scrollHoldTimer);
    scrollHoldTimer = 0;
    scrollHolding = false;
    queueRender();
  } else if (!frame && !liveTimer && pressedPointers.size === 0 && !scrollHolding) {
    liveTimer = setTimeout(() => {
      liveTimer = 0;
      queueRender();
    }, Math.max(0, lastRender + LIVE_REFRESH_MS - performance.now()));
  }
}

function queueRender() {
  if (!pending || frame || pressedPointers.size > 0 || scrollHolding) return;
  clearTimeout(liveTimer);
  liveTimer = 0;
  frame = requestAnimationFrame(() => {
    frame = 0;
    if (pressedPointers.size > 0 || scrollHolding) return;
    pending = false;
    lastRender = performance.now();
    render();
  });
}

// 保留按下时的控件直到浏览器派发 click（或结束拖拽），包括在面板外松开。
app.addEventListener("pointerdown", (event) => pressedPointers.add(event.pointerId), true);
function releasePointer(event) {
  if (pressedPointers.delete(event.pointerId)) queueRender();
}
window.addEventListener("pointerup", releasePointer, true);
window.addEventListener("pointercancel", releasePointer, true);
window.addEventListener("pointermove", (event) => {
  if (event.buttons === 0) releasePointer(event);
}, true);
window.addEventListener("blur", () => {
  pressedPointers.clear();
  queueRender();
});

// 触控板/鼠标滚轮或滚动条滑动期间暂缓后台流式刷新，停稳后再合帧渲染，避免打断滚动惯性。
function holdDuringScroll() {
  if (isRestoringScroll()) return;
  scrollHolding = true;
  clearTimeout(scrollHoldTimer);
  scrollHoldTimer = setTimeout(() => {
    scrollHoldTimer = 0;
    scrollHolding = false;
    queueRender();
  }, SCROLL_HOLD_MS);
}
window.addEventListener("wheel", holdDuringScroll, { capture: true, passive: true });
window.addEventListener("scroll", holdDuringScroll, { capture: true, passive: true });

function liveKey() {
  const state = ui.live?.state;
  if (ui.tab === "overview") {
    return [
      state?.config?.model, state?.config?.mode, state?.usage?.contextWindow, state?.usage?.cacheHit,
      state?.control?.phase, state?.control?.apiRetry, state?.control?.lastError,
    ];
  }
  if (ui.tab === "cache") return state?.usage?.cacheHit ?? null;
  if (ui.tab === "v5") return [ui.liveVersion, ui.v5DiffVersion, ui.model?.snapshots?.at(-1)?.seq ?? null];
  // 瀑布图详情会显示逐步生成的正文和推理预览。
  if (ui.tab === "timeline") return ui.liveVersion;
  const rows = ui.live?.collections?.rows ?? [];
  // Host 的 append 不改变行版本。只比较当前标签会显示的追加字段。
  const loaded = () => (ui.older.size ? env.rowsInfo().loaded : rows.length);
  if (ui.tab === "tools") {
    return [loaded(), rows.filter((row) => row.kind === "toolCall").map((row) => [row.id, row.v, row.inputText?.length])];
  }
  if (ui.tab === "hooks") {
    return [loaded(), rows.filter((row) => row.kind === "hookInvocation").map((row) => [row.id, row.v])];
  }
  if (ui.tab === "subagents") {
    return rows.filter((row) => row.kind === "subagent").map((row) => [row.id, row.v, row.summaryText?.slice(0, 160)]);
  }
  if (ui.tab === "errors") {
    return [
      loaded(), state?.control?.lastError, state?.control?.apiRetry, state?.notices,
      rows.filter(isFailedRow).map((row) => [row.id, row.v, row.text?.slice(0, 200)]),
    ];
  }
  return null;
}

function viewOf(tab) {
  let view = ui.views.get(tab);
  if (!view) {
    view = TABS[tab](env);
    ui.views.set(tab, view);
  }
  return view;
}

function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function disposeViews() {
  for (const view of ui.views.values()) view.dispose?.();
  ui.views.clear();
  mountedView = null;
}

function tabBadges() {
  const badges = {};
  const model = ui.model;
  if (model) {
    const http = collectHttpAttempts(model.telemetrySpans ?? [], { sessionId: boundSession });
    if (http.summary.total > 0) {
      badges.http = { text: String(http.summary.total), tone: http.summary.errorCount > 0 ? "bad" : "" };
    }
    if ((model.diagnosis?.length ?? 0) > 0) {
      badges.cache = { text: String(model.diagnosis.length), tone: "warn" };
    }
  }
  const rows = ui.live?.collections?.rows ?? [];
  if (rows.length > 0) {
    let toolCount = 0;
    let toolFailed = 0;
    let hookCount = 0;
    let subCount = 0;
    let errCount = 0;
    for (const row of rows) {
      if (row.kind === "toolCall") {
        toolCount += 1;
        if (isFailedRow(row)) toolFailed += 1;
      } else if (row.kind === "hookInvocation") {
        hookCount += 1;
      } else if (row.kind === "subagent") {
        subCount += 1;
      }
      if (isFailedRow(row)) errCount += 1;
    }
    if (toolCount > 0) badges.tools = { text: String(toolCount), tone: toolFailed > 0 ? "bad" : "" };
    if (hookCount > 0) badges.hooks = { text: String(hookCount), tone: "" };
    if (subCount > 0) badges.subagents = { text: String(subCount), tone: "" };
    const control = ui.live?.state?.control ?? {};
    const totalErrors = errCount + (control.lastError ? 1 : 0) + (control.apiRetry ? 1 : 0);
    if (totalErrors > 0) badges.errors = { text: String(totalErrors), tone: "bad" };
  } else {
    const control = ui.live?.state?.control ?? {};
    const totalErrors = (control.lastError ? 1 : 0) + (control.apiRetry ? 1 : 0);
    if (totalErrors > 0) badges.errors = { text: String(totalErrors), tone: "bad" };
  }
  if (ui.v5Diffs.length > 0) {
    badges.v5 = { text: String(ui.v5Diffs.length), tone: "" };
  }
  return badges;
}

function brandIcon() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [k, v] of [["viewBox", "0 0 16 16"], ["width", "14"], ["height", "14"], ["fill", "none"], ["stroke", "currentColor"], ["stroke-width", "1.6"], ["stroke-linecap", "round"], ["stroke-linejoin", "round"], ["class", "brand-ico"], ["aria-hidden", "true"]]) {
    svg.setAttribute(k, v);
  }
  const p1 = document.createElementNS(ns, "path");
  p1.setAttribute("d", "M2.5 11.5a6 6 0 1 1 11 0");
  const p2 = document.createElementNS(ns, "path");
  p2.setAttribute("d", "M8 10.5l2.8-3.2");
  const c = document.createElementNS(ns, "circle");
  c.setAttribute("cx", "8");
  c.setAttribute("cy", "10.5");
  c.setAttribute("r", "1.1");
  svg.append(p1, p2, c);
  return svg;
}

function createHeader(container) {
  const sessionPill = boundSession
    ? copyButton(boundSession, {
        label: shortId(boundSession),
        copiedLabel: t("common.copied"),
        className: "session-pill",
      })
    : h("span", { class: "muted" });
  if (boundSession) sessionPill.title = boundSession;
  const workspace = h("code", { class: "muted path ellipsis" });
  const pumpDot = h("span", { class: "live-dot", "aria-hidden": "true" });
  const pumpText = h("span");
  const pumpBadge = h("span", { class: "pump-pill" }, pumpDot, pumpText);
  const resume = h("button", { type: "button", class: "small", onclick: () => pump.resume() });
  const language = h("button", {
    type: "button",
    class: "small ghost-btn",
    onclick: () => {
      toggleLang();
      disposeViews();
      schedule();
    },
  });
  container.append(
    h(
      "header",
      { class: "top" },
      h(
        "div",
        { class: "title" },
        h("div", { class: "brand" }, brandIcon(), h("h1", {}, "Z DevTools"), sessionPill),
        workspace,
      ),
      h("div", { class: "controls" }, pumpBadge, resume, language),
    ),
  );
  return () => {
    const live = ui.pump.state === "live";
    const connecting = ui.pump.state === "connecting";
    const cwd = ui.live?.state?.directory?.cwd ?? "";
    setText(workspace, cwd);
    workspace.title = cwd;
    workspace.toggleAttribute("hidden", !cwd);
    const pumpClass = connecting ? "pump-pill" : live ? "pump-pill ok" : "pump-pill bad";
    if (pumpBadge.className !== pumpClass) pumpBadge.className = pumpClass;
    if (!connecting) {
      setText(
        pumpText,
        live
          ? t("pump.live")
          : ui.pump.state === "evicted"
            ? t("pump.evicted")
            : `${t("pump.failed")}${ui.pump.code ? ` · ${ui.pump.code}` : ""}`,
      );
    }
    pumpBadge.toggleAttribute("hidden", connecting);
    setText(resume, t("pump.resume"));
    resume.toggleAttribute("hidden", live || connecting);
    setText(language, t("app.lang"));
  };
}

function banners() {
  const model = ui.model;
  const missing = [];
  if (!env.canObserve()) missing.push(t("grants.missing", { list: "context.observe", effect: t("grants.effect.observe") }));
  if (!env.canRead()) missing.push(t("grants.missing", { list: "sessions.read", effect: t("grants.effect.read") }));
  if (model.dropped > 0) missing.push(t("common.dropped", { n: model.dropped }));
  return missing;
}

function createTabs(container) {
  const buttons = Object.entries(TABS).map(([tab]) => {
    const label = h("span", { class: "tab-label" });
    const badge = h("span", { class: "tab-badge", hidden: true });
    const button = h(
      "button",
      {
        type: "button",
        role: "tab",
        onclick: () => {
          ui.tab = tab;
          try {
            window.localStorage.setItem(TAB_KEY, tab);
          } catch {
            // 记不住就只在这一次生效
          }
          schedule();
        },
      },
      label,
      badge,
    );
    return [tab, button, label, badge];
  });
  container.append(h("nav", { class: "tabs", role: "tablist" }, buttons.map(([, button]) => button)));
  return () => {
    const counts = tabBadges();
    for (const [tab, button, label, badge] of buttons) {
      const selected = String(tab === ui.tab);
      if (button.getAttribute("aria-selected") !== selected) {
        button.setAttribute("aria-selected", selected);
        button.classList.toggle("on", tab === ui.tab);
      }
      setText(label, t(`tab.${tab}`));
      const info = counts[tab];
      if (info) {
        setText(badge, info.text);
        const cls = `tab-badge${info.tone ? ` tone-${info.tone}` : ""}`;
        if (badge.className !== cls) badge.className = cls;
        badge.hidden = false;
      } else {
        badge.hidden = true;
      }
    }
  };
}

let shellTop;
let updateHeader;
let updateTabs;
let bannerBox;
let bannerKey;
let panel;
let notice;
let mountedView;
let mountedRead = false;
let mountedLiveError = null;

function render() {
  if (!host) return replace(app, h("p", { class: "error" }, t("app.noHost")));
  if (!shellTop) {
    shellTop = h("div", { class: "shell-top" });
    app.append(shellTop);
    updateHeader = createHeader(shellTop);
  }
  updateHeader();
  if (!boundSession || !ui.model) {
    if (!notice) {
      notice = h("p", { class: "muted shell-notice" });
      app.append(notice);
    }
    setText(
      notice,
      !boundSession
        ? t("app.unbound")
        : ui.pump.state === "failed"
          ? `${t("pump.failed")} ${ui.pump.code ?? ""}`
          : t("app.loading"),
    );
    return;
  }
  notice?.remove();
  notice = null;
  if (!panel) {
    updateTabs = createTabs(shellTop);
    bannerBox = h("div", { class: "banners" });
    panel = h("main", { class: "panel" });
    app.append(bannerBox, panel);
  }
  updateTabs();
  const messages = banners();
  const nextBanners = JSON.stringify(messages);
  if (bannerKey !== nextBanners) {
    bannerKey = nextBanners;
    replace(bannerBox, messages.map((text) => h("p", { class: "banner" }, text)));
  }
  const canRead = env.canRead();
  const key = JSON.stringify([
    ui.tab, ui.version, canRead, ui.liveError,
    SNAPSHOT_TABS.has(ui.tab) ? ui.snapshotVersion : 0, liveKey(),
  ]);
  if (key === ui.drawn) return;
  ui.drawn = key;
  const view = viewOf(ui.tab);
  const sameTab = view === mountedView;
  if (sameTab && canRead === mountedRead && ui.liveError === mountedLiveError && typeof view.update === "function") {
    view.update();
  } else {
    if (mountedView && !sameTab) mountedView.deactivate?.();
    const mount = () => {
      panel.dataset.tab = ui.tab;
      replace(panel, view.render());
    };
    if (sameTab) preserveScroll(panel, mount);
    else mount();
    mountedView = view;
    mountedRead = canRead;
    mountedLiveError = ui.liveError;
  }
}

window.addEventListener("pagehide", () => {
  disposeViews();
  ui.unsubscribe?.();
  if (boundSession) void request("detach").catch(() => undefined);
});

render();
if (host && boundSession)
  pump.start().catch((error) => {
    ui.pump = { state: "failed", code: error?.code ?? null };
    schedule();
  });
