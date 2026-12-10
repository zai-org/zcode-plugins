#!/usr/bin/env node
/**
 * tool-leaderboard — cross-session tool token consumption leaderboard.
 *
 * Aggregates every session in ~/.zcode/cli/rollout and ranks tool consumption;
 * prints a text leaderboard and writes a standalone HTML page whose session
 * rows link to the per-session dashboards (same directory).
 *
 * Usage:
 *   node tool-leaderboard.mjs [--json] [--out <html-path>] [--top <n>] [--no-html]
 */
import fs from 'node:fs';
import path from 'node:path';
import { scanAllSessions, fmtTok } from './analyze-lib.mjs';

// suppress Node's experimental node:sqlite warning for clean CLI output
const _emitWarn = process.emitWarning.bind(process);
process.emitWarning = (w, ...a) => {
  if (String(w).includes('SQLite')) return;
  return _emitWarn(w, ...a);
};

const argv = process.argv.slice(2);
const arg = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : undefined;
};
const has = (n) => argv.includes(n);
const optTop = Number(arg('--top')) || 15;
const optJson = has('--json');
const noHtml = has('--no-html');
const optOut = arg('--out');

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function renderHtml(lb) {
  const payloadJson = JSON.stringify(lb).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>工具消耗总排行</title>
<style>
  :root { --bg:#0d1117; --panel:#161b22; --border:#30363d; --fg:#e6edf3; --dim:#8b949e; --grid:#21262d; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--fg); font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif; }
  .wrap { max-width: 1080px; margin: 0 auto; padding: 24px 20px 60px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .sub { color: var(--dim); font-size: 12.5px; margin-bottom: 18px; }
  .cards { display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:12px; margin-bottom:20px; }
  .card { background:var(--panel); border:1px solid var(--border); border-radius:10px; padding:12px 14px; }
  .card .v { font-size:22px; font-weight:650; font-variant-numeric:tabular-nums; }
  .card .l { color:var(--dim); font-size:12px; margin-top:2px; }
  .panel { background:var(--panel); border:1px solid var(--border); border-radius:10px; padding:16px 18px; margin-bottom:20px; }
  .panel h2 { font-size:14px; margin:0 0 12px; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th { text-align:left; color:var(--dim); font-weight:500; font-size:12px; padding:6px 8px; border-bottom:1px solid var(--border); }
  td { padding:6px 8px; border-bottom:1px solid var(--grid); font-variant-numeric:tabular-nums; }
  tr:last-child td { border-bottom:none; }
  td.num, th.num { text-align:right; }
  .bar-cell { position:relative; min-width:140px; }
  .bar-cell .fill { height:8px; border-radius:4px; background:#58a6ff; }
  .rank { color:var(--dim); font-variant-numeric:tabular-nums; }
  a { color:#58a6ff; text-decoration:none; }
  a:hover { text-decoration:underline; }
  .sessrow:hover td { background:#1f6feb14; cursor:pointer; }
  .top-chips { color:var(--dim); font-size:12px; }
  .foot { color:var(--dim); font-size:11.5px; margin-top:8px; }
</style>
</head>
<body>
<div class="wrap">
  <h1>🏆 工具消耗总排行</h1>
  <div class="sub">全部会话聚合 · 更新于 ${esc(new Date(lb.generatedAt).toLocaleString('zh-CN', { hour12: false }))}</div>
  <div class="cards">
    <div class="card"><div class="v">${lb.sessionCount}</div><div class="l">会话</div></div>
    <div class="card"><div class="v">${lb.totalRequests.toLocaleString()}</div><div class="l">请求总数</div></div>
    <div class="card"><div class="v">${fmtTok(lb.totalResultTokens)}</div><div class="l">工具结果累计 tokens</div></div>
    <div class="card"><div class="v">${lb.tools.length}</div><div class="l">不同工具</div></div>
  </div>
  <div class="panel"><h2>工具排行榜(全部会话累计)</h2><table id="toolTable"></table></div>
  <div class="panel"><h2>会话排行(点击行打开该会话的明细报告)</h2><table id="sessionTable"></table></div>
  <div class="foot">口径:「累计」= 结果在其后每次请求中重复计入(历史包袱的代价视角)。token 按字符估算并按各会话 usage 校准。链接指向同目录的会话明细报告(analyze-context.mjs 生成)。</div>
</div>
<script id="payload" type="application/json">${payloadJson}</script>
<script>
(function () {
  var DATA = JSON.parse(document.getElementById('payload').textContent);
  function fmt(n) { if (n == null) return '—'; if (Math.abs(n) >= 10000) return (n/1000).toFixed(1).replace(/\\.0$/, '') + 'k'; return String(Math.round(n)); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]; }); }
  var maxTool = DATA.tools.length ? DATA.tools[0].tokens : 1;
  var rows = '<tr><th>#</th><th>工具</th><th class="num">累计 tokens</th><th class="num">占比</th><th class="num">调用</th><th class="num">错误</th><th class="num">会话数</th><th style="width:26%"></th></tr>';
  DATA.tools.forEach(function (t, i) {
    rows += '<tr><td class="rank">' + (i + 1) + '</td><td>' + esc(t.tool) + '</td><td class="num">' + t.tokens.toLocaleString() + '</td>' +
      '<td class="num">' + (t.tokens / Math.max(1, DATA.totalResultTokens) * 100).toFixed(1) + '%</td>' +
      '<td class="num">' + t.calls.toLocaleString() + '</td><td class="num">' + (t.errors || '') + '</td><td class="num">' + t.sessions + '</td>' +
      '<td class="bar-cell"><div class="fill" style="width:' + Math.max(1, t.tokens / maxTool * 100) + '%"></div></td></tr>';
  });
  document.getElementById('toolTable').innerHTML = rows;
  var maxSess = DATA.sessionsList.length ? DATA.sessionsList[0].resultTokens : 1;
  var srows = '<tr><th>#</th><th>会话</th><th class="num">结果 tokens</th><th class="num">占比</th><th class="num">请求</th><th class="num">最后窗口</th><th>最贵工具 Top3</th></tr>';
  DATA.sessionsList.forEach(function (s, i) {
    var top = (s.top || []).slice(0, 3).map(function (t) { return esc(t.tool) + ' ' + fmt(t.tokens); }).join(' · ');
    var link = s.sessionId.replace(/[^\\w.-]/g, '') + '.html';
    srows += '<tr class="sessrow" onclick="location.href=\'' + link + '\'"><td class="rank">' + (i + 1) + '</td><td><a href="' + link + '">' + esc(s.sessionId.slice(0, 22)) + '</a></td>' +
      '<td class="num">' + fmt(s.resultTokens) + '</td>' +
      '<td class="num">' + (s.resultTokens / Math.max(1, DATA.totalResultTokens) * 100).toFixed(1) + '%</td>' +
      '<td class="num">' + s.requests + '</td><td class="num">' + fmt(s.lastTokens) + '</td>' +
      '<td class="top-chips">' + top + '</td></tr>';
  });
  document.getElementById('sessionTable').innerHTML = srows;
})();
</script>
</body>
</html>`;
}

const lb = await scanAllSessions({});

if (optJson) {
  console.log(JSON.stringify(lb, null, 2));
  process.exit(0);
}

// ---------- text ----------
const lines = [];
const db = lb.dbTotals;
if (db) {
  lines.push('## 🏆 工具消耗总排行(本地库 ' + db.sessionsInDb + ' 个会话,其中 ' + db.sessions + ' 个有用量 · 累计上下文消耗 ' + (db.contextTotal / 1e6).toFixed(1) + 'M tokens · ' + db.requests.toLocaleString() + ' 次请求)');
  lines.push('');
  lines.push('工具细分(基于仍有日志的 ' + lb.logCoverage + ' 个会话,结果累计 ' + lb.totalResultTokens.toLocaleString() + ' tokens)。Top ' + Math.min(optTop, lb.tools.length) + ':');
} else {
  lines.push('## 🏆 工具消耗总排行(' + lb.sessionCount + ' 个会话 · ' + lb.totalRequests.toLocaleString() + ' 次请求)');
  lines.push('');
  lines.push('工具结果累计 ' + lb.totalResultTokens.toLocaleString() + ' tokens。Top ' + Math.min(optTop, lb.tools.length) + ':');
}
lines.push('');
lines.push('| # | 工具 | 来源 | 累计 tokens | 调用 | 错误 | 会话数 |');
lines.push('|---|---|---|---|---|---|---|');
lb.tools.slice(0, optTop).forEach((t, i) => {
  const src = t.kind === 'builtin' ? '内置' : t.kind === 'plugin' ? `插件:${t.plugin}` : `MCP:${t.server}`;
  lines.push(`| ${i + 1} | ${t.tool} | ${src} | ${t.tokens.toLocaleString()} | ${t.calls.toLocaleString()} | ${t.errors || ''} | ${t.sessions} |`);
});
lines.push('');
if (lb.advice?.rows?.length) {
  lines.push('');
  lines.push('**💡 插件停用建议**(使用次数 × 定义开销综合):');
  lines.push('');
  lines.push('| 来源 | 建议 | 定义/请求 | 使用次数 | 累计消耗 |');
  lines.push('|---|---|---|---|---|');
  const VD = { off: '🟢 推荐停用', active: '🔵 使用中', minor: '⚪ 影响极小', builtin: '内置' };
  for (const r of lb.advice.rows) {
    lines.push(`| ${r.source} | ${VD[r.verdict]} | ${fmtTok(r.def)} | ${r.calls.toLocaleString()} | ${r.resultTokens ? fmtTok(r.resultTokens) : ''} |`);
  }
  if (lb.advice.savingsTotal > 0) lines.push(`停用全部 🟢 项,每请求可省约 ${fmtTok(lb.advice.savingsTotal)} tokens。`);
}

const sessKey = (s) => (s.contextTotal != null ? s.contextTotal : s.resultTokens);
lines.push('**会话排行**(按上下文消耗): ' + [...lb.sessionsList].sort((a, b) => sessKey(b) - sessKey(a)).slice(0, 6).map((s, i) => `${i + 1}. ${s.name || s.sessionId} ${fmtTok(sessKey(s))}${s.logsAvailable ? '' : '(日志已清理)'}`).join(' · '));
console.log(lines.join('\n'));

if (!noHtml) {
  let out = optOut || path.join(process.cwd(), '.zcode', 'context-visualizer', 'leaderboard.html');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, renderHtml(lb));
  console.log('');
  console.log('📄 总榜页面: ' + out);
  console.log('   (会话行可点击跳转到同目录的会话明细报告;先用 analyze-context.mjs 生成对应会话即可)');
}
