import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, isAbsolute, relative, resolve, sep } from "node:path";
import { resolveGit, SESSION_STATE_DIRS } from "./git.ts";
import { DASHBOARD_FILE } from "./ledger.ts";

export function attempt(
  cwd: string,
  action: "save" | "restore",
  label: string,
  paths: string[],
) {
  if (
    !/^[a-zA-Z0-9_-]{1,80}$/.test(label ?? "") ||
    !(
      (action === "save" && paths.length) ||
      (action === "restore" && !paths.length)
    )
  )
    throw new Error("Usage: attempt.ts save LABEL FILE... | restore LABEL");

  const git = resolveGit();
  const env = { ...process.env, GIT_LITERAL_PATHSPECS: "1" };
  const run = (args: string[]) =>
    execFileSync(git, args, { cwd, env, maxBuffer: 32 * 1024 * 1024 });
  const patch = join(cwd, ".auto", "attempts", label + ".patch");
  if (action === "restore") {
    const prefix = run(["rev-parse", "--show-prefix"]).toString().trimEnd();
    const root = run(["rev-parse", "--show-toplevel"]).toString().trimEnd();
    const apply = (options: string[]) =>
      execFileSync(
        git,
        [
          "apply",
          "--whitespace=nowarn",
          ...options,
          ...(prefix ? ["--directory=" + prefix] : []),
          patch,
        ],
        { cwd: root },
      );
    apply(["--check"]);
    apply([]);
    return "Restored " + label + " to the working tree";
  }
  const files = paths.map((path) => {
    const file = relative(cwd, resolve(cwd, path)).replaceAll(sep, "/");
    const parts = file.toLowerCase().split("/");
    if (
      !file ||
      isAbsolute(file) ||
      parts.includes("..") ||
      parts.some((p) =>
        [...SESSION_STATE_DIRS, ".git", DASHBOARD_FILE].includes(p),
      ) ||
      (existsSync(join(cwd, file)) && !lstatSync(join(cwd, file)).isFile())
    )
      throw new Error("Expected an individual research file: " + path);
    const entry = run(["ls-tree", "-z", "HEAD", "--", file]).toString();
    if (entry && !entry.startsWith("100"))
      throw new Error("Expected regular file: " + path);
    return file;
  });
  const temp = mkdtempSync(join(tmpdir(), "attempt-"));
  try {
    Object.assign(env, { GIT_INDEX_FILE: join(temp, "index") });
    run(["read-tree", "HEAD"]);
    run(["add", "-A", "--", ...files]);
    const diff = run([
      "diff",
      "--cached",
      "--binary",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      "--relative",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "HEAD",
      "--",
      ...files,
    ]);
    if (!diff.length) throw new Error("No changes to save");
    mkdirSync(join(cwd, ".auto", "attempts"), { recursive: true });
    writeFileSync(patch, diff, { flag: "wx", mode: 0o600 });
    return "Saved " + label + " under .auto/attempts";
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
