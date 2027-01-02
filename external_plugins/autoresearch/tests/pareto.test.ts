import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("Pareto review separates segments, ties, failed and incomplete candidates", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "pareto-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, ".auto"));
  const path = join(cwd, ".auto", "log.jsonl");
  const config = { type: "config", metricName: "score", direction: "higher" };
  const point = (run: number, metric: number, mb?: number) => ({
    type: "run",
    run,
    status: "keep",
    metric,
    metrics: { mb },
  });
  const rows = [
    config,
    point(1, 100, 1),
    { ...config, segment: 2 },
    point(2, 80, 260),
    { ...point(3, 90, 350), status: "discard" },
    point(4, 70, 300),
    point(5, 80, 260),
    point(6, 99),
    { ...point(7, 100, 1), status: "checks_failed" },
    { ...point(8, 100, 1), repetitions: [{ exit_code: 1 }] },
    {
      ...point(9, 100, 1),
      repetitions: [
        { exit_code: 0, metric: 100, metrics: {} },
        { exit_code: 0, metric: null, metrics: { mb: 1 } },
      ],
    },
    {
      ...point(10, 80, 260),
      repetitions: [
        { exit_code: 0, metric: 80, metrics: { mb: 260 } },
        { exit_code: 0, metric: 80, metrics: { mb: 260 } },
      ],
    },
  ];
  const raw = rows.map((r) => JSON.stringify(r)).join("\n") + "\n";
  writeFileSync(path, raw);
  const invoke = (...args: string[]) =>
    spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../scripts/pareto.ts"), ...args],
      { cwd, encoding: "utf8" },
    );
  const r = invoke("mb:lower");
  assert.equal(r.status, 0, r.stderr);
  const data = JSON.parse(r.stdout) as {
    frontier: { run: number }[];
    dominated: unknown[];
    excluded: { run: number }[];
  };
  assert.deepEqual(
    data.frontier.map((p) => p.run),
    [2, 3, 5, 10],
  );
  assert.deepEqual(data.dominated, [{ run: 4, by: 2 }]);
  assert.deepEqual(
    data.excluded.map((p) => p.run),
    [6, 7, 8, 9],
  );
  const reviewed = invoke(
    "mb:lower",
    "--omit",
    "2",
    "load",
    "--omit",
    "5",
    "load",
    "--omit",
    "10",
    "warmup",
  );
  assert.equal(reviewed.status, 0, reviewed.stderr);
  const audit = JSON.parse(reviewed.stdout);
  assert.deepEqual(audit.frontier, data.frontier);
  assert.deepEqual(audit.sensitivity.entered, [4]);
  assert.deepEqual(audit.sensitivity.left, [2, 5, 10]);
  assert.equal(audit.sensitivity.omitted[2].reason, "warmup");
  for (const args of [
    ["mb:lower", "--omit", "8", "failed"],
    ["mb:lower", "--omit", "1", "older"],
    ["mb:lower", "--omit", "2", " "],
    ["mb:lower", "--omit", "2", "load", "--omit", "2", "again"],
    [],
    ["score:lower"],
    ["mb:wrong"],
    ["mb:higher", "mb:lower"],
  ])
    assert.equal(invoke(...args).status, 1);
  assert.equal(readFileSync(path, "utf8"), raw);
});
