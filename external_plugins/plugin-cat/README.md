# Plugin Cat (plugin-cat)

[中文文档](./README_CN.md)

Plugin Cat is a pre-flight "capability check" for projects: before the agent starts working on a project plan, it identifies which capabilities are missing, compares them with already installed plugins, and recommends at most three best-fit plugins from a cross-market snapshot — each with a reason, install hint, prerequisites, pricing note and trust label.

> Honest labeling: matching is based on catalog metadata and source trust **unless a completed comparison card exists**. Recommendations without real test results are always shown as **"untested" (未实测)** and are never described as "best" or "most professional". This release ships with 7 comparison cards, all in `pending` state (no fabricated scores).

## Components

| Component | Path | Purpose |
|---|---|---|
| Skill | `skills/plugin-cat/SKILL.md` | Main workflow: call the local matcher, turn the JSON result into a concise recommendation card |
| Command | `commands/find-plugin.md` | Manual trigger: `/find-plugin <project or plan description>` |
| Hook | `hooks/hooks.json` → `hooks/trigger-hook.mjs` | `UserPromptSubmit`: injects one short reminder to run the capability check when the user appears to describe a project or plan |
| Matcher CLI | `scripts/plugin-cat.mjs`, `scripts/lib/` | Zero-dependency Node.js CLI: `match --plan "..." --host zcode --json` |
| Fallback references | `references/catalog.md`, `references/matching-rules.md` | Used only when Node.js is unavailable or the script fails |
| Bundled data | `data/taxonomy.json`, `data/plugins.json`, `data/cards.json` | Host taxonomy, 35 capability tags, 102 plugin entries, 7 comparison cards (snapshot) |

## Supported hosts

`zcode` · `claude-code` · `trae` · `deepseek-dsh` (DeepSeek Harness). The consumer DeepSeek app has no plugin slot and is intentionally not covered.

## Network access, dependencies and side effects

This plugin is **offline and read-only** at runtime:

- **Network access: none.** The matcher reads bundled JSON files only. No telemetry, no analytics, no uploads.
- **Model / API / service dependencies: none.** It relies only on the host's own model. Node.js ≥ 18 is recommended for `scripts/plugin-cat.mjs`; if `node` is unavailable, the skill falls back to `references/catalog.md` (lower precision).
- **File writes: none by the plugin.** The hook reads one JSON event from stdin and writes at most one JSON object to stdout. The CLI reads bundled data and prints to stdout. ZCode manages installation files itself.
- **Command execution:** the hook launches `node <plugin_root>/hooks/trigger-hook.mjs` locally (3s timeout); the skill asks the agent to run `node <plugin_root>/scripts/plugin-cat.mjs match ...` (local, read-only). No downloads, no package installs, no arbitrary shell commands.
- **Hooks:** one `UserPromptSubmit` hook. Every user prompt starts the local script, which exits silently unless the prompt is at least 12 characters, contains project/plan-like signal words (e.g. 项目 / 计划 / 做一个 / 游戏 / 网站), and does not already mention `plugin-cat` / `找插件`. When it matches, it injects one short reminder telling the model to call the `plugin-cat` skill first (and to ignore it if a check was already done or plugins are not needed). The hook does not log or store prompt content.
- **MCP servers: none.**
- **Permissions:** no special permissions, credentials or environment variables are required. The plugin does not read user files other than its own bundled data.

## Data sources and freshness

The bundled catalog is a snapshot built on **2027-01-01**:

| Source | Entries | Notes |
|---|---|---|
| ZCode official marketplace listing (`zcode-plugins-official`) | 82 | Names, versions and Chinese descriptions from the public marketplace manifest; capability tags and prerequisites are hand-mapped by the author |
| Publicly listed Claude Code plugins/skills (claude.com marketplace top list snapshot, 2026-11-10; `anthropics/skills`) | 15 | Install counts are third-party snapshot figures, not live data; most are labeled `community` trust |
| Generic MCP servers for Trae / DeepSeek Harness (filesystem, playwright, context7, github, sequential-thinking) | 5 | `host_verified: false` — in-host availability/config has not been verified |

Catalog metadata can become **stale**; pricing, permissions, prerequisites and install steps must be confirmed in the target host's marketplace. The plugin is a recommendation aid, not a security audit or an endorsement. 7 comparison cards are included in `pending` state; no test scores or "verified" claims are included in this version.

## Privacy

The plugin does not send or store user prompts, plans or any personal data. All matching happens locally against bundled files. No third-party services are contacted.

## Third-party materials and licenses

- Plugin code, skill, command, hook and bundled data: **MIT License**.
- Plugin names, descriptions and marketplace metadata are derived from the public listings of the respective plugins/marketplaces and belong to their respective owners. They are included only for identification and comparison; no third-party code, binary, font or image assets are bundled.
- "ZCode", "Claude Code", "Trae" and "DeepSeek" are referenced only to describe host compatibility; no affiliation or endorsement is implied.

## Install and use

- Install from the ZCode plugin marketplace (after acceptance) or via a local marketplace.
- Start a **new session** after enabling the plugin (plugin hooks and skills are loaded at session start).
- Try: `/find-plugin 我想做一个 2D 小游戏，有画面、有音效` or simply describe a project plan. If the automatic reminder does not fire, `/find-plugin` and selecting the `plugin-cat` skill from the composer still work.
- To add a project-level rule, append to `AGENTS.md`:

  ```markdown
  ## Plugin Cat
  After the user describes a project plan or requirement and before starting execution, call the plugin-cat skill to check capability gaps; only recommend plugins when a capability is actually missing.
  ```

## Files

```text
plugin-cat/
├── .zcode-plugin/plugin.json
├── skills/plugin-cat/SKILL.md
├── commands/find-plugin.md
├── hooks/hooks.json
├── hooks/trigger-hook.mjs
├── scripts/plugin-cat.mjs
├── scripts/lib/{catalog.js,recommender.js}
├── data/{taxonomy.json,plugins.json,cards.json}
├── references/{catalog.md,matching-rules.md}
├── README.md
└── README_CN.md
```

## License

MIT
