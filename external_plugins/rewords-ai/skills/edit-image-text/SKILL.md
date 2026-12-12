---
name: edit-image-text
description: Replace specific words, translate multilingual text, erase captions/watermarks, or run OCR on finished images with ReWords AI while preserving original typography and backgrounds.
---

# Editing & Translating Image Text with ReWords AI

Use this workflow whenever a user wants to read, change, translate, or remove text inside a raster image (PNG, JPEG, or WebP) while preserving original fonts, lighting, perspective, and backgrounds.

## Image Input Rules

- Pass `image_url` when the user provides a public HTTPS image link (PNG, JPEG, or WebP, max 8 MB).
- Pass `image` (`download_url` + `file_id`) when the host supplies a structured image file attachment.
- Do **not** pass local disk paths (such as `./assets/banner.png` or `/Users/...`) to `image_url` and do not fabricate URLs. If the user only provides a local path, clearly explain that ReWords AI's remote MCP server requires a public HTTPS image URL or host-supplied attachment.

## Tool Selection Rules

1. **Pure OCR / Reading (`extract_image_text`)**
   - Use when the user wants to transcribe, inspect, or list visible text in an image, or when you need to confirm exact spelling before running a targeted replacement.
   - Read-only; does not modify the image and consumes 0 credits.

2. **Visual Text Editing (`edit_image_text`)**
   - **`mode: "replace"`**: Pass `replacements: [{ find_text, replace_with }]` using exact visible source strings. If the source text is dense or uncertain, run `extract_image_text` first.
   - **`mode: "translate"`**: Pass `target_language` (for example: `"English"`, `"Chinese"`, `"Japanese"`, `"Spanish"`, `"German"`, `"French"`, `"Korean"`).
   - **`mode: "remove"`**: Set `erase_all_text: true` to remove all visible text, or pass `replacements: [{ find_text: "...", replace_with: "" }]` for targeted removal.
   - Default `resolution` to `"1k"` (10 credits) unless the user explicitly asks for `"2k"` (20 credits) or `"4k"` (30 credits).

3. **Async Completion & Interactive Preview (`get_edit_job_status`)**
   - `edit_image_text` returns an MCP Apps interactive Before/After preview card (`ui://rewords/editor-card.html`) that automatically polls until the finished image is ready (~30–60s) with an Edited/Original toggle and PNG download button.
   - In text-only hosts without MCP Apps UI rendering, wait ~25 seconds and call `get_edit_job_status` with the returned `job_id` to retrieve the finished image link.

4. **Safety & Scope Boundaries**
   - Never process payments, subscriptions, or account deletion inside chat. If the connected account runs out of credits, report the remaining balance from `get_account_credits` and let the user manage their account at `https://rewordsai.app`.
   - Do not modify local workspace files unless the user explicitly asks you to save a downloaded result.
