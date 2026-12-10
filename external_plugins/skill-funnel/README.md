# Skill Funnel

[中文文档](./README_CN.md)

**Skill Funnel** is a zero-dependency ZCode plugin that replaces eager, context-bloating skill listings with a **three-tier lazy-loading funnel** and **deferred MCP routing**.

When you accumulate dozens of `SKILL.md` files, ZCode's native eager skill listing approaches its 20,000-character budget and truncates descriptions before the model ever sees them. Skill Funnel keeps your prompt lean by indexing lazy skills out of band and injecting only the exact skill needed for the current file or prompt.

## How It Works

```text
SessionStart (compact|clear) ──► Reset per-session deduplication cache
PreToolUse (Read|Edit|Write) ──► L1: Path glob match & monorepo subdir lazy discovery (~local, 0 API calls)
UserPromptSubmit             ──► L2: Explicit @skill:<name> / #<name> & regex triggers (short-circuits L3)
                             ──► L3: Local BM25 + optional TypeSafe Jev / local OpenAI-compatible rerank
                             ──► Deferred MCP hints (suggests LocalToolSearch when relevant)
Resident MCP (alwaysLoad)    ──► skill_search / skill_load / skill_status / mcp_hint_search
```

- **L1 (`PreToolUse: Read|Edit|Write`)**: Pure local path-scoped matching (`paths` globs in frontmatter) plus dynamic monorepo subdirectory discovery (`<subdir>/.zcode/lazy-skills/`).
- **L2 (`UserPromptSubmit` fast path)**: Deterministic `@skill:<name>`, `#<name>`, or frontmatter `triggers` regexes short-circuit before L3.
- **L3 (`UserPromptSubmit` semantic routing)**: Filters low-signal turns (e.g. "ok", "thanks"), redacts secrets/code blocks/local usernames before any outbound call, and scores candidates using TypeSafe Jev calibrated probabilities (`exists` + `best`), a local OpenAI-compatible model, or pure local BM25 (`rerankProvider: "none"`). Always fails open to local BM25 on timeout or network error.
- **Size-aware injection & compact reset**: High-confidence skills (`>= 0.75`) whose body fits within `6 KB` (and `12 KB` turn budget) are injected inline; larger skills or medium-confidence matches (`>= 0.35`) emit compact `<lazy-skill-hints>` for on-demand loading via `skill_load`. `SessionStart (compact|clear)` resets per-session deduplication so skills can re-activate after compaction.
- **Full 3-level progressive disclosure**: Level 1 keeps metadata out of the startup system prompt; Level 2 loads `SKILL.md` inline or via `skill_load({"id": ...})` (including dynamically discovered monorepo subdirectory skills) and records loads in session state; Level 3 recursively indexes bundled files (`references/`, `templates/`, `scripts/`, etc.) so the agent fetches them on demand via `skill_load({"id": ..., "file": ...})`.
- **Visibility & `/skill-status`**: Injected and loaded skills instruct the agent to cite active skills concisely (`> [skill-funnel] Active skill: ...`), hooks display live `statusMessage` feedback while running, and the `/skill-status` slash command inspects active skills and routing stats for the current session.
- **Deferred MCP synergy**: Keeps only its 4 tiny tools `alwaysLoad: true`, while pairing with ZCode's `toolSearchMode: "auto"` to emit `<deferred-mcp-hints>` reminding the agent to load deferred MCP servers via `LocalToolSearch`.

## Installation

### Option 1: Official ZCode Marketplace

Install **Skill Funnel** directly from ZCode's **Plugin Marketplace** once published.

### Option 2: Direct from GitHub

1. In ZCode, open **Plugin Marketplace → Add → Add Plugin Marketplace**.
2. Add GitHub repository: `joslynSmall/skill-funnel` (or clone locally and add the directory).
3. Install and enable **Skill Funnel**, then start a new task.

## Skill Directory Layout

Skill Funnel scans these directories in priority order (first match wins on duplicate `id`):

1. `<project>/.zcode/lazy-skills/`
2. `~/.zcode/lazy-skills/`
3. `~/.agents/skills/`
4. Any comma-separated paths in plugin option `extraSkillDirs`

To move personal skills out of ZCode's eager startup listing:
- Move standalone skills from `~/.zcode/skills/` into `~/.zcode/lazy-skills/`.
- If you share `~/.agents/skills/` with other tools, keep them on disk and disable their native eager loading in `~/.zcode/cli/config.json` (`skill["<path>/SKILL.md"] = { "enable": false }`).

### Optional Skill Frontmatter Fields

```yaml
---
name: deploy-guard
description: Deployment and reverse-proxy verification checklist.
when_to_use: Editing Nginx configs, systemd units, or release scripts
paths:
  - "deploy/nginx*.conf"
  - "deploy/**/*.sh"
triggers:
  - "(?i)canary|rollback"
mode: auto # auto | path-only | manual
priority: 10
---
```

### Custom Deferred MCP Hints (Optional)

Create `~/.zcode/lazy-skills/mcp-hints.json` to customize descriptions and trigger keywords for your deferred MCP servers:

```json
{
  "my-mcp-server": {
    "description": "Internal wiki and issue tracker tools.",
    "keywords": ["my-wiki", "issue tracker"]
  }
}
```

## Configuration (`userConfig`)

| Option | Default | Description |
| --- | --- | --- |
| `rerankProvider` | `jev` | L3 semantic reranker: `jev` (TypeSafe Jev), `openai-compatible` (local/custom endpoint), or `none` (local BM25 only) |
| `typesafeApiKey` | `""` | Optional override for `TYPESAFE_API_KEY` (sensitive); leave empty to read `TYPESAFE_API_KEY` env var or `~/.zcode/skill-funnel.env` (`0600`) |
| `localLlmBaseUrl` | `""` | Base URL (e.g. `http://127.0.0.1:11434/v1`) when `rerankProvider` is `openai-compatible` |
| `localLlmModel` | `""` | Model ID when `rerankProvider` is `openai-compatible` |
| `rerankTimeoutMs` | `5500` | Timeout in ms before silently falling back to local BM25 |
| `autoInjectThreshold` | `0.75` | Minimum score (`0–1`) to inject a skill body inline |
| `hintThreshold` | `0.35` | Minimum score (`0–1`) to emit a compact `skill_load` hint |
| `extraSkillDirs` | `""` | Comma-separated additional skill directories |
| `enableMcpHints` | `true` | Emit `<deferred-mcp-hints>` for configured deferred MCP servers |

## Requirements, Permissions & Side Effects

- **Runtime**: Node.js `>= 20.0.0`. Zero third-party npm dependencies (uses Node.js built-in modules only).
- **Hooks registered**: `SessionStart` (`startup|resume|compact|clear`), `PreToolUse` (`Read|Edit|Write`), and `UserPromptSubmit`.
- **MCP server**: Spawns a local stdio MCP server (`src/mcp-server.mjs`) exposing `skill_search`, `skill_load`, `skill_status`, and `mcp_hint_search`. It also binds an authenticated loopback-only HTTP bridge (`127.0.0.1`, random ephemeral port, `0600` token file) so short-lived hook processes reuse the warm in-memory index.
- **Filesystem reads**: Scans configured lazy-skill directories, optional `<subdir>/.zcode/lazy-skills/`, `~/.zcode/cli/config.json` (read-only, to list deferred MCP server names), `~/.zcode/lazy-skills/mcp-hints.json`, and optional `~/.zcode/skill-funnel.env` (`0600`, for `TYPESAFE_API_KEY`).
- **Filesystem writes**: Writes only to the plugin data directory (`ZCODE_PLUGIN_DATA`, fallback `~/.zcode/local-plugins/.skill-funnel-data/`): `bridge.json` (`0600`), `index-cache.json`, and per-session deduplication files `sessions/<sessionId>.json` (auto-pruned after 7 days). Never modifies repository files.
- **Network access**:
  - When `rerankProvider` is `none`: **zero outbound network requests** (100% local).
  - When `rerankProvider` is `jev` and a key is configured: sends a **sanitized** prompt excerpt (max 500 chars; code fences, API keys, bearer tokens, long hex/base64 strings, and OS usernames stripped) plus candidate skill summaries to `https://api.typesafe.ai/v1/systemone` (or `TYPESAFE_BASE_URL`).
  - When `rerankProvider` is `openai-compatible`: sends the sanitized prompt excerpt and candidate skill summaries to your configured `localLlmBaseUrl`.
- **Third-party code & assets**: None. All source code and `assets/icon.png` are original work licensed under the [MIT License](./LICENSE).

## Local Testing

```bash
node test/smoke-test.mjs
# Optional live TypeSafe Jev test (requires TYPESAFE_API_KEY):
SKILL_FUNNEL_LIVE_JEV_TEST=1 node test/smoke-test.mjs
```

## License

[MIT](./LICENSE)
