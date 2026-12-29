import { describe, expect, it } from "vitest";
import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { chooseMain, scanTypFiles } from "#t/domain/project.ts";
import { atLeast, commonDirs, extraTypstDirs, locateTypst, parseVersion, searchedDirs } from "#t/typst/locate.ts";

async function fakeTypst(dir: string, version: string, name = "typst") {
  await mkdir(dir, { recursive: true });
  const path = join(dir, name);
  await writeFile(path, `#!/bin/sh\necho "typst ${version} (test)"\n`);
  await chmod(path, 0o755);
  return path;
}

describe("versions", () => {
  it("parses typst --version output", () => {
    expect(parseVersion("typst 0.14.2 (unknown hash)")).toEqual([0, 14, 2]);
    expect(parseVersion("typst 0.13.0-rc1 (abc)")).toEqual([0, 13, 0]);
    expect(parseVersion("nothing")).toBeNull();
    expect(atLeast("0.14.0", [0, 14, 0])).toBe(true);
    expect(atLeast("0.13.1", [0, 14, 0])).toBe(false);
    expect(atLeast("1.0.0", [0, 14, 0])).toBe(true);
  });
});

describe("searched locations shown on the setup page", () => {
  it("puts the package manager, cargo and user bin first and abbreviates the home folder", () => {
    expect(searchedDirs("darwin", {}, "/Users/me", "arm64").slice(0, 3)).toEqual(["/opt/homebrew/bin", "~/.cargo/bin", "~/.local/bin"]);
    expect(searchedDirs("darwin", {}, "/Users/me", "x64").slice(0, 3)).toEqual(["/usr/local/bin", "~/.cargo/bin", "~/.local/bin"]);
    expect(searchedDirs("linux", {}, "/home/me").slice(0, 2)).toEqual(["~/.cargo/bin", "~/.local/bin"]);
    const dirs = searchedDirs("darwin", {}, "/Users/me", "arm64");
    expect(new Set(dirs).size).toBe(dirs.length);
    expect(dirs).toContain("~/.local/share/mise/shims");
    expect(dirs).toContain("~/.asdf/shims");
  });

  it("includes Windows WinGet, user Programs, cargo, local bin, Scoop and Program Files", () => {
    const dirs = commonDirs("win32", { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", ProgramFiles: "C:\\Program Files" }, "C:\\Users\\me");
    expect(dirs).toContain(join("C:\\Users\\me\\AppData\\Local", "Microsoft", "WinGet", "Links"));
    expect(dirs).toContain(join("C:\\Users\\me\\AppData\\Local", "Programs", "typst"));
    expect(dirs).toContain(join("C:\\Users\\me", ".cargo", "bin"));
    expect(dirs).toContain(join("C:\\Users\\me", ".local", "bin"));
    expect(dirs).toContain(join("C:\\Users\\me", "scoop", "shims"));
    expect(dirs).toContain(join("C:\\Program Files", "Typst"));

    // 确保在 POSIX 宿主上对 platform="win32" 传 Windows home 路径时能正确规范化并缩写为 ~。
    const winSearched = searchedDirs("win32", {}, "C:\\Users\\me\\");
    expect(winSearched).toContain(join("C:\\Users\\me", ".cargo", "bin").replace("C:\\Users\\me", "~"));
    expect(winSearched).toContain(join("C:\\Users\\me", ".local", "bin").replace("C:\\Users\\me", "~"));
  });
});

describe.skipIf(process.platform === "win32")("locateTypst", () => {
  const base = { shell: false, common: [] as string[], home: "/nonexistent" };

  it("prefers the setting, then PATH, then common locations", async () => {
    const root = await mkdtemp(join(tmpdir(), "typst-locate-"));
    const onPath = await fakeTypst(join(root, "path"), "0.14.2");
    const common = await fakeTypst(join(root, "common"), "0.13.1");
    const setting = await fakeTypst(join(root, "setting"), "0.12.0");
    expect(await locateTypst({ ...base, setting, env: { PATH: join(root, "path") } })).toEqual({ state: "ready", path: setting, source: "setting", version: "0.12.0" });
    expect(await locateTypst({ ...base, env: { PATH: [join(root, "missing"), join(root, "path")].join(delimiter) } })).toEqual({
      state: "ready",
      path: onPath,
      source: "path",
      version: "0.14.2",
    });
    expect(await locateTypst({ ...base, common: [join(root, "common")], env: { PATH: "" } })).toMatchObject({ state: "ready", path: common, source: "common" });
  });

  it("does not let an older Typst on PATH shadow a newer version in common or dataDir/bin", async () => {
    const root = await mkdtemp(join(tmpdir(), "typst-shadow-"));
    const oldPath = await fakeTypst(join(root, "path-old"), "0.11.1");
    const newPath = await fakeTypst(join(root, "data", "bin"), "0.14.2");
    const result = await locateTypst({ ...base, dataDir: join(root, "data"), env: { PATH: join(root, "path-old") } });
    expect(result).toEqual({ state: "ready", path: newPath, source: "common", version: "0.14.2" });

    const onlyOld = await locateTypst({ ...base, env: { PATH: join(root, "path-old") } });
    expect(onlyOld).toMatchObject({ state: "too_old", path: oldPath, version: "0.11.1" });
  });

  it("discovers typst installed into plugin dataDir/bin", async () => {
    const root = await mkdtemp(join(tmpdir(), "typst-datadir-"));
    const dataDir = join(root, "plugin-data");
    const installed = await fakeTypst(join(dataDir, "bin"), "0.14.0");
    const result = await locateTypst({ ...base, dataDir, env: { PATH: "" } });
    expect(result).toEqual({ state: "ready", path: installed, source: "common", version: "0.14.0" });
  });

  it("reports missing, too old and broken installations", async () => {
    const root = await mkdtemp(join(tmpdir(), "typst-locate-"));
    expect(await locateTypst({ ...base, env: { PATH: join(root, "nothing") } })).toEqual({ state: "missing" });
    const old = await fakeTypst(join(root, "old"), "0.11.1");
    expect(await locateTypst({ ...base, setting: old, env: {} })).toMatchObject({ state: "too_old", version: "0.11.1" });
    expect(await locateTypst({ ...base, setting: join(root, "nope"), env: {} })).toMatchObject({ state: "error", error: expect.stringContaining("not an executable file") });
    const broken = join(root, "broken", "typst");
    await mkdir(join(root, "broken"));
    await writeFile(broken, "#!/bin/sh\necho oops >&2\nexit 1\n");
    await chmod(broken, 0o755);
    expect(await locateTypst({ ...base, setting: broken, env: {} })).toMatchObject({ state: "error", error: expect.stringContaining("oops") });
  });

  it("normalizes Windows home paths when platform is win32", async () => {
    const root = await mkdtemp(join(tmpdir(), "typst-win-locate-"));
    const winTypst = await fakeTypst(join(root, "win-bin"), "0.14.2", "typst.exe");
    const winBinDir = join(root, "win-bin");
    const result = await locateTypst({
      ...base,
      platform: "win32",
      home: "C:\\Users\\me\\",
      common: [winBinDir, "C:\\Users\\me\\.local\\bin"],
      dataDir: "C:\\Users\\me\\AppData\\Local\\typst-data",
      env: { PATH: "" },
    });
    // 确认 locateTypst 对 platform="win32" + Windows home 未走丢且能直接命中显式传入目录或按平台识别。
    expect(result.state).toBe("ready");
    expect(result.path).toBe(winTypst);
    expect(result.version).toBe("0.14.2");
  });
});

describe("extraTypstDirs", () => {
  it("includes plugin dataDir/bin and avoids relative paths when home is empty", async () => {
    const root = await mkdtemp(join(tmpdir(), "typst-extra-"));
    const dirs = await extraTypstDirs("linux", {}, "", join(root, "data"));
    expect(dirs).toEqual([join(join(root, "data"), "bin")]);

    const unixDirs = commonDirs("linux", {}, "");
    expect(unixDirs.every((dir) => dir.startsWith("/"))).toBe(true);
    expect(searchedDirs("darwin", {}, "/Users/me/", "arm64").slice(0, 3)).toEqual(["/opt/homebrew/bin", "~/.cargo/bin", "~/.local/bin"]);
  });
});

describe("main file", () => {
  it("chooses the main file like a person would", () => {
    expect(chooseMain(["main.typ", "a.typ"])).toBe("main.typ");
    expect(chooseMain(["paper.typ", "sections/a.typ"])).toBe("paper.typ");
    expect(chooseMain(["a.typ", "b.typ"])).toBeNull();
    expect(chooseMain(["a.typ", "b.typ"], "b.typ")).toBe("b.typ");
    expect(chooseMain(["a.typ", "b.typ"], "gone.typ")).toBeNull();
    expect(chooseMain(["thesis/main.typ", "thesis/ch1.typ", "slides/talk.typ", "x/y/main.typ"])).toBe("thesis/main.typ");
    expect(chooseMain(["a/main.typ", "b/main.typ"])).toBeNull();
    expect(chooseMain(["deep/only.typ"])).toBe("deep/only.typ");
    expect(chooseMain([])).toBeNull();
  });

  it("scans .typ files, skipping hidden and dependency folders", async () => {
    const root = await mkdtemp(join(tmpdir(), "typst-scan-"));
    for (const file of ["main.typ", "ch/one.typ", "ch/notes.md", ".git/x.typ", "node_modules/p/lib.typ", "a/b/c/d/too-deep.typ"]) {
      await mkdir(join(root, file, ".."), { recursive: true });
      await writeFile(join(root, file), "");
    }
    expect(await scanTypFiles(root)).toEqual(["main.typ", "ch/one.typ"]);
  });
});
