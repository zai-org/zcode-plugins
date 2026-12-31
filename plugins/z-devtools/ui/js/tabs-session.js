// 概览、上下文、缓存、导出四个标签。每个 create(env) 回 { render() }：render 每次画整块，标签自己的选择留在闭包里。
import { DEFAULT_FOOTER_SETTINGS, FOOTER_SLOTS, contextDiff, sessionCacheSummary } from "./derive.mjs";
import { grid, h, json, kpiStrip, ms, num, pct, rememberDetails, select, table, time } from "./dom.js";
import { t } from "./i18n.js";
import { formatTokens } from "./trace.mjs";

const LIST_NAMES = ["promptSections", "systemTools", "deferredTools", "mcpTools", "memoryFiles", "skills", "agents", "messages", "toolResults"];

function itemName(list, item) {
  if (list === "mcpTools") return `${item.server} / ${item.name}${item.deferred ? " (deferred)" : ""}`;
  if (list === "memoryFiles") return `${item.path} (${item.kind})`;
  if (list === "skills") return `${item.name} (${item.plugin ?? item.source})`;
  if (list === "agents") return `${item.agentType} (${item.source})`;
  if (list === "messages") return item.kind;
  if (list === "toolResults") return `${item.tool} ×${item.calls}`;
  return item.name;
}

function signed(value) {
  return value > 0 ? `+${num(value)}` : num(value);
}

/** 按扩展代次与累计步数拉取 session.usage（突破 STEPS_MAX=32 上限并丢弃过期乱序回包） */
function createTotalsLoader(env) {
  let value = null;
  let loadedKey = null;
  let reqSeq = 0;
  return {
    get(model) {
      if (env.canObserve()) {
        const lastSeq = model.steps.at(-1)?.seq ?? -1;
        const stepCount = model.summary?.steps ?? model.steps.length;
        const key = `${model.epoch ?? ""}:${stepCount}:${lastSeq}`;
        if (key !== loadedKey) {
          loadedKey = key;
          const seq = (reqSeq += 1);
          env.request("totals").then(
            (next) => {
              if (seq !== reqSeq) return;
              value = next;
              env.rerender();
            },
            () => undefined,
          );
        }
      }
      return value;
    },
  };
}

// ── 概览 ──

export function overview(env) {
  const totalsLoader = createTotalsLoader(env);
  return {
    render() {
      const model = env.model();
      const state = env.live()?.state ?? {};
      const totals = totalsLoader.get(model);
      const summary = model.summary;
      const window = state.usage?.contextWindow ?? null;
      const last = model.steps.at(-1);
      const control = state.control ?? {};
      const cacheSummary = sessionCacheSummary(totals, { liveState: state, steps: model.steps });
      const winRatio = window && window.max > 0 ? window.used / window.max : null;
      const winTone = winRatio !== null && winRatio >= 0.8 ? "warn" : "";
      const hitTone =
        cacheSummary.hitRate === null ? "" : cacheSummary.hitRate >= 0.7 ? "ok" : cacheSummary.hitRate < 0.3 ? "warn" : "";
      const reqErrors = totals?.modelErrorCount ?? 0;
      return h(
        "div",
        { class: "tab-stack" },
        kpiStrip([
          {
            label: t("overview.kpi.window"),
            value: winRatio !== null ? pct(winRatio) : "—",
            sub: window ? `${formatTokens(window.used)} / ${formatTokens(window.max)}` : null,
            tone: winTone,
            progress: winRatio,
          },
          {
            label: t("overview.kpi.avgHit"),
            value: cacheSummary.hitRate !== null ? pct(cacheSummary.hitRate) : "—",
            sub:
              cacheSummary.cacheReadTokens > 0
                ? `${t("overview.cacheRead")} ${formatTokens(cacheSummary.cacheReadTokens)}`
                : last && typeof last.cacheHitRate === "number"
                  ? `#${last.seq + 1}: ${pct(last.cacheHitRate)}`
                  : null,
            tone: hitTone,
            progress: cacheSummary.hitRate,
          },
          {
            label: t("overview.kpi.speed"),
            value: last && typeof last.tps === "number" ? `${Math.round(last.tps)} tok/s` : "—",
            sub: last ? `TTFT ${ms(last.ttftMs)} · ${formatTokens(last.outputTokens)} out` : null,
          },
          {
            label: t("overview.kpi.requests"),
            value: totals ? num(totals.modelRequestCount) : summary ? num(summary.steps) : "—",
            sub: totals
              ? `${formatTokens(totals.totalTokens)} tok${reqErrors > 0 ? ` · ${num(reqErrors)} err` : ""}`
              : null,
            tone: reqErrors > 0 ? "bad" : "",
          },
        ]),
        control.apiRetry || control.lastError
          ? h(
              "section",
              { class: `card alert-card ${control.lastError ? "tone-bad" : "tone-warn"}` },
              control.apiRetry
                ? h("p", { class: "warn-text" }, t("overview.retry", { attempt: control.apiRetry.attempt, max: control.apiRetry.max, reason: control.apiRetry.reason ?? "" }))
                : null,
              control.lastError
                ? h("p", { class: "error" }, `${t("overview.lastError")}: ${control.lastError.code ?? ""} ${control.lastError.message ?? ""}`)
                : null,
            )
          : null,
        h(
          "section",
          { class: "card" },
          h("h3", {}, t("overview.session")),
          grid([
            [t("overview.model"), summary ? `${summary.provider} / ${summary.model}` : (state.config?.model ?? "—")],
            [t("overview.mode"), state.config?.mode ?? "—"],
            [t("overview.phase"), control.phase ?? "—"],
            [t("overview.compactAt"), window?.autoCompactThreshold ? num(window.autoCompactThreshold) : "—"],
            [t("overview.steps"), summary ? num(summary.steps) : "—"],
            [t("overview.tools"), summary ? `${num(summary.tools)} (${num(summary.toolFailures)})` : "—"],
            [t("overview.compactions"), summary ? num(summary.compactions) : "—"],
            [t("overview.subagents"), summary ? num(summary.subagents) : "—"],
          ]),
          last
            ? h(
                "p",
                { class: "muted last-step-line" },
                `${t("overview.lastStep")}: ${t("overview.stepLine", { n: last.seq + 1, ttft: ms(last.ttftMs), tps: last.tps === null ? "—" : Math.round(last.tps), hit: pct(last.cacheHitRate), input: num(last.inputTokens), output: num(last.outputTokens) })}`,
              )
            : null,
        ),
        totals
          ? h(
              "section",
              { class: "card" },
              h("h3", {}, t("overview.totals")),
              grid([
                [t("overview.totalTokens"), num(totals.totalTokens)],
                [t("overview.input"), num(totals.inputTokens)],
                [t("overview.output"), num(totals.outputTokens)],
                [t("overview.reasoning"), num(totals.reasoningTokens)],
                [t("overview.cacheRead"), num(cacheSummary.cacheReadTokens)],
                [t("overview.cacheWrite"), num(totals.cacheCreationTokens)],
                [t("overview.avgHit"), cacheSummary.hitRate !== null ? pct(cacheSummary.hitRate) : "—"],
                [t("overview.requests"), `${num(totals.modelRequestCount)} (${num(totals.modelErrorCount)})`],
              ]),
            )
          : null,
        h(
          "section",
          { class: "card compact-card" },
          h(
            "div",
            { class: "card-head-inline" },
            h("h3", {}, t("overview.footerSlots")),
            h("span", { class: "hint" }, t("overview.footerHint")),
          ),
          h(
            "div",
            { class: "inline" },
            FOOTER_SLOTS.map((item) => {
              const enabled = (model.footerSettings ?? DEFAULT_FOOTER_SETTINGS)[item.key] ?? item.defaultEnabled;
              return h("span", { class: enabled ? "tag ok" : "tag" }, `${t(`footer.${item.key}`)} · ${enabled ? t("context.on") : t("context.off")}`);
            }),
          ),
        ),
      );
    },
  };
}

// ── 上下文 ──

function categoryBar(usage) {
  const used = usage.categories.filter((item) => item.kind === "used" && item.tokens > 0);
  return h(
    "div",
    {},
    h(
      "div",
      { class: "stack" },
      used.map((item, index) =>
        h("span", { class: `seg c${index % 8}`, style: `width:${(item.tokens / Math.max(usage.maxTokens, 1)) * 100}%`, title: `${item.name} ${num(item.tokens)}` }),
      ),
    ),
    h(
      "ul",
      { class: "legend" },
      used.map((item, index) => h("li", {}, h("span", { class: `dot c${index % 8}` }), `${item.name} ${num(item.tokens)} (${pct(item.tokens / Math.max(usage.maxTokens, 1))})`)),
    ),
  );
}

function detailLists(usage, detailsOpen) {
  return LIST_NAMES.filter((name) => (usage[name] ?? []).length > 0).map((name) => {
    const items = [...usage[name]].sort((a, b) => b.tokens - a.tokens);
    const sum = items.reduce((acc, item) => acc + item.tokens, 0);
    return h(
      "details",
      { class: "list", ...rememberDetails(detailsOpen, `ctx-list:${name}`, false) },
      h("summary", {}, `${t(`list.${name}`)} · ${items.length} · ${num(sum)} tokens`),
      table([["", (item) => itemName(name, item)], ["tokens", (item) => num(item.tokens), true]], items, { scrollKey: `ctx-tbl-${name}` }),
    );
  });
}

function diffView(diff, from, to, detailsOpen) {
  if (!diff) return h("p", { class: "muted" }, t("context.noDiff"));
  if (diff.total === 0 && diff.categories.length === 0 && Object.keys(diff.lists).length === 0 && !diff.model)
    return h("p", { class: "muted" }, t("context.unchanged", { from: from + 1, to: to + 1 }));
  const lists = Object.entries(diff.lists).map(([name, change]) =>
    h(
      "details",
      { class: "list", ...rememberDetails(detailsOpen, `ctx-diff:${name}`, diff.definitions.includes(name)) },
      h("summary", {}, `${t(`list.${name}`)} · +${change.added.length} −${change.removed.length} ~${change.changed.length}`),
      change.added.length ? h("p", {}, `${t("context.added")}: `, change.added.map((item) => `${item.id} (${num(item.tokens)})`).join(", ")) : null,
      change.removed.length ? h("p", {}, `${t("context.removed")}: `, change.removed.map((item) => `${item.id} (${num(item.tokens)})`).join(", ")) : null,
      change.changed.length ? h("p", {}, `${t("context.changed")}: `, change.changed.map((item) => `${item.id} ${num(item.before)} → ${num(item.after)}`).join(", ")) : null,
    ),
  );
  return h(
    "div",
    {},
    h("p", {}, t("context.diff", { from: from + 1, to: to + 1, delta: signed(diff.total) })),
    diff.definitions.length
      ? h("p", { class: "warn-text" }, t("context.definitions", { lists: diff.definitions.map((name) => t(`list.${name}`)).join(", ") }))
      : null,
    diff.categories.length
      ? table([["", (item) => item.name], ["", (item) => `${num(item.before)} → ${num(item.after)}`, true], ["Δ", (item) => signed(item.delta), true]], diff.categories, { scrollKey: "ctx-diff-tbl" })
      : null,
    lists,
  );
}

export function context(env) {
  let chosen = null;
  const detailsOpen = new Set();
  return {
    render() {
      const model = env.model();
      const snaps = model.snapshots;
      if (snaps.length === 0)
        return h(
          "div",
          { class: "tab-stack" },
          model.contextError ? h("p", { class: "error" }, t("context.error", { code: model.contextError.code ?? model.contextError.message })) : null,
          h("section", { class: "card empty-card" }, h("p", { class: "muted" }, t("context.empty"))),
        );
      const index = chosen === null ? snaps.length - 1 : Math.min(chosen, snaps.length - 1);
      const snap = snaps[index];
      const prev = snaps[index - 1] ?? null;
      const usage = snap.usage;
      return h(
        "div",
        { class: "tab-stack" },
        h(
          "div",
          { class: "toolbar" },
          select(
            snaps.map((item, i) => [String(i), `${t("context.snapshot", { n: item.seq + 1 })} · ${time(item.at)}`]),
            { value: String(index), onchange: (value) => { chosen = Number(value) === snaps.length - 1 ? null : Number(value); env.rerender(); } },
          ),
        ),
        model.contextError ? h("p", { class: "error" }, t("context.error", { code: model.contextError.code ?? model.contextError.message })) : null,
        h(
          "section",
          { class: "card" },
          h("p", {}, t("context.used", { used: num(usage.totalTokens), max: num(usage.maxTokens), percent: usage.percentage, model: usage.model, compact: usage.autoCompact ? t("context.on") : t("context.off") })),
          categoryBar(usage),
          detailLists(usage, detailsOpen),
        ),
        h("section", { class: "card" }, diffView(prev ? contextDiff(prev.usage, usage) : null, prev?.seq ?? 0, snap.seq, detailsOpen)),
      );
    },
  };
}

// ── 缓存 ──

function drawSpark(steps, flagged) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const width = 600;
  const height = 96;
  const padL = 8;
  const padR = 8;
  const padT = 8;
  const padB = 8;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", "spark");

  // 0% / 50% / 100% 水平参考线
  for (const level of [0, 0.5, 1]) {
    const gy = padT + (1 - level) * innerH;
    const guide = document.createElementNS("http://www.w3.org/2000/svg", "line");
    guide.setAttribute("x1", String(padL));
    guide.setAttribute("x2", String(width - padR));
    guide.setAttribute("y1", String(gy));
    guide.setAttribute("y2", String(gy));
    guide.setAttribute("class", "spark-guide");
    svg.append(guide);
  }

  const x = (i) => (steps.length === 1 ? width / 2 : (i / (steps.length - 1)) * innerW + padL);
  const y = (rate) => padT + (1 - rate) * innerH;
  const pts = steps
    .map((step, i) => (typeof step.cacheHitRate === "number" ? { x: x(i), y: y(step.cacheHitRate), step } : null))
    .filter(Boolean);

  if (pts.length > 1) {
    const area = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
    const bottom = padT + innerH;
    area.setAttribute(
      "points",
      `${pts[0].x},${bottom} ${pts.map((p) => `${p.x},${p.y}`).join(" ")} ${pts.at(-1).x},${bottom}`,
    );
    area.setAttribute("class", "spark-area");
    svg.append(area);
  }

  const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
  line.setAttribute("points", pts.map((p) => `${p.x},${p.y}`).join(" "));
  line.setAttribute("class", "spark-line");
  svg.append(line);

  for (const p of pts) {
    // 点画成长度为 0 的圆头线：图按宽度拉伸时，non-scaling-stroke 让它仍是圆的
    const dot = document.createElementNS("http://www.w3.org/2000/svg", "line");
    for (const [name, value] of [["x1", p.x], ["x2", p.x], ["y1", p.y], ["y2", p.y]]) dot.setAttribute(name, String(value));
    dot.setAttribute("class", flagged.has(p.step.seq) ? "spark-bad" : "spark-dot");
    const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
    title.textContent = `#${p.step.seq + 1} · ${pct(p.step.cacheHitRate)} (read ${num(p.step.cacheReadTokens)}, in ${num(p.step.inputTokens)})`;
    dot.append(title);
    svg.append(dot);
  }
  return h(
    "div",
    { class: "spark-shell" },
    h("div", { class: "spark-axis", "aria-hidden": "true" }, h("span", {}, "100%"), h("span", {}, "50%"), h("span", {}, "0%")),
    svg,
  );
}

function reasonText(reason) {
  if (reason.kind === "idle") return t("reason.idle", { minutes: reason.minutes });
  if (reason.kind === "model" || reason.kind === "mode") return t(`reason.${reason.kind}`, { before: reason.before ?? "—", after: reason.after ?? "—" });
  if (reason.kind === "definitions")
    return t("reason.definitions", {
      lists: reason.lists.map((list) => `${t(`list.${list.name}`)} +${list.added.length} −${list.removed.length} ~${list.changed.length}`).join("; "),
    });
  return t(`reason.${reason.kind}`);
}

export function cache(env) {
  const totalsLoader = createTotalsLoader(env);
  return {
    render() {
      const model = env.model();
      const steps = model.steps;
      if (steps.length === 0)
        return h("section", { class: "card empty-card" }, h("p", { class: "muted" }, t("cache.empty")));
      const totals = totalsLoader.get(model);
      const state = env.live()?.state ?? null;
      const flagged = new Set(model.diagnosis.map((item) => item.seq));
      const cacheSummary = sessionCacheSummary(totals, { liveState: state, steps });
      const hitTone =
        cacheSummary.hitRate === null ? "" : cacheSummary.hitRate >= 0.7 ? "ok" : cacheSummary.hitRate < 0.3 ? "warn" : "";
      return h(
        "div",
        { class: "tab-stack" },
        kpiStrip([
          {
            label: t("cache.kpi.avgHit"),
            value: cacheSummary.hitRate !== null ? pct(cacheSummary.hitRate) : "—",
            tone: hitTone,
            progress: cacheSummary.hitRate,
          },
          {
            label: t("cache.kpi.cacheRead"),
            value: cacheSummary.cacheReadTokens > 0 ? formatTokens(cacheSummary.cacheReadTokens) : "0",
            sub: cacheSummary.cacheReadTokens > 0 ? `${num(cacheSummary.cacheReadTokens)} tok` : null,
          },
          {
            label: t("cache.kpi.steps"),
            value: num(model.summary?.steps ?? steps.length),
            sub: steps.length < (model.summary?.steps ?? 0) ? `recent ${steps.length}` : null,
          },
          {
            label: t("cache.kpi.drops"),
            value: num(model.diagnosis.length),
            tone: model.diagnosis.length > 0 ? "bad" : "ok",
          },
        ]),
        h(
          "section",
          { class: "card" },
          h(
            "div",
            { class: "card-head-inline" },
            h("h3", {}, t("cache.trend")),
            totals || cacheSummary.hitRate !== null
              ? h("span", { class: "muted" }, t("cache.avg", { hit: cacheSummary.hitRate !== null ? pct(cacheSummary.hitRate) : "—" }))
              : null,
          ),
          drawSpark(steps, flagged),
        ),
        h(
          "section",
          { class: "card" },
          h("h3", {}, t("cache.findings"), " ", h("span", { class: "tag" }, t("common.inferred"))),
          model.diagnosis.length === 0
            ? h("p", { class: "muted" }, t("cache.noFindings"))
            : h(
                "ul",
                { class: "findings" },
                model.diagnosis.map((item) =>
                  h("li", {}, h("strong", {}, t("cache.finding", { n: item.seq + 1, from: pct(item.prevRate), to: pct(item.rate) })), h("ul", {}, item.reasons.map((reason) => h("li", {}, reasonText(reason))))),
                ),
              ),
        ),
        h(
          "section",
          { class: "card flush" },
          h("div", { class: "card-head" }, h("h3", {}, t("cache.tableTitle")), h("span", { class: "muted" }, `${steps.length}`)),
          table(
            [
              ["#", (s) => `${s.seq + 1}${s.afterCompaction ? " ↻" : ""}`, true],
              ["hit", (s) => pct(s.cacheHitRate), true],
              ["cache read", (s) => num(s.cacheReadTokens), true],
              ["cache write", (s) => num(s.cacheCreationTokens), true],
              ["input", (s) => num(s.inputTokens), true],
              ["output", (s) => num(s.outputTokens), true],
              ["TTFT", (s) => ms(s.ttftMs), true],
              ["tok/s", (s) => (s.tps === null ? "—" : Math.round(s.tps)), true],
              ["", (s) => time(s.startedAtMs)],
            ],
            [...steps].reverse(),
            { rowClass: (s) => (flagged.has(s.seq) ? "bad" : ""), scrollKey: "cache-steps-tbl" },
          ),
        ),
      );
    },
  };
}

// ── 导出 ──

export function exporter(env) {
  let confirmed = false;
  let busy = false;
  let result = null;
  return {
    render() {
      const run = async () => {
        busy = true;
        env.rerender();
        try {
          result = { ok: true, value: await env.request("export") };
        } catch (error) {
          result = { ok: false, code: error?.code ?? null, message: error?.message ?? String(error) };
        }
        busy = false;
        env.rerender();
      };
      return h(
        "section",
        { class: "card" },
        h("h3", {}, t("export.title")),
        h("p", {}, t("export.desc")),
        h("p", { class: "warn-text" }, t("export.privacy")),
        h("label", { class: "check" }, h("input", { type: "checkbox", checked: confirmed, onchange: (event) => { confirmed = event.target.checked; env.rerender(); } }), t("export.confirm")),
        h("div", { class: "buttons" }, h("button", { type: "button", class: "primary", disabled: !confirmed || busy, onclick: () => void run() }, t("export.button"))),
        result
          ? result.ok
            ? h(
                "div",
                {},
                h("p", {}, t("export.done", { size: `${num(Math.round(result.value.bytes / 1024))} KiB`, rows: num(result.value.rows) })),
                h("p", {}, h("code", { class: "path" }, result.value.path)),
                result.value.warnings.length ? [h("p", { class: "warn-text" }, t("export.warnings")), json(result.value.warnings)] : null,
              )
            : h("p", { class: "error" }, `${result.code ?? ""} ${result.message}`)
          : null,
      );
    },
  };
}
