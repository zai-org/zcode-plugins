---
description: 分析当前会话上下文窗口的占用情况并生成可视化报告
---

Analyze what occupies this session's context window, and make the interactive panel card appear.

Steps:

1. **Prefer the MCP tool** (this renders an interactive dashboard card in the chat, which the user can pin to the side pane): call the `get_context_usage` tool of the context-visualizer plugin (MCP tool name looks like `mcp__plugin_context-visualizer_context-visualizer__get_context_usage`, arguments: `{}` for the current session).
2. Relay the tool's Markdown summary (totals + category table + tool cost bill) to the user.
3. Tell the user the interactive card in the chat IS the visualization — click it, or use its「在侧栏打开」button to pin it as a live side panel.
4. If the MCP tool is unavailable (server not connected), fall back to the skill. When `ZCODE_GEN_UI_OUTPUT_ROOT` is set, run `node <skill-base>/../../scripts/analyze-context.mjs --gen-ui` and copy the printed `::visualize{...}` line into the final response on its own line — ZCode renders it as a native interactive card. Otherwise run without `--gen-ui` and link the HTML report as an absolute-path markdown link.

If the user specified a different session, pass `--session <prefix>` / `{"session": "<prefix>"}`; if unclear which sessions exist, run `list_sessions` (or the script with `--list`) first.
