# ZCode TPS Monitor

[中文文档](./README_CN.md)

A whole-turn token throughput monitor for ZCode Desktop. It shows the current
session's `tok/s` at the bottom of the composer, a whole-turn statistics card on
hover, and a multi-session dashboard.

This is a community fork of
[shy3130/zcode-tps-monitor](https://github.com/shy3130/zcode-tps-monitor) (MIT),
maintained by [lblblong](https://github.com/lblblong). The fork adds a WSL
bridge, whole-turn hover statistics, and integer-only TPS display.

## Features

- **Composer status.** Shows the live estimate while the model is generating
  and the current turn's weighted average when it finishes. Completed readings
  are saved per session and restored after switching sessions or restarting
  ZCode.
- **Whole-turn hover card.** Shows the session's turn and step counts, model
  time, tool time, average time to first token (TTFT), and whole-turn output
  speed (TPS).
- **Multi-session dashboard.** Lists sessions from the last 24 hours with
  cumulative usage and rate charts. Select a session to pin its details.
- **Commands and MCP tools.** `/tps` returns an application-TPS snapshot,
  `/tps-doctor` checks the environment, and the bundled MCP server exposes
  `tps_snapshot` and `tps_watch`.
- **WSL remote workspaces.** When ZCode Desktop runs on Windows and sessions run
  in WSL, hooks on the WSL side start a loopback-only dashboard server and the
  desktop extension polls it for remote session rates.
- **Chinese and English UI.** The hover card and dashboard follow the ZCode
  interface language.

## Requirements

- **ZCode Desktop 3.18.2 or later.**
- **Node.js 22.13 or later on `PATH`.** Hooks, commands, and the MCP server use
  `node:sqlite`; Node.js 22.13+ is recommended. Older Node.js versions may not
  provide `node:sqlite`.
- macOS, Windows, or Linux. WSL remote workspaces require the plugin on both the
  Windows and WSL sides.

## Install

Install **ZCode TPS Monitor** from the ZCode plugin marketplace:

1. Open **Settings → Plugin Management → Discover**.
2. Search for **ZCode TPS Monitor** and install it.
3. Restart ZCode and send a new request.

To test a source checkout before the marketplace release, add the fork as a
custom marketplace:

```text
/plugin marketplace add lblblong/zcode-tps-monitor#wsl-bridge
/plugin install zcode-tps-monitor@tps-local-marketplace
```

## Usage

After installing, send a request. The waveform and `tok/s` appear at the bottom
of the composer, to the left of the context usage indicator. Hover over them for
whole-turn statistics; click the waveform or rate to open the dashboard.

| Action | Entry point |
| --- | --- |
| Show application TPS and system resources | `/tps` |
| Sample application TPS for 10 seconds | `/tps 10` |
| Check Node.js, the usage database, and session state | `/tps-doctor` |
| Open the standalone dashboard in a browser | `/zcode-tps-monitor:dashboard` |

## Rate calculations

| Metric | Calculation |
| --- | --- |
| Composer `tok/s` | The live estimate reported by ZCode while generating; the current turn's weighted average after completion. Falls back to the most recent saved segment while the turn has no valid sample. |
| Model time | Sum of each step's time to first token plus decode time. |
| Tool time | Gaps between adjacent steps: previous step completion to the next step's request start. |
| Average TTFT | Average time to first token across the turn's steps. |
| Output speed (TPS) | Total output plus reasoning tokens from valid steps divided by their combined decode time. |

A step is considered valid for TPS when its net generation time is at least
200 ms. All `tok/s` values are rounded to integers; large values use `k/M/B`
abbreviations without decimal places. Calculations use the original data.

The native ZCode tooltip accepts plain text only, so the hover card is aligned
with spaces and cannot render a rounded panel or a true right-aligned table.

## Configuration

- **Usage database.** Read-only access to `~/.zcode/cli/db/db.sqlite` by default.
  Set `ZCODE_USAGE_DB` to use another path.
- **Application TPS endpoint.** Set `metrics_url` in the plugin settings to an
  HTTP JSON endpoint. Leave it blank to use built-in demo data. The agent can
  query it through the MCP tools.
- **Report formatting.** The optional `statsFormat` object in
  `~/.zcode/tps-monitor.config.json` controls wrapping, separators, the clock,
  and sparkline length for manual reports.
- **WSL bridge.** Enabled by default inside WSL. Set `TPS_BRIDGE=0` to disable
  it. `TPS_BRIDGE_PORT` and `TPS_BRIDGE_URL` override the loopback port and
  polling URL.

## Permissions, files, and side effects

This plugin executes local Node.js code. Review the following before enabling it.

- **Hooks.** `SessionStart`, `UserPromptSubmit`, and `Stop` run local Node.js
  scripts. They write session timing state under `~/.zcode/`:
  `tps-monitor.last-session.json`, `tps-monitor.sessions/<session-id>.json`, and
  temporary dashboard PID files. Hook output is limited to JSON context/messages.
- **Usage database.** The plugin opens ZCode's usage SQLite database in read-only
  mode. It never writes to the ZCode database.
- **Saved rates.** Completed per-session rates are stored in the plugin data
  directory (`rates/<session-id>.json`).
- **Dashboard server.** When started manually, or by a WSL hook, the dashboard
  listens on `127.0.0.1:7423` (loopback only) and exits after 30 idle minutes.
  The optional macOS overlay server listens on `127.0.0.1:17873`.
- **MCP server.** `mcp/tps-server.mjs` runs as a local stdio MCP server and
  exposes read-only metrics tools. It does not write files.
- **Commands.** `/tps`, `/tps-doctor`, and `/zcode-tps-monitor:dashboard` instruct
  the agent to run the bundled scripts or start the dashboard.

## Network access

- The token-rate features read the local usage database and make no outbound
  network requests.
- If `metrics_url` is configured, the MCP server and dashboard request that URL
  to obtain application TPS, latency, and error-rate data. The URL is supplied
  by the user; avoid embedding credentials unless required.
- Dashboard and bridge traffic stays on `127.0.0.1`.

## Third-party notices and provenance

- The code is a fork of
  [shy3130/zcode-tps-monitor](https://github.com/shy3130/zcode-tps-monitor),
  licensed under the MIT License. See [LICENSE](./LICENSE).
- The icon is derived from the upstream project's MIT-licensed asset.
- The plugin uses only Node.js built-in modules at runtime and bundles no
  third-party runtime dependencies.
- The WSL bridge, whole-turn hover statistics, and integer TPS formatting are
  modifications maintained by lblblong.

## Development

The upstream fork lives at
[lblblong/zcode-tps-monitor](https://github.com/lblblong/zcode-tps-monitor) on
the `wsl-bridge` branch.

```bash
git clone --branch wsl-bridge https://github.com/lblblong/zcode-tps-monitor.git
cd zcode-tps-monitor
node --test
```

## License

MIT. See [LICENSE](./LICENSE).
