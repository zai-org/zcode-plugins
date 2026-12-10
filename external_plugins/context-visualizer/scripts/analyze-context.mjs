#!/usr/bin/env node
/**
 * context-visualizer CLI — analyze ZCode session model-io logs and produce a
 * magpie-style local HTML report of what occupies the context window.
 *
 * Usage:
 *   node analyze-context.mjs [--session <id-prefix>] [--list] [--json]
 *                            [--out <html-path>] [--window <tokens>] [--open]
 *                            [--top <n>]
 *
 * Analysis logic lives in ./analyze-lib.mjs (shared with the MCP panel server).
 */
import fs from 'node:fs';
import path from 'node:path';
import { analyzeSession, listSessions, fmtTok, toolBillSummary } from './analyze-lib.mjs';

// ---------- CLI ----------
const argv = process.argv.slice(2);
const arg = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : undefined;
};
const has = (name) => argv.includes(name);
const optSession = arg('--session');
const optOut = arg('--out');
const optWindow = Number(arg('--window')) || undefined;
const optTop = Number(arg('--top')) || 12;
const optOpen = has('--open');
const optJson = has('--json');
const optList = has('--list');

if (optList) {
  const sessions = listSessions();
  if (!sessions.length) { console.log('未找到会话日志: ~/.zcode/cli/rollout'); process.exit(0); }
  console.log('| 会话 | 大小 | 最后活动 |');
  console.log('|---|---|---|');
  for (const s of sessions) {
    console.log(`| ${s.sessionId} | ${(s.sizeBytes / 1024).toFixed(0)}K | ${new Date(s.mtime).toLocaleString('zh-CN', { hour12: false })} |`);
  }
  process.exit(0);
}

const CAT_LABELS = {
  systemPrompt: '系统提示词', toolDefs: '工具定义', user: '用户消息', assistant: '助手回复',
  reasoning: '思考推理', calls: '工具调用参数', injected: '注入的系统内容', results: '工具结果', media: '图片/视频',
};

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function renderHtml(data) {
  const payloadJson = JSON.stringify(data).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>上下文占用 — ${esc(data.session.id)}</title>
<style>
  :root { --bg:#0d1117; --panel:#161b22; --border:#30363d; --fg:#e6edf3; --dim:#8b949e; --accent:#58a6ff; }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--fg); font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif; }
  .wrap { max-width: 1080px; margin: 0 auto; padding: 24px 20px 60px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .sub { color: var(--dim); font-size: 12.5px; margin-bottom: 20px; }
  .sub code { background:var(--panel); border:1px solid var(--border); border-radius:6px; padding:1px 6px; }
  .cards { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:12px; margin-bottom:20px; }
  .card { background:var(--panel); border:1px solid var(--border); border-radius:10px; padding:12px 14px; }
  .card .v { font-size:22px; font-weight:650; font-variant-numeric:tabular-nums; }
  .card .l { color:var(--dim); font-size:12px; margin-top:2px; }
  .card .s { font-size:11.5px; margin-top:4px; color:var(--dim); }
  .panel { background:var(--panel); border:1px solid var(--border); border-radius:10px; padding:16px 18px; margin-bottom:20px; }
  .panel h2 { font-size:14px; margin:0 0 12px; color:var(--fg); }
  .toolbar { display:flex; align-items:center; gap:10px; margin-bottom:10px; flex-wrap:wrap; }
  .toolbar select { background:#0d1117; color:var(--fg); border:1px solid var(--border); border-radius:6px; padding:4px 8px; font-size:12.5px; }
  .chip { display:inline-block; border:1px solid var(--border); border-radius:99px; padding:1px 10px; font-size:11.5px; color:var(--dim); }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th { text-align:left; color:var(--dim); font-weight:500; font-size:12px; padding:6px 8px; border-bottom:1px solid var(--border); }
  td { padding:6px 8px; border-bottom:1px solid #21262d; font-variant-numeric:tabular-nums; }
  tr:last-child td { border-bottom:none; }
  td.num, th.num { text-align:right; }
  .bar-cell { position:relative; min-width:120px; }
  .bar-cell .fill { height:8px; border-radius:4px; }
  .dot { display:inline-block; width:9px; height:9px; border-radius:3px; margin-right:7px; vertical-align:baseline; }
  .stacked { display:flex; height:26px; border-radius:8px; overflow:hidden; border:1px solid var(--border); margin:6px 0 4px; }
  .stacked > div { min-width:0; }
  .legend { display:flex; flex-wrap:wrap; gap:6px 14px; font-size:12px; color:var(--dim); margin-top:8px; }
  .legend span b { color:var(--fg); font-weight:600; }
  .gauge { margin-top:10px; }
  .gauge .track { height:14px; background:#21262d; border-radius:7px; overflow:hidden; }
  .gauge .fill { height:100%; background:linear-gradient(90deg,#2ea043,#f2cc60 70%,#f85149); border-radius:7px; transition:width .3s; }
  .gauge .lbl { font-size:12px; color:var(--dim); margin-top:4px; }
  .tip { position:fixed; pointer-events:none; background:#1c2128; border:1px solid var(--border); border-radius:8px; padding:8px 10px; font-size:12px; display:none; z-index:9; box-shadow:0 4px 16px #000a; max-width:320px; }
  .tip .t { color:var(--dim); font-size:11px; margin-bottom:3px; }
  svg text { font-size:10px; fill:var(--dim); }
  .items li { margin:7px 0; }
  .items .meta { color:var(--dim); font-size:12px; }
  .items code { background:#21262d; border-radius:5px; padding:1px 6px; font-size:12px; }
  .snip { color:var(--dim); font-size:12px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:560px; }
  .foot { color:var(--dim); font-size:11.5px; margin-top:8px; }
  a { color:var(--accent); }
</style>
</head>
<body>
<div class="wrap">
  <h1>🧩 上下文占用可视化</h1>
  <div class="sub">
    会话 <code>${esc(data.session.id)}</code> · 模型 <code>${esc(data.session.models)}</code> ·
    ${data.session.requests} 次请求 · ${data.session.msgCount} 条消息 ·
    日志 ${esc(data.session.file)}
  </div>

  <div class="cards" id="cards"></div>

  <div class="panel">
    <h2>每次请求的上下文填充</h2>
    <div class="toolbar">
      <span style="color:var(--dim);font-size:12.5px">上下文窗口:</span>
      <select id="winSel">
        <option value="128000">128k</option>
        <option value="200000" selected>200k</option>
        <option value="400000">400k</option>
        <option value="1000000">1M</option>
      </select>
      <span class="legend" style="margin:0">
        <span><span class="dot" style="background:#1f6feb"></span>缓存读取 <b id="lgCache"></b></span>
        <span><span class="dot" style="background:#58a6ff"></span>新输入 <b id="lgFresh"></b></span>
      </span>
      <span style="color:var(--dim);font-size:12px">点击柱条查看该次请求明细 ↓</span>
    </div>
    <div id="chart"></div>
    <div class="gauge">
      <div class="track"><div class="fill" id="gaugeFill" style="width:0%"></div></div>
      <div class="lbl" id="gaugeLbl"></div>
    </div>
  </div>

  <div class="panel">
    <h2 id="detailTitle">占用构成</h2>
    <div class="stacked" id="stacked"></div>
    <div class="legend" id="catLegend"></div>
    <div style="height:14px"></div>
    <table id="catTable"></table>
  </div>

  <div style="display:grid;grid-template-columns:1fr 1fr;gap:20px">
    <div class="panel">
      <h2>工具结果 Top(该请求)</h2>
      <table id="resTable"></table>
    </div>
    <div class="panel">
      <h2>最大单项占用(该请求)</h2>
      <ul class="items" id="itemList" style="padding-left:18px;margin:0"></ul>
    </div>
  </div>

  <div class="panel">
    <h2>工具成本账单 — 决定停用谁</h2>
    <div class="sub" id="billSubline" style="margin:0 0 10px"></div>
    <h2 style="color:var(--dim)">① 工具定义开销(每次请求固定占用)</h2>
    <table id="defBillTable"></table>
    <div class="foot" id="defBillHint" style="margin:6px 0 12px"><h2 style="color:var(--dim)">③ 零调用工具 — 停用候选(定义税照付却从未调用)</h2>
    <table id="zombieTable"></table>
    <div class="foot" id="zombieHint" style="margin-top:6px"></div>
  </div>
    <h2 style="color:var(--dim)">② 工具结果消耗(会话累计)</h2>
    <table id="resBillTable"></table>
  </div>

  <div class="panel">
    <h2>工具定义 Top(该请求)</h2>
    <table id="defTable"></table>
  </div>

  <div class="foot">
    token 数按字符量比例估算,并以该请求的真实 usage 总量(input + cache_read)校准;图片/视频按固定值估算。
    生成于 ${esc(new Date(data.generatedAt).toLocaleString('zh-CN', { hour12: false }))} · context-visualizer v0.3.0
  </div>
</div>
<div class="tip" id="tip"></div>
<script id="payload" type="application/json">${payloadJson}</script>
<script src="dashboard.js"></script>
</body>
</html>`;
}

// ---------- text summary ----------
function textSummary(data) {
  const L = data.requests[data.last];
  const P = data.last > 0 ? data.requests[data.last - 1] : null;
  const total = L.est.total;
  const delta = P ? total - P.est.total : 0;
  const lines = [];
  lines.push('## 🧩 上下文占用 — ' + data.session.id);
  lines.push('');
  lines.push(`模型 **${data.session.models}** · ${data.session.requests} 次请求 · ${data.session.msgCount} 条消息`);
  lines.push('');
  lines.push(`**最近一次请求上下文 ≈ ${total.toLocaleString()} tokens**(${(total / data.window * 100).toFixed(1)}% of ${fmtTok(data.window)} 窗口)`);
  lines.push(`缓存读取 ${L.usage.cached.toLocaleString()} (${(L.usage.cached / total * 100).toFixed(1)}%) · 新输入 ${L.usage.input.toLocaleString()} · 输出 ${L.usage.output.toLocaleString()}`);
  if (P) lines.push(`较上一次请求 ${(delta >= 0 ? '+' : '')}${delta.toLocaleString()} tokens`);
  lines.push('');
  lines.push('**占用构成(估算)**:');
  lines.push('');
  lines.push('| 类别 | tokens | 占比 |');
  lines.push('|---|---|---|');
  const order = ['toolDefs', 'results', 'systemPrompt', 'reasoning', 'assistant', 'calls', 'user', 'injected', 'media'];
  for (const k of order) {
    const v = L.est.cat[k] || 0;
    if (v <= 0) continue;
    lines.push(`| ${CAT_LABELS[k]} | ${v.toLocaleString()} | ${(v / total * 100).toFixed(1)}% |`);
  }
  const res = L.est.topResults || [];
  if (res.length) {
    lines.push('');
    lines.push('**工具结果 Top**: ' + res.slice(0, 6).map((e) => `${e.name} ${fmtTok(e.tokens)}${e.errors ? `(${e.errors} 错误)` : ''}`).join(' · '));
  }
  const z = data.toolBill?.perTool;
  if (z?.unused?.length) {
    lines.push('');
    lines.push(`**🧟 零调用工具(${z.unusedTotal} 个,合计 ${fmtTok(z.unusedSavings)} tokens/请求)** — 定义税照付却从未调用:`);
    lines.push('');
    lines.push('| 工具 | 来源 | 定义/请求 |');
    lines.push('|---|---|---|');
    for (const t of z.unused.slice(0, 10)) {
      const src = t.kind === 'builtin' ? '内置' : t.kind === 'plugin' ? `插件:${t.plugin}` : `MCP:${t.server}`;
      lines.push(`| ${t.tool} | ${src} | ${t.def.toLocaleString()} |`);
    }
    if (z.unusedSavingsDisableable > 0) lines.push(`停用对应插件/MCP server 可省 ${fmtTok(z.unusedSavingsDisableable)} tokens/请求(内置工具无法单独停用)。`);
  }
  lines.push('');
  const ws = data.windowSource === 'auto' ? `自动检测(模型 ${data.modelId},来自 ZCode 内置模型规则)` : data.windowSource === 'fallback' ? '默认(未识别模型)' : '手动指定';
  lines.push(`窗口大小: ${data.window.toLocaleString()} tokens(${ws})`);
  lines.push('');
  lines.push(...toolBillSummary(data));
  const lg = (L.est.largest || [])[0];
  if (lg) lines.push(`**最大单项**: ${lg.tool}${lg.brief ? `(${lg.brief})` : ''} ≈ ${fmtTok(lg.tokens)} tokens`);
  lines.push('');
  lines.push(`📄 可视化报告: ${reportPath}`);
  lines.push('');
  lines.push('> token 分类值为按字符比例的估算,总量已用真实 usage 校准;图片/视频为固定估算值。');
  return lines.join('\n');
}

// ---------- main ----------
const { payload, error } = await analyzeSession({ session: optSession, window: optWindow, topN: optTop });
if (error || !payload) {
  console.error('错误: ' + (error || '分析失败'));
  process.exit(1);
}

let reportPath = optOut || path.join(process.cwd(), '.zcode', 'context-visualizer', `${payload.session.id}.html`);
fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, renderHtml(payload));
// dashboard client script shared with the panel UI
const dashboardJs = new URL('./dashboard-src.js', import.meta.url);
try {
  fs.copyFileSync(dashboardJs, path.join(path.dirname(reportPath), 'dashboard.js'));
} catch (e) {
  console.error('警告: 未能复制 dashboard.js — 报告图表将无法渲染: ' + e.message);
}

// native gen-ui channel: write fragment into the host-provided output root
if (has('--gen-ui') && payload) {
  const { writeDashboardFragment } = await import('./dashboard-fragment.mjs');
  const frag = writeDashboardFragment(payload, { subdir: payload.session.id });
  if (frag) {
    console.log('');
    console.log('🎨 gen-ui 交互视图已生成(' + (frag.bytes / 1024).toFixed(0) + 'KB),在你的最终回复中单独一行输出:');
    console.log(`::visualize{"path":"${frag.path}"}`);
  } else {
    console.error('警告: 未能生成 gen-ui fragment(缺 ZCODE_GEN_UI_OUTPUT_ROOT 或超过 1MB)');
  }
}

if (optOpen) {
  const { spawn } = await import('node:child_process');
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  spawn(opener, process.platform === 'win32' ? ['/c', 'start', '', reportPath] : [reportPath], { detached: true, stdio: 'ignore' }).unref();
}

if (optJson) {
  console.log(JSON.stringify({ reportPath, payload }, null, 2));
} else {
  console.log(textSummary(payload));
}
