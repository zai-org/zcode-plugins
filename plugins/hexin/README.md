# RoyalFlush iFinD (hexin)

[简体中文](./README_CN.md)

MCP services for RoyalFlush iFinD stock, global stock, index, fund, and bond data. This plugin only wraps remote MCP services; it contains no commands, skills, agents, or hooks.

## Usage

1. Install and enable **同花顺 / RoyalFlush iFinD** in the ZCode plugin manager.
2. Confirm that the MCP tools below are loaded in your session, then ask a natural-language question. For example:

> Use RoyalFlush iFinD to retrieve the latest available share price for Kweichow Moutai, with the data date and source.

Agents should select the service from tools discovered in the current session and follow its tool schema instead of guessing tool names. The server namespace is `plugin:hexin:<server-key>`. This plugin has no slash commands.

## MCP services

| Server key | ToolHub route suffix |
| --- | --- |
| `hexin-stock` | `ifind_mcp/stock` |
| `hexin-global-stock` | `ifind_mcp/global-stock` |
| `hexin-index` | `ifind_mcp/index` |
| `hexin-fund` | `ifind_mcp/fund` |
| `hexin-bond` | `ifind_mcp/bond` |

The `mcpServers` field in [`.mcp.json`](./.mcp.json) is authoritative. ZCode automatically discovers this file at the plugin root. All services use remote HTTP with the URL prefix `${ZCODE_BASE_URL}/api/v1/toolhub/mcp/`.

## Authentication and access

A ZCode login is required. The host injects authentication through `auth: {type: zcode_official, provider: jwt_token}`; no vendor API key, ToolHub token, or account needs to be configured. ZCode proxies requests to ToolHub and supplies the service-side identity and billing context. Access and pricing follow the current server policy; this package does not define prices or promise permanent free access. The existing `requiresPaidPlan` marketplace hint is retained; it does not enforce installation or billing.

Currently available only in the domestic test environment; not offered in overseas deployments.

If tools are missing, check that the plugin is enabled. For authentication, access, or availability failures, check the login, account permissions, and deployment environment. Report query failures without fabricating data.

## Scope and side effects

The plugin itself runs no local programs, writes no files, and installs no dependencies. Queries are sent to remote services through the ZCode gateway; the plugin contains neither direct vendor endpoints nor credentials.

This plugin installs and works independently of financial-domain skills or expert plugins. If legacy finance workflow plugins are already installed, disable or uninstall them in the plugin manager to avoid duplicate data-source registrations.
