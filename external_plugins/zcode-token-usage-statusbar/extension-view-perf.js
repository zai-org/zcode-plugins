<!--
  扩展视图页面（性能中心的追踪路由页）。宿主按纯文本读取本文件作为沙箱页面内容（view entry）。
  文件放在插件顶层、用 .js 后缀，是因为在野旧版解包器只放行顶层 .py/.cjs/.js 与
  hooks/*.py、commands/*.md、skills/…，新建子目录或 .html 会让旧版用户无法自动更新。
  本文件不是 JavaScript：不要对它做语法检查，也不要当作脚本加载。
-->
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Performance Trace</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: var(--color-background, #ffffff);
      --card: var(--color-card, #f7f8fa);
      --card2: var(--color-hover, rgba(128, 128, 128, 0.06));
      --fg: var(--color-foreground, #171717);
      --muted: var(--color-foreground-subtle, #737373);
      --border: var(--color-border, rgba(128, 128, 128, 0.22));
      --accent: var(--color-primary, #3b82f6);
      --ok: var(--color-success, #10b981);
      --warn: var(--color-warning, #f59e0b);
      --err: var(--color-destructive, #ef4444);
    }
    html[data-theme="dark"] {
      --bg: var(--color-background, #141417);
      --card: var(--color-card, #1d1e23);
      --card2: var(--color-hover, rgba(255, 255, 255, 0.04));
      --fg: var(--color-foreground, #f5f5f5);
      --muted: var(--color-foreground-subtle, #9ca3af);
      --border: var(--color-border, rgba(255, 255, 255, 0.14));
    }
    /* ZU 设计 Token 别名：映射页面既有变量，值随主题自动变；
       不映射 --accent（宿主主操作语义冲突，审计 §4.1）。公共五项与 context/insights 两页逐字节同文。
       颜色纪律：页面不写裸色字面量——一律经 --bg/--card2/--fg/--muted/--border/--accent/--ok/--warn/--err
       （它们带宿主 Token 回退）；宿主 Token 集合尚无的三处语义（on-accent 文本、选中洗染、浮层阴影）
       用 var(--缺口名, 旧值) 回退保视觉，宿主补 Token 后收敛（与 project-icons 遮罩同族缺口）。 */
    :root {
      --zu-ui-c-bg: var(--bg);
      --zu-ui-c-surface: var(--card);
      --zu-ui-c-text: var(--fg);
      --zu-ui-c-text-subtle: var(--muted);
      --zu-ui-c-border: var(--border);
      --zu-ui-c-success: var(--ok);
      --zu-ui-c-warning: var(--warn);
      --zu-ui-c-danger: var(--err);
    }
    html[data-theme="dark"] {
      --zu-ui-c-bg: var(--bg);
      --zu-ui-c-surface: var(--card);
      --zu-ui-c-text: var(--fg);
      --zu-ui-c-text-subtle: var(--muted);
      --zu-ui-c-border: var(--border);
      --zu-ui-c-success: var(--ok);
      --zu-ui-c-warning: var(--warn);
      --zu-ui-c-danger: var(--err);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; padding: 12px 14px 24px; background: var(--bg); color: var(--fg);
      font: 12px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .hdr { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
    .title { font-size: 15px; font-weight: 600; display: flex; align-items: center; gap: 8px; }
    .badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
    .toolbar { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; margin-bottom: 8px; }
    .chip {
      padding: 3px 9px; border-radius: 999px; border: 1px solid var(--border);
      background: transparent; color: var(--muted); cursor: pointer; font: inherit; font-size: 11px;
    }
    .chip.on { background: var(--accent); color: var(--on-accent, #fff); border-color: var(--accent); }
    .chip.warn { border-color: var(--warn); color: var(--warn); }
    .axis-lbl { font-size: 10.5px; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; margin-left: auto; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 10px 11px; margin-bottom: 8px; min-width: 0; }
    .card-h { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-weight: 600; font-size: 12px; margin-bottom: 7px; min-width: 0; }
    .num { font-variant-numeric: tabular-nums; color: var(--muted); white-space: nowrap; }
    .bar { display: flex; height: 9px; border-radius: 999px; overflow: hidden; background: var(--card2); margin: 4px 0 8px; }
    .seg { height: 100%; min-width: 0; }
    .st-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); gap: 6px; }
    .st { background: var(--card2); border: 1px solid var(--border); border-radius: 8px; padding: 5px 8px; min-width: 0; }
    .st i { display: block; font-style: normal; font-size: 10px; color: var(--muted); }
    .st b { font-size: 12.5px; font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: block; }
    .axis-row { display: flex; justify-content: space-between; font-size: 10px; color: var(--muted); font-variant-numeric: tabular-nums; padding: 0 2px 3px; }
    .tree-scroll { position: relative; height: 440px; overflow: auto; border: 1px solid var(--border); border-radius: 10px; background: var(--card); }
    .tree-spacer { position: relative; min-height: 100%; }
    .prow {
      position: absolute; left: 0; right: 0; height: 22px; display: flex; align-items: center; gap: 5px;
      padding: 0 8px; font-size: 11px; cursor: pointer; white-space: nowrap;
    }
    .prow:hover { background: var(--card2); }
    .prow.sel { background: var(--sel-wash, rgba(59,130,246,.12)); }
    .prow.insel .ptrack { outline: 1px dashed var(--accent); outline-offset: -1px; }
    .prow.dim .pw-bar { opacity: 0.22; }
    .prow.bad .pname { color: var(--err, #ef4444); }
    .ptgl { flex: 0 0 14px; width: 14px; text-align: center; color: var(--muted); background: none; border: none; cursor: pointer; font: inherit; padding: 0; }
    .ptnone { flex: 0 0 14px; }
    .pname { flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; min-width: 40px; }
    .ptrack { position: relative; flex: 1 1 auto; height: 12px; background: var(--card2); border-radius: 3px; overflow: hidden; min-width: 60px; }
    .pw-bar { position: absolute; top: 1px; bottom: 1px; border-radius: 3px; min-width: 2px; }
    .pw-bar.c-generation { background: var(--ok); }
    .pw-bar.c-waiting { background: var(--accent); }
    .pw-bar.c-tool { background: var(--warn); }
    .pw-bar.c-turn { background: var(--accent); opacity: .55; }
    .pw-bar.c-agent { background: var(--muted); opacity: .8; }
    .pdur { flex: 0 0 auto; width: 64px; text-align: right; color: var(--muted); font-variant-numeric: tabular-nums; font-size: 10.5px; }
    .dgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 4px 14px; font-size: 11.5px; }
    .drow { display: flex; justify-content: space-between; gap: 8px; border-bottom: 1px dashed var(--border); padding: 2px 0; }
    .drow span:first-child { color: var(--muted); white-space: nowrap; }
    .drow span:last-child { font-variant-numeric: tabular-nums; text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .warn { color: var(--warn, #f59e0b); }
    .bad { color: var(--err, #ef4444); }
    .empty { color: var(--muted); text-align: center; padding: 22px 12px; }
    .hint { font-size: 10.5px; color: var(--muted); margin-top: 5px; }
    .toast {
      position: fixed; right: 14px; bottom: 14px; padding: 6px 11px; border-radius: 8px;
      background: var(--card); border: 1px solid var(--accent); color: var(--fg);
      font-size: 11.5px; box-shadow: var(--floating-shadow, 0 4px 14px rgba(0,0,0,.22)); opacity: 0; pointer-events: none; transition: opacity .15s; z-index: 99;
    }
    .toast.show { opacity: 1; }
  </style>
</head>
<body>
  <div class="hdr">
    <div class="title" id="tTitle">性能追踪</div>
    <button class="chip" id="bBack" style="display:none">← 返回上级会话</button>
    <span class="badge" id="tBadge">加载中…</span>
    <button class="chip" id="navOverview">概览 ›</button>
    <button class="chip" id="followChip" style="display:none"></button>
  </div>
  <div class="toolbar" id="navBar">
    <button class="chip" data-zoom="in">＋</button>
    <button class="chip" data-zoom="out">－</button>
    <button class="chip" data-zoom="reset">1:1</button>
    <button class="chip" data-pan="l">←</button>
    <button class="chip" data-pan="r">→</button>
    <span class="axis-lbl" id="axisLbl"></span>
  </div>
  <div class="toolbar" id="filterBar">
    <button class="chip" data-pcat="generation">生成</button>
    <button class="chip" data-pcat="waiting">等待</button>
    <button class="chip" data-pcat="tool">工具</button>
    <button class="chip" data-pcat="turn">轮</button>
    <button class="chip" data-pcat="agent">子代理</button>
    <button class="chip" data-act="anomaly">仅异常</button>
    <button class="chip" data-act="expandAll">全部展开</button>
    <button class="chip" data-act="collapseAll">全部折叠</button>
    <button class="chip" data-act="replay">回放</button>
    <button class="chip" data-act="selView">选区=当前视图</button>
    <button class="chip" data-act="selClear" style="display:none">清除选区</button>
  </div>
  <div id="kpiBox"></div>
  <div id="replayBox"></div>
  <div class="axis-row"><span id="axisL"></span><span id="axisR"></span></div>
  <div class="tree-scroll" id="treeScroll"><div class="tree-spacer" id="treeSpacer"><div class="empty">正在加载追踪跨度…</div></div></div>
  <div style="text-align:center;margin-top:6px"><button class="chip" id="bMore" style="display:none"></button></div>
  <div id="detailBox"></div>
  <div id="toast" class="toast"></div>

  <script>
    (function () {
      var STATE_URI = "ui://zcode-token-usage-statusbar/perf/state";
      var PAGE_LIMIT = 200;   // 与 extension-main.cjs 的钳位一致：15s 超时下只取小页
      var ROW_H = 22;         // 虚拟化的行高（px）
      var MAX_NODES = 300;    // 可见区节点帽（specs/raxbox-performance.md §14：1 万跨度以上 ≤300 行节点）
      var OVERSCAN = 6;       // 视口外上下各多渲染几行，滚动不出白边
      var CATS = ["generation", "waiting", "tool", "turn", "agent"];
      var CAT_LABELS = {
        zh: { generation: "生成", waiting: "等待", tool: "工具", turn: "轮", agent: "子代理" },
        en: { generation: "Gen", waiting: "Wait", tool: "Tool", turn: "Turn", agent: "Agent" }
      };
      var BUCKET_COLORS = { bGen: "var(--ok)", bWait: "var(--accent)", bTool: "var(--warn)", bOther: "var(--muted)", bOverlap: "var(--err)", bUnknown: "var(--border)" };
      var L = {
        zh: {
          title: "性能追踪", loading: "正在加载追踪跨度…", empty: "窗口内没有跨度", noSession: "没有可追踪的会话：先打开或新建一个会话。",
          error: "加载失败", retry: "重试", loadMore: "加载更早的跨度", loadingMore: "加载中…", allLoaded: "已加载全部跨度",
          followOn: "实时跟随中", followPaused: "实时已暂停", followStale: "已暂停 · 有新数据", resume: "恢复跟随",
          wall: "墙钟", working: "工作", active: "活跃", peak: "峰值并发", overlap: "重叠", loaded: "已加载",
          bGen: "生成", bWait: "等待", bTool: "工具", bOther: "其他", bOverlap: "重叠", bUnknown: "未知",
          kpiTurn: "整轮 KPI", kpiNone: "数据源暂未提供整轮 KPI（游标翻页期间每页都会带，等数据源就绪）",
          kpiFilter: "筛选范围（本地重算）", kpiSel: "选区范围（本地重算）", filterNote: "筛选只改显示与本地统计，不重算整轮 KPI",
          replay: "回放", replayOn: "退出回放", replayHint: "重放只是把已记录的事件沿时间轴重演，不重新执行任务。",
          replayAt: "时刻", replayActive: "活跃跨度",
          detail: "详情", dStart: "开始", dEnd: "结束", dDur: "时长", dStatus: "状态", dCat: "类别", dClass: "工具类别",
          dClipped: "越窗截断", dSession: "会话", dTurn: "轮", dModel: "模型", dTps: "速度", dOut: "输出",
          dAccuracy: "精度", dMethod: "口径", drill: "下钻子会话", yes: "是", no: "否",
          truncated: "有截断", spansN: "跨度", cursorRequery: "查询已过期，已重新加载第一页", pageFailed: "翻页失败，已重新加载第一页",
          running: "进行中"
        },
        en: {
          title: "Performance Trace", loading: "Loading trace spans…", empty: "No spans in this window", noSession: "No session to trace: open or start one first.",
          error: "Load failed", retry: "Retry", loadMore: "Load older spans", loadingMore: "Loading…", allLoaded: "All spans loaded",
          followOn: "Following live", followPaused: "Live paused", followStale: "Paused · new data", resume: "Resume",
          wall: "Wall", working: "Working", active: "Active", peak: "Peak", overlap: "Overlap", loaded: "loaded",
          bGen: "Gen", bWait: "Wait", bTool: "Tool", bOther: "Other", bOverlap: "Overlap", bUnknown: "Unknown",
          kpiTurn: "Whole-turn KPI", kpiNone: "The data source does not provide whole-turn KPI yet (every page carries it once available)",
          kpiFilter: "Filtered scope (local recompute)", kpiSel: "Selected range (local recompute)", filterNote: "Filters change display and local stats only; whole-turn KPI is never recomputed",
          replay: "Replay", replayOn: "Exit replay", replayHint: "Replay only walks recorded events along the timeline; nothing is re-executed.",
          replayAt: "At", replayActive: "active spans",
          detail: "Detail", dStart: "Start", dEnd: "End", dDur: "Duration", dStatus: "Status", dCat: "Category", dClass: "Tool class",
          dClipped: "Clipped", dSession: "Session", dTurn: "Turn", dModel: "Model", dTps: "Speed", dOut: "Output",
          dAccuracy: "Accuracy", dMethod: "Method", drill: "Drill into child session", yes: "yes", no: "no",
          truncated: "truncated", spansN: "spans", cursorRequery: "Query expired; reloaded the first page", pageFailed: "Paging failed; reloaded the first page",
          running: "running"
        }
      };

      var pages = [];          // 成功的信封按页序保存（每页都带 coverage / data.kpi / next_cursor）
      var loadedKey = "";      // 目标键（drillSid 或 "@follow"）：换目标时丢弃迟到载荷（browserLoadedKey 先例）
      var loadingMore = false;
      var reqSeq = 0;
      var errState = null;     // 最近一次首页失败（错误卡可重试）
      var locale = "";
      var sessionId = "";      // 服务端回显的实际目标会话
      var drillSid = "";       // 非空＝下钻模式（显式 sessionId 查询）
      var allSpans = [];       // 服务端序（start,id 升序）拼接的全部已加载跨度
      var spanById = {};
      var childrenMap = {};
      var roots = [];
      var flatRows = [];       // 过滤后按树序展平的可见行（虚拟化按它切窗）
      var wallMs = 1;
      var rootStart = 0;
      var vx0 = 0, vw = 1;     // 视窗（相对 rootStart 的毫秒）：缩放/平移只动这两个数
      var zoomed = false;
      var expanded = {};
      var selId = null;        // 详情面板选中的跨度 id
      var catFilter = null;    // null | {category:true}；null=不过滤
      var anomalyOnly = false;
      var selA = null, selB = null;   // 选区（绝对 epoch ms）
      var replayOn = false, replayT = null, replayIdx = 0;
      var followPaused = false, followStale = false;
      var toastTimer = null;

      function isZh(loc) { return !loc || String(loc).toLowerCase().indexOf("zh") === 0; }
      function tr(k) { var d = isZh(locale) ? L.zh : L.en; return d[k] !== undefined ? d[k] : L.zh[k]; }
      function catLabel(c) { var m = isZh(locale) ? CAT_LABELS.zh : CAT_LABELS.en; return m[c] || c; }
      function applyTheme(ctx) {
        if (ctx && ctx.theme) document.documentElement.dataset.theme = ctx.theme === "dark" ? "dark" : "light";
      }
      /* XSS 唯一防线：所有插值一律过 esc */
      function esc(s) {
        return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      }
      function showToast(msg) {
        var el = document.getElementById("toast");
        if (!el) return;
        el.textContent = msg;
        el.classList.add("show");
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(function () { el.classList.remove("show"); }, 1800);
      }
      function unwrap(res) {
        var d = res && (res.structuredContent || res);
        if (typeof d === "string") { try { d = JSON.parse(d); } catch (e) { d = null; } }
        return d;
      }
      function finite(n) { return typeof n === "number" && isFinite(n); }
      function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
      function pad2(n) { return (n < 10 ? "0" : "") + n; }
      function fmtMs(ms) {
        if (!finite(ms) || ms <= 0) return "0ms";
        if (ms < 1000) return Math.round(ms) + "ms";
        if (ms < 60000) return (ms / 1000).toFixed(ms < 10000 ? 2 : 1) + "s";
        var m = Math.floor(ms / 60000), s = Math.round((ms % 60000) / 1000);
        return m + "m" + pad2(s) + "s";
      }
      function fmtClock(ts) {
        if (!finite(ts)) return "—";
        var d = new Date(ts);
        return pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds()) + "." + ("00" + d.getMilliseconds()).slice(-3);
      }
      function durOf(s) { return finite(s.end) ? Math.max(0, s.end - s.start) : null; }
      function isAnomaly(s) {
        return (s.status && s.status !== "completed") || !finite(s.end);
      }
      function activeAt(s, t) {
        return finite(s.start) && s.start <= t && (!finite(s.end) || t < s.end);
      }
      function shortId(id) {
        var s = String(id || "");
        return s.length > 24 ? s.slice(0, 21) + "…" : s;
      }

      /* ---------- KPI 镜像（P3 冻结 §3.1 扫线算法的页面内镜像，用于筛选/选区的本地重算）----------
       * 输入是已过滤的叶子区间（容器可画不计；end 缺失/反向/非有限不进计算）；
       * 扫线端点同刻先 end 后 start；≥2 活跃入 overlap，=1 入该类独占桶，0 活跃（窗口内空档）入 unknown——
       * 六桶之和恒等于墙钟（选区/筛选窗是用户给的完整窗口，覆盖按 complete 报）。 */
      function kpiMirror(items, wallA, wallB) {
        var seen = {}, evs = [], working = 0, i;
        for (i = 0; i < items.length; i++) {
          var s = items[i];
          if (!s || seen[s.id]) continue;
          seen[s.id] = 1;
          if (!finite(s.start) || !finite(s.end) || s.end <= s.start) continue;
          var a = Math.max(s.start, wallA), b = Math.min(s.end, wallB);
          if (b <= a) continue;
          working += b - a;
          evs.push([a, 1, s.category], [b, -1, s.category]);
        }
        evs.sort(function (x, y) { return x[0] - y[0] || x[1] - y[1]; });
        var buckets = { gen_ms: 0, wait_ms: 0, tool_ms: 0, other_ms: 0, overlap_ms: 0, unknown_ms: 0 };
        var active = [], peak = 0, prev = wallA;
        function addCat(cat, dt) {
          if (cat === "generation") buckets.gen_ms += dt;
          else if (cat === "waiting") buckets.wait_ms += dt;
          else if (cat === "tool") buckets.tool_ms += dt;
          else buckets.other_ms += dt;
        }
        for (i = 0; i < evs.length; i++) {
          var t = evs[i][0];
          if (t > prev) {
            var dt = t - prev;
            if (active.length >= 2) buckets.overlap_ms += dt;
            else if (active.length === 1) addCat(active[0], dt);
            else buckets.unknown_ms += dt;
            prev = t;
          }
          if (evs[i][1] > 0) active.push(evs[i][2]);
          else {
            var k = active.indexOf(evs[i][2]);
            if (k >= 0) active.splice(k, 1);
          }
          if (active.length > peak) peak = active.length;
        }
        if (wallB > prev) buckets.unknown_ms += wallB - prev;
        var wall = Math.max(0, wallB - wallA);
        return { wall_ms: wall, working_ms: working, active_ms: wall - buckets.unknown_ms,
                 buckets: buckets, peak: peak, coverage: "complete" };
      }

      /* ---------- 数据重建 ---------- */
      function rebuild() {
        allSpans = []; spanById = {};
        for (var p = 0; p < pages.length; p++) {
          var list = (pages[p] && pages[p].data && pages[p].data.spans) || [];
          for (var i = 0; i < list.length; i++) {
            var s = list[i];
            if (!s || !s.id || spanById[s.id]) continue;   // 同 id 去重（跨页重叠不能算两份）
            spanById[s.id] = s;
            allSpans.push(s);
          }
        }
        var root = pages.length && pages[0].data ? (pages[0].data.root || {}) : {};
        var lo = null, hi = null;
        for (i = 0; i < allSpans.length; i++) {
          var st = allSpans[i].start, en = allSpans[i].end;
          if (finite(st) && (lo === null || st < lo)) lo = st;
          var ref = finite(en) ? en : (finite(st) ? st : null);
          if (ref !== null && (hi === null || ref > hi)) hi = ref;
        }
        rootStart = finite(root.started_at) ? root.started_at : (lo !== null ? lo : 0);
        if (finite(root.completed_at) && root.completed_at > rootStart && (hi === null || root.completed_at > hi)) hi = root.completed_at;
        wallMs = hi !== null ? Math.max(1, hi - rootStart) : 1;
        childrenMap = {}; roots = [];
        for (i = 0; i < allSpans.length; i++) {
          var sp = allSpans[i];
          var pid = sp.parent_id && spanById[sp.parent_id] ? sp.parent_id : null;
          if (pid) { (childrenMap[pid] = childrenMap[pid] || []).push(sp); }
          else roots.push(sp);
        }
      }

      function keepSelf(s) {
        if (anomalyOnly && !isAnomaly(s)) return false;
        if (catFilter && !catFilter[s.category]) return false;
        return true;
      }

      /* 过滤后的树序展平：容器自身被筛掉但子树里还有被保留的跨度时照常显示——
       * 折叠着的容器也要探到被保留的后代（否则「仅异常」在全部折叠时会把异常藏没） */
      function hasKept(list) {
        for (var i = 0; i < list.length; i++) {
          if (keepSelf(list[i])) return true;
          if (hasKept(childrenMap[list[i].id] || [])) return true;
        }
        return false;
      }
      function walk(list, depth) {
        var out = [];
        for (var i = 0; i < list.length; i++) {
          var s = list[i];
          var kids = childrenMap[s.id] || [];
          var kidRows = expanded[s.id] ? walk(kids, depth + 1) : [];
          if (keepSelf(s) || kidRows.length || (!expanded[s.id] && hasKept(kids))) {
            out.push({ s: s, depth: depth });
            for (var j = 0; j < kidRows.length; j++) out.push(kidRows[j]);
          }
        }
        return out;
      }

      function replayEvents() {
        var set = {};
        var evs = [];
        for (var i = 0; i < allSpans.length; i++) {
          var s = allSpans[i];
          if (!finite(s.start)) continue;
          if (set[s.start] !== 1) { set[s.start] = 1; evs.push(s.start); }
          if (finite(s.end) && set[s.end] !== 1) { set[s.end] = 1; evs.push(s.end); }
        }
        evs.sort(function (a, b) { return a - b; });
        return evs;
      }

      function filteredLeaves() {
        var out = [];
        for (var i = 0; i < allSpans.length; i++) {
          var s = allSpans[i];
          if (s.leaf === false) continue;
          if (keepSelf(s)) out.push(s);
        }
        return out;
      }

      /* ---------- 渲染 ---------- */
      function barGeom(s) {
        var left = clamp(((s.start - rootStart) - vx0) / vw * 100, 0, 100);
        var endT = finite(s.end) ? s.end : (vx0 + vw);   // 未完成：画到视窗右缘（如实显示「还没结束」）
        var right = clamp(((endT - rootStart) - vx0) / vw * 100, 0, 100);
        return { left: left, width: Math.max(0.2, right - left) };
      }
      function spanName(s) {
        if (s.category === "turn") return catLabel("turn") + " " + (s.turn_id || shortId(s.id));
        if (s.category === "agent") return catLabel("agent") + " " + shortId(s.child_session_id || s.id);
        if (s.category === "generation") return catLabel("generation") + (s.request && s.request.model_id ? " · " + s.request.model_id : "");
        return catLabel(s.category);
      }
      function inSelection(s) {
        if (selA === null || selB === null) return false;
        return finite(s.start) && s.start < selB && (finite(s.end) ? s.end > selA : true);
      }
      function rowHtml(row, idx) {
        var s = row.s;
        var g = barGeom(s);
        var cls = "prow" + (selId === s.id ? " sel" : "") +
          (replayOn && replayT !== null && !activeAt(s, replayT) ? " dim" : "") +
          (inSelection(s) ? " insel" : "") +
          (isAnomaly(s) ? " bad" : "");
        var hasKids = (childrenMap[s.id] || []).length > 0;
        var tgl = hasKids
          ? '<button class="ptgl" data-tgl="1">' + (expanded[s.id] ? "▾" : "▸") + '</button>'
          : '<span class="ptgl ptnone"></span>';
        return '<div class="' + cls + '" data-idx="' + idx + '" data-id="' + esc(s.id) + '" style="top:' + (idx * ROW_H) + 'px">' +
          '<span class="pdepth" style="flex:0 0 ' + (row.depth * 14) + 'px"></span>' + tgl +
          '<span class="pname" title="' + esc(s.id) + '">' + esc(spanName(s)) + '</span>' +
          '<span class="ptrack"><span class="pw-bar c-' + esc(s.category) + '" style="left:' + g.left.toFixed(2) + '%;width:' + g.width.toFixed(2) + '%"></span></span>' +
          '<span class="pdur">' + (finite(s.end) ? esc(fmtMs(durOf(s))) : esc(tr("running"))) + '</span></div>';
      }

      function renderRows() {
        var sc = document.getElementById("treeScroll");
        var sp = document.getElementById("treeSpacer");
        flatRows = walk(roots, 0);
        var total = flatRows.length;
        sp.style.height = (total * ROW_H) + "px";
        if (!total) {
          sp.innerHTML = '<div class="empty">' + esc(errState ? tr("error") : (pages.length ? tr("empty") : tr("loading"))) + '</div>';
          return;
        }
        var vh = sc.clientHeight || 440;
        var start = Math.max(0, Math.floor(sc.scrollTop / ROW_H) - OVERSCAN);
        var end = Math.min(total, start + Math.ceil(vh / ROW_H) + OVERSCAN * 2);
        if (end - start > MAX_NODES) end = start + MAX_NODES;   // 节点帽：视口再大也只渲染 300 行
        var html = "";
        for (var i = start; i < end; i++) html += rowHtml(flatRows[i], i);
        sp.innerHTML = html;
        var rows = sp.querySelectorAll(".prow");
        for (var r = 0; r < rows.length; r++) {
          rows[r].onclick = function (ev) {
            var idx = Number(this.getAttribute("data-idx"));
            var row = flatRows[idx];
            if (!row) return;
            if (ev && ev.target && ev.target.getAttribute && ev.target.getAttribute("data-tgl") != null) {
              expanded[row.s.id] = !expanded[row.s.id];
            } else {
              selId = selId === row.s.id ? null : row.s.id;
            }
            pauseFollow();
            renderAll();
          };
        }
      }

      function statCell(label, val) {
        return '<span class="st"><i>' + esc(label) + '</i><b>' + esc(val) + '</b></span>';
      }
      function bucketBar(m) {
        var b = m.buckets, wall = m.wall_ms || 1;
        var segs = [["bGen", b.gen_ms], ["bWait", b.wait_ms], ["bTool", b.tool_ms], ["bOther", b.other_ms], ["bOverlap", b.overlap_ms], ["bUnknown", b.unknown_ms]];
        return '<div class="bar">' + segs.map(function (sg) {
          var w = sg[1] / wall * 100;
          return w > 0 ? '<div class="seg" style="width:' + w.toFixed(2) + '%;background:' + BUCKET_COLORS[sg[0]] + '"></div>' : '';
        }).join("") + '</div>' +
          '<div class="hint">' + segs.map(function (sg) {
            return esc(tr(sg[0])) + " " + esc(fmtMs(sg[1]));
          }).join(" · ") + '</div>';
      }
      function statsCardHtml(title, m, note) {
        return '<div class="card"><div class="card-h"><span>' + esc(title) + '</span><span class="num">' + esc(note || "") + '</span></div>' +
          bucketBar(m) +
          '<div class="st-grid">' +
          statCell(tr("wall"), fmtMs(m.wall_ms)) +
          statCell(tr("working"), fmtMs(m.working_ms)) +
          statCell(tr("active"), fmtMs(m.active_ms)) +
          statCell(tr("peak"), finite(m.peak) ? String(m.peak) : "—") +
          '</div></div>';
      }
      /* 本地重算卡的标注（R1-F2 假全量防线）：翻页未到尾页（next_cursor 还在）时，本地只见到
       * 已加载的部分，六桶不是全量口径——标注「已加载 N/eligible」。分母用服务端 coverage.eligible
       *（首页=全窗口 placed 跨度数，与分子同单位）；total 是扫描行数、含被排除的坏行，用它会出现
       * 「2/99」这类自相矛盾。到了尾页本地重算即全量，不加标注。 */
      function loadedNote() {
        var tail = pages.length ? pages[pages.length - 1] : null;
        if (!tail || !tail.next_cursor) return "";
        var cov = pages[0] ? pages[0].coverage : null;
        var total = cov && finite(cov.eligible) ? cov.eligible : null;
        return tr("loaded") + " " + allSpans.length + (total !== null ? "/" + total : "");
      }
      function joinNote(base) {
        var extra = loadedNote();
        return extra ? base + " · " + extra : base;
      }
      function renderKpi() {
        var el = document.getElementById("kpiBox");
        var html = "";
        var kpi = pages.length && pages[0].data ? pages[0].data.kpi : null;
        if (kpi && typeof kpi === "object") {
          html += statsCardHtml(tr("kpiTurn"), {
            wall_ms: kpi.wall_ms, working_ms: kpi.working_ms, active_ms: kpi.active_ms,
            buckets: kpi.buckets || { gen_ms: 0, wait_ms: 0, tool_ms: 0, other_ms: 0, overlap_ms: 0, unknown_ms: 0 },
            peak: kpi.peak
          }, (kpi.coverage === "partial" ? "coverage: partial" : "coverage: complete"));
        } else if (pages.length) {
          // 数据源还没带整轮 KPI（如旧版 zusage.py）：如实渲染占位卡，不冒充数据
          html += '<div class="card"><div class="card-h"><span>' + esc(tr("kpiTurn")) + '</span></div>' +
            '<div class="empty">' + esc(tr("kpiNone")) + '</div></div>';
        }
        if (catFilter || anomalyOnly) {
          var m = kpiMirror(filteredLeaves(), rootStart, rootStart + wallMs);
          html += statsCardHtml(tr("kpiFilter"), m, joinNote(tr("filterNote")));
        }
        if (selA !== null && selB !== null) {
          var inSel = [];
          var all = filteredLeaves();
          for (var i = 0; i < all.length; i++) if (inSelection(all[i])) inSel.push(all[i]);
          html += statsCardHtml(tr("kpiSel"), kpiMirror(inSel, Math.min(selA, selB), Math.max(selA, selB)), joinNote(fmtMs(Math.abs(selB - selA))));
        }
        el.innerHTML = html;
      }

      function renderReplay() {
        var el = document.getElementById("replayBox");
        if (!replayOn) { el.innerHTML = ""; return; }
        var evs = replayEvents();
        if (replayT === null && evs.length) { replayIdx = 0; replayT = evs[0]; }
        var n = 0;
        for (var i = 0; i < allSpans.length; i++) if (activeAt(allSpans[i], replayT)) n++;
        el.innerHTML = '<div class="card"><div class="card-h"><span>' + esc(tr("replay")) +
          ' <span class="num">' + esc(fmtClock(replayT)) + '</span></span>' +
          '<span class="num">' + n + ' ' + esc(tr("replayActive")) + '</span></div>' +
          '<div class="toolbar" style="margin-bottom:0">' +
          '<button class="chip" data-act="replayPrev">‹</button>' +
          '<button class="chip" data-act="replayNext">›</button>' +
          '<span class="hint">' + esc(tr("replayHint")) + '</span></div></div>';
        var btns = el.querySelectorAll("[data-act]");
        for (var b = 0; b < btns.length; b++) {
          btns[b].onclick = function () {
            var act = this.getAttribute("data-act");
            var list = replayEvents();
            if (!list.length) return;
            replayIdx = clamp(act === "replayNext" ? replayIdx + 1 : replayIdx - 1, 0, list.length - 1);
            replayT = list[replayIdx];
            pauseFollow();
            renderAll();
          };
        }
      }

      function detailRow(label, val, cls) {
        return '<div class="drow"><span>' + esc(label) + '</span><span' + (cls ? ' class="' + cls + '"' : '') + ' title="' + esc(val) + '">' + esc(val) + '</span></div>';
      }
      function renderDetail() {
        var el = document.getElementById("detailBox");
        var s = selId ? spanById[selId] : null;
        if (!s) { el.innerHTML = ""; return; }
        var req = s.request || {};
        var html = '<div class="card"><div class="card-h"><span>' + esc(tr("detail")) + '</span><span class="num">' + esc(shortId(s.id)) + '</span></div><div class="dgrid">';
        html += detailRow(tr("dCat"), catLabel(s.category) + (s.kind ? " (" + s.kind + ")" : ""));
        html += detailRow(tr("dStart"), fmtClock(s.start));
        html += detailRow(tr("dEnd"), finite(s.end) ? fmtClock(s.end) : tr("running"));
        html += detailRow(tr("dDur"), finite(s.end) ? fmtMs(durOf(s)) : "—");
        if (s.status != null) html += detailRow(tr("dStatus"), String(s.status), isAnomaly(s) ? "bad" : "");
        if (s.tool_class) html += detailRow(tr("dClass"), String(s.tool_class));
        if (s.clipped) html += detailRow(tr("dClipped"), tr("yes"), "warn");
        if (s.session_id) html += detailRow(tr("dSession"), String(s.session_id));
        if (s.turn_id) html += detailRow(tr("dTurn"), String(s.turn_id));
        if (req.model_id) html += detailRow(tr("dModel"), String(req.model_id));
        if (finite(req.tps)) html += detailRow(tr("dTps"), req.tps + " tok/s");
        if (finite(req.output_tokens)) html += detailRow(tr("dOut"), String(req.output_tokens));
        if (req.accuracy) html += detailRow(tr("dAccuracy"), String(req.accuracy));
        if (req.method) html += detailRow(tr("dMethod"), String(req.method));
        html += '</div>';
        if (s.child_session_id) {
          html += '<div class="toolbar" style="margin:8px 0 0"><button class="chip" data-drill="' + esc(s.child_session_id) + '">' + esc(tr("drill")) + '</button></div>';
        }
        html += '</div>';
        el.innerHTML = html;
        var drills = el.querySelectorAll("[data-drill]");
        for (var i = 0; i < drills.length; i++) {
          drills[i].onclick = function () {
            drillSid = this.getAttribute("data-drill") || "";
            resetTarget();
            void loadFirst();
          };
        }
      }

      function chipByAct(act) {
        var chips = document.querySelectorAll("[data-act]");
        for (var i = 0; i < chips.length; i++) if (chips[i].getAttribute("data-act") === act) return chips[i];
        return null;
      }
      function renderBadge() {
        var badge = document.getElementById("tBadge");
        var cov = pages.length ? pages[0].coverage : null;
        var txt = sessionId ? sessionId.slice(0, 14) : "…";
        if (cov) {
          // 分母与分子同单位：coverage.eligible 是窗口内 placed 跨度数；total 是扫描行数
          //（含被排除的坏行），全翻完时会出现「20200/10200」的自相矛盾（R2-F2）
          var eligible = finite(cov.eligible) ? cov.eligible : null;
          txt += " · " + tr("spansN") + " " + allSpans.length + (eligible !== null ? "/" + eligible : "") + (cov.truncated ? " · " + tr("truncated") : "");
        }
        badge.textContent = txt;
        document.getElementById("tTitle").textContent = tr("title");
        var back = document.getElementById("bBack");
        back.style.display = drillSid ? "" : "none";
        var fc = document.getElementById("followChip");
        if (!followPaused) { fc.style.display = "none"; }
        else {
          fc.style.display = "";
          fc.textContent = followStale ? tr("followStale") : tr("followPaused");
          fc.classList[followStale ? "add" : "remove"]("warn");
        }
        var clr = chipByAct("selClear");
        if (clr) clr.style.display = (selA !== null) ? "" : "none";
      }
      function renderFilterChips() {
        var chips = document.querySelectorAll("[data-pcat]");
        for (var i = 0; i < chips.length; i++) {
          var c = chips[i].getAttribute("data-pcat");
          chips[i].classList.toggle("on", !!catFilter && !!catFilter[c]);
        }
        var acts = document.querySelectorAll("[data-act]");
        for (var a = 0; a < acts.length; a++) {
          var act = acts[a].getAttribute("data-act");
          acts[a].classList.toggle("on", (act === "anomaly" && anomalyOnly) || (act === "replay" && replayOn));
        }
      }
      function renderAxis() {
        document.getElementById("axisL").textContent = fmtClock(rootStart + vx0);
        document.getElementById("axisR").textContent = fmtClock(rootStart + vx0 + vw);
        document.getElementById("axisLbl").textContent = fmtMs(vw);
      }
      function renderMore() {
        var b = document.getElementById("bMore");
        var tail = pages.length ? pages[pages.length - 1] : null;
        if (tail && tail.next_cursor) {
          b.style.display = "";
          b.textContent = loadingMore ? tr("loadingMore") : tr("loadMore");
          b.disabled = !!loadingMore;
        } else if (pages.length) {
          b.style.display = "";
          b.textContent = tr("allLoaded");
          b.disabled = true;
        } else {
          b.style.display = "none";
        }
      }
      function renderError() {
        var el = document.getElementById("kpiBox");
        var msg = errState && errState.error ? (typeof errState.error === "string" ? errState.error : (errState.error.message || "")) : "";
        el.innerHTML = '<div class="card"><div class="card-h"><span>' + esc(tr("error")) + '</span></div>' +
          '<div class="empty">' + esc(msg || tr("error")) + '</div>' +
          '<div style="text-align:center"><button class="chip on" data-retry="1">' + esc(tr("retry")) + '</button></div></div>';
        var retries = el.querySelectorAll("[data-retry]");
        for (var i = 0; i < retries.length; i++) {
          retries[i].onclick = function () { errState = null; void loadFirst(); };
        }
      }
      function renderAll() {
        renderFilterChips();
        if (errState && !pages.length) { renderError(); }
        else { renderKpi(); }
        renderReplay();
        renderAxis();
        renderRows();
        renderDetail();
        renderBadge();
        renderMore();
      }

      /* ---------- 状态迁移 ---------- */
      function pauseFollow() {
        if (!followPaused) { followPaused = true; followStale = false; }
        renderBadge();
      }
      function resumeFollow() {
        followPaused = false;
        followStale = false;
        renderBadge();
        void loadFirst();
      }
      function resetTarget() {
        pages = [];
        errState = null;
        expanded = {};
        selId = null;
        catFilter = null;
        anomalyOnly = false;
        selA = selB = null;
        replayOn = false; replayT = null; replayIdx = 0;
        zoomed = false;
        followPaused = false; followStale = false;
      }
      function applyView(x0, w) {
        zoomed = true;
        vw = clamp(w, 1, Math.max(wallMs * 8, 1));
        vx0 = clamp(x0, -vw * 0.5, Math.max(wallMs - vw * 0.5, -vw * 0.5));
        pauseFollow();
        renderAll();
      }

      /* ---------- 数据加载 ---------- */
      function targetKey() { return drillSid || "@follow"; }
      function targetInput(extra) {
        var inp = extra || {};
        inp.limit = PAGE_LIMIT;
        if (drillSid) inp.sessionId = drillSid;
        return inp;
      }
      async function loadFirst() {
        var mySeq = ++reqSeq;
        var key = targetKey();
        loadedKey = key;
        try {
          var res = await window.zcode.callTool("performance_trace", targetInput({}));
          var d = unwrap(res);
          if (mySeq !== reqSeq || loadedKey !== key) return;   // 请求期间切换了目标/又发了新请求：丢弃迟到载荷
          locale = (d && d.locale) || locale;
          if (d && d.ok) {
            errState = null;
            pages = [d];
            sessionId = d.data && d.data.scope ? d.data.scope.session_id : "";
          } else {
            pages = [];
            errState = d || { ok: false, error: "unavailable" };
          }
          rebuild();
          if (!zoomed) { vx0 = 0; vw = wallMs; }
          renderAll();
        } catch (e) {
          if (mySeq === reqSeq) { errState = { ok: false, error: "unavailable" }; pages = []; rebuild(); renderAll(); }
        }
      }
      /* 游标过期显式重查（P3 冻结 §5）：翻页失败一律回到首页重查——CLI 的错误信封经一次性
       * execFile 非零退出后只剩 message（runZusageCli 不透出结构化 reason），所以这里不能、
       * 也不需要区分「游标过期」与其它翻页失败：回到首页总是安全且可恢复的。 */
      async function loadMore() {
        var tail = pages.length ? pages[pages.length - 1] : null;
        if (loadingMore || !tail || !tail.next_cursor) return;
        loadingMore = true;
        renderMore();
        var key = loadedKey;
        try {
          var res = await window.zcode.callTool("performance_trace", targetInput({ cursor: tail.next_cursor }));
          var d = unwrap(res);
          if (loadedKey !== key) return;   // 「加载更多」途中切换了目标：迟到的旧页不能并进新目标
          if (d && d.ok) {
            pages.push(d);
            rebuild();
            if (!zoomed) { vx0 = 0; vw = wallMs; }
            renderAll();
          } else {
            showToast(tr("pageFailed"));
            resetTargetKeepView();
            void loadFirst();
          }
        } catch (e) {
          showToast(tr("pageFailed"));
          resetTargetKeepView();
          void loadFirst();
        } finally {
          loadingMore = false;
          renderMore();
        }
      }
      function resetTargetKeepView() {
        pages = [];
        errState = null;
        zoomed = false;
        replayOn = false; replayT = null;
      }

      /* ---------- 静态工具条绑定（一次） ---------- */
      function bindStatic() {
        var zooms = document.querySelectorAll("[data-zoom]");
        for (var i = 0; i < zooms.length; i++) {
          zooms[i].onclick = function () {
            var z = this.getAttribute("data-zoom");
            if (z === "reset") { zoomed = false; vx0 = 0; vw = wallMs; pauseFollow(); renderAll(); return; }
            var c = vx0 + vw / 2;
            applyView(c - vw * (z === "in" ? 0.25 : 1), vw * (z === "in" ? 0.5 : 2));
          };
        }
        var pans = document.querySelectorAll("[data-pan]");
        for (var p = 0; p < pans.length; p++) {
          pans[p].onclick = function () {
            applyView(vx0 + (this.getAttribute("data-pan") === "l" ? -1 : 1) * vw * 0.25, vw);
          };
        }
        var cats = document.querySelectorAll("[data-pcat]");
        for (var c = 0; c < cats.length; c++) {
          cats[c].onclick = function () {
            var cat = this.getAttribute("data-pcat");
            if (!catFilter) {
              catFilter = {};
              for (var k = 0; k < CATS.length; k++) catFilter[CATS[k]] = true;
            }
            catFilter[cat] = !catFilter[cat];
            var on = 0;
            for (var k2 = 0; k2 < CATS.length; k2++) if (catFilter[CATS[k2]]) on++;
            if (on === CATS.length) catFilter = null;   // 全开＝不过滤
            pauseFollow();
            renderAll();
          };
        }
        var acts = document.querySelectorAll("[data-act]");
        for (var a = 0; a < acts.length; a++) {
          acts[a].onclick = function () {
            var act = this.getAttribute("data-act");
            if (act === "anomaly") {
              anomalyOnly = !anomalyOnly;
              if (anomalyOnly) {
                for (var id in childrenMap) expanded[id] = true;   // 聚焦异常：容器一并展开，异常跨度直接可见
              }
            }
            else if (act === "expandAll") { for (var id2 in childrenMap) expanded[id2] = true; }
            else if (act === "collapseAll") { expanded = {}; }
            else if (act === "replay") {
              replayOn = !replayOn;
              replayT = null; replayIdx = 0;
            } else if (act === "selView") {
              selA = rootStart + vx0;
              selB = rootStart + vx0 + vw;
            } else if (act === "selClear") { selA = selB = null; }
            pauseFollow();
            renderAll();
          };
        }
        document.getElementById("bBack").onclick = function () {
          drillSid = "";
          resetTarget();
          void loadFirst();
        };
        document.getElementById("followChip").onclick = function () { resumeFollow(); };
        document.getElementById("bMore").onclick = function () { void loadMore(); };
        var sc = document.getElementById("treeScroll");
        sc.onscroll = function () { renderRows(); };
      }

      window.zcode.ready().then(function () {
        var navOv = document.getElementById("navOverview");
        if (navOv) navOv.onclick = function () { window.zcode.callTool("performance_open_overview", {}); };
        applyTheme(window.zcode.hostContext);
        window.zcode.subscribe(function (ctx) { applyTheme(ctx); });
        window.zcode.onResourceUpdated(function (uri) {
          if (!uri || uri === STATE_URI) {
            if (followPaused) { followStale = true; renderBadge(); return; }   // 浏览中暂停跟随：只标新数据，不打断
            void loadFirst();
          }
        });
        if (window.zcode.subscribeResource) {
          void window.zcode.subscribeResource(STATE_URI);
        }
        bindStatic();
        void loadFirst();
      });
    })();
  </script>
</body>
</html>
