#!/usr/bin/env node
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { loadConfig } from "./config.mjs";
import { buildIndex, loadSkillBody } from "./indexer.mjs";
import { matchMcpHints, rankByBm25 } from "./matcher.mjs";
import { rerankCandidates } from "./reranker.mjs";
import { routeHookEvent } from "./router.mjs";
import { sanitizePromptForExternal } from "./sanitizer.mjs";
import { loadSessionState } from "./session-store.mjs";

const SERVER_INFO = { name: "skill-funnel", version: "0.2.0" };
const PROTOCOL_VERSION = "2024-11-05";

const config = loadConfig(process.env);
let cachedIndex = await buildIndex(config);
let lastIndexAt = Date.now();

async function getIndex(forceRefresh = false) {
  if (forceRefresh || Date.now() - lastIndexAt > 15000) {
    cachedIndex = await buildIndex(config);
    lastIndexAt = Date.now();
  }
  return cachedIndex;
}

function isOutside(rootDir, targetPath) {
  const rel = relative(rootDir, targetPath);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

const TOOLS = [
  {
    name: "skill_search",
    description:
      "Search lazy-loaded skills across project and user skill catalogs using local BM25 and optional Jev semantic reranking.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Task description or keywords to match against lazy skills." },
        limit: { type: "number", description: "Maximum results to return (1-15, default 5)." },
        useRerank: { type: "boolean", description: "Whether to run configured L3 semantic reranker (default true)." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "skill_load",
    description:
      "Load the full SKILL.md instructions of a lazy-loaded skill by id, or read a bundled reference file inside that skill directory.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Exact skill id from skill_search or lazy-skill-hints." },
        file: {
          type: "string",
          description: "Optional relative file inside the skill directory (e.g. references/guide.md).",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "skill_status",
    description:
      "Inspect skill-funnel catalog counts, indexed roots, reranker configuration, deferred MCP hints, and recent session routing metrics.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string", description: "Optional session id to inspect deduplication and hit stats." },
        refresh: { type: "boolean", description: "Force rescan of skill directories before reporting." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mcp_hint_search",
    description:
      "Find which deferred MCP servers match a task so you can load their schemas via LocalToolSearch on demand.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Task description or capability keywords." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
];

async function handleToolCall(name, args = {}) {
  const index = await getIndex(name === "skill_status" && args.refresh === true);

  if (name === "skill_search") {
    const query = String(args.query || "").trim();
    if (!query) return { isError: true, content: [{ type: "text", text: "query is required." }] };
    const limit = Math.min(15, Math.max(1, Number(args.limit) || 5));
    const bm25 = rankByBm25(
      query,
      index.skills,
      (skill) => `${skill.id} ${skill.name} ${skill.description} ${skill.whenToUse} ${(skill.paths || []).join(" ")}`,
      Math.max(limit, config.candidateLimit),
    );
    const candidates =
      index.skills.length <= config.candidateLimit
        ? index.skills
        : bm25.length > 0
          ? bm25.map((entry) => entry.doc)
          : index.skills.slice(0, config.candidateLimit);
    let rerankInfo = null;
    let results;

    if (args.useRerank !== false && candidates.length > 0 && config.rerankProvider !== "none") {
      const sanitized = sanitizePromptForExternal(query, 500);
      const rerank = await rerankCandidates(sanitized, candidates, config);
      rerankInfo = {
        used: rerank.used,
        provider: rerank.provider,
        existsProb: rerank.existsProb,
        latencyMs: rerank.latencyMs,
        fallbackReason: rerank.fallbackReason,
      };
      if (rerank.used) {
        results = rerank.ranked.slice(0, limit).map((entry) => ({
          id: entry.id,
          score: entry.score,
          scope: entry.skill.scope,
          mode: entry.skill.mode,
          paths: entry.skill.paths,
          description: entry.skill.searchSummary,
          references: entry.skill.references,
        }));
      }
    }

    if (!results) {
      results = bm25.slice(0, limit).map((entry) => ({
        id: entry.doc.id,
        bm25Score: Number(entry.score.toFixed(3)),
        scope: entry.doc.scope,
        mode: entry.doc.mode,
        paths: entry.doc.paths,
        description: entry.doc.searchSummary,
        references: entry.doc.references,
      }));
    }

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({ query, totalIndexed: index.skills.length, rerank: rerankInfo, results }, null, 2),
        },
      ],
    };
  }

  if (name === "skill_load") {
    const id = String(args.id || "").trim();
    const record = index.skills.find((skill) => skill.id.toLowerCase() === id.toLowerCase());
    if (!record) {
      return {
        isError: true,
        content: [{ type: "text", text: `Skill not found: ${id}. Call skill_search to list available ids.` }],
      };
    }

    if (args.file) {
      const relFile = String(args.file).trim();
      const rootReal = await realpath(record.dir);
      const candidatePath = resolve(rootReal, relFile);
      if (isOutside(rootReal, candidatePath) || !existsSync(candidatePath)) {
        return { isError: true, content: [{ type: "text", text: `Reference file not found inside skill: ${relFile}` }] };
      }
      const actualPath = await realpath(candidatePath);
      if (isOutside(rootReal, actualPath)) {
        return { isError: true, content: [{ type: "text", text: "Requested file escapes skill directory." }] };
      }
      const text = await readFile(actualPath, "utf8");
      return { content: [{ type: "text", text }] };
    }

    const body = await loadSkillBody(record);
    const meta = [
      `# Skill: ${record.id}`,
      `Base directory: ${record.dir}`,
      record.references.length > 0 ? `References: ${record.references.join(", ")}` : "",
      "",
      body,
    ]
      .filter((line, idx, arr) => !(line === "" && arr[idx - 1] === ""))
      .join("\n");
    return { content: [{ type: "text", text: meta }] };
  }

  if (name === "skill_status") {
    const sessionId = args.sessionId || process.env.ZCODE_SESSION_ID || process.env.CLAUDE_SESSION_ID || "default";
    const sessionState = await loadSessionState(config.dataDir, sessionId);
    const summary = {
      indexedSkills: index.skills.length,
      roots: index.roots,
      mcpHints: index.mcpHints.map((h) => ({ id: h.id, serverName: h.serverName, deferred: h.deferred })),
      reranker: {
        provider: config.rerankProvider,
        jevConfigured: Boolean(config.typesafeApiKey),
        localLlmConfigured: Boolean(config.localLlmBaseUrl && config.localLlmModel),
        timeoutMs: config.rerankTimeoutMs,
        autoInjectThreshold: config.autoInjectThreshold,
        hintThreshold: config.hintThreshold,
      },
      session: {
        sessionId: sessionState.sessionId,
        injectedSkills: sessionState.injectedSkills,
        hintedSkills: sessionState.hintedSkills,
        hintedMcps: sessionState.hintedMcps,
        stats: sessionState.stats,
      },
    };
    return { content: [{ type: "text", text: JSON.stringify(summary, null, 2) }] };
  }

  if (name === "mcp_hint_search") {
    const query = String(args.query || "").trim();
    const matches = query
      ? matchMcpHints(query, index.mcpHints, 5).map(({ hint, score }) => ({ ...hint, score }))
      : index.mcpHints;
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              query,
              note: "Use ZCode LocalToolSearch with the server name or capability keyword to load deferred MCP schemas on demand.",
              matches,
            },
            null,
            2,
          ),
        },
      ],
    };
  }

  return { isError: true, content: [{ type: "text", text: `Unknown tool: ${name}` }] };
}

// Start loopback micro-bridge so hook-cli.mjs can reuse the warm index and MCP-hosted secrets.
const bridgeToken = randomBytes(32).toString("hex");
const bridgeFile = join(config.dataDir, "bridge.json");

function isValidToken(authHeader) {
  if (typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) return false;
  const supplied = Buffer.from(authHeader.slice(7), "utf8");
  const expected = Buffer.from(bridgeToken, "utf8");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

const bridgeServer = createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/hook") {
    res.writeHead(404).end();
    return;
  }
  if (!isValidToken(req.headers.authorization)) {
    res.writeHead(401).end();
    return;
  }
  try {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      total += chunk.length;
      if (total > 512 * 1024) {
        res.writeHead(413).end();
        return;
      }
      chunks.push(chunk);
    }
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const runtimeProjectDir = payload.cwd || payload.projectDir || config.projectDir;
    const effectiveConfig = runtimeProjectDir && runtimeProjectDir !== config.projectDir
      ? loadConfig(process.env, runtimeProjectDir)
      : config;
    const index =
      effectiveConfig.projectDir !== cachedIndex.projectDir
        ? await buildIndex(effectiveConfig)
        : await getIndex(false);
    const result = await routeHookEvent(payload, effectiveConfig, index);
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
  } catch (error) {
    res.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "bridge_error" }));
  }
});

await new Promise((resolveListen) => bridgeServer.listen(0, "127.0.0.1", resolveListen));
const bridgePort = bridgeServer.address().port;
await mkdir(config.dataDir, { recursive: true });
await writeFile(
  bridgeFile,
  JSON.stringify({ host: "127.0.0.1", port: bridgePort, token: bridgeToken, pid: process.pid }, null, 2),
  { encoding: "utf8", mode: 0o600 },
);
try {
  await chmod(bridgeFile, 0o600);
} catch {
  // Windows ignores POSIX chmod bits; file resides in user profile.
}

async function cleanupAndExit(code = 0) {
  try {
    bridgeServer.close();
  } catch {
    // Ignore close errors.
  }
  try {
    if (existsSync(bridgeFile)) {
      const current = JSON.parse(await readFile(bridgeFile, "utf8"));
      if (current.pid === process.pid) {
        await rm(bridgeFile, { force: true });
      }
    }
  } catch {
    // Ignore cleanup errors.
  }
  process.exit(code);
}

process.once("SIGINT", () => void cleanupAndExit(0));
process.once("SIGTERM", () => void cleanupAndExit(0));

// Minimal stdio JSON-RPC 2.0 MCP server (newline-delimited JSON).
function sendMessage(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function handleJsonRpc(message) {
  if (!message || typeof message !== "object") return;
  const { id, method, params } = message;

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return;
  }

  if (method === "initialize") {
    sendMessage({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      },
    });
    return;
  }

  if (method === "ping") {
    sendMessage({ jsonrpc: "2.0", id, result: {} });
    return;
  }

  if (method === "tools/list") {
    sendMessage({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    return;
  }

  if (method === "tools/call") {
    try {
      const result = await handleToolCall(params?.name, params?.arguments || {});
      sendMessage({ jsonrpc: "2.0", id, result });
    } catch (error) {
      sendMessage({
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: `Tool execution failed: ${error?.message || "unknown error"}` }],
        },
      });
    }
    return;
  }

  if (id !== undefined) {
    sendMessage({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }
}

let stdinBuffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  stdinBuffer += chunk;
  while (true) {
    const newlineIdx = stdinBuffer.indexOf("\n");
    if (newlineIdx < 0) break;
    const line = stdinBuffer.slice(0, newlineIdx).trim();
    stdinBuffer = stdinBuffer.slice(newlineIdx + 1);
    if (!line) continue;
    try {
      const parsed = JSON.parse(line);
      void handleJsonRpc(parsed);
    } catch {
      // Ignore malformed lines.
    }
  }
});

process.stdin.on("end", () => {
  void cleanupAndExit(0);
});
