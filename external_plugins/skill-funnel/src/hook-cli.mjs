#!/usr/bin/env node
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig } from "./config.mjs";
import { loadOrRefreshIndex } from "./indexer.mjs";
import { routeHookEvent } from "./router.mjs";

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

async function tryLocalBridge(dataDir, payload, timeoutMs) {
  const bridgeFile = join(dataDir, "bridge.json");
  if (!existsSync(bridgeFile)) return { ok: false };
  try {
    const bridge = JSON.parse(await readFile(bridgeFile, "utf8"));
    if (!bridge || bridge.host !== "127.0.0.1" || !bridge.port || !bridge.token) {
      return { ok: false };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`http://127.0.0.1:${bridge.port}/hook`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bridge.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!response.ok) return { ok: false };
      const result = await response.json();
      return { ok: true, result };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { ok: false };
  }
}

async function main() {
  const raw = await readStdin();
  if (!raw) return;

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return;
  }

  const projectDir = payload?.cwd || process.env.ZCODE_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || "";
  const config = loadConfig(process.env, projectDir);

  // Prefer warm loopback bridge hosted by skill-funnel MCP (in-memory index + MCP-hosted secrets).
  const bridgeAttempt = await tryLocalBridge(config.dataDir, payload, Math.min(7000, config.rerankTimeoutMs + 1000));
  let result;
  if (bridgeAttempt.ok) {
    result = bridgeAttempt.result;
  } else {
    const index = await loadOrRefreshIndex(config);
    result = await routeHookEvent(payload, config, index);
  }

  if (result && typeof result === "object") {
    process.stdout.write(`${JSON.stringify(result)}\n`);
  }
}

main().catch(() => {
  // Fail open: hook errors must never block ZCode turns.
  process.exitCode = 0;
});
