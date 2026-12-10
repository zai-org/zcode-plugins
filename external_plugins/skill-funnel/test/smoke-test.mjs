import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { sanitizePromptForExternal } = await import(pathToFileURL(join(pluginRoot, "src", "sanitizer.mjs")).href);

// 1. Prompt sanitizer test (secrets, bearer tokens, OS username paths, code fences)
const dirty =
  'Please inspect sk-1234567890abcdef123456 Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456 ADMIN_TOKEN=supersecret999 /home/alice/secret.env ```js\nconst key="leak";\n``` help me write a commit message';
const clean = sanitizePromptForExternal(dirty);
assert.ok(!clean.includes("sk-1234567890"));
assert.ok(!clean.includes("supersecret999"));
assert.ok(!clean.includes("/home/alice/"));
assert.ok(!clean.includes('const key="leak"'));
assert.ok(clean.includes("help me write a commit message"));
console.log("1. Sanitizer OK");

// Prepare isolated temp workspace and plugin data directory
const tempRoot = mkdtempSync(join(tmpdir(), "skill-funnel-test-"));
const dataDir = join(tempRoot, "data");
const projectDir = join(tempRoot, "repo");
mkdirSync(join(projectDir, ".zcode", "lazy-skills", "nginx-guard", "references", "nested"), { recursive: true });
mkdirSync(join(projectDir, ".zcode", "lazy-skills", "nginx-guard", "scripts"), { recursive: true });
mkdirSync(join(projectDir, "apps", "billing", ".zcode", "lazy-skills", "billing-rules"), { recursive: true });
mkdirSync(join(projectDir, "apps", "billing", ".zcode", "lazy-skills", "billing-large"), { recursive: true });
mkdirSync(join(projectDir, "deploy"), { recursive: true });
mkdirSync(join(projectDir, "apps", "billing"), { recursive: true });

writeFileSync(
  join(projectDir, ".zcode", "lazy-skills", "nginx-guard", "SKILL.md"),
  [
    "---",
    "name: nginx-guard",
    "description: Nginx reverse proxy configuration and reload verification guide.",
    "when_to_use: Editing nginx config files or checking proxy timeouts and upstream routing",
    "paths:",
    '  - "deploy/nginx*.conf"',
    "triggers:",
    '  - "(?i)nginx-reload-check"',
    "mode: auto",
    "priority: 10",
    "---",
    "Always run nginx -t before reloading proxy configs.",
  ].join("\n"),
  "utf8",
);
writeFileSync(
  join(projectDir, ".zcode", "lazy-skills", "nginx-guard", "references", "nested", "timeouts.md"),
  "proxy_read_timeout should be >= 60s for streaming endpoints.\n",
  "utf8",
);
writeFileSync(
  join(projectDir, ".zcode", "lazy-skills", "nginx-guard", "scripts", "check.sh"),
  "#!/usr/bin/env bash\nnginx -t\n",
  "utf8",
);

writeFileSync(
  join(projectDir, "apps", "billing", ".zcode", "lazy-skills", "billing-rules", "SKILL.md"),
  [
    "---",
    "name: billing-rules",
    "description: Billing service invariants and idempotency checks.",
    "---",
    "All billing mutations must carry an idempotency key.",
  ].join("\n"),
  "utf8",
);

// Large (>6KB) subdir skill to verify L1 downgrade to hint + dynamic skill_load resolution
writeFileSync(
  join(projectDir, "apps", "billing", ".zcode", "lazy-skills", "billing-large", "SKILL.md"),
  [
    "---",
    "name: billing-large",
    "description: Extended billing ledger reconciliation playbook.",
    "---",
    "BILLING_LARGE_HEADER",
    "x".repeat(7000),
  ].join("\n"),
  "utf8",
);

const runLiveJev = process.env.SKILL_FUNNEL_LIVE_JEV_TEST === "1" && Boolean(process.env.TYPESAFE_API_KEY);
const env = {
  ...process.env,
  ZCODE_PLUGIN_DATA: dataDir,
  ZCODE_PROJECT_DIR: projectDir,
  SKILL_FUNNEL_RERANK_PROVIDER: runLiveJev ? "jev" : "none",
  SKILL_FUNNEL_RERANK_TIMEOUT_MS: "6000",
  SKILL_FUNNEL_AUTO_INJECT_THRESHOLD: "0.75",
  SKILL_FUNNEL_HINT_THRESHOLD: "0.35",
  SKILL_FUNNEL_ENABLE_MCP_HINTS: "true",
};

const mcp = spawn(process.execPath, [join(pluginRoot, "src", "mcp-server.mjs")], {
  env,
  stdio: ["pipe", "pipe", "pipe"],
});

const pending = new Map();
let buf = "";
mcp.stdout.setEncoding("utf8");
mcp.stdout.on("data", (chunk) => {
  buf += chunk;
  while (true) {
    const idx = buf.indexOf("\n");
    if (idx < 0) break;
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});

let nextId = 1;
function rpc(method, params = {}) {
  const id = nextId++;
  return new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => reject(new Error(`RPC timeout: ${method}`)), 10000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolvePromise(msg);
    });
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
}

async function runHook(payload, extraEnv = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [join(pluginRoot, "src", "hook-cli.mjs")], {
      env: { ...env, ...extraEnv },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(`Hook exit ${code}: ${err}`));
      else resolvePromise(out.trim() ? JSON.parse(out.trim()) : null);
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

try {
  // 2. MCP handshake & loopback bridge
  const initRes = await rpc("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "test", version: "1.0" },
  });
  assert.equal(initRes.result.serverInfo.name, "skill-funnel");
  assert.equal(initRes.result.serverInfo.version, "0.2.1");
  const listRes = await rpc("tools/list");
  assert.deepEqual(
    listRes.result.tools.map((t) => t.name),
    ["skill_search", "skill_load", "skill_status", "mcp_hint_search"],
  );
  assert.ok(existsSync(join(dataDir, "bridge.json")), "bridge.json should exist");
  console.log("2. MCP handshake & loopback bridge OK");

  // 3. L1 PreToolUse path-scoped + subdir lazy discovery + dedup + compact reset + disclosure
  const sid = "test-session-1";
  const l1a = await runHook({
    hook_event_name: "PreToolUse",
    session_id: sid,
    cwd: projectDir,
    tool_name: "Read",
    tool_input: { file_path: join(projectDir, "deploy", "nginx-proxy.conf") },
  });
  const l1aCtx = l1a?.hookSpecificOutput?.additionalContext || "";
  assert.ok(l1aCtx.includes("nginx -t"), "L1 paths should inject nginx-guard");
  assert.ok(l1aCtx.includes("[skill-funnel] Active skill: nginx-guard"), "Injected block should carry disclosure line");
  assert.ok(l1aCtx.includes("references/nested/timeouts.md"), "Injected block should list nested Level 3 reference");
  assert.ok(l1aCtx.includes("scripts/check.sh"), "Injected block should list bundled script");

  const l1dup = await runHook({
    hook_event_name: "PreToolUse",
    session_id: sid,
    cwd: projectDir,
    tool_name: "Edit",
    tool_input: { file_path: join(projectDir, "deploy", "nginx-proxy.conf") },
  });
  assert.equal(l1dup, null, "L1 duplicate in same session should be skipped");

  const l1sub = await runHook({
    hook_event_name: "PreToolUse",
    session_id: sid,
    cwd: projectDir,
    tool_name: "Edit",
    tool_input: { file_path: join(projectDir, "apps", "billing", "charge.ts") },
  });
  const l1subCtx = l1sub?.hookSpecificOutput?.additionalContext || "";
  assert.ok(l1subCtx.includes("idempotency key"), "L1 subdir lazy discovery should inject billing-rules");
  assert.ok(l1subCtx.includes("billing-large"), "Large subdir skill (>6KB) should downgrade to hint");
  assert.ok(!l1subCtx.includes("BILLING_LARGE_HEADER"), "Large subdir skill body should not be inlined");

  // Dynamically discovered large subdir skill should be loadable via skill_load (no explicit sessionId needed)
  const dynLoadRes = await rpc("tools/call", { name: "skill_load", arguments: { id: "billing-large" } });
  assert.ok(!dynLoadRes.result.isError, "skill_load should resolve dynamically discovered subdir skill");
  assert.ok(dynLoadRes.result.content[0].text.includes("BILLING_LARGE_HEADER"));

  await runHook({ hook_event_name: "SessionStart", session_id: sid, source: "compact", cwd: projectDir });
  const l1afterCompact = await runHook({
    hook_event_name: "PreToolUse",
    session_id: sid,
    cwd: projectDir,
    tool_name: "Read",
    tool_input: { file_path: join(projectDir, "deploy", "nginx-proxy.conf") },
  });
  assert.ok(
    l1afterCompact?.hookSpecificOutput?.additionalContext?.includes("nginx -t"),
    "L1 should re-inject after compact reset",
  );
  console.log("3. L1 paths + subdir lazy + large subdir skill_load + dedup + compact reset OK");

  // 4. L2 explicit mention & regex trigger
  const l2a = await runHook({
    hook_event_name: "UserPromptSubmit",
    session_id: "test-session-2a",
    cwd: projectDir,
    prompt: "Please check this with #nginx-guard",
  });
  assert.ok(l2a?.hookSpecificOutput?.additionalContext?.includes("nginx -t"), "L2 explicit #nginx-guard should inject");

  const l2b = await runHook({
    hook_event_name: "UserPromptSubmit",
    session_id: "test-session-2b",
    cwd: projectDir,
    prompt: "Run nginx-reload-check before deployment",
  });
  assert.ok(l2b?.hookSpecificOutput?.additionalContext?.includes("nginx -t"), "L2 regex trigger should inject");
  console.log("4. L2 explicit & regex trigger OK");

  // 5. L3 routing (local BM25 fallback by default; live Jev when SKILL_FUNNEL_LIVE_JEV_TEST=1)
  const l3 = await runHook({
    hook_event_name: "UserPromptSubmit",
    session_id: "test-session-3",
    cwd: projectDir,
    prompt: "Check nginx reverse proxy upstream routing and reload verification",
  });
  const l3Text = l3?.hookSpecificOutput?.additionalContext || "";
  assert.ok(l3Text.includes("nginx-guard"), "L3 should surface nginx-guard");
  console.log(`5. L3 routing OK (mode=${runLiveJev ? "live-jev" : "local-bm25"})`);

  // 6. Low-signal prompt should produce zero noise
  const l3Low = await runHook({
    hook_event_name: "UserPromptSubmit",
    session_id: "test-session-4",
    cwd: projectDir,
    prompt: "ok",
  });
  assert.equal(l3Low, null, "Low-signal prompt should emit nothing");
  console.log("6. Low-signal gate OK");

  // 7. MCP skill_load (Level 2 body + Level 3 nested file) & skill_status active session tracking
  const loadRes = await rpc("tools/call", { name: "skill_load", arguments: { id: "nginx-guard" } });
  assert.ok(loadRes.result.content[0].text.includes("nginx -t"));
  assert.ok(loadRes.result.content[0].text.includes("references/nested/timeouts.md"));
  assert.ok(loadRes.result.content[0].text.includes("scripts/check.sh"));

  const nestedRefRes = await rpc("tools/call", {
    name: "skill_load",
    arguments: { id: "nginx-guard", file: "references/nested/timeouts.md" },
  });
  assert.ok(nestedRefRes.result.content[0].text.includes("proxy_read_timeout"));

  const statusRes = await rpc("tools/call", { name: "skill_status", arguments: {} });
  const statusObj = JSON.parse(statusRes.result.content[0].text);
  assert.equal(statusObj.session.sessionId, "test-session-4", "skill_status should auto-resolve latest active session");
  assert.ok(statusObj.session.loadedSkills.includes("nginx-guard"), "skill_load should record loadedSkills");
  assert.ok(
    statusObj.session.loadedFiles.includes("nginx-guard:references/nested/timeouts.md"),
    "skill_load(file) should record loadedFiles",
  );

  const searchRes = await rpc("tools/call", { name: "skill_search", arguments: { query: "nginx upstream", useRerank: false } });
  assert.ok(searchRes.result.content[0].text.includes("nginx-guard"));
  console.log("7. MCP skill_load (L2+L3), skill_status active session & skill_search OK");
} finally {
  mcp.stdin.end();
  await new Promise((r) => setTimeout(r, 150));
  mcp.kill();
  rmSync(tempRoot, { recursive: true, force: true });
}
console.log("ALL SMOKE TESTS PASSED!");
