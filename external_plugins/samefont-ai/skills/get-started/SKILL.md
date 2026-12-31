---
name: get-started
description: Connect and verify the free zero-auth SameFont AI Remote MCP server (https://samefontai.com/mcp) for image text edit planning, credit estimation, and compliance checks.
---

# Getting Started with SameFont AI Remote MCP

Configure your MCP client with the public Streamable HTTP endpoint:

```json
{
  "mcpServers": {
    "samefont-ai": {
      "type": "http",
      "url": "https://samefontai.com/mcp"
    }
  }
}
```

## Quick Verification

1. Call `list_samefont_workflows` with `{}` to retrieve all 7 SameFont AI browser tools.
2. Call `plan_image_text_edit` with `{"image_type": "screenshot", "goal": "replace_text"}` to get a Pixel-Lock editing plan and direct link.
3. Call `estimate_edit_credits` with `{"image_count": 3, "task_type": "same_font_edit"}` to inspect credit usage and free trial eligibility.
4. Open [edit text in image with same font](https://samefontai.com/), [edit text in screenshot](https://samefontai.com/edit-text-in-screenshot), or [blur text in image](https://samefontai.com/blur-text-in-image) in your browser to run the edit directly.
