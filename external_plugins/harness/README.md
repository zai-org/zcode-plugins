# Harness for ZCode

Give an agent a goal and a checkable Definition of Done. Keep the check results and the remaining work for the next session.

Install the [Harness CLI](https://github.com/Danceiny/harness/releases/tag/v0.2.2) separately on macOS or Linux. Put it on PATH and run `harness doctor`. In a scratch repository run `harness init`. Ask ZCode to use the harness skill to record a task, verify it with `git status --short` and save a checkpoint. In a fresh session ask it to run `harness brief` and identify unfinished work.

This skill uses your configured ZCode model and shell. It includes no hooks, MCP server, telemetry or additional API. It does not enforce approvals. The CLI installer downloads from GitHub and may configure agent tools. Initialization writes project files including AGENTS.md. Task state and evidence go to ~/.harness by default. Review commands before execution. Project checks may write files or use the network. Removing the skill leaves the CLI and data in place.

Skill from [Danceiny/harness v0.2.2](https://github.com/Danceiny/harness/tree/v0.2.2), MIT. See LICENSE.
