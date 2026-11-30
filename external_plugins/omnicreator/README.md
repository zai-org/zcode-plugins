# Omni Creator — Remote MCP Server & Agent Skills

**[Omni Creator](https://omnicreator.art/)** is an online **[AI photo editor](https://omnicreator.art/)** and image generator. Edit photos by typing—**[replace a photo background](https://omnicreator.art/use-cases/background-replace)**, remove unwanted objects, turn phone snapshots into clean **[product photos](https://omnicreator.art/use-cases/product-photo)**, change outfits, relight scenes, upscale images, run virtual try-on, or generate images from text.

- **Remote Streamable HTTP MCP**: `https://omnicreator.art/mcp`
- **OAuth 2.1 Discovery**: `https://omnicreator.art/.well-known/oauth-protected-resource` (RFC 9728 / RFC 8414 / PKCE `S256` / Dynamic Client Registration)
- **Live Directory**: `https://omnicreator.art/llms.txt`
- **Support**: `support@omnicreator.art`

## Tools (`https://omnicreator.art/mcp`)

| Tool | Auth | Purpose |
|------|------|---------|
| `get_overview` | None | Live Omni Creator facts, credit rules, supported formats, and URLs |
| `list_capabilities` | None | Structured list of all 10 photo editing & generation modes plus credit rates |
| `generate_image` | OAuth 2.1 | Generate a new image from a text prompt (`1:1`, `4:3`, `3:4`, `16:9`, `9:16`) |
| `edit_image` | OAuth 2.1 | Edit an uploaded photo or public HTTPS image URL (`background`, `remove`, `product`, `fashion`, `lighting`, `freeform`, `upscale`, `tryon`, `dual`) |
| `check_task_status` | OAuth 2.1 | Check progress and retrieve the finished image URL for a pending task |
| `get_account_quota` | OAuth 2.1 | Inspect available credits, subscription tier, and daily `+6` check-in status |

## Quick Install

### Claude Code / Cursor / Windsurf / ZCode (`mcpServers`)

```json
{
  "mcpServers": {
    "omnicreator": {
      "type": "http",
      "url": "https://omnicreator.art/mcp"
    }
  }
}
```

### Agent Skills (`skills.sh`)

```bash
npx skills add wangneo276-lgtm/omnicreator-mcp
```

### DeepSeek Harness

Configured via `package.json` (`dsh.bundle.patch`) and `cordis.patch.yml` using `@deepseek-ai/dsh-mcp-client`.

### Claude Code Marketplace

```bash
claude plugin marketplace add wangneo276-lgtm/omnicreator-mcp
```

## Live Credits & Limits

- **Free starter & daily check-in**: New accounts signing in with Google receive **6 welcome credits**, plus **+6 credits daily** on check-in (free tier supports up to 6 free credits / 3 Standard 1K images per UTC day).
- **Credit rates per finished image**: Standard `1K/2K/4K` = `2 / 4 / 6` credits; Banana `1K/2K/4K` = `6 / 8 / 12` credits; Seedream `1K/2K` = `5 / 10` credits; Kling `2K/4K/8K` = `8 / 12 / 20` credits (2K/4K/8K and Kling require an active subscription).
- **Fair billing**: Credits are only deducted when a finished image is delivered; failed tasks never charge credits.
- **Supported formats**: PNG, JPEG, and WebP via MCP (up to 8 MB); JPG, PNG, WebP, AVIF, HEIC, and HEIF (up to 25 MB) in the web studio.

## License

MIT
