# Finance

One financial-domain plugin with 11 Skills (an optional overview and ten business domains), five independent data-source dependencies, and local query-source capture/readback. The main Agent selects Skills as needed; the plugin registers no fixed experts or sub-agents.

## Install and invoke

Install and enable **Finance (`finance`)** in the ZCode marketplace. Its same-market dependencies are `hexin`, `wind`, `tianyancha`, `sec-search`, and `finance-search`; each data source also works independently. For existing installations, update both Finance and Wind to use and capture Wind analytics queries. Enable any previously disabled dependencies as needed. Confirm connections and account access on the MCP page: installation alone does not establish either. ZCode and the providers handle remote authentication and access rules.

Local source storage requires Node.js 20+. No extra token or vendor key is needed.

Example: “Analyze Moutai's latest financial statements, retain the data sources, then reuse them to update the model.” The Agent reads the appropriate Skills, calls an already loaded MCP tool directly, or uses ToolSearch to load its current schema first when discovery is enabled. Follow up with “List the financial sources saved in this conversation and read one” to invoke `financial_analysis_sources`.

| Skill | Purpose |
|---|---|
| `finance-overview` | Optional overview, cross-domain composition, and requested independent review |
| `finance-company-research` | Company, industry, competition, earnings |
| `finance-modeling` | Valuation, financial statements, models |
| `finance-deals` | M&A, financing, transaction analysis |
| `finance-funds` | Funds, managers, fees, holdings |
| `finance-credit` | Bonds, curves, credit |
| `finance-macro` | Macro and cross-asset research |
| `finance-quant` | Strategies, backtests, factors |
| `finance-portfolio` | Accounts, holdings, risk, monitoring |
| `finance-due-diligence` | Corporate, ownership, judicial diligence |
| `finance-prospecting` | Corporate client screening and research |

Tasks expected to exceed 100 financial queries, including delegated work and expanded searches, still require prior user consent. Do not ask again within an already approved scope.

## Session guidance

The `SessionStart` Hook adds one short reminder to use the matching financial Skill as needed, with `finance-overview` optional for decomposition, cross-domain work, or an explicitly requested independent review of existing work. It also provides the installed Skills directory for resolving links when ZCode starts, resumes, clears or compacts a session.

It checks only that the overview entry is present and readable, without injecting Skill bodies, querying providers, reading user/source data, or writing files. Missing files and Hook failures do not block the session. It uses the existing Node.js 20+ runtime; disabling Finance disables both Hooks.

## Capture and readback

`hooks/hooks.json` registers one `PostToolUse` Hook matching the five data sources' 15 servers exactly. After a successful query it saves the arguments, original tool response, tool/call identity and capture time, then adds a source ID to model context. It neither replaces the remote response nor sends another query. Recognizable failure responses are not stored, including ToolHub financial-search text beginning with `错误:` even when `isError` is false. Storage failures add a warning without blocking the original query.

`.mcp.json` registers only the local `sources` stdio server and its read-only `financial_analysis_sources` tool (ZCode name: `mcp__plugin_finance_sources__financial_analysis_sources`):

1. Call `{"action":"list","limit":20}`; pass the returned `nextCursor` to fetch subsequent pages.
2. Call `action="read"` with a real returned `sourceId`; continue with `nextOffset` when present.

See the [data and source contract](skills/finance-overview/references/data-access.md). This tool cannot query remote providers. Disabling the Finance package stops its local capture; the five data-source plugins remain usable independently.

## Data, permissions, and limits

- The Hooks run Node.js scripts; the local `sources` MCP declares `isolation: "global"` so one persistent Node.js process can be shared across sessions and workspaces, routing each call by the host-supplied `_meta` project directory and session ID (falling back to `ZCODE_PROJECT_DIR` on older hosts). None accesses the network, reads login credentials, or changes data-source authentication.
- Immutable snapshots live under `${ZCODE_PLUGIN_DATA}/sources-v1/`, scoped to the working directory and session. They are not written into the replaceable install directory and are not automatically deleted.
- Responses larger than 16 MiB produce a storage warning instead of a silently truncated snapshot. Listing reads small indexes; result bodies are paginated on demand.
- Follow-ups and resume work in the same session/directory. New conversations, other directories and separate sub-agent sessions do not automatically share sources. Storage is not partitioned by account; users manage it like other local conversation material.
- Local filesystem permissions protect storage; it is not encrypted. Credential fields are redacted, but normal query results can contain business data. Treat exports according to their actual content.
- Saving a response does not prove correctness or coverage; capture time is not market/disclosure time. Retain a valid original response if storage fails; never query again merely to obtain an ID.

Disable the old all-in-one `finance@finance-plugins` or legacy finance expert packages before enabling this package, to avoid duplicate Skills and old unified MCP entry points. Existing data is preserved; this plugin does not automatically import the old source store.

## Provenance and license

Skills are migrated from Zwork finance, preserving business methods while adapting links and the ZCode tool/source contract. See [NOTICE](NOTICE) for source revisions and modifications and [LICENSE](LICENSE) for this package's Apache-2.0 source license. The source MCP has no third-party dependencies.
