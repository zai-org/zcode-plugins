import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { TypstError, type HostFacts, type InstallProgress } from "#t/contract.ts";
import {
  InstallCancelledError,
  defaultInstallDir,
  extractSingleFileFromZip,
  extractTarXz,
  installTypst,
  isAllowedReleaseUrl,
  pickReleaseAsset,
  planPackageManager,
  resolveReleaseTarget,
  selectSafeTarEntry,
} from "#t/typst/installer.ts";
import { locateTypst } from "#t/typst/locate.ts";

/** 构造标准单文件 ZIP（用于纯 Node 提取器单测）。 */
function buildZip(entries: Array<{ name: string; content: Uint8Array; method?: 0 | 8 }>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const method = entry.method ?? 8;
    const payload = method === 8 ? new Uint8Array(deflateRawSync(entry.content)) : entry.content;
    const crc = 0; // 纯提取器解析头部与 deflate 流，CRC 置零兼容

    const local = new Uint8Array(30 + nameBytes.length + payload.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, entry.content.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(payload, 30 + nameBytes.length);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, entry.content.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length;
  }

  const cdSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of localParts) {
    out.set(part, pos);
    pos += part.length;
  }
  for (const part of centralParts) {
    out.set(part, pos);
    pos += part.length;
  }
  out.set(eocd, pos);
  return out;
}

describe("release target & security checks", () => {
  it("maps supported platforms and rejects unsupported ones", () => {
    expect(resolveReleaseTarget("darwin", "arm64")).toMatchObject({ target: "aarch64-apple-darwin", archive: "tar.xz", binName: "typst" });
    expect(resolveReleaseTarget("darwin", "x64")).toMatchObject({ target: "x86_64-apple-darwin", archive: "tar.xz", binName: "typst" });
    expect(resolveReleaseTarget("linux", "x64")).toMatchObject({ target: "x86_64-unknown-linux-musl", archive: "tar.xz", binName: "typst" });
    expect(resolveReleaseTarget("win32", "x64")).toMatchObject({ target: "x86_64-pc-windows-msvc", archive: "zip", binName: "typst.exe" });
    expect(() => resolveReleaseTarget("freebsd", "riscv64")).toThrow(TypstError);
  });

  it("enforces HTTPS, no custom port/credentials, and official GitHub release host allowlist", () => {
    expect(isAllowedReleaseUrl("https://github.com/typst/typst/releases/download/v0.14.2/typst-aarch64-apple-darwin.tar.xz")).toBe(true);
    expect(isAllowedReleaseUrl("https://api.github.com/repos/typst/typst/releases/latest")).toBe(true);
    expect(isAllowedReleaseUrl("https://objects.githubusercontent.com/github-production-release-asset-123")).toBe(true);
    expect(isAllowedReleaseUrl("http://github.com/typst/typst/releases/download/v0.14.2/typst.tar.xz")).toBe(false);
    expect(isAllowedReleaseUrl("https://github.com:8443/typst/typst/releases/download/v0.14.2/typst.tar.xz")).toBe(false);
    const credentialUrl = ["https://", "demo", ":", "secret", "@", "github.com/typst/typst/releases/download/v0.14.2/typst.tar.xz"].join("");
    expect(isAllowedReleaseUrl(credentialUrl)).toBe(false);
    expect(isAllowedReleaseUrl("https://.githubusercontent.com/typst.tar.xz")).toBe(false);
    expect(isAllowedReleaseUrl("https://evil.example.com/typst.tar.xz")).toBe(false);
    expect(isAllowedReleaseUrl("https://github.com.evil.com/typst.tar.xz")).toBe(false);
    expect(isAllowedReleaseUrl("not a url")).toBe(false);
  });

  it("picks matching release asset and parses optional sha256 digest", () => {
    const sha = "a".repeat(64);
    const picked = pickReleaseAsset(
      [
        { name: "typst-x86_64-pc-windows-msvc.zip", browser_download_url: "https://github.com/typst/typst/releases/download/v0.14.2/typst-x86_64-pc-windows-msvc.zip" },
        {
          name: "typst-aarch64-apple-darwin.tar.xz",
          browser_download_url: "https://github.com/typst/typst/releases/download/v0.14.2/typst-aarch64-apple-darwin.tar.xz",
          size: 18_000_000,
          digest: `sha256:${sha}`,
        },
      ],
      resolveReleaseTarget("darwin", "arm64"),
    );
    expect(picked.asset.name).toBe("typst-aarch64-apple-darwin.tar.xz");
    expect(picked.sha256).toBe(sha);
  });
});

describe("safe ZIP single-file extraction", () => {
  it("extracts deflate and stored binaries while neutralizing Zip Slip paths", () => {
    const payload = new TextEncoder().encode("#!/bin/sh\necho typst 0.14.2\n");
    const deflated = buildZip([
      { name: "typst-x86_64-pc-windows-msvc/README.md", content: new TextEncoder().encode("readme") },
      { name: "../../evil/typst.exe", content: payload, method: 8 },
    ]);
    expect(Buffer.from(extractSingleFileFromZip(deflated, "typst.exe")).toString("utf8")).toBe("#!/bin/sh\necho typst 0.14.2\n");

    const stored = buildZip([{ name: "typst-x86_64-pc-windows-msvc/typst.exe", content: payload, method: 0 }]);
    expect(Buffer.from(extractSingleFileFromZip(stored, "typst.exe")).toString("utf8")).toBe("#!/bin/sh\necho typst 0.14.2\n");
  });

  it("rejects corrupted archives and missing targets", () => {
    expect(() => extractSingleFileFromZip(new Uint8Array([1, 2, 3]), "typst.exe")).toThrow(/too small/);
    const withoutBin = buildZip([{ name: "other/readme.txt", content: new TextEncoder().encode("hi") }]);
    expect(() => extractSingleFileFromZip(withoutBin, "typst.exe")).toThrow(/does not contain typst\.exe/);
  });
});

describe("safe tar.xz entry validation and extraction", () => {
  it("accepts clean relative regular file entries and refuses traversal, absolute, backslash, option-like or empty entries", () => {
    expect(selectSafeTarEntry("typst-aarch64-apple-darwin/\ntypst-aarch64-apple-darwin/typst\n", "typst")).toBe(
      "typst-aarch64-apple-darwin/typst",
    );
    expect(selectSafeTarEntry("./typst\n", "typst")).toBe("typst");
    expect(() => selectSafeTarEntry("", "typst")).toThrow(/empty/i);
    expect(() => selectSafeTarEntry("typst-x86_64/../../etc/passwd\ntypst-x86_64/typst\n", "typst")).toThrow(/traversal/i);
    expect(() => selectSafeTarEntry("/etc/passwd\ntypst-x86_64/typst\n", "typst")).toThrow(/absolute/i);
    expect(() => selectSafeTarEntry("..\\evil\\typst\ntypst-x86_64/typst\n", "typst")).toThrow(/backslash/i);
    expect(() => selectSafeTarEntry("--checkpoint-action=exec=sh\ntypst\n", "typst")).toThrow(/option-like/i);
    expect(() => selectSafeTarEntry("typst/typst\x00bad\n", "typst")).toThrow(/control/i);
    expect(() => selectSafeTarEntry("a/typst\nb/typst\n", "typst")).toThrow(/multiple/i);
    expect(() => selectSafeTarEntry("typst-x86_64/README.md\n", "typst")).toThrow(/does not contain typst/);
  });

  it.skipIf(process.platform === "win32")("extracts a real tar.xz archive after validating entries", async () => {
    const root = await mkdtemp(join(tmpdir(), "typst-tar-test-"));
    const srcDir = join(root, "src", "typst-x86_64-unknown-linux-musl");
    const archivePath = join(root, "typst.tar.xz");
    const extractDir = join(root, "out");
    await mkdir(srcDir, { recursive: true });
    await mkdir(extractDir, { recursive: true });
    const content = "#!/bin/sh\necho typst 0.14.2\n";
    await writeFile(join(srcDir, "typst"), content, { mode: 0o755 });
    execFileSync("tar", ["-cJf", archivePath, "-C", join(root, "src"), "typst-x86_64-unknown-linux-musl"]);
    try {
      const bytes = await extractTarXz(archivePath, extractDir, "typst", process.env);
      expect(Buffer.from(bytes).toString("utf8")).toBe(content);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("planPackageManager", () => {
  it("selects non-interactive Homebrew, winget, Scoop or falls back to binary, skipping unsafe .cmd shims", async () => {
    const macFacts: HostFacts = {
      os: "macos",
      osName: "macOS 15.4",
      arch: "Apple silicon",
      tools: [{ name: "Homebrew", version: "4.5.2", path: "/opt/homebrew/bin/brew" }],
    };
    expect(await planPackageManager(macFacts, { state: "missing" }, "/Users/me")).toMatchObject({
      method: "brew",
      command: "/opt/homebrew/bin/brew",
      args: ["install", "typst"],
    });
    expect(await planPackageManager(macFacts, { state: "too_old", path: "/opt/homebrew/bin/typst", version: "0.11.1" }, "/Users/me")).toMatchObject({
      method: "brew",
      args: ["upgrade", "typst"],
    });
    expect(await planPackageManager(macFacts, { state: "too_old", path: "/Users/me/.local/bin/typst", version: "0.11.1" }, "/Users/me")).toBeNull();

    const userBrewFacts: HostFacts = {
      os: "macos",
      osName: "macOS 15.4",
      arch: "Apple silicon",
      tools: [{ name: "Homebrew", path: "~/homebrew/bin/brew" }],
    };
    expect((await planPackageManager(userBrewFacts, { state: "missing" }, "/Users/me"))?.command).toBe("/Users/me/homebrew/bin/brew");

    const winFacts: HostFacts = {
      os: "windows",
      osName: "Windows 11",
      arch: "x64",
      tools: [{ name: "winget", path: "C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe" }],
    };
    expect(await planPackageManager(winFacts, { state: "missing" }, "C:\\Users\\me")).toMatchObject({
      method: "winget",
      args: expect.arrayContaining(["install", "--id", "Typst.Typst", "--disable-interactivity"]),
    });

    const cmdOnlyScoop: HostFacts = {
      os: "windows",
      osName: "Windows 11",
      arch: "x64",
      tools: [{ name: "Scoop", path: "C:\\Users\\me\\scoop\\shims\\scoop.cmd" }],
    };
    expect(await planPackageManager(cmdOnlyScoop, { state: "missing" }, "C:\\Users\\me")).toBeNull();

    const linuxFacts: HostFacts = { os: "linux", osName: "Ubuntu 24.04", arch: "x64", tools: [{ name: "apt", path: "/usr/bin/apt-get" }] };
    expect(await planPackageManager(linuxFacts, { state: "missing" }, "/home/me")).toBeNull();
  });
});

describe("installTypst state machine", () => {
  it("succeeds via Homebrew on macOS with non-interactive flags", async () => {
    const calls: Array<{ command: string; args: string[]; env: NodeJS.ProcessEnv }> = [];
    const phases: InstallProgress["phase"][] = [];
    const facts: HostFacts = {
      os: "macos",
      osName: "macOS 15.4",
      arch: "Apple silicon",
      tools: [{ name: "Homebrew", version: "4.5.2", path: "/opt/homebrew/bin/brew" }],
    };
    const outcome = await installTypst({
      facts: () => facts,
      toolchain: () => ({ state: "missing" }),
      platform: "darwin",
      arch: "arm64",
      env: { HOME: "/Users/me" },
      home: "/Users/me",
      runCommand: async (command, args, opts) => {
        calls.push({ command, args, env: opts.env });
        return { code: 0, stdout: "", stderr: "", timedOut: false, aborted: false };
      },
      onProgress: (p) => phases.push(p.phase!),
    });
    expect(outcome).toEqual({ method: "brew" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args).toEqual(["install", "typst"]);
    expect(calls[0]!.env.HOMEBREW_NO_AUTO_UPDATE).toBe("1");
    expect(calls[0]!.env.NONINTERACTIVE).toBe("1");
    expect(phases).toEqual(["package_manager"]);
  });

  it("falls back to official GitHub release ZIP when winget fails and installs end-to-end with checksum verification", async () => {
    const root = await mkdtemp(join(tmpdir(), "typst-win-install-"));
    const home = join(root, "home");
    const fakeExe = new TextEncoder().encode("fake typst exe binary payload for testing");
    const zipBytes = buildZip([{ name: "typst-x86_64-pc-windows-msvc/typst.exe", content: fakeExe, method: 8 }]);
    const sha = createHash("sha256").update(zipBytes).digest("hex");
    const phases: InstallProgress["phase"][] = [];
    const requestedUrls: string[] = [];

    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes("api.github.com")) {
        return new Response(
          JSON.stringify({
            tag_name: "v0.14.2",
            assets: [
              {
                name: "typst-x86_64-pc-windows-msvc.zip",
                browser_download_url: "https://github.com/typst/typst/releases/download/v0.14.2/typst-x86_64-pc-windows-msvc.zip",
                size: zipBytes.byteLength,
                digest: `sha256:${sha}`,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(Buffer.from(zipBytes), {
        status: 200,
        headers: { "content-length": String(zipBytes.byteLength) },
      });
    };

    try {
      const outcome = await installTypst({
        facts: () => ({ os: "windows", osName: "Windows 11", arch: "x64", tools: [{ name: "winget", path: "winget.exe" }] }),
        toolchain: () => ({ state: "missing" }),
        platform: "win32",
        arch: "x64",
        env: { LOCALAPPDATA: join(home, "AppData", "Local") },
        home,
        fetchImpl,
        runCommand: async () => ({ code: 1, stdout: "", stderr: "winget offline", timedOut: false, aborted: false }),
        onProgress: (p) => phases.push(p.phase!),
      });
      const expectedDir = defaultInstallDir("win32", { LOCALAPPDATA: join(home, "AppData", "Local") }, home);
      expect(expectedDir).toBeTruthy();
      const expectedPath = join(expectedDir!, "typst.exe");
      expect(outcome).toMatchObject({ method: "binary", installedPath: expectedPath, fallbackReason: expect.stringContaining("winget") });
      expect(await readFile(expectedPath)).toEqual(Buffer.from(fakeExe));
      expect(requestedUrls).toHaveLength(2);
      expect(phases.filter((phase, index) => index === 0 || phase !== phases[index - 1])).toEqual(["package_manager", "downloading", "extracting"]);
      expect(phases).toContain("downloading");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("falls back to dataDir/bin when default install dir is not writable", async () => {
    const root = await mkdtemp(join(tmpdir(), "typst-fallback-dir-"));
    const home = join(root, "home");
    const dataDir = join(root, "data");
    // 把 ~/.local/bin 占成普通文件，模拟无写权限失败
    await mkdir(home, { recursive: true });
    await writeFile(join(home, ".local"), "blocker");
    // 覆盖 ~/.local 路径：在 Unix 上 mkdir ~/.local/bin 会报 ENOTDIR
    const binaryContent = new TextEncoder().encode("typst-binary-bytes");
    const tarXz = new Uint8Array([1, 2, 3, 4]);
    const fetchImpl: typeof fetch = async (input) => {
      if (String(input).includes("api.github.com")) {
        return new Response(
          JSON.stringify({
            assets: [
              {
                name: "typst-aarch64-apple-darwin.tar.xz",
                browser_download_url: "https://github.com/typst/typst/releases/download/v0.14.2/typst-aarch64-apple-darwin.tar.xz",
                size: tarXz.byteLength,
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(Buffer.from(tarXz), { status: 200 });
    };
    try {
      const outcome = await installTypst({
        facts: () => ({ os: "macos", osName: "macOS 15.4", arch: "Apple silicon", tools: [] }),
        toolchain: () => ({ state: "missing" }),
        platform: "darwin",
        arch: "arm64",
        env: { HOME: home },
        home,
        dataDir,
        fetchImpl,
        extractTarXz: async () => binaryContent,
      });
      const fallbackPath = join(dataDir, "bin", "typst");
      expect(outcome).toEqual({ method: "binary", installedPath: fallbackPath, fallbackReason: undefined });
      expect(await readFile(fallbackPath)).toEqual(Buffer.from(binaryContent));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not fall back when cancelled by the user during package manager execution", async () => {
    const controller = new AbortController();
    let fetchCalled = false;
    const fetchImpl: typeof fetch = async () => {
      fetchCalled = true;
      return new Response("{}", { status: 200 });
    };
    await expect(
      installTypst({
        facts: () => ({ os: "macos", osName: "macOS 15.4", arch: "Apple silicon", tools: [{ name: "Homebrew", path: "/opt/homebrew/bin/brew" }] }),
        toolchain: () => ({ state: "missing" }),
        platform: "darwin",
        arch: "arm64",
        env: { HOME: "/Users/me" },
        home: "/Users/me",
        fetchImpl,
        signal: controller.signal,
        runCommand: async () => {
          controller.abort();
          return { code: null, stdout: "", stderr: "", timedOut: false, aborted: true };
        },
      }),
    ).rejects.toBeInstanceOf(InstallCancelledError);
    expect(fetchCalled).toBe(false);
  });

  it("rejects SHA-256 checksum mismatch and untrusted redirect host", async () => {
    const fakeZip = buildZip([{ name: "typst.exe", content: new TextEncoder().encode("payload") }]);
    const badShaFetch: typeof fetch = async (input) => {
      if (String(input).includes("api.github.com")) {
        return new Response(
          JSON.stringify({
            assets: [
              {
                name: "typst-x86_64-pc-windows-msvc.zip",
                browser_download_url: "https://github.com/typst/typst/releases/download/v0.14.2/typst-x86_64-pc-windows-msvc.zip",
                digest: `sha256:${"0".repeat(64)}`,
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(Buffer.from(fakeZip), { status: 200 });
    };
    await expect(
      installTypst({
        facts: () => ({ os: "windows", osName: "Windows 11", arch: "x64", tools: [] }),
        toolchain: () => ({ state: "missing" }),
        platform: "win32",
        arch: "x64",
        env: {},
        home: "/tmp/unused",
        fetchImpl: badShaFetch,
      }),
    ).rejects.toThrow(/SHA-256 checksum/);

    const evilRedirectFetch: typeof fetch = async () =>
      new Response(null, { status: 302, headers: { location: "https://evil.example.com/typst.zip" } });
    await expect(
      installTypst({
        facts: () => ({ os: "windows", osName: "Windows 11", arch: "x64", tools: [] }),
        toolchain: () => ({ state: "missing" }),
        platform: "win32",
        arch: "x64",
        env: {},
        home: "/tmp/unused",
        fetchImpl: evilRedirectFetch,
      }),
    ).rejects.toThrow(/redirect to untrusted URL/i);

    const rateLimitedFetch: typeof fetch = async () => new Response("rate limit", { status: 403, statusText: "Forbidden" });
    await expect(
      installTypst({
        facts: () => ({ os: "windows", osName: "Windows 11", arch: "x64", tools: [] }),
        toolchain: () => ({ state: "missing" }),
        platform: "win32",
        arch: "x64",
        env: {},
        home: "/tmp/unused",
        fetchImpl: rateLimitedFetch,
      }),
    ).rejects.toThrow(/rate limit/i);
  });

  it.skipIf(process.platform === "win32")("installs Unix binary atomically and is immediately discovered by locateTypst", async () => {
    const root = await mkdtemp(join(tmpdir(), "typst-e2e-bin-"));
    const home = join(root, "home");
    const archiveBytes = new Uint8Array([9, 8, 7, 6]);
    const fetchImpl: typeof fetch = async (input) => {
      if (String(input).includes("api.github.com")) {
        return new Response(
          JSON.stringify({
            assets: [
              {
                name: "typst-aarch64-apple-darwin.tar.xz",
                browser_download_url: "https://github.com/typst/typst/releases/download/v0.14.2/typst-aarch64-apple-darwin.tar.xz",
                size: archiveBytes.byteLength,
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(Buffer.from(archiveBytes), { status: 200 });
    };
    try {
      const outcome = await installTypst({
        facts: () => ({ os: "macos", osName: "macOS 15.4", arch: "Apple silicon", tools: [] }),
        toolchain: () => ({ state: "missing" }),
        platform: "darwin",
        arch: "arm64",
        env: { HOME: home, PATH: "" },
        home,
        fetchImpl,
        extractTarXz: async () => new TextEncoder().encode('#!/bin/sh\necho "typst 0.14.2 (installed)"\n'),
      });
      expect(outcome.method).toBe("binary");
      expect(outcome.installedPath).toBe(join(home, ".local", "bin", "typst"));
      const info = await stat(outcome.installedPath!);
      expect(info.mode & 0o111).not.toBe(0);
      const found = await locateTypst({ shell: false, common: [join(home, ".local", "bin")], home, env: { HOME: home, PATH: "" } });
      expect(found).toEqual({ state: "ready", path: outcome.installedPath, source: "common", version: "0.14.2" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
