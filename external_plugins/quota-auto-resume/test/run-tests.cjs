'use strict';
// 运行：node test/run-tests.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const hook = path.join(__dirname, '..', 'hooks', 'auto-resume-hook.cjs');
const lib = require(hook);

const logLine = (time, body) => `[${time}] [info] [pid:1] [main] [host-log] (local-1) [host] [${time}.123] [pid:2] [usage-stats] 某文案 ${body}\n`;
const modelsBody = (a, b) => JSON.stringify({ balanceCount: 2, balances: [
  { entitlement_id: 'e1', show_name: 'GLM-5.4', total_units: 3000000, used_units: a, remaining_units: 3000000 - a },
  { entitlement_id: 'e2', show_name: 'GLM-5.3-Flash', total_units: 5000000, used_units: b, remaining_units: 5000000 - b },
], code: 0, payload: { balances: [{ bucket_id: 'x' }] } });
const mcpBody = (used) => JSON.stringify({ body: JSON.stringify({ code: 0, data: { server_time: 1, next_refresh_at: 1796486400, total_usage: { used, limit: 1000, remaining: 1000 - used } } }), durationMs: 10, status: 200 });

const now = new Date();
const stamp = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const clock = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;

let passed = 0;
const test = (name, fn) => { fn(); passed += 1; console.log(`ok ${passed} - ${name}`); };

test('解析模型额度：取最近一条、去重、不收 payload 里的桶', () => {
  const text = logLine('2026-12-05 10:00:00', modelsBody(10, 0)) + logLine('2026-12-05 10:05:00', modelsBody(900000, 0));
  const got = lib.parseModels(text);
  assert.equal(got.models.length, 2);
  assert.equal(got.models[0].used, 900000);
  assert.equal(got.at, new Date(2026, 11, 5, 10, 5, 0).getTime());
});

test('解析 MCP 额度：转义 body 能拆出来，无 total_usage 的行跳过', () => {
  const text = logLine('2026-12-05 10:00:00', JSON.stringify({ body: '{"code":0,"data":{"other":1}}', durationMs: 5 })) + logLine('2026-12-05 10:06:00', mcpBody(850));
  const got = lib.parseMcp(text);
  assert.deepEqual([got.used, got.limit], [850, 1000]);
});

test('读快照：日志目录与过期时间', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qg-test-'));
  try {
    fs.writeFileSync(path.join(dir, `${stamp(now)}.log`),
      logLine(`${stamp(now)} ${clock(now)}`, modelsBody(600000, 2000000)) + logLine(`${stamp(now)} ${clock(now)}`, mcpBody(50)));
    process.env.QUOTA_AUTO_RESUME_LOGS = dir;
    delete process.env.ZCODE_DATA_BASE_DIR;
    const snap = lib.readSnapshot();
    assert.equal(snap.modelRatio, 0.4);
    assert.equal(snap.mcpRatio, 0.05);
    assert.ok(snap.ageMin < 1);
    assert.equal(snap.topModel, 'GLM-5.3-Flash');
  } finally { delete process.env.QUOTA_AUTO_RESUME_LOGS; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('判定：未到阈值不拦、到阈值拦、快照过期不拦', () => {
  const config = { ...lib.DEFAULTS };
  const snap = { ageMin: 1, modelRatio: 0.8, mcpRatio: 0.1 };
  assert.deepEqual(lib.evaluate(snap, config, 0), { fresh: true, modelTripped: true, mcpTripped: false });
  assert.equal(lib.evaluate({ ageMin: 1, modelRatio: 0.799, mcpRatio: 0.99 }, config).mcpTripped, true);
  assert.equal(lib.evaluate({ ageMin: 1, modelRatio: 0.99, mcpRatio: null }, config).modelTripped, true);
  const stale = lib.evaluate({ ageMin: 21, modelRatio: 0.99, mcpRatio: 0.99 }, config);
  assert.equal(stale.fresh, false);
  assert.equal(stale.modelTripped, false);
});

// 端到端：真跑 hook 进程。
function run(event, input, env) {
  const r = spawnSync(process.execPath, [hook, event], { input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, ...env } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, '', r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}
function withLogs(text, fn) {
  const logs = fs.mkdtempSync(path.join(os.tmpdir(), 'qg-logs-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'qg-home-'));
  try {
    fs.writeFileSync(path.join(logs, `${stamp(now)}.log`), text);
    fn({ QUOTA_AUTO_RESUME_LOGS: logs, QUOTA_AUTO_RESUME_HOME: home }, home);
  } finally { fs.rmSync(logs, { recursive: true, force: true }); fs.rmSync(home, { recursive: true, force: true }); }
}
const freshPair = (a, m) => logLine(`${stamp(now)} ${clock(now)}`, modelsBody(a, 0)) + logLine(`${stamp(now)} ${clock(now)}`, mcpBody(m));

test('端到端：额度 90% 时拦 Agent、放 Read，并记下待续跑标记', () => {
  withLogs(freshPair(2700000, 10), (env, home) => {
    const denied = run('PreToolUse', { toolName: 'Agent', sessionId: 's1' }, env);
    assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(denied.hookSpecificOutput.permissionDecisionReason, /收尾/);
    assert.equal(run('PreToolUse', { toolName: 'Read', sessionId: 's1' }, env), null);
    const pending = fs.readdirSync(path.join(home, 'pending'));
    assert.deepEqual(pending, ['s1.json']);
  });
});

test('端到端：MCP 额度 95% 时只拦 mcp__ 工具，子代理照放', () => {
  withLogs(freshPair(100, 950), (env) => {
    assert.equal(run('PreToolUse', { toolName: 'mcp__serena__find_symbol', sessionId: 's2' }, env).hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(run('PreToolUse', { toolName: 'Agent', sessionId: 's2' }, env), null);
  });
});

test('端到端：额度正常、快照过期、没有日志时一律放行且无输出', () => {
  withLogs(freshPair(100, 10), (env) => {
    assert.equal(run('PreToolUse', { toolName: 'Agent', sessionId: 's3' }, env), null);
    assert.equal(run('UserPromptSubmit', { prompt: '你好', sessionId: 's3' }, env), null);
  });
  withLogs(logLine('2020-01-01 08:00:00', modelsBody(2999999, 4999999)) + logLine('2020-01-01 08:00:00', mcpBody(1000)), (env) => {
    assert.equal(run('PreToolUse', { toolName: 'Agent', sessionId: 's4' }, env), null);
  });
  withLogs('', (env) => {
    assert.equal(run('PreToolUse', { toolName: 'Agent', sessionId: 's5' }, { ...env, QUOTA_AUTO_RESUME_LOGS: path.join(os.tmpdir(), 'qg-no-such-dir') }), null);
  });
});

test('端到端：额度 70% 时每轮提醒，续跑探测回复未恢复', () => {
  withLogs(freshPair(2100000, 10), (env) => {
    assert.match(run('UserPromptSubmit', { prompt: '继续', sessionId: 's6' }, env).additionalContext, /70\.0%/);
  });
  withLogs(freshPair(2700000, 10), (env, home) => {
    fs.mkdirSync(path.join(home, 'pending'));
    fs.writeFileSync(path.join(home, 'pending', 's7.json'), JSON.stringify({ sessionId: 's7', tool: 'Agent', kind: 'model' }));
    const cron = run('UserPromptSubmit', { prompt: 'quota-auto-resume 额度恢复探测', sessionId: 'cron' }, env);
    assert.match(cron.additionalContext, /未恢复/);
    // 次日额度清零后的快照：探测应给出续跑指令；原会话自己回来时清掉标记并提示继续。
    const freshLogs = freshPair(0, 0);
    const logs = env.QUOTA_AUTO_RESUME_LOGS;
    fs.writeFileSync(path.join(logs, `${stamp(now)}.log`), freshLogs);
    assert.match(run('UserPromptSubmit', { prompt: 'quota-auto-resume 额度恢复探测', sessionId: 'cron' }, env).additionalContext, /SendToSession[\s\S]*s7/);
    assert.match(run('UserPromptSubmit', { prompt: '接着做', sessionId: 's7' }, env).additionalContext, /从中断处继续/);
    assert.deepEqual(fs.readdirSync(path.join(home, 'pending')), []);
    assert.match(run('UserPromptSubmit', { prompt: 'quota-auto-resume 额度恢复探测', sessionId: 'cron' }, env).additionalContext, /无待续/);
  });
});

test('端到端：不认识的字段名和坏输入也不崩', () => {
  withLogs(freshPair(2700000, 10), (env) => {
    assert.equal(run("PreToolUse", { tool: { name: "Read" } }, env), null);
    const r = spawnSync(process.execPath, [hook, 'PreToolUse'], { input: 'not json', encoding: 'utf8', env: { ...process.env, ...env } });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
  });
});

console.log(`\n全部通过：${passed} 项`);
