---
name: get-started
description: Guide users through connecting their ReWords AI account via OAuth, checking credit balance, and editing, translating, or extracting text in their first image.
---

# Getting Started with ReWords AI

Help the user connect and try ReWords AI in ZCode in three quick steps:

1. **Verify account connection & credit balance**:
   - Call `get_account_credits` to confirm OAuth authorization with `https://rewordsai.app/mcp` and report available credits and unlocked output resolutions (`1k`, `2k`, `4k`).
   - New ReWords AI accounts start with free trial credits (10 credits, enough for one 1K image edit); OCR extraction via `extract_image_text` consumes 0 credits.
2. **Collect an image source + editing goal**:
   - Ask for a public HTTPS image URL (PNG, JPEG, or WebP) or a conversation image attachment provided by the host (posters, UI screenshots, product photos, signs, or menus).
   - Clarify that the remote MCP server cannot read local filesystem paths directly; if the user only has a local file, ask them to share a public HTTPS image URL or host attachment.
   - Confirm the goal:
     - **Replace words** while preserving original font, perspective, lighting, and background.
     - **Translate all visible text** into 50+ languages with layout-aware typography.
     - **Remove unwanted text or watermarks** cleanly while restoring the background.
     - **Extract text (OCR)** without changing the image.
3. **Run the matching tool**:
   - Call `extract_image_text` for pure OCR, or `edit_image_text` for visual text replacement, translation, or removal.
