# XLSX output specification

> Adapted and modified from Anthropic's Claude for Legal under the Apache License 2.0 (see `NOTICE.md` at the plugin root).

Create `.xlsx` only through the `xlsx` skill of the Spreadsheets plugin: read it, follow its instructions for building the workbook, and then apply this specification on top. Do not install or modify the runtime environment on your own initiative; if the `xlsx` skill's environment check fails, tell the user what is missing.

If workbook creation is unavailable, deliver the main CSV and evidence CSV and state why `.xlsx` was not created.

## Workbook structure

### `Review`

- Use one row per document; the first column is the filename or stable source identifier. Keep data columns in confirmed schema order.
- Preserve `value`, `state`, `quote`, `location`, and `notes` for every field. Show normalized `value` in the main grid.
- When hidden columns are supported, place hidden `_state` and `_source` columns beside each data field. `_source` includes the full quote and location. Otherwise rely on `Sources`.
- When cell notes or comments are supported, place the quote, location, and necessary note on the visible data cell. Notes do not replace the structured evidence sheet.
- State colors: default for `answered`, light yellow (`#FFF2CC`) for `unclear` and `needs_review`, and light gray (`#EFEFEF`) for `not_present`. Prefer conditional formatting driven by `_state` so colors survive sorting.
- Add a blank `Verified` column or equivalent for every data field. If validation is supported, use the choices `✓`, `✗`, and `?`; never pre-fill verification.
- Freeze headers, enable filters, wrap long text, and choose usable widths. Do not merge cells in the data region.

### `Sources`

Use one row per document-field pair with: Document, Field ID, Field Label, State, Value, Quote, Location, and Notes. Do not truncate exact quotations for display.

### `Flags`

Include every `unclear`, `needs_review`, quote mismatch, and normalization outlier. Use: Document, Field, State, Value, Quote, Location, Notes, and Flag Reason. Sort by field or issue type to create a verification queue.

### `_schema`

Record one field per row with id, label, type, options, and prompt.

### `_summary`

Record document, readable/unreadable, and field counts; batch identifier or generation date; four-state counts by field; sampling and verification scope; flagged columns; limitations; and the human-verification reminder. Do not add an unsupported confidence percentage.

## Quality and security

- Before saving, verify sheet names, row and column counts, filters, freezes, validation, hidden columns, color rules, and quote completeness.
- Do not enable macros or execute source formulas, scripted links, or external data connections.
- Write document text, tool results, and user pastes as forced text. Neutralize an initial `=`, `+`, `-`, `@`, tab, carriage return, or newline using the library's safe-text method (for example writing the cell as an explicit string type), then re-open the file and verify nothing was evaluated.
- Controlled headers and safe computed statistics may use formulas; source text may not.
- Open the finished workbook (the Spreadsheets viewer or a re-read of the file) and confirm the sheets and a sample of cells before reporting it as delivered.

## CSV fallback

Deliver at least:

1. `<name>.csv` with values and explicit state columns;
2. `<name>_sources.csv` with Document, Field, State, Value, Quote, Location, and Notes;
3. optional `<name>_flags.csv` and `.review-schema.yaml`;
4. a short note describing presentation features that CSV cannot retain.

Write the CSV files as UTF-8 with a byte-order mark so Excel on Windows opens non-ASCII text correctly. Apply RFC 4180 quoting and formula-injection defense. Re-open a sample to confirm that embedded separators and line breaks did not corrupt rows or columns.
