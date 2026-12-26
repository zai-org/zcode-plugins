<!--
  扩展视图页面（性能中心的概览路由页，P4 缺口第一页）。宿主按纯文本读取本文件作为沙箱
  页面内容（view entry）。与 extension-view-perf.js 同构：文件放插件顶层用 .js 后缀（在野
  旧版解包器只放行顶层 .py/.cjs/.js 等，子目录/.html 会断旧版自动更新）；不是 JavaScript，
  不要语法检查、不要当脚本加载。
  数据全走工具（performance_overview/models/diagnostics/recent），页面内不做第二次定时器；
  零网络零 LLM（T26 纪律）。规格行：4 个 KPI、切换单指标历史趋势、模型排行、诊断摘要、
  近期执行；不同单位不共用无标注坐标（切指标重写轴标并重新归一）。
-->
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Performance Overview</title>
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
    /* ZU 设计 Token 别名：与 perf/context/insights 三页逐字节同文；页面不写裸色字面量 */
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
    .st-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(110px, 1fr)); gap: 6px; }
    .st { background: var(--card2); border: 1px solid var(--border); border-radius: 8px; padding: 6px 8px; min-width: 0; }
    .st i { display: block; font-style: normal; font-size: 10px; color: var(--muted); }
    .st b { font-size: 13px; font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: block; }
    .bars { display: flex; align-items: flex-end; gap: 4px; height: 120px; padding: 4px 2px 0; }
    .barcol { flex: 1 1 0; display: flex; flex-direction: column; justify-content: flex-end; height: 100%; min-width: 0; }
    .barcol i { display: block; width: 100%; border-radius: 3px 3px 0 0; background: var(--accent); opacity: .75; min-height: 1px; }
    .bar-x { display: flex; justify-content: space-between; font-size: 10px; color: var(--muted); font-variant-numeric: tabular-nums; padding: 3px 2px 0; }
    .row { display: flex; align-items: center; gap: 8px; border-bottom: 1px dashed var(--border); padding: 3px 0; font-size: 11.5px; min-width: 0; }
    .row:last-child { border-bottom: none; }
    .row .grow { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 30px; }
    .row .r { font-variant-numeric: tabular-nums; color: var(--muted); white-space: nowrap; }
    .tag { font-size: 10px; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--border); color: var(--muted); white-space: nowrap; }
    .tag.observed { border-color: var(--warn); color: var(--warn); }
    .tag.possible { border-color: var(--border); color: var(--muted); }
    .tag.insufficient { border-color: var(--border); color: var(--muted); opacity: .7; }
    .dot { display: inline-block; width: 7px; height: 7px; border-radius: 999px; background: var(--ok); margin-right: 5px; vertical-align: 1px; }
    .dot.w { background: var(--warn); }
    .dot.g { background: var(--muted); }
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
    <div class="title">⚡ 生成性能 · 概览</div>
    <span class="badge" id="tBadge">加载中…</span>
    <button class="chip" id="navModels">模型 ›</button>
    <button class="chip" id="navTrace">追踪 ›</button>
  </div>

  <div class="toolbar" id="metricBar">
    <button class="chip on" data-metric="tps">加权均速</button>
    <button class="chip" data-metric="reqs">请求量</button>
    <button class="chip" data-metric="eligible">有效样本</button>
    <span class="axis-lbl" id="axisLbl"></span>
  </div>

  <div class="card">
    <div class="card-h"><span>关键指标</span><span class="num" id="kpiScope"></span></div>
    <div class="st-grid" id="kpiRow"><div class="empty">加载中…</div></div>
    <div class="hint" id="kpiHint"></div>
  </div>

  <div class="card">
    <div class="card-h"><span>单指标历史趋势</span><span class="num" id="trendRange"></span></div>
    <div id="trendBody"><div class="empty">加载中…</div></div>
  </div>

  <div class="card">
    <div class="card-h"><span>模型排行（可比组）</span><span class="num" id="modelsNote"></span></div>
    <div id="modelRows"><div class="empty">加载中…</div></div>
  </div>

  <div class="card">
    <div class="card-h"><span>诊断摘要（本地规则 · 默认静默）</span><span class="num" id="diagNote"></span></div>
    <div id="diagRows"><div class="empty">加载中…</div></div>
  </div>

  <div class="card">
    <div class="card-h"><span>近期执行（当前会话）</span></div>
    <div id="recentRows"><div class="empty">加载中…</div></div>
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
      function clock(ms) {
        if (typeof ms !== "number" || !isFinite(ms)) return "—";
        var d = new Date(ms);
        return (d.getMonth() + 1) + "/" + d.getDate() + " " +
          (d.getHours() < 10 ? "0" : "") + d.getHours() + ":" + (d.getMinutes() < 10 ? "0" : "") + d.getMinutes();
      }
      function dur(ms) {
        if (typeof ms !== "number" || !isFinite(ms) || ms < 0) return "—";
        if (ms < 60000) return (ms / 1000).toFixed(1) + "s";
        var s = Math.round(ms / 1000);
        return Math.floor(s / 60) + "m" + (s % 60 < 10 ? "0" : "") + (s % 60) + "s";
      }
      function toast(msg) {
        var t = $("toast");
        t.textContent = msg;
        t.classList.add("show");
        setTimeout(function () { t.classList.remove("show"); }, 1800);
      }

      var state = { ov: null, models: null, diag: null, recent: null, metric: "tps" };
      /* R2-P2 风暴防护：资源通知只做「标记脏」，合并拉取（在途不重入 + 最小间隔 8s）——
       * 否则 PERF_STATE_URI 每次通知都会直起 4 个 Python（绕过主进程域缓存）。 */
      var PERF_STATE_URI = "ui://zcode-token-usage-statusbar/perf/state";
      var pull = { dirty: false, inFlight: false, lastAt: 0, timer: 0 };
      var PULL_MIN_MS = 8000;
      /* G10：安全数值读取——不用 `| 0`（32 位截断：日累计 output_tokens 可过 2^31 变负数） */
      function posNum(v) { return typeof v === "number" && isFinite(v) && v >= 0 ? v : 0; }
      var METRICS = {
        tps: { label: function () { return L("加权均速 t/s", "weighted t/s"); }, unit: "t/s",
               get: function (b) { return typeof b.weighted_tps === "number" && b.weighted_tps >= 0 ? b.weighted_tps : null; } },
        reqs: { label: function () { return L("请求量（次）", "requests"); }, unit: L("次", "req"),
               get: function (b) { return posNum(b.requests); } },
        eligible: { label: function () { return L("有效速度样本（个）", "valid samples"); }, unit: L("个", "samples"),
               get: function (b) { return posNum(b.eligible); } },
      };

      function callTools(force) {
        if (pull.inFlight) { pull.dirty = true; return; }
        var now = Date.now();
        if (!force && now - pull.lastAt < PULL_MIN_MS) {
          pull.dirty = true;
          if (!pull.timer) {
            pull.timer = setTimeout(function () { pull.timer = 0; callTools(); }, PULL_MIN_MS - (now - pull.lastAt));
            if (pull.timer && typeof pull.timer.unref === "function") pull.timer.unref();   // 不握宿主事件循环
          }
          return;
        }
        pull.inFlight = true;
        pull.lastAt = now;
        /* 并行拉四路（一次性只读 CLI；失败各自降级，不互相堵）。
         * G13：任一路拒绝也不能卡死 inFlight——否则本页从此不再刷新。catch 归一后
         * 收尾段必跑（dirty 合并补拉照常）。 */
        Promise.all([
          window.zcode.callTool("performance_overview", {}).then(function (r) {
            state.ov = r && r.ok === true ? r : null;
            renderKpi(); renderTrend();
          }),
          window.zcode.callTool("performance_models", {}).then(function (r) {
            state.models = r && r.ok === true ? r : null;
            renderModels();
          }),
          window.zcode.callTool("performance_diagnostics", {}).then(function (r) {
            state.diag = r && r.ok === true ? r : null;
            renderDiag();
          }),
          window.zcode.callTool("performance_recent", {}).then(function (r) {
            state.recent = r && r.ok === true ? r : null;
            renderKpi(); renderRecent();
          }),
        ]).catch(function () { }).then(function () {
          pull.inFlight = false;
          if (pull.dirty) { pull.dirty = false; callTools(); }
        });
      }

      /* ---------- KPI ---------- */
      function renderKpi() {
        var ov = state.ov, rec = state.recent;
        var buckets = ov && ov.data && Array.isArray(ov.data.buckets) ? ov.data.buckets : [];
        /* G09：桶级覆盖状态由内核输出（uncovered/partial/complete）——未读取的桶不进求和，
         * 部分统计时主值口径改叫「样本均速/已统计请求」，空态说「还没有请求」不说「—」。 */
        var sumReq = 0, wsum = 0, wgen = 0, i, b, anyUncovered = false, anyReq = false;
        for (i = 0; i < buckets.length; i++) {
          b = buckets[i];
          if (b && b.cov === "uncovered") { anyUncovered = true; continue; }
          sumReq += posNum(b && b.requests);
          if (sumReq > 0) anyReq = true;
          if (b && typeof b.weighted_tps === "number" && b.weighted_tps >= 0 && b.gen_ms > 0) {
            wsum += posNum(b.output_tokens);
            wgen += posNum(b.gen_ms);
          }
        }
        var avg = wgen > 0 ? wsum * 1000.0 / wgen : null;
        var turns = rec && rec.data && Array.isArray(rec.data.turns) ? rec.data.turns : [];
        var lastWall = turns.length && turns[turns.length - 1] ? turns[turns.length - 1].wall_ms : null;
        var sessReq = rec && rec.data && rec.data.session ? rec.data.session.requests : null;
        var cov = ov && ov.coverage ? ov.coverage : null;
        var partial = !!(cov && cov.truncated) || anyUncovered;
        $("kpiRow").innerHTML =
          '<div class="st"><i>' + esc(partial ? L("样本均速", "sample avg") : L("窗口均速", "window avg")) + "</i><b>" + num(avg) + " t/s</b></div>" +
          '<div class="st"><i>' + esc(partial ? L("已统计请求", "requests counted") : L("范围内请求", "requests in range")) + "</i><b>" + (sumReq || "—") + "</b></div>" +
          '<div class="st"><i>' + esc(L("会话请求", "session requests")) + "</i><b>" + (typeof sessReq === "number" ? sessReq : "—") + "</b></div>" +
          '<div class="st"><i>' + esc(L("最近完成轮", "latest turn")) + "</i><b>" + esc(dur(lastWall)) + "</b></div>";
        $("kpiScope").textContent = ov && ov.data && ov.data.scope_effective
          ? (ov.data.scope_effective === "all" ? L("全部项目", "all projects") : L("当前会话", "session")) + " · " + (ov.data.days || 7) + L("天", "d")
          : "";
        $("kpiHint").textContent =
          anyUncovered ? L("部分时段尚未统计：均速只代表已扫描样本", "part of the range is not covered yet; the average covers scanned samples only")
          : (cov && cov.truncated) ? L("部分统计：触顶截断，均速只代表已扫描样本", "partial: bounded scan; the average covers scanned samples only")
          : (ov && !anyReq) ? L("这个范围内还没有请求", "no requests in this range")
          : L("覆盖完整窗口（资格口径见样本说明）", "full window coverage");
      }

      /* ---------- 单指标趋势 ---------- */
      function renderTrend() {
        var ov = state.ov;
        var buckets = ov && ov.data && Array.isArray(ov.data.buckets) ? ov.data.buckets : [];
        var body = $("trendBody");
        if (!buckets.length) {
          body.innerHTML = '<div class="empty">' + esc(L("这个范围内还没有请求", "no requests in this range")) + "</div>";
          $("trendRange").textContent = "";
          return;
        }
        var met = METRICS[state.metric];
        var vals = buckets.map(met.get);
        var max = 0, i;
        for (i = 0; i < vals.length; i++) if (vals[i] != null && vals[i] > max) max = vals[i];
        var html = '<div class="bars">';
        for (i = 0; i < buckets.length; i++) {
          var v = vals[i];
          var h = v != null && max > 0 ? Math.max(1, Math.round(v / max * 112)) : 1;
          html += '<div class="barcol"><i style="height:' + h + 'px" title="' + esc(clock(buckets[i].from_ms)) + " · " +
            esc(v == null ? "—" : v) + " " + esc(met.unit) + '"></i></div>';
        }
        html += "</div>";
        html += '<div class="bar-x"><span>' + esc(clock(buckets[0].from_ms)) + "</span><span>" +
          esc(clock(buckets[buckets.length - 1].from_ms)) + "</span></div>";
        body.innerHTML = html;
        /* 不同单位不共用无标注坐标：切指标即重写轴标（单位随指标走） */
        $("axisLbl").textContent = met.label() + (max ? " · max " + num(max, state.metric === "tps" ? 1 : 0) : "");
        $("trendRange").textContent = buckets.length + L(" 桶", " buckets");
      }

      /* ---------- 模型排行 ---------- */
      function renderModels() {
        var ms = state.models;
        var groups = ms && ms.data && Array.isArray(ms.data.groups) ? ms.data.groups : [];
        var rows = $("modelRows");
        if (!groups.length) {
          rows.innerHTML = '<div class="empty">' + esc(L("没有达到可比门槛的模型组（p10≥10 / p50≥50 等）", "no comparable model groups yet")) + "</div>";
          $("modelsNote").textContent = "";
          return;
        }
        var sorted = groups.slice().sort(function (a, b) {
          return (b.tps && b.tps.p50 ? b.tps.p50 : -1) - (a.tps && a.tps.p50 ? a.tps.p50 : -1);
        }).slice(0, 8);
        var html = "";
        for (var i = 0; i < sorted.length; i++) {
          var g = sorted[i];
          html += '<div class="row"><span class="grow">' + esc(g.model_id || L("模型未知", "unknown")) +
            '<span class="tag" style="margin-left:6px">' + esc(g.provider_id || "—") + "</span></span>" +
            '<span class="r">' + esc(L("P50 ", "P50 ") + num(g.tps && g.tps.p50)) + " t/s · n=" + (g.n | 0) + "</span></div>";
        }
        rows.innerHTML = html;
        $("modelsNote").textContent = L("只列达到可比门槛的组", "gated comparable groups only");
      }

      /* ---------- 诊断摘要 ---------- */
      function renderDiag() {
        var dg = state.diag;
        var rules = dg && dg.data && Array.isArray(dg.data.rules) ? dg.data.rules : [];
        var rows = $("diagRows");
        if (!rules.length) {
          rows.innerHTML = '<div class="empty">' + esc(L("诊断不可用", "diagnostics unavailable")) + "</div>";
          $("diagNote").textContent = "";
          return;
        }
        var html = "";
        for (var i = 0; i < rules.length; i++) {
          var r = rules[i];
          var cls = r.evidence_status === "observed" ? "observed" : r.evidence_status === "possible" ? "possible" : "insufficient";
          var dot = r.evidence_status === "observed" ? (r.severity === "critical" || r.severity === "warning" ? "w" : "") : "g";
          html += '<div class="row"><span class="r">' + esc(r.rule_id) + '</span>' +
            '<span class="tag ' + cls + '">' + (dot ? '<i class="dot ' + dot + '"></i>' : "") + esc(r.evidence_status) + "</span>" +
            '<span class="grow">' + esc(r.reason || "") + "</span>" +
            (r.evidence_status === "observed" ? '<button class="chip" data-diag-trace="' + esc(r.rule_id) + '">' + esc(L("看追踪 ›", "trace ›")) + "</button>" : "") +
            "</div>";
        }
        rows.innerHTML = html;
        var observed = rules.filter(function (r) { return r.evidence_status === "observed"; }).length;
        var scopeLbl = dg.data && dg.data.scope_effective === "session" ? L("当前会话", "session") : L("全部项目", "all projects");
        $("diagNote").textContent = L("本地规则 · 通知默认关", "local rules · notifications off by default") +
          " · " + scopeLbl + " · " + observed + L(" 条观测", " observed");
        var btns = rows.querySelectorAll("[data-diag-trace]");
        for (var k = 0; k < btns.length; k++) {
          btns[k].onclick = (function (id) {
            return function () {
              var sid = state.recent && state.recent.data && state.recent.data.session_id;
              window.zcode.callTool("performance_open_trace", sid ? { sessionId: sid } : {})
                .then(function () { toast(L("已打开追踪", "trace opened") + " · " + id); });
            };
          })(btns[k].getAttribute("data-diag-trace"));
        }
      }

      /* ---------- 近期执行 ---------- */
      function renderRecent() {
        var rec = state.recent;
        var turns = rec && rec.data && Array.isArray(rec.data.turns) ? rec.data.turns : [];
        var rows = $("recentRows");
        if (!turns.length) {
          rows.innerHTML = '<div class="empty">' + esc(rec && rec.data && rec.data.session_id ? L("还没有已完成的轮次", "no completed turns yet") : L("无会话（打开或开始一个会话后可用）", "no session yet")) + "</div>";
          return;
        }
        var html = "";
        var n = Math.min(turns.length, 10);
        for (var i = turns.length - 1; i >= turns.length - n; i--) {
          var t = turns[i];
          html += '<div class="row"><span class="grow">' + esc(clock(t.completed_at)) +
            ' · ' + esc(L((t.requests | 0) + " 次请求", (t.requests | 0) + " req")) + "</span>" +
            '<span class="r">' + num(t.weighted_tps) + " t/s · " + esc(dur(t.wall_ms)) + "</span></div>";
        }
        rows.innerHTML = html;
      }

      /* ---------- 装配 ---------- */
      function bindNav() {
        $("navTrace").onclick = function () {
          window.zcode.callTool("performance_open_trace", {}).then(function () { toast(L("已打开追踪", "trace opened")); });
        };
        $("navModels").onclick = function () {
          window.zcode.callTool("performance_open_models", {}).then(function () { toast(L("已打开模型实验室", "models opened")); });
        };
        var chips = document.querySelectorAll("#metricBar [data-metric]");
        for (var i = 0; i < chips.length; i++) {
          chips[i].onclick = (function (name, el) {
            return function () {
              state.metric = name;
              var all = document.querySelectorAll("#metricBar [data-metric]");
              for (var j = 0; j < all.length; j++) all[j].classList.remove("on");
              el.classList.add("on");
              renderTrend();
            };
          })(chips[i].getAttribute("data-metric"), chips[i]);
        }
      }

      window.zcode.ready().then(function () {
        var hc = window.zcode.hostContext || {};
        LOCALE = (window.zcode.locale) || (hc.locale) || "zh-CN";
        document.documentElement.setAttribute("data-theme", hc.theme === "dark" || (hc.themeKind === "dark") ? "dark" : "light");
        window.zcode.subscribe(function (ctx) {
          if (ctx && ctx.theme) document.documentElement.setAttribute("data-theme", ctx.theme === "dark" ? "dark" : "light");
          if (ctx && ctx.locale) LOCALE = ctx.locale;
        });
        $("tBadge").textContent = L("概览", "overview");
        bindNav();
        callTools();
        if (window.zcode.subscribeResource) {
          void window.zcode.subscribeResource("ui://zcode-token-usage-statusbar/perf/state");
        }
        window.zcode.onResourceUpdated(function (uri) {
          if (uri && uri !== PERF_STATE_URI) return;   // 只认性能中心自己的资源
          callTools();                                  // 风暴防护在 callTools 内（合并/间隔）
        });
      });
    })();
  </script>
</body>
</html>
