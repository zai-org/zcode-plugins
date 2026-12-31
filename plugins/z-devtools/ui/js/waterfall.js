// 可交互 Trace 瀑布图组件（纯原生 DOM + SVG，严格遵守零外部依赖与 CSP）。
// 维护局部持久 DOM 骨架（顶栏、搜索框、可拖拽列宽、滚动区、Popover、回放控制），每次流式帧到来只刷新动态数据区，
// 不会打断搜索输入、拖拽列宽、滚动位置、回放动画或已打开的详情浮层。
import { copyButton, h, json, num, pct, preserveScroll, rememberDetails, shortId } from "./dom.js";
import { t } from "./i18n.js";
import { buildTraceModel, filterTraceTree, formatDuration, formatTokens, sliceTraceAt } from "./trace.mjs";

const ROW_HEIGHT = 32;
const DEFAULT_LEFT_WIDTH = 220;
const MIN_LEFT_WIDTH = 136;
const MAX_LEFT_WIDTH = 440;
const SPEEDS = [0.5, 1, 1.5, 2, 4];
const CHILD_ROWS_LIMIT = 200;

function initialLeftWidth() {
  const vw = globalThis.window?.innerWidth ?? 640;
  return Math.max(MIN_LEFT_WIDTH, Math.min(DEFAULT_LEFT_WIDTH, Math.round(vw * 0.34)));
}

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) el.setAttribute(k, String(v));
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

/** 极简内联图标（零外链，14×14） */
function kindIcon(kind) {
  const attrs = { viewBox: "0 0 16 16", width: 12, height: 12, fill: "none", stroke: "currentColor", "stroke-width": 1.6, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" };
  if (kind === "turn") {
    return svgEl("svg", attrs, svgEl("circle", { cx: 8, cy: 8, r: 2.5 }), svgEl("path", { d: "M8 2v2M8 12v2M2 8h2M12 8h2M3.8 3.8l1.4 1.4M10.8 10.8l1.4 1.4M12.2 3.8l-1.4 1.4M5.2 10.8l-1.4 1.4" }));
  }
  if (kind === "step") {
    return svgEl("svg", attrs, svgEl("path", { d: "M8 2l1.6 4.4L14 8l-4.4 1.6L8 14l-1.6-4.4L2 8l4.4-1.6Z" }));
  }
  if (kind === "attempt") {
    return svgEl("svg", attrs, svgEl("path", { d: "M13 8a5 5 0 1 1-1.4-3.5M13 2.5v3h-3" }));
  }
  if (kind === "tool") {
    return svgEl("svg", attrs, svgEl("path", { d: "M10.5 3.5a3 3 0 0 0-3.7 3.7L3 11l2 2 3.8-3.8a3 3 0 0 0 3.7-3.7l-1.7 1.7-1.5-1.5Z" }));
  }
  if (kind === "subagent") {
    return svgEl("svg", attrs, svgEl("circle", { cx: 4, cy: 4, r: 1.8 }), svgEl("circle", { cx: 12, cy: 4, r: 1.8 }), svgEl("circle", { cx: 8, cy: 12, r: 1.8 }), svgEl("path", { d: "M4 5.8V8a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2V5.8M8 10v.2" }));
  }
  if (kind === "hook" || kind === "hookExec") {
    return svgEl("svg", attrs, svgEl("path", { d: "M9 3a2 2 0 1 1-2 2v5a3 3 0 1 0 6 0v-1" }));
  }
  if (kind === "compaction") {
    return svgEl("svg", attrs, svgEl("path", { d: "M3 5h10M5 8h6M3 11h10" }));
  }
  return svgEl("svg", attrs, svgEl("circle", { cx: 8, cy: 8, r: 5 }), svgEl("path", { d: "M8 5v3l2 1.5" }));
}

function chevronIcon(expanded) {
  return svgEl(
    "svg",
    { viewBox: "0 0 12 12", width: 10, height: 10, fill: "none", stroke: "currentColor", "stroke-width": 1.7, "stroke-linecap": "round", "stroke-linejoin": "round", class: `tw-chev${expanded ? " open" : ""}` },
    svgEl("path", { d: "M4 2.5L8 6L4 9.5" }),
  );
}

function colorToken(node) {
  if (node.failed) return "bad";
  if (node.kind === "step") return node.groupColor === "root" ? "model" : node.groupColor;
  if (node.kind === "attempt") return node.isRetry ? "purple" : "model";
  if (node.kind === "tool") return node.groupColor === "root" ? "tool" : node.groupColor;
  if (node.kind === "hook" || node.kind === "hookExec" || node.kind === "interaction") return "hook";
  if (node.kind === "compaction") return "compaction";
  if (node.kind === "subagent") return node.groupColor;
  return "root";
}

export function createTraceWaterfall(env, { loadOlder }) {
  // 组件持久状态（切换数据帧不丢失）
  const state = {
    scopeTurnId: "latest", // "latest" | "all" | <turnId>
    search: "",
    leftWidth: initialLeftWidth(),
    collapsed: new Set(),
    hoveredId: null,
    selectedId: null,
    popoverAnchor: null, // { x, y }
    popoverDetails: new Set(),
    lastPopoverSig: null,
    /** 子代理会话行缓存：childSessionId → rows[] */
    childRows: new Map(),
    childLoading: new Set(),
    /** 工具输出详情缓存：`${session}:${toolUseId}` → { loading, output, bash } */
    toolDetails: new Map(),
    /** 回放状态 */
    playback: {
      active: false, // false = Live 完整态；true = 回放态
      playing: false,
      cursorMs: 0,
      speed: 1,
      raf: 0,
      lastTick: 0,
    },
    model: null,
    sliced: null,
  };

  // 持久 DOM 容器引用
  let rootEl = null;
  let searchInput = null;
  let scopeSelect = null;
  let modeBadge = null;
  let summaryEl = null;
  let headerRulerEl = null;
  let rowsAreaEl = null;
  let playbackControls = null;
  let popoverHostEl = null;
  let olderEl = null;
  let noteEl = null;
  let keydownBound = false;

  // 拉取子代理会话行（展开子代理或点详情时触发）
  async function loadChildSession(childSessionId) {
    if (!childSessionId || state.childRows.has(childSessionId) || state.childLoading.has(childSessionId)) return;
    if (!env.canRead()) return;
    state.childLoading.add(childSessionId);
    updateDynamic();
    const res = await env.settleQuery("rows.range", { limit: CHILD_ROWS_LIMIT }, childSessionId);
    state.childLoading.delete(childSessionId);
    if (res.ok) {
      state.childRows.set(childSessionId, Array.isArray(res.value?.rows) ? res.value.rows : []);
    } else {
      state.childRows.set(childSessionId, []);
    }
    updateDynamic();
  }

  // 拉取工具完整输出（点击工具 Popover 时触发；工具运行中点开后在结束时允许重拉）
  async function loadToolDetail(node, { force = false } = {}) {
    if (!node.toolUseId || !env.canRead()) return;
    const key = `${node.session}:${node.toolUseId}`;
    const existing = state.toolDetails.get(key);
    if (existing) {
      if (existing.loading) return;
      if (existing.settled && existing.output?.ok && !force) return;
      if (!existing.settled && node.running && !force) return;
    }
    const entry = { loading: true, settled: !node.running, output: null, bash: null };
    state.toolDetails.set(key, entry);
    renderPopover();
    entry.output = await env.settleQuery("tool.output", { rowId: node.toolUseId }, node.session);
    if (node.workId) entry.bash = await env.settleQuery("work.bashOutput", { workId: node.workId }, node.session);
    entry.loading = false;
    renderPopover();
  }

  // 回放动画循环
  function stopPlaybackRaf() {
    if (state.playback.raf) {
      cancelAnimationFrame(state.playback.raf);
      state.playback.raf = 0;
    }
  }

  function stepPlayback(ts) {
    state.playback.raf = 0;
    if (!state.playback.playing || !state.model || !rootEl?.isConnected) {
      state.playback.playing = false;
      return;
    }
    const dt = state.playback.lastTick ? Math.min(ts - state.playback.lastTick, 120) : 16;
    state.playback.lastTick = ts;
    // 基准节奏：每真实 1 秒推进 speed * 1000ms trace（若总时长 > 15s 自动加速到约 12s 播完，否则 1:1 真实节奏）
    const autoPace = state.model.durationMs > 15_000 ? state.model.durationMs / 12_000 : 1;
    state.playback.cursorMs += dt * state.playback.speed * autoPace;
    if (state.playback.cursorMs >= state.model.durationMs) {
      state.playback.cursorMs = state.model.durationMs;
      state.playback.playing = false;
      updateDynamic();
      return;
    }
    updateDynamic();
    state.playback.raf = requestAnimationFrame(stepPlayback);
  }

  function startPlay(fromZero = false) {
    if (!state.model || state.model.durationMs <= 0) return;
    state.playback.active = true;
    if (fromZero || state.playback.cursorMs >= state.model.durationMs) {
      state.playback.cursorMs = 0;
    }
    state.playback.playing = true;
    state.playback.lastTick = 0;
    stopPlaybackRaf();
    updateDynamic();
    state.playback.raf = requestAnimationFrame(stepPlayback);
  }

  function togglePlay() {
    if (!state.model || state.model.durationMs <= 0) return;
    if (state.playback.playing) {
      state.playback.playing = false;
      stopPlaybackRaf();
      updateDynamic();
    } else {
      startPlay(!state.playback.active || state.playback.cursorMs >= state.model.durationMs);
    }
  }

  function exitPlaybackToLive() {
    state.playback.active = false;
    state.playback.playing = false;
    stopPlaybackRaf();
    updateDynamic();
  }

  function openPopover(spanId, clientX, clientY) {
    state.selectedId = spanId;
    state.popoverAnchor = { x: clientX, y: clientY };
    state.lastPopoverSig = null;
    const node = state.model?.nodesById.get(spanId);
    if (node && (node.kind === "tool" || (node.kind === "subagent" && node.toolUseId))) {
      void loadToolDetail(node);
    }
    renderPopover();
  }

  function closePopover() {
    if (!state.selectedId) return;
    state.selectedId = null;
    state.popoverAnchor = null;
    state.lastPopoverSig = null;
    renderPopover();
  }

  function onWindowKeydown(event) {
    if (!rootEl || !rootEl.isConnected) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
      event.preventDefault();
      searchInput?.focus();
      searchInput?.select();
    } else if (event.key === "Escape" && state.selectedId) {
      closePopover();
    }
  }

  function onWindowPointerdown(event) {
    if (!rootEl || !rootEl.isConnected || !state.selectedId || !popoverHostEl) return;
    if (popoverHostEl.contains(event.target)) return;
    if (event.target.closest?.(".tw-bar, .tw-mini, .tw-label-btn")) return;
    closePopover();
  }

  function bindGlobalListeners() {
    if (keydownBound) return;
    keydownBound = true;
    window.addEventListener("keydown", onWindowKeydown);
    window.addEventListener("pointerdown", onWindowPointerdown);
  }

  function unbindGlobalListeners() {
    if (!keydownBound) return;
    keydownBound = false;
    window.removeEventListener("keydown", onWindowKeydown);
    window.removeEventListener("pointerdown", onWindowPointerdown);
  }

  // 列宽拖拽
  function onResizeStart(event) {
    event.preventDefault();
    const startX = event.clientX;
    const startW = state.leftWidth;
    document.body.classList.add("tw-resizing");
    const onMove = (moveEvent) => {
      const next = Math.max(MIN_LEFT_WIDTH, Math.min(MAX_LEFT_WIDTH, startW + (moveEvent.clientX - startX)));
      state.leftWidth = Math.round(next);
      rootEl?.style.setProperty("--tw-left", `${state.leftWidth}px`);
    };
    const onUp = () => {
      document.body.classList.remove("tw-resizing");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  // ── 构建静态外框（仅建一次）──
  function ensureShell() {
    if (rootEl) return rootEl;
    bindGlobalListeners();

    scopeSelect = h("select", {
      class: "tw-select",
      "aria-label": t("trace.scope"),
      onchange: (event) => {
        state.scopeTurnId = event.target.value;
        exitPlaybackToLive();
        closePopover();
        updateDynamic();
      },
    });

    modeBadge = h("span", { class: "tag" }, "");

    searchInput = h("input", {
      type: "search",
      class: "tw-search-input",
      placeholder: t("trace.searchPlaceholder"),
      "aria-label": t("trace.searchLabel"),
      oninput: (event) => {
        state.search = event.target.value;
        updateDynamic();
      },
    });

    const header = h(
      "div",
      { class: "tw-header" },
      h(
        "div",
        { class: "tw-header-left" },
        h("span", { class: "tw-title" }, t("trace.title")),
        modeBadge,
        scopeSelect,
      ),
      h(
        "div",
        { class: "tw-search-box" },
        svgEl("svg", { viewBox: "0 0 16 16", width: 13, height: 13, fill: "none", stroke: "currentColor", "stroke-width": 1.6, class: "tw-search-ico" }, svgEl("circle", { cx: 7, cy: 7, r: 4.5 }), svgEl("path", { d: "M10.5 10.5L14 14" })),
        searchInput,
        h("kbd", { class: "tw-kbd" }, "⌘F"),
      ),
    );

    summaryEl = h("div", { class: "tw-summary" });

    headerRulerEl = h("div", { class: "tw-ruler-track" });
    const colHeader = h(
      "div",
      { class: "tw-col-header" },
      h(
        "div",
        { class: "tw-col-steps" },
        svgEl("svg", { viewBox: "0 0 16 16", width: 13, height: 13, fill: "none", stroke: "currentColor", "stroke-width": 1.5, class: "tw-steps-ico" }, svgEl("path", { d: "M3 3v10M3 6h5M3 11h8" })),
        h("span", {}, t("trace.steps")),
        h(
          "span",
          { class: "tw-tree-actions" },
          h("button", { type: "button", class: "tw-ghost", title: t("trace.expandAll"), onclick: () => { state.collapsed.clear(); updateDynamic(); } }, "+"),
          h("button", { type: "button", class: "tw-ghost", title: t("trace.collapseAll"), onclick: () => {
            if (state.model) {
              for (const n of state.model.nodesById.values()) {
                if (n.depth > 0 && n.children.length > 0) state.collapsed.add(n.id);
              }
            }
            updateDynamic();
          } }, "−"),
        ),
      ),
      h("div", { class: "tw-resizer", role: "separator", "aria-orientation": "vertical", "aria-label": t("trace.resize"), onpointerdown: onResizeStart }),
      headerRulerEl,
    );

    rowsAreaEl = h("div", { class: "tw-scroll" });
    const footerBar = createPlaybackControls();
    popoverHostEl = h("div", { class: "tw-popover-host" });
    noteEl = h("p", { class: "hint tw-note" });
    olderEl = h("div", { class: "tw-older" });

    rootEl = h(
      "div",
      { class: "tw-wrap", style: `--tw-left:${state.leftWidth}px` },
      h("div", { class: "tw-card", dataset: { slot: "trace-waterfall" } }, header, summaryEl, colHeader, rowsAreaEl, footerBar),
      noteEl,
      olderEl,
      popoverHostEl,
    );
    return rootEl;
  }

  // ── 扁平化可见行列表（考虑折叠与搜索过滤）──
  function flattenVisible(roots, visibleIds) {
    const out = [];
    const searching = visibleIds !== null;
    function walk(node) {
      if (searching && !visibleIds.has(node.id)) return;
      out.push(node);
      const isCollapsed = !searching && state.collapsed.has(node.id);
      if (!isCollapsed) {
        for (const child of node.children) walk(child);
      }
    }
    for (const r of roots) walk(r);
    return out;
  }

  // ── 绘制动态数据区 ──
  function updateDynamic() {
    if (!rootEl) return;
    const model = env.model();
    const rows = env.rows();
    const steps = model?.steps ?? [];
    const telemetrySpans = model?.telemetrySpans ?? [];
    const now = Date.now();

    // 先算一次全部回合选项以解析 "latest"
    const prelim = buildTraceModel({
      sessionId: env.boundSession(),
      rows,
      steps,
      telemetrySpans,
      childRowsBySession: state.childRows,
      now,
      scopeTurnId: null,
    });

    const choices = prelim.turnChoices;
    let resolvedScope = null;
    if (state.scopeTurnId === "latest" && choices.length > 0) {
      resolvedScope = choices[choices.length - 1].turnId;
    } else if (state.scopeTurnId !== "all" && choices.some((c) => c.turnId === state.scopeTurnId)) {
      resolvedScope = state.scopeTurnId;
    }

    const trace =
      resolvedScope === null
        ? prelim
        : buildTraceModel({
            sessionId: env.boundSession(),
            rows,
            steps,
            telemetrySpans,
            childRowsBySession: state.childRows,
            now,
            scopeTurnId: resolvedScope,
          });

    state.model = trace;

    // 刷新顶部范围选择器（保留当前选中值）
    const scopeOptions = [
      ["latest", choices.length ? `${t("trace.latestTurn")} (#${choices.length})` : t("trace.latestTurn")],
      ["all", t("trace.allTurns", { n: choices.length })],
      ...[...choices].reverse().map((c) => [c.turnId, `Turn ${c.index}${c.prompt ? ` · ${c.prompt.slice(0, 26)}` : ""}`]),
    ];
    const sig = scopeOptions.map(([v, l]) => `${v}=${l}`).join("|");
    if (scopeSelect.dataset.sig !== sig) {
      scopeSelect.dataset.sig = sig;
      scopeSelect.replaceChildren(
        ...scopeOptions.map(([val, label]) => h("option", { value: val, selected: val === state.scopeTurnId }, label)),
      );
    }
    scopeSelect.value = state.scopeTurnId;

    // 数据源徽章
    modeBadge.className = trace.hasTelemetry ? "tag ok" : "tag";
    modeBadge.textContent = trace.hasTelemetry ? t("trace.modeFull") : t("trace.modeBasic");

    // 回放裁剪
    const cursor = state.playback.active ? state.playback.cursorMs : null;
    const sliced = sliceTraceAt(trace, cursor);
    state.sliced = sliced;

    // 1. 汇总指标卡
    const sum = sliced.summary;
    summaryEl.replaceChildren(
      metricCell(t("trace.metric.duration"), formatDuration(sum.durationMs)),
      metricCell(t("trace.metric.cacheHit"), sum.cacheHitRate === null ? "—" : pct(sum.cacheHitRate)),
      metricCell(t("trace.metric.tokens"), sum.tokens > 0 ? formatTokens(sum.tokens) : "—"),
      metricCell(t("trace.metric.llmCalls"), num(sum.llmCalls)),
      metricCell(t("trace.metric.toolCalls"), num(sum.toolCalls)),
      metricCell(t("trace.metric.errors"), num(sum.errors), sum.errors > 0 ? "bad" : ""),
    );

    // 2. 时间轴标尺
    const playheadRatio = sliced.playingAt !== null ? Math.min(1, sliced.playingAt / Math.max(sliced.scaleMs, 1)) : trace.isLiveRunning ? Math.min(1, trace.durationMs / Math.max(sliced.scaleMs, 1)) : null;
    const rulerItems = sliced.ticks.map((tick) =>
      h("span", { class: "tw-tick", style: `left:${(tick.ratio * 100).toFixed(3)}%` }, tick.label),
    );
    if (playheadRatio !== null) {
      rulerItems.push(h("span", { class: "tw-playhead-dot", style: `left:${(playheadRatio * 100).toFixed(3)}%` }));
    }
    headerRulerEl.replaceChildren(...rulerItems);

    // 3. 过滤 & 扁平化可见行
    const { visibleIds, matchedIds } = filterTraceTree(trace, state.search);
    const visibleRows = flattenVisible(sliced.roots, visibleIds);

    if (visibleRows.length === 0) {
      rowsAreaEl.replaceChildren(
        h("p", { class: "muted tw-empty" }, state.search.trim() ? t("trace.noMatches") : t("timeline.empty")),
      );
    } else {
      const rowIndex = new Map(visibleRows.map((row, i) => [row.id, i]));
      const totalHeight = visibleRows.length * ROW_HEIGHT;
      const scale = Math.max(sliced.scaleMs, 1);

      // 网格线层
      const gridLayer = h(
        "div",
        { class: "tw-grid-layer" },
        sliced.ticks.map((tick) => h("span", { class: "tw-grid-line", style: `left:${(tick.ratio * 100).toFixed(3)}%` })),
        playheadRatio !== null
          ? h("span", { class: "tw-playhead-line", style: `left:${(playheadRatio * 100).toFixed(3)}%` })
          : null,
      );

      // SVG 依赖/交接连线层（放在右轨道坐标系 0..1000 × 0..totalHeight）
      const svgPaths = [];
      for (const conn of sliced.connectors) {
        const fromIdx = rowIndex.get(conn.fromId);
        const toIdx = rowIndex.get(conn.toId);
        if (fromIdx === undefined || toIdx === undefined || fromIdx === toIdx) continue;
        const x1 = (conn.fromOffsetMs / scale) * 1000;
        const y1 = fromIdx * ROW_HEIGHT + ROW_HEIGHT / 2;
        const x2 = (conn.toOffsetMs / scale) * 1000;
        const y2 = toIdx * ROW_HEIGHT + ROW_HEIGHT / 2;
        const dx = Math.max(12, Math.abs(x2 - x1) * 0.45);
        const d = `M ${x1.toFixed(1)} ${y1} C ${(x1 + dx).toFixed(1)} ${y1}, ${(x2 - dx).toFixed(1)} ${y2}, ${x2.toFixed(1)} ${y2}`;
        const active = state.hoveredId && (state.hoveredId === conn.fromId || state.hoveredId === conn.toId);
        svgPaths.push(
          svgEl("path", {
            d,
            class: `tw-conn tone-${conn.color}${active ? " active" : ""}`,
            "data-from": conn.fromId,
            "data-to": conn.toId,
            "vector-effect": "non-scaling-stroke",
          }),
        );
      }
      const connSvg = svgEl(
        "svg",
        { class: "tw-conn-layer", viewBox: `0 0 1000 ${totalHeight}`, preserveAspectRatio: "none", "aria-hidden": "true" },
        ...svgPaths,
      );

      const rowEls = visibleRows.map((node) => renderRow(node, scale, matchedIds, connSvg));
      preserveScroll(
        rowsAreaEl,
        () => {
          rowsAreaEl.replaceChildren(
            h(
              "div",
              { class: "tw-rows-stage", style: `min-height:${totalHeight}px` },
              h("div", { class: "tw-right-backdrop" }, gridLayer, connSvg),
              ...rowEls,
            ),
          );
        },
        { keepWindow: false },
      );
    }

    // 4. 底部回放栏
    renderFooter(trace);

    // 5. 说明与加载更早行
    const droppedTotal = (model?.dropped ?? 0) + (model?.telemetryDropped ?? 0);
    noteEl.textContent = trace.hasTelemetry
      ? droppedTotal > 0
        ? t("trace.noteFullDropped", { n: num(droppedTotal) })
        : t("trace.noteFull")
      : t("trace.noteBasic");
    olderEl.replaceChildren(loadOlder(env));

    // 6. 如已开 Popover 同步刷新其内容
    if (state.selectedId) renderPopover();
  }

  function metricCell(label, value, tone = "") {
    return h(
      "div",
      { class: `tw-metric${tone ? ` tone-${tone}` : ""}` },
      h("span", { class: "tw-metric-label" }, label),
      h("strong", { class: "tw-metric-value" }, value),
    );
  }

  function highlightConnectors(connSvg, nodeId) {
    if (!connSvg) return;
    for (const path of connSvg.querySelectorAll(".tw-conn")) {
      const hit = Boolean(nodeId) && (path.getAttribute("data-from") === nodeId || path.getAttribute("data-to") === nodeId);
      path.classList.toggle("active", hit);
    }
  }

  function renderRow(node, scale, matchedIds, connSvg) {
    const hasChildren = node.children.length > 0;
    const canExpandLazy = node.kind === "subagent" && node.childSessionId && !node.childLoaded;
    const expandable = hasChildren || canExpandLazy;
    const expanded = !state.collapsed.has(node.id);
    const tone = colorToken(node);
    const isSelected = state.selectedId === node.id;
    const isMatched = matchedIds.has(node.id);

    const toggle = () => {
      if (state.collapsed.has(node.id)) {
        state.collapsed.delete(node.id);
        if (node.kind === "subagent" && node.childSessionId && !state.childRows.has(node.childSessionId)) {
          void loadChildSession(node.childSessionId);
        }
      } else {
        state.collapsed.add(node.id);
      }
      updateDynamic();
    };

    // 首次展开带子代理的行时自动触发一次子会话加载
    if (expanded && canExpandLazy && !state.childLoading.has(node.childSessionId)) {
      // 不在 render 期间同步改状态，延后到微任务仅加载当前可见且展开的子代理
      queueMicrotask(() => void loadChildSession(node.childSessionId));
    }

    const leftPct = (node.startOffsetMs / scale) * 100;
    const widthPct = Math.max(((node.endOffsetMs - node.startOffsetMs) / scale) * 100, 0.5);
    const endPct = Math.min(100, leftPct + widthPct);
    const labelInside = leftPct < 15 && endPct > 72;
    const labelBefore = !labelInside && endPct > 64;

    const barEl = renderBar(node, scale, tone, leftPct, widthPct);

    // 右侧内联指标：耗时 +（步骤有 token 时附 token）+ Slowest 金标
    const inlineParts = [formatDuration(node.durationMs)];
    if (node.kind === "step" && node.metrics?.totalTokens > 0) {
      inlineParts.push(`${formatTokens(node.metrics.totalTokens)} tok`);
    } else if (node.kind === "subagent" && node.children.length > 0) {
      inlineParts.push(t("trace.stepCount", { n: node.children.length }));
    }

    const inlineMeta = h(
      "span",
      {
        class: `tw-inline-meta${labelInside ? " inside" : labelBefore ? " before" : ""}`,
        style: labelInside
          ? undefined
          : labelBefore
            ? `right:${(100 - leftPct + 0.8).toFixed(2)}%`
            : `left:${(endPct + 0.8).toFixed(2)}%`,
      },
      h("span", { class: "tw-inline-dur" }, inlineParts.join(" · ")),
      node.isSlowest ? h("span", { class: "tw-slowest" }, t("trace.slowest")) : null,
    );

    const onSelect = (event) => {
      event.stopPropagation();
      openPopover(node.id, event.clientX, event.clientY);
    };

    return h(
      "div",
      {
        class: `tw-row${isSelected ? " selected" : ""}${node.failed ? " failed" : ""}${isMatched ? " matched" : ""}`,
        dataset: { slot: "trace-row", kind: node.kind },
        onmouseenter: () => {
          state.hoveredId = node.id;
          highlightConnectors(connSvg, node.id);
        },
        onmouseleave: () => {
          if (state.hoveredId === node.id) {
            state.hoveredId = null;
            highlightConnectors(connSvg, null);
          }
        },
      },
      h(
        "div",
        { class: "tw-cell-left", style: `padding-left:${8 + node.depth * 16}px` },
        expandable
          ? h(
              "button",
              {
                type: "button",
                class: "tw-toggle",
                "aria-label": expanded ? `Collapse ${node.label}` : `Expand ${node.label}`,
                onclick: toggle,
              },
              chevronIcon(expanded),
            )
          : h("span", { class: "tw-toggle-spacer" }),
        h("span", { class: `tw-ico tone-${tone}` }, kindIcon(node.kind)),
        h(
          "button",
          { type: "button", class: "tw-label-btn", title: node.label, onclick: onSelect },
          h("span", { class: "tw-label-text" }, node.label),
          node.failed ? h("span", { class: "tw-warn-ico", title: node.error || node.status }, "⚠") : null,
          node.running || (node.kind === "subagent" && state.childLoading.has(node.childSessionId))
            ? h("span", { class: "tw-spinner", "aria-hidden": "true" })
            : null,
        ),
      ),
      h("div", { class: "tw-cell-resizer-gap" }),
      h("div", { class: "tw-cell-track", onclick: onSelect }, barEl, inlineMeta),
    );
  }

  function renderBar(node, scale, tone, leftPct, widthPct) {
    // 父行：复合聚合条 + 可点击 mini-span
    if (node.compositeSegments && node.compositeSegments.length > 0) {
      return h(
        "div",
        { class: "tw-composite" },
        h("span", {
          class: `tw-bar tw-parent-shell tone-${tone}`,
          style: `left:${leftPct.toFixed(3)}%;width:${widthPct.toFixed(3)}%`,
          title: `${node.label} · ${formatDuration(node.durationMs)}`,
        }),
        node.compositeSegments.map((seg) => {
          const sLeft = (seg.startOffsetMs / scale) * 100;
          const sWidth = Math.max(((seg.endOffsetMs - seg.startOffsetMs) / scale) * 100, 0.45);
          return h("button", {
            type: "button",
            class: `tw-mini tone-${seg.color}${seg.hatched ? " hatched" : ""}${seg.failed ? " failed" : ""}`,
            style: `left:${sLeft.toFixed(3)}%;width:${sWidth.toFixed(3)}%`,
            title: `${seg.label} (${formatDuration(seg.endOffsetMs - seg.startOffsetMs)})`,
            "aria-label": `Details for ${seg.label}`,
            onclick: (event) => {
              event.stopPropagation();
              openPopover(seg.spanId, event.clientX, event.clientY);
            },
          });
        }),
      );
    }

    // 模型 Step 叶行：渲染分段条（TTFT / Reasoning / Generation / Tool-use）
    if (node.kind === "step" && Array.isArray(node.segments) && node.segments.length > 0 && !node.failed) {
      const origin = state.model.originMs;
      const maxEnd = state.sliced.cursorMs;
      return h(
        "div",
        {
          class: `tw-bar tw-step-bar tone-${tone}${node.isRetry ? " retry" : ""}`,
          style: `left:${leftPct.toFixed(3)}%;width:${widthPct.toFixed(3)}%`,
          title: `${node.label} · ${formatDuration(node.durationMs)}`,
        },
        node.segments.map((seg) => {
          const segStart = Math.max(node.startOffsetMs, seg.start - origin);
          const segEnd = Math.min(node.endOffsetMs, maxEnd, seg.end - origin);
          if (segEnd <= segStart) return null;
          const spanTotal = Math.max(node.endOffsetMs - node.startOffsetMs, 1);
          const relL = ((segStart - node.startOffsetMs) / spanTotal) * 100;
          const relW = ((segEnd - segStart) / spanTotal) * 100;
          return h("span", { class: `tw-seg seg-${seg.kind}`, style: `left:${relL.toFixed(2)}%;width:${relW.toFixed(2)}%` });
        }),
        node.isRetry ? h("span", { class: "tw-bar-glyph", title: t("trace.retried") }, "↻") : null,
      );
    }

    // 普通叶行（Tool / Attempt / Hook / Compaction / Interaction / Failed Step）
    const origin = state.model.originMs;
    const waitOverlays =
      Array.isArray(node.waitingRanges) && node.waitingRanges.length > 0
        ? node.waitingRanges.map((w) => {
            const wStart = Math.max(node.startOffsetMs, w.start - origin);
            const wEnd = Math.min(node.endOffsetMs, w.end - origin);
            if (wEnd <= wStart) return null;
            const spanTotal = Math.max(node.endOffsetMs - node.startOffsetMs, 1);
            const relL = ((wStart - node.startOffsetMs) / spanTotal) * 100;
            const relW = ((wEnd - wStart) / spanTotal) * 100;
            return h("span", {
              class: "tw-wait-overlay",
              style: `left:${relL.toFixed(2)}%;width:${relW.toFixed(2)}%`,
              title: `${t("trace.approvalWait")} ${formatDuration(wEnd - wStart)}`,
            });
          })
        : null;

    return h(
      "span",
      {
        class: `tw-bar tone-${tone}${node.failed ? " failed" : ""}${node.isRetry ? " retry" : ""}${node.kind === "interaction" ? " hatched" : ""}`,
        style: `left:${leftPct.toFixed(3)}%;width:${widthPct.toFixed(3)}%`,
        title: `${node.label} · ${formatDuration(node.durationMs)}`,
      },
      waitOverlays,
      node.failed
        ? h("span", { class: "tw-bar-glyph", "aria-hidden": "true" }, "✕")
        : node.isRetry
          ? h("span", { class: "tw-bar-glyph", "aria-hidden": "true" }, "↻")
          : null,
    );
  }

  function createPlaybackControls() {
    const play = h("button", { type: "button", class: "small", onclick: togglePlay });
    const replay = h("button", { type: "button", class: "small", onclick: () => startPlay(true) }, `↺ ${t("trace.replay")}`);
    const live = h("button", { type: "button", class: "small tw-live-btn", onclick: exitPlaybackToLive }, t("trace.live"));
    const scrubber = h("input", {
      type: "range", class: "tw-range", min: 0, "aria-label": t("trace.scrubber"),
      oninput: (event) => {
        state.playback.active = true;
        state.playback.playing = false;
        stopPlaybackRaf();
        state.playback.cursorMs = Number(event.target.value);
        updateDynamic();
      },
    });
    const timeReadout = h("span", { class: "tw-time-readout" });
    const speed = h("select", {
      class: "tw-select small",
      onchange: (event) => { state.playback.speed = Number(event.target.value) || 1; },
    }, SPEEDS.map((spd) => h("option", { value: String(spd) }, `${spd}x`)));
    playbackControls = { play, replay, live, scrubber, timeReadout, speed };
    return h("div", { class: "tw-footer" },
      h("div", { class: "tw-footer-left" }, play, replay, live),
      h("div", { class: "tw-footer-scrubber" }, scrubber, timeReadout),
      h("label", { class: "tw-speed" }, h("span", { class: "muted" }, t("trace.speed")), speed),
    );
  }

  function renderFooter(trace) {
    const pb = state.playback;
    const disabled = trace.roots.length === 0 || trace.durationMs <= 0;
    const cursor = pb.active ? pb.cursorMs : trace.durationMs;
    const { play, replay, live, scrubber, timeReadout, speed } = playbackControls;
    const playLabel = pb.playing ? `❚❚ ${t("trace.pause")}` : `▶ ${t("trace.play")}`;
    if (play.textContent !== playLabel) play.textContent = playLabel;
    play.disabled = replay.disabled = scrubber.disabled = disabled;
    live.toggleAttribute("hidden", !pb.active);
    scrubber.max = String(Math.max(trace.durationMs, 1));
    scrubber.value = String(Math.round(cursor));
    speed.value = String(pb.speed);
    const timeLabel = `${formatDuration(cursor)} / ${formatDuration(trace.durationMs)}`;
    if (timeReadout.textContent !== timeLabel) timeReadout.textContent = timeLabel;
  }

  // ── Span Detail Popover ──
  function renderPopover() {
    if (!popoverHostEl) return;
    const node = state.selectedId ? state.model?.nodesById.get(state.selectedId) : null;
    if (!node) {
      state.lastPopoverSig = null;
      popoverHostEl.replaceChildren();
      return;
    }

    const detailKey = node.toolUseId ? `${node.session}:${node.toolUseId}` : null;
    const toolDetail = detailKey ? state.toolDetails.get(detailKey) : null;
    const popoverSig = JSON.stringify([
      node.id,
      node.status,
      node.failed,
      node.running,
      node.durationMs,
      node.startOffsetMs,
      node.error,
      node.errorCode,
      node.errorCategory,
      node.metrics ?? null,
      node.waitingRanges?.length ?? 0,
      node.segments?.length ?? 0,
      node.preview?.reasoning?.length ?? 0,
      node.preview?.text?.length ?? 0,
      node.summaryText?.length ?? 0,
      node.childSessionId ? state.childRows.has(node.childSessionId) : false,
      toolDetail ? [toolDetail.loading, toolDetail.settled, toolDetail.output?.ok, toolDetail.output?.value?.text?.length ?? 0, toolDetail.bash?.ok] : null,
      state.popoverAnchor?.x ?? 0,
      state.popoverAnchor?.y ?? 0,
    ]);
    if (popoverSig === state.lastPopoverSig && popoverHostEl.childElementCount > 0) return;
    state.lastPopoverSig = popoverSig;

    const tone = colorToken(node);
    const pairs = [
      [t("trace.pop.duration"), formatDuration(node.durationMs)],
      [t("trace.pop.started"), `+${formatDuration(node.startOffsetMs)}`],
    ];

    const m = node.metrics ?? {};
    if (node.kind === "turn") {
      if (typeof m.activeMs === "number") pairs.push([t("trace.pop.active"), formatDuration(m.activeMs)]);
      if (m.origin) pairs.push([t("trace.pop.origin"), m.origin]);
    } else if (node.kind === "step") {
      if (m.model) pairs.push([t("overview.model"), m.provider ? `${m.provider} / ${m.model}` : m.model]);
      if (typeof m.httpStatus === "number") pairs.push(["HTTP", String(m.httpStatus)]);
      if (m.apiOperation) pairs.push([t("trace.pop.api"), m.apiOperation]);
      if (m.requestId) pairs.push(["Request ID", shortId(m.requestId)]);
      if (typeof m.ttftMs === "number") pairs.push([t("timeline.ttft"), formatDuration(m.ttftMs)]);
      if (typeof m.tps === "number") pairs.push(["tok/s", String(Math.round(m.tps))]);
      if (typeof m.cacheHitRate === "number") pairs.push([t("trace.metric.cacheHit"), pct(m.cacheHitRate)]);
      pairs.push([t("trace.pop.tokensIn"), formatTokens((m.inputTokens ?? 0) + (m.cacheReadTokens ?? 0) + (m.cacheCreationTokens ?? 0))]);
      pairs.push([t("trace.pop.tokensOut"), formatTokens(m.outputTokens ?? 0)]);
      if (m.reasoningTokens > 0) pairs.push([t("overview.reasoning"), formatTokens(m.reasoningTokens)]);
      if (m.stopReason) pairs.push([t("trace.pop.stopReason"), m.stopReason]);
    } else if (node.kind === "attempt") {
      if (m.attempt) pairs.push([t("trace.pop.attempt"), `#${m.attempt}`]);
      if (m.httpStatus) pairs.push(["HTTP", String(m.httpStatus)]);
      if (node.raw?.detail) pairs.push([t("trace.pop.api"), node.raw.detail]);
      if (typeof m.retryDelayMs === "number") pairs.push([t("trace.pop.retryDelay"), formatDuration(m.retryDelayMs)]);
      if (m.requestId) pairs.push(["Request ID", shortId(m.requestId)]);
      if (
        typeof m.inputTokens === "number" ||
        typeof m.cacheReadTokens === "number" ||
        typeof m.cacheCreationTokens === "number"
      ) {
        pairs.push([
          t("trace.pop.tokensIn"),
          formatTokens((m.inputTokens ?? 0) + (m.cacheReadTokens ?? 0) + (m.cacheCreationTokens ?? 0)),
        ]);
      }
      if (typeof m.outputTokens === "number") pairs.push([t("trace.pop.tokensOut"), formatTokens(m.outputTokens)]);
    } else if (node.kind === "tool") {
      pairs.push([t("tools.status"), node.status]);
      if (typeof m.outputBytes === "number") pairs.push([t("trace.pop.outputBytes"), `${num(m.outputBytes)} B`]);
      if (m.waitMs > 0) pairs.push([t("trace.approvalWait"), formatDuration(m.waitMs)]);
    } else if (node.kind === "compaction") {
      if (m.trigger) pairs.push([t("trace.pop.trigger"), m.trigger]);
      if (typeof m.preTokens === "number") pairs.push([t("trace.pop.prePost"), `${formatTokens(m.preTokens)} → ${typeof m.postTokens === "number" ? formatTokens(m.postTokens) : "?"}`]);
      if (m.model) pairs.push([t("overview.model"), m.model]);
    } else if (node.kind === "subagent") {
      pairs.push([t("tools.status"), node.status]);
      if (node.childSessionId) pairs.push([t("subagents.child"), shortId(node.childSessionId)]);
      if (node.backgrounded) pairs.push([t("trace.pop.mode"), t("trace.background")]);
    } else if (node.kind === "hook" || node.kind === "hookExec") {
      pairs.push([t("tools.status"), node.status]);
      if (m.lane) pairs.push([t("hooks.lane"), m.lane]);
      if (m.sourceKind) pairs.push([t("trace.pop.source"), m.sourceKind]);
    }

    const detailBlocks = [];

    // 红色错误框
    if (node.failed || node.error || node.errorCategory || node.errorCode) {
      const msg = [node.errorCode, node.errorCategory, node.error].filter(Boolean).join(" · ") || node.status;
      detailBlocks.push(h("div", { class: "tw-pop-error" }, msg));
    }

    if ((node.kind === "step" || node.kind === "attempt") && m.requestId) {
      detailBlocks.push(
        h(
          "div",
          { class: "detail-actions" },
          copyButton(m.requestId, {
            label: `${t("common.copy")} Request ID`,
            copiedLabel: t("common.copied"),
          }),
        ),
      );
    }

    // 审批等待列表
    if (Array.isArray(node.waitingRanges) && node.waitingRanges.length > 0) {
      detailBlocks.push(
        h(
          "div",
          { class: "tw-pop-section" },
          h("h4", {}, t("trace.approvalWait")),
          h(
            "ul",
            { class: "tw-pop-list" },
            node.waitingRanges.map((w) =>
              h("li", {}, `${w.source} · ${formatDuration(w.end - w.start)}${w.detail ? ` · ${w.detail}` : ""}`),
            ),
          ),
        ),
      );
    }

    // Step 分段明细与文本预览
    if (node.kind === "step") {
      if (Array.isArray(node.segments) && node.segments.length > 0) {
        detailBlocks.push(
          h(
            "div",
            { class: "tw-pop-section" },
            h("h4", {}, t("trace.pop.segments")),
            h(
              "ul",
              { class: "tw-pop-list" },
              node.segments.map((s) =>
                h("li", {}, `${s.kind} · ${formatDuration(s.end - s.start)}${s.toolUseId ? ` (${shortId(s.toolUseId)})` : ""}`),
              ),
            ),
          ),
        );
      }
      if (node.preview?.reasoning) {
        detailBlocks.push(
          h(
            "details",
            { class: "json-box", ...rememberDetails(state.popoverDetails, `${node.id}:reasoning`, false) },
            h("summary", {}, t("overview.reasoning")),
            h("pre", { class: "json", dataset: { scrollKey: `tw-pop-${node.id}-reasoning` } }, node.preview.reasoning.slice(0, 4000)),
          ),
        );
      }
      if (node.preview?.text) {
        detailBlocks.push(
          h(
            "details",
            { class: "json-box", ...rememberDetails(state.popoverDetails, `${node.id}:text`, true) },
            h("summary", {}, t("trace.pop.output")),
            h("pre", { class: "json", dataset: { scrollKey: `tw-pop-${node.id}-text` } }, node.preview.text.slice(0, 4000)),
          ),
        );
      }
    }

    // 工具输入输出（按需加载）
    if (node.kind === "tool" || (node.kind === "subagent" && node.toolUseId)) {
      if (node.input !== null && node.input !== undefined) {
        detailBlocks.push(
          json(node.input, {
            label: t("tools.input"),
            open: false,
            scrollKey: `tw-pop-${node.id}-input`,
            detailsProps: rememberDetails(state.popoverDetails, `${node.id}:input`, false),
          }),
        );
      }
      const key = `${node.session}:${node.toolUseId}`;
      const detail = state.toolDetails.get(key);
      if (detail && !detail.loading && !detail.settled && !node.running) {
        queueMicrotask(() => void loadToolDetail(node));
      }
      if (detail?.loading) {
        detailBlocks.push(h("p", { class: "muted" }, t("trace.pop.loadingOutput")));
      } else if (detail?.output) {
        detailBlocks.push(
          detail.output.ok
            ? h(
                "details",
                { class: "json-box", ...rememberDetails(state.popoverDetails, `${node.id}:output`, true) },
                h("summary", {}, t("tools.output")),
                h("pre", { class: "json", dataset: { scrollKey: `tw-pop-${node.id}-output` } }, String(detail.output.value?.text ?? "").slice(0, 8000)),
              )
            : h("p", { class: "error" }, `${t("tools.output")}: ${detail.output.code ?? ""} ${detail.output.message}`),
        );
      }
      if (detail?.bash) {
        detailBlocks.push(
          json(detail.bash.ok ? detail.bash.value : detail.bash, {
            label: t("tools.bash"),
            open: false,
            scrollKey: `tw-pop-${node.id}-bash`,
            detailsProps: rememberDetails(state.popoverDetails, `${node.id}:bash`, false),
          }),
        );
      }
    }

    // 子代理摘要与跳去子会话按钮
    if (node.kind === "subagent") {
      if (node.summaryText) {
        detailBlocks.push(
          h(
            "details",
            { class: "json-box", ...rememberDetails(state.popoverDetails, `${node.id}:summary`, true) },
            h("summary", {}, t("trace.pop.summary")),
            h("pre", { class: "json", dataset: { scrollKey: `tw-pop-${node.id}-summary` } }, node.summaryText.slice(0, 4000)),
          ),
        );
      }
      if (node.childSessionId) {
        detailBlocks.push(
          h(
            "div",
            { class: "buttons" },
            h(
              "button",
              {
                type: "button",
                class: "small primary",
                onclick: () => void env.openSession(node.childSessionId),
              },
              t("trace.pop.openChild"),
            ),
            !state.childRows.has(node.childSessionId)
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "small",
                    onclick: () => void loadChildSession(node.childSessionId),
                  },
                  t("trace.pop.loadChild"),
                )
              : null,
          ),
        );
      }
    }

    // Hook 执行详情
    if (node.kind === "hook" && Array.isArray(node.raw?.executions) && node.raw.executions.length > 0) {
      detailBlocks.push(
        json(node.raw.executions, {
          label: t("hooks.executions"),
          open: true,
          scrollKey: `tw-pop-${node.id}-hook`,
          detailsProps: rememberDetails(state.popoverDetails, `${node.id}:hook`, true),
        }),
      );
    }

    // 浮层定位：靠近点击点，防止超出窗口边界
    const vw = window.innerWidth || 800;
    const vh = window.innerHeight || 600;
    const popW = Math.min(380, vw - 24);
    const anchor = state.popoverAnchor ?? { x: vw / 2, y: 120 };
    const left = Math.max(12, Math.min(vw - popW - 12, anchor.x - popW / 2));
    const top = Math.max(12, Math.min(vh - 280, anchor.y + 14));

    const dialog = h(
      "div",
      {
        class: "tw-popover",
        role: "dialog",
        "aria-label": node.label,
        dataset: { scrollKey: `tw-popover-${node.id}` },
        style: `left:${Math.round(left)}px;top:${Math.round(top)}px;width:${Math.round(popW)}px`,
      },
      h(
        "div",
        { class: "tw-pop-head" },
        h("span", { class: `tw-ico tone-${tone}` }, kindIcon(node.kind)),
        h("strong", { class: "tw-pop-title" }, node.label),
        node.failed ? h("span", { class: "tag bad" }, t("trace.failed")) : null,
        node.isRetry ? h("span", { class: "tag accent" }, t("trace.retried")) : null,
        node.isSlowest ? h("span", { class: "tw-slowest" }, t("trace.slowest")) : null,
        h("button", { type: "button", class: "tw-close", "aria-label": t("trace.close"), onclick: closePopover }, "×"),
      ),
      h(
        "dl",
        { class: "tw-pop-grid" },
        pairs.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)]),
      ),
      ...detailBlocks,
    );

    preserveScroll(
      popoverHostEl,
      () => {
        popoverHostEl.replaceChildren(dialog);
      },
      { keepWindow: false },
    );
  }

  return {
    render() {
      const el = ensureShell();
      updateDynamic();
      return el;
    },
    update() {
      if (rootEl) updateDynamic();
    },
    deactivate() {
      if (state.playback.playing) {
        state.playback.playing = false;
        stopPlaybackRaf();
      }
    },
    dispose() {
      state.playback.playing = false;
      stopPlaybackRaf();
      unbindGlobalListeners();
    },
  };
}
