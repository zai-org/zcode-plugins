# SameFont AI — Remote MCP Server & Agent Skills

[中文文档](./README_CN.md) · [Website](https://samefontai.com/) · [Pricing](https://samefontai.com/pricing) · [Support](https://samefontai.com/support)

> Official Remote MCP server and Agent Skills repository for SameFont AI (https://samefontai.com), a browser-based tool to edit text in PNG, JPG/JPEG, and WebP images with the same font online without TTF/OTF font files or PSD/Figma source layers. Combining 50+ script OCR click-to-edit, manual Box-Select, pixel-sampled typography matching, and Pixel-Lock compositing, it keeps unedited faces, icons, and backgrounds sharp and exports PNG, JPG, WebP, or side-by-side Before/After Proof Cards. Standard AI edits or erasures cost 10 credits (new Google sign-in accounts receive 10 free trial credits), while browser-local text blur/redaction (/blur-text-in-image) runs at 0 credits with zero upload and no login. The zero-auth read-only Streamable HTTP endpoint (https://samefontai.com/mcp) exposes four tools (plan_image_text_edit, list_samefont_workflows, estimate_edit_credits, check_edit_compliance) and strictly prohibits editing passports, government IDs, driver licenses, diplomas/certificates, bank statements, tax records, or payment receipts.

- **Remote MCP Endpoint (Streamable HTTP)**: `https://samefontai.com/mcp`
- **Official MCP Registry Namespace**: `com.samefontai/samefont-ai`
- **Authentication**: Zero-auth read-only public Remote MCP — no API key, no sign-in, and no payment required to plan workflows, estimate credits, or verify compliance.

## Core SameFont AI Pages

- [edit text in image with same font](https://samefontai.com/) — Browser workspace to edit text in PNG, JPG/JPEG, and WebP images with the same font using 50+ script OCR, Box-Select, pixel-sampled typography matching, and Pixel-Lock compositing without TTF/OTF files or PSD/Figma layers.
- [edit text in screenshot](https://samefontai.com/edit-text-in-screenshot) — Update UI copy, labels, and numbers in PNG, JPG, or WebP screenshots using 50+ script OCR click-to-edit or manual Box-Select while keeping surrounding icons and layouts sharp via Pixel-Lock.
- [edit text in jpg](https://samefontai.com/edit-text-in-jpg) — Modify text inside JPG/JPEG images with pixel-sampled font matching, Pixel-Lock background preservation, and PNG, JPG, WebP, or Before/After Proof Card export.
- [blur text in image](https://samefontai.com/blur-text-in-image) — Browser-local text blur and redaction tool that runs at 0 credits with zero upload and no login required.

Additional dedicated workflows: [Edit Date in Photo](https://samefontai.com/edit-date-in-photo) · [Remove Text from Image](https://samefontai.com/remove-text-from-image) · [Edit Text in Scanned Document](https://samefontai.com/edit-text-in-scanned-document)

## Quick Connect

### Claude Code / Cursor / Windsurf / ZCode (`.mcp.json`)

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

### Install Agent Skills (`skills.sh`)

```bash
npx skills add windycylind/samefont-ai-mcp --skill image-text-edit-planner --skill get-started
```

## Available Read-Only MCP Tools

| Tool | Description |
|------|-------------|
| `plan_image_text_edit` | Recommend the matching SameFont AI tool route, OCR vs manual Box-Select strategy, Pixel-Lock tips, and PNG/JPG/WebP or Before/After Proof Card export format. |
| `list_samefont_workflows` | List or search all 7 browser-based SameFont AI workflows with processing mode (Pixel-Lock cloud vs browser-local Canvas) and credit cost. |
| `estimate_edit_credits` | Calculate credit usage (`10` credits per standard AI edit/erasure; `10` free trial credits on new Google sign-in; `0` credits for local browser blur). |
| `check_edit_compliance` | Check acceptable use rules (prohibits passports, government IDs, driver licenses, diplomas, bank statements, tax records, and receipts) and route sensitive masking to zero-upload local redaction. |

## Multi-Harness Compatibility

This repository ships ready-to-use manifests for:
- **Official MCP Registry** (`server.json`, domain-verified namespace `com.samefontai/samefont-ai`)
- **Agent Skills (`skills.sh`)** (`skills/*/SKILL.md`)
- **Cursor / Claude Code** (`.cursor-plugin/plugin.json`, `.claude-plugin/`, `commands/`)
- **ZCode** (`.zcode-plugin/plugin.json`)
- **DeepSeek Harness** (`package.json` + `cordis.patch.yml` + `locale/`)
- **Smithery / Glama** (`smithery.yaml`, `.mcp.json`)

## Links

- Homepage: https://samefontai.com/
- Pricing & Credit Packs: https://samefontai.com/pricing
- Support: https://samefontai.com/support (`support@samefontai.com`)
- Privacy Notice: https://samefontai.com/privacy-notice
- Terms of Use: https://samefontai.com/terms-of-use

## License

MIT
