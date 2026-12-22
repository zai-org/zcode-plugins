---
description: Generate a pure white-background e-commerce hero photo with detail lock via ProductShot AI MCP
---

Use the `generate_product_shot` tool from the `productshot-ai` MCP server to create a clean pure white-background main image (`output_goal: "white-background"`, `scene_description: "pure-white"`) from the product image provided by the user.

If no product photo or public HTTPS `image_url` was supplied, ask the user for one before calling the tool. Preserve original product geometry, logos, and packaging text, and report the interactive preview card or `psjob_` status.
