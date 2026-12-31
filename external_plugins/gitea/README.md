# Gitea

[中文文档](./README_CN.md)

Gitea integration for ZCode: token-based authentication plus issue,
pull-request, repository, label, milestone, release, organization, and
Gitea Actions management, all through the Gitea REST API (`/api/v1`).
Works with gitea.com and self-hosted instances.

Mirrors the coverage of the GitHub plugin where Gitea has equivalents (no
Codespaces or gists, which Gitea does not have in core).

## Components

- **MCP server** (`mcp/server.mjs`): a zero-dependency Node.js (≥ 18) stdio
  server with 33 tools. `mcp/run-node.sh` finds a Node runtime even when ZCode
  Desktop starts without your shell `PATH` (it checks `PATH`, then nvm, then
  Homebrew and system locations). It is a POSIX shell script, so macOS and
  Linux are supported.
- **Skills**: `setup`, `issue`, `pr`, `repo`, `release`, `actions`.

## Requirements

- Node.js 18 or newer.
- A Gitea instance and an API token for it.

## Configuration

No secrets are stored in the plugin. Environment variables take precedence
over the config file:

| Source | Keys |
|---|---|
| Environment | `GITEA_URL`, `GITEA_TOKEN` (optionally `GITEA_MCP_CONFIG`) |
| Config file | `~/.config/gitea/mcp.json` → `{"url": "...", "token": "..."}` (0600) |

Create a scoped token in Gitea under **Settings → Applications → Access
Tokens**: `read:user`, `read/write:repository`, `read/write:issue`,
`read:organization` (add `write:organization` to create organization
repositories), and optionally `read:misc` for the instance version.

The `setup` skill walks through this and verifies it with the `whoami` tool.

Scope traps:

- A token with only `write:repository` (typical for git push automation)
  **cannot read issues**. A 403 there is a scope problem, not a permission
  problem.
- Scopes are fixed per token; regenerating a token never widens an old one.

## Tools

whoami; list_repos, search_repos, get_repo, create_repo, edit_repo,
delete_repo (confirm-gated), list_branches, list_tags; list_issues,
search_issues, get_issue (+recent comments), create_issue, edit_issue
(close/reopen), add_comment; list_labels, create_label, set_issue_labels
(replaces the set); list_milestones, create_milestone, edit_milestone;
list_prs, get_pr (+status checks, optional diff), create_pr, edit_pr,
merge_pr (merge/rebase/rebase-merge/squash/ff-only); list_releases,
create_release; list_orgs; list_action_runs, dispatch_workflow,
list_secrets, set_secret.

## Compact output

Raw Gitea responses are large: a single pull request embeds two complete
repository objects, and every user object carries avatars and profile
fields. Each tool maps the response to the fields an agent needs:

- **Lists** print one line of `{page,count,more,total}` followed by one compact
  JSON row per item. Rows contain no bodies. `page` and `limit` (≤ 50) control
  paging.
- **Create and edit** tools return only the number or id, title, state and
  URL.
- **`get_issue`** returns the issue and its 20 most recent comments
  (`last_comments` changes this). Bodies are clipped at 6000 characters and
  comments at 1500; `full: true` returns them unclipped.
- **`get_pr`** includes mergeability, change stats and the head commit's
  status checks. `include_diff: true` appends the raw diff, clipped at
  `max_diff_chars` (default 20000).

Measured against a real instance, `create_pr` output dropped from about 12,000
characters to about 200, and a 20-item `list_issues` from over 60,000
(previously truncated) to about 3,700.

## Network access and side effects

- **Network**: the MCP server makes HTTPS requests only to the Gitea URL you
  configure. It contacts no other service and collects no telemetry.
- **Files read**: `~/.config/gitea/mcp.json` (or the `GITEA_MCP_CONFIG` path).
  The plugin writes no files; the `setup` skill gives you commands to create
  that file in your own terminal, so the token never passes through the
  conversation.
- **Commands**: `run-node.sh` starts Node.js. Skills may run read-only `git`
  commands such as `git remote get-url origin` to work out the repository.
- **Writes to Gitea**: create/edit/merge/delete tools change data on your
  instance. The skills tell the agent to confirm with you before every write.
  `delete_repo` additionally requires `confirm: true`.
- **Secrets**: `set_secret` values pass through the conversation and tool
  logs; use the Gitea web UI for high-value secrets. `list_secrets` returns
  names only.
- No hooks are installed.

## License

Apache-2.0. See [LICENSE](./LICENSE). No third-party code or assets are
bundled.
