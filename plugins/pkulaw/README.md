# PKULaw

[中文](./README_CN.md)

Search Chinese laws, articles and cases in PKULaw and check legal citations.

## Usage

Sign in to ZCode with an eligible Coding Plan, then install and enable PKULaw in the plugin marketplace. For example, ask the agent:

> Find Article 577 of the Civil Code of the People’s Republic of China. Include the article number and source.

## HTTP MCP endpoints

| Server | ToolHub service and channel |
| --- | --- |
| `law-search` | `pkulaw_mcp/mcp-law-search-service` |
| `law-keyword` | `pkulaw_mcp/mcp-law` |
| `articles` | `pkulaw_mcp/mcp-fatiao` |
| `case-search` | `pkulaw_mcp/mcp-case-search-service` |
| `case-keyword` | `pkulaw_mcp/mcp-case` |
| `law-citations` | `pkulaw_mcp/law_recognition` |
| `case-numbers` | `pkulaw_mcp/case_number_recognition` |
| `citation-check` | `pkulaw_mcp/pku_citation_validator` |
| `citation-links` | `pkulaw_mcp/add-doc-link` |

The host reads [the MCP declaration](./.mcp.json) and sends authenticated requests to the configured ToolHub environment. Query terms are sent to the remote service. This plugin has no local executable or file-writing hook.
