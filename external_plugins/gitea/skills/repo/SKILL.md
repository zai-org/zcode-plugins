---
name: repo
description: Create, find, inspect, edit, and delete Gitea repositories, and list their branches and tags. Use when the user wants to manage repositories themselves rather than issues or PRs inside them.
---

# Gitea Repositories

Work with repositories through the gitea MCP tools (`list_repos`,
`search_repos`, `get_repo`, `create_repo`, `edit_repo`, `delete_repo`,
`list_branches`, `list_tags`, `list_orgs`). Tool names may carry a plugin
prefix — match on the trailing name.

## Arguments

$ARGUMENTS

**Format:** `[action] [args...]`

- `list [org:<name>|user:<name>]` - List repositories (default: your own)
- `search <query>` - Search repositories by keyword
- `view <owner/name>` - Inspect one repository
- `create <name>` - Create a repository
- `edit <owner/name>` - Edit settings (description, visibility, …)
- `delete <owner/name>` - Delete a repository (destructive)
- `branches` / `tags` `<owner/name>` - List branches or tags

## Instructions

### List / Search

- `list_repos` with `target: "mine"`, `target: "org"` (+ `org`), or
  `target: "user"` (+ `username`). Paginated (`page`, `limit` ≤ 50).
- `search_repos` for keyword search instance-wide.
- Summarize as a compact table: full name, visibility, description,
  updated_at, open issues.

### View

`get_repo` — report description, default branch, visibility, permissions,
size, and clone URLs.

### Create

Confirm with the user before calling `create_repo`: name, target (personal
account or an organization from `list_orgs`), description, visibility
(**defaults to private** — confirm before creating anything public),
default branch (`main`), and whether to auto-init with a README. Report the
clone URLs from the response.

### Edit

Show the current values from `get_repo` and the proposed changes; call
`edit_repo` only after confirmation. Editable: description, private,
default_branch, archived, has_issues, has_pull_requests, has_wiki, website.

### Delete — destructive

1. Require the user to state the full `owner/name` explicitly.
2. Show repository stats (from `get_repo`: size, open issues, stars) and
   warn that issues, PRs, releases, and settings are deleted permanently
   and the name becomes creatable by others.
3. Ask for a final explicit yes. Only then call `delete_repo` with
   `confirm: true`. Never batch deletes.

## Error Handling

- 403 creating in an org → token lacks `write:organization`.
- 404 → check owner/name spelling, or the token can't see a private repo.
- Deleting a repo with a mirror or wiki still works; deleting the last copy
  of anything unbacked-up is the user's call — surface the risk, don't block.
