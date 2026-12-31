# Shared assets (icons, ...)

[中文](README_CN.md)

Files in this directory are synced to OSS/CDN by the publish pipeline on
every merge to main, keeping the same layout:

```
assets/<plugin-name>/icon.png
  -> https://cdn-zcode.z.ai/zcode/official-plugin/assets/<plugin-name>/icon.png
```

Reference the CDN URL from the client / marketplace entry, e.g.:

```
icon: "https://cdn-zcode.z.ai/zcode/official-plugin/assets/android-emulator/icon.png"
```

Conventions:

- One subdirectory per plugin, named after the plugin (kebab-case).
- Icons: `icon.png`, square, ideally 256×256 (or larger power of two).
- Solid or transparent backgrounds are supported; corner clipping belongs to the client.
- `tests/test_icon_assets.py` owns the shared PNG integrity/square-canvas, CDN reference,
  and provenance hash checks. Do not pin dimensions, alpha channels, or image hashes
  in individual plugin tests. Update `icon-sources.json` when changing recorded assets.
- Assets are **mutable**: re-committing a file with new content re-uploads it
  in place and refreshes its CDN cache (browser caches expire within 1 hour).
- Deleting a file here does **not** delete it from OSS; clean up manually if
  ever needed.
- Dot-files and these READMEs are not uploaded.

## Official icon metadata v1

Optionally add [icon.json](zcode-site/icon.json) beside icon.png, including for built-ins without a marketplace entry. No package version change is required.

- `bg` sets only the color icon frame, never a bare mention or monochrome glyph. Use "#RRGGBB" or both light and dark colors. The client controls size, rounding and padding.
- `svg` accepts Lucide nodes (Sites uses a 24-unit grid, round strokes of width 2 and no fill) or SVG text. Provide at least one field. Missing fields use client defaults.

```json
{
  "bg": "#173451",
  "svg": "<svg viewBox=\"0 0 16 16\" fill=\"currentColor\"><circle cx=\"8\" cy=\"8\" r=\"6\"/></svg>"
}
```

Use flat path, circle, ellipse, line, rect, polygon or polyline shapes with numeric coordinates. Only currentColor and none are accepted for paint. Stroke width, caps, joins and fill rule are supported. No styles, references, scripts, entities or nested shapes. Limit each file to 16 KiB and 64 shapes.

Distribution and incremental publishing share one generator. Source icon.json files stay local. Images publish before `assets/icons.v1.json`. Example output:
```json
{"version":1,"icons":{"example":{"bg":"#173451","svg":{"viewBox":"0 0 16 16","nodes":[["circle",{"cx":"8","cy":"8","r":"6","fill":"currentColor"}]]}}}}
```
Match names only within the official marketplace. Nodes use React attribute names and SVG defaults for omitted paint. Replace the entire snapshot on update, including an empty map after deleting the last configuration. Run `python3 -m unittest discover -s tests -p 'test_icon*.py'`.
