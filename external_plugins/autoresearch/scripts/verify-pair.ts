import { spawn } from "node:child_process";
import { readFileSync, realpathSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { median, parseMetricLines } from "../mcp/lib/experiment.ts";
import { resolveBash, spawnEnv, killTreeOrWrapper } from "../mcp/lib/bash.ts";

function fingerprint(dir: string, file: string) {
  const path = join(dir, ".auto", file);
  if (file !== "measure.sh" && !existsSync(path)) return null;
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function execute(dir: string, file: string, timeout: number) {
  const bash = resolveBash();
  return new Promise<string>((resolve, reject) => {
    const child = spawn(bash, [".auto/" + file], {
      cwd: dir,
      env: spawnEnv(bash),
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "inherit"],
    });
    let output = "",
      failure = "";
    function stop(reason: string) {
      if (failure) return;
      failure = reason;
      killTreeOrWrapper(child.pid, () => child.kill("SIGKILL"));
    }
    const timer = setTimeout(() => stop("timeout"), timeout);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (failure) return;
      output += chunk;
      if (output.length > 4 * 1024 * 1024) stop("output too large");
    });
    child.once("error", reject);
    child.once("close", (code) => {
      clearTimeout(timer);
      if (failure || code !== 0)
        reject(new Error(file + " " + (failure || "exit " + code)));
      else resolve(output);
    });
  });
}

async function verify(args: string[]) {
  const [a, b, metric, direction, count = "6", seconds = "300"] = args;
  const n = Number(count),
    timeout = Number(seconds) * 1000;
  if (
    !metric ||
    args.length > 6 ||
    !["higher", "lower"].includes(direction) ||
    !Number.isInteger(n) ||
    n < 2 ||
    n > 100 ||
    n % 2 ||
    !Number.isInteger(timeout) ||
    timeout < 1 ||
    timeout > 86400000
  )
    throw new Error(
      "Usage: verify-pair.ts BASE CANDIDATE METRIC lower|higher [even pairs 2..100] [timeout seconds]",
    );
  const dirs = { base: realpathSync(a), candidate: realpathSync(b) };
  if (dirs.base === dirs.candidate) throw new Error("Use distinct directories");
  const measure = fingerprint(dirs.base, "measure.sh"),
    checks = fingerprint(dirs.base, "checks.sh"),
    evaluator = fingerprint(dirs.base, "evaluate.mjs");
  function check(dir: string) {
    if (
      fingerprint(dir, "measure.sh") !== measure ||
      fingerprint(dir, "checks.sh") !== checks ||
      fingerprint(dir, "evaluate.mjs") !== evaluator
    )
      throw new Error("Benchmark, checks or evaluator differ");
  }
  check(dirs.candidate);
  const pairs = [];
  for (let i = 0; i < n; i++) {
    const order: ("base" | "candidate")[] =
      i % 2 ? ["candidate", "base"] : ["base", "candidate"];
    const values = { base: 0, candidate: 0 };
    for (const side of order) {
      const dir = dirs[side];
      try {
        check(dir);
        const { primary } = parseMetricLines(
          await execute(dir, "measure.sh", timeout),
          metric,
        );
        if (primary == null) throw new Error("Missing metric " + metric);
        if (checks) {
          check(dir);
          await execute(dir, "checks.sh", timeout);
        }
        check(dir);
        values[side] = primary;
      } catch (error) {
        throw new Error("pair " + (i + 1) + " " + side + ": " + String(error));
      }
    }
    const gain =
      direction === "higher"
        ? values.candidate - values.base
        : values.base - values.candidate;
    if (!Number.isFinite(gain)) throw new Error("Non-finite gain");
    pairs.push({ order, ...values, gain });
  }
  const gains = pairs.map((p) => p.gain);
  // Even counts guarantee at least one observation in each order.
  const baseFirst = median(
    pairs.filter((p) => p.order[0] === "base").map((p) => p.gain),
  )!;
  const candidateFirst = median(
    pairs.filter((p) => p.order[0] === "candidate").map((p) => p.gain),
  )!;
  const medianGain = median(gains);
  if (![baseFirst, candidateFirst, medianGain].every(Number.isFinite))
    throw new Error("Non-finite median");
  const orderSensitive = Math.sign(baseFirst) !== Math.sign(candidateFirst);

  return {
    metric,
    direction,
    measure,
    checks,
    evaluator,
    pairs,
    medianGain,
    byOrder: { baseFirst, candidateFirst },
    orderSensitive,
    ...(orderSensitive
      ? {
          warning:
            "Gain direction differs by execution order. Repeat under stable conditions before claiming improvement.",
        }
      : {}),
    completedAt: new Date().toISOString(),
    wins: gains.filter((v) => v > 0).length,
    ties: gains.filter((v) => v === 0).length,
    losses: gains.filter((v) => v < 0).length,
  };
}
async function main(args: string[]) {
  let report: string | undefined;
  if (args.includes("--report")) {
    if (
      args.indexOf("--report") !== args.length - 2 ||
      !args.at(-1)?.endsWith(".json")
    )
      throw new Error("Use a trailing --report FILE.json");
    report = args.splice(-2)[1];
    if (existsSync(report)) throw new Error("Report already exists");
  }
  const json = JSON.stringify(await verify(args), null, 2);
  if (report) writeFileSync(report, json + "\n", { flag: "wx", mode: 0o600 });
  console.log(json);
}
main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
