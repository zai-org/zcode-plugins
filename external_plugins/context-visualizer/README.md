# Context Visualizer

English | [简体中文](README.md)

A ZCode plugin that analyzes session model-io logs and the local usage database to answer the questions every ZCode user eventually asks:

- **What is occupying my context window?** How much goes to the system prompt, tool definitions, tool results, reasoning, and injected content?
- **Which tools are zombies?** Their definitions ship with every request (a fixed tax), yet they have never been called once.
- **Which plugin or MCP server should I disable?** Ranked by usage count × definition cost, with the exact per-request token savings.
- **Which model's window should the percentages use?** The window size is auto-detected from ZCode's builtin model rules (GLM-5.3 → 1M, most models → 200k, etc.) — no manual setup.

## Features

- **Persistent sidebar button** (`nav.primary` slot): one click opens the interactive panel
- **Leaderboard view** (default): cross-session tool consumption ranking, full session ranking (from the local usage database, including sessions whose logs were rotated), and plugin disable advice
- **Session detail**: per-request context fill chart (cache vs fresh), category breakdown, top tool results, largest single items, tool cost bill
- **Zero-call tool list**: tools whose definitions are paid for every request but were never invoked, sorted by cost and tagged by source (builtin / plugin / MCP)
- **Pre-install cost preview**: "weigh" a plugin before installing — spawn its MCP server, enumerate tool schemas, estimate per-request occupancy
- **Native interactive view**: embeds the dashboard in chat via the `::visualize` gen-ui channel (no MCP required)
- **`/context-usage` command and skill**: agent-triggered summary plus interactive view

## Usage

1. Open the "Context Usage" sidebar button, or type `/context-usage` in a session
2. The panel opens on the leaderboard; click a session row to drill into details; "Recalculate" refreshes
3. CLI: `node scripts/analyze-context.mjs [--session <prefix>] [--gen-ui] [--list]`

## Data & Accuracy

- Data: ZCode's local `~/.zcode/cli/rollout/model-io-*.jsonl` (one record per API request) and `~/.zcode/cli/db/db.sqlite` (usage stats). **Local reads only — zero network requests.**
- Totals come from real usage (`input + cache_read`) and are exact.
- Category values are character-ratio estimates calibrated to the real totals; images/videos use flat estimates.
- Window size is detected from ZCode's builtin model rules cache (ordered merge); falls back to 200k with an explicit label.

## Requirements

- ZCode Desktop (the panel needs the desktop sandbox)
- Node.js ≥ 18 (MCP server and CLI)

## Development

```bash
npm install        # build-time deps (@modelcontextprotocol/sdk, ext-apps, esbuild)
node build.mjs     # produces mcp/server.mjs and ui/panel.html (zero-dependency runtime bundles)
```

The built bundles are committed (`mcp/server.mjs`, `ui/panel.html`), so the plugin runs without node_modules.

## License

Apache-2.0
