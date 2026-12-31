// 按会话的行画的五个标签：Trace 瀑布图（时间线）、工具、Hook、子代理、错误。行来自页面自己的只读连接（env.rows()，已按 (createdAtSeq, id) 排）。
import { h, json, ms, num, rememberDetails, shortId, table, time } from "./dom.js";
import { t } from "./i18n.js";
import { createTraceWaterfall } from "./waterfall.js";

const CALLS_SHOWN = 100;
const FAILED_TOOL = new Set(["error", "denied", "cancelled"]);
const RUNNING_TOOL = new Set(["running", "pendingApproval", "inputStreaming"]);

export function isFailedRow(row) {
  return (row.kind === "toolCall" && FAILED_TOOL.has(row.status)) ||
    ((row.kind === "assistantText" || row.kind === "turnHeader") && row.state === "error");
}

function loadOlder(env) {
  const info = env.rowsInfo();
  return h(
    "p",
    { class: "inline muted" },
    t("common.loadedRows", { n: num(info.loaded) }),
    info.hasMore
      ? h("button", { type: "button", class: "small", disabled: info.loading, onclick: () => void env.loadOlder() }, t("common.loadOlder"))
      : h("span", {}, `· ${t("common.allLoaded")}`),
  );
}

function needsRead(env) {
  if (env.canRead()) return env.liveError() ? h("p", { class: "error" }, t("live.failed", { code: env.liveError() })) : null;
  return h("p", { class: "muted" }, t("grants.missing", { list: "sessions.read", effect: t("grants.effect.read") }));
}

// ── 时间线（Trace Waterfall）──

export function timeline(env) {
  const wf = createTraceWaterfall(env, { loadOlder });
  return {
    render() {
      const missing = needsRead(env);
      if (!env.canRead()) return h("div", {}, missing);
      return h("div", {}, missing, wf.render());
    },
    update() {
      if (env.canRead()) wf.update();
    },
    deactivate() {
      wf.deactivate();
    },
    dispose() {
      wf.dispose();
    },
  };
}

// ── 工具 ──

export function tools(env) {
  const open = new Set();
  const subOpen = new Set();
  /** rowId → { loading, settled, output, bash }（运行中点开后在结束时允许重拉） */
  const details = new Map();
  const fetchDetail = async (row) => {
    const entry = { loading: true, settled: !RUNNING_TOOL.has(row.status), output: null, bash: null };
    details.set(row.id, entry);
    env.rerender();
    entry.output = await env.settleQuery("tool.output", { rowId: row.id });
    if (row.workId) entry.bash = await env.settleQuery("work.bashOutput", { workId: row.workId });
    entry.loading = false;
    env.rerender();
  };
  return {
    render() {
      if (!env.canRead()) return needsRead(env);
      const calls = env.rows().filter((row) => row.kind === "toolCall");
      if (calls.length === 0)
        return h("div", { class: "tab-stack" }, needsRead(env), h("section", { class: "card empty-card" }, h("p", { class: "muted" }, t("tools.empty"))), loadOlder(env));
      const groups = new Map();
      for (const row of calls) {
        const group = groups.get(row.toolName) ?? { name: row.toolName, count: 0, failed: 0, total: 0, timed: 0, max: 0 };
        group.count += 1;
        if (FAILED_TOOL.has(row.status)) group.failed += 1;
        if (typeof row.startedAt === "number" && typeof row.endedAt === "number") {
          const duration = Math.max(0, row.endedAt - row.startedAt);
          group.total += duration;
          group.timed += 1;
          group.max = Math.max(group.max, duration);
        }
        groups.set(row.toolName, group);
      }
      const duration = (row) => (typeof row.startedAt === "number" && typeof row.endedAt === "number" ? Math.max(0, row.endedAt - row.startedAt) : null);
      const recent = [...calls].reverse().slice(0, CALLS_SHOWN);
      return h(
        "div",
        { class: "tab-stack" },
        needsRead(env),
        h(
          "section",
          { class: "card flush" },
          h("div", { class: "card-head" }, h("h3", {}, t("tools.summary")), h("span", { class: "muted" }, `${groups.size}`)),
          table(
            [
              [t("tools.name"), (g) => h("code", {}, g.name)],
              [t("tools.count"), (g) => num(g.count), true],
              [t("tools.failed"), (g) => num(g.failed), true],
              [t("tools.avg"), (g) => (g.timed ? ms(g.total / g.timed) : "—"), true],
              [t("tools.max"), (g) => (g.timed ? ms(g.max) : "—"), true],
            ],
            [...groups.values()].sort((a, b) => b.count - a.count),
            { rowClass: (g) => (g.failed ? "bad" : ""), scrollKey: "tools-summary-tbl" },
          ),
        ),
        h(
          "section",
          { class: "card flush" },
          h("div", { class: "card-head" }, h("h3", {}, t("tools.calls")), h("span", { class: "muted" }, `${recent.length}/${calls.length}`)),
          h(
            "ul",
            { class: "calls" },
            recent.map((row) => {
              const isOpen = open.has(row.id);
              const detail = details.get(row.id);
              const isRunning = RUNNING_TOOL.has(row.status);
              if (isOpen && detail && !detail.loading && !detail.settled && !isRunning) {
                queueMicrotask(() => void fetchDetail(row));
              }
              return h(
                "li",
                { class: `list-row${FAILED_TOOL.has(row.status) ? " bad" : ""}${isOpen ? " open" : ""}` },
                h(
                  "button",
                  {
                    type: "button",
                    class: "row-grid tool-row",
                    onclick: () => {
                      if (isOpen) open.delete(row.id);
                      else {
                        open.add(row.id);
                        const needsFetch =
                          !detail || (!detail.loading && ((!detail.settled && !isRunning) || !detail.output?.ok));
                        if (needsFetch) void fetchDetail(row);
                      }
                      env.rerender();
                    },
                  },
                  h("code", { class: "ellipsis" }, row.toolName),
                  h("span", { class: `tag ${FAILED_TOOL.has(row.status) ? "bad" : isRunning ? "accent" : "ok"}` }, row.status),
                  h("span", { class: "muted ellipsis" }, row.errorCode ? `${row.errorCode} · ${String(row.inputText ?? "").slice(0, 100)}` : String(row.inputText ?? "").slice(0, 120)),
                  h("span", { class: "muted num" }, ms(duration(row))),
                  h("span", { class: "muted num" }, time(row.startedAt)),
                ),
                isOpen
                  ? h(
                      "div",
                      { class: "detail" },
                      json(row.input ?? row.inputText, {
                        label: t("tools.input"),
                        open: true,
                        scrollKey: `tool-in-${row.id}`,
                        detailsProps: rememberDetails(subOpen, `in:${row.id}`, true),
                      }),
                      row.error ? h("p", { class: "error" }, `${t("tools.error")}: ${row.error}`) : null,
                      detail?.output
                        ? detail.output.ok
                          ? h(
                              "details",
                              { class: "json-box", ...rememberDetails(subOpen, `out:${row.id}`, true) },
                              h("summary", {}, t("tools.output")),
                              h("pre", { class: "json", dataset: { scrollKey: `tool-out-${row.id}` } }, String(detail.output.value?.text ?? "")),
                            )
                          : h("p", { class: "error" }, `${t("tools.output")}: ${detail.output.code ?? ""} ${detail.output.message}`)
                        : null,
                      detail?.bash
                        ? json(detail.bash.ok ? detail.bash.value : detail.bash, {
                            label: t("tools.bash"),
                            open: false,
                            scrollKey: `tool-bash-${row.id}`,
                            detailsProps: rememberDetails(subOpen, `bash:${row.id}`, false),
                          })
                        : null,
                    )
                  : null,
              );
            }),
          ),
        ),
        loadOlder(env),
      );
    },
  };
}

// ── Hook ──

export function hooks(env) {
  const opened = new Set();
  return {
    render() {
      if (!env.canRead()) return needsRead(env);
      const invocations = env.rows().filter((row) => row.kind === "hookInvocation").reverse();
      return h(
        "div",
        { class: "tab-stack" },
        needsRead(env),
        invocations.length === 0
          ? h("section", { class: "card empty-card" }, h("p", { class: "muted" }, t("hooks.empty")))
          : h(
              "section",
              { class: "card flush" },
              h("div", { class: "card-head" }, h("h3", {}, "Hook"), h("span", { class: "muted" }, `${invocations.length}`)),
              h(
                "ul",
                { class: "calls" },
                invocations.map((row) =>
                  h(
                    "li",
                    { class: `list-row${row.state === "error" || row.state === "blocked" ? " bad" : ""}` },
                    h(
                      "details",
                      rememberDetails(opened, row.id, false),
                      h(
                        "summary",
                        { class: "row-grid hook-row" },
                        h("code", { class: "ellipsis" }, row.hookEventName),
                        h("span", { class: `tag ${row.state === "error" || row.state === "blocked" ? "bad" : ""}` }, row.state ?? "—"),
                        h("span", { class: "muted ellipsis" }, `${t("hooks.lane")} ${row.lane || "—"} · ${t("hooks.executions")} ${num(row.hookCount ?? row.executions?.length ?? 0)}`),
                        h("span", { class: "muted num" }, ms(row.durationMs ?? (row.endedAt && row.startedAt ? Math.max(0, row.endedAt - row.startedAt) : null))),
                        h("span", { class: "muted num" }, time(row.startedAt)),
                      ),
                      h("div", { class: "detail" }, json(row.executions ?? [], { scrollKey: `hook-${row.id}` })),
                    ),
                  ),
                ),
              ),
            ),
        loadOlder(env),
      );
    },
  };
}

// ── 子代理 ──

export function subagents(env) {
  let result = null;
  let asked = false;
  const ask = async () => {
    asked = true;
    result = await env.settleQuery("session.subagents", { endedLimit: 100 });
    env.rerender();
  };
  return {
    render() {
      if (!env.canRead()) return needsRead(env);
      if (!asked) void ask();
      const rowsByChild = new Map(env.rows().filter((row) => row.kind === "subagent" && row.childSessionId).map((row) => [row.childSessionId, row]));
      const items = result?.ok ? [...(result.value.running ?? []), ...(result.value.ended?.items ?? [])] : [];
      return h(
        "div",
        { class: "tab-stack" },
        needsRead(env),
        h("div", { class: "toolbar" }, h("button", { type: "button", class: "small", onclick: () => void ask() }, t("common.refresh"))),
        result && !result.ok ? h("p", { class: "error" }, `${result.code ?? ""} ${result.message}`) : null,
        items.length === 0 && result?.ok ? h("section", { class: "card empty-card" }, h("p", { class: "muted" }, t("subagents.empty"))) : null,
        items.length
          ? h(
              "section",
              { class: "card flush" },
              h("div", { class: "card-head" }, h("h3", {}, t("tab.subagents")), h("span", { class: "muted" }, `${items.length}`)),
              table(
                [
                  [t("subagents.type"), (item) => h("span", { class: "tag accent" }, item.subagentType ?? "—")],
                  [t("subagents.title"), (item) => item.title ?? item.summary ?? "—"],
                  [t("tools.status"), (item) => h("span", { class: `tag ${item.status === "failed" || item.status === "error" ? "bad" : item.status === "running" ? "accent" : "ok"}` }, item.status ?? "—")],
                  [t("tools.duration"), (item) => ms(item.startedAt ? Math.max(0, (item.endedAt ?? Date.now()) - item.startedAt) : null), true],
                  [
                    t("subagents.child"),
                    (item) =>
                      item.childSessionId
                        ? h(
                            "button",
                            {
                              type: "button",
                              class: "link-btn",
                              title: item.childSessionId,
                              onclick: () => void env.openSession(item.childSessionId),
                            },
                            h("code", {}, shortId(item.childSessionId)),
                          )
                        : "—",
                  ],
                  ["", (item) => rowsByChild.get(item.childSessionId)?.summaryText?.slice(0, 120) ?? item.summary?.slice(0, 120) ?? ""],
                ],
                items,
                { scrollKey: "subagents-tbl" },
              ),
            )
          : null,
      );
    },
  };
}

// ── 错误 ──

export function errors(env) {
  return {
    render() {
      if (!env.canRead()) return needsRead(env);
      const state = env.live()?.state ?? {};
      const control = state.control ?? {};
      const notices = Array.isArray(state.notices) ? state.notices : [];
      const failed = env.rows().filter(isFailedRow).reverse();
      const nothing = !control.lastError && !control.apiRetry && notices.length === 0 && failed.length === 0;
      return h(
        "div",
        { class: "tab-stack" },
        needsRead(env),
        nothing ? h("section", { class: "card empty-card" }, h("p", { class: "muted" }, t("errors.none"))) : null,
        control.lastError ? h("section", { class: "card alert-card tone-bad" }, h("h3", {}, t("errors.last")), json(control.lastError, { scrollKey: "err-last" })) : null,
        control.apiRetry ? h("section", { class: "card alert-card tone-warn" }, h("h3", {}, t("errors.retry")), json(control.apiRetry, { scrollKey: "err-retry" })) : null,
        notices.length ? h("section", { class: "card" }, h("h3", {}, t("errors.notices")), json(notices, { scrollKey: "err-notices" })) : null,
        failed.length
          ? h(
              "section",
              { class: "card flush" },
              h("div", { class: "card-head" }, h("h3", {}, t("errors.rows")), h("span", { class: "muted" }, `${failed.length}`)),
              table(
                [
                  [t("errors.col.kind"), (row) => h("span", { class: "tag bad" }, row.kind)],
                  [t("tools.name"), (row) => (row.toolName ? h("code", {}, row.toolName) : "")],
                  [t("errors.col.code"), (row) => row.errorCode ?? row.status ?? row.state ?? ""],
                  [t("errors.col.message"), (row) => String(row.error ?? row.text ?? "").slice(0, 200)],
                  [t("tools.when"), (row) => time(row.startedAt ?? row.createdAt)],
                ],
                failed,
                { scrollKey: "errors-tbl" },
              ),
            )
          : null,
        loadOlder(env),
      );
    },
  };
}
