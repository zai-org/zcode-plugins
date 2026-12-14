import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("attempt patch saves only requested files and restores within workingDir", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "attempt-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  const tool = (...args: string[]) =>
    execFileSync(
      process.execPath,
      [join(import.meta.dirname, "../scripts/attempt.ts"), ...args],
      { cwd, stdio: "pipe" },
    );
  const dir = join(cwd, "sub");
  mkdirSync(dir);
  mkdirSync(join(cwd, ".auto"));
  writeFileSync(
    join(cwd, ".auto/config.json"),
    JSON.stringify({ workingDir: "sub" }),
  );
  const file = join(dir, "a b"),
    bin = join(dir, "new"),
    del = join(dir, "gone");
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  writeFileSync(file, "a");
  writeFileSync(del, "gone");
  git("add", "sub");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "base",
  );
  const head = git("rev-parse", "HEAD");
  writeFileSync(file, "b");
  writeFileSync(bin, Buffer.from([0, 1, 2]));
  rmSync(del);
  writeFileSync(join(dir, "other"), "other");
  git("add", "sub/other");
  const index = git("diff", "--cached");
  tool("save", "r1", "a b", "new", "gone");
  assert.equal(git("diff", "--cached"), index);
  for (const path of [
    ".",
    "../",
    ".auto/attempts/r1.patch",
    ".zcode/x",
    "autoresearch-dashboard.html",
  ])
    assert.throws(() => tool("save", "bad", path));
  assert.throws(() => tool("save", "r1", "a b"));
  assert.throws(() => tool("restore", "r1"));
  git("restore", "sub/a b", "sub/gone");
  rmSync(bin);
  tool("restore", "r1");
  assert.equal(readFileSync(file, "utf8"), "b");
  assert.deepEqual(readFileSync(bin), Buffer.from([0, 1, 2]));
  assert.equal(existsSync(del), false);
  assert.equal(git("diff", "--cached"), index);
  if (process.platform !== "win32") {
    const literal = "x\\y";
    mkdirSync(join(dir, "x"));
    writeFileSync(join(dir, literal), "wanted");
    writeFileSync(join(dir, "x/y"), "other");
    tool("save", "literal", literal);
    rmSync(join(dir, literal));
    tool("restore", "literal");
    assert.equal(readFileSync(join(dir, literal), "utf8"), "wanted");
    assert.equal(readFileSync(join(dir, "x/y"), "utf8"), "other");
  }
  assert.equal(git("rev-parse", "HEAD"), head);
});
