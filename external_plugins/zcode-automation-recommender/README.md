# zcode-automation-recommender

Analyzes the current codebase and recommends ZCode automations tailored to the project: hooks, skills, commands, subagents, plugins and MCP servers. Adapted from Anthropic's `claude-code-setup` plugin for ZCode's extension model.

## What it does

- Ships one skill, `zcode-automation-recommender`. When you ask for automation recommendations or ZCode setup advice for a project, it:
  1. profiles the codebase — language, frameworks, dependencies, tests, CI, lint / format tooling, sensitive files;
  2. inventories what is already installed or enabled (plugins, skills, subagents, commands, MCP servers, hooks) so nothing already present is recommended twice, and "installed but disabled" is reported as *enable* rather than *install*;
  3. picks the top 1–2 recommendations per category and skips categories that do not apply (3–5 when you ask about a single category);
  4. prints a report that leads with the 2–3 most valuable items, then lists each recommendation with the codebase signal behind it, the exact ZCode location or setting to implement it, and its current status.
- Prefers a marketplace plugin over a hand-configured MCP server whenever a plugin already covers the capability, and points to `AGENTS.md` (via `/init`) for project conventions.
- The report is written in the user's language. The skill prose itself is Chinese.

## Setup

1. Install the plugin and start a new session.
2. Open a project and ask, for example:
   - "recommend ZCode automations for this project"
   - "给这个项目推荐 ZCode 自动化配置"
   - "which hooks should I use?" / "这个项目该用什么 hook？"
3. The skill triggers automatically from these requests; you can also pick `zcode-automation-recommender` from the skill picker in the composer.

## Network access, dependencies, and side effects

- **Read-only.** The skill writes no files and changes no configuration; implementing a recommendation is always a separate, user-initiated step.
- It runs read-only shell commands in the open project (`ls`, `head`, `grep`, `find`) and reads ZCode metadata under `~/.zcode/` and `~/.agents/`: plugin manifests and enable state, installed skill / subagent / command names, and marketplace catalogs. From `~/.zcode/cli/config.json` it reads key names and booleans only and is instructed never to surface `env` / `headers` values.
- It may call `WebSearch` to check whether a plugin or MCP server exists for a stack the reference tables do not cover, and to confirm package names before recommending an MCP server. No code or file content is sent anywhere.
- The plugin registers no hooks and no MCP servers and needs no API keys. Hook templates it suggests rely on `bash` and `jq` (macOS / Linux); on Windows, implement them as `type: "process"` scripts instead.
- ZCode configuration facts in the bundled references follow the official `zcode-guide` plugin.

## Third-party components

| Component | License | Source |
| --- | --- | --- |
| Recommendation workflow and signal tables | adapted from `claude-code-setup` by Anthropic (Apache-2.0) | [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official/tree/main/plugins/claude-code-setup) |

Changes from upstream: every landing location rewritten for ZCode (`.zcode/` skill / command / hook / MCP config, `~/.zcode/agents/`, Settings → MCP / Plugin Management); Claude Code–only concepts removed (`disable-model-invocation`, `context: fork`, headless CLI); a Commands category added; an inventory step added; hooks follow ZCode's seven events and require `hooks.enabled: true`; marketplace plugins take precedence over hand-configured MCP servers.

The plugin itself is Apache-2.0 (see [LICENSE](./LICENSE)).
