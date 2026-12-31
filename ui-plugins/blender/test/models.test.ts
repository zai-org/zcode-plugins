import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, symlink, truncate, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findBlenderBinary } from "#blender/blender-bin.ts";
import { MAX_MODEL_BYTES, MODEL_CHUNK_BYTES } from "#blender/contract.ts";
import { createModelStore } from "#blender/models.ts";

const execFileAsync = promisify(execFile);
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

describe("createModelStore", () => {
  it("streams workspace .glb files statelessly in chunks without invoking Blender", async () => {
    const workspace = await makeTempDir("blender-ws-");
    const cacheDir = await makeTempDir("blender-cache-");
    const payload = Buffer.alloc(MODEL_CHUNK_BYTES + 1024, 0x42);
    payload.write("glTF", 0, "ascii");
    await mkdir(join(workspace, "models"), { recursive: true });
    await writeFile(join(workspace, "models/hero.glb"), payload);

    const findBlender = vi.fn(async () => null);
    const store = createModelStore({
      workspaceRoot: workspace,
      cacheDir,
      exportScriptPath: EXPORT_SCRIPT,
      findBlender,
    });

    const desc = await store.prepareModel("models/hero.glb", "Hero Model");
    expect(desc.sourceKind).toBe("glb");
    expect(desc.format).toBe("glb");
    expect(desc.title).toBe("Hero Model");
    expect(desc.bytes).toBe(payload.length);
    expect(desc.parts).toBe(2);
    expect(desc.key.startsWith("w_")).toBe(true);
    expect(findBlender).not.toHaveBeenCalled();

    // A brand-new store instance (simulating zero memory state / fresh process) can read the same key.
    const freshStore = createModelStore({
      workspaceRoot: workspace,
      cacheDir,
      exportScriptPath: EXPORT_SCRIPT,
      findBlender,
    });
    const part0 = await freshStore.readChunk(desc.key, "0");
    const part1 = await freshStore.readChunk(desc.key, "1");
    expect(Buffer.concat([part0, part1]).equals(payload)).toBe(true);
    await expect(freshStore.readChunk(desc.key, "2")).rejects.toThrow("out of range");
  });

  it("blocks path traversal, symlinks outside workspace, and unsupported extensions", async () => {
    const workspace = await makeTempDir("blender-ws-");
    const outside = await makeTempDir("blender-out-");
    const cacheDir = await makeTempDir("blender-cache-");

    await writeFile(join(outside, "secret.glb"), Buffer.from("glTF-secret"));
    await symlink(join(outside, "secret.glb"), join(workspace, "link.glb"));
    await writeFile(join(workspace, "notes.txt"), "hello");

    const store = createModelStore({
      workspaceRoot: workspace,
      cacheDir,
      exportScriptPath: EXPORT_SCRIPT,
    });

    await expect(store.prepareModel("../outside.glb")).rejects.toThrow(/not found|outside/i);
    await expect(store.prepareModel(join(outside, "secret.glb"))).rejects.toThrow("outside workspace");
    await expect(store.prepareModel("link.glb")).rejects.toThrow("outside workspace");
    await expect(store.prepareModel("notes.txt")).rejects.toThrow("Unsupported model format");

    const forgedKey = `w_${Buffer.from("notes.txt", "utf8").toString("base64url")}`;
    await expect(store.readChunk(forgedKey, "0")).rejects.toThrow("Unsupported model format");
  });

  it("inlines local workspace .bin buffers for .gltf and rejects remote URIs", async () => {
    const workspace = await makeTempDir("blender-ws-");
    const cacheDir = await makeTempDir("blender-cache-");
    await writeFile(join(workspace, "mesh.bin"), Buffer.from([1, 2, 3, 4]));
    await writeFile(
      join(workspace, "scene.gltf"),
      JSON.stringify({
        asset: { version: "2.0" },
        buffers: [{ byteLength: 4, uri: "mesh.bin" }],
      }),
    );
    await writeFile(
      join(workspace, "remote.gltf"),
      JSON.stringify({
        asset: { version: "2.0" },
        buffers: [{ byteLength: 4, uri: "https://example.com/mesh.bin" }],
      }),
    );

    const store = createModelStore({
      workspaceRoot: workspace,
      cacheDir,
      exportScriptPath: EXPORT_SCRIPT,
    });

    const desc = await store.prepareModel("scene.gltf");
    expect(desc.sourceKind).toBe("gltf");
    expect(desc.format).toBe("gltf");
    expect(desc.key.startsWith("g_")).toBe(true);
    const bundled = JSON.parse((await store.readChunk(desc.key, "0")).toString("utf8"));
    expect(bundled.buffers[0].uri).toBe("data:application/octet-stream;base64,AQIDBA==");

    // CR-02: mutating the external .bin without touching scene.gltf must invalidate cache.
    await writeFile(join(workspace, "mesh.bin"), Buffer.from([5, 6, 7, 8, 9]));
    const updated = await store.prepareModel("scene.gltf");
    expect(updated.cached).toBe(false);
    expect(updated.key).not.toBe(desc.key);
    const updatedBundled = JSON.parse((await store.readChunk(updated.key, "0")).toString("utf8"));
    expect(updatedBundled.buffers[0].uri).toBe("data:application/octet-stream;base64,BQYHCAk=");

    await expect(store.prepareModel("remote.gltf")).rejects.toThrow("External remote URI");
  });

  it("rejects oversized external glTF assets upfront before reading them into memory", async () => {
    const workspace = await makeTempDir("blender-ws-");
    const cacheDir = await makeTempDir("blender-cache-");
    const hugeBin = join(workspace, "huge.bin");
    await writeFile(hugeBin, Buffer.alloc(0));
    // Sparse file exceeds MAX_MODEL_BYTES without consuming disk or RAM.
    await truncate(hugeBin, MAX_MODEL_BYTES + 1024);
    await writeFile(
      join(workspace, "huge.gltf"),
      JSON.stringify({
        asset: { version: "2.0" },
        buffers: [{ byteLength: MAX_MODEL_BYTES + 1024, uri: "huge.bin" }],
      }),
    );

    const store = createModelStore({
      workspaceRoot: workspace,
      cacheDir,
      exportScriptPath: EXPORT_SCRIPT,
    });

    await expect(store.prepareModel("huge.gltf")).rejects.toThrow("viewer limit");
  });

  it("caches .blend exports by revision and strictly enforces LRU cap even on tied mtimes", async () => {
    const workspace = await makeTempDir("blender-ws-");
    const cacheDir = await makeTempDir("blender-cache-");
    await writeFile(join(workspace, "a.blend"), "blend-a");
    await writeFile(join(workspace, "b.blend"), "blend-b");
    await writeFile(join(workspace, "c.blend"), "blend-c");

    const tiedTs = new Date(1_700_000_000_000);
    const exporter = vi.fn(async (_input: string, output: string) => {
      await writeFile(output, Buffer.from("glTF-fake-export"));
      // Force identical mtimes to reproduce coarse-clock ties (CR-01).
      await utimes(output, tiedTs, tiedTs);
    });

    const store = createModelStore({
      workspaceRoot: workspace,
      cacheDir,
      exportScriptPath: EXPORT_SCRIPT,
      maxCacheFiles: 2,
      exportBlendToGlb: exporter,
    });

    const firstA = await store.prepareModel("a.blend");
    expect(firstA.cached).toBe(false);
    expect(exporter).toHaveBeenCalledTimes(1);

    const secondA = await store.prepareModel("a.blend");
    expect(secondA.cached).toBe(true);
    expect(secondA.key).toBe(firstA.key);
    expect(exporter).toHaveBeenCalledTimes(1);

    const firstB = await store.prepareModel("b.blend");
    const firstC = await store.prepareModel("c.blend");
    const cachedFiles = (await readdir(cacheDir)).filter((name) => name.endsWith(".glb"));
    expect(cachedFiles.length).toBe(2);
    // The newly written entry must always be retained.
    expect(cachedFiles).toContain(`${firstC.key.slice(2)}.glb`);
    expect(firstB.key).not.toBe(firstC.key);
  });

  it("lists workspace models newest-first while skipping ignored directories", async () => {
    const workspace = await makeTempDir("blender-ws-");
    const cacheDir = await makeTempDir("blender-cache-");
    await mkdir(join(workspace, "node_modules/pkg"), { recursive: true });
    await mkdir(join(workspace, "out"), { recursive: true });

    const oldFile = join(workspace, "old.blend");
    const newFile = join(workspace, "out/final.glb");
    await writeFile(oldFile, "old");
    await writeFile(newFile, "new");
    await writeFile(join(workspace, "node_modules/pkg/ignored.glb"), "ignored");

    await utimes(oldFile, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
    await utimes(newFile, new Date(1_700_000_100_000), new Date(1_700_000_100_000));

    const store = createModelStore({
      workspaceRoot: workspace,
      cacheDir,
      exportScriptPath: EXPORT_SCRIPT,
    });

    const list = await store.listModels();
    expect(list.map((entry) => entry.path)).toEqual(["out/final.glb", "old.blend"]);
  });

  it("converts a real .blend file to GLB when local Blender is installed", async () => {
    const blenderBin = await findBlenderBinary();
    if (!blenderBin) return;

    const workspace = await makeTempDir("blender-real-ws-");
    const cacheDir = await makeTempDir("blender-real-cache-");
    const blendPath = join(workspace, "cube.blend");

    await execFileAsync(blenderBin, [
      "--background",
      "--factory-startup",
      "--python-exit-code",
      "1",
      "--python-expr",
      `import bpy; bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(blendPath)})`,
    ]);

    const store = createModelStore({
      workspaceRoot: workspace,
      cacheDir,
      exportScriptPath: EXPORT_SCRIPT,
    });

    const desc = await store.prepareModel("cube.blend");
    expect(desc.sourceKind).toBe("blend");
    expect(desc.format).toBe("glb");
    expect(desc.bytes).toBeGreaterThan(100);

    const chunk = await store.readChunk(desc.key, "0");
    // Valid GLB files begin with ASCII magic "glTF".
    expect(chunk.subarray(0, 4).toString("ascii")).toBe("glTF");
  }, 30_000);
});
