---
description: Plan the best SameFont AI workflow, selection mode, credit estimate, and export format for editing or redacting text in an image.
---

Use the `samefont-ai` Remote MCP tools in order:

1. Call `check_edit_compliance` with the user's editing scenario first to verify it is allowed under SameFont AI acceptable use rules.
2. Call `plan_image_text_edit` with the matching `image_type`, `goal` (`replace_text`, `remove_text`, or `blur_redact`), and optional `text_style` / `locale`.
3. Call `estimate_edit_credits` if the user mentions multiple images.
4. Present the direct SameFont AI workflow URL, OCR vs manual Box-Select guidance, credit summary, and recommended export format concisely.
