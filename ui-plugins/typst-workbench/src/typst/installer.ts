import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { inflateRawSync } from "node:zlib";
import {
  LIMITS,
  TypstError,
  type HostFacts,
  type InstallMethod,
  type InstallProgress,
  type Toolchain,
} from "#t/contract.ts";

export const GITHUB_RELEASES_API = "https://api.github.com/repos/typst/typst/releases/latest";
export const GITHUB_RELEASES_PAGE = "https://github.com/typst/typst/releases";

const MAX_REDIRECTS = 10;
const MAX_PM_OUTPUT_CHARS = 8_192;
const MAX_API_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_EXTRACTED_BINARY_BYTES = LIMITS.installMaxArchiveBytes;
const PROGRESS_INTERVAL_MS = 120;
const PROGRESS_STEP_BYTES = 128 * 1024;
const GITHUB_USERCONTENT_SUFFIX = ".githubusercontent.com";

interface TargetSpec {
  target: string;
  archive: "tar.xz" | "zip";
  binName: string;
}

const TARGETS: Record<string, TargetSpec> = {
  "darwin-arm64": { target: "aarch64-apple-darwin", archive: "tar.xz", binName: "typst" },
  "darwin-x64": { target: "x86_64-apple-darwin", archive: "tar.xz", binName: "typst" },
  "linux-x64": { target: "x86_64-unknown-linux-musl", archive: "tar.xz", binName: "typst" },
  "linux-arm64": { target: "aarch64-unknown-linux-musl", archive: "tar.xz", binName: "typst" },
  "win32-x64": { target: "x86_64-pc-windows-msvc", archive: "zip", binName: "typst.exe" },
};

export function resolveReleaseTarget(platform: NodeJS.Platform, arch: string): TargetSpec {
  const key = `${platform}-${arch}`;
  const spec = TARGETS[key];
  if (!spec) {
    throw new TypstError("unsupported_platform", `Automatic binary installation is not supported on ${platform} (${arch}).`);
  }
  return spec;
}

/** 校验 GitHub Release API 与下载 URL：必须为 https、无自定义端口/凭据、且主机属于官方 GitHub 域名。 */
export function isAllowedReleaseUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" || parsed.port || parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === "github.com" ||
      host === "api.github.com" ||
      (host.length > GITHUB_USERCONTENT_SUFFIX.length && host.endsWith(GITHUB_USERCONTENT_SUFFIX))
    );
  } catch {
    return false;
  }
}

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  size?: number;
  digest?: string | null;
}

interface ReleaseResponse {
  tag_name?: string;
  assets?: ReleaseAsset[];
}

/** 选择与本机匹配的官方 release 资产，并校验下载 URL。 */
export function pickReleaseAsset(assets: ReleaseAsset[], spec: TargetSpec): { asset: ReleaseAsset; sha256: string | null } {
  const expected = `typst-${spec.target}.${spec.archive}`;
  const asset = assets.find((entry) => entry.name === expected);
  if (!asset) {
    throw new Error(`Official release does not contain ${expected}.`);
  }
  if (!isAllowedReleaseUrl(asset.browser_download_url)) {
    throw new Error(`Refusing untrusted download URL for ${expected}.`);
  }
  if (typeof asset.size === "number" && asset.size > MAX_EXTRACTED_BINARY_BYTES) {
    throw new Error(`Release archive ${expected} exceeds the maximum allowed size.`);
  }
  const digestMatch = typeof asset.digest === "string" ? /^sha256:([0-9a-f]{64})$/i.exec(asset.digest.trim()) : null;
  return { asset, sha256: digestMatch ? digestMatch[1]!.toLowerCase() : null };
}

function readUInt16LE(buf: Uint8Array, offset: number): number {
  return buf[offset]! | (buf[offset + 1]! << 8);
}

function readUInt32LE(buf: Uint8Array, offset: number): number {
  return (buf[offset]! | (buf[offset + 1]! << 8) | (buf[offset + 2]! << 16) | (buf[offset + 3]! << 24)) >>> 0;
}

/**
 * 纯 Node.js ZIP 单文件安全提取器：仅提取指定文件名的条目到内存（忽略任何目录前缀），
 * 彻底免疫路径穿越（Zip Slip），不依赖外部进程。
 */
export function extractSingleFileFromZip(zipBytes: Uint8Array, targetName: string): Uint8Array {
  const len = zipBytes.length;
  if (len < 22) throw new Error("Downloaded ZIP archive is too small.");

  // 从尾部向前搜索 End of Central Directory 签名 (0x06054b50)，校验注释长度恰好到达文件末尾。
  const minEocd = Math.max(0, len - 65_557);
  let eocdOffset = -1;
  for (let pos = len - 22; pos >= minEocd; pos--) {
    if (readUInt32LE(zipBytes, pos) === 0x06054b50 && pos + 22 + readUInt16LE(zipBytes, pos + 20) === len) {
      eocdOffset = pos;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("Downloaded ZIP archive is invalid (missing end of central directory).");

  const entryCount = readUInt16LE(zipBytes, eocdOffset + 10);
  const cdSize = readUInt32LE(zipBytes, eocdOffset + 12);
  const cdOffset = readUInt32LE(zipBytes, eocdOffset + 16);
  if (cdOffset + cdSize > eocdOffset) throw new Error("Downloaded ZIP central directory is out of bounds.");

  let cursor = cdOffset;
  const decoder = new TextDecoder("utf-8");
  for (let index = 0; index < entryCount; index++) {
    if (cursor + 46 > cdOffset + cdSize || readUInt32LE(zipBytes, cursor) !== 0x02014b50) {
      throw new Error("Downloaded ZIP central directory header is corrupted.");
    }
    const method = readUInt16LE(zipBytes, cursor + 10);
    const compressedSize = readUInt32LE(zipBytes, cursor + 20);
    const uncompressedSize = readUInt32LE(zipBytes, cursor + 24);
    const nameLen = readUInt16LE(zipBytes, cursor + 28);
    const extraLen = readUInt16LE(zipBytes, cursor + 30);
    const commentLen = readUInt16LE(zipBytes, cursor + 32);
    const localOffset = readUInt32LE(zipBytes, cursor + 42);
    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > cdOffset + cdSize) throw new Error("Downloaded ZIP entry name is out of bounds.");

    const name = decoder.decode(zipBytes.subarray(nameStart, nameEnd));
    const normalized = name.replace(/\\/g, "/");
    const base = basename(normalized);
    if (base === targetName && !normalized.endsWith("/")) {
      if (uncompressedSize > MAX_EXTRACTED_BINARY_BYTES) {
        throw new Error(`Archive entry ${targetName} exceeds the maximum allowed size.`);
      }
      if (localOffset + 30 > len || readUInt32LE(zipBytes, localOffset) !== 0x04034b50) {
        throw new Error(`Downloaded ZIP local header for ${targetName} is corrupted.`);
      }
      const localNameLen = readUInt16LE(zipBytes, localOffset + 26);
      const localExtraLen = readUInt16LE(zipBytes, localOffset + 28);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      const dataEnd = dataStart + compressedSize;
      if (dataEnd > len) throw new Error(`Downloaded ZIP payload for ${targetName} is truncated.`);

      const payload = zipBytes.subarray(dataStart, dataEnd);
      if (method === 0) {
        if (payload.length === 0) throw new Error(`Extracted ${targetName} is empty.`);
        return new Uint8Array(payload);
      }
      if (method === 8) {
        const inflated = new Uint8Array(inflateRawSync(payload, { maxOutputLength: MAX_EXTRACTED_BINARY_BYTES }));
        if (inflated.length === 0) throw new Error(`Extracted ${targetName} is empty.`);
        return inflated;
      }
      throw new Error(`Unsupported ZIP compression method (${method}) for ${targetName}.`);
    }

    cursor = nameEnd + extraLen + commentLen;
  }

  throw new Error(`Archive does not contain ${targetName}.`);
}

export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
}

export type RunCommandFn = (
  command: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal },
) => Promise<CommandResult>;

/** 严禁使用 shell 执行外部命令；支持超时保护与 AbortSignal 安全中止子进程。 */
export function runSafeCommand(
  command: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal },
): Promise<CommandResult> {
  return new Promise((resolve) => {
    if (options.signal?.aborted) {
      resolve({ code: null, stdout: "", stderr: "", timedOut: false, aborted: true });
      return;
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const append = (target: "stdout" | "stderr", chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      if (target === "stdout") stdout = (stdout + text).slice(-MAX_PM_OUTPUT_CHARS);
      else stderr = (stderr + text).slice(-MAX_PM_OUTPUT_CHARS);
    };

    const terminate = (child: ChildProcess) => {
      if (!child.pid) return;
      if (process.platform === "win32") {
        child.kill();
      } else {
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch {
          child.kill("SIGTERM");
        }
        killTimer ??= setTimeout(() => {
          try {
            process.kill(-child.pid!, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        }, 1_000);
        killTimer.unref?.();
      }
    };

    let child: ChildProcess;
    try {
      child = spawn(command, args, {
        env: options.env,
        stdio: ["ignore", "pipe", "pipe"],
        shell: false,
        windowsHide: true,
        detached: process.platform !== "win32",
      });
    } catch (error) {
      resolve({ code: null, stdout, stderr: error instanceof Error ? error.message : String(error), timedOut: false, aborted: false });
      return;
    }

    const finish = (code: number | null, extraError?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (killTimer) clearTimeout(killTimer);
      options.signal?.removeEventListener("abort", onAbort);
      if (extraError) append("stderr", extraError);
      resolve({ code, stdout, stderr, timedOut, aborted });
    };

    const onAbort = () => {
      aborted = true;
      terminate(child);
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    const timeout = setTimeout(() => {
      timedOut = true;
      terminate(child);
    }, options.timeoutMs);
    timeout.unref?.();

    child.stdout?.on("data", (chunk) => append("stdout", chunk));
    child.stderr?.on("data", (chunk) => append("stderr", chunk));
    child.once("error", (error) => finish(null, error.message));
    child.once("close", (code) => finish(code));
  });
}

function combineSignals(signals: Array<AbortSignal | undefined>): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const active = signals.filter((item): item is AbortSignal => !!item);
  const onAbort = () => controller.abort();
  for (const item of active) {
    if (item.aborted) {
      controller.abort();
      return { signal: controller.signal, cleanup: () => undefined };
    }
    item.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      for (const item of active) item.removeEventListener("abort", onAbort);
    },
  };
}

async function safeFetchWithSignal(url: string, init: RequestInit, fetchImpl: typeof fetch, signal: AbortSignal): Promise<Response> {
  if (!isAllowedReleaseUrl(url)) {
    throw new Error(`Refusing untrusted URL: ${url}`);
  }
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetchImpl(current, { ...init, redirect: "manual", signal });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (!location) throw new Error(`Redirect response (${response.status}) missing Location header.`);
      const nextUrl = new URL(location, current).href;
      if (!isAllowedReleaseUrl(nextUrl)) {
        throw new Error(`Refusing redirect to untrusted URL: ${nextUrl}`);
      }
      current = nextUrl;
      continue;
    }
    return response;
  }
  throw new Error("Too many redirects while downloading Typst.");
}

/**
 * 纵深校验 `tar -tJf` 条目列表：拒绝空列表、绝对路径、反斜杠、盘符、`..` 路径穿越、控制字符或前导 `-` 选项，
 * 并精确定位唯一的常规文件目标条目（而非整包盲目解包）。
 */
export function selectSafeTarEntry(listOutput: string, binName: string): string {
  const rawEntries = listOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!rawEntries.length) {
    throw new Error("Archive is empty.");
  }

  const hasControlChar = (text: string) => {
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code <= 0x1f || code === 0x7f) return true;
    }
    return false;
  };

  let matched: string | null = null;
  for (const raw of rawEntries) {
    if (hasControlChar(raw)) {
      throw new Error("Archive contains an entry with invalid control characters.");
    }
    const cleaned = raw.replace(/^\.\//, "");
    if (!cleaned || cleaned === ".") continue;
    if (cleaned.startsWith("-")) {
      throw new Error(`Archive contains unsafe option-like entry: ${raw}`);
    }
    if (cleaned.startsWith("/") || cleaned.startsWith("\\") || cleaned.includes("\\") || /^[A-Za-z]:/.test(cleaned)) {
      throw new Error(`Archive contains unsafe absolute or backslash entry: ${raw}`);
    }
    const segments = cleaned.split("/");
    if (segments.some((part) => part === "..")) {
      throw new Error(`Archive contains unsafe path traversal entry: ${raw}`);
    }
    if (cleaned.endsWith("/")) continue;
    if (segments.at(-1) === binName) {
      if (matched) throw new Error(`Archive contains multiple ${binName} entries.`);
      matched = cleaned;
    }
  }

  if (!matched) {
    throw new Error(`Archive does not contain ${binName}.`);
  }
  return matched;
}

export async function extractTarXz(archivePath: string, extractDir: string, binName: string, env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<Uint8Array> {
  // 先检查归档条目列表，拒绝路径穿越/绝对路径/反斜杠等危险条目，再只提取已校验的目标条目。
  const listResult = await runSafeCommand("tar", ["-tJf", archivePath], {
    env,
    timeoutMs: 30_000,
    signal,
  });
  if (listResult.aborted) throw new InstallCancelledError();
  if (listResult.timedOut) throw new Error("Inspecting the Typst archive timed out.");
  if (listResult.code !== 0) {
    throw new Error(`Failed to inspect archive: ${(listResult.stderr || listResult.stdout).trim().slice(0, 300) || `exit code ${listResult.code}`}`);
  }
  const targetEntry = selectSafeTarEntry(listResult.stdout, binName);

  const result = await runSafeCommand("tar", ["-xJf", archivePath, "-C", extractDir, "--", targetEntry], {
    env,
    timeoutMs: 60_000,
    signal,
  });
  if (result.aborted) throw new InstallCancelledError();
  if (result.timedOut) throw new Error("Extracting the Typst archive timed out.");
  if (result.code !== 0) throw new Error(`Failed to extract archive: ${(result.stderr || result.stdout).trim().slice(0, 300) || `exit code ${result.code}`}`);

  const found = await findRegularFile(extractDir, binName, 3);
  if (!found) throw new Error(`Extracted archive does not contain ${binName}.`);
  const info = await lstat(found);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Extracted ${binName} is not a regular file.`);
  if (info.size <= 0 || info.size > MAX_EXTRACTED_BINARY_BYTES) throw new Error(`Extracted ${binName} has an invalid size (${info.size} bytes).`);
  return new Uint8Array(await readFile(found));
}

async function findRegularFile(dir: string, targetName: string, depth: number): Promise<string | null> {
  if (depth < 0) return null;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isFile() && entry.name === targetName) return full;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const hit = await findRegularFile(join(dir, entry.name), targetName, depth - 1);
      if (hit) return hit;
    }
  }
  return null;
}

function isPlatformAbsolute(path: string, platform: NodeJS.Platform): boolean {
  if (!path) return false;
  if (platform === "win32") return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\") || isAbsolute(path);
  return path.startsWith("/");
}

export function defaultInstallDir(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string | null {
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || env.LocalAppData || (isPlatformAbsolute(home, platform) ? join(home, "AppData", "Local") : "");
    return local && isPlatformAbsolute(local, platform) ? join(local, "Programs", "typst") : null;
  }
  return isPlatformAbsolute(home, platform) ? join(home, ".local", "bin") : null;
}

function expandHome(path: string | null, home: string, platform: NodeJS.Platform): string | null {
  if (!path) return null;
  if (path === "~") return isPlatformAbsolute(home, platform) ? home : null;
  if (path.startsWith(`~${sep}`) || path.startsWith("~/") || path.startsWith("~\\")) {
    return isPlatformAbsolute(home, platform) ? join(home, path.slice(2)) : null;
  }
  return path;
}

function isDirectlyExecutable(path: string): boolean {
  // Node 20.12.2+/24 在 Windows 上禁止 shell:false 执行 .cmd/.bat（CVE-2024-27980 -> EINVAL），绝不开启 shell:true。
  return !/\.(cmd|bat)$/i.test(path);
}

function findToolPath(facts: HostFacts, name: string, home: string, platform: NodeJS.Platform): string | null {
  const raw = facts.tools.find((tool) => tool.name === name && tool.path)?.path ?? null;
  const resolved = expandHome(raw, home, platform);
  return resolved && isDirectlyExecutable(resolved) ? resolved : null;
}

function isHomebrewPath(path: string | undefined): boolean {
  return !!path && /(\/homebrew\/|\/linuxbrew\/)/i.test(path);
}

async function isManagedByHomebrew(toolchain: Toolchain, brewCommand: string): Promise<boolean> {
  if (toolchain.state === "missing") return true;
  if (toolchain.state === "too_old" && toolchain.path) {
    if (isHomebrewPath(toolchain.path)) return true;
    const realTypst = await realpath(toolchain.path).catch(() => null);
    if (realTypst && /\/Cellar\//i.test(realTypst)) return true;
    const realBrew = await realpath(brewCommand).catch(() => null);
    if (realTypst && realBrew && dirname(realTypst) === dirname(realBrew)) return true;
  }
  return toolchain.state === "error";
}

export interface PackageManagerPlan {
  method: Exclude<InstallMethod, "binary">;
  command: string;
  args: string[];
  envPatch: Record<string, string>;
  label: string;
}

/** 选择免 sudo、非交互的本机包管理器安装方案；没有合适方案时返回 null（直接走官方预编译二进制）。 */
export async function planPackageManager(
  facts: HostFacts | null,
  toolchain: Toolchain,
  home = "",
  platform: NodeJS.Platform = facts?.os === "windows" ? "win32" : process.platform,
): Promise<PackageManagerPlan | null> {
  if (!facts) return null;

  if (facts.os === "macos") {
    const brew = findToolPath(facts, "Homebrew", home, platform);
    if (brew) {
      const canUpgrade = toolchain.state === "too_old" && (await isManagedByHomebrew(toolchain, brew));
      // 只有尚未安装、损坏，或当前已装版本本身是 Homebrew 管理时才走 brew；否则直接下载官方预编译二进制避免 brew 报错绕路。
      if (toolchain.state === "missing" || canUpgrade || toolchain.state === "error") {
        return {
          method: "brew",
          command: brew,
          args: canUpgrade ? ["upgrade", "typst"] : ["install", "typst"],
          envPatch: {
            HOMEBREW_NO_AUTO_UPDATE: "1",
            HOMEBREW_NO_INSTALL_CLEANUP: "1",
            NONINTERACTIVE: "1",
          },
          label: "Homebrew",
        };
      }
    }
    return null;
  }

  if (facts.os === "windows" && toolchain.state === "missing") {
    const winget = findToolPath(facts, "winget", home, platform);
    if (winget) {
      return {
        method: "winget",
        command: winget,
        args: ["install", "--id", "Typst.Typst", "-e", "--accept-package-agreements", "--accept-source-agreements", "--disable-interactivity"],
        envPatch: {},
        label: "winget",
      };
    }
    const scoop = findToolPath(facts, "Scoop", home, platform);
    if (scoop) {
      return {
        method: "scoop",
        command: scoop,
        args: ["install", "typst"],
        envPatch: {},
        label: "Scoop",
      };
    }
  }

  return null;
}

async function readJsonWithLimit(response: Response, maxBytes: number, signal: AbortSignal): Promise<ReleaseResponse> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("GitHub Releases API response exceeds size limit.");
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text) > maxBytes) throw new Error("GitHub Releases API response exceeds size limit.");
    return JSON.parse(text) as ReleaseResponse;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (signal.aborted) {
        await reader.cancel().catch(() => undefined);
        throw new Error("GitHub Releases request aborted.");
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error("GitHub Releases API response exceeds size limit.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder("utf-8").decode(combined)) as ReleaseResponse;
}

async function writeBinaryAtomically(bytes: Uint8Array, targetDirs: string[], binName: string, platform: NodeJS.Platform): Promise<string> {
  const errors: string[] = [];
  for (const dir of targetDirs) {
    if (!dir) continue;
    const tempFile = join(dir, `.${binName}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`);
    const finalFile = join(dir, binName);
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(tempFile, bytes, { mode: 0o755 });
      if (platform !== "win32") await chmod(tempFile, 0o755);
      await rename(tempFile, finalFile);
      return finalFile;
    } catch (error) {
      await rm(tempFile, { force: true }).catch(() => undefined);
      errors.push(`${dir}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  throw new Error(`Could not write Typst binary: ${errors.join("; ")}`);
}

export class InstallCancelledError extends Error {
  constructor() {
    super("Installation cancelled.");
    this.name = "InstallCancelledError";
  }
}

export interface InstallerDeps {
  facts: () => HostFacts | null;
  toolchain: () => Toolchain;
  platform?: NodeJS.Platform;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
  dataDir?: string | null;
  fetchImpl?: typeof fetch;
  runCommand?: RunCommandFn;
  extractTarXz?: typeof extractTarXz;
  writeBinary?: typeof writeBinaryAtomically;
  onProgress?: (patch: Partial<InstallProgress>) => void;
  signal?: AbortSignal;
  log?: (line: string) => void;
}

export interface InstallOutcome {
  method: InstallMethod;
  installedPath?: string;
  fallbackReason?: string;
}

function friendlyFetchError(error: unknown, timedOut: boolean, aborted: boolean): string {
  if (aborted && !timedOut) throw new InstallCancelledError();
  if (timedOut || (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"))) {
    return "Network request to GitHub timed out. Check your internet connection or proxy, or install Typst manually.";
  }
  const message = error instanceof Error ? error.message : String(error);
  return `Could not reach GitHub Releases (${message}). Check your network or proxy, or install Typst manually.`;
}

async function downloadToBuffer(
  url: string,
  fetchImpl: typeof fetch,
  outerSignal: AbortSignal | undefined,
  onBytes: (downloaded: number, total?: number) => void,
): Promise<Uint8Array> {
  const timeoutSignal = AbortSignal.timeout(LIMITS.installDownloadTimeoutMs);
  const { signal, cleanup } = combineSignals([timeoutSignal, outerSignal]);
  try {
    const response = await safeFetchWithSignal(
      url,
      { headers: { "User-Agent": "zcode-typst-workbench" } },
      fetchImpl,
      signal,
    );
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Download failed with HTTP ${response.status} ${response.statusText}`.trim());
    }
    const contentLength = Number(response.headers.get("content-length"));
    const totalBytes = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : undefined;
    if (totalBytes && totalBytes > MAX_EXTRACTED_BINARY_BYTES) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("Downloaded archive exceeds the maximum allowed size.");
    }

    if (!response.body) {
      const arrayBuf = await response.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      onBytes(bytes.length, totalBytes ?? bytes.length);
      return bytes;
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    let lastEmitAt = 0;
    let lastEmitBytes = 0;
    onBytes(0, totalBytes);

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (signal.aborted) {
          await reader.cancel().catch(() => undefined);
          if (outerSignal?.aborted) throw new InstallCancelledError();
          throw new Error("Download timed out while receiving Typst archive.");
        }
        received += value.byteLength;
        if (received > MAX_EXTRACTED_BINARY_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new Error("Downloaded archive exceeds the maximum allowed size.");
        }
        chunks.push(value);
        const now = Date.now();
        if (now - lastEmitAt >= PROGRESS_INTERVAL_MS || received - lastEmitBytes >= PROGRESS_STEP_BYTES) {
          lastEmitAt = now;
          lastEmitBytes = received;
          onBytes(received, totalBytes);
        }
      }
    } finally {
      reader.releaseLock();
    }

    if (received === 0) throw new Error("Downloaded file is empty.");
    onBytes(received, totalBytes);
    const combined = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return combined;
  } catch (error) {
    if (error instanceof InstallCancelledError) throw error;
    if (timeoutSignal.aborted && !outerSignal?.aborted) {
      throw new Error("Download of Typst archive timed out. Check your network connection or proxy.");
    }
    throw error;
  } finally {
    cleanup();
  }
}

async function installFromOfficialBinary(deps: Required<Pick<InstallerDeps, "platform" | "arch" | "env" | "fetchImpl" | "runCommand" | "extractTarXz" | "writeBinary">> & {
  home: string;
  dataDir: string | null;
  signal?: AbortSignal;
  onProgress: (patch: Partial<InstallProgress>) => void;
  fallbackReason?: string;
  startedAt: number;
}): Promise<InstallOutcome> {
  const spec = resolveReleaseTarget(deps.platform, deps.arch);
  const { signal, onProgress } = deps;

  if (signal?.aborted) throw new InstallCancelledError();

  let release: ReleaseResponse;
  const apiTimeout = AbortSignal.timeout(LIMITS.installApiTimeoutMs);
  const { signal: apiSignal, cleanup: cleanupApiSignal } = combineSignals([apiTimeout, signal]);
  try {
    const releaseResp = await safeFetchWithSignal(
      GITHUB_RELEASES_API,
      { headers: { "User-Agent": "zcode-typst-workbench", Accept: "application/vnd.github+json" } },
      deps.fetchImpl,
      apiSignal,
    );
    if (!releaseResp.ok) {
      await releaseResp.body?.cancel().catch(() => undefined);
      if (releaseResp.status === 403 || releaseResp.status === 429) {
        throw new Error(`GitHub Releases API rate limit reached (HTTP ${releaseResp.status}). Try again later or install Typst manually.`);
      }
      throw new Error(`GitHub Releases API returned HTTP ${releaseResp.status} ${releaseResp.statusText}`.trim());
    }
    release = await readJsonWithLimit(releaseResp, MAX_API_RESPONSE_BYTES, apiSignal);
  } catch (error) {
    if (error instanceof InstallCancelledError) throw error;
    if (signal?.aborted) throw new InstallCancelledError();
    if (apiTimeout.aborted || (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError"))) {
      throw new Error("Request to GitHub Releases API timed out. Check your network connection or proxy.");
    }
    throw new Error(friendlyFetchError(error, false, false));
  } finally {
    cleanupApiSignal();
  }

  if (signal?.aborted) throw new InstallCancelledError();
  const { asset, sha256 } = pickReleaseAsset(release.assets ?? [], spec);

  let archiveBytes: Uint8Array;
  try {
    archiveBytes = await downloadToBuffer(asset.browser_download_url, deps.fetchImpl, signal, (downloadedBytes, totalBytes) => {
      onProgress({
        phase: "downloading",
        method: "binary",
        startedAt: deps.startedAt,
        updatedAt: Date.now(),
        downloadedBytes,
        totalBytes: totalBytes ?? (asset.size && asset.size > 0 ? asset.size : undefined),
        fallbackReason: deps.fallbackReason,
      });
    });
  } catch (error) {
    if (error instanceof InstallCancelledError) throw error;
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      throw new Error(friendlyFetchError(error, !signal?.aborted, !!signal?.aborted));
    }
    throw error;
  }

  if (signal?.aborted) throw new InstallCancelledError();

  if (sha256) {
    const actual = createHash("sha256").update(archiveBytes).digest("hex");
    if (actual !== sha256) {
      throw new Error("Downloaded Typst archive failed SHA-256 checksum verification.");
    }
  }

  onProgress({
    phase: "extracting",
    method: "binary",
    startedAt: deps.startedAt,
    updatedAt: Date.now(),
    fallbackReason: deps.fallbackReason,
  });

  let binaryBytes: Uint8Array;
  if (spec.archive === "zip") {
    binaryBytes = extractSingleFileFromZip(archiveBytes, spec.binName);
  } else {
    const workDir = await mkdtemp(join(tmpdir(), "typst-install-"));
    try {
      const archivePath = join(workDir, asset.name);
      const extractDir = join(workDir, "extract");
      await mkdir(extractDir, { recursive: true });
      await writeFile(archivePath, archiveBytes);
      binaryBytes = await deps.extractTarXz(archivePath, extractDir, spec.binName, deps.env, signal);
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  if (signal?.aborted) throw new InstallCancelledError();

  const candidateDirs: string[] = [];
  const primaryDir = defaultInstallDir(deps.platform, deps.env, deps.home);
  if (primaryDir) candidateDirs.push(primaryDir);
  if (deps.dataDir) candidateDirs.push(join(deps.dataDir, "bin"));
  const installedPath = await deps.writeBinary(binaryBytes, candidateDirs, spec.binName, deps.platform);
  return { method: "binary", installedPath, fallbackReason: deps.fallbackReason };
}

/** 不依赖大模型的本机 Typst 一键自装：优先本机免 sudo 包管理器，失败或不可用时自动回退官方 GitHub 预编译二进制。 */
export async function installTypst(options: InstallerDeps): Promise<InstallOutcome> {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const env = options.env ?? process.env;
  const home = options.home ?? env.HOME ?? env.USERPROFILE ?? homedir();
  const dataDir = options.dataDir ?? null;
  const fetchImpl = options.fetchImpl ?? fetch;
  const runCommand = options.runCommand ?? runSafeCommand;
  const extractTarXzImpl = options.extractTarXz ?? extractTarXz;
  const writeBinaryImpl = options.writeBinary ?? writeBinaryAtomically;
  const onProgress = options.onProgress ?? (() => undefined);
  const log = options.log ?? (() => undefined);
  const startedAt = Date.now();

  const normalizedDeps = {
    platform,
    arch,
    env,
    home,
    dataDir,
    fetchImpl,
    runCommand,
    extractTarXz: extractTarXzImpl,
    writeBinary: writeBinaryImpl,
    signal: options.signal,
    onProgress,
    startedAt,
  };

  if (options.signal?.aborted) throw new InstallCancelledError();

  // 先确认平台是否支持官方预编译二进制，避免在不支持架构上白等。
  resolveReleaseTarget(platform, arch);

  const facts = options.facts();
  const toolchain = options.toolchain();
  const pmPlan = await planPackageManager(facts, toolchain, home, platform);
  let fallbackReason: string | undefined;

  if (pmPlan) {
    onProgress({
      phase: "package_manager",
      method: pmPlan.method,
      startedAt,
      updatedAt: Date.now(),
      error: undefined,
      fallbackReason: undefined,
    });
    log(`installing typst via ${pmPlan.label}: ${pmPlan.command} ${pmPlan.args.join(" ")}`);
    const result = await runCommand(pmPlan.command, pmPlan.args, {
      env: { ...env, ...pmPlan.envPatch },
      timeoutMs: LIMITS.installPmTimeoutMs,
      signal: options.signal,
    });
    if (result.aborted || options.signal?.aborted) throw new InstallCancelledError();
    if (result.code === 0 && !result.timedOut) {
      return { method: pmPlan.method };
    }
    const detail = result.timedOut
      ? `${pmPlan.label} timed out`
      : (result.stderr || result.stdout).trim().split(/\r?\n/).filter(Boolean).slice(-2).join(" ") || `exit code ${result.code}`;
    fallbackReason = `${pmPlan.label} failed (${detail.slice(0, 180)}); falling back to official GitHub release binary.`;
    log(fallbackReason);
  }

  return await installFromOfficialBinary({ ...normalizedDeps, fallbackReason });
}
