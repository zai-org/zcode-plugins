import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { App } from "@modelcontextprotocol/ext-apps";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  createMcpHandler,
  PROTOCOL_VERSION_META_KEY,
  SERVER_INFO_META_KEY,
} from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PANEL_URI, PLUGIN_VERSION, type ModelDescriptor } from "#blender/contract.ts";
import { createModelStore } from "#blender/models.ts";
import { createBlenderServerFactory } from "#blender/server.ts";
import { createViewerClient } from "#ui/src/client.ts";

const EXPORT_SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), "../blender/export_glb.py");
const dirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("stateless MCP 2.0 Blender server", () => {
  it("handles stateless per-request MCP 2.0 calls without any handshake or session id", async () => {
    const workspace = await makeTempDir("blender-mcp-ws-");
    const cacheDir = await makeTempDir("blender-mcp-cache-");
    const glbBytes = Buffer.from("glTF-demo-binary-payload");
    await writeFile(join(workspace, "demo.glb"), glbBytes);

    const store = createModelStore({
      workspaceRoot: workspace,
      cacheDir,
      exportScriptPath: EXPORT_SCRIPT,
    });
    const factory = createBlenderServerFactory({
      workspaceRoot: workspace,
      store,
      readPanelHtml: async () => "<!DOCTYPE html><html><body>viewer</body></html>",
    });

    const handler = createMcpHandler(factory, { legacy: "reject" });

    async function rpc(method: string, params: Record<string, unknown> = {}) {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": method,
      };
      if (method === "tools/call" && typeof params.name === "string") {
        headers["mcp-name"] = params.name;
      } else if (method === "resources/read" && typeof params.uri === "string") {
        headers["mcp-name"] = params.uri;
      }
      const request = new Request("http://localhost/mcp", {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: {
            ...params,
            _meta: {
              [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
              [CLIENT_INFO_META_KEY]: { name: "test", version: "1.0.0" },
              [CLIENT_CAPABILITIES_META_KEY]: {},
            },
          },
        }),
      });
      const response = await handler.fetch(request);
      const body = (await response.json()) as { result?: Record<string, unknown>; error?: unknown };
      expect(response.status, JSON.stringify(body)).toBe(200);
      expect(body.error).toBeUndefined();
      return body.result!;
    }

    const discover = await rpc("server/discover");
    expect(discover.supportedVersions).toContain("2026-07-28");
    const serverInfo = (discover._meta as Record<string, { name: string; version: string }>)[
      SERVER_INFO_META_KEY
    ];
    expect(serverInfo).toEqual({ name: "blender", version: PLUGIN_VERSION });

    const toolList = await rpc("tools/list");
    const tools = toolList.tools as Array<{ name: string; _meta?: { ui?: { visibility?: string[] } } }>;
    expect(tools.map((t) => t.name).sort()).toEqual(["list_models", "show_model"]);
    expect(tools.find((t) => t.name === "list_models")?._meta?.ui?.visibility).toEqual(["app"]);

    const shown = await rpc("tools/call", {
      name: "show_model",
      arguments: { path: "demo.glb", title: "Demo Asset" },
    });
    const model = (shown.structuredContent as { model: ModelDescriptor }).model;
    expect(model.path).toBe("demo.glb");
    expect(model.title).toBe("Demo Asset");

    const chunk = await rpc("resources/read", {
      uri: `ui://blender/model/${model.key}/0`,
    });
    const blob = (chunk.contents as Array<{ blob: string }>)[0].blob;
    expect(Buffer.from(blob, "base64").equals(glbBytes)).toBe(true);

    const panel = await rpc("resources/read", { uri: PANEL_URI });
    const html = (panel.contents as Array<{ text: string }>)[0].text;
    expect(html).toContain("<html>");

    await handler.close();
  });
});

describe("viewer MCP App client", () => {
  it("registers handlers before connect, reassembles chunks, and saves widgetState when supported", async () => {
    const onModelResult = vi.fn();
    const onToolError = vi.fn();
    const onHostChange = vi.fn();

    const fakeApp = {
      connect: vi.fn(async () => {
        fakeApp.ontoolresult?.({
          content: [],
          structuredContent: {
            model: {
              path: "chair.glb",
              name: "chair.glb",
              title: "Chair",
              sourceKind: "glb",
              format: "glb",
              key: "w_Y2hhaXIuZ2xi",
              bytes: 6,
              parts: 2,
              chunkBytes: 3,
              mtimeMs: 1,
              cached: false,
            },
          },
        });
      }),
      getHostContext: () => ({
        theme: "dark",
        locale: "zh-CN",
        "zcode/widgetState": { path: "saved.glb" },
      }),
      getHostCapabilities: () => ({ experimental: { "zcode/widgetState": {} } }),
      request: vi.fn(async () => ({})),
      callServerTool: vi.fn(async () => ({ content: [], structuredContent: {} })),
      readServerResource: vi
        .fn()
        .mockResolvedValueOnce({ contents: [{ blob: Buffer.from("abc").toString("base64") }] })
        .mockResolvedValueOnce({ contents: [{ blob: Buffer.from("def").toString("base64") }] }),
      ontoolresult: undefined as App["ontoolresult"],
      onhostcontextchanged: undefined as App["onhostcontextchanged"],
    };

    const client = createViewerClient(
      { onModelResult, onToolError, onHostChange },
      fakeApp as unknown as App,
    );

    const host = await client.connect();
    expect(host.theme).toBe("dark");
    expect(host.widgetState).toEqual({ path: "saved.glb" });
    expect(onModelResult).toHaveBeenCalledTimes(1);

    const model = onModelResult.mock.calls[0][0] as ModelDescriptor;
    const bytes = await client.fetchModelBytes(model);
    expect(Buffer.from(bytes).toString("utf8")).toBe("abcdef");

    await client.saveWidgetState({ path: "chair.glb", title: "Chair" });
    expect(fakeApp.request).toHaveBeenCalledTimes(1);
  });
});
