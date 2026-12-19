# dsh-quest

Turn long AI tasks into a verifiable workflow — a ZCode plugin that exposes the `dsh-quest-service` MCP server and a usage skill.

## What it does

`dsh-quest` gives an AI agent a task execution lane:

- **Detached execution** — a dispatched command runs in a background process, so the conversation is not blocked and the job survives the session.
- **Plans (DAG)** — multi-node task lines with `after` dependencies and `when` conditional branches.
- **Machine-checked verdicts** — `success` criteria (log keyword / artifact / metric) are checked by the machine, not by the model's self-report. Verdicts: ok / crashed / timeout / suspect / aborted.
- **Gates** — dangerous commands and operations outside the workspace are held for manual confirmation.
- **Receipts and ledger** — every terminal state produces a receipt and an append-only ledger record (interpreter version + git HEAD fingerprint).
- **Local dashboard** — task-line roadmap, node state / verdict / duration, log tail: `http://127.0.0.1:3110/dashboard`.

## Components

| Component | Path | Description |
| --- | --- | --- |
| MCP server | `.mcp.json` -> `dsh-quest` | `npx -y dsh-quest-service@0.9.7` (stdio) — 17 MCP tools |
| Skill | `skills/dsh-quest/SKILL.md` | When to use quest_run / quest_plan and how to write success criteria |

## Tools (17)

`quest_run`, `quest_plan`, `quest_dispatch`, `quest_status`, `quest_log`, `quest_probe`, `quest_notify`, `quest_cancel`, `quest_spawn`, `quest_tell`, `quest_track`, `quest_specify`, `quest_files`, `quest_lit`, `quest_flip`, `quest_register_main`, `quest_register_role`.

Some tools depend on a DSH (DeepSeek Harness) host — `quest_spawn`, `quest_tell` and session look-ups return a clear message when no DSH is available. `quest_lit` and `quest_flip` now return guidance only.

## Requirements and dependencies

- **Node.js >= 20** (for `npx`).
- **Network** — first run downloads the npm package `dsh-quest-service@0.9.7` (package dependencies: `@modelcontextprotocol/sdk`, `fzstd`, `zod`). No other network access is required by quest itself; optional notification webhooks only if the user configures them.
- **Local storage** — `~/.dsh/quests/` (default data directory; override with `QUEST_HOME`) for plans, ledger, logs and config.
- **Local port** — `127.0.0.1:3110` (quest service + dashboard).

## Permissions and side effects

- Runs the commands dispatched to it as local processes in the specified `cwd`.
- Holds destructive / system / out-of-workspace commands for manual confirmation.
- Does not run a model; a model is only used for optional summary / auto-fix backends if configured.

## Usage

After enabling the plugin, ask the agent, for example:

- "Run `python train.py` with quest_run in the background; success keyword `TRAIN_DONE`."
- "Show `quest_status`: what is running and what failed?"
- "Turn training, evaluation and the report into one task plan (`quest_plan`)."

Or call the MCP tools directly: `quest_run`, `quest_plan`, `quest_status`, `quest_log`.

## Source and license

- Source: https://github.com/Amano-Tooko/dsh-quest
- npm: https://www.npmjs.com/package/dsh-quest-service
- License: MIT. No third-party code is bundled in this plugin package.
