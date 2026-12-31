---
name: release
description: List and create Gitea releases (tags, titles, and Markdown release notes). Use when the user wants to publish or review version releases on Gitea.
---

# Gitea Releases

Work with releases through the gitea MCP tools (`list_releases`,
`create_release`, `list_tags`). Tool names may carry a plugin prefix — match
on the trailing name.

## Arguments

$ARGUMENTS

**Format:** `[action] [args...]`

- `list` - List releases (default action)
- `create <tag>` - Create a release

## Resolving the repository

Resolve `"owner/name"` from the explicit argument, else the `origin` remote
(`git remote get-url origin`), else ask. State it before any write.

## Instructions

### List

`list_releases` — show tag, title, prerelease/draft flags, publish date, and
a one-line summary of the notes. Drafts are included when the token has
permission; label them clearly.

### Create

1. Gather: `tag_name` (required), title (defaults to the tag), release notes,
   draft/prerelease flags, and — when the tag does not exist yet —
   `target_commitish` (branch or SHA; defaults to the default branch).
2. Check `list_tags` / `list_releases` first: warn if the tag or an identical
   release already exists.
3. Draft the release notes from commits since the previous release when the
   repo is local (`git log --oneline <prev_tag>..`); show the user the full
   draft — tag, target, title, notes, flags — and get explicit confirmation.
4. Call `create_release`; report the release URL.

Release assets (attachments) are not covered by the API tools — point the
user to the web UI upload on the created release.

## Error Handling

- 409 → the tag or release already exists.
- 403 → token lacks `write:repository`.
- If `whoami` has not run this session, run it before creating.
