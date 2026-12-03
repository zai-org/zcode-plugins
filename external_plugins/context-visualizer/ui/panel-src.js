/**
 * panel-src.js — ZCode side-panel entry for context-visualizer (MCP App).
 *
 * Runs inside the sandboxed panel iframe. Talks to the host over postMessage
 * via the official ext-apps App bridge, and loads data by calling this
 * plugin's MCP tools (get_context_usage / list_sessions).
 *
 * Standalone fallback: when opened directly in a browser (no host parent),
 * it fetches ./demo-data.json so the UI can be developed without ZCode.
 */
import { App } from '@modelcontextprotocol/ext-apps';
import '../scripts/dashboard-src.js';

const PLUGIN_NAME = 'context-visualizer';
const PLUGIN_VERSION = "0.3.0";

var app = null;
var currentSession = '';
var currentWindow = 200000;

function el(id) { return document.getElementById(id); }

function setStatus(msg, kind) {
  var box = el('status');
  if (!msg) { box.innerHTML = ''; box.hidden = true; return; }
  box.hidden = false;
  box.className = 'status ' + (kind || 'loading');
  box.innerHTML = msg;
}

function applyTheme() {
  var theme = null;
  try { theme = app && app.getHostContext && app.getHostContext()?.theme; } catch (e) { /* not connected */ }
  if (!theme && window.matchMedia) {
    theme = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  document.documentElement.classList.toggle('light', theme === 'light');
}

function resultText(res) {
  var parts = (res && res.content) || [];
  for (var i = 0; i < parts.length; i++) {
    if (parts[i] && parts[i].type === 'text') return parts[i].text;
  }
  return '';
}

function payloadFromResult(res) {
  if (res && res.structuredContent && res.structuredContent.payload) return res.structuredContent.payload;
  var text = resultText(res);
  var m = text.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]).payload; } catch (e) { /* fallthrough */ } }
  throw new Error(resultText(res) || '工具未返回数据');
}

function renderPayload(p) {
  currentSession = p.session.id;
  currentWindow = p.window;
  sessionLoaded = true;
  var sel = el('sessSel');
  if (sel && sel.value !== p.session.id) {
    // ensure the option exists (e.g. data arrived for a session outside the list)
    if (!sel.querySelector('option[value="' + p.session.id.replace(/"/g, '') + '"]')) {
      var o = document.createElement('option');
      o.value = p.session.id;
      o.textContent = p.session.id.slice(0, 24);
      sel.insertBefore(o, sel.firstChild);
    }
    sel.value = p.session.id;
  }
  el('subline').textContent =
    p.session.id + ' · ' + p.session.models + ' · ' + p.session.requests + ' 次请求 · ' +
    p.session.msgCount + ' 条消息 · 更新于 ' + new Date(p.generatedAt).toLocaleTimeString('zh-CN', { hour12: false });
  el('content').hidden = false;
  window.CV.render(p);
}

async function load(sessionId) {
  setStatus('分析中…读取 model-io 日志');
  try {
    var p;
    if (app) {
      // heavy data goes host->server directly via resource read: it never
      // passes through the model, so the tool costs the model nothing.
      var rr = await app.readServerResource({
        uri: 'ui://context-visualizer/data/' + (sessionId ? encodeURIComponent(sessionId) : '_latest') + '.json',
      });
      p = JSON.parse(rr.contents[0].text);
    } else {
      var r = await fetch('demo-data.json', { cache: 'no-store' });
      p = await r.json();
    }
    setStatus('');
    renderPayload(p);
  } catch (e) {
    setStatus('分析失败:' + (e && e.message ? e.message : e), 'error');
  }
}

// ---- leaderboard view ----
var boardLoaded = false;
var sessionLoaded = false;
var currentView = 'session';

async function loadBoard() {
  setStatus('统计全部会话的工具消耗…');
  try {
    var lb;
    if (app) {
      var rr = await app.readServerResource({ uri: 'ui://context-visualizer/leaderboard.json' });
      lb = JSON.parse(rr.contents[0].text);
    } else {
      var r = await fetch('demo-leaderboard.json', { cache: 'no-store' });
      lb = await r.json();
    }
    setStatus('');
    window.CV.renderLeaderboard(lb);
    boardLoaded = true;
  } catch (e) {
    setStatus('总排行加载失败:' + (e && e.message ? e.message : e), 'error');
  }
}

function switchView(v) {
  currentView = v;
  var isBoard = v === 'board';
  el('viewSessionBtn').classList.toggle('active', !isBoard);
  el('viewBoardBtn').classList.toggle('active', isBoard);
  el('leaderboardView').hidden = !isBoard;
  el('content').hidden = isBoard || !sessionLoaded;
  el('subline').hidden = isBoard;
  el('sessSel').style.display = isBoard ? 'none' : '';
  el('winSel').style.display = isBoard ? 'none' : '';
  el('refreshBtn').textContent = isBoard ? '↻ 重算' : '↻ 刷新';
  if (isBoard) {
    if (!boardLoaded) loadBoard();
  } else if (!sessionLoaded) {
    load(currentSession || undefined);
  }
}

async function populateSessions() {
  var sel = el('sessSel');
  try {
    var res;
    if (app) {
      res = await app.callServerTool({ name: 'list_sessions', arguments: {} });
      var sessions = (res.structuredContent && res.structuredContent.sessions) || [];
      if (!sessions.length) throw new Error('没有可用会话');
      sel.innerHTML = sessions.map(function (s) {
        var kb = Math.max(1, Math.round(s.sizeBytes / 1024));
        var label = (s.name && s.name !== s.sessionId ? s.name.slice(0, 20) + ' · ' : '') + s.sessionId.slice(0, 12);
        return '<option value="' + s.sessionId.replace(/"/g, '') + '">' + label + ' (' + kb + 'K)</option>';
      }).join('');
    } else {
      sel.innerHTML = '<option>demo-data</option>';
    }
  } catch (e) {
    sel.innerHTML = '<option value="">会话列表不可用</option>';
  }
  sel.onchange = function () { load(this.value || undefined); };
}

async function init() {
  applyTheme();
  el('refreshBtn').onclick = function () {
    if (currentView === 'board') { boardLoaded = false; loadBoard(); }
    else load(currentSession || undefined);
  };
  el('viewSessionBtn').onclick = function () { switchView('session'); };
  el('viewBoardBtn').onclick = function () { switchView('board'); };
  window.CV.onSessionOpen = function (sessionId) {
    switchView('session');
    load(sessionId);
  };

  if (window.parent === window) {
    // standalone / dev mode
    await populateSessions();
    switchView('board'); // default view: cross-session leaderboard
    return;
  }

  try {
    app = new App({ name: PLUGIN_NAME, version: PLUGIN_VERSION });
  } catch (e) {
    setStatus('App bridge 加载失败:' + e.message, 'error');
    return;
  }
  app.onhostcontextchanged = applyTheme;

  try {
    await app.connect();
  } catch (e) {
    setStatus('连接 ZCode 面板宿主失败:' + (e && e.message ? e.message : e), 'error');
    return;
  }
  applyTheme();
  populateSessions(); // cheap: stats only, don't block first paint
  switchView('board'); // default view: cross-session leaderboard
}

init();
