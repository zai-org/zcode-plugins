---
name: jp-egov-legal-research
description: "Use for Japanese law: what a statute or ordinance says, its current revision and enforcement date, or its English translation."
---

# Japan e-Gov Legal Research

Before starting, if you have not read them in this conversation, read the shared legal working rules in the `legal` skill and follow them throughout.

## Scope

Apply this skill only to Japanese law. Never apply another jurisdiction's rule to a Japanese question, and never present a translation as the official text without saying so.

## Tools

Server `legal-jp-egov` (read-only). Full tool names in ZCode:

- `mcp__plugin_legal_legal-jp-egov__egov_search_laws` (`query` as the Japanese law title; optional `limit`, `offset`)
- `mcp__plugin_legal_legal-jp-egov__egov_get_law` (`law_id` as returned by the search; optional `cursor`)

If these tools are not in the visible tool list, search for them with ToolSearch before concluding they are unavailable. Use `WebSearch` and `WebFetch` for courts, ministries, agencies, Diet records, local rules, recent developments, and official translations. Never invent a law id or cursor and never pass an arbitrary URL to the provider.

## Workflow

1. Identify the issue, the relevant facts, the governing date, the authority, and the requested output. Search by the Japanese title; if you only know the English name, find the Japanese title first with `WebSearch` rather than guessing.
2. Search with `egov_search_laws`, select the canonical law id from the official metadata (title, law number, revision information), retrieve the law tree with `egov_get_law`, and continue every cursor that covers the relevant provisions.
3. Verify the law number, revision, promulgation and enforcement dates, amendments, definitions, exceptions, and the subordinate rules (cabinet orders and ministerial ordinances) that give a provision its content.
4. For court decisions, ministry and agency guidance, Diet records, local ordinances, recent developments, and official translations outside e-Gov Laws, use `WebSearch` to find the issuing institution and `WebFetch` to read the first-party text. Public sources outside the provider can also be located in `${ZCODE_SKILL_DIR}/../../legal-public-sources/catalog.json` (a reviewed priority list, not an allowlist).
5. Separate the controlling Japanese text, any translation, verified authority, synthesis, assumptions, and open case-law or later-history checks.

## Authority and limits

- The Japanese text controls. An English translation is informative unless its official legal status is independently established; say which one you read and give the Japanese source next to any translated quotation.
- The provider has no complete case-law, local-law, guidance, or citator coverage. State unverified later history, court treatment, translation status, and local implementation explicitly; do not describe public-web retrieval as exhausting later developments.

## Citations

- For a statute give the official Japanese title (with the English name as a gloss if useful), the law number, the relevant article, the revision or effective date, and the e-Gov link, at the point of reliance. For a translation, cite the Japanese source and label the translation's status. For a judgment or administrative material, give the issuing institution and source.
- For a passage you quote or rely on closely, save the verbatim Japanese text to `.zcode/legal-sources/<short-name>.md` (title, law number, e-Gov URL, revision date, retrieval time, then the text) and add `::zcode-file-citation{path="<absolute path of that file>" purpose="source"}` after the link so the user can open the source in the app.

## Failure rules

- Do not claim a provision is current without the revision and enforcement dates, and do not treat a search snippet as the text.
- If the provider fails, name the gap, continue with first-party web sources, and never fill it from memory.
- This is legal information, not legal advice from counsel admitted in Japan.
