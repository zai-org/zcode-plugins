---
name: us-federal-legal-research
description: "Use for US federal-law questions: what a CFR section, Federal Register rule, or agency notice says and whether it is current."
---

# US Federal Legal Research

Before starting, if you have not read them in this conversation, read the shared legal working rules in the `legal` skill and follow them throughout.

## Scope

Apply this skill only to US federal law. State-law, foreign-law, and Mainland China questions are separate: answer only the supported federal portion and say what other research is needed. Never answer a US question from another jurisdiction's law, and never present a state rule as federal law.

## Tools

Server `legal-us-federal` (read-only). Full tool names in ZCode:

- `mcp__plugin_legal_legal-us-federal__federal_register_search` (`query`; optional `per_page`, `page`, `order`)
- `mcp__plugin_legal_legal-us-federal__federal_register_get_document` (`document_number`; optional `cursor`)
- `mcp__plugin_legal_legal-us-federal__federal_register_find_in_document` (`document_number`, `query`; optional `max_matches`, `context_chars`, `cursor`)
- `mcp__plugin_legal_legal-us-federal__ecfr_get_structure` (`title`; optional `date`, `chapter`, `part`, `subpart`, `depth`, `cursor`)
- `mcp__plugin_legal_legal-us-federal__ecfr_get_fragment` (`title`, `part`, `fragment_type`, `identifier`; optional `date`, `cursor`)
- `mcp__plugin_legal_legal-us-federal__ecfr_get_section` (`title`, `section`; optional `cursor`)
- `mcp__plugin_legal_legal-us-federal__ecfr_get_version` (`title`, `section`, `date` as `YYYY-MM-DD`; optional `cursor`)

If these tools are not in the visible tool list, search for them with ToolSearch before concluding they are unavailable. Use `WebSearch` to discover, and `WebFetch` to read, first-party pages for everything the provider does not cover.

The provider is not a statute, case-law, docket, state-law, or citator corpus. Do not use it for those, and do not pass URLs, hosts, or authentication fields to it. Never invent a document number, identifier, or cursor.

## Workflow

1. Identify the federal issue, the governing date, the forum and posture, the material facts, and the requested output.
2. Discover Federal Register documents with `federal_register_search`. A search hit is a lead; retrieve the selected document with `federal_register_get_document` before relying on it. The raw text can keep official HTML markup. For a large document, locate the exact phrase with `federal_register_find_in_document`, then page with the returned cursor.
3. Locate a regulation with `ecfr_get_structure` (title, chapter, part, subpart, appendix, section; follow `next_cursor` before concluding a node is absent). Read present law with `ecfr_get_section`, subpart, appendix, or table XML with `ecfr_get_fragment` using the exact identifier the structure returned, and a historical section with `ecfr_get_version` only when a specific past date is material.
4. For the statute, case law, dockets, agency guidance, and state-law intersections, use `WebSearch` to find the issuing institution (Congress and the Office of the Law Revision Counsel, GovInfo, Regulations.gov, the Supreme Court and the relevant federal court, the agency) and `WebFetch` to read the primary text. Repositories such as CourtListener are discovery or backup sources and must be labeled as such. Public sources outside the provider can also be located in `${ZCODE_SKILL_DIR}/../../legal-public-sources/catalog.json` (a reviewed priority list, not an allowlist).
5. Continue every cursor until the relied-on passage or the final page is reached. Never describe a partial page as the complete source.
6. Check authority type, currency, effective date, amendments, and later history. Compare the current eCFR section with the Federal Register document that created or changed it when the relationship matters.
7. Apply the facts to the governing elements. Separate verified authority, synthesis, assumptions, state-law questions, and open checks.

## Authority and currency

- Identify the deciding court and the forum whose law governs. A decision from another circuit or a district court is not binding merely because it is federal; treat an off-circuit holding as persuasive and say so. Name a circuit split as a split.
- Separate statutes and valid regulations from proposed rules, executive materials, agency guidance, enforcement statements, and commentary. State the nonbinding character of guidance.
- There is no citator here. You cannot certify that an authority is still good law. For any case-dependent proposition write "[good-law status not verified - no citator]" and never write "still good law". Treat as elevated risk a case that pre-dates a later Supreme Court decision on the same issue, authority that pre-dates a major amendment, and a circuit decision where the circuits split.
- Do not assume Chevron deference: it was overruled by Loper Bright Enterprises v. Raimondo (2024). Search for the governing standard before applying any deference framing.
- When the point turns on recent developments, an effective date, enacted-versus-pending status, or an annually updated threshold, search before answering from memory.
- If federal and state issues are intertwined, answer only the supported federal portion and say exactly what needs state-law research.

## Citations

- Cite in standard US form: `42 U.S.C. § 1983`, `17 C.F.R. § 240.10b-5`, `Name v. Name, vol Reporter page (Court Year)` with a pincite for any specific holding. Federal Register documents: volume, `Fed. Reg.` page, and date, plus the document number. Mark non-routine forms "[cite-form: verify]" instead of inventing a rule.
- Give a Markdown link to the exact retrieved official page at the point of reliance, prefer the primary source, and label a secondary copy as secondary ("[secondary - primary not reached]").
- For a passage you quote or rely on closely, save the verbatim text to `.zcode/legal-sources/<short-name>.md` (title, official URL, version or effective date, retrieval time, then the text) and add `::zcode-file-citation{path="<absolute path of that file>" purpose="source"}` after the link so the user can open the source in the app.

## Failure rules

- Never infer a holding, statutory text, or current status from a search snippet. Never treat an empty search as proof that authority does not exist; change the terms or the source class first.
- A provider failure is independent of the other tools: name the unavailable provider and the gap, continue with `WebSearch` and `WebFetch` to a first-party source, and never fill the gap from memory.
- Deliver the answer first, then the supporting analysis, practical implications, research gaps, and links. This is legal information, not legal advice from counsel admitted in the relevant jurisdiction.
