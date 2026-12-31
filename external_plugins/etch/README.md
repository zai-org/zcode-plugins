# Etch

[中文文档](./README_CN.md)

**Etchion, Etch your AI memory.**

Etch is an AI memory component by Etchion that gives AI assistants and coding agents long-term memory across sessions. Your host AI reads and writes memories through standard MCP tools — there is no approval queue — and on hosts with hooks, relevant memories are injected automatically. Etch is local-first, and syncing to your other devices is optional; synced memory entries are encrypted on your device before upload.

- **Remembers across sessions.** Preferences, constraints, project facts, decisions and lessons learned are kept from one session to the next, so you stop re-explaining your background.
- **Recalls when it matters.** On hosts with hooks, relevant memories are injected automatically and deterministically, as reference data rather than instructions. You can also search on demand.
- **Local-first, account optional.** Works without an account. Your memory data lives in `~/.etch` on your computer, and Etch does not upload raw conversation records.
- **Encrypted sync when you want it.** With an account, memory entries are encrypted on your device before syncing to your other devices. The server does not store plaintext memories, passwords, or recovery codes.
- **Governable by design.** Correct, forget or restore any memory, review its history, and pause or set exclusions whenever you need to.

## Local-first and pricing

Etch is designed local-first: no account registration is required to use all local features for free, and your data is stored on your device by default. Register and verify your email to enable cloud sync. Even if cloud services become paid in the future, local features and local data will always remain free, secure, and fully accessible.

## Installation (ZCode plugin)

Etch is a ZCode plugin for Windows 64-bit. Search for `Etch` in the ZCode plugin marketplace, install it, and enable it. The plugin bundles a portable runtime, so you do not need to install Python separately. You can use all local features without creating an account.

## Optional: connect your account (enables cloud sync)

1. Create a new task and run the plugin command `connect-memory`, or simply say "connect etch memory account" to the AI.
2. The Etch console opens in ZCode's side panel; register a new account or sign in to an existing one. (In hosts without a panel, a local page bound to `127.0.0.1` opens in your browser instead.)
   - The default recovery mode is **hosted recovery (`hosted`)**: use your email and password to recover when changing devices or forgetting your password.
   - **Strict E2E (`strict`)** is an advanced option; the recovery code is shown only once, so save it offline immediately. In strict mode the server cannot obtain your key.
3. Complete the email verification code step as prompted. Once the console shows success, return to the AI conversation.

Enter your account password only on the local connection page — never share it in chat.

## Daily use

- Just chat normally: the AI calls memory tools when needed; the plugin hooks automatically inject usage instructions, recall relevant memories, and stage the current turn's raw conversation evidence locally.
- Manage memories: run the plugin command `manage-memory`, or say "manage memory" to the AI, then search, correct, forget, or restore memories, review history, view sync status, and generate a pairing token for a new device in the console panel.
- With an account connected, memory entries are encrypted on your device before syncing across your devices. Raw conversation records stay on the device where they were captured.

## What the plugin runs

- **MCP server**: `etch` (stdio), started with the bundled `runtime/python.exe -m etch.mcp`; it exposes 14 local memory tools.
- **Hooks**: `SessionStart` injects memory usage instructions; `UserPromptSubmit` performs local read-only recall injection; `Stop` stages the turn's raw conversation record locally. Hooks run the bundled runtime's `etch hook session|prompt|stop` locally, fail open, do not call an external model, and do not access the network.
- **Commands**: `connect-memory` and `manage-memory` call the MCP tool `open_web_console`, which opens the Etch console in ZCode's side panel. The console is a local page served on `127.0.0.1` with a random access token and follows ZCode's light/dark theme.
- **Local runtime**: a bundled Windows embeddable Python 3.11 runtime plus `cryptography`, `cffi`, `pycparser`, `click`, and `colorama`; no system Python or Node.js is required.

## Data, network, and privacy

- The local data directory is `~/.etch` (memory database, local keys, account binding). Uninstalling the plugin does not delete it; remove that directory manually to erase all local data.
- In local mode your memories are not uploaded, and raw conversation records stay on the device where they were created.
- When you connect an account, memory entries are encrypted on your device before syncing to your other devices. The server does not store plaintext memories, passwords, or recovery codes; in strict mode the server cannot obtain your key.
- Etch itself sends no telemetry and makes no external model calls. Memories are written by the model of the host you already use.
- The plugin sends outbound HTTPS requests to `https://sync.etchion.dev` only for account connection/sync flows. The local console listens only on `127.0.0.1` with a random access token.

## Side effects

- Writes to `~/.etch` (SQLite database and local settings).
- Starts a short-lived local web server on `127.0.0.1` with a random token when you run `connect-memory`/`manage-memory`.
- Runs its bundled Python runtime for the MCP server and hooks.

## Requirements

- **Operating system**: Windows 64-bit (the bundled runtime currently runs on Windows only).
- **Host**: an AI assistant or coding agent with MCP support. Automatic recall requires a host that supports hooks; plugin packages are currently available for ZCode and DSH.

## Documentation and development

- Host integration guide: <https://github.com/etchion/etch/blob/main/docs/hosts/zcode.md>
- User documentation: <https://github.com/etchion/etch/blob/main/docs/user/hosts/zcode.md>
- Source repository: <https://github.com/etchion/etch>

The plugin is built from the Etch repository with `scripts/build_zcode_plugin.py --package`; build artifacts are not committed to the main repository.

## License

Apache-2.0. See [LICENSE](LICENSE). Licenses for third-party components bundled in the runtime are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and under `runtime/LICENSES/`.
