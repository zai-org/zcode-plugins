import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import {
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  BlenderViewerError,
  DEFAULT_EXPORT_TIMEOUT_MS,
  MAX_CACHE_FILES,
  MAX_CACHE_TOTAL_BYTES,
  MAX_MODEL_BYTES,
  MODEL_CHUNK_BYTES,
  type ModelDescriptor,
  type ModelListEntry,
  type PayloadFormat,
  type SourceKind,
} from "#blender/contract.ts";
import { findBlenderBinary } from "#blender/blender-bin.ts";

const SKIP_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".venv",
  "venv",
  "__pycache__",
  "target",
  ".cache",
]);

const MAX_SCAN_DEPTH = 5;
const MAX_SCAN_DIRS = 400;
const MAX_SCAN_RESULTS = 60;

const CACHE_KEY_RE = /^(c|g)_([0-9a-f]{16})$/;
const WORKSPACE_KEY_RE = /^w_([A-Za-z0-9_-]+)$/;
const PART_RE = /^\d+$/;

const MIME_BY_EXT: Record<string, string> = {
  ".bin": "application/octet-stream",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ktx2": "image/ktx2",
};

export interface ModelStoreOptions {
  workspaceRoot: string;
  cacheDir: string;
  exportScriptPath: string;
  configuredBlenderPath?: string;
  exportTimeoutMs?: number;
  maxCacheFiles?: number;
  maxCacheTotalBytes?: number;
  findBlender?: () => Promise<string | null>;
  exportBlendToGlb?: (inputBlend: string, outputGlb: string) => Promise<void>;
}

export interface ResolvedWorkspaceFile {
  absPath: string;
  relPath: string;
  name: string;
  sourceKind: SourceKind;
  bytes: number;
  mtimeMs: number;
}

export interface ModelStore {
  prepareModel(rawPath: string, title?: string): Promise<ModelDescriptor>;
  readChunk(key: string, partText: string): Promise<Buffer>;
  listModels(): Promise<ModelListEntry[]>;
  isBlenderAvailable(): Promise<boolean>;
}

function toPosix(relPath: string): string {
  return sep === "/" ? relPath : relPath.split(sep).join("/");
}

function parseSourceKind(filePath: string): SourceKind | null {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".glb") return "glb";
  if (ext === ".gltf") return "gltf";
  if (ext === ".blend") return "blend";
  return null;
}

function isInsideRoot(realRoot: string, realTarget: string): string | null {
  const rel = relative(realRoot, realTarget);
  if (!rel || rel === "." || rel.startsWith("..") || isAbsolute(rel)) return null;
  return toPosix(rel);
}

async function realpathOrResolve(target: string): Promise<string> {
  try {
    return await realpath(target);
  } catch {
    return resolve(target);
  }
}

export async function resolveWorkspaceModel(
  workspaceRoot: string,
  rawPath: string,
): Promise<ResolvedWorkspaceFile> {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes("\0")) {
    throw new BlenderViewerError("invalid_path", "Model path must be a non-empty workspace path.");
  }

  const realRoot = await realpathOrResolve(workspaceRoot);
  const candidate = isAbsolute(trimmed) ? resolve(trimmed) : resolve(realRoot, trimmed);
  let realTarget: string;
  try {
    realTarget = await realpath(candidate);
  } catch {
    throw new BlenderViewerError("not_found", `Model file not found: ${trimmed}`);
  }

  const relPath = isInsideRoot(realRoot, realTarget);
  if (!relPath) {
    throw new BlenderViewerError(
      "outside_workspace",
      `Refused to access file outside workspace: ${trimmed}`,
    );
  }

  const sourceKind = parseSourceKind(realTarget);
  if (!sourceKind) {
    throw new BlenderViewerError(
      "unsupported_format",
      `Unsupported model format (${extname(realTarget) || "none"}). Supported formats: .glb, .gltf, .blend.`,
    );
  }

  const info = await stat(realTarget);
  if (!info.isFile()) {
    throw new BlenderViewerError("not_a_file", `Path is not a file: ${relPath}`);
  }
  if (info.size <= 0) {
    throw new BlenderViewerError("empty_file", `Model file is empty: ${relPath}`);
  }
  if (info.size > MAX_MODEL_BYTES) {
    throw new BlenderViewerError(
      "file_too_large",
      `Model file exceeds the ${Math.round(MAX_MODEL_BYTES / (1024 * 1024))} MiB viewer limit: ${relPath}`,
    );
  }

  return {
    absPath: realTarget,
    relPath,
    name: basename(realTarget),
    sourceKind,
    bytes: info.size,
    mtimeMs: Math.trunc(info.mtimeMs),
  };
}

function hashKey(relPath: string, mtimeMs: number, size: number): string {
  return createHash("sha256")
    .update(`${relPath}\0${mtimeMs}\0${size}`)
    .digest("hex")
    .slice(0, 16);
}

function encodeWorkspaceKey(relPath: string): string {
  return `w_${Buffer.from(relPath, "utf8").toString("base64url")}`;
}

async function readDiskSlice(filePath: string, partIndex: number): Promise<Buffer> {
  const info = await stat(filePath).catch(() => null);
  if (!info?.isFile() || info.size <= 0) {
    throw new BlenderViewerError("chunk_missing", "Model payload is no longer available; reopen the model.");
  }
  const offset = partIndex * MODEL_CHUNK_BYTES;
  if (offset >= info.size) {
    throw new BlenderViewerError("chunk_out_of_range", `Chunk ${partIndex} is out of range.`);
  }
  const length = Math.min(MODEL_CHUNK_BYTES, info.size - offset);
  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(length);
    let filled = 0;
    while (filled < length) {
      const { bytesRead } = await handle.read(buffer, filled, length - filled, offset + filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return filled === length ? buffer : buffer.subarray(0, filled);
  } finally {
    await handle.close();
  }
}

async function touchCacheEntry(filePath: string, currentMtimeMs: number): Promise<void> {
  const nextMs = Math.max(Date.now(), Math.trunc(currentMtimeMs) + 1);
  const ts = new Date(nextMs);
  await utimes(filePath, ts, ts).catch(() => {});
}

const STALE_TMP_AGE_MS = 5 * 60 * 1000;

async function pruneCache(
  cacheDir: string,
  maxFiles: number,
  maxTotalBytes: number,
  keepName?: string,
): Promise<void> {
  let names: string[];
  try {
    names = await readdir(cacheDir);
  } catch {
    return;
  }

  const now = Date.now();
  const entries: { name: string; fullPath: string; size: number; mtimeMs: number }[] = [];
  for (const name of names) {
    const fullPath = join(cacheDir, name);
    // Clean orphaned temp files left behind by interrupted exports or bundles.
    if (/^\.(export|gltf)-/.test(name)) {
      try {
        const info = await stat(fullPath);
        if (info.isFile() && now - info.mtimeMs > STALE_TMP_AGE_MS) {
          await rm(fullPath, { force: true }).catch(() => {});
        }
      } catch {
        // Ignore concurrent removals.
      }
      continue;
    }
    if (!/\.(glb|gltf)$/i.test(name)) continue;
    try {
      const info = await stat(fullPath);
      if (info.isFile()) {
        entries.push({ name, fullPath, size: info.size, mtimeMs: info.mtimeMs });
      }
    } catch {
      // Ignore concurrent removals.
    }
  }

  // Always evaluate keepName first so LRU retention never exceeds maxFiles even when mtimes tie.
  entries.sort((a, b) => {
    if (a.name === keepName && b.name !== keepName) return -1;
    if (b.name === keepName && a.name !== keepName) return 1;
    return b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name);
  });

  let totalBytes = 0;
  let kept = 0;
  for (const entry of entries) {
    const mustKeep = entry.name === keepName;
    const withinLimits = kept < maxFiles && totalBytes + entry.size <= maxTotalBytes;
    if (mustKeep || withinLimits) {
      kept += 1;
      totalBytes += entry.size;
    } else {
      await rm(entry.fullPath, { force: true }).catch(() => {});
    }
  }
}

async function runBlenderExport(
  blenderBin: string,
  exportScriptPath: string,
  inputBlend: string,
  outputGlb: string,
  timeoutMs: number,
): Promise<void> {
  await mkdir(dirname(outputGlb), { recursive: true });
  await new Promise<void>((accept, reject) => {
    const child = spawn(
      blenderBin,
      [
        "--background",
        "--factory-startup",
        "--python-exit-code",
        "1",
        inputBlend,
        "--python",
        exportScriptPath,
        "--",
        outputGlb,
      ],
      {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );

    let stderr = "";
    let stdout = "";
    const append = (current: string, chunk: Buffer) => {
      const next = current + chunk.toString("utf8");
      return next.length > 8192 ? next.slice(-8192) : next;
    };
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = append(stderr, chunk);
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = append(stdout, chunk);
    });

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    timer.unref();

    child.on("error", (error) => {
      clearTimeout(timer);
      reject(
        new BlenderViewerError(
          "blender_spawn_failed",
          `Failed to start Blender (${blenderBin}): ${error.message}`,
        ),
      );
    });

    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(
          new BlenderViewerError(
            "export_timeout",
            `Blender GLB export timed out after ${Math.round(timeoutMs / 1000)}s.`,
          ),
        );
        return;
      }
      if (code === 0) {
        accept();
        return;
      }
      const tail = (stderr.trim() || stdout.trim()).split(/\r?\n/).slice(-6).join("\n");
      reject(
        new BlenderViewerError(
          "export_failed",
          `Blender failed to export GLB (exit ${code ?? signal ?? "unknown"})${tail ? `:\n${tail}` : "."}`,
        ),
      );
    });
  });
}

async function bundleExternalGltfIfNeeded(
  workspaceRoot: string,
  file: ResolvedWorkspaceFile,
  cacheDir: string,
  maxCacheFiles: number,
  maxCacheTotalBytes: number,
): Promise<{ key: string; bytes: number; cached: boolean }> {
  const raw = await readFile(file.absPath, "utf8");
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new BlenderViewerError("invalid_gltf", `File is not valid glTF JSON: ${file.relPath}`);
  }

  const buffers = Array.isArray(doc.buffers) ? (doc.buffers as Record<string, unknown>[]) : [];
  const images = Array.isArray(doc.images) ? (doc.images as Record<string, unknown>[]) : [];

  interface ExternalAssetRef {
    item: Record<string, unknown>;
    fallbackMime: string;
    assetPath: string;
    assetRelPath: string;
    size: number;
    mtimeMs: number;
  }

  const candidates: Array<{ item: Record<string, unknown>; fallbackMime: string }> = [
    ...buffers.map((item) => ({ item, fallbackMime: "application/octet-stream" })),
    ...images.map((item) => ({ item, fallbackMime: "image/png" })),
  ].filter(({ item }) => typeof item?.uri === "string" && !item.uri.startsWith("data:"));

  if (candidates.length === 0) {
    return { key: encodeWorkspaceKey(file.relPath), bytes: file.bytes, cached: false };
  }

  // Validate paths, stat sizes upfront (prevent OOM on huge assets), and fold every referenced
  // asset's revision into the cache key so external .bin/texture edits invalidate the cache.
  const realRoot = await realpathOrResolve(workspaceRoot);
  const gltfDir = dirname(file.absPath);
  const resolvedRefs: ExternalAssetRef[] = [];
  let estimatedBytes = file.bytes;
  const compositeHasher = createHash("sha256").update(
    `${file.relPath}\0${file.mtimeMs}\0${file.bytes}`,
  );

  for (const { item, fallbackMime } of candidates) {
    const uri = item.uri as string;
    if (/^[a-z][a-z0-9+.-]*:/i.test(uri)) {
      throw new BlenderViewerError(
        "remote_gltf_uri",
        `External remote URI is not allowed in glTF preview: ${uri}`,
      );
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(uri);
    } catch {
      throw new BlenderViewerError("missing_gltf_asset", `Invalid glTF asset URI encoding: ${uri}`);
    }
    const assetPath = await realpath(resolve(gltfDir, decoded)).catch(() => null);
    const assetRelPath = assetPath ? isInsideRoot(realRoot, assetPath) : null;
    if (!assetPath || !assetRelPath) {
      throw new BlenderViewerError(
        "missing_gltf_asset",
        `Referenced glTF asset is missing or outside workspace: ${uri}`,
      );
    }
    const assetInfo = await stat(assetPath).catch(() => null);
    if (!assetInfo?.isFile()) {
      throw new BlenderViewerError(
        "missing_gltf_asset",
        `Referenced glTF asset is not a readable file: ${uri}`,
      );
    }
    const base64Overhead = Math.ceil(assetInfo.size / 3) * 4 + 64;
    estimatedBytes += base64Overhead;
    if (estimatedBytes > MAX_MODEL_BYTES) {
      throw new BlenderViewerError(
        "file_too_large",
        `Bundled glTF assets exceed the ${Math.round(MAX_MODEL_BYTES / (1024 * 1024))} MiB viewer limit.`,
      );
    }
    const assetMtimeMs = Math.trunc(assetInfo.mtimeMs);
    compositeHasher.update(`\0${assetRelPath}\0${assetMtimeMs}\0${assetInfo.size}`);
    resolvedRefs.push({
      item,
      fallbackMime,
      assetPath,
      assetRelPath,
      size: assetInfo.size,
      mtimeMs: assetMtimeMs,
    });
  }

  const hash = compositeHasher.digest("hex").slice(0, 16);
  const cacheName = `${hash}.gltf`;
  const cachePath = join(cacheDir, cacheName);
  const existing = await stat(cachePath).catch(() => null);
  if (existing?.isFile() && existing.size > 0) {
    await touchCacheEntry(cachePath, existing.mtimeMs);
    return { key: `g_${hash}`, bytes: existing.size, cached: true };
  }

  for (const ref of resolvedRefs) {
    const assetBytes = await readFile(ref.assetPath);
    const mime =
      (typeof ref.item.mimeType === "string" && ref.item.mimeType) ||
      MIME_BY_EXT[extname(ref.assetPath).toLowerCase()] ||
      ref.fallbackMime;
    ref.item.uri = `data:${mime};base64,${assetBytes.toString("base64")}`;
  }

  const bundled = Buffer.from(JSON.stringify(doc), "utf8");
  if (bundled.length > MAX_MODEL_BYTES) {
    throw new BlenderViewerError(
      "file_too_large",
      `Bundled glTF exceeds the ${Math.round(MAX_MODEL_BYTES / (1024 * 1024))} MiB viewer limit.`,
    );
  }

  await mkdir(cacheDir, { recursive: true });
  const tmpPath = join(cacheDir, `.gltf-${hash}-${randomBytes(4).toString("hex")}.tmp`);
  try {
    await writeFile(tmpPath, bundled);
    await rename(tmpPath, cachePath);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw error;
  }

  await pruneCache(cacheDir, maxCacheFiles, maxCacheTotalBytes, cacheName);
  return { key: `g_${hash}`, bytes: bundled.length, cached: false };
}

export function createModelStore(options: ModelStoreOptions): ModelStore {
  const maxCacheFiles = options.maxCacheFiles ?? MAX_CACHE_FILES;
  const maxCacheTotalBytes = options.maxCacheTotalBytes ?? MAX_CACHE_TOTAL_BYTES;
  const exportTimeoutMs = options.exportTimeoutMs ?? DEFAULT_EXPORT_TIMEOUT_MS;
  const resolveBlender =
    options.findBlender ?? (() => findBlenderBinary({ configuredPath: options.configuredBlenderPath }));

  // Deduplicates concurrent exports of the exact same .blend revision; cleared immediately in finally.
  const inFlightExports = new Map<string, Promise<void>>();

  async function convertBlend(file: ResolvedWorkspaceFile): Promise<{
    key: string;
    bytes: number;
    cached: boolean;
    convertedMs?: number;
  }> {
    const hash = hashKey(file.relPath, file.mtimeMs, file.bytes);
    const cacheName = `${hash}.glb`;
    const cachePath = join(options.cacheDir, cacheName);

    const existing = await stat(cachePath).catch(() => null);
    if (existing?.isFile() && existing.size > 0) {
      await touchCacheEntry(cachePath, existing.mtimeMs);
      return { key: `c_${hash}`, bytes: existing.size, cached: true };
    }

    const started = Date.now();
    let task = inFlightExports.get(hash);
    if (!task) {
      task = (async () => {
        if (options.exportBlendToGlb) {
          await mkdir(options.cacheDir, { recursive: true });
          await options.exportBlendToGlb(file.absPath, cachePath);
          return;
        }
        const blenderBin = await resolveBlender();
        if (!blenderBin) {
          throw new BlenderViewerError(
            "blender_not_found",
            "Blender executable not found. Install Blender (or configure blenderPath in plugin settings), or export a .glb file to preview directly without Blender.",
          );
        }
        await runBlenderExport(
          blenderBin,
          options.exportScriptPath,
          file.absPath,
          cachePath,
          exportTimeoutMs,
        );
      })().finally(() => {
        inFlightExports.delete(hash);
      });
      inFlightExports.set(hash, task);
    }

    await task;

    const exported = await stat(cachePath).catch(() => null);
    if (!exported?.isFile() || exported.size <= 0) {
      throw new BlenderViewerError(
        "export_empty",
        `Blender finished without writing a valid GLB for ${file.relPath}.`,
      );
    }
    if (exported.size > MAX_MODEL_BYTES) {
      await rm(cachePath, { force: true }).catch(() => {});
      throw new BlenderViewerError(
        "file_too_large",
        `Exported GLB exceeds the ${Math.round(MAX_MODEL_BYTES / (1024 * 1024))} MiB viewer limit.`,
      );
    }

    await pruneCache(options.cacheDir, maxCacheFiles, maxCacheTotalBytes, cacheName);
    return {
      key: `c_${hash}`,
      bytes: exported.size,
      cached: false,
      convertedMs: Date.now() - started,
    };
  }

  return {
    async prepareModel(rawPath: string, title?: string): Promise<ModelDescriptor> {
      const file = await resolveWorkspaceModel(options.workspaceRoot, rawPath);
      const displayTitle = title?.trim() || file.name;

      let key: string;
      let bytes: number;
      let format: PayloadFormat;
      let cached = false;
      let convertedMs: number | undefined;

      if (file.sourceKind === "glb") {
        key = encodeWorkspaceKey(file.relPath);
        bytes = file.bytes;
        format = "glb";
      } else if (file.sourceKind === "gltf") {
        const prepared = await bundleExternalGltfIfNeeded(
          options.workspaceRoot,
          file,
          options.cacheDir,
          maxCacheFiles,
          maxCacheTotalBytes,
        );
        key = prepared.key;
        bytes = prepared.bytes;
        format = "gltf";
        cached = prepared.cached;
      } else {
        const prepared = await convertBlend(file);
        key = prepared.key;
        bytes = prepared.bytes;
        format = "glb";
        cached = prepared.cached;
        convertedMs = prepared.convertedMs;
      }

      const parts = Math.max(1, Math.ceil(bytes / MODEL_CHUNK_BYTES));
      return {
        path: file.relPath,
        name: file.name,
        title: displayTitle,
        sourceKind: file.sourceKind,
        format,
        key,
        bytes,
        parts,
        chunkBytes: MODEL_CHUNK_BYTES,
        mtimeMs: file.mtimeMs,
        cached,
        ...(convertedMs !== undefined ? { convertedMs } : {}),
      };
    },

    async readChunk(key: string, partText: string): Promise<Buffer> {
      if (!PART_RE.test(partText)) {
        throw new BlenderViewerError("invalid_chunk", `Invalid chunk index: ${partText}`);
      }
      const partIndex = Number(partText);
      if (!Number.isSafeInteger(partIndex) || partIndex < 0) {
        throw new BlenderViewerError("invalid_chunk", `Invalid chunk index: ${partText}`);
      }

      const cacheMatch = CACHE_KEY_RE.exec(key);
      if (cacheMatch) {
        const ext = cacheMatch[1] === "c" ? "glb" : "gltf";
        const filePath = join(options.cacheDir, `${cacheMatch[2]}.${ext}`);
        return readDiskSlice(filePath, partIndex);
      }

      const wsMatch = WORKSPACE_KEY_RE.exec(key);
      if (wsMatch) {
        const relPath = Buffer.from(wsMatch[1], "base64url").toString("utf8");
        const file = await resolveWorkspaceModel(options.workspaceRoot, relPath);
        if (file.sourceKind === "blend") {
          throw new BlenderViewerError("invalid_key", "Raw .blend files cannot be streamed directly.");
        }
        return readDiskSlice(file.absPath, partIndex);
      }

      throw new BlenderViewerError("invalid_key", `Invalid model resource key: ${key}`);
    },

    async listModels(): Promise<ModelListEntry[]> {
      const realRoot = await realpathOrResolve(options.workspaceRoot);
      const results: ModelListEntry[] = [];
      const queue: { dir: string; depth: number }[] = [{ dir: realRoot, depth: 0 }];
      let visited = 0;

      while (queue.length > 0 && visited < MAX_SCAN_DIRS && results.length < MAX_SCAN_RESULTS) {
        const current = queue.shift()!;
        visited += 1;
        let entries;
        try {
          entries = await readdir(current.dir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of entries) {
          if (results.length >= MAX_SCAN_RESULTS) break;
          if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
          const fullPath = join(current.dir, entry.name);
          if (entry.isDirectory()) {
            if (current.depth < MAX_SCAN_DEPTH) {
              queue.push({ dir: fullPath, depth: current.depth + 1 });
            }
            continue;
          }
          if (!entry.isFile()) continue;
          const sourceKind = parseSourceKind(entry.name);
          if (!sourceKind) continue;
          try {
            const info = await stat(fullPath);
            if (!info.isFile() || info.size <= 0 || info.size > MAX_MODEL_BYTES) continue;
            const relPath = isInsideRoot(realRoot, fullPath);
            if (!relPath) continue;
            results.push({
              path: relPath,
              name: entry.name,
              sourceKind,
              bytes: info.size,
              mtimeMs: Math.trunc(info.mtimeMs),
            });
          } catch {
            // Skip unreadable entries.
          }
        }
      }

      results.sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path));
      return results;
    },

    async isBlenderAvailable(): Promise<boolean> {
      try {
        return Boolean(await resolveBlender());
      } catch {
        return false;
      }
    },
  };
}
