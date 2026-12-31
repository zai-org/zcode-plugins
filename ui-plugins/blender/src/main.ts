import { mkdtempSync, realpathSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createMcpHandler, type McpHttpHandler } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createModelStore } from "#blender/models.ts";
import { createBlenderServerFactory } from "#blender/server.ts";

function defaultDeps() {
  const distDir = dirname(fileURLToPath(import.meta.url));
  const workspaceRoot = process.env.ZCODE_WORKSPACE_ROOT || process.cwd();
  const envPluginData = process.env.ZCODE_PLUGIN_DATA?.trim();
  const ephemeralDataDir = envPluginData
    ? null
    : mkdtempSync(join(tmpdir(), "zcode-blender-viewer-"));
  const pluginData = envPluginData || ephemeralDataDir!;
  const cacheDir = join(pluginData, "glb-cache");
  const exportScriptPath = join(distDir, "blender/export_glb.py");
  const panelPath = join(distDir, "ui/panel.html");

  const store = createModelStore({
    workspaceRoot,
    cacheDir,
    exportScriptPath,
    configuredBlenderPath: process.env.ZCODE_BLENDER_PATH || undefined,
  });

  return {
    workspaceRoot,
    store,
    readPanelHtml: () => readFile(panelPath, "utf8"),
    cleanup: async () => {
      if (ephemeralDataDir) {
        await rm(ephemeralDataDir, { recursive: true, force: true }).catch(() => {});
      }
    },
  };
}

/**
 * Stateless MCP 2.0 HTTP handler (`createMcpHandler`) backed by the exact same
 * factory as `main()`, ready for serverless / per-request HTTP hosts.
 */
export function createBlenderHttpHandler(): McpHttpHandler {
  const deps = defaultDeps();
  const factory = createBlenderServerFactory(deps);
  const handler = createMcpHandler(factory);
  return {
    ...handler,
    async close() {
      try {
        await handler.close();
      } finally {
        await deps.cleanup();
      }
    },
  };
}

/** Official ZCode plugin host entry point (MCP 2.0 serveStdio with 2025 fallback). */
export async function main(): Promise<void> {
  const deps = defaultDeps();
  const factory = createBlenderServerFactory(deps);
  const handle = serveStdio(factory, {
    onerror(error) {
      process.stderr.write(`blender viewer mcp error: ${error.message}\n`);
    },
  });

  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    void handle
      .close()
      .catch((error: unknown) => {
        process.stderr.write(`blender viewer shutdown: ${String(error)}\n`);
      })
      .finally(() => deps.cleanup());
  };

  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  process.stdin.once("end", shutdown);
}

function startedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  if (import.meta.url === pathToFileURL(resolve(entry)).href) return true;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (startedDirectly()) {
  await main();
}
