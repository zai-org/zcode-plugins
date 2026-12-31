import { App } from "@modelcontextprotocol/ext-apps";
import { EmptyResultSchema } from "@modelcontextprotocol/core";
import {
  modelChunkUri,
  PLUGIN_NAME,
  PLUGIN_VERSION,
  type ListModelsPayload,
  type ModelDescriptor,
  type ShowModelPayload,
  type ViewerWidgetState,
} from "#blender/contract.ts";

export interface HostStateSnapshot {
  theme: "dark" | "light";
  locale: string | undefined;
  widgetState: ViewerWidgetState | null;
}

export interface ViewerClientCallbacks {
  onModelResult: (model: ModelDescriptor) => void;
  onToolError: (message: string) => void;
  onHostChange: (host: HostStateSnapshot) => void;
}

export interface ViewerClient {
  connect(): Promise<HostStateSnapshot>;
  getHost(): HostStateSnapshot;
  showModel(path: string, title?: string): Promise<ModelDescriptor>;
  listModels(): Promise<ListModelsPayload>;
  fetchModelBytes(model: ModelDescriptor, onProgress?: (done: number, total: number) => void): Promise<Uint8Array>;
  saveWidgetState(state: ViewerWidgetState): Promise<void>;
}

function parseWidgetState(raw: unknown): ViewerWidgetState | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const path = typeof record.path === "string" && record.path.trim() ? record.path : undefined;
  const title = typeof record.title === "string" && record.title.trim() ? record.title : undefined;
  return path ? { path, title } : null;
}

function parseModelPayload(structured: unknown): ModelDescriptor | null {
  if (!structured || typeof structured !== "object") return null;
  const payload = structured as Partial<ShowModelPayload>;
  if (!payload.model || typeof payload.model !== "object") return null;
  if (typeof payload.model.key !== "string" || typeof payload.model.path !== "string") return null;
  return payload.model;
}

function extractText(result: { content?: Array<{ type: string; text?: string }> }): string {
  const texts = (result.content ?? [])
    .filter((item) => item.type === "text" && typeof item.text === "string")
    .map((item) => item.text!);
  return texts.join("\n").trim() || "Unknown tool error";
}

function decodeBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function createViewerClient(
  callbacks: ViewerClientCallbacks,
  injectedApp?: App,
): ViewerClient {
  const app = injectedApp ?? new App({ name: `${PLUGIN_NAME}-viewer`, version: PLUGIN_VERSION }, {});
  let connected: Promise<HostStateSnapshot> | null = null;
  let lastWidgetState: ViewerWidgetState | null = null;

  function readHostSnapshot(): HostStateSnapshot {
    const ctx = app.getHostContext() as Record<string, unknown> | undefined;
    const rawTheme = ctx?.theme;
    const theme: "dark" | "light" = rawTheme === "dark" ? "dark" : "light";
    const locale = typeof ctx?.locale === "string" ? ctx.locale : undefined;
    const restored = parseWidgetState(ctx?.["zcode/widgetState"]);
    if (restored && !lastWidgetState) lastWidgetState = restored;
    return { theme, locale, widgetState: lastWidgetState ?? restored };
  }

  // Register all MCP Apps handlers before connect() so initial tool results are never dropped.
  app.ontoolresult = (result) => {
    if (result.isError) {
      callbacks.onToolError(extractText(result as { content?: Array<{ type: string; text?: string }> }));
      return;
    }
    const model = parseModelPayload(result.structuredContent);
    if (model) callbacks.onModelResult(model);
  };

  app.onhostcontextchanged = () => {
    callbacks.onHostChange(readHostSnapshot());
  };

  return {
    connect(): Promise<HostStateSnapshot> {
      if (!connected) {
        connected = (async () => {
          await app.connect();
          const snapshot = readHostSnapshot();
          callbacks.onHostChange(snapshot);
          return snapshot;
        })();
      }
      return connected;
    },

    getHost(): HostStateSnapshot {
      return readHostSnapshot();
    },

    async showModel(path: string, title?: string): Promise<ModelDescriptor> {
      await this.connect();
      const result = await app.callServerTool({
        name: "show_model",
        arguments: title ? { path, title } : { path },
      });
      if (result.isError) {
        throw new Error(extractText(result as { content?: Array<{ type: string; text?: string }> }));
      }
      const model = parseModelPayload(result.structuredContent);
      if (!model) throw new Error("Server returned an unexpected show_model payload.");
      return model;
    },

    async listModels(): Promise<ListModelsPayload> {
      await this.connect();
      const result = await app.callServerTool({ name: "list_models", arguments: {} });
      if (result.isError) {
        throw new Error(extractText(result as { content?: Array<{ type: string; text?: string }> }));
      }
      const payload = result.structuredContent as Partial<ListModelsPayload> | undefined;
      return {
        workspaceName: typeof payload?.workspaceName === "string" ? payload.workspaceName : "",
        blenderAvailable: Boolean(payload?.blenderAvailable),
        models: Array.isArray(payload?.models) ? payload.models : [],
      };
    },

    async fetchModelBytes(
      model: ModelDescriptor,
      onProgress?: (done: number, total: number) => void,
    ): Promise<Uint8Array> {
      await this.connect();
      const parts = Math.max(1, model.parts);
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;

      for (let part = 0; part < parts; part += 1) {
        const res = await app.readServerResource({ uri: modelChunkUri(model.key, part) });
        const item = res.contents?.[0];
        if (!item || !("blob" in item) || typeof item.blob !== "string") {
          throw new Error(`Missing binary chunk ${part + 1}/${parts} for ${model.name}`);
        }
        const chunk = decodeBase64(item.blob);
        chunks.push(chunk);
        totalBytes += chunk.byteLength;
        onProgress?.(part + 1, parts);
      }

      if (chunks.length === 1) return chunks[0];
      const merged = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return merged;
    },

    async saveWidgetState(state: ViewerWidgetState): Promise<void> {
      lastWidgetState = state;
      const caps = app.getHostCapabilities() as { experimental?: Record<string, unknown> } | undefined;
      if (!caps?.experimental?.["zcode/widgetState"]) return;
      await app.request(
        { method: "ui/set-widget-state", params: { widgetState: state } },
        EmptyResultSchema,
      );
    },
  };
}
