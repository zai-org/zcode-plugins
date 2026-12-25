# DreamAgent

[中文文档](./README_CN.md)

Build, deploy and manage real applications from chat. This plugin connects
ZCode to the [DreamAgent](https://dreamagent.cloud) MCP server, so your agent
can create and run complete projects — websites, Telegram bots, Discord bots,
AI agents — and keep editing them with natural-language instructions.

`streamable-http` · OAuth 2.1 + PKCE · 24 tools · hosted at
`https://mcp.dreamagent.cloud/mcp`

## What it can do

- **Create projects** from a description: websites, Telegram bots, Discord
  bots, AI agents. DreamAgent writes the code, runs it, and deploys it to a
  public URL automatically.
- **Watch builds** — check project status, list projects, follow the build
  and deployment progress.
- **Edit by chat** — send instructions like "add a /pricing page" or "fix the
  login bug"; DreamAgent's agent edits the code, rebuilds and redeploys.
- **Precise file edits** with version history and restore.
- **Live screenshots** of any deployed page.

## Install

Install it from the ZCode plugin marketplace (Plugins → add marketplace
`nivethaug/zcode-plugins` is not needed when using the official marketplace),
or point any MCP client at:

```json
{
  "mcpServers": {
    "dreamagent": {
      "type": "http",
      "url": "https://mcp.dreamagent.cloud/mcp"
    }
  }
}
```

## Sign-in

The first call opens a browser sign-in (OAuth 2.1 + PKCE) for your
[DreamAgent](https://dreamagent.cloud) account; tokens expire and rotate
automatically. A DreamAgent API key sent as `Authorization: Bearer …` works
too.

## Network access and side effects (disclosure)

- The plugin talks only to `https://mcp.dreamagent.cloud` (the MCP server)
  and `https://api.dreamagent.cloud` / your project domains (the results of
  its own tools, e.g. screenshots).
- Tools act on **your DreamAgent account**: they can create, modify and
  delete projects, change files inside them, and publish sites to public
  URLs. Deleting a project removes its server, database and DNS records.
- Creating and editing projects consumes your DreamAgent plan's AI credits.
- No local files are read or written; the plugin ships no commands, hooks or
  local processes — it is a pure remote MCP client configuration.

## Third-party services

- [DreamAgent](https://dreamagent.cloud) (the service this plugin connects
  to) — plugin code is MIT-licensed; the service is provided under the
  DreamAgent terms at [dreamagent.cloud](https://dreamagent.cloud).

## Support

- Documentation: https://dreamagent.cloud/documentation
- Issues: https://github.com/nivethaug/dreamagent-mcp-server/issues
- Contact: https://dreamagent.cloud/support
