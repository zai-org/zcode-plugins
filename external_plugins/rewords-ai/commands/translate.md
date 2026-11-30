---
description: Translate all visible text inside an image into another language while keeping original styling
---

Translate text inside an image using the ReWords AI MCP server (`edit_image_text` with `mode: "translate"`).

Follow the `edit-image-text` skill rules:

1. Confirm the user provided a public HTTPS image URL (`image_url`) or host-supplied image attachment (`image`) plus the desired `target_language` (for example: `"English"`, `"Chinese"`, `"Japanese"`, `"Spanish"`, `"German"`, `"Korean"`, `"French"`). If they only supplied a local file path, explain that the remote MCP endpoint requires a public HTTPS URL or host attachment.
2. Call `edit_image_text` with `mode: "translate"`, `target_language`, and `resolution: "1k"` (10 credits) unless the user asked for `"2k"` or `"4k"`.
3. Present the interactive Before/After preview card when supported, or poll `get_edit_job_status` in text-only hosts to provide the final image link.

Reply in the user's language. Arguments: $ARGUMENTS
