---
description: Generate a new image from a text prompt via Omni Creator MCP
---

Use the `generate_image` tool from the `omnicreator` MCP server to create an image matching the user's prompt and requested aspect ratio (`1:1`, `4:3`, `3:4`, `16:9`, or `9:16`). If the task returns `status: "processing"`, wait ~15 seconds and call `check_task_status` to fetch the finished image URL.
