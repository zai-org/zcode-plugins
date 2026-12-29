# FaTianShi

[中文](./README_CN.md)

Find Chinese contract templates in FaTianShi and prepare documents from a selected template.

## Usage

Sign in to ZCode with an eligible Coding Plan, then install and enable FaTianShi in the plugin marketplace. For example, ask the agent:

> Search for confidentiality agreement templates and list one matching template title.

## HTTP MCP endpoints

| Server | ToolHub service and channel |
| --- | --- |
| `templates` | `fatianshi_mcp/template` |

The host reads [the MCP declaration](./.mcp.json) and sends authenticated requests to the configured ToolHub environment. Query terms are sent to the remote service. This plugin has no local executable or file-writing hook.

Searching the template library is read-only. When you request a contract draft or a revision, the service can create a remote copy, upload a document, save its fields and generate a download link.
