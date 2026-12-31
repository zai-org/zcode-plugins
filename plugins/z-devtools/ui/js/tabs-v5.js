// v5 协议检查器标签：实时查看 session/<sid> 全量 state、collections（queue/works/interactions/rows）、
// 实时变更 diff 流，以及扩展已授权的只读 v5 查询（session.plans / session.fileChanges / session.subagents / session.usage）。
// 所有列表与展开的 JSON <pre> 均采用按 key 原地复用 DOM，仅更新发生变化的文本并保留 scrollTop/scrollLeft，
// 避免后台流式帧触发全量重建把滚动条重置回顶部或打断文字选中。
import { copyButton, h, json, kpiStrip, num, preserveScroll, rememberDetails, select, shortId, stringify, time } from "./dom.js";
import { t } from "./i18n.js";
import { filterV5StateKeys, previewValue, summarizeV5State } from "./v5.mjs";

const SUBTABS = ["state", "collections", "diff", "queries"];

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function setClass(el, cls) {
  if (el.className !== cls) el.className = cls;
}

/** 仅在文本真正变化时原地写入 <pre>，同步保留滚动位置（避免跳回顶部） */
function setPreText(preEl, nextText, prevText) {
  if (nextText === prevText) return prevText;
  const top = preEl.scrollTop;
  const left = preEl.scrollLeft;
  preEl.textContent = nextText;
  if (top > 0) preEl.scrollTop = top;
  if (left > 0) preEl.scrollLeft = left;
  return nextText;
}

/** 最小化 DOM 顺序同步：未改顺序且仍在列表中的子节点完全不移动、不拆卸 */
function syncList(listEl, desiredNodes) {
  const keep = new Set(desiredNodes);
  for (let child = listEl.firstElementChild; child; ) {
    const next = child.nextElementSibling;
    if (!keep.has(child)) child.remove();
    child = next;
  }
  for (let i = 0; i < desiredNodes.length; i += 1) {
    const node = desiredNodes[i];
    const current = listEl.children[i] ?? null;
    if (current !== node) listEl.insertBefore(node, current);
  }
}

export function v5Inspector(env) {
  let subtab = "state";
  let search = "";
  let selectedCol = "queue";
  let selectedTurnRowId = "";
  let frozen = false;
  let frozenLive = null;
  let frozenDiffs = null;
  let pendingTicks = 0;

  const openedKeys = new Set(["control"]);
  const openedItems = new Set();
  const openedDiffs = new Set();
  const openedQueryDetails = new Set();
  const openedWorkBash = new Set();
  const queryResults = new Map();
  const queryBusy = new Set();
  const workOutputs = new Map();

  let rootEl = null;
  let subBar = null;
  let subButtons = null;
  let searchWrap = null;
  let searchInput = null;
  let freezeBtn = null;
  let liveErrEl = null;
  let missingCardEl = null;
  let bodyEl = null;
  let mountedPaneName = null;

  // ── State 子页持久 DOM 与按 key 复用缓存 ──
  let statePaneEl = null;
  let stateKpiHost = null;
  let stateFlagsHost = null;
  let stateHeadTitle = null;
  let stateEmptyEl = null;
  let stateListEl = null;
  let currentRawState = {};
  let lastStateKpiSig = null;
  let lastStateFlagsSig = null;
  const stateRows = new Map();

  // ── Collections 子页持久 DOM 与按 key 复用缓存 ──
  let colPaneEl = null;
  let colPillsHost = null;
  let colHeadTitle = null;
  let colEmptyEl = null;
  let colListEl = null;
  let currentActiveColItems = [];
  const colPillBtns = new Map();
  const colRows = new Map();

  // ── Live Diff 子页持久 DOM 与按 seq 复用缓存 ──
  let diffPaneEl = null;
  let diffStatusTag = null;
  let diffCountText = null;
  let diffPauseBtn = null;
  let diffClearBtn = null;
  let diffEmptyEl = null;
  let diffListEl = null;
  const diffRows = new Map();

  // ── Queries 子页持久 DOM ──
  let queriesPaneEl = null;
  let lastQuerySig = null;

  function updateFreezeButton() {
    if (!freezeBtn) return;
    setClass(freezeBtn, `small freeze-btn${frozen ? " on" : ""}`);
    const label = !frozen
      ? t("v5.freeze")
      : pendingTicks > 0
        ? t("v5.frozenPending", { n: num(pendingTicks) })
        : t("v5.frozen");
    setText(freezeBtn, label);
    freezeBtn.setAttribute("aria-pressed", String(frozen));
  }

  function ensureShell() {
    if (rootEl) return rootEl;

    subButtons = new Map();
    const btns = SUBTABS.map((id) => {
      const badge = h("span", { class: "tab-badge", hidden: true });
      const btn = h(
        "button",
        {
          type: "button",
          class: `seg-btn${subtab === id ? " on" : ""}`,
          onclick: () => {
            if (subtab === id) return;
            subtab = id;
            updateDynamic({ fromUser: true });
          },
        },
        t(`v5.sub.${id}`),
        badge,
      );
      subButtons.set(id, { btn, badge });
      return btn;
    });
    subBar = h("div", { class: "segmented" }, btns);

    searchInput = h("input", {
      type: "search",
      class: "search-input",
      placeholder: t("v5.searchState"),
      "aria-label": t("v5.searchState"),
      oninput: (event) => {
        search = event.target.value;
        updateDynamic({ fromUser: true });
      },
    });
    searchWrap = h("div", { class: "search-wrap" }, searchInput);

    freezeBtn = h("button", {
      type: "button",
      class: "small freeze-btn",
      onclick: () => {
        if (!frozen) {
          frozen = true;
          frozenLive = env.live();
          frozenDiffs = [...env.v5Diffs()];
          pendingTicks = 0;
        } else {
          frozen = false;
          frozenLive = null;
          frozenDiffs = null;
          pendingTicks = 0;
        }
        updateDynamic({ fromUser: true });
      },
    });
    updateFreezeButton();

    liveErrEl = h("p", { class: "error", hidden: true });
    missingCardEl = h(
      "section",
      { class: "card empty-card", hidden: true },
      h("p", { class: "muted" }, t("grants.missing", { list: "sessions.read", effect: t("grants.effect.read") })),
    );
    bodyEl = h("div", { class: "tab-stack" });

    rootEl = h(
      "div",
      { class: "tab-stack" },
      h("div", { class: "toolbar" }, subBar, h("div", { class: "toolbar-tools" }, searchWrap, freezeBtn)),
      missingCardEl,
      liveErrEl,
      bodyEl,
    );
    return rootEl;
  }

  async function runQuery(id, fn) {
    if (queryBusy.has(id)) return;
    queryBusy.add(id);
    updateDynamic({ fromUser: true });
    try {
      const res = await fn();
      queryResults.set(id, { ok: true, value: res, at: Date.now() });
    } catch (error) {
      queryResults.set(id, {
        ok: false,
        code: error?.code ?? null,
        message: error?.message ?? String(error),
        at: Date.now(),
      });
    } finally {
      queryBusy.delete(id);
      updateDynamic({ fromUser: true });
    }
  }

  async function runSettleQuery(id, type, params) {
    if (queryBusy.has(id)) return;
    queryBusy.add(id);
    updateDynamic({ fromUser: true });
    const res = await env.settleQuery(type, params);
    queryResults.set(id, { ...res, at: Date.now() });
    queryBusy.delete(id);
    updateDynamic({ fromUser: true });
  }

  async function loadWorkOutput(workId) {
    if (!workId) return;
    workOutputs.set(workId, { loading: true, result: null, stamp: Date.now() });
    updateDynamic({ fromUser: true });
    const result = await env.settleQuery("work.bashOutput", { workId });
    workOutputs.set(workId, { loading: false, result, stamp: Date.now() });
    updateDynamic({ fromUser: true });
  }

  // ── State 子页（原地复用每个 key 行与 <pre class="json">）──

  function ensureStatePane() {
    if (statePaneEl) return statePaneEl;
    stateKpiHost = h("div");
    stateFlagsHost = h("div", { class: "inline pill-row", hidden: true });
    stateHeadTitle = h("h3", {}, "session/<id> state");
    stateEmptyEl = h("p", { class: "muted pad-empty", hidden: true });
    stateListEl = h("ul", { class: "calls" });
    statePaneEl = h(
      "div",
      { class: "tab-stack" },
      stateKpiHost,
      stateFlagsHost,
      h(
        "section",
        { class: "card flush" },
        h(
          "div",
          { class: "card-head" },
          stateHeadTitle,
          copyButton(() => currentRawState, {
            label: t("v5.copyState"),
            copiedLabel: t("common.copied"),
          }),
        ),
        stateEmptyEl,
        stateListEl,
      ),
    );
    return statePaneEl;
  }

  function updateStatePane(summary, rawState) {
    ensureStatePane();
    currentRawState = rawState;

    const admissionText =
      summary.admission === null
        ? "—"
        : typeof summary.admission.allowed === "boolean"
          ? summary.admission.allowed
            ? "allowed"
            : `refused (${summary.admission.reason ?? summary.admission.code ?? "?"})`
          : previewValue(summary.admission, 32);

    const queueSub =
      summary.queue.autoDrain === false
        ? `hold: ${summary.queue.holdReason ?? "paused"}`
        : summary.queue.autoDrain === true
          ? "autoDrain"
          : null;

    const kpiItems = [
      {
        label: t("v5.summary.phase"),
        value: summary.control.phase ?? "—",
        sub: summary.control.live === true ? "live" : summary.control.live === false ? "cold" : null,
        tone: summary.control.hasError ? "bad" : summary.control.retrying ? "warn" : summary.control.phase === "running" ? "accent" : "",
      },
      {
        label: t("v5.summary.admission"),
        value: admissionText,
        tone: summary.admission?.allowed === false ? "warn" : summary.admission?.allowed === true ? "ok" : "",
      },
      {
        label: t("v5.summary.queue"),
        value: num(summary.queue.count),
        sub: queueSub,
        tone: summary.queue.autoDrain === false ? "warn" : "",
      },
      {
        label: t("v5.summary.works"),
        value: `${num(summary.works.running)} / ${num(summary.works.total)}`,
        sub: `${t("v5.summary.interactions")}: ${num(summary.interactions.count)}`,
      },
    ];
    const kpiSig = JSON.stringify(kpiItems);
    if (kpiSig !== lastStateKpiSig) {
      lastStateKpiSig = kpiSig;
      stateKpiHost.replaceChildren(kpiStrip(kpiItems));
    }

    const flags = [];
    if (summary.flags.openElsewhere) flags.push("openElsewhere");
    if (summary.flags.pluginReloadWaiting) flags.push("pluginReloadWaiting");
    if (summary.flags.notices > 0) flags.push(`notices:${summary.flags.notices}`);
    const flagsSig = flags.join("|");
    if (flagsSig !== lastStateFlagsSig) {
      lastStateFlagsSig = flagsSig;
      stateFlagsHost.hidden = flags.length === 0;
      stateFlagsHost.replaceChildren(...flags.map((f) => h("span", { class: "tag warn" }, f)));
    }

    const filtered = filterV5StateKeys(summary.stateKeys, search);
    setText(stateHeadTitle, `session/<id> state (${filtered.length}/${summary.stateKeys.length})`);

    const activeKeySet = new Set(summary.stateKeys.map((e) => e.key));
    for (const oldKey of stateRows.keys()) {
      if (!activeKeySet.has(oldKey)) stateRows.delete(oldKey);
    }

    if (filtered.length === 0) {
      stateEmptyEl.hidden = false;
      setText(stateEmptyEl, summary.stateKeys.length === 0 ? t("v5.noState") : t("v5.noMatches"));
      stateListEl.hidden = true;
      syncList(stateListEl, []);
      return;
    }

    stateEmptyEl.hidden = true;
    stateListEl.hidden = false;
    const desiredLis = [];

    for (const entry of filtered) {
      let rec = stateRows.get(entry.key);
      if (!rec) {
        const keyEl = h("code", { class: "v5-key" }, entry.key);
        const previewEl = h("span", { class: "muted ellipsis v5-preview" });
        const sizeEl = h("span", { class: "muted num v5-size" });
        const btn = h(
          "button",
          {
            type: "button",
            class: "row-grid v5-state-row",
            onclick: () => {
              if (openedKeys.has(entry.key)) openedKeys.delete(entry.key);
              else openedKeys.add(entry.key);
              updateDynamic({ fromUser: true });
            },
          },
          keyEl,
          previewEl,
          sizeEl,
        );
        const li = h("li", { class: "list-row" }, btn);
        rec = { li, previewEl, sizeEl, detailEl: null, preEl: null, lastPreText: null, value: entry.value };
        stateRows.set(entry.key, rec);
      }

      rec.value = entry.value;
      const isOpen = openedKeys.has(entry.key);
      setText(rec.previewEl, entry.preview);
      setText(rec.sizeEl, `${num(entry.bytes)} B`);
      rec.li.classList.toggle("open", isOpen);

      if (isOpen) {
        if (!rec.detailEl) {
          rec.preEl = h("pre", { class: "json", dataset: { scrollKey: `v5-state-${entry.key}` } });
          rec.detailEl = h(
            "div",
            { class: "detail" },
            h(
              "div",
              { class: "detail-actions" },
              copyButton(() => rec.value, {
                label: `${t("common.copy")} ${entry.key}`,
                copiedLabel: t("common.copied"),
              }),
            ),
            rec.preEl,
          );
          rec.li.append(rec.detailEl);
        }
        rec.lastPreText = setPreText(rec.preEl, stringify(entry.value), rec.lastPreText);
      } else if (rec.detailEl) {
        rec.detailEl.remove();
        rec.detailEl = null;
        rec.preEl = null;
        rec.lastPreText = null;
      }

      desiredLis.push(rec.li);
    }

    syncList(stateListEl, desiredLis);
  }

  // ── Collections 子页（原地复用每个集合项与 <pre class="json">）──

  function ensureCollectionsPane() {
    if (colPaneEl) return colPaneEl;
    colPillsHost = h("div", { class: "inline pill-row" });
    colHeadTitle = h("h3", {}, "collections");
    colEmptyEl = h("p", { class: "muted pad-empty", hidden: true }, t("v5.col.empty"));
    colListEl = h("ul", { class: "calls" });
    colPaneEl = h(
      "div",
      { class: "tab-stack" },
      colPillsHost,
      h(
        "section",
        { class: "card flush" },
        h(
          "div",
          { class: "card-head" },
          colHeadTitle,
          copyButton(() => currentActiveColItems, {
            label: `${t("common.copy")} JSON`,
            copiedLabel: t("common.copied"),
          }),
        ),
        colEmptyEl,
        colListEl,
      ),
    );
    return colPaneEl;
  }

  function updateCollectionsPane(summary) {
    ensureCollectionsPane();
    const colNames = summary.collections.map((c) => c.name);
    if (!colNames.includes(selectedCol) && colNames.length > 0) selectedCol = colNames[0];

    const desiredPills = [];
    for (const col of summary.collections) {
      let pill = colPillBtns.get(col.name);
      if (!pill) {
        const badge = h("span", { class: "tab-badge" });
        const btn = h(
          "button",
          {
            type: "button",
            class: "pill-btn",
            onclick: () => {
              if (selectedCol === col.name) return;
              selectedCol = col.name;
              updateDynamic({ fromUser: true });
            },
          },
          col.name,
          badge,
        );
        pill = { btn, badge };
        colPillBtns.set(col.name, pill);
      }
      pill.btn.classList.toggle("on", col.name === selectedCol);
      setText(pill.badge, String(col.count));
      desiredPills.push(pill.btn);
    }
    syncList(colPillsHost, desiredPills);

    const active = summary.collections.find((c) => c.name === selectedCol) ?? { name: selectedCol, items: [], count: 0 };
    currentActiveColItems = active.items;

    const q = search.trim().toLowerCase();
    const list = (active.name === "rows" ? [...active.items].reverse() : active.items).filter((item) => {
      if (!q) return true;
      try {
        return JSON.stringify(item).toLowerCase().includes(q);
      } catch {
        return true;
      }
    });
    setText(colHeadTitle, `collections.${active.name} (${list.length})`);

    if (list.length === 0) {
      colEmptyEl.hidden = false;
      colListEl.hidden = true;
      syncList(colListEl, []);
      return;
    }

    colEmptyEl.hidden = true;
    colListEl.hidden = false;
    const shown = list.slice(0, 120);
    const desiredLis = [];
    const seenKeys = new Set();

    for (let idx = 0; idx < shown.length; idx += 1) {
      const item = shown[idx];
      const key = `${active.name}:${item?.id ?? idx}`;
      seenKeys.add(key);

      const statusTag = item?.status ?? item?.state ?? null;
      const kindTag = item?.kind ?? item?.type ?? null;
      const idText = item?.id ? shortId(item.id) : `#${idx + 1}`;
      const meta =
        typeof item?.v === "number"
          ? `v${item.v}`
          : typeof item?.createdAtSeq === "number"
            ? `seq ${item.createdAtSeq}`
            : "";
      const workId = active.name === "works" ? item?.id : item?.workId;
      const workOut = workId ? workOutputs.get(workId) : null;

      let rec = colRows.get(key);
      if (!rec) {
        const kindEl = h("span", { class: "tag", hidden: true });
        const idEl = h("code", { class: "ellipsis" });
        const statusEl = h("span", { class: "tag", hidden: true });
        const previewEl = h("span", { class: "muted ellipsis" });
        const metaEl = h("span", { class: "muted num", hidden: true });
        const btn = h(
          "button",
          {
            type: "button",
            class: "row-grid v5-col-row",
            onclick: () => {
              if (openedItems.has(key)) openedItems.delete(key);
              else openedItems.add(key);
              updateDynamic({ fromUser: true });
            },
          },
          kindEl,
          idEl,
          statusEl,
          previewEl,
          metaEl,
        );
        const li = h("li", { class: "list-row" }, btn);
        rec = {
          li,
          kindEl,
          idEl,
          statusEl,
          previewEl,
          metaEl,
          detailEl: null,
          preEl: null,
          lastPreText: null,
          bashBtn: null,
          bashHost: null,
          bashPreEl: null,
          lastBashStamp: null,
          lastBashText: null,
          item,
          workId,
        };
        colRows.set(key, rec);
      }

      rec.item = item;
      rec.workId = workId;
      rec.kindEl.hidden = !kindTag;
      if (kindTag) setText(rec.kindEl, kindTag);
      setText(rec.idEl, idText);
      rec.statusEl.hidden = !statusTag;
      if (statusTag) {
        setText(rec.statusEl, statusTag);
        setClass(
          rec.statusEl,
          `tag ${statusTag === "error" || statusTag === "failed" ? "bad" : statusTag === "running" ? "accent" : ""}`.trim(),
        );
      }
      setText(rec.previewEl, previewValue(item, 68));
      rec.metaEl.hidden = !meta;
      if (meta) setText(rec.metaEl, meta);

      const isOpen = openedItems.has(key);
      rec.li.classList.toggle("open", isOpen);

      if (isOpen) {
        if (!rec.detailEl) {
          rec.preEl = h("pre", { class: "json", dataset: { scrollKey: `v5-col-${key}` } });
          rec.bashBtn = h(
            "button",
            {
              type: "button",
              class: "small",
              hidden: true,
              onclick: () => {
                if (rec.workId) void loadWorkOutput(rec.workId);
              },
            },
            t("v5.col.bashOutput"),
          );
          rec.bashHost = h("div", { hidden: true });
          rec.detailEl = h(
            "div",
            { class: "detail" },
            h(
              "div",
              { class: "detail-actions" },
              copyButton(() => rec.item, { label: `${t("common.copy")} JSON`, copiedLabel: t("common.copied") }),
              rec.bashBtn,
            ),
            rec.bashHost,
            rec.preEl,
          );
          rec.li.append(rec.detailEl);
        }

        rec.bashBtn.hidden = !workId;
        rec.bashBtn.disabled = Boolean(workOut?.loading);

        if (workOut?.result) {
          rec.bashHost.hidden = false;
          if (!rec.bashPreEl) {
            rec.bashPreEl = h("pre", { class: "json", dataset: { scrollKey: `v5-bash-${key}` } });
            rec.bashHost.replaceChildren(
              h(
                "details",
                { class: "json-box", ...rememberDetails(openedWorkBash, key, true) },
                h("summary", {}, t("tools.bash")),
                rec.bashPreEl,
              ),
            );
          }
          if (rec.lastBashStamp !== workOut.stamp) {
            rec.lastBashStamp = workOut.stamp;
            const bashData = workOut.result.ok ? workOut.result.value : workOut.result;
            rec.lastBashText = setPreText(rec.bashPreEl, stringify(bashData), rec.lastBashText);
          }
        } else {
          rec.bashHost.hidden = true;
        }

        rec.lastPreText = setPreText(rec.preEl, stringify(item), rec.lastPreText);
      } else if (rec.detailEl) {
        rec.detailEl.remove();
        rec.detailEl = null;
        rec.preEl = null;
        rec.lastPreText = null;
        rec.bashBtn = null;
        rec.bashHost = null;
        rec.bashPreEl = null;
        rec.lastBashStamp = null;
        rec.lastBashText = null;
      }

      desiredLis.push(rec.li);
    }

    syncList(colListEl, desiredLis);

    for (const oldKey of colRows.keys()) {
      if (oldKey.startsWith(`${active.name}:`) && !seenKeys.has(oldKey)) {
        colRows.delete(oldKey);
      }
    }
  }

  // ── Live Diff 子页（按不可变 seq 键控，新帧插顶部，已展开帧完全不动）──

  function ensureDiffPane() {
    if (diffPaneEl) return diffPaneEl;
    diffStatusTag = h("span", { class: "tag ok" });
    diffCountText = h("span", { class: "muted" });
    diffPauseBtn = h("button", {
      type: "button",
      class: "small",
      onclick: () => {
        env.setV5DiffPaused(!env.v5DiffPaused());
        updateDynamic({ fromUser: true });
      },
    });
    diffClearBtn = h(
      "button",
      {
        type: "button",
        class: "small",
        onclick: () => {
          env.clearV5Diffs();
          if (frozen) frozenDiffs = [];
          diffRows.clear();
          updateDynamic({ fromUser: true });
        },
      },
      t("common.clear"),
    );
    diffEmptyEl = h("p", { class: "muted pad-empty", hidden: true }, t("v5.diff.empty"));
    diffListEl = h("ul", { class: "calls" });
    diffPaneEl = h(
      "div",
      { class: "tab-stack" },
      h("div", { class: "inline" }, diffStatusTag, diffCountText, diffPauseBtn, diffClearBtn),
      h("section", { class: "card flush" }, diffEmptyEl, diffListEl),
    );
    return diffPaneEl;
  }

  function updateDiffPane(log) {
    ensureDiffPane();
    const paused = env.v5DiffPaused();
    setClass(diffStatusTag, `tag ${paused ? "warn" : "ok"}`);
    setText(diffStatusTag, paused ? t("v5.diff.paused") : t("v5.diff.capturing"));
    setText(diffCountText, t("v5.diff.count", { n: num(log.length) }));
    setText(diffPauseBtn, paused ? t("common.resume") : t("common.pause"));
    diffClearBtn.disabled = log.length === 0;

    const q = search.trim().toLowerCase();
    const entries = [...log].reverse().filter((entry) => {
      if (!q) return true;
      return entry.changes.some(
        (c) => c.key.toLowerCase().includes(q) || (c.summary ?? "").toLowerCase().includes(q),
      );
    });

    const activeSeqs = new Set(log.map((e) => e.seq));
    for (const oldSeq of diffRows.keys()) {
      if (!activeSeqs.has(oldSeq)) diffRows.delete(oldSeq);
    }

    if (entries.length === 0) {
      diffEmptyEl.hidden = false;
      diffListEl.hidden = true;
      syncList(diffListEl, []);
      return;
    }

    diffEmptyEl.hidden = true;
    diffListEl.hidden = false;
    const desiredLis = [];

    for (const entry of entries) {
      let rec = diffRows.get(entry.seq);
      if (!rec) {
        const keys = entry.changes.map((c) => (c.kind === "collection" ? `col.${c.key}` : c.key)).join(", ");
        const preview = entry.changes.map((c) => `${c.key}: ${c.summary}`).join(" · ");
        const btn = h(
          "button",
          {
            type: "button",
            class: "row-grid v5-diff-row",
            onclick: () => {
              if (openedDiffs.has(entry.seq)) openedDiffs.delete(entry.seq);
              else openedDiffs.add(entry.seq);
              updateDynamic({ fromUser: true });
            },
          },
          h("span", { class: "muted num" }, `#${entry.seq}`),
          h("span", { class: `tag ${entry.initial ? "accent" : ""}`.trim() }, entry.initial ? t("v5.diff.snapshot") : `${entry.changes.length}Δ`),
          h("code", { class: "ellipsis" }, keys),
          h("span", { class: "muted ellipsis" }, preview),
          h("span", { class: "muted num" }, time(entry.atMs)),
        );
        const li = h("li", { class: "list-row" }, btn);
        rec = { li, detailEl: null };
        diffRows.set(entry.seq, rec);
      }

      const isOpen = openedDiffs.has(entry.seq);
      rec.li.classList.toggle("open", isOpen);

      if (isOpen && !rec.detailEl) {
        rec.detailEl = h(
          "div",
          { class: "detail" },
          entry.changes.map((c, ci) =>
            h(
              "div",
              { class: "v5-diff-item" },
              h(
                "div",
                { class: "inline" },
                h("span", { class: "tag" }, c.kind),
                h("code", {}, c.key),
                h("span", { class: "muted" }, c.summary),
              ),
              c.kind === "state"
                ? json({ before: c.before, after: c.after }, { scrollKey: `v5-diff-${entry.seq}-${ci}` })
                : c.kind === "collection"
                  ? json(
                      {
                        countBefore: c.countBefore,
                        countAfter: c.countAfter,
                        added: c.added,
                        updated: c.updated,
                        removed: c.removed,
                      },
                      { scrollKey: `v5-diff-${entry.seq}-${ci}` },
                    )
                  : json(c.after, { scrollKey: `v5-diff-${entry.seq}-${ci}` }),
            ),
          ),
        );
        rec.li.append(rec.detailEl);
      } else if (!isOpen && rec.detailEl) {
        rec.detailEl.remove();
        rec.detailEl = null;
      }

      desiredLis.push(rec.li);
    }

    syncList(diffListEl, desiredLis);
  }

  // ── Queries 子页（签名脏检查 + preserveScroll，避免无关流式刷新重置查询结果滚动条）──

  function ensureQueriesPane() {
    if (queriesPaneEl) return queriesPaneEl;
    queriesPaneEl = h("div", { class: "tab-stack" });
    return queriesPaneEl;
  }

  function updateQueriesPane() {
    ensureQueriesPane();
    const turnHeaders = env.rows().filter((r) => r.kind === "turnHeader");
    if (!selectedTurnRowId && turnHeaders.length > 0) {
      selectedTurnRowId = turnHeaders.at(-1).id;
    }
    const latestSnapshot = env.model()?.snapshots?.at(-1) ?? null;

    const querySig = JSON.stringify([
      env.canObserve(),
      selectedTurnRowId,
      turnHeaders.map((r) => r.id),
      latestSnapshot?.seq ?? -1,
      [...queryBusy].sort(),
      [...queryResults.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, v.at, v.ok]),
    ]);
    if (querySig === lastQuerySig) return;
    lastQuerySig = querySig;

    const queryCard = (id, title, subtitle, action, extraControl = null) => {
      const res = queryResults.get(id);
      const busy = queryBusy.has(id);
      return h(
        "section",
        { class: "card" },
        h(
          "div",
          { class: "card-head" },
          h("div", { class: "card-head-title" }, h("code", {}, title), h("span", { class: "muted" }, subtitle)),
          h(
            "div",
            { class: "inline" },
            extraControl,
            res?.ok
              ? copyButton(() => res.value, { label: t("common.copy"), copiedLabel: t("common.copied") })
              : null,
            h(
              "button",
              { type: "button", class: "small primary", disabled: busy, onclick: action },
              busy ? t("v5.query.loading") : t("v5.query.run"),
            ),
          ),
        ),
        res
          ? res.ok
            ? h("div", { class: "v5-query-res" }, h("p", { class: "hint" }, time(res.at)), json(res.value, { scrollKey: `v5-q-${id}` }))
            : h("p", { class: "error" }, `${res.code ?? ""} ${res.message}`)
          : null,
      );
    };

    const turnSelect =
      turnHeaders.length > 0
        ? select(
            turnHeaders
              .slice()
              .reverse()
              .map((row, idx) => [row.id, `Turn #${turnHeaders.length - idx} (${shortId(row.turnId || row.id)})`]),
            {
              value: selectedTurnRowId,
              onchange: (val) => {
                selectedTurnRowId = val;
                updateDynamic({ fromUser: true });
              },
            },
          )
        : h("span", { class: "hint" }, t("v5.query.noTurns"));

    const cards = [
      queryCard("session.plans", "session.plans", t("v5.query.plans"), () =>
        void runSettleQuery("session.plans", "session.plans", {}),
      ),
      queryCard(
        "session.fileChanges",
        "session.fileChanges",
        t("v5.query.fileChanges"),
        () => {
          if (!selectedTurnRowId) return;
          void runSettleQuery("session.fileChanges", "session.fileChanges", { rowId: selectedTurnRowId });
        },
        turnSelect,
      ),
      queryCard("session.subagents", "session.subagents", t("v5.query.subagents"), () =>
        void runSettleQuery("session.subagents", "session.subagents", { endedLimit: 100 }),
      ),
      env.canObserve()
        ? queryCard("session.usage", "session.usage", t("v5.query.usage"), () =>
            void runQuery("session.usage", () => env.request("totals")),
          )
        : null,
      latestSnapshot
        ? h(
            "section",
            { class: "card" },
            h(
              "div",
              { class: "card-head" },
              h("div", { class: "card-head-title" }, h("code", {}, "session.contextUsage"), h("span", { class: "muted" }, t("v5.query.contextUsage"))),
              copyButton(() => latestSnapshot.usage, { label: t("common.copy"), copiedLabel: t("common.copied") }),
            ),
            json(latestSnapshot.usage, {
              label: `Step #${latestSnapshot.seq + 1} · ${time(latestSnapshot.at)}`,
              open: false,
              scrollKey: "v5-q-contextUsage",
              detailsProps: rememberDetails(openedQueryDetails, "contextUsage", false),
            }),
          )
        : null,
    ].filter(Boolean);

    preserveScroll(queriesPaneEl, () => {
      queriesPaneEl.replaceChildren(...cards);
    });
  }

  function updateDynamic({ fromUser = false } = {}) {
    if (!rootEl) return;

    if (!env.canRead()) {
      subBar.hidden = true;
      searchWrap.hidden = true;
      freezeBtn.hidden = true;
      liveErrEl.hidden = true;
      missingCardEl.hidden = false;
      bodyEl.hidden = true;
      return;
    }

    if (frozen && !fromUser) {
      pendingTicks += 1;
      updateFreezeButton();
      return;
    }

    subBar.hidden = false;
    missingCardEl.hidden = true;
    bodyEl.hidden = false;
    updateFreezeButton();

    const live = frozen ? frozenLive : env.live();
    const diffs = frozen ? (frozenDiffs ?? []) : env.v5Diffs();
    const rawState = live?.state ?? {};
    const rawCols = live?.collections ?? {};
    const summary = summarizeV5State(rawState, rawCols);

    for (const id of SUBTABS) {
      const { btn, badge } = subButtons.get(id);
      btn.classList.toggle("on", subtab === id);
      const badgeText =
        id === "state"
          ? String(summary.stateKeys.length)
          : id === "diff" && diffs.length > 0
            ? String(diffs.length)
            : null;
      if (badgeText) {
        setText(badge, badgeText);
        badge.hidden = false;
      } else {
        badge.hidden = true;
      }
    }

    searchWrap.hidden = subtab === "queries";
    freezeBtn.hidden = subtab === "queries";

    const liveErr = env.liveError();
    liveErrEl.hidden = !liveErr;
    if (liveErr) setText(liveErrEl, t("live.failed", { code: liveErr }));

    let targetPane;
    if (subtab === "state") {
      updateStatePane(summary, rawState);
      targetPane = statePaneEl;
    } else if (subtab === "collections") {
      updateCollectionsPane(summary);
      targetPane = colPaneEl;
    } else if (subtab === "diff") {
      updateDiffPane(diffs);
      targetPane = diffPaneEl;
    } else {
      updateQueriesPane();
      targetPane = queriesPaneEl;
    }

    if (mountedPaneName !== subtab) {
      mountedPaneName = subtab;
      bodyEl.replaceChildren(targetPane);
    }
  }

  return {
    render() {
      const el = ensureShell();
      updateDynamic({ fromUser: true });
      return el;
    },
    update() {
      if (rootEl) updateDynamic({ fromUser: false });
    },
  };
}
