/**
 * analyze-lib — shared session log analysis for context-visualizer.
 *
 * Used by both the CLI (scripts/analyze-context.mjs) and the MCP server
 * (mcp/server-src.mjs). Pure functions: no stdout output, no process access.
 *
 * Data source: ~/.zcode/cli/rollout/model-io-*.jsonl — one JSON object per line:
 *   { startedAt, completedAt, model:{modelId}, querySource, sessionId,
 *     request: { body:{ system, tools }, messages, messagesKind, messageOffset,
 *                messageCount, toolNames },
 *     response: { providerMetadata:{ anthropic:{ usage:{...} } } } }
 * messagesKind "full" = snapshot of all messages; "delta" = new messages at messageOffset.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

export const ROLLOUT_DIR = path.join(os.homedir(), '.zcode', 'cli', 'rollout');
export const CHARS_PER_TOKEN = 4; // rough EN/CJK mix; calibrated against real usage
export const IMG_TOKENS = 1100;   // flat estimate per image
export const VIDEO_TOKENS = 8000; // flat estimate per video
const LARGEST_KEEP = 8;

const len = (v) => (typeof v === 'string' ? v.length : 0);
const blockTextLen = (c) => {
  if (typeof c === 'string') return c.length;
  if (!Array.isArray(c)) return 0;
  let n = 0;
  for (const b of c) {
    if (typeof b?.text === 'string') n += b.text.length;
  }
  return n;
};
const briefArgs = (input) => {
  if (!input || typeof input !== 'object') return '';
  const keys = ['file_path', 'path', 'url', 'command', 'query', 'pattern', 'skill', 'name', 'description', 'session', 'anchor'];
  const parts = [];
  for (const k of keys) {
    if (input[k] != null) {
      const v = String(input[k]).replace(/\s+/g, ' ').slice(0, 60);
      parts.push(`${k}=${v}`);
    }
    if (parts.length >= 2) break;
  }
  return parts.join(' ');
};
const toolNameOf = (t) => t?.name || t?.function?.name || t?.toolSpec?.name || '?';

/**
 * Classify a tool name into its source group, so users can decide which
 * plugin/MCP server to disable:
 *   { kind: 'builtin', source: '内置' }
 *   { kind: 'plugin', source: 'plugin:documents', plugin: 'documents', server: 'documents' }
 *   { kind: 'mcp', source: 'mcp:node_repl', server: 'node_repl' }
 * Naming: mcp__plugin_<pluginId>_<server>__<tool> (plugin ids are hyphenated,
 * server names may contain underscores); mcp__<server>__<tool>; otherwise builtin.
 */
export function toolSource(name) {
  if (typeof name !== 'string' || !name.startsWith('mcp__')) return { kind: 'builtin', source: '内置' };
  const rest = name.slice(5);
  const dpos = rest.indexOf('__');
  if (dpos < 0) return { kind: 'builtin', source: '内置' };
  const serverPart = rest.slice(0, dpos);
  if (serverPart.startsWith('plugin_')) {
    const body = serverPart.slice(7);
    const upos = body.indexOf('_');
    if (upos > 0) {
      const plugin = body.slice(0, upos);
      const server = body.slice(upos + 1);
      return { kind: 'plugin', source: `plugin:${plugin}`, plugin, server };
    }
  }
  return { kind: 'mcp', source: `mcp:${serverPart}`, server: serverPart };
}

const DB_PATH = path.join(os.homedir(), '.zcode', 'cli', 'db', 'db.sqlite');

/**
 * Full-history usage summary for EVERY session from ZCode's local usage db.
 * model_usage has one row per model request (input/cache/output tokens), so
 * this covers all sessions regardless of rollout log rotation.
 * Rows: {sessionId, name, requests, input, cached, cacheCreate, output,
 *        contextTotal, lastContext, toolCalls, lastTs, title}
 */
export async function loadSessionUsageSummary() {
  const sql =
    'SELECT s.id AS id, s.title AS title, s.time_updated AS updated, ' +
    'm.input_tokens AS i, m.output_tokens AS o, m.reasoning_tokens AS r, ' +
    'm.cache_read_input_tokens AS cr, m.cache_creation_input_tokens AS cc, ' +
    'm.tool_call_count AS tc, m.started_at AS st ' +
    'FROM model_usage m JOIN session s ON s.id = m.session_id ' +
    "WHERE s.time_deleted IS NULL";
  let rows = null;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(DB_PATH, { readOnly: true });
    try {
      rows = db.prepare(sql).all();
    } finally {
      db.close();
    }
  } catch {
    try {
      const { execFileSync } = await import('node:child_process');
      const json = execFileSync('sqlite3', ['-json', DB_PATH, sql], { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
      rows = JSON.parse(json || '[]');
    } catch {
      return null;
    }
  }
  if (!rows?.length) return null;
  let sessionsInDb = 0;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(DB_PATH, { readOnly: true });
    try {
      sessionsInDb = db.prepare('SELECT COUNT(*) AS c FROM session WHERE time_deleted IS NULL').get().c;
    } finally {
      db.close();
    }
  } catch {
    try {
      const { execFileSync } = await import('node:child_process');
      sessionsInDb = Number(execFileSync('sqlite3', ['-json', DB_PATH, 'SELECT COUNT(*) AS c FROM session WHERE time_deleted IS NULL'], { encoding: 'utf8' }).trim().match(/"c":(\d+)/)?.[1] || 0);
    } catch { /* ignore */ }
  }
  const bySession = new Map();
  for (const r of rows) {
    const g = bySession.get(r.id) || {
      sessionId: r.id, title: r.title || '', requests: 0, input: 0, cached: 0,
      cacheCreate: 0, output: 0, reasoning: 0, toolCalls: 0, lastContext: 0, lastTs: 0, updated: 0,
    };
    const ctx = (r.i || 0) + (r.cr || 0) + (r.cc || 0);
    g.requests += 1;
    g.input += r.i || 0;
    g.cached += r.cr || 0;
    g.cacheCreate += r.cc || 0;
    g.output += r.o || 0;
    g.reasoning += r.r || 0;
    g.toolCalls += r.tc || 0;
    if (r.st > g.lastTs) {
      g.lastTs = r.st;
      g.updated = r.updated;
      g.lastContext = ctx; // the latest request's context (compaction makes max() wrong)
    }
    bySession.set(r.id, g);
  }
  const list = [...bySession.values()].map((g) => ({
    ...g,
    contextTotal: g.input + g.cached + g.cacheCreate,
  }));
  list.sort((a, b) => b.contextTotal - a.contextTotal);
  return { list, sessionsInDb };
}

/**
 * Session display names from ZCode's own session db (~/.zcode/cli/db/db.sqlite).
 * Returns {sessionId: title}; {} when db/node:sqlite/sqlite3 CLI are unavailable.
 */
export async function loadSessionTitles() {
  // Node >= 22 has node:sqlite
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(DB_PATH, { readOnly: true });
    try {
      const out = {};
      for (const r of db.prepare('SELECT id, title FROM session').all()) out[r.id] = r.title;
      return out;
    } finally {
      db.close();
    }
  } catch { /* fall through to sqlite3 CLI */ }
  try {
    const { execFileSync } = await import('node:child_process');
    const rows = execFileSync('sqlite3', [DB_PATH, "SELECT id || char(31) || title FROM session"], {
      encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    }).split('\n');
    const out = {};
    for (const line of rows) {
      const sep = line.indexOf('\x1f');
      if (sep > 0) out[line.slice(0, sep)] = line.slice(sep + 1);
    }
    return out;
  } catch {
    return {};
  }
}

/** Group a {toolName: chars} map by source, heaviest first. */
export function groupToolChars(toolChars) {
  const groups = new Map();
  for (const [name, chars] of Object.entries(toolChars)) {
    const s = toolSource(name);
    const g = groups.get(s.source) || { source: s.source, kind: s.kind, plugin: s.plugin, server: s.server, chars: 0, tools: {} };
    g.chars += chars;
    g.tools[name] = chars;
    groups.set(s.source, g);
  }
  return [...groups.values()].sort((a, b) => b.chars - a.chars);
}

export function fmtTok(n) {
  if (n == null) return '—';
  if (Math.abs(n) >= 10000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  return String(Math.round(n));
}

/** Discover rollout files, most recently modified first. */
export function listFiles() {
  if (!fs.existsSync(ROLLOUT_DIR)) return [];
  return fs.readdirSync(ROLLOUT_DIR)
    .filter((f) => /^model-io-.*\.jsonl$/.test(f))
    .map((f) => {
      const p = path.join(ROLLOUT_DIR, f);
      const st = fs.statSync(p);
      return { file: p, name: f, sessionId: f.replace(/^model-io-/, '').replace(/\.jsonl$/, ''), size: st.size, mtime: st.mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

/** Pick a file by id prefix, or the most recent one. Returns undefined if no match. */
export function pickFile(sessionPrefix) {
  const files = listFiles();
  if (!files.length) return undefined;
  return sessionPrefix
    ? files.find((f) => f.sessionId.startsWith(sessionPrefix) || f.name.includes(sessionPrefix))
    : files[0];
}

function extractUsage(rec) {
  const r = rec?.response || {};
  const u =
    r?.providerMetadata?.anthropic?.usage ||
    r?.providerMetadata?.openai?.usage ||
    r?.usage || null;
  if (!u || typeof u !== 'object') return null;
  const input = u.input_tokens ?? u.prompt_tokens ?? 0;
  const cached = u.cache_read_input_tokens ?? (u.prompt_tokens_details?.cached_tokens ?? 0);
  const cacheCreate = u.cache_creation_input_tokens ?? 0;
  const output = u.output_tokens ?? u.completion_tokens ?? 0;
  const total = input + cached + cacheCreate;
  if (!total && !output) return null;
  return { input, cached, cacheCreate, output, total };
}

function normalizeMessage(m, calls, seenCalls) {
  const role = m?.role;
  const out = [];
  if (!role) return out;
  const c = m.content;
  if (role === 'system') {
    out.push({ k: 'injected', chars: typeof c === 'string' ? c.length : blockTextLen(c), snip: typeof c === 'string' ? c.slice(0, 110) : '' });
  } else if (role === 'user') {
    out.push({ k: 'user', chars: blockTextLen(c) });
  } else if (role === 'assistant') {
    if (typeof c === 'string') {
      out.push({ k: 'assistant', chars: c.length });
    } else if (Array.isArray(c)) {
      for (const b of c) {
        if (b?.type === 'reasoning') out.push({ k: 'reasoning', chars: len(b.text) });
        else if (b?.type === 'image' || b?.type === 'video') out.push({ k: 'media', media: b.type });
        else out.push({ k: 'assistant', chars: len(b?.text) });
      }
    }
    if (Array.isArray(m.toolCalls)) {
      for (const tc of m.toolCalls) {
        const name = tc?.name || tc?.function?.name || '?';
        const input = tc?.input ?? tc?.arguments ?? {};
        let chars = 0;
        try { chars = JSON.stringify({ name, input }).length; } catch { /* ignore */ }
        out.push({ k: 'call', chars, tool: name });
        if (tc?.id) calls.set(tc.id, { name, brief: briefArgs(input) });
        // 真实调用计数：同一次调用会在后续请求的重放里反复出现，按调用身份全局去重。
        const ckey = tc?.id || `${name}|${briefArgs(input)}`;
        if (!seenCalls.has(ckey)) seenCalls.set(ckey, name);
      }
    }
  } else if (role === 'tool') {
    const meta = calls.get(m.toolCallId);
    const name = m.toolName || meta?.name || '?';
    const brief = meta?.brief || '';
    if (typeof c === 'string') {
      out.push({ k: 'result', chars: c.length, tool: name, brief, err: !!m.isError, snip: c.slice(0, 110) });
    } else if (Array.isArray(c)) {
      let chars = 0;
      let media = 0;
      for (const b of c) {
        if (b?.type === 'image' || b?.type === 'video') media++;
        else chars += len(b?.text);
      }
      if (chars > 0) out.push({ k: 'result', chars, tool: name, brief, err: !!m.isError, snip: '' });
      for (let i = 0; i < media; i++) out.push({ k: 'media', media: 'tool-media', tool: name });
    }
  }
  return out;
}

function aggregate(msgs, body, topN) {
  const cats = { systemPrompt: 0, toolDefs: 0, user: 0, assistant: 0, reasoning: 0, calls: 0, injected: 0, results: 0 };
  const toolDefs = {};
  const toolResults = {};
  let images = 0, videos = 0;
  const largest = [];

  if (Array.isArray(body?.system)) {
    for (const b of body.system) cats.systemPrompt += len(b?.text);
  }
  if (Array.isArray(body?.tools)) {
    for (const t of body.tools) {
      const n = toolNameOf(t);
      let chars = 0;
      try { chars = JSON.stringify(t).length; } catch { /* ignore */ }
      toolDefs[n] = (toolDefs[n] || 0) + chars;
      cats.toolDefs += chars;
    }
  }

  for (const d of msgs) {
    if (d.k === 'injected') cats.injected += d.chars;
    else if (d.k === 'user') cats.user += d.chars;
    else if (d.k === 'assistant') cats.assistant += d.chars;
    else if (d.k === 'reasoning') cats.reasoning += d.chars;
    else if (d.k === 'call') { cats.calls += d.chars; }
    else if (d.k === 'result') {
      cats.results += d.chars;
      const e = (toolResults[d.tool] ||= { chars: 0, calls: 0, errors: 0 });
      e.chars += d.chars; e.calls++;
      if (d.err) e.errors++;
      largest.push(d);
    } else if (d.k === 'media') {
      if (d.media === 'video') videos++; else images++;
    }
  }
  largest.sort((a, b) => b.chars - a.chars);
  const topTools = Object.entries(toolDefs).sort((a, b) => b[1] - a[1]);
  const topResults = Object.entries(toolResults).sort((a, b) => b[1].chars - a[1].chars);
  return {
    cats, toolDefs, toolResults, images, videos,
    topToolDefs: topTools.slice(0, 20).map(([name, chars]) => ({ name, chars })),
    topResults: topResults.slice(0, topN).map(([name, e]) => ({ name, chars: e.chars, calls: e.calls, errors: e.errors })),
    largest: largest.slice(0, LARGEST_KEEP).map((d) => ({ tool: d.tool, chars: d.chars, brief: d.brief || '', snip: d.snip || '', err: d.err })),
    msgCount: msgs.length,
  };
}

/** Parse one rollout file into per-request snapshots with reconstructed state. */
export async function parseSessionFile(file, { topN = 12 } = {}) {
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
  let msgs = [];
  const calls = new Map();
  const seenCalls = new Map(); // call identity -> tool name (deduped across replays)
  const requests = [];
  const sessionResults = {}; // tool -> cumulative {chars, calls, errors} across all requests
  const meta = { sessionId: path.basename(file).replace(/^model-io-/, '').replace(/\.jsonl$/, ''), file, models: new Set(), sources: new Set(), firstTs: null, lastTs: null, lastMsgCount: 0, parseErrors: 0, sizeBytes: 0, sessionResults, firstUser: '' };
  try { meta.sizeBytes = fs.statSync(file).size; } catch { /* ignore */ }

  for await (const line of rl) {
    if (!line.trim()) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { meta.parseErrors++; continue; }
    const req = rec.request || {};
    const body = req.body || {};
    const kind = req.messagesKind || 'full';
    const offset = typeof req.messageOffset === 'number' ? req.messageOffset : 0;
    const newMsgs = Array.isArray(req.messages) ? req.messages : [];

    if (kind === 'full' || offset === 0 || !msgs.length) {
      msgs = [];
      calls.clear();
    } else if (offset < msgs.length) {
      msgs.length = offset;
    }
    for (const m of newMsgs) {
      if (!meta.firstUser && m.role === 'user') {
        const text = typeof m.content === 'string' ? m.content : (Array.isArray(m.content) ? m.content.map((b) => (typeof b?.text === 'string' ? b.text : '')).join(' ') : '');
        if (text.trim()) meta.firstUser = text.trim().replace(/\s+/g, ' ').slice(0, 60);
      }
      msgs.push(...normalizeMessage(m, calls, seenCalls));
    }
    if (newMsgs.length || kind === 'full') meta.lastMsgCount = msgs.length;

    if (rec.model?.modelId) meta.models.add(rec.model.modelId);
    if (rec.querySource) meta.sources.add(rec.querySource);
    if (rec.startedAt && !meta.firstTs) meta.firstTs = rec.startedAt;
    if (rec.startedAt) meta.lastTs = rec.startedAt;

    const usage = extractUsage(rec);
    if (usage) {
      const agg = aggregate(msgs, body, topN);
      for (const [tool, e] of Object.entries(agg.toolResults)) {
        const acc = (sessionResults[tool] ||= { chars: 0, calls: 0, errors: 0 });
        acc.chars += e.chars; acc.calls += e.calls; acc.errors += e.errors;
      }
      requests.push({
        i: requests.length,
        t: rec.startedAt || rec.completedAt || null,
        src: rec.querySource || '',
        model: rec.model?.modelId || '',
        usage,
        msgCount: msgs.length,
        ...agg,
      });
    }
  }
  const sessionCallCounts = {};
  for (const tool of seenCalls.values()) {
    sessionCallCounts[tool] = (sessionCallCounts[tool] || 0) + 1;
  }
  meta.sessionCallCounts = sessionCallCounts;
  return { meta, requests };
}

/** Calibrate char counts against the real usage totals per request. */
export function estimateRequests(requests, { images = IMG_TOKENS, videos = VIDEO_TOKENS } = {}) {
  return requests.map((req) => {
    const chars =
      req.cats.systemPrompt + req.cats.toolDefs + req.cats.user + req.cats.assistant +
      req.cats.reasoning + req.cats.calls + req.cats.injected + req.cats.results;
    const mediaTokens = req.images * images + req.videos * videos;
    const total = req.usage.total || 0;
    const charTokens = chars / CHARS_PER_TOKEN;
    const scale = total > mediaTokens && charTokens > 0 ? (total - mediaTokens) / charTokens : 0;
    const cat = {};
    for (const [k, v] of Object.entries(req.cats)) cat[k] = Math.round((v / CHARS_PER_TOKEN) * scale);
    cat.media = mediaTokens;
    return {
      cat,
      total,
      charTokensRaw: Math.round(charTokens),
      scale: Math.round(scale * 100) / 100,
      topToolDefs: req.topToolDefs.map((e) => ({ name: e.name, tokens: Math.round((e.chars / CHARS_PER_TOKEN) * scale) })),
      topResults: req.topResults.map((e) => ({ name: e.name, tokens: Math.round((e.chars / CHARS_PER_TOKEN) * scale), calls: e.calls, errors: e.errors })),
      largest: req.largest.map((e) => ({ tool: e.tool, tokens: Math.round((e.chars / CHARS_PER_TOKEN) * scale), brief: e.brief, snip: e.snip, err: e.err })),
    };
  });
}

/** Build the dashboard payload for a parsed session. */
export function buildPayload(meta, requests, { window: win = 200000, topN = 12 } = {}) {
  const est = estimateRequests(requests, {});
  const last = requests.length - 1;
  const sumIn = requests.reduce((s, r) => s + r.usage.input, 0);
  const sumCached = requests.reduce((s, r) => s + r.usage.cached, 0);
  const sumOut = requests.reduce((s, r) => s + r.usage.output, 0);
  // Tool cost bill: definitions are a fixed per-request occupancy, results are cumulative consumption
  const latestDefs = requests[last]?.toolDefs || {};
  const scale = est[last]?.scale || 0;
  const defGroups = groupToolChars(latestDefs).map((g) => ({
    source: g.source,
    kind: g.kind,
    plugin: g.plugin,
    server: g.server,
    tokens: Math.round((g.chars / CHARS_PER_TOKEN) * scale),
    tools: Object.entries(g.tools)
      .map(([name, chars]) => ({ name, tokens: Math.round((chars / CHARS_PER_TOKEN) * scale) }))
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, 8),
  }));
  const sessionResults = meta.sessionResults || {};
  const resultGroups = groupToolChars(Object.fromEntries(
    Object.entries(sessionResults).map(([t, e]) => [t, e.chars]),
  )).map((g) => {
    let calls = 0, errors = 0;
    for (const name of Object.keys(g.tools)) {
      calls += sessionResults[name]?.calls || 0;
      errors += sessionResults[name]?.errors || 0;
    }
    const topTool = Object.entries(g.tools).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    return {
      source: g.source, kind: g.kind, plugin: g.plugin, server: g.server,
      tokens: Math.round((g.chars / CHARS_PER_TOKEN) * scale),
      calls, errors, topTool,
    };
  });
  // 每工具账单：定义（最新一次请求的真实占用）× 真实调用次数 × 结果累计。
  // 零调用的工具是「停用候选」——定义税每请求照付，却从未被用过。
  const callCounts = meta.sessionCallCounts || {};
  const perTool = Object.entries(latestDefs).map(([tool, chars]) => {
    const src = toolSource(tool);
    const usage = sessionResults[tool];
    return {
      tool,
      def: Math.round(chars / CHARS_PER_TOKEN),
      calls: callCounts[tool] || 0,
      resultTokens: usage ? Math.round((usage.chars / CHARS_PER_TOKEN) * scale) : 0,
      kind: src.kind,
      source: src.source,
      plugin: src.plugin,
      server: src.server,
    };
  });
  const unusedTools = perTool.filter((t) => t.calls === 0).sort((a, b) => b.def - a.def);
  const calledTools = perTool.filter((t) => t.calls > 0).sort((a, b) => b.resultTokens - a.resultTokens || b.def - a.def);

  return {
    generatedAt: new Date().toISOString(),
    window: win,
    session: {
      id: meta.sessionId,
      file: meta.file,
      models: [...meta.models].join(', '),
      sources: [...meta.sources],
      firstTs: meta.firstTs,
      lastTs: meta.lastTs,
      requests: requests.length,
      msgCount: meta.lastMsgCount,
      sizeBytes: meta.sizeBytes,
      parseErrors: meta.parseErrors,
      tokensIn: sumIn,
      tokensCached: sumCached,
      tokensOut: sumOut,
    },
    toolBill: {
      defGroups,
      resultGroups,
      resultTop: Object.entries(sessionResults)
        .map(([tool, e]) => ({ tool, tokens: Math.round((e.chars / CHARS_PER_TOKEN) * scale), calls: e.calls, errors: e.errors }))
        .sort((a, b) => b.tokens - a.tokens)
        .slice(0, 20),
      perTool: {
        unused: unusedTools.slice(0, 40),
        called: calledTools.slice(0, 40),
        unusedTotal: unusedTools.length,
        unusedSavings: unusedTools.reduce((s2, t) => s2 + t.def, 0),
        unusedSavingsDisableable: unusedTools
          .filter((t) => t.kind !== 'builtin')
          .reduce((s2, t) => s2 + t.def, 0),
      },
    },
    requests: requests.map((r, i) => ({
      i,
      t: r.t,
      src: r.src,
      model: r.model,
      msgCount: r.msgCount,
      usage: r.usage,
      est: est[i],
    })),
    last,
  };
}

/** Convenience: analyze one session (by prefix) into a dashboard payload. */
export async function analyzeSession({ session, window: win, topN = 12 } = {}) {
  const picked = pickFile(session);
  if (!picked) return { error: session ? `没有匹配 "${session}" 的会话` : `未在 ${ROLLOUT_DIR} 找到会话日志` };
  const { meta, requests } = await parseSessionFile(picked.file, { topN });
  if (!requests.length) return { error: `${meta.sessionId} 中没有带 usage 的请求记录` };
  const modelId = [...meta.models][0] || '';
  const resolved = resolveWindow(modelId, win);
  const payload = buildPayload(meta, requests, { window: resolved.window, topN });
  payload.windowSource = resolved.source;
  payload.detectedWindow = resolved.detected ?? null;
  payload.modelId = modelId;
  return { payload };
}

/** Human-readable session list rows. */
export function listSessions() {
  return listFiles().map((f) => ({
    sessionId: f.sessionId,
    sizeBytes: f.size,
    mtime: new Date(f.mtime).toISOString(),
  }));
}

const V2_PROVIDER_DIR = path.join(os.homedir(), '.zcode', 'v2', 'runtime', 'provider');
let modelRulesCache = null;

/**
 * ZCode's builtin model rules (modelMatch regex -> config.properties, with
 * contextWindow), from the newest provider runtime cache on disk. These are
 * the same rules the provider registry applies, so the detected window is the
 * one ZCode itself enforces. Empty array when the cache is absent/unreadable.
 */
export function loadModelRules() {
  if (modelRulesCache) return modelRulesCache;
  modelRulesCache = [];
  try {
    const files = [];
    for (const plat of fs.readdirSync(V2_PROVIDER_DIR, { withFileTypes: true })) {
      const platDir = path.join(V2_PROVIDER_DIR, plat.name);
      if (!plat.isDirectory()) continue;
      for (const ver of fs.readdirSync(platDir, { withFileTypes: true })) {
        const verDir = path.join(platDir, ver.name);
        if (!ver.isDirectory()) continue;
        for (const ep of fs.readdirSync(verDir, { withFileTypes: true })) {
          if (!ep.isDirectory()) continue;
          const f = path.join(verDir, ep.name, 'zcode-builtin.json');
          if (fs.existsSync(f)) files.push({ f, mtime: fs.statSync(f).mtimeMs });
        }
      }
    }
    files.sort((a, b) => b.mtime - a.mtime);
    if (files.length) {
      const data = JSON.parse(fs.readFileSync(files[0].f, 'utf8'));
      const rules = data?.config?.modelConfigRules?.modelRules;
      if (Array.isArray(rules)) {
        modelRulesCache = rules
          .filter((r) => r && typeof r.modelMatch === 'string')
          .map((r) => ({ match: r.modelMatch, props: r.config?.properties || {} }));
      }
    }
  } catch { /* keep empty — detection falls back below */ }
  return modelRulesCache;
}

/**
 * Effective context window for a model id, using ZCode's merge semantics:
 * rules apply in order and later matching rules override earlier properties
 * (e.g. GLM-5.3-Flash: base glm-5 rule 200k -> glm-5.3 rule 1M).
 * Returns { window: number|null, matched: boolean }.
 */
export function detectWindowForModel(modelId, rules = loadModelRules()) {
  if (!modelId || !rules.length) return { window: null, matched: false };
  let eff = {};
  let matched = false;
  for (const r of rules) {
    try {
      if (!new RegExp(r.match, 'i').test(modelId)) continue;
    } catch { continue; }
    matched = true;
    eff = { ...eff, ...r.props };
  }
  const window = Number.isFinite(eff.contextWindow) && eff.contextWindow > 0 ? eff.contextWindow : null;
  return { window, matched };
}

/** Resolve the display window: explicit > builtin-detected > 200k fallback. */
function resolveWindow(modelId, explicit) {
  if (Number.isFinite(explicit) && explicit > 0) return { window: explicit, source: 'manual' };
  const det = detectWindowForModel(modelId);
  if (det.window) return { window: det.window, source: 'auto', detected: det.window };
  return { window: 200000, source: 'fallback', detected: null };
}

/**
 * Scan ALL sessions and build the cross-session tool consumption leaderboard.
 * Each session's per-tool result chars are calibrated with that session's own
 * usage scale (same metric as the per-session views), then aggregated.
 */
export async function scanAllSessions({ topN = 12, sessionToolTop = 8, toolLimit = 40 } = {}) {
  const files = listFiles();
  const titles = await loadSessionTitles();
  const sessionsList = [];
  const toolTotals = new Map(); // tool -> {tokens, calls, errors, sessions:Set, kind, source, plugin}
  let latestSessionTs = 0;
  let latestSessionId = '';
  let latestDefs = {};
  let latestScale = 0;
  let latestModelId = '';
  let totalRequests = 0;
  let totalResultTokens = 0;
  for (const f of files) {
    let parsed;
    try {
      parsed = await parseSessionFile(f.file, { topN });
    } catch { continue; }
    const { meta, requests } = parsed;
    if (!requests.length) continue;
    const est = estimateRequests(requests, {});
    const scale = est[est.length - 1]?.scale || 0;
    const results = meta.sessionResults || {};
    let resultChars = 0;
    const sessionTop = [];
    for (const [tool, e] of Object.entries(results)) {
      const tokens = Math.round((e.chars / CHARS_PER_TOKEN) * scale);
      resultChars += e.chars;
      sessionTop.push({ tool, tokens, calls: e.calls, errors: e.errors });
      const src = toolSource(tool);
      const g = toolTotals.get(tool) || { tokens: 0, calls: 0, errors: 0, sessions: new Set(), kind: src.kind, source: src.source, plugin: src.plugin, server: src.server };
      g.tokens += tokens;
      g.calls += e.calls;
      g.errors += e.errors || 0;
      g.sessions.add(meta.sessionId);
      toolTotals.set(tool, g);
    }
    sessionTop.sort((a, b) => b.tokens - a.tokens);
    const resultTokens = Math.round((resultChars / CHARS_PER_TOKEN) * scale);
    totalRequests += requests.length;
    totalResultTokens += resultTokens;
    const ts = Date.parse(meta.lastTs || '') || 0;
    if (ts > latestSessionTs) {
      latestSessionTs = ts;
      latestSessionId = meta.sessionId;
      latestDefs = requests[requests.length - 1]?.toolDefs || {};
      latestScale = scale;
      latestModelId = [...meta.models][0] || '';
    }
    sessionsList.push({
      sessionId: meta.sessionId,
      name: titles[meta.sessionId] || meta.firstUser || meta.sessionId,
      resultTokens,
      requests: requests.length,
      lastTokens: est[est.length - 1]?.total || 0,
      models: [...meta.models].join(', '),
      lastTs: meta.lastTs,
      top: sessionTop.slice(0, sessionToolTop),
    });
  }
  sessionsList.sort((a, b) => b.resultTokens - a.resultTokens);
  const tools = [...toolTotals.entries()]
    .map(([tool, g]) => ({
      tool,
      tokens: g.tokens,
      calls: g.calls,
      errors: g.errors,
      sessions: g.sessions.size,
      kind: g.kind,
      source: g.source,
      plugin: g.plugin,
      server: g.server,
    }))
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, toolLimit);
  const usageBySource = {};
  for (const t of tools) {
    const key = t.kind === 'builtin' ? '内置' : t.source;
    usageBySource[key] = usageBySource[key] || { tokens: 0, calls: 0 };
    usageBySource[key].tokens += t.tokens;
    usageBySource[key].calls += t.calls;
  }

  // Merge with the db's full-history summary so ALL sessions appear (rollout
  // logs get rotated; the usage db does not). Log-covered sessions carry the
  // per-tool breakdown; the rest are marked logsAvailable:false.
  const dbSummaryResult = await loadSessionUsageSummary();
  const dbSummary = dbSummaryResult?.list || null;
  const byId = new Map(sessionsList.map((s) => [s.sessionId, s]));
  let merged = sessionsList;
  let dbTotals = null;
  if (dbSummary) {
    merged = dbSummary.map((d) => {
      const logSess = byId.get(d.sessionId);
      return {
        sessionId: d.sessionId,
        name: titles[d.sessionId] || d.title || d.sessionId,
        requests: d.requests,
        contextTotal: d.contextTotal,
        input: d.input,
        cached: d.cached,
        cacheCreate: d.cacheCreate,
        output: d.output,
        toolCalls: d.toolCalls,
        lastContext: d.lastContext,
        lastTs: d.lastTs ? new Date(d.lastTs).toISOString() : null,
        models: logSess?.models || '',
        resultTokens: logSess?.resultTokens ?? null,
        top: logSess?.top || [],
        logsAvailable: !!logSess,
      };
    });
    merged.sort((a, b) => b.contextTotal - a.contextTotal);
    dbTotals = {
      sessions: dbSummary.length,
      sessionsInDb: dbSummaryResult.sessionsInDb,
      requests: dbSummary.reduce((s, d) => s + d.requests, 0),
      contextTotal: dbSummary.reduce((s, d) => s + d.contextTotal, 0),
      output: dbSummary.reduce((s, d) => s + d.output, 0),
      input: dbSummary.reduce((s, d) => s + d.input, 0),
      cached: dbSummary.reduce((s, d) => s + d.cached, 0),
    };
  }
  const lbWin = resolveWindow(latestModelId, null);
  return {
    generatedAt: new Date().toISOString(),
    window: lbWin.window,
    windowSource: lbWin.source,
    sessionsList: merged,
    tools,
    totalRequests,
    totalResultTokens,
    sessionCount: sessionsList.length,
    dbTotals,
    logCoverage: sessionsList.length,
    // definitions are English JSON schemas — use the static chars/4 metric
    // (same as evaluate-plugin), NOT the session's content calibration factor
    defGroups: groupToolChars(latestDefs).map((g) => ({
      source: g.source, kind: g.kind, plugin: g.plugin, server: g.server,
      tokens: Math.round(g.chars / CHARS_PER_TOKEN),
    })),
    defSourceSession: latestSessionId,
    advice: buildPluginAdvice(
      groupToolChars(latestDefs).map((g) => ({
        source: g.source, kind: g.kind, plugin: g.plugin, server: g.server,
        tokens: Math.round(g.chars / CHARS_PER_TOKEN),
      })),
      usageBySource,
    ),
  };
}

/**
 * Plugin enable/disable advice, ranked by combining definition cost
 * (fixed per-request tax) with actual usage (calls / result consumption).
 *
 * Tiers:
 *   'off'    推荐停用 — unused and a real definition cost (>= 500 tokens)
 *   'active' 使用中    — has actual calls; cost is the price of that usage
 *   'minor'  影响极小 — unused but < 500 tokens/request
 *   'builtin' 内置     — cannot be disabled
 * Rows are pre-sorted: 推荐停用 → 使用中 → 影响极小 → 内置 (def desc within).
 */
export function buildPluginAdvice(defGroups, usageBySource, window = 200000) {
  const usage = usageBySource || {};
  const rows = defGroups.map((g) => {
    const u = usage[g.source] || { tokens: 0, calls: 0 };
    let verdict;
    if (g.kind === 'builtin') verdict = 'builtin';
    else if (u.calls > 0) verdict = 'active';
    else if (g.tokens >= 500) verdict = 'off';
    else verdict = 'minor';
    return {
      source: g.source, kind: g.kind, plugin: g.plugin, server: g.server,
      def: g.tokens, calls: u.calls, resultTokens: u.tokens,
      verdict, windowPct: (g.tokens / window) * 100,
    };
  });
  const order = { off: 0, active: 1, minor: 2, builtin: 3 };
  rows.sort((a, b) => (order[a.verdict] - order[b.verdict]) || (b.def - a.def));
  const savingsTotal = rows.filter((r) => r.verdict === 'off').reduce((s, r) => s + r.def, 0);
  return { rows, savingsTotal };
}

/** Tool cost bill lines for text summaries (CLI + MCP tool). */
export function toolBillSummary(data) {
  const bill = data.toolBill;
  if (!bill || !bill.defGroups?.length) return [];
  const lines = [];
  lines.push('**工具定义按来源**(每次请求固定占用):');
  lines.push('');
  lines.push(bill.defGroups.map((g) => `${g.source} ${fmtTok(g.tokens)}`).join(' · '));
  const pluginGroups = bill.defGroups.filter((g) => g.kind === 'plugin');
  if (pluginGroups.length) {
    const g = pluginGroups[0];
    lines.push(`停用「${g.plugin}」每请求可省约 ${fmtTok(g.tokens)} tokens。`);
  }
  const res = bill.resultGroups || [];
  if (res.length) {
    lines.push('');
    lines.push('**工具结果按来源**(会话累计): ' + res.slice(0, 6).map((g) => `${g.source} ${fmtTok(g.tokens)}(${g.calls} 次)`).join(' · '));
  }
  return lines;
}
