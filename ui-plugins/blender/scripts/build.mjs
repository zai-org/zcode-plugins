import { build } from "esbuild";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeNotices } from "./licenses.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, "ui"), { recursive: true });
await mkdir(join(dist, "blender"), { recursive: true });

const ui = await build({
  metafile: true,
  entryPoints: [join(root, "ui/src/main.ts")],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2022",
  minify: true,
  write: false,
  outdir: join(dist, "ui"),
  legalComments: "none",
});
const js = ui.outputFiles.find((file) => file.path.endsWith(".js")).text;

const styles = await build({
  metafile: true,
  entryPoints: [join(root, "ui/src/panel.css")],
  bundle: true,
  minify: true,
  write: false,
  outdir: join(dist, "ui"),
  legalComments: "none",
});
const css = styles.outputFiles.find((file) => file.path.endsWith(".css")).text;

const escapeTag = (text, tag) => text.replace(new RegExp(`</${tag}`, "gi"), `<\\/${tag}`);
const template = await readFile(join(root, "ui/template.html"), "utf8");
const html = template
  .replace("/*__PANEL_CSS__*/", () => escapeTag(css, "style"))
  .replace("/*__PANEL_JS__*/", () => escapeTag(js, "script"));
const htmlBytes = Buffer.byteLength(html);
if (htmlBytes > 4 * 1024 * 1024 - 64 * 1024) {
  throw new Error(`panel.html is ${Math.round(htmlBytes / 1024)} KiB; host limit is 4 MiB`);
}
await writeFile(join(dist, "ui/panel.html"), html);

const server = await build({
  metafile: true,
  entryPoints: [join(root, "src/main.ts")],
  outfile: join(dist, "server.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  legalComments: "none",
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require=__createRequire(import.meta.url);',
  },
});

await cp(join(root, "blender/export_glb.py"), join(dist, "blender/export_glb.py"));
await writeNotices([ui.metafile, styles.metafile, server.metafile], join(dist, "THIRD_PARTY_NOTICES.txt"));

const serverBytes = (await readFile(join(dist, "server.mjs"))).length;
process.stdout.write(
  `Blender viewer panel: ${Math.round(htmlBytes / 1024)} KiB; server: ${Math.round(serverBytes / 1024)} KiB\n`,
);
