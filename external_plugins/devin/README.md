# Devin plugin

[中文文档](./README_CN.md)

The Devin MCP server (`https://mcp.devin.ai/mcp`): repository documentation for
public **and** private repositories, wiki generation, and the organization-wide
`devin_*` tools.

## Configuration

```json
{
  "mcpServers": {
    "devin": {
      "type": "http",
      "url": "https://mcp.devin.ai/mcp",
      "headers": {
        "Authorization": "Bearer ${user_config.api_key}",
        "X-Org-Id": "${user_config.org_id}"
      },
      "timeoutMs": 120000
    }
  }
}
```

## Authentication

**API key only.** The endpoint advertises an MCP OAuth 2.1 challenge
(`scope: devin`, authorization code + PKCE, login at `app.devin.ai`), but its
authorization server `https://api.devin.ai` publishes **no dynamic client
registration endpoint** (`registration_endpoint` absent, `POST /oauth/register`
returns `404 "No such endpoint"`). ZCode's callback URI also uses a random local
port, so a statically pre-registered client cannot be used either — no browser
login can complete against this server.

The supported path is the Devin API key, sent as `Authorization: Bearer <key>`
(create one at https://app.devin.ai/settings/api-keys). The key is stored as a
sensitive plugin setting and never enters the repository.

Note that the server only rejects an invalid key when a tool is called, so a
successful connection does not prove the key is valid.

## Settings (Plugin Management → devin)

| Setting | Header | Purpose |
|---|---|---|
| `api_key` | `Authorization: Bearer …` | Required. Authenticates the session. |
| `org_id` | `X-Org-Id` | Selects the Devin organization the organization-scoped tools act in. Without it the server resolves the first organization the key belongs to; one request targets one organization. |

## Security and side effects

- **Network access**: every tool call is an HTTPS request to `https://mcp.devin.ai`.
  Repository contents and the questions you ask are visible to Devin.
- **Credentials**: the API key is sent on every request as a bearer token. It is
  stored as a sensitive plugin setting in the client's own credential store; the
  plugin ships no code that reads it beyond the MCP declaration, and the
  repository contains no credential.
- **Server-side effects**: `generate_wiki` and the organization `devin_*`
  tools (sessions, automations, code scans, billing tags, integrations) change
  state in the user's Devin organization. `generate_wiki` runs only on an
  explicit request; the other tools act only when the user asks for them.
- **No local execution**: the plugin contains no scripts, hooks or commands — it
  is a manifest, one MCP declaration and one skill.
- **No file writes**: nothing is written to the workspace or to the plugin
  directory.

## Attribution

- The MCP endpoint `https://mcp.devin.ai/mcp` and the Devin and DeepWiki
  services, documentation and trademarks are operated by **Cognition AI**.
- This plugin is an unofficial, community-maintained integration. It is not
  affiliated with, endorsed by, or sponsored by Cognition or Z.ai.
- The plugin's own source code is MIT licensed (see `LICENSE`). The Devin
  service is governed by Cognition's own terms and privacy policy.

## Files

- `.zcode-plugin/plugin.json` — manifest and user settings
- `.mcp.json` — MCP server definition
- `skills/devin/SKILL.md` — tool workflow, authentication and organization notes
