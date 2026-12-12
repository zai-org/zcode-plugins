---
description: Extract visible text lines from an image via free ReWords AI OCR
---

Extract visible text from an image using the ReWords AI MCP server (`extract_image_text`).

1. Confirm the user provided a public HTTPS image URL (`image_url`) or host-supplied image attachment (`image`). If they only provided a local disk path, explain that the remote MCP endpoint requires a public HTTPS URL or host attachment.
2. Call `extract_image_text` (read-only, consumes 0 credits).
3. Return the detected text cleanly in reading order without modifying the image.

Reply in the user's language. Arguments: $ARGUMENTS
