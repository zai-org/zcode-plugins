# Mozlen Trademark

[中文](./README_CN.md)

Query China trademark filings, similarity, status, and IP portfolio data in Mozlen via ZCode ToolHub.

## Usage

Sign in to ZCode (CN) with an eligible Coding Plan, then install and enable Mozlen Trademark in the plugin marketplace (or install it automatically as a dependency of **Legal (`legal`)**). For example, ask the agent:

> Search trademark registrations for "智谱" in Class 42 and list their registration numbers and status.

## HTTP MCP endpoints

| Server | ToolHub service and channel |
| --- | --- |
| `mozlen` | `mozlen_mcp/default` |

The host reads [the MCP declaration](./.mcp.json) and sends authenticated requests (`zcode_official` / `jwt_token`) to the configured ToolHub environment. Query terms are sent to the remote service; no provider API key is stored in this plugin. This plugin has no local executable or file-writing hook.
