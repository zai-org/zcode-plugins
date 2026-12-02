# 163 Mail Assistant (`163-mail`)

> **Disclaimer:** Unofficial community plugin for NetEase Mail, not affiliated with or endorsed by NetEase, Inc. All product names and trademarks belong to their respective owners.

A zero-dependency ZCode plugin that gives AI agents safe, reliable access to NetEase mailboxes — personal mail (163.com / 126.com / yeah.net / 188.com / vip.163.com / vip.126.com) and NetEase enterprise mail (`qiye.163.com`, `ym.163.com`, custom hosts) — over IMAP/SMTP with an MCP server plus an agent skill.

## Highlights

- **Zero runtime dependencies.** Pure Node.js (>= 20) standard library. No `npm install`, no Python environment.
- **NetEase protocol hardened.** RFC 2971 `IMAP ID` after login (avoids `Unsafe Login`), Modified UTF-7 Chinese folder names, GB18030/Big5 charset recovery, `MOVE` with `COPYUID`-verified `UIDPLUS` fallback (never unscoped `EXPUNGE`), SMTP 465 with 25+STARTTLS fallback, Sent-folder deduplication.
- **Chinese-safe search.** Server-side date/flag filtering plus client-side NFKC/case-insensitive header filtering, optional bounded body scan, and `next_before_uid` pagination — NetEase's IMAP `SEARCH` ignores keywords.
- **Verification-code extraction.** Scored OTP extraction (6-digit boost, year/URL filtering) with optional polling wait for newly arriving mail.
- **Two-phase confirmation.** `send_email` and move/trash operations return a preview plus a single-use HMAC-SHA256 token bound to the exact payload (body/attachment hashes); nothing is sent or moved until you confirm.
- **Prompt-injection fencing.** All mail-derived text is wrapped in random-nonce `<<<EMAIL_CONTENT>>>` markers with look-alike markers defused.
- **Attachment safety.** Downloads are sanitized (path traversal, Windows reserved names), never overwrite, are capped at 50 MiB, and get a Windows `Zone.Identifier` mark. Outgoing attachments reject UNC paths, sensitive directories (`.ssh`, `.aws`, `AppData`, …), and cap at 20 MiB total.
- **Secrets never enter chat.** An ephemeral loopback-only (`127.0.0.1`) browser wizard with CSRF/Origin/CSP checks collects the client authorization code, verifies IMAP+SMTP live, and stores it via Windows DPAPI / macOS Keychain / permission-scoped files.

## Components

| Type | Location | Purpose |
| --- | --- | --- |
| MCP server | `scripts/mcp-server.mjs` (declared in `.mcp.json`) | 12 tools over stdio |
| Skill | `skills/163mail/SKILL.md` | Safe workflow guidance (skill name: `163mail`) |
| CLI | `scripts/cli.mjs` | `setup --web`, `accounts`, `doctor`, `selftest` |

## MCP tools

`list_accounts`, `list_folders`, `search_messages`, `read_message`, `get_thread`, `download_attachment`, `get_verification_code`, `create_draft`, `send_email`, `manage_messages`, `open_setup_wizard`, `selftest`.

## Setup wizard & account management

`open_setup_wizard` starts an ephemeral `127.0.0.1` page and **auto-opens the browser**. The page has two views:

- **Account management**: list configured accounts, add, delete (removes the locally stored credential too), and switch the default account.
- **Add / update account**: per-domain official authorization-code tutorial cards (personal mail via 帮助中心, enterprise mail via 官网) that highlight as you type the email domain; submit performs live IMAP (RFC 2971) + SMTP verification before saving.

## Offline self-check (`selftest`)

No account? Call `selftest` (tool or `node scripts/cli.mjs selftest`) for a zero-configuration report covering Modified UTF-7, RFC 2047/GB18030 decoding, MIME composition, attachment path safety, HMAC confirmation tokens, prompt-injection fences, verification-code extraction — plus an offline demo pipeline on bundled sample emails (parse → read → extract code → compose reply with quoted thread → two-phase confirmation).

## Configuration

- Environment variables: `NETEASE_MAIL_USER` + `NETEASE_MAIL_AUTH_CODE` (single account), `NETEASE_MAIL_MODE` (`readonly` | `draft` | `full`, default `draft`), `NETEASE_MAIL_CONFIG`, `NETEASE_MAIL_DOWNLOAD_DIR`, `NETEASE_MAIL_ATTACHMENT_ROOTS`, and per-account `NETEASE_MAIL_AUTH_CODE__<UPPER_UNDERSCORED_EMAIL>`.
- Config file (no secrets stored): `%APPDATA%\netease-mail-assistant\config.json` (Windows) or `~/.config/netease-mail-assistant/config.json`.
- Credentials: Windows DPAPI-encrypted store / macOS Keychain (`security`) / `0600` permission-scoped secrets file; loaded via `keyring`-free local code only.

## Side effects (disclosure)

- **Network access:** connects to NetEase IMAP/SMTP hosts over TLS (993/465, optional 25+STARTTLS) with your credentials; no third-party service receives your mail or credentials.
- **File writes:** attachment downloads go under `~/.netease-mail-assistant/downloads` (override via `NETEASE_MAIL_DOWNLOAD_DIR`); config/secrets are written under the user config directory with restrictive permissions.
- **Command execution:** on Windows the DPAPI helpers invoke `powershell.exe` locally for encryption only; on macOS `/usr/bin/security` is used for Keychain storage.
- **No telemetry, no obfuscated code, no bundled binaries.**
- **UI styling:** the local setup page uses a warm white + honey-gold palette derived from the custom mailbox icon (`assets/icon.png` / `assets/icon.svg`), implemented in inline CSS with zero third-party runtime code or automatic external requests.

## Example Prompts

- `Check if I have any unread emails in my 163 mailbox today and summarize the key points`
- `Grab the login verification code that just arrived in my inbox`
- `Reply to Zhang Wei's statement email and save a draft saying I'll send the confirmation letter tomorrow`
- `Send an email to work@example.com from my 163 mailbox and attach the quote file on my Desktop`
- `Switch my email account and open the account manager`

## Quick start

1. Install the plugin from your marketplace, then ask the agent: *"Open the NetEase Mail setup wizard"* (or run `node scripts/cli.mjs setup --web`); the local setup page opens automatically in your browser.
2. Follow the built-in official tutorial links to create a client authorization code, enter your email and code, and save (IMAP + SMTP are verified live before encrypted local storage).
3. You can also run *"Run 163-mail offline selftest"* without any account to confirm everything works.

## Development

```bash
node --test tests/plugin.test.mjs   # 50 unit + stdio e2e tests
node scripts/cli.mjs selftest       # zero-config offline self-check & demo (22 checks)
node scripts/cli.mjs doctor         # live IMAP/SMTP connectivity check
```

License: MIT. See `specs.md` for the full design specification.
