import { build } from "esbuild";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

// Use the marketplace's pinned SDK. Only the offline host bridge needs bundling.
const root = import.meta.dirname;
const out = join(root, "dist");
const bundle = await build({
  absWorkingDir: root,
  entryPoints: ["host.mjs"],
  bundle: true,
  target: "chrome120",
  format: "iife",
  legalComments: "inline",
  minify: true,
  write: false,
  metafile: true,
});

// pnpm resolves peer dependencies to separate store paths. Read the actual
// packages that contributed bytes so the license list follows the lockfile.
const notices = new Map();
for (const output of Object.values(bundle.metafile.outputs)) {
  for (const [file, { bytesInOutput }] of Object.entries(output.inputs)) {
    if (!bytesInOutput) continue;
    const pkg = file.match(/^.*node_modules\/((?:@[^/]+\/)?[^/]+)\//);
    if (!pkg) continue;
    const dir = resolve(root, pkg[0]);
    const { name, version } = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    const key = name + " " + version;
    if (notices.has(key)) continue;
    const license = (await readdir(dir)).find((f) => /^license(?:\.md|\.txt)?$/i.test(f));
    if (!license) throw new Error("Missing license for " + key);
    notices.set(key, (await readFile(join(dir, license), "utf8")).replaceAll("\r\n", "\n").trim());
  }
}
if (!Array.from(notices.keys()).some((name) => name.startsWith("@modelcontextprotocol/ext-apps ")))
  throw new Error("MCP Apps license missing");
const contents = Array.from(notices.keys()).sort().map((key) => key + "\n" + notices.get(key));
await mkdir(out, { recursive: true });
await writeFile(join(out, "THIRD_PARTY_NOTICES.txt"), contents.join("\n\n") + "\n");
await writeFile(join(out, "host.js"), bundle.outputFiles[0].contents);
