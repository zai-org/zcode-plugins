import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { identifyTool, MATCHER, SERVICES, sourceStore, validateQuery } from '../plugins/finance/lib/source-store.mjs';

const plugin = resolve('plugins/finance');
const toolName = 'mcp__plugin_hexin_hexin-stock__get_stock_performance';
const response = { content: [{ type: 'text', text: JSON.stringify({ rows: [{ date: '2026-11-06', close: 1453 }] }) }],
  structuredContent: { rows: [{ date: '2026-11-06', close: 1453 }] }, isError: false };

test('SessionStart emits only financial Skill pointers across session lifecycle events', async () => {
  const config = JSON.parse(await readFile(join(plugin, 'hooks/hooks.json')));
  const entry = config.hooks.SessionStart[0];
  assert.equal(entry.matcher, undefined);
  assert.equal(entry.hooks.length, 1);
  const hook = entry.hooks[0];
  assert.equal(hook.type, 'process');
  assert.equal(hook.command, 'node');
  assert.equal(hook.onError, 'allow');
  for (const source of ['startup', 'resume', 'clear', 'compact']) {
    const args = hook.args.map(arg => arg.replace('${ZCODE_PLUGIN_ROOT}', plugin));
    const out = JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8',
      env: { ...process.env, ZCODE_PLUGIN_ROOT: plugin }, timeout: hook.timeoutMs,
      input: JSON.stringify({ hook_event_name: 'SessionStart', source }) }));
    assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
    const context = out.hookSpecificOutput.additionalContext;
    assert.match(context, /金融任务请按需读取对应金融 Skill/);
    assert.match(context, /需要拆解、跨域组合或明确要求独立复核已有成品时可读 `finance:finance-overview`/);
    assert(context.includes(join(plugin, 'skills')));
    assert(Buffer.byteLength(context.replace(join(plugin, 'skills'), ''), 'utf8') < 300);
    assert.doesNotMatch(context, /Office|xlsx-author|pptx-author|report-render|# 金融|financial_analysis_data/);
  }
});

test('SessionStart survives relocated paths and stays silent for unavailable entry files', async t => {
  const root = await mkdtemp(join(tmpdir(), 'finance hook 中文 '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const relocated = join(root, process.platform === 'win32' ? 'plugin space' : 'plugin "quote" \\ path\nline');
  const overview = join(relocated, 'skills/finance-overview');
  await mkdir(overview, { recursive: true });
  const invoke = () => execFileSync(process.execPath, [join(plugin, 'hooks/session-start.mjs')], {
    env: { ...process.env, ZCODE_PLUGIN_ROOT: relocated }, encoding: 'utf8', timeout: 5000,
    input: '{"hook_event_name":"SessionStart","source":"startup"}\n',
  });
  assert.equal(invoke(), '');
  await writeFile(join(overview, 'SKILL.md'), 'BODY-SENTINEL: do not inject the full Skill');
  const context = JSON.parse(invoke()).hookSpecificOutput.additionalContext;
  assert(context.includes(join(relocated, 'skills')));
  assert.doesNotMatch(context, /BODY-SENTINEL/);
  await rm(join(overview, 'SKILL.md'));
  await mkdir(join(overview, 'SKILL.md'));
  assert.equal(invoke(), '');
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'finance sources test '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, 'project with spaces'); await mkdir(workspace);
  const dataRoot = join(root, 'plugin data');
  const identity = { dataRoot, workspace, sessionId: 'session-one' };
  const env = { ...process.env, ZCODE_PLUGIN_DATA: dataRoot, ZCODE_PROJECT_DIR: workspace };
  const hook = (input, extraEnv = {}) => {
    const mergedEnv = { ...env, ...extraEnv };
    for (const [key, value] of Object.entries(mergedEnv)) {
      if (value === undefined) delete mergedEnv[key];
    }
    const stdout = execFileSync(process.execPath, [join(plugin, 'hooks/capture-source.mjs')],
      { env: mergedEnv, input: JSON.stringify(input), encoding: 'utf8', maxBuffer: 128 * 1024 });
    return stdout.trim() ? JSON.parse(stdout).hookSpecificOutput.additionalContext : '';
  };
  const event = (extra = {}) => ({ hook_event_name: 'PostToolUse', session_id: identity.sessionId,
    cwd: workspace, tool_name: toolName, tool_use_id: 'call-one', tool_input: { codes: '600519.SH' },
    tool_response: response, ...extra });
  return { root, identity, env, hook, event, store: await sourceStore(identity) };
}

async function mcp(t, env) {
  const client = new Client({ name: 'finance-source-test', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath,
    args: [join(plugin, 'mcp/sources.mjs')], env, stderr: 'pipe' });
  await client.connect(transport); t.after(() => client.close());
  return { client, async query(arguments_, meta = { session_id: 'session-one' }) {
    const result = await client.callTool({ name: 'financial_analysis_sources', arguments: arguments_, _meta: meta });
    return { ...JSON.parse(result.content[0].text), isError: result.isError ?? false };
  } };
}

test('real Hook process captures; standard MCP client lists and reads the same full result', async t => {
  const f = await fixture(t);
  const receipt = f.hook(f.event());
  const sourceId = receipt.match(/sourceId=(finance:[a-f0-9]{64})/)[1];
  const { client, query } = await mcp(t, f.env);
  assert.equal(client.getServerVersion().version, JSON.parse(await readFile(join(plugin, '.zcode-plugin/plugin.json'))).version);
  const tools = (await client.listTools()).tools;
  assert.deepEqual(tools.map(tool => tool.name), ['financial_analysis_sources']);
  assert.equal(tools[0].annotations.readOnlyHint, true);
  const list = await query({ action: 'list' });
  assert.equal(list.sources.length, 1); assert.equal(list.sources[0].sourceId, sourceId);
  const read = await query({ action: 'read', sourceId });
  assert.equal(read.isError, false);
  assert.deepEqual(JSON.parse(read.resultText), response);
  assert.equal(read.source.toolName, toolName);
});

test('capture is idempotent for a replay and immutable across new calls or changed responses', async t => {
  const f = await fixture(t);
  const input = { toolName, toolCallId: 'call-one', arguments: { codes: '600519.SH' }, result: response };
  const ids = await Promise.all(Array.from({ length: 6 }, () => f.store.capture(input)));
  assert.equal(new Set(ids.map(x => x.sourceId)).size, 1);
  const original = await f.store.read({ sourceId: ids[0].sourceId });
  const next = await f.store.capture({ ...input, toolCallId: 'call-two' });
  const changed = await f.store.capture({ ...input, result: { content: [{ type: 'text', text: 'new snapshot' }] } });
  assert.equal(new Set([ids[0].sourceId, next.sourceId, changed.sourceId]).size, 3);
  assert.deepEqual(await f.store.read({ sourceId: ids[0].sourceId }), original);
  assert.equal((await f.store.list()).sources.length, 3);
});

test('scope is taken from ZCode metadata; arguments cannot select another session or path', async t => {
  const f = await fixture(t); f.hook(f.event());
  const { query } = await mcp(t, f.env);
  const sourceId = (await query({ action: 'list' })).sources[0].sourceId;
  assert.equal((await query({ action: 'list' }, {})).code, 'missing_source_context');
  assert.equal((await query({ action: 'list', sessionId: 'session-one' }, { session_id: 'other' })).code, 'invalid_input');
  assert.deepEqual((await query({ action: 'list' }, { session_id: 'other' })).sources, []);
  assert.equal((await query({ action: 'read', sourceId }, { session_id: 'other' })).code, 'source_unavailable');
  const otherWorkspace = join(f.root, 'other-project'); await mkdir(otherWorkspace);
  const other = await sourceStore({ ...f.identity, workspace: otherWorkspace });
  assert.deepEqual((await other.list()).sources, []);
  await assert.rejects(other.read({ sourceId }));
});

test('Hook matcher covers exactly 15 declared servers, ignoring sources, lookalikes and failed results', async t => {
  const f = await fixture(t);
  const config = JSON.parse(await readFile(join(plugin, 'hooks/hooks.json')));
  assert.equal(config.hooks.PostToolUse[0].matcher, MATCHER);
  assert.equal(Object.values(SERVICES).flat().length, 15);
  for (const [name, servers] of Object.entries(SERVICES)) for (const server of servers) {
    assert(identifyTool(`mcp__plugin_${name}_${server}__test`));
  }
  for (const name of ['mcp__plugin_finance_sources__financial_analysis_sources', 'financial_analysis_data',
    'mcp__plugin_hexin_hexin-other__tool', 'x' + toolName, toolName + '/bad', 'Read']) {
    assert.equal(identifyTool(name), null); assert.equal(f.hook(f.event({ tool_name: name })), '');
  }
  assert.equal(f.hook(f.event({ hook_event_name: 'PostToolUseFailure' })), '');
  for (const result of [{ isError: true }, { content: [{ type: 'text', text: '{"ok":false}' }] },
    { content: [{ type: 'text', text: '{"error":"quota exceeded"}' }] }, { structuredContent: { code: 403 } }]) {
    assert.equal(f.hook(f.event({ tool_response: result })), '');
  }
  assert.deepEqual((await f.store.list()).sources, []);
});

test('ToolHub financial-search text failures are not saved despite isError false', async t => {
  const f = await fixture(t);
  const searchTool = 'mcp__plugin_finance-search_finance-search__search';
  const textResult = text => ({ isError: false, content: [{ type: 'text', text }] });
  for (const text of ['错误:date_from(2026-11-10)晚于 date_to(2026-11-01)',
    '错误:index 不存在:missing_table', '  错误：无效查询']) {
    const result = textResult(text);
    assert.equal(f.hook(f.event({ tool_name: searchTool, tool_response: result })), '');
    await assert.rejects(f.store.capture({ toolName: searchTool, toolCallId: 'failed',
      arguments: {}, result }), /source_not_saved/);
  }
  assert.deepEqual((await f.store.list()).sources, []);
  // Mentioning an error in search content is data, not the provider error envelope.
  for (const text of ['检索结果：企业公告说明错误:字段修订',
    JSON.stringify({ results: [{ title: '错误:财务数据更正公告' }] })]) {
    assert.match(f.hook(f.event({ tool_name: searchTool, tool_response: textResult(text) })), /sourceId=finance:/);
  }
  // This provider-specific convention must not suppress another provider's text.
  assert.match(f.hook(f.event({ tool_response: textResult('错误:财务数据更正公告') })), /sourceId=finance:/);
  assert.equal((await f.store.list()).sources.length, 3);
});

test('stored queries redact nested credentials and embedded MCP JSON without dropping financial fields', async t => {
  const f = await fixture(t);
  const output = { content: [{ type: 'text', text: '{"api_key":"do-not-store","close":1453}' }],
    structuredContent: { authorization: 'secret', company: 'A', capital: 200 },
    _meta: { token: 'secret-metadata' } };
  const receipt = await f.store.capture({ toolName, toolCallId: 'secrets',
    arguments: { token: 'secret-token', query: 'company A', nested: { password: 'secret-password' } }, result: output });
  const read = await f.store.read(receipt);
  assert(!JSON.stringify(read).includes('do-not-store')); assert(!JSON.stringify(read).includes('secret-'));
  assert.deepEqual(read.source.arguments, { query: 'company A', nested: {} });
  const stored = JSON.parse(read.resultText);
  assert.deepEqual(JSON.parse(stored.content[0].text), { close: 1453 });
  assert.deepEqual(stored.structuredContent, { company: 'A', capital: 200 });
});

test('large results and Unicode paginate losslessly; list cursors do not cross scopes', async t => {
  const f = await fixture(t);
  const result = { text: '😀中文'.repeat(10000) };
  const ids = [];
  for (let i = 0; i < 4; i++) ids.push(await f.store.capture({ toolName, toolCallId: `page-${i}`, arguments: { i }, result }));
  const first = await f.store.list({ limit: 2 }); const second = await f.store.list({ limit: 2, cursor: first.nextCursor });
  assert.equal(new Set([...first.sources, ...second.sources].map(x => x.sourceId)).size, 4);
  assert.equal(second.nextCursor, null);
  const other = await sourceStore({ ...f.identity, sessionId: 'other' });
  await assert.rejects(other.list({ cursor: first.nextCursor }), /invalid_source_cursor/);
  let offset = 0; let full = '';
  do {
    const page = await f.store.read({ sourceId: ids[0].sourceId, offset, limit: 511 });
    assert(!/^\p{Surrogate}|\p{Surrogate}$/u.test(page.resultText));
    full += page.resultText; offset = page.nextOffset;
  } while (offset !== null);
  assert.deepEqual(JSON.parse(full), result);
  await assert.rejects(f.store.read({ sourceId: ids[0].sourceId, offset: 999999 }), /invalid_source_offset/);
  for (const args of [{ action: 'list', limit: 51 }, { action: 'read', sourceId: '../other' },
    { action: 'list', path: '/tmp' }, { action: 'read', sourceId: ids[0].sourceId, offset: -1 }]) {
    assert.throws(() => validateQuery(args));
  }
});

test('storage failure warns without claiming saved; symlinked storage and corrupt snapshots fail closed', async t => {
  const f = await fixture(t);
  await writeFile(f.identity.dataRoot, 'not a directory');
  const warning = f.hook(f.event());
  assert.match(warning, /未能保存/); assert.doesNotMatch(warning, /sourceId=/);
  await rm(f.identity.dataRoot); const outside = join(f.root, 'outside'); await mkdir(outside);
  await symlink(outside, f.identity.dataRoot, 'dir');
  assert.match(f.hook(f.event()), /未能保存/); assert.deepEqual(await readdir(outside), []);
  await rm(f.identity.dataRoot); f.hook(f.event());
  const receipt = (await f.store.list()).sources[0];
  async function find(path) {
    for (const item of await readdir(path, { withFileTypes: true })) {
      if (item.isDirectory()) { const found = await find(join(path, item.name)); if (found) return found; }
      else if (item.name === `${receipt.sourceId.slice(8)}.json`) return join(path, item.name);
    }
  }
  const file = await find(f.identity.dataRoot); await writeFile(file, '{"schemaVersion":1}');
  await assert.rejects(f.store.read({ sourceId: receipt.sourceId }), /source_unavailable/);
});

test('camelCase Hook payloads work and oversized captures do not silently truncate', async t => {
  const f = await fixture(t);
  assert.match(f.hook({ hookEventName: 'PostToolUse', sessionId: 'session-one', cwd: f.identity.workspace,
    toolName, toolCallId: 'camel', toolInput: {}, toolResponse: response }), /sourceId=finance:/);
  const warning = f.hook(f.event({ tool_response: { text: 'x'.repeat(17 * 1024 * 1024) } }));
  assert.match(warning, /未能保存/);
  assert.equal((await f.store.list()).sources.length, 1);
});

test('global MCP server without ZCODE_PROJECT_DIR resolves workspace per call from _meta', async t => {
  const f = await fixture(t);
  const workspaceA = f.identity.workspace;
  const workspaceB = join(f.root, 'workspace-b'); await mkdir(workspaceB);
  const idA = f.hook(f.event({ tool_use_id: 'call-a', tool_input: { codes: '600519.SH' } }),
    { ZCODE_PROJECT_DIR: workspaceA }).match(/sourceId=(finance:[a-f0-9]{64})/)[1];
  const idB = f.hook(f.event({ cwd: workspaceB, tool_use_id: 'call-b', tool_input: { codes: '000001.SZ' } }),
    { ZCODE_PROJECT_DIR: workspaceB }).match(/sourceId=(finance:[a-f0-9]{64})/)[1];
  const globalEnv = { ...f.env };
  delete globalEnv.ZCODE_PROJECT_DIR;
  const { query } = await mcp(t, globalEnv);
  assert.equal((await query({ action: 'list' }, { session_id: f.identity.sessionId })).code, 'missing_source_context');
  assert.equal((await query({ action: 'list' },
    { project_dir: 'relative/path', workspace_path: workspaceA, session_id: f.identity.sessionId })).code, 'missing_source_context');
  const listA = await query({ action: 'list' }, { session_id: f.identity.sessionId, workspace_path: workspaceA });
  assert.deepEqual(listA.sources.map(item => item.sourceId), [idA]);
  const listB = await query({ action: 'list' }, {
    'com.zcode/request-context': { session_id: f.identity.sessionId, workspace_path: workspaceB },
  });
  assert.deepEqual(listB.sources.map(item => item.sourceId), [idB]);
  const listWhitespaceFallback = await query({ action: 'list' }, {
    project_dir: '   ', workspace_path: workspaceA, session_id: f.identity.sessionId,
  });
  assert.deepEqual(listWhitespaceFallback.sources.map(item => item.sourceId), [idA]);
  assert.equal((await query({ action: 'read', sourceId: idA },
    { session_id: f.identity.sessionId, workspace_path: workspaceB })).code, 'source_unavailable');
  assert.equal((await query({ action: 'read', sourceId: idB },
    { session_id: f.identity.sessionId, workspace_path: workspaceB })).isError, false);
});

test('global MCP server prefers _meta.project_dir over _meta.workspace_path and aligns with Hook ZCODE_PROJECT_DIR', async t => {
  const f = await fixture(t);
  const projectRoot = f.identity.workspace;
  const subDir = join(projectRoot, 'worktree-sub'); await mkdir(subDir);
  const sourceId = f.hook(
    f.event({ cwd: subDir, tool_use_id: 'call-worktree', tool_input: { codes: '600519.SH' } }),
    { ZCODE_PROJECT_DIR: projectRoot },
  ).match(/sourceId=(finance:[a-f0-9]{64})/)[1];
  const globalEnv = { ...f.env };
  delete globalEnv.ZCODE_PROJECT_DIR;
  const { query } = await mcp(t, globalEnv);
  for (const meta of [
    { project_dir: projectRoot, workspace_path: subDir, session_id: f.identity.sessionId },
    { 'com.zcode/request-context': { project_dir: projectRoot, workspace_path: subDir, session_id: f.identity.sessionId } },
    { workspace_path: subDir, 'com.zcode/request-context': { project_dir: projectRoot, session_id: f.identity.sessionId } },
  ]) {
    const listed = await query({ action: 'list' }, meta);
    assert.deepEqual(listed.sources.map(item => item.sourceId), [sourceId]);
    const read = await query({ action: 'read', sourceId }, meta);
    assert.equal(read.isError, false);
    assert.deepEqual(JSON.parse(read.resultText), response);
  }
  // Request _meta overrides process-level ZCODE_PROJECT_DIR when both are present.
  const otherProject = join(f.root, 'other-project'); await mkdir(otherProject);
  const otherId = f.hook(
    f.event({ cwd: otherProject, tool_use_id: 'call-other', tool_input: { codes: '000001.SZ' } }),
    { ZCODE_PROJECT_DIR: otherProject },
  ).match(/sourceId=(finance:[a-f0-9]{64})/)[1];
  const { query: queryWithEnv } = await mcp(t, { ...f.env, ZCODE_PROJECT_DIR: projectRoot });
  const overridden = await queryWithEnv({ action: 'list' }, { project_dir: otherProject, session_id: f.identity.sessionId });
  assert.deepEqual(overridden.sources.map(item => item.sourceId), [otherId]);
  // Legacy host without ZCODE_PROJECT_DIR on Hook falls back to input.cwd.
  const legacyDir = join(f.root, 'legacy-cwd'); await mkdir(legacyDir);
  const legacyId = f.hook(
    f.event({ cwd: legacyDir, tool_use_id: 'call-legacy', tool_input: { codes: '600519.SH' } }),
    { ZCODE_PROJECT_DIR: undefined },
  ).match(/sourceId=(finance:[a-f0-9]{64})/)[1];
  const legacyList = await query({ action: 'list' }, { workspace_path: legacyDir, session_id: f.identity.sessionId });
  assert.deepEqual(legacyList.sources.map(item => item.sourceId), [legacyId]);
});

test('global MCP server preserves trailing spaces in POSIX project_dir for list and read', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  const dirPlain = join(f.root, 'case');
  const dirSpace = join(f.root, 'case ');
  await mkdir(dirPlain);
  await mkdir(dirSpace);
  const responsePlain = { content: [{ type: 'text', text: JSON.stringify({ rows: [{ code: '600519.SH', close: 1453 }] }) }], isError: false };
  const responseSpace = { content: [{ type: 'text', text: JSON.stringify({ rows: [{ code: '000001.SZ', close: 11.2 }] }) }], isError: false };
  const idPlain = f.hook(
    f.event({ cwd: dirPlain, tool_use_id: 'call-plain', tool_input: { codes: '600519.SH' }, tool_response: responsePlain }),
    { ZCODE_PROJECT_DIR: dirPlain },
  ).match(/sourceId=(finance:[a-f0-9]{64})/)[1];
  const idSpace = f.hook(
    f.event({ cwd: dirSpace, tool_use_id: 'call-space', tool_input: { codes: '000001.SZ' }, tool_response: responseSpace }),
    { ZCODE_PROJECT_DIR: dirSpace },
  ).match(/sourceId=(finance:[a-f0-9]{64})/)[1];
  assert.notEqual(idPlain, idSpace);
  const globalEnv = { ...f.env };
  delete globalEnv.ZCODE_PROJECT_DIR;
  const { query } = await mcp(t, globalEnv);
  for (const [dir, ownId, otherId, expected] of [
    [dirPlain, idPlain, idSpace, responsePlain],
    [dirSpace, idSpace, idPlain, responseSpace],
  ]) {
    for (const meta of [
      { project_dir: dir, session_id: f.identity.sessionId },
      { 'com.zcode/request-context': { project_dir: dir, session_id: f.identity.sessionId } },
    ]) {
      const listed = await query({ action: 'list' }, meta);
      assert.deepEqual(listed.sources.map(item => item.sourceId), [ownId]);
      const readOwn = await query({ action: 'read', sourceId: ownId }, meta);
      assert.equal(readOwn.isError, false);
      assert.deepEqual(JSON.parse(readOwn.resultText), expected);
      const readOther = await query({ action: 'read', sourceId: otherId }, meta);
      assert.equal(readOther.code, 'source_unavailable');
    }
  }
});
