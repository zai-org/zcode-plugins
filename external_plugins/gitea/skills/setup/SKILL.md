---
name: setup
description: Configure and verify Gitea authentication for the gitea plugin (instance URL plus scoped API token in ~/.config/gitea/mcp.json). Use when whoami fails, the token was rejected or lacks a scope, the user wants to switch instances, or before the first use of any other gitea skill.
---

# Set Up Gitea Access

Guide the user through minting a scoped API token and configuring the gitea
MCP server, then verify with the `whoami` tool. The plugin is generic: any
Gitea instance works.

## Arguments

$ARGUMENTS

**Format:** `[url]` — the Gitea base URL (e.g. `https://gitea.example.com`),
optional; default is the instance already configured.

## Instructions

1. Run the `whoami` tool. If it returns a user plus `token_scopes`, setup is
   already working — report the user, URL, instance version, and scopes, then
   stop.

2. If whoami returns the not-configured error, agree on the instance URL with
   the user, then have **the user** run these commands in their own terminal
   (never ask them to paste a token into chat):

   ```bash
   mkdir -p ~/.config/gitea
   chmod 700 ~/.config/gitea
   umask 177
   cat > ~/.config/gitea/mcp.json <<'EOF'
   {
     "url": "https://gitea.example.com",
     "token": "PASTE_TOKEN_HERE"
   }
   EOF
   ```

   Then instruct them to mint the token first: in the Gitea web UI under
   **Settings → Applications → Access Tokens → Generate New Token**, with the
   token name of their choice and these scopes (Gitea 1.19+):

   - `read:user` (whoami)
   - `read:repository` + `write:repository` (repos, branches, tags, reading
     PRs/issues of private repos, releases)
   - `read:issue` + `write:issue` (issues, labels, milestones, comments)
   - `read:organization` (org listings and org repos; add
     `write:organization` if they will create org repositories)
   - `read:misc` (instance version — optional)

   Scope gotchas worth stating to the user:

   - A token with only `write:repository` (common for git push automation)
     **cannot read issues** — 403s on issue endpoints are a scope problem,
     not a permission problem.
   - Scopes are per-token; generating a new token does not widen old ones.

   Environment-variable alternative (checked before the config file):
   `GITEA_URL` and `GITEA_TOKEN` — useful for CI or ephemeral sessions.

3. After the user confirms the file is written, run `whoami` again. Report:
   the authenticated user, the URL, the instance version, and the exact
   scopes the server reports. Cross-check the scopes against the list above
   and flag any missing ones with the operations they would break.

4. Do not create, modify, or delete any Gitea resource as part of setup.

## Important

- Never claim setup succeeded until `whoami` returns a user.
- Never ask the user to paste a token, password, or TOTP into chat; the token
  goes from their browser into the config file, never through the agent.
- The config file must stay 0600 — the commands above enforce it via umask.
