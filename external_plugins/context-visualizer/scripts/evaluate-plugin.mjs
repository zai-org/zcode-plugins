#!/usr/bin/env node
/**
 * evaluate-plugin — estimate the context-window cost of a plugin BEFORE/after
 * installing it, so you can decide whether it is worth enabling.
 *
 * How it works: for each stdio MCP server declared in the plugin manifest,
 * spawn it, perform the MCP handshake, call tools/list, and estimate the
 * token occupancy of every tool definition (JSON chars / 4, the same metric
 * the session analyzer uses). Tool definitions are sent with EVERY request,
 * so this is a fixed per-request occupancy once the plugin is enabled.
 * Skills/commands only cost tokens when actually loaded — counted, not summed.
 *
 * Usage:
 *   node evaluate-plugin.mjs <plugin-path> [--json]
 *   node evaluate-plugin.mjs --market <marketplace-dir> [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CHARS_PER_TOKEN = 4;

const argv = process.argv.slice(2);
const has = (n) => argv.includes(n);
const argVal = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : undefined;
};
const optJson = has('--json');
const marketDir = argVal('--market');
const target = marketDir || argv.find((a, i) => !a.startsWith('--') && argv[i - 1] !== '--market');

const fmt = (n) => (Math.abs(n) >= 10000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(Math.round(n)));

function readManifest(pluginDir) {
  const p = path.join(pluginDir, '.zcode-plugin', 'plugin.json');
  if (!fs.existsSync(p)) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

function countDirItems(root, fileName) {
  if (!root || !fs.existsSync(root)) return 0;
  try {
    return fs.readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && fs.existsSync(path.join(root, e.name, fileName)))
      .length;
  } catch { return 0; }
}

/** Collect stdio MCP server defs from a manifest (inline or .mcp.json). */
function collectServers(manifest, pluginDir) {
  const defs = [];
  const remote = [];
  let raw = manifest.mcpServers;
  if (typeof raw === 'string') {
    const p = path.resolve(pluginDir, raw);
    if (fs.existsSync(p)) {
      try { raw = JSON.parse(fs.readFileSync(p, 'utf8')).mcpServers || {}; } catch { raw = {}; }
    } else raw = {};
  }
  for (const [name, cfg] of Object.entries(raw || {})) {
    if (cfg?.type === 'stdio' && cfg.command) defs.push({ name, ...cfg });
    else if (cfg && cfg.type !== 'stdio') remote.push(name);
  }
  return { defs, remote };
}

/** Spawn one MCP stdio server, handshake, tools/list; resolve {tools, error}. */
function listTools(serverDef, pluginDir, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const substitute = (s) => String(s).replaceAll('${CLAUDE_PLUGIN_ROOT}', pluginDir).replaceAll('${ZCODE_PLUGIN_ROOT}', pluginDir);
    let child;
    try {
      child = spawn(substitute(serverDef.command), (serverDef.args || []).map(substitute), {
        cwd: pluginDir,
        env: {
          ...process.env,
          ZCODE_PLUGIN_ROOT: pluginDir,
          CLAUDE_PLUGIN_ROOT: pluginDir,
          ...(serverDef.env ? Object.fromEntries(Object.entries(serverDef.env).map(([k, v]) => [k, substitute(v)])) : {}),
        },
        stdio: ['pipe', 'pipe', 'ignore'],
      });
    } catch (e) {
      resolve({ tools: [], error: 'spawn 失败: ' + e.message });
      return;
    }
    let buf = '';
    let tools = [];
    let error = null;
    const timer = setTimeout(() => { error = error || `tools/list 超时(${timeoutMs}ms)`; finish(); }, timeoutMs);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      resolve({ tools, error });
    };
    child.on('error', (e) => { error = error || 'spawn 错误: ' + e.message; finish(); });
    child.stdout.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.id === 1) {
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 2 }) + '\n');
        } else if (msg.id === 2) {
          tools = msg.result?.tools || [];
          finish();
        }
      }
    });
    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0', method: 'initialize', id: 1,
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'context-visualizer-evaluator', version: '0.3.2' } },
    }) + '\n');
  });
}

async function evaluatePlugin(pluginDir) {
  const manifest = readManifest(pluginDir);
  if (!manifest) return { dir: pluginDir, error: '未找到 .zcode-plugin/plugin.json' };
  const { defs, remote } = collectServers(manifest, pluginDir);
  const tools = [];
  const serverNotes = [];
  for (const name of remote) serverNotes.push(`${name}: 远程 MCP,工具由宿主运行时注入,无法静态估算`);
  for (const def of defs) {
    const r = await listTools(def, pluginDir);
    if (r.error) serverNotes.push(`${def.name}: ${r.error}`);
    for (const t of r.tools) {
      const name = t.name || '?';
      tools.push({ name, tokens: Math.round(JSON.stringify(t).length / CHARS_PER_TOKEN), server: def.name });
    }
  }
  tools.sort((a, b) => b.tokens - a.tokens);
  const skills = countDirItems(path.join(pluginDir, manifest.skills || 'skills'), 'SKILL.md');
  let commands = 0;
  {
    const cmdDir = path.join(pluginDir, manifest.commands || 'commands');
    if (fs.existsSync(cmdDir)) {
      try { commands = fs.readdirSync(cmdDir).filter((f) => f.endsWith('.md')).length; } catch { /* ignore */ }
    }
  }
  return {
    dir: pluginDir,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description || '',
    tools,
    toolTokens: tools.reduce((s, t) => s + t.tokens, 0),
    skills,
    commands,
    serverNotes,
  };
}

function renderReport(list) {
  const lines = [];
  const rows = list.filter((r) => !r.error);
  lines.push('## ⚖️ 插件安装成本预览');
  lines.push('');
  lines.push('工具定义随每次请求发送 —— 启用即固定占用窗口(缓存只省钱不省窗口)。估算口径: schema JSON 字符数 / 4。');
  lines.push('');
  lines.push('| 插件 | 工具数 | 定义 tokens/请求 | 占 200k 窗口 | Skills* | 备注 |');
  lines.push('|---|---|---|---|---|---|');
  for (const r of rows.sort((a, b) => b.toolTokens - a.toolTokens)) {
    lines.push(`| ${r.name} | ${r.tools.length} | ${fmt(r.toolTokens)} | ${(r.toolTokens / 200000 * 100).toFixed(2)}% | ${r.skills} | ${(r.serverNotes || []).join('; ') || ''} |`);
  }
  for (const r of list.filter((r) => r.error)) {
    lines.push(`| ${path.basename(r.dir)} | — | — | — | — | ${r.error} |`);
  }
  lines.push('');
  lines.push('*Skills/Commands 按需加载,不常驻窗口,未计入固定开销。');
  for (const r of rows.sort((a, b) => b.toolTokens - a.toolTokens).slice(0, 3)) {
    if (!r.tools.length) continue;
    lines.push('');
    lines.push(`**${r.name} 工具明细 Top**: ` + r.tools.slice(0, 8).map((t) => `${t.name} ${fmt(t.tokens)}`).join(' · '));
  }
  return lines.join('\n');
}

// ---------- main ----------
const dirs = [];
if (marketDir) {
  const catalog = path.join(marketDir, 'marketplace.json');
  if (fs.existsSync(catalog)) {
    try {
      const cat = JSON.parse(fs.readFileSync(catalog, 'utf8'));
      for (const entry of cat.plugins || []) {
        const p = path.resolve(marketDir, entry.source || '');
        if (fs.existsSync(p)) dirs.push(p);
      }
    } catch { /* fall through */ }
  }
  if (!dirs.length) {
    for (const e of fs.readdirSync(marketDir, { withFileTypes: true })) {
      if (e.isDirectory() && fs.existsSync(path.join(marketDir, e.name, '.zcode-plugin', 'plugin.json'))) dirs.push(path.join(marketDir, e.name));
    }
  }
} else if (target) {
  dirs.push(path.resolve(target));
}
if (!dirs.length) {
  console.error('用法: node evaluate-plugin.mjs <插件目录> [--json]\n      node evaluate-plugin.mjs --market <市场目录> [--json]');
  process.exit(1);
}

const results = [];
for (const d of dirs) results.push(await evaluatePlugin(d));

if (optJson) {
  console.log(JSON.stringify(results, null, 2));
} else {
  console.log(renderReport(results));
}
