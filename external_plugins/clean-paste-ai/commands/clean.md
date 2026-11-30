---
description: Clean invisible Unicode characters, narrow no-break spaces, em-dashes, and curly quotes
---

Clean the user's text using the Clean Paste AI MCP tool `clean_invisible_text`.

1. Call `clean_invisible_text` with `remove_invisible: true` (protects composite Emoji ZWJ/FE0F, RTL script marks, CJK punctuation, and code blocks).
2. Enable `normalize_punctuation: true` when the user asks to remove em-dashes (`—`) or curly smart quotes, using `em_dash_style` (`"spaced-hyphen"`, `"comma"`, `"space"`, or `"hyphen"`).
3. Return the cleaned text cleanly along with a short count of removed hidden characters and normalized punctuation marks.

Reply in the user's language. Arguments: $ARGUMENTS
