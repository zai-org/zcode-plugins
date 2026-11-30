---
name: generate-image
description: >
  Generate new images from text descriptions using Omni Creator Remote MCP
  (https://omnicreator.art/mcp) across 1:1, 4:3, 3:4, 16:9, and 9:16 aspect
  ratios with Standard 1K starting at 2 credits.
---

# Generate Images from Text with Omni Creator

Use the `generate_image` tool on **`https://omnicreator.art/mcp`** to create original visuals from a text description.

## Steps

1. Refine the user's request into a concrete visual prompt covering subject, environment, lighting, framing, and style.
2. Pick the closest `aspect_ratio` (`1:1`, `4:3`, `3:4`, `16:9`, or `9:16`).
3. Call `generate_image` with `model: "standard"` and `resolution: "1k"` by default (2 credits; free accounts get 6 welcome credits + 6 daily check-in credits).
4. If the tool returns `status: "processing"` with a `task_id`, wait ~15 seconds and call `check_task_status` to get the completed image URL.
5. Share the resulting image link with the user and offer follow-up refinements via `edit_image`.
