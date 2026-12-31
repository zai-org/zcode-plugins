---
name: issue
description: Create, view, list, close, reopen, and comment on Gitea issues, and manage the labels and milestones that organize them. Use when the user wants to track or organize repository work in Gitea, not when they are referring to a pull request itself.
---

# Gitea Issues, Labels, and Milestones

Work with issues through the gitea MCP tools (`list_issues`, `get_issue`,
`create_issue`, `edit_issue`, `add_comment`, `list_labels`, `create_label`,
`set_issue_labels`, `list_milestones`, `create_milestone`,
`edit_milestone`). Tool names may carry a plugin prefix in the tool list —
match on the trailing name.

## Arguments

$ARGUMENTS

**Format:** `[action] [args...]`

- `create [title]` - Create an issue (default action)
- `view <number>` - View an issue with comments
- `list` - List open issues
- `close <number>` / `reopen <number>` - Change state
- `comment <number> <text>` - Add a comment
- `label <list|create|set> [args...]` - Manage labels
- `milestone <list|create|close> [args...]` - Manage milestones

## Resolving the repository

Every tool takes `repo` as `"owner/name"`. Resolve it in this order:
explicit argument → the `origin` remote of the current directory
(`git remote get-url origin`, strip scheme/host and `.git`) → ask the user.
Always state the resolved `owner/name` before any write.

## Instructions

### Create Issue (default)

1. If no title is given, ask or derive it from recent context.
2. Ask for the issue type (bug / feature / documentation / other) and draft a
   Markdown body (Description, Steps to Reproduce / Use Case, Expected,
   Actual, Environment for bugs).
3. Show the user the resolved repo, title, body, and any labels (`create_issue`
   takes label **ids** from `list_labels`). Create with
   `create_issue` **only after explicit confirmation**.
4. Report the resulting issue number and HTML URL.

### View / List

- `get_issue` returns the issue plus the 20 most recent comments
  (`last_comments` to change; long bodies are clipped unless `full: true`) —
  summarize state, labels,
  milestone, assignees, and the recent comment thread.
- `list_issues` supports `state` (open/closed/all) and `labels` (comma
  separated). Results are paginated (`page`, `limit` up to 50, `more` flags
  another page).

### Close / Reopen

Fetch the issue first (`get_issue`), show title and state, get confirmation,
then `edit_issue` with `state: "closed"` (or `"open"` to reopen).

### Comment

Show the issue context, confirm the rendered text, then `add_comment`. The
same tool works on pull request numbers — issues and PRs share one index
space in Gitea.

### Labels

- List with `list_labels`.
- Create with `create_label` (`color` is hex, with or without `#`;
  suggest `d73a4a` bug, `a2eeef` enhancement, `0075ca` documentation).
- `set_issue_labels` **replaces the complete label set** — read the current
  labels with `get_issue` first, union/subtract as intended, and show the
  final set to the user before calling.

### Milestones

- `list_milestones` shows progress counts; overdue is when `due_on` is past.
- Create with `create_milestone` (`due_on` accepts `YYYY-MM-DD`).
- Close/reopen with `edit_milestone` and `state`.
- To assign an issue to a milestone, use `create_issue`/`edit_issue` with the
  milestone **id** from `list_milestones` (not the title).

## Error Handling

- 403 on issue endpoints usually means the token lacks `read:issue`/
  `write:issue` — suggest the gitea setup skill.
- 404 means the repo path is wrong or the token scope can't see it.
- If `whoami` has not run this session, run it before the first write.
