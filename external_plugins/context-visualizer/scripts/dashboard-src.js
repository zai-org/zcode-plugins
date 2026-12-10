/**
 * dashboard-src.js — client-side rendering for the context-visualizer dashboard.
 *
 * Used in two ways:
 *  1. Static HTML report: auto-renders from <script id="payload" type="application/json">.
 *  2. ZCode panel (ui/panel-src.js): calls window.CV.render(data) with tool-call data.
 */
(function () {
  'use strict';

  var LABELS = {
    systemPrompt: '系统提示词', toolDefs: '工具定义', user: '用户消息', assistant: '助手回复',
    reasoning: '思考推理', calls: '工具调用参数', injected: '注入的系统内容', results: '工具结果', media: '图片/视频',
  };
  var COLORS = {
    systemPrompt: '#79c0ff', toolDefs: '#d2a8ff', user: '#7ee787', assistant: '#ffa657',
    reasoning: '#bc8cff', calls: '#f2cc60', injected: '#8b949e', results: '#ff7b72', media: '#e3b341',
  };
  var CATS = ['toolDefs', 'results', 'systemPrompt', 'reasoning', 'assistant', 'calls', 'user', 'injected', 'media'];

  function fmt(n) {
    if (n == null) return '—';
    if (Math.abs(n) >= 10000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
    return String(Math.round(n));
  }
  function pct(n, d) { return d > 0 ? (n / d * 100) : 0; }
  function pctS(n, d) { var p = pct(n, d); return (p >= 10 ? p.toFixed(1) : p.toFixed(2)).replace(/\.0$/, '') + '%'; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]; }); }
  function fmtT(s) {
    if (!s) return '';
    var d = new Date(s);
    if (isNaN(d)) return esc(s);
    return d.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function render(data) {
    var win = data.window;
    var sel = data.last;
    var tip = document.getElementById('tip');

    // ---- KPI cards ----
    function renderCards() {
      var s = data.session, L = data.requests[sel], P = data.requests[sel - 1];
      var d = P ? L.est.total - P.est.total : 0;
      var perReq = data.requests.length > 1 ? Math.round((data.requests[data.last].est.total - data.requests[0].est.total) / (data.requests.length - 1)) : 0;
      var html = '';
      html += '<div class="card"><div class="v">' + fmt(L.est.total) + '</div><div class="l">当前上下文 tokens</div><div class="s">第 ' + (sel + 1) + ' / ' + s.requests + ' 次请求' + (sel > 0 ? ' · 较上次 ' + (d >= 0 ? '+' : '') + fmt(d) : '') + '</div></div>';
      html += '<div class="card"><div class="v">' + pctS(L.usage.cached, L.est.total) + '</div><div class="l">缓存命中率</div><div class="s">缓存读 ' + fmt(L.usage.cached) + ' / 新输入 ' + fmt(L.usage.input) + '</div></div>';
      html += '<div class="card"><div class="v">' + pctS(L.est.total, win) + '</div><div class="l">窗口占用(' + fmt(win) + ')</div><div class="s">剩余约 ' + fmt(Math.max(0, win - L.est.total)) + ' tokens</div></div>';
      html += '<div class="card"><div class="v">' + fmt(s.tokensCached + s.tokensIn) + '</div><div class="l">会话累计输入</div><div class="s">其中缓存 ' + fmt(s.tokensCached) + ' · 输出 ' + fmt(s.tokensOut) + '</div></div>';
      html += '<div class="card"><div class="v">+' + fmt(perReq) + '</div><div class="l">平均每请求增长</div><div class="s">' + s.requests + ' 次请求 · ' + esc(s.models) + '</div></div>';
      document.getElementById('cards').innerHTML = html;
      document.getElementById('lgCache').textContent = fmt(L.usage.cached);
      document.getElementById('lgFresh').textContent = fmt(L.usage.input);
    }

    // ---- growth chart (SVG stacked bars) ----
    function renderChart() {
      var R = data.requests, n = R.length;
      var W = 1000, H = 240, padL = 46, padB = 22, padT = 10;
      var innerW = W - padL - 8, innerH = H - padB - padT;
      var maxV = Math.max.apply(null, R.map(function (r) { return r.est.total; }).concat([win]));
      maxV = Math.max(maxV, win);
      var bw = Math.max(2, innerW / n - Math.min(2, innerW / n * 0.25));
      var svg = ['<svg viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;height:auto;display:block">'];
      for (var g = 0; g <= 4; g++) {
        var yv = maxV * g / 4, y = padT + innerH - innerH * g / 4;
        svg.push('<line x1="' + padL + '" y1="' + y + '" x2="' + (W - 8) + '" y2="' + y + '" stroke="var(--grid)" stroke-width="1"/>');
        svg.push('<text x="' + (padL - 6) + '" y="' + (y + 3) + '" text-anchor="end">' + fmt(yv) + '</text>');
      }
      var wy = padT + innerH - innerH * (win / maxV);
      svg.push('<line x1="' + padL + '" y1="' + wy + '" x2="' + (W - 8) + '" y2="' + wy + '" stroke="#f85149" stroke-width="1" stroke-dasharray="5 4" opacity="0.8"/>');
      svg.push('<text x="' + (W - 10) + '" y="' + (wy - 4) + '" text-anchor="end" fill="#f85149">窗口 ' + fmt(win) + '</text>');
      for (var i = 0; i < n; i++) {
        var r = R[i];
        var x = padL + (i + 0.5) * innerW / n - bw / 2;
        var hC = innerH * (r.usage.cached / maxV);
        var hF = innerH * (r.usage.input / maxV);
        var yC = padT + innerH - hC;
        var yF = yC - hF;
        svg.push('<g class="bar" data-i="' + i + '" style="cursor:pointer">');
        svg.push('<rect x="' + x + '" y="' + padT + '" width="' + bw + '" height="' + innerH + '" fill="transparent"/>');
        if (hC > 0) svg.push('<rect x="' + x + '" y="' + yC + '" width="' + bw + '" height="' + hC + '" fill="#1f6feb" rx="1"/>');
        if (hF > 0) svg.push('<rect x="' + x + '" y="' + yF + '" width="' + bw + '" height="' + hF + '" fill="#58a6ff" rx="1"/>');
        svg.push('</g>');
      }
      [[0, 'start'], [n - 1, 'end'], [sel, 'middle']].forEach(function (p) {
        if (n <= 1 && p[0] !== 0) return;
        var x = padL + (p[0] + 0.5) * innerW / n;
        svg.push('<text x="' + x + '" y="' + (H - 6) + '" text-anchor="' + p[1] + '">#' + (p[0] + 1) + '</text>');
      });
      svg.push('</svg>');
      var el = document.getElementById('chart');
      el.innerHTML = svg.join('');
      el.querySelectorAll('.bar').forEach(function (g2) {
        var i = Number(g2.getAttribute('data-i'));
        g2.addEventListener('click', function () { select(i); });
        g2.addEventListener('mousemove', function (ev) { showTip(ev, i); });
        g2.addEventListener('mouseleave', hideTip);
      });
      markSelected();
    }
    function markSelected() {
      document.querySelectorAll('#chart .bar').forEach(function (g) {
        var i = Number(g.getAttribute('data-i'));
        g.querySelectorAll('rect').forEach(function (rct) {
          if (i === sel && rct.getAttribute('fill') !== 'transparent') {
            rct.setAttribute('stroke', 'currentColor');
            rct.setAttribute('stroke-width', '1.2');
          } else {
            rct.removeAttribute('stroke');
          }
        });
      });
    }
    function showTip(ev, i) {
      var r = data.requests[i];
      tip.innerHTML = '<div class="t">#' + (i + 1) + ' · ' + fmtT(r.t) + ' · ' + esc(r.model) + (r.src && r.src !== 'main_turn' ? ' · ' + esc(r.src) : '') + '</div>' +
        '上下文 <b>' + fmt(r.est.total) + '</b> tokens(窗口 ' + pctS(r.est.total, win) + ')<br>缓存 ' + fmt(r.usage.cached) + ' (' + pctS(r.usage.cached, r.est.total) + ') · 新输入 ' + fmt(r.usage.input) + ' · 输出 ' + fmt(r.usage.output) + '<br>最大来源: ' + topCat(r);
      tip.style.display = 'block';
      tip.style.left = Math.min(window.innerWidth - 340, ev.clientX + 14) + 'px';
      tip.style.top = (ev.clientY + 14) + 'px';
    }
    function topCat(r) {
      var best = null, bv = -1;
      for (var k in r.est.cat) { if (LABELS[k] && r.est.cat[k] > bv) { bv = r.est.cat[k]; best = k; } }
      return best ? (LABELS[best] + ' ' + fmt(bv)) : '—';
    }
    function hideTip() { if (tip) tip.style.display = 'none'; }

    // ---- breakdown detail ----
    function renderDetail() {
      var r = data.requests[sel];
      document.getElementById('detailTitle').textContent = '#' + (sel + 1) + ' 次请求的占用构成 — ' + fmt(r.est.total) + ' tokens';
      var total = r.est.total || 1;
      var entries = CATS.map(function (k) { return { k: k, v: r.est.cat[k] || 0 }; }).filter(function (e) { return e.v > 0; });
      document.getElementById('stacked').innerHTML = entries.map(function (e) {
        return '<div style="width:' + (e.v / total * 100) + '%;background:' + COLORS[e.k] + '" title="' + LABELS[e.k] + '"></div>';
      }).join('');
      document.getElementById('catLegend').innerHTML = entries.map(function (e) {
        return '<span><span class="dot" style="background:' + COLORS[e.k] + '"></span>' + LABELS[e.k] + ' <b>' + fmt(e.v) + '</b> (' + pctS(e.v, total) + ')</span>';
      }).join('');
      var rows = '<tr><th>类别</th><th class="num">tokens</th><th class="num">占比</th><th style="width:34%"></th></tr>';
      entries.forEach(function (e) {
        rows += '<tr><td><span class="dot" style="background:' + COLORS[e.k] + '"></span>' + LABELS[e.k] + '</td>' +
          '<td class="num">' + e.v.toLocaleString() + '</td><td class="num">' + pctS(e.v, total) + '</td>' +
          '<td class="bar-cell"><div class="fill" style="width:' + Math.max(1, e.v / total * 100) + '%;background:' + COLORS[e.k] + '"></div></td></tr>';
      });
      document.getElementById('catTable').innerHTML = rows;
      var res = r.est.topResults || [];
      var rt = '<tr><th>工具</th><th class="num">tokens</th><th class="num">占比</th><th class="num">调用</th><th style="width:30%"></th></tr>';
      res.forEach(function (e) {
        var rel = pct(e.tokens, r.est.cat.results || 1);
        rt += '<tr><td>' + esc(e.name) + (e.errors ? ' <span style="color:#ff7b72">' + e.errors + '错</span>' : '') + '</td>' +
          '<td class="num">' + fmt(e.tokens) + '</td><td class="num">' + pctS(e.tokens, total) + '</td><td class="num">' + e.calls + '</td>' +
          '<td class="bar-cell"><div class="fill" style="width:' + Math.max(1, rel) + '%;background:#ff7b72"></div></td></tr>';
      });
      document.getElementById('resTable').innerHTML = res.length ? rt : '<tr><td style="color:var(--dim)">无数据</td></tr>';
      var li = (r.est.largest || []).map(function (e) {
        return '<li><b>' + esc(e.tool) + '</b> <span class="meta">' + fmt(e.tokens) + ' tokens</span>' +
          (e.brief ? '<br><code>' + esc(e.brief) + '</code>' : '') +
          (e.snip ? '<div class="snip">' + esc(e.snip) + '</div>' : '') + '</li>';
      }).join('');
      document.getElementById('itemList').innerHTML = li || '<li style="color:var(--dim);list-style:none;margin-left:-18px">无数据</li>';
      var defs = r.est.topToolDefs || [];
      var dt = '<tr><th>工具</th><th class="num">tokens</th><th style="width:40%"></th></tr>';
      var dmax = defs.length ? defs[0].tokens : 1;
      defs.slice(0, 10).forEach(function (e) {
        dt += '<tr><td>' + esc(e.name) + '</td><td class="num">' + fmt(e.tokens) + '</td>' +
          '<td class="bar-cell"><div class="fill" style="width:' + Math.max(1, e.tokens / dmax * 100) + '%;background:#d2a8ff"></div></td></tr>';
      });
      document.getElementById('defTable').innerHTML = defs.length ? dt : '<tr><td style="color:var(--dim)">无数据</td></tr>';
    }

    function renderGauge() {
      var L = data.requests[sel];
      var p = Math.min(100, pct(L.est.total, win));
      document.getElementById('gaugeFill').style.width = p + '%';
      var srcNote = data.windowSource === 'auto' ? '（按模型自动检测' + (data.modelId ? '· ' + data.modelId : '') + '）' : data.windowSource === 'fallback' ? '（未识别模型，按默认 200k）' : '';
      document.getElementById('gaugeLbl').textContent = '选中请求(#' + (sel + 1) + ')填充窗口: ' + L.est.total.toLocaleString() + ' / ' + win.toLocaleString() + ' tokens (' + pctS(L.est.total, win) + ')' + srcNote;
    }

    // ---- tool cost bill: decide which plugin/MCP server to disable ----
    function renderBill() {
      var bill = data.toolBill || {};
      var defs = bill.defGroups || [];
      var defTotal = defs.reduce(function (s, g) { return s + g.tokens; }, 0) || 1;
      var L = data.requests[sel];
      var defTable = '<tr><th>来源</th><th class="num">定义 tokens/请求</th><th class="num">占定义</th><th class="num">占窗口</th><th>最贵的工具</th></tr>';
      defs.forEach(function (g) {
        var top = (g.tools || []).slice(0, 3).map(function (t) { return t.name + ' ' + fmt(t.tokens); }).join(' · ');
        defTable += '<tr><td>' + esc(g.source) + '</td>' +
          '<td class="num">' + fmt(g.tokens) + '</td>' +
          '<td class="num">' + pctS(g.tokens, defTotal) + '</td>' +
          '<td class="num">' + pctS(g.tokens, win) + '</td>' +
          '<td style="font-size:12px;color:var(--dim)">' + esc(top) + '</td></tr>';
      });
      var el1 = document.getElementById('defBillTable');
      if (el1) el1.innerHTML = defs.length ? defTable : '<tr><td style="color:var(--dim)">无数据</td></tr>';
      var hint = document.getElementById('defBillHint');
      if (hint) {
        var biggest = defs.filter(function (g) { return g.kind === 'plugin'; })[0] || defs[0];
        hint.textContent = biggest
          ? '定义是每次请求的固定占用(缓存命中只省钱不省窗口)。停用「' + biggest.source.replace('plugin:', '') + '」每请求可省约 ' + fmt(biggest.tokens) + ' tokens。'
          : '';
      }
      var res = bill.resultGroups || [];
      var resTotal = res.reduce(function (s, g) { return s + g.tokens; }, 0) || 1;
      var resTable = '<tr><th>来源</th><th class="num">结果 tokens(累计)</th><th class="num">占比</th><th class="num">调用</th><th class="num">错误</th><th>最贵工具</th></tr>';
      res.forEach(function (g) {
        resTable += '<tr><td>' + esc(g.source) + '</td>' +
          '<td class="num">' + fmt(g.tokens) + '</td>' +
          '<td class="num">' + pctS(g.tokens, resTotal) + '</td>' +
          '<td class="num">' + g.calls + '</td>' +
          '<td class="num">' + (g.errors || '') + '</td>' +
          '<td style="font-size:12px;color:var(--dim)">' + esc(g.topTool || '') + '</td></tr>';
      });
      var el2 = document.getElementById('resBillTable');
      if (el2) el2.innerHTML = res.length ? resTable : '<tr><td style="color:var(--dim)">无数据</td></tr>';
      var el3 = document.getElementById('billSubline');
      if (el3) el3.textContent = '定义 ' + fmt(defTotal) + ' tokens/请求 × ' + data.session.requests + ' 次请求 · 结果累计 ' + fmt(resTotal) + ' tokens';
      // ③ 零调用工具：定义税照付却从未被调用——停用候选
      var z = (data.toolBill && data.toolBill.perTool) || null;
      var zt = document.getElementById('zombieTable');
      var zh = document.getElementById('zombieHint');
      if (zt && z && z.unused) {
        var zrows = '<tr><th>工具</th><th>来源</th><th>处置</th><th class="num">定义 tokens/请求</th><th class="num">占窗口</th></tr>';
        var dis = 0;
        z.unused.slice(0, 25).forEach(function (t) {
          var badge = t.kind === 'builtin' ? '<span class="srcbadge b-builtin">内置</span>' : t.kind === 'plugin' ? '<span class="srcbadge b-plugin">插件:' + esc(t.plugin) + '</span>' : '<span class="srcbadge b-mcp">MCP:' + esc(t.server) + '</span>';
          var verdict = t.kind === 'builtin'
            ? '<span class="srcbadge b-builtin">随宿主</span>'
            : '<span class="advice-badge a-off">🟢 可停用</span>';
          if (t.kind !== 'builtin') dis += t.def;
          zrows += '<tr><td>' + esc(t.tool) + '</td><td>' + badge + '</td><td>' + verdict + '</td>' +
            '<td class="num">' + fmt(t.def) + '</td><td class="num">' + pctS(t.def, win) + '</td></tr>';
        });
        zt.innerHTML = z.unused.length ? zrows : '<tr><td style="color:var(--dim)">没有零调用工具</td></tr>';
        if (zh) {
          zh.textContent = z.unusedTotal > 0
            ? '共 ' + z.unusedTotal + ' 个零调用工具，合计 ' + fmt(z.unusedSavings) + ' tokens/请求' +
              (dis > 0 ? '；其中插件/MCP 来源 ' + fmt(dis) + ' tokens 可通过停用对应插件/MCP server 省下' : '') +
              '。内置工具无法单独停用，列出仅为展示固定开销构成。'
            : '所有已定义的工具都有过调用。';
        }
      } else if (zt) {
        zt.innerHTML = '<tr><td style="color:var(--dim)">无数据</td></tr>';
      }
    }

    function select(i) {
      sel = Math.max(0, Math.min(data.requests.length - 1, i));
      renderCards(); markSelected(); renderDetail(); renderGauge();
    }

    var winSel = document.getElementById('winSel');
    if (winSel) {
      if (winSel.value !== String(win) && !winSel.querySelector('option[value="' + win + '"]')) {
        var o = document.createElement('option');
        o.value = String(win);
        o.textContent = '自动 ' + fmt(win);
        winSel.insertBefore(o, winSel.firstChild);
      }
      winSel.value = String(win);
      winSel.onchange = function () {
        win = Number(this.value); renderChart(); renderCards(); renderGauge();
      };
    }

    renderCards(); renderChart(); renderDetail(); renderGauge(); renderBill();
  }

  // ---- cross-session leaderboard view ----
  function renderLeaderboard(lb) {
    function el2(id) { return document.getElementById(id); }
    var win = lb.window || 200000;
    var tools = lb.tools || [];
    var sess = lb.sessionsList || [];
    var db = lb.dbTotals;
    // KPI cards — full-history totals when the usage db is available
    var cards = el2('lbCards');
    if (cards) {
      var cardData = db
        ? [
            ['会话(全部历史)', db.sessions],
            ['请求总数', db.requests.toLocaleString()],
            ['上下文消耗合计', fmt(db.contextTotal)],
            ['其中缓存读取', fmt(db.cached)],
            ['输出 tokens', fmt(db.output)],
          ]
        : [
            ['会话', lb.sessionCount],
            ['请求总数', (lb.totalRequests || 0).toLocaleString()],
            ['结果累计 tokens', fmt(lb.totalResultTokens)],
            ['不同工具', tools.length],
          ];
      cards.innerHTML = cardData.map(function (c) {
        return '<div class="card"><div class="v">' + c[1] + '</div><div class="l">' + c[0] + '</div></div>';
      }).join('');
    }
    var cov = el2('lbCoverage');
    if (cov) {
      cov.textContent = db
        ? '本地库共 ' + db.sessionsInDb + ' 个会话,其中 ' + db.sessions + ' 个有用量记录(全部列出);工具细分基于仍有 model-io 日志的 ' + lb.logCoverage + ' 个会话,其余日志已被 ZCode 轮转清理。'
        : '未找到使用统计库,以下仅覆盖有日志的 ' + lb.sessionCount + ' 个会话。';
    }
    var maxTool = tools.length ? tools[0].tokens : 1;
    var trows = '<tr><th>#</th><th>工具</th><th>来源</th><th class="num">累计 tokens</th><th class="num">占比</th><th class="num">调用</th><th class="num">错误</th><th class="num">会话数</th><th style="width:22%"></th></tr>';
    tools.forEach(function (t, i) {
      var badge;
      if (t.kind === 'builtin') badge = '<span class="srcbadge b-builtin">内置</span>';
      else if (t.kind === 'plugin') badge = '<span class="srcbadge b-plugin" title="停用插件 ' + esc(t.plugin) + ' 可省去该工具">插件:' + esc(t.plugin) + '</span>';
      else badge = '<span class="srcbadge b-mcp" title="停用 MCP server ' + esc(t.server) + ' 可省去该工具">MCP:' + esc(t.server) + '</span>';
      trows += '<tr><td class="rank">' + (i + 1) + '</td><td>' + esc(t.tool) + '</td><td>' + badge + '</td><td class="num">' + t.tokens.toLocaleString() + '</td>' +
        '<td class="num">' + pctS(t.tokens, lb.totalResultTokens || 1) + '</td>' +
        '<td class="num">' + t.calls.toLocaleString() + '</td><td class="num">' + (t.errors || '') + '</td><td class="num">' + t.sessions + '</td>' +
        '<td class="bar-cell"><div class="fill" style="width:' + Math.max(1, t.tokens / maxTool * 100) + '%;background:#58a6ff"></div></td></tr>';
    });
    var t1 = el2('lbToolTable');
    if (t1) t1.innerHTML = tools.length ? trows : '<tr><td style="color:var(--dim)">无数据</td></tr>';
    var srows = '<tr><th>#</th><th>会话</th><th class="num">上下文消耗(累计)</th><th class="num">输出</th><th class="num">请求</th><th class="num">最后窗口</th><th>状态 / 最贵工具</th></tr>';
    sess.forEach(function (s, i) {
      var displayName = s.name || s.sessionId;
      var idShort = esc(s.sessionId.slice(0, 14)) + '…';
      var top = (s.top || []).slice(0, 3).map(function (t) { return esc(t.tool) + ' ' + fmt(t.tokens); }).join(' · ');
      var status = s.logsAvailable
        ? '<span class="srcbadge b-mcp">可下钻</span> <span class="top-chips">' + top + '</span>'
        : '<span class="srcbadge b-builtin" title="model-io 日志已被轮转清理,无法按工具细分">日志已清理</span>';
      srows += '<tr' + (s.logsAvailable ? ' class="sessrow" data-session="' + esc(s.sessionId) + '"' : '') + ' title="' + esc(s.sessionId) + '"><td class="rank">' + (i + 1) + '</td>' +
        '<td><div class="sessname">' + esc(displayName.length > 40 ? displayName.slice(0, 40) + '…' : displayName) + '</div><div class="sessid">' + idShort + '</div></td>' +
        '<td class="num">' + fmt(s.contextTotal != null ? s.contextTotal : s.resultTokens) + '</td>' +
        '<td class="num">' + fmt(s.output != null ? s.output : '') + '</td>' +
        '<td class="num">' + s.requests + '</td><td class="num">' + fmt(s.lastContext != null ? s.lastContext : s.lastTokens) + '</td>' +
        '<td>' + status + '</td></tr>';
    });
    var t2 = el2('lbSessTable');
    if (t2) {
      t2.innerHTML = sess.length ? srows : '<tr><td style="color:var(--dim)">无数据</td></tr>';
      t2.querySelectorAll('tr.sessrow').forEach(function (tr) {
        tr.addEventListener('click', function () {
          if (window.CV && typeof window.CV.onSessionOpen === 'function') window.CV.onSessionOpen(tr.getAttribute('data-session'));
        });
      });
    }
    // ---- plugin disable advice ----
    var adv = lb.advice;
    var aTable = el2('adviceTable');
    var aHint = el2('adviceHint');
    if (aTable && adv && adv.rows) {
      var VERDICTS = {
        off: ['a-off', '🟢 推荐停用'],
        active: ['a-active', '🔵 使用中'],
        minor: ['a-minor', '⚪ 影响极小'],
        builtin: ['a-builtin', '内置'],
      };
      var arows = '<tr><th>来源</th><th>建议</th><th class="num">定义 tokens/请求</th><th class="num">占窗口</th><th class="num">使用次数</th><th class="num">累计消耗</th></tr>';
      adv.rows.forEach(function (r) {
        var v = VERDICTS[r.verdict] || VERDICTS.minor;
        var title = r.verdict === 'off' ? '近期无调用,停用即省 ' + fmt(r.def) + ' tokens/请求'
          : r.verdict === 'active' ? '有 ' + r.calls.toLocaleString() + ' 次调用,定义+消耗是使用成本'
          : r.verdict === 'builtin' ? 'ZCode 内置工具,无法停用'
          : '开销太小,不值得折腾';
        arows += '<tr title="' + title + '"><td>' + esc(r.source) + '</td>' +
          '<td><span class="advice-badge ' + v[0] + '">' + v[1] + '</span></td>' +
          '<td class="num">' + fmt(r.def) + '</td>' +
          '<td class="num">' + pctS(r.def, win) + '</td>' +
          '<td class="num">' + r.calls.toLocaleString() + '</td>' +
          '<td class="num">' + (r.resultTokens ? fmt(r.resultTokens) : '') + '</td></tr>';
      });
      aTable.innerHTML = arows;
      if (aHint) {
        var base = adv.savingsTotal > 0
          ? '停用全部「🟢 推荐停用」项,每请求可省约 ' + fmt(adv.savingsTotal) + ' tokens (' + pctS(adv.savingsTotal, win) + ' 窗口)。'
          : '没有发现明显的定义税浪费。';
        var cvNote = adv.rows.some(function (r) { return r.verdict === 'off' && r.source.indexOf('context-visualizer') >= 0; })
          ? ' 注:本插件的面板查看走资源通道,不消耗模型上下文;🟢 仅指 Agent 调用路径。'
          : '';
        aHint.textContent = base + ' 定义开销取自最近一次请求。' + cvNote;
      }
    } else if (aTable) {
      aTable.innerHTML = '<tr><td style="color:var(--dim)">无数据</td></tr>';
    }
    var sub = el2('lbSubline');
    if (sub) sub.textContent = '更新于 ' + new Date(lb.generatedAt).toLocaleTimeString('zh-CN', { hour12: false });
  }

  window.CV = { render: render, renderLeaderboard: renderLeaderboard, LABELS: LABELS, COLORS: COLORS };
  // source badge styles (shared with the static leaderboard page)
  var badgeCss = document.createElement('style');
  badgeCss.textContent = '.srcbadge{display:inline-block;padding:0 7px;border-radius:99px;font-size:10.5px;line-height:18px;white-space:nowrap}' +
    '.b-builtin{background:#8b949e26;color:var(--dim)}' +
    '.b-plugin{background:#7ee78722;color:#3fb950}' +
    '.b-mcp{background:#79c0ff22;color:#58a6ff}' +
    '.sessname{font-weight:600;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:260px}' +
    '.sessid{color:var(--dim);font-size:10.5px;font-variant-numeric:tabular-nums}';
  document.head.appendChild(badgeCss);

  // auto-render for the static HTML report
  var el = document.getElementById('payload');
  if (el) {
    try { render(JSON.parse(el.textContent)); } catch (e) { console.error('dashboard render failed:', e); }
  }
})();
