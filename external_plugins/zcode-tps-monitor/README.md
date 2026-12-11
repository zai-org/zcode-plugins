# ZCode TPS Monitor

[中文文档](./README_CN.md)

A minimal token rate monitor for ZCode Desktop. It shows the current session's
`tok/s` at the bottom of the composer and a whole-turn statistics card on hover.
It ships no command directory, hooks, MCP server, or standalone dashboard.

This is a community fork of
[shy3130/zcode-tps-monitor](https://github.com/shy3130/zcode-tps-monitor) (MIT),
maintained by [lblblong](https://github.com/lblblong).

## Features

- **Composer status.** Shows ZCode's live estimate while generating and the
  current turn's weighted average when it finishes. Falls back to the most recent
  saved segment while the turn has no valid sample.
- **Hover card.** Shows the session's turn/step counts, model time, tool time,
  average TTFT, and whole-turn output speed (TPS).
- **One refresh command.** Clicking the composer status refreshes the current
  session's hover statistics. ZCode's `composer.status` slot must target a
  command, so this is the only command the plugin exposes.
- **Chinese and English UI.** The card follows the ZCode interface language.

## Requirements

- **ZCode Desktop 3.18.2 or later.**
- **Node.js 22.13 or later on `PATH`.** The extension uses `node:sqlite` to read
  ZCode's usage database in read-only mode.

## Install

Install **ZCode TPS Monitor** from the ZCode plugin marketplace:

1. Open **Settings → Plugin Management → Discover**.
2. Search for **ZCode TPS Monitor** and install it.
3. Restart ZCode and send a new request.

To test a source checkout before the marketplace release, add the fork as a
custom marketplace:

```text
/plugin marketplace add lblblong/zcode-tps-monitor
/plugin install zcode-tps-monitor@tps-local-marketplace
```

## Usage

Send a request after installing. The waveform and rate appear at the bottom of
the composer; hover over them for the current turn's statistics.

The composer status shows:

- ZCode's live estimate while generating
- the current turn's weighted average after completion
- the most recent saved segment when the turn has no valid sample

## Rate calculations

| Metric | Calculation |
| --- | --- |
| Composer `tok/s` | Live estimate while generating; current turn's average after completion. |
| Model time | Sum of each step's time to first token plus decode time. |
| Tool time | Gaps between adjacent steps: previous step completion to the next step's request start. |
| Average TTFT | Average time to first token across the turn's steps. |
| Output speed (TPS) | Total provider-reported output tokens from valid steps divided by their combined decode time. Provider output already includes reasoning tokens, so reasoning is not added again. |

Steps with less than 200 ms of net generation do not contribute to TPS. All
`tok/s` values are rounded to integers; large values use `k/M/B` abbreviations
without decimal places.

The native ZCode tooltip accepts plain text only, so the hover card is aligned
with spaces and cannot render a rounded panel or a true right-aligned table.

## Data and permissions

- Opens `~/.zcode/cli/db/db.sqlite` in read-only mode and never writes to the
  ZCode database. `ZCODE_USAGE_DB` can override the path.
- Saves completed per-session rates in the plugin data directory
  (`rates/<session-id>.json`).
- Includes no hooks, MCP server, slash commands, telemetry, or dashboard.
- Makes no outbound network requests.
- The only command, `refresh`, exists because `composer.status` requires a
  command target.

## Third-party notices and provenance

- Fork of [shy3130/zcode-tps-monitor](https://github.com/shy3130/zcode-tps-monitor),
  MIT License. See [LICENSE](./LICENSE).
- The icon is derived from the upstream project's MIT-licensed asset.
- Uses only Node.js built-in modules at runtime and bundles no third-party
  runtime dependencies.

## Development

```bash
git clone https://github.com/lblblong/zcode-tps-monitor.git
cd zcode-tps-monitor
node --test
```

The current suite passes 24/24.

## License

MIT. See [LICENSE](./LICENSE).
