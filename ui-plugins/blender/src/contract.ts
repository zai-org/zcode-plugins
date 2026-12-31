export const PLUGIN_NAME = "blender";
export const PLUGIN_VERSION = "0.5.2";
export const SURFACE_ID = "blender";
export const PANEL_URI = `ui://${PLUGIN_NAME}/panel.html`;
export const MODEL_URI_TEMPLATE = `ui://${PLUGIN_NAME}/model/{key}/{part}`;

/** 4 MiB raw slice -> ~5.33 MiB base64, comfortably below ZCode's 8 MiB decoded read limit. */
export const MODEL_CHUNK_BYTES = 4 * 1024 * 1024;
export const MAX_MODEL_BYTES = 128 * 1024 * 1024;
export const MAX_CACHE_FILES = 6;
export const MAX_CACHE_TOTAL_BYTES = 100 * 1024 * 1024;
export const DEFAULT_EXPORT_TIMEOUT_MS = 120_000;

export const SUPPORTED_EXTENSIONS = [".glb", ".gltf", ".blend"] as const;
export type SourceKind = "glb" | "gltf" | "blend";
export type PayloadFormat = "glb" | "gltf";

export interface ModelDescriptor {
  path: string;
  name: string;
  title: string;
  sourceKind: SourceKind;
  format: PayloadFormat;
  key: string;
  bytes: number;
  parts: number;
  chunkBytes: number;
  mtimeMs: number;
  cached: boolean;
  convertedMs?: number;
}

export interface ModelListEntry {
  path: string;
  name: string;
  sourceKind: SourceKind;
  bytes: number;
  mtimeMs: number;
}

export interface ShowModelPayload {
  model: ModelDescriptor;
}

export interface ListModelsPayload {
  workspaceName: string;
  blenderAvailable: boolean;
  models: ModelListEntry[];
}

export interface ViewerWidgetState {
  path?: string;
  title?: string;
}

export function modelChunkUri(key: string, part: number): string {
  return `ui://${PLUGIN_NAME}/model/${key}/${part}`;
}

export class BlenderViewerError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "BlenderViewerError";
    this.code = code;
  }
}
