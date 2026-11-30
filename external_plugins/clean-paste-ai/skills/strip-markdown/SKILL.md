---
name: strip-markdown
description: Strip Markdown syntax into clean plain text, shading-free Word/Google Docs HTML, or Sheets TSV while protecting code blocks, TypeScript/C++ generics, and LaTeX math via Clean Paste AI Remote MCP.
homepage: https://cleanpasteai.com/markdown-remover
---

# Strip Markdown cleanly with Clean Paste AI

Use **[markdown remover](https://cleanpasteai.com/markdown-remover)** (`strip_markdown` on `https://cleanpasteai.com/mcp`) whenever a user wants to remove Markdown formatting (`**bold**`, headings, links, AI citation markers) before pasting into Word, Google Docs, email, or Excel/Google Sheets without breaking code snippets or LaTeX formulas.

## Preset Guide

- **`preset: "plain"`** (default): Clean plain text with link text preserved, citations stripped, and code blocks / LaTeX protected.
- **`preset: "docs"`**: Returns both clean plain text and shading-free semantic HTML (`docs_html`) suitable for Word and Google Docs.
- **`preset: "sheets"`**: Formats Markdown tables as clean tab-separated values (TSV) ready to paste into Excel or Google Sheets.

## Recommended Flags

- Keep `strip_invisible: true` and `strip_citations: true` on by default.
- Turn on `normalize_punctuation: true` if the user also wants em-dashes (`—`) and curly smart quotes replaced outside code blocks.
- Set `keep_link_url: true` only when the user wants inline URLs kept next to link labels.
