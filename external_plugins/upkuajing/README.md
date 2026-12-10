<img src="icon.svg" alt="UpKuaJing" width="64" height="64">

# UpKuaJing

Use a remote MCP server in ZCode to search B2B companies, professional contacts, customs trade records and map businesses, enrich existing leads, and handle requested CRM saves, email/SMS delivery and task queries. The service also offers an interactive search-results page where the client supports MCP Apps.

Plugin version: `1.0.7`. The package contains a remote MCP declaration and one `upkuajing` skill. Available tools and parameters are determined by the schemas discovered after connection.

## Installation and authorization

1. Locate UpKuaJing in the ZCode plugin marketplace once published. For local testing, add the marketplace directory containing `marketplace.json` and `external_plugins/upkuajing/`.
2. Install and enable UpKuaJing, then open a conversation.
3. Open ZCode's MCP management interface and complete UpKuaJing OAuth login. Ask the ZCode agent if you need help. An UpKuaJing account and appropriate permissions are required; paid capabilities also require available quota.
4. After authorization, ask “Check my UpKuaJing balance” and confirm that `auth_info` can be discovered and called.

The package declares a remote HTTP MCP endpoint. Authorization and tool availability must be checked in the installed ZCode profile. If the client has no authorization entry or cannot complete login, retain the error for diagnosis; do not paste tokens, passwords or cookies into chat.

## Examples

- “Find US companies related to ice machines. Show the plan and maximum cost first.”
- “Find US buyers of ice machines using customs trade records.”
- “Enrich my selected companies with emails and phone numbers after confirming the cost.”
- “Check my UpKuaJing account balance and available quota.”
- “Save these selected buyers to CRM after showing me what will be saved.”
- “Check the status of my previous email task.”

The skill provides guidance for relevant requests. Paid actions require a live quote for the chosen billing source, a bounded plan, and explicit approval in the user's next turn. A plan may consume quota even when it charges no account balance; the agent never switches from plan quota to balance automatically. It does not automatically expand queries or retry paid requests. CRM saves and email/SMS delivery require separate confirmation of their actual targets and effects.

## Dependencies, network access and side effects

- Requires ZCode with plugin and remote HTTP MCP support, plus network access to `https://mcp.upkuajing.com/mcp`. OAuth also accesses the authorization endpoints actually advertised by the service.
- The package does not include MCP server source code and requires no local Python, Node.js or additional model API key. The ZCode session supplies the model; data capabilities depend on the online UpKuaJing service.
- Tool calls send query conditions, business IDs, enrichment inputs, and approved recipients and message content to UpKuaJing for processing. Only provide data you are authorized to share.
- Search, enrichment and verification tools may consume account balance or plan quota. The current tool schemas, pricing and quota responses determine the available billing path and its budget. In `auth_info`, `apiBalance` and `orgBalance` are CNY cents; display `apiBalanceYuan` and `orgBalanceYuan` when returned rather than interpreting cents as yuan.
- The remote MCP service exposes an interactive search-results page through `render_search_results`. When the client supports it, selected records may be saved to CRM or handed off to outreach pages. Saving to CRM writes business data; opening an outreach page does not prove a message was sent. Direct email/SMS delivery reaches real third parties, while reading task status does not send again.
- The plugin contains no local executable scripts, command components or hooks, and declares no automatic project-file writes. ZCode installs the package and manages its own configuration and authorization state. Separately requested exports or saves follow that request.
- ZCode rendering and action compatibility with the service's MCP App remain unverified. If the page is unavailable or the user requests text, the skill reads existing results and uses a text or Markdown fallback without issuing another paid query.

## Sources and licensing

UpKuaJing provides the MCP service. The skill is adapted from this project's WorkBuddy distribution. The bundled icon.svg is the UpKuaJing logo copied from the WorkBuddy package. No third-party executable code is bundled. The packaging format follows the [official ZCode plugin repository](https://github.com/zai-org/zcode-plugins).

The plugin configuration, documentation and skill are distributed under the [MIT License](LICENSE). The UpKuaJing logo is included for identifying this integration; the MIT license does not grant trademark rights or rights to hosted services and business datasets. Service access remains subject to applicable account terms and fees.

## Verification scope

The previous package was installed and enabled in ZCode with its Chinese display name and logo. A maintainer confirmed production OAuth login and account balance retrieval on September 14, 2026. Installation of version 1.0.7, token refresh, MCP App rendering and action handoff in ZCode have not been verified. No paid query, CRM save or message delivery was performed as part of this package verification.

Minimal manual check: install and authorize as above, then request the balance; `auth_info` should return current account information with CNY units. Next request a search plan; the agent should obtain guidance and the applicable live balance price or plan quota, then stop for confirmation without executing a paid search. Testing the interactive result page, CRM save or delivery requires separate approval of those actions.
