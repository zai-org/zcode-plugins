# Legal (`legal`)

[简体中文](README_CN.md) | English

A unified legal workflow plugin bundling 23 legal skills, 4 local official overseas legal source MCP servers (US federal, EU, Japan, Hong Kong), automatic local full-text source capture, and declared dependencies on 7 standalone Mainland China commercial legal and IP database plugins (`yuandian`, `pkulaw`, `fatianshi`, `jianwei`, `tianyancha`, `zhihuiya`, `mozlen`).

## Installation & Usage

Install and enable **Legal (`legal`)** from the ZCode plugin marketplace. Its declared dependencies (`yuandian`, `pkulaw`, `fatianshi`, `jianwei`, `tianyancha`, `zhihuiya`, `mozlen`) install automatically alongside it and can also be used independently.

- Domestic commercial databases require signing into ZCode with a Coding Plan (PKULaw additionally requires a phone-bound account). Requests are authenticated by ZCode and billed to the user's ZCode account; no provider key is stored in this plugin.
- Official overseas legal sources run locally as read-only stdio MCP servers (Node.js 20+, 22+ recommended for Hongkong Post custom CA) without credentials.
- Pair with **Documents (`documents`)** and **Spreadsheets (`spreadsheets`)** when producing `.docx` or `.xlsx` deliverables.

Example prompts:

- "Under PRC labor law, what conditions must an employer meet to terminate a probation-period employee for failing recruitment criteria? Cite the statutory articles."
- "Review this technical service agreement from the vendor's perspective and provide clause-by-clause risks and redlines."
- "Desensitize all company names, personal names, phone numbers, and addresses in this contract before sharing externally."
- "What does 17 C.F.R. § 240.10b-5 require, and has the SEC amended it this year?"
- "Compare GDPR Article 6 with EDPB guidance on valid consent."

### Skills (23)

| Skill | Purpose |
| --- | --- |
| `legal` | Entry point: working rules, skill routing, data sources |
| `legal-qa` | Pre-delivery verification of statute and case citations |
| `legal-article-retrieval`, `legal-norm-validity-check` | Comprehensive statute/case retrieval and norm-validity / revision checks |
| `case-retrieval` | Similar-case, precedent, and adjudication-rule retrieval |
| `contract-review`, `review` | Position-aware clause review and multi-document contract package review |
| `tabular-review` | Batch review of multiple documents against a confirmed schema |
| `amendment-history` | Tracking controlling terms across amendments and side letters |
| `contract-desensitize` | Local contract anonymization with external `.docx` and local mapping table |
| `legal-research-drafting` | Legal research memos and legal drafting (complaints, demand letters, opinions) |
| `legal-risk-assessment`, `dispute-issue-identification`, `evidence-evaluation` | Corporate/regulatory risk assessment, dispute issue mapping, evidence evaluation |
| `legal-element-extraction`, `legal-interpretation-argument`, `argument-chain-construction` | Element extraction, statutory interpretation, and argument chain building |
| `legal-document-summarization`, `multi-document-summarization` | Single- and multi-document legal summarization |
| `us-federal-legal-research`, `eu-official-legal-research`, `jp-egov-legal-research`, `hk-official-legal-research` | Official source research for US federal, EU, Japan, and Hong Kong |

### Data Sources & MCP Servers

**Domestic commercial legal & IP databases (via 7 standalone dependency plugins through ZCode ToolHub)**:

| Plugin | Coverage |
| --- | --- |
| `yuandian` | PRC laws, articles, and judicial cases |
| `pkulaw` | PRC laws/articles/cases search, citation extraction, validation, and linking |
| `jianwei` | A-share / NEEQ / bond / HK announcements and IPO/refinancing review ledgers |
| `fatianshi` | Contract template search |
| `tianyancha` | Company registration, shareholding, judicial and operational risk records |
| `zhihuiya` | Global patent search, valuation, dispute analysis, technology landscapes, and intangible assets (14 MCP endpoints) |
| `mozlen` | China trademark search, similarity, legal status, and IP portfolio data |

**Built-in official overseas sources (local stdio servers in `.mcp.json`)**:

| Server | Source |
| --- | --- |
| `legal-us-federal` | eCFR and Federal Register (US GPO / NARA) |
| `legal-eu-official` | CELLAR (Publications Office of the EU) and EDPB documents |
| `legal-jp-egov` | e-Gov Laws API (Digital Agency of Japan) |
| `legal-hk-official` | Hong Kong e-Legislation and LegCo materials |

## Hooks & Local Source Capture

- `SessionStart` (`hooks/session-start.cjs`): reminds the agent to load legal skills on demand and points to `.zcode/legal-sources/`; makes no network calls and writes no files.
- `PostToolUse` (`hooks/save-legal-sources.cjs`): matches tool responses from the 7 domestic database plugins and saves retrieved full texts and IP query results into `<workspace>/.zcode/legal-sources/` without modifying responses or triggering retries.
- The 4 overseas servers can share one process per source across projects. Each call saves full texts in the requesting project's `.zcode/legal-sources/` and records the session ID when provided. If the host supplies neither a project nor a workspace, retrieval still works but nothing is saved.

## Permissions, Privacy & Runtime Requirements

- Domestic database queries and filters are routed via ZCode ToolHub to the provider; read-only searches do not upload workspace files (interactive tools such as Fatianshi draft creation or PatSnap `document-processing` / `patsnap-workspace` submit only the parameters the user explicitly invokes them with).
- Official overseas servers run locally and fetch public official pages only; the Hong Kong server caches downloads in `${ZCODE_PLUGIN_DATA}/hk-official-cache`.
- Contract desensitization runs locally, writing a new file without altering the original; mapping tables stay in the workspace.
- Requirements: Node.js 20+ (hooks and official overseas MCP servers; 22+ recommended) and Python 3 stdlib (`legal-research-drafting/scripts/check_docx.py`).

## Provenance & License

First-party code is licensed under [Apache-2.0](LICENSE). Parts of `review`, `tabular-review`, and `amendment-history` are adapted from Anthropic's Claude for Legal (Apache-2.0). The EU server bundles `clawpdf` (MIT) for PDF text extraction. See [NOTICE.md](NOTICE.md), [legal-mcp/SUPPLY_CHAIN.md](legal-mcp/SUPPLY_CHAIN.md), and [LICENSES/](LICENSES/).
