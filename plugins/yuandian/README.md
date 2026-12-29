# YuanDian

[中文](./README_CN.md)

Search Chinese laws and case documents in YuanDian.

## Usage

Sign in to ZCode with an eligible Coding Plan, then install and enable YuanDian in the plugin marketplace. For example, ask the agent:

> Find the provisions governing termination of a contract and cite the law and article numbers.

## HTTP MCP endpoints

| Server | ToolHub service and channel |
| --- | --- |
| `law` | `yuandian_mcp/law` |
| `case` | `yuandian_mcp/case` |

The host reads [the MCP declaration](./.mcp.json) and sends authenticated requests to the configured ToolHub environment. Query terms are sent to the remote service. This plugin has no local executable or file-writing hook.
