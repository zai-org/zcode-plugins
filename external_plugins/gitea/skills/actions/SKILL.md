---
name: actions
description: Inspect Gitea Actions workflow runs, trigger workflow_dispatch pipelines, and manage repository Actions secrets. Use when the user wants CI/CD visibility or manual runs on a Gitea instance.
---

# Gitea Actions

Work with Gitea Actions through the gitea MCP tools (`list_action_runs`,
`dispatch_workflow`, `list_secrets`, `set_secret`). Tool names may carry a
plugin prefix — match on the trailing name.

## Arguments

$ARGUMENTS

**Format:** `[action] [args...]`

- `runs` - List recent workflow runs (default action)
- `dispatch <workflow-file> [ref]` - Trigger a manual run
- `secrets` - List secret names
- `set-secret <name>` - Create or update a secret

## Resolving the repository

Resolve `"owner/name"` from the explicit argument, else the `origin` remote
(`git remote get-url origin`), else ask. State it before any write.

## Instructions

### Runs

`list_action_runs` — summarize each task's workflow name, run number, status
(success/failure/running), commit SHA, and duration. Surface failures with
their workflow + run number; logs themselves are in the web UI
(`/actions` on the repo), which the API tools here don't fetch.

### Dispatch

1. Confirm the workflow file (e.g. `deploy.yml` under
   `.gitea/workflows/` or `.github/workflows/`) actually declares a
   `workflow_dispatch:` trigger — check the file locally or via the web UI.
2. Confirm the `ref` (branch or tag, default the default branch) and any
   `inputs` the workflow declares.
3. Show resolved repo, workflow, ref, and inputs; call `dispatch_workflow`
   only after explicit confirmation. Success returns no run id — verify with
   `list_action_runs` shortly after and report the new run.

### Secrets

- List names with `list_secrets` (values are never returned).
- `set_secret` creates or updates one secret. **The value passes through
  this conversation and tool logs** — for high-value secrets, tell the user
  to use the Gitea web UI (Settings → Actions → Secrets) instead, and only
  proceed with their explicit go-ahead.

## Error Handling

- 404 on `list_action_runs` → the instance predates the tasks API
  (needs Gitea ≥ 1.25) or Actions is disabled for the repo.
- 422 on dispatch → the workflow lacks a `workflow_dispatch` trigger, or an
  input name is wrong.
- 403 → token lacks `write:repository`.
