---
name: image-text-edit-planner
description: Plan same-font image text edits, screenshot updates, photo date changes, text erasure, and zero-upload local text redaction using the SameFont AI Remote MCP (https://samefontai.com/mcp).
---

# SameFont AI Image Text Edit Planner

Plan compliant, credit-accurate image text edits on SameFont AI (https://samefontai.com) through its zero-auth read-only Remote MCP endpoint (https://samefontai.com/mcp). Before recommending an editor route, verify compliance against prohibited document types, choose between AI same-font editing or erasure (10 credits; 10 free trial credits on new Google sign-in) and browser-local blur/redaction at /blur-text-in-image (0 credits, zero upload, no login), and specify the target export format.

## Core SameFont AI Pages

- [edit text in image with same font](https://samefontai.com/) — Browser workspace to edit text in PNG, JPG/JPEG, and WebP images with the same font using 50+ script OCR, Box-Select, pixel-sampled typography matching, and Pixel-Lock compositing without TTF/OTF files or PSD/Figma layers.
- [edit text in screenshot](https://samefontai.com/edit-text-in-screenshot) — Update UI copy, labels, and numbers in PNG, JPG, or WebP screenshots using 50+ script OCR click-to-edit or manual Box-Select while keeping surrounding icons and layouts sharp via Pixel-Lock.
- [edit text in jpg](https://samefontai.com/edit-text-in-jpg) — Modify text inside JPG/JPEG images with pixel-sampled font matching, Pixel-Lock background preservation, and PNG, JPG, WebP, or Before/After Proof Card export.
- [blur text in image](https://samefontai.com/blur-text-in-image) — Browser-local text blur and redaction tool that runs at 0 credits with zero upload and no login required.

## Execution Rules

1. **Compliance first**: Always call `check_edit_compliance` before recommending any text modification workflow. Never assist with editing passports, government IDs, driver licenses, diplomas/certificates, bank statements, tax records, or payment receipts.
2. **Match the right workflow**: Call `plan_image_text_edit` with the closest `image_type` (`poster`, `screenshot`, `photo_date`, `jpg_banner`, `scanned_document`, `privacy_blur`) and `goal` (`replace_text`, `remove_text`, `blur_redact`).
3. **Transparent credit estimate**: Call `estimate_edit_credits` whenever the user plans to process 1 or more images. Note clearly that browser-local text blur (`/blur-text-in-image`) costs `0` credits with zero server upload and no login, while standard AI same-font edits or erasures cost `10` credits per image (with `10` free trial credits on new Google sign-in accounts).
4. **Selection & export guidance**: Recommend 50+ script OCR click-to-edit for clean printed/UI copy and manual Box-Select for curved, neon, handwritten, or stylized typography; specify PNG, JPG, WebP, or side-by-side Before/After Proof Card export based on the task.
