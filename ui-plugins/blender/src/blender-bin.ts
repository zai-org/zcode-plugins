import { access, readdir } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { BlenderViewerError } from "#blender/contract.ts";

export interface BlenderLookupOptions {
  configuredPath?: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homeDir?: string;
}

async function isExecutable(candidate: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    await access(candidate, platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function windowsCandidates(env: NodeJS.ProcessEnv): Promise<string[]> {
  const roots = [env.ProgramFiles, env["ProgramFiles(x86)"]].filter(
    (entry): entry is string => Boolean(entry && entry.trim()),
  );
  const found: string[] = [];
  for (const root of roots) {
    const base = join(root, "Blender Foundation");
    try {
      const entries = await readdir(base, { withFileTypes: true });
      const dirs = entries
        .filter((entry) => entry.isDirectory() && /^Blender/i.test(entry.name))
        .map((entry) => entry.name)
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const dir of dirs) found.push(join(base, dir, "blender.exe"));
    } catch {
      // Directory not present on this machine.
    }
  }
  return found;
}

export async function findBlenderBinary(options: BlenderLookupOptions = {}): Promise<string | null> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.homeDir ?? homedir();
  const configured = (options.configuredPath ?? env.ZCODE_BLENDER_PATH ?? "").trim();

  if (configured) {
    if (await isExecutable(configured, platform)) return configured;
    throw new BlenderViewerError(
      "blender_not_found",
      `Configured Blender executable was not found or is not executable: ${configured}`,
    );
  }

  const candidates: string[] = [];
  const pathEnv = env.PATH ?? "";
  const binNames = platform === "win32" ? ["blender.exe", "blender"] : ["blender"];
  for (const dir of pathEnv.split(delimiter).filter(Boolean)) {
    for (const bin of binNames) candidates.push(join(dir, bin));
  }

  if (platform === "darwin") {
    candidates.push(
      "/Applications/Blender.app/Contents/MacOS/Blender",
      join(home, "Applications/Blender.app/Contents/MacOS/Blender"),
      "/opt/homebrew/bin/blender",
      "/usr/local/bin/blender",
    );
  } else if (platform === "win32") {
    candidates.push(...(await windowsCandidates(env)));
  } else {
    candidates.push("/usr/bin/blender", "/usr/local/bin/blender", "/snap/bin/blender");
  }

  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (await isExecutable(candidate, platform)) return candidate;
  }
  return null;
}
