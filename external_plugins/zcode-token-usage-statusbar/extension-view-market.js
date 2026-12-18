<!--
  扩展视图页面（市场行情中心 · V4 原生金融工作区）。宿主按纯文本读取本文件作为沙箱页面内容（view entry）。
  文件放在插件顶层、用 .js 后缀，是因为在野旧版解包器只放行顶层 .py/.cjs/.js 与
  hooks/*.py、commands/*.md、skills/…，新建子目录或 .html 会让旧版用户无法自动更新。
  本文件不是 JavaScript：不要对它做语法检查，也不要当作脚本加载。

  V4 契约：specs/market-v4-bridge-contract.md（唯一接口依据）。数据一律来自挂载的
  market_snapshot / market_action；页面不内置任何行情数据（零 mock），空态/错误态/降级态如实呈现。
  与 V3 的差异：五一级页（市场/自选/日历/资讯/预警）+ 次级（设置/诊断）；请求按
  queryKey+seq+configRevision+generation 归约（R05）；内存 LRU ≤128KB、禁止 storage 持久化（R04）；
  行按 instrumentId 复用节点（keyed patch，R10）；可见性自判并上报 view.visibility（契约 §6）。
  动态数据一律 createElement/createElementNS + textContent，不用 innerHTML（快讯/日历是不可信文本）；
  图标用 createElementNS 建 SVG；画布取色走 getComputedStyle 读语义变量（UI 棘轮零新增指纹）。
-->
<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Market</title>
  <style>
    /* ===== 语义层（唯一取色口径，契约 §9）：颜色字面量只出现在 var() 回退位，回退值＝S1 实采宿主值。
       字号只引用 --ui-font-size；字族以 var(--font-sans/--font-mono) 开头；z-index 全部 <1000。 ===== */
    :root {
      color-scheme: light dark;
      --mkt-bg: var(--color-background-primary, #f8f8f8);
      --mkt-panel: var(--color-card, #ffffff);
      --mkt-hover: var(--color-background-ghost, #0d0d0d0d);
      --mkt-selected: var(--color-selected, #f0f0f0);
      --mkt-fg: var(--color-text-primary, #171717);
      --mkt-muted: var(--color-text-secondary, #171717b3);
      --mkt-border: var(--color-border-primary, #0d0d0d1a);
      --mkt-accent: var(--color-background-inverse, #000000);
      --mkt-on-accent: var(--color-text-inverse, #ffffff);
      --mkt-warn: var(--color-text-warning, #e07b00);
      --mkt-blue: var(--color-usage-chart-1, #0b7fff);
      --mkt-rise: var(--color-market-rise, #c74f52);
      --mkt-fall: var(--color-market-fall, #178463);
      --mkt-gold: var(--color-market-gold, #b18b38);
      --mkt-grid: var(--color-market-grid, #0d0d0d14);
      --mkt-heat-up: var(--color-market-heat-up, #c06066);
      --mkt-heat-down: var(--color-market-heat-down, #46856a);
      --mkt-scrim: var(--color-market-scrim, #0007);
      --mkt-shadow: var(--color-market-shadow, #0003);
      --mkt-radius: 7px;
    }
    html[data-theme="dark"] {
      --mkt-bg: var(--color-background-primary, #161616);
      --mkt-panel: var(--color-card, #2b2b2b);
      --mkt-hover: var(--color-background-ghost, #ffffff0d);
      --mkt-selected: var(--color-selected, #ffffff1a);
      --mkt-fg: var(--color-text-primary, #f5f5f5);
      --mkt-muted: var(--color-text-secondary, #d4d4d499);
      --mkt-border: var(--color-border-primary, #ffffff1a);
      --mkt-accent: var(--color-background-inverse, #ffffff);
      --mkt-on-accent: var(--color-text-inverse, #000000);
      --mkt-warn: var(--color-text-warning, #ff8a30);
      --mkt-blue: var(--color-usage-chart-1, #4099ff);
      --mkt-rise: var(--color-market-rise, #e67c7e);
      --mkt-fall: var(--color-market-fall, #64bc99);
      --mkt-gold: var(--color-market-gold, #c7a25f);
      --mkt-grid: var(--color-market-grid, #ffffff14);
      --mkt-heat-up: var(--color-market-heat-up, #9e474d);
      --mkt-heat-down: var(--color-market-heat-down, #397761);
    }
    /* 涨跌色只交换 rise/fall（cn 红涨绿跌 / intl 绿涨红跌）；warn/blue 等健康色永不交换。 */
    html[data-colormode="intl"] {
      --mkt-rise: var(--color-market-fall, #64bc99);
      --mkt-fall: var(--color-market-rise, #e67c7e);
    }
    /* 浅色主题的 intl 覆盖（每日巡检 2026-12-17 WDA-302）：上一块的回退是深色盘的字面量；宿主不提供
       --color-market-rise/fall 时，浅色页切到国际配色会把深色粉彩画到浅色底上（2.15:1 / 2.62:1）。
       特异度 (0,2,1) 高于上一块与 :root：浅色取回浅色盘的一对（绿涨 #178463 / 红跌 #c74f52）。 */
    html[data-theme="light"][data-colormode="intl"] {
      --mkt-rise: var(--color-market-fall, #178463);
      --mkt-fall: var(--color-market-rise, #c74f52);
    }
    /* 中性色（LF-103）：涨跌不着色——rise/fall 落到前景，涨跌只靠 +/- 符号与文字状态区分；
       热力图换中性梯度（heat-up/down 同落弱化前景，深浅仍由 .t1/.t2 透明度分档，不再分方向）。
       data-colormode 只是属性切换，语义变量原位换值：主题即时生效、无重排闪白。 */
    html[data-colormode="neutral"] {
      --mkt-rise: var(--mkt-fg, #f5f5f5);
      --mkt-fall: var(--mkt-fg, #f5f5f5);
      --mkt-heat-up: var(--mkt-muted, #d4d4d499);
      --mkt-heat-down: var(--mkt-muted, #d4d4d499);
    }
    * { box-sizing: border-box; }
    html, body { height: 100%; }
    body {
      margin: 0; background: var(--mkt-bg); color: var(--mkt-fg); overflow: hidden;
      font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
      font-size: var(--ui-font-size, 14px); line-height: 1.45;
      display: flex; flex-direction: column;
    }
    button, input, select { font-family: inherit; font-size: inherit; color: inherit; }
    button {
      border: 0; background: transparent; cursor: pointer; border-radius: var(--mkt-radius);
      padding: 5px 9px; white-space: nowrap;
    }
    button:hover { background: var(--mkt-hover); }
    button.sel, button[aria-pressed="true"] { background: var(--mkt-selected); }
    button.nav-active { font-weight: 600; }
    button:disabled { opacity: 0.42; cursor: not-allowed; }
    button:focus-visible, input:focus-visible, select:focus-visible, [tabindex]:focus-visible {
      outline: 2px solid var(--mkt-blue); outline-offset: 2px;
    }
    input, select {
      min-width: 0; border: 1px solid var(--mkt-border); background: var(--mkt-bg);
      border-radius: var(--mkt-radius); padding: 6px 9px;
    }
    select { max-width: 100%; }
    .icon {
      display: inline-flex; width: 28px; height: 28px; padding: 5px;
      align-items: center; justify-content: center; flex-shrink: 0;
    }
    .icon svg { width: 16px; height: 16px; flex-shrink: 0; }
    .muted { color: var(--mkt-muted); }
    .small { font-size: calc(var(--ui-font-size) - 2px); }
    .tiny { font-size: calc(var(--ui-font-size) - 3px); }
    .num { font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }
    .mono { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); }
    .up { color: var(--mkt-rise); }
    .down { color: var(--mkt-fall); }
    .warn { color: var(--mkt-warn); }
    .flex { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .grow { flex: 1 1 auto; min-width: 0; }
    .right { text-align: right; }
    .wrap { flex-wrap: wrap; }
    .ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* ===== 头部 / 导航 / 状态条 / 横幅（几何照冻结目标 HTML） ===== */
    .head {
      min-height: 48px; display: flex; align-items: center; gap: 7px;
      padding: 8px 14px; border-bottom: 1px solid var(--mkt-border); flex-shrink: 0;
    }
    .brand { font-weight: 650; letter-spacing: -0.025em; white-space: nowrap; }
    .brand-mark { width: 18px; height: 18px; display: inline-flex; align-items: center; justify-content: center; }
    .brand-mark svg { width: 18px; height: 18px; }
    .toolbar { display: flex; gap: 4px; align-items: center; }
    .nav {
      display: flex; align-items: center; padding: 0 12px; gap: 18px;
      border-bottom: 1px solid var(--mkt-border); overflow-x: auto; scrollbar-width: none; flex-shrink: 0;
    }
    .nav button { position: relative; padding: 10px 3px 11px; border-radius: 0; color: var(--mkt-muted); font-weight: 600; }
    .nav button.nav-active { color: var(--mkt-fg); }
    .nav button.nav-active::after {
      content: ""; position: absolute; bottom: 0; height: 2px; left: 0; right: 0; background: var(--mkt-accent);
    }
    .statusbar {
      padding: 8px 14px; display: flex; gap: 12px; align-items: center; border-bottom: 1px solid var(--mkt-border);
      flex-wrap: wrap; font-size: calc(var(--ui-font-size) - 2px); color: var(--mkt-muted); flex-shrink: 0;
    }
    .dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: var(--mkt-fall); margin-right: 5px; }
    .dot.off { background: var(--mkt-warn); }
    .breadth { display: flex; width: 76px; height: 4px; border-radius: 3px; overflow: hidden; flex-shrink: 0; }
    .breadth span { display: block; height: 100%; }
    .banner {
      padding: 8px 14px; border-bottom: 1px solid var(--mkt-border);
      color: var(--mkt-warn); font-size: calc(var(--ui-font-size) - 2px); flex-shrink: 0;
    }
    /* ===== 工作区三栏（布局按视图内容宽度：ResizeObserver 写 data-layout，不用窗口媒体查询） ===== */
    .shell { display: grid; grid-template-columns: minmax(290px, 34%) minmax(0, 1fr); flex: 1 1 auto; min-height: 0; }
    html[data-layout="wide"] .shell { grid-template-columns: 350px minmax(0, 1fr) 276px; }
    html[data-layout="wide"] .right-rail { display: block; }
    html[data-layout="narrow"] .shell { display: block; overflow-y: auto; }
    html[data-layout="narrow"] .list-pane { border-right: 0; }
    html[data-layout="narrow"] .shell .detail { display: none; }
    html[data-layout="narrow"] .shell.show-detail .detail { display: block; }
    html[data-layout="narrow"] .shell.show-detail .list-pane { display: none; }
    html[data-layout="narrow"] .shell.show-detail { overflow-y: hidden; }
    html[data-layout="narrow"] .shell.show-detail .detail { overflow-y: auto; }
    html[data-layout="narrow"] .back { display: inline-flex; }
    .list-pane { border-right: 1px solid var(--mkt-border); min-width: 0; overflow-y: auto; min-height: 0; }
    .pane-head { padding: 12px 14px 8px; display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
    .pane-head .curve-row { flex: 0 0 100%; }
    .pane-title { font-weight: 600; }
    /* 计数与图标按钮成组靠右：装不下时整组换到标题下面一行，右缘仍贴齐，不会有谁落单 */
    .pane-tools { margin-left: auto; display: flex; align-items: center; gap: 7px; }
    .chips { display: flex; gap: 4px; padding: 0 12px 9px; overflow-x: auto; scrollbar-width: none; }
    .chips button { font-size: calc(var(--ui-font-size) - 2px); color: var(--mkt-muted); padding: 4px 9px; }
    .chips button.sel { color: var(--mkt-fg); }
    .table-head, .asset-row {
      display: grid; grid-template-columns: minmax(0, 1fr) 65px minmax(74px, auto);
      gap: 9px; align-items: center; padding: 0 14px;
    }
    /* 列头：缺省 30px 高（设计基线），内容更高时随内容长（宿主字号放大、列头折成两行时不能压到第一行资产上）。
       样式块里不要写 // 行注释：浏览器不当它是注释，会把它连同下一条声明一起当坏声明丢掉 */
    .table-head { min-height: 30px;
      border-top: 1px solid var(--mkt-border); border-bottom: 1px solid var(--mkt-border);
      color: var(--mkt-muted); font-size: calc(var(--ui-font-size) - 3px);
    }
    .asset-row {
      width: 100%; text-align: left; padding-top: 5px; padding-bottom: 5px; min-height: 43px;
      border-bottom: 1px solid var(--mkt-border); border-radius: 0; position: relative;
    }
    .asset-row.selected { background: var(--mkt-selected); }
    .asset-row.selected::before {
      content: ""; position: absolute; width: 2px; height: 100%; background: var(--mkt-accent); left: 0; top: 0;
    }
    .asset-name { font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .symbol { font-size: calc(var(--ui-font-size) - 3px); color: var(--mkt-muted); }
    .spark { width: 100%; height: 22px; display: block; }
    .asset-row .quote { font-weight: 550; white-space: nowrap; }
    .asset-row .move { font-size: calc(var(--ui-font-size) - 2px); }
    .row-manage { display: inline-flex; gap: 2px; }
    .row-manage button { padding: 2px 5px; font-size: calc(var(--ui-font-size) - 3px); }
    .pane-head .manage-row { flex: 0 0 100%; }
    .manage-row .row-manage { display: flex; flex-wrap: wrap; }
    .footer-note { padding: 10px 14px; color: var(--mkt-muted); font-size: calc(var(--ui-font-size) - 3px); }
    /* ===== 详情区 ===== */
    .detail { padding: 15px 20px; min-width: 0; overflow-y: auto; min-height: 0; }
    html[data-layout="wide"] .detail { padding: 18px 24px; }
    .back { display: none; }
    .asset-title { font-size: calc(var(--ui-font-size) + 3px); font-weight: 650; }
    .price { font-size: calc(var(--ui-font-size) + 18px); font-weight: 650; line-height: 1.15; letter-spacing: -0.04em; margin: 11px 0 3px; }
    .quote-info {
      display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin: 15px 0;
      padding: 12px 0; border-top: 1px solid var(--mkt-border); border-bottom: 1px solid var(--mkt-border);
    }
    .quote-info strong { font-weight: 550; display: block; margin-top: 3px; }
    .chart-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; margin: 8px 0; }
    .chart-toolbar button { font-size: calc(var(--ui-font-size) - 2px); padding: 4px 9px; }
    .chartbox { position: relative; min-width: 0; }
    .chart { width: 100%; height: clamp(225px, 34vh, 380px); display: block; touch-action: none; }
    .chart-legend { display: flex; gap: 13px; color: var(--mkt-muted); font-size: calc(var(--ui-font-size) - 2px); flex-wrap: wrap; }
    .mkt-xhair { position: absolute; top: 0; bottom: 22px; width: 1px; background: var(--mkt-border); display: none; pointer-events: none; }
    .mkt-xlabel {
      position: absolute; top: 2px; padding: 1px 6px; border-radius: 5px; background: var(--mkt-panel);
      border: 1px solid var(--mkt-border); font-size: calc(var(--ui-font-size) - 3px); display: none;
      pointer-events: none; white-space: nowrap; font-variant-numeric: tabular-nums;
    }
    .subnav { display: flex; gap: 16px; border-bottom: 1px solid var(--mkt-border); margin-top: 12px; overflow-x: auto; scrollbar-width: none; }
    .subnav button { color: var(--mkt-muted); padding: 8px 0; border-radius: 0; font-weight: 600; }
    .subnav button.sub-active { color: var(--mkt-fg); border-bottom: 2px solid var(--mkt-accent); }
    .fact-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; padding: 12px 0; }
    .fact-grid strong { display: block; font-weight: 550; margin-top: 3px; }
    .src-line { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
    /* ===== 右栏「市场脉搏」（仅 wide 布局显示） ===== */
    .right-rail { display: none; padding: 14px 16px; border-left: 1px solid var(--mkt-border); min-width: 0; overflow-y: auto; min-height: 0; }
    .section-title { font-weight: 600; margin: 5px 0 10px; }
    .rail-item { padding: 11px 0; border-bottom: 1px solid var(--mkt-border); }
    .rail-item b { display: block; font-weight: 550; margin: 4px 0; }
    .rail-number { font-size: calc(var(--ui-font-size) + 8px); font-weight: 600; margin: 8px 0; }
    /* ===== 次级页（设置/诊断/日历/资讯/预警：单栏 .page） ===== */
    .page { max-width: 1120px; margin: 0 auto; padding: 15px 20px 24px; width: 100%; overflow-y: auto; }
    .page h2 { font-size: calc(var(--ui-font-size) + 6px); font-weight: 650; margin: 0 0 15px; }
    .page h3 { font-size: var(--ui-font-size); font-weight: 600; margin: 15px 0 8px; }
    .form-row {
      display: flex; align-items: center; gap: 12px; min-height: 48px;
      border-bottom: 1px solid var(--mkt-border); padding: 9px 0; flex-wrap: wrap;
    }
    .form-row .grow { min-width: 130px; }
    .cred-hint { flex-basis: 100%; color: var(--mkt-warn); }
    .primary { background: var(--mkt-accent); color: var(--mkt-on-accent); font-weight: 600; }
    .primary:hover { opacity: 0.88; background: var(--mkt-accent); }
    .outline { border: 1px solid var(--mkt-border); }
    .switch { width: 32px; height: 18px; border-radius: 12px; background: var(--mkt-border); padding: 2px; display: inline-flex; align-items: center; flex-shrink: 0; }
    .switch::before { content: ""; height: 14px; width: 14px; background: var(--mkt-muted); border-radius: 50%; }
    .switch.on { background: var(--mkt-accent); justify-content: flex-end; }
    .switch.on::before { background: var(--mkt-on-accent); }
    .badge {
      display: inline-block; font-size: calc(var(--ui-font-size) - 3px); padding: 2px 6px;
      background: var(--mkt-hover); border-radius: 4px; white-space: nowrap;
    }
    .badge-ok { color: var(--mkt-fall); }
    .badge-err { color: var(--mkt-warn); }
    .empty { padding: 28px 14px; text-align: center; color: var(--mkt-muted); }
    /* ===== 第二批：日历 / 资讯 / 预警 / 曲线 / 副图 / 拖拽（几何照冻结目标 HTML） ===== */
    .week { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 6px; margin: 12px 0 4px; }
    .week button {
      display: flex; flex-direction: column; align-items: center; gap: 3px; padding: 8px 4px;
      border: 1px solid transparent; border-radius: var(--mkt-radius);
    }
    .week button.sel { border-color: var(--mkt-border); background: var(--mkt-hover); }
    .cal-top { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 10px 0; border-bottom: 1px solid var(--mkt-border); }
    /* 日历按本地日期分组（组头：今天／明天专门标注＋当日条数）、今日／明日快捷档；资讯行上的重要性星级 */
    .cal-presets { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 8px 0 0; }
    .cal-day-head {
      display: flex; align-items: baseline; gap: 8px; margin: 14px 0 2px; padding-bottom: 5px;
      border-bottom: 1px solid var(--mkt-border);
    }
    .cal-day-head b { font-size: var(--ui-font-size); font-weight: 600; }
    .week button.today { border-color: var(--mkt-border); }
    .news-imp { flex-shrink: 0; letter-spacing: 1px; }
    .topline { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .event {
      display: grid; grid-template-columns: 55px minmax(0, 1fr) minmax(190px, 36%) 32px;
      align-items: center; gap: 12px; padding: 15px 0; border-bottom: 1px solid var(--mkt-border);
    }
    .event-data { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
    .news-item { padding: 13px 0; border-bottom: 1px solid var(--mkt-border); display: flex; align-items: flex-start; gap: 10px; }
    .news-item h3 { margin: 4px 0; font-weight: 550; font-size: var(--ui-font-size); }
    .news-item p { margin: 6px 0; color: var(--mkt-muted); }
    .timeline { width: 7px; height: 7px; margin-top: 7px; background: var(--mkt-muted); border-radius: 50%; flex-shrink: 0; }
    .timeline.new { background: var(--mkt-warn); }
    .chart-sub { width: 100%; height: 110px; display: block; margin-top: 6px; }
    .sub-legend {
      display: flex; gap: 13px; color: var(--mkt-muted); font-size: calc(var(--ui-font-size) - 2px);
      flex-wrap: wrap; margin-top: 8px; align-items: center;
    }
    .asset-row[draggable="true"] { cursor: grab; }
    .drop-mark { box-shadow: inset 0 2px 0 var(--mkt-blue); }
    .heat.t1 { opacity: 0.62; }
    .heat.t2 { opacity: 0.82; }
    .heat.neutral { color: var(--mkt-fg); background: var(--mkt-hover); }
    .legend-swatch { display: inline-block; width: 14px; height: 3px; border-radius: 2px; vertical-align: middle; margin-right: 5px; }
    .curve-points { width: 100%; border-collapse: collapse; }
    .curve-points th, .curve-points td { text-align: right; padding: 4px 8px; border-bottom: 1px solid var(--mkt-border); font-weight: 500; }
    .curve-points th:first-child, .curve-points td:first-child { text-align: left; }
    /* A6b-R3-P2-1：数据中心宽表（龙虎榜 16 列）在容器内横向滚动——列不被挤压成一字一行，
     * 右端列可达；小表仍占满容器宽。 */
    [data-dc-table] { overflow-x: auto; }
    [data-dc-table] .curve-points { width: max-content; min-width: 100%; }
    html[data-layout="narrow"] .heatmap { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    html[data-layout="narrow"] .event { grid-template-columns: 44px minmax(0, 1fr) 28px; }
    html[data-layout="narrow"] .event-data { grid-column: 2; grid-row: 2; }
    html[data-layout="narrow"] .event .event-bell { grid-column: 3; grid-row: 1; }
    html[data-layout="narrow"] .quote-info, html[data-layout="narrow"] .fact-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    html[data-layout="narrow"] .chart { height: 250px; }
    /* ===== 热力图 ===== */
    .heatmap { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 3px; padding: 12px; }
    .heat {
      display: flex; flex-direction: column; justify-content: center; align-items: center; min-height: 75px;
      white-space: normal; overflow-wrap: anywhere; border-radius: 3px; color: var(--mkt-on-accent);
    }
    .heat.up { background: var(--mkt-heat-up); }
    .heat.down { background: var(--mkt-heat-down); }
    .heat:hover { filter: brightness(1.15); }
    /* ===== 弹层 / 菜单 / toast ===== */
    .modal {
      position: fixed; left: 0; right: 0; top: 0; bottom: 0; background: var(--mkt-scrim);
      display: flex; align-items: flex-start; justify-content: center; padding: 64px 12px 12px; z-index: 10;
    }
    .dialog {
      background: var(--mkt-panel); width: min(480px, 100%); border: 1px solid var(--mkt-border);
      border-radius: 10px; box-shadow: 0 14px 40px var(--mkt-shadow); padding: 14px;
      max-height: calc(100vh - 76px); overflow: auto;
    }
    .dialog h2 { font-size: calc(var(--ui-font-size) + 3px); margin: 0; }
    .dialog .results { max-height: 360px; overflow: auto; }
    .dialog textarea { width: 100%; min-height: 120px; }
    .menu {
      position: fixed; z-index: 12; padding: 5px; background: var(--mkt-panel);
      border: 1px solid var(--mkt-border); border-radius: 8px; box-shadow: 0 10px 30px var(--mkt-shadow); min-width: 150px;
    }
    .menu button { display: block; width: 100%; text-align: left; }
    .toast {
      position: fixed; bottom: 16px; right: 16px; background: var(--mkt-panel); border: 1px solid var(--mkt-border);
      padding: 9px 12px; border-radius: 7px; z-index: 20; max-width: calc(100vw - 32px);
    }
    .hidden { display: none !important; }
    /* 只给读屏的原因说明（禁用控件的 aria-describedby 锚点） */
    .sr-only {
      position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden;
      clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
    }
    /* ===== 窄栏几何（冻结目标：<380 的列宽与字号档） ===== */
    .table-head.pad-narrow, .asset-row.pad-narrow {
      grid-template-columns: minmax(0, 1fr) 44px minmax(72px, auto); gap: 5px; padding-left: 10px; padding-right: 10px;
    }
    .pane-head.pad-narrow { padding-left: 10px; padding-right: 10px; }
    .statusbar.pad-narrow { padding-left: 10px; padding-right: 10px; gap: 8px; }
    .breadth.breadth-narrow { width: 45px; }
    @media (prefers-reduced-motion: reduce) {
      * { transition: none !important; animation: none !important; }
    }
  </style>
</head>
<body>
  <header class="head" id="mktHead">
    <span class="brand-mark" id="mktBrand" aria-hidden="true"></span>
    <span class="brand" id="mktTitle">市场行情</span>
    <div class="grow"></div>
    <div class="toolbar" id="mktToolbar"></div>
  </header>
  <nav class="nav" id="mktNav" aria-label="主导航"></nav>
  <div id="mktStatus"></div>
  <div id="mktBanner"></div>
  <main id="mktContent" class="grow" style="display:flex;flex-direction:column;min-height:0"></main>
  <div id="mktOverlay"></div>
  <div id="mktToast" role="status" class="toast hidden"></div>
  <div id="mktNotes" class="sr-only" aria-live="off"></div>

  <script>
    (function () {
      "use strict";
      var STATE_URI = "ui://market/state";
      var RENEW_MS = 30 * 1000;          // 可见性续报周期（契约 §6）
      var MERGE_MS = 1000;               // onResourceUpdated 合并重拉节流
      var CACHE_MAX_BYTES = 128 * 1024;  // 视图内存 LRU 上限（契约 §7.2，R04）
      var SPARK_MAX = 16;                // 迷你趋势单批上限（契约 §3.4）
      var VIS_ROWS_MAX = 64;             // view.visibility rows 上限（契约 §4）
      var DAY_MS = 24 * 3600 * 1000;     // 日历窗口换算（契约 §1：跨度 ≤62 天）
      var CAL_PULL_MS = 30 * 60 * 1000;  // 临近事件（≤30 分钟）提前重拉阈值（R11）
      var NEWS_IMPORTANT_MIN = 3;       // 资讯「重要」页签的门槛：源给的评级 ≥ 3 星（源没评级的不进，不猜）
      var PROBE_COOLDOWN_MS = 60 * 1000; // 诊断探测用户显式冷却（契约 §4 probe）
      // 乱序防线（契约 §7.1：同 key 只接受更大的 seq）的记录表条数上限。查询键带入参（搜索词、续页游标、指标与对比…），长会话里只增不减；
      // 超限后淘汰最久没用的查询——只影响早就不再使用的查询的乱序防线，在途请求的键都是最近用过的。
      var APPLIED_MAX = 256;

      /* ---------- 小工具 ---------- */
      function $(id) { return document.getElementById(id); }
      function el(tag, cls, text) {
        var e = document.createElement(tag);
        if (cls) e.className = cls;
        if (text !== undefined && text !== null) e.textContent = String(text);
        return e;
      }
      var SVG_NS = "http://www.w3.org/2000/svg";
      // 图标只用注册的 path 片段（createElementNS 建 SVG 元素，不写内联标签，UI 棘轮）
      var ICON_PATHS = {
        search: ["M16.2 16.2 20 20", "M13.5 8a5.5 5.5 0 1 1-7.8 7.8A5.5 5.5 0 0 1 13.5 8"],
        locate: ["M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0", "M12 3v3", "M12 18v3", "M3 12h3", "M18 12h3"],
        refresh: ["M20 11a8 8 0 1 0-2 6", "M20 4v7h-7"],
        theme: ["M12 3a9 9 0 1 0 9 9", "M12 3a9 9 0 0 1 0 18"],
        settings: ["M4 7h16", "M4 12h16", "M4 17h16", "M9 5v4", "M15 10v4", "M10 15v4"],
        sun: ["M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8", "M12 2v2", "M12 20v2", "M2 12h2", "M20 12h2", "M5 5l1.5 1.5", "M17.5 17.5 19 19", "M19 5l-1.5 1.5", "M6.5 17.5 5 19"],
        star: ["m12 3 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z"],
        bell: ["M5 17h14l-2-4V9a5 5 0 0 0-10 0v4z", "M10 20h4"],
        more: ["M12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2", "M5 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2", "M19 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2"],
        back: ["m14 5-7 7 7 7", "M7 12h13"],
        plus: ["M12 5v14", "M5 12h14"],
        close: ["m6 6 12 12", "M18 6 6 18"],
        bookmark: ["M6 4h12v16l-6-4-6 4z"],
        expand: ["M4 9V4h5", "M15 4h5v5", "M20 15v5h-5", "M9 20H4v-5"],
        check: ["m5 12 4 4L19 6"],
        list: ["M4 6h16", "M4 12h16", "M4 18h16"],
        grid: ["M4 4h6v6H4z", "M14 4h6v6h-6z", "M4 14h6v6H4z", "M14 14h6v6h-6z"],
        trash: ["M4 7h16", "M9 7V4h6v3", "M6 7l1 13h10l1-13"],
        drag: ["M9 6h.01", "M9 12h.01", "M9 18h.01", "M15 6h.01", "M15 12h.01", "M15 18h.01"],
        up: ["m6 14 6-6 6 6"],
        down: ["m6 10 6 6 6-6"],
        chevron: ["m9 6 6 6-6 6"],
        brand: ["M3 20V4", "M3 20h18", "M6 15l4-5 4 3 6-8"]
      };
      function svgIcon(name, label) {
        var svg = document.createElementNS(SVG_NS, "svg");
        svg.setAttribute("viewBox", "0 0 24 24");
        svg.setAttribute("aria-hidden", "true");
        svg.setAttribute("focusable", "false");
        svg.setAttribute("fill", "none");
        svg.setAttribute("stroke", "currentColor");
        svg.setAttribute("stroke-width", "1.65");
        svg.setAttribute("stroke-linecap", "round");
        svg.setAttribute("stroke-linejoin", "round");
        var paths = ICON_PATHS[name] || ICON_PATHS.more;
        paths.forEach(function (d) {
          var p = document.createElementNS(SVG_NS, "path");
          p.setAttribute("d", d);
          svg.appendChild(p);
        });
        return svg;
      }
      // 焦点键（R10）：每个可聚焦控件一个页面内唯一的稳定键，整页重渲后 restoreUI 按它把焦点/光标/值放回原控件。
      // 行内控件（条目收藏、规则开关…）必须以条目 id 作键：行序会变、条目会增删，按动作名或位置都会串到别的行。
      function pkey(node, key) { node.setAttribute("data-pkey", key); return node; }
      function iconBtn(name, label, act, key) {
        var b = el("button", "icon");
        b.setAttribute("type", "button");
        b.setAttribute("aria-label", label);
        b.setAttribute("title", label);
        b.setAttribute("data-tool", act);
        b.setAttribute("data-pkey", key || "tool:" + act);   // 重渲后焦点回到同一控件（R10）
        b.appendChild(svgIcon(name));
        return b;
      }
      // 禁用控件必须带原因：title 给鼠标悬停，aria-describedby 给读屏（锚点在 #mktNotes）。
      // 锚点 id 由控件 key 确定：同一控件每次重渲复用同一条说明；不再被引用的说明由 pruneNotes 在渲染尾清掉，不无界增长。
      function disableWithReason(btn, reason, key) {
        btn.disabled = true;
        btn.title = reason || "";
        var notes = $("mktNotes");
        if (notes && key) {
          var id = "mkt-note-" + String(key).replace(/[^A-Za-z0-9_-]/g, "_");   // 资产 id 带冒号等字符：锚点 id 只留安全字符
          var n = notes.querySelector("#" + id);
          if (!n) { n = el("span", "mkt-note"); n.id = id; notes.appendChild(n); }
          n.textContent = btn.title;
          btn.setAttribute("aria-describedby", id);
        }
        return btn;
      }
      // 控件在两次渲染之间转为可用（如预览通过、输入达到长度）：撤掉它的说明。清理推到当前同步任务之后——
      // 渲染中途建到一半的控件还没挂上来，立刻 prune 会把它们的说明误清。
      function enableNoReason(btn) {
        btn.disabled = false;
        btn.title = "";
        btn.removeAttribute("aria-describedby");
        try { Promise.resolve().then(pruneNotes); } catch (e) { /* 无 Promise（极简沙箱）：留到下次渲染清 */ }
      }
      function pruneNotes() {
        var notes = $("mktNotes");
        if (!notes) return;
        Array.prototype.slice.call(notes.children).forEach(function (k) {
          var sel = '[aria-describedby="' + k.id + '"]';
          if (!$("mktContent").querySelector(sel) && !$("mktOverlay").querySelector(sel)) notes.removeChild(k);
        });
      }
      function clear(node) { if (node) while (node.firstChild) node.removeChild(node.firstChild); }
      function isZh(loc) { return !loc || String(loc).toLowerCase().indexOf("zh") === 0; }
      function nameOf(n, loc) {
        if (n === null || n === undefined) return "";
        if (typeof n === "string") return n;
        if (isZh(loc)) return n.zh || n.en || "";
        return n.en || n.zh || "";
      }
      function parseRes(res) {
        var d = res && (res.structuredContent !== undefined ? res.structuredContent : res);
        if (typeof d === "string") { try { d = JSON.parse(d); } catch (e) { d = null; } }
        return d;
      }
      // 画布取色走语义变量（getComputedStyle 读 --mkt-*）；读不到返回 null，画布不落色（UI 棘轮）
      function cssVar(name) {
        try {
          var v = getComputedStyle(document.documentElement).getPropertyValue(name);
          v = v && String(v).trim();
          return v || null;
        } catch (e) { return null; }
      }
      function finite(v) { return typeof v === "number" && isFinite(v); }
      function isPlainObj(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }

      /* ---------- 词典（所有文案唯一出口） ---------- */
      var L = {
        zh: {
          title: "市场行情", search: "搜索资产", refresh: "刷新", theme: "切换涨跌配色", settings: "设置",
          nav_market: "市场", nav_watch: "自选", nav_calendar: "日历", nav_news: "资讯", nav_alerts: "预警",
          boot: "正在连接行情引擎…", loading: "加载中…",
          st_live: "实时", st_delayed: "延迟", st_stale: "已过期", st_kept: "离线 · 保留最后有效数据",
          st_net: "网络不可用", st_nosrc: "无可用数据源", st_off: "行情已关闭", st_closed: "休市",
          st_unknown: "状态未知", st_noOwner: "引擎未就绪", st_partial: "部分数据",
          sampleN: "观察样本 @1 项", sampleOne: "观察样本 @1 项", enabledOff: "行情已关闭 · 不采集数据", openSettings: "打开设置",
          banOffline: "离线 · 保留最后有效数据，更新时间 @1；预警暂停。",
          banFallback: "部分来源不可用 · 已切换备用来源，来源与时间逐项展示。",
          banNoSrc: "当前配置下没有可用的数据源；在设置的「数据源中心」启用后才会请求。",
          globalMarket: "全球市场", myWatch: "我的自选", itemsUnit: "项", itemOne: "项",
          colAsset: "资产 / 代码", colSpark: "走势", colQuote: "现价 / 涨跌幅",
          modeList: "列表", modeHeat: "热力图", moreActions: "更多操作",
          manage: "管理", manageDone: "完成", manageHint: "勾选后可批量操作 · 上移/下移排序 · 右键管理分组或预警",
          browseHint: "选择资产查看详情 · 右键快捷操作",
          heatNote: "等面积 · 样本涨跌幅区间 @1 至 @2（@3 项）", heatRangeNone: "样本无有效涨跌幅",
          noMatch: "没有匹配资产", quoteNA: "不可用", noSourceShort: "无来源", cached: "缓存",
          sortChangeDesc: "按涨跌幅排序", sortDefault: "默认排序", sortManual: "手动排序", sortName: "按名称排序",
          // 详情
          openHigh: "今开", high: "最高", low: "最低", prevClose: "昨收", volume: "成交量",
          period_intraday: "分时", period_1d: "日K", period_1w: "周K", period_1M: "月K", period_obs: "观测",
          ind_ma: "MA", ind_ema: "EMA", ind_boll: "BOLL", ind_macd: "MACD", ind_rsi: "RSI", ind_none: "无",
          indSubLater: "副图由后续批次提供",
          legendLine: "日内价格 · 昨收基准", legendCandle: "OHLC · 日线", legendAgg: "周/月K 由日线聚合",
          legendMacro: "宏观观测序列", legendNone: "没有可用数据", lastGood: "过期数据 · 保底显示",
          zoom: "缩放", manageSources: "管理数据源",
          sub_overview: "概览", sub_related: "相关资产", sub_news: "资讯", sub_events: "事件",
          subLater: "本区块由后续批次提供", noRelated: "无相关资产",
          factWindow: "观察区间", factChange: "区间变化", factMkt: "市场状态", factQuality: "数据质量",
          factUnit: "计价单位", factClass: "资产类别",
          cat_all: "全部", cat_index: "股指", cat_equity: "股票", cat_etf: "ETF", cat_sector: "板块",
          cat_commodity: "商品", cat_futures: "期货", cat_fx: "外汇", cat_crypto: "加密", cat_macro: "宏观",
          ms_open: "交易中", ms_pre: "盘前", ms_post: "盘后", ms_lunch: "午休", ms_closed: "休市",
          ms_holiday: "假日", ms_unknown: "未知",
          fr_live: "实时", fr_delayed: "延迟", fr_stale: "过期", fr_unknown: "未知",
          q_ok: "完整", q_partial: "部分缺失", q_unavailable: "不可用",
          srcTime: "来源", addWatch: "加入自选", removeWatch: "移出自选", createAlert: "创建预警",
          "reason_no-ohlc-source": "当前数据源不支持该周期的 K 线",
          "reason_no-intraday-source": "该资产没有已启用的分时数据源",
          "reason_macro-observation-series": "宏观资产只有观测序列，无日内走势",
          "reason_unsupported": "该能力当前数据源不支持",
          "reason_generic": "当前不可用",
          chartEmpty: "暂无图表数据", chartErr: "图表数据暂不可用", chartLoading: "图表加载中…",
          // 右栏
          railTitle: "市场脉搏", railClocks: "全球交易时钟", railUnverified: "未验证", railNext: "下一重要事件",
          railNoEvent: "暂无临近的重要事件", railNews: "关注资讯", railAllNews: "查看全部资讯", railStale: "缓存数据",
          city_SSE: "上海", city_HKEX: "香港", city_LSE: "伦敦", city_US: "纽约",
          // 市场/自选操作
          setChip: "设为输入框行情芯片", addToGroup: "加入分组", removeFromGroup: "移出分组", noGroups: "还没有分组", favorite: "收藏 / 移除",
          added: "已在自选", removed: "已移出", chipSet: "已设为输入框行情芯片", groupAssigned: "已加入分组", groupRemoved: "已移出分组",
          // 自选管理
          addAsset: "添加资产", newGroup: "新建分组", renameGroup: "重命名", deleteGroup: "删除分组",
          assignGroup: "指派分组", importJson: "导入 JSON", exportJson: "导出", groupName: "分组名称",
          groupCreate: "创建", groupRenamed: "已重命名", groupDeleted: "已删除", groupAll: "全部",
          moveUp: "上移", moveDown: "下移", batchSelect: "批量选择", removeSelected: "删除所选",
          selectedN: "已选 @1 项", reorderConflict: "排序有变化，已刷新，请重试", reorderDone: "排序已保存",
          sysGroup: "系统组不可删除", limitGroups: "分组数量已达上限",
          importTitle: "导入自选（JSON）", importPh: "粘贴导出的 JSON…", importPreview: "预览", importConfirm: "确认导入",
          importSummary: "资产 @1 · 高频 @2 · 分组 @3 · 未知 @4 · 拒绝 @5", importDone: "导入完成", importBad: "JSON 无法解析",
          exportDone: "已导出", exportEmpty: "没有可导出的自选",
          watchEmpty: "自选为空。用搜索添加资产，或在市场页右键收藏。",
          // 搜索
          searchTitle: "搜索资产", searchPh: "搜索名称或代码", searchLocal: "本地目录", searchOnline: "在线结果",
          searchEmpty: "无匹配结果", searchOnlineNA: "在线搜索未开放",
          // 预警弹层
          alertTitle: "创建预警", alertType: "类型", alertThreshold: "阈值", alertCooldown: "冷却（分钟）",
          alertCreate: "创建规则", alertCreated: "预警已创建", alertBadThreshold: "请输入有效阈值",
          at_price_cross_up: "向上穿越", at_price_cross_down: "向下穿越", at_pct_change: "涨跌幅阈值", at_period_high_low: "阶段高低点",
          at_calendar_before: "事件前提醒", at_short_volatility: "短期波动", at_trading_clock: "交易时钟",
          // 日历/资讯/预警页（最小实现）
          calTitle: "财经日历", newsTitle: "财经资讯", alertsTitle: "监控预警",
          calNext: "下一重要事件", calEmpty: "所选窗口内暂无事件（这是数据，不是错误）",
          importance: "重要性", actual: "实际", forecast: "预期", previous: "前值",
          st_scheduled: "待公布", st_awaiting: "等待数据", st_released: "已公布", st_revised: "已修订",
          timeTentative: "时刻为惯例", calCoverage: "覆盖范围仅内置央行日程",
          newsAll: "全部", newsRel: "关注", newsEmpty: "暂无快讯（这是数据，不是错误）",
          bookmark: "收藏", bookmarkOff: "取消收藏", bookmarked: "已收藏", bookmarkOffed: "已取消收藏",
          safeLink: "原文", deadLink: "链接不可点（非白名单）",
          alertRules: "规则", alertHistory: "触发历史", alertEmpty: "尚未创建预警",
          alertChanOff: "通知通道未开放：规则照常评估、只记历史",
          hist_notified: "已通知", hist_suppressed: "已静默", hist_failed: "失败",
          alertOn: "启用预警", alertOffNote: "预警默认关闭", quiet: "静默", historyEmpty: "暂无记录",
          // 设置
          setTitle: "行情设置", diagEntry: "运行诊断", grpDisplay: "显示与交互", grpSources: "数据源中心",
          grpAlertsSet: "预警", grpDanger: "维护",
          setEnabled: "启用行情", setEnabledD: "开启后引擎按需求采集；关闭立即停采并清空页面缓存。",
          setChipMode: "行情芯片模式", setChipAsset: "行情芯片资产", setColor: "涨跌配色", colorCn: "红涨绿跌（中）",
          colorIntl: "绿涨红跌（国际）", setRefresh: "刷新间隔（秒）", setRefreshD: "30–120",
          chip_fixed: "固定", chip_compact: "精简", chip_detail: "详情", chip_hidden: "隐藏",
          pickChipAsset: "选择资产…",
          provAdmission: "已准入", provBlocked: "未准入", provEnabled: "已启用", provOff: "未启用",
          provGate: "未生效：@1", gate_admission: "未通过准入审核", gate_disabled: "已被停用",
          gate_consent: "缺少同意记录", gate_credential: "未设置凭据",
          provCaps: "能力", credFor: "@1 Token", credPh: "粘贴 Token（8–4096 字符）", credSave: "保存",
          credClear: "清除", credSet: "已设置", credUnset: "未设置", credLen: "长度需在 8–4096 字符",
          credChars: "Token 只能含英文字母、数字和符号（首尾空白会自动去掉）",
          credHelp: "如何设置", credHelp_jin10: "打开金十数据开放平台：申请或管理 Token",
          credHelp_hithink: "打开同花顺金融数据管理页：申请或管理 API Key",
          credHelp_tickflow: "打开 TickFlow 控制台：申请或管理 API Key", credHelp_finnhub: "打开 Finnhub 控制台：申请或管理 API Key",
          credSaved: "Token 已保存", credCleared: "Token 已清除",
          setQuiet: "静默时段", setCooldown: "默认冷却（分钟）", setAlertOn: "启用预警",
          setReset: "恢复默认设置", resetConfirm: "我确认清除行情配置（不含凭据）", resetNeed: "先勾选确认框才会执行",
          setCache: "清除缓存", cacheConfirm: "连同保底数据（last-good）", cacheCleared: "缓存已清除",
          saved: "已保存", saveFail: "操作失败", legacyNote: "检测到旧版行情文件（原处保留、不读取）",
          // 诊断
          diagTitle: "运行诊断", backSettings: "返回设置", diagEmpty: "暂无诊断数据",
          diagModule: "模块状态", diagEngine: "引擎", diagRoutes: "路由", diagProviders: "数据源",
          diagCounters: "计数", diagLatency: "延迟", diagPlatform: "平台", diagConfig: "配置",
          p50: "P50", p95: "P95", noSample: "未知（暂无样本）", gen: "代际", rev: "修订",
          role_owner: "主控窗口", role_peer: "跟随其他窗口", role_none: "无",
          // 诊断页的码 → 人话（取值照挂载 moduleState／engineBrief／sectionDiagnostics／诊断计数与引擎 lifecycle；没收录的码原样显示）
          mst_disabled: "已关闭", mst_loading: "启动中", mst_active: "运行中", mst_unsupported: "不可用",
          es_active: "运行中", es_starting: "启动中", es_idle: "空闲", es_failed: "启动失败", es_disabled: "已关闭", es_not_running: "未运行",
          mr_load_failed: "引擎文件缺失或损坏", mr_activate_failed: "引擎启用失败", mr_starting: "引擎启动中", mr_not_started: "引擎尚未启动",
          mr_platform_unsupported: "当前平台不支持行情引擎", mr_endpoint_too_long: "数据目录路径过长", mr_unconfigured: "数据目录不可用",
          mr_disabled_by_config: "已在设置里关闭", mr_owner_lost: "主控窗口已退出，正在重新推选", mr_deactivated: "扩展已停用",
          mr_not_a_directory: "数据目录不是目录", mr_dir_ancestor: "上级目录不可信", mr_dir_owner: "目录属主不符", mr_dir_mode: "目录权限不符", mr_errno: "文件系统错误",
          os_darwin: "macOS", os_win32: "Windows", os_linux: "Linux",
          ek_unix: "本地套接字", ek_short_dir_fallback: "本地套接字（短目录回退）", ek_pipe: "具名管道", ek_unsupported: "此平台不启动引擎", ek_none: "无端点",
          cnt_queries: "查询", cnt_upstream: "外部请求", cnt_cache: "缓存命中", cnt_fail: "失败",
          dc_activate_failed: "引擎启用失败", dc_config_corrupt: "配置文件损坏", dc_config_reload_failed: "配置重载失败", dc_config_write_failed: "配置写入失败",
          dc_credential_cleanup_failed: "凭据清理失败", dc_credential_format: "凭据格式不对", dc_credential_read_failed: "凭据读取失败",
          dc_credential_request_expired: "凭据请求过期", dc_credential_request_invalid: "凭据请求无效", dc_credential_unsafe_dir: "凭据目录不安全",
          dc_credential_unsafe_file: "凭据文件不安全", dc_engine_deactivate_failed: "引擎停用失败", dc_engine_load_failed: "引擎加载失败",
          dc_engine_start_failed: "引擎启动失败", dc_hot_subscribe_failed: "推送订阅失败", dc_manifest_not_declared: "清单未声明行情能力",
          dc_slot_update_failed: "状态条更新失败", dc_status_write_failed: "状态文件写入失败",
          dc_view_subscribe_failed: "视图订阅失败", dc_view_subscribe_rejected: "视图订阅被拒", dcConfigKey: "配置项 @1",
          circuit: "熔断", c_closed: "正常", c_open: "打开", c_half_open: "半开", budget: "预算",
          c_frozen_auth: "冻结 · 凭据失效", c_frozen_quota: "冻结 · 额度用尽", c_frozen_rate: "冻结 · 触发限流",
          probeBtn: "测试报价", probeOk: "连接正常", probeFail: "测试失败", probeBlocked: "数据源未准入",
          diagNote: "备注", diagCorrupt: "配置存在损坏项",
          diagMountCounts: "挂载计数", noteEngineLoadFailed: "引擎文件缺失或损坏，其它扩展功能不受影响", noteEngineDir: "引擎目录不可用 · @1",
          noteModule: "模块：@1", noteEngine: "引擎：@1", noteDiag: "挂载计数：@1", noteTriggers: "引擎启动触发源：@1",
          note_market_mcp_removed: "行情 MCP 已移除", note_local_only: "仅本地运行", note_pet_notify_channel_blocked: "宠物通知通道未接通",
          trg_boot: "扩展加载", trg_view: "打开行情页", trg_config: "修改设置", trg_credential: "填入凭据", trg_none: "尚无",
          // 动作 / 错误
          err_disabled: "行情模块未启用", err_no_owner: "引擎未就绪", err_unsupported: "该能力当前数据源不支持",
          err_unavailable: "暂无可用数据", err_network: "网络异常", err_timeout: "请求超时", err_http: "服务返回错误",
          err_parse: "响应解析失败", err_auth: "凭据无效或已过期", err_quota: "数据源额度不足",
          err_rate_limit: "已限流，稍后自动恢复", err_budget: "本地日预算已用尽", err_cancelled: "已取消",
          err_stale: "仅有过期数据", err_invalid_data: "数据校验未通过", err_conflict: "内容有变化，请重试",
          err_unconfigured: "凭据未配置",
          err_busy: "配置锁被占用，稍后再试", err_load_failed: "行情引擎加载失败", err_invalid_input: "请求参数无效",
          "err_invalid-input": "请求参数无效", err_bridge: "与行情扩展通信失败", err_config_write_failed: "配置写入失败",
          "err_credential-store-failed": "凭据写入插件私密文件失败（权限或被占用）",
          "errd_credential-store-failed_cleanup-unlink-failed": "清场删除失败，明文可能残留，请手动删除凭据文件后重试",
          "errd_credential-store-failed_unsafe-dir": "凭据目录不安全（符号链接或非本用户所有），已拒绝写入",
          "errd_credential-store-failed_unsafe-file": "凭据文件不安全（符号链接、非普通文件或非本用户所有），已拒绝写入",
          refreshOff: "行情模块未启用，先在设置里开启", refreshed: "已刷新",
          close: "关闭",
          // 第二批：详情与图表
          partialBar: "未完成", legendPartial: "末根未完成（当期仍在进行）",
          cmpBtn: "对比", cmpClear: "取消对比", cmpTitle: "选择对比资产", cmpActive: "对比",
          cmpNotQuotable: "当前配置下不可报价，无法对比",
          "reason_kind-not-comparable": "资产类型不同，不能对比",
          "reason_adjustment-mismatch": "复权方式不一致，不能对比",
          "reason_insufficient-common-points": "两边的共同样本不足",
          "reason_unknown-instrument": "对比资产不存在",
          "reason_series-not-array": "对比序列不可用",
          macroFreq: "频率", macroObs: "观察日", macroChange: "较上期", macroRev: "历史修订",
          macroRevNA: "不含修订历史（not-available）", curveEntry: "美债收益率曲线 ›",
          subNewsEmpty: "本资产暂无相关资讯", subEventsEmpty: "当前窗口内没有该资产相关地区的事件",
          subEventsRule: "匹配规则：事件国家 = 资产地区或交易所",
          ind_kdj: "KDJ",
          // 第二批：日历
          calPrev: "‹ 上一窗", calNextW: "下一窗 ›", calToday: "今天", calWin: "窗口",
          calCountryAll: "全部地区", calImpAll: "全部重要性", calImpN: "≥ @1 星", calImpOne: "≥ @1 星",
          calSearchPh: "搜索标题／地区", calCount: "@1 项 · 重要 @2", calCountOne: "@1 项 · 重要 @2",
          calRemind: "提前提醒", calBookmarked: "已收藏", calLocal: "页面本地倒计时",
          country_US: "美国", country_CN: "中国", country_EU: "欧元区", country_GB: "英国",
          country_JP: "日本", country_HK: "香港", country_GLOBAL: "全球",
          tentative: "时刻待定",
          // 第三批：日历分组与快捷档、资讯重要页签与在途状态、抑制原因、轮播档名、价格行的状态位文案
          calDayToday: "今天", calDayTomorrow: "明天", calTimeUnknown: "时间未知", calEventsN: "@1 项", calEventOne: "@1 项",
          calDayPreset: "按日期快速筛选", calAllDaysTab: "全部日期", calTodayTab: "今日", calTomorrowTab: "明日",
          calNoMatch: "当前筛选条件下没有匹配的事件（调整地区／重要性／关键词试试）",
          newsImp: "重要", newsImpNA: "已加载的资讯都没有重要性评级", newsImpEmpty: "已加载的资讯里没有重要性达到 3 星的条目",
          newsSearching: "检索中…", newsLoadingMore: "加载中…", newsKwChanged: "关键词已修改，按回车重新检索",
          newsOfflineNeedKw: "先输入关键词，再在已加载内容里查找",
          "hist_reason_quiet-hours": "静默时段内", "hist_reason_rate-limited": "限速（每分钟最多 5 条）", "hist_reason_duplicate": "重复触发",
          chip_rotate: "轮播（已关注资产）",
          frNote_delayed: "延迟行情", frNote_unknown: "时效未知", msUnknownNote: "交易状态未知",
          // 第二批：资讯
          newsStreamsN: "@1 个来源", newsSourceOne: "@1 个来源", newsFav: "收藏", newsLoadMore: "加载更多",
          newsNewN: "查看 @1 条新消息", newsNewOne: "查看 @1 条新消息", newsResetNote: "来源 @1 的游标已失效，该流已重载首屏",
          newsSearchPh: "回车检索（1–32 字）", newsSearch: "检索",
          newsSearchOffline: "在已加载内容里离线查找（范围：当前已加载的 @1 条）",
          newsOfflineHit: "离线查找 · 仅在上面标注的范围内匹配",
          newsOfficial: "官方", newsRetry: "重试", newsBookmarksScope: "收藏 @1 条（含未加载正文的书签链接）", newsBookmarksScopeOne: "收藏 @1 条（含未加载正文的书签链接）",
          newsBookmarkNoUrl: "已收藏条目（无链接）",
          "ns_disabled": "资讯检索未启用", "ns_no-source": "没有已登记的检索源", "ns_admission": "检索源未准入", "ns_consent": "检索源未记录同意",
          "ns_credential": "检索源缺少凭据", "ns_generic": "检索暂不可用",
          // 第二批：预警
          alertNew: "新建预警", alertTarget: "对象", alertDirection: "方向", alertEvent: "事件",
          alertExchange: "交易所（如 SSE）", alertMinutes: "提前（分钟，1–1440）", alertLead: "提前 @1 分钟", alertCdMin: "@1 分钟", alertOnce: "仅一次",
          alertEventsLoading: "事件清单还在加载…", alertNoEvents: "日历窗口内没有事件",
          dir_up: "向上", dir_down: "向下", "dir_before-close": "收盘前", "dir_before-open": "开盘前",
          alertOneShot: "一次性", alertRequireOpen: "仅交易时段评估", alertWindowSamples: "样本窗口（3–240）",
          alertNamePh: "规则名称（可选，≤80 字）", alertCooldownMin: "冷却（分钟，留空＝跟随默认）",
          alertCooldownPh: "默认 @1", alertNeedCooldown: "冷却分钟需在 0–1440",
          alertNeedAsset: "先选择资产", alertNeedEvent: "先选择事件", alertNeedExchange: "先填写交易所代码",
          alertNeedThreshold: "请填写有效阈值", alertNeedMinutes: "提前分钟需在 1–1440",
          alertNeedDir: "先选择方向",
          as_ARMING: "布防中", as_ARMED: "已布防", as_COOLDOWN: "冷却中", as_TRIGGERED: "已触发", as_DISABLED: "已停用", as_INVALID: "规则无效",
          alertSettings: "预警设置", quietStart: "静默开始", quietEnd: "静默结束", quietCross: "可跨午夜（如 23:00 → 06:00）",
          petNotify: "宠物通知", petNotWired: "未接通，暂不生效", alertDelete: "删除预警",
          alertEnabledN: "@1 / @2 条启用", alertRulesN: "@1 条规则", alertRuleOne: "@1 条规则", alertState: "状态",
          alertCreateFail: "创建失败，表单已保留",
          // 第二批：宏观曲线 / 自选 / 检索 / 设置 / 诊断
          curveTitle: "美债收益率曲线", curveObs: "观察日", curvePrevLine: "上一期 · @1",
          curveSameDateNo: "各期限展示各自最近可得观测日（非同日）",
          curveEmpty: "暂无收益率曲线数据", curveTenor: "期限", curveValue: "数值", curveDate: "观测日",
          // 图表视图控件 / 缺口与复权说明 / 键盘提示
          zoomIn: "放大", zoomOut: "缩小", panLeft: "向左平移", panRight: "向右平移", resetView: "重置",
          zoomN: "缩放 @1×。画布聚焦后：← → 取样，Shift+← → 平移，+ / - 缩放，0 重置，Esc 收起游标",
          zoomMined: "已是最小缩放（完整序列）", zoomMaxed: "已是最大缩放", zoomFew: "样本不足，无法再放大",
          panNone: "已是完整序列，没有可平移的部分", panAtEnd: "已到最新一处", resetNone: "已是完整视图",
          legendGaps: "缺口 @1 处", legendDepthPts: "@1 个点", legendDepthBars: "@1 根 · @2 至 @3", legendDepthBarsOne: "@1 根 · @2 至 @3", legendAdj: "复权",
          adj_none: "不复权", adj_forward: "前复权", adj_backward: "后复权", adj_unknown: "来源未说明", barDays: "@1 日",
          backToList: "返回列表",
          importNeedPreview: "先预览并校验通过，才能确认导入", credSaving: "正在保存…",
          // 自选批量编辑
          selectRow: "选择 @1", unselectRow: "取消选择 @1", selectAll: "全选", selectNone: "全不选",
          batchMenuN: "批量操作（@1）", batchNone: "先勾选要操作的资产", removeSelectedN: "移除所选（@1）",
          batchToGroup: "加入分组…", batchLeaveGroups: "移出全部分组", batchNotInGroup: "所选资产不在任何分组里",
          batchHfOn: "设为高频", batchHfOff: "取消高频", batchAllHf: "所选资产已全部是高频", batchNoneHf: "所选资产都没有钉高频",
          batchDone: "批量操作完成 · @1 项", batchRemoveAsk: "移除所选 @1 项？会连同它们的高频标记和分组归属一起移除。", batchRemoveAskOne: "移除所选 @1 项？会连同它的高频标记和分组归属一起移除。",
          pickGroupTitle: "把 @1 项加入分组",
          dragHandle: "拖动排序", dragDisabled: "仅手动排序下可拖拽",
          hfPin: "钉高频", hfUnpin: "取消高频", hfMax: "高频已达 @1 个上限", watchLimitN: "@1 / @2",
          groupDeleteAsk: "删除分组「@1」？成员将移出该组。", confirmDelete: "删除",
          exportTitle: "导出自选（JSON）", copyBtn: "复制", copied: "已复制到剪贴板",
          importTokenExpired: "预览令牌已过期，请重新预览", importUnknown: "未知 ID", importRejected: "已拒绝",
          heatNeutral: "中性", heatLegend: "分档：｜涨跌幅｜<@1% 浅、<@2% 中、≥@2% 深；过期或不可用显示中性",
          searchOnlineTgl: "在线搜索", customAdd: "添加为自定义资产", customAdded: "已添加自定义资产，可加入自选",
          searchMore: "更多结果", searchOnlineOff: "在线搜索未开启",
          chipEnable: "启用行情芯片", customList: "自定义资产", customRemove: "移除",
          corruptNote: "配置文件损坏，已按默认设置运行（原文件已留证）",
          consentOk: "已记录同意", consentNo: "未记录同意", rightsLabel: "权利", attributionLabel: "署名",
          // 准入登记表给每个源的权利分类码（settings.providers[].rights）说成人话
          rights_unknown: "未知", "rights_not-admitted": "未准入", rights_retired: "已下线",
          "rights_rights-recorded": "权利已登记", "rights_maintainer-decision": "维护者决定", "rights_terms-missing": "无官方接口条款",
          // 引擎 13 个能力的标签（settings.providers[].capabilities）说成人话；词典没收录的码照原样显示
          "cap_instrument.search": "资产搜索", "cap_quote.latest": "最新价", "cap_quote.batch": "批量报价",
          "cap_chart.intraday": "分时", "cap_chart.sparkline": "迷你趋势", "cap_chart.ohlc": "K 线",
          "cap_calendar.economic": "经济日历", "cap_news.feed": "资讯流", "cap_news.search": "资讯搜索",
          "cap_macro.series": "宏观序列", "cap_fundamental.snapshot": "基本面", "cap_calendar.trading": "交易日历",
          "cap_trading.clock": "交易时钟",
          probeCool: "冷却 @1s", openUntil: "至 @1", uptime: "运行时长", probeSent: "探测已发送",
        },
        en: {
          title: "Market", search: "Search instruments", refresh: "Refresh", theme: "Toggle rise/fall colors", settings: "Settings",
          nav_market: "Markets", nav_watch: "Watchlist", nav_calendar: "Calendar", nav_news: "News", nav_alerts: "Alerts",
          boot: "Connecting to market engine…", loading: "Loading…",
          st_live: "Live", st_delayed: "Delayed", st_stale: "Stale", st_kept: "Offline · last good data",
          st_net: "Network unavailable", st_nosrc: "No data source", st_off: "Market is off", st_closed: "Market closed",
          st_unknown: "Unknown", st_noOwner: "Engine not ready", st_partial: "Partial data",
          sampleN: "@1 samples", sampleOne: "1 sample", enabledOff: "Market is off · nothing is fetched", openSettings: "Open settings",
          banOffline: "Offline · last good data kept, updated @1; alerts paused.",
          banFallback: "Some sources unavailable · fallback source in use; source and time shown per row.",
          banNoSrc: "No usable data source under current settings; enable one in Settings → Sources.",
          globalMarket: "Global markets", myWatch: "My watchlist", itemsUnit: "items", itemOne: "item",
          colAsset: "Asset / Symbol", colSpark: "Trend", colQuote: "Price / Change",
          modeList: "List", modeHeat: "Heatmap", moreActions: "More",
          manage: "Manage", manageDone: "Done", manageHint: "Tick rows to batch-edit · up/down to reorder · right-click for groups or alerts",
          browseHint: "Select an asset for details · right-click for actions",
          heatNote: "Equal area · sample change range @1 to @2 (@3 items)", heatRangeNone: "No valid sample change",
          noMatch: "No matching instruments", quoteNA: "N/A", noSourceShort: "No source", cached: "cached",
          sortChangeDesc: "Sort by change", sortDefault: "Default order", sortManual: "Manual order", sortName: "Sort by name",
          openHigh: "Open", high: "High", low: "Low", prevClose: "Prev close", volume: "Volume",
          period_intraday: "Intraday", period_1d: "1D", period_1w: "1W", period_1M: "1M", period_obs: "Obs",
          ind_ma: "MA", ind_ema: "EMA", ind_boll: "BOLL", ind_macd: "MACD", ind_rsi: "RSI", ind_none: "None",
          indSubLater: "Sub-panels arrive in a later batch",
          legendLine: "Intraday · prev close base", legendCandle: "OHLC · daily", legendAgg: "1W/1M aggregated from daily",
          legendMacro: "Macro observation series", legendNone: "No data available", lastGood: "Stale data · last good shown",
          zoom: "Zoom", manageSources: "Manage sources",
          sub_overview: "Overview", sub_related: "Related", sub_news: "News", sub_events: "Events",
          subLater: "This block arrives in a later batch", noRelated: "No related instruments",
          factWindow: "Window", factChange: "Change", factMkt: "Market", factQuality: "Quality",
          factUnit: "Unit", factClass: "Class",
          cat_all: "All", cat_index: "Indices", cat_equity: "Equities", cat_etf: "ETF", cat_sector: "Sectors",
          cat_commodity: "Commodities", cat_futures: "Futures", cat_fx: "FX", cat_crypto: "Crypto", cat_macro: "Macro",
          ms_open: "Open", ms_pre: "Pre-market", ms_post: "Post-market", ms_lunch: "Lunch break", ms_closed: "Closed",
          ms_holiday: "Holiday", ms_unknown: "Unknown",
          fr_live: "Live", fr_delayed: "Delayed", fr_stale: "Stale", fr_unknown: "Unknown",
          q_ok: "OK", q_partial: "Partial", q_unavailable: "Unavailable",
          srcTime: "Source", addWatch: "Add to watchlist", removeWatch: "Remove from watchlist", createAlert: "Create alert",
          "reason_no-ohlc-source": "No enabled source provides candles for this period",
          "reason_no-intraday-source": "No enabled intraday source for this instrument",
          "reason_macro-observation-series": "Macro series has no intraday path",
          "reason_unsupported": "Not supported by current sources",
          "reason_generic": "Currently unavailable",
          chartEmpty: "No chart data", chartErr: "Chart temporarily unavailable", chartLoading: "Loading chart…",
          railTitle: "Market pulse", railClocks: "Global clocks", railUnverified: "unverified", railNext: "Next key event",
          railNoEvent: "No upcoming key event", railNews: "Followed news", railAllNews: "All news", railStale: "cached",
          city_SSE: "Shanghai", city_HKEX: "Hong Kong", city_LSE: "London", city_US: "New York",
          setChip: "Set as composer chip", addToGroup: "Add to group", removeFromGroup: "Remove from group", noGroups: "No groups yet", favorite: "Watch / unwatch",
          added: "Already watched", removed: "Removed", chipSet: "Composer market chip set", groupAssigned: "Added to group", groupRemoved: "Removed from group",
          addAsset: "Add", newGroup: "New group", renameGroup: "Rename", deleteGroup: "Delete",
          assignGroup: "Assign to group", importJson: "Import JSON", exportJson: "Export", groupName: "Group name",
          groupCreate: "Create", groupRenamed: "Renamed", groupDeleted: "Deleted", groupAll: "All",
          moveUp: "Up", moveDown: "Down", batchSelect: "Select", removeSelected: "Remove selected",
          selectedN: "@1 selected", reorderConflict: "Order changed elsewhere; refreshed — try again", reorderDone: "Order saved",
          sysGroup: "System group cannot be deleted", limitGroups: "Group limit reached",
          importTitle: "Import watchlist (JSON)", importPh: "Paste exported JSON…", importPreview: "Preview", importConfirm: "Confirm import",
          importSummary: "Items @1 · high-freq @2 · groups @3 · unknown @4 · rejected @5", importDone: "Imported", importBad: "JSON cannot be parsed",
          exportDone: "Exported", exportEmpty: "Nothing to export",
          watchEmpty: "Watchlist is empty. Search to add, or right-click a row on Markets.",
          searchTitle: "Search instruments", searchPh: "Search name or symbol", searchLocal: "Catalog", searchOnline: "Online",
          searchEmpty: "No matches", searchOnlineNA: "Online search unavailable",
          alertTitle: "Create alert", alertType: "Type", alertThreshold: "Threshold", alertCooldown: "Cooldown (min)",
          alertCreate: "Create rule", alertCreated: "Alert created", alertBadThreshold: "Enter a valid threshold",
          at_price_cross_up: "Cross up", at_price_cross_down: "Cross down", at_pct_change: "Percent change", at_period_high_low: "Period high/low",
          at_calendar_before: "Before event", at_short_volatility: "Short volatility", at_trading_clock: "Trading clock",
          calTitle: "Economic calendar", newsTitle: "News", alertsTitle: "Alerts",
          calNext: "Next key event", calEmpty: "No events in this window (this is data, not an error)",
          importance: "Importance", actual: "Actual", forecast: "Forecast", previous: "Previous",
          st_scheduled: "Scheduled", st_awaiting: "Awaiting", st_released: "Released", st_revised: "Revised",
          timeTentative: "Time is conventional", calCoverage: "Coverage: builtin central-bank schedule only",
          newsAll: "All", newsRel: "Followed", newsEmpty: "No news yet (this is data, not an error)",
          bookmark: "Bookmark", bookmarkOff: "Unbookmark", bookmarked: "Bookmarked", bookmarkOffed: "Unbookmarked",
          safeLink: "link", deadLink: "link not clickable (not whitelisted)",
          alertRules: "Rules", alertHistory: "History", alertEmpty: "No alerts yet",
          alertChanOff: "Notification channel unavailable: rules evaluate, history only",
          hist_notified: "Notified", hist_suppressed: "Suppressed", hist_failed: "Failed",
          alertOn: "Enable alerts", alertOffNote: "Alerts are off by default", quiet: "Quiet", historyEmpty: "No records",
          setTitle: "Market settings", diagEntry: "Diagnostics", grpDisplay: "Display", grpSources: "Data sources",
          grpAlertsSet: "Alerts", grpDanger: "Maintenance",
          setEnabled: "Enable market", setEnabledD: "On: engine collects on demand; off stops everything and clears the page cache.",
          setChipMode: "Market chip mode", setChipAsset: "Market chip instrument", setColor: "Rise/fall colors", colorCn: "Red up (CN)",
          colorIntl: "Green up (Intl)", setRefresh: "Refresh interval (s)", setRefreshD: "30–120",
          chip_fixed: "Fixed", chip_compact: "Compact", chip_detail: "Detail", chip_hidden: "Hidden",
          pickChipAsset: "Pick an instrument…",
          provAdmission: "Approved", provBlocked: "Blocked", provEnabled: "Enabled", provOff: "Off",
          provGate: "Inactive: @1", gate_admission: "not admitted", gate_disabled: "disabled",
          gate_consent: "consent missing", gate_credential: "credential missing",
          provCaps: "Capabilities", credFor: "@1 token", credPh: "Paste token (8–4096 chars)", credSave: "Save",
          credClear: "Clear", credSet: "Saved", credUnset: "Not set", credLen: "Length must be 8–4096",
          credChars: "Token may contain only letters, digits and symbols (surrounding spaces are trimmed)",
          credHelp: "How to get one", credHelp_jin10: "Open the Jin10 open platform to get or manage a token",
          credHelp_hithink: "Open the Hithink Finance Data console to get or manage an API key",
          credHelp_tickflow: "Open the TickFlow console to get or manage an API key", credHelp_finnhub: "Open the Finnhub dashboard to get or manage an API key",
          credSaved: "Token saved", credCleared: "Token cleared",
          setQuiet: "Quiet hours", setCooldown: "Default cooldown (min)", setAlertOn: "Enable alerts",
          setReset: "Reset settings", resetConfirm: "I confirm clearing market settings (credentials kept)", resetNeed: "Tick the confirmation box first",
          setCache: "Clear cache", cacheConfirm: "Also clear last-good data", cacheCleared: "Cache cleared",
          saved: "Saved", saveFail: "Operation failed", legacyNote: "Legacy market files detected (kept in place, never read)",
          diagTitle: "Diagnostics", backSettings: "Back to settings", diagEmpty: "No diagnostics yet",
          diagModule: "Module", diagEngine: "Engine", diagRoutes: "Routes", diagProviders: "Sources",
          diagCounters: "Counters", diagLatency: "Latency", diagPlatform: "Platform", diagConfig: "Config",
          p50: "P50", p95: "P95", noSample: "Unknown (no samples yet)", gen: "Gen", rev: "Rev",
          role_owner: "Owner window", role_peer: "Following another window", role_none: "None",
          // Diagnostics codes → words (values mirror the mount's moduleState / engineBrief / sectionDiagnostics / counters and the engine lifecycle; unknown codes stay as-is)
          mst_disabled: "Off", mst_loading: "Starting", mst_active: "Running", mst_unsupported: "Unavailable",
          es_active: "Running", es_starting: "Starting", es_idle: "Idle", es_failed: "Failed to start", es_disabled: "Off", es_not_running: "not running",
          mr_load_failed: "engine file missing or damaged", mr_activate_failed: "engine failed to activate", mr_starting: "engine starting", mr_not_started: "engine not started yet",
          mr_platform_unsupported: "not supported on this platform", mr_endpoint_too_long: "data directory path too long", mr_unconfigured: "data directory not usable",
          mr_disabled_by_config: "turned off in settings", mr_owner_lost: "owner window gone; re-electing", mr_deactivated: "extension deactivated",
          mr_not_a_directory: "data directory is not a directory", mr_dir_ancestor: "parent directory not trusted", mr_dir_owner: "directory owner mismatch",
          mr_dir_mode: "directory permissions mismatch", mr_errno: "file system error",
          os_darwin: "macOS", os_win32: "Windows", os_linux: "Linux",
          ek_unix: "local socket", ek_short_dir_fallback: "local socket (short-directory fallback)", ek_pipe: "named pipe", ek_unsupported: "not started on this platform", ek_none: "no endpoint",
          cnt_queries: "queries", cnt_upstream: "upstream", cnt_cache: "cache hits", cnt_fail: "failures",
          dc_activate_failed: "engine activation failed", dc_config_corrupt: "config file corrupt", dc_config_reload_failed: "config reload failed", dc_config_write_failed: "config write failed",
          dc_credential_cleanup_failed: "credential cleanup failed", dc_credential_format: "credential format invalid", dc_credential_read_failed: "credential read failed",
          dc_credential_request_expired: "credential request expired", dc_credential_request_invalid: "credential request invalid", dc_credential_unsafe_dir: "unsafe credential directory",
          dc_credential_unsafe_file: "unsafe credential file", dc_engine_deactivate_failed: "engine deactivation failed", dc_engine_load_failed: "engine load failed",
          dc_engine_start_failed: "engine start failed", dc_hot_subscribe_failed: "push subscription failed", dc_manifest_not_declared: "no market capability declared in manifest",
          dc_slot_update_failed: "status bar update failed", dc_status_write_failed: "status file write failed",
          dc_view_subscribe_failed: "view subscription failed", dc_view_subscribe_rejected: "view subscription rejected", dcConfigKey: "config key @1",
          circuit: "Circuit", c_closed: "closed", c_open: "open", c_half_open: "half-open", budget: "Budget",
          c_frozen_auth: "frozen · auth rejected", c_frozen_quota: "frozen · quota exhausted", c_frozen_rate: "frozen · rate limited",
          probeBtn: "Test quote", probeOk: "OK", probeFail: "Probe failed", probeBlocked: "Source not admitted",
          diagNote: "Notes", diagCorrupt: "Config has corrupt entries",
          diagMountCounts: "Mount counters", noteEngineLoadFailed: "Engine file missing or damaged; other extension features are unaffected",
          noteEngineDir: "Engine directory not usable · @1", noteModule: "Module: @1", noteEngine: "Engine: @1", noteDiag: "Mount counters: @1",
          noteTriggers: "Engine start triggers: @1", note_market_mcp_removed: "Market MCP removed", note_local_only: "Local only", note_pet_notify_channel_blocked: "Pet notification channel not wired",
          trg_boot: "extension load", trg_view: "opening the market view", trg_config: "settings change", trg_credential: "saving a credential", trg_none: "none",
          err_disabled: "Market module is off", err_no_owner: "Engine not ready", err_unsupported: "Not supported by current sources",
          err_unavailable: "No data available", err_network: "Network problem", err_timeout: "Timed out", err_http: "Server error",
          err_parse: "Parse failed", err_auth: "Credential invalid or expired", err_quota: "Source quota exhausted",
          err_rate_limit: "Rate limited; will retry", err_budget: "Daily budget used up", err_cancelled: "Cancelled",
          err_stale: "Only stale data available", err_invalid_data: "Data validation failed", err_conflict: "Changed elsewhere; try again",
          err_unconfigured: "Credential not set",
          err_busy: "Config lock busy; try later", err_load_failed: "Market engine failed to load", err_invalid_input: "Invalid input",
          "err_invalid-input": "Invalid input", err_bridge: "Cannot reach the market extension", err_config_write_failed: "Failed to write config",
          "err_credential-store-failed": "Failed to save the credential to the plugin's private file (permissions or file in use)",
          "errd_credential-store-failed_cleanup-unlink-failed": "Cleanup failed: the plaintext copy may still exist. Delete the credential file manually and retry",
          "errd_credential-store-failed_unsafe-dir": "Credential folder is unsafe (symlink or not owned by this user); write refused",
          "errd_credential-store-failed_unsafe-file": "Credential file is unsafe (symlink, not a regular file or not owned by this user); write refused",
          refreshOff: "Market module is off; enable it in Settings", refreshed: "Refreshed",
          close: "Close",
          partialBar: "incomplete", legendPartial: "last bar still forming",
          cmpBtn: "Compare", cmpClear: "Clear compare", cmpTitle: "Pick an instrument to compare", cmpActive: "Compare",
          cmpNotQuotable: "Not quotable under current settings; cannot compare",
          "reason_kind-not-comparable": "Instrument kinds cannot be compared",
          "reason_adjustment-mismatch": "Adjustment mismatch",
          "reason_insufficient-common-points": "Not enough common points",
          "reason_unknown-instrument": "Compare instrument unknown",
          "reason_series-not-array": "Compare series unavailable",
          macroFreq: "Frequency", macroObs: "Observation", macroChange: "Change", macroRev: "Revisions",
          macroRevNA: "No revision history (not-available)", curveEntry: "UST yield curve ›",
          subNewsEmpty: "No news related to this instrument", subEventsEmpty: "No events for this instrument's region in the window",
          subEventsRule: "Match rule: event country = instrument region or exchange",
          ind_kdj: "KDJ",
          calPrev: "‹ Prev window", calNextW: "Next window ›", calToday: "Today", calWin: "Window",
          calCountryAll: "All regions", calImpAll: "All importance", calImpN: "≥ @1 stars", calImpOne: "≥ 1 star",
          calSearchPh: "Filter by title/region", calCount: "@1 items · @2 important", calCountOne: "@1 item · @2 important",
          calRemind: "Remind before", calBookmarked: "Bookmarked", calLocal: "page-local countdown",
          country_US: "United States", country_CN: "China", country_EU: "Euro area", country_GB: "UK",
          country_JP: "Japan", country_HK: "Hong Kong", country_GLOBAL: "Global",
          tentative: "time tentative",
          calDayToday: "Today", calDayTomorrow: "Tomorrow", calTimeUnknown: "Time unknown", calEventsN: "@1 events", calEventOne: "1 event",
          calDayPreset: "Quick date filter", calAllDaysTab: "All days", calTodayTab: "Today", calTomorrowTab: "Tomorrow",
          calNoMatch: "No events match these filters (try region / importance / keyword)",
          newsImp: "Important", newsImpNA: "No loaded item carries an importance rating", newsImpEmpty: "No loaded item is rated 3 stars or above",
          newsSearching: "Searching…", newsLoadingMore: "Loading…", newsKwChanged: "Keyword changed — press Enter to search again",
          newsOfflineNeedKw: "Type a keyword first, then search the loaded items",
          "hist_reason_quiet-hours": "quiet hours", "hist_reason_rate-limited": "rate limited (max 5 per minute)", "hist_reason_duplicate": "duplicate trigger",
          chip_rotate: "Rotate (watched assets)",
          frNote_delayed: "Delayed quote", frNote_unknown: "Freshness unknown", msUnknownNote: "Market status unknown",
          newsStreamsN: "@1 sources", newsSourceOne: "1 source", newsFav: "Saved", newsLoadMore: "Load more",
          newsNewN: "View @1 new items", newsNewOne: "View 1 new item", newsResetNote: "Cursor for @1 expired; that stream reloaded its first page",
          newsSearchPh: "Enter to search (1–32 chars)", newsSearch: "Search",
          newsSearchOffline: "Find in loaded items (scope: the @1 loaded items only)",
          newsOfflineHit: "Offline find · matched only within the scope above",
          newsOfficial: "Official", newsRetry: "Retry", newsBookmarksScope: "Saved: @1 items (includes bookmark links without loaded text)", newsBookmarksScopeOne: "Saved: @1 item (includes bookmark links without loaded text)",
          newsBookmarkNoUrl: "Saved item (no link)",
          "ns_disabled": "News search is disabled", "ns_no-source": "No registered search source",
          "ns_admission": "Search source not admitted", "ns_consent": "Search source has no consent record",
          "ns_credential": "Search source lacks credentials", "ns_generic": "Search unavailable",
          alertNew: "New alert", alertTarget: "Target", alertDirection: "Direction", alertEvent: "Event",
          alertExchange: "Exchange (e.g. SSE)", alertMinutes: "Minutes before (1–1440)", alertLead: "@1 min before", alertCdMin: "@1 min", alertOnce: "once",
          alertEventsLoading: "Event list is still loading…", alertNoEvents: "No events in the calendar window",
          dir_up: "Up", dir_down: "Down", "dir_before-close": "Before close", "dir_before-open": "Before open",
          alertOneShot: "One-shot", alertRequireOpen: "Evaluate only when market open", alertWindowSamples: "Window samples (3–240)",
          alertNamePh: "Rule name (optional, ≤80 chars)", alertCooldownMin: "Cooldown (min; blank follows the default)",
          alertCooldownPh: "default @1", alertNeedCooldown: "Cooldown must be 0–1440 minutes",
          alertNeedAsset: "Pick an instrument first", alertNeedEvent: "Pick an event first", alertNeedExchange: "Enter an exchange code first",
          alertNeedThreshold: "Enter a valid threshold", alertNeedMinutes: "Minutes must be 1–1440",
          alertNeedDir: "Pick a direction first",
          as_ARMING: "Arming", as_ARMED: "Armed", as_COOLDOWN: "Cooldown", as_TRIGGERED: "Triggered", as_DISABLED: "Disabled", as_INVALID: "Invalid rule",
          alertSettings: "Alert settings", quietStart: "Quiet start", quietEnd: "Quiet end", quietCross: "May cross midnight (e.g. 23:00 → 06:00)",
          petNotify: "Pet notification", petNotWired: "Channel not wired; no effect yet", alertDelete: "Delete alert",
          alertEnabledN: "@1 / @2 enabled", alertRulesN: "@1 rules", alertRuleOne: "1 rule", alertState: "State",
          alertCreateFail: "Create failed; form kept",
          curveTitle: "UST yield curve", curveObs: "Observation", curvePrevLine: "Previous · @1",
          curveSameDateNo: "Each tenor shows its own latest available date (not same-day)",
          curveEmpty: "No yield curve data", curveTenor: "Tenor", curveValue: "Value", curveDate: "Date",
          // Chart view controls / gap and adjustment notes / keyboard hint
          zoomIn: "Zoom in", zoomOut: "Zoom out", panLeft: "Pan left", panRight: "Pan right", resetView: "Reset",
          zoomN: "Zoom @1×. With the chart focused: ← → sample, Shift+← → pan, + / - zoom, 0 reset, Esc hide",
          zoomMined: "Already fully zoomed out (whole series)", zoomMaxed: "Already fully zoomed in", zoomFew: "Too few points to zoom further",
          panNone: "Whole series shown; nothing to pan", panAtEnd: "Already at the latest", resetNone: "Already the full view",
          legendGaps: "Gaps: @1", legendDepthPts: "@1 points", legendDepthBars: "@1 bars · @2 – @3", legendDepthBarsOne: "@1 bar · @2 – @3", legendAdj: "Adjustment",
          adj_none: "None", adj_forward: "Forward", adj_backward: "Backward", adj_unknown: "Not stated by source", barDays: "@1 days",
          backToList: "Back to list",
          importNeedPreview: "Run a successful preview before confirming", credSaving: "Saving…",
          // Watch batch editing
          selectRow: "Select @1", unselectRow: "Deselect @1", selectAll: "Select all", selectNone: "Clear selection",
          batchMenuN: "Batch actions (@1)", batchNone: "Tick the assets to act on first", removeSelectedN: "Remove selected (@1)",
          batchToGroup: "Add to group…", batchLeaveGroups: "Remove from all groups", batchNotInGroup: "None of the selected assets is in a group",
          batchHfOn: "Pin high-frequency", batchHfOff: "Unpin high-frequency", batchAllHf: "All selected assets are already high-frequency", batchNoneHf: "No selected asset is pinned",
          batchDone: "Batch done · @1 items", batchRemoveAsk: "Remove the @1 selected items? Their high-frequency pins and group memberships go too.", batchRemoveAskOne: "Remove the @1 selected item? Its high-frequency pin and group membership go too.",
          pickGroupTitle: "Add @1 items to a group",
          dragHandle: "Drag to reorder", dragDisabled: "Drag works only in manual order",
          hfPin: "Pin high-freq", hfUnpin: "Unpin high-freq", hfMax: "High-freq limit @1 reached", watchLimitN: "@1 / @2",
          groupDeleteAsk: "Delete group “@1”? Members leave the group.", confirmDelete: "Delete",
          exportTitle: "Export watchlist (JSON)", copyBtn: "Copy", copied: "Copied",
          importTokenExpired: "Preview token expired; preview again", importUnknown: "Unknown IDs", importRejected: "Rejected",
          heatNeutral: "neutral", heatLegend: "Tiers: |chg|<@1% light, <@2% mid, ≥@2% deep; stale/unavailable stay neutral",
          searchOnlineTgl: "Online search", customAdd: "Add as custom instrument", customAdded: "Custom instrument added; you can watch it now",
          searchMore: "More results", searchOnlineOff: "Online search is off",
          chipEnable: "Enable market chip", customList: "Custom instruments", customRemove: "Remove",
          corruptNote: "Config file was corrupt; defaults are in effect (original kept as evidence)",
          consentOk: "consent recorded", consentNo: "consent not recorded", rightsLabel: "Rights", attributionLabel: "Attribution",
          rights_unknown: "unknown", "rights_not-admitted": "not admitted", rights_retired: "retired",
          "rights_rights-recorded": "rights recorded", "rights_maintainer-decision": "maintainer decision", "rights_terms-missing": "no official API terms",
          "cap_instrument.search": "Instrument search", "cap_quote.latest": "Latest quote", "cap_quote.batch": "Batch quotes",
          "cap_chart.intraday": "Intraday", "cap_chart.sparkline": "Sparkline", "cap_chart.ohlc": "OHLC",
          "cap_calendar.economic": "Economic calendar", "cap_news.feed": "News feed", "cap_news.search": "News search",
          "cap_macro.series": "Macro series", "cap_fundamental.snapshot": "Fundamentals", "cap_calendar.trading": "Trading calendar",
          "cap_trading.clock": "Trading clock",
          probeCool: "cooldown @1s", openUntil: "until @1", uptime: "Uptime", probeSent: "Probe sent",
        }
      };
      function t(key) {
        var loc = isZh(S.locale) ? L.zh : L.en;
        if (loc[key] !== undefined) return loc[key];
        if (L.zh[key] !== undefined) return L.zh[key];
        return key;
      }
      function tf(key) {
        var args = Array.prototype.slice.call(arguments, 1);
        var s = t(key);
        args.forEach(function (a, i) { s = s.replace("@" + (i + 1), String(a)); });
        return s;
      }
      function tn(one, other, n) { return tf(n === 1 ? one : other, n); }   // 数量为 1 用单数词条：英文分单复数（1 sample／2 samples），中文两个词条同文

      /* ---------- 格式化 ---------- */
      function fmtNum(v, digits) {
        if (!finite(v)) return "—";
        var d = digits === undefined ? 2 : digits;
        return v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
      }
      function fmtPct(v) {
        if (!finite(v)) return "—";
        return (v > 0 ? "+" : "") + v.toFixed(2) + "%";
      }
      function dirOf(v) { return finite(v) ? (v > 0 ? " up" : v < 0 ? " down" : "") : ""; }
      function pad2(n) { return (n < 10 ? "0" : "") + n; }
      function fmtTime(ts) {
        if (!finite(ts)) return "—";
        var d = new Date(ts);
        return pad2(d.getHours()) + ":" + pad2(d.getMinutes());
      }
      function fmtTimeSec(ts) {
        if (!finite(ts)) return "—";
        var d = new Date(ts);
        return fmtTime(ts) + ":" + pad2(d.getSeconds());
      }
      function fmtCountdown(ms) {
        if (!finite(ms) || ms < 0) return "—";
        var s = Math.floor(ms / 1000);
        var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
        return pad2(h) + ":" + pad2(m) + ":" + pad2(ss);
      }
      function fmtDate(ts) {
        if (!finite(ts)) return "—";
        var d = new Date(ts);
        return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate());
      }
      function mdLabel(ts) {
        if (!finite(ts)) return "";
        var d = new Date(ts);
        return pad2(d.getUTCMonth() + 1) + "/" + pad2(d.getUTCDate());
      }
      /* 环境结论（与挂载层 ENGINE_VERDICT_REASONS 同表；main 957 移植）：引擎给出这两类原因时不是「未就绪、等等就好」
       * ——本平台不提供引擎，或数据目录放不下端点，本进程内不会变。状态条、数据分节的错误与诊断页的引擎行按结论说明，
       * 不说「引擎未就绪」「启动失败」。→ 词条文案；不是结论返回 ""。 */
      var ENGINE_VERDICTS = ["platform-unsupported", "endpoint-too-long"];
      function verdictText(reason) {
        reason = String(reason || "");
        if (ENGINE_VERDICTS.indexOf(reason) < 0) return "";
        var key = "mr_" + reason.replace(/-/g, "_");
        return t(key) !== key ? t(key) : reason;
      }
      function errText(err) {
        if (!err) return "";
        var code = String(err.code || "");
        if (code === "no_owner") { var verdict = verdictText(err.detail); if (verdict) return verdict; }
        var key = "err_" + code;
        var label = t(key);
        var base = label !== key ? label : (code || "unknown"); // 未知码按原文展示，不美化
        // 原因明细（契约 §5 的 detail，如凭据落盘失败的 cleanup-unlink-failed）：有词条就接在后面，不吞
        if (!err.detail) return base;
        var dKey = "errd_" + code + "_" + String(err.detail);
        var dLabel = t(dKey);
        return dLabel !== dKey ? base + (isZh(S.locale) ? "：" : ": ") + dLabel : base;
      }
      function reasonText(reason) {
        var key = "reason_" + String(reason || "");
        var label = t(key);
        if (label !== key) return label;
        return t("reason_generic");
      }

      /* ---------- 状态（唯一可变仓库；视图内存，禁止 storage 持久化） ---------- */
      var S = {
        booted: false, locale: null, ctxLocale: null,   // 宿主上下文给过的页面语言：给过之后以它为准（见 applyLocale）
        page: "market",                       // market|watch|calendar|news|alerts|settings|diagnostics
        market: { category: "all", sort: "default", mode: "list" },
        watch: { group: "all", sort: "manual", manage: false, selected: {}, mode: "list" },
        // zoom/pan/sample：图表可视窗口与取样游标（见 chartWindow）；换资产/周期即复位
        detail: { instrumentId: null, period: "intraday", indicator: "ma", sub: "overview", zoom: 1, pan: 0, sample: null, sampleKey: false, compare: null },
        snaps: {},                            // 规范分节名 → 最近一帧信封（按归约接受）
        seq: 0, applied: {}, appliedN: 0,     // queryKey → 已接受的最大 seq（最近使用在末尾；条数封顶 APPLIED_MAX）
        maxConfigRev: -1, maxGen: -1,         // configRevision / generation 水位（R05）
        cache: [],                            // LRU：[{key, bytes}] + cacheData；只缓存 ok:true
        cacheData: {}, cacheBytes: 0,
        colorMode: "cn", module: null, engine: null, sourceNames: {},
        layout: "mid", intersecting: true, visible: false, lastVisAt: 0, peerLastPull: 0,
        railClock: null, mergeTimer: null, lastMergeAt: 0, railTimer: null,
        sparksSig: "", sparksGot: {}, pendingDetail: null,   // 快切时登记最新意图（R01）；sparksGot：本会话已取到的迷你趋势 / 失败节流
        snapParams: {},                     // 分节 → 已接受那一帧的入参（R05：判断帧是否还对应当前意图）
        ui: { toastTimer: null, menu: null, dialog: null, providerBusy: {}, noteSeq: 0, opener: null },   // opener：打开浮层的控件（关闭时焦点还给它）
        cal: { country: "all", minImp: 0, q: "", day: null, fromMs: null, toMs: null, pulledFor: null, atTimeFor: null },
        news: { tab: "all", source: "all", items: [], pend: [], streams: [], cursors: {}, hasMore: {}, bookmarks: [],
          read: {}, resetNote: null, searchKw: "", searchSeq: 0, searchRes: null, searchCursor: null,
          searchHasMore: false, searchErr: null, offlineHits: null, searching: false, searchPaging: false },
        curveOpen: false, probeUntil: {}, renderDeferred: false,
        listTop: 0,                            // 列表滚动位置的记忆（窄栏滚的是整个 .shell，见 grabUI）
        credDraft: {}, confirmReset: false, confirmCacheKeepGood: false,
        importDraft: { json: "", token: null, summary: null },
        settingsRef: null
      };

      /* ---------- 内存 LRU（≤128KB，只缓存 ok:true；模块关闭清空且不再读 —— R04） ---------- */
      function localKey(section, params) {
        var keys = Object.keys(params || {}).sort();
        var parts = keys.map(function (k) { return k + "=" + String(params[k]); });
        return section + "|" + parts.join("&");
      }
      function cachePut(key, snap) {
        try {
          var bytes = JSON.stringify(snap.data || null).length;
          if (bytes > CACHE_MAX_BYTES) return;
          cacheDel(key);
          S.cache.push({ key: key, bytes: bytes });
          S.cacheData[key] = snap;
          S.cacheBytes += bytes;
          while (S.cacheBytes > CACHE_MAX_BYTES && S.cache.length > 1) {
            var old = S.cache.shift();
            S.cacheBytes -= old.bytes;
            delete S.cacheData[old.key];
          }
        } catch (e) { /* 序列化失败不缓存 */ }
      }
      function cacheDel(key) {
        for (var i = 0; i < S.cache.length; i++) {
          if (S.cache[i].key === key) { S.cacheBytes -= S.cache[i].bytes; S.cache.splice(i, 1); break; }
        }
        delete S.cacheData[key];
      }
      function cacheClear() { S.cache = []; S.cacheData = {}; S.cacheBytes = 0; }

      /* ---------- 快照归约（契约 §7.1：queryKey + seq + configRevision + generation，R05） ---------- */
      // 返回 true = 该帧被接受并落到 S.snaps[section]
      function reduceSnap(section, params, seq, snap) {
        if (!snap || typeof snap !== "object") return false;
        var meta = snap.meta || {};
        if (meta.configRevision !== undefined && finite(meta.configRevision) && meta.configRevision < S.maxConfigRev) return false;
        if (meta.generation !== undefined && finite(meta.generation) && meta.generation < S.maxGen) return false;
        if (finite(meta.configRevision)) S.maxConfigRev = Math.max(S.maxConfigRev, meta.configRevision);
        if (finite(meta.generation)) S.maxGen = Math.max(S.maxGen, meta.generation);
        var key = String(meta.queryKey || (section + "|" + JSON.stringify(params || {})));
        var last = S.applied[key];
        if (last !== undefined && seq <= last) return false; // 同 key 只接受更大的 seq
        if (!intentIsCurrent(section, params)) return false; // R05：切换类目 / 排序 / 分组 / 窗口之前发出的旧回包，不盖在新选择下面
        delete S.applied[key];   // 重新插到末尾＝最近使用（封顶时从最久没用的删起）
        S.applied[key] = seq;
        if (last === undefined && ++S.appliedN > APPLIED_MAX) {   // 新键才涨条数；超限一批删到 APPLIED_MAX − 32，免得每帧都删
          for (var oldKey in S.applied) { delete S.applied[oldKey]; if (--S.appliedN <= APPLIED_MAX - 32) break; }
        }
        // R01：detail 回包与当前意图（资产/周期）不符＝快切后的旧回包，整帧丢弃不落仓库
        if (section === "detail" && !detailIsCurrent(snap)) return false;
        if (section === "detail" && snap.data && snap.data.period) S.detail.period = snap.data.period; // 跟随挂载归一
        S.snaps[section] = snap;
        S.snapParams[section] = params || {};
        if (meta.locale && !S.ctxLocale) applyLocale(meta.locale);   // 上下文给过语言之后以它为准；没给过才按帧的
        if (meta.module) S.module = meta.module;
        if (meta.engine) S.engine = meta.engine;
        if (meta.sourceNames) S.sourceNames = meta.sourceNames;
        if (section === "settings" && snap.data && snap.data.config) {
          var cm = snap.data.config.market_color_mode;
          if (cm === "cn" || cm === "intl" || cm === "neutral") {   // neutral（LF-103）：中性色档同走回执驱动
            S.colorMode = cm;
            document.documentElement.dataset.colormode = cm;
          }
        }
        if (meta.module && meta.module.enabled === false) {
          // 模块关闭即清空且不再读（R04）；业务分节的陈旧帧一并作废，重开后只能靠新帧渲染
          cacheClear();
            ["market", "watch", "detail", "rail", "sparks", "calendar", "news", "alerts", "funds", "fundDetail", "dataCenter", "portfolio", "sectors", "sectorDetail"].forEach(function (k) {
            delete S.snaps[k];
          });
        } else if (snap.ok && snap.data) cachePut(localKey(section, params), snap);
        return true;
      }
      // R01：detail 回包与当前意图不一致（快切后的旧回包）→ 不渲染。
      // 回包周期 ≠ 意图周期时：意图周期已不可用（挂载归一，如宏观 intraday→obs）才接受；
      // 意图周期仍可用而回包是别的周期 = 同资产旧请求的迟到回包 → 丢弃。
      function detailIsCurrent(snap) {
        var d = snap && snap.data;
        if (!d || !d.instrument) return false;
        if (d.instrument.instrumentId !== S.detail.instrumentId) return false;
        if (String(d.period) === String(S.detail.period)) return true;
        var ps = Array.isArray(d.periods) ? d.periods : [];
        for (var i = 0; i < ps.length; i++) {
          if (String(ps[i].id) === String(S.detail.period)) return ps[i].available === false;
        }
        return false;
      }
      // R05：market / watch / calendar / detail 的回包只认「入参与当前意图一致」的。同一 key 的 seq 只管同一查询内部的先后；
      // 换了类目 / 排序 / 分组 / 窗口是另一个 key，旧请求的迟到回包若照收，就会在新选择下面渲染旧行。
      // detail 的入参带指标与对比：换了指标／对比，旧意图的迟到回包同样不落在新意图下面（R01 只看资产与周期，管不到这一维）。
      function intentIsCurrent(section, params) {
        if (section !== "market" && section !== "watch" && section !== "calendar" && section !== "detail" &&
            section !== "funds" && section !== "fundDetail" && section !== "dataCenter" && section !== "portfolio" &&
            section !== "sectors" && section !== "sectorDetail") return true;
        return localKey(section, params) === localKey(section, sectionParams(section));
      }
      // 意图变更时撤下旧意图的帧：回包到达前列表显示加载态，不拿旧类目 / 旧窗口的行充数
      function dropStaleIntent(section) {
        if (S.snaps[section] && !intentIsCurrent(section, S.snapParams[section])) delete S.snaps[section];
      }

      /* ---------- 桥 ---------- */
      function callTool(name, input) {
        return window.zcode.callTool(name, input);
      }
      async function fetchSection(section, params) {
        var p = params || {};
        // 回访秒开：本分节当前没有帧、而内存缓存里有同查询的 ok 帧（模块开启）→ 先绘缓存再走网络。
        // R04 的另一半：模块一旦关闭缓存已清空，这里读不到任何东西。
        if (S.module === null || S.module.enabled !== false) {
          if (S.snaps[section] == null) {
            var hit = S.cacheData[localKey(section, p)];
            if (hit) {
              var hitSeq = ++S.seq;
              if (reduceSnap(section, p, hitSeq, hit)) afterData(section);
            }
          }
        }
        var seq = ++S.seq;
        var snap;
        try {
          snap = parseRes(await callTool("market_snapshot", { section: section, params: p }));
        } catch (e) {
          // 桥调用本身失败：按错误帧入仓库（页面显示原因），不显示成「没有匹配资产」或永远的「加载中」
          snap = { ok: false, data: null, error: { code: "bridge" }, meta: {} };
        }
        var accepted = reduceSnap(section, p, seq, snap);
        if (accepted) afterData(section);
        return accepted;
      }
      // 预警页有日历类规则而日历快照还没拉：规则行的主体是事件标题（契约 §3.8），没进过日历页也要拉一次
      function alertsNeedsCalendar() {
        var a = S.snaps.alerts;
        return !S.snaps.calendar && !!(a && a.data && Array.isArray(a.data.rules) &&
          a.data.rules.some(function (r) { return r.type === "calendar_before"; }));
      }
      function afterData(section) {
        if (section === "sparks") { drawSparks(); return; }
        if (section === "calendar" && typeof S.ui.alertRefresh === "function") S.ui.alertRefresh();   // 事件预警弹层开着：弹层不在内容区、不随重渲，就地补填事件选项
        if (section === "alerts" && alertsNeedsCalendar()) void fetchSection("calendar", sectionParams("calendar"));
        if (section === "rail") { S.railClock = railClockData(); scheduleRailRefetch(); }
        if (section === "news") mergeNewsSnap();
        patchOrRender();
        if ((section === "market" || section === "watch") && S.visible) {
          maybeFetchSparks();
          sendVisibility(); // 可见行集合变了：续约上报让挂载对齐采集需求（契约 §6）
        }
      }
      // 可见分节（按页）
      function visibleSections() {
        if (S.curveOpen) return ["macro"];   // 曲线视图只依赖 macro 分节
        switch (S.page) {
          case "market": return listSections("market");
          case "watch": return listSections("watch");
          case "calendar": return ["calendar"];
          case "news": return ["news"];
          case "alerts": return ["alerts"];
          case "funds": return S.fund.id ? ["funds", "fundDetail"] : ["funds"];   // 详情视图开着：fundDetail 分节随行（契约增补 §3）
          case "sectors": return S.board.id ? ["sectors", "sectorDetail"] : ["sectors"];   // 板块页（V4）：下钻开着 sectorDetail 随行
          case "portfolio": return ["portfolio"];   // 资产页（契约增补 §3）：分节无入参，全量组合列表随帧
          case "dataCenter": return ["dataCenter"];
          case "settings": return ["settings", "alerts"];   // 设置页的预警静默/冷却读 alerts 分节
          case "diagnostics": return ["diagnostics"];
          default: return ["market"];
        }
      }
      function listSections(kind) {
        var arr = [kind];
        if (S.detail.instrumentId) arr.push("detail");
        if (S.layout === "wide") arr.push("rail");
        return arr;
      }
      function sectionParams(section) {
        if (section === "market") {
          return { category: S.market.category, sort: S.market.sort, limit: 50 };
        }
        if (section === "watch") {
          return { group: S.watch.group, sort: S.watch.sort, limit: 50 };
        }
        if (section === "detail") {
          var p = { instrumentId: S.detail.instrumentId, period: S.detail.period };
          var ind = activeIndicator();
          if (ind) p.indicators = [ind];
          if (S.detail.compare) p.compare = S.detail.compare;
          return p;
        }
        if (section === "funds") {
          // 入参白名单（契约增补 §3）：group/keyword/sort/offset/limit≤100
          var fp = { group: S.funds.group, sort: S.funds.sort, offset: S.funds.offset, limit: S.funds.limit };
          if (S.funds.keyword) fp.keyword = S.funds.keyword;
          return fp;
        }
        if (section === "fundDetail") {
          // queryKey 含 tab 与 range（契约增补 §3：queryKey 新维度 list/tab/…；V4 净值走势的窗切换）
          return { instrumentId: S.fund.id, tab: S.fund.tab, range: S.fund.navRange || "3m" };
        }
        if (section === "sectors") {
          // 入参白名单（契约增补 §3）：type 写死 industry（唯一在册源）、sort 枚举、limit≤100（引擎交全量）
          return { type: "industry", sort: S.board.sort, offset: 0, limit: 100 };
        }
        if (section === "sectorDetail") {
          // instrumentId 必填（sector:SINA:*）；成分分页上游无 total，下一页看 hasMore
          return { instrumentId: S.board.id, offset: S.board.offset, limit: S.board.limit };
        }
        if (section === "dataCenter") {
          // 入参白名单（契约增补 §3）：list 必填、date 缺省最近交易日、limit≤50
          var dp = { list: S.dc.list, offset: S.dc.offset, limit: S.dc.limit };
          if (S.dc.date) dp.date = S.dc.date;
          return dp;
        }
        if (section === "calendar") {
          // 视图翻窗后带显式窗口；缺省窗口由挂载按本地今天起 7 天取（契约 §1 入参表）
          return finite(S.cal.fromMs) && finite(S.cal.toMs) ? { fromMs: S.cal.fromMs, toMs: S.cal.toMs } : {};
        }
        if (section === "macro") return { scope: "curve" };
        return {};
      }
      function refreshVisible() {
        visibleSections().forEach(function (sec) { void fetchSection(sec, sectionParams(sec)); });
      }
      // onResourceUpdated：合并重拉（≥1s 节流）
      function scheduleMergedRefresh() {
        var now = Date.now();
        var wait = Math.max(0, MERGE_MS - (now - S.lastMergeAt));
        if (S.mergeTimer) return;
        S.mergeTimer = setTimeout(function () {
          S.mergeTimer = null;
          S.lastMergeAt = Date.now();
          refreshVisible();
        }, wait);
      }

      /* ---------- 动作（回执驱动：成功才让快照刷 UI，失败保留原值并提示） ---------- */
      var SETTINGS_ACTIONS = {
        "settings.update": true, "settings.reset": true, "provider.set": true,
        "credential.set": true, "credential.clear": true, "alert.settings": true,
        "watch.setChip": true, "instrument.custom.add": true, "instrument.custom.remove": true,
      };
      async function doAction(input) {
        var res;
        try { res = parseRes(await callTool("market_action", input)); }
        catch (e) { res = null; }
        if (!res) { showToast(errText({ code: "network" })); return null; }
        if (res.ok === false) {
          showToast(errText(res.error || {}));
          if (res.error && res.error.code === "conflict") void refreshVisible(); // 冲突：提示重读，不自动覆盖
          return res;
        }
        // 改配置的动作：无论当前在哪个页都要拉一次 settings（涨跌配色/Chip 等全局态从 settings 分节回读）
        void refreshVisible();
        if (SETTINGS_ACTIONS[input.action]) void fetchSection("settings", {});
        return res;
      }

      /* ---------- 主题适配（契约 §9） ---------- */
      function applyVariables(vars) {
        if (!vars || typeof vars !== "object") return;
        var rootStyle = document.documentElement.style;
        Object.keys(vars).forEach(function (k) {
          try { rootStyle.setProperty(k, String(vars[k])); } catch (e2) { /* 忽略非法项 */ }
        });
        var md = vars["--font-text-md-size"];
        if (md) rootStyle.setProperty("--ui-font-size", String(md));
      }
      // 页面语言：词典与文案随 S.locale 换，<html lang> 也要一起换——读屏按它选语音
      // fromContext＝语言来自宿主上下文：记下来，之后以它为准（挂载还没跟上时帧里的旧语言不把页面翻回去）
      function applyLocale(loc, fromContext) {
        S.locale = loc;
        if (fromContext) S.ctxLocale = loc;
        if (document.documentElement) document.documentElement.lang = loc;
      }
      function applyTheme(ctx) {
        if (ctx && ctx.theme) document.documentElement.dataset.theme = ctx.theme === "dark" ? "dark" : "light";
        // 宿主界面语言运行时可切（宿主文档 §16.11）：上下文带来新语言就立刻整页换（词典、<html lang>），不等重拉的帧
        if (ctx && ctx.locale && ctx.locale !== S.locale) applyLocale(ctx.locale, true);
        if (ctx && ctx.styles && ctx.styles.variables) applyVariables(ctx.styles.variables);
      }

      /* ---------- 布局（按视图内容宽度，ResizeObserver 量根节点） ---------- */
      var ro = null;
      function layoutOf(width) {
        if (width >= 1360) return "wide";
        if (width >= 720) return "mid";
        return "narrow";
      }
      function observeLayout() {
        if (typeof ResizeObserver === "function") {
          ro = new ResizeObserver(function (entries) {
            var w = entries && entries[0] && entries[0].contentRect ? entries[0].contentRect.width : document.body.clientWidth;
            applyLayout(w);
            refitCanvases();   // 同一布局档内盒子照样在变（拖侧栏、拖窗口高度）：档没换不重渲，已画的画布在这里按新尺寸重画
          });
          ro.observe(document.body);
        }
        // 换屏幕／页面缩放改的是像素比，盒子可能不变（ResizeObserver 不报）：按当前像素比挂一条分辨率媒体查询盯着
        watchPixelRatio();
        applyLayout(document.body.clientWidth);
      }
      function applyLayout(width) {
        var lay = layoutOf(width);
        if (lay === S.layout) { document.documentElement.dataset.layout = lay; return; }
        var wasWide = S.layout === "wide";
        S.layout = lay;
        document.documentElement.dataset.layout = lay;
        narrowMarks();
        // 布局档变化改变可见分节（wide 才有 rail）；进出 wide 时补拉/停拉
        if (S.booted && (lay === "wide" || wasWide)) void fetchSection("rail", {});
        patchOrRender(true);
        sendVisibility();
      }
      // <380 的列宽档（照冻结目标 HTML 的 max-width:380 断点，挂 data-narrow 属性由 CSS 生效）
      // 芯片行横向可滚：类目多、栏窄时放不下，选中的那枚要完整露出来（否则切到靠后的类目时它正被切在边上）。
      // 只滚芯片行自己，不动列表的纵向滚动；没有布局尺寸（夹具）时不滚。
      function revealSelectedChip() {
        var chips = $("mktContent") ? $("mktContent").querySelector(".chips") : null;
        var sel = chips && chips.querySelector(".sel");
        if (!sel) return;
        var cr = chips.getBoundingClientRect(), sr = sel.getBoundingClientRect();
        if (!cr.width || !sr.width) return;
        // 芯片行每次整渲都是新建的（从最左开始），只会出现「选中项在右边被切」这一种情况
        var over = sr.right - cr.right;
        if (over > 0.5) chips.scrollLeft = over;
      }
      function narrowMarks() {
        var narrow = S.layout === "narrow" && document.body.clientWidth <= 380;
        ["table-head", "asset-row", "pane-head", "statusbar", "breadth"].forEach(function (cls) {
          var nodes = document.querySelectorAll("." + cls);
          for (var i = 0; i < nodes.length; i++) {
            nodes[i].classList.toggle(cls + "-narrow", narrow && cls !== "breadth");
            if (cls === "breadth") nodes[i].classList.toggle("breadth-narrow", narrow);
          }
        });
      }

      /* ---------- 可见性（契约 §6：visibilityState + IntersectionObserver + ResizeObserver → view.visibility） ---------- */
      var io = null;
      function computeVisible() {
        return document.visibilityState === "visible" && S.intersecting;
      }
      function sendVisibility() {
        if (!S.booted) return;
        var vis = computeVisible();
        S.visible = vis;
        var input = { action: "view.visibility", visible: vis, page: S.page };
        if (vis) {
          S.lastVisAt = Date.now();
          if (S.detail.instrumentId) input.detail = { instrumentId: S.detail.instrumentId, period: S.detail.period };
          var rows = visibleRowIds();
          if (rows.length) input.rows = rows.slice(0, VIS_ROWS_MAX);
          if (S.page === "calendar" && finite(S.cal.fromMs) && finite(S.cal.toMs)) {
            input.calendar = { fromMs: S.cal.fromMs, toMs: S.cal.toMs };   // 日历窗口进入采集需求（契约 §4/§6）
          }
          if (S.page === "news") input.news = true;   // 资讯页登记 news.feed 需求（契约 §6）
          if (S.page === "funds") input.funds = true;   // 基金估值/净值采集需求（契约增补 §7 LK-11）
          if (S.page === "sectors") input.sectors = true;   // 板块列表采集需求（契约增补 §7 LK-11，V4）
          if (S.page === "dataCenter" && S.dc) input.dc = { list: S.dc.list };   // 数据中心当前列表的采集需求（契约增补 §7 LK-11）
        }
        void callTool("market_action", input).then(function () { /* 恒 ok，无需处理 */ }).catch(function () {});
      }
      function visibleRowIds() {
        var pane = $("mktContent").querySelector(".rows");
        var out = [];
        if (pane) {
          var kids = pane.children;
          for (var i = 0; i < kids.length && out.length < VIS_ROWS_MAX; i++) {
            var id = kids[i].getAttribute("data-instrument-id");
            if (id) out.push(id);
          }
        }
        return out;
      }
      function observeVisibility() {
        document.addEventListener("visibilitychange", function () { onVisChanged(); });
        if (typeof IntersectionObserver === "function") {
          io = new IntersectionObserver(function (entries) {
            var e0 = entries && entries[0];
            S.intersecting = !!(e0 && e0.isIntersecting);
            onVisChanged();
          }, { threshold: 0.01 });
          io.observe(document.body);
        }
      }
      function onVisChanged() {
        var vis = computeVisible();
        if (vis === S.visible) return;
        sendVisibility(); // 隐藏必报 visible:false；可见即续约
        if (vis) void refreshVisible();
      }
      // 30 秒tick：可见期续报 + peer 角色自拉（引擎无推送）
      setInterval(function () {
        if (!S.booted) return;
        var now = Date.now();
        if (S.visible && now - S.lastVisAt >= RENEW_MS - 500) sendVisibility();
        if (S.visible && S.engine && S.engine.role === "peer" && now - S.peerLastPull >= RENEW_MS - 500) {
          S.peerLastPull = now;
          refreshVisible();
        }
      }, 1000);

      /* ---------- toast ---------- */
      function showToast(msg) {
        var toast = $("mktToast");
        toast.textContent = msg;
        toast.classList.remove("hidden");
        if (S.ui.toastTimer) clearTimeout(S.ui.toastTimer);
        S.ui.toastTimer = setTimeout(function () { toast.classList.add("hidden"); }, 2200);
      }

      /* ---------- 弹层容器 ---------- */
      // 按 data-pkey 找控件：内容区、浮层、导航、头部工具栏（后两者在内容区之外）
      function byKey(key) {
        var sel = "[data-pkey=" + JSON.stringify(String(key)) + "]";
        return $("mktContent").querySelector(sel) || $("mktOverlay").querySelector(sel) ||
          ($("mktNav") ? $("mktNav").querySelector(sel) : null) || ($("mktHead") ? $("mktHead").querySelector(sel) : null);
      }
      // 记下打开对话框的控件：关闭时焦点还给它。菜单项都是先关菜单再执行，走到这里时焦点已经不在浮层里
      function rememberOpener() {
        var a = document.activeElement;
        if (a && a.getAttribute && a.getAttribute("data-pkey")) S.ui.opener = a.getAttribute("data-pkey");
      }
      // 只收浮层、不动焦点：马上要开另一个浮层时用（那个浮层会重新登记入口）
      function dismissOverlays() {
        clear($("mktOverlay"));
        S.ui.menu = null;
        S.ui.dialog = null;
        S.ui.alertRefresh = null;
        pruneNotes();
      }
      function closeOverlays() {
        dismissOverlays();
        // 焦点还给入口：浮层一清，焦点本来会掉回页面开头，下一个 Tab 只能从头走（R26 键盘焦点）
        var opener = S.ui.opener;
        S.ui.opener = null;
        if (opener) { var back = byKey(opener); if (back && back.focus) back.focus(); }
      }
      function openDialog(title, bodyEl) {
        rememberOpener();   // 记下入口（从菜单项打开时，菜单已先关、焦点已回到菜单的锚点）
        // 这里不走 closeOverlays()：bodyEl 里禁用控件的说明锚点在挂进弹层前还查不到引用，先 prune 会把它们误清成悬空引用
        clear($("mktOverlay"));
        S.ui.menu = null;
        S.ui.dialog = title;
        var wrap = el("div", "modal");
        wrap.setAttribute("data-modal", "");
        var dlg = el("div", "dialog");
        dlg.setAttribute("role", "dialog");
        dlg.setAttribute("aria-modal", "true");
        dlg.setAttribute("aria-label", title);
        var head = el("div", "flex");
        head.appendChild(el("h2", "grow", title));
        var x = iconBtn("close", t("close"), "close");
        x.addEventListener("click", closeOverlays);
        head.appendChild(x);
        dlg.appendChild(head);
        dlg.appendChild(bodyEl);
        wrap.appendChild(dlg);
        wrap.addEventListener("click", function (ev) { if (ev.target === wrap) closeOverlays(); });
        $("mktOverlay").appendChild(wrap);
        pruneNotes();   // 弹层挂好之后再清没人引用的说明
        return dlg;
      }
      function openMenu(anchor, items) {
        dismissOverlays();   // 不还焦点：新菜单马上登记自己的入口
        S.ui.opener = anchor && anchor.getAttribute && anchor.getAttribute("data-pkey") ? anchor.getAttribute("data-pkey") : null;
        var menu = el("div", "menu");
        menu.setAttribute("role", "menu");
        items.forEach(function (it) {
          if (!it) return;
          var b = el("button", null, it.label);
          b.setAttribute("type", "button");
          b.setAttribute("role", "menuitem");
          b.setAttribute("data-pkey", "menu:" + it.label);   // 菜单项按文案定位（同一菜单内文案唯一）
          if (it.disabled) disableWithReason(b, it.reason, "menu-" + (++S.ui.noteSeq));   // 禁用项带原因（title + 读屏）
          else b.addEventListener("click", function () { closeOverlays(); it.run(); });
          menu.appendChild(b);
        });
        $("mktOverlay").appendChild(menu);
        S.ui.menu = menu;
        var rect = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: 10, bottom: 10, right: 60, top: 0 };
        // 菜单留在视口里：锚点贴右缘时向左收，贴底缘时改到锚点上方（窄栏 360px 下「更多」就在右下角，
        // 不收就有一半在屏幕外、被 body 的 overflow:hidden 裁掉点不到）
        var vw = document.body.clientWidth || 0, vh = document.body.clientHeight || 0;
        var mw = menu.clientWidth || 0, mh = menu.clientHeight || 0;
        var left = Math.max(6, rect.left);
        if (vw && mw) left = Math.max(6, Math.min(left, vw - mw - 6));
        var top = rect.bottom + 4;
        if (vh && mh && top + mh > vh - 6) top = Math.max(6, rect.top - mh - 4);
        menu.style.left = left + "px";
        menu.style.top = top + "px";
        return menu;
      }

      /* ---------- 渲染分派（结构签名变化才全渲，数据刷新走 keyed patch —— R10） ---------- */
      function structSig() {
        var d = S.snaps.detail, inst = d && d.data && d.data.instrument ? d.data.instrument.instrumentId : "";
        var mk = S.snaps.market, wk = S.snaps.watch;
        var mItems = mk && mk.data && mk.data.items ? mk.data.items.length : -1;
        var wItems = wk && wk.data && wk.data.items ? wk.data.items.length : -1;
        var off = S.module && S.module.enabled === false ? 1 : 0;
        var mOk = mk ? (mk.ok ? 1 : 0) : -1;
        var wOk = wk ? (wk.ok ? 1 : 0) : -1;
        var macOk = S.snaps.macro ? (S.snaps.macro.ok ? 1 : 0) : -1;
        return [S.page, S.layout, S.locale, S.market.category, S.market.sort, S.market.mode, S.watch.mode,   // 语言变了也算结构变：整页重渲，不留半页旧语言
          S.watch.group, S.watch.sort, S.watch.manage,
          S.detail.period, S.detail.indicator, S.detail.sub, S.detail.zoom, S.detail.pan, inst, S.detail.compare || "",
          S.curveOpen ? 1 : 0, macOk,
          mItems, wItems, off, mOk, wOk].join("|");
      }
      function patchOrRender(force) {
        // 工作区两页走 keyed patch；其余页（设置/诊断/日历/资讯/预警/关闭态）整页重渲
        // （设置页输入由 restoreUI 按 data-pkey 恢复焦点/值/光标）
        if (force || (S.page !== "market" && S.page !== "watch" && S.page !== "funds") || structSig() !== S.lastSig) {
          render();
          return;
        }
        patch();
      }
      // 输入法组合期间不整页重渲：换掉正在组合的输入框会打断组合（中文/日文输到一半被清掉）。
      // 组合结束后补渲一次；焦点已离开组合中的控件就视为组合已结束（个别输入法漏发 compositionend 也不至于卡住）。
      var composingEl = null;
      function isComposing() {
        return !!(composingEl && document.activeElement === composingEl);
      }
      function render() {
        if (isComposing()) { S.renderDeferred = true; return; }
        S.renderDeferred = false;
        S.lastSig = structSig();
        renderHeader();   // 标题/工具栏随 locale 重渲（meta.locale 以快照为准）
        renderNav();
        var ui = grabUI();
        var content = $("mktContent");
        clear(content);
        if (!S.booted) {
          content.appendChild(el("div", "empty", t("boot")));
          return;
        }
        // 模块关闭：业务页整屏关闭态 + 启用入口（settings/diagnostics 照常可用，契约 §1 硬规则 1）
        if (S.module && S.module.enabled === false &&
            ["market", "watch", "calendar", "news", "alerts", "funds", "sectors", "portfolio", "dataCenter"].indexOf(S.page) >= 0) {
          var closed = el("div", "empty");
          closed.appendChild(el("div", null, t("enabledOff")));
          var open = el("button", "outline", t("openSettings"));
          open.setAttribute("type", "button");
          pkey(open, "open-settings");
          open.style.marginTop = "10px";
          open.addEventListener("click", function () { gotoSecondary("settings"); });
          closed.appendChild(open);
          content.appendChild(closed);
          updateStatusbar();
          updateBanner();
          return;
        }
        if (S.curveOpen && S.page === "market") renderCurve(content);
        else if (S.page === "market" || S.page === "watch") renderWorkspace(content);
        else if (S.page === "funds") renderFunds(content);
        else if (S.page === "sectors") renderBoards(content);
        else if (S.page === "portfolio") renderPortfolio(content);
        else if (S.page === "dataCenter") renderDataCenter(content);
        else if (S.page === "settings") renderSettings(content);
        else if (S.page === "diagnostics") renderDiagnostics(content);
        else if (S.page === "calendar") renderCalendar(content);
        else if (S.page === "news") renderNews(content);
        else if (S.page === "alerts") renderAlerts(content);
        restoreUI(ui);
        narrowMarks();
        revealSelectedChip();
        pruneNotes();
        updateStatusbar();
        updateBanner();
      }
      function patch() {
        if (S.page === "market" || S.page === "watch") {
          patchWorkspace();
        } else if (S.page === "funds") {
          patchFunds();   // 基金页同样走 keyed patch：行按 instrumentId 复用节点（R10）
        }
        pruneNotes();
        updateStatusbar();
        updateBanner();
      }
      // 刷新前记录输入焦点/选中/滚动（R10）；恢复发生在每次 render 尾部
      function grabUI() {
        var ui = { scroll: [], active: null };
        var keys = ["list-pane", "detail", "right-rail", "page"];
        keys.forEach(function (cls) {
          var nodes = $("mktContent").querySelectorAll("." + cls);
          for (var i = 0; i < nodes.length; i++) {
            ui.scroll.push({ cls: cls, i: i, top: nodes[i].scrollTop });
          }
        });
        // 列表真正滚到哪，另外记一份：窄栏里滚的是整个 .shell（列表栏自己不滚），进详情后列表收起、容器不再可滚，
        // 位置自己留不住。只读列表还显示着的那一份（详情态读到的 0 不是真的）
        var sh = $("mktContent").querySelector("[data-shell]");
        if (sh && !sh.classList.contains("show-detail")) {
          var lp = sh.querySelector(".list-pane");
          S.listTop = Math.max(sh.scrollTop || 0, lp ? lp.scrollTop || 0 : 0);
        }
        var dlg = $("mktOverlay").querySelector(".dialog .results");
        if (dlg) ui.scroll.push({ cls: "__results", i: 0, top: dlg.scrollTop });
        var act = document.activeElement;
        if (act && act.getAttribute && act.getAttribute("data-pkey")) {
          ui.active = {
            key: act.getAttribute("data-pkey"),
            start: act.selectionStart, end: act.selectionEnd,
            value: act.value
          };
        }
        return ui;
      }
      function restoreUI(ui) {
        if (!ui) return;
        ui.scroll.forEach(function (sc) {
          var node = null;
          if (sc.cls === "__results") node = $("mktOverlay").querySelector(".dialog .results");
          else {
            var nodes = $("mktContent").querySelectorAll("." + sc.cls);
            node = nodes[sc.i] || null;
          }
          if (node) node.scrollTop = sc.top;
        });
        // 窄栏回到列表：滚动容器是整个 .shell，把记住的列表位置放回去（上面的 keyed 恢复只认 .list-pane）
        if (S.layout === "narrow" && S.listTop > 0 && !narrowDetailOpen()) {
          var shell = $("mktContent").querySelector("[data-shell]");
          if (shell) shell.scrollTop = S.listTop;
        }
        if (ui.active) {
          // 键里可能带引号/反斜杠（条目 id 由数据源给）：按字符串字面量转义，选择器不会因语法错误让整次恢复抛错
          var node = byKey(ui.active.key);
          if (node && node.focus) {
            if (node.disabled === true) {   // 焦点所在控件重渲后变禁用（如缩放到头）：焦点落到主图，不丢回 body
              var fb = $("mktContent").querySelector('[data-pkey="chart"]');
              if (fb && fb.focus) fb.focus();
              return;
            }
            if (ui.active.value !== undefined && node.value !== undefined) node.value = ui.active.value;
            node.focus();
            if (node.setSelectionRange && ui.active.start != null) {
              try { node.setSelectionRange(ui.active.start, ui.active.end == null ? ui.active.start : ui.active.end); } catch (e) { /* 非文本框 */ }
            }
          }
        }
      }

      /* ---------- 板块域＋净值曲线词条（LK-07/12，V4；中英键集对齐） ----------
         码先过词典再上屏（底契约 §7.19）：词典没有的码照原样显示，不吞、不猜、不出空位。
         本分片只做「向既有词典并入新键」，不改 15-i18n 的任何既有词条（共享文件零改动）。 */
      mergeDict(L.zh, {
        nav_sectors: "板块", boardTitle: "板块",
        boardSearchPh: "搜索板块名称", boardSortLabel: "排序",
        sortBoard_default: "默认排序", sortBoard_change_desc: "涨跌幅在前",
        boardWatched: "我的关注", boardWatchEmpty: "暂无关注板块（列表行上「加关注」即可添加）",
        boardWatch: "加关注", boardUnwatch: "取消关注",
        boardEmpty: "暂无板块数据", boardNoSrc: "板块数据源未开启：到 设置 → 数据源 开启「新浪板块」后可用",
        boardGoSettings: "去设置", boardFilterNone: "没有匹配的板块",
        boardLeader: "领涨股", boardMembers: "成分股", boardAsOf: "截至 @1",
        boardColName: "名称", boardColCode: "代码", boardColPrice: "现价", boardColChange: "涨跌幅",
        boardColTurnover: "换手", boardColWeight: "权重",
        boardLoadedRows: "已加载 @1 行", boardMembersEmpty: "暂无成分股数据", boardMembersNoSrc: "成分数据源未开启",
        boardDetailMissing: "板块详情不存在或已下架，请返回列表重试",
        boardOpenDetail: "查看个股详情", boardAddWatchRow: "加自选", boardAlertRow: "预警",
        fdChart: "净值走势", fdChartGap: "缺口 @1 处", fdChartFromTo: "@1 ~ @2",
        fdRange3m: "近3月", fdRange1y: "近1年", fdRange3y: "近3年",
        fdHistTable: "历史表", fdHistShow: "展开历史表", fdHistHide: "收起历史表",
      });
      mergeDict(L.en, {
        nav_sectors: "Boards", boardTitle: "Boards",
        boardSearchPh: "Search boards", boardSortLabel: "Sort",
        sortBoard_default: "Default order", sortBoard_change_desc: "Top gainers first",
        boardWatched: "My watchlist", boardWatchEmpty: "No boards watched yet (use Follow on a row)",
        boardWatch: "Follow", boardUnwatch: "Unfollow",
        boardEmpty: "No sector data yet", boardNoSrc: "Sector data source is off: enable Sina Boards in Settings → Data sources",
        boardGoSettings: "Open settings", boardFilterNone: "No matching boards",
        boardLeader: "Top gainer", boardMembers: "Members", boardAsOf: "As of @1",
        boardColName: "Name", boardColCode: "Code", boardColPrice: "Price", boardColChange: "Change",
        boardColTurnover: "Turnover", boardColWeight: "Weight",
        boardLoadedRows: "@1 rows loaded", boardMembersEmpty: "No member data yet", boardMembersNoSrc: "Member data source is off",
        boardDetailMissing: "This board is gone; go back and retry",
        boardOpenDetail: "Open instrument detail", boardAddWatchRow: "Watch", boardAlertRow: "Alert",
        fdChart: "NAV trend", fdChartGap: "@1 gap(s)", fdChartFromTo: "@1 ~ @2",
        fdRange3m: "3M", fdRange1y: "1Y", fdRange3y: "3Y",
        fdHistTable: "Table", fdHistShow: "Show table", fdHistHide: "Hide table",
      });
      /* ---------- 基金 / 数据中心域词条（LK-07/12；中英键集对齐） ----------
         码先过词典再上屏（底契约 §7.19）：词典没有的码照原样显示，不吞、不猜、不出空位。
         本分片只做「向既有词典并入新键」，不改 15-i18n 的任何既有词条（共享文件零改动）。 */
      function mergeDict(dst, extra) {
        Object.keys(extra).forEach(function (k) { if (dst[k] === undefined) dst[k] = extra[k]; });
      }
      mergeDict(L.zh, {
        nav_funds: "基金", nav_dataCenter: "数据中心",
        fundsTitle: "基金", dcTitle: "数据中心",
        fundSearchPh: "搜索代码或名称", fundSortLabel: "排序",
        fundEmpty: "还没有基金。用上方搜索添加，或在自选里收藏。",
        fColAsset: "基金 / 代码", fColNav: "净值 / 万份收益", fColEst: "估值 / 今日",
        fundNavUnit: "单位净值", fundNavAcc: "累计净值", fundPer10k: "万份收益", fund7d: "七日年化",
        fundNavAt: "净值 @1", fundPubAt: "披露 @1", fundEstClosed: "估值未开放",
        fundEstAt: "估值 @1", fundEstBase: "基准净值日 @1",
        fundMMFNote: "货币基金按万份收益与七日年化披露，无单位净值",
        fundMasked: "已遮蔽", fundToday: "今日 @1",
        sortFund_manual: "手动排序", sortFund_nav_date: "按净值日期", sortFund_estimate_change_desc: "估值涨幅在前",
        sortFund_estimate_change_asc: "估值跌幅在前", sortFund_amount_desc: "持有金额在前", sortFund_profit_desc: "今日收益在前",
        sortFund_name: "按名称排序",
        fundSortOffPrivacy: "隐私模式已开启：份额、金额与盈亏已遮蔽",
        fundSortOffNA: "暂无份额与盈亏数据（来自账本，尚未建立）",
        fdHoldTab: "持仓", fdProfTab: "档案", fdHist: "净值历史",
        fdHistEmpty: "暂无净值历史", fdHoldEmpty: "本期无持仓披露", fdProfEmpty: "暂无档案披露",
        fdHoldNote: "报告期快照 · 非实时", fdCoverage: "权重覆盖", fdAsOf: "披露期",
        fdNeedUpdate: "此功能需更新插件后可用",
        fdP_name: "名称", fdP_code: "代码", fdP_weight: "占净值比",
        dcList_lhb: "龙虎榜", dcList_dazong: "大宗交易", dcList_rzrq: "融资融券", dcList_gaoguan: "高管持股",
        dcList_xingu: "新股", dcList_zengfa: "增发", dcList_peigu: "配股", dcList_report: "财报",
        dcListClosed: "该列表数据源未开放",
        dcDate: "日期", dcDateNeed: "请先选择日期（必填，缺省为最近交易日）",
        dcEmpty: "该日期暂无披露记录（这是数据，不是错误）",
        dcPrev: "上一页", dcNext: "下一页", dcPageInfo: "第 @1 / @2 页 · @3 条", dcTotalN: "@1 条", dcTotalOne: "1 条",
        dcFirstPage: "已是第一页", dcLastPage: "已是最后一页",
        // 数据中心列头：键取快照 rows 字段名（本期来自冒烟实证的上游投影字段）；缺词条的字段名原样显示
        /* A6b 真机轮：服务层 09-disclosure 已把行键归一成 camelCase 契约键（SVC_DC_ROW_MAP），
         * 列名按契约键查词典——此前按 UPPER_SNAKE 上游键写词条，真机上全部落空显英文键名。 */
        dcf_code: "代码", dcf_market: "市场", dcf_name: "名称", dcf_date: "交易日",
        dcf_close: "收盘价", dcf_changeRate: "涨跌幅", dcf_turnoverRate: "换手率", dcf_freeCap: "自由流通市值",
        dcf_dealAmt: "龙虎榜成交额", dcf_buyAmt: "龙虎榜买入", dcf_sellAmt: "龙虎榜卖出",
        dcf_netAmt: "龙虎榜净额", dcf_dealRatio: "成交额占比", dcf_reason: "上榜原因",
        dcf_buySeat: "买方席位", dcf_sellSeat: "卖方席位",
        dcf_type: "证券类型", dcf_price: "成交价", dcf_volume: "成交量", dcf_amount: "成交额",
        dcf_premiumRatio: "溢价率", dcf_buyer: "买方营业部", dcf_seller: "卖方营业部",
      });
      mergeDict(L.en, {
        nav_funds: "Funds", nav_dataCenter: "Data Center",
        fundsTitle: "Funds", dcTitle: "Data Center",
        fundSearchPh: "Search code or name", fundSortLabel: "Sort",
        fundEmpty: "No funds yet. Search above, or star one in your watchlist.",
        fColAsset: "Fund / Code", fColNav: "NAV / 10k yield", fColEst: "Estimate / Today",
        fundNavUnit: "Unit NAV", fundNavAcc: "Accumulated NAV", fundPer10k: "10k yield", fund7d: "7-day annualized",
        fundNavAt: "NAV @1", fundPubAt: "published @1", fundEstClosed: "Estimate unavailable",
        fundEstAt: "est. @1", fundEstBase: "NAV base @1",
        fundMMFNote: "Money-market funds publish per-10k yield and 7-day annualized; no unit NAV",
        fundMasked: "masked", fundToday: "Today @1",
        sortFund_manual: "Manual order", sortFund_nav_date: "By NAV date", sortFund_estimate_change_desc: "Estimate gain first",
        sortFund_estimate_change_asc: "Estimate loss first", sortFund_amount_desc: "Holding amount first", sortFund_profit_desc: "Today's profit first",
        sortFund_name: "By name",
        fundSortOffPrivacy: "Privacy mode is on: shares, amounts and P/L are masked",
        fundSortOffNA: "No ledger amounts yet",
        fdHoldTab: "Holdings", fdProfTab: "Profile", fdHist: "NAV history",
        fdHistEmpty: "No NAV history yet", fdHoldEmpty: "No holdings disclosed for this period", fdProfEmpty: "No profile disclosed yet",
        fdHoldNote: "Reporting-period snapshot · not live", fdCoverage: "Weight coverage", fdAsOf: "As of",
        fdNeedUpdate: "This feature needs a plugin update",
        fdP_name: "Name", fdP_code: "Code", fdP_weight: "Weight",
        dcList_lhb: "Top list", dcList_dazong: "Block trades", dcList_rzrq: "Margin ledger", dcList_gaoguan: "Insider holdings",
        dcList_xingu: "IPO", dcList_zengfa: "Seasoned offering", dcList_peigu: "Rights issue", dcList_report: "Reports",
        dcListClosed: "This list has no data source yet",
        dcDate: "Date", dcDateNeed: "Pick a date first (required; defaults to the latest trading day)",
        dcEmpty: "No disclosures for this date (this is data, not an error)",
        dcPrev: "Previous page", dcNext: "Next page", dcPageInfo: "Page @1 / @2 · @3 items", dcTotalN: "@1 items", dcTotalOne: "1 item",
        dcFirstPage: "Already on the first page", dcLastPage: "Already on the last page",
        dcf_code: "Code", dcf_market: "Market", dcf_name: "Name", dcf_date: "Trade date",
        dcf_close: "Close", dcf_changeRate: "Change", dcf_turnoverRate: "Turnover", dcf_freeCap: "Free-float cap",
        dcf_dealAmt: "Top-list amount", dcf_buyAmt: "Top-list buy", dcf_sellAmt: "Top-list sell",
        dcf_netAmt: "Top-list net", dcf_dealRatio: "Deal share", dcf_reason: "Reason",
        dcf_buySeat: "Buy seats", dcf_sellSeat: "Sell seats",
        dcf_type: "Security type", dcf_price: "Deal price", dcf_volume: "Volume", dcf_amount: "Deal amount",
        dcf_premiumRatio: "Premium", dcf_buyer: "Buyer branch", dcf_seller: "Seller branch",
      });

      /* ---------- 资产域词条（LK-07/08/09/10；中英键集对齐） ----------
         码先过词典再上屏（底契约 §7.19）：词典没有的码照原样显示，不吞、不猜、不出空位。
         错误码取值逐一照挂载 extension-market.cjs（portfolio/ledger 动作）与引擎 core/10-ledger
         （invalid-input 的 detail、insufficient-position、ledger-scope）的实际值收录。
         本分片只做「向既有词典并入新键」，不改 15-i18n 的任何既有词条（共享文件零改动）。 */
      mergeDict(L.zh, {
        nav_portfolio: "资产",
        pfTitle: "资产",
        pfNew: "新建组合", pfCreateTitle: "新建组合", pfNamePh: "组合名称（1–24 字）", pfBaseCur: "基准币种",
        pfCreated: "组合已创建",
        pfEmpty: "还没有组合。新建一个开始记账。",
        pfPrivacyToggleOn: "隐私：已开", pfPrivacyToggleOff: "隐私：关",
        pfPrivacyNote: "隐私模式已开启：金额已遮蔽（仅遮挡显示，不是加密）",
        pfCorrupt: "账本文件损坏，已只读隔离（原文件已留证）。可从备份 portfolio-v1.json.bak 或导出文件重建。",
        pfWac: "移动加权平均",
        pfCounts: "持仓 @1 · 流水 @2 · 待确认 @3",
        pfCost: "成本", pfMv: "市值", pfUnreal: "未实现", pfRealizedTotal: "已实现合计",
        pfCov_partial: "部分可估值", pfCov_full: "可估值",
        pfMiss_price: "缺最新净值或价格", pfMiss_fx: "缺汇率",
        pfNewTx: "记一笔", pfRename: "重命名组合", pfRemove: "删除组合",
        pfRemoveAsk: "删除组合「@1」？组合与其全部流水一并删除。",
        pfRemoveBak: "删除前会把整个账本备份到 portfolio-v1.json.bak（覆盖式单份）。",
        pfConfirmRemove: "我确认删除",
        pfTxTitle: "记一笔",
        pfFType: "类型", pfFInst: "标的 ID", pfFInstPh: "如 fund:CN:000001", pfFQty: "数量", pfFPrice: "单价",
        pfFGross: "毛额", pfFFee: "费用", pfFCur: "币种", pfFDate: "日期",
        pfPreview: "预览", pfConfirmTx: "确认入账", pfNeedPreview: "先预览，确认影响后再入账",
        pfSaving: "正在处理…", pfTxSaved: "已入账",
        pfSumHead: "@1 · @2", pfImpactQty: "份额", pfImpactCost: "成本", pfImpactRealized: "已实现", pfImpactCash: "现金",
        pfTx_OPENING: "期初建仓", pfTx_BUY: "买入", pfTx_SELL: "卖出", pfTx_SUBSCRIBE: "申购", pfTx_REDEEM: "赎回",
        pfTx_DIVIDEND_CASH: "现金分红", pfTx_DIVIDEND_REINVEST: "红利再投", pfTx_SPLIT: "拆合股", pfTx_FEE: "费用",
        pfTx_ADJUST: "调整", pfTx_REVERSAL: "冲正",
        pfTx_PENDING: "待确认", pfTx_CONFIRMED: "已确认",
        pfHoldTitle: "持仓", pfPosLater: "持仓明细随估值块批次提供（当前挂载未投持仓聚合之外的字段）",
        pfPosEmpty: "没有在持仓位",
        pfColAsset: "标的", pfColQty: "数量", pfColAvg: "成本单价", pfColMv: "市值", pfColUnreal: "未实现", pfColCov: "覆盖率",
        pfTxsTitle: "流水", pfTxsEmpty: "还没有流水", pfTxsMasked: "隐私模式已开启：流水明细已遮蔽",
        pfImpTitle: "导入流水（JSON）", pfImpSummary: "有效 @1 · 拒绝 @2 · 重复 @3", pfImpSanitized: "消毒 @1 处",
        pfImpDoneN: "已导入 @1 笔", pfImpRejected: "有被拒绝的行，修正后再导入",
        pfExpTitle: "导出流水", pfPrivacyExportAsk: "隐私模式已开启：导出的是明文金额，确认继续？",
        pfExpConfirm: "确认导出明文金额",
        // 错误码 → 人话（码值照挂载/引擎实际回执；没收录的原样显示）
        "err_privacy-locked": "隐私模式已开启：导出明文金额需确认",
        "err_insufficient-position": "持仓不足，交易被拒绝",
        "errd_insufficient-position_quantity": "卖出/赎回数量超过当前持有",
        "errd_unsupported_ledger-scope": "账本暂不支持这类资产（仅股票/ETF/场外基金与现金事件）",
        "errd_unsupported_type": "不支持的交易类型",
        "err_ledger-write-failed": "账本写入失败，内容未保存",
        err_corrupt: "账本文件损坏，已只读隔离",
        "errd_corrupt_replay": "流水回放未通过",
        "errd_invalid-input_portfolios-max": "组合数量已达上限（20）",
        "errd_invalid-input_name": "名称无效或与现有组合重名",
        "errd_invalid-input_portfolioId": "组合不存在或已删除",
        "errd_invalid-input_confirm": "缺少确认参数",
        "errd_invalid-input_token-expired": "预览令牌已过期，请重新预览",
        "errd_invalid-input_too-large": "导入内容超过 256KB 上限",
        "errd_invalid-input_csv-header": "CSV 缺关键列表头（type/tradeDate/currency/createdAt）",
        "errd_invalid-input_credentials-not-allowed": "内容含凭据类字段，已拒绝",
        "errd_invalid-input_too-many-transactions": "超出单组合流水上限，整批未导入",
        "errd_invalid-input_json": "JSON 无法解析", "errd_invalid-input_csv": "CSV 无法解析",
        "errd_invalid-input_tx": "交易内容未通过校验",
        "errd_invalid-input_decimal": "数量/金额需为非负十进制数",
        "errd_invalid-input_instrumentId": "标的 ID 形态不对（如 fund:CN:000001）",
        "errd_invalid-input_format": "导出格式无效",
        "errd_invalid-input_on": "开关值无效",
      });
      mergeDict(L.en, {
        nav_portfolio: "Assets",
        pfTitle: "Assets",
        pfNew: "New portfolio", pfCreateTitle: "New portfolio", pfNamePh: "Portfolio name (1–24 chars)", pfBaseCur: "Base currency",
        pfCreated: "Portfolio created",
        pfEmpty: "No portfolios yet. Create one to start bookkeeping.",
        pfPrivacyToggleOn: "Privacy: on", pfPrivacyToggleOff: "Privacy: off",
        pfPrivacyNote: "Privacy mode is on: amounts are masked (display only, not encryption)",
        pfCorrupt: "Ledger file is corrupt and quarantined read-only (original kept as evidence). Rebuild from portfolio-v1.json.bak or an export.",
        pfWac: "weighted-average cost",
        pfCounts: "Positions @1 · txs @2 · pending @3",
        pfCost: "Cost", pfMv: "Mkt value", pfUnreal: "Unrealized", pfRealizedTotal: "Realized total",
        pfCov_partial: "Partially valued", pfCov_full: "Fully valued",
        pfMiss_price: "missing latest NAV or price", pfMiss_fx: "missing FX rate",
        pfNewTx: "New transaction", pfRename: "Rename portfolio", pfRemove: "Delete portfolio",
        pfRemoveAsk: "Delete portfolio “@1”? Its transactions go too.",
        pfRemoveBak: "A full ledger backup is written to portfolio-v1.json.bak first (single copy, overwritten).",
        pfConfirmRemove: "I confirm deletion",
        pfTxTitle: "New transaction",
        pfFType: "Type", pfFInst: "Instrument ID", pfFInstPh: "e.g. fund:CN:000001", pfFQty: "Quantity", pfFPrice: "Unit price",
        pfFGross: "Gross amount", pfFFee: "Fee", pfFCur: "Currency", pfFDate: "Date",
        pfPreview: "Preview", pfConfirmTx: "Confirm & book", pfNeedPreview: "Preview first; book after checking the impact",
        pfSaving: "Working…", pfTxSaved: "Booked",
        pfSumHead: "@1 · @2", pfImpactQty: "Shares", pfImpactCost: "Cost", pfImpactRealized: "Realized", pfImpactCash: "Cash",
        pfTx_OPENING: "Opening", pfTx_BUY: "Buy", pfTx_SELL: "Sell", pfTx_SUBSCRIBE: "Subscribe", pfTx_REDEEM: "Redeem",
        pfTx_DIVIDEND_CASH: "Cash dividend", pfTx_DIVIDEND_REINVEST: "Reinvest dividend", pfTx_SPLIT: "Split", pfTx_FEE: "Fee",
        pfTx_ADJUST: "Adjust", pfTx_REVERSAL: "Reversal",
        pfTx_PENDING: "Pending", pfTx_CONFIRMED: "Confirmed",
        pfHoldTitle: "Positions", pfPosLater: "Per-position detail arrives with the valuation block batch (current mount ships aggregates only)",
        pfPosEmpty: "No open positions",
        pfColAsset: "Instrument", pfColQty: "Quantity", pfColAvg: "Avg cost", pfColMv: "Mkt value", pfColUnreal: "Unrealized", pfColCov: "Coverage",
        pfTxsTitle: "Transactions", pfTxsEmpty: "No transactions yet", pfTxsMasked: "Privacy mode is on: transaction details are masked",
        pfImpTitle: "Import transactions (JSON)", pfImpSummary: "valid @1 · rejected @2 · duplicates @3", pfImpSanitized: "sanitized @1",
        pfImpDoneN: "Imported @1 transactions", pfImpRejected: "Some rows were rejected; fix them before importing",
        pfExpTitle: "Export transactions", pfPrivacyExportAsk: "Privacy mode is on: the export contains amounts in clear text. Continue?",
        pfExpConfirm: "Export clear-text amounts",
        // Error codes → words (values mirror the mount/engine receipts; unknown codes stay as-is)
        "err_privacy-locked": "Privacy mode is on: confirm to export amounts in clear text",
        "err_insufficient-position": "Not enough position; transaction rejected",
        "errd_insufficient-position_quantity": "Sell/redeem quantity exceeds the current holding",
        "errd_unsupported_ledger-scope": "The ledger does not support this asset class yet (equity/ETF/fund and cash events only)",
        "errd_unsupported_type": "Transaction type not supported",
        "err_ledger-write-failed": "Failed to write the ledger; nothing was saved",
        err_corrupt: "Ledger file corrupt; quarantined read-only",
        "errd_corrupt_replay": "Transaction replay failed",
        "errd_invalid-input_portfolios-max": "Portfolio limit (20) reached",
        "errd_invalid-input_name": "Name invalid or already in use",
        "errd_invalid-input_portfolioId": "Portfolio missing or deleted",
        "errd_invalid-input_confirm": "Missing confirmation",
        "errd_invalid-input_token-expired": "Preview token expired; preview again",
        "errd_invalid-input_too-large": "Import is larger than the 256 KB limit",
        "errd_invalid-input_csv-header": "CSV header misses required columns (type/tradeDate/currency/createdAt)",
        "errd_invalid-input_credentials-not-allowed": "Credential-like fields found; refused",
        "errd_invalid-input_too-many-transactions": "Per-portfolio transaction cap exceeded; nothing imported",
        "errd_invalid-input_json": "JSON cannot be parsed", "errd_invalid-input_csv": "CSV cannot be parsed",
        "errd_invalid-input_tx": "Transaction failed validation",
        "errd_invalid-input_decimal": "Quantity/amount must be a non-negative decimal",
        "errd_invalid-input_instrumentId": "Instrument ID malformed (e.g. fund:CN:000001)",
        "errd_invalid-input_format": "Export format invalid",
        "errd_invalid-input_on": "Toggle value invalid",
      });
      /* ---------- 头部 / 导航 ---------- */
      // LK-12：旧 5 页不动 + 新页增 funds/sectors/portfolio/dataCenter；行情族（市场/自选/基金/板块/资产/数据中心）
      // 在前（sectors 插 funds 后，V4）——资讯族（日历/资讯/预警）成组在后——预警保持末位（导航键盘 End/左绕的既有语义不变）
      var PAGES = ["market", "watch", "funds", "sectors", "portfolio", "dataCenter", "calendar", "news", "alerts"];
      function renderHeader() {
        clear($("mktBrand"));
        $("mktBrand").appendChild(svgIcon("brand"));
        var title = $("mktTitle");
        clear(title);
        title.appendChild(document.createTextNode(t("title")));
        var tb = $("mktToolbar");
        clear(tb);
        tb.appendChild(iconBtn("search", t("search"), "search"));
        // 快速定位（LF-094/095，38-locate 分片）：独立入口；工具栏委托（76 分片）没有 locate 分支，
        // 走按钮自带监听——按钮每次 render 重建，监听随之重建，不叠加
        var locBtn = iconBtn("locate", t("locateTitle"), "locate", "locate");
        locBtn.addEventListener("click", openLocate);
        tb.appendChild(locBtn);
        tb.appendChild(iconBtn("refresh", t("refresh"), "refresh"));
        tb.appendChild(iconBtn("theme", t("theme"), "colormode"));
        tb.appendChild(iconBtn("settings", t("settings"), "settings"));
      }
      function renderNav() {
        var nav = $("mktNav");
        clear(nav);
        PAGES.forEach(function (p) {
          var b = el("button", null, t("nav_" + p));
          b.setAttribute("type", "button");
          b.setAttribute("data-page", p);
          b.setAttribute("data-pkey", "nav:" + p);
          if (S.page === p) { b.classList.add("nav-active"); b.setAttribute("aria-current", "page"); }
          else b.setAttribute("aria-current", "false");
          b.addEventListener("click", function () { gotoPage(p); });
          b.addEventListener("keydown", function (ev) { navKey(ev, p); });
          nav.appendChild(b);
        });
      }
      // 导航键盘：nav 是导航地标，保持原生 Tab 序（每个页面都 Tab 得到，不用 roving tabindex 把其余项藏出 Tab 序）；
      // 左右方向键／Home／End 是页间快捷移动，焦点随新页面走。
      function navKey(ev, cur) {
        var k = ev && ev.key;
        var i = PAGES.indexOf(cur);
        var j = k === "ArrowRight" ? (i + 1) % PAGES.length
          : k === "ArrowLeft" ? (i - 1 + PAGES.length) % PAGES.length
          : k === "Home" ? 0 : k === "End" ? PAGES.length - 1 : -1;
        if (j < 0) return;
        if (ev.preventDefault) ev.preventDefault();
        gotoPage(PAGES[j]);
        var nb = $("mktNav").querySelector('[data-page="' + PAGES[j] + '"]');
        if (nb && nb.focus) nb.focus();
      }
      function gotoPage(p) {
        if (PAGES.indexOf(p) < 0) return;
        S.page = p;
        S.curveOpen = false;
        if (p !== "market" && p !== "watch") S.detail.sub = "overview";
        closeOverlays();
        renderNav();
        render();
        refreshVisible();
        sendVisibility();
      }

      /* ---------- 状态条 / 横幅 ---------- */
      function breadthOf() {
        var snap = S.snaps[S.page === "watch" ? "watch" : "market"];
        var b = snap && snap.data && snap.data.breadth;
        return b && finite(b.total) && b.total > 0 ? b : null;
      }
      // 分节的有效质量位：挂载只给日历分节填分节级 quality（多源分节留 null），行情列表的质量在每一行上。
      // 这里把行上的位汇总成分节级结论，状态条与横幅据此说话——否则生产里状态条恒为「状态未知」。
      //   全部行都是保底数据 → stale＋last-good（离线保留）；一部分是 → partial；其余按多数给 live／delayed。
      //   没有一行带报价或质量位 → null（如实落到「状态未知」），不替数据下结论。
      function frameQualityOf(snap) {
        if (!snap) return null;
        if (snap.quality) return snap.quality;
        var rows = snap.data && Array.isArray(snap.data.items) ? snap.data.items : null;
        if (!rows) return null;
        var quoted = rows.filter(function (r) { return r && r.quote; });
        if (!quoted.length) return null;
        var stale = 0, live = 0, delayed = 0;
        quoted.forEach(function (r) {
          var fr = r.quality && r.quality.freshness;
          if (fr === "stale") stale += 1;
          else if (fr === "live") live += 1;
          else if (fr === "delayed") delayed += 1;
        });
        if (stale && !live && !delayed) return { freshness: "stale", warnings: ["last-good"] };
        if (stale) return { status: "partial" };
        if (!live && !delayed) return null;
        return { freshness: delayed > live ? "delayed" : "live" };
      }
      // 保底数据的取回时刻：分节级 timing 优先，没有就取行上最晚的一个
      function keptAtOf(snap) {
        if (!snap || !snap.data || !Array.isArray(snap.data.items)) return null;
        var at = null;
        snap.data.items.forEach(function (r) {
          var a = r && r.timing && finite(r.timing.fetchedAt) ? r.timing.fetchedAt : null;
          if (a != null && (at == null || a > at)) at = a;
        });
        return at;
      }
      // 一个分节快照能下的结论：整体失败的错误、或行上质量位的汇总；下不了就 null
      function sectionStatus(snap) {
        if (snap && snap.error && snap.ok === false) {
          var code = snap.error.code;
          if (code === "network" || code === "timeout" || code === "http") return { warn: true, text: t("st_net") };
          if (code === "disabled") return { off: true, text: t("st_off") };
          if (code === "unsupported" || code === "unavailable") return { warn: true, text: t("st_nosrc") };
          if (code === "no_owner" || code === "load_failed") {
            var verdict = code === "no_owner" ? verdictText(snap.error.detail) : "";   // 环境结论优先（main 957 移植；load_failed 不下结论）
            return { warn: true, text: verdict || t("st_noOwner") };
          }
          return { warn: true, text: errText(snap.error) };
        }
        var q = frameQualityOf(snap);
        if (q) {
          if (q.freshness === "stale") return { warn: true, text: t("st_kept") };
          if (q.freshness === "delayed") return { text: t("st_delayed") };
          if (q.marketStatus === "closed" || q.marketStatus === "holiday") return { text: t("st_closed") };
          if (q.freshness === "live") return { text: t("st_live") };
          if (q.status === "partial") return { text: t("st_partial") };
        }
        // 整页没有一行有报价、行上又写着「不可用」的原因：如实说无可用数据源（设计稿这一格），不说「状态未知」
        var items = snap && snap.data && Array.isArray(snap.data.items) ? snap.data.items : null;
        if (items && items.length && !items.some(function (r) { return r && r.quote; }) &&
            items.some(function (r) { return r && (r.error || (r.quality && r.quality.status === "unavailable")); })) {
          return { warn: true, text: t("st_nosrc") };
        }
        return null;
      }
      function statusInfo() {
        if (S.module && S.module.enabled === false) return { off: true, text: t("st_off") };
        if (S.engine && S.engine.role === "none") {
          var verdict = verdictText(S.engine.reason);   // 环境结论：说结论，不说「引擎未就绪」（它不会就绪）（main 957 移植）
          return { warn: true, text: verdict || t("st_noOwner") };
        }
        var own = sectionStatus(S.page === "settings" || S.page === "diagnostics" ? null : S.snaps[S.page === "watch" ? "watch" : S.page]);
        if (own) return own;
        // 本页下不了结论（资讯／预警／设置／诊断没有报价行，或本页快照还没回来）：状态条说的是行情数据整体的状态——
        // 右侧样本条取的就是它，设计稿里这一格在各页是同一个全局状态；不因为本页没有报价行就说「状态未知」
        return sectionStatus(S.snaps.market) || { text: t("st_unknown") };
      }
      function updateStatusbar() {
        var box = $("mktStatus");
        var info = statusInfo();
        clear(box);
        var bar = el("div", "statusbar");
        var dotWrap = el("span");
        var dot = el("span", "dot" + (info.off || info.warn ? " off" : ""));
        dotWrap.appendChild(dot);
        dotWrap.appendChild(document.createTextNode(info.text));
        bar.appendChild(dotWrap);
        var b = breadthOf();
        if (b) {
          bar.appendChild(el("span", null, tn("sampleOne", "sampleN", b.total)));
          var up = el("span", "up", "↑ " + (b.up || 0));
          var down = el("span", "down", "↓ " + (b.down || 0));
          bar.appendChild(up);
          bar.appendChild(down);
          var bd = el("div", "breadth");
          bd.setAttribute("role", "img");
          bd.setAttribute("aria-label", tn("sampleOne", "sampleN", b.total) + " ↑" + (b.up || 0) + " ↓" + (b.down || 0));
          var upSpan = el("span");
          upSpan.style.width = Math.round(100 * (b.up || 0) / b.total) + "%";
          upSpan.style.background = "var(--mkt-rise)";
          var downSpan = el("span");
          downSpan.style.width = Math.round(100 * (b.down || 0) / b.total) + "%";
          downSpan.style.background = "var(--mkt-fall)";
          bd.appendChild(upSpan);
          bd.appendChild(downSpan);
          bar.appendChild(bd);
        }
        box.appendChild(bar);
      }
      function updateBanner() {
        var box = $("mktBanner");
        clear(box);
        var snap = S.snaps[S.page === "watch" ? "watch" : S.page];
        var text = null;
        if (S.module && S.module.enabled === false) text = null;
        else if (snap) {
          var hasData = !!snap.data;
          var fq = frameQualityOf(snap);
          var staleWarn = fq && fq.freshness === "stale" && fq.warnings && fq.warnings.indexOf("last-good") >= 0;
          var keptAt = snap.timing && finite(snap.timing.fetchedAt) ? snap.timing.fetchedAt : keptAtOf(snap);
          if (hasData && snap.error && (snap.error.code === "network" || snap.error.code === "timeout")) {
            text = tf("banOffline", fmtTime(keptAt));
          } else if (staleWarn) {
            text = tf("banOffline", fmtTime(keptAt));
          } else if (fallbackInUse(snap)) {
            text = t("banFallback");
          } else if (!hasData && snap.error && (snap.error.code === "unsupported" || snap.error.code === "unavailable")) {
            text = t("banNoSrc");
          }
        }
        if (text) {
          var bn = el("div", "banner", text);
          bn.setAttribute("role", "alert");
          box.appendChild(bn);
        }
      }
      function fallbackInUse(snap) {
        if (snap && snap.source && Array.isArray(snap.source.fallbackFrom) && snap.source.fallbackFrom.length) return true;
        var d = snap && snap.data;
        if (d && Array.isArray(d.items)) {
          for (var i = 0; i < d.items.length; i++) {
            var src = d.items[i] && d.items[i].source;
            if (src && Array.isArray(src.fallbackFrom) && src.fallbackFrom.length) return true;
          }
        }
        return false;
      }

      /* ---------- 基金页（funds 一级页 + fundDetail 详情视图；契约增补 §3/LK-07） ----------
         行＝watch 行形状 + fund 块：navDate/navPublishedAt 双时间、unitNav/accumulatedNav、
         货基 per10k/sevenDay 专用显示（不冒充价格涨跌）、estimateAvailable:false 人话「估值未开放」。
         正式 NAV 与估值永不同框替代；隐私开时金额字段全 null+masked（占位，绝不显示金额）。 */
      S.funds = { group: "all", keyword: "", sort: "manual", offset: 0, limit: 50 };
      // navRange：净值走势窗（fundDetail 入参 range，缺省 3m；queryKey 含 range）；histOpen：历史表折叠态
      S.fund = { id: null, tab: "overview", navRange: "3m", histOpen: true };
      // sort 枚举与挂载入参白名单一致（契约增补 §3）；金额类两项依赖账本金额，缺席/隐私开时禁用并说明
      var FUNDS_SORTS = ["manual", "nav_date", "estimate_change_desc", "estimate_change_asc", "amount_desc", "profit_desc", "name"];
      var FUNDS_AMOUNT_SORTS = { amount_desc: true, profit_desc: true };
      function privacyOn() {
        var sc = S.snaps.settings && S.snaps.settings.data && S.snaps.settings.data.config;
        return !!(sc && sc.market_privacy_mode === true);
      }
      // 账本金额是否可用：看行上的真值（fundAmounts 非 masked 或 pnl 在场），不靠配置推断
      function fundsHasAmounts() {
        var items = S.snaps.funds && S.snaps.funds.ok !== false && S.snaps.funds.data && Array.isArray(S.snaps.funds.data.items)
          ? S.snaps.funds.data.items : null;
        if (!items) return false;
        return items.some(function (r) {
          return r && ((r.fundAmounts && r.fundAmounts.masked !== true) || isPlainObj(r.pnl));
        });
      }
      // 旧挂载收新分节 → invalid-input/detail:section：按兼容口径给人话（契约增补 §9），其余错误照词典
      function fundSectionErr(err) {
        var code = err && err.code;
        if ((code === "invalid-input" || code === "invalid_input") && String((err && err.detail) || "") === "section") return t("fdNeedUpdate");
        return errText(err);
      }
      function fundsRefetch() {
        S.funds.offset = 0;
        dropStaleIntent("funds");   // 换意图：旧意图的帧撤下，不拿旧行充数（R05）
        render();
        void fetchSection("funds", sectionParams("funds"));
        sendVisibility();
      }
      function renderFunds(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        if (S.fund.id) {   // 详情视图：行点击进入，替换列表（返回键回列表）
          page.appendChild(buildFundDetail());
          content.appendChild(page);
          return;
        }
        var head = el("div", "flex wrap");
        head.appendChild(el("h2", "grow", t("fundsTitle")));
        var count = el("span", "small muted", "");
        count.setAttribute("data-funds-count", "");
        head.appendChild(count);
        page.appendChild(head);
        var tools = el("div", "topline");
        // 搜索（代码/名称）：回车检索；组合输入中的回车是上屏不是检索（底契约 §7.22）
        var qIn = el("input");
        qIn.setAttribute("type", "search");
        qIn.setAttribute("placeholder", t("fundSearchPh"));
        qIn.setAttribute("aria-label", t("fundSearchPh"));
        qIn.value = S.funds.keyword;
        pkey(qIn, "funds-search");
        qIn.addEventListener("keydown", function (ev) {
          if (ev && ev.key === "Enter" && !ev.isComposing && ev.keyCode !== 229) {
            S.funds.keyword = String(qIn.value || "").trim().slice(0, 64);   // 入参白名单 keyword ≤64
            fundsRefetch();
          }
        });
        tools.appendChild(qIn);
        // 排序（契约增补 §3 枚举）：金额类在隐私开启或账本缺席时禁用并带原因（title + #mktNotes 读屏锚点）
        var sortSel = el("select");
        sortSel.setAttribute("aria-label", t("fundSortLabel"));
        pkey(sortSel, "funds-sort");
        var privacy = privacyOn();
        var hasAmt = fundsHasAmounts();
        FUNDS_SORTS.forEach(function (k) {
          var o = el("option", null, t("sortFund_" + k));
          o.value = k;
          if (S.funds.sort === k) o.selected = true;
          if (FUNDS_AMOUNT_SORTS[k]) {
            var why = privacy ? t("fundSortOffPrivacy") : (hasAmt ? "" : t("fundSortOffNA"));
            if (why) disableWithReason(o, why, "funds-sort-off:" + k);
          }
          sortSel.appendChild(o);
        });
        sortSel.addEventListener("change", function () {
          S.funds.sort = FUNDS_SORTS.indexOf(sortSel.value) >= 0 ? sortSel.value : "manual";
          fundsRefetch();
        });
        tools.appendChild(sortSel);
        page.appendChild(tools);
        page.appendChild(buildFundChips());
        // 表头 + 行区（keyed patch 目标：行按 instrumentId 复用节点，只改文本/类名——R10）
        var thead = el("div", "table-head");
        thead.appendChild(el("span", null, t("fColAsset")));
        thead.appendChild(el("span", "right", t("fColNav")));
        thead.appendChild(el("span", "right", t("fColEst")));
        page.appendChild(thead);
        var snap = S.snaps.funds;
        var rows = snap && snap.data && Array.isArray(snap.data.items) ? snap.data.items : null;
        if (rows) count.textContent = rows.length + " " + tn("itemOne", "itemsUnit", rows.length);
        var list = el("div", "rows");
        list.setAttribute("role", "listbox");
        list.setAttribute("aria-label", t("fundsTitle"));
        list.setAttribute("data-funds-rows", "");
        list.addEventListener("keydown", fundsListKey);
        if (!rows) list.appendChild(fundsStateNote(snap));
        else {
          fundsKeyedList(list, rows);
          if (!rows.length) list.appendChild(fundsStateNote(snap));
        }
        page.appendChild(list);
        content.appendChild(page);
        // 组清单懒拉（组芯片来自 watch 分节，与自选分组同一份；帧到后 patchFunds 原地重建芯片行，不动输入）
        if (!S.snaps.watch && !S._fundsGroupsAsked) {
          S._fundsGroupsAsked = true;
          void fetchSection("watch", sectionParams("watch"));
        }
      }
      // 分节级空态/错误态说明（keyed patch 不清解释性内容，行出现时由 fundsKeyedList 摘掉）
      function fundsStateNote(snap) {
        var n = el("div", "empty");
        n.setAttribute("data-funds-empty", "");
        if (!snap) n.textContent = t("loading");
        else if (snap.ok === false && !snap.data) n.textContent = fundSectionErr(snap.error);
        else n.textContent = t("fundEmpty");   // 「没有基金」只在列表回来了且确实为空时说（与自选同口径）
        return n;
      }
      function buildFundChips() {
        var chips = el("div", "chips");
        chips.setAttribute("data-funds-chips", "");
        watchGroups().forEach(function (g) {
          var label = g.id === "all" ? t("groupAll") : (g.name != null ? nameOf(g.name, S.locale) : g.id);
          var b = el("button", S.funds.group === g.id ? "sel" : "", label);
          b.setAttribute("type", "button");
          b.setAttribute("data-pkey", "fchip:" + g.id);
          if (finite(g.count)) b.setAttribute("aria-label", label + " · " + g.count);
          b.addEventListener("click", function () {
            if (S.funds.group === g.id) return;
            S.funds.group = g.id;
            fundsRefetch();
          });
          chips.appendChild(b);
        });
        return chips;
      }
      function fundsKeyedList(list, rows) {
        Array.prototype.slice.call(list.children).forEach(function (k) {
          /* A6b-O2 真机缺陷修复：setAttribute(x,"") 取回是空串（falsy），原条件恒假＝摘空态的分支
           * 从未生效——真机上「还没有基金」残留在新行下方。改按 null 判定。 */
          if (k.getAttribute && k.getAttribute("data-funds-empty") != null) list.removeChild(k);   // 有行就摘掉空态说明
        });
        var kids = Array.prototype.slice.call(list.children);
        var existing = {};
        kids.forEach(function (k) {
          var id = k.getAttribute("data-instrument-id");
          if (id && existing[id] === undefined) existing[id] = k;
        });
        var keep = {};
        rows.forEach(function (row, i) {
          var node = existing[row.instrumentId];
          if (!node) node = buildFundRow(row);
          else updateFundRow(node, row);
          keep[row.instrumentId] = true;
          var ref = list.children[i] || null;
          if (ref !== node) list.insertBefore(node, ref);
        });
        kids.forEach(function (k) {
          var id = k.getAttribute("data-instrument-id");
          if (id && !keep[id]) list.removeChild(k);
        });
      }
      function buildFundRow(row) {
        var b = el("button", "asset-row");
        b.setAttribute("type", "button");
        b.setAttribute("data-instrument-id", row.instrumentId);
        b.setAttribute("data-asset-select", row.instrumentId);
        b.setAttribute("data-pkey", "frow:" + row.instrumentId);
        b.addEventListener("click", function () { openFundDetail(row.instrumentId); });
        updateFundRow(b, row);
        return b;
      }
      function fundPublishedAt(v) {
        if (finite(v)) return fmtDate(v) + " " + fmtTime(v);
        return String(v == null ? "" : v);
      }
      // 行内容（updateFundRow 全量重画行内文本；节点与焦点由 keyed patch 保住——R10）
      function updateFundRow(node, row) {
        node.classList.toggle("selected", S.fund.id === row.instrumentId);
        node.setAttribute("aria-pressed", S.fund.id === row.instrumentId ? "true" : "false");
        clear(node);
        var f = isPlainObj(row.fund) ? row.fund : {};
        var nameBox = el("span");
        nameBox.appendChild(el("div", "asset-name", rowLabel(row)));
        var sym = el("div", "symbol", row.symbol || row.instrumentId);
        if (row.quality && row.quality.freshness === "stale") sym.textContent += " · " + t("cached");
        nameBox.appendChild(sym);
        node.appendChild(nameBox);
        // 净值列：普通基金＝单位净值＋净值日期（QDII 追加披露时刻）；货基＝万份收益＋七日年化（无单位净值，如实说明）
        var navBox = el("span", "right");
        if (finite(f.unitNav)) {
          navBox.appendChild(el("div", "quote num", fmtNum(f.unitNav, 4)));
          var navSub = el("div", "tiny num muted", tf("fundNavAt", f.navDate || "—"));
          if (f.navPublishedAt) navSub.textContent += " · " + tf("fundPubAt", fundPublishedAt(f.navPublishedAt));
          navBox.appendChild(navSub);
        } else if (finite(f.per10kYield) || finite(f.sevenDayAnnualized)) {
          navBox.appendChild(el("div", "quote num", finite(f.per10kYield) ? fmtNum(f.per10kYield, 4) : "—"));
          navBox.appendChild(el("div", "tiny num muted", t("fund7d") + " " + fmtPct(f.sevenDayAnnualized)));
          navBox.title = t("fundMMFNote");
        } else {
          navBox.appendChild(el("div", "quote num", "—"));
          navBox.appendChild(el("div", "tiny muted", tf("fundNavAt", f.navDate || "—")));
        }
        node.appendChild(navBox);
        // 估值列：estimateAvailable:false → 「估值未开放」（本期估值源缺席是常态；有在册批量估值源才出数值）。
        // 正向块（契约增补 §3，estimate != null）：估值涨跌＋估计净值＋估值时刻/来源小字——与 NAV 列并列独立，永不同框替代
        var estBox = el("span", "right");
        var est = f.estimate;
        if (isPlainObj(est) && f.estimateAvailable !== false) {
          estBox.appendChild(el("div", "move num" + dirOf(est.changePercent), fmtPct(est.changePercent)));
          if (finite(est.estimatedNav)) estBox.appendChild(el("div", "tiny num muted", fmtNum(est.estimatedNav, 4)));
          var estMeta = [];
          if (est.estimateTime) estMeta.push(tf("fundEstAt", fundPublishedAt(est.estimateTime)));
          if (est.source && est.source.providerId) estMeta.push(sourceName(est.source.providerId));
          if (estMeta.length) estBox.appendChild(el("div", "tiny muted", estMeta.join(" · ")));
        } else {
          estBox.appendChild(el("div", "move muted", t("fundEstClosed")));
        }
        // 金额行（今日盈亏）：隐私开或行级 masked → 「已遮蔽」占位；账本缺席 → 不显示（不冒充 0）
        var masked = privacyOn() || !!(row.fundAmounts && row.fundAmounts.masked === true);
        var pnl = isPlainObj(row.pnl) ? row.pnl : null;
        if (masked) estBox.appendChild(el("div", "tiny muted", t("fundMasked")));
        else if (pnl && finite(pnl.todayProfit)) {
          estBox.appendChild(el("div", "tiny num" + dirOf(pnl.todayProfit), tf("fundToday", fmtNum(pnl.todayProfit, 2))));
        }
        node.appendChild(estBox);
      }
      // 键盘：上下移动焦点并滚进可视区；行是原生按钮，Enter/空格触发 click 进详情（PRODUCT §A）
      function fundsListKey(ev) {
        var k = ev && ev.key;
        if (k !== "ArrowDown" && k !== "ArrowUp") return;
        var list = $("mktContent").querySelector("[data-funds-rows]");
        if (!list) return;
        var cells = Array.prototype.slice.call(list.querySelectorAll("[data-asset-select]"));
        if (!cells.length) return;
        var i = cells.indexOf(document.activeElement);
        var j = i < 0 ? 0 : Math.max(0, Math.min(cells.length - 1, i + (k === "ArrowDown" ? 1 : -1)));
        if (ev.preventDefault) ev.preventDefault();
        if (j === i) return;
        var node = cells[j];
        if (node.focus) node.focus();
        if (node.scrollIntoView) node.scrollIntoView({ block: "nearest" });
      }
      function patchFunds() {
        var content = $("mktContent");
        var ui = grabUI();
        if (S.fund.id) {   // 详情视图开着：详情块整体重建（无输入控件），列表原样不动
          var pageEl = content.querySelector(".page");
          var old = pageEl && pageEl.querySelector("[data-funddetail]");
          if (old) old.parentNode.replaceChild(buildFundDetail(), old);
          restoreUI(ui);
          return;
        }
        var chips = content.querySelector("[data-funds-chips]");
        if (chips) chips.parentNode.replaceChild(buildFundChips(), chips);   // 组清单晚到：芯片行原地重建
        var snap = S.snaps.funds;
        var rows = snap && snap.data && Array.isArray(snap.data.items) ? snap.data.items : null;
        var list = content.querySelector("[data-funds-rows]");
        if (!list) { render(); return; }
        if (rows) {
          fundsKeyedList(list, rows);
          if (!rows.length) list.appendChild(fundsStateNote(snap));   // 空列表的说明在 patch 路径同样在场
          var count = content.querySelector("[data-funds-count]");
          if (count) count.textContent = rows.length + " " + tn("itemOne", "itemsUnit", rows.length);
        } else {
          render();   // 错误帧 / 意图撤帧：整页重渲出空态或错误文案
        }
        restoreUI(ui);
      }

      /* ---------- fundDetail 详情视图（tab：overview/holdings/profile；queryKey 含 tab） ---------- */
      function openFundDetail(id) {
        if (!id || S.fund.id === id) { patchOrRender(true); return; }
        S.fund.id = id;
        S.fund.tab = "overview";
        S.snaps.fundDetail = null;   // 旧资产详情立即失效（R01）
        render();
        void fetchSection("fundDetail", sectionParams("fundDetail"));
        sendVisibility();
      }
      function closeFundDetail() {
        S.fund.id = null;
        S.snaps.fundDetail = null;
        render();
        sendVisibility();
      }
      function fundRowById(id) {
        var items = S.snaps.funds && S.snaps.funds.data && Array.isArray(S.snaps.funds.data.items) ? S.snaps.funds.data.items : null;
        if (items) {
          for (var i = 0; i < items.length; i++) if (items[i].instrumentId === id) return items[i];
        }
        return null;
      }
      function buildFundDetail() {
        var wrap = el("section", "detail");
        wrap.setAttribute("data-funddetail", "");
        wrap.setAttribute("data-scrollkey", "detail");
        var snap = S.snaps.fundDetail;
        var data = snap && snap.data;
        var inst = data && isPlainObj(data.instrument) ? data.instrument : {};
        var frow = fundRowById(S.fund.id) || {};
        // 顶行（加载/错误态也在）：返回 + 名称/代码 + 收藏；预警入口只对有场内报价 facet 的份额出现
        //（纯场外不出现，也不放假按钮——契约增补 §4）
        var top = el("div", "detail-top flex wrap");
        var back = el("button", "back icon");
        back.setAttribute("type", "button");
        back.setAttribute("aria-label", t("backToList"));
        back.setAttribute("data-tool", "back");
        pkey(back, "fund-back");
        back.appendChild(svgIcon("back"));
        back.addEventListener("click", closeFundDetail);
        top.appendChild(back);
        top.appendChild(el("span", "asset-title", nameOf(inst.name, S.locale) || rowLabel(frow)));
        top.appendChild(el("span", "muted small mono", inst.symbol || frow.symbol || ""));
        top.appendChild(el("div", "grow"));
        var watched = frow.watched === true || (data && data.watched === true);
        wrap.appendChild(top);
        // tab 子导航（加载态也在场：回包未到也能换 tab；换 tab 先撤旧帧再拉——R05，queryKey 含 tab）
        var tabNav = el("div", "subnav");
        [["overview", t("sub_overview")], ["holdings", t("fdHoldTab")], ["profile", t("fdProfTab")]].forEach(function (pair) {
          var b = el("button", null, pair[1]);
          b.setAttribute("type", "button");
          b.setAttribute("data-pkey", "ftab:" + pair[0]);
          if (S.fund.tab === pair[0]) b.classList.add("sub-active");
          b.addEventListener("click", function () { switchFundTab(pair[0]); });
          tabNav.appendChild(b);
        });
        wrap.appendChild(tabNav);
        // 净值走势的时间范围切换（tab=overview）：加载态也在场——换窗不必等回包（与 tab 导航同款 UX）
        if (S.fund.tab === "overview") wrap.appendChild(buildNavRangeBar());
        if (!data) {
          // R01/R05：换资产或换 tab 后旧帧已撤下 → 加载态；分节失败 → 错误文案
          wrap.appendChild(el("div", "empty", snap && snap.error ? fundSectionErr(snap.error) : t("loading")));
          return wrap;
        }
        var star = iconBtn("star", watched ? t("removeWatch") : t("addWatch"), "fund-watch");
        if (watched) star.classList.add("sel");
        star.addEventListener("click", function () {
          void doAction({ action: watched ? "watch.remove" : "watch.add", instrumentId: inst.instrumentId });
        });
        top.appendChild(star);
        if (inst.quotable === true) {
          var bell = iconBtn("bell", t("createAlert"), "fund-alert");
          bell.addEventListener("click", function () { openAlertDialog(inst.instrumentId); });
          top.appendChild(bell);
        }
        // NAV 块（形状冻结）：普通基金 unitNav/accumulatedNav；货基只有 per10k/sevenDay——不显示伪造价格涨跌
        var nav = isPlainObj(data.nav) ? data.nav : {};
        var hasUnit = finite(nav.unitNav);
        var priceRow = el("div", "flex wrap");
        priceRow.appendChild(hasUnit ? el("span", "price num", fmtNum(nav.unitNav, 4))
          : el("span", "price num", finite(nav.per10kYield) ? fmtNum(nav.per10kYield, 4) : "—"));
        priceRow.appendChild(el("span", "muted small", hasUnit ? t("fundNavUnit") : (finite(nav.per10kYield) ? t("fundPer10k") : "")));
        if (finite(nav.accumulatedNav)) priceRow.appendChild(el("span", "muted small", t("fundNavAcc") + " " + fmtNum(nav.accumulatedNav, 4)));
        if (finite(nav.sevenDayAnnualized)) priceRow.appendChild(el("span", "muted small num", t("fund7d") + " " + fmtPct(nav.sevenDayAnnualized)));
        wrap.appendChild(priceRow);
        if (!hasUnit && (finite(nav.per10kYield) || finite(nav.sevenDayAnnualized))) {
          wrap.appendChild(el("div", "tiny muted", t("fundMMFNote")));
        }
        // 双时间：净值日期 + 披露时刻（QDII 披露晚于净值日——两个都如实给）
        var timeRow = el("div", "flex wrap");
        timeRow.appendChild(el("span", "small muted", tf("fundNavAt", nav.navDate || "—")));
        if (nav.navPublishedAt) timeRow.appendChild(el("span", "small muted", tf("fundPubAt", fundPublishedAt(nav.navPublishedAt))));
        if (nav.currency) timeRow.appendChild(el("span", "small muted", nav.currency));
        wrap.appendChild(timeRow);
        // NAV 块自己的来源/时间/质量（六元信封逐块独立，不借别块的）
        var navLine = el("div", "small muted flex wrap src-line");
        navLine.appendChild(el("span", null, t("srcTime") + " " + (isPlainObj(nav.source) && nav.source.providerId ? sourceName(nav.source.providerId) : "—")));
        navLine.appendChild(el("span", "mono", fmtTimeSec(isPlainObj(nav.timing) && finite(nav.timing.fetchedAt) ? nav.timing.fetchedAt : null)));
        var nq = isPlainObj(nav.quality) ? nav.quality.freshness : null;
        if (nq && nq !== "live") {
          var frKey = "fr_" + nq;
          navLine.appendChild(el("span", nq === "stale" ? "warn" : "", t(frKey) !== frKey ? t(frKey) : String(nq)));
        }
        wrap.appendChild(navLine);
        // estimate 独立块：estimateAvailable:false 或缺席 → 人话；估值与正式净值永不同框替代（LK-06）。
        // 正向块（estimate != null）：估计净值/涨跌＋估值时刻＋基准净值日（双时间）＋来源小字，与上方 NAV 块并列
        var est = isPlainObj(data.estimate) ? data.estimate : null;
        var estRow = el("div", "flex wrap");
        if (est && est.estimateAvailable !== false && (finite(est.estimatedNav) || finite(est.changePercent))) {
          estRow.appendChild(el("span", "small muted", t("fColEst")));
          if (finite(est.estimatedNav)) estRow.appendChild(el("span", "num", fmtNum(est.estimatedNav, 4)));
          estRow.appendChild(el("span", "num" + dirOf(est.changePercent), fmtPct(est.changePercent)));
          if (est.estimateTime) estRow.appendChild(el("span", "small muted", tf("fundEstAt", fundPublishedAt(est.estimateTime))));
          if (est.baseNavDate) estRow.appendChild(el("span", "small muted", tf("fundEstBase", est.baseNavDate)));
          if (est.source && est.source.providerId) estRow.appendChild(el("span", "small muted", t("srcTime") + " " + sourceName(est.source.providerId)));
        } else {
          estRow.appendChild(el("span", "small muted", t("fColEst") + " · " + t("fundEstClosed")));
        }
        wrap.appendChild(estRow);
        // tab 子导航（换 tab 先撤旧帧再拉新 tab——queryKey 含 tab，R05）已在顶部渲染
        wrap.appendChild(buildFundTabBody(data));
        return wrap;
      }
      function switchFundTab(tab) {
        if (S.fund.tab === tab) return;
        S.fund.tab = tab;
        S.snaps.fundDetail = null;
        patchOrRender(true);
        void fetchSection("fundDetail", sectionParams("fundDetail"));
      }
      function buildFundTabBody(data) {
        var body = el("div");
        if (S.fund.tab === "holdings") return buildFundHoldings(data);
        if (S.fund.tab === "profile") return buildFundProfile(data);
        // 概览：净值走势（Canvas 线图，V4/LF-039 视图面）＋净值历史表（可折叠；观察日序列缺口如实——不插值、不补行）
        var hist = isPlainObj(data.history) ? data.history : null;
        var pts = hist && Array.isArray(hist.points) ? hist.points : null;
        body.appendChild(buildNavChart(hist));
        var head = el("div", "flex");
        head.appendChild(el("h3", null, t("fdHist")));
        var tg = el("button", "small", S.fund.histOpen ? t("fdHistHide") : t("fdHistShow"));
        tg.setAttribute("type", "button");
        pkey(tg, "fd-hist-toggle");
        tg.addEventListener("click", function () { S.fund.histOpen = !S.fund.histOpen; patchOrRender(true); });
        head.appendChild(tg);
        body.appendChild(head);
        if (S.fund.histOpen && pts && pts.length) body.appendChild(buildNavTable(pts));
        // 相关基金（同管理人或同类目，≤8；缺席不渲染）
        var rel = Array.isArray(data.related) ? data.related : [];
        if (rel.length) {
          body.appendChild(el("h3", null, t("sub_related")));
          var grid = el("div", "fact-grid");
          rel.slice(0, 8).forEach(function (r) {
            var b = el("button", "outline");
            b.setAttribute("type", "button");
            pkey(b, "frelated:" + r.instrumentId);
            b.appendChild(el("div", null, nameOf(r.name, S.locale)));
            b.appendChild(el("div", "tiny muted mono", r.symbol || ""));
            b.addEventListener("click", function () { openFundDetail(r.instrumentId); });
            grid.appendChild(b);
          });
          body.appendChild(grid);
        }
        return body;
      }
      // 历史表（行＝观察日序列原样；缺净值的观察日照实「—」）
      function buildNavTable(pts) {
        var tbl = el("table", "curve-points");
        var tr = el("tr");
        [t("curveDate"), t("fundNavUnit"), t("fundNavAcc")].forEach(function (h) { tr.appendChild(el("th", null, h)); });
        tbl.appendChild(tr);
        pts.forEach(function (p) {
          var row = el("tr");
          row.appendChild(el("td", null, (p && (p.date || p.navDate)) || "—"));
          row.appendChild(el("td", "num", finite(p && p.unitNav) ? fmtNum(p.unitNav, 4) : "—"));
          row.appendChild(el("td", "num", finite(p && p.accumulatedNav) ? fmtNum(p.accumulatedNav, 4) : "—"));
          tbl.appendChild(row);
        });
        return tbl;
      }
      /* ---------- 净值走势（V4，LF-039 视图面）：fundDetail.history 观察日序列 → Canvas 线图 ----------
         date→x、unitNav→y；缺口＝相邻观察日间隔异常处断线（不插值、不补点），图例如实计「缺口 N 处」；
         缺日期/缺单位净值的观察日不画（货基无单位净值 → 不出假线）。画布走 drawWhenLaidOut＋登记重绘闭包
         （[V4-RESIZE-REFIT]：同一布局档内盒子/像素比变了由 refitCanvases 按闭包重画）。 */
      var NAV_RANGES_VIEW = ["3m", "1y", "3y"];   // 视图提供的窗（挂载 FUND_NAV_RANGES 子集，缺省 3m）
      function switchNavRange(r) {
        if (NAV_RANGES_VIEW.indexOf(r) < 0 || S.fund.navRange === r) return;
        S.fund.navRange = r;
        S.snaps.fundDetail = null;   // 换窗＝新意图：旧 range 的帧撤下（R05，queryKey 含 range）
        patchOrRender(true);
        void fetchSection("fundDetail", sectionParams("fundDetail"));
      }
      function navPointsOf(hist) {
        var pts = hist && Array.isArray(hist.points) ? hist.points : [];
        var out = [];
        for (var i = 0; i < pts.length; i++) {
          var p = pts[i];
          var ts = p && typeof p.date === "string" ? Date.parse(p.date + "T00:00:00Z") : NaN;
          if (!finite(p && p.unitNav) || !finite(ts)) continue;   // 缺日期/缺净值：不画、不插值
          out.push({ t: ts, v: p.unitNav, date: p.date });
        }
        out.sort(function (a, b) { return a.t - b.t; });   // 图的时间轴恒向右（挂载本就升序；稳排不插值）
        return out;
      }
      // 常规间隔＝相邻观察日正间隔的中位数；> 3× 常规间隔（或倒序）即一处缺口（48 分片 splitSegments 的日期域同款；
      // 交易日历的周末≈1/3 天不越线，长假与披露缺口才断）
      function navSplitSegments(pts) {
        var d = [];
        for (var i = 1; i < pts.length; i++) { var dt = pts[i].t - pts[i - 1].t; if (dt > 0) d.push(dt); }
        d.sort(function (a, b) { return a - b; });
        var med = d.length ? d[d.length >> 1] : 0;
        var maxGap = med > 0 ? med * 3 : Infinity;
        var segs = [], cur = [];
        for (var j = 0; j < pts.length; j++) {
          if (cur.length) {
            var dt2 = pts[j].t - pts[j - 1].t;
            if (!(dt2 > 0) || dt2 > maxGap) { segs.push(cur); cur = []; }
          }
          cur.push(j);
        }
        if (cur.length) segs.push(cur);
        return segs;
      }
      function navRangeLabel(r) { var k = "fdRange" + String(r).toUpperCase(); return t(k) !== k ? t(k) : String(r); }
      // 时间范围切换条（3m/1y/3y → range 入参；queryKey 含 range，迟到回包不串帧）。详情加载态也在场：换窗不必等回包
      function buildNavRangeBar() {
        var head = el("div", "flex wrap");
        head.setAttribute("data-nav-rangebar", "");
        head.appendChild(el("h3", null, t("fdChart")));
        var rng = el("span", "flex view-ctl");
        rng.setAttribute("role", "group");
        rng.setAttribute("aria-label", t("fdChart"));
        NAV_RANGES_VIEW.forEach(function (r) {
          var b = el("button", "small" + (S.fund.navRange === r ? " sel" : ""), navRangeLabel(r));
          b.setAttribute("type", "button");
          b.setAttribute("data-pkey", "navrange:" + r);
          b.setAttribute("aria-pressed", S.fund.navRange === r ? "true" : "false");
          b.addEventListener("click", function () { switchNavRange(r); });
          rng.appendChild(b);
        });
        head.appendChild(rng);
        return head;
      }
      function buildNavChart(hist) {
        var box = el("div");
        var pts = navPointsOf(hist);
        if (pts.length < 2) {
          box.appendChild(el("div", "empty", hist && hist.error ? errText(hist.error) : t("fdHistEmpty")));
          return box;
        }
        var segs = navSplitSegments(pts);
        var gaps = segs.length - 1;
        var fromTo = tf("fdChartFromTo", pts[0].date, pts[pts.length - 1].date);
        var cv = el("canvas", "navchart");
        cv.setAttribute("data-nav-canvas", "");
        cv.setAttribute("role", "img");
        cv.setAttribute("aria-label", t("fdChart") + " " + fromTo + (gaps > 0 ? " · " + tf("fdChartGap", gaps) : ""));
        box.appendChild(cv);
        // 图例：起止日期＋缺口如实（有缺口才写，不冒充连续）
        var legend = el("div", "tiny muted flex wrap");
        legend.setAttribute("data-nav-legend", "");
        legend.appendChild(el("span", "mono", fromTo));
        if (gaps > 0) legend.appendChild(el("span", null, tf("fdChartGap", gaps)));
        box.appendChild(legend);
        drawWhenLaidOut(cv, function () { drawNavChart(cv, pts); });
        return box;
      }
      function drawNavChart(cv, pts) {
        var setup = setupCanvas(cv);
        var ctx = setup.ctx;
        if (!ctx || pts.length < 2) return;
        var F = chartFont();
        var w = setup.w, h = setup.h;
        var padL = 4, padR = 52, padT = 8, padB = 18;
        var lo = Infinity, hi = -Infinity;
        pts.forEach(function (p) { if (p.v < lo) lo = p.v; if (p.v > hi) hi = p.v; });
        if (!isFinite(lo) || !isFinite(hi)) return;
        if (hi === lo) { hi += 1; lo -= 1; }
        var pad = (hi - lo) * 0.08;
        lo -= pad; hi += pad;
        var plotW = w - padL - padR, plotH = h - padT - padB;
        function Y(v) { return padT + (1 - (v - lo) / (hi - lo)) * plotH; }
        function X(i) { return padL + plotW * (i / (pts.length - 1)); }
        // y 轴数值标尺：4 档网格＋右侧数值（主图同款）
        ctx.fillStyle = cssVar("--mkt-muted") || "";
        if (ctx.fillText) ctx.font = F.fs + "px " + F.fam;
        for (var g = 0; g <= 4; g++) {
          var gy = padT + plotH * g / 4;
          var gv = hi - (hi - lo) * g / 4;
          ctx.strokeStyle = cssVar("--mkt-grid") || "";
          if (ctx.beginPath) {
            ctx.beginPath();
            if (ctx.moveTo) ctx.moveTo(padL, gy);
            if (ctx.lineTo) ctx.lineTo(padL + plotW, gy);
            if (ctx.stroke) ctx.stroke();
          }
          if (ctx.fillText) { ctx.textAlign = "left"; ctx.fillText(fmtNum(gv, 4), padL + plotW + 6, gy + F.fs / 2 - 2); }
        }
        // 主线：缺口处断线另起一段、不插假点（PRODUCT §B「缺口明确」）
        var col = pts[pts.length - 1].v >= pts[0].v ? (cssVar("--mkt-rise") || "") : (cssVar("--mkt-fall") || "");
        ctx.strokeStyle = col;
        if (ctx.lineWidth !== undefined) ctx.lineWidth = 1.6;
        var segs = navSplitSegments(pts);
        if (ctx.beginPath) {
          ctx.beginPath();
          segs.forEach(function (seg) {
            seg.forEach(function (i, k) {
              if (k === 0) { if (ctx.moveTo) ctx.moveTo(X(i), Y(pts[i].v)); }
              else if (ctx.lineTo) ctx.lineTo(X(i), Y(pts[i].v));
            });
          });
          if (ctx.stroke) ctx.stroke();
        }
        // x 轴：起止日期标签
        if (ctx.fillText) {
          ctx.fillStyle = cssVar("--mkt-muted") || "";
          ctx.textAlign = "left";
          ctx.fillText(pts[0].date, padL, h - 4);
          ctx.textAlign = "right";
          ctx.fillText(pts[pts.length - 1].date, padL + plotW, h - 4);
        }
      }
      // 披露持仓：报告期快照 + 覆盖率，标注非实时（契约增补 §2 fund.holdings）
      function buildFundHoldings(data) {
        var body = el("div");
        var hold = isPlainObj(data.holdings) ? data.holdings : null;
        var rows = hold && Array.isArray(hold.rows) ? hold.rows : null;
        if (!rows || !rows.length) {
          body.appendChild(el("div", "empty", t("fdHoldEmpty")));
          return body;
        }
        body.appendChild(el("div", "tiny muted", t("fdHoldNote")));
        var line = el("div", "small muted flex wrap");
        if (hold.asOf) line.appendChild(el("span", null, t("fdAsOf") + " " + hold.asOf));
        if (finite(hold.coverage)) line.appendChild(el("span", null, t("fdCoverage") + " " + fmtPct(hold.coverage)));
        body.appendChild(line);
        var tbl = el("table", "curve-points");
        var tr = el("tr");
        [t("fdP_name"), t("fdP_code"), t("fdP_weight")].forEach(function (h) { tr.appendChild(el("th", null, h)); });
        tbl.appendChild(tr);
        rows.forEach(function (r) {
          var row = el("tr");
          row.appendChild(el("td", null, (r && (nameOf(r.name, S.locale) || r.name)) || "—"));
          row.appendChild(el("td", "mono", String((r && (r.symbol || r.code)) || "—")));
          var w = r ? r.weight : null;
          row.appendChild(el("td", "num", finite(w) ? fmtPct(w) : (w == null ? "—" : String(w))));
          tbl.appendChild(row);
        });
        body.appendChild(tbl);
        return body;
      }
      // 档案：字段键按分节返回渲染（S6 逐型冻结前不猜键名）——认识的键走词条，缺词条的键名原样显示
      function buildFundProfile(data) {
        var body = el("div");
        var prof = isPlainObj(data.profile) ? data.profile : null;
        var grid = el("div", "fact-grid");
        if (prof) {
          Object.keys(prof).forEach(function (k) {
            var v = prof[k];
            if (v === null || v === undefined || v === "") return;
            var lbl = "fdP_" + k;
            var cell = el("div");
            cell.appendChild(el("span", "small muted", t(lbl) !== lbl ? t(lbl) : k));
            var val = isPlainObj(v) ? nameOf(v, S.locale) : (finite(v) ? fmtNum(v, 2) : String(v));
            cell.appendChild(el("strong", "num", val || "—"));
            grid.appendChild(cell);
          });
        }
        if (!grid.children.length) {
          body.appendChild(el("div", "empty", t("fdProfEmpty")));
          return body;
        }
        body.appendChild(grid);
        return body;
      }

      /* ---------- 全局快速定位（LF-094/095）＋ 本波新增词条（LF-101/103/104） ----------
         零网络：候选只来自「已加载」的快照（自选全组 → 基金 → 内置目录），不发任何
         market_snapshot / market_action，不写 storage。候选行＝组名＋名称/代码＋现价涨跌
         （行上没有报价/净值就只显示名称与组）；主键跳详情（watch/market 行）或基金详情
         （fund 行），行内按钮＝预警（可报价的行才有）与「设为芯片」（watch.setChip 快捷动作）。
         键盘：↑↓ 选候选、Enter 跳转、Esc 关闭（全局 Esc→closeOverlays 已有）、关闭后焦点经
         data-pkey 回到工具栏入口；弹层宽度 min(480px,100%)，窄档天然全宽。
         芯片模板清洗（LF-101）：≤120 字，占位符白名单 {name} {code} {symbol} {price} {change}
         {changePercent}，白名单外的 {…} 片段保存时删除——视图设置页据此显示「将删除」预览。
         本段 mergeDict 只并入新键，不改 15-i18n 的任何既有词条（同 34-* 分片口径）。 */
      mergeDict(L.zh, {
        locateTitle: "快速定位", locatePh: "定位名称、代码或分组",
        locateHint: "本地检索已加载的自选、基金与目录 · 不联网",
        locateEmpty: "暂无已加载的候选：进入自选、基金或市场页后再试",
        locateMore: "还有 @1 项未列出",
        locateChipBtn: "芯片",
        colorNeutral: "中性（不着色）",
        chip_multi: "多芯片（容量 3）",
        setChipTemplate: "芯片模板",
        setChipTemplateD: "占位符白名单：{name} {code} {symbol} {price} {change} {changePercent}；最长 120 字",
        chipTplDrop: "将删除：@1",
        setPnlSummary: "芯片持仓盈亏摘要",
        pnlPrivacyLock: "隐私模式开启时不显示金额",
      });
      mergeDict(L.en, {
        locateTitle: "Quick locate", locatePh: "Locate by name, symbol or group",
        locateHint: "Search loaded watchlist, funds and catalog locally · no network",
        locateEmpty: "No loaded candidates yet: open Watchlist, Funds or Markets first",
        locateMore: "@1 more not listed",
        locateChipBtn: "Chip",
        colorNeutral: "Neutral (no coloring)",
        chip_multi: "Multi (up to 3)",
        setChipTemplate: "Chip template",
        setChipTemplateD: "Placeholder whitelist: {name} {code} {symbol} {price} {change} {changePercent}; 120 chars max",
        chipTplDrop: "Will drop: @1",
        setPnlSummary: "Chip portfolio P/L summary",
        pnlPrivacyLock: "Amounts are hidden while privacy mode is on",
      });
      var LOCATE_MAX = 30;   // 候选上限：定位是导航辅助不是全量列表，超限如实说还有多少没列出
      var CHIP_TPL_FIELDS = ["name", "code", "symbol", "price", "change", "changePercent"];
      var CHIP_TPL_MAX = 120;
      // 模板清洗：白名单外的 {…} 片段整段删除（与挂载归一同口径），再钳到 120 字
      function chipTplSanitize(s) {
        return String(s == null ? "" : s).replace(/\{[^{}]*\}/g, function (frag) {
          return CHIP_TPL_FIELDS.indexOf(frag.slice(1, -1)) >= 0 ? frag : "";
        }).slice(0, CHIP_TPL_MAX);
      }
      // 模板里会被删除的片段列表（设置页输入预览用）
      function chipTplDropped(s) {
        var clean = chipTplSanitize(s), out = [];
        String(s == null ? "" : s).replace(/\{[^{}]*\}/g, function (frag) {
          if (clean.indexOf(frag) < 0) out.push(frag);
          return frag;
        });
        return out;
      }
      // 候选池：自选（全组，带组名）→ 基金（自定义目录）→ 内置目录（市场页已加载行）；按 instrumentId 去重，
      // 先到先得（同 id 既在自选又在目录时保留自选行——它带组信息）
      function locateCandidates() {
        var out = [], seen = {};
        function push(row, src) {
          if (!row || typeof row.instrumentId !== "string" || !row.instrumentId || seen[row.instrumentId]) return;
          seen[row.instrumentId] = true;
          out.push({ row: row, src: src });
        }
        var wSnap = S.snaps.watch;
        if (wSnap && wSnap.data && Array.isArray(wSnap.data.items)) {
          var gDefs = watchGroups();
          wSnap.data.items.forEach(function (r) {
            var labels = [];
            (Array.isArray(r.groups) ? r.groups : []).forEach(function (gid) {
              for (var i = 0; i < gDefs.length; i++) {
                if (gDefs[i].id === gid) { labels.push(gDefs[i].name != null ? nameOf(gDefs[i].name, S.locale) : gid); return; }
              }
            });
            push(r, labels.length ? labels.join("·") : t("groupAll"));
          });
        }
        var fSnap = S.snaps.funds;
        if (fSnap && fSnap.data && Array.isArray(fSnap.data.items)) {
          fSnap.data.items.forEach(function (r) { push(r, t("nav_funds")); });
        }
        var mSnap = S.snaps.market;
        if (mSnap && mSnap.data && Array.isArray(mSnap.data.items)) {
          mSnap.data.items.forEach(function (r) { push(r, t("searchLocal")); });
        }
        return out;
      }
      function locateFilter(cands, kw) {
        var k = String(kw || "").trim().toLowerCase();
        if (!k) return cands;
        return cands.filter(function (c) {
          var r = c.row;
          var hay = [nameOf(r.name, S.locale), r.name && r.name.zh, r.name && r.name.en,
            r.symbol || "", r.instrumentId || "", c.src || ""].join(" ").toLowerCase();
          return hay.indexOf(k) >= 0;
        });
      }
      // 候选的定位种类：fund 行（含已自选的场外基金）跳基金详情，其余跳工作区详情
      function locateKind(row) { return row && (row.kind === "fund" || row.group === "fund") ? "fund" : "asset"; }
      function locateJump(c) {
        closeOverlays();
        if (locateKind(c.row) === "fund") {
          if (S.page !== "funds") gotoPage("funds");
          openFundDetail(c.row.instrumentId);
        } else {
          if (S.page !== "market" && S.page !== "watch") gotoPage("watch");
          selectInstrument(c.row.instrumentId);
        }
      }
      function openLocate() {
        var body = el("div");
        var input = el("input");
        input.setAttribute("type", "text");
        input.setAttribute("placeholder", t("locatePh"));
        input.setAttribute("aria-label", t("locateTitle"));
        input.setAttribute("data-pkey", "locate-input");
        input.style.width = "100%";
        input.style.margin = "12px 0 4px";
        body.appendChild(input);
        body.appendChild(el("div", "tiny muted", t("locateHint")));
        var results = el("div", "results");
        results.setAttribute("data-scrollkey", "__results");
        body.appendChild(results);
        openDialog(t("locateTitle"), body);
        var all = locateCandidates();
        var view = { items: [], sel: 0 };
        function applySel() {
          var mains = results.querySelectorAll("[data-locate-main]");
          for (var i = 0; i < mains.length; i++) {
            mains[i].classList.toggle("sel", i === view.sel);
            if (i === view.sel && mains[i].scrollIntoView) mains[i].scrollIntoView({ block: "nearest" });
          }
        }
        function draw() {
          clear(results);
          if (!all.length) {
            results.appendChild(el("div", "empty", t("locateEmpty")));
            return;
          }
          var filtered = locateFilter(all, input.value);
          view.items = filtered.slice(0, LOCATE_MAX);
          if (!view.items.length) {
            results.appendChild(el("div", "empty", t("searchEmpty")));
            return;
          }
          view.sel = 0;
          view.items.forEach(function (c, i) { results.appendChild(locateRowNode(c, i)); });
          if (filtered.length > view.items.length) {
            results.appendChild(el("div", "tiny muted", tf("locateMore", filtered.length - view.items.length)));
          }
          applySel();
        }
        // 候选行：主键（组名＋名称/代码＋现价涨跌）＋ 预警按钮（可报价才有，纯场外基金不放假入口）＋ 设为芯片
        function locateRowNode(c, i) {
          var r = c.row;
          var line = el("div", "form-row");
          var main = el("button", "grow");
          main.setAttribute("type", "button");
          main.setAttribute("data-locate-main", String(i));
          main.setAttribute("data-asset-select", r.instrumentId);   // R01：定位结果行与列表行同一命名基线
          pkey(main, "locate-row:" + r.instrumentId);
          main.style.textAlign = "left";
          var nameBox = el("span");
          nameBox.appendChild(el("div", null, rowLabel(r)));
          nameBox.appendChild(el("div", "tiny muted", (c.src ? c.src + " · " : "") + (r.symbol || r.instrumentId)));
          main.appendChild(nameBox);
          var q = r.quote;
          if (q && finite(q.price)) {
            var qb = el("span", "right");
            qb.appendChild(el("div", "quote num", fmtNum(q.price, r.precision)));
            qb.appendChild(el("div", "move num" + dirOf(q.changePercent), fmtPct(q.changePercent)));
            main.appendChild(qb);
          } else if (isPlainObj(r.fund) && finite(r.fund.unitNav)) {
            var fb = el("span", "right");
            fb.appendChild(el("div", "quote num", fmtNum(r.fund.unitNav, 4)));
            fb.appendChild(el("div", "tiny muted", tf("fundNavAt", r.fund.navDate || "—")));
            main.appendChild(fb);
          }   // 无报价/净值：只显示名称与组（不冒充数据）
          main.addEventListener("click", function () { locateJump(c); });
          line.appendChild(main);
          if (r.quotable !== false) {
            var bell = iconBtn("bell", t("createAlert"), "alert", "locate-bell:" + r.instrumentId);
            bell.addEventListener("click", function () { closeOverlays(); openAlertDialog(r.instrumentId); });
            line.appendChild(bell);
          }
          var chip = el("button", "outline", t("locateChipBtn"));
          chip.setAttribute("type", "button");
          chip.title = t("setChip");
          pkey(chip, "locate-chip:" + r.instrumentId);
          chip.addEventListener("click", function () {
            closeOverlays();
            void doAction({ action: "watch.setChip", instrumentId: r.instrumentId }).then(function (res) {
              if (res && res.ok) showToast(t("chipSet"));
            });
          });
          line.appendChild(chip);
          return line;
        }
        input.addEventListener("input", draw);
        input.addEventListener("keydown", function (ev) {
          if (ev && (ev.isComposing || ev.keyCode === 229)) return;   // 组合中的按键归输入法
          var k = ev && ev.key;
          if (k === "ArrowDown" || k === "ArrowUp") {
            if (!view.items.length) return;
            view.sel = Math.max(0, Math.min(view.items.length - 1, view.sel + (k === "ArrowDown" ? 1 : -1)));
            if (ev.preventDefault) ev.preventDefault();
            applySel();
          } else if (k === "Enter") {
            if (ev.preventDefault) ev.preventDefault();
            if (view.items[view.sel]) locateJump(view.items[view.sel]);
          }
        });
        draw();
        input.focus();
      }

      /* ---------- 资产页（portfolio 一级页；契约 LK-07/08/09/10） ----------
         组合列表（名称/币种/持仓数/totals）＋组合详情（持仓表/流水表/已实现合计）＋
         两段式交易录入（preview → 确认摘要 → confirm，token 单槽 5 分钟，失败保留输入）＋
         组合管理（新建/重命名/删除＋.bak 提示＋确认词）＋导入导出（预览摘要 → 确认；
         隐私门：privacy-locked 先人话确认再带 confirm 重发）＋隐私遮蔽（privacy:on 金额全占位）。
         数据事实全部来自挂载：portfolio 分节（聚合，M2 形状）与 ledger.* 动作回执；视图不重算账本。
         持仓表按「实到字段渲染」：契约 §3「valuation 逐标的独立块」的行（qty/cost/avgCost/marketValue/
         unrealized/coverage/missing）到场才出表，partial 行给「部分可估值」人话与缺失原因。 */
      S.pf = {
        id: null,                 // 选中组合（详情视图；null＝列表）
        txs: null, txErr: null,   // 流水表（ledger.export json 的 transactions）与取表错误
        form: null,               // 交易表单草稿（预览/确认失败都保留）
        tx: null,                 // 待确认摘要 {token, summary, expectedRevision}
        imp: null,                // 导入草稿 {text, token, summary}
        rmConfirm: false, expAsk: false,
        txBusy: false, impBusy: false, expBusy: false, busyPrivacy: false,
      };
      var PF_TX_TYPES = ["OPENING", "BUY", "SELL", "SUBSCRIBE", "REDEEM", "DIVIDEND_CASH", "DIVIDEND_REINVEST", "SPLIT", "FEE", "ADJUST"];
      function pfList() {
        var d = S.snaps.portfolio && S.snaps.portfolio.data;
        return d && Array.isArray(d.portfolios) ? d.portfolios : null;
      }
      function pfById(id) {
        var list = pfList();
        if (list) for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
        return null;
      }
      // 隐私真相：portfolio 分节自带的 privacy.on（本域权威）；分节缺席时退回全局设置（37-funds-page 同源）
      function pfPrivacy() {
        var d = S.snaps.portfolio && S.snaps.portfolio.data;
        if (d && isPlainObj(d.privacy)) return d.privacy.on === true;
        return privacyOn();
      }
      // 十进制串显示：千分位只进整数段、小数段原样——不过 Number，精度不丢（LK-10 定点纪律）
      function pfAmt(s) {
        var str = String(s == null ? "" : s);
        if (!/^-?\d+(\.\d+)?$/.test(str)) return str || "—";
        var neg = str.charAt(0) === "-";
        var body = neg ? str.slice(1) : str;
        var dot = body.indexOf(".");
        var ip = (dot < 0 ? body : body.slice(0, dot)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
        return (neg ? "-" : "") + ip + (dot < 0 ? "" : body.slice(dot));
      }
      // 金额串的方向色（正负号与颜色同步，照 --mkt-rise/fall 的 up/down 类）
      function pfDir(s) {
        var str = String(s == null ? "" : s);
        if (!/^-?\d+(\.\d+)?$/.test(str)) return "";
        if (!/[1-9]/.test(str.replace(/[.0]/g, ""))) return "";   // 全零无色
        return str.charAt(0) === "-" ? " down" : " up";
      }
      function pfAmountNode(v, masked, cls) {
        if (masked) return el("span", (cls || "tiny") + " num muted", t("fundMasked"));
        return el("span", (cls || "tiny") + " num" + pfDir(v), v == null ? "—" : pfAmt(v));
      }
      function pfTxLabel(type) {
        var key = "pfTx_" + String(type || "");
        return t(key) !== key ? t(key) : String(type || "—");
      }
      // 对话框内的控件按 pkey 现查（不缓存节点：弹层一关就是悬空引用，说明锚点会清不掉）
      function pfDlg(key) {
        var o = $("mktOverlay");
        return o ? o.querySelector('[data-pkey="' + key + '"]') : null;
      }
      function outlineBtn(label, key, run) {
        var b = el("button", "outline", label);
        b.setAttribute("type", "button");
        pkey(b, key);
        b.addEventListener("click", run);
        return b;
      }
      function pfField(labelText, input) {
        var row = el("label", "flex");
        row.appendChild(el("span", "small muted", labelText));
        row.appendChild(input);
        return row;
      }
      function pfToday() {
        var d = new Date();
        return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
      }
      function pfRefetch() {
        dropStaleIntent("portfolio");
        render();
        void fetchSection("portfolio", sectionParams("portfolio"));
        sendVisibility();
      }
      function openPortfolio(id) {
        if (!id || S.pf.id === id) { patchOrRender(true); return; }
        S.pf.id = id;
        S.pf.txs = null; S.pf.txErr = null; S.pf.rmConfirm = false;
        render();
        fetchPfTxs();
        sendVisibility();
      }
      function closePortfolio() {
        S.pf.id = null;
        S.pf.txs = null; S.pf.txErr = null;
        render();
        sendVisibility();
      }
      // 流水数据源＝ledger.export json（挂载把单组合切片过归一器后的 payload；视图只排序显示，不重算）。
      // privacy:on 不取——导出门不会放行无 confirm 的明文，如实显示遮蔽说明（不绕门）。
      function fetchPfTxs() {
        S.pf.txs = null;
        S.pf.txErr = null;
        if (!S.pf.id || pfPrivacy()) { render(); return; }
        var pid = S.pf.id;
        void callTool("market_action", { action: "ledger.export", portfolioId: pid, format: "json" }).then(function (raw) {
          if (S.pf.id !== pid) return;   // 快切后的旧回包不落（R01 同口径）
          var res = parseRes(raw);
          if (!res || res.ok === false) {
            S.pf.txErr = res && res.error ? errText(res.error) : errText({ code: "bridge" });
            render(); return;
          }
          try {
            var doc = JSON.parse(res.data.payload);
            S.pf.txs = Array.isArray(doc.transactions) ? doc.transactions : [];
          } catch (e) { S.pf.txErr = errText({ code: "parse" }); }
          render();
        }).catch(function () {
          if (S.pf.id === pid) { S.pf.txErr = errText({ code: "bridge" }); render(); }
        });
      }

      /* ---------- 列表 ---------- */
      function renderPortfolio(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        if (S.pf.id) { page.appendChild(buildPortfolioDetail()); content.appendChild(page); return; }
        renderPortfolioList(page);
        content.appendChild(page);
      }
      function renderPortfolioList(page) {
        var head = el("div", "flex wrap");
        head.appendChild(el("h2", "grow", t("pfTitle")));
        // 隐私开关（portfolio.privacy.set；写动作单飞；账本文件不动）
        var on = pfPrivacy();
        var pv = el("button", "outline" + (on ? " sel" : ""), on ? t("pfPrivacyToggleOn") : t("pfPrivacyToggleOff"));
        pv.setAttribute("type", "button");
        pkey(pv, "pf-privacy");
        if (on) pv.title = t("pfPrivacyNote");
        pv.addEventListener("click", function () {
          if (S.pf.busyPrivacy) return;
          S.pf.busyPrivacy = true;
          var next = !pfPrivacy();
          void doAction({ action: "portfolio.privacy.set", on: next }).then(function (res) {
            S.pf.busyPrivacy = false;
            if (res && res.ok) {   // 遮蔽态变了：流水缓存作废，详情开着就按新态重取
              S.pf.txs = null;
              if (S.pf.id) fetchPfTxs();
            }
          });
        });
        head.appendChild(pv);
        head.appendChild(outlineBtn(t("pfNew"), "pf-new", openPortfolioCreate));
        page.appendChild(head);
        var snap = S.snaps.portfolio;
        if (!snap) { page.appendChild(el("div", "empty", t("loading"))); return; }
        if (snap.ok === false && !snap.data) { page.appendChild(el("div", "empty", fundSectionErr(snap.error))); return; }
        var d = snap.data || {};
        if (d.corrupt === true) { page.appendChild(el("div", "empty", t("pfCorrupt"))); return; }   // 只读隔离：如实说明＋恢复引导
        var list = Array.isArray(d.portfolios) ? d.portfolios : [];
        if (!list.length) { page.appendChild(el("div", "empty", t("pfEmpty"))); return; }   // 空账本是数据不是错误
        var rows = el("div", "rows");
        rows.setAttribute("data-pf-rows", "");
        rows.setAttribute("aria-label", t("pfTitle"));
        list.forEach(function (p) { rows.appendChild(buildPortfolioRow(p)); });
        page.appendChild(rows);
      }
      function buildPortfolioRow(p) {
        var b = el("button", "asset-row");
        b.setAttribute("type", "button");
        b.setAttribute("data-portfolio-id", p.id);
        b.setAttribute("data-pkey", "pf-row:" + p.id);
        var name = el("span");
        name.appendChild(el("div", "asset-name", p.name || p.id));
        name.appendChild(el("div", "symbol", (p.currency || "") + " · " + t("pfWac")));
        var c = isPlainObj(p.counts) ? p.counts : {};
        name.appendChild(el("div", "tiny muted", tf("pfCounts",
          finite(c.openPositions) ? c.openPositions : 0, finite(c.transactions) ? c.transactions : 0, finite(c.pending) ? c.pending : 0)));
        b.appendChild(name);
        var tt = isPlainObj(p.totals) ? p.totals : {};
        var masked = tt.masked === true;
        var box = el("span", "right");
        var l1 = el("div", "flex");
        l1.appendChild(el("span", "tiny muted", t("pfCost")));
        l1.appendChild(pfAmountNode(tt.cost, masked));
        box.appendChild(l1);
        var l2 = el("div", "flex");
        l2.appendChild(el("span", "tiny muted", t("pfRealizedTotal")));
        l2.appendChild(pfAmountNode(tt.realized, masked));
        box.appendChild(l2);
        if (tt.coverage === "partial") box.appendChild(el("div", "tiny muted", t("pfCov_partial")));   // 覆盖率非金额，遮蔽时也如实保留
        b.appendChild(box);
        b.addEventListener("click", function () { openPortfolio(p.id); });
        return b;
      }

      /* ---------- 详情（持仓表 / 流水表 / 已实现合计） ---------- */
      function buildPortfolioDetail() {
        var wrap = el("section", "detail");
        wrap.setAttribute("data-pfdetail", "");
        wrap.setAttribute("data-scrollkey", "detail");
        var p = pfById(S.pf.id);
        var top = el("div", "detail-top flex wrap");
        var back = el("button", "back icon");
        back.setAttribute("type", "button");
        back.setAttribute("aria-label", t("backToList"));
        back.setAttribute("data-tool", "back");
        pkey(back, "pf-back");
        back.appendChild(svgIcon("back"));
        back.addEventListener("click", closePortfolio);
        top.appendChild(back);
        top.appendChild(el("span", "asset-title", p ? (p.name || p.id) : S.pf.id));
        if (p) top.appendChild(el("span", "muted small", (p.currency || "") + " · " + t("pfWac")));
        top.appendChild(el("div", "grow"));
        if (p) {
          top.appendChild(outlineBtn(t("pfNewTx"), "pf-new-tx", openTxDialog));
          top.appendChild(outlineBtn(t("pfRename"), "pf-rename", function () { openPortfolioRename(p); }));
          top.appendChild(outlineBtn(t("pfRemove"), "pf-remove", function () { openPortfolioRemove(p); }));
          top.appendChild(outlineBtn(t("pfImport"), "pf-import", function () { openPfImport(p); }));
          top.appendChild(outlineBtn(t("pfExport"), "pf-export", function () { openPfExport(p); }));
        }
        wrap.appendChild(top);
        if (!p) {
          wrap.appendChild(el("div", "empty", S.snaps.portfolio ? t("errd_invalid-input_portfolioId") : t("loading")));
          return wrap;
        }
        var masked = pfPrivacy();
        var c = isPlainObj(p.counts) ? p.counts : {};
        wrap.appendChild(el("div", "small muted", tf("pfCounts",
          finite(c.openPositions) ? c.openPositions : 0, finite(c.transactions) ? c.transactions : 0, finite(c.pending) ? c.pending : 0)));
        var tt = isPlainObj(p.totals) ? p.totals : {};
        var m = tt.masked === true || masked;
        var tot = el("div", "flex wrap");
        [["pfCost", tt.cost], ["pfMv", tt.marketValue], ["pfUnreal", tt.unrealized], ["pfRealizedTotal", tt.realized]].forEach(function (pair) {
          var cell = el("span", "flex");
          cell.appendChild(el("span", "tiny muted", t(pair[0])));
          cell.appendChild(pfAmountNode(pair[1], m, "small"));
          tot.appendChild(cell);
        });
        wrap.appendChild(tot);
        if (tt.coverage === "partial") wrap.appendChild(el("div", "tiny muted", t("pfCov_partial")));
        wrap.appendChild(buildPfPositions(p, m));
        wrap.appendChild(buildPfTxs(p, m));
        return wrap;
      }
      // 持仓表：行字段按契约 §3「valuation 逐标的独立块」（引擎估值输出命名）。
      // 挂载本期只投聚合 → positions 整块缺席就不出表（不出假表、不视图侧重算 WAC）；
      // 出场后 partial 行给「部分可估值」＋缺失原因（missing: price/fx → 人话）。
      function buildPfPositions(p, masked) {
        var body = el("div");
        body.appendChild(el("h3", null, t("pfHoldTitle")));
        var d = S.snaps.portfolio && S.snaps.portfolio.data;
        var all = d && Array.isArray(d.positions) ? d.positions : null;
        if (!all) { body.appendChild(el("div", "empty", t("pfPosLater"))); return body; }
        var rows = all.filter(function (r) { return r && r.portfolioId === p.id; });
        if (!rows.length) { body.appendChild(el("div", "empty", t("pfPosEmpty"))); return body; }
        var tbl = el("table", "curve-points");
        var tr = el("tr");
        [t("pfColAsset"), t("pfColQty"), t("pfColAvg"), t("pfColMv"), t("pfColUnreal"), t("pfColCov")].forEach(function (h) { tr.appendChild(el("th", null, h)); });
        tbl.appendChild(tr);
        rows.forEach(function (r) {
          var row = el("tr");
          row.setAttribute("data-pf-pos", r.instrumentId || "");
          var m = masked || r.masked === true;
          row.appendChild(el("td", "mono", String(r.instrumentId || "—")));
          var q = el("td", "num");
          q.appendChild(pfAmountNode(r.qty, m, ""));
          row.appendChild(q);
          var ac = el("td", "num");
          ac.appendChild(pfAmountNode(r.avgCost, m, ""));
          row.appendChild(ac);
          var mv = el("td", "num");
          mv.appendChild(pfAmountNode(r.marketValue, m, ""));
          row.appendChild(mv);
          var un = el("td", "num");
          un.appendChild(pfAmountNode(r.unrealized, m, ""));
          row.appendChild(un);
          var cov = el("td");
          if (r.coverage === "partial") {
            cov.appendChild(el("span", "warn", t("pfCov_partial")));
            var why = (Array.isArray(r.missing) ? r.missing : []).map(function (k) {
              var key = "pfMiss_" + String(k);
              return t(key) !== key ? t(key) : String(k);
            }).join(isZh(S.locale) ? "、" : ", ");
            if (why) cov.appendChild(el("div", "tiny muted", why));
          } else {
            cov.appendChild(el("span", null, t("pfCov_full")));
          }
          row.appendChild(cov);
          tbl.appendChild(row);
        });
        body.appendChild(tbl);
        return body;
      }
      // 流水表：时间倒序（createdAt，同刻按 tradeDate）、类型人话、PENDING 徽标（待确认不计份额）
      function buildPfTxs(p, masked) {
        var body = el("div");
        body.appendChild(el("h3", null, t("pfTxsTitle")));
        if (masked) { body.appendChild(el("div", "empty", t("pfTxsMasked"))); return body; }
        if (S.pf.txErr) { body.appendChild(el("div", "empty", S.pf.txErr)); return body; }
        if (!S.pf.txs) { body.appendChild(el("div", "empty", t("loading"))); return body; }
        if (!S.pf.txs.length) { body.appendChild(el("div", "empty", t("pfTxsEmpty"))); return body; }
        var rows = S.pf.txs.slice().sort(function (a, b) {
          var ka = String(a.createdAt || "") + "|" + String(a.tradeDate || "");
          var kb = String(b.createdAt || "") + "|" + String(b.tradeDate || "");
          return ka < kb ? 1 : ka > kb ? -1 : 0;
        });
        var tbl = el("table", "curve-points");
        var tr = el("tr");
        [t("pfFDate"), t("pfFType"), t("pfColAsset"), t("pfColQty"), t("pfFGross"), t("pfFFee"), t("alertState")].forEach(function (h) { tr.appendChild(el("th", null, h)); });
        tbl.appendChild(tr);
        rows.forEach(function (x) {
          var row = el("tr");
          row.setAttribute("data-pf-tx", x.id || "");
          row.appendChild(el("td", "mono", String(x.tradeDate || x.createdAt || "—")));
          row.appendChild(el("td", null, pfTxLabel(x.type)));
          row.appendChild(el("td", "mono", String(x.instrumentId || "—")));
          row.appendChild(el("td", "num", x.quantityDecimal == null ? "—" : pfAmt(x.quantityDecimal)));
          row.appendChild(el("td", "num", x.grossDecimal == null ? "—" : pfAmt(x.grossDecimal)));
          row.appendChild(el("td", "num", x.feeDecimal == null ? "—" : pfAmt(x.feeDecimal)));
          var st = el("td");
          if (x.status === "PENDING") st.appendChild(el("span", "badge badge-err", t("pfTx_PENDING")));
          else st.appendChild(el("span", "muted", x.status ? pfTxLabel(x.status) : ""));
          row.appendChild(st);
          tbl.appendChild(row);
        });
        body.appendChild(tbl);
        return body;
      }

      /* ---------- 组合管理（新建 / 重命名 / 删除） ---------- */
      function openPortfolioCreate() {
        var body = el("div");
        var nameIn = el("input");
        nameIn.setAttribute("type", "text");
        nameIn.setAttribute("placeholder", t("pfNamePh"));
        nameIn.setAttribute("aria-label", t("pfNamePh"));
        pkey(nameIn, "pf-dlg-name");
        body.appendChild(pfField(t("pfNamePh"), nameIn));
        var curIn = el("input");
        curIn.setAttribute("type", "text");
        curIn.value = "CNY";
        curIn.setAttribute("aria-label", t("pfBaseCur"));
        pkey(curIn, "pf-dlg-cur");
        body.appendChild(pfField(t("pfBaseCur"), curIn));
        var go = el("button", null, t("groupCreate"));
        go.setAttribute("type", "button");
        pkey(go, "pf-dlg-create");
        go.addEventListener("click", function () {
          if (S.pf.busyCreate) return;   // 写动作单飞：在途不再发
          S.pf.busyCreate = true;
          var input = { action: "portfolio.create", name: String(nameIn.value || "").trim() };
          var cur = String(curIn.value || "").trim().toUpperCase();
          if (cur) input.baseCurrency = cur;
          void doAction(input).then(function (res) {
            S.pf.busyCreate = false;
            if (res && res.ok) { closeOverlays(); showToast(t("pfCreated")); }
          });
        });
        body.appendChild(go);
        openDialog(t("pfCreateTitle"), body);
      }
      function openPortfolioRename(p) {
        var body = el("div");
        var nameIn = el("input");
        nameIn.setAttribute("type", "text");
        nameIn.value = p.name || "";
        nameIn.setAttribute("aria-label", t("pfNamePh"));
        pkey(nameIn, "pf-rn-name");
        body.appendChild(pfField(t("pfNamePh"), nameIn));
        var go = el("button", null, t("groupCreate"));
        go.setAttribute("type", "button");
        pkey(go, "pf-rn-save");
        go.addEventListener("click", function () {
          if (S.pf.busyRename) return;
          S.pf.busyRename = true;
          void doAction({ action: "portfolio.rename", portfolioId: p.id, name: String(nameIn.value || "").trim() }).then(function (res) {
            S.pf.busyRename = false;
            if (res && res.ok) { closeOverlays(); showToast(t("groupRenamed")); }
          });
        });
        body.appendChild(go);
        openDialog(t("pfRename"), body);
      }
      // 删除：确认词勾选才可执行；.bak 提示在场（挂载删除前落单份覆盖式备份）
      function openPortfolioRemove(p) {
        S.pf.rmConfirm = false;
        var body = el("div");
        body.appendChild(el("p", "small", tf("pfRemoveAsk", p.name || p.id)));
        body.appendChild(el("p", "tiny muted", t("pfRemoveBak")));
        var chk = el("input");
        chk.setAttribute("type", "checkbox");
        chk.setAttribute("aria-label", t("pfConfirmRemove"));
        pkey(chk, "pf-rm-confirm");
        body.appendChild(chk);
        body.appendChild(el("label", "small muted", t("pfConfirmRemove")));
        var go = el("button", "outline", t("confirmDelete"));
        go.setAttribute("type", "button");
        pkey(go, "pf-rm-go");
        disableWithReason(go, t("resetNeed"), "pf-rm");
        chk.addEventListener("change", function () {
          S.pf.rmConfirm = !!chk.checked;
          if (S.pf.rmConfirm) enableNoReason(go);
          else disableWithReason(go, t("resetNeed"), "pf-rm");
        });
        go.addEventListener("click", function () {
          if (!S.pf.rmConfirm || S.pf.busyRemove) return;
          S.pf.busyRemove = true;
          void doAction({ action: "portfolio.remove", portfolioId: p.id, confirm: true }).then(function (res) {
            S.pf.busyRemove = false;
            if (res && res.ok) {
              closeOverlays();
              showToast(t("groupDeleted"));
              if (S.pf.id === p.id) closePortfolio();   // 详情开着：回列表（组合已不存在）
            }
          });
        });
        body.appendChild(go);
        openDialog(tf("pfRemoveAsk", p.name || p.id), body);
      }

      /* ---------- 两段式交易录入（preview → 确认摘要 → confirm） ---------- */
      function txForm() {
        if (!S.pf.form) {
          S.pf.form = { type: "BUY", instrumentId: "", quantityDecimal: "", unitPriceDecimal: "", grossDecimal: "", feeDecimal: "", currency: "CNY", tradeDate: pfToday() };
        }
        return S.pf.form;
      }
      function openTxDialog() {
        var f = txForm();
        S.pf.tx = null;   // 每次打开重新预览（token 单槽：旧 token 可能已被占用或过期）
        var body = el("div");
        var sel = el("select");
        sel.setAttribute("aria-label", t("pfFType"));
        pkey(sel, "pf-form-type");
        PF_TX_TYPES.forEach(function (k) {
          var o = el("option", null, t("pfTx_" + k));
          o.value = k;
          if (f.type === k) o.selected = true;
          sel.appendChild(o);
        });
        sel.addEventListener("change", function () { f.type = sel.value; });
        body.appendChild(pfField(t("pfFType"), sel));
        function txt(key, label, ph) {
          var inA = el("input");
          inA.setAttribute("type", "text");
          if (ph) inA.setAttribute("placeholder", ph);
          inA.setAttribute("aria-label", label);
          inA.value = f[key] == null ? "" : String(f[key]);
          pkey(inA, "pf-form-" + key);
          inA.addEventListener("input", function () { f[key] = inA.value; });
          body.appendChild(pfField(label, inA));
          return inA;
        }
        txt("instrumentId", t("pfFInst"), t("pfFInstPh"));
        txt("quantityDecimal", t("pfFQty"));
        txt("unitPriceDecimal", t("pfFPrice"));
        txt("grossDecimal", t("pfFGross"));
        txt("feeDecimal", t("pfFFee"));
        txt("currency", t("pfFCur"));
        var dIn = el("input");
        dIn.setAttribute("type", "date");
        dIn.setAttribute("aria-label", t("pfFDate"));
        dIn.value = f.tradeDate || "";
        pkey(dIn, "pf-form-tradeDate");
        dIn.addEventListener("input", function () { f.tradeDate = dIn.value; });
        body.appendChild(pfField(t("pfFDate"), dIn));
        var sumBox = el("div", "small");
        sumBox.setAttribute("data-pf-txsum", "");
        body.appendChild(sumBox);
        var pv = el("button", "outline", t("pfPreview"));
        pv.setAttribute("type", "button");
        pkey(pv, "pf-tx-preview");
        pv.addEventListener("click", previewTx);
        var go = el("button", null, t("pfConfirmTx"));
        go.setAttribute("type", "button");
        pkey(go, "pf-tx-confirm");
        disableWithReason(go, t("pfNeedPreview"), "pf-tx-confirm");
        go.addEventListener("click", confirmTx);
        var acts = el("div", "flex");
        acts.appendChild(pv);
        acts.appendChild(go);
        body.appendChild(acts);
        openDialog(t("pfTxTitle"), body);
        renderTxSummary();
        updateTxButtons();
      }
      function updateTxButtons() {
        var pv = pfDlg("pf-tx-preview");
        var go = pfDlg("pf-tx-confirm");
        if (!pv || !go) return;   // 弹层已关：不碰悬空节点
        if (S.pf.txBusy) {
          disableWithReason(pv, t("pfSaving"), "pf-tx-preview");
          disableWithReason(go, t("pfSaving"), "pf-tx-confirm");
        } else {
          enableNoReason(pv);
          if (S.pf.tx) enableNoReason(go);
          else disableWithReason(go, t("pfNeedPreview"), "pf-tx-confirm");
        }
      }
      // 摘要块：份额/成本/已实现影响（privacy:on 时挂载回 masked → 全占位）＋ warnings 原文
      function renderTxSummary() {
        var box = $("mktOverlay").querySelector("[data-pf-txsum]");
        if (!box) return;
        clear(box);
        var tx = S.pf.tx;
        if (!tx) {
          box.appendChild(el("div", "tiny muted", t("pfNeedPreview")));
          return;
        }
        var s = isPlainObj(tx.summary) ? tx.summary : {};
        box.appendChild(el("div", "small", tf("pfSumHead", pfTxLabel(s.type), s.instrumentId || "—")));
        var imp = isPlainObj(s.impact) ? s.impact : {};
        var grid = el("div", "fact-grid");
        [["pfImpactQty", imp.quantity], ["pfImpactCost", imp.cost], ["pfImpactRealized", imp.realized], ["pfImpactCash", imp.cash]].forEach(function (pair) {
          if (pair[1] === undefined) return;   // 挂载没给的槽不造
          var cell = el("div");
          cell.appendChild(el("span", "small muted", t(pair[0])));
          cell.appendChild(pfAmountNode(pair[1], imp.masked === true, "small"));
          grid.appendChild(cell);
        });
        box.appendChild(grid);
        (Array.isArray(s.warnings) ? s.warnings : []).forEach(function (w) {
          box.appendChild(el("div", "tiny warn", String(w)));
        });
      }
      function txPayloadFromForm() {
        var f = S.pf.form || {};
        var tx = { type: f.type, currency: String(f.currency || "").trim(), tradeDate: String(f.tradeDate || "").trim() };
        ["instrumentId", "quantityDecimal", "unitPriceDecimal", "grossDecimal", "feeDecimal"].forEach(function (k) {
          var v = String(f[k] == null ? "" : f[k]).trim();
          if (v !== "") tx[k] = v;   // 空槽不带（必填性由挂载校验，回执人话上屏）
        });
        return tx;
      }
      function previewTx() {
        if (S.pf.txBusy || !S.pf.id) return;
        S.pf.txBusy = true;
        updateTxButtons();
        var pid = S.pf.id;
        void callTool("market_action", { action: "ledger.transaction.preview", portfolioId: pid, tx: txPayloadFromForm() }).then(function (raw) {
          S.pf.txBusy = false;
          if (S.pf.id !== pid) return;
          var res = parseRes(raw);
          if (!res || res.ok === false) {
            S.pf.tx = null;   // 失败：摘要撤下、表单草稿保留
            showToast(res && res.error ? errText(res.error) : errText({ code: "bridge" }));
            renderTxSummary();
            updateTxButtons();
            return;
          }
          var p = pfById(pid);
          S.pf.tx = { token: res.data.token, summary: res.data.summary, expectedRevision: p ? p.revision : null };
          renderTxSummary();
          updateTxButtons();
        }).catch(function () {
          S.pf.txBusy = false;
          if (S.pf.id === pid) { S.pf.tx = null; showToast(errText({ code: "bridge" })); renderTxSummary(); updateTxButtons(); }
        });
      }
      function confirmTx() {
        if (S.pf.txBusy || !S.pf.tx || !S.pf.id) return;
        S.pf.txBusy = true;
        updateTxButtons();
        var pid = S.pf.id;
        var sent = S.pf.tx;
        void callTool("market_action", { action: "ledger.transaction.confirm", token: sent.token, expectedRevision: sent.expectedRevision }).then(function (raw) {
          S.pf.txBusy = false;
          if (S.pf.id !== pid || S.pf.tx !== sent) { updateTxButtons(); return; }
          var res = parseRes(raw);
          if (!res || res.ok === false) {
            var err = res && res.error ? res.error : { code: "bridge" };
            if (err.code === "invalid-input" && err.detail === "token-expired") {
              S.pf.tx = null;   // 5 分钟 TTL：重新预览
              showToast(t("importTokenExpired"));
            } else if (err.code === "conflict") {
              // 冲突：token 已放回可重试；重读分节拿新 revision，再点确认即携新 revision 重发
              showToast(errText(err));
              void fetchSection("portfolio", sectionParams("portfolio")).then(function () {
                var p2 = pfById(pid);
                if (S.pf.tx === sent && p2) sent.expectedRevision = p2.revision;
              });
            } else {
              showToast(errText(err));   // insufficient-position 等照词典人话；表单与摘要保留可改可重预览
            }
            renderTxSummary();
            updateTxButtons();
            return;
          }
          S.pf.tx = null;
          S.pf.form = null;
          closeOverlays();
          showToast(t("pfTxSaved"));
          void fetchSection("portfolio", sectionParams("portfolio"));
          fetchPfTxs();
        }).catch(function () {
          S.pf.txBusy = false;
          showToast(errText({ code: "bridge" }));
          updateTxButtons();
        });
      }

      /* ---------- 导入（粘贴 JSON → 预览摘要 → 确认） ---------- */
      function openPfImport(p) {
        S.pf.imp = { text: "", token: null, summary: null };
        var body = el("div");
        var ta = el("textarea");
        ta.setAttribute("aria-label", t("pfImpTitle"));
        ta.setAttribute("placeholder", t("importPh"));
        pkey(ta, "pf-imp-text");
        body.appendChild(ta);
        var sumBox = el("div", "small");
        sumBox.setAttribute("data-pf-impsum", "");
        body.appendChild(sumBox);
        var pv = el("button", "outline", t("importPreview"));
        pv.setAttribute("type", "button");
        pkey(pv, "pf-imp-preview");
        pv.addEventListener("click", function () { importPreview(p, ta); });
        var go = el("button", null, t("importConfirm"));
        go.setAttribute("type", "button");
        pkey(go, "pf-imp-confirm");
        disableWithReason(go, t("importNeedPreview"), "pf-imp-confirm");
        go.addEventListener("click", function () { importConfirm(p); });
        var acts = el("div", "flex");
        acts.appendChild(pv);
        acts.appendChild(go);
        body.appendChild(acts);
        openDialog(t("pfImpTitle"), body);
      }
      function updateImpButtons() {
        var pv = pfDlg("pf-imp-preview");
        var go = pfDlg("pf-imp-confirm");
        if (!pv || !go) return;
        if (S.pf.impBusy) {
          disableWithReason(pv, t("pfSaving"), "pf-imp-preview");
          disableWithReason(go, t("pfSaving"), "pf-imp-confirm");
          return;
        }
        enableNoReason(pv);
        var s = S.pf.imp && S.pf.imp.summary;
        if (s && s.valid === true) enableNoReason(go);
        else disableWithReason(go, s && s.valid === false ? t("pfImpRejected") : t("importNeedPreview"), "pf-imp-confirm");
      }
      function renderImpSummary() {
        var box = $("mktOverlay").querySelector("[data-pf-impsum]");
        if (!box) return;
        clear(box);
        var s = S.pf.imp && S.pf.imp.summary;
        if (!s) return;
        var c = isPlainObj(s.counts) ? s.counts : {};
        var line = tf("pfImpSummary", finite(c.accepted) ? c.accepted : 0, finite(c.rejected) ? c.rejected : 0, finite(c.duplicates) ? c.duplicates : 0);
        if (finite(s.sanitized) && s.sanitized > 0) line += " · " + tf("pfImpSanitized", s.sanitized);
        box.appendChild(el("div", null, line));
        (Array.isArray(s.rejected) ? s.rejected : []).slice(0, 5).forEach(function (r) {
          box.appendChild(el("div", "tiny warn", "#" + (finite(r.index) ? r.index : "?") + " " + (r.id ? String(r.id) : "") + " " + String(r.reason || "")));
        });
      }
      function importPreview(p, ta) {
        if (S.pf.impBusy) return;
        var text = String(ta.value || "");
        if (!text.trim()) { showToast(t("importBad")); return; }
        S.pf.impBusy = true;
        updateImpButtons();
        void callTool("market_action", { action: "ledger.import.preview", portfolioId: p.id, json: text }).then(function (raw) {
          S.pf.impBusy = false;
          var res = parseRes(raw);
          if (!res || res.ok === false) {
            showToast(res && res.error ? errText(res.error) : errText({ code: "bridge" }));   // 文本保留，改完重预览
            updateImpButtons();
            return;
          }
          S.pf.imp = { text: text, token: res.data.token, summary: res.data.summary };
          renderImpSummary();
          updateImpButtons();
        }).catch(function () {
          S.pf.impBusy = false;
          showToast(errText({ code: "bridge" }));
          updateImpButtons();
        });
      }
      function importConfirm(p) {
        if (S.pf.impBusy || !S.pf.imp || !S.pf.imp.token) return;
        S.pf.impBusy = true;
        updateImpButtons();
        var sent = S.pf.imp;
        void callTool("market_action", { action: "ledger.import.confirm", token: sent.token, expectedRevision: p.revision }).then(function (raw) {
          S.pf.impBusy = false;
          var res = parseRes(raw);
          if (!res || res.ok === false) {
            var err = res && res.error ? res.error : { code: "bridge" };
            if (err.code === "invalid-input" && err.detail === "token-expired") {
              S.pf.imp.token = null;   // 重新预览
              showToast(t("importTokenExpired"));
            } else {
              showToast(errText(err));   // conflict：token 已放回，重预览携新 revision
            }
            updateImpButtons();
            return;
          }
          S.pf.imp = { text: "", token: null, summary: null };
          closeOverlays();
          showToast(tf("pfImpDoneN", finite(res.data.imported) ? res.data.imported : 0));
          void fetchSection("portfolio", sectionParams("portfolio"));
          if (S.pf.id === p.id) fetchPfTxs();
        }).catch(function () {
          S.pf.impBusy = false;
          showToast(errText({ code: "bridge" }));
          updateImpButtons();
        });
      }

      /* ---------- 导出（json/csv → downloadFile；privacy 门：先人话确认再带 confirm） ---------- */
      function openPfExport(p) {
        S.pf.expAsk = false;
        var body = el("div");
        var fmtSel = el("select");
        fmtSel.setAttribute("aria-label", t("pfExpTitle"));
        pkey(fmtSel, "pf-exp-format");
        [["json", "JSON"], ["csv", "CSV"]].forEach(function (pair) {
          var o = el("option", null, pair[1]);
          o.value = pair[0];
          if (pair[0] === "json") o.selected = true;
          fmtSel.appendChild(o);
        });
        body.appendChild(pfField(t("pfExpTitle"), fmtSel));
        var askBox = el("div");
        askBox.setAttribute("data-pf-expask", "");
        body.appendChild(askBox);
        var go = el("button", null, t("pfExport"));
        go.setAttribute("type", "button");
        pkey(go, "pf-exp-go");
        go.addEventListener("click", function () { doPfExport(p, fmtSel.value, false); });
        body.appendChild(go);
        openDialog(t("pfExpTitle"), body);
      }
      function renderPfExportAsk(p, format) {
        var box = $("mktOverlay").querySelector("[data-pf-expask]");
        if (!box) return;
        clear(box);
        if (!S.pf.expAsk) return;
        box.appendChild(el("p", "small warn", t("pfPrivacyExportAsk")));
        var go = el("button", "outline", t("pfExpConfirm"));
        go.setAttribute("type", "button");
        pkey(go, "pf-exp-confirm");
        go.addEventListener("click", function () { doPfExport(p, format, true); });   // 带 confirm 二次确认（挂载记审计计数）
        box.appendChild(go);
      }
      function doPfExport(p, format, confirmed) {
        if (S.pf.expBusy || (format !== "json" && format !== "csv")) return;
        var go = pfDlg("pf-exp-go");
        S.pf.expBusy = true;
        if (go) disableWithReason(go, t("pfSaving"), "pf-exp-go");
        var input = { action: "ledger.export", portfolioId: p.id, format: format };
        if (confirmed) input.confirm = true;
        void callTool("market_action", input).then(function (raw) {
          S.pf.expBusy = false;
          var go2 = pfDlg("pf-exp-go");
          if (go2) enableNoReason(go2);
          var res = parseRes(raw);
          if (!res || res.ok === false) {
            var err = res && res.error ? res.error : { code: "bridge" };
            if (err && err.code === "privacy-locked") {
              S.pf.expAsk = true;   // 隐私门：人话确认块替换进对话框，不 toast 轰炸
              renderPfExportAsk(p, format);
              return;
            }
            showToast(errText(err));
            return;
          }
          S.pf.expAsk = false;
          renderPfExportAsk(p, format);
          var box = $("mktOverlay").querySelector("[data-pf-expask]");
          if (box) {
            var ta = el("textarea");
            ta.setAttribute("aria-label", t("pfExpTitle"));
            ta.value = res.data.payload;
            pkey(ta, "pf-exp-payload");
            box.appendChild(ta);
            if (window.zcode && typeof window.zcode.downloadFile === "function") {
              window.zcode.downloadFile({ name: "raxbox-market-portfolio-" + p.id + "." + format,
                content: res.data.payload, mediaType: format === "json" ? "application/json" : "text/csv" });
            }
          }
          showToast(t("exportDone"));
        }).catch(function () {
          S.pf.expBusy = false;
          var go3 = pfDlg("pf-exp-go");
          if (go3) enableNoReason(go3);
          showToast(errText({ code: "bridge" }));
        });
      }
      /* ---------- 工作区（市场/自选共用外壳） ---------- */
      function currentRows() {
        var snap = S.snaps[S.page];
        return snap && snap.data && Array.isArray(snap.data.items) ? snap.data.items : null;
      }
      function rowById(id) {
        var rows = currentRows();
        if (rows) {
          for (var i = 0; i < rows.length; i++) if (rows[i].instrumentId === id) return rows[i];
        }
        var mk = S.snaps.market, wk = S.snaps.watch; // 跨分节找（详情选中项可能不在当前页）
        var pools = [mk && mk.data && mk.data.items, wk && wk.data && wk.data.items];
        for (var p = 0; p < pools.length; p++) {
          var arr = pools[p];
          if (arr) for (var k = 0; k < arr.length; k++) if (arr[k].instrumentId === id) return arr[k];
        }
        return null;
      }
      function renderWorkspace(content) {
        var shell = el("section", "shell");
        shell.setAttribute("data-shell", "");
        if (S.layout === "narrow" && S.detail.instrumentId && narrowDetailOpen()) shell.classList.add("show-detail");
        shell.appendChild(buildListPane());
        shell.appendChild(buildDetailPane());
        var rail = el("aside", "right-rail");
        rail.setAttribute("data-railpane", "");
        fillRail(rail);
        shell.appendChild(rail);
        content.appendChild(shell);
      }
      function narrowDetailOpen() {
        return S.detail.instrumentId !== null && S._narrowDetail === true;
      }
      function patchWorkspace() {
        var shell = $("mktContent").querySelector("[data-shell]");
        if (!shell) { render(); return; }
        var ui = grabUI();
        // 列表 keyed patch
        var pane = shell.querySelector(".list-pane");
        if (pane) {
          var rows = currentRows() || [];
          var heat = pageMode() === "heat" && !(S.page === "watch" && S.watch.manage);
          var list = pane.querySelector(".rows");
          if (list) {
            if (heat) fillHeatCells(list, rows);
            else keyedList(list, rows);
          }
          var count = pane.querySelector("[data-rowcount]");
          if (count) count.textContent = rows.length + " " + tn("itemOne", "itemsUnit", rows.length);
        }
        // 详情与右栏整块按当前快照刷新（输入控件都在列表/弹层，详情区重建不抢焦点）
        var detailWrap = shell.querySelector("[data-detailpane]");
        if (detailWrap) {
          var nu = buildDetailPane();
          detailWrap.parentNode.replaceChild(nu, detailWrap);
        }
        var rail = shell.querySelector("[data-railpane]");
        if (rail) fillRail(rail);
        restoreUI(ui);
        narrowMarks();
      }

      /* ---------- 左栏（列表/热力图） ---------- */
      function listHeadMeta() {
        return S.page === "watch"
          ? { title: t("myWatch"), chips: watchGroups(), sel: S.watch.group, act: "group" }
          : { title: t("globalMarket"), chips: marketCategories(), sel: S.market.category, act: "cat" };
      }
      function marketCategories() {
        var snap = S.snaps.market;
        var cats = snap && snap.data && snap.data.categories;
        if (!Array.isArray(cats) || !cats.length) return [{ id: "all", count: 0 }];
        return cats;
      }
      function watchGroups() {
        var snap = S.snaps.watch;
        var gs = snap && snap.data && snap.data.groups;
        if (!Array.isArray(gs) || !gs.length) return [{ id: "all", name: null, count: 0 }];
        return gs;
      }
      function buildListPane() {
        var meta = listHeadMeta();
        var pane = el("aside", "list-pane");
        pane.setAttribute("data-scrollkey", "list");
        var head = el("div", "pane-head");
        head.appendChild(el("span", "pane-title", meta.title));
        var tools = el("div", "pane-tools");   // 计数与图标按钮成组靠右：栏窄／字号大时装不下就整组换行，不会有谁落单到标题下面
        var rows = currentRows() || [];
        var count = el("span", "small muted", S.page === "watch"
          ? tf("watchLimitN", rows.length, watchLimits().watchlistMax)   // 上限 200 如实呈现（G）
          : rows.length + " " + tn("itemOne", "itemsUnit", rows.length));
        count.setAttribute("data-rowcount", "");
        tools.appendChild(count);
        var curveBtn = null;
        if (S.page === "market" && S.market.category === "macro") {
          curveBtn = el("button", "outline", t("curveEntry"));
          curveBtn.setAttribute("type", "button");
          curveBtn.setAttribute("data-tool", "curve");
          pkey(curveBtn, "curve");
          curveBtn.addEventListener("click", openCurve);   // 宏观芯片下的收益率曲线入口（F/G27）
        }
        var manageRow = null;
        if (S.page === "watch" && S.watch.manage) {
          manageRow = el("div", "manage-row");   // 批量管理的按钮独占标题下面一行：最多八个，比栏宽时在行内折行，不挤出栏外、也不拆散图标按钮
          manageRow.appendChild(manageTools());
        } else if (S.page === "watch") {
          var add = iconBtn("plus", t("addAsset"), "search", "add-asset");   // 与头栏「搜索资产」同图标：焦点键分开
          add.addEventListener("click", openSearch);
          tools.appendChild(add);
        }
        if (S.page === "market" || S.page === "watch") {
          var modeOn = pageMode() === "heat";
          var modeBtn = iconBtn(modeOn ? "list" : "grid", modeOn ? t("modeList") : t("modeHeat"), "mode");
          modeBtn.addEventListener("click", function () {
            if (S.page === "watch") S.watch.mode = S.watch.mode === "heat" ? "list" : "heat";
            else S.market.mode = S.market.mode === "heat" ? "list" : "heat";
            patchOrRender(true);
          });
          tools.appendChild(modeBtn);
        }
        var moreBtn = iconBtn("more", t("moreActions"), "listmenu");
        moreBtn.addEventListener("click", function () { openListMenu(moreBtn); });
        tools.appendChild(moreBtn);
        head.appendChild(tools);
        if (manageRow) head.appendChild(manageRow);
        if (curveBtn) {   // 曲线入口独占标题下面一行：挤在标题行里，栏窄时（两栏布局的列表只有 300 多像素）会把「更多」挤到下一行落单
          var curveRow = el("div", "curve-row");
          curveRow.appendChild(curveBtn);
          head.appendChild(curveRow);
        }
        pane.appendChild(head);
        // chips
        var chips = el("div", "chips");
        meta.chips.forEach(function (c) {
          var label;
          if (c.name != null) label = nameOf(c.name, S.locale);            // 用户组以快照 name 为准
          else if (c.id === "all") label = t("groupAll");
          else label = t("cat_" + c.id) !== "cat_" + c.id ? t("cat_" + c.id) : c.id; // 目录分类/内置组按 id 本地化
          var b = el("button", null, label);
          b.setAttribute("type", "button");
          if (finite(c.count)) b.setAttribute("aria-label", label + " · " + c.count);
          if (meta.sel === c.id) b.classList.add("sel");
          b.setAttribute("data-pkey", "chip:" + S.page + ":" + c.id);
          b.addEventListener("click", function () {
            if (S.page === "watch") S.watch.group = c.id; else S.market.category = c.id;
            closeOverlays();
            dropStaleIntent(S.page);   // 新选择下面不拿旧类目 / 旧分组的行充数（R05）
            render();
            void fetchSection(S.page, sectionParams(S.page));
          });
          chips.appendChild(b);
        });
        pane.appendChild(chips);
        // 表头
        var thead = el("div", "table-head");
        thead.appendChild(el("span", null, t("colAsset")));
        thead.appendChild(el("span", "right", t("colSpark")));
        var sortBtn = el("button", "right", t("colQuote") + " " + (S.market.sort === "change_desc" || (S.page === "watch" && S.watch.sort === "change_desc") ? "↓" : "↕"));
        sortBtn.setAttribute("type", "button");
        sortBtn.setAttribute("aria-label", t("sortChangeDesc"));
        sortBtn.setAttribute("data-pkey", "sort");
        sortBtn.addEventListener("click", function () { toggleSort(); });
        thead.appendChild(sortBtn);
        pane.appendChild(thead);
        // 行区（分节失败 → 错误空态，不留无解释的空白）
        var listSnap = S.snaps[S.page];
        var list = el("div", "rows");
        list.setAttribute("role", "listbox");
        list.addEventListener("keydown", onListKey);   // 键盘 Up/Down（热力图四方向）：见 onListKey
        // 首帧未到（或切换类目 / 分组后旧意图的帧已撤下）＝加载态；分节失败 → 错误空态；有帧且为空才是「没有匹配资产」
        if (!listSnap) list.appendChild(el("div", "empty", t("loading")));
        else if (listSnap.ok === false && !listSnap.data) {
          list.appendChild(el("div", "empty", errText(listSnap.error)));
        } else if (pageMode() === "heat" && !(S.page === "watch" && S.watch.manage)) fillHeatCells(list, rows);
        else keyedList(list, rows);
        if (listSnap && listSnap.ok !== false && !rows.length) list.appendChild(el("div", "empty", t("noMatch")));
        pane.appendChild(list);
        pane.appendChild(el("div", "footer-note", S.page === "watch" ? t("manageHint") : t("browseHint")));
        return pane;
      }
      function toggleSort() {
        if (S.page === "watch") {
          S.watch.sort = S.watch.sort === "change_desc" ? "manual" : "change_desc";
        } else {
          S.market.sort = S.market.sort === "change_desc" ? "default" : "change_desc";
        }
        dropStaleIntent(S.page);
        render();
        void fetchSection(S.page, sectionParams(S.page));
      }
      // 列表键盘（PRODUCT §A「键盘 Up/Down/Enter」）。
      // 宽/中档（列表与详情并排）：上下键移动「选中」，详情随动，焦点跟到新行。
      // 窄档（选中即进详情）：上下键只移动焦点、不发详情请求，Enter 才选中并进详情——否则每按一下都被带离列表。
      // Enter 不在这里处理：行是原生按钮，Enter/空格由浏览器触发 click（与鼠标同一入口）。
      // 热力图同属资产网格：左右 ±1、上下 ±一行（宽/中档 3 列、窄档 2 列，与 CSS 一致）。到头原地不动，也不让页面滚动。
      function onListKey(ev) {
        var k = ev && ev.key;
        var cols = 0;
        if (k === "ArrowDown") cols = 1;
        else if (k === "ArrowUp") cols = -1;
        else if (k === "ArrowRight") cols = 1;
        else if (k === "ArrowLeft") cols = -1;
        else return;
        var list = $("mktContent").querySelector(".rows");
        if (!list) return;
        var cells = Array.prototype.slice.call(list.querySelectorAll("[data-asset-select]"));
        if (!cells.length) return;
        var heat = list.classList.contains("heatmap");
        if (heat) { if (k === "ArrowDown" || k === "ArrowUp") cols *= S.layout === "narrow" ? 2 : 3; }   // 上下＝一行（窄档 2 列、其余 3 列）
        else if (k === "ArrowLeft" || k === "ArrowRight") return;   // 列表态只管上下
        var i = cells.indexOf(document.activeElement);
        var j = i < 0 ? 0 : Math.max(0, Math.min(cells.length - 1, i + cols));
        if (ev.preventDefault) ev.preventDefault();
        if (j === i) return;
        var node = cells[j];
        if (node.focus) node.focus();
        if (S.layout !== "narrow") selectInstrument(node.getAttribute("data-asset-select"));   // 全渲后行节点重建，焦点由 data-pkey 恢复
        var live = $("mktContent").querySelector('[data-pkey="' + (heat ? "heat:" : "row:") + node.getAttribute("data-asset-select") + '"]');
        if (live && live.scrollIntoView) live.scrollIntoView({ block: "nearest" });
      }
      function pageMode() {
        return (S.page === "watch" ? S.watch.mode : S.market.mode) || "list";
      }
      function rowLabel(row) {
        return nameOf(row.name, S.locale) || row.symbol || row.instrumentId;
      }
      // keyed patch：行按 instrumentId 复用节点，只改文本/类名（R10）
      function keyedList(list, rows) {
        list.classList.remove("heatmap");   // 列表态撤掉热力网格容器类
        var existing = {};
        var kids = Array.prototype.slice.call(list.children);
        kids.forEach(function (k) {
          var id = k.getAttribute("data-instrument-id");
          if (id && existing[id] === undefined) existing[id] = k;
        });
        var keep = {};
        rows.forEach(function (row, i) {
          var node = existing[row.instrumentId];
          if (node && (node.tagName !== "BUTTON" || S.watch.manage)) {
            // 结构不符（热力格复用 / 管理态重建）：旧节点先摘除再重建，防同 id 双节点
            list.removeChild(node);
            existing[row.instrumentId] = null;
            node = null;
          }
          if (!node) node = buildRow(row);
          else updateRow(node, row);
          keep[row.instrumentId] = true;
          var ref = list.children[i] || null;
          if (ref !== node) list.insertBefore(node, ref);
        });
        kids.forEach(function (k) {
          var id = k.getAttribute("data-instrument-id");
          // 只回收自己管理的行节点；错误/空态说明等无 id 节点保留（patch 不清解释性内容）
          if (id && !keep[id]) list.removeChild(k);
        });
      }
      function buildRow(row) {
        var b = el("button", "asset-row");
        b.setAttribute("type", "button");
        b.setAttribute("data-instrument-id", row.instrumentId);
        b.setAttribute("data-asset-select", row.instrumentId);   // R01：可点击资产选择的稳定命名基线
        b.setAttribute("data-pkey", "row:" + row.instrumentId);
        b.addEventListener("click", function () { selectInstrument(row.instrumentId); });
        b.addEventListener("contextmenu", function (ev) {
          ev.preventDefault();
          openRowMenu(ev, row.instrumentId);
        });
        if (S.page === "watch" && S.watch.manage) {
          // 拖拽排序（manual 序才可用；HTML5 DnD，放手后 watch.reorder CAS 提交 —— G/R22）
          var canDrag = S.watch.sort === "manual";
          b.setAttribute("draggable", canDrag ? "true" : "false");
          b.title = canDrag ? t("dragHandle") : t("dragDisabled");
          if (canDrag) {
            b.addEventListener("dragstart", function (ev) {
              S._dragId = row.instrumentId;
              if (ev && ev.dataTransfer) { ev.dataTransfer.effectAllowed = "move"; ev.dataTransfer.setData("text/plain", row.instrumentId); }
            });
            b.addEventListener("dragend", function () { S._dragId = null; });
            b.addEventListener("dragover", function (ev) {
              if (!S._dragId || S._dragId === row.instrumentId) return;
              if (ev && ev.preventDefault) ev.preventDefault();
              b.classList.add("drop-mark");   // 插入位指示
            });
            b.addEventListener("dragleave", function () { b.classList.remove("drop-mark"); });
            b.addEventListener("drop", function (ev) {
              b.classList.remove("drop-mark");
              if (!S._dragId || S._dragId === row.instrumentId) return;
              if (ev && ev.preventDefault) ev.preventDefault();
              var rows = currentRows() || [];
              var order = rows.map(function (r) { return r.instrumentId; });
              var fromI = order.indexOf(S._dragId);
              if (fromI < 0) { S._dragId = null; return; }
              var overRect = b.getBoundingClientRect ? b.getBoundingClientRect() : { top: 0, height: 0 };
              var before = !(ev && finite(ev.clientY) && overRect.height && ev.clientY >= overRect.top + overRect.height / 2);
              order.splice(fromI, 1);
              var targetI = order.indexOf(row.instrumentId);
              order.splice(before ? targetI : targetI + 1, 0, S._dragId);
              S._dragId = null;
              commitReorder(order);
            });
          }
        }
        updateRow(b, row);
        return b;
      }
      function updateRow(node, row) {
        if (node.getAttribute("data-instrument-id") !== row.instrumentId) node.setAttribute("data-instrument-id", row.instrumentId);
        node.classList.toggle("selected", S.detail.instrumentId === row.instrumentId);
        node.setAttribute("aria-pressed", S.detail.instrumentId === row.instrumentId ? "true" : "false");
        clear(node);
        // 名称 / 代码 + 过期缓存标
        var nameBox = el("span");
        nameBox.appendChild(el("div", "asset-name", rowLabel(row)));
        var sym = el("div", "symbol", row.symbol || "");
        if (row.quality && row.quality.freshness === "stale") sym.textContent += " · " + t("cached");
        nameBox.appendChild(sym);
        // 自选页：所属分组的徽标（一个资产可属多个组；契约 §4 watch.group.assign）
        if (S.page === "watch" && Array.isArray(row.groups) && row.groups.length) {
          var gDefs = watchGroups();
          row.groups.slice(0, 3).forEach(function (gid) {
            var gDef = null;
            for (var gi = 0; gi < gDefs.length; gi++) if (gDefs[gi].id === gid) { gDef = gDefs[gi]; break; }
            if (!gDef) return;
            nameBox.appendChild(el("span", "badge", gDef.name != null ? nameOf(gDef.name, S.locale) : gid));
            nameBox.appendChild(document.createTextNode(" "));
          });
          if (row.groups.length > 3) nameBox.appendChild(el("span", "tiny muted", "+" + (row.groups.length - 3)));
        }
        node.appendChild(nameBox);
        // 迷你趋势：有真实点才画（画布常在，无数据不落笔）。快照没内嵌 spark 时用本会话已取到的（契约 §3.4）
        var sparkWrap = el("span");
        var cv = el("canvas", "spark");
        cv.setAttribute("aria-hidden", "true");
        sparkWrap.appendChild(cv);
        node.appendChild(sparkWrap);
        var got = rowSpark(row);
        drawWhenLaidOut(cv, function () { drawSpark(cv, got ? got.points : null); });
        // 现价 / 涨跌幅（逐行真值；不可用/无源分开呈现 —— R02/R03）
        var q = row.quote;
        var quoteBox = el("span", "right");
        if (!q) {
          quoteBox.appendChild(el("div", "quote num", "—"));
          var na = el("div", "move num muted", row.error && row.error.detail === "no-source" ? t("noSourceShort") : t("quoteNA"));
          na.title = row.error ? errText(row.error) : "";
          quoteBox.appendChild(na);
        } else {
          quoteBox.appendChild(el("div", "quote num", fmtNum(q.price, row.precision)));
          quoteBox.appendChild(el("div", "move num" + dirOf(q.changePercent), fmtPct(q.changePercent)));
        }
        node.appendChild(quoteBox);
        // 管理态：勾选（批量编辑）/ 上移 / 下移 / 高频钉选 / 移除
        if (S.page === "watch" && S.watch.manage) {
          var tools = el("span", "row-manage");
          var picked = !!S.watch.selected[row.instrumentId];
          var pick = miniBtn("check", tf(picked ? "unselectRow" : "selectRow", rowLabel(row)), function () {
            if (S.watch.selected[row.instrumentId]) delete S.watch.selected[row.instrumentId];
            else S.watch.selected[row.instrumentId] = true;
            render();   // 行内勾选态与头部的「批量操作（N）」一起更新；焦点经 data-pkey 回到本按钮
          });
          pick.setAttribute("data-pkey", "pick:" + row.instrumentId);
          pick.setAttribute("aria-pressed", picked ? "true" : "false");
          tools.appendChild(pick);
          tools.appendChild(miniBtn("up", t("moveUp"), function () { moveRow(row.instrumentId, -1); }, "row-up:" + row.instrumentId));
          tools.appendChild(miniBtn("down", t("moveDown"), function () { moveRow(row.instrumentId, 1); }, "row-down:" + row.instrumentId));
          var hfMax = watchLimits().highFreqMax;
          var hfFull = !row.highFreq && finite(hfMax) && watchHfCount() >= hfMax;
          var hf = miniBtn("star", row.highFreq ? t("hfUnpin") : (hfFull ? tf("hfMax", hfMax) : t("hfPin")), function () {
            void doAction({ action: "watch.setHighFreq", instrumentId: row.instrumentId, pinned: !row.highFreq });
          });
          hf.setAttribute("data-pkey", "row-hf:" + row.instrumentId);
          if (hfFull) hf.disabled = true;   // 满 12 个：禁用并说明（G）
          tools.appendChild(hf);
          tools.appendChild(miniBtn("trash", t("removeWatch"), function () { void doAction({ action: "watch.remove", instrumentId: row.instrumentId }); }, "row-remove:" + row.instrumentId));
          node.appendChild(tools);
        }
      }
      function watchLimits() {
        var snap = S.snaps.watch;
        return (snap && snap.data && snap.data.limits) || { watchlistMax: 200, highFreqMax: 12, groupsMax: 24 };
      }
      function watchHfCount() {
        var wl = S.snaps.settings && S.snaps.settings.data && S.snaps.settings.data.watchlist;
        if (wl && finite(wl.highFreq)) return wl.highFreq;
        var rows = currentRows() || [];
        return rows.filter(function (r) { return r.highFreq === true; }).length;
      }
      function miniBtn(icon, label, run, key) {
        var b = el("button", null);
        b.setAttribute("type", "button");
        b.setAttribute("aria-label", label);
        b.setAttribute("title", label);
        b.setAttribute("data-pkey", key);
        b.appendChild(svgIcon(icon));
        b.addEventListener("click", function (ev) { ev.stopPropagation(); run(); });
        return b;
      }
      // 热力图：等面积格子，涨跌幅三档着色；过期/不可用不染色显示中性；范围/分档/样本说明
      function fillHeatCells(list, rows) {
        clear(list);
        list.classList.add("heatmap");   // 等面积网格容器（3 列；窄栏 2 列）
        var hi = -Infinity, lo = Infinity;
        rows.forEach(function (r) {
          var c = r.quote && r.quote.changePercent;
          if (heatColorable(r) && finite(c)) { if (c > hi) hi = c; if (c < lo) lo = c; }
        });
        rows.forEach(function (row) {
          var c = row.quote && row.quote.changePercent;
          var paintable = heatColorable(row) && finite(c);
          var cls = "heat";
          if (paintable) {
            cls += c >= 0 ? " up" : " down";
            var abs = Math.abs(c);
            if (abs < 1) cls += " t1";
            else if (abs < 2) cls += " t2";   // 三档深浅；≥2% 全饱和
          } else {
            cls += " neutral";   // 过期／不可用：中性，不染色（G）
          }
          var cell = el("button", cls);
          cell.setAttribute("type", "button");
          cell.setAttribute("data-instrument-id", row.instrumentId);
          cell.setAttribute("data-asset-select", row.instrumentId);   // R01：热力格同样可选中资产
          cell.setAttribute("data-pkey", "heat:" + row.instrumentId); // 重渲后恢复键盘焦点
          cell.setAttribute("title", rowLabel(row) + " · " + (finite(c) ? fmtPct(c) : t("heatNeutral")) +
            " · " + (row.quality ? (t("fr_" + (row.quality.freshness || "unknown")) !== "fr_" + (row.quality.freshness || "unknown") ? t("fr_" + (row.quality.freshness || "unknown")) : (row.quality.freshness || "")) : ""));
          cell.appendChild(el("span", null, rowLabel(row)));
          cell.appendChild(el("b", "num", finite(c) ? fmtPct(c) : "—"));
          cell.addEventListener("click", function () { selectInstrument(row.instrumentId); });
          list.appendChild(cell);
        });
        var note = el("div", "footer-note", finite(hi) ? tf("heatNote", fmtPct(lo), fmtPct(hi), rows.length) : t("heatRangeNone"));
        list.appendChild(note);
        list.appendChild(el("div", "footer-note", tf("heatLegend", 1, 2)));
      }
      // 数据只取行自己的 quote.changePercent 与 quality.freshness：过期/未知 freshness 不染色
      function heatColorable(row) {
        var fr = row && row.quality && row.quality.freshness;
        return fr === "live" || fr === "delayed";
      }
      // 自选手动排序（键盘等价入口；拖拽在 manage 工具上）
      function moveRow(id, dir) {
        var snap = S.snaps.watch;
        var rows = snap && snap.data && snap.data.items;
        if (!rows) return;
        var order = rows.map(function (r) { return r.instrumentId; });
        var i = order.indexOf(id);
        var j = i + dir;
        if (i < 0 || j < 0 || j >= order.length) return;
        var tmp = order[i]; order[i] = order[j]; order[j] = tmp;
        commitReorder(order);
      }
      function commitReorder(order) {
        var snap = S.snaps.watch;
        var rev = snap && snap.data ? snap.data.revision : 0;
        void doAction({ action: "watch.reorder", order: order, expectedRevision: finite(rev) ? rev : 0 })
          .then(function (res) {
            if (res && res.ok) showToast(t("reorderDone"));
            else if (res && res.error && res.error.code === "conflict") showToast(t("reorderConflict")); // 冲突专属文案（doAction 的通用提示会被覆盖）
          });
      }

      /* ---------- 右键菜单（收藏/移除、创建预警、设为输入框行情芯片、加入分组） ---------- */
      function openRowMenu(ev, id) {
        var row = rowById(id);
        var items = [];
        if (row && row.watched) items.push({ label: t("removeWatch"), run: function () { void doAction({ action: "watch.remove", instrumentId: id }); } });
        else items.push({ label: t("addWatch"), run: function () { void doAction({ action: "watch.add", instrumentId: id }); } });
        items.push({ label: t("createAlert"), run: function () { openAlertDialog(id); } });
        items.push({ label: t("setChip"), run: function () { void doAction({ action: "watch.setChip", instrumentId: id }).then(function (r) { if (r && r.ok) showToast(t("chipSet")); }); } });
        if (row && row.watched) {   // 高频钉选：满 12 个禁用并说明（G/R22）
          var hfMaxM = watchLimits().highFreqMax;
          var hfFullM = !row.highFreq && watchHfCount() >= hfMaxM;
          items.push({
            label: row.highFreq ? t("hfUnpin") : t("hfPin"),
            disabled: hfFullM,
            reason: hfFullM ? tf("hfMax", hfMaxM) : "",
            run: function () { void doAction({ action: "watch.setHighFreq", instrumentId: id, pinned: !row.highFreq }); }
          });
        }
        var groups = watchGroups().filter(function (g) { return g.id !== "all"; });
        var anchor = ev.target && ev.target.closest ? ev.target.closest(".asset-row") || ev.target : document.body;
        if (groups.length) {
          // 已在的组标 ✓、点了移出；没在的组点了加入。契约 §4：assign 只加入，groupId:null 才移出（且是移出全部）
          var inGroups = row && Array.isArray(row.groups) ? row.groups : [];
          groups.forEach(function (g) {
            var member = inGroups.indexOf(g.id) >= 0;
            items.push({
              label: (member ? "✓ " : "") + t(member ? "removeFromGroup" : "addToGroup") + " · " + (g.name != null ? nameOf(g.name, S.locale) : g.id),
              run: function () { void setGroupMembership(row, g.id, !member); }
            });
          });
        } else if (!S.snaps.watch) {
          // 组清单还没拉过：懒拉一次自选快照后重开菜单（菜单不假造组名）
          items.push({
            label: t("addToGroup") + " ›",
            run: function () {
              void fetchSection("watch", sectionParams("watch")).then(function () { openRowMenu(ev, id); });
            }
          });
        } else items.push({ label: t("noGroups"), disabled: true });
        openMenu(anchor, items);
      }
      // 加入 / 移出分组（契约 §4 watch.group.assign：assign 只加入；groupId:null＝移出全部分组）。
      // 没在自选里的行先加自选（挂载只接受自选内的资产）；移出单个组＝先移出全部，再把其余的组逐个加回。
      async function setGroupMembership(row, gid, add) {
        var id = row.instrumentId;
        if (!row.watched) {
          var added = await doAction({ action: "watch.add", instrumentId: id });
          if (!added || added.ok === false) return;
        }
        var r = await doAction({ action: "watch.group.assign", instrumentId: id, groupId: add ? gid : null });
        if (!r || r.ok === false) return;
        if (!add) {
          var keep = (Array.isArray(row.groups) ? row.groups : []).filter(function (x) { return x !== gid; });
          for (var i = 0; i < keep.length; i++) {
            var back = await doAction({ action: "watch.group.assign", instrumentId: id, groupId: keep[i] });
            if (!back || back.ok === false) return;
          }
        }
        showToast(t(add ? "groupAssigned" : "groupRemoved"));
      }
      // 更多菜单（列表头）
      function openListMenu(anchor) {
        var items = [
          { label: S.market.sort === "change_desc" ? t("sortDefault") : t("sortChangeDesc"), run: toggleSort }
        ];
        if (S.page === "watch") {
          items.push({ label: t("sortName"), run: function () { S.watch.sort = "name"; dropStaleIntent("watch"); render(); void fetchSection("watch", sectionParams("watch")); } });
          items.push({ label: t("sortManual"), run: function () { S.watch.sort = "manual"; dropStaleIntent("watch"); render(); void fetchSection("watch", sectionParams("watch")); } });
          items.push({ label: t(S.watch.manage ? "manageDone" : "manage"), run: function () { S.watch.manage = !S.watch.manage; S.watch.selected = {}; render(); } });
          items.push({ label: t("importJson"), run: openImportDialog });
          items.push({ label: t("exportJson"), run: exportWatch });
        }
        items.push({ label: t("manageSources"), run: function () { gotoSecondary("settings"); } });   /* settings 是次级页：不在 PAGES，gotoPage 会静默 return（v800 真机反馈修复） */
        openMenu(anchor, items);
      }

      /* ---------- 详情区 ---------- */
      function buildDetailPane() {
        var wrap = el("section", "detail");
        wrap.setAttribute("data-detailpane", "");
        wrap.setAttribute("data-scrollkey", "detail");
        var d = S.snaps.detail;
        if (!S.detail.instrumentId) {
          // 自选页只有「列表回来了且确实为空」才说自选为空：还没回来 / 取数失败 / 有资产没选中，都不下这个结论
          var wk = S.page === "watch" ? S.snaps.watch : null;
          var trulyEmpty = !!(wk && wk.data && Array.isArray(wk.data.items) && !wk.data.items.length);   // 契约：data 非空即 ok
          wrap.appendChild(el("div", "empty", trulyEmpty ? t("watchEmpty") : t("browseHint")));
          return wrap;
        }
        if (!d || !d.data) {
          // R01：换资产/换周期立即置加载态，不残留旧序列
          wrap.appendChild(el("div", "empty", d && d.error ? errText(d.error) : t("loading")));
          return wrap;
        }
        var data = d.data;
        var inst = data.instrument || {};
        var row = rowById(inst.instrumentId) || {};
        var quote = data.quote !== undefined ? data.quote : row.quote;
        // 来源／时间／质量：分节级优先（契约 §1：单一来源的分节才有），没有就取 data 里的报价块（契约 §3.3）。
        // 挂载不给 detail 填分节级这几个字段——此前只读分节级，生产里来源与时间恒为「—」、价格行从不出市况和过期警示。
        var dqFrame = isPlainObj(d.quality) ? d.quality : null;
        var dq = dqFrame || (isPlainObj(data.quality) ? data.quality : null);
        var dsrc = isPlainObj(d.source) && d.source.providerId ? d.source : data.source;
        var dtm = isPlainObj(d.timing) && finite(d.timing.fetchedAt) ? d.timing : (isPlainObj(data.timing) ? data.timing : null);
        var derr = data.error || d.error;
        // 顶行：返回（窄栏）+ 名称/代码 + 星标/铃铛/展开
        var top = el("div", "detail-top flex wrap");
        var back = el("button", "back icon");
        back.setAttribute("type", "button");
        back.setAttribute("aria-label", t("backToList"));
        back.setAttribute("data-tool", "back");
        pkey(back, "back");
        back.appendChild(svgIcon("back"));
        back.addEventListener("click", closeNarrowDetail);
        top.appendChild(back);
        top.appendChild(el("span", "asset-title", nameOf(inst.name, S.locale)));
        top.appendChild(el("span", "muted small mono", inst.symbol || ""));
        top.appendChild(el("div", "grow"));
        var star = iconBtn("star", row.watched || data.watched ? t("removeWatch") : t("addWatch"), "favorite");
        if (row.watched || data.watched) star.classList.add("sel");
        star.addEventListener("click", function () {
          void doAction({ action: (row.watched || data.watched) ? "watch.remove" : "watch.add", instrumentId: inst.instrumentId });
        });
        top.appendChild(star);
        var bell = iconBtn("bell", t("createAlert"), "create-alert");
        bell.addEventListener("click", function () { openAlertDialog(inst.instrumentId); });
        top.appendChild(bell);
        var expand = iconBtn("expand", t("sub_overview"), "expand");
        expand.addEventListener("click", function () {
          if (S.layout === "narrow") { S._narrowDetail = true; patchOrRender(true); }
          else showToast(t("browseHint"));
        });
        top.appendChild(expand);
        wrap.appendChild(top);
        // 价格 + 单位；涨跌幅 + 时间/状态文案（R03：data+error 并存 → 报价 + 过期警示）
        var q = quote || {};
        var priceRow = el("div", "flex wrap");
        var price = el("span", "price num", quote ? fmtNum(q.price, inst.precision) : "—");
        priceRow.appendChild(price);
        priceRow.appendChild(el("span", "muted small", q.quoteUnit || inst.quoteUnit || inst.currency || ""));
        wrap.appendChild(priceRow);
        var chgRow = el("div", "flex wrap");
        chgRow.appendChild(el("span", "num" + dirOf(q.changePercent), quote ? fmtPct(q.changePercent) : "—"));
        var stateNote = el("span", "small muted");
        // 过期判定两级取并集：哪一级说是保底数据就按保底说话（宁可多警示，不把过期报价当实时）
        var staleHere = (dqFrame && dqFrame.freshness === "stale") || (isPlainObj(data.quality) && data.quality.freshness === "stale");
        if (staleHere) {
          stateNote.textContent = t("lastGood") + " · " + fmtTime(dtm && dtm.fetchedAt);
          stateNote.classList.add("warn");
        } else if (derr) {
          stateNote.textContent = errText(derr);
          stateNote.classList.add("warn");
        } else {
          // 状态位照实写成文字：延迟／时效未知要标注；市况未知不能只剩一个光秃秃的时间戳
          var fq = dq || {};
          var notes = [];
          if (fq.freshness === "delayed") notes.push(t("frNote_delayed"));
          else if (fq.freshness === "unknown") notes.push(t("frNote_unknown"));
          notes.push(fq.marketStatus && fq.marketStatus !== "unknown" ? mktStatusText(fq.marketStatus)
            : fq.marketStatus === "unknown" ? t("msUnknownNote") : null);
          notes.push(fmtTime(dtm && dtm.fetchedAt));
          stateNote.textContent = notes.filter(Boolean).join(" · ");
        }
        chgRow.appendChild(stateNote);
        wrap.appendChild(chgRow);
        // 今开/最高/最低/昨收（仅真值，缺失「—」）
        var info = el("div", "quote-info");
        [[t("openHigh"), q.open], [t("high"), q.high], [t("low"), q.low], [t("prevClose"), q.previousClose]].forEach(function (pair) {
          var cell = el("div");
          cell.appendChild(el("span", "small muted", pair[0]));
          cell.appendChild(el("strong", "num", fmtNum(pair[1], inst.precision)));
          info.appendChild(cell);
        });
        wrap.appendChild(info);
        // 周期条（periods[].available===false 禁用并显示原因）
        var chart = data.chart || {};
        var pbar = el("div", "chart-toolbar");
        var periods = Array.isArray(data.periods) ? data.periods : [];
        periods.forEach(function (p) {
          var b = el("button", null, t("period_" + p.id) !== "period_" + p.id ? t("period_" + p.id) : p.id);
          b.setAttribute("type", "button");
          b.setAttribute("data-period", p.id);
          b.setAttribute("data-pkey", "period:" + p.id);
          if (String(p.id) === String(data.period || S.detail.period)) b.classList.add("sel");
          if (p.available === false) {
            b.disabled = true;
            var why = p.reason ? reasonText(p.reason) : t("reason_generic");
            b.title = why;
            b.setAttribute("aria-label", t("period_" + p.id) + " · " + why);
          } else {
            b.addEventListener("click", function () { switchPeriod(p.id); });
          }
          pbar.appendChild(b);
        });
        pbar.appendChild(el("div", "grow"));
        // 指标条：MA/EMA/BOLL 叠加主图；MACD/RSI 独立副图（各自纵轴）；KDJ 只在 K 线模式出现
        ["ma", "ema", "boll", "macd", "rsi"].forEach(function (key) {
          var b = el("button", null, t("ind_" + key));
          b.setAttribute("type", "button");
          b.setAttribute("data-ind", key);
          b.setAttribute("data-pkey", "ind:" + key);
          if (S.detail.indicator === key) b.classList.add("sel");
          b.addEventListener("click", function () { switchIndicator(key); });
          pbar.appendChild(b);
        });
        if (chart.kind === "candle") {
          var kb = el("button", null, t("ind_kdj"));
          kb.setAttribute("type", "button");
          kb.setAttribute("data-ind", "kdj");
          kb.setAttribute("data-pkey", "ind:kdj");
          if (S.detail.indicator === "kdj") kb.classList.add("sel");
          kb.addEventListener("click", function () { switchIndicator("kdj"); });
          pbar.appendChild(kb);
        }
        var noneB = el("button", null, t("ind_none"));
        noneB.setAttribute("type", "button");
        noneB.setAttribute("data-ind", "none");
        noneB.setAttribute("data-pkey", "ind:none");
        if (S.detail.indicator === "none") noneB.classList.add("sel");
        noneB.addEventListener("click", function () { switchIndicator("none"); });
        pbar.appendChild(noneB);
        // 对比（宏观资产不可比：入口直接不给，避免必然失败的请求）
        if (inst.kind !== "macro") {
          var cmpBtn = el("button", S.detail.compare ? "sel" : "", S.detail.compare ? t("cmpClear") : t("cmpBtn"));
          cmpBtn.setAttribute("type", "button");
          cmpBtn.setAttribute("data-tool", "compare");
          pkey(cmpBtn, "compare");
          cmpBtn.addEventListener("click", function () {
            if (S.detail.compare) { S.detail.compare = null; render(); void fetchSection("detail", sectionParams("detail")); }
            else openComparePicker(inst);
          });
          pbar.appendChild(cmpBtn);
        }
        wrap.appendChild(pbar);
        // 图例 + 缩放
        var legend = el("div", "chart-legend");
        var legendText = chart.kind === "candle" ? t("legendCandle")
          : chart.kind === "macro" ? t("legendMacro")
          : chart.kind === "line" ? t("legendLine") : t("legendNone");
        legend.appendChild(el("span", null, legendText));
        if (chart.notes && chart.notes.indexOf("aggregated-from-daily") >= 0) legend.appendChild(el("span", null, t("legendAgg")));
        if (S.detail.indicator !== "none") {
          var indLabel = el("span", null, t("ind_" + S.detail.indicator));
          if (["ma", "ema", "boll"].indexOf(S.detail.indicator) >= 0) indLabel.style.color = "var(--mkt-gold)";
          legend.appendChild(indLabel);
        }
        var chartStale = !!(chart.error && chart.data && chart.data.stale === true);   // 保底图：序列照画＋过期警示
        if (staleHere || chartStale) {
          var lg = el("span", "warn", t("lastGood"));
          legend.appendChild(lg);
        }
        // 对比：ok → 两个资产名与各自区间涨跌；失败 → 可读原因（不画假线）
        var cmp = data.compare;
        if (S.detail.compare && cmp) {
          if (cmp.ok === true) {
            var chgOf = function (pts, k) {
              var first = null, last = null;
              (pts || []).forEach(function (p) { if (finite(p && p[k])) { if (first === null) first = p[k]; last = p[k]; } });
              return first ? (last / first - 1) * 100 : null;
            };
            var ca = chgOf(cmp.points, "a"), cb = chgOf(cmp.points, "b");
            var cmpName = rowById(cmp.instrumentId);
            legend.appendChild(el("span", "num",
              t("cmpActive") + " · " + rowLabel({ name: inst.name, symbol: inst.symbol, instrumentId: inst.instrumentId }) + " " + fmtPct(ca) +
              " / " + (cmpName ? rowLabel(cmpName) : cmp.instrumentId) + " " + fmtPct(cb)));
          } else {
            legend.appendChild(el("span", "warn", t("cmpActive") + " · " + reasonText(cmp.reason)));
          }
        }
        // 缺口 / 复权 / 历史深度如实标注（PRODUCT §B「历史深度、复权和缺口明确」）：线图的缺口数按绘制同一条判据数
        var chartPts = validPoints(chart.points);
        var chartBars = validBars(chart.bars);
        var candlesHere = Array.isArray(chart.bars) && chart.bars.length > 0;
        if (!candlesHere && chartPts.length > 1) {
          var gapN = splitSegments(chartPts).length - 1;
          if (gapN > 0) legend.appendChild(el("span", "warn", tf("legendGaps", gapN)));
          if (chartPts.length) legend.appendChild(el("span", null, tf("legendDepthPts", chartPts.length)));
        } else if (candlesHere && chartBars.length) {
          legend.appendChild(el("span", null, t("legendAdj") + " " + adjText(chart.adjustment)));
          legend.appendChild(el("span", null, tf(chartBars.length === 1 ? "legendDepthBarsOne" : "legendDepthBars", chartBars.length, fmtDate(chartBars[0].timestamp), fmtDate(chartBars[chartBars.length - 1].timestamp))));
        }
        legend.appendChild(el("div", "grow"));
        if (chartPts.length || chartBars.length) legend.appendChild(buildViewControls(chartPts, chartBars));
        wrap.appendChild(legend);
        // Canvas 主图（R01：换资产/周期时上方已置空态；此处只在有真实序列时绘制）。
        // 保底图：chart.error 非空且 points/bars 仍在 → 照画（chart.data 只是 {stale:true} 标记，R03/B5）
        var box = el("div", "chartbox");
        var chartErr = chart.error;
        var hasSeries = !!chart && ((Array.isArray(chart.points) && chart.points.length) || (Array.isArray(chart.bars) && chart.bars.length));
        var cmpBlock = data.compare || null;
        var cmpOk = !!(S.detail.compare && cmpBlock && cmpBlock.ok === true && Array.isArray(cmpBlock.points) && cmpBlock.points.length);
        if (!hasSeries && chartErr) {
          box.appendChild(el("div", "empty", t("chartErr") + " · " + errText(chartErr)));
        } else if (!hasSeries) {
          box.appendChild(el("div", "empty", t("chartEmpty")));
        } else if (cmpOk) {
          // 对比归一化：baseTimestamp 归一到 100，两条线同一纵轴（当前=实线、对比=虚线）
          var cvc = el("canvas", "chart");
          cvc.setAttribute("role", "img");
          cvc.setAttribute("aria-label", t("cmpActive") + " " + nameOf(inst.name, S.locale));
          cvc.setAttribute("tabindex", "0");
          cvc.setAttribute("data-pkey", "chart");
          bindChartKeys(cvc, (cmpBlock.points || []).length, null, null);   // 对比图：平移 / 缩放 / 重置同一套按键（无取样游标）
          box.appendChild(cvc);
          drawWhenLaidOut(cvc, function () { drawCompareChart(cvc, cmpBlock, inst); });
        } else {
          var cv = el("canvas", "chart");
          cv.setAttribute("role", "img");
          cv.setAttribute("aria-label", nameOf(inst.name, S.locale) + " " + (t("period_" + data.period) || data.period));
          cv.setAttribute("tabindex", "0");
          cv.setAttribute("data-pkey", "chart");   // 缩放/平移重渲后焦点回到画布，键盘可以连续操作
          box.appendChild(cv);
          var xhair = el("div", "mkt-xhair");
          var xlabel = el("div", "mkt-xlabel");
          box.appendChild(xhair);
          box.appendChild(xlabel);
          var xc = bindCrosshair(box, cv, xhair, xlabel, chart, inst.precision);   // 悬停取样 + 键盘取样/平移（画布可聚焦）
          drawWhenLaidOut(cv, function () {
            drawMainChart(cv, chart, { indicator: S.detail.indicator, precision: inst.precision });
            if (xc) xc.show();   // 重建画布后，键盘游标若仍在窗口内则原位恢复
          });
          // 副图：MACD/RSI（任意模式）与 KDJ（仅 K 线）各自独立纵轴，不与主图共用刻度
          var inds = chart.indicators || {};
          var subKey = S.detail.indicator === "macd" && inds.macd ? "macd"
            : S.detail.indicator === "rsi" && Array.isArray(inds.rsi) ? "rsi"
            : S.detail.indicator === "kdj" && chart.kind === "candle" && inds.kdj ? "kdj" : null;
          if (subKey) {
            var subBox = el("div", "chartbox");
            var subCv = el("canvas", "chart-sub");
            subCv.setAttribute("role", "img");
            subCv.setAttribute("aria-label", t("ind_" + subKey));
            subBox.appendChild(subCv);
            var subLegend = el("div", "sub-legend");
            subLegend.appendChild(el("span", "small muted", t("ind_" + subKey)));
            subLegend.appendChild(el("span", "num tiny muted", subLegendText(subKey, inds[subKey])));
            subBox.appendChild(subLegend);
            wrap.appendChild(subBox);
            drawWhenLaidOut(subCv, function () { drawSubChart(subCv, subKey, inds[subKey], inst.precision); });
          }
        }
        wrap.appendChild(box);
        // 来源 · 时间 · 状态行（逐资产真值；保底带 stale 警示 —— R02/R03）
        var srcLine = el("div", "small muted flex wrap src-line");
        var srcName = dsrc && dsrc.providerId ? sourceName(dsrc.providerId) : "—";
        srcLine.appendChild(el("span", null, t("srcTime") + " " + srcName));
        srcLine.appendChild(el("span", "mono", fmtTimeSec(dtm && dtm.fetchedAt)));
        srcLine.appendChild(el("div", "grow"));
        var freshTag = el("span", null,
          (dq ? (t("fr_" + (dq.freshness || "unknown")) !== "fr_" + (dq.freshness || "unknown") ? t("fr_" + (dq.freshness || "unknown")) : (dq.freshness || "")) : ""));
        freshTag.setAttribute("data-src-fresh", "");
        srcLine.appendChild(freshTag);
        wrap.appendChild(srcLine);
        // 子导航 + 概览事实格 / 相关资产
        wrap.appendChild(buildSubNav());
        wrap.appendChild(buildSubBody(data, inst));
        return wrap;
      }
      // 引擎的状态名有三种写法与词典键不同（午休是 break，盘前盘后带 -market）：先归到词典键，没词条的码照原样显示
      // 熔断状态码 → 人话：引擎取值是 closed / open / half-open / frozen-*（带连字符），词典键用下划线；没词条的码照原样显示
      function circuitStateText(state) {
        var s = String(state || "");
        var key = "c_" + s.replace(/-/g, "_");
        return t(key) !== key ? t(key) : s;
      }
      // 门的结论码 → 人话（诊断页数据源行、资讯来源下拉）：与设置页同一批码、同一份词条；没词条的码照原样显示
      function gateText(code) {
        var k = "gate_" + code;
        return t(k) !== k ? t(k) : String(code);
      }
      function mktStatusText(ms) {
        var s = String(ms == null ? "" : ms);
        var key = s === "break" ? "ms_lunch" : s === "pre-market" ? "ms_pre" : s === "post-market" ? "ms_post" : "ms_" + s;
        return t(key) !== key ? t(key) : s;
      }
      function sourceName(pid) {
        return S.sourceNames[pid] || pid;
      }
      function activeIndicator() {
        return ["ma", "ema", "boll", "macd", "rsi", "kdj"].indexOf(S.detail.indicator) >= 0 ? S.detail.indicator : null;
      }
      function selectInstrument(id) {
        if (S.detail.instrumentId === id) {
          if (S.layout === "narrow") { S._narrowDetail = true; patchOrRender(true); }
          return;
        }
        S.detail.instrumentId = id;
        resetView(false);
        S.detail.sub = "overview";
        S.detail.compare = null;   // 换资产：对比意图一并作废（图与资产绑定，R01）
        S._narrowDetail = true;
        S.snaps.detail = null;   // 旧资产快照立即失效（R01）
        clearChartCanvas();      // 立即停绘旧序列（R01）
        render();
        void fetchSection("detail", sectionParams("detail"));
        sendVisibility();
      }
      function closeNarrowDetail() {
        S._narrowDetail = false;
        patchOrRender(true);
      }
      function clearChartCanvas() {
        var cv = $("mktContent").querySelector("canvas.chart");
        if (cv && cv.getContext) {
          var ctx = cv.getContext("2d");
          if (ctx && typeof ctx.clearRect === "function") ctx.clearRect(0, 0, cv.width || 1, cv.height || 1);
        }
      }
      function switchPeriod(p) {
        if (S.detail.period === p) return;
        S.detail.period = p;
        resetView(false);
        if (p !== "1d" && p !== "1w" && p !== "1M" && S.detail.indicator === "kdj") S.detail.indicator = "ma";   // KDJ 只对 K 线有意义
        S.snaps.detail = null;   // 旧周期快照立即失效（R01）
        clearChartCanvas();
        patchOrRender(true);
        void fetchSection("detail", sectionParams("detail"));
        sendVisibility();
      }
      function switchIndicator(ind) {
        S.detail.indicator = ind;
        patchOrRender(true);
        void fetchSection("detail", sectionParams("detail"));
      }
      function buildSubNav() {
        var nav = el("div", "subnav");
        ["overview", "related", "news", "events"].forEach(function (sub) {
          var b = el("button", null, t("sub_" + sub));
          b.setAttribute("type", "button");
          b.setAttribute("data-pkey", "sub:" + sub);
          if (S.detail.sub === sub) b.classList.add("sub-active");
          b.addEventListener("click", function () { S.detail.sub = sub; patchOrRender(true); });
          nav.appendChild(b);
        });
        return nav;
      }
      function buildSubBody(data, inst) {
        var body = el("div");
        if (S.detail.sub === "related") {
          var grid = el("div", "fact-grid");
          var rel = Array.isArray(data.related) ? data.related : [];
          if (!rel.length) grid.appendChild(el("div", "muted", t("noRelated")));
          rel.slice(0, 8).forEach(function (r) {
            var b = el("button", "outline");
            b.setAttribute("type", "button");
            b.setAttribute("data-asset-select", r.instrumentId);   // R01：相关资产点击可切换
            pkey(b, "related:" + r.instrumentId);
            b.appendChild(el("div", null, nameOf(r.name, S.locale)));
            b.appendChild(el("div", "tiny muted mono", r.symbol || ""));
            b.addEventListener("click", function () { selectInstrument(r.instrumentId); });
            grid.appendChild(b);
          });
          body.appendChild(grid);
          return body;
        }
        if (S.detail.sub === "news") return detailNewsSub(body);
        if (S.detail.sub === "events") return detailEventsSub(body, inst);
        // 概览事实格（观察区间/区间变化/市场状态/数据质量/计价单位/资产类别）
        var stats = data.chart && data.chart.stats ? data.chart.stats : {};
        var q = data.quality || {};
        var facts = el("div", "fact-grid");
        var winLabel = "—";
        if (finite(stats.high) && finite(stats.low)) winLabel = fmtNum(stats.low, inst.precision) + " – " + fmtNum(stats.high, inst.precision);
        var rows = [
          [t("factWindow"), winLabel],
          [t("factChange"), el("span", "num" + dirOf(stats.changePercent), fmtPct(stats.changePercent)).textContent ? fmtPct(stats.changePercent) : "—"],
          [t("factMkt"), mktStatusText(q.marketStatus || "unknown")],
          [t("factQuality"), qualityText(q)],
          [t("factUnit"), data.instrument ? (data.instrument.quoteUnit || data.instrument.currency || "—") : "—"],
          [t("factClass"), kindText(data.instrument)]
        ];
        rows.forEach(function (pair) {
          var cell = el("div");
          cell.appendChild(el("span", "small muted", pair[0]));
          var strong = el("strong", "num", pair[1]);
          cell.appendChild(strong);
          facts.appendChild(cell);
        });
        body.appendChild(facts);
        // 宏观资产摘录：观察日/前值/变化/频率/修订如实（revisions 恒 not-available，契约 §3.3）
        var macro = data.macro;
        if (macro) {
          body.appendChild(el("h3", null, t("legendMacro")));
          var mf = el("div", "fact-grid");
          [
            [t("macroObs"), macro.observationDate || "—"],
            [t("macroChange"), (macro.change == null || !finite(macro.change)) ? "—" : (macro.change > 0 ? "+" : "") + macro.change],
            [t("previous"), macro.previous == null ? "—" : String(macro.previous)],
            [t("macroFreq"), macro.frequency || "—"],
            [t("macroRev"), t("macroRevNA")],
            [t("factUnit"), macro.unit || data.instrument.quoteUnit || "—"]
          ].forEach(function (pair) {
            var cell = el("div");
            cell.appendChild(el("span", "small muted", pair[0]));
            cell.appendChild(el("strong", "num", pair[1]));
            mf.appendChild(cell);
          });
          body.appendChild(mf);
        }
        if (inst.kind === "macro") {
          var curveBtn = el("button", "outline", t("curveEntry"));
          curveBtn.setAttribute("type", "button");
          curveBtn.setAttribute("data-tool", "curve");
          pkey(curveBtn, "curve");
          curveBtn.addEventListener("click", openCurve);
          body.appendChild(curveBtn);
        }
        return body;
      }
      // 详情子页 · 资讯：rail.news 或 news 分节里 relevant 的条目（取不到就如实空态，契约 B6）
      function detailNewsSub(body) {
        var railSnap = S.snaps.rail;
        var railItems = railSnap && railSnap.data && railSnap.data.news && railSnap.data.news.data &&
          Array.isArray(railSnap.data.news.data.items) ? railSnap.data.news.data.items : [];
        var newsSnap = S.snaps.news;
        var newsItems = newsSnap && newsSnap.data && Array.isArray(newsSnap.data.items) ? newsSnap.data.items : [];
        var items = railItems.length ? railItems : newsItems.filter(function (n) { return n.relevant === true; });
        if (!items.length) {
          body.appendChild(el("div", "empty", t("subNewsEmpty")));
          return body;
        }
        items.slice(0, 6).forEach(function (n) {
          var box = el("div", "rail-item");
          box.appendChild(el("span", "small muted", fmtTime(n.publishedAt) + " · " + (n.providerId ? sourceName(n.providerId) : "") +
            (n.official ? " · " + t("newsOfficial") : "")));
          box.appendChild(el("b", null, n.title || ""));
          if (n.summary) box.appendChild(el("div", "small muted", n.summary));
          if (n.safeUrl) box.appendChild(newsLinkBtn(n.safeUrl));
          body.appendChild(box);
        });
        return body;
      }
      // 详情子页 · 事件：calendar 分节里与该资产相关国家的事件（规则可解释：国家 = 资产 region 或交易所）
      function detailEventsSub(body, inst) {
        body.appendChild(el("div", "tiny muted", t("subEventsRule")));
        if (!S.snaps.calendar) {
          void fetchSection("calendar", sectionParams("calendar"));   // 懒拉整窗事件（快照，非筛选请求）
          body.appendChild(el("div", "empty", t("loading")));
          return body;
        }
        var snap = S.snaps.calendar;
        var events = snap.data && Array.isArray(snap.data.events) ? snap.data.events : [];
        var region = String(inst.region || "").toUpperCase();
        var exch = String(inst.exchange || "").toUpperCase();
        var mine = events.filter(function (e) {
          var c = String(e.country || "").toUpperCase();
          return (region && c === region) || (exch && c === exch);
        });
        if (!mine.length) {
          body.appendChild(el("div", "empty", t("subEventsEmpty")));
          return body;
        }
        mine.slice(0, 8).forEach(function (e) {
          body.appendChild(calendarEventRow(e, true));
        });
        return body;
      }
      function qualityText(q) {
        var s = q.status && t("q_" + q.status) !== "q_" + q.status ? t("q_" + q.status) : (q.status || "");
        var f = q.freshness && t("fr_" + q.freshness) !== "fr_" + q.freshness ? t("fr_" + q.freshness) : (q.freshness || "");
        return [s, f].filter(Boolean).join(" · ") || "—";
      }
      function kindText(inst) {
        if (!inst) return "—";
        var g = inst.group || inst.kind || "";
        var map = { index: "指数", equity: "股票", etf: "ETF", sector: "板块", commodity: "商品", futures: "期货", fx: "外汇", crypto: "加密", macro: "宏观" };
        var mapEn = { index: "Index", equity: "Equity", etf: "ETF", sector: "Sector", commodity: "Commodity", futures: "Futures", fx: "FX", crypto: "Crypto", macro: "Macro" };
        return (isZh(S.locale) ? map[g] : mapEn[g]) || g || "—";
      }

      /* ---------- 主图（Canvas 2D；分时线/蜡烛/宏观序列；DPR cap 2） ---------- */
      // 画布的盒子与像素比（像素比封顶 2）；没排进布局时量不到，回退 640×300
      function canvasBox(cv) {
        return {
          w: cv.clientWidth || 640,
          h: cv.clientHeight || 300,
          dpr: typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? Math.min(devicePixelRatio, 2) : 1,
        };
      }
      function setupCanvas(cv) {
        var box = canvasBox(cv), w = box.w, h = box.h, dpr = box.dpr;
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
        var ctx = cv.getContext("2d");
        if (ctx && ctx.setTransform) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (ctx && ctx.clearRect) ctx.clearRect(0, 0, w, h);
        return { ctx: ctx, w: w, h: h };
      }
      // 画布挂进文档前量不到宽高（clientWidth/Height＝0，回退的 640×300 会被 CSS 拉伸变形，迷你趋势还会各占一张全尺寸位图）。
      // 详情区和行都是先建后挂：没挂好的绘制推到下一帧按真实尺寸做，已挂好的立即画。
      // 每张画布最近一次的绘制闭包（带着当时的数据与设置），尺寸或像素比变了以后照它重画
      var canvasRedraws = new WeakMap();
      function drawWhenLaidOut(cv, draw) {
        canvasRedraws.set(cv, draw);
        if (cv.clientWidth > 0 || cv.clientHeight > 0) { draw(); return; }
        requestAnimationFrame(function () { draw(); });
      }
      // 位图只在落笔那一刻按盒子和像素比定尺寸，之后不会自己变：同一布局档内拖侧栏／拖窗口高度、换屏幕或缩放，
      // 档没换就不重渲，旧位图会被 CSS 拉伸（横向压扁／发虚）。逐张比对位图与当前盒子，对不上的重画；
      // 盒子没变的和没有布局盒的（视图收起，等它重新排出来 ResizeObserver 会再来）都不动。
      function refitCanvases() {
        var all = document.querySelectorAll("canvas");
        for (var i = 0; i < all.length; i++) {
          var cv = all[i];
          if (!cv.clientWidth && !cv.clientHeight) continue;
          var box = canvasBox(cv);
          if (cv.width === Math.round(box.w * box.dpr) && cv.height === Math.round(box.h * box.dpr)) continue;
          var draw = canvasRedraws.get(cv);
          if (draw) draw();
        }
      }
      // 像素比变了（换屏幕、页面缩放）盒子可能不变，ResizeObserver 不报，窗口 resize 也只报给视口变了的那一层；
      // 分辨率媒体查询会报。同一条查询只在「匹配↔不匹配」翻转时报一次，所以每次变了都按新值换一条，
      // 旧的即便还没被回收、再报也不理会（只认当前这条，监听不叠加）。
      var pixelRatioWatch = null;
      function watchPixelRatio() {
        var mq = matchMedia("(resolution: " + devicePixelRatio + "dppx)");
        pixelRatioWatch = mq;
        mq.addEventListener("change", function () {
          if (pixelRatioWatch !== mq) return;
          refitCanvases();
          watchPixelRatio();
        });
      }
      function chartFont() {
        var fs = 10, fam = "sans-serif";
        try {
          var bs = getComputedStyle(document.body);
          fs = parseFloat(bs.fontSize) * 0.82 || 10;
          fam = bs.fontFamily || "sans-serif";
        } catch (e) { /* 沙箱外按 10 绘 */ }
        return { fs: fs, fam: fam };
      }
      function validPoints(points) {
        return (points || []).filter(function (p) {
          return p && finite(p.price) && finite(p.timestamp);
        });
      }
      function validBars(bars) {
        return (bars || []).filter(function (b) {
          return b && finite(b.timestamp) && ["open", "high", "low", "close"].every(function (k) { return finite(b[k]); });
        });
      }
      function drawMainChart(cv, chart, opts) {
        var setup = setupCanvas(cv);
        var ctx = setup.ctx;
        if (!ctx) return;
        var candles = Array.isArray(chart.bars) && chart.bars.length;
        var all = candles ? validBars(chart.bars) : validPoints(chart.points);
        if (!all.length) return;
        var win = chartWindow(all.length);   // 主图、叠加指标共用同一窗口
        var pts = candles ? null : all.slice(win.start, win.end);
        var bars = candles ? all.slice(win.start, win.end) : null;
        var F = chartFont();
        var w = setup.w, h = setup.h;
        var padL = 4, padR = 58, padT = 10, padB = 24;
        // 定标
        var lo = Infinity, hi = -Infinity;
        if (candles) {
          bars.forEach(function (b) { if (b.low < lo) lo = b.low; if (b.high > hi) hi = b.high; });
        } else {
          pts.forEach(function (p) { if (p.price < lo) lo = p.price; if (p.price > hi) hi = p.price; });
          var pc = finite(chart.prevClose) ? chart.prevClose : null;
          if (pc != null) { if (pc < lo) lo = pc; if (pc > hi) hi = pc; }
        }
        if (!isFinite(lo) || !isFinite(hi)) return;
        if (hi === lo) { hi += 1; lo -= 1; }
        var pad = (hi - lo) * 0.06;
        lo -= pad; hi += pad;
        var plotW = w - padL - padR, plotH = h - padT - padB;
        function Y(v) { return padT + (1 - (v - lo) / (hi - lo)) * plotH; }
        function X(i, n) { return padL + (plotW) * ((i + 0.5) / n); }
        // 横向网格 + 右侧价签
        ctx.fillStyle = cssVar("--mkt-muted") || "";
        if (typeof ctx.fillText === "function") ctx.font = F.fs + "px " + F.fam;
        // 末价标签占着右侧价签列：先定它的纵向范围，落在这范围内的刻度文字不画（网格线照画），免得两行字叠在一起
        var priceTagH = F.fs + 4;
        var priceTagTop = !candles && pts.length
          ? Math.max(padT, Math.min(padT + plotH - priceTagH, Y(pts[pts.length - 1].price) - F.fs / 2 - 2)) : null;
        for (var g = 0; g <= 4; g++) {
          var gy = padT + plotH * g / 4;
          var gv = hi - (hi - lo) * g / 4;
          ctx.strokeStyle = cssVar("--mkt-grid") || "";
          if (ctx.beginPath) {
            ctx.beginPath();
            if (ctx.moveTo) ctx.moveTo(padL, gy);
            if (ctx.lineTo) ctx.lineTo(padL + plotW, gy);
            if (ctx.stroke) ctx.stroke();
          }
          var tickBase = gy + F.fs / 2 - 2;   // 刻度文字的基线
          var tickUnderTag = priceTagTop != null && tickBase + 2 > priceTagTop && tickBase - F.fs < priceTagTop + priceTagH;   // 文字盒与末价标签相交
          if (ctx.fillText && !tickUnderTag) {
            ctx.textAlign = "left";
            ctx.fillText(fmtNum(gv, opts.precision), padL + plotW + 6, tickBase);
          }
        }
        var rise = cssVar("--mkt-rise"), fall = cssVar("--mkt-fall"), gold = cssVar("--mkt-gold");
        if (candles) {
          var bodyW = Math.max(1.5, Math.min(14, plotW / bars.length * 0.62));
          bars.forEach(function (b, i) {
            var col = b.close >= b.open ? (rise || "") : (fall || "");
            ctx.strokeStyle = col;
            ctx.fillStyle = col;
            var x = X(i, bars.length);
            if (ctx.beginPath) {
              ctx.beginPath();
              if (ctx.moveTo) ctx.moveTo(x, Y(b.high));
              if (ctx.lineTo) ctx.lineTo(x, Y(b.low));
              if (ctx.stroke) ctx.stroke();
              var yTop = Math.min(Y(b.open), Y(b.close));
              var hgt = Math.max(1.5, Math.abs(Y(b.open) - Y(b.close)));
              if (ctx.rect) ctx.rect(x - bodyW / 2, yTop, bodyW, hgt);
              if (b.partial === true) {
                // 末根未完成：空心（底色填充＋彩色描边），与实心已收 K 线区分
                var bg = cssVar("--mkt-bg");
                if (bg && ctx.fill) { ctx.fillStyle = bg; if (ctx.fill) ctx.fill(); ctx.fillStyle = col; }
                if (ctx.stroke) ctx.stroke();
              } else if (ctx.fill) ctx.fill();
            }
          });
        } else {
          var col2 = (pts[pts.length - 1].price >= (finite(chart.prevClose) ? chart.prevClose : pts[0].price)) ? (rise || "") : (fall || "");
          // 面积淡填充 + 主线：按连续段绘制，缺口处断线另起一段、不插假点（PRODUCT §B「缺口明确」）
          var segs = splitSegments(pts);
          if (ctx.beginPath) {
            ctx.fillStyle = col2;
            segs.forEach(function (seg) {
              ctx.beginPath();
              seg.forEach(function (i, k) {
                var x = X(i, pts.length), y = Y(pts[i].price);
                if (k === 0) { if (ctx.moveTo) ctx.moveTo(x, y); }
                else if (ctx.lineTo) ctx.lineTo(x, y);
              });
              if (ctx.lineTo) ctx.lineTo(X(seg[seg.length - 1], pts.length), padT + plotH);
              if (ctx.lineTo) ctx.lineTo(X(seg[0], pts.length), padT + plotH);
              if (ctx.closePath) ctx.closePath();
              if (ctx.globalAlpha !== undefined) ctx.globalAlpha = 0.06;
              if (ctx.fill) ctx.fill();
              if (ctx.globalAlpha !== undefined) ctx.globalAlpha = 1;
            });
          }
          if (ctx.beginPath) {
            ctx.beginPath();
            segs.forEach(function (seg) {
              seg.forEach(function (i, k) {
                var x = X(i, pts.length), y = Y(pts[i].price);
                if (k === 0) { if (ctx.moveTo) ctx.moveTo(x, y); }
                else if (ctx.lineTo) ctx.lineTo(x, y);
              });
            });
            ctx.strokeStyle = col2;
            if (ctx.lineWidth !== undefined) ctx.lineWidth = 1.8;
            if (ctx.stroke) ctx.stroke();
          }
          // 昨收基准虚线
          if (finite(chart.prevClose)) {
            var py = Y(chart.prevClose);
            ctx.strokeStyle = cssVar("--mkt-muted") || "";
            if (ctx.setLineDash) ctx.setLineDash([4, 3]);
            if (ctx.beginPath) {
              ctx.beginPath();
              if (ctx.moveTo) ctx.moveTo(padL, py);
              if (ctx.lineTo) ctx.lineTo(padL + plotW, py);
              if (ctx.stroke) ctx.stroke();
            }
            if (ctx.setLineDash) ctx.setLineDash([]);
          }
        }
        // 指标叠加（MA/EMA/BOLL；序列与点/柱等长、warm-up 为 null —— 跳过不插假点）
        var inds = chart.indicators || {};
        var series = [];
        if (opts.indicator === "ma") {
          ["5", "10", "20", "60"].forEach(function (k) { if (inds.ma && Array.isArray(inds.ma[k])) series.push(inds.ma[k]); });
        } else if (opts.indicator === "ema") {
          ["12", "26"].forEach(function (k) { if (inds.ema && Array.isArray(inds.ema[k])) series.push(inds.ema[k]); });
        } else if (opts.indicator === "boll") {
          ["mid", "upper", "lower"].forEach(function (k) { if (inds.boll && Array.isArray(inds.boll[k])) series.push(inds.boll[k]); });
        }
        if (series.length) {
          var nTotal = candles ? bars.length : pts.length;
          series.forEach(function (arr) {
            ctx.strokeStyle = gold || "";
            if (ctx.lineWidth !== undefined) ctx.lineWidth = 1.2;
            if (ctx.beginPath) {
              ctx.beginPath();
              var opened = false;
              sliceWin(arr, win).forEach(function (v, i) {   // 叠加线取同一窗口，与主图逐根对齐（放大时不许各画各的）
                if (!finite(v)) { opened = false; return; }
                var x = X(i, nTotal), y = Y(v);
                if (!opened) { if (ctx.moveTo) ctx.moveTo(x, y); opened = true; }
                else if (ctx.lineTo) ctx.lineTo(x, y);
              });
              if (ctx.stroke) ctx.stroke();
            }
          });
        }
        // 末价标签（分时/宏观）
        if (!candles && pts.length) {
          var last = pts[pts.length - 1];
          var ly = Y(last.price);
          var label = fmtNum(last.price, opts.precision);
          ctx.font = F.fs + "px " + F.fam;
          var tw = ctx.measureText ? ctx.measureText(label).width : 40;
          ctx.fillStyle = col2 || (rise || "");
          if (ctx.fillRect) ctx.fillRect(padL + plotW + 2, priceTagTop, Math.max(tw + 8, padR - 6), priceTagH);
          ctx.fillStyle = cssVar("--mkt-on-accent") || "";
          if (ctx.fillText) {
            ctx.textAlign = "left";
            ctx.fillText(label, padL + plotW + 6, Math.max(padT + F.fs, Math.min(padT + plotH - 4, ly + F.fs / 2 - 2)));
          }
        }
        // 横轴刻度（5 档）
        ctx.fillStyle = cssVar("--mkt-muted") || "";
        if (ctx.fillText) {
          ctx.textAlign = "center";
          var n = candles ? bars.length : pts.length;
          for (var k2 = 0; k2 < 5; k2++) {
            var idx = Math.round((n - 1) * k2 / 4);
            var item = candles ? bars[idx] : pts[idx];
            if (!item) continue;
            var lbl = candles ? mdLabel(item.timestamp) : fmtTime(item.timestamp);
            var tx = X(idx, n);
            tx = Math.max(padL + 14, Math.min(padL + plotW - 14, tx));
            ctx.fillText(lbl, tx, h - 8);
          }
        }
      }
      /* ---------- 图表可视窗口（缩放/平移/重置）与缺口判据 ---------- */
      var ZOOMS = [1, 2, 4, 8];
      // 窗口＝序列末尾 len 个点再向左退 pan 根：zoom ∈ {1,2,4,8}，len 不小于 8。
      // 主图、指标叠加、副图、对比图、十字线取样一律从这里取窗口——任何一处各算各的都会错位。
      function chartWindow(n) {
        var zi = ZOOMS.indexOf(S.detail.zoom);
        var len = Math.max(8, Math.ceil(n / (ZOOMS[zi] || 1)));
        var pan = Math.max(0, Math.min(Math.max(0, n - len), Math.floor(S.detail.pan) || 0));
        var end = n - pan;
        return { start: Math.max(0, end - len), end: end, len: Math.min(len, n) };
      }
      function sliceWin(arr, win) { return Array.isArray(arr) ? arr.slice(win.start, win.end) : []; }
      function resetView(rerender) {
        S.detail.zoom = 1;
        S.detail.pan = 0;
        S.detail.sample = null;
        S.detail.sampleKey = false;
        if (rerender !== false) patchOrRender(true);
      }
      // 放大必须真的让窗口变短、且不短于 8 根；缩小只要还有档位。按钮与键盘走同一判据（n＝序列长度）。
      function zoomStep(dir, n) {
        var zi = ZOOMS.indexOf(S.detail.zoom);
        var zj = Math.max(0, Math.min(ZOOMS.length - 1, zi + dir));
        var cur = Math.max(8, Math.ceil(n / ZOOMS[zi]));
        var next = Math.max(8, Math.ceil(n / ZOOMS[zj]));
        if (zj === zi || (dir > 0 && !(next >= 8 && next < cur))) return;
        S.detail.zoom = ZOOMS[zj];
        S.detail.pan = 0;   // 换缩放从最新一段看起
        patchOrRender(true);
      }
      function panBy(bars, n) {
        var win = chartWindow(n);
        var cur = Math.floor(S.detail.pan) || 0;
        var pan = Math.max(0, Math.min(Math.max(0, n - win.len), cur + bars));
        if (pan === cur) return;
        S.detail.pan = pan;
        patchOrRender(true);
      }
      // 常规间隔＝相邻点正间隔的中位数；相邻两点间隔 > 3× 常规间隔（或时间倒退）即一处缺口。绘制与图例计数共用。
      function medianInterval(pts) {
        var d = [];
        for (var i = 1; i < pts.length; i++) {
          var dt = pts[i].timestamp - pts[i - 1].timestamp;
          if (dt > 0) d.push(dt);
        }
        if (!d.length) return 0;
        d.sort(function (a, b) { return a - b; });
        return d[d.length >> 1];
      }
      // 把点列切成连续段，返回每段的下标数组
      function splitSegments(pts) {
        var segs = [], cur = [];
        var med = medianInterval(pts);
        var maxGap = med > 0 ? med * 3 : Infinity;
        for (var i = 0; i < pts.length; i++) {
          if (cur.length) {
            var dt = pts[i].timestamp - pts[i - 1].timestamp;
            if (!(dt > 0) || dt > maxGap) { segs.push(cur); cur = []; }
          }
          cur.push(i);
        }
        if (cur.length) segs.push(cur);
        return segs;
      }
      function adjText(adj) {
        var k = "adj_" + String(adj == null ? "unknown" : adj);
        return t(k) !== k ? t(k) : t("adj_unknown");
      }
      // 图例右侧的视图控件：缩放／平移／重置。不可用的按钮禁用并带原因（title + 读屏）。
      function buildViewControls(pts, bars) {
        var box = el("span", "flex view-ctl");
        box.setAttribute("role", "group");
        box.setAttribute("aria-label", t("zoom"));
        var n = bars.length || pts.length;
        var win = chartWindow(n);
        var zi = ZOOMS.indexOf(S.detail.zoom);
        var nextLen = zi < ZOOMS.length - 1 ? Math.max(8, Math.ceil(n / ZOOMS[zi + 1])) : win.len;
        var mk = function (text, label, key, ok, why, run) {
          var b = el("button", "small", text);
          b.setAttribute("type", "button");
          b.setAttribute("aria-label", label);
          b.setAttribute("data-view", key);
          b.setAttribute("data-pkey", "view-" + key);
          if (ok) b.addEventListener("click", run);
          else disableWithReason(b, why, "view-" + key);
          return b;
        };
        box.appendChild(mk("−", t("zoomOut"), "out", zi > 0, t("zoomMined"), function () { zoomStep(-1, n); }));
        var lab = el("span", "num", S.detail.zoom + "×");
        lab.setAttribute("data-view", "zoom");
        lab.title = tf("zoomN", S.detail.zoom);
        box.appendChild(lab);
        box.appendChild(mk("+", t("zoomIn"), "in", zi < ZOOMS.length - 1 && nextLen >= 8 && nextLen < win.len,
          nextLen < 8 || nextLen >= win.len ? t("zoomFew") : t("zoomMaxed"), function () { zoomStep(1, n); }));
        var step = Math.max(1, Math.floor(win.len / 4));
        box.appendChild(mk("‹", t("panLeft"), "left", n > win.len, t("panNone"), function () { panBy(step, n); }));
        box.appendChild(mk("›", t("panRight"), "right", S.detail.pan > 0, t("panAtEnd"), function () { panBy(-step, n); }));
        box.appendChild(mk(t("resetView"), t("resetView"), "reset", zi > 0 || S.detail.pan > 0 || S.detail.sample != null, t("resetNone"), function () { resetView(); }));
        return box;
      }
      // 迷你趋势（有真实点才落笔；无数据不画）
      function drawSpark(cv, rawPoints) {
        var pts = validPoints(rawPoints);
        var setup = setupCanvas(cv);
        var ctx = setup.ctx;
        if (!ctx || pts.length < 2) return;
        var lo = Infinity, hi = -Infinity;
        pts.forEach(function (p) { if (p.price < lo) lo = p.price; if (p.price > hi) hi = p.price; });
        if (hi === lo) { hi += 1; lo -= 1; }
        var w = setup.w, h = setup.h;
        var col = pts[pts.length - 1].price >= pts[0].price ? (cssVar("--mkt-rise") || "") : (cssVar("--mkt-fall") || "");
        ctx.strokeStyle = col;
        if (ctx.lineWidth !== undefined) ctx.lineWidth = 1.4;
        if (ctx.beginPath) {
          ctx.beginPath();
          pts.forEach(function (p, i) {
            var x = w * i / (pts.length - 1);
            var y = 2 + (1 - (p.price - lo) / (hi - lo)) * (h - 4);
            if (i === 0) { if (ctx.moveTo) ctx.moveTo(x, y); }
            else if (ctx.lineTo) ctx.lineTo(x, y);
          });
          if (ctx.stroke) ctx.stroke();
        }
      }
      // 迷你趋势批量拉取（可见行、≤16 个；快照已内嵌 spark 的行不请求）
      // 挂载单次只取 8 个、其余回 skipped：取到的（成功或失败）记进 S.sparksGot（与挂载同窗口），「还需要的」集合随即变小、
      // 签名变化 → 紧接着请求下一批。不这么记的话要等下一次列表帧把 row.spark 带回来才会变签名（契约 §3.4：skipped 的下一拍接着请求）。
      var SPARK_TTL_MS = 5 * 60 * 1000;
      function rowSpark(row) {
        if (row.spark) return row.spark;
        var got = S.sparksGot[row.instrumentId];
        return got && got.spark && Date.now() - got.at < SPARK_TTL_MS ? got.spark : null;
      }
      function sparkHeld(row) {   // 取过但失败：节流窗口内不再请求（挂载同样 5 分钟内不重试）
        var got = S.sparksGot[row.instrumentId];
        return !!(got && !got.spark && Date.now() - got.at < SPARK_TTL_MS);
      }
      function maybeFetchSparks() {
        var rows = currentRows() || [];
        var need = [];
        rows.forEach(function (r) { if (!rowSpark(r) && !sparkHeld(r)) need.push(r.instrumentId); });
        need = need.slice(0, SPARK_MAX);
        if (!need.length) { S.sparksSig = ""; return; }
        var sig = need.join(",");
        if (sig === S.sparksSig) return;
        S.sparksSig = sig;
        void fetchSection("sparks", { instrumentIds: need });
      }
      function drawSparks() {
        var snap = S.snaps.sparks;
        var items = snap && snap.data && Array.isArray(snap.data.items) ? snap.data.items : [];
        var pane = $("mktContent").querySelector(".rows");
        items.forEach(function (it) {
          if (!it || !it.instrumentId) return;
          if (it.state === "ok" || it.state === "error") S.sparksGot[it.instrumentId] = { at: Date.now(), spark: it.state === "ok" ? it.spark : null };
          if (!pane || !it.spark || it.state !== "ok") return;
          var node = pane.querySelector("[data-instrument-id=\"" + it.instrumentId + "\"]");
          if (!node) return;
          var cv = node.querySelector("canvas.spark");
          // 重新登记：之后按新尺寸重画时用的是这批点，不是行初建时的「没有」
          if (cv) drawWhenLaidOut(cv, function () { drawSpark(cv, it.spark.points); });
        });
        if (pane) maybeFetchSparks();   // 本批没排上的（skipped）紧接着请求下一批
      }
      // 取样十字线：悬停与键盘共用一个游标（S.detail.sample＝序列里的绝对下标，数据刷新后仍在窗口内就原位恢复）。
      // 鼠标按绘图区（扣掉左右留白）换算下标；画布聚焦后 ← → 移动游标，Shift+← → 平移，+/- 缩放，0/Home 重置，Esc 收起游标。
      // 返回 { show }：画布重建后由调用方恢复游标。聚合周/月K 的悬停标注带「N 日」，不足整周的桶一眼可辨。
      function bindCrosshair(box, cv, xhair, xlabel, chart, precision) {
        var candles = Array.isArray(chart.bars) && chart.bars.length;
        var all = candles ? validBars(chart.bars) : validPoints(chart.points);
        if (!all.length) return null;
        var PAD_L = 4, PAD_R = 58;
        var win = chartWindow(all.length);
        var shown = all.slice(win.start, win.end);
        function hide() { xhair.style.display = "none"; xlabel.style.display = "none"; }
        function show() {
          var s = S.detail.sample;
          if (s == null || s < win.start || s >= win.end) { hide(); return; }
          var width = cv.clientWidth || 640;
          var pct = 100 * (PAD_L + (width - PAD_L - PAD_R) * ((s - win.start + 0.5) / shown.length)) / width;
          xhair.style.left = pct + "%";
          xhair.style.display = "block";
          xlabel.style.left = pct + "%";
          xlabel.style.display = "block";
          clear(xlabel);
          var p = all[s];
          var text = candles
            ? fmtDate(p.timestamp) + " O " + fmtNum(p.open, precision) + " H " + fmtNum(p.high, precision) + " L " + fmtNum(p.low, precision) + " C " + fmtNum(p.close, precision) +
              (p.partial === true ? " · " + t("partialBar") : "") +
              (finite(p.barCount) && p.barCount > 1 ? " · " + tf("barDays", p.barCount) : "")
            : fmtTime(p.timestamp) + "  " + fmtNum(p.price, precision);
          xlabel.appendChild(el("span", null, text));
        }
        box.addEventListener("mousemove", function (ev) {
          var rect = null;
          try { rect = box.getBoundingClientRect(); } catch (e) { return; }
          if (!rect || !rect.width) return;
          var frac = (ev.clientX - rect.left - PAD_L) / (rect.width - PAD_L - PAD_R);
          if (!finite(frac)) return;
          frac = Math.max(0, Math.min(1, frac));
          S.detail.sample = win.start + Math.min(shown.length - 1, Math.floor(frac * shown.length));
          S.detail.sampleKey = false;
          show();
        });
        box.addEventListener("mouseleave", function () {
          if (!S.detail.sampleKey) { S.detail.sample = null; hide(); }   // 键盘放下的游标不被路过的鼠标带走
        });
        bindChartKeys(cv, all.length, show, hide);
        cv.addEventListener("blur", function () {
          if (S.detail.sampleKey) { S.detail.sample = null; hide(); }   // 焦点离开画布，键盘游标收起
        });
        return { show: show };
      }
      // 画布键盘：← → 取样（有游标时）、Shift+← → 平移、+/- 缩放、0/Home 重置、Esc 收起。主图与对比图共用。
      function bindChartKeys(cv, allCount, show, hide) {
        cv.addEventListener("keydown", function (ev) {
          var k = ev && ev.key;
          var handled = true;
          var win = chartWindow(allCount);
          var step = Math.max(1, Math.floor(win.len / 4));
          if (k === "ArrowLeft" || k === "ArrowRight") {
            var dir = k === "ArrowLeft" ? -1 : 1;
            if (ev.shiftKey) panBy(-dir * step, allCount);
            else if (!show) handled = false;   // 对比图没有取样游标：不按 Shift 的方向键交还浏览器
            else {
              // 游标不在窗口内（刚聚焦、或平移后落在窗外）：从窗口边缘起步；之后每按一次移一根
              var s = S.detail.sample;
              if (s == null || s < win.start || s >= win.end) S.detail.sample = dir < 0 ? win.end - 1 : win.start;
              else S.detail.sample = Math.max(win.start, Math.min(win.end - 1, s + dir));
              S.detail.sampleKey = true;
              show();
            }
          } else if (k === "+" || k === "=") zoomStep(1, allCount);
          else if (k === "-" || k === "_") zoomStep(-1, allCount);
          else if (k === "0" || k === "Home") resetView();
          else if (k === "Escape") { if (show) { S.detail.sample = null; hide(); } else handled = false; }
          else handled = false;
          if (handled && ev.preventDefault) ev.preventDefault();
        });
      }

      /* ---------- 指标副图（MACD/RSI/KDJ：各自独立纵轴，不与主图共用刻度 —— B1） ---------- */
      function subLegendText(kind, ind) {
        function last(arr) {
          if (!Array.isArray(arr)) return null;
          for (var i = arr.length - 1; i >= 0; i--) if (finite(arr[i])) return arr[i];
          return null;
        }
        if (kind === "macd") {
          return "DIF " + fmtNum(last(ind.dif), 3) + " · DEA " + fmtNum(last(ind.dea), 3) + " · HIST " + fmtNum(last(ind.hist), 3);
        }
        if (kind === "rsi") {
          var v = last(ind);
          return v == null ? "—" : fmtNum(v, 1);
        }
        return "K " + fmtNum(last(ind.k), 2) + " · D " + fmtNum(last(ind.d), 2) + " · J " + fmtNum(last(ind.j), 2);
      }
      function drawSubChart(cv, kind, ind, precision) {
        var setup = setupCanvas(cv);
        var ctx = setup.ctx;
        if (!ctx) return;
        var F = chartFont();
        var w = setup.w, h = setup.h;
        var padL = 4, padR = 58, padT = 8, padB = 14;
        var plotW = w - padL - padR, plotH = h - padT - padB;
        var cols = [];
        var lo = Infinity, hi = -Infinity;
        function scan(v) { if (finite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
        if (kind === "macd") cols = [[ind.dif, "line"], [ind.dea, "line"], [ind.hist, "bar"]];
        else if (kind === "rsi") cols = [[ind, "line"]];
        else cols = [[ind.k, "line"], [ind.d, "line"], [ind.j, "line"]];
        var nAll = 0;
        cols.forEach(function (c) { if (Array.isArray(c[0])) nAll = Math.max(nAll, c[0].length); });
        if (!nAll) return;
        var win = chartWindow(nAll);
        cols = cols.map(function (c) { return [sliceWin(c[0], win), c[1]]; });   // 与主图同一窗口，上下逐根对齐
        var n = win.len;
        if (kind === "rsi") { lo = 0; hi = 100; }
        else cols.forEach(function (c) { c[0].forEach(scan); });   // 纵轴按可见窗口定标（放大到一段时不再被窗外极值压扁）
        if (!isFinite(lo) || !isFinite(hi)) return;
        if (kind === "macd") {   // 零轴对称，柱与线共用同一独立纵轴
          var m = Math.max(Math.abs(lo), Math.abs(hi));
          lo = -m || -1; hi = m || 1;
        }
        if (hi === lo) { hi += 1; lo -= 1; }
        function Y(v) { return padT + (1 - (v - lo) / (hi - lo)) * plotH; }
        function X(i) { return padL + plotW * ((i + 0.5) / n); }
        ctx.fillStyle = cssVar("--mkt-muted") || "";
        if (ctx.fillText) ctx.font = F.fs + "px " + F.fam;
        // 独立纵轴刻度（MACD 含零轴；RSI 固定 0/50/100；KDJ 取数据范围）
        var ticks = kind === "rsi" ? [0, 50, 100] : kind === "macd" ? [hi, 0, lo] : [hi, (hi + lo) / 2, lo];
        ticks.forEach(function (tv) {
          var ty = Y(tv);
          ctx.strokeStyle = cssVar("--mkt-grid") || "";
          if (ctx.beginPath) {
            ctx.beginPath();
            if (ctx.moveTo) ctx.moveTo(padL, ty);
            if (ctx.lineTo) ctx.lineTo(padL + plotW, ty);
            if (ctx.stroke) ctx.stroke();
          }
          if (ctx.fillText) {
            ctx.textAlign = "left";
            ctx.fillText(fmtNum(tv, precision), padL + plotW + 6, ty + F.fs / 2 - 2);
          }
        });
        var gold = cssVar("--mkt-gold"), accent = cssVar("--mkt-accent"), muted = cssVar("--mkt-muted");
        var lineColors = [gold || "", accent || "", muted || ""];
        cols.forEach(function (c, ci) {
          var arr = c[0];
          if (!Array.isArray(arr)) return;
          if (c[1] === "bar") {
            arr.forEach(function (v, i) {
              if (!finite(v)) return;
              ctx.fillStyle = v >= 0 ? (cssVar("--mkt-rise") || "") : (cssVar("--mkt-fall") || "");
              var x = X(i), y0 = Y(0), y1 = Y(v);
              if (ctx.fillRect) ctx.fillRect(x - Math.max(1, plotW / n * 0.3), Math.min(y0, y1), Math.max(2, plotW / n * 0.6), Math.max(1, Math.abs(y1 - y0)));
            });
          } else {
            ctx.strokeStyle = lineColors[ci % lineColors.length] || "";
            if (ctx.lineWidth !== undefined) ctx.lineWidth = 1.2;
            if (ctx.beginPath) {
              ctx.beginPath();
              var opened = false;
              arr.forEach(function (v, i) {
                if (!finite(v)) { opened = false; return; }   // warm-up 的 null 断线，不插假点
                var x = X(i), y = Y(v);
                if (!opened) { if (ctx.moveTo) ctx.moveTo(x, y); opened = true; }
                else if (ctx.lineTo) ctx.lineTo(x, y);
              });
              if (ctx.stroke) ctx.stroke();
            }
          }
        });
      }
      /* ---------- 对比归一化（B3）：baseTimestamp 归一到 100，双线同轴 ---------- */
      function drawCompareChart(cv, cmp, inst) {
        var setup = setupCanvas(cv);
        var ctx = setup.ctx;
        if (!ctx) return;
        var pts = (cmp.points || []).filter(function (p) { return p && finite(p.a) && finite(p.b) && finite(p.timestamp); });
        if (!pts.length) return;
        var cwin = chartWindow(pts.length);   // 对比图与主图同一缩放比例（两条线始终同一窗口）
        pts = pts.slice(cwin.start, cwin.end);
        if (pts.length < 2) return;
        var F = chartFont();
        var w = setup.w, h = setup.h;
        var padL = 4, padR = 58, padT = 10, padB = 24;
        var plotW = w - padL - padR, plotH = h - padT - padB;
        var lo = Infinity, hi = -Infinity;
        pts.forEach(function (p) {
          if (p.a < lo) lo = p.a; if (p.a > hi) hi = p.a;
          if (p.b < lo) lo = p.b; if (p.b > hi) hi = p.b;
        });
        if (!isFinite(lo) || !isFinite(hi)) return;
        if (hi === lo) { hi += 1; lo -= 1; }
        var pad = (hi - lo) * 0.06;
        lo -= pad; hi += pad;
        function Y(v) { return padT + (1 - (v - lo) / (hi - lo)) * plotH; }
        function X(i) { return padL + plotW * ((i + 0.5) / pts.length); }
        ctx.fillStyle = cssVar("--mkt-muted") || "";
        if (ctx.fillText) ctx.font = F.fs + "px " + F.fam;
        for (var g = 0; g <= 4; g++) {
          var gy = padT + plotH * g / 4;
          var gv = hi - (hi - lo) * g / 4;
          ctx.strokeStyle = cssVar("--mkt-grid") || "";
          if (ctx.beginPath) {
            ctx.beginPath();
            if (ctx.moveTo) ctx.moveTo(padL, gy);
            if (ctx.lineTo) ctx.lineTo(padL + plotW, gy);
            if (ctx.stroke) ctx.stroke();
          }
          if (ctx.fillText) {
            ctx.textAlign = "left";
            ctx.fillText(fmtNum(gv, 1), padL + plotW + 6, gy + F.fs / 2 - 2);
          }
        }
        // 100 基准虚线
        if (100 >= lo && 100 <= hi) {
          ctx.strokeStyle = cssVar("--mkt-muted") || "";
          if (ctx.setLineDash) ctx.setLineDash([4, 3]);
          if (ctx.beginPath) {
            ctx.beginPath();
            if (ctx.moveTo) ctx.moveTo(padL, Y(100));
            if (ctx.lineTo) ctx.lineTo(padL + plotW, Y(100));
            if (ctx.stroke) ctx.stroke();
          }
          if (ctx.setLineDash) ctx.setLineDash([]);
        }
        function drawLine(key, color, dashed) {
          ctx.strokeStyle = color;
          if (ctx.lineWidth !== undefined) ctx.lineWidth = 1.6;
          if (ctx.setLineDash) ctx.setLineDash(dashed ? [5, 4] : []);
          if (ctx.beginPath) {
            ctx.beginPath();
            pts.forEach(function (p, i) {
              var x = X(i), y = Y(p[key]);
              if (i === 0) { if (ctx.moveTo) ctx.moveTo(x, y); }
              else if (ctx.lineTo) ctx.lineTo(x, y);
            });
            if (ctx.stroke) ctx.stroke();
          }
          if (ctx.setLineDash) ctx.setLineDash([]);
        }
        drawLine("a", cssVar("--mkt-accent") || "", false);   // 当前资产：实线
        drawLine("b", cssVar("--mkt-gold") || "", true);      // 对比资产：虚线（对比色）
        ctx.fillStyle = cssVar("--mkt-muted") || "";
        if (ctx.fillText) {
          ctx.textAlign = "center";
          for (var k2 = 0; k2 < 5; k2++) {
            var idx = Math.round((pts.length - 1) * k2 / 4);
            var tx = X(idx);
            tx = Math.max(padL + 14, Math.min(padL + plotW - 14, tx));
            ctx.fillText(fmtTime(pts[idx].timestamp), tx, h - 8);
          }
        }
      }
      // 对比资产选择（quotable:false 的行禁用并说明 —— B3）
      function openComparePicker(inst) {
        var pool = [];
        var seen = {};
        [["market"], ["watch"]].forEach(function (k) {
          var snap = S.snaps[k[0]];
          var items = snap && snap.data && Array.isArray(snap.data.items) ? snap.data.items : [];
          items.forEach(function (r) {
            if (!seen[r.instrumentId] && r.instrumentId !== inst.instrumentId && r.kind !== "macro") {
              seen[r.instrumentId] = true;
              pool.push(r);
            }
          });
        });
        (Array.isArray(inst.relatedHint) ? inst.relatedHint : []).forEach(function (r) {
          if (!seen[r.instrumentId]) { seen[r.instrumentId] = true; pool.push(r); }
        });
        var body = el("div");
        var listEl = el("div", "results");
        if (!pool.length) body.appendChild(el("div", "empty", t("noRelated")));
        pool.slice(0, 24).forEach(function (r) {
          var line = el("div", "form-row");
          var main = el("button", "grow");
          main.setAttribute("type", "button");
          main.setAttribute("data-asset-select", r.instrumentId);
          pkey(main, "cmp-pick:" + r.instrumentId);
          main.style.textAlign = "left";
          main.appendChild(el("span", null, rowLabel(r)));
          main.appendChild(el("span", "small muted mono", " " + (r.symbol || r.instrumentId)));
          var pick = function () {
            S.detail.compare = r.instrumentId;
            closeOverlays();
            S.snaps.detail = null;   // 新 compare＝新 queryKey，旧回包按 R01 丢弃
            render();
            void fetchSection("detail", sectionParams("detail"));
          };
          if (r.quotable === false) disableWithReason(main, t("cmpNotQuotable"), "cmp:" + r.instrumentId);
          else main.addEventListener("click", pick);
          line.appendChild(main);
          body.appendChild(line);
        });
        openDialog(t("cmpTitle"), body);
      }

      /* ---------- 数据中心页（dataCenter 一级页；契约增补 §3/LK-06） ----------
         本期 lhb（龙虎榜）/dazong（大宗）两卡可用（S1 冒烟 PASS、逐子列表准入）；其余六类
         禁用＋人话原因「该列表数据源未开放」——不隐藏、不放假按钮。日期必填（缺省最近交易日
         由分节快照回读，可改）；无数据 / 失败 / 未开放三态分开；来源行＝数据源署名＋披露日期。 */
      S.dc = { list: "lhb", date: null, dateCleared: false, offset: 0, limit: 20 };
      var DC_LISTS = ["lhb", "dazong", "rzrq", "gaoguan", "xingu", "zengfa", "peigu", "report"];
      var DC_OPEN = { lhb: true, dazong: true };   // 准入按子列表独立（契约增补 §2 disclosure.list）
      function dcRefetch(resetOffset) {
        if (resetOffset) S.dc.offset = 0;
        if (S.dc.dateCleared) return;   // 日期必填：清空后未选有效日期不发请求
        dropStaleIntent("dataCenter");
        render();
        void fetchSection("dataCenter", sectionParams("dataCenter"));
        sendVisibility();
      }
      function renderDataCenter(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        var snap = S.snaps.dataCenter;
        // 缺省日期：分节快照回读最近交易日（只补缺省，不改用户已选值）
        if (snap && snap.data && typeof snap.data.date === "string" && snap.data.date && !S.dc.date && !S.dc.dateCleared) {
          S.dc.date = snap.data.date;
        }
        var head = el("div", "flex");
        head.appendChild(el("h2", "grow", t("dcTitle")));
        page.appendChild(head);
        // 类型选择：两卡可用、六卡禁用带原因（disableWithReason：title 给鼠标、#mktNotes 锚给读屏）
        var types = el("div", "chips");
        types.setAttribute("data-dc-types", "");
        DC_LISTS.forEach(function (id) {
          var b = el("button", S.dc.list === id ? "sel" : "", t("dcList_" + id));
          b.setAttribute("type", "button");
          b.setAttribute("data-dc-list", id);
          b.setAttribute("data-pkey", "dc-list:" + id);
          if (!DC_OPEN[id]) {
            disableWithReason(b, t("dcListClosed"), "dc-list-off:" + id);
          } else {
            b.addEventListener("click", function () {
              if (S.dc.list === id) return;
              S.dc.list = id;
              S.dc.offset = 0;
              S.dc.date = null;          // 换列表：日期缺省按新列表回读（各列表交易日独立）
              S.dc.dateCleared = false;
              S.snaps.dataCenter = null; // 旧列表的帧立即撤下（R05）
              dcRefetch(true);
            });
          }
          types.appendChild(b);
        });
        page.appendChild(types);
        // 日期行（必填；缺省最近交易日但必须可改）
        var bar = el("div", "topline");
        bar.appendChild(el("label", "small muted", t("dcDate")));
        var dIn = el("input");
        dIn.setAttribute("type", "date");
        dIn.setAttribute("aria-label", t("dcDate"));
        dIn.value = S.dc.date || "";
        pkey(dIn, "dc-date");
        dIn.addEventListener("change", function () {
          var v = String(dIn.value || "").trim();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) {
            S.dc.date = null;
            S.dc.dateCleared = true;   // 清空/无效：只提示必填，不发请求
            render();
            return;
          }
          if (v === S.dc.date) return;
          S.dc.date = v;
          S.dc.dateCleared = false;
          dcRefetch(true);
        });
        bar.appendChild(dIn);
        if (S.dc.dateCleared || !S.dc.date) bar.appendChild(el("span", "tiny warn", t("dcDateNeed")));
        page.appendChild(bar);
        // 三态分开：加载 / 失败（错误文案走词典）/ 无数据（这是数据，不是错误）
        if (!snap) {
          page.appendChild(el("div", "empty", t("loading")));
          content.appendChild(page);
          return;
        }
        if (snap.ok === false && !snap.data) {
          page.appendChild(el("div", "empty", fundSectionErr(snap.error)));
          content.appendChild(page);
          return;
        }
        var d = snap.data || {};
        var rows = Array.isArray(d.rows) ? d.rows : [];
        if (!rows.length) {
          page.appendChild(el("div", "empty", t("dcEmpty")));
          appendDcSources(page, d);
          content.appendChild(page);
          return;
        }
        page.appendChild(dcTable(rows));
        appendDcSources(page, d);
        page.appendChild(dcPager(d));
        content.appendChild(page);
      }
      // 表格：列按分节 rows 字段（契约增补 §3；行形状 S6 逐型冻结前按实到字段渲染，不猜键名）
      // 列头：认识的字段走词典，缺词条的字段名原样显示（底契约 §7.19 同一口径）
      function dcColumns(rows) {
        var cols = [];
        var seen = {};
        rows.forEach(function (r) {
          Object.keys(r || {}).forEach(function (k) {
            if (!seen[k]) { seen[k] = true; cols.push(k); }
          });
        });
        return cols;
      }
      function dcColLabel(k) {
        var key = "dcf_" + k;
        return t(key) !== key ? t(key) : k;
      }
      function dcCell(k, v) {
        if (v === null || v === undefined || v === "") return "—";
        if (finite(v)) return /(Rate|Ratio|_RATE|_RATIO)$/.test(k) ? fmtPct(v) : fmtNum(v, 2);   // A6b：camelCase 契约键与上游 UPPER 键都认
        var str = String(v);
        if (k === "date") return str.slice(0, 10);   // A6b：上游给 "YYYY-MM-DD 00:00:00"，只显日期段（整段换行撑高行）
        return str;
      }
      function dcTable(rows) {
        var box = el("div");
        box.setAttribute("data-dc-table", "");
        var cols = dcColumns(rows);
        var tbl = el("table", "curve-points");
        var tr = el("tr");
        cols.forEach(function (k) { tr.appendChild(el("th", null, dcColLabel(k))); });
        tbl.appendChild(tr);
        rows.forEach(function (r, i) {
          var row = el("tr");
          row.setAttribute("data-dc-row", String(i));
          cols.forEach(function (k) {
            row.appendChild(el("td", "num", dcCell(k, r ? r[k] : null)));
          });
          tbl.appendChild(row);
        });
        box.appendChild(tbl);
        return box;
      }
      // 来源行：数据源署名（走 meta.sourceNames 词条，缺了原样）+ 披露日期
      function appendDcSources(page, d) {
        var line = el("div", "small muted flex wrap src-line");
        var srcs = Array.isArray(d.sources) ? d.sources : [];
        if (srcs.length) {
          line.appendChild(el("span", null, t("srcTime") + " " + srcs.map(function (s) { return sourceName(s); }).join(" · ")));
        }
        if (d.date) line.appendChild(el("span", "mono", String(d.date)));
        if (typeof d.coverage === "string" && d.coverage) {
          var covKey = "dcCov_" + d.coverage;
          line.appendChild(el("span", null, t(covKey) !== covKey ? t(covKey) : d.coverage));
        }
        if (line.children.length) page.appendChild(line);
      }
      // 分页：上一页/下一页 + total（契约增补 §3 page{offset,limit,total}；到头禁用并说明）
      function dcPager(d) {
        var pg = isPlainObj(d.page) ? d.page : {};
        var total = finite(pg.total) ? pg.total : 0;
        var off = finite(pg.offset) ? pg.offset : S.dc.offset;
        var lim = finite(pg.limit) ? pg.limit : S.dc.limit;
        var bar = el("div", "topline");
        var prev = el("button", "outline", t("dcPrev"));
        prev.setAttribute("type", "button");
        pkey(prev, "dc-prev");
        if (off > 0) prev.addEventListener("click", function () { S.dc.offset = Math.max(0, off - lim); dcRefetch(false); });
        else disableWithReason(prev, t("dcFirstPage"), "dc-page-first");
        bar.appendChild(prev);
        bar.appendChild(el("span", "small muted num", tf("dcPageInfo", Math.floor(off / lim) + 1, Math.max(1, Math.ceil(total / lim)), total)));
        var next = el("button", "outline", t("dcNext"));
        next.setAttribute("type", "button");
        pkey(next, "dc-next");
        if (off + lim < total) next.addEventListener("click", function () { S.dc.offset = off + lim; dcRefetch(false); });
        else disableWithReason(next, t("dcLastPage"), "dc-page-last");
        bar.appendChild(next);
        return bar;
      }

      /* ---------- 板块页（sectors 一级页 + sectorDetail 下钻；契约增补 §3/LK-07，A7 挂载） ----------
         行业列表（名称/涨跌幅/排序 default|change_desc/本地搜索过滤）＋我的关注芯片行
         （关注 = instrument.custom.add 落表 + watch.add 加自选，走现有自选机制——目录外资产
         先落自定义表再加自选，与搜索候选同一链路）＋成分下钻（板块行情头＋成分分页表，
         行点击走现有 detail 通道，快捷动作：加自选/预警——预警仅 quotable 行，不放假按钮）。
         数据事实全部来自挂载：sectors/sectorDetail 分节（A7 形状）＋动作回执；视图不重算。
         三态照 dc 页：加载 / 失败（词典文案）/ 源未启用（unavailable·no-source → 整页禁用态＋
         人话原因＋去设置；结构级真禁用——没有行、没有可点的假按钮，键盘可达）。 */
      S.board = { id: null, sort: "default", keyword: "", offset: 0, limit: 20 };
      // 排序枚举与挂载入参白名单一致（SECTORS_SORTS：default/change_desc；flow_desc 无在册流源不接）
      var BOARD_SORTS = ["default", "change_desc"];
      function boardIdOf(row) {
        if (!row) return null;
        if (typeof row.candidateId === "string" && row.candidateId) return row.candidateId;
        return row.sectorId ? "sector:SINA:" + row.sectorId : null;
      }
      function boardItems() {
        var d = S.snaps.sectors && S.snaps.sectors.data;
        return d && Array.isArray(d.items) ? d.items : null;
      }
      function boardRowById(id) {
        var items = boardItems();
        if (items) for (var i = 0; i < items.length; i++) if (boardIdOf(items[i]) === id) return items[i];
        return null;
      }
      // 已关注板块：来自 watch 分节（自选里 sector: 前缀的资产）——与组芯片同一份数据，不另造真相
      function boardWatchedIds() {
        var items = S.snaps.watch && S.snaps.watch.data && Array.isArray(S.snaps.watch.data.items) ? S.snaps.watch.data.items : null;
        var out = {};
        (items || []).forEach(function (r) {
          if (r && typeof r.instrumentId === "string" && r.instrumentId.indexOf("sector:") === 0) out[r.instrumentId] = true;
        });
        return out;
      }
      function boardsRefetch() {
        dropStaleIntent("sectors");   // 换意图：旧意图的帧撤下（R05）
        render();
        void fetchSection("sectors", sectionParams("sectors"));
        sendVisibility();
      }
      function openBoardDetail(id) {
        if (!id || S.board.id === id) { patchOrRender(true); return; }
        S.board.id = id;
        S.board.offset = 0;
        S.snaps.sectorDetail = null;   // 旧板块详情立即失效（R01）
        render();
        void fetchSection("sectorDetail", sectionParams("sectorDetail"));
        sendVisibility();
      }
      function closeBoardDetail() {
        S.board.id = null;
        S.board.offset = 0;
        S.snaps.sectorDetail = null;
        render();
        sendVisibility();
      }
      // 关注开关（走现有自选机制）：目录内直接 watch.add；目录外（unsupported/not-in-catalog）按搜索候选
      // 同一链路先 instrument.custom.add 落自定义表再 watch.add。回执驱动：成功才翻状态（watch 分节回读）。
      function boardWatchAdd(id, name, syms) {
        if (!id) return;
        void doAction({ action: "watch.add", instrumentId: id }).then(function (res) {
          if (res && res.ok) return;
          var err = res && res.error;
          if (!(err && err.code === "unsupported" && err.detail === "not-in-catalog")) return;   // 其余错误 doAction 已提示
          if (!isPlainObj(syms) || !Object.keys(syms).length) return;   // 无 providerSymbols 落不了表：不加（不造候选）
          void doAction({ action: "instrument.custom.add", id: id, name: name || id, providerSymbols: syms })
            .then(function (res2) { if (res2 && res2.ok) void doAction({ action: "watch.add", instrumentId: id }); });
        });
      }
      function boardWatchToggle(row) {
        boardWatchAdd(boardIdOf(row), nameOf(row && row.name, S.locale) || (row && row.sectorId), row && row.providerSymbols);
      }
      function boardUnwatch(id) {
        void doAction({ action: "watch.remove", instrumentId: id });
      }

      /* ---------- 一级页：行业列表 ---------- */
      function renderBoards(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        if (S.board.id) { page.appendChild(buildBoardDetail()); content.appendChild(page); return; }
        var head = el("div", "flex wrap");
        head.appendChild(el("h2", "grow", t("boardTitle")));
        var count = el("span", "small muted", "");
        count.setAttribute("data-board-count", "");
        head.appendChild(count);
        page.appendChild(head);
        var tools = el("div", "topline");
        // 搜索（本地过滤列表）：sectors 分节一次交全量（≤100 行），过滤在视图内存里做，不发请求
        var qIn = el("input");
        qIn.setAttribute("type", "search");
        qIn.setAttribute("placeholder", t("boardSearchPh"));
        qIn.setAttribute("aria-label", t("boardSearchPh"));
        qIn.value = S.board.keyword;
        pkey(qIn, "board-search");
        qIn.addEventListener("keydown", function (ev) {
          if (ev && ev.key === "Enter" && !ev.isComposing && ev.keyCode !== 229) {
            S.board.keyword = String(qIn.value || "").trim().slice(0, 64);
            patchOrRender(true);   // 本地过滤：只重渲，不重拉
          }
        });
        tools.appendChild(qIn);
        // 排序（契约增补 §3 枚举 default/change_desc）：换 sort 即新意图，走分节入参重拉
        var sortSel = el("select");
        sortSel.setAttribute("aria-label", t("boardSortLabel"));
        pkey(sortSel, "board-sort");
        BOARD_SORTS.forEach(function (k) {
          var o = el("option", null, t("sortBoard_" + k));
          o.value = k;
          if (S.board.sort === k) o.selected = true;
          sortSel.appendChild(o);
        });
        sortSel.addEventListener("change", function () {
          S.board.sort = BOARD_SORTS.indexOf(sortSel.value) >= 0 ? sortSel.value : "default";
          boardsRefetch();
        });
        tools.appendChild(sortSel);
        page.appendChild(tools);
        var snap = S.snaps.sectors;
        if (!snap) { page.appendChild(el("div", "empty", t("loading"))); content.appendChild(page); return; }
        if (snap.ok === false && !snap.data) {
          page.appendChild(boardDisabledNote(snap.error, "sectors"));
          content.appendChild(page);
          return;
        }
        page.appendChild(buildBoardWatchChips());
        var all = boardItems() || [];
        var kw = S.board.keyword.toLowerCase();
        var rows = kw ? all.filter(function (r) {
          return [r && nameOf(r.name, S.locale), r && r.sectorId, r && r.candidateId].join(" ").toLowerCase().indexOf(kw) >= 0;
        }) : all;
        if (count) count.textContent = all.length + " " + tn("itemOne", "itemsUnit", all.length);
        if (!all.length) { page.appendChild(el("div", "empty", t("boardEmpty"))); appendBoardSrcLine(page, snap); content.appendChild(page); return; }
        if (!rows.length) { page.appendChild(el("div", "empty", t("boardFilterNone"))); content.appendChild(page); return; }
        var list = el("div", "rows");
        list.setAttribute("data-board-rows", "");
        list.setAttribute("aria-label", t("boardTitle"));
        list.addEventListener("keydown", boardListKey);
        rows.forEach(function (r) { list.appendChild(buildBoardRow(r)); });
        page.appendChild(list);
        appendBoardSrcLine(page, snap);
        // 关注清单懒拉（芯片行来自 watch 分节；帧到后 patchOrRender 整页重渲补上）
        if (!S.snaps.watch && !S._boardWatchAsked) {
          S._boardWatchAsked = true;
          void fetchSection("watch", sectionParams("watch"));
        }
        content.appendChild(page);
      }
      // 源未启用（unavailable/unsupported·no-source）→ 整页禁用态：人话原因＋去设置（键盘可达，
      // 结构级真禁用——不出行、不出假按钮）；其余错误照词典（dc 页三态同款）。
      function boardDisabledNote(err, tag) {
        var code = err && err.code;
        var box = el("div", "empty");
        if (code === "unavailable" || code === "unsupported") {
          box.setAttribute("data-board-off", tag || "");   // 结构级禁用态标记（测试与读屏定位用；网络失败不带）
          box.appendChild(el("div", "warn", t("boardNoSrc")));
          var go = el("button", "outline", t("boardGoSettings"));
          go.setAttribute("type", "button");
          pkey(go, "board-go-settings");
          go.style.marginTop = "10px";
          go.addEventListener("click", function () { gotoSecondary("settings"); });
          box.appendChild(go);
        } else {
          box.appendChild(el("div", null, fundSectionErr(err)));
        }
        return box;
      }
      function buildBoardWatchChips() {
        var chips = el("div", "chips");
        chips.setAttribute("data-board-chips", "");
        chips.setAttribute("aria-label", t("boardWatched"));
        var ids = boardWatchedIds();
        var items = S.snaps.watch && S.snaps.watch.data && Array.isArray(S.snaps.watch.data.items) ? S.snaps.watch.data.items : [];
        var watched = items.filter(function (r) { return r && ids[r.instrumentId]; });
        if (!watched.length) {
          chips.appendChild(el("span", "tiny muted", t("boardWatchEmpty")));
          return chips;
        }
        watched.forEach(function (r) {
          var b = el("button", S.board.id === r.instrumentId ? "sel" : "", rowLabel(r));
          b.setAttribute("type", "button");
          b.setAttribute("data-pkey", "bchip:" + r.instrumentId);
          b.addEventListener("click", function () { openBoardDetail(r.instrumentId); });
          chips.appendChild(b);
        });
        return chips;
      }
      // 行结构照 38-locate：容器行内主键（进详情）＋关注键并列——button 不嵌 button（合法 DOM）。
      // 关注态真相在 watch 分节（自选里 sector: 前缀资产）；watch 分节未到时缺省「加关注」，回执驱动翻面。
      function buildBoardRow(row) {
        var id = boardIdOf(row);
        var line = el("div", "asset-row");
        var b = el("button", "grow");
        b.setAttribute("type", "button");
        if (id) { b.setAttribute("data-board-select", id); b.setAttribute("data-pkey", "brow:" + id); }
        var nameBox = el("span");
        nameBox.appendChild(el("div", "asset-name", nameOf(row.name, S.locale) || row.sectorId || id || "—"));
        nameBox.appendChild(el("div", "symbol", row.sectorId || ""));
        b.appendChild(nameBox);
        b.appendChild(el("span", "right"));
        var pct = el("span", "right");
        pct.appendChild(el("div", "move num" + dirOf(row.changePercent), fmtPct(row.changePercent)));
        b.appendChild(pct);
        b.addEventListener("click", function () { openBoardDetail(id); });
        line.appendChild(b);
        var watched = !!boardWatchedIds()[id];
        var star = iconBtn("star", watched ? t("boardUnwatch") : t("boardWatch"), "board-watch:" + id, "board-watch:" + id);
        if (watched) star.classList.add("sel");
        star.addEventListener("click", function () {
          if (watched) boardUnwatch(id); else boardWatchToggle(row);
        });
        line.appendChild(star);
        return line;
      }
      // 列表键盘：上下移动焦点并滚进可视区（funds 列表同款）
      function boardListKey(ev) {
        var k = ev && ev.key;
        if (k !== "ArrowDown" && k !== "ArrowUp") return;
        var list = $("mktContent").querySelector("[data-board-rows]");
        if (!list) return;
        var cells = Array.prototype.slice.call(list.querySelectorAll("[data-board-select]"));
        if (!cells.length) return;
        var i = cells.indexOf(document.activeElement);
        var j = i < 0 ? 0 : Math.max(0, Math.min(cells.length - 1, i + (k === "ArrowDown" ? 1 : -1)));
        if (ev.preventDefault) ev.preventDefault();
        if (j === i) return;
        var node = cells[j];
        if (node.focus) node.focus();
        if (node.scrollIntoView) node.scrollIntoView({ block: "nearest" });
      }
      // 来源行：数据源署名＋取回时刻（六元信封，不借行上的）
      function appendBoardSrcLine(page, snap) {
        var line = el("div", "small muted flex wrap src-line");
        var pid = isPlainObj(snap.source) && snap.source.providerId ? snap.source.providerId : null;
        if (pid) line.appendChild(el("span", null, t("srcTime") + " " + sourceName(pid)));
        line.appendChild(el("span", "mono", fmtTimeSec(isPlainObj(snap.timing) && finite(snap.timing.fetchedAt) ? snap.timing.fetchedAt : null)));
        if (line.children.length) page.appendChild(line);
      }

      /* ---------- 下钻：板块详情（行情头＋成分分页表） ---------- */
      function buildBoardDetail() {
        var wrap = el("section", "detail");
        wrap.setAttribute("data-boarddetail", "");
        wrap.setAttribute("data-scrollkey", "detail");
        var id = S.board.id;
        var snap = S.snaps.sectorDetail;
        var row = boardRowById(id);
        var top = el("div", "detail-top flex wrap");
        var back = el("button", "back icon");
        back.setAttribute("type", "button");
        back.setAttribute("aria-label", t("backToList"));
        back.setAttribute("data-tool", "back");
        pkey(back, "board-back");
        back.appendChild(svgIcon("back"));
        back.addEventListener("click", closeBoardDetail);
        top.appendChild(back);
        top.appendChild(el("span", "asset-title", (row && nameOf(row.name, S.locale)) || (isPlainObj(snap && snap.data) && isPlainObj(snap.data.instrument) && snap.data.instrument.sectorId) || id || ""));
        top.appendChild(el("div", "grow"));
        wrap.appendChild(top);
        if (!snap) { wrap.appendChild(el("div", "empty", t("loading"))); return wrap; }
        if (snap.ok === false && !snap.data) {
          wrap.appendChild(boardDisabledNote(snap.error, "sectorDetail"));
          return wrap;
        }
        var d = snap.data || {};
        // 行情头：涨跌幅来自板块行（sectors 分节行真值；quote 块挂载恒 null——不造板块指数行情）
        var head = el("div", "flex wrap");
        head.appendChild(el("span", "price num" + dirOf(row ? row.changePercent : null), fmtPct(row ? row.changePercent : null)));
        var m = isPlainObj(d.members) ? d.members : null;
        var page0 = m && Array.isArray(m.page) ? m.page : [];
        var lead = null;
        for (var i = 0; i < page0.length; i++) { if (page0[i] && finite(page0[i].changePercent)) { lead = page0[i]; break; } }
        if (lead) {
          head.appendChild(el("span", "small muted", t("boardLeader") + " " + (lead.name || lead.symbol || "—") + " "));
          head.appendChild(el("span", "num" + dirOf(lead.changePercent), fmtPct(lead.changePercent)));
        }
        wrap.appendChild(head);
        if (m && m.error && !Array.isArray(m.page)) {
          wrap.appendChild(el("div", "empty", errText(m.error)));   // 成分块级错误如实上屏
          return wrap;
        }
        wrap.appendChild(buildBoardMembers(d));
        return wrap;
      }
      // 成分表：列＝名称/代码/现价/涨跌幅/换手/权重（权重挂载恒 null → 「—」，不造权重）。
      // 行点击→个股详情（现有 detail 通道；symbol 直接进目录解析，目录外由 detail 分节如实报未知）；
      // 行内快捷动作：加自选（链路同 boardWatchToggle）＋预警（仅 quotable 行，成分行不带 quotable 就不出）。
      function buildBoardMembers(d) {
        var body = el("div");
        body.appendChild(el("h3", null, t("boardMembers")));
        var m = isPlainObj(d.members) ? d.members : null;
        var rows = m && Array.isArray(m.page) ? m.page : null;
        if (!rows || !rows.length) { body.appendChild(el("div", "empty", t("boardMembersEmpty"))); return body; }
        if (m && finite(m.asOf)) body.appendChild(el("div", "tiny muted", tf("boardAsOf", m.asOf)));
        var tbl = el("table", "curve-points");
        tbl.setAttribute("data-board-members", "");
        var tr = el("tr");
        [t("boardColName"), t("boardColCode"), t("boardColPrice"), t("boardColChange"), t("boardColTurnover"), t("boardColWeight"), ""].forEach(function (h) { tr.appendChild(el("th", null, h)); });
        tbl.appendChild(tr);
        rows.forEach(function (r, i) {
          var sym = r && typeof r.symbol === "string" ? r.symbol : "";
          var row = el("tr");
          row.setAttribute("data-board-member", sym);
          row.setAttribute("tabindex", "0");
          row.setAttribute("aria-label", t("boardOpenDetail") + " " + ((r && r.name) || sym));
          row.addEventListener("click", function () { openMemberDetail(sym); });
          row.addEventListener("keydown", function (ev) {
            if (ev && (ev.key === "Enter" || ev.key === " ") && !ev.isComposing) {
              if (ev.preventDefault) ev.preventDefault();
              openMemberDetail(sym);
            }
          });
          row.appendChild(el("td", null, (r && r.name) || "—"));
          row.appendChild(el("td", "mono", (r && r.code) || sym || "—"));
          row.appendChild(el("td", "num", r && finite(r.trade) ? fmtNum(r.trade, 2) : "—"));
          row.appendChild(el("td", "num" + dirOf(r && r.changePercent), fmtPct(r ? r.changePercent : null)));
          row.appendChild(el("td", "num", r && finite(r.turnoverRatio) ? fmtNum(r.turnoverRatio, 2) + "%" : "—"));   // 换手无方向：不带正负号
          var w = r ? r.weight : null;
          row.appendChild(el("td", "num", w == null ? "—" : String(w)));   // 权重恒 null：如实「—」
          var act = el("td");
          var mid = "equity:CN:" + sym;
          var addB = iconBtn("star", t("boardAddWatchRow"), "member-watch:" + sym, "member-watch:" + sym);
          addB.addEventListener("click", function (ev) {
            if (ev && ev.stopPropagation) ev.stopPropagation();
            boardWatchAdd(mid, r && r.name, { "sina-boards": sym });
          });
          act.appendChild(addB);
          if (r && r.quotable === true) {   // 预警仅 quotable 行（成分行缺 quotable 就不出——不放假按钮）
            var bell = iconBtn("bell", t("boardAlertRow"), "member-alert:" + sym, "member-alert:" + sym);
            bell.addEventListener("click", function (ev) {
              if (ev && ev.stopPropagation) ev.stopPropagation();
              openAlertDialog(mid);
            });
            act.appendChild(bell);
          }
          row.appendChild(act);
          tbl.appendChild(row);
        });
        body.appendChild(tbl);
        body.appendChild(boardMembersPager(m));
        return body;
      }
      // 成分行点击 → 个股详情：与 38-locate 的 locateJump 同序（gotoPage 换页 → selectInstrument 换资产），
      // 走现有工作区详情通道；S.detail 已开着时 gotoPage 的 refreshVisible 会先续报旧资产一次——locate 同款既有行为
      function openMemberDetail(sym) {
        if (!sym) return;
        gotoPage("market");
        selectInstrument("equity:CN:" + sym);
      }
      // 成分分页：上游无 total（如实）——上一页看 offset，下一页看 hasMore；到头禁用并说明
      function boardMembersPager(m) {
        var off = m && finite(m.offset) ? m.offset : S.board.offset;
        var lim = m && finite(m.limit) ? m.limit : S.board.limit;
        var bar = el("div", "topline");
        bar.appendChild(el("span", "small muted num", tf("boardLoadedRows", (Array.isArray(m && m.page) ? m.page.length : 0) + off)));
        var prev = el("button", "outline", t("dcPrev"));
        prev.setAttribute("type", "button");
        pkey(prev, "board-prev");
        if (off > 0) prev.addEventListener("click", function () { S.board.offset = Math.max(0, off - lim); boardMembersRefetch(); });
        else disableWithReason(prev, t("dcFirstPage"), "board-page-first");
        bar.appendChild(prev);
        var next = el("button", "outline", t("dcNext"));
        next.setAttribute("type", "button");
        pkey(next, "board-next");
        if (m && m.hasMore === true) next.addEventListener("click", function () { S.board.offset = off + lim; boardMembersRefetch(); });
        else disableWithReason(next, t("dcLastPage"), "board-page-last");
        bar.appendChild(next);
        return bar;
      }
      function boardMembersRefetch() {
        dropStaleIntent("sectorDetail");
        render();
        void fetchSection("sectorDetail", sectionParams("sectorDetail"));
        sendVisibility();
      }
      /* ---------- 右栏「市场脉搏」 ---------- */
      function block(x) { return x && x.data ? x.data : null; }
      // 右栏各块独立降级（契约 §3.5）：块失败且没有保底数据 → 显示原因；只有过期数据 → 标「缓存」
      function railBlockNote(box, blk, hasData) {
        if (!blk || typeof blk !== "object") return;
        if (blk.error && !hasData) box.appendChild(el("div", "small warn", errText(blk.error)));
        else if (blk.quality && blk.quality.freshness === "stale") box.appendChild(el("div", "tiny muted", t("railStale")));
      }
      // 交易所状态翻转时刻重拉右栏（契约 §3.5：clocks.data.nextChangeMs「视图据此重拉」）；太远的交给常规刷新
      var RAIL_MAX_WAIT_MS = 6 * 3600 * 1000;
      function scheduleRailRefetch() {
        if (S.railTimer) { clearTimeout(S.railTimer); S.railTimer = null; }
        var d = S.snaps.rail && S.snaps.rail.data;
        var cd = d && d.clocks && d.clocks.data;
        if (!cd || !finite(cd.now) || !finite(cd.nextChangeMs)) return;
        var wait = cd.now + cd.nextChangeMs - Date.now();
        if (wait > RAIL_MAX_WAIT_MS) return;
        S.railTimer = setTimeout(function () {
          S.railTimer = null;
          if (S.layout === "wide" && S.visible) void fetchSection("rail", {});
        }, Math.max(1000, wait + 1500));
      }
      function railClockData() {
        var snap = S.snaps.rail;
        var clocks = snap && snap.data && snap.data.clocks && snap.data.clocks.data ? snap.data.clocks.data : null;
        return clocks && clocks.global ? clocks : null;
      }
      function fillRail(rail) {
        clear(rail);
        var snap = S.snaps.rail;
        if (!snap || !snap.data) {
          rail.appendChild(el("div", "section-title", t("railTitle")));
          rail.appendChild(el("div", "empty", snap && snap.error ? errText(snap.error) : t("loading")));
          return;
        }
        rail.appendChild(el("div", "section-title", t("railTitle")));
        // 全球交易时钟（状态如实；未验证标注）
        var clocks = block(snap.data.clocks) || {};
        var g = clocks.global || {};
        var cbox = el("div", "rail-item");
        var chead = el("div", "flex small muted");
        chead.appendChild(el("span", null, t("railClocks")));
        chead.appendChild(el("div", "grow"));
        cbox.appendChild(chead);
        ["SSE", "HKEX", "LSE", "US"].forEach(function (k) {
          var c = g[k];
          if (!c) return;
          var line = el("div", "flex");
          line.style.marginTop = "8px";
          line.appendChild(el("span", null, t("city_" + k) !== "city_" + k ? t("city_" + k) : k));
          line.appendChild(el("div", "grow"));
          var st = el("span", "small muted", mktStatusText(c.status || "unknown") + " · " + (c.localTime || "—"));
          if (c.verified === false) st.textContent += " · " + t("railUnverified");
          line.appendChild(st);
          cbox.appendChild(line);
        });
        railBlockNote(cbox, snap.data.clocks, Object.keys(g).length > 0);
        rail.appendChild(cbox);
        // 下一重要事件 + 倒计时（本地钟）+ 铃铛
        var evBlock = block(snap.data.event);
        var ebox = el("div", "rail-item");
        if (evBlock && evBlock.event) {
          var e = evBlock.event;
          ebox.appendChild(el("div", "small muted", t("railNext") + " · " + fmtTime(e.scheduledAt)));
          ebox.appendChild(el("b", null, e.title || ""));
          var cd = el("div", "rail-number num");
          cd.setAttribute("data-countdown", "");
          cd.textContent = fmtCountdown(evBlock.inMs);
          ebox.appendChild(cd);
          var star5 = el("div", "flex");
          var stars = el("span", "warn small", "★★★★★".slice(0, Math.max(1, e.importance || 1)));
          star5.appendChild(stars);
          star5.appendChild(el("div", "grow"));
          var bell = iconBtn("bell", t("createAlert"), "event-alert");
          bell.addEventListener("click", function () { openAlertDialog(null, e); });
          star5.appendChild(bell);
          ebox.appendChild(star5);
          S._countdownUntil = finite(e.scheduledAt) ? e.scheduledAt : null;
        } else {
          ebox.appendChild(el("div", "small muted", t("railNoEvent")));
          S._countdownUntil = null;
        }
        railBlockNote(ebox, snap.data.event, !!(evBlock && evBlock.event));
        rail.appendChild(ebox);
        // 关注资讯 3 条 + 查看全部
        var newsBlock = block(snap.data.news);
        var items = newsBlock && Array.isArray(newsBlock.items) ? newsBlock.items : [];
        rail.appendChild(el("div", "section-title", t("railNews")));
        items.slice(0, 3).forEach(function (n) {
          var box = el("div", "rail-item");
          box.appendChild(el("span", "small muted", fmtTime(n.publishedAt) + " · " + (n.providerId ? sourceName(n.providerId) : "")));
          box.appendChild(el("b", null, n.title || ""));
          rail.appendChild(box);
        });
        railBlockNote(rail, snap.data.news, items.length > 0);
        var all = el("button", "small muted");
        all.setAttribute("type", "button");
        all.textContent = t("railAllNews") + " ›";
        pkey(all, "rail-news");
        all.addEventListener("click", function () { gotoPage("news"); });
        rail.appendChild(all);
      }
      // 页面本地钟（1 秒 tick；页面隐藏即停）。倒计时≠网络刷新；临近事件 ≤30 分钟提前重拉一次（R11），
      // 时点到了再补拉一次（否则「下一事件」停在已经过去的 event 上，要等挂载下一次推送才前移）
      setInterval(function () {
        if (!S.visible) return;
        if (S._countdownUntil) {
          var cd = $("mktContent").querySelector("[data-countdown]");
          if (cd) cd.textContent = fmtCountdown(S._countdownUntil - Date.now());
        }
        calPrePullTick();
        if (S.page === "diagnostics") updateProbeLabels();
      }, 1000);
      function calPrePullTick() {
        if (S.page !== "calendar") return;
        var snap = S.snaps.calendar;
        var next = snap && snap.data ? snap.data.nextEvent : null;
        if (!next || !finite(next.scheduledAt) || !next.id) return;
        var inMs = next.scheduledAt - Date.now();
        var input = { action: "refresh", scope: "calendar" };   // R11：动态 TTL 的视图侧入口
        if (finite(S.cal.fromMs) && finite(S.cal.toMs)) { input.fromMs = S.cal.fromMs; input.toMs = S.cal.toMs; }
        if (inMs <= 0) {
          if (S.cal.atTimeFor === next.id) return;   // 时点已到：每个事件只补拉一次，之后交给挂载的动态 TTL
          S.cal.atTimeFor = next.id;
          void callTool("market_action", input).catch(function () {});
          return;
        }
        if (inMs > CAL_PULL_MS) return;
        if (S.cal.pulledFor === next.id) return;   // 每个临近事件只触发一次提前重拉
        S.cal.pulledFor = next.id;
        void callTool("market_action", input).catch(function () {});
      }
      // 探测冷却是按源的（挂载同样按源计）：探了一个源，别的已准入源的按钮照常可点
      function probeRemainSec(providerId) { return Math.ceil(Math.max(0, (S.probeUntil[providerId] || 0) - Date.now()) / 1000); }
      function updateProbeLabels() {
        var nodes = $("mktContent").querySelectorAll("[data-probe-btn]");
        for (var i = 0; i < nodes.length; i++) {
          var b = nodes[i];
          var rem = probeRemainSec(String(b.getAttribute("data-pkey") || "").slice(6));   // 键＝probe:<源 id>
          if (rem > 0) {
            b.textContent = tf("probeCool", rem);
            b.disabled = true;
          } else if (b.getAttribute("data-probe-cd") === "1") {
            b.textContent = t("probeBtn");
            b.disabled = false;
            b.removeAttribute("data-probe-cd");
          }
        }
      }

      /* ---------- 搜索弹层（本地目录分页 + 在线开关；candidateId 为 null 禁用并说明 —— R07/R21/H） ---------- */
      function openSearch() {
        var body = el("div");
        var input = el("input");
        input.setAttribute("type", "text");
        input.setAttribute("placeholder", t("searchPh"));
        input.setAttribute("aria-label", t("searchTitle"));
        input.setAttribute("data-pkey", "search-input");
        input.style.width = "100%";
        input.style.margin = "12px 0";
        body.appendChild(input);
        var optRow = el("div", "flex small muted");
        var onlineTgl = el("input");
        onlineTgl.setAttribute("type", "checkbox");
        onlineTgl.checked = true;   // 在线搜索开关（缺省开；关掉则只查本地目录）
        onlineTgl.setAttribute("aria-label", t("searchOnlineTgl"));
        onlineTgl.setAttribute("data-pkey", "search-online");
        optRow.appendChild(onlineTgl);
        optRow.appendChild(el("label", null, t("searchOnlineTgl")));
        body.appendChild(optRow);
        var results = el("div", "results");
        results.setAttribute("data-scrollkey", "__results");
        body.appendChild(results);
        openDialog(t("searchTitle"), body);
        var timer = null;
        var lastKw = "";
        var offset = 0;
        function searchInput() {
          return { action: "search.instruments", keyword: String(lastKw).slice(0, 64), limit: 20, offset: offset, online: onlineTgl.checked === true };
        }
        var tail = { loading: null, more: null };   // 结果列表尾部的临时节点：加载占位、上一枚「更多结果」按钮
        function dropTail() {
          ["loading", "more"].forEach(function (k) {
            if (tail[k] && tail[k].parentNode === results) results.removeChild(tail[k]);
            tail[k] = null;
          });
        }
        // append＝「更多结果」：上一段的行留着，只撤掉加载占位与上一枚「更多结果」按钮，新段接在后面
        function runSearch(append) {
          dropTail();
          if (!append) clear(results);
          results.appendChild(tail.loading = el("div", "empty", t("loading")));
          callTool("market_action", searchInput()).then(function (raw) {
            var res = parseRes(raw);
            dropTail();
            if (!res || res.ok === false) {
              results.appendChild(el("div", "empty", res && res.error ? errText(res.error) : t("searchEmpty")));
              return;
            }
            var d = res.data || {};
            var local = Array.isArray(d.items) ? d.items : [];
            /* 在线段只在首段渲染：引擎的在线检索不分页，「更多结果」带回的是同一批候选，追加段不重复画。
             * online 块由挂载归一（onlineBlock）：status=ok 才有 items；skipped（没关键词）/ unavailable（模块关）不提示。 */
            var onl = !append && d.online && isPlainObj(d.online) ? d.online : null;
            var online = onl && onl.status === "ok" && Array.isArray(onl.items) ? onl.items : null;
            if (local.length && (!append || !results.children.length)) results.appendChild(el("div", "small muted", t("searchLocal")));   // 小标题只在段首写：追加段不重复
            local.forEach(function (row) { results.appendChild(searchRow(row, row.instrumentId, true)); });
            if (online !== null) {
              if (online.length) {
                results.appendChild(el("div", "small muted", t("searchOnline")));
                online.forEach(function (row) { results.appendChild(searchRow(row, row.candidateId || null, false)); });
              }   // online 空数组：如实只显示本地段，不伪造在线结果
            } else if (onlineTgl.checked && !append && (!onl || onl.reason === "no-online-source")) {
              results.appendChild(el("div", "small muted", t("searchOnlineNA")));   // 没有可用的在线源：如实说明
            }
            if (local.length >= 20) {
              var more = el("button", "outline", t("searchMore"));
              more.setAttribute("type", "button");
              pkey(more, "search-more");
              more.addEventListener("click", function () { offset += 20; runSearch(true); });
              results.appendChild(tail.more = more);
            }
            if (!local.length && !(online && online.length)) results.appendChild(el("div", "empty", t("searchEmpty")));
            if (append && results.firstChild) results.scrollTop = results.scrollHeight;
          }).catch(function () {   // 桥被拒（扩展重载 / 宿主桥断 / 回执丢失）：撤掉加载占位、如实报通信失败，不停在「加载中…」
            dropTail();
            results.appendChild(el("div", "empty", errText({ code: "bridge" })));
          });
        }
        function searchRow(row, addId, isLocal) {
          var line = el("div", "form-row");
          var main = el("button", "grow");
          main.setAttribute("type", "button");
          main.setAttribute("data-asset-select", isLocal ? row.instrumentId : (addId || ""));   // R01：检索结果行
          pkey(main, "search-row:" + (row.instrumentId || addId || row.id || ""));
          main.style.textAlign = "left";
          main.appendChild(el("span", null, nameOf(row.name, S.locale) || row.symbol || row.id || ""));
          main.appendChild(el("span", "small muted mono", " " + (row.symbol || row.id || "")));
          main.addEventListener("click", function () {
            if (row.instrumentId) selectInstrument(row.instrumentId);
            closeOverlays();
          });
          line.appendChild(main);
          if (isLocal) {
            var add = iconBtn("plus", t("addWatch"), "add", "search-add:" + addId);
            add.addEventListener("click", function () {
              void doAction({ action: "watch.add", instrumentId: addId });
            });
            line.appendChild(add);
          } else if (addId) {
            // 在线候选：candidateId 非 null → 添加为自定义资产（成功后可加入自选）
            var ca = iconBtn("plus", t("customAdd"), "add", "search-add:" + addId);
            ca.addEventListener("click", function () {
              void doAction({ action: "instrument.custom.add", id: addId, name: nameOf(row.name, S.locale) || row.symbol || addId, providerSymbols: row.providerSymbols || {} })
                .then(function (res) {
                  if (res && res.ok) { showToast(t("customAdded")); runSearch(false); }
                });
            });
            line.appendChild(ca);
          } else {
            var no = iconBtn("plus", t("cmpNotQuotable"), "add", "search-add:none");
            no.disabled = true;
            no.title = t("cmpNotQuotable");   // candidateId 为 null：禁用并说明（R07）
            line.appendChild(no);
          }
          return line;
        }
        input.addEventListener("input", function () {
          if (timer) clearTimeout(timer);
          timer = setTimeout(function () { lastKw = input.value; offset = 0; runSearch(false); }, 300);
        });
        input.addEventListener("keydown", function (ev) {
          // 回车立即检索（契约 §7：Enter 确认）；输入法组合中的回车是上屏，不检索
          if (ev && ev.key === "Enter" && !ev.isComposing) {
            if (timer) clearTimeout(timer);
            lastKw = input.value; offset = 0; runSearch(false);
          }
        });
        onlineTgl.addEventListener("change", function () { lastKw = input.value; offset = 0; runSearch(false); });
        lastKw = "";
        offset = 0;
        runSearch(false);
        input.focus();
      }

      /* ---------- 预警创建弹层：7 种类型的必填项全覆盖，缺哪项禁用提交并说明（契约 §4 / E） ---------- */
      function alertPoolAssets() {
        var pool = [];
        var seen = {};
        ["market", "watch"].forEach(function (sec) {
          var snap = S.snaps[sec];
          var items = snap && snap.data && Array.isArray(snap.data.items) ? snap.data.items : [];
          items.forEach(function (r) {
            if (!seen[r.instrumentId]) { seen[r.instrumentId] = true; pool.push(r); }
          });
        });
        return pool;
      }
      function alertPoolEvents() {
        var cs = S.snaps.calendar;
        return cs && cs.data && Array.isArray(cs.data.events) ? cs.data.events : [];
      }
      function openAlertDialog(instrumentId, event) {
        var body = el("div");
        if (!S.snaps.calendar) void fetchSection("calendar", sectionParams("calendar"));   // 事件清单懒拉（快照）
        var snap = S.snaps.alerts;
        var types = snap && snap.data && Array.isArray(snap.data.types) && snap.data.types.length
          ? snap.data.types
          : ["price_cross_up", "price_cross_down", "pct_change", "short_volatility", "period_high_low", "calendar_before", "trading_clock"];
        var dCooldown = snap && snap.data && snap.data.settings && finite(snap.data.settings.defaultCooldownMin) ? snap.data.settings.defaultCooldownMin : 15;
        function row(labelText, ctl) { return setRow(labelText, null, ctl); }
        // 类型
        var type = el("select");
        type.setAttribute("aria-label", t("alertType"));
        pkey(type, "alert-type");
        types.forEach(function (tp) {
          var o = el("option", null, alertTypeText(tp));
          o.value = tp;
          type.appendChild(o);
        });
        body.appendChild(row(t("alertType"), type));
        // 对象：资产 / 事件 / 交易所（按类型切换可见性）
        var assetSel = el("select");
        assetSel.setAttribute("aria-label", t("alertTarget"));
        pkey(assetSel, "alert-target");
        var assets = alertPoolAssets();
        if (instrumentId && !assets.some(function (r) { return r.instrumentId === instrumentId; })) {
          var cur = rowById(instrumentId);
          if (cur) assets.unshift(cur);
        }
        assets.forEach(function (r) {
          var o = el("option", null, rowLabel(r) + " · " + (r.symbol || r.instrumentId));
          o.value = r.instrumentId;
          if (instrumentId === r.instrumentId) o.selected = true;
          assetSel.appendChild(o);
        });
        body.appendChild(row(t("alertTarget") + " · " + t("addAsset"), assetSel));
        var eventSel = el("select");
        eventSel.setAttribute("aria-label", t("alertEvent"));
        pkey(eventSel, "alert-event");
        // 事件选项按当前日历快照填。清单没到时只放一枚占位项，并且显式 value=""——真实 DOM 里没设值的 option
        // 取值等于它的文字，占位项会被必填门当成「选了一个事件」，提交出事件名为「加载中…」的死规则。
        function fillEventOptions() {
          var keep = String(eventSel.value || (event && event.id) || "");
          clear(eventSel);
          var evs = alertPoolEvents();
          if (event && !evs.some(function (e) { return e.id === event.id; })) {   // 从事件铃铛进来的那一个：不在当前窗口也先列上
            var opt0 = el("option", null, countryLabel(event.country) + " · " + eventTitle(event));
            opt0.value = event.id;
            eventSel.appendChild(opt0);
          }
          evs.forEach(function (e) {
            var o = el("option", null, countryLabel(e.country) + " · " + eventTitle(e) + " · " + fmtTime(e.scheduledAt));
            o.value = e.id;
            eventSel.appendChild(o);
          });
          if (eventSel.children.length) {
            var picked = null;
            for (var i = 0; i < eventSel.children.length; i++) if (eventSel.children[i].value === keep) picked = keep;
            eventSel.value = picked || eventSel.children[0].value;   // 保住用户已选的那一个；选的没了就落到第一项
          } else {
            var ph = el("option", null, S.snaps.calendar ? t("alertNoEvents") : t("loading"));
            ph.value = "";
            eventSel.appendChild(ph);
          }
        }
        fillEventOptions();
        S.ui.alertRefresh = function () { fillEventOptions(); sync(); };   // 日历帧到达后补填（见 afterData）；弹层关闭时清掉
        body.appendChild(row(t("alertEvent"), eventSel));
        var exchIn = el("input");
        exchIn.setAttribute("type", "text");
        exchIn.setAttribute("aria-label", t("alertExchange"));
        pkey(exchIn, "alert-exchange");
        exchIn.setAttribute("maxlength", "12");
        exchIn.style.width = "120px";
        body.appendChild(row(t("alertExchange"), exchIn));
        // 阈值 / 方向 / 提前分钟
        var threshold = el("input");
        threshold.setAttribute("type", "number");
        threshold.setAttribute("aria-label", t("alertThreshold"));
        pkey(threshold, "alert-threshold");
        threshold.style.width = "120px";
        var row0 = (instrumentId ? rowById(instrumentId) : null) || (assets.length ? assets[0] : null);   // 预选资产的现价做价格类阈值的缺省
        var priceDefault = row0 && row0.quote && finite(row0.quote.price) ? String(row0.quote.price) : "";
        threshold.value = priceDefault;
        var lastType = type.value;
        body.appendChild(row(t("alertThreshold"), threshold));
        var dir = el("select");
        dir.setAttribute("aria-label", t("alertDirection"));
        pkey(dir, "alert-dir");
        [["up", "dir_up"], ["down", "dir_down"], ["before-close", "dir_before-close"], ["before-open", "dir_before-open"]].forEach(function (pair) {
          var o = el("option", null, t(pair[1]));
          o.value = pair[0];
          dir.appendChild(o);
        });
        body.appendChild(row(t("alertDirection"), dir));
        var minutes = el("input");
        minutes.setAttribute("type", "number");
        minutes.setAttribute("aria-label", t("alertMinutes"));
        pkey(minutes, "alert-minutes");
        minutes.value = "15";
        minutes.style.width = "90px";
        body.appendChild(row(t("alertMinutes"), minutes));
        // 可选项
        var cd = el("input");
        cd.setAttribute("type", "number");
        cd.setAttribute("aria-label", t("alertCooldownMin"));
        pkey(cd, "alert-form-cooldown");   // 预警页也有冷却输入：弹层在页面之上，两处同页并存，键要分开
        // 留空＝不落 cooldownMin 键、跟随当前默认冷却（契约 §4 alert.create；写了键的规则不再跟随默认）
        cd.setAttribute("placeholder", tf("alertCooldownPh", dCooldown));
        cd.style.width = "90px";
        body.appendChild(row(t("alertCooldownMin"), cd));
        var winIn = el("input");
        winIn.setAttribute("type", "number");
        winIn.setAttribute("aria-label", t("alertWindowSamples"));
        pkey(winIn, "alert-window");
        winIn.value = "20";
        winIn.style.width = "90px";
        body.appendChild(row(t("alertWindowSamples"), winIn));
        var nameIn = el("input");
        nameIn.setAttribute("type", "text");
        nameIn.setAttribute("maxlength", "80");
        nameIn.setAttribute("placeholder", t("alertNamePh"));
        nameIn.setAttribute("aria-label", t("alertNamePh"));
        nameIn.setAttribute("data-pkey", "alert-name");
        body.appendChild(row(t("alertNamePh"), nameIn));
        var optRow = el("div", "flex wrap");
        var oneShot = el("input");
        oneShot.setAttribute("type", "checkbox");
        oneShot.setAttribute("aria-label", t("alertOneShot"));
        pkey(oneShot, "alert-oneshot");
        optRow.appendChild(oneShot);
        optRow.appendChild(el("label", "small", t("alertOneShot")));
        var reqOpen = el("input");
        reqOpen.setAttribute("type", "checkbox");
        reqOpen.setAttribute("aria-label", t("alertRequireOpen"));
        pkey(reqOpen, "alert-require-open");
        optRow.appendChild(reqOpen);
        optRow.appendChild(el("label", "small", t("alertRequireOpen")));
        body.appendChild(optRow);
        var hint = el("div", "small muted");
        var actions = el("div", "form-row");
        {   // 「预警默认关闭」只在预警确实没开时显示（开着时还写这句与开关自相矛盾）
          var aOff0 = S.snaps.alerts && S.snaps.alerts.data && S.snaps.alerts.data.settings;
          if (!(aOff0 && aOff0.enabled)) actions.appendChild(el("span", "small muted", t("alertOffNote")));
        }
        actions.appendChild(el("div", "grow"));
        var ok = el("button", "primary", t("alertCreate"));
        ok.setAttribute("type", "button");
        pkey(ok, "alert-submit");
        actions.appendChild(ok);
        body.appendChild(hint);
        body.appendChild(actions);
        // 按类型切换字段可见性：必填项缺哪项就禁用提交并说明
        function needDir(tp) { return tp === "pct_change" || tp === "period_high_low" || tp === "trading_clock"; }
        function needMinutes(tp) { return tp === "calendar_before" || tp === "trading_clock"; }
        function dirOptions(tp) {
          if (tp === "trading_clock") return [["before-close", "dir_before-close"], ["before-open", "dir_before-open"]];
          return [["up", "dir_up"], ["down", "dir_down"]];
        }
        function sync() {
          var tp = type.value;
          // 阈值缺省随类型走：价格类预填现价；百分比／波动类不预填（拿现价当百分比会配出永远不触发的规则）
          var priceLike = tp.indexOf("price_") === 0 || tp === "period_high_low";
          if (tp !== lastType) {
            threshold.value = priceLike ? priceDefault : "";
            threshold.setAttribute("placeholder", priceLike ? "" : "%");
            lastType = tp;
          }
          assetSel.parentNode.classList.toggle("hidden", !(tp.indexOf("price_") === 0 || tp === "pct_change" || tp === "short_volatility" || tp === "period_high_low"));
          eventSel.parentNode.classList.toggle("hidden", tp !== "calendar_before");
          exchIn.parentNode.classList.toggle("hidden", tp !== "trading_clock");
          threshold.parentNode.classList.toggle("hidden", needMinutes(tp));
          dir.parentNode.classList.toggle("hidden", !needDir(tp));
          minutes.parentNode.classList.toggle("hidden", !needMinutes(tp));
          if (needDir(tp)) {
            clear(dir);   // 方向选项随类型重建：pct/period 用 up|down，trading_clock 只用 before-close|before-open
            dirOptions(tp).forEach(function (pair) {
              var o = el("option", null, t(pair[1]));
              o.value = pair[0];
              dir.appendChild(o);
            });
            if (dir.children.length) dir.value = dir.children[0].value;   // 重建后选中首项
          }
          var miss = missing();
          hint.textContent = miss.join("；");
          ok.disabled = busy || miss.length > 0;
          ok.title = miss.length ? miss[0] : "";
        }
        function missing() {
          var tp = type.value;
          var out = [];
          if (tp.indexOf("price_") === 0 || tp === "pct_change" || tp === "short_volatility" || tp === "period_high_low") {
            if (!assetSel.value) out.push(t("alertNeedAsset"));
            var v = Number(threshold.value);
            if (!(isFinite(v) && String(threshold.value).trim() !== "")) out.push(t("alertNeedThreshold"));
          }
          if (tp === "calendar_before") {
            // 选中的必须是日历里真有的事件（或从铃铛进来的那一个）：清单没到 / 窗口内没有 / 没选，各说各的
            var evs = alertPoolEvents();
            var pickedEvent = String(eventSel.value || "");
            if (!pickedEvent) out.push(!S.snaps.calendar ? t("alertEventsLoading") : evs.length ? t("alertNeedEvent") : t("alertNoEvents"));
            else if (!(event && event.id === pickedEvent) && !evs.some(function (e) { return e.id === pickedEvent; })) out.push(t("alertNeedEvent"));
            var m = Number(minutes.value);
            if (!(Number.isInteger(m) && m >= 1 && m <= 1440)) out.push(t("alertNeedMinutes"));
          }
          if (tp === "trading_clock") {
            if (!/^[A-Za-z0-9]{1,12}$/.test(exchIn.value.trim())) out.push(t("alertNeedExchange"));
            var m2 = Number(minutes.value);
            if (!(Number.isInteger(m2) && m2 >= 1 && m2 <= 1440)) out.push(t("alertNeedMinutes"));
          }
          if (needDir(tp) && !dir.value) out.push(t("alertNeedDir"));
          if (String(cd.value).trim() !== "" && !(Number.isInteger(Number(cd.value)) && Number(cd.value) >= 0 && Number(cd.value) <= 1440)) out.push(t("alertNeedCooldown"));
          return out;
        }
        type.addEventListener("change", sync);
        [assetSel, eventSel, threshold, dir, minutes, exchIn, cd].forEach(function (c) { c.addEventListener("change", sync); });
        var busy = false;   // 提交在途：建规则不幂等，双击不得建出两条
        ok.addEventListener("click", function () {
          if (busy || missing().length) return;
          busy = true;
          ok.disabled = true;
          var tp = type.value;
          var input = { action: "alert.create", type: tp, threshold: Number(threshold.value) };
          if (tp.indexOf("price_") === 0 || tp === "pct_change" || tp === "short_volatility" || tp === "period_high_low") {
            input.instrumentId = assetSel.value;
          }
          if (tp === "calendar_before") {
            input.eventId = eventSel.value;
            input.threshold = Math.max(1, Math.min(1440, Math.round(Number(minutes.value) || 15)));   // 提前量（分钟，默认 15）
          }
          if (tp === "trading_clock") {
            input.exchange = exchIn.value.trim().toUpperCase();
            input.direction = dir.value;
            input.threshold = Math.max(1, Math.min(1440, Math.round(Number(minutes.value) || 15)));
          }
          if (needDir(tp) && tp !== "trading_clock") input.direction = dir.value;
          var cdRaw = String(cd.value).trim();
          if (cdRaw !== "") input.cooldownMin = Number(cdRaw);   // 只有用户填了才落键：没填＝跟随当前默认冷却，改默认对它即时生效
          var winV = Math.round(Number(winIn.value));
          if (isFinite(winV) && winV >= 3 && winV <= 240) input.windowSamples = winV;
          if (oneShot.checked) input.oneShot = true;
          if (reqOpen.checked) input.requireMarketOpen = true;
          var nm = (nameIn.value || "").trim();
          if (nm) input.title = nm.slice(0, 80);
          void doAction(input).then(function (res) {
            busy = false;
            if (res && res.ok) { closeOverlays(); showToast(t("alertCreated")); gotoPage("alerts"); }
            else { ok.disabled = missing().length > 0; showToast(t("alertCreateFail")); }   // 失败：表单原值保留（弹层未关），按钮恢复
          });
        });
        if (event && types.indexOf("calendar_before") >= 0) type.value = "calendar_before";   // 从事件铃铛进来：类型落在事件预警上
        sync();
        openDialog(t("alertTitle"), body);
      }

      /* ---------- 自选导入 / 导出（预览 token 5 分钟；token-expired 提示重新预览 —— G/R22） ---------- */
      function openImportDialog() {
        var body = el("div");
        var ta = el("textarea");
        ta.setAttribute("placeholder", t("importPh"));
        ta.setAttribute("aria-label", t("importTitle"));
        ta.setAttribute("data-pkey", "import-json");
        ta.value = S.importDraft.json || "";
        body.appendChild(ta);
        var summary = el("div", "small muted");
        summary.style.margin = "8px 0";
        body.appendChild(summary);
        var actions = el("div", "flex");
        actions.appendChild(el("div", "grow"));
        var preview = el("button", "outline", t("importPreview"));
        preview.setAttribute("type", "button");
        pkey(preview, "import-preview");
        var confirm = el("button", "primary", t("importConfirm"));
        confirm.setAttribute("type", "button");
        pkey(confirm, "import-confirm");
        disableWithReason(confirm, t("importNeedPreview"), "import-confirm");   // 预览通过前不可确认，原因可被读屏读到
        preview.addEventListener("click", function () {
          var json = ta.value || "";
          void callTool("market_action", { action: "watch.import.preview", json: json.slice(0, 64 * 1024) }).then(function (raw) {
            var res = parseRes(raw);
            if (!res || res.ok === false) {
              summary.textContent = res && res.error ? errText(res.error) : t("importBad");
              S.importDraft = { json: json, token: null, summary: null };
              disableWithReason(confirm, t("importNeedPreview"), "import-confirm");
              return;
            }
            var s = res.data && res.data.summary ? res.data.summary : {};
            var counts = {
              unknown: Array.isArray(s.unknownIds) ? s.unknownIds.length : (s.unknownIds || 0),   // 挂载回数组；夹具可能给数字
              rejected: Array.isArray(s.rejected) ? s.rejected.length : (s.rejected || 0),
            };
            summary.textContent = tf("importSummary", s.items || 0, s.highFreq || 0, s.groups || 0, counts.unknown, counts.rejected);
            if (Array.isArray(s.unknownIds) && s.unknownIds.length) {
              summary.appendChild(el("div", "tiny warn", t("importUnknown") + ": " + s.unknownIds.join(", ")));
            }
            if (Array.isArray(s.rejected) && s.rejected.length) {
              summary.appendChild(el("div", "tiny warn", t("importRejected") + ": " + s.rejected.join(", ")));
            }
            S.importDraft = { json: json, token: res.data ? res.data.token : null, summary: s };
            if (S.importDraft.token) enableNoReason(confirm);
            else disableWithReason(confirm, t("importNeedPreview"), "import-confirm");
          }).catch(function () {   // 桥被拒：与回执失败同一条降级——没有令牌就不能确认，摘要如实报通信失败
            summary.textContent = errText({ code: "bridge" });
            S.importDraft = { json: json, token: null, summary: null };
            disableWithReason(confirm, t("importNeedPreview"), "import-confirm");
          });
        });
        confirm.addEventListener("click", function () {
          var snap = S.snaps.watch;
          var rev = snap && snap.data ? snap.data.revision : 0;
          void doAction({
            action: "watch.import.confirm",
            token: S.importDraft.token,
            expectedRevision: finite(rev) ? rev : 0
          }).then(function (res) {
            if (res && res.ok) {
              S.importDraft = { json: "", token: null, summary: null };
              closeOverlays();
              showToast(t("importDone"));
            } else if (res && res.error && res.error.code === "invalid-input" && res.error.detail === "token-expired") {
              showToast(t("importTokenExpired"));
              S.importDraft = { json: ta.value || "", token: null, summary: null };
              disableWithReason(confirm, t("importTokenExpired"), "import-confirm");   // 令牌 5 分钟过期：提示重新预览
            }
          });
        });
        actions.appendChild(preview);
        actions.appendChild(confirm);
        body.appendChild(actions);
        openDialog(t("importTitle"), body);
      }
      function exportWatch() {
        void callTool("market_action", { action: "watch.export" }).then(function (raw) {
          var res = parseRes(raw);
          if (!res || res.ok === false || !res.data || !res.data.json) {
            showToast(t("exportEmpty"));
            return;
          }
          // 结果以文本框展示可复制（G）；downloadFile 作为既有便捷出口保留
          var body = el("div");
          var ta = el("textarea");
          ta.setAttribute("aria-label", t("exportTitle"));
          ta.setAttribute("data-pkey", "export-json");
          ta.value = res.data.json;
          body.appendChild(ta);
          var acts = el("div", "flex");
          acts.appendChild(el("span", "small muted", "rev " + (finite(res.data.revision) ? res.data.revision : "—")));
          acts.appendChild(el("div", "grow"));
          var copy = el("button", "outline", t("copyBtn"));
          copy.setAttribute("type", "button");
          pkey(copy, "export-copy");
          copy.addEventListener("click", function () {
            ta.focus();
            if (ta.setSelectionRange) ta.setSelectionRange(0, ta.value.length);
            var done = false;
            try { done = document.execCommand && document.execCommand("copy"); } catch (e) { done = false; }
            showToast(done ? t("copied") : t("exportDone"));
          });
          acts.appendChild(copy);
          body.appendChild(acts);
          openDialog(t("exportTitle"), body);
          if (window.zcode && typeof window.zcode.downloadFile === "function") {
            window.zcode.downloadFile({ name: "raxbox-market-watch.json", content: res.data.json, mediaType: "application/json" });
          }
        }).catch(function () {   // 桥被拒：如实提示，不静默无反应
          showToast(errText({ code: "bridge" }));
        });
      }

      /* ---------- 自选管理工具条（进入「管理」才出现；默认浏览态无常驻管理控件） ---------- */
      function manageTools() {
        var box = el("span", "row-manage");
        var done = el("button", null, t("manageDone"));
        done.setAttribute("type", "button");
        pkey(done, "manage-done");
        done.addEventListener("click", function () { S.watch.manage = false; S.watch.selected = {}; render(); });
        box.appendChild(done);
        // 批量编辑入口（PRODUCT §A「批量编辑」／R22 多选）：勾选行或「全选」→「批量操作」菜单
        var pickedIds = selectedIds();
        var pickable = currentRows() || [];
        var allOn = pickable.length > 0 && pickable.every(function (r) { return !!S.watch.selected[r.instrumentId]; });
        var selAll = el("button", null, allOn ? t("selectNone") : t("selectAll"));
        selAll.setAttribute("type", "button");
        selAll.setAttribute("data-tool", "select-all");
        selAll.setAttribute("data-pkey", "select-all");
        if (!pickable.length) disableWithReason(selAll, t("watchEmpty"), "select-all");
        else selAll.addEventListener("click", function () {
          S.watch.selected = {};
          if (!allOn) pickable.forEach(function (r) { S.watch.selected[r.instrumentId] = true; });
          render();
        });
        box.appendChild(selAll);
        var batch = el("button", null, pickedIds.length ? tf("batchMenuN", pickedIds.length) : t("batchSelect"));
        batch.setAttribute("type", "button");
        batch.setAttribute("data-tool", "batch");
        batch.setAttribute("data-pkey", "batch");
        batch.setAttribute("aria-haspopup", "menu");
        if (!pickedIds.length) disableWithReason(batch, t("batchNone"), "batch");
        else batch.addEventListener("click", function () { openBatchMenu(batch, pickedIds); });
        box.appendChild(batch);
        var ng = el("button", null, t("newGroup"));
        ng.setAttribute("type", "button");
        pkey(ng, "group-new");
        ng.addEventListener("click", openNewGroupDialog);
        box.appendChild(ng);
        // 当前分组的改名/删除（系统组 all 不可删；删除需确认 —— G）
        var gmeta = watchGroups().filter(function (g) { return g.id === S.watch.group; })[0] || null;
        if (gmeta && gmeta.id !== "all") {
          var rn = el("button", null, t("renameGroup"));
          rn.setAttribute("type", "button");
          pkey(rn, "group-rename");
          rn.addEventListener("click", function () { openRenameGroupDialog(gmeta); });
          box.appendChild(rn);
          var dg = el("button", null, t("deleteGroup"));
          dg.setAttribute("type", "button");
          pkey(dg, "group-delete");
          dg.addEventListener("click", function () { openDeleteGroupDialog(gmeta); });
          box.appendChild(dg);
        }
        var imp = el("button", null, t("importJson"));
        imp.setAttribute("type", "button");
        pkey(imp, "import-json");
        imp.addEventListener("click", openImportDialog);
        box.appendChild(imp);
        var exp = el("button", null, t("exportJson"));
        exp.setAttribute("type", "button");
        pkey(exp, "export-json");
        exp.addEventListener("click", exportWatch);
        box.appendChild(exp);
        return box;
      }
      // 已勾选且仍在当前列表里的资产（按列表顺序）；被别处移走的 id 自然失效
      function selectedIds() {
        var rows = currentRows() || [];
        return rows.map(function (r) { return r.instrumentId; }).filter(function (id) { return !!S.watch.selected[id]; });
      }
      // 批量操作菜单：不适用的项禁用并写明原因；可用项各自走挂载的原子批量动作 watch.batch（一次写入、revision 只 +1）
      function openBatchMenu(anchor, ids) {
        var byId = {};
        (currentRows() || []).forEach(function (r) { byId[r.instrumentId] = r; });
        var rows = ids.map(function (id) { return byId[id]; }).filter(Boolean);
        var hfMax = watchLimits().highFreqMax;
        var unpinned = rows.filter(function (r) { return !r.highFreq; }).length;
        var hfFull = !finite(hfMax) || watchHfCount() + unpinned > hfMax;
        var items = [
          { label: tf("removeSelectedN", ids.length), run: function () { confirmBatchRemove(ids); } }
        ];
        var groups = watchGroups().filter(function (g) { return g.id !== "all"; });
        items.push(groups.length
          ? { label: t("batchToGroup"), run: function () { openBatchGroupPicker(ids); } }
          : { label: t("batchToGroup"), disabled: true, reason: t("noGroups") });
        var grouped = rows.some(function (r) { return Array.isArray(r.groups) && r.groups.length > 0; });
        items.push({
          label: t("batchLeaveGroups"), disabled: !grouped, reason: t("batchNotInGroup"),
          run: function () { void runBatch({ op: "group.assign", groupId: null }, ids); }
        });
        items.push({
          label: t("batchHfOn"), disabled: unpinned === 0 || hfFull, reason: unpinned === 0 ? t("batchAllHf") : tf("hfMax", hfMax),
          run: function () { void runBatch({ op: "setHighFreq", pinned: true }, ids); }
        });
        var pinned = rows.some(function (r) { return r.highFreq; });
        items.push({
          label: t("batchHfOff"), disabled: !pinned, reason: t("batchNoneHf"),
          run: function () { void runBatch({ op: "setHighFreq", pinned: false }, ids); }
        });
        openMenu(anchor, items);
      }
      async function runBatch(op, ids) {
        var res = await doAction(Object.assign({ action: "watch.batch", instrumentIds: ids }, op));   // 失败提示由 doAction 统一出
        if (!res || res.ok === false) return;
        S.watch.selected = {};
        render();
        showToast(tf("batchDone", res.data && finite(res.data.affected) ? res.data.affected : ids.length));
      }
      // 批量移除要确认（一次动多项，误触代价高）；初始焦点放在「取消」上
      function confirmBatchRemove(ids) {
        var body = el("div");
        body.appendChild(el("div", "form-row", tf(ids.length === 1 ? "batchRemoveAskOne" : "batchRemoveAsk", ids.length)));
        var r = el("div", "form-row");
        r.appendChild(el("div", "grow"));
        var cancel = el("button", "outline", t("close"));
        cancel.setAttribute("type", "button");
        pkey(cancel, "confirm-cancel");
        cancel.addEventListener("click", closeOverlays);
        r.appendChild(cancel);
        var ok = el("button", "primary", t("confirmDelete"));
        ok.setAttribute("type", "button");
        pkey(ok, "confirm-ok");
        ok.addEventListener("click", function () { closeOverlays(); void runBatch({ op: "remove" }, ids); });
        r.appendChild(ok);
        body.appendChild(r);
        openDialog(t("removeSelected"), body);
        cancel.focus();
      }
      function openBatchGroupPicker(ids) {
        var body = el("div", "results");
        watchGroups().filter(function (g) { return g.id !== "all"; }).forEach(function (g) {
          var line = el("div", "form-row");
          var b = el("button", "grow", g.name != null ? nameOf(g.name, S.locale) : g.id);
          b.setAttribute("type", "button");
          pkey(b, "group-pick:" + g.id);
          b.style.textAlign = "left";
          b.addEventListener("click", function () { closeOverlays(); void runBatch({ op: "group.assign", groupId: g.id }, ids); });
          line.appendChild(b);
          body.appendChild(line);
        });
        openDialog(tf("pickGroupTitle", ids.length), body);
      }
      function openRenameGroupDialog(g) {
        var body = el("div");
        var r = el("div", "form-row");
        r.appendChild(el("span", "grow", t("groupName")));
        var input = el("input");
        input.setAttribute("data-pkey", "group-name");
        input.value = g.name != null ? nameOf(g.name, S.locale) : "";
        r.appendChild(input);
        var ok = el("button", "primary", t("groupRenamed"));
        ok.setAttribute("type", "button");
        pkey(ok, "group-ok");
        ok.addEventListener("click", function () {
          var name = (input.value || "").trim().slice(0, 18);
          if (!name) return;
          void doAction({ action: "watch.group.rename", groupId: g.id, name: name }).then(function (res) {
            if (res && res.ok) { closeOverlays(); showToast(t("groupRenamed")); }
          });
        });
        r.appendChild(ok);
        body.appendChild(r);
        openDialog(t("renameGroup"), body);
        input.focus();
      }
      function openDeleteGroupDialog(g) {
        var body = el("div");
        body.appendChild(el("div", "form-row", tf("groupDeleteAsk", g.name != null ? nameOf(g.name, S.locale) : g.id)));
        var r = el("div", "form-row");
        r.appendChild(el("div", "grow"));
        var cancel = el("button", "outline", t("close"));
        cancel.setAttribute("type", "button");
        pkey(cancel, "confirm-cancel");
        cancel.addEventListener("click", closeOverlays);
        r.appendChild(cancel);
        var ok = el("button", "primary", t("confirmDelete"));
        ok.setAttribute("type", "button");
        pkey(ok, "confirm-ok");
        ok.addEventListener("click", function () {
          void doAction({ action: "watch.group.delete", groupId: g.id }).then(function (res) {
            if (res && res.ok) { closeOverlays(); showToast(t("groupDeleted")); S.watch.group = "all"; render(); }
          });
        });
        r.appendChild(ok);
        body.appendChild(r);
        openDialog(t("deleteGroup"), body);
      }
      function openNewGroupDialog() {
        var body = el("div");
        var r = el("div", "form-row");
        r.appendChild(el("span", "grow", t("groupName")));
        var input = el("input");
        input.setAttribute("data-pkey", "group-name");
        r.appendChild(input);
        var ok = el("button", "primary", t("groupCreate"));
        ok.setAttribute("type", "button");
        pkey(ok, "group-ok");
        ok.addEventListener("click", function () {
          var name = (input.value || "").trim().slice(0, 18);
          if (!name) return;
          void doAction({ action: "watch.group.create", name: name }).then(function (res) {
            if (res && res.ok) { closeOverlays(); showToast(t("groupCreate")); }
          });
        });
        r.appendChild(ok);
        body.appendChild(r);
        openDialog(t("newGroup"), body);
        input.focus();
      }

      /* ---------- 次级页：设置 ---------- */
      function settingsVals() {
        var snap = S.snaps.settings;
        return snap && snap.data && snap.data.config ? snap.data.config : {};
      }
      /* 数据源中心的显示顺序：挂载按登记表顺序给（金十数据、同花顺金融数据排在末段），呈现顺序在这里调。
       * 2026-12-13 用户指定：金十数据排在腾讯财经前面；同花顺金融数据紧跟金十数据（原先垫底、在两个未准入源之后，
       * 用户反馈在设置项里找不到）。只挪点名的源，其余保持来料顺序——登记表以后新增源不用改这里。
       * ⚙ 面板的同名列表另有自己的顺序（05-market-settings 分片的 ZU_MKT_SOURCES：金十第一、同花顺第二）。 */
      var SETTINGS_SOURCE_MOVES = [["jin10", "tencent"], ["hithink", "tencent"]];
      function settingsProviders() {
        var snap = S.snaps.settings;
        var out = snap && snap.data && Array.isArray(snap.data.providers) ? snap.data.providers.slice() : [];
        SETTINGS_SOURCE_MOVES.forEach(function (mv) {
          var from = -1, before = -1;
          out.forEach(function (p, i) {
            if (!p) return;
            if (from < 0 && p.id === mv[0]) from = i;
            if (before < 0 && p.id === mv[1]) before = i;
          });
          if (from < 0 || before < 0 || from === before - 1) return;   // 缺任一端、或已紧挨在前面：不动
          var row = out.splice(from, 1)[0];
          before = -1;
          out.forEach(function (p, i) { if (before < 0 && p && p.id === mv[1]) before = i; });
          out.splice(before, 0, row);
        });
        return out;
      }
      function setRow(label, desc, ctl) {
        var r = el("div", "form-row");
        var left = el("div", "grow");
        left.appendChild(el("div", null, label));
        if (desc) left.appendChild(el("div", "small muted", desc));
        r.appendChild(left);
        r.appendChild(ctl);
        return r;
      }
      // run 省略＝只读展示的开关（通道未接通等）：不挂点击处理，配合 disableWithReason 写明原因——不留点了没反应的开关
      function makeSwitch(on, label, run, key) {
        var b = el("button", "switch" + (on ? " on" : ""));
        b.setAttribute("type", "button");
        b.setAttribute("role", "switch");
        b.setAttribute("aria-checked", on ? "true" : "false");
        b.setAttribute("aria-label", label);
        b.setAttribute("data-pkey", key);
        if (run) b.addEventListener("click", run);
        return b;
      }
      function renderSettings(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        var head = el("div", "flex");
        head.appendChild(el("h2", "grow", t("setTitle")));
        var diag = el("button", "outline", t("diagEntry") + " ›");
        diag.setAttribute("type", "button");
        pkey(diag, "set-diag");
        diag.addEventListener("click", function () { gotoSecondary("diagnostics"); });
        head.appendChild(diag);
        page.appendChild(head);
        var sSnap0 = S.snaps.settings;
        if (sSnap0 && sSnap0.data && sSnap0.data.corrupt === true) {
          var corruptNote = el("div", "banner");
          corruptNote.textContent = t("corruptNote");   // 配置损坏已按默认运行，如实提示（I）
          page.appendChild(corruptNote);
        }
        var vals = settingsVals();
        var off = S.module && S.module.enabled === false;
        // 显示与交互
        page.appendChild(el("h3", null, t("grpDisplay")));
        page.appendChild(setRow(t("setEnabled"), t("setEnabledD"),
          makeSwitch(!(off), t("setEnabled"), function () {
            void doAction({ action: "settings.update", values: { market_enabled: !!(off) } });
          }, "set-enabled")));
        // Chip 模式
        var chipModes = (S.snaps.settings && S.snaps.settings.data && S.snaps.settings.data.chipModes) || ["fixed", "compact", "detail", "hidden"];
        // multi（LF-101/LK-12，容量 3、溢出 +N）：挂载清单未带时视图补上，紧随 detail 之后；
        // 旧挂载收到 multi 会按非法枚举归一回 detail（LK-01 过渡行为），不整份重置
        if (chipModes.indexOf("multi") < 0) {
          var mi = chipModes.indexOf("detail");
          chipModes.splice(mi >= 0 ? mi + 1 : chipModes.length, 0, "multi");
        }
        var sel1 = el("select");
        sel1.setAttribute("aria-label", t("setChipMode"));
        pkey(sel1, "set-chip-mode");
        chipModes.forEach(function (m) {
          var o = el("option", null, t("chip_" + m) !== "chip_" + m ? t("chip_" + m) : m);
          o.value = m;
          if (vals.market_chip_mode === m) o.selected = true;
          sel1.appendChild(o);
        });
        sel1.addEventListener("change", function () {
          void doAction({ action: "settings.update", values: { market_chip_mode: sel1.value } });
        });
        page.appendChild(setRow(t("setChipMode"), null, sel1));
        // Chip 启用开关 + 芯片品种（芯片设置四档与品种，I）
        page.appendChild(setRow(t("chipEnable"), null,
          makeSwitch(vals.market_chip_enabled !== false, t("chipEnable"), function () {
            void doAction({ action: "settings.update", values: { market_chip_enabled: !(vals.market_chip_enabled !== false) } });
          }, "set-chip-enabled")));
        var chipSel = el("select");
        chipSel.setAttribute("aria-label", t("setChipAsset"));
        pkey(chipSel, "set-chip-asset");
        var chipIds = [];
        var named = {};
        // 选项与浮层面板同一条来源：挂载在 settings 快照里给好的 chipChoices（自选顺序＋当前品种；name 是双语名、symbol 是代码）。
        // 不从自选页的快照推——设置页不拉自选分节（没进过自选页就没有它），而自选页上次回的还是筛选、排序后的子集：
        // 2026-12-12 真机上这里只剩当前品种一项，浮层面板却列着整个自选。
        var choices0 = sSnap0 && sSnap0.data && Array.isArray(sSnap0.data.chipChoices) ? sSnap0.data.chipChoices : null;
        if (choices0) {
          choices0.forEach(function (c) {
            if (!c || typeof c.id !== "string" || !c.id || named[c.id]) return;
            named[c.id] = { name: c.name, symbol: c.symbol };
            chipIds.push(c.id);
          });
        } else {
          // 旧挂载（settings 快照里还没有 chipChoices）：沿用旧的推导——自选页的行，叫不出名字的到行情列表里找
          var wRows0 = S.snaps.watch && S.snaps.watch.data && Array.isArray(S.snaps.watch.data.items) ? S.snaps.watch.data.items : [];
          var mRows0 = S.snaps.market && S.snaps.market.data && Array.isArray(S.snaps.market.data.items) ? S.snaps.market.data.items : [];
          wRows0.forEach(function (r) { named[r.instrumentId] = r; });
          mRows0.forEach(function (r) { if (!named[r.instrumentId]) named[r.instrumentId] = r; });
          wRows0.forEach(function (r) { chipIds.push(r.instrumentId); });
        }
        if (vals.market_chip_instrument && chipIds.indexOf(vals.market_chip_instrument) < 0) chipIds.unshift(vals.market_chip_instrument);
        // 选项写资产名（＋代码），不写内部 id；叫不出名字（不在任何已加载列表里）才如实显示 id
        chipIds.forEach(function (cid) {
          var nr = named[cid], nl = nr ? rowLabel(nr) : "";
          var o = el("option", null, nl ? nl + (nr.symbol && nr.symbol !== nl ? " " + nr.symbol : "") : cid);
          o.value = cid;
          if (vals.market_chip_instrument === cid) o.selected = true;
          chipSel.appendChild(o);
        });
        chipSel.addEventListener("change", function () {
          void doAction({ action: "settings.update", values: { market_chip_instrument: chipSel.value } });
        });
        page.appendChild(setRow(t("setChipAsset"), null, chipSel));
        // 芯片模板（LF-101）：≤120；白名单外的 {…} 片段保存时删除——输入时即预览将删除的片段（与挂载归一同口径）
        var tplIn = el("input");
        tplIn.setAttribute("type", "text");
        tplIn.setAttribute("maxlength", "120");
        tplIn.setAttribute("placeholder", "{name} {price} {changePercent}");
        tplIn.setAttribute("aria-label", t("setChipTemplate"));
        tplIn.setAttribute("spellcheck", "false");
        pkey(tplIn, "set-chip-template");
        tplIn.style.width = "260px";
        tplIn.value = String(vals.market_chip_template == null ? "" : vals.market_chip_template);
        var tplNote = el("div", "small muted");
        tplNote.hidden = true;
        tplNote.style.flexBasis = "100%";
        tplIn.addEventListener("input", function () {
          var dropped = chipTplDropped(tplIn.value);
          tplNote.hidden = !dropped.length;
          tplNote.textContent = dropped.length ? tf("chipTplDrop", dropped.join(" ")) : "";
        });
        tplIn.addEventListener("change", function () {
          void doAction({ action: "settings.update", values: { market_chip_template: chipTplSanitize(tplIn.value) } });
        });
        var tplRow = setRow(t("setChipTemplate"), t("setChipTemplateD"), tplIn);
        tplRow.appendChild(tplNote);
        page.appendChild(tplRow);
        // 芯片持仓盈亏摘要开关（LF-104）：隐私开时金额本就遮蔽——开关禁用并带原因，不留点了没反应的档
        var pnlOn = vals.market_chip_portfolio_summary === true;
        var pnlSw = makeSwitch(pnlOn, t("setPnlSummary"), function () {
          void doAction({ action: "settings.update", values: { market_chip_portfolio_summary: !pnlOn } });
        }, "set-pnl-summary");
        if (privacyOn()) disableWithReason(pnlSw, t("pnlPrivacyLock"), "set-pnl-summary");
        page.appendChild(setRow(t("setPnlSummary"), null, pnlSw));
        // 涨跌配色（回执驱动：等快照回读才切 UI）；neutral（LF-103）＝涨跌不着色、热力图中性梯度
        var colorCtl = el("span", "flex");
        [["cn", t("colorCn")], ["intl", t("colorIntl")], ["neutral", t("colorNeutral")]].forEach(function (pair) {
          var b = el("button", pair[0] === S.colorMode ? "sel" : "", pair[1]);
          b.setAttribute("type", "button");
          b.setAttribute("aria-pressed", S.colorMode === pair[0] ? "true" : "false");
          pkey(b, "set-color:" + pair[0]);
          b.addEventListener("click", function () {
            void doAction({ action: "settings.update", values: { market_color_mode: pair[0] } });
          });
          colorCtl.appendChild(b);
        });
        page.appendChild(setRow(t("setColor"), null, colorCtl));
        // 刷新间隔
        var num = el("input");
        num.setAttribute("type", "number");
        num.setAttribute("aria-label", t("setRefresh"));
        pkey(num, "set-refresh");
        num.style.width = "90px";
        num.value = String(finite(vals.market_refresh_base_seconds) ? vals.market_refresh_base_seconds : 30);
        num.addEventListener("change", function () {
          var v = Math.max(30, Math.min(120, Math.round(Number(num.value) || 30)));
          void doAction({ action: "settings.update", values: { market_refresh_base_seconds: v } });
        });
        page.appendChild(setRow(t("setRefresh"), t("setRefreshD"), num));
        // 数据源中心
        page.appendChild(el("h3", null, t("grpSources")));
        var provs = settingsProviders();
        if (!provs.length) {
          // 设置分节失败 → 显示原因；没失败才是加载中（不留永远的「加载中…」）
          var sErr = S.snaps.settings;
          page.appendChild(el("div", "empty", sErr && sErr.ok === false && sErr.error ? errText(sErr.error) : t("loading")));
        }
        provs.forEach(function (p) {
          page.appendChild(providerRow(p));
        });
        // 预警
        page.appendChild(el("h3", null, t("grpAlertsSet")));
        var a = S.snaps.alerts && S.snaps.alerts.data && S.snaps.alerts.data.settings
          ? S.snaps.alerts.data.settings : null;
        page.appendChild(setRow(t("setAlertOn"), a && a.enabled ? "" : t("alertOffNote"),   // 开着时不再写「默认关闭」
          makeSwitch(!!(a && a.enabled), t("setAlertOn"), function () {
            void doAction({ action: "alert.settings", enabled: !(a && a.enabled) });
          }, "set-alert-on")));
        var qIn = el("input");
        qIn.setAttribute("aria-label", t("setQuiet"));
        pkey(qIn, "set-quiet");
        qIn.style.width = "90px";
        qIn.value = a ? (a.quietStart || "—") + " – " + (a.quietEnd || "—") : "—";
        qIn.setAttribute("readonly", "");
        page.appendChild(setRow(t("setQuiet"), null, qIn));
        var cdIn = el("input");
        cdIn.setAttribute("type", "number");
        cdIn.setAttribute("aria-label", t("setCooldown"));
        pkey(cdIn, "set-cooldown");
        cdIn.style.width = "80px";
        cdIn.value = a && finite(a.defaultCooldownMin) ? String(a.defaultCooldownMin) : "";
        cdIn.addEventListener("change", function () {
          var v = Math.max(1, Math.min(1440, Math.round(Number(cdIn.value) || 15)));
          void doAction({ action: "alert.settings", defaultCooldownMin: v });
        });
        page.appendChild(setRow(t("setCooldown"), null, cdIn));
        // 维护
        page.appendChild(el("h3", null, t("grpDanger")));
        var resetCtl = el("span", "flex wrap");
        var chk = el("input");
        chk.setAttribute("type", "checkbox");
        chk.checked = S.confirmReset;
        chk.setAttribute("aria-label", t("resetConfirm"));
        pkey(chk, "set-reset-confirm");
        chk.addEventListener("change", function () { S.confirmReset = !!chk.checked; render(); });
        resetCtl.appendChild(chk);
        var lbl = el("label", "small muted", t("resetConfirm"));
        lbl.setAttribute("for", chk.getAttribute("aria-label"));
        resetCtl.appendChild(lbl);
        var resetBtn = el("button", "outline", t("setReset"));
        resetBtn.setAttribute("type", "button");
        pkey(resetBtn, "set-reset");
        if (!S.confirmReset) disableWithReason(resetBtn, t("resetNeed"), "reset");
        else resetBtn.addEventListener("click", function () {
          void doAction({ action: "settings.reset", confirm: true }).then(function (res) {
            if (res && res.ok) showToast(t("saved"));
          });
        });
        resetCtl.appendChild(resetBtn);
        page.appendChild(setRow(t("setReset"), null, resetCtl));
        var cacheCtl = el("span", "flex");
        var cchk = el("input");
        cchk.setAttribute("type", "checkbox");
        cchk.checked = S.confirmCacheKeepGood;
        cchk.setAttribute("aria-label", t("cacheConfirm"));
        pkey(cchk, "set-cache-confirm");
        cchk.addEventListener("change", function () { S.confirmCacheKeepGood = !!cchk.checked; render(); });
        cacheCtl.appendChild(cchk);
        cacheCtl.appendChild(el("label", "small muted", t("cacheConfirm")));
        var cbtn = el("button", "outline", t("setCache"));
        cbtn.setAttribute("type", "button");
        pkey(cbtn, "set-cache");
        cbtn.addEventListener("click", function () {
          void doAction({ action: "cache.clear", confirm: true }).then(function (res) {
            if (res && res.ok) showToast(t("cacheCleared"));
          });
        });
        cacheCtl.appendChild(cbtn);
        page.appendChild(setRow(t("setCache"), null, cacheCtl));
        // 自定义资产列表与移除（I）
        var sData = S.snaps.settings && S.snaps.settings.data;
        var customs = sData && Array.isArray(sData.customInstruments) ? sData.customInstruments : [];
        if (customs.length) {
          page.appendChild(el("h3", null, t("customList") + " · " + customs.length));
          customs.forEach(function (ci) {
            var r = el("div", "form-row");
            r.appendChild(el("span", "grow", nameOf(ci.name, S.locale) || ci.id));
            r.appendChild(el("span", "small muted mono", (ci.providerIds || []).join("/")));
            var rm = el("button", "outline", t("customRemove"));
            rm.setAttribute("type", "button");
            rm.setAttribute("data-tool", "custom-remove");
            rm.setAttribute("data-custom-id", ci.id || "");
            pkey(rm, "custom-remove:" + (ci.id || ""));
            rm.addEventListener("click", function () {
              void doAction({ action: "instrument.custom.remove", id: ci.id });
            });
            r.appendChild(rm);
            page.appendChild(r);
          });
        }
        var legacy = S.snaps.settings && S.snaps.settings.data && S.snaps.settings.data.legacy;
        if (legacy && (legacy.configPresent || legacy.credentialPresent)) {
          page.appendChild(el("div", "small muted", t("legacyNote")));
        }
        content.appendChild(page);
        S.settingsRef = page;
      }
      function rightsText(code) {   // 分类码 → 人话；词典没收录的码照原样显示（新分类上线不至于露出空位）
        var c = code || "unknown", k = "rights_" + c;
        return t(k) !== k ? t(k) : c;
      }
      function capText(code) {   // 能力码 → 人话（同 rightsText：词典没收录的码照原样显示，新能力上线不至于露出空位）
        var k = "cap_" + code;
        return t(k) !== k ? t(k) : String(code);
      }
      /* 凭据形状门：与 ⚙ 面板（05-market-settings 分片）、挂载 credential.set／凭据请求文件、主进程域 market-credential-write
       * 同一口径。2026-12-13 从 256 放宽到 4096：同花顺 API Key 是约 900 字符的 JWE（真机输入框里 930），旧上限让「保存」一直灰着。
       * 同日补字符门：首尾空白去掉后只含可见 ASCII（0x21–0x7E，无空格）——凭据要放进 HTTP 请求头，中文、全角、空格、换行
       * 发不出去；只查长度会把一段中文备注当凭据收下，之后每次请求都报含糊的「网络异常」。 */
      var CRED_TOKEN_MIN = 8, CRED_TOKEN_MAX = 4096;
      var CRED_TOKEN_RE = /^[\x21-\x7e]+$/;
      /* 需凭据的源的「如何设置」官方页：与 ⚙ 面板 05-market-settings 分片的 ZU_MKT_HELP_URLS 同表（两表一致由
       * [V4-CRED-HELP] 锁定），全写死——不读任何来自状态的地址；标题走词典 credHelp_<源>。 */
      var CRED_HELP_URLS = {
        jin10: "https://mcp.jin10.com/app/",   // 金十＝开放平台自助申请页
        hithink: "https://fuyao.aicubes.cn/admin/",   // 同花顺＝API Key 管理页
        tickflow: "https://tickflow.org/dashboard/keys/",   // TickFlow＝控制台的 API Key 管理页
        finnhub: "https://finnhub.io/dashboard",   // Finnhub＝控制台（API Key 在这里）
      };
      function providerRow(p) {
        var note = el("div", "small muted");
        var gate = p.gateReason;
        var active = !!p.enabled && p.registered !== false;
        if (gate) note.textContent = tf("provGate", t("gate_" + gate) !== "gate_" + gate ? t("gate_" + gate) : gate);
        else note.textContent = active ? t("provEnabled") : t("provOff");
        note.textContent += " · " + (p.consentRecorded === true ? t("consentOk") : t("consentNo"));   // 同意记录可读说明（I）
        note.textContent += " · " + t("attributionLabel") + " " + (p.attribution || sourceName(p.id)) +
          " · " + t("rightsLabel") + " " + rightsText(p.rights);
        // 启用开关（BLOCKED 禁用；未生效只说明原因，点了也以回执为准）——统一放标题行最右、与标题垂直居中（2026-12-17 用户令：
        // 带凭据的源开关原来跟在凭据行尾，折行后悬在 Token 行中间，看着像 Token 的一部分）
        var sw = makeSwitch(!!p.enabled, sourceName(p.id), function () {
          if (p.admission !== "APPROVED") return;
          void doAction({ action: "provider.set", providerId: p.id, enabled: !p.enabled });
        }, "provider-enabled:" + p.id);
        if (p.admission !== "APPROVED") {
          disableWithReason(sw, tf("provGate", t("gate_" + (gate || "admission")) !== "gate_" + (gate || "admission") ? t("gate_" + (gate || "admission")) : t("gate_admission")), "prov:" + p.id);
        }
        var left = el("div", "grow");
        var titleLine = el("div", "flex");
        titleLine.appendChild(el("div", "grow", sourceName(p.id)));
        titleLine.appendChild(sw);
        left.appendChild(titleLine);
        left.appendChild(note);
        // 能力标签
        if (Array.isArray(p.capabilities) && p.capabilities.length) {
          var caps = el("div");
          p.capabilities.slice(0, 6).forEach(function (c) {
            var b = el("span", "badge", capText(c));
            b.title = c;   // 悬停看原始能力码（对照诊断页与契约用）
            caps.appendChild(b);
          });
          left.appendChild(caps);
        }
        var row = el("div", "form-row");
        row.appendChild(left);
        // 凭据（credentialMode 非 none 才显示；只写不读，Token 不回显，只有 credentialSet 布尔 —— I）
        var credHint = null;   // 草稿不过关的原因直接写在这一行下面（灰色「保存」的原因只有悬停才看得到）
        if (p.credentialMode !== "none") {
          var cred = el("span", "flex");
          cred.appendChild(el("span", "tiny muted", p.credentialSet ? t("credSet") : t("credUnset")));
          var pw = el("input");
          pw.setAttribute("type", "password");
          pw.setAttribute("placeholder", t("credPh"));
          pw.setAttribute("aria-label", tf("credFor", sourceName(p.id)));
          pw.setAttribute("data-pkey", "cred:" + p.id);
          pw.style.width = "150px";
          if (S.credDraft[p.id]) pw.value = S.credDraft[p.id];
          pw.addEventListener("input", function () { S.credDraft[p.id] = pw.value; syncSave(); });
          cred.appendChild(pw);
          // 「如何设置」排在「保存」前面（2026-12-13 用户指定）；只开表里写死的官方页，链接经 openExternal（契约 §7.6）
          if (Object.prototype.hasOwnProperty.call(CRED_HELP_URLS, p.id)) {
            var helpB = el("button", null, t("credHelp"));
            helpB.setAttribute("type", "button");
            helpB.title = t("credHelp_" + p.id);
            pkey(helpB, "cred-help:" + p.id);
            (function (url) {
              helpB.addEventListener("click", function () {
                if (window.zcode && typeof window.zcode.openExternal === "function") window.zcode.openExternal({ href: url });
              });
            })(CRED_HELP_URLS[p.id]);
            cred.appendChild(helpB);
          }
          var saveB = el("button", null, t("credSave"));
          saveB.setAttribute("type", "button");
          pkey(saveB, "cred-save:" + p.id);
          // 长度门与字符门随输入走（V3 不变量：渲染时判一次会让按钮永远停在初始禁用态，必须 input 时重判）；首尾空白先去掉
          credHint = el("div", "small cred-hint");
          credHint.hidden = true;
          var syncSave = function () {
            var tok = (pw.value || "").trim();
            var lenOk = tok.length >= CRED_TOKEN_MIN && tok.length <= CRED_TOKEN_MAX;
            var why = !lenOk ? t("credLen") : CRED_TOKEN_RE.test(tok) ? "" : t("credChars");
            credHint.hidden = !tok || !why;   // 空草稿不写原因（每行刚渲染时输入框都是空的；「保存」照旧禁用）
            credHint.textContent = credHint.hidden ? "" : why;
            if (why) disableWithReason(saveB, why, "cred:" + p.id);
            else enableNoReason(saveB);
          };
          saveB.addEventListener("click", function () {
            // 上限是拒收线不是截断线（按钮平时跟着输入禁用；这里兜住输入框被程序化改值、没经过 input 事件的路径）
            var tok = (pw.value || "").trim();
            if (tok.length < CRED_TOKEN_MIN || tok.length > CRED_TOKEN_MAX) { showToast(t("credLen")); return; }
            if (!CRED_TOKEN_RE.test(tok)) { showToast(t("credChars")); return; }
            S.ui.providerBusy[p.id] = true;
            disableWithReason(saveB, t("credSaving"), "cred:" + p.id);
            void doAction({ action: "credential.set", providerId: p.id, token: tok }).then(function (res) {
              S.ui.providerBusy[p.id] = false;
              if (res && res.ok) { S.credDraft[p.id] = ""; showToast(t("credSaved")); }
              syncSave();
            });
          });
          syncSave();
          cred.appendChild(saveB);
          var clearB = el("button", null, t("credClear"));
          clearB.setAttribute("type", "button");
          pkey(clearB, "cred-clear:" + p.id);
          clearB.addEventListener("click", function () {
            void doAction({ action: "credential.clear", providerId: p.id }).then(function (res) {
              if (res && res.ok) showToast(t("credCleared"));
            });
          });
          cred.appendChild(clearB);
          row.appendChild(cred);
        }
        if (credHint) row.appendChild(credHint);
        return row;
      }
      function gotoSecondary(page) {
        S.page = page;
        closeOverlays();
        renderNav();
        render();
        refreshVisible();
        sendVisibility();
      }

      /* ---------- 次级页：诊断 ---------- */
      function renderDiagnostics(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        var head = el("div", "flex");
        head.appendChild(el("h2", "grow", t("diagTitle")));
        var back = el("button", "outline", t("backSettings"));
        back.setAttribute("type", "button");
        pkey(back, "diag-back");
        back.addEventListener("click", function () { gotoSecondary("settings"); });
        head.appendChild(back);
        page.appendChild(head);
        var snap = S.snaps.diagnostics;
        if (!snap || !snap.data) {
          page.appendChild(el("div", "empty", snap && snap.error ? errText(snap.error) : t("diagEmpty")));
          content.appendChild(page);
          return;
        }
        var d = snap.data;
        function kv(label, value) {
          var r = el("div", "form-row");
          r.appendChild(el("span", "grow", label));
          r.appendChild(el("span", "small muted num", String(value)));
          return r;
        }
        // 码 → 人话：词典没收录的码原样显示（与来源行的权限分类同一口径，契约 §7 规则 16）
        function codeText(prefix, code) { var k = prefix + String(code || "").replace(/-/g, "_"); return t(k) !== k ? t(k) : String(code || ""); }
        // 挂载诊断计数的键：固定码走词典；配置项的键（market_*）说成「配置项 ×」；其余原样
        function mountCountText(k) { var key = String(k); var word = codeText("dc_", key); return word !== key ? word : (key.indexOf("market_") === 0 ? tf("dcConfigKey", key) : key); }
        // 挂载的说明行：定式（module=／engine=／engine-dir=／triggers=／diag k×v）走词典，其余原样；
        // 与结构化行重复的（模块、引擎、挂载计数）在结构化字段存在时不再显示第二遍
        function noteText(n) {
          var m = /^module=([^ ]*)(?: reason=(.*))?$/.exec(n);
          if (m) return d.module ? "" : tf("noteModule", codeText("mst_", m[1]) + (m[2] ? " · " + codeText("mr_", m[2]) : ""));
          m = /^engine=([A-Za-z-]+)(?:\/([A-Za-z-]+))?(?: reason=(.*))?$/.exec(n);
          if (m) return d.engine ? "" : tf("noteEngine", m[2] ? codeText("role_", m[1]) + "／" + codeText("es_", m[2]) + (m[3] ? " · " + codeText("mr_", m[3]) : "") : codeText("es_", m[1]));
          m = /^engine-dir=(.+)$/.exec(n);
          if (m) return tf("noteEngineDir", codeText("mr_", m[1]));
          if (/^engine-load-failed\b/.test(n)) return t("noteEngineLoadFailed");
          m = /^triggers=(.*)$/.exec(n);
          if (m) return tf("noteTriggers", m[1] ? m[1].split(",").map(function (x) { return codeText("trg_", x); }).join(isZh(S.locale) ? "、" : ", ") : t("trg_none"));
          m = /^diag (\S+)×(\d+)$/.exec(n);
          if (m) return d.counts ? "" : tf("noteDiag", mountCountText(m[1]) + "×" + m[2]);
          return codeText("note_", n);
        }
        var mod = d.module || {};
        page.appendChild(kv(t("diagModule"), codeText("mst_", mod.state || "—") + (mod.reason ? " · " + codeText("mr_", mod.reason) : "")));
        var eng = d.engine || {};
        var engVerdict = eng.role === "none" ? verdictText(eng.reason) : "";   // 环境结论：不写「启动失败 · 代际 0」，那像一次没起成（main 957 移植）
        page.appendChild(kv(t("diagEngine"), codeText("role_", eng.role || "none") + " · " + (engVerdict ||
          codeText("es_", eng.status || "—") +
          (finite(eng.generation) ? " · " + t("gen") + " " + eng.generation : "")) + (eng.reason ? " · " + codeText("mr_", eng.reason) : "")));
        if (d.health) {
          var h = d.health;
          var routes = h.routes || {};
          var routeKeys = Object.keys(routes);
          routeKeys.forEach(function (k) {   // 一个能力一行：能力名与数据源名都走词典
            page.appendChild(kv(t("diagRoutes") + " · " + capText(k), (Array.isArray(routes[k]) ? routes[k] : []).map(sourceName).join(" / ")));
          });
          (Array.isArray(h.providers) ? h.providers : []).forEach(function (p) {
            var c = p.circuit || {}, b = p.budget || {};
            var line = el("div", "form-row");
            var left = el("div", "grow");
            left.appendChild(el("div", null, sourceName(p.id)));
            left.appendChild(el("div", "small muted",
              (p.admission === "APPROVED" ? t("provAdmission") : t("provBlocked")) +
              (p.gateReason ? " · " + gateText(p.gateReason) : "")));
            line.appendChild(left);
            var circuitText = t("circuit") + " " + circuitStateText(c.state);
            if (c.state === "open" && finite(c.openUntil)) circuitText += " " + tf("openUntil", fmtTime(c.openUntil));   // 熔断打开至 …（I）
            circuitText += " · " + t("budget") + " " + (finite(b.used) ? b.used : "—") + "/" + (finite(b.limit) ? b.limit : "—");
            line.appendChild(el("span", "small muted num", circuitText));
            var probe = el("button", "outline", t("probeBtn"));
            probe.setAttribute("type", "button");
            probe.setAttribute("data-probe-btn", "1");
            pkey(probe, "probe:" + p.id);
            if (p.admission !== "APPROVED") {
              probe.disabled = true;
              probe.removeAttribute("data-probe-btn");   // BLOCKED 源不参与冷却倒计时
              probe.title = t("probeBlocked");
            } else {
              var probeRem = probeRemainSec(p.id);   // 冷却中：禁用并直接写倒计时（不等下一秒的 tick）
              if (probeRem > 0) { probe.disabled = true; probe.setAttribute("data-probe-cd", "1"); probe.textContent = tf("probeCool", probeRem); }
              probe.addEventListener("click", function () {
                if (probe.disabled) return;   // 冷却中的按钮不重复发探测
                probe.disabled = true;
                probe.setAttribute("data-probe-cd", "1");
                S.probeUntil[p.id] = Date.now() + PROBE_COOLDOWN_MS;   // 60 秒用户显式冷却，按源记（契约 §4 probe）
                updateProbeLabels();
                void callTool("market_action", { action: "probe", providerId: p.id, capability: "quote.latest" }).then(function (raw) {
                  var res = parseRes(raw);
                  showToast(res && res.ok ? t("probeOk") : (res && res.error ? errText(res.error) : t("probeFail")));
                }).catch(function () {   // 桥被拒：同样给回执提示（冷却照常，由倒计时恢复）
                  showToast(errText({ code: "bridge" }));
                });
              });
            }
            line.appendChild(probe);
            page.appendChild(line);
          });
          var cnt = h.counters || {};
          page.appendChild(kv(t("diagCounters"),
            t("cnt_queries") + " " + (finite(cnt.queries) ? cnt.queries : "—") +
            " · " + t("cnt_upstream") + " " + (finite(cnt.upstreamRequests) ? cnt.upstreamRequests : "—") +
            " · " + t("cnt_cache") + " " + (finite(cnt.cacheHits) ? cnt.cacheHits : "—") +
            " · " + t("cnt_fail") + " " + (finite(cnt.failures) ? cnt.failures : "—")));
          var lat = h.latency || {};
          page.appendChild(kv(t("diagLatency"),
            t("p50") + " " + (lat.p50Ms == null ? t("noSample") : fmtNum(lat.p50Ms, 0) + "ms") +
            " · " + t("p95") + " " + (lat.p95Ms == null ? t("noSample") : fmtNum(lat.p95Ms, 0) + "ms")));
          if (finite(h.uptimeMs)) page.appendChild(kv(t("uptime"), fmtNum(h.uptimeMs / 1000, 0) + "s"));   // 运行时长（I）
        }
        var cfg = d.config || {};
        page.appendChild(kv(t("diagConfig"), t("rev") + " " + (finite(cfg.revision) ? cfg.revision : "—") +
          (cfg.corrupt ? " · " + t("diagCorrupt") : "")));
        var plat = d.platform || {};
        page.appendChild(kv(t("diagPlatform"), codeText("os_", plat.os || "—") + " · " + codeText("ek_", plat.endpointKind || "—")));
        // 挂载诊断计数逐行显示（脱敏，I）
        var counts = d.counts || {};
        Object.keys(counts).forEach(function (k) {
          page.appendChild(kv(t("diagMountCounts") + " · " + mountCountText(k), String(counts[k])));
        });
        (Array.isArray(d.notes) ? d.notes : []).forEach(function (n) {
          var text = noteText(String(n));
          if (text) page.appendChild(el("div", "small muted", text));
        });
        content.appendChild(page);
      }

      /* ---------- 一级页：日历（契约 §3.6；国家/重要性/关键词筛选全部视图本地做，不触发网络） ---------- */
      function countryLabel(id) {
        var key = "country_" + String(id || "").toUpperCase();
        return t(key) !== key ? t(key) : String(id || "");
      }
      function localDayKey(ts) {
        var d = new Date(ts);
        return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
      }
      function eventTimeInTz(e) {
        if (!finite(e.scheduledAt)) return { time: "—", tz: "" };
        var tz = typeof e.timezone === "string" && e.timezone ? e.timezone : null;
        try {
          if (tz) {
            var time = new Intl.DateTimeFormat(isZh(S.locale) ? "zh-CN" : "en-US",
              { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(e.scheduledAt));
            var tzLabel = tz;
            if (typeof Intl.DateTimeFormat.prototype.formatToParts === "function") {
              var parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date(e.scheduledAt));
              var zp = parts.filter(function (x) { return x.type === "timeZoneName"; })[0];
              if (zp && zp.value) tzLabel = zp.value;
            }
            return { time: time, tz: tzLabel };
          }
        } catch (err) { /* 未知时区：回退页面本地时间显示 */ }
        return { time: fmtTime(e.scheduledAt), tz: "" };
      }
      function eventTitle(e) {
        return nameOf({ zh: e.title, en: e.titleEn }, S.locale) || e.title || "";
      }
      function calendarEventRow(e) {
        var r = el("div", "event");
        r.setAttribute("data-event-id", e.id || "");
        var tm = eventTimeInTz(e);
        var timeCell = el("span", "num muted", tm.time);
        if (tm.tz) timeCell.title = tm.tz + (e.timezone ? " · " + e.timezone : "");
        r.appendChild(timeCell);
        var mid = el("div");
        var tline = el("div", "flex wrap");
        tline.appendChild(el("b", null, (e.country ? countryLabel(e.country) + " · " : "") + eventTitle(e)));
        tline.appendChild(el("span", "warn tiny", "★".repeat(Math.max(1, Math.min(5, e.importance || 1)))));
        mid.appendChild(tline);
        var metaBits = [t("st_" + (e.status || "scheduled") ) !== "st_" + (e.status || "scheduled") ? t("st_" + (e.status || "scheduled")) : (e.status || "")];
        if (e.timeVerified === false) metaBits.push(t("timeTentative"));
        if (e.tentative === true) metaBits.push(t("tentative"));
        // affect 缺失不推利多利空：没有 affect 字段就没有倾向文案（契约 §3.6）
        if (e.affect) metaBits.push(String(e.affect));
        mid.appendChild(el("span", "small muted", metaBits.filter(Boolean).join(" · ")));
        r.appendChild(mid);
        var data = el("div", "event-data");
        [[t("actual"), e.actual], [t("forecast"), e.forecast], [t("previous"), e.previous]].forEach(function (pair) {
          var cell = el("div");
          cell.appendChild(el("span", "tiny muted", pair[0]));
          cell.appendChild(el("div", "num", pair[1] == null ? "—" : String(pair[1])));   // 缺失「—」，绝不显示 0
          data.appendChild(cell);
        });
        r.appendChild(data);
        var bellWrap = el("span", "event-bell");
        // 行内图标以事件 id 作焦点键：按动作名作键的话，重渲后焦点会落到第一条事件的按钮上
        var bm = iconBtn("bookmark", e.bookmarked ? t("calBookmarked") : t("bookmark"), "event-bookmark", "event-bookmark:" + String(e.id || ""));
        if (e.bookmarked) bm.classList.add("sel");
        bm.addEventListener("click", function () {
          void doAction({ action: "calendar.bookmark", eventId: e.id, on: !e.bookmarked })
            .then(function (res) { if (res && res.ok) showToast(e.bookmarked ? t("bookmarkOffed") : t("calBookmarked")); });
        });
        bellWrap.appendChild(bm);
        var bell = iconBtn("bell", t("calRemind"), "event-bell", "event-bell:" + String(e.id || ""));
        bell.addEventListener("click", function () { openAlertDialog(null, e); });
        bellWrap.appendChild(bell);
        r.appendChild(bellWrap);
        return r;
      }
      function localDayStart(ts) { var d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }
      function calDateLabel(ts) {
        try {
          return new Date(ts).toLocaleDateString(isZh(S.locale) ? "zh-CN" : "en-US", { month: "short", day: "numeric", weekday: "short" });
        } catch (e) { return localDayKey(ts); }
      }
      // 组头文案：今天／明天给专门标注，其余给「日期 周几」
      function calDayHeadLabel(ts) {
        var diff = Math.round((localDayStart(ts) - calTodayStart()) / DAY_MS);
        var base = calDateLabel(ts);
        return diff === 0 ? t("calDayToday") + " · " + base : diff === 1 ? t("calDayTomorrow") + " · " + base : base;
      }
      function calTodayKey() { return localDayKey(Date.now()); }
      function calTomorrowKey() { return localDayKey(calTodayStart() + DAY_MS); }   // 从今天零点推：跨夏令时也不跳日
      // 本地筛选：当天（含今日／明日快捷档）→ 地区 → 重要性 → 关键词；结果按时间先后，缺时刻的排最后单独成组
      function calFilterEvents(events) {
        var q = String(S.cal.q || "").trim().toLowerCase();
        return events.filter(function (e) {
          if (!e) return false;
          if (S.cal.day && (finite(e.scheduledAt) ? localDayKey(e.scheduledAt) : "") !== S.cal.day) return false;
          if (S.cal.country !== "all" && e.country !== S.cal.country) return false;
          if (S.cal.minImp > 0 && !(finite(e.importance) && e.importance >= S.cal.minImp)) return false;
          if (q) {
            var hay = (String(e.title || "") + " " + String(e.titleEn || "") + " " + countryLabel(e.country)).toLowerCase();
            if (hay.indexOf(q) < 0) return false;
          }
          return true;
        }).sort(function (a, b) {
          return (finite(a.scheduledAt) ? a.scheduledAt : Infinity) - (finite(b.scheduledAt) ? b.scheduledAt : Infinity);
        });
      }
      function calEventDay(e) { return finite(e.scheduledAt) ? localDayKey(e.scheduledAt) : ""; }
      // 事件列表（按本地日期分组）。只重建列表区：关键词输入时页面其余部分（含输入框本身）原样不动
      function fillCalList(box, events) {
        clear(box);
        var shown = calFilterEvents(events);
        if (!shown.length) {
          box.appendChild(el("div", "empty", events.length ? t("calNoMatch") : t("calEmpty")));
          return;
        }
        var lastDay = null;
        shown.forEach(function (e) {
          var dk = calEventDay(e);
          if (dk !== lastDay) {
            lastDay = dk;
            var h = el("div", "cal-day-head");
            h.setAttribute("data-cal-dayhead", dk);
            var n = shown.filter(function (x) { return calEventDay(x) === dk; }).length;
            h.appendChild(el("b", null, dk ? calDayHeadLabel(e.scheduledAt) : t("calTimeUnknown")));
            h.appendChild(el("span", "tiny muted", tn("calEventOne", "calEventsN", n)));
            box.appendChild(h);
          }
          box.appendChild(calendarEventRow(e));
        });
      }
      function renderCalendar(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        var head = el("div", "flex");
        head.appendChild(el("h2", "grow", t("calTitle")));
        // 翻窗：跨度 ≤62 天（契约 §1 入参表）；缺省窗口由挂载按本地今天起 7 天取
        var win = (S.snaps.calendar && S.snaps.calendar.data && S.snaps.calendar.data.window) || null;
        var span = win && finite(win.toMs) && finite(win.fromMs) ? win.toMs - win.fromMs : 7 * DAY_MS;
        var prevB = el("button", "outline", t("calPrev"));
        prevB.setAttribute("type", "button");
        pkey(prevB, "cal-prev");
        prevB.addEventListener("click", function () {
          var base = win && finite(win.fromMs) ? win.fromMs : calTodayStart();
          shiftCalendarWindow(base - span, base - span + span);
        });
        head.appendChild(prevB);
        var nextB = el("button", "outline", t("calNextW"));
        nextB.setAttribute("type", "button");
        pkey(nextB, "cal-next");
        nextB.addEventListener("click", function () {
          var base = win && finite(win.fromMs) ? win.fromMs : calTodayStart();
          shiftCalendarWindow(base + span, base + span + span);
        });
        head.appendChild(nextB);
        var todayB = el("button", "outline", t("calToday"));
        todayB.setAttribute("type", "button");
        pkey(todayB, "cal-window-today");
        todayB.addEventListener("click", function () {
          S.cal.fromMs = null; S.cal.toMs = null; S.cal.day = null;
          S.cal.pulledFor = null; S.cal.atTimeFor = null;
          dropStaleIntent("calendar");   // 窗口变了：旧窗口的帧撤下（R05）
          render();
          void fetchSection("calendar", sectionParams("calendar"));
          sendVisibility();
        });
        head.appendChild(todayB);
        page.appendChild(head);
        var snap = S.snaps.calendar;
        if (!snap || !snap.data) {
          page.appendChild(el("div", "empty", snap && snap.error ? errText(snap.error) : t("loading")));
          content.appendChild(page);
          return;
        }
        var d = snap.data;
        var days = Array.isArray(d.days) ? d.days : [];
        var events = Array.isArray(d.events) ? d.events : [];
        // 顶部日期条：每天事件数与重要事件数，点选跳到当天（本地过滤）；今天那一格描边
        if (days.length) {
          var week = el("div", "week");
          var todayK = calTodayKey();
          days.forEach(function (day) {
            var b = el("button", S.cal.day === day.date ? "sel" : "");
            b.setAttribute("type", "button");
            b.setAttribute("data-cal-day", day.date);
            pkey(b, "cal-day:" + day.date);
            b.setAttribute("aria-label", day.date + " · " + tf(day.count === 1 ? "calCountOne" : "calCount", day.count, day.important));
            if (day.date === todayK) b.classList.add("today");
            var wd = "";
            try { wd = new Date(day.date + "T00:00:00").toLocaleDateString(isZh(S.locale) ? "zh-CN" : "en-US", { weekday: "short" }); }
            catch (e0) { wd = day.date; }
            b.appendChild(el("span", "tiny muted", wd));
            b.appendChild(el("b", "num", String(day.date).slice(8, 10)));
            b.appendChild(el("span", day.important > 0 ? "tiny warn" : "tiny muted", day.count > 0 ? String(day.count) : "·"));
            b.addEventListener("click", function () {
              S.cal.day = S.cal.day === day.date ? null : day.date;
              render();
            });
            week.appendChild(b);
          });
          page.appendChild(week);
        }
        // 临近事件倒计时：页面本地钟（setInterval 1 秒、页面隐藏即停），不等于网络刷新
        var next = d.nextEvent;
        if (next) {
          var line = el("div", "cal-top");
          line.appendChild(el("span", "small muted", t("calNext")));
          line.appendChild(el("b", null, eventTitle(next)));
          line.appendChild(el("span", "tiny muted", t("calLocal")));
          line.appendChild(el("div", "grow"));
          if (finite(next.scheduledAt)) {
            var cd = el("span", "num warn");
            cd.setAttribute("data-countdown", "");
            cd.textContent = fmtCountdown(next.scheduledAt - Date.now());
            line.appendChild(cd);
            S._countdownUntil = next.scheduledAt;
          }
          page.appendChild(line);
        } else S._countdownUntil = null;
        // 快捷档：全部日期 / 今日 / 明日（按本地日历日；周历条上对应的格子同时高亮）
        var presets = el("div", "cal-presets");
        presets.setAttribute("role", "group");
        presets.setAttribute("aria-label", t("calDayPreset"));
        var todayCk = calTodayKey(), tomorrowCk = calTomorrowKey();
        [[null, "calAllDaysTab", "all"], [todayCk, "calTodayTab", "today"], [tomorrowCk, "calTomorrowTab", "tomorrow"]].forEach(function (p) {
          var on = p[0] === null ? !S.cal.day : S.cal.day === p[0];
          var b = el("button", on ? "sel" : "", t(p[1]));
          b.setAttribute("type", "button");
          b.setAttribute("aria-pressed", on ? "true" : "false");
          b.setAttribute("data-cal-preset", p[2]);
          pkey(b, "cal-preset:" + p[2]);
          b.addEventListener("click", function () { S.cal.day = p[0]; render(); });
          presets.appendChild(b);
        });
        page.appendChild(presets);
        // 筛选行：地区（由 countries 派生）＋重要性＋关键词——全部本地，不发任何请求
        var filterRow = el("div", "topline");
        filterRow.style.padding = "10px 0";
        var countries = Array.isArray(d.countries) ? d.countries : [];
        var allB = el("button", S.cal.country === "all" ? "sel" : "", t("calCountryAll"));
        allB.setAttribute("type", "button");
        pkey(allB, "cal-country:all");
        allB.addEventListener("click", function () { S.cal.country = "all"; render(); });
        filterRow.appendChild(allB);
        countries.forEach(function (c) {
          var b = el("button", S.cal.country === c.id ? "sel" : "", countryLabel(c.id) + " " + (finite(c.count) ? c.count : ""));
          b.setAttribute("type", "button");
          b.setAttribute("data-cal-country", c.id);
          pkey(b, "cal-country:" + c.id);
          b.addEventListener("click", function () { S.cal.country = c.id; render(); });
          filterRow.appendChild(b);
        });
        filterRow.appendChild(el("div", "grow"));
        var impSel = el("select");
        impSel.setAttribute("aria-label", t("importance"));
        pkey(impSel, "cal-imp");
        [[0, "calImpAll"], [3, "calImpN"], [4, "calImpN"], [5, "calImpN"]].forEach(function (pair) {
          var o = el("option", null, pair[0] === 0 ? t("calImpAll") : tf(pair[1], pair[0]));
          o.value = String(pair[0]);
          if (S.cal.minImp === pair[0]) o.selected = true;
          impSel.appendChild(o);
        });
        impSel.addEventListener("change", function () { S.cal.minImp = Number(impSel.value) || 0; render(); });
        filterRow.appendChild(impSel);
        var listBox = el("div");
        listBox.setAttribute("data-cal-list", "");
        var qIn = el("input");
        qIn.setAttribute("type", "text");
        qIn.setAttribute("placeholder", t("calSearchPh"));
        qIn.setAttribute("aria-label", t("calSearchPh"));
        qIn.setAttribute("data-pkey", "cal-q");
        qIn.value = S.cal.q || "";
        // 关键词只重列事件列表，绝不整页重渲：换掉输入框会打断输入法、丢光标（R10）。
        // 组合中（拼音字母还在候选）不筛，组合结束那一拍按最终文本筛。
        var composing = false;
        qIn.addEventListener("compositionstart", function () { composing = true; });
        qIn.addEventListener("compositionend", function () { composing = false; S.cal.q = qIn.value; fillCalList(listBox, events); });
        qIn.addEventListener("input", function () {
          if (composing) return;
          S.cal.q = qIn.value;
          fillCalList(listBox, events);
        });
        filterRow.appendChild(qIn);
        page.appendChild(filterRow);
        fillCalList(listBox, events);
        page.appendChild(listBox);
        // 覆盖范围如实：仅内置央行日程时明确标注，不暗示覆盖全部经济数据（契约 §3.6）
        if (d.coverage && d.coverage.note === "builtin-central-bank-schedule") {
          page.appendChild(el("div", "footer-note", t("calCoverage")));
        }
        content.appendChild(page);
      }
      function calTodayStart() {
        var d = new Date();
        d.setHours(0, 0, 0, 0);
        return d.getTime();
      }
      function shiftCalendarWindow(fromMs, toMs) {
        var MAX_SPAN = 62 * DAY_MS;
        if (!(toMs - fromMs > 0) || toMs - fromMs > MAX_SPAN) return;   // 跨度 ≤62 天
        S.cal.fromMs = fromMs;
        S.cal.toMs = toMs;
        S.cal.day = null;
        S.cal.pulledFor = null;
        S.cal.atTimeFor = null;
        dropStaleIntent("calendar");   // 窗口变了：旧窗口的帧撤下（R05）
        render();
        void fetchSection("calendar", sectionParams("calendar"));
        sendVisibility();   // 窗口进了采集需求（契约 §6）
      }
      /* ---------- 一级页：资讯（契约 §3.7；R06 合并 / R07 检索） ---------- */
      // 链接只走 safeUrl 且经 openExternal（契约 §7.6）；safeUrl 为 null 只出文本
      function newsLinkBtn(safeUrl) {
        var link = el("button", "small muted", t("safeLink") + " ›");
        link.setAttribute("type", "button");
        link.setAttribute("data-tool", "news-link");
        (function (url) {
          link.addEventListener("click", function () {
            if (window.zcode && typeof window.zcode.openExternal === "function") window.zcode.openExternal({ href: url });
          });
        })(safeUrl);
        return link;
      }
      function newsDedupe(items) {
        var out = [];
        var seen = {};
        (items || []).forEach(function (n) {
          if (!n || !n.id || seen[n.id]) return;
          seen[n.id] = true;
          out.push(n);
        });
        return out.sort(function (a, b) { return (b.publishedAt || 0) - (a.publishedAt || 0); });
      }
      function newsAtTop() {
        if (S.page !== "news") return true;   // 不在资讯页＝不在阅读，直接合并
        var pg = $("mktContent").querySelector(".page");
        return !pg || pg.scrollTop <= 4;
      }
      // R06：首屏刷新按流 cursor 与 queryKey 合并、按 id 去重；非顶部进「待查看」；reset:true 才清该流
      function mergeNewsSnap() {
        var snap = S.snaps.news;
        if (!snap || !snap.data) return;
        var d = snap.data;
        var streams = Array.isArray(d.streams) ? d.streams : [];
        // 只有续页／重试的回包（这一帧自己的入参带 cursors）才按「部分」合并——不看共享的 loadingMore：
        // 首屏刷新若恰好赶在续页在途时到达，仍是首屏帧，新条目该进顶部或「待查看」，不该被当成续页接到末尾
        var partial = !!(S.snapParams.news && S.snapParams.news.cursors);
        // 流状态按源合并：带 cursors 的续页／重试请求只回列出的源，回包里没有的源（含失败行与重试入口）必须原样保留
        S.news.streams = mergeNewsStreams(S.news.streams, streams, partial);
        S.news.bookmarks = Array.isArray(d.bookmarks) ? d.bookmarks : [];   // 收藏清单（范围＝全部收藏，契约 §3.7）
        var resetProviders = [];
        streams.forEach(function (st) {
          if (st && st.reset === true) resetProviders.push(st.providerId);
        });
        if (resetProviders.length) {
          S.news.items = S.news.items.filter(function (n) { return resetProviders.indexOf(n.providerId) < 0; });
          S.news.resetNote = resetProviders.map(function (pid) { return sourceName(pid); }).join("、");
        }
        var incoming = Array.isArray(d.items) ? d.items : [];
        if (partial) {
          // 续页：只并入返回的条目（带 cursors 的请求只续列出的源）
          S.news.items = newsDedupe(S.news.items.concat(incoming));
        } else if (newsAtTop() || !S.news.items.length) {
          S.news.items = newsDedupe(incoming.concat(S.news.items));
          S.news.pend = [];
        } else {
          var fresh = incoming.filter(function (n) { return n && !S.news.items.some(function (o) { return o.id === n.id; }); });
          if (fresh.length) S.news.pend = newsDedupe(S.news.pend.concat(fresh));
        }
        streams.forEach(function (st) {
          if (!st) return;
          if (st.cursor != null) S.news.cursors[st.providerId] = st.cursor; else delete S.news.cursors[st.providerId];
          S.news.hasMore[st.providerId] = st.hasMore === true;
        });
      }
      // 首屏回包整表替换；续页／重试回包只替换它列出的源（顺序沿用旧表，新源排最后）
      function mergeNewsStreams(prev, incoming, partial) {
        if (!partial) return incoming;
        var old = prev || [];
        var out = old.map(function (st0) {
          var nu = incoming.filter(function (st) { return st && st0 && st.providerId === st0.providerId; })[0];
          return nu || st0;
        });
        return out.concat(incoming.filter(function (st) {
          return st && !old.some(function (st0) { return st0 && st0.providerId === st.providerId; });
        }));
      }
      function insertNewsPending() {
        S.news.items = newsDedupe(S.news.pend.concat(S.news.items));
        S.news.pend = [];
        render();
      }
      // 加载更多（only 省略）／单流重试（only＝源 id）：单飞——在途期间重复点击不再发；按钮转「加载中…」
      function loadMoreNews(only) {
        if (S.news.loadingMore) return;
        var cursors = {};
        if (only) {
          var st0 = (S.news.streams || []).filter(function (x) { return x && x.providerId === only; })[0];
          cursors[only] = st0 && typeof st0.cursor === "string" && st0.cursor ? st0.cursor : "";   // 空 cursor＝重取该源首屏
        } else {
          Object.keys(S.news.cursors).forEach(function (k) { cursors[k] = S.news.cursors[k]; });
        }
        S.news.loadingMore = true;
        render();
        void fetchSection("news", { cursors: cursors, limit: 20 }).then(function () { S.news.loadingMore = false; render(); });
      }
      // 链接行（收藏清单里不在各流的条目：正文未加载、不持久化）：标题位给链接主机名，不编造标题
      function bookmarkLinkLabel(n) {
        var u = String(n.safeUrl || n.url || "");
        if (!u) return t("newsBookmarkNoUrl");
        try { return new URL(u).host || u; } catch (e) { return u; }
      }
      // listId 区分同一条资讯出现的位置（时间轴／检索结果／离线查找）：焦点键带位置，同一页两处出现也不重键
      function newsItemRow(n, listId) {
        var art = el("article", "news-item");
        art.setAttribute("data-news-id", n.id || "");
        var read = S.news.read[n.id] === true;
        var dot = el("span", "timeline" + (read ? "" : " new"));
        dot.setAttribute("title", read ? "" : tn("newsNewOne", "newsNewN", 1));
        art.appendChild(dot);
        var left = el("div", "grow");
        left.appendChild(el("div", "small muted",
          fmtTime(n.publishedAt) + " · " + (n.providerId ? sourceName(n.providerId) : "") +
          (n.official ? " · " + t("newsOfficial") : "")));
        left.appendChild(el("h3", null, n.title || (n.linkOnly ? bookmarkLinkLabel(n) : "")));
        if (finite(n.importance) && n.importance > 0) {   // 重要性评级照源的 1–5 星显示；源没给就没有，不猜
          var starsN = Math.max(1, Math.min(5, Math.round(n.importance)));
          var stars = el("span", "warn tiny news-imp", "★".repeat(starsN));
          stars.title = tn("calImpOne", "calImpN", starsN);
          left.appendChild(stars);
        }
        if (n.summary) left.appendChild(el("p", "small", n.summary));
        (Array.isArray(n.tags) ? n.tags : []).slice(0, 4).forEach(function (tag) {
          left.appendChild(el("span", "badge", String(tag)));
          left.appendChild(document.createTextNode(" "));
        });
        if (n.safeUrl) left.appendChild(newsLinkBtn(n.safeUrl));
        else if (n.url) left.appendChild(el("span", "tiny muted", t("deadLink")));
        art.appendChild(left);
        var bm = iconBtn("bookmark", n.bookmarked ? t("bookmarkOff") : t("bookmark"), "bookmark", "news-bookmark:" + (listId || "tl") + ":" + String(n.id || ""));
        if (n.bookmarked) bm.classList.add("sel");
        bm.addEventListener("click", function (ev) {
          ev.stopPropagation();
          void doAction({ action: "news.bookmark", id: n.id, providerId: n.providerId, url: n.url || undefined, on: !n.bookmarked })
            .then(function (res) { if (res && res.ok) showToast(n.bookmarked ? t("bookmarkOffed") : t("bookmarked")); });
        });
        art.appendChild(bm);
        art.addEventListener("click", function () {
          if (!S.news.read[n.id]) { S.news.read[n.id] = true; dot.classList.remove("new"); }   // 阅读状态保留在内存（R06）
        });
        return art;
      }
      // R07：资讯检索。回车才发；切换关键词丢弃旧回包（seq 守卫）；unavailable 说明原因＋离线查找带明确范围
      function newsSearchRun(kw) {
        var word = String(kw == null ? "" : kw).trim();
        S.news.searchKw = word;
        S.news.offlineHits = null;
        S.news.searchRes = null; S.news.searchErr = null; S.news.searchCursor = null; S.news.searchHasMore = false;
        S.news.searchPaging = false;
        if (!word || word.length < 1 || word.length > 32) { S.news.searching = false; render(); return; }   // 上限 32＝引擎 news.search 契约
        var seq = ++S.news.searchSeq;
        S.news.searching = true;   // 在途状态可见：发出即显示，回包或出错才撤
        render();
        callTool("market_snapshot", { section: "news", params: { search: { keyword: word } } }).then(function (raw) {
          if (seq !== S.news.searchSeq) return;   // 切换关键词：旧回包丢弃（取消语义）
          S.news.searching = false;
          var res = parseRes(raw);
          if (!res || res.ok === false || !res.data) {
            S.news.searchErr = res && res.error ? errText(res.error) : t("ns_generic");
            render();
            return;
          }
          var s = res.data.search || {};
          if (s.status === "ok") {
            S.news.searchRes = s;
            S.news.searchCursor = typeof s.cursor === "string" ? s.cursor : null;
            S.news.searchHasMore = s.hasMore === true;
          } else {
            S.news.searchErr = s.reason ? (t("ns_" + s.reason) !== "ns_" + s.reason ? t("ns_" + s.reason) : s.reason) : t("ns_generic");
          }
          render();
        }).catch(function () {
          if (seq !== S.news.searchSeq) return;
          S.news.searching = false;
          S.news.searchErr = t("ns_generic");
          render();
        });
      }
      // 检索结果的游标翻页：单飞（在途期间重复点击不再发）；失败时已有结果不动、按钮恢复可点
      function newsSearchMore() {
        if (!S.news.searchCursor || S.news.searchPaging) return;
        var word = S.news.searchKw;
        var cursor = S.news.searchCursor;
        var seq = ++S.news.searchSeq;
        S.news.searchPaging = true;
        render();
        callTool("market_snapshot", { section: "news", params: { search: { keyword: word, cursor: cursor } } }).then(function (raw) {
          if (seq !== S.news.searchSeq) return;
          S.news.searchPaging = false;
          var res = parseRes(raw);
          var s = res && res.ok && res.data ? res.data.search : null;
          if (s && s.status === "ok" && Array.isArray(s.items)) {
            S.news.searchRes = Object.assign({}, s, { items: (S.news.searchRes ? S.news.searchRes.items : []).concat(s.items) });
            S.news.searchCursor = typeof s.cursor === "string" ? s.cursor : null;
            S.news.searchHasMore = s.hasMore === true;
          }
          render();
        }).catch(function () {
          if (seq !== S.news.searchSeq) return;
          S.news.searchPaging = false;
          render();
        });
      }
      function newsOfflineFind() {
        // 以输入框里现在的词为准（没按回车也能查）；输入框不在时退回上次检索词。不改 searchKw：
        // 在途的在线检索回包按它落标题，这里动了会把旧词的结果标成新词
        var box = $("mktContent").querySelector('[data-pkey="news-search"]');
        var word = String((box && box.value ? box.value : S.news.searchKw) || "").trim().toLowerCase();
        if (!word) { showToast(t("newsOfflineNeedKw")); return; }   // 空词：给出提示，不做无声的死按钮
        S.news.offlineHits = S.news.items.filter(function (n) {
          return (String(n.title || "") + " " + String(n.summary || "")).toLowerCase().indexOf(word) >= 0;
        });
        render();
      }
      function renderNews(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        var avail = (S.news.streams || []).filter(function (s) { return s && s.error == null; }).length;
        var head = el("div", "flex");
        head.appendChild(el("h2", "grow", t("newsTitle")));
        head.appendChild(el("span", "small muted", tn("newsSourceOne", "newsStreamsN", avail || "—")));
        page.appendChild(head);
        var snap = S.snaps.news;
        if (!snap || !snap.data) {
          page.appendChild(el("div", "empty", snap && snap.error ? errText(snap.error) : t("loading")));
          content.appendChild(page);
          return;
        }
        // 页签：全部 / 关注 / 重要（重要性 ≥ 3 星）/ 收藏 ＋ 来源筛选（sources[]）
        var tabs = el("div", "flex wrap");
        var anyRated = S.news.items.some(function (n) { return n && finite(n.importance); });
        [["all", "newsAll"], ["rel", "newsRel"], ["imp", "newsImp"], ["fav", "newsFav"]].forEach(function (pair) {
          var b = el("button", S.news.tab === pair[0] ? "sel" : "", t(pair[1]));
          b.setAttribute("type", "button");
          b.setAttribute("data-news-tab", pair[0]);
          pkey(b, "news-tab:" + pair[0]);
          // 没有任何评级时不给「重要」入口（点了只会是空白）：禁用并写明原因；正停在该页签上时保留，方便切走
          if (pair[0] === "imp" && !anyRated && S.news.tab !== "imp") disableWithReason(b, t("newsImpNA"), "news-tab-imp");
          b.addEventListener("click", function () { if (b.disabled) return; S.news.tab = pair[0]; render(); });
          tabs.appendChild(b);
        });
        tabs.appendChild(el("div", "grow"));
        var srcSel = el("select");
        srcSel.setAttribute("aria-label", tn("newsSourceOne", "newsStreamsN", avail || "—"));   // 与可见表头同口径（@1 占位符要替换，S8 第二轮）
        pkey(srcSel, "news-source");
        var allOpt = el("option", null, t("calCountryAll"));
        allOpt.value = "all";
        srcSel.appendChild(allOpt);
        (Array.isArray(snap.data.sources) ? snap.data.sources : []).forEach(function (s) {
          var o = el("option", null, sourceName(s.providerId) + (s.available === false ? " · " + (s.reason ? gateText(s.reason) : "") : ""));
          o.value = s.providerId;
          if (S.news.source === s.providerId) o.selected = true;
          if (s.available === false) o.disabled = true;   // 不可用源不可选，原因写在文案里
          srcSel.appendChild(o);
        });
        srcSel.addEventListener("change", function () { S.news.source = srcSel.value; render(); });
        tabs.appendChild(srcSel);
        page.appendChild(tabs);
        // R07 检索行：回车才发；离线查找按钮（明确标注范围）
        var searchRow = el("div", "flex wrap");
        var sIn = el("input");
        sIn.setAttribute("type", "text");
        sIn.setAttribute("maxlength", "32");   // 与引擎 news.search 契约上限一致（挂载对超长回 invalid-input，不静默截断）
        sIn.setAttribute("placeholder", t("newsSearchPh"));
        sIn.setAttribute("aria-label", t("newsSearch"));
        sIn.setAttribute("data-pkey", "news-search");
        sIn.value = S.news.searchKw || "";
        sIn.style.maxWidth = "280px";
        sIn.addEventListener("keydown", function (ev) {
          // 回车才发（契约 D）；输入法用回车确认候选时不算（那一下是在组词，不是在提交）
          if (ev && ev.key === "Enter" && !ev.isComposing) newsSearchRun(sIn.value);
        });
        sIn.addEventListener("input", function () {
          if (String(sIn.value).trim() === String(S.news.searchKw || "")) return;
          // 切词即作废旧结果与在途回包（取消语义）。只就地清空结果区，不整页重渲——换掉输入框会打断输入法
          var had = !!(S.news.searchRes || S.news.searchErr || S.news.searching);
          S.news.searchSeq += 1;
          S.news.searchRes = null; S.news.searchErr = null; S.news.searchCursor = null; S.news.searchHasMore = false;
          S.news.searching = false; S.news.searchPaging = false;
          if (!had) return;
          var pg = sIn.closest ? sIn.closest(".page") : null;
          var area = pg ? pg.querySelector("[data-news-results]") : null;
          if (area) { clear(area); area.appendChild(el("div", "tiny muted", t("newsKwChanged"))); }
        });
        searchRow.appendChild(sIn);
        var goBtn = el("button", "outline", t("newsSearch"));
        goBtn.setAttribute("type", "button");
        pkey(goBtn, "news-search-go");
        goBtn.addEventListener("click", function () { newsSearchRun(sIn.value); });
        searchRow.appendChild(goBtn);
        var offBtn = el("button", "small muted", tf("newsSearchOffline", S.news.items.length));   // tf 带替换：占位符 @1 换成真实条数（S8 第二轮）
        offBtn.setAttribute("type", "button");
        offBtn.setAttribute("data-tool", "news-offline");
        pkey(offBtn, "news-offline");
        offBtn.addEventListener("click", newsOfflineFind);
        searchRow.appendChild(offBtn);
        page.appendChild(searchRow);
        // R06：非顶部时的新消息条（点击才插入）
        if (S.news.pend.length) {
          var pendBtn = el("button", "outline", tn("newsNewOne", "newsNewN", S.news.pend.length));
          pendBtn.setAttribute("type", "button");
          pendBtn.setAttribute("data-tool", "news-pending");
          pkey(pendBtn, "news-pending");
          pendBtn.style.margin = "8px 0";
          pendBtn.addEventListener("click", insertNewsPending);
          page.appendChild(pendBtn);
        }
        if (S.news.resetNote) {
          var note = el("div", "small warn", tf("newsResetNote", S.news.resetNote));
          page.appendChild(note);
          S.news.resetNote = null;
        }
        // 一条流失败不影响其它流：该流位置显示自己的 error.code 与重试（契约 §3.7 / D）
        (S.news.streams || []).forEach(function (st) {
          if (!st || !st.error) return;
          var errLine = el("div", "form-row");
          errLine.setAttribute("data-news-stream", st.providerId || "");
          errLine.appendChild(el("span", "grow warn", sourceName(st.providerId) + " · " + errText(st.error)));
          var retry = el("button", "outline", t("newsRetry"));
          retry.setAttribute("type", "button");
          retry.setAttribute("data-tool", "news-retry");
          pkey(retry, "news-retry:" + String(st.providerId || ""));
          if (S.news.loadingMore) { retry.disabled = true; retry.textContent = t("newsLoadingMore"); }   // 在途期间不重发
          else retry.addEventListener("click", function () { loadMoreNews(st.providerId); });   // 空 cursor＝重取该源首屏
          errLine.appendChild(retry);
          page.appendChild(errLine);
        });
        // 检索结果区（在途：状态行；ok：游标翻页；unavailable：原因＋离线范围）。独立容器：切词时只就地清空这一块
        var resArea = el("div");
        resArea.setAttribute("data-news-results", "");
        resArea.setAttribute("role", "status");
        resArea.setAttribute("aria-live", "polite");
        page.appendChild(resArea);
        if (S.news.searching) resArea.appendChild(el("div", "small muted", t("newsSearching")));
        if (S.news.searchErr) {
          var errBox = el("div", "small warn");
          errBox.textContent = S.news.searchErr;
          resArea.appendChild(errBox);
        }
        if (S.news.searchRes) {
          resArea.appendChild(el("h3", null, t("newsSearch") + " · " + S.news.searchKw));
          if (!S.news.searchRes.items.length) resArea.appendChild(el("div", "empty", t("searchEmpty")));
          S.news.searchRes.items.slice(0, 30).forEach(function (n) { resArea.appendChild(newsItemRow(n, "sr")); });
          if (S.news.searchHasMore) {
            var smore = el("button", "outline", S.news.searchPaging ? t("newsLoadingMore") : t("newsLoadMore"));
            smore.setAttribute("type", "button");
            pkey(smore, "news-search-more");
            smore.addEventListener("click", newsSearchMore);
            if (S.news.searchPaging) smore.disabled = true;   // 在途期间不重发
            resArea.appendChild(smore);
          }
        }
        if (S.news.offlineHits) {
          resArea.appendChild(el("div", "tiny muted", t("newsOfflineHit")));
          if (!S.news.offlineHits.length) resArea.appendChild(el("div", "empty", t("searchEmpty")));
          S.news.offlineHits.slice(0, 30).forEach(function (n) { resArea.appendChild(newsItemRow(n, "off")); });
        }
        // 主时间轴（按页签与来源本地过滤）。收藏页签范围＝全部收藏（契约 §3.7）：已加载的条目出整行；
        // 不在各流里的书签（滚出加载窗口 / 该流已重载）按链接行出，只可打开 safeUrl
        var items = S.news.items;
        if (S.news.tab === "rel") items = items.filter(function (n) { return n.relevant === true; });
        else if (S.news.tab === "imp") items = items.filter(function (n) { return finite(n.importance) && n.importance >= NEWS_IMPORTANT_MIN; });
        else if (S.news.tab === "fav") {
          items = items.filter(function (n) { return n.bookmarked === true; });
          var loadedIds = {};
          items.forEach(function (n) { if (n && n.id) loadedIds[n.id] = true; });
          S.news.bookmarks.forEach(function (b) {
            if (!b || !b.id || loadedIds[b.id]) return;
            items.push({ id: b.id, providerId: b.providerId, url: b.url || null, safeUrl: b.safeUrl || null, publishedAt: b.at, bookmarked: true, linkOnly: true });
          });
        }
        if (S.news.source !== "all") items = items.filter(function (n) { return n.providerId === S.news.source; });
        if (S.news.tab === "fav" && items.length) page.appendChild(el("div", "tiny muted", tf(items.length === 1 ? "newsBookmarksScopeOne" : "newsBookmarksScope", items.length)));
        if (!items.length && !S.news.searchRes && !S.news.offlineHits) page.appendChild(el("div", "empty", S.news.tab === "imp" ? t("newsImpEmpty") : t("newsEmpty")));
        items.slice(0, 60).forEach(function (n) { page.appendChild(newsItemRow(n, "tl")); });
        // 加载更多：带 cursors 只续列出的源（契约 §3.7）
        var canMore = Object.keys(S.news.cursors).some(function (k) { return S.news.hasMore[k]; });
        if (canMore) {
          var moreWrap = el("div", "flex");
          moreWrap.style.marginTop = "12px";
          moreWrap.appendChild(el("div", "grow"));
          var more = el("button", "outline", t("newsLoadMore"));
          more.setAttribute("type", "button");
          more.setAttribute("data-tool", "news-more");
          pkey(more, "news-more");
          if (S.news.loadingMore) { more.disabled = true; more.textContent = t("newsLoadingMore"); }   // 在途期间不重发
          else more.addEventListener("click", function () { loadMoreNews(); });
          moreWrap.appendChild(more);
          moreWrap.appendChild(el("div", "grow"));
          page.appendChild(moreWrap);
        }
        content.appendChild(page);
      }
      /* ---------- 一级页：预警（契约 §3.8；R18 通道未开放不投递） ---------- */
      function alertTargetText(rule) {
        if (rule.instrumentId) {
          var row = rowById(rule.instrumentId);
          return row ? rowLabel(row) : rule.instrumentId;
        }
        if (rule.eventId) {
          var cs = S.snaps.calendar;
          var evs = cs && cs.data && Array.isArray(cs.data.events) ? cs.data.events : [];
          var hit = evs.filter(function (e) { return e.id === rule.eventId; })[0];
          return (hit ? eventTitle(hit) : rule.eventId);
        }
        if (rule.exchange) return String(rule.exchange);
        return "—";
      }
      function alertTypeText(type) {   // 规则类型 → 人话（契约 §3.8 的 7 个类型；词典没收录的码照原样显示）
        var k = "at_" + type;
        return t(k) !== k ? t(k) : String(type);
      }
      function alertRuleDesc(rule) {
        var bits = [alertTypeText(rule.type)];
        bits.push(alertTargetText(rule));
        // 日历类、时钟类的阈值是提前分钟数：带单位写，不和价格阈值混成一个光秃秃的数
        if (finite(rule.threshold)) bits.push(rule.type === "calendar_before" || rule.type === "trading_clock"
          ? tf("alertLead", Math.round(rule.threshold))
          : fmtNum(rule.threshold, rule.threshold % 1 ? 2 : 0));
        if (rule.direction && t("dir_" + rule.direction) !== "dir_" + rule.direction) bits.push(t("dir_" + rule.direction));
        if (finite(rule.cooldownMs)) bits.push(tf("alertCdMin", Math.round(rule.cooldownMs / 60000)));
        if (rule.oneShot) bits.push(t("alertOnce"));
        if (rule.state && t("as_" + rule.state) !== "as_" + rule.state) bits.push(t("as_" + rule.state));
        else if (rule.state) bits.push(rule.state);
        return bits.filter(Boolean).join(" · ");
      }
      function renderAlerts(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        var head = el("div", "flex");
        head.appendChild(el("h2", "grow", t("alertsTitle")));
        var create = el("button", "primary", "＋ " + t("alertNew"));
        create.setAttribute("type", "button");
        create.setAttribute("data-tool", "alert-new");
        pkey(create, "alert-new");
        create.addEventListener("click", function () {
          var rows = (S.snaps.watch && S.snaps.watch.data && S.snaps.watch.data.items) || [];
          openAlertDialog(rows.length ? rows[0].instrumentId : (S.detail.instrumentId || null));
        });
        head.appendChild(create);
        page.appendChild(head);
        var snap = S.snaps.alerts;
        if (!snap || !snap.data) {
          page.appendChild(el("div", "empty", snap && snap.error ? errText(snap.error) : t("loading")));
          content.appendChild(page);
          return;
        }
        var d = snap.data;
        var settings = d.settings || {};
        var channel = d.channel || {};
        // 通道未开放（芯片关/hidden）：禁用「启用预警」并按 reason 说明——无真实通道不开放（R18）
        if (channel.available === false) {
          var chanNote = el("div", "banner");
          chanNote.textContent = t("alertChanOff") + " · " +
            (channel.reason === "chip-disabled" ? t("chipEnable") + " ✕" : channel.reason === "chip-hidden" ? t("chip_hidden") : (channel.reason || ""));
          page.appendChild(chanNote);
        }
        // 设置块（总开关 / 静默时段（可跨午夜）/ 默认冷却 / 宠物通知未接通）
        page.appendChild(el("h3", null, t("alertSettings")));
        var master = makeSwitch(!!settings.enabled, t("setAlertOn"), function () {
          void doAction({ action: "alert.settings", enabled: !settings.enabled });
        }, "alert-master");
        if (channel.available === false) {
          disableWithReason(master, t("alertChanOff"), "alerts-master");
        }
        {   // 同上：预警总开关已开时，旁边不再显示「预警默认关闭」
          var aOff1 = S.snaps.alerts && S.snaps.alerts.data && S.snaps.alerts.data.settings;
          page.appendChild(setRow(t("setAlertOn"), aOff1 && aOff1.enabled ? "" : t("alertOffNote"), master));
        }
        var qs = el("input");
        qs.setAttribute("type", "text");
        qs.setAttribute("aria-label", t("quietStart"));
        qs.setAttribute("data-pkey", "alert-quiet-start");
        qs.value = settings.quietStart || "23:00";
        qs.style.width = "84px";
        qs.addEventListener("change", function () {
          if (/^([01]?\d|2[0-3]):[0-5]\d$/.test(qs.value.trim())) void doAction({ action: "alert.settings", quietStart: qs.value.trim() });
          else showToast(t("err_invalid_input"));
        });
        page.appendChild(setRow(t("quietStart"), t("quietCross"), qs));
        var qe = el("input");
        qe.setAttribute("type", "text");
        qe.setAttribute("aria-label", t("quietEnd"));
        qe.setAttribute("data-pkey", "alert-quiet-end");
        qe.value = settings.quietEnd || "06:00";
        qe.style.width = "84px";
        qe.addEventListener("change", function () {
          if (/^([01]?\d|2[0-3]):[0-5]\d$/.test(qe.value.trim())) void doAction({ action: "alert.settings", quietEnd: qe.value.trim() });
          else showToast(t("err_invalid_input"));
        });
        page.appendChild(setRow(t("quietEnd"), null, qe));
        var cdIn = el("input");
        cdIn.setAttribute("type", "number");
        cdIn.setAttribute("aria-label", t("setCooldown"));
        cdIn.setAttribute("data-pkey", "alert-cooldown");
        cdIn.style.width = "80px";
        cdIn.value = String(finite(settings.defaultCooldownMin) ? settings.defaultCooldownMin : 15);
        cdIn.addEventListener("change", function () {
          var v = Math.max(1, Math.min(1440, Math.round(Number(cdIn.value) || 15)));
          void doAction({ action: "alert.settings", defaultCooldownMin: v });
        });
        page.appendChild(setRow(t("setCooldown"), null, cdIn));
        // 宠物通知：通道未接通（挂载对「打开」回 unsupported）——只给禁用的开关＋原因，不留点了没反应的假开关
        var pet = makeSwitch(false, t("petNotify"), null, "alert-pet");
        disableWithReason(pet, t("petNotWired"), "alert-pet");
        page.appendChild(setRow(t("petNotify"), null, pet));
        var petRow = el("div", "small warn");
        petRow.textContent = t("petNotWired");   // 如实标注，不暗示会通知
        page.appendChild(petRow);
        // 规则列表
        page.appendChild(el("h3", null, tf("alertEnabledN", (d.rules || []).filter(function (r) { return r.enabled; }).length, (d.rules || []).length) +
          " · " + tn("alertRuleOne", "alertRulesN", (d.rules || []).length)));
        if (!(d.rules || []).length) page.appendChild(el("div", "empty", t("alertEmpty")));
        (d.rules || []).forEach(function (rule) {
          var r = el("div", "form-row");
          r.setAttribute("data-rule-id", rule.id || "");
          var left = el("div", "grow");
          left.appendChild(el("div", null, rule.title || alertTypeText(rule.type)));   // 没填标题：按类型说，不露类型码
          left.appendChild(el("div", "small muted", alertRuleDesc(rule)));
          r.appendChild(left);
          r.appendChild(makeSwitch(!!rule.enabled, t("alertOn"), function () {
            void doAction({ action: "alert.toggle", ruleId: rule.id, enabled: !rule.enabled });
          }, "alert-toggle:" + String(rule.id || "")));
          var del = iconBtn("close", t("alertDelete"), "alert-delete", "alert-delete:" + String(rule.id || ""));
          del.addEventListener("click", function () {
            void doAction({ action: "alert.delete", ruleId: rule.id });
          });
          r.appendChild(del);
          page.appendChild(r);
        });
        // 触发历史：时间、规则、状态与抑制原因
        page.appendChild(el("h3", null, t("alertHistory")));
        var hist = d.history || [];
        if (!hist.length) page.appendChild(el("div", "empty", t("historyEmpty")));
        hist.slice(-20).reverse().forEach(function (hh) {
          var r = el("div", "form-row");
          r.appendChild(el("span", "grow", hh.title || hh.ruleId || ""));
          r.appendChild(el("span", "small muted",
            fmtTime(hh.at) + " · " + (t("hist_" + hh.status) !== "hist_" + hh.status ? t("hist_" + hh.status) : hh.status) +
            (hh.suppressedReason ? " · " + (t("hist_reason_" + hh.suppressedReason) !== "hist_reason_" + hh.suppressedReason ? t("hist_reason_" + hh.suppressedReason) : String(hh.suppressedReason)) : "")));
          page.appendChild(r);
        });
        content.appendChild(page);
      }

      /* ---------- 宏观收益率曲线（契约 §3.9；入口＝市场页「宏观」芯片下与宏观详情） ---------- */
      function openCurve() {
        S.curveOpen = true;
        patchOrRender(true);
        void fetchSection("macro", sectionParams("macro"));
        sendVisibility();
      }
      function renderCurve(content) {
        var page = el("div", "page");
        page.setAttribute("data-scrollkey", "page");
        var head = el("div", "flex");
        var back = el("button", "outline", "‹ " + t("nav_market"));
        back.setAttribute("type", "button");
        back.setAttribute("data-tool", "curve-back");
        pkey(back, "curve-back");
        back.addEventListener("click", function () { S.curveOpen = false; patchOrRender(true); });
        head.appendChild(back);
        head.appendChild(el("h2", "grow", t("curveTitle")));
        var refreshB = el("button", "outline", t("refresh"));
        refreshB.setAttribute("type", "button");
        refreshB.setAttribute("data-tool", "curve-refresh");
        pkey(refreshB, "curve-refresh");
        refreshB.addEventListener("click", function () {
          void callTool("market_action", { action: "refresh", scope: "macro" }).catch(function () {});   // 手动刷新走 refresh {scope:"macro"}
          void fetchSection("macro", sectionParams("macro"));
        });
        head.appendChild(refreshB);
        page.appendChild(head);
        var snap = S.snaps.macro;
        var curve = snap && snap.data ? snap.data.curve : null;
        var cdata = curve && curve.data ? curve.data : null;
        if (!cdata) {
          page.appendChild(el("div", "empty", curve && curve.error ? errText(curve.error) : t("loading")));
          content.appendChild(page);
          return;
        }
        if (curve.error) {
          var eb = el("div", "banner");
          eb.textContent = errText(curve.error);
          page.appendChild(eb);
        }
        // 元信息：观察日 / 单位 / previousDate / sameDate:false 逐日说明
        var meta = el("div", "small muted flex wrap");
        meta.appendChild(el("span", null, t("curveObs") + " " + (cdata.observationDate || "—") + " · " + (cdata.unit || "%")));
        if (cdata.previousDate) meta.appendChild(el("span", null, tf("curvePrevLine", cdata.previousDate)));
        if (cdata.sameDate === false) meta.appendChild(el("span", "warn", t("curveSameDateNo")));
        page.appendChild(meta);
        var pts = Array.isArray(cdata.points) ? cdata.points : [];
        var prev = Array.isArray(cdata.previousPoints) ? cdata.previousPoints : null;
        if (!pts.length) {
          page.appendChild(el("div", "empty", t("curveEmpty")));
        } else {
          var box = el("div", "chartbox");
          var cv = el("canvas", "chart");
          cv.setAttribute("role", "img");
          cv.setAttribute("aria-label", t("curveTitle"));
          cv.setAttribute("tabindex", "0");
          box.appendChild(cv);
          var xh = el("div", "mkt-xhair");
          var xl = el("div", "mkt-xlabel");
          box.appendChild(xh);
          box.appendChild(xl);
          bindCurveHover(box, cv, xh, xl, cdata);
          page.appendChild(box);
          drawWhenLaidOut(cv, function () { drawCurveChart(cv, cdata); });
          // 数据点表：缺值如实「—」，缺值期限断开不插值
          var table = el("table", "curve-points");
          var headRow = el("tr");
          [t("curveTenor"), t("curveValue") + " (" + (cdata.unit || "%") + ")", t("curveDate")].concat(prev ? [t("macroChange")] : []).forEach(function (h) {
            headRow.appendChild(el("th", null, h));
          });
          table.appendChild(headRow);
          pts.forEach(function (p, i) {
            var tr = el("tr");
            tr.setAttribute("data-curve-tenor", p.tenor || "");
            tr.appendChild(el("td", null, p.tenor || "—"));
            tr.appendChild(el("td", "num", p.value == null ? "—" : String(p.value)));
            tr.appendChild(el("td", "num muted", p.date || "—"));
            if (prev) {
              var pv = prev[i] && finite(prev[i].value) ? prev[i].value : null;
              var d0 = finite(p.value) && pv != null ? +(p.value - pv).toFixed(3) : null;
              tr.appendChild(el("td", "num" + dirOf(d0), d0 == null ? "—" : (d0 > 0 ? "+" : "") + d0.toFixed(3)));
            }
            table.appendChild(tr);
          });
          page.appendChild(table);
        }
        content.appendChild(page);
      }
      function drawCurveChart(cv, cdata) {
        var setup = setupCanvas(cv);
        var ctx = setup.ctx;
        if (!ctx) return;
        var pts = (cdata.points || []).filter(function (p) { return p && p.tenor; });
        if (!pts.length) return;
        var F = chartFont();
        var w = setup.w, h = setup.h;
        var padL = 10, padR = 58, padT = 12, padB = 26;
        var plotW = w - padL - padR, plotH = h - padT - padB;
        var lo = Infinity, hi = -Infinity;
        pts.forEach(function (p) { if (finite(p.value)) { if (p.value < lo) lo = p.value; if (p.value > hi) hi = p.value; } });
        (Array.isArray(cdata.previousPoints) ? cdata.previousPoints : []).forEach(function (p) {
          if (finite(p && p.value)) { if (p.value < lo) lo = p.value; if (p.value > hi) hi = p.value; }
        });
        if (!isFinite(lo)) return;
        if (hi === lo) { hi += 0.5; lo -= 0.5; }
        var pad = (hi - lo) * 0.1;
        lo -= pad; hi += pad;
        function X(i) { return padL + plotW * ((i + 0.5) / pts.length); }
        function Y(v) { return padT + (1 - (v - lo) / (hi - lo)) * plotH; }
        ctx.fillStyle = cssVar("--mkt-muted") || "";
        if (ctx.fillText) ctx.font = F.fs + "px " + F.fam;
        for (var g = 0; g <= 4; g++) {
          var gy = padT + plotH * g / 4;
          var gv = hi - (hi - lo) * g / 4;
          ctx.strokeStyle = cssVar("--mkt-grid") || "";
          if (ctx.beginPath) {
            ctx.beginPath();
            if (ctx.moveTo) ctx.moveTo(padL, gy);
            if (ctx.lineTo) ctx.lineTo(padL + plotW, gy);
            if (ctx.stroke) ctx.stroke();
          }
          if (ctx.fillText) {
            ctx.textAlign = "left";
            ctx.fillText(fmtNum(gv, 2), padL + plotW + 6, gy + F.fs / 2 - 2);
          }
        }
        // 上一期对照线（虚线；previousPoints 非 null 才画）
        if (Array.isArray(cdata.previousPoints)) {
          ctx.strokeStyle = cssVar("--mkt-gold") || "";
          if (ctx.setLineDash) ctx.setLineDash([4, 3]);
          if (ctx.lineWidth !== undefined) ctx.lineWidth = 1.1;
          if (ctx.beginPath) {
            ctx.beginPath();
            var opened = false;
            cdata.previousPoints.forEach(function (p, i) {
              if (!finite(p.value)) { opened = false; return; }
              var x = X(i), y = Y(p.value);
              if (!opened) { if (ctx.moveTo) ctx.moveTo(x, y); opened = true; }
              else if (ctx.lineTo) ctx.lineTo(x, y);
            });
            if (ctx.stroke) ctx.stroke();
          }
          if (ctx.setLineDash) ctx.setLineDash([]);
        }
        // 当期折线：缺值的期限断开，不插假点
        ctx.strokeStyle = cssVar("--mkt-accent") || "";
        if (ctx.lineWidth !== undefined) ctx.lineWidth = 1.8;
        if (ctx.setLineDash) ctx.setLineDash([]);
        if (ctx.beginPath) {
          ctx.beginPath();
          var opened2 = false;
          pts.forEach(function (p, i) {
            if (!finite(p.value)) { opened2 = false; return; }
            var x = X(i), y = Y(p.value);
            if (!opened2) { if (ctx.moveTo) ctx.moveTo(x, y); opened2 = true; }
            else if (ctx.lineTo) ctx.lineTo(x, y);
          });
          if (ctx.stroke) ctx.stroke();
        }
        pts.forEach(function (p, i) {
          if (!finite(p.value)) return;
          if (ctx.beginPath) {
            ctx.beginPath();
            if (ctx.arc) ctx.arc(X(i), Y(p.value), 3, 0, Math.PI * 2);
            ctx.fillStyle = cssVar("--mkt-accent") || "";
            if (ctx.fill) ctx.fill();
          }
        });
        ctx.fillStyle = cssVar("--mkt-muted") || "";
        if (ctx.fillText) {
          ctx.textAlign = "center";
          pts.forEach(function (p, i) { ctx.fillText(p.tenor, X(i), h - 8); });
        }
      }
      function bindCurveHover(box, cv, xhair, xlabel, cdata) {
        var pts = (cdata.points || []).filter(function (p) { return p && p.tenor; });
        if (!pts.length) return;
        box.addEventListener("mousemove", function (ev) {
          var rect = null;
          try { rect = box.getBoundingClientRect(); } catch (e) { return; }
          if (!rect || !rect.width) return;
          var frac = (ev.clientX - rect.left) / rect.width;
          var i = Math.max(0, Math.min(pts.length - 1, Math.round(frac * pts.length - 0.5)));
          var p = pts[i];
          xhair.style.left = (100 * (i + 0.5) / pts.length) + "%";
          xhair.style.display = "block";
          xlabel.style.left = (100 * (i + 0.5) / pts.length) + "%";
          xlabel.style.display = "block";
          clear(xlabel);
          xlabel.appendChild(el("span", null, p.tenor + (finite(p.value) ? "  " + p.value + (cdata.unit || "") : " —") + (p.date ? " · " + p.date : "")));
        });
        box.addEventListener("mouseleave", function () {
          xhair.style.display = "none";
          xlabel.style.display = "none";
        });
      }

      /* ---------- 全局事件 ---------- */
      function bindGlobal() {
        document.addEventListener("keydown", function (ev) {
          // 输入法组合中的按键归输入法：打拼音时按 Esc 是取消候选词，不该把弹层连同草稿一起关掉
          //（Safari 式的收尾按键不带 isComposing、只带 keyCode 229，一并放过）
          if (ev.isComposing || ev.keyCode === 229) return;
          if (ev.key === "Escape") {
            closeOverlays();
            if (S.curveOpen) { S.curveOpen = false; patchOrRender(true); }
            return;
          }
          if ((ev.metaKey || ev.ctrlKey) && (ev.key === "k" || ev.key === "K")) {
            ev.preventDefault();
            openSearch();
          }
        });
        // compositionstart/end 冒泡到 document：记下正在组合的控件，组合期间 render() 顺延（见 isComposing）
        document.addEventListener("compositionstart", function (ev) { composingEl = (ev && ev.target) || null; });
        document.addEventListener("compositionend", function () {
          composingEl = null;
          if (S.renderDeferred) setTimeout(function () { if (S.renderDeferred) render(); }, 0);   // 让组合收尾那次 input 先落地再补渲
        });
        // 头部工具栏（事件委托，重渲不用重绑）
        $("mktToolbar").addEventListener("click", function (ev) {
          var b = ev.target && ev.target.closest ? ev.target.closest("[data-tool]") : null;
          if (!b) return;
          var act = b.getAttribute("data-tool");
          if (act === "search") openSearch();
          else if (act === "refresh") onRefresh();
          else if (act === "colormode") toggleColorMode();
          else if (act === "settings") gotoSecondary("settings");
        });
      }
      function toggleColorMode() {
        // cn → intl → neutral（LF-103）→ cn 三态循环；生效仍以 settings 快照回读为准（回执驱动）
        var next = S.colorMode === "cn" ? "intl" : S.colorMode === "intl" ? "neutral" : "cn";
        void doAction({ action: "settings.update", values: { market_color_mode: next } });
      }
      function onRefresh() {
        if (S.module && S.module.enabled === false) { showToast(t("refreshOff")); return; }
        // 只刷新当前页/当前周期（R08：日K 模式不发分时）；回执 {tasks, failed} 如实提示（契约 §4）
        var scopes = [];
        if (S.curveOpen && S.page === "market") scopes.push("macro");
        else if (S.page === "market") scopes.push("market");
        else if (S.page === "watch") scopes.push("watch");
        else if (S.page === "calendar") scopes.push("calendar");
        else if (S.page === "news") scopes.push("news");
        else if (S.page === "alerts") scopes = [];
        else if (S.page === "funds") scopes.push("funds");   // 刷新只刷当前页（契约增补 §4 refresh 扩 scope）
        else if (S.page === "sectors") scopes.push("sectors");   // 板块页（V4）：refresh scope 同款扩法
        else if (S.page === "dataCenter") scopes.push("dataCenter");
        else if (S.page === "portfolio") scopes = [];   // 资产页是本地账本域：无引擎刷新 scope，末尾 refreshVisible 重拉分节即刷新
        else if (S.page === "settings" || S.page === "diagnostics") scopes = [];
        if (S.detail.instrumentId && (S.page === "market" || S.page === "watch") && !S.curveOpen) {
          scopes.push("detail");
        }
        if (S.layout === "wide" && (S.page === "market" || S.page === "watch") && !S.curveOpen) scopes.push("rail");
        var sends = scopes.map(function (scope) {
          var input = { action: "refresh", scope: scope };
          if (scope === "detail") {
            input.instrumentId = S.detail.instrumentId;
            input.period = S.detail.period; // 当前周期；日K 不请求分时
          }
          if (scope === "calendar" && finite(S.cal.fromMs) && finite(S.cal.toMs)) {
            input.fromMs = S.cal.fromMs;
            input.toMs = S.cal.toMs;
          }
          if (scope === "dataCenter") input.list = S.dc.list;   // dataCenter 刷新带当前列表（契约增补 §4）
          return callTool("market_action", input).then(function (raw) { return parseRes(raw); }).catch(function () { return null; });
        });
        Promise.all(sends).then(function (rs) {
          var bad = rs.some(function (r) { return r && r.ok === false; });
          var failed = rs.reduce(function (n, r) { return n + (r && r.data && finite(r.data.failed) ? r.data.failed : 0); }, 0);
          if (bad) showToast(t("saveFail"));
          else if (failed > 0) showToast(t("refreshed") + " · " + t("hist_failed") + " " + failed);
          else showToast(t("refreshed"));
        });
        refreshVisible();
      }

      /* ---------- 启动 ---------- */
      renderHeader();
      renderNav();
      render();
      bindGlobal();
      observeLayout();
      observeVisibility();
      window.zcode.ready().then(function () {
        applyTheme(window.zcode.hostContext);
        window.zcode.subscribe(function (ctx) {
          applyTheme(ctx);
          render();
        });
        window.zcode.onResourceUpdated(function (uri) {
          if (!uri || uri === STATE_URI) scheduleMergedRefresh();
        });
        if (window.zcode.subscribeResource) void window.zcode.subscribeResource(STATE_URI);
        S.booted = true;
        render();
        refreshVisible();
        void fetchSection("settings", {});   // 全局配置（涨跌配色/Chip）只此一次引导拉取
        sendVisibility();
      });
    })();
  </script>
</body>
</html>
