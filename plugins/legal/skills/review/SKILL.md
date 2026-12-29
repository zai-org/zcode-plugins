---
name: review
description: "Use when a contract set has several documents (MSA, order form, DPA, amendments) to review together."
---

# Contract review routing and integration

Before starting, if you have not read them in this conversation, read the shared legal working rules in the `legal` skill and follow them throughout.

Adapted from Anthropic's Claude for Legal under the Apache License 2.0 (see `NOTICE.md` at the plugin root).

Map the document package before reviewing it, select the workflows that actually exist, and return one integrated result. Prefer specialized review skills when available. When none applies, use the baseline review in this skill and state the limitation.

## Working with files

1. Work from the files the user supplied or pointed to. Read only what the task requires, preserve provenance, and never modify, move, or rename a source document.
2. Use a playbook, clause guide, approval matrix, or prior position only when it actually exists in the materials. Do not invent house standards.
3. When the contract package contains a DOCX, default to a reviewed Word working copy with tracked changes and comments through `contract-review`, produced with the `docx` skill of the Office plugin (`documents`). Use chat-only output only when the user explicitly requests it. Save the Word deliverable as a new file next to the source (or where the user says), never over the original.
4. Do not rely on slash commands, plugin namespaces from other products, or contract-management systems that are not connected in the session.

## Confirm the frame

Always establish the review side first: which contractual party or transaction role the user represents. If the user's current instructions and the conversation do not say, ask (`AskUserQuestion`) and wait. Never infer the side from who holds or uploaded the document, the filename, drafting history, signature blocks, or party order, and do not proceed as unknown, neutral, or for both sides unless the user explicitly asks for that scope.

Then ask only when an omission changes scope or outcome:

- file list and relationship among the agreement, schedules, orders, and amendments;
- desired output: issues, negotiation language, comments, redline, or a combination;
- governing jurisdiction and language-precedence terms where relevant;
- applicable playbook, approval thresholds, and deadline.

Jurisdiction is an input, not a default. If a legal-validity conclusion depends on an unknown jurisdiction, confirm it or mark the issue unresolved.

## Workflow

### 1. Inventory the package

Read titles, covers, tables of contents, and attachment names first.

| File | Role | Relationship | Version or date | Readability |
|---|---|---|---|---|

Do not infer document type from body keywords alone. A service agreement that contains confidentiality clauses is not necessarily an NDA.

### 2. Map the structure

| Document or section | Review treatment |
|---|---|
| Main services, purchase, sale, supply, consulting agreement, or SOW | primary agreement review |
| NDA or confidentiality agreement as the main document | confidentiality-focused review |
| SaaS, subscription, cloud service, software license, or recurring order | add renewal, data, service continuity, and exit analysis |
| DPA or data-processing terms | add data and privacy analysis |
| SLA | add service standard, remedy, dependency, and continuity analysis |
| Amendment or addendum | establish its relationship and current version effect first |

If the title is generic, read enough operative text to identify the transaction before drawing conclusions.

### 3. Route to available skills

Use only skills that exist in this plugin or are listed in the session:

- `contract-review` is the primary substantive workflow;
- add a specialist skill (NDA, SaaS, data, privacy, intellectual property, security, employment) only when it is listed in the session and the package requires it;
- `amendment-history` first when version history is central;
- the `docx` skill of the Office plugin (`documents`) to produce the tracked-changes and comments working copy of a DOCX.

Run every selected workflow fully, then integrate the results. Never invent or invoke a skill that does not exist.

### 4. Baseline review when no substantive skill applies

Do not stop at routing and do not claim a full playbook review. Review the agreement against the user's stated objective and any real playbook, covering the applicable categories below:

- parties, authority, scope, deliverables, acceptance, and dependencies;
- pricing, payment, taxes, expenses, minimum commitments, and price changes;
- term, renewal, termination, suspension, transition, and data return;
- representations, warranties, disclaimers, service levels, and remedies;
- indemnity, defense procedure, liability caps, exclusions, and carve-outs;
- intellectual-property ownership, licenses, feedback, and third-party materials;
- confidentiality, permitted disclosure, survival, data use, security, and incident duties;
- compliance obligations, audit rights, records, insurance, and subcontractors;
- assignment, change of control, publicity, exclusivity, non-solicit, and restrictions;
- governing law, dispute process, notices, order of precedence, and document conflicts.

For each issue, preserve an exact quotation and stable location, explain practical impact, and offer an actionable negotiation or information request. Distinguish contract interpretation from legal enforceability. Verify law through the research tools for the governing jurisdiction (`us-federal-legal-research`, `eu-official-legal-research`, `jp-egov-legal-research`, `hk-official-legal-research`, or the Mainland China databases through the `yuandian-*` and `pkulaw-*` tools) or an official source read with `WebFetch`, linking what you relied on; if those tools do not cover the issue, mark it for further research.

The baseline review is a safe fallback, not a substitute for missing specialist analysis. List topics that still require a specialist.

### 5. Integrate results

- Produce one report rather than separate skill outputs.
- De-duplicate issues while preserving every affected file and location.
- Separate contract text, user statements, internal standards, and legal conclusions.
- Show conflicting provisions side by side; do not manufacture a combined quotation or decide precedence without adequate basis.
- Propose specific counter-language when requested and supported, but do not claim a tracked-change file exists unless a real document-editing result proves it.

### 6. Check escalation and delivery state

Use a real approval matrix when one exists. If no matrix covers the issue, say the approval owner is unknown. Do not claim that a report, redline, request, reminder, or workflow was saved or sent without a file or tool result.

## Output

```markdown
# [Contract package / counterparty] review

## Scope and routing
- Reviewed: [files and versions]
- Package structure: [main agreement / schedule / amendment]
- Company role: [role]
- Workflows used: [actual skills or baseline review]
- Not covered: [missing files, law, or specialist capability]

## Executive summary
- **Status:** [Proceed subject to conditions / Changes or information required / Pause and escalate]
- **Key issues:** [up to five]

## Findings
### [Issue]
- **Location:** [file, section, page]
- **Text:** [exact short quotation]
- **Practical effect:** [impact]
- **Recommendation:** [change, information, or negotiation option]
- **Basis and boundary:** [playbook, verified authority, or unresolved item]

## Conflicts and missing material
- [conflict, missing schedule, version ambiguity, or definition issue]

## Approval and next actions
- [completed / open / unknown] [action and owner if known]
```

## Guardrails

- Do not treat routing as completed substantive review.
- Do not invent a specialist conclusion, playbook, role, jurisdiction, or approval owner.
- Do not splice text from separate clauses into a false quotation.
- Do not make final approval or signature decisions for an authorized person.
