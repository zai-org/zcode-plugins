import { attempt } from "../mcp/lib/attempt.ts";
import { resolveWorkCwd } from "../mcp/lib/paths.ts";
try {
  const [action, label, ...paths] = process.argv.slice(2);
  if (action !== "save" && action !== "restore")
    throw new Error("Expected save or restore");
  console.log(attempt(resolveWorkCwd(process.cwd()), action, label, paths));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
