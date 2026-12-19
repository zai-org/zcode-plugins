---
name: dsh-quest
description: Run long-running tasks (training, builds, simulations, batch jobs) in a detached background process and accept them by machine-checked success criteria via the dsh-quest MCP tools (quest_run, quest_plan, quest_status, quest_log). Use when a command may take more than a minute, or when a multi-step task needs a DAG with dependencies, receipts and an audit ledger.
---

# dsh-quest — task workflow for long-running work

dsh-quest gives the agent a task execution lane: a command runs in a detached child process (it does not block the conversation); when it finishes, the machine checks the success criterion (keyword / artifact / metric) and returns a verdict as a receipt.

## When to use

- A command is expected to take more than a minute: training, compilation, simulation, batch download or processing.
- A workflow has multiple steps with dependencies: write a plan with `quest_plan`, chain nodes with `after`, branch with `when`.
- The result must be verifiable and auditable.

## Main tools

- `quest_run` — dispatch one detached task (command, success criterion, expectMinutes, cwd)
- `quest_plan` / `quest_dispatch` — declare a multi-node task plan and dispatch it
- `quest_status` / `quest_log` — overview of the line / tail of a node's log
- `quest_probe` — quick (<=30s) diagnostic probe
- `quest_notify` — escalate a decision to the user

## Writing the success criterion

Put machine-checkable conditions in `success`: a log keyword in quotes, an artifact path (e.g. `out/model.pt`), or a metric threshold (e.g. `val_loss < 1e-3`).
Examples: log contains "TRAIN_DONE"; artifact `out/model.pt`; `val_loss < 1e-3`.

## Notes

- The first call starts the local quest service (port 3110) automatically; it may take a few seconds.
- Pass an absolute `cwd` for the task working directory.
- Destructive commands and operations outside the workspace are held by the gate for manual confirmation.
- Trust quest receipts instead of polling logs yourself.
