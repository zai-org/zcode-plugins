---
name: amendment-history
description: "Use when an agreement comes with amendments or versions and the user asks what changed, which text is current, or how a clause evolved."
---

# Amendment history and provision trace

Before starting, if you have not read them in this conversation, read the shared legal working rules in the `legal` skill and follow them throughout.

Adapted from Anthropic's Claude for Legal under the Apache License 2.0 (see `NOTICE.md` at the plugin root).

Read the base agreement and later amendments in chronological order. Reconstruct historical facts and the current verifiable text; do not automatically decide legal priority between conflicting documents or review substantive compliance.

## Working with files

1. Work from what the user supplied: attached or workspace files, pasted text, and the conversation. Read only what the task requires, do not scan unrelated folders, and never modify, move, or rename a source document.
2. Do not assume a contract-management system, repository, or drive connector exists.
3. Answer in chat by default. Save a report only when the user asks, as a new file in the workspace (or the location the user names), and never overwrite a source file.
4. Read a `.docx` with the `docx` skill of the Documents plugin (its read route; `pandoc --track-changes=all` shows insertions, deletions, and comments), which also gives keyed paragraphs. State whether tracked changes were visible to the reader. Never open a `.docx` with a plain-text read, which drops markup.

## Modes

- **Full history:** summarize every material change and the net current state.
- **Provision trace:** show only versions that touched the named clause or topic and identify its latest verifiable source.

Use provision trace when the request names a clause. Otherwise use full history. Ask only when genuinely ambiguous.

## Workflow

### 1. Collect and order documents

For every file, record filename, title, type, execution or effective date, parties, claimed relationship to the base agreement, tracked-change status, and readability.

Order by: explicit execution/effective date, internal amendment relationship, amendment number, then filename date or version. Ask for confirmation when dates or numbering conflict, parties or titles suggest different contracts, a middle amendment appears missing, or duplicate versions cannot be distinguished. Continue with a candidate chain when only part is uncertain, but label the uncertain node and its effect.

### 2. Normalize and index

Read each document in full. Record every explicit modification, addition, deletion, or restatement.

- For an executed amendment or a version confirmed as final, treat its accepted inserted text as current version text and exclude accepted deletions.
- For an unsigned draft or a file with unresolved tracked changes, label insertions and deletions as proposed changes. Do not treat either side of the markup as current or operative text unless the document status or user confirmation supports that conclusion.
- Use comments, authors, and revision timestamps only as location clues.
- Compare adjacent clean texts when tracked changes are absent.
- Mark `needs_review` when a final text cannot be recovered reliably.

Use change types: no change, wording change, substantive change, added, deleted, restated, or indeterminate.

### 3. Trace provisions

Do not rely only on section numbers; follow headings, defined terms, cross-references, and substance. For every change record:

- previous state and new state;
- amending file and exact location;
- practical effect on rights, obligations, or process;
- whether a later document changes it again;
- latest verifiable source.

Use exact source text. If OCR, truncation, or missing pages prevent verification, say so instead of reconstructing language.

### 4. Check conflicts and gaps

Look for amendments to missing or deleted sections, inconsistent amendments, party-name changes without supporting documents, replaced but missing schedules, broken cross-references, scope conflicts, missing pages, and missing intermediate amendments. Show conflicting text side by side. Decide legal priority only when the supplied materials or verified authority support it; otherwise route the interpretation issue to `legal-interpretation-argument`.

## Full-history output

```markdown
# [Agreement / counterparty] amendment history

## Scope and version chain
| Order | File | Type | Date | Ordering basis | Status |
|---|---|---|---|---|---|

## Changes by version
### [Amendment / version] — [date]
- **Purpose:** [express purpose or not stated]
- **Change:** [provision, before/after state, exact location]

## Net current state
| Provision | Current position | Current source | Last change | Verification boundary |
|---|---|---|---|---|

## Conflicts and gaps
- [issue, files, and reason for review]

## Sources and limits
- Read: [files]
- Missing or unreadable: [files]
```

## Provision-trace output

```markdown
# [Provision] evolution

## Original state
- **Source:** [base agreement, date, location]
> [exact text]

## Later changes
### [amendment / version, date, location]
- **Before:** [exact text or concise state]
- **After:** [exact text]
- **Practical change:** [effect]

## Latest verifiable text
- **Source:** [file, date, location]
> [exact text]

## Conflicts, gaps, and open questions
- [issue]
```

If no later document touches the provision, say that no amendment was found in the available chain and identify the base agreement as the latest verifiable source, subject to missing documents.

## Guardrails

- Do not treat filename order as conclusive.
- Do not rely only on revision markup while ignoring clean operative text.
- Do not treat author metadata as negotiation position or legal-effect evidence.
- Do not assume a jurisdiction or transfer document-priority rules between jurisdictions.
- Do not infer drafting motive, choose the "better" version, edit the source, or draft a new amendment.
