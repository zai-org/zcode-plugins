# Ami AI Lead Finder (yellowurl-ami)

[简体中文](./README_CN.md)

Ami AI Lead Finder brings Chinese company lookup, lead generation, and list-cleaning capabilities into ZCode. The plugin contains one remote MCP server (`ami`) and one companion skill (`ami-lead-finder`). It does not include commands, agents, hooks, or local scripts.

## Usage

1. Install and enable **Ami AI Lead Finder** (`艾米AI找客户`) in the ZCode plugin manager.
2. Connect the `ami` MCP server when ZCode prompts you, or from the MCP servers settings. ZCode starts its native OAuth 2.1 flow and opens the Ami AI Lead Finder authorization page in your browser.
3. Sign in to your Ami AI Lead Finder account, review the requested scopes (`ami.read` for company lookup and `ami.export` for list export), and approve.
4. Return to ZCode and confirm that the `ami` server is ready. The seven tools listed below are then available in your session.

Then ask in natural language, for example:

- "Ami, export a list of robotics companies in Shenzhen that have phone numbers."
- "Here is a company list or XLS — Ami, verify these companies."
- "Ami, what are the public contact details for Tencent Technology (Shenzhen) Co., Ltd.?"
- "How much registered capital does Tencent Technology (Shenzhen) Co., Ltd. have?"
- "Use Ami to search for robotics companies in Shenzhen."
- "Ami, check my app status and quota."

The skill `ami-lead-finder` selects the tool path that uses the fewest calls and covers parameter usage, error handling, and compliance notes. ZCode namespaces the server as `plugin:yellowurl-ami:ami`; call the tools discovered in the current session and follow their schemas.

## Tools

| Tool | Purpose |
| --- | --- |
| `verify_company` | Company registry lookup by company name or unified social credit code: status, legal representative, registered capital, establishment date, registered address, insured employee count, industry, and more |
| `query_contact` | Deduplicated public contact details (phone numbers and email addresses) for a company |
| `search_company` | Fuzzy company search with region and industry/keyword filters |
| `batch_verify` | Batch-verify a company list (up to 100 items per call) and return match status, registry details, and contact details |
| `create_export_task` | Create an asynchronous bulk export task by region, industry, or keyword that produces a CSV list with phone numbers and email addresses; `has_contact=true` keeps only companies with a non-empty phone number |
| `get_export_task` | Check an export task's status and get its time-limited download link |
| `get_account_status` | Check application status, rate limits, quota, and usage level; returns no credentials |

## Network access, authentication, and side effects

- **Network**: The plugin connects over HTTPS to `https://api.yellowurl.cn/mcp` (MCP Streamable HTTP) for tool calls and to `https://agent.yellowurl.cn` for OAuth 2.1 metadata, dynamic client registration, authorization, token, and revocation endpoints.
- **Authentication**: Uses ZCode's native MCP OAuth 2.1 flow (dynamic client registration with PKCE S256). The plugin ships no API keys, tokens, or cookies, and does not ask for them in chat. OAuth tokens are stored, refreshed, and managed by ZCode on your machine.
- **Local behavior**: The plugin runs no local programs or subprocesses, installs no hooks or scripts, writes no files, and has no dependencies. It contains only declarative configuration (`.zcode-plugin/plugin.json`, `.mcp.json`), the skill document, and the README files.
- **Data sent**: Company names, unified social credit codes, region or industry keywords, list items, and other query parameters you provide are sent to the remote MCP service to produce results. Do not submit personal private information. Tool results returned to ZCode are handled according to your ZCode and model-provider settings.

## Service dependency, provenance, and licensing

- The remote service is operated by 黄页网 (Ami AI Lead Finder). Use of the service is subject to its [Terms of Service](https://agent.yellowurl.cn/terms.php) and [Privacy Policy](https://agent.yellowurl.cn/terms.php#privacy), and requires an Ami AI Lead Finder account authorized to use the service.
- The plugin manifest, `.mcp.json`, skill document, and README files are provided by 黄页网. The package bundles no third-party code or assets. The marketplace listing icon (`assets/yellowurl-ami/icon.png` in the marketplace repository) is the Ami AI Lead Finder brand logo of 黄页网.

## Limitations

- Data covers business registration information and public contact details of companies in mainland China. It does not provide personal private information.
- Insured employee count comes from annual business registry disclosures; `0` or empty usually means the figure was not disclosed, and does not mean the company has no employees or pays no social insurance.
- `search_company` results do not include phone numbers or email addresses. For a list with contact details, use `create_export_task` or `batch_verify`.
- Export download links are time-limited; download the CSV promptly.
- Contact details may be empty or `-`. Pass `has_contact=true` when exporting to keep only companies with a non-empty phone number (email is not considered).
- Uninstalling the plugin removes the local plugin and MCP configuration, but does not automatically revoke an existing OAuth grant. To revoke it, use the authorization management in your Ami AI Lead Finder account or contact support.

## Data compliance

Data may be used only for legitimate purposes such as company verification, due diligence, and business contact, and only for the customer's own use. Resale, redistribution, or bulk caching of the database is prohibited. Do not use contact details for phone or SMS marketing harassment, fraud, or provision to third parties. Do not transfer data outside mainland China.

## Support

- Website: https://agent.yellowurl.cn/
- Terms of Service and Privacy Policy: https://agent.yellowurl.cn/terms.php#privacy
