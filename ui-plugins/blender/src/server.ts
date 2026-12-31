import { basename } from "node:path";
import { McpServer, ResourceTemplate, type McpServerFactory } from "@modelcontextprotocol/server";
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import {
  MODEL_URI_TEMPLATE,
  PANEL_URI,
  PLUGIN_NAME,
  PLUGIN_VERSION,
  SURFACE_ID,
  type ListModelsPayload,
  type ModelDescriptor,
  type ShowModelPayload,
} from "#blender/contract.ts";
import type { ModelStore } from "#blender/models.ts";

export interface BlenderServerDeps {
  workspaceRoot: string;
  store: ModelStore;
  readPanelHtml: () => Promise<string>;
}

const PANEL_META = {
  ui: {
    prefersBorder: false,
  },
};

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

function describeModel(model: ModelDescriptor): string {
  const parts = [
    `Opened ${model.path} in the Blender 3D viewer (${model.sourceKind.toUpperCase()}, ${formatBytes(model.bytes)}).`,
  ];
  if (model.sourceKind === "blend") {
    parts.push(
      model.cached
        ? "Reused cached GLB preview for this .blend revision."
        : `Converted .blend to GLB preview${model.convertedMs !== undefined ? ` in ${(model.convertedMs / 1000).toFixed(2)}s` : ""}.`,
    );
  }
  return parts.join(" ");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Stateless MCP 2.0 server factory: every constructed McpServer holds zero session
 * state and serves both 2026-07-28 modern requests (createMcpHandler / serveStdio)
 * and 2025-era legacy clients identically.
 */
export function createBlenderServerFactory(deps: BlenderServerDeps): McpServerFactory {
  return () => {
    const server = new McpServer(
      { name: PLUGIN_NAME, version: PLUGIN_VERSION },
      { capabilities: { resources: {}, tools: {} } },
    );

    registerAppResource(
      server,
      "Blender 3D Viewer",
      PANEL_URI,
      {
        description: "Lightweight Three.js finished-model showcase panel for Blender (.glb, .gltf, .blend).",
        mimeType: RESOURCE_MIME_TYPE,
        _meta: PANEL_META,
      },
      async () => ({
        contents: [
          {
            uri: PANEL_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: await deps.readPanelHtml(),
            _meta: PANEL_META,
          },
        ],
      }),
    );

    server.registerResource(
      "model-chunk",
      new ResourceTemplate(MODEL_URI_TEMPLATE, { list: undefined }),
      {
        description: "Stateless 4 MiB disk chunk of a workspace GLB/glTF model or cached .blend export.",
        mimeType: "application/octet-stream",
      },
      async (uri, variables) => {
        const key = Array.isArray(variables.key) ? variables.key[0] : String(variables.key ?? "");
        const part = Array.isArray(variables.part) ? variables.part[0] : String(variables.part ?? "");
        const bytes = await deps.store.readChunk(key, part);
        return {
          contents: [
            {
              uri: uri.href,
              mimeType: "application/octet-stream",
              blob: bytes.toString("base64"),
            },
          ],
        };
      },
    );

    registerAppTool(
      server,
      "show_model",
      {
        title: "Show 3D Model",
        description:
          "Display a finished 3D model (.glb, .gltf, or .blend) inside ZCode's interactive Blender viewer panel. Prefer passing an exported .glb file when available for instant zero-Blender loading; .blend files are exported to GLB on demand via a short-lived background Blender process.",
        inputSchema: z.object({
          path: z
            .string()
            .min(1)
            .max(4096)
            .describe("Workspace-relative path to a .glb, .gltf, or .blend model file."),
          title: z
            .string()
            .max(200)
            .optional()
            .describe("Optional display title shown in the viewer header."),
        }),
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        _meta: {
          ui: {
            resourceUri: PANEL_URI,
            surface: SURFACE_ID,
            visibility: ["model", "app"],
          },
        },
      },
      async ({ path, title }) => {
        try {
          const model = await deps.store.prepareModel(path, title);
          const payload: ShowModelPayload = { model };
          return {
            content: [{ type: "text", text: describeModel(model) }],
            structuredContent: payload as unknown as Record<string, unknown>,
          };
        } catch (error) {
          return {
            isError: true,
            content: [{ type: "text", text: errorMessage(error) }],
          };
        }
      },
    );

    registerAppTool(
      server,
      "list_models",
      {
        title: "List Workspace 3D Models",
        description: "List displayable .glb, .gltf, and .blend files in the current workspace for the viewer panel.",
        inputSchema: z.object({}),
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: false,
        },
        _meta: {
          ui: {
            resourceUri: PANEL_URI,
            visibility: ["app"],
          },
        },
      },
      async () => {
        try {
          const [models, blenderAvailable] = await Promise.all([
            deps.store.listModels(),
            deps.store.isBlenderAvailable(),
          ]);
          const payload: ListModelsPayload = {
            workspaceName: basename(deps.workspaceRoot) || deps.workspaceRoot,
            blenderAvailable,
            models,
          };
          return {
            content: [{ type: "text", text: `Found ${models.length} 3D model file(s).` }],
            structuredContent: payload as unknown as Record<string, unknown>,
          };
        } catch (error) {
          return {
            isError: true,
            content: [{ type: "text", text: errorMessage(error) }],
          };
        }
      },
    );

    return server;
  };
}
