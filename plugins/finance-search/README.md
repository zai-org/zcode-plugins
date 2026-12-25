# Financial Search (finance-search)

[中文](./README_CN.md)

MCP service for financial web, news, and research-material search. This plugin exposes remote MCP tools independently; it contains no commands, skills, agents, or hooks.

## Usage

1. Install and enable “Financial Search” in the ZCode plugin manager.
2. Confirm that the MCP tools below are available in the session, then ask a question. For example:

> Search for recent news and research materials about the semiconductor industry, with publication dates and source links.

The Agent should discover the service through the current host tool mechanism and follow its actual input schema; do not guess tool names or arguments. The server namespace is `plugin:finance-search:<server-key>`. This plugin has no slash commands.

## MCP service

| Server key | ToolHub route suffix |
| --- | --- |
| `finance-search` | `finance_search_mcp/default` |

The authoritative configuration is `mcpServers` in [`.mcp.json`](./.mcp.json), discovered automatically at the plugin root. The service uses remote HTTP at `${ZCODE_BASE_URL}/api/v1/toolhub/mcp/`.

## Authentication and access

A ZCode login is required. The host injects authentication through `auth: {type: zcode_official, provider: jwt_token}`; no vendor API key, ToolHub token, or account needs to be configured. ZCode proxies requests to ToolHub and supplies the service-side identity and billing context. Access and pricing follow the current server policy; this package does not define prices or promise permanent free access. The existing `requiresPaidPlan` marketplace hint is retained; it does not enforce installation or billing.

Currently available only in the domestic test environment; not offered in overseas deployments.

If tools are missing, check that the plugin is enabled. For authentication, access, or availability failures, check the login, account permissions, and deployment environment. Report query failures without fabricating data.

## Scope and side effects

The plugin runs no local program, writes no files, and installs no runtime dependencies. Queries go through the ZCode gateway to the remote service. The package contains neither direct vendor endpoints nor credentials, and does not depend on any financial-domain skill or expert plugin.

Starting with the 0.2 series, this plugin only provides financial search. If you used SEC filing search in the 0.1 series, install the separate [SEC plugin](../sec-search/README.md).

If legacy finance workflow plugins are already installed, disable or uninstall them in the plugin manager to avoid duplicate data-source registrations. Updating the marketplace does not uninstall them automatically.
