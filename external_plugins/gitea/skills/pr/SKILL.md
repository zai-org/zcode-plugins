---
name: pr
description: Create, view, list, review, comment on, merge, and close Gitea pull requests. Use when the user wants to manage pull requests or review diffs in Gitea.
---

# Gitea Pull Requests

Work with PRs through the gitea MCP tools (`list_prs`, `get_pr`, `create_pr`,
`edit_pr`, `merge_pr`, `add_comment`). Tool names may carry a plugin prefix —
match on the trailing name.

## Arguments

$ARGUMENTS

**Format:** `[action] [args...]`

- `list` - List open pull requests
- `view <number>` - View a PR (add `--diff` for the diff)
- `create <title>` - Open a pull request (default action)
- `merge <number>` - Merge a PR
- `close <number>` / `reopen <number>` - Change state
- `comment <number> <text>` - Comment on a PR

## Resolving the repository

Resolve `"owner/name"` from the explicit argument, else the `origin` remote
(`git remote get-url origin`), else ask. State it before any write.

## Instructions

### Create PR (default)

1. Determine `head` (source branch containing the work) and `base` (target
   branch). Verify `head` exists via `list_branches`; for same-repo branches
   pass the bare name, for forks pass `"username:branch"`.
2. Draft title and body from the commits between base and head if the repo
   is local (`git log --oneline base..head`).
3. Show resolved repo, head → base, title, and body. Create with `create_pr`
   **only after explicit confirmation**. Report the PR number and URL.

### View / List

- `get_pr` returns the PR including `mergeable`, change stats and `checks`
  (commit-status results for the head commit); the body is clipped at 6000
  chars unless `full: true`. `include_diff: true` appends the raw diff,
  clipped at `max_diff_chars` (default 20000) — for large PRs ask about
  specific files rather than paging the whole diff.
- Comments are not part of `get_pr`; use `add_comment` to reply and
  `get_issue` (same index) to read the comment thread.

### Merge

1. `get_pr` first: confirm state is open, `mergeable` is true, and report
   CI/status checks if present.
2. Confirm with the user: PR number/title, merge style
   (`merge` commit / `rebase` / `rebase-merge` / `squash` /
   `fast-forward-only` — default `merge`), and any custom merge title or
   message.
3. Call `merge_pr`. If it fails with 405/conflict, re-fetch `merge_pr`-able
   state and report the blocker (conflicts, changed base, checks) instead of
   retrying blindly.

### Close / Reopen / Comment

Fetch first, show state and title, confirm, then `edit_pr` with
`state: "closed"` (or `"open"`). Comments via `add_comment` with the same
index as the PR.

## Error Handling

- 409/405 from `merge_pr` — read the message: usually conflicts or a
  required-status failure.
- 403 usually means missing `write:repository` scope — suggest the gitea
  setup skill.
- If `whoami` has not run this session, run it before the first write.
