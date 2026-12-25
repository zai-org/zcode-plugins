# Birthday Website Maker MCP

[Birthday Website Maker](https://birthdaywebsite.app/) provides a zero-auth remote Streamable HTTP Model Context Protocol server (`https://birthdaywebsite.app/mcp`) and agent skill repository (`birthday-website-maker-mcp`) for creating interactive personal birthday surprise websites right from chat.

## Live Web Tools

- [birthday website maker](https://birthdaywebsite.app/) — Build interactive digital birthday cards with Polaroid photo walls, sealed envelope letters, cake candle rituals, and shareable mobile links.
- [virtual birthday cake](https://birthdaywebsite.app/virtual-birthday-cake) — Create a shared interactive birthday cake where friends light candles and leave group wishes online.
- [digital birthday card with music](https://birthdaywebsite.app/digital-birthday-card-with-music) — Pair your birthday page with background melodies and interactive keepsake sections.

## MCP Configuration

Add the remote server to your MCP client configuration using `"type": "http"` and the endpoint `https://birthdaywebsite.app/mcp`:

```json
{
  "mcpServers": {
    "birthday-website-maker": {
      "type": "http",
      "url": "https://birthdaywebsite.app/mcp"
    }
  }
}
```

Install the companion agent skill with the CLI command:

```bash
npx skills add 1sadjlk/birthday-website-maker-mcp
```

## Remote MCP Tools

| Tool | Access | Description & Parameters |
| :--- | :--- | :--- |
| `list_birthday_music_and_sections` | Read-only | Lists 9 free songs (`classic`, `sunny-pop`, `campfire-folk`, `little-choir`, `piano-ballad`, `party-remix`, `bestie-pop`, `bestie-folk`, `bestie-choir`), available sections, and supported languages (`en`, `zh`, `ja`, `ko`). |
| `create_birthday_surprise_website` | Write | Creates an interactive birthday page. Requires `recipient_name`; optional `sender_name`, `letter`, `wishes`, `loves`, `story`, `birthday`, `music_track`, `show_opening`, `photo_urls` (up to 6 public HTTPS URLs), and `locale`. Returns `share_url` (`/g/{id}`), private `edit_url`, and an interactive MCP Apps card (`ui://birthdaywebsite/gift-card.html`). |
| `get_birthday_website_preview` | Read-only | Reads the public summary of an existing birthday page by its 12-character `gift_id`, returning a protected notice if the page is password-locked. |

## Scope & Limits

- **Zero sign-in required**: All remote MCP endpoints operate with zero sign-in or account registration required.
- **No payment handling**: The server never initiates, processes, or handles payments.
- **Password protection**: Locked pages stay private; the server never breaks or bypasses passwords on locked pages.
- **Independent service**: Operates as an independent service dedicated to creating and previewing birthday surprise pages over Streamable HTTP.

## Support & License

- Support: [support@birthdaywebsite.app](mailto:support@birthdaywebsite.app)
- License: MIT

## Network Access, Dependencies & Side Effects

- **Network requests**: Connects over HTTPS (Streamable HTTP JSON-RPC 2.0) solely to `https://birthdaywebsite.app/mcp`.
- **Authentication / API keys**: None required (zero-auth public endpoint).
- **Local files / commands / hooks**: None. This plugin ships only declarative manifests, Markdown commands/skills, and a remote MCP configuration (`.mcp.json`).
- **Side effects**: Calling `create_birthday_surprise_website` stores a user-requested birthday page on `birthdaywebsite.app` and returns a public `share_url` (`/g/{id}`) plus a private `edit_url`. The two query tools (`list_birthday_music_and_sections` and `get_birthday_website_preview`) are read-only.
- **Interactive UI**: `create_birthday_surprise_website` returns an MCP Apps card (`_meta.ui.resourceUri`: `ui://birthdaywebsite/gift-card.html`).
- **Third-party assets & licenses**: Brand icon (`assets/icon.png`) is original Birthday Website Maker artwork; plugin metadata and docs are MIT-licensed.
