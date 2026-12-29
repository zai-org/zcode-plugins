import { spawn } from "node:child_process";
import { access, constants, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, parse } from "node:path";
import { MIN_TYPST, type Toolchain } from "#t/contract.ts";

export type Version = [number, number, number];

/** "typst 0.14.2 (unknown hash)" → [0, 14, 2]。 */
export function parseVersion(text: string): Version | null {
  const match = /(?:^|\s)typst\s+v?(\d+)\.(\d+)\.(\d+)/i.exec(text) ?? /(\d+)\.(\d+)\.(\d+)/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export function compareVersion(a: Version, b: Version): number {
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index]! - b[index]!;
  return 0;
}

export const versionText = (version: Version) => version.join(".");

/** 至少 major.minor.patch。 */
export function atLeast(version: string | undefined, required: Version): boolean {
  const parsed = version ? parseVersion(version) : null;
  return !!parsed && compareVersion(parsed, required) >= 0;
}

function envValue(env: NodeJS.ProcessEnv, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = env[key];
    if (value) return value;
  }
  return undefined;
}

/** 平台感知的绝对路径校验（供跨平台单测和运行时共用）。 */
export function isPlatformAbsolute(path: string, platform: NodeJS.Platform): boolean {
  if (!path) return false;
  if (platform === "win32") return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\") || isAbsolute(path);
  return path.startsWith("/");
}

/** 规范化家目录（去掉末尾多余分隔符，避免 ~ 缩写失效；仅接受绝对路径）。 */
function normalizeHome(home: string, platform: NodeJS.Platform = process.platform): string {
  const trimmed = home.trim();
  if (!isPlatformAbsolute(trimmed, platform)) return "";
  const parsed = parse(trimmed);
  if (trimmed === parsed.root) return trimmed;
  return trimmed.replace(/[\\/]+$/, "");
}

/** 去除 PATH 条目可能带有的首尾双引号（Windows 常见），并过滤空项。 */
function parsePathEntries(raw: string): string[] {
  return raw
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);
}

/** macOS 与 Windows 的图形界面程序常拿不到完整的 shell PATH；按常见安装位置补找。仅拼接绝对路径，避免污染工作区。 */
export function commonDirs(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string[] {
  const safeHome = normalizeHome(home, platform);
  if (platform === "win32") {
    const local = envValue(env, "LOCALAPPDATA", "LocalAppData") ?? (safeHome ? join(safeHome, "AppData", "Local") : "");
    const programFiles = envValue(env, "ProgramFiles", "PROGRAMFILES") ?? "C:\\Program Files";
    const programData = envValue(env, "ProgramData", "PROGRAMDATA") ?? "C:\\ProgramData";
    return [
      ...(local && isPlatformAbsolute(local, platform) ? [join(local, "Microsoft", "WinGet", "Links"), join(local, "Programs", "typst")] : []),
      ...(safeHome ? [join(safeHome, ".cargo", "bin"), join(safeHome, ".local", "bin"), join(safeHome, "scoop", "shims")] : []),
      ...(isPlatformAbsolute(programFiles, platform) ? [join(programFiles, "Typst")] : []),
      ...(isPlatformAbsolute(programData, platform) ? [join(programData, "chocolatey", "bin")] : []),
    ];
  }
  return [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    ...(safeHome
      ? [
          join(safeHome, ".cargo", "bin"),
          join(safeHome, ".local", "bin"),
          join(safeHome, "bin"),
          join(safeHome, ".linuxbrew", "bin"),
          join(safeHome, ".local", "share", "mise", "shims"),
          join(safeHome, ".asdf", "shims"),
          join(safeHome, ".nix-profile", "bin"),
        ]
      : []),
    "/home/linuxbrew/.linuxbrew/bin",
    "/run/current-system/sw/bin",
    "/nix/var/nix/profiles/default/bin",
    "/snap/bin",
    "/usr/bin",
  ];
}

/** 额外动态目录：Windows WinGet Packages 下的 Typst.Typst_* 目录，以及插件数据目录的 bin/。 */
export async function extraTypstDirs(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  home: string,
  dataDir?: string | null,
): Promise<string[]> {
  const safeHome = normalizeHome(home, platform);
  const dirs: string[] = [];
  if (platform === "win32") {
    const local = envValue(env, "LOCALAPPDATA", "LocalAppData") ?? (safeHome ? join(safeHome, "AppData", "Local") : "");
    if (local && isPlatformAbsolute(local, platform)) {
      const packagesDir = join(local, "Microsoft", "WinGet", "Packages");
      const entries = await readdir(packagesDir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (!entry.isDirectory() || !/^Typst\.Typst_/i.test(entry.name)) continue;
        const pkgDir = join(packagesDir, entry.name);
        dirs.push(pkgDir, join(pkgDir, "bin"));
        const subDirs = await readdir(pkgDir, { withFileTypes: true }).catch(() => []);
        for (const sub of subDirs) {
          if (sub.isDirectory()) dirs.push(join(pkgDir, sub.name));
        }
      }
    }
  }
  if (dataDir) dirs.push(join(dataDir, "bin"));
  return dirs;
}

/** 设置页显示的查找位置：与本机最相关的在前（Homebrew / WinGet、cargo、~/.local/bin），家目录缩写为 ~。 */
export function searchedDirs(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string, arch: string = process.arch): string[] {
  const safeHome = normalizeHome(home, platform);
  const dirs = commonDirs(platform, env, safeHome);
  const first =
    platform === "win32"
      ? [
          ...(dirs[0] ? [dirs[0]] : []),
          ...(safeHome ? [join(safeHome, ".cargo", "bin"), join(safeHome, ".local", "bin")] : []),
        ]
      : platform === "darwin"
        ? [
            arch === "arm64" ? "/opt/homebrew/bin" : "/usr/local/bin",
            ...(safeHome ? [join(safeHome, ".cargo", "bin"), join(safeHome, ".local", "bin")] : []),
          ]
        : safeHome
          ? [join(safeHome, ".cargo", "bin"), join(safeHome, ".local", "bin")]
          : [];
  const ordered = [...new Set([...first, ...dirs])];
  return ordered.map((dir) => {
    if (!safeHome) return dir;
    if (dir.startsWith(`${safeHome}/`) || dir.startsWith(`${safeHome}\\`)) return `~${dir.slice(safeHome.length)}`;
    return dir;
  });
}

async function executable(path: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    const info = await stat(path);
    if (!info.isFile()) return false;
    await access(path, platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export function run(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let child;
    try {
      child = spawn(command, args, { cwd: options.cwd, env: options.env ?? process.env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (error) {
      resolve({ code: null, stdout, stderr: error instanceof Error ? error.message : String(error), timedOut });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, options.timeoutMs ?? 10_000);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => (stderr += error.message));
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

/** 在用户的登录 shell 中查找（版本管理器如 mise、asdf 往往只在 shell 配置里加入 PATH）。 */
async function fromShell(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): Promise<string | null> {
  const shell = env.SHELL;
  if (!shell || platform === "win32") return null;
  for (const flags of ["-lc", "-ilc"]) {
    const result = await run(shell, [flags, "command -v typst"], { env, timeoutMs: 4_000 });
    const line = result.stdout
      .split(/\r?\n/)
      .map((entry) => entry.trim())
      .reverse()
      .find((entry) => isAbsolute(entry));
    if (line && (await executable(line, platform))) return line;
  }
  return null;
}

export interface LocateOptions {
  /** 插件设置 typstPath。 */
  setting?: string;
  env?: NodeJS.ProcessEnv;
  home?: string;
  platform?: NodeJS.Platform;
  /** 插件私有数据目录（用于探测回退安装到 dataDir/bin 的 typst）。 */
  dataDir?: string | null;
  /** 是否尝试登录 shell（测试中关闭）。 */
  shell?: boolean;
  /** 替换常见安装位置（测试用）。 */
  common?: string[];
}

/** 查找 typst：设置 → PATH → 常见安装位置 → WinGet Packages / 插件数据目录 → 登录 shell；优先采用满足 MIN_TYPST 的候选。 */
export async function locateTypst(options: LocateOptions = {}): Promise<Toolchain> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = normalizeHome(options.home ?? envValue(env, "HOME", "USERPROFILE") ?? homedir(), platform);
  // Windows 上不探测 .cmd（Node 20.12.2+/24 在 shell:false 下 spawn .cmd 抛出 EINVAL），仅接受可执行文件。
  const names = platform === "win32" ? ["typst.exe", "typst"] : ["typst"];
  const seen = new Set<string>();
  const seenKey = (path: string) => (platform === "win32" ? path.toLowerCase() : path);

  if (options.setting) {
    if (!(await executable(options.setting, platform)))
      return { state: "error", path: options.setting, source: "setting", error: `The Typst path in the plugin settings (${options.setting}) is not an executable file.` };
    return await probeCandidate(options.setting, "setting", env);
  }

  const collect = async (dirs: string[], source: Toolchain["source"]): Promise<Array<{ path: string; source: Toolchain["source"] }>> => {
    const candidates: Array<{ path: string; source: Toolchain["source"] }> = [];
    for (const dir of dirs) {
      if (!dir || !isAbsolute(dir)) continue;
      for (const name of names) {
        const path = join(dir, name);
        const key = seenKey(path);
        if (seen.has(key)) continue;
        if (await executable(path, platform)) {
          seen.add(key);
          candidates.push({ path, source });
        }
      }
    }
    return candidates;
  };

  const batches: Array<{ dirs: string[]; source: Toolchain["source"] }> = [
    { dirs: parsePathEntries(envValue(env, "PATH", "Path") ?? ""), source: "path" },
    { dirs: options.common ?? commonDirs(platform, env, home), source: "common" },
  ];
  if (!options.common) {
    batches.push({ dirs: await extraTypstDirs(platform, env, home, options.dataDir), source: "common" });
  } else if (options.dataDir && !options.common.some((dir) => dir === join(options.dataDir!, "bin"))) {
    batches.push({ dirs: [join(options.dataDir, "bin")], source: "common" });
  }

  let firstTooOld: Toolchain | null = null;
  let firstBroken: Toolchain | null = null;
  let foundAny = false;

  const tryBatch = async (candidates: Array<{ path: string; source: Toolchain["source"] }>): Promise<Toolchain | null> => {
    for (const candidate of candidates) {
      foundAny = true;
      const probed = await probeCandidate(candidate.path, candidate.source, env);
      if (probed.state === "ready") return probed;
      if (probed.state === "too_old" && !firstTooOld) firstTooOld = probed;
      else if (probed.state === "error" && !firstBroken) firstBroken = probed;
    }
    return null;
  };

  for (const batch of batches) {
    const ready = await tryBatch(await collect(batch.dirs, batch.source));
    if (ready) return ready;
  }

  if (options.shell !== false) {
    const path = await fromShell(env, platform);
    if (path && !seen.has(path)) {
      seen.add(path);
      const ready = await tryBatch([{ path, source: "shell" }]);
      if (ready) return ready;
    }
  }

  if (!foundAny) return { state: "missing" };
  return firstTooOld ?? firstBroken ?? { state: "missing" };
}

async function probeCandidate(path: string, source: Toolchain["source"], env: NodeJS.ProcessEnv): Promise<Toolchain> {
  const result = await run(path, ["--version"], { env, timeoutMs: 10_000 });
  const version = parseVersion(`${result.stdout}\n${result.stderr}`);
  if (result.code !== 0 || !version)
    return {
      state: "error",
      path,
      source,
      error: `\`${path} --version\` failed: ${(result.stderr || result.stdout).trim().slice(0, 300) || `exit code ${result.code}`}`,
    };
  if (compareVersion(version, MIN_TYPST) < 0)
    return { state: "too_old", path, source, version: versionText(version), error: `Typst ${versionText(version)} is older than ${versionText(MIN_TYPST)}.` };
  return { state: "ready", path, source, version: versionText(version) };
}
