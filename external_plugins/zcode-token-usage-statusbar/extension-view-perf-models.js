<!--
  扩展视图页面（性能中心的模型实验室路由页，P4 缺口页）。与 perf/overview 同构：宿主按纯文本
  读取本文件作为沙箱页（view entry）；放插件顶层用 .js 后缀（旧版解包器白名单）；不是 JavaScript。
  规格行（specs/01-product-ui.md）：TPS vs TTFT 气泡图（面积∝样本数）、分轴、同方法样本、
  分位数、线路比较、成功/失败/取消分开；非模型质量排行。数据全走 performance_models 工具
  （一次性只读 CLI），页面无第二定时器、零网络零 LLM。
-->
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Performance Models</title>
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
    /* ZU 设计 Token 别名：与 perf/overview 页逐字节同文（契约测试钉） */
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
    .axis-lbl { font-size: 10.5px; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; margin-left: auto; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 10px 11px; margin-bottom: 8px; min-width: 0; }
    .card-h { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-weight: 600; font-size: 12px; margin-bottom: 7px; min-width: 0; }
    .num { font-variant-numeric: tabular-nums; color: var(--muted); white-space: nowrap; }
    .bubble-wrap { position: relative; }
    .bubble-svg { width: 100%; height: auto; display: block; }
    .row { display: flex; align-items: center; gap: 8px; border-bottom: 1px dashed var(--border); padding: 3px 0; font-size: 11.5px; min-width: 0; }
    .row:last-child { border-bottom: none; }
    .row .grow { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 30px; }
    .row .r { font-variant-numeric: tabular-nums; color: var(--muted); white-space: nowrap; }
    .tag { font-size: 10px; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); white-space: nowrap; }
    .empty { color: var(--muted); text-align: center; padding: 18px 12px; }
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
    <div class="title">⚡ 模型实验室</div>
    <span class="badge" id="tBadge">加载中…</span>
    <button class="chip" id="navOverview">概览 ›</button>
    <button class="chip" id="navTrace">追踪 ›</button>
  </div>

  <div class="toolbar" id="sourceBar">
    <button class="chip on" data-source="all">全部来源</button>
    <button class="chip" data-source="main">主代理</button>
    <button class="chip" data-source="sub">子代理</button>
    <span class="axis-lbl" id="axisLbl">TPS P50 (t/s) → × TTFT P50 (ms) ↑ · 面积∝样本数</span>
  </div>

  <div class="card">
    <div class="card-h"><span>TPS vs TTFT 气泡图</span><span class="num" id="bubbleNote"></span></div>
    <div class="bubble-wrap" id="bubbleWrap"><div class="empty">加载中…</div></div>
    <div class="hint">气泡＝同模型×线路×方法的可比组；面积∝样本数 n。分位门槛（p10≥10 / p50≥50 / p90≥30）由数据层把关，未达门槛的组不出图。速度与质量分开看：本页不是模型质量排行。</div>
  </div>

  <div class="card">
    <div class="card-h"><span>分位明细（成功/失败/取消分开）</span><span class="num" id="tableNote"></span></div>
    <div id="rows"><div class="empty">加载中…</div></div>
  </div>

  <div class="toast" id="toast"></div>

  <script>
    (function () {
      "use strict";
      var $ = function (id) { return document.getElementById(id); };
      var LOCALE = "zh-CN";
      function L(zh, en) { return LOCALE === "en" ? en : zh; }
      function esc(s) {
        return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
          return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
        });
      }
      function num(v, digits) {
        return typeof v === "number" && isFinite(v) ? v.toFixed(digits == null ? 1 : digits) : "—";
      }
      function toast(msg) {
        var t = $("toast");
        t.textContent = msg;
        t.classList.add("show");
        setTimeout(function () { t.classList.remove("show"); }, 1800);
      }

      var state = { groups: null, source: "all" };

      function visibleGroups() {
        var gs = state.groups || [];
        if (state.source === "all") return gs;
        return gs.filter(function (g) { return g.source === state.source; });
      }

      /* ---------- 气泡图（SVG；面积∝n；两轴单位独立标注） ---------- */
      function renderBubbles() {
        var gs = visibleGroups();
        var wrap = $("bubbleWrap");
        if (!gs.length) {
          wrap.innerHTML = '<div class="empty">' + esc(L("没有达到可比门槛的模型组", "no comparable model groups")) + "</div>";
          $("bubbleNote").textContent = "";
          return;
        }
        var W = 640, H = 300, PAD = 44;
        var xs = [], ys = [], ns = [], i, g;
        for (i = 0; i < gs.length; i++) {
          g = gs[i];
          if (g.tps && g.tps.p50 != null && g.ttft_ms && g.ttft_ms.p50 != null) {
            xs.push(g.tps.p50); ys.push(g.ttft_ms.p50); ns.push(g.n | 0);
          }
        }
        if (!xs.length) {
          wrap.innerHTML = '<div class="empty">' + esc(L("可比组缺少 P50（样本门槛未达）", "no p50 yet")) + "</div>";
          return;
        }
        var xmax = Math.max.apply(null, xs), ymax = Math.max.apply(null, ys);
        var nmax = Math.max.apply(null, ns);
        var sx = function (v) { return PAD + (v / (xmax || 1)) * (W - PAD - 14); };
        var sy = function (v) { return H - PAD - (v / (ymax || 1)) * (H - PAD - 18); };
        var sr = function (n) { return 4 + Math.sqrt(n / (nmax || 1)) * 16; };
        var svg = '<svg class="bubble-svg" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' +
          esc(L("TPS 对 TTFT 气泡图", "tps vs ttft bubbles")) + '">';
        svg += '<line x1="' + PAD + '" y1="' + (H - PAD) + '" x2="' + (W - 8) + '" y2="' + (H - PAD) + '" stroke="var(--zu-ui-c-border)" />';
        svg += '<line x1="' + PAD + '" y1="' + 10 + '" x2="' + PAD + '" y2="' + (H - PAD) + '" stroke="var(--zu-ui-c-border)" />';
        svg += '<text x="' + (W - 10) + '" y="' + (H - PAD + 14) + '" font-size="10" fill="var(--zu-ui-c-text-subtle)" text-anchor="end">TPS P50 (t/s) →</text>';
        svg += '<text x="10" y="16" font-size="10" fill="var(--zu-ui-c-text-subtle)">↑ TTFT P50 (ms)</text>';
        for (i = 0; i < gs.length; i++) {
          g = gs[i];
          if (g.tps == null || g.tps.p50 == null || g.ttft_ms == null || g.ttft_ms.p50 == null) continue;
          var cx = sx(g.tps.p50), cy = sy(g.ttft_ms.p50), r = sr(g.n | 0);
          svg += '<circle cx="' + cx.toFixed(1) + '" cy="' + cy.toFixed(1) + '" r="' + r.toFixed(1) +
            '" fill="var(--accent)" fill-opacity="0.35" stroke="var(--accent)" stroke-width="1"><title>' +
            esc((g.model_id || "?") + " · n=" + (g.n | 0) + " · TPS P50 " + num(g.tps.p50) + " · TTFT P50 " + num(g.ttft_ms.p50, 0) + "ms") + "</title></circle>";
          svg += '<text x="' + cx.toFixed(1) + '" y="' + (cy - r - 3).toFixed(1) + '" font-size="9" fill="var(--zu-ui-c-text-subtle)" text-anchor="middle">' +
            esc(g.model_id || "?") + "</text>";
        }
        svg += "</svg>";
        wrap.innerHTML = svg;
        $("bubbleNote").textContent = gs.length + L(" 组", " groups") + (state.source === "all" ? "" : " · " + state.source);
      }

      /* ---------- 分位明细 ---------- */
      function pct(v) { return v == null ? "—" : num(v, 0); }
      function relTxt(rel) {
        if (!rel) return "—";
        var p = function (v) { return typeof v === "number" ? Math.round(v * 100) + "%" : "—"; };
        return esc(L("成 ", "ok ")) + p(rel.completed_ratio) + " · " +
          esc(L("败 ", "err ")) + p(rel.error_ratio) + " · " +
          esc(L("取消 ", "cancel ")) + p(rel.cancel_ratio);
      }
      function renderRows() {
        var gs = visibleGroups();
        var rows = $("rows");
        if (!gs.length) {
          rows.innerHTML = '<div class="empty">' + esc(L("没有可比组", "no comparable groups")) + "</div>";
          $("tableNote").textContent = "";
          return;
        }
        var sorted = gs.slice().sort(function (a, b) { return (b.n | 0) - (a.n | 0); });
        var html = "";
        for (var i = 0; i < sorted.length; i++) {
          var g = sorted[i];
          html += '<div class="row"><span class="grow"><b>' + esc(g.model_id || L("模型未知", "unknown")) + "</b>" +
            ' <span class="tag">' + esc(g.provider_id || "—") + "</span>" +
            ' <span class="tag">' + esc(g.source || "—") + "/" + esc(g.window_from || "—") + "</span></span>" +
            '<span class="r">n=' + (g.n | 0) + " · TPS " + num(g.tps && g.tps.p50) + "/" + pct(g.tps && g.tps.p90) +
            " · TTFT " + pct(g.ttft_ms && g.ttft_ms.p50) + "/" + pct(g.ttft_ms && g.ttft_ms.p90) + "ms" +
            " · " + relTxt(g.reliability) +
            (g.retry_ratio != null ? " · retry " + Math.round(g.retry_ratio * 100) + "%" : "") + "</span></div>";
        }
        rows.innerHTML = html;
        $("tableNote").textContent = L("成功/失败/取消分开；取消不计失败", "ok/err/cancel separated; cancel is not failure");
      }

      /* ---------- 装配 ---------- */
      var PULL_MIN_MS = 8000;
      var pull = { inFlight: false, lastAt: 0, dirty: false, timer: 0 };
      function pullModels(force) {
        if (pull.inFlight) { pull.dirty = true; return; }
        var now = Date.now();
        if (!force && now - pull.lastAt < PULL_MIN_MS) {
          pull.dirty = true;
          if (!pull.timer) {
            pull.timer = setTimeout(function () { pull.timer = 0; pullModels(); }, PULL_MIN_MS - (now - pull.lastAt));
            if (pull.timer && typeof pull.timer.unref === "function") pull.timer.unref();   // 不握宿主事件循环
          }
          return;
        }
        pull.inFlight = true;
        pull.lastAt = now;
        window.zcode.callTool("performance_models", {}).then(function (r) {
          state.groups = r && r.ok === true && r.data && Array.isArray(r.data.groups) ? r.data.groups : [];
          renderBubbles(); renderRows();
        }).then(function () {
          pull.inFlight = false;
          if (pull.dirty) { pull.dirty = false; pullModels(); }
        }).catch(function () { pull.inFlight = false; });
      }

      function bind() {
        $("navOverview").onclick = function () {
          window.zcode.callTool("performance_open_overview", {}).then(function () { toast(L("已打开概览", "overview opened")); });
        };
        $("navTrace").onclick = function () {
          window.zcode.callTool("performance_open_trace", {}).then(function () { toast(L("已打开追踪", "trace opened")); });
        };
        var chips = document.querySelectorAll("#sourceBar [data-source]");
        for (var i = 0; i < chips.length; i++) {
          chips[i].onclick = (function (name, el) {
            return function () {
              state.source = name;
              var all = document.querySelectorAll("#sourceBar [data-source]");
              for (var j = 0; j < all.length; j++) all[j].classList.remove("on");
              el.classList.add("on");
              renderBubbles(); renderRows();
            };
          })(chips[i].getAttribute("data-source"), chips[i]);
        }
      }

      window.zcode.ready().then(function () {
        var hc = window.zcode.hostContext || {};
        LOCALE = window.zcode.locale || hc.locale || "zh-CN";
        document.documentElement.setAttribute("data-theme", hc.theme === "dark" ? "dark" : "light");
        window.zcode.subscribe(function (ctx) {
          if (ctx && ctx.theme) document.documentElement.setAttribute("data-theme", ctx.theme === "dark" ? "dark" : "light");
          if (ctx && ctx.locale) LOCALE = ctx.locale;
        });
        $("tBadge").textContent = L("模型实验室", "models");
        bind();
        pullModels(true);
        if (window.zcode.subscribeResource) {
          void window.zcode.subscribeResource("ui://zcode-token-usage-statusbar/perf/state");
        }
        window.zcode.onResourceUpdated(function (uri) {
          if (uri && uri !== "ui://zcode-token-usage-statusbar/perf/state") return;
          pullModels();
        });
      });
    })();
  </script>
</body>
</html>
