---
description: Edit an image by typing (replace background, remove objects, product shot, relight, upscale, try-on) via Omni Creator MCP
---

Use the `edit_image` tool from the `omnicreator` MCP server on the user's attached image or public HTTPS `image_url`. Pick the best `mode` (`background`, `remove`, `product`, `fashion`, `lighting`, `freeform`, `upscale`, `tryon`, or `dual`), default to `model: "standard"` and `resolution: "1k"`, and if the task is still processing, follow up with `check_task_status` until the finished image URL is returned.
