#!/usr/bin/env node
/**
 * EditForAI stdio MCP server for ZCode.
 *
 * Dependency-free: only Node.js built-ins and the local prompt builders.
 * MCP stdio framing is one JSON-RPC message per line.
 *
 * Manual smoke test (from the plugin root):
 *   printf '%s\n' \
 *     '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"manual","version":"0"}}}' \
 *     '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
 *     '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
 *     '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"editforai_spec_to_prompt","arguments":{"path":"examples/checkout-spec.json"}}}' \
 *     | node mcp/server.mjs
 */

import { readFile, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promptFromSpec } from "../lib/spec-to-prompt.js";

const SERVER_INFO = {
  name: "editforai",
  version: "0.2.3",
};

const TOOL_NAME = "editforai_spec_to_prompt";
const MAX_SPEC_BYTES = 4 * 1024 * 1024;

const TOOLS = [
  {
    name: TOOL_NAME,
    description:
      "Convert a spec.json exported by the EditForAI (also known as SnapSpec) Chrome extension into an implementation-ready Markdown prompt. "
      + "Supports editforai/v1 single-screenshot and editforai/v2 multi-screenshot schemas. "
      + "Pass the path to the extracted spec.json after exporting an annotated screenshot as an AI bundle. "
      + "The prompt is rebuilt locally inside this ZCode plugin.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Path to the exported spec.json, absolute or relative to the ZCode project directory.",
        },
        include_element: {
          type: "boolean",
          description: "Include captured DOM element details when present. Defaults to true.",
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
];

function writeMessage(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function ok(id, result) {
  writeMessage({ jsonrpc: "2.0", id, result });
}

function fail(id, code, message) {
  writeMessage({
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message },
  });
}

function toolError(id, message) {
  ok(id, {
    content: [{ type: "text", text: `Error: ${message}` }],
    isError: true,
  });
}

async function readSpecFile(requestedPath) {
  let base = process.env.ZCODE_PROJECT_DIR || process.cwd();
  try {
    base = resolve(base);
  } catch (_) {
    base = process.cwd();
  }
  const filePath = isAbsolute(requestedPath) ? requestedPath : resolve(base, requestedPath);
  let info;
  try {
    info = await stat(filePath);
  } catch (err) {
    throw new Error(`cannot read the EditForAI spec file (${err?.code || err?.message || "not found"})`);
  }
  if (!info.isFile()) throw new Error("the EditForAI spec path must point to a regular file");
  if (info.size > MAX_SPEC_BYTES) {
    throw new Error(`the EditForAI spec is too large (${info.size} bytes; limit ${MAX_SPEC_BYTES} bytes)`);
  }
  let source;
  try {
    source = await readFile(filePath, { encoding: "utf8" });
  } catch (err) {
    throw new Error(`cannot read the EditForAI spec file (${err?.code || err?.message || "read failed"})`);
  }
  try {
    return JSON.parse(source);
  } catch (err) {
    throw new Error(`the EditForAI spec is not valid JSON: ${err.message}`);
  }
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  const { id, method, params } = msg;

  // Notifications carry no id and need no response.
  if (id === undefined || id === null) return;

  if (method === "initialize") {
    ok(id, {
      protocolVersion: params?.protocolVersion || "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
      instructions:
        "EditForAI is available. Use editforai_spec_to_prompt with a spec.json exported by the EditForAI (SnapSpec) Chrome extension to rebuild its screenshot change prompt locally.",
    });
    return;
  }
  if (method === "ping") {
    ok(id, {});
    return;
  }
  if (method === "tools/list") {
    ok(id, { tools: TOOLS });
    return;
  }
  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments && typeof params.arguments === "object" ? params.arguments : {};
    if (name !== TOOL_NAME) {
      fail(id, -32601, `Unknown tool: ${name}`);
      return;
    }
    if (typeof args.path !== "string" || !args.path.trim()) {
      toolError(id, 'The "path" argument must be a non-empty string.');
      return;
    }
    try {
      const spec = await readSpecFile(args.path.trim());
      const result = promptFromSpec(spec, { includeElement: args.include_element !== false });
      let text = result.prompt;
      if (result.warnings.length) {
        text += "\n\n---\nEditForAI spec warnings:\n" + result.warnings.map((warning) => `- ${warning}`).join("\n") + "\n";
      }
      ok(id, {
        content: [{ type: "text", text }],
        isError: false,
      });
    } catch (err) {
      toolError(id, err?.message || "Could not build a prompt from this EditForAI spec.");
    }
    return;
  }
  fail(id, -32601, `Method not found: ${method}`);
}

let queue = Promise.resolve();
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  queue = queue
    .then(async () => {
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch (err) {
        process.stderr.write(`[editforai] bad JSON: ${err.message}\n`);
        return;
      }
      if (Array.isArray(msg)) {
        for (const item of msg) await handleMessage(item);
      } else {
        await handleMessage(msg);
      }
    })
    .catch((err) => {
      process.stderr.write(`[editforai] message handling failed: ${err?.message || err}\n`);
    });
});
rl.on("close", async () => {
  await queue;
  process.exit(0);
});

process.stderr.write("[editforai] stdio MCP server ready\n");
