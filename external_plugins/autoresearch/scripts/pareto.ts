// Read-only, segment-local review. Never chooses a commit to restore.
import { rebuildState } from "../mcp/lib/ledger.ts";
import { resolveWorkCwd } from "../mcp/lib/paths.ts";
import { projectExperiments } from "../mcp/lib/review.ts";

function analyze(cwd: string, args: string[]) {
  const omit = new Map<number, string>();
  const start = args.indexOf("--omit");
  if (start >= 0) {
    const options = args.splice(start);
    for (let i = 0; i < options.length; i += 3) {
      const [flag, id, reason] = options.slice(i, i + 3);
      const run = Number(id);
      if (
        flag !== "--omit" ||
        !Number.isSafeInteger(run) ||
        run < 1 ||
        !reason?.trim() ||
        omit.has(run)
      )
        throw new Error("Expected --omit RUN REASON for each distinct run");
      omit.set(run, reason.trim());
    }
  }
  if (!args.length)
    throw new Error(
      "Specify secondary objectives, e.g. rss_mb:lower accuracy:higher",
    );
  return projectExperiments(rebuildState(resolveWorkCwd(cwd)), args, omit);
}
try {
  console.log(
    JSON.stringify(analyze(process.cwd(), process.argv.slice(2)), null, 2),
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
