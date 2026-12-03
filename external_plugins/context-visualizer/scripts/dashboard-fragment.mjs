/**
 * dashboard-fragment — build a ZCode gen-ui HTML fragment for the dashboard.
 *
 * ZCode's native gen-ui channel: the host provides ZCODE_GEN_UI_OUTPUT_ROOT;
 * the agent writes an HTML *fragment* (no doctype/html/head/body) there and
 * emits ::visualize{"path":"..."} in its final response — the desktop app then
 * renders it as an interactive card in chat. No MCP / plugin involved.
 *
 * Contract (from the official visualize skill):
 *  - fragment only, literal markup, ≤ 1 MB, no fetch/XHR/WebSocket
 *  - inline CSS/JS/data, unique root id, absolute file path, lowercase-hyphenated name
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));

/** Sanitize a session payload for inline embedding: drop bulky snippets. */
function slimPayload(p) {
  const clone = JSON.parse(JSON.stringify(p));
  for (const r of clone.requests || []) {
    if (r.est) {
      for (const it of r.est.largest || []) { it.snip = ''; it.brief = ''; }
      if ((r.est.topResults || []).length > 8) r.est.topResults = r.est.topResults.slice(0, 8);
      if ((r.est.topToolDefs || []).length > 10) r.est.topToolDefs = r.est.topToolDefs.slice(0, 10);
    }
  }
  if (clone.toolBill?.resultTop) clone.toolBill.resultTop = clone.toolBill.resultTop.slice(0, 15);
  return clone;
}

const FRAGMENT_CSS = `
:root { --bg:#0d1117; --panel:#161b22; --border:#30363d; --fg:#e6edf3; --dim:#8b949e; --grid:#21262d; --tip-bg:#1c2128; }
html.light { --bg:#ffffff; --panel:#f6f8fa; --border:#d0d7de; --fg:#1f2328; --dim:#656d76; --grid:#eaeef2; --tip-bg:#ffffff; }
* { box-sizing: border-box; }
#cv-dashboard { background:var(--bg); color:var(--fg); font:13px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif; padding:14px; border-radius:10px; }
#cv-dashboard .sub { color:var(--dim); font-size:12px; margin:0 0 12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
#cv-dashboard .cards { display:grid; grid-template-columns:repeat(auto-fit,minmax(140px,1fr)); gap:10px; margin-bottom:12px; }
#cv-dashboard .card { background:var(--panel); border:1px solid var(--border); border-radius:10px; padding:10px 12px; }
#cv-dashboard .card .v { font-size:19px; font-weight:650; font-variant-numeric:tabular-nums; }
#cv-dashboard .card .l { color:var(--dim); font-size:11.5px; margin-top:2px; }
#cv-dashboard .card .s { font-size:11px; margin-top:3px; color:var(--dim); }
#cv-dashboard .panel { background:var(--panel); border:1px solid var(--border); border-radius:10px; padding:14px 16px; margin-bottom:12px; }
#cv-dashboard .panel h2 { font-size:13px; margin:0 0 10px; }
#cv-dashboard .toolbar { display:flex; align-items:center; gap:10px; margin-bottom:10px; flex-wrap:wrap; }
#cv-dashboard .legend { display:flex; flex-wrap:wrap; gap:6px 12px; font-size:11.5px; color:var(--dim); margin-top:8px; }
#cv-dashboard .legend span b { font-weight:600; }
#cv-dashboard .dot { display:inline-block; width:9px; height:9px; border-radius:3px; margin-right:6px; vertical-align:baseline; }
#cv-dashboard .stacked { display:flex; height:24px; border-radius:8px; overflow:hidden; border:1px solid var(--border); margin:4px 0; }
#cv-dashboard .stacked > div { min-width:0; }
#cv-dashboard .gauge .track { height:12px; background:var(--grid); border-radius:6px; overflow:hidden; }
#cv-dashboard .gauge .fill { height:100%; background:linear-gradient(90deg,#2ea043,#f2cc60 70%,#f85149); border-radius:6px; }
#cv-dashboard .gauge .lbl { font-size:11.5px; color:var(--dim); margin-top:4px; }
#cv-dashboard table { width:100%; border-collapse:collapse; font-size:12.5px; }
#cv-dashboard th { text-align:left; color:var(--dim); font-weight:500; font-size:11.5px; padding:5px 7px; border-bottom:1px solid var(--border); }
#cv-dashboard td { padding:5px 7px; border-bottom:1px solid var(--grid); font-variant-numeric:tabular-nums; }
#cv-dashboard tr:last-child td { border-bottom:none; }
#cv-dashboard td.num, #cv-dashboard th.num { text-align:right; }
#cv-dashboard .bar-cell { position:relative; min-width:90px; }
#cv-dashboard .bar-cell .fill { height:7px; border-radius:4px; }
#cv-dashboard .cols { display:grid; grid-template-columns:1fr 1fr; gap:14px; }
#cv-dashboard svg text { font-size:10px; fill:var(--dim); }
#cv-dashboard .items { padding-left:16px; margin:0; }
#cv-dashboard .items li { margin:6px 0; }
#cv-dashboard .items .meta { color:var(--dim); font-size:11.5px; }
#cv-dashboard .items code { background:var(--grid); border-radius:5px; padding:1px 5px; font-size:11.5px; }
#cv-dashboard .foot { color:var(--dim); font-size:11px; margin-top:6px; }
#cv-dashboard .tip { position:fixed; pointer-events:none; background:var(--tip-bg); border:1px solid var(--border); border-radius:8px; padding:8px 10px; font-size:12px; display:none; z-index:9; box-shadow:0 4px 16px #000a; max-width:320px; }
#cv-dashboard .tip .t { color:var(--dim); font-size:11px; margin-bottom:3px; }
#cv-dashboard .controls { display:flex; align-items:center; gap:8px; margin-bottom:10px; flex-wrap:wrap; }
#cv-dashboard select { background:var(--bg); color:var(--fg); border:1px solid var(--border); border-radius:6px; padding:4px 8px; font-size:12px; }
#cv-dashboard .srcbadge{display:inline-block;padding:0 7px;border-radius:99px;font-size:10.5px;line-height:18px;white-space:nowrap}
#cv-dashboard .b-builtin{background:#8b949e26;color:var(--dim)}
#cv-dashboard .b-plugin{background:#7ee78722;color:#3fb950}
#cv-dashboard .b-mcp{background:#79c0ff22;color:#58a6ff}
#cv-dashboard .sessname{font-weight:600;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:260px}
#cv-dashboard .sessid{color:var(--dim);font-size:10.5px;font-variant-numeric:tabular-nums}
#cv-dashboard tr.sessrow{cursor:pointer}
#cv-dashboard tr.sessrow:hover td{background:#1f6feb14}
#cv-dashboard .rank{color:var(--dim);font-variant-numeric:tabular-nums}
#cv-dashboard .top-chips{color:var(--dim);font-size:11.5px}
`;

/**
 * Build the gen-ui fragment for a session dashboard payload.
 * Returns the fragment string (no doctype/html/head/body).
 */
export function buildDashboardFragment(payload) {
  const slim = slimPayload(payload);
  const dataJson = JSON.stringify(slim).replace(/</g, '\\u003c');
  const dashboardJs = fs.readFileSync(path.join(SCRIPTS_DIR, 'dashboard-src.js'), 'utf8');
  return `<style>${FRAGMENT_CSS}</style>
<div id="cv-dashboard">
  <div class="controls" style="justify-content:space-between">
    <div style="font-size:15px;font-weight:650">🧩 上下文占用</div>
    <div class="controls">
      <select id="winSel" title="上下文窗口大小">
        <option value="128000">窗口 128k</option>
        <option value="200000" selected>窗口 200k</option>
        <option value="400000">窗口 400k</option>
        <option value="1000000">窗口 1M</option>
      </select>
    </div>
  </div>
  <div class="sub" id="subline"></div>
  <div class="cards" id="cards"></div>
  <div class="panel">
    <h2>每次请求的上下文填充</h2>
    <div class="toolbar">
      <span class="legend" style="margin:0">
        <span><span class="dot" style="background:#1f6feb"></span>缓存读取 <b id="lgCache"></b></span>
        <span><span class="dot" style="background:#58a6ff"></span>新输入 <b id="lgFresh"></b></span>
      </span>
      <span style="color:var(--dim);font-size:11.5px">点击柱条查看该次请求明细 ↓</span>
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
    <div style="height:10px"></div>
    <table id="catTable"></table>
  </div>
  <div class="cols">
    <div class="panel">
      <h2>工具结果 Top(该请求)</h2>
      <table id="resTable"></table>
    </div>
    <div class="panel">
      <h2>最大单项占用(该请求)</h2>
      <ul class="items" id="itemList"></ul>
    </div>
  </div>
  <div class="panel">
    <h2>工具成本账单 — 决定停用谁</h2>
    <div class="sub" id="billSubline" style="margin:0 0 10px"></div>
    <h2 style="color:var(--dim)">① 工具定义开销(每次请求固定占用)</h2>
    <table id="defBillTable"></table>
    <div class="foot" id="defBillHint" style="margin:6px 0 12px"></div>
    <h2 style="color:var(--dim)">② 工具结果消耗(会话累计)</h2>
    <table id="resBillTable"></table>
  </div>
  <div class="panel">
    <h2>工具定义 Top(该请求)</h2>
    <table id="defTable"></table>
  </div>
  <div class="foot">token 分类值为按字符比例的估算,总量已用真实 usage 校准。</div>
</div>
<div class="tip" id="tip"></div>
<script id="payload" type="application/json">${dataJson}</script>
<script>${dashboardJs}</script>`;
}

/**
 * Write the fragment into the host-provided gen-ui output root.
 * Returns {path, bytes} or null when the env var is missing / too large.
 */
export function writeDashboardFragment(payload, { subdir } = {}) {
  const root = process.env.ZCODE_GEN_UI_OUTPUT_ROOT;
  if (!root) return null;
  const fragment = buildDashboardFragment(payload);
  if (Buffer.byteLength(fragment, 'utf8') > 1024 * 1024) {
    // over the 1MB gen-ui budget — drop the per-request detail, keep the bill
    const slim2 = slimPayload(payload);
    for (const r of slim2.requests || []) { if (r.est) { r.est.largest = []; r.est.topResults = r.est.topResults.slice(0, 4); } }
    const retry = buildDashboardFragment(slim2);
    if (Buffer.byteLength(retry, 'utf8') > 1024 * 1024) return null;
    return write(retry, root, subdir);
  }
  return write(fragment, root, subdir);
}

function write(fragment, root, subdir) {
  const dir = subdir ? path.join(root, subdir) : root;
  fs.mkdirSync(dir, { recursive: true });
  const out = path.join(dir, 'context-usage-dashboard.html');
  fs.writeFileSync(out, fragment);
  return { path: out, bytes: Buffer.byteLength(fragment, 'utf8') };
}
