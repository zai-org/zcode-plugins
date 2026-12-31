# Z DevTools

[中文文档](./README_CN.md)

Debug a session from the inside: the context breakdown and what changed, a per-turn timeline, cache hit per step with likely causes of drops, tools, hooks, subagents, errors and retries, and a diagnostic bundle export. Read-only: it never writes to a session or sends input.

This plugin carries a scenario extension: ZCode runs `extension.mjs` in a long-lived Node process, and the page lives in `ui/`. Nothing is compiled; the files are the installable package as they are.

## Components

- Scenario extension `z-devtools`:
  - Five independent, configurable composer footer slots (per session, click any slot to open the page):
    - Context usage (`ctx 72%`, turns yellow at ≥ 80%, default on)
    - Speed (`41 tok/s`, default on)
    - Cache hit (`cache 86%`, default on)
    - TTFT (`TTFT 0.8s`, default off)
    - Activity (`▶ <tool>`, `generating`, `approval`, `question`, `retry 2/5` in yellow, `error` in red; hidden when idle, default off)
  - Toggle each footer slot in **Settings › Plugins › Z DevTools** (`footer_show_context`, `footer_show_tps`, `footer_show_cache`, `footer_show_ttft`, `footer_show_activity`). Changes apply immediately after saving.
  - **Z DevTools** on the new tab opens the page for the current session.
  - The page (opened from the right side pane or the composer footer, bound to that session; it reads `zcodeExtension.context`) has eleven tabs:

| Tab       | Shows                                                                                                                                     |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Overview  | Top KPI strip (context window with progress bar, average cache hit, last step speed/TTFT, requests/errors), session metadata, session token totals, and footer slot status |
| Timeline  | Interactive Trace Waterfall: collapsible tree of turns, model steps (TTFT, reasoning, generation, tool segments, HTTP status and Request ID), failed attempts and retries, tools (with approval wait overlay), hooks, compactions and nested subagents; live summary metrics, `⌘F` search, resizable split, dependency connectors, click-to-inspect popover, and timeline playback (`0.5x`–`4x`) |
| HTTP      | Every model HTTP attempt captured by `extensions.telemetry@1`: status code distribution, Request ID (with one-click copy), API operation, retries, retry delay, error category, latency and token breakdown |
| Cache     | Cumulative KPI strip, hit-rate trend chart with 0/50/100% guides, per-step table, and hit-drop diagnosis (compaction, idle > 5 min, model/mode change, tool/prompt changes) |
| Context   | Category bar and every detail list (prompt sections, system tools, deferred tools, MCP tools, memory files, skills, agents, messages, tool results); what grew since the previous breakdown |
| Tools     | Calls, failures, average and slowest time per tool; aligned call list with input, output, error and command output                        |
| Subagents | Type, title, status, duration, and clickable child session link                                                                           |
| Hooks     | Event, lane, state, time and executions of each hook invocation                                                                           |
| v5        | Live v5 protocol inspector for `session/<id>`: full `state` tree with search/copy, `collections` (`queue`, `works`, `interactions`, `rows`), real-time `Live Diff` stream, and on-demand read-only v5 queries (`session.plans`, `session.fileChanges`, `session.subagents`, `session.usage`, `session.contextUsage`) |
| Errors    | Last error, retry in progress, notices, failed turns, tools and replies                                                                   |
| Export    | Writes what the session exposes into one JSON diagnostic bundle (it contains the conversation; you confirm before exporting)              |

- No commands, skills, hooks, subagents or MCP servers.

## Requirements

- ZCode's scenario extension API is 2.0 (the rust engine, switch on). The manifest says `extension.engines.zcode: ^2.0.0`; older builds show "incompatible" and do not load it. Only the shared engine runs scenario extensions.
- Node is available (the configured `nodePath`, the one bundled with the app, or `PATH`).
- Grant permissions in Settings › Plugins › Extensions with "Permissions…" on z-devtools:

| Permission        | Used for                                                                  | Without it                                                          |
| ----------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `context.observe` | Per-step data, context breakdown, session totals; following recently active sessions | No steps, breakdown or totals; only sessions with an open page are followed |
| `sessions.read`   | Watching the session's rows and state, read-only queries                  | Footer shows only speed, cache and TTFT slots; no timeline, tools, hooks, subagents or errors |

## Usage

- Run a few turns and the enabled footer slots appear under the composer; click any of them to open the session's page. You can also open it from the new tab.
- Choose which footer slots to display in **Settings › Plugins › Z DevTools**.
- Timeline, tools, hooks and errors are computed from the loaded rows; click "Load older rows" for earlier ones.
- Likely causes of cache drops are inferred, and the page says so. Steps from before the page opened have no breakdown, so prompt changes cannot be judged for them.

## Data, network and side effects

- Read-only. No session writes, no input, no notifications, no network requests.
- The extension follows at most 4 recently active sessions (sessions with an open page come on top): it watches their session topics, asks for a breakdown after each step and keeps the last 8. All of it is in memory.
- Diagnostic bundles go to `exports/` in the plugin's data directory; the last 10 are kept. They contain the conversation and tool inputs and outputs.
- The page waits for extension and session events. During streaming, it batches display updates and applies the latest data after an in-progress click or drag.

## Later

Structured execution spans (steps with segments, retries, tools, approval waits, compactions, and nested subagents) are read from `extensions.telemetry@1` when the host supports it. Raw model requests and the system prompt text (`devtools.modelTrajectory`), as well as MCP status and kernel logs, are not readable by extensions today; they wait for ZCode's protocol to open them.

## License

Apache-2.0. No third-party code or assets.
