# Jianwei Data

[中文](./README_CN.md)

Search company and bond announcements and IPO review records in Jianwei Data.

## Usage

Sign in to ZCode with an eligible Coding Plan, then install and enable Jianwei Data in the plugin marketplace. For example, ask the agent:

> Find the latest annual report announcement for Ping An Bank and include its date and source.

## HTTP MCP endpoints

| Server | ToolHub service and channel |
| --- | --- |
| `jianwei` | `jianwei_mcp/default` |

The host reads [the MCP declaration](./.mcp.json) and sends authenticated requests to the configured ToolHub environment. Query terms are sent to the remote service. This plugin has no local executable or file-writing hook.
