# dingtalk-notify

[中文说明](README_CN.md)

DingTalk push notifications for ZCode. Running tasks remotely? Stop waiting
blindly: the moment ZCode **waits for a permission approval** or **ends a turn
awaiting your reply**, a DingTalk group robot pushes a markdown card (project /
tool / command summary / session id / time), optionally with a **"▶ Open remote
control"** button — one tap on your phone opens this machine's ZCode web remote
console.

- **Zero dependencies**: runs on `zcode-python`, bundled with every ZCode install. No Node, no packages.
- **Cross-platform**: Windows / macOS / Linux via a polyglot wrapper (same approach as the official `design` plugin).
- **Best-effort**: push failures or a missing runtime exit silently — the session is never blocked or denied.
- **Secrets stay local**: stored only in `~/.zcode/hooks/dingtalk-notify.json`, never shipped with the plugin.

## Install

- **Official marketplace**: Settings → Plugin Management → Discover → search
  `dingtalk-notify` (钉钉提醒) → Install.
- **From source**: get the plugin repository, then Settings → Plugin Management
  → Add → Add Plugin Marketplace, paste the repository root directory (the one
  containing `marketplace.json`), and install from that market.

Open a **new ZCode session** after installing — hooks load at session start.

## Setup

Say "**配置钉钉提醒**" (or "set up DingTalk notify") to the agent — the bundled
`setup-dingtalk-notify` skill walks you through: create a DingTalk group robot
(security mode: **signed / 加签**) → paste webhook + SEC secret → optionally
paste the remote-control link → send a test card.

Manual setup — write `~/.zcode/hooks/dingtalk-notify.json`:

```json
{
  "webhook": "https://oapi.dingtalk.com/robot/send?access_token=...",
  "secret": "SEC...",
  "remoteUrl": "https://zcode.z.ai/remote/v4?sid=...&mid=...&name=...&app_version=...",
  "debug": false
}
```

- `remoteUrl` may be empty: the card falls back to plain text. Copy it from the
  desktop app's Web Remote Control dialog. First open on a phone requires
  signing in to zcode.z.ai.
- `debug: true` logs to `dingtalk-notify.log` in the same folder; turn it off afterwards.

## How it works

| Event | Fires when | Card |
|---|---|---|
| `PermissionRequest` | a permission dialog appears | ⏸ waiting for approval + tool/command summary |
| `Stop` | the turn ends awaiting user input | ✅ turn finished, awaiting reply |

The hook script reads the event JSON from stdin → builds markdown → signs the
request (HMAC-SHA256) → POSTs to the DingTalk robot webhook. Any error exits 0;
the permission dialog still shows for a human to handle normally.

## Behavior disclosure

- **Network**: one HTTPS POST per event to `oapi.dingtalk.com` (the user-configured robot webhook). No other endpoints, no telemetry, no model/API dependencies.
- **File writes**: reads `~/.zcode/hooks/dingtalk-notify.json`; appends to `dingtalk-notify.log` in the same folder only when `debug` is true; creates that folder if missing. Nothing else is written.
- **Commands**: the hook wrapper invokes the bundled `zcode-python` (fallbacks: `python3`/`python`/`py -3`) on the plugin's own script. No shell commands from event input are ever executed.
- **Hooks / side effects**: notification only. The hook never allows/denies permissions and never blocks a session. No MCP server.
- **Third-party material**: none bundled. MIT license.

## Limitations (current ZCode versions)

- The remote-control link opens the **console home**, not a specific
  conversation (the link is device-level; the web app reads no session
  parameter). The project name + first 8 chars of the session id in the card
  help you locate it.
- **AskUserQuestion** multiple-choice prompts do not fire hooks — they cannot be pushed or answered remotely.
- Push is one-way. Approving/denying from DingTalk would need an extra bridge service; not included.

## Security

`webhook`, `secret` and `remoteUrl` are credentials: keep them in the local user
folder only — **never commit or share them**. If leaked, reset the robot in the
DingTalk group settings / regenerate the remote link. The plugin source contains
no real secrets.

## Uninstall

Settings → Plugin Management → uninstall. To remove all traces, delete
`~/.zcode/hooks/dingtalk-notify.json` (and `.log`).

License: MIT
