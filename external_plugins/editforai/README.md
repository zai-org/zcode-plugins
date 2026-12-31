# EditForAI

[中文文档](./README_CN.md)

EditForAI (early builds used the name SnapSpec) turns annotated screenshots into numbered change requests. This **Standard plugin** brings its export bridge to ZCode: read a `spec.json` created by the EditForAI Chrome extension and rebuild the complete screenshot change prompt locally.

## Components

| Component | Name | Purpose |
| --- | --- | --- |
| MCP server | `spec` (stdio) | Exposes the tool `editforai_spec_to_prompt` |
| Skill | `editforai-spec-to-prompt` | Guides ZCode to find an EditForAI export and call the tool |
| Command | `/editforai:spec-to-prompt` | Shortcut that takes a `spec.json` path as its argument |

The plugin has no UI surface and no hooks.

## Requirements

- ZCode with community plugin support.
- Node.js 18 or newer available as `node` on `PATH`. The MCP server uses only Node.js built-in modules; it has no npm dependencies.
- A `spec.json` exported by the EditForAI Chrome extension. The extension is a separate companion product and is not bundled with this plugin.

No account, API key, or network service is needed.

## Usage

1. In the EditForAI Chrome extension, annotate a screenshot and export the **AI bundle (.zip)**. Extract `spec.json`; keep the annotated PNG as visual context if you plan to implement the changes.
2. In a ZCode task, run:

   ```text
   /editforai:spec-to-prompt exports/checkout/spec.json
   ```

   or ask in natural language, for example:

   > Use the EditForAI skill to turn `exports/checkout/spec.json` into a screenshot change prompt.

3. The tool returns the canonical Markdown prompt built from the export: page information, numbered regions and drawn shapes, instructions, optional captured DOM element details, overall notes, and execution rules.
4. If you asked ZCode to implement the changes, it can use the returned prompt as the task brief. Attach the annotated image from the same export when visual reference is useful.

Relative paths resolve from the ZCode project directory (`ZCODE_PROJECT_DIR`) or the server working directory. Pass an absolute path when the spec lives outside the project.

## Supported exports

- `editforai/v1` — one screenshot.
- `editforai/v2` — one or more screenshots in a work page.

The optional MCP argument `include_element` (default `true`) controls whether captured DOM element details are included in the prompt.

## Permissions, data, and side effects

- Enabling the plugin starts one local Node.js MCP child process over stdio.
- The tool reads only the `spec.json` file passed to it. It refuses non-file paths, invalid JSON, unsupported schemas, and files larger than 4 MiB.
- It writes no files and stores no data. It makes no network requests, sends no telemetry, and uses no credentials or API keys.
- It adds no model calls. The only model activity is ZCode's normal handling of the conversation and tool result.
- The spec may contain a page title, URL, viewport metrics, optional DOM element metadata, annotation text, and geometry. The tool returns a prompt derived from that content into the current ZCode conversation; nothing is sent elsewhere by the plugin.
- The plugin adds no hooks and does not execute shell commands beyond starting its bundled `node` MCP server.

## Limitations

- This plugin does not capture screenshots, annotate images, transcribe speech, or render annotated images. Those tasks belong to the EditForAI Chrome extension.
- It only accepts EditForAI `spec.json` exports (`editforai/v1` or `editforai/v2`). Arbitrary JSON and handwritten annotation lists are not accepted.
- The generated heading and instruction language matches the extension's native prompt template; annotation text itself is preserved verbatim.

## Source and verification

- Plugin source for submission: `zcode-plugin/` in the [EditForAI repository](https://github.com/chhaimvchh-del/EditForAI).
- Marketplace submission directory: `external_plugins/editforai/` in `zai-org/zcode-plugins`.
- No third-party code is bundled. The prompt builder comes from this same MIT-licensed project, and the MCP server uses Node.js built-ins only.

## License

MIT
