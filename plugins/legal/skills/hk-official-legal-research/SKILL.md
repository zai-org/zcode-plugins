---
name: hk-official-legal-research
description: "Use for Hong Kong law: what an ordinance says, which version applies on a date, or what the LegCo record shows."
---

# Hong Kong Official Legal Research

Before starting, if you have not read them in this conversation, read the shared legal working rules in the `legal` skill and follow them throughout.

## Scope

Apply this skill only to Hong Kong law. Hong Kong law is not Mainland China law and not English law; keep them separate and say which one you used.

## Tools

Server `legal-hk-official` (read-only). Full tool names in ZCode:

- `mcp__plugin_legal_legal-hk-official__search_hk_legislation` (`query`; optional `language` (`en`, `zh-Hant` default, or `zh-Hans`; pass `en` when the user works from English titles), `effective_on`, `limit`, `offset`)
- `mcp__plugin_legal_legal-hk-official__get_hk_provision` (`cap_no`; optional `provision`, `version_date`, `language`, `cursor`)
- `mcp__plugin_legal_legal-hk-official__compare_hk_legislation_versions` (`cap_no`, `from_date`, `to_date`; optional `provision`, `language`)
- `mcp__plugin_legal_legal-hk-official__search_legco_materials` (`query`; optional `material_type` (`all`, `bill`, `question`, `motion`, `subject`, `vote`, `statement`), `date_from`, `date_to`, `limit`, `offset`)
- `mcp__plugin_legal_legal-hk-official__get_legislative_history` (optional `cap_no`, `bill_query`, `language`, `date_from`, `date_to`, `limit`)

If these tools are not in the visible tool list, search for them with ToolSearch before concluding they are unavailable. Read the tool's input schema when an argument is unclear. If a call fails, report the error as returned; do not start the bundled server yourself, write a helper client, or send raw protocol messages. Never pass an arbitrary URL, an OData expression, or an invented chapter number or cursor. `WebSearch` and `WebFetch` can supplement for sources the provider does not cover (gazette notices, court judgments, regulators), and public sources can be located in `${ZCODE_SKILL_DIR}/../../legal-public-sources/catalog.json` (a reviewed priority list, not an allowlist).

## Workflow

1. Identify the issue, the governing date, the requested language, the forum, and the source class needed (enacted text, version history, or legislative material).
2. Search HKeL with `search_hk_legislation`, select the exact chapter and version, then retrieve the operative text with `get_hk_provision`. When it returns a non-null `nextCursor`, repeat the same source-identifying arguments with that exact value in `cursor` until `nextCursor` is null.
3. Use `compare_hk_legislation_versions` for what changed between two dates. Treat its excerpts as source evidence, not an automatic legal conclusion. If a comparison is truncated, repeat it with a specific `provision`; do not treat a partial change list as complete.
4. Use `search_legco_materials` for bills, debates, questions, motions, votes, and statements, and `get_legislative_history` only for a factual, traceable chronology across HKeL and the Legislative Council.
5. Keep the returned official URL, language, version or effective date, status, fetch time, stale flag, and source hash with the passage you rely on.
6. Separate enacted text from legislative material, and retrieved facts from legal analysis.

## Authority and limits

- Prefer HKeL for legislation and the Legislative Council for legislative materials. Confirm chapter and provision, language, version or effective date, status, amendments, definitions, exceptions, and related subsidiary legislation.
- Legislative Council material may help interpretation but does not replace the enacted text and does not by itself decide meaning. Where the Chinese and English texts differ, or status is uncertain, point out the issue and recommend confirmation by qualified Hong Kong counsel.
- The provider does not establish case-law treatment, gazette publication, regulatory guidance, or citator status. Do not claim those were checked. The HKeL dataset is machine-readable; distinguish it from a separately verified certified copy.
- If a result is stale, empty, an error, or incomplete, say so.

## Citations

- For legislation give the official title, chapter and provision, language, version or effective date, status, and the HKeL link, at the point of reliance. For Legislative Council material give the meeting date, material type, subject or stage, and the official Hansard link. For a comparison cite both versions.
- For a passage you quote or rely on closely, save the verbatim text to `.zcode/legal-sources/<short-name>.md` (title, chapter and provision, official URL, language, version date, retrieval time, then the text) and add `::zcode-file-citation{path="<absolute path of that file>" purpose="source"}` after the link so the user can open the source in the app.

## Failure rules

- Never fill a gap from memory; name the unavailable provider or source class and what could not be verified.
- This is legal information, not legal advice from counsel admitted in Hong Kong.
