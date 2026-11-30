# ReWords AI

[中文文档](./README_CN.md)

Edit, translate, remove, and extract text inside finished images (PNG, JPEG, WebP) directly inside ZCode via the [ReWords AI](https://rewordsai.app) Remote MCP server—while preserving original typography, perspective, lighting, and backgrounds.

Useful for localizing product screenshots, landing-page graphics, posters, e-commerce visuals, signs, and menus across 50+ languages without re-designing source files.

## What's Included

| Component | Name | Description |
| --- | --- | --- |
| **MCP Server** | `rewords` (`https://rewordsai.app/mcp`) | Streamable HTTP remote MCP server with browser OAuth 2.1 authentication (PKCE + Dynamic Client Registration) and interactive Before/After MCP Apps preview card (`ui://rewords/editor-card.html`). |
| **Skill** | `get-started` | Walks through OAuth connection, checking credit balance, and running a first image edit or OCR task. |
| **Skill** | `edit-image-text` | Guides tool selection for text replacement, 50+ language translation, clean text/watermark removal, and OCR. |
| **Command** | `/rewords-ai:edit` | Replace specific text or cleanly erase unwanted text inside an image. |
| **Command** | `/rewords-ai:translate` | Translate all visible text inside an image into a target language while preserving layout and style. |
| **Command** | `/rewords-ai:ocr` | Extract visible text lines from an image without modifying it (0 credits). |

## MCP Tools

| Tool | Credits | Interactive UI | Purpose |
| --- | --- | --- | --- |
| `extract_image_text` | Free (0 credits) | No | Detect and extract visible text lines and positions across 50+ languages. |
| `edit_image_text` | 10 (`1k`) / 20 (`2k`) / 30 (`4k`) | Yes (`ui://rewords/editor-card.html`) | Replace specific words, translate all text into a target language, or erase unwanted text/watermarks. |
| `get_edit_job_status` | Free (0 credits) | Yes (`ui://rewords/editor-card.html`) | Poll status and retrieve the finished output image URL for a previously submitted job. |
| `get_account_credits` | Free (0 credits) | No | Check available credits and unlocked resolution tiers (`1k`, `2k`, `4k`) on the connected account. |

## Quick Start

1. Install and enable **ReWords AI** from the ZCode Plugin Marketplace.
2. Start a session and invoke any ReWords command or ask ZCode to edit/translate an image (for example, `/rewords-ai:translate` or *"Translate the Japanese text in https://rewordsai.app/images/cases/store-before.jpg into English"*).
3. On first use, ZCode opens your browser to authorize your ReWords AI account via OAuth 2.1 (`rewords:read`, `rewords:write`). No API key needs to be pasted manually.
4. New accounts include 10 free trial credits (enough for one 1K image edit), and OCR via `extract_image_text` is free.

### Image Input Note

Because `rewords` is a remote HTTP MCP server, pass either a **public HTTPS image URL** (`image_url`, PNG/JPEG/WebP up to 8 MB) or a **host-provided image attachment** (`image`). Local filesystem paths cannot be read directly by the remote server.

## Network Access, Permissions & Side Effects

- **Remote endpoints contacted**:
  - `https://rewordsai.app/mcp` (MCP Streamable HTTP JSON-RPC endpoint)
  - `https://rewordsai.app/.well-known/oauth-protected-resource` and `https://rewordsai.app/.well-known/oauth-authorization-server` (OAuth discovery)
  - `https://rewordsai.app/oauth/register`, `/oauth/authorize`, `/oauth/token` (OAuth 2.1 DCR + PKCE authorization flow)
  - `https://rewordsai.app/mcp/execute/:id` and `/mcp/poll/:id` (called from the `ui://rewords/editor-card.html` interactive preview card using job-scoped tokens to display edit progress and Before/After output)
- **Local execution & filesystem**: This plugin contains **no local binaries, no Hooks, and no shell scripts**. It does not read or modify local workspace files on its own.
- **Data & credits**: Only images you explicitly submit to `extract_image_text` or `edit_image_text` are uploaded to ReWords AI for processing. Calling `edit_image_text` deducts credits from your connected ReWords AI account (`10` for `1k`, `20` for `2k`, `30` for `4k`). No payments or subscriptions are processed inside ZCode.
- **Privacy & Terms**: [Privacy Policy](https://rewordsai.app/privacy-policy) · [Terms of Service](https://rewordsai.app/terms-of-service) · [Support](https://rewordsai.app/email-support)

## License

Plugin manifest, commands, and skills in this directory are released under the [MIT License](./LICENSE). The remote service at `https://rewordsai.app` is operated by ReWords AI under its Terms of Service.
