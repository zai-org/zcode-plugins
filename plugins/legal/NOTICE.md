# Third-party notices

This plugin bundles the following third-party components:

| Component | Version | License | Location |
| --- | --- | --- | --- |
| clawpdf | 0.3.0 | MIT | `legal-mcp/eu-official/vendor/clawpdf/` (license text: `LICENSE`, notices: `THIRD_PARTY_NOTICES.md`) |

The official-source MCP servers under `legal-mcp/` and their provenance are described in
[`legal-mcp/SUPPLY_CHAIN.md`](legal-mcp/SUPPLY_CHAIN.md). The Hong Kong server embeds the public
Hongkong Post root and intermediate CA certificates used to verify official Hong Kong government
endpoints.

The Mainland China legal and IP databases (`yuandian`, `pkulaw`, `jianwei`, `fatianshi`,
`tianyancha`, `zhihuiya`, `mozlen`) are declared as standalone dependency plugins routed through
ZCode ToolHub, with identity injected by ZCode; this plugin holds no provider credential and no
token. Everything else in the plugin — the skill scripts, the entry rules, the hooks, and the
official-source servers — is first-party code.

## Skills

The following skills are derivative works adapted from Anthropic's **Claude for Legal** project:
`amendment-history`, `review`, and `tabular-review`.

- Upstream project: `anthropics/claude-for-legal`
- Upstream version reviewed: `1.0.2`
- Upstream commit reviewed: `4a6c651889c97cc9140580363c73e0eb17379c2b`
- License: Apache License 2.0; the license text is in `LICENSES/claude-for-legal-APACHE-2.0.txt`.

Modifications include the project and output conventions of this plugin, removal of upstream plugin
paths and slash commands, connector-neutral tool routing and fallbacks, a jurisdiction-neutral workflow
design, evidence and source-verification guardrails, unified routing across Mainland China and
official sources, and tool references rewritten for ZCode.

These files are derivative works and are not represented as original Anthropic releases. "Anthropic",
"Claude", and "Claude for Legal" identify the upstream source only.
