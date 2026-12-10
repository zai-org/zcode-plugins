---
name: context-visualizer
description: Analyze a ZCode session's model-io rollout logs and visualize what occupies the context window — per-request fill level, cache hit ratio, and category breakdown (system prompt, tool definitions, tool results, reasoning, etc.) as a local HTML dashboard. Use when the user asks what is using the context / token usage / 上下文占用 / 上下文用了多少 / context usage.
---

# Context Visualizer

Visualize what occupies a ZCode session's context window, magpie-style. Data comes
from ZCode's own model-io logs at `~/.zcode/cli/rollout/model-io-*.jsonl`, which
record every API request: system prompt, tool definitions, full message list, and
the provider's real token usage.

## How to run

**Preferred: call the MCP tool** (only in Desktop sessions where the plugin's
MCP server is connected). Calling `get_context_usage` renders an interactive
dashboard card directly in the chat — the user can click it or use its
「在侧栏打开」button to pin a live side panel. Tool name pattern:
`mcp__plugin_context-visualizer_context-visualizer__get_context_usage`
(arguments `{}`, or `{"session": "<prefix>"}`). Use `list_sessions` to enumerate.

**Native interactive view (gen-ui)**: when `ZCODE_GEN_UI_OUTPUT_ROOT` is set in
the environment, prefer the CLI with `--gen-ui` — it writes a dashboard HTML
fragment into the host's visualization directory and prints a `::visualize{...}`
content reference. Emit that reference on its own line in the final response and
ZCode renders the dashboard as a native interactive card in chat (no MCP needed):

```bash
node <skill-base>/../../scripts/analyze-context.mjs --gen-ui
```

**Fallback: the CLI script** (works anywhere, produces a static HTML report).
Relative paths in this skill are relative to this skill's base directory, so
the script is at `../../scripts/analyze-context.mjs`.

Resolve the absolute path from this skill's base directory, run it from the
current workspace root, then present the results:

```bash
node <skill-base>/../../scripts/analyze-context.mjs
```

The script prints a Markdown summary (latest request totals, category table,
top tools, largest single items) and writes an HTML dashboard to
`.zcode/context-visualizer/<sessionId>.html` under the current directory.
Give the user the HTML path as a clickable markdown link (absolute path).

Common options:

- `--list` — list all sessions with size and last activity; use first when the
  user asks "which sessions" or the target session is unclear.
- `--session <prefix>` — analyze a specific session id prefix (default: most
  recently active file).
- `--window <tokens>` — context window size for the gauge (default 200000).
- `--out <path>` — where to write the HTML report.
- `--open` — also open the report in the default browser.
- `--json` — machine-readable output.

## Presenting results

1. Relay the printed summary: latest context total, cache hit %, category table.
2. Link the HTML report. The dashboard shows per-request context growth
   (cache vs fresh input), the window gauge, and a per-request breakdown with
   clickable bars.
3. If the user asks about a different/older session, run `--list` then rerun
   with `--session`.

## Notes

- Category token values are proportional estimates from character counts,
  calibrated to the session's real usage totals (input + cache_read); images
  and videos use flat estimates. CJK-only messages may be underestimated.
- Sessions whose logs were rotated/deleted cannot be analyzed retroactively.

## Plugin install cost (pre-install decision)

When the user asks whether a plugin is worth installing/enabling ("值不值得装",
"装这个插件要多少 token", "plugin cost"), estimate its fixed per-request cost
with the evaluator (script lives next to the analyzer):

```bash
node <skill-base>/../../scripts/evaluate-plugin.mjs <plugin-path-or-market-dir>
```

It spawns the plugin's stdio MCP server(s), lists tools, and reports each
tool's definition tokens plus the total per-request occupancy. Add `--market`
before a marketplace directory to compare every plugin in it. Remote (http)
MCP servers cannot be statically estimated and are flagged as such.
