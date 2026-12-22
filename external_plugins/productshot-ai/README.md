# ProductShot AI — Remote MCP Server & Agent Skills

[中文文档](./README_CN.md) · [Website](https://productshotai.app) · [Support](https://productshotai.app/email-support/)

> Create detail-locked white-background hero shots, studio-lit visuals, lifestyle scenes, fashion model showcases, and upscaled e-commerce product photos via ProductShot AI Remote MCP.

- **Remote MCP Endpoint (Streamable HTTP)**: `https://productshotai.app/mcp`
- **Authentication**: OAuth 2.1 Dynamic Client Registration (connect your ProductShot AI account; verified new accounts receive 20 never-expiring welcome credits (2 free 1K photos), then 10 credits per 1K/2K image or 20 credits per 4K Ultra HD image).
- **Interactive Preview**: Supports MCP Apps interactive UI preview cards where supported by the host client.

## Quick Connect

### Claude Code / Cursor / Windsurf / ZCode (`.mcp.json`)

```json
{
  "mcpServers": {
    "productshot-ai": {
      "type": "http",
      "url": "https://productshotai.app/mcp"
    }
  }
}
```

### Install Agent Skills (`skills.sh`)

```bash
npx skills add 1sadjlk/productshot-ai-mcp --skill create-product-photos --skill get-started
```

## Available MCP Tools

| Tool | Description |
|------|-------------|
| `get_account_credits` | Check available credits, paid credits, membership tier, and per-photo credit cost. |
| `generate_product_shot` | Generate a white-background, studio-shot, lifestyle-scene, marketplace-main-image, or fashion-model product photo while locking original product shape, logos, and label text. |
| `upscale_product_image` | Create a sharper, higher-resolution version of a submitted product photo while preserving framing and label legibility. |
| `get_product_shot_status` | Poll progress and retrieve the result URL for an in-progress `psjob_` render owned by the connected account. |

## Multi-Harness Compatibility

This repository ships ready-to-use manifests for:
- **Official MCP Registry** (`server.json`, namespace `io.github.1sadjlk/productshot-ai`)
- **Agent Skills (`skills.sh`)** (`skills/*/SKILL.md`)
- **Cursor / Claude Code** (`.cursor-plugin/plugin.json`, `.claude-plugin/`, `commands/`)
- **ZCode** (`.zcode-plugin/plugin.json`)
- **DeepSeek Harness** (`package.json` + `cordis.patch.yml`)
- **Smithery / Glama** (`smithery.yaml`, `.mcp.json`)

## Popular E-commerce Workflows

- [AI Product Photography Generator](https://productshotai.app/ai-product-photography-generator/) — Studio, lifestyle, and marketplace visuals from one photo with Product Lock.
- [AI White Background Generator](https://productshotai.app/ai-white-background-generator/) — Clean pure-white catalog hero images for Amazon, Shopify, and Etsy.
- [AI Fashion Model Generator](https://productshotai.app/ai-fashion-model-generator/) — Turn flat-lay garment uploads into realistic on-model lookbooks.
- [Free Amazon Product Image Resizer](https://productshotai.app/free-amazon-image-resizer/) — Batch resize up to 20 images locally with pure-white #FFFFFF padding and ZIP export.
- [Free Etsy Image Resizer](https://productshotai.app/free-etsy-image-resizer/) & [Free Shopify Image Resizer](https://productshotai.app/free-shopify-image-resizer/) — Zero-upload browser presets for marketplace listings and banners.

## Links

- Homepage: https://productshotai.app
- Support: https://productshotai.app/email-support/ (support@productshotai.app)
- Privacy Policy: https://productshotai.app/privacy/
- Terms of Service: https://productshotai.app/terms/

## License

MIT
