// HTTP 请求与状态标签：展示 extensions.telemetry 捕获的每一次模型 HTTP 发送（状态码、Request ID、API 操作、重试、耗时与 Token）。
import { copyButton, grid, h, json, kpiStrip, ms, num, pct, preserveScroll, rememberDetails, shortId, time } from "./dom.js";
import { t } from "./i18n.js";
import { collectHttpAttempts, formatTokens } from "./trace.mjs";

const FILTERS = ["all", "errors", "main", "other"];

export function httpTab(env) {
  let filter = "all"; // "all" | "errors" | "main" | "other"
  let search = "";
  const opened = new Set();
  const rawOpened = new Set();

  let rootEl = null;
  let searchInput = null;
  let filterBar = null;
  let filterButtons = null;
  let bodyEl = null;
  let lastRenderSig = null;

  function ensureShell() {
    if (rootEl) return rootEl;
    searchInput = h("input", {
      type: "search",
      class: "search-input",
      placeholder: t("http.searchPlaceholder"),
      "aria-label": t("http.searchPlaceholder"),
      oninput: (event) => {
        search = event.target.value;
        updateDynamic();
      },
    });
    filterButtons = new Map();
    const btns = FILTERS.map((id) => {
      const btn = h("button", {
        type: "button",
        class: `seg-btn${filter === id ? " on" : ""}`,
        onclick: () => {
          if (filter === id) return;
          filter = id;
          updateDynamic();
        },
      });
      filterButtons.set(id, btn);
      return btn;
    });
    filterBar = h("div", { class: "segmented" }, btns);
    bodyEl = h("div", { class: "tab-stack" });
    rootEl = h(
      "div",
      { class: "tab-stack" },
      h("div", { class: "toolbar" }, filterBar, h("div", { class: "search-wrap" }, searchInput)),
      bodyEl,
    );
    return rootEl;
  }

  function updateFilters(summary) {
    const labels = {
      all: `${t("http.filter.all")} (${summary.total})`,
      errors: `${t("http.filter.errors")}${summary.errorCount + summary.retryCount > 0 ? ` (${summary.errorCount + summary.retryCount})` : ""}`,
      main: t("http.filter.main"),
      other: t("http.filter.other"),
    };
    for (const id of FILTERS) {
      const btn = filterButtons.get(id);
      if (btn.textContent !== labels[id]) btn.textContent = labels[id];
      btn.classList.toggle("on", filter === id);
    }
  }

  function matches(item) {
    if (filter === "errors" && !item.failed && !item.isRetry) return false;
    if (filter === "main" && (item.isSubagent || item.source !== "main_turn")) return false;
    if (filter === "other" && !item.isSubagent && item.source === "main_turn") return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    const hay = [
      item.httpStatus,
      item.status,
      item.requestId,
      item.apiOperation,
      item.source,
      item.provider,
      item.model,
      item.errorCategory,
      item.session,
      item.turn,
      item.messageId,
    ]
      .filter((v) => v !== null && v !== undefined)
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  }

  function renderAttemptRow(item) {
    const isOpen = opened.has(item.id);
    const badgeText = item.httpStatus !== null ? String(item.httpStatus) : item.status;
    const apiLabel = [item.apiOperation || item.source, item.isRetry ? `#${item.attempt}` : null]
      .filter(Boolean)
      .join(" · ");
    const sourceBadge = item.isSubagent
      ? h("span", { class: "tag accent" }, "subagent")
      : item.source && item.source !== "main_turn"
        ? h("span", { class: "tag" }, item.source)
        : null;

    const detailPairs = [
      ["HTTP", item.httpStatus !== null ? `${item.httpStatus} (${item.status})` : item.status],
      [t("http.detail.api"), item.apiOperation ?? "—"],
      [t("http.detail.source"), item.source ?? "—"],
      [t("overview.model"), item.provider && item.model ? `${item.provider} / ${item.model}` : (item.model ?? "—")],
      [t("http.detail.attempt"), `#${item.attempt}`],
      [t("tools.duration"), ms(item.durationMs)],
    ];
    if (item.retryDelayMs !== null) detailPairs.push([t("http.detail.retryDelay"), ms(item.retryDelayMs)]);
    if (item.errorCategory) detailPairs.push([t("http.detail.error"), item.errorCategory]);
    if (item.promptTokens !== null) {
      const cacheNote = item.cacheHitRate !== null ? ` (${pct(item.cacheHitRate)} hit)` : "";
      detailPairs.push([t("trace.pop.tokensIn"), `${num(item.promptTokens)}${cacheNote}`]);
    }
    if (item.outputTokens !== null) detailPairs.push([t("trace.pop.tokensOut"), num(item.outputTokens)]);
    if (item.requestId) detailPairs.push([t("http.detail.requestId"), h("code", {}, item.requestId)]);
    if (item.trace) detailPairs.push([t("http.detail.trace"), h("code", {}, shortId(item.trace))]);
    if (item.messageId) detailPairs.push([t("http.detail.messageId"), h("code", {}, shortId(item.messageId))]);
    if (item.turn) detailPairs.push([t("http.detail.turn"), h("code", {}, shortId(item.turn))]);
    if (item.session) detailPairs.push([t("http.detail.session"), h("code", {}, shortId(item.session))]);

    return h(
      "li",
      { class: `list-row${item.failed ? " bad" : ""}${isOpen ? " open" : ""}` },
      h(
        "button",
        {
          type: "button",
          class: "row-grid http-row",
          onclick: () => {
            if (isOpen) opened.delete(item.id);
            else opened.add(item.id);
            updateDynamic();
          },
        },
        h("span", { class: "col-seq muted num" }, `#${item.index}`),
        h("span", { class: `tag ${item.tone === "ok" ? "ok" : item.tone === "bad" ? "bad" : item.tone === "warn" ? "warn" : ""}` }, badgeText),
        h("span", { class: "col-main ellipsis" }, h("code", {}, apiLabel), sourceBadge),
        h("span", { class: "col-model muted ellipsis" }, item.model ?? "—"),
        h("span", { class: "col-dur muted num" }, ms(item.durationMs)),
        h("span", { class: "col-tok muted num" }, item.promptTokens !== null ? formatTokens(item.promptTokens) : "—"),
        h("span", { class: "col-time muted num" }, time(item.startedAtMs)),
      ),
      isOpen
        ? h(
            "div",
            { class: "detail" },
            h(
              "div",
              { class: "detail-actions" },
              item.requestId
                ? copyButton(item.requestId, {
                    label: `${t("common.copy")} Request ID`,
                    copiedLabel: t("common.copied"),
                  })
                : null,
              copyButton(() => item.raw, {
                label: `${t("common.copy")} JSON`,
                copiedLabel: t("common.copied"),
              }),
            ),
            grid(detailPairs),
            json(item.raw, {
              label: "Raw telemetry span",
              open: false,
              scrollKey: `http-raw-${item.id}`,
              detailsProps: rememberDetails(rawOpened, item.id, false),
            }),
          )
        : null,
    );
  }

  function updateDynamic() {
    if (!rootEl) return;
    const model = env.model();
    const { items, summary } = collectHttpAttempts(model?.telemetrySpans ?? [], {
      sessionId: env.boundSession(),
    });
    updateFilters(summary);

    const filtered = items.filter(matches).reverse();
    const sig = JSON.stringify([
      filter,
      search,
      [...opened].sort(),
      summary.total,
      summary.okCount,
      summary.errorCount,
      summary.retryCount,
      summary.avgDurationMs,
      summary.maxDurationMs,
      filtered.map((it) => [it.id, it.status, it.httpStatus, it.durationMs, it.promptTokens, it.outputTokens, it.requestId, it.errorCategory]),
    ]);
    if (sig === lastRenderSig) return;
    lastRenderSig = sig;

    if (items.length === 0) {
      bodyEl.replaceChildren(
        h(
          "section",
          { class: "card empty-card" },
          h("p", { class: "muted" }, t("http.empty")),
          h("p", { class: "hint" }, t("http.emptyHint")),
        ),
      );
      return;
    }

    const statusPills =
      summary.statusCounts.length > 0
        ? h(
            "div",
            { class: "inline pill-row" },
            summary.statusCounts.map((s) =>
              h(
                "span",
                { class: `tag ${s.tone === "ok" ? "ok" : s.tone === "bad" ? "bad" : s.tone === "warn" ? "warn" : ""}` },
                `HTTP ${s.code} ×${s.count}`,
              ),
            ),
          )
        : null;

    preserveScroll(bodyEl, () => {
      bodyEl.replaceChildren(
        kpiStrip([
          { label: t("http.kpi.total"), value: num(summary.total), sub: summary.retryCount > 0 ? `${t("http.kpi.retries")} ${num(summary.retryCount)}` : null },
          { label: t("http.kpi.ok"), value: num(summary.okCount), tone: summary.okCount > 0 ? "ok" : "" },
          {
            label: t("http.kpi.errors"),
            value: num(summary.errorCount),
            tone: summary.errorCount > 0 ? "bad" : "",
          },
          {
            label: t("http.kpi.avgLatency"),
            value: ms(summary.avgDurationMs),
            sub: summary.maxDurationMs !== null ? `max ${ms(summary.maxDurationMs)}` : null,
          },
        ]),
        ...(statusPills ? [statusPills] : []),
        h(
          "section",
          { class: "card flush" },
          filtered.length === 0
            ? h("p", { class: "muted pad-empty" }, t("http.noMatches"))
            : h("ul", { class: "calls" }, filtered.map(renderAttemptRow)),
        ),
        h("p", { class: "hint" }, t("http.detail.headersNote")),
      );
    });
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
  };
}
