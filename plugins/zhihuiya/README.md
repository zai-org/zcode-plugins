# PatSnap (Zhihuiya)

[中文](./README_CN.md)

Search global patents, patent valuation, dispute risk, technology landscapes, and intangible asset intelligence in PatSnap (Zhihuiya) via ZCode ToolHub.

## Usage

Sign in to ZCode (CN) with an eligible Coding Plan, then install and enable PatSnap (Zhihuiya) in the plugin marketplace (or install it automatically as a dependency of **Legal (`legal`)**). For example, ask the agent:

> Search PatSnap for Chinese invention patents related to large language model inference acceleration and summarize the top assignees.

## HTTP MCP endpoints

| Server | ToolHub service and channel |
| --- | --- |
| `patent-dispute` | `zhihuiya_mcp/patent-dispute` |
| `patent-value` | `zhihuiya_mcp/patent-value` |
| `patent-analysis` | `zhihuiya_mcp/patent-analysis` |
| `patent-mining` | `zhihuiya_mcp/patent-mining` |
| `patent-briefing` | `zhihuiya_mcp/patent-briefing` |
| `patent-landscape` | `zhihuiya_mcp/patent-landscape` |
| `patent-visual` | `zhihuiya_mcp/patent-visual` |
| `intangible-assets` | `zhihuiya_mcp/intangible-assets` |
| `document-processing` | `zhihuiya_mcp/document-processing` |
| `patsnap-analytics` | `zhihuiya_mcp/patsnap-analytics` |
| `patsnap-web-search` | `zhihuiya_mcp/patsnap-web-search` |
| `patsnap-workspace` | `zhihuiya_mcp/patsnap-workspace` |
| `landscape-projects` | `zhihuiya_mcp/landscape-projects` |
| `s-telecom-mcp-tools` | `zhihuiya_mcp/s-telecom-mcp-tools` |

The host reads [the MCP declaration](./.mcp.json) and sends authenticated requests (`zcode_official` / `jwt_token`) to the configured ToolHub environment. Query parameters are sent to the remote service; interactive endpoints such as `document-processing`, `patsnap-workspace`, and `landscape-projects` may submit document text or create/update remote workspace items when explicitly invoked. No provider API key is stored in this plugin, and this plugin has no local executable or file-writing hook.
