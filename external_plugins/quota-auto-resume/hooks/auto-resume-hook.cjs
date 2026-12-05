#!/usr/bin/env node
'use strict';

// quota-auto-resume：按 ZCode 套餐额度停用高消耗工具，额度恢复后续跑。
// 额度来源：ZCode 桌面端轮询后写在日志里的快照（不读凭据、不发请求）。
// 用法：node auto-resume-hook.cjs <PreToolUse|UserPromptSubmit|SessionStart>  （hook 输入走 stdin）
//       node auto-resume-hook.cjs status                               （给人看的额度表）

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULTS = {
  threshold: 80,      // 用到百分之几即停用高消耗工具
  warnAt: 60,         // 用到百分之几开始在每轮提示里提醒
  maxAgeMin: 20,      // 快照超过多少分钟视为过期（过期不拦）
  highCost: '^(Agent|Task)$|image|video|browser|playwright|firefox|devtools|computer|(^|[^a-z])cua([^a-z]|$)|websearch|web_search|webfetch|web_reader|3d|tripo|blender|designcraft|screencast|node_repl',
};
const CRON_MARK = 'quota-auto-resume 额度恢复探测';

function stateDir() {
  return process.env.QUOTA_AUTO_RESUME_HOME || path.join(os.homedir(), '.zcode', 'quota-auto-resume');
}

function loadConfig() {
  const file = path.join(stateDir(), 'config.json');
  try {
    return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch {
    return { ...DEFAULTS };
  }
}

function logDir() {
  const candidates = [];
  if (process.env.QUOTA_AUTO_RESUME_LOGS) candidates.push(process.env.QUOTA_AUTO_RESUME_LOGS);
  if (process.env.ZCODE_DATA_BASE_DIR) {
    candidates.push(path.join(process.env.ZCODE_DATA_BASE_DIR, '.zcode', 'v2', 'logs'));
  }
  candidates.push(path.join(os.homedir(), '.zcode', 'v2', 'logs'));
  return candidates.find((dir) => { try { return fs.statSync(dir).isDirectory(); } catch { return false; } }) || null;
}

function dateStamps() {
  const out = [];
  for (const back of [0, 1]) {
    const d = new Date(Date.now() - back * 86400000);
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
  }
  return out;
}

// 只读文件尾部，日志再大也不拖慢 hook。
function readTail(file, maxBytes = 4 * 1024 * 1024) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const length = Math.min(size, maxBytes);
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, size - length);
    let text = buf.toString('utf8');
    if (size > length) text = text.slice(text.indexOf('\n') + 1);
    return text;
  } finally {
    fs.closeSync(fd);
  }
}

function lineTimeAt(text, index) {
  const start = text.lastIndexOf('\n', index) + 1;
  const m = /^\[(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(text.slice(start, start + 32));
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : NaN;
}

// 快照行形如：... [usage-stats] <文案> {"balanceCount":2,"balances":[...],"code":0,...}
// 只认 JSON 结构，不认文案，客户端换语言不受影响。
function parseModels(text) {
  const key = '{"balanceCount":';
  for (let at = text.lastIndexOf(key); at !== -1; at = text.lastIndexOf(key, at - 1)) {
    const end = text.indexOf('\n', at);
    try {
      const data = JSON.parse(text.slice(at, end === -1 ? undefined : end));
      const seen = new Set();
      const models = [];
      for (const b of data.balances || []) {
        if (!b.show_name || b.total_units == null || b.used_units == null || seen.has(b.entitlement_id)) continue;
        seen.add(b.entitlement_id);
        models.push({ name: b.show_name, used: b.used_units, total: b.total_units, remaining: b.remaining_units });
      }
      if (models.length) return { at: lineTimeAt(text, at), models };
    } catch { /* 尾部被截断的行，继续往前找 */ }
  }
  return null;
}

// MCP 额度行形如：... [usage-stats] <文案> {"body":"{\"code\":0,...\"total_usage\":{\"used\":0,\"limit\":1000}...}","durationMs":...}
function parseMcp(text) {
  const key = '{"body":"';
  for (let at = text.lastIndexOf(key); at !== -1; at = text.lastIndexOf(key, at - 1)) {
    try {
      const end = text.indexOf('","durationMs"', at);
      if (end === -1) continue;
      const body = JSON.parse(JSON.parse(text.slice(at + key.length - 1, end + 1)));
      const usage = body?.data?.total_usage;
      if (!usage || usage.limit == null || usage.used == null) continue;
      return { at: lineTimeAt(text, at), used: usage.used, limit: usage.limit, nextRefreshAt: body.data.next_refresh_at || null };
    } catch { /* 往前找 */ }
  }
  return null;
}

function readSnapshot(now = Date.now()) {
  const dir = logDir();
  const snap = { dir, at: NaN, models: [], mcp: null, modelRatio: null, mcpRatio: null };
  if (!dir) return snap;
  let models = null;
  let mcp = null;
  for (const stamp of dateStamps()) {
    const file = path.join(dir, `${stamp}.log`);
    if (!fs.existsSync(file)) continue;
    const tail = readTail(file);
    if (!models) models = parseModels(tail);
    if (!mcp) mcp = parseMcp(tail);
    if (models && mcp) break;
  }
  if (models) {
    snap.at = models.at;
    snap.models = models.models;
    const ratios = models.models.filter((m) => m.total > 0).map((m) => m.used / m.total);
    snap.modelRatio = ratios.length ? Math.max(...ratios) : null;
    const newest = models.models.filter((m) => m.total > 0).sort((a, b) => b.used / b.total - a.used / a.total)[0];
    snap.topModel = newest ? newest.name : null;
  }
  if (mcp) {
    snap.mcp = { used: mcp.used, limit: mcp.limit, nextRefreshAt: mcp.nextRefreshAt };
    snap.mcpRatio = mcp.limit > 0 ? mcp.used / mcp.limit : null;
    if (Number.isNaN(snap.at) || mcp.at > snap.at) snap.at = mcp.at;
  }
  snap.ageMin = Number.isNaN(snap.at) ? null : Math.max(0, (now - snap.at) / 60000);
  return snap;
}

function evaluate(snap, config, now = Date.now()) {
  const fresh = snap.ageMin != null && snap.ageMin <= config.maxAgeMin;
  return {
    fresh,
    modelTripped: fresh && snap.modelRatio != null && snap.modelRatio >= config.threshold / 100,
    mcpTripped: fresh && snap.mcpRatio != null && snap.mcpRatio >= config.threshold / 100,
  };
}

const pct = (ratio) => (ratio == null ? '未知' : `${(ratio * 100).toFixed(1)}%`);
const line = (snap) => {
  const models = snap.models.length
    ? snap.models.map((m) => `${m.name} ${pct(m.total > 0 ? m.used / m.total : null)}（${m.used}/${m.total}）`).join('、')
    : '未知';
  const mcp = snap.mcp ? `${pct(snap.mcpRatio)}（${snap.mcp.used}/${snap.mcp.limit}）` : '未知';
  return `模型额度 ${models}；官方 MCP 调用额度 ${mcp}；快照${snap.ageMin == null ? '无' : `${snap.ageMin.toFixed(0)} 分钟前`}。`;
};

function pendingDir() {
  return path.join(stateDir(), 'pending');
}

function readPending() {
  const dir = pendingDir();
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { return []; }
  const out = [];
  for (const name of names) {
    try {
      const item = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      out.push({ file: path.join(dir, name), ...item });
    } catch { /* 坏文件略过 */ }
  }
  return out;
}

function markPending(sessionId, tool, kind, snap) {
  if (!sessionId) return;
  const dir = pendingDir();
  const file = path.join(dir, `${String(sessionId).replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
  const ratio = kind === 'mcp' ? snap.mcpRatio : snap.modelRatio;
  const payload = { sessionId, tool, kind, ratio, at: new Date().toISOString() };
  // 同一会话本轮已经记过且内容相同就不反复写盘。
  try {
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(`"tool":${JSON.stringify(tool)}`)) return;
  } catch { /* 写不了就当没记过 */ }
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload));
    fs.renameSync(tmp, file);
  } catch { /* 记不下交接标记不影响拦截本身 */ }
}

function writeOut(obj) {
  const bytes = obj ? JSON.stringify(obj) : '';
  if (!bytes) { process.exitCode = 0; return; }
  // Windows 下写完 stdout 立刻 exit 会丢输出，等写回调再退出。
  process.stdout.write(bytes, () => { process.exitCode = 0; });
  process.stdout.on('error', () => { process.exitCode = 0; });
}

function readStdin() {
  try {
    if (process.stdin.isTTY) return {};
    const raw = fs.readFileSync(0, 'utf8').trim();
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

const toolNameOf = (input) => input.toolName ?? input.tool_name ?? input.tool?.name ?? input.name ?? '';
const sessionIdOf = (input) => input.sessionId ?? input.session_id ?? '';
const promptOf = (input) => String(input.prompt ?? input.input ?? input.text ?? '');

function onPreToolUse(input, config, snap, state) {
  const tool = String(toolNameOf(input));
  const deny = (kind, reason) => {
    markPending(sessionIdOf(input), tool, kind, snap);
    writeOut({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    });
  };
  if (!state.fresh) return writeOut(null);
  if (state.mcpTripped && /^mcp__/i.test(tool)) {
    return deny('mcp', `[quota-auto-resume] 官方 MCP 调用额度已用 ${pct(snap.mcpRatio)}，达到 ${config.threshold}% 上限，本次已停用「${tool}」。请立即收尾：把当前进度和下一步写成交接说明，告知用户额度恢复后会自动续跑，然后结束本轮。`);
  }
  if (state.modelTripped && new RegExp(config.highCost, 'i').test(tool)) {
    return deny('model', `[quota-auto-resume] 模型额度已用 ${pct(snap.modelRatio)}（${snap.topModel}），达到 ${config.threshold}% 上限，本次已停用高消耗工具「${tool}」。轻量工具（读写文件、普通命令）仍可用。请立即收尾：把当前进度和下一步写成交接说明，告知用户额度恢复后会自动续跑，然后结束本轮。`);
  }
  return writeOut(null);
}

function onPrompt(input, config, snap, state) {
  const prompt = promptOf(input);
  const context = (text) => writeOut(text ? { additionalContext: text } : null);
  const recovered = (item) => state.fresh && (item.kind === 'mcp' ? !state.mcpTripped : !state.modelTripped);

  if (prompt.includes(CRON_MARK)) {
    const items = readPending();
    if (!items.length) return context('[quota-auto-resume] 没有等待续跑的会话。只回复「无待续」，不要做别的。');
    if (!state.fresh) return context(`[quota-auto-resume] 额度快照已过期（${line(snap)}），无法判断是否恢复。只回复「数据过期」，不要续跑任何会话。`);
    const ready = items.filter(recovered);
    if (!ready.length) return context(`[quota-auto-resume] 额度尚未恢复（${line(snap)}）。只回复「未恢复」，不要续跑任何会话。`);
    return context(`[quota-auto-resume] 额度已恢复（${line(snap)}）。请依次用 SendToSession 给下列会话发送「额度已恢复，请从中断处继续」，每发成功一个就用 Bash 删除其标记文件；不要在这些会话里做别的事，也不要新建会话：\n${
      ready.map((i) => `- 会话 ${i.sessionId}（上次停在「${i.tool}」，标记文件 ${i.file}）`).join('\n')}`);
  }

  const sid = sessionIdOf(input);
  const mine = readPending().find((i) => i.sessionId && i.sessionId === sid);
  if (mine && recovered(mine)) {
    try { fs.unlinkSync(mine.file); } catch { /* 删不掉也无碍 */ }
    return context(`[quota-auto-resume] 额度已恢复（${line(snap)}）。本会话上一轮在「${mine.tool}」处因额度不足中断，请从中断处继续。`);
  }

  const highest = Math.max(snap.modelRatio ?? 0, snap.mcpRatio ?? 0);
  if (state.fresh && highest * 100 >= config.warnAt) {
    return context(`[quota-auto-resume] ${line(snap)} 到 ${config.threshold}% 将停用高消耗工具（子代理、生图生视频、浏览器等），请节省额度、优先完成主线。`);
  }
  return context('');
}

function onSessionStart(config, snap) {
  const flag = path.join(stateDir(), 'setup-notified');
  const notified = fs.existsSync(flag);
  if (!notified) {
    try {
      fs.mkdirSync(stateDir(), { recursive: true });
      fs.writeFileSync(flag, new Date().toISOString());
    } catch { /* 下次再提示 */ }
  }
  const fresh = snap.ageMin != null && snap.ageMin <= config.maxAgeMin;
  const status = !snap.dir ? '没有找到 ZCode 日志目录，暂时读不到额度'
    : !fresh ? '额度快照缺失或已过期，暂不拦截'
      : line(snap);
  const setup = notified ? '' : `\n本机还没有额度恢复探测的定时任务。请现在用 CronCreate 建一个： recurring=true，cron=\"*/30 * * * *\"，标题「每30分钟 quota-auto-resume 额度恢复探测」，prompt 原样如下（单行）：\n「${CRON_MARK}。按系统注入的 quota-auto-resume 提示判断：有待续会话且额度已恢复才用 SendToSession 续跑；否则只回复一行，不做任何别的事。」建好后用一句话告知用户。`;
  return writeOut({ additionalContext: `[quota-auto-resume] 已启用。${status}。${config.threshold}% 起停用高消耗工具，配置在 ${path.join(stateDir(), 'config.json')}（阈值 threshold、提醒线 warnAt、快照有效期 maxAgeMin、高消耗工具正则 highCost）。${setup}` });
}

function printStatus() {
  const config = loadConfig();
  const snap = readSnapshot();
  const state = evaluate(snap, config);
  console.log(`日志目录：${snap.dir || '未找到'}`);
  console.log(line(snap));
  console.log(`状态：${!state.fresh ? '快照缺失或过期，不拦截' : state.modelTripped || state.mcpTripped ? '已达阈值，高消耗工具已停用' : '正常，未拦截'}`);
  console.log(`阈值：${config.threshold}%（提醒线 ${config.warnAt}%，快照有效期 ${config.maxAgeMin} 分钟）`);
  console.log(`待续跑会话：${readPending().length} 个`);
}

function main() {
  const event = process.argv[2];
  if (event === 'status') return printStatus();
  const config = loadConfig();
  const snap = readSnapshot();
  const state = evaluate(snap, config);
  const input = readStdin();
  if (event === 'PreToolUse') return onPreToolUse(input, config, snap, state);
  if (event === 'UserPromptSubmit') return onPrompt(input, config, snap, state);
  if (event === 'SessionStart') return onSessionStart(config, snap);
  process.exitCode = 2;
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    // 自身出错一律放行，不因插件故障卡住用户。
    process.stderr.write(`[quota-auto-resume] hook 内部错误，已放行：${error && error.message}\n`);
    writeOut(null);
  }
}

module.exports = { DEFAULTS, parseModels, parseMcp, evaluate, readSnapshot };
