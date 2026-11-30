---
name: edit-photo
description: >
  Edit photos by typing via Omni Creator Remote MCP (https://omnicreator.art/mcp):
  replace backgrounds, remove unwanted objects, generate studio product photos,
  change outfits, relight scenes, upscale resolution, virtual try-on, or combine
  two images.
---

# Edit Photos by Typing with Omni Creator

Use the `edit_image` tool on **`https://omnicreator.art/mcp`** whenever the user wants to modify an existing photo using natural language.

## Choosing the Right Mode

- `background`: Replace the background while keeping the foreground subject intact (e.g. `"clean white studio"`, `"sunlit marble cafe"`).
- `remove`: Erase unwanted people, clutter, or objects (e.g. `"remove the trash can and power lines"`).
- `product`: Transform a phone snapshot into an e-commerce product shot (e.g. `"soft studio shadow on warm linen surface"`).
- `fashion`: Swap clothing while keeping pose and face consistent.
- `lighting`: Relight the scene (e.g. `"warm golden-hour rim light from the left"`).
- `upscale`: Re-render at sharper detail without requiring a custom prompt.
- `tryon`: Pass `image` (person) + `second_image` (garment reference).
- `dual`: Combine two images using `image` + `second_image` and refer to `"the first image"` and `"the second image"` in `prompt`.
- `freeform`: General natural-language photo edit.

## Execution Steps

1. Confirm you have an attached `image` or a public HTTPS `image_url` (PNG, JPEG, or WebP, max 8 MB).
2. Call `edit_image` with `mode`, `prompt` (omit only for `upscale`), `aspect_ratio: "auto"`, `model: "standard"`, and `resolution: "1k"` (unless the user has an active subscription and requests `2k`/`4k`/`8k`).
3. If `status` is `"processing"`, wait ~15 seconds and call `check_task_status` with the returned `task_id`.
4. Return the finished image URL clearly to the user. Failed tasks are never charged credits.
