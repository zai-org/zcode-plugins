---
description: Strip Markdown syntax into clean plain text, shading-free Docs HTML, or Sheets TSV
---

Convert Markdown into clean paste-ready output using the Clean Paste AI MCP tool `strip_markdown`.

1. Choose `preset: "plain"` for clean plain text, `preset: "docs"` when the user wants shading-free HTML for Word / Google Docs, or `preset: "sheets"` for TSV tables in Excel / Google Sheets.
2. Keep `strip_invisible: true` and `strip_citations: true` by default so hidden Unicode characters and AI chat citation markers are removed while code blocks and LaTeX stay intact.
3. If the user pasted raw HTML instead of Markdown, call `html_to_clean_markdown` first.

Reply in the user's language. Arguments: $ARGUMENTS
