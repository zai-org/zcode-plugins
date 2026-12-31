---
name: editforai-spec-to-prompt
description: Turn an EditForAI (also called SnapSpec) spec.json export into a screenshot change prompt. Use when the user mentions EditForAI, SnapSpec, an exported spec.json, annotated screenshot requirements, or asks to convert screenshot annotations into an implementation brief.
---

# EditForAI spec bridge

Use this skill when a user has a `spec.json` exported by the EditForAI Chrome extension (older builds used the name SnapSpec) and wants to turn annotated screenshot requirements into a prompt for a coding agent.

## Workflow

1. Identify the exported `spec.json`. Use the path the user supplied. If no path was given, look for JSON files whose top-level `schema` is `editforai/v1` or `editforai/v2`; ask the user if there is no unambiguous export.
2. Call the `editforai_spec_to_prompt` MCP tool provided by the `editforai` plugin. Pass `path` (relative to the ZCode project directory or absolute). Optionally set `include_element` to `false` when the user does not want captured DOM element details included.
3. The tool returns the same Markdown prompt the extension would generate: numbered regions and drawn shapes, page metadata, optional element context, overall notes, and execution rules. Present it faithfully. Do not rewrite coordinates or invent annotations.
4. If the user wants to implement the changes, use the returned prompt as the task brief. If an annotated image from the same EditForAI export is available, ask the user to attach it or include it as visual context. If they only want to convert the spec, return the prompt and stop.
5. If the tool reports an error, surface the message and suggest re-exporting `spec.json` from the current EditForAI extension.

## Limits

- This plugin does not capture screenshots, annotate images, transcribe audio, or render annotated images. The companion EditForAI Chrome extension does that.
- Only `editforai/v1` and `editforai/v2` exports are supported. Other JSON files are rejected.
- The MCP server runs locally. It makes no network requests, uses no API keys, and does not add model calls.
