// 极小的 DOM 工具：h() 建元素，json() 画一段可折叠的 JSON。没有框架。
const PRE_MAX = 60_000;

/** h("div", { class: "x", onclick }, "文字", child) */
export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith("on") && typeof value === "function") {
      element.addEventListener(name.slice(2), value);
    } else if (name === "class") {
      element.className = value;
    } else if (name === "dataset") {
      Object.assign(element.dataset, value);
    } else if (name === "value") {
      element.value = value;
    } else if (name === "checked") {
      element.checked = Boolean(value);
    } else {
      element.setAttribute(name, value === true ? "" : String(value));
    }
  }
  append(element, children);
  return element;
}

function append(element, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    element.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function replace(element, ...children) {
  const nodes = [];
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    nodes.push(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  element.replaceChildren(...nodes);
  return element;
}

let scrollRestoreDepth = 0;

/** 当前是否正处于程序恢复滚动位置期间，用于避免把恢复动作误判为用户手动滚动 */
export function isRestoringScroll() {
  return scrollRestoreDepth > 0;
}

/**
 * 在 DOM 重绘前后保存并同步恢复容器内带 data-scroll-key 的可滚动元素（如 <pre class="json">、.table-wrap）
 * 以及外层窗口的滚动位置，避免实时流式刷新把滚动条重置回顶部。
 */
export function preserveScroll(container, fn, { keepWindow = true } = {}) {
  const win = typeof window !== "undefined" ? window : null;
  const winX = keepWindow && win ? win.scrollX : 0;
  const winY = keepWindow && win ? win.scrollY : 0;
  const containerTop = container ? container.scrollTop : 0;
  const containerLeft = container ? container.scrollLeft : 0;
  const saved = new Map();
  if (container?.querySelectorAll) {
    for (const el of container.querySelectorAll("[data-scroll-key]")) {
      const key = el.dataset.scrollKey;
      if (key && (el.scrollTop > 0 || el.scrollLeft > 0)) {
        saved.set(key, { top: el.scrollTop, left: el.scrollLeft });
      }
    }
  }

  const result = fn();

  scrollRestoreDepth += 1;
  try {
    if (saved.size > 0 && container?.querySelectorAll) {
      for (const el of container.querySelectorAll("[data-scroll-key]")) {
        const pos = saved.get(el.dataset.scrollKey);
        if (!pos) continue;
        if (pos.top > 0) el.scrollTop = pos.top;
        if (pos.left > 0) el.scrollLeft = pos.left;
      }
    }
    if (container) {
      if (containerTop > 0 && container.scrollTop !== containerTop) container.scrollTop = containerTop;
      if (containerLeft > 0 && container.scrollLeft !== containerLeft) container.scrollLeft = containerLeft;
    }
    if (keepWindow && win && (winX > 0 || winY > 0) && (win.scrollX !== winX || win.scrollY !== winY)) {
      win.scrollTo(winX, winY);
    }
  } finally {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        scrollRestoreDepth = Math.max(0, scrollRestoreDepth - 1);
      });
    } else {
      scrollRestoreDepth = Math.max(0, scrollRestoreDepth - 1);
    }
  }
  return result;
}

/** <details> 的展开状态留在标签闭包里：重画时照它设，人点开或收起时记下 */
export function rememberDetails(set, id, defaultOpen = false) {
  return {
    open: set.has(id) || (defaultOpen && !set.has(`-${id}`)),
    ontoggle: (event) => {
      if (event.target.open) {
        set.add(id);
        set.delete(`-${id}`);
      } else {
        set.delete(id);
        set.add(`-${id}`);
      }
    },
  };
}

export function stringify(value) {
  if (value === undefined) return "undefined";
  try {
    const text = JSON.stringify(value, null, 2);
    return text.length > PRE_MAX ? `${text.slice(0, PRE_MAX)}\n…` : text;
  } catch {
    return String(value);
  }
}

/** 一段 JSON；open 为假时折起来，摘要是 label */
export function json(value, { label = null, open = true, scrollKey = null, detailsProps = null } = {}) {
  const pre = h("pre", { class: "json", dataset: scrollKey ? { scrollKey } : undefined }, stringify(value));
  if (label === null) return pre;
  return h("details", { class: "json-box", open, ...(detailsProps ?? {}) }, h("summary", {}, label), pre);
}

export function time(ms) {
  if (!ms) return "—";
  return new Date(ms).toLocaleTimeString(undefined, { hour12: false });
}


/** 一个下拉框：options 是 [value, label] */
export function select(options, { value = "", onchange, id } = {}) {
  return h(
    "select",
    { id, onchange: (event) => onchange?.(event.target.value) },
    options.map(([optionValue, label]) =>
      h("option", { value: optionValue, selected: optionValue === value }, label),
    ),
  );
}


export function shortId(id) {
  return typeof id === "string" && id.length > 18 ? `${id.slice(0, 18)}…` : String(id ?? "—");
}

const integer = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

export function num(value) {
  return typeof value === "number" && Number.isFinite(value) ? integer.format(value) : "—";
}

export function pct(ratio) {
  return typeof ratio === "number" && Number.isFinite(ratio) ? `${Math.round(ratio * 100)}%` : "—";
}

/** 毫秒 → 「840 ms」「3.2 s」「2 m 05 s」 */
export function ms(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "—";
  if (value < 1000) return `${Math.round(value)} ms`;
  if (value < 60_000) return `${(value / 1000).toFixed(1)} s`;
  const minutes = Math.floor(value / 60_000);
  return `${minutes} m ${String(Math.round((value % 60_000) / 1000)).padStart(2, "0")} s`;
}

/** 统一 KPI 指标条：items 是 [{ label, value, sub?, tone?, progress? }] */
export function kpiStrip(items) {
  return h(
    "div",
    { class: "kpi-strip" },
    items.map((item) =>
      h(
        "div",
        { class: `kpi-card${item.tone ? ` tone-${item.tone}` : ""}` },
        h("span", { class: "kpi-label" }, item.label),
        h("strong", { class: "kpi-value" }, item.value),
        item.sub ? h("span", { class: "kpi-sub" }, item.sub) : null,
        typeof item.progress === "number" && Number.isFinite(item.progress)
          ? h(
              "span",
              { class: "kpi-bar" },
              h("span", {
                class: `kpi-bar-fill${item.tone ? ` tone-${item.tone}` : ""}`,
                style: `width:${Math.max(0, Math.min(100, item.progress * 100)).toFixed(1)}%`,
              }),
            )
          : null,
      ),
    ),
  );
}

/** 一组紧凑「名字：值」：每项独立占格，窄屏下不再产生失衡空白 */
export function grid(pairs) {
  return h(
    "div",
    { class: "kv-grid" },
    pairs.map(([name, value]) =>
      h("div", { class: "kv-item" }, h("span", { class: "kv-key" }, name), h("span", { class: "kv-val" }, value)),
    ),
  );
}

/** 复制到剪贴板的小按钮（零依赖，带临时「已复制」状态反馈） */
export function copyButton(getText, { label, copiedLabel, className = "small ghost-btn" } = {}) {
  const button = h("button", { type: "button", class: className }, label);
  let timer = 0;
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    const raw = typeof getText === "function" ? getText() : getText;
    const text = typeof raw === "string" ? raw : stringify(raw);
    const done = () => {
      clearTimeout(timer);
      button.textContent = copiedLabel ?? label;
      button.classList.add("copied");
      timer = setTimeout(() => {
        button.textContent = label;
        button.classList.remove("copied");
      }, 1400);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(done, () => undefined);
    } else {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.append(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
        done();
      } catch {
        // 剪贴板不可用时静默忽略
      }
    }
  });
  return button;
}

/** 一张表：columns 是 [标题, 取值函数, 是否数字列]；onRow 给每一行加点击 */
export function table(columns, rows, { onRow, rowClass, scrollKey = null } = {}) {
  return h(
    "div",
    { class: "table-wrap", dataset: scrollKey ? { scrollKey } : undefined },
    h(
      "table",
      {},
      h("thead", {}, h("tr", {}, columns.map(([title, , numeric]) => h("th", { class: numeric ? "num" : "" }, title)))),
      h(
        "tbody",
        {},
        rows.map((row) =>
          h(
            "tr",
            { class: [onRow ? "clickable" : "", rowClass?.(row) ?? ""].join(" ").trim(), onclick: onRow ? () => onRow(row) : undefined },
            columns.map(([, value, numeric]) => h("td", { class: numeric ? "num" : "" }, value(row))),
          ),
        ),
      ),
    ),
  );
}
