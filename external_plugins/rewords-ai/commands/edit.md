---
description: Replace specific words or cleanly remove unwanted text inside an image with ReWords AI
---

Edit or remove text inside an image using the ReWords AI MCP server (`edit_image_text`, and `extract_image_text` first if exact source wording needs verification).

Follow the `edit-image-text` skill rules:

1. Confirm the user provided a public HTTPS image URL (`image_url`) or an image attachment passed by the host (`image`). If they only passed a local filesystem path, explain clearly that the remote ReWords AI MCP endpoint cannot read local disk paths directly and ask for a public HTTPS image URL (or host attachment).
2. If the user wants to replace specific text (`mode: "replace"`), confirm the exact `find_text` and `replace_with` pairs; run `extract_image_text` first when the image text is dense or ambiguous.
3. If the user wants to erase text (`mode: "remove"`), use `erase_all_text: true` for all visible text or pass `replacements` with `replace_with: ""` for targeted phrases.
4. Default `resolution` to `"1k"` (10 credits) unless the user requests `"2k"` (20 credits) or `"4k"` (30 credits).
5. In text-only hosts without MCP Apps UI rendering, follow up with `get_edit_job_status` after ~25 seconds to return the finished download URL.

Reply in the user's language. Arguments: $ARGUMENTS
