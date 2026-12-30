# desktop-pet · Task Reminder Pet

A pixel dog sits on your desktop and watches your ZCode sessions. When one of them **finishes, gets interrupted, or needs your confirmation or an answer**, it alerts you with an animation and a speech bubble (Chinese text, for example "第2个任务结束了", which means "Task 2 finished"), so you do not have to keep checking the session list. **macOS only**; it does not work on Windows or Linux.

[中文说明](README_CN.md)

## What it does

| You do | What happens |
| --- | --- |
| Click the dog | Opens / closes the session panel: every session with its number, state (running / needs your input / done / interrupted / failed) and elapsed time. About half a second after the pointer leaves, the panel closes by itself (not while you are dragging the dog or a context menu is open) |
| Click a row in the panel | Brings ZCode to the front so you can look at that session |
| Drag the dog | Moves it (the position is remembered). Drop it at the left or right screen edge to dock it: 2 seconds after the pointer leaves, it slides sideways and shows only its head; it slides back out when something needs your attention |
| Right-click the dog | Hide pet, mute (no bubbles), idle opacity, auto-collapse at the edge, quit |
| Bubbles | One line each for finished, interrupted, failed, waiting for approval and waiting for an answer; several reminders are queued and shown one by one |
| Hover the dog | Semi-transparent most of the time so it does not cover your work; becomes opaque under the pointer |
| Number on the dog | Reminders you have not looked at yet; cleared when you open the panel |

When there is no bubble: while the panel is open, and when muted (then the dog only animates). Bubbles do show while you are looking at ZCode: with several sessions running you are inside ZCode anyway, and that is exactly how you notice another one has finished.

## How it works

```text
ZCode hooks (6 events)
   │  runs hooks/notify.js on every event
   ▼
events.jsonl in the data directory (one JSON line per event, append-only)
   │  + an in-system notification to wake the dog
   ▼
macos/pet.js (the shell: window, menu, edge docking)
   │
   ▼
app/index.html (drawing and session logic)
```

- The first hook event starts the dog; it quits by itself about 2 seconds after ZCode quits. It has no Dock icon and does not appear in the app switcher.
- Pressing **Stop** in ZCode emits no hook event at all, so every 5 seconds the dog cross-checks ZCode's local session records and marks such a session as interrupted.

## Network, dependencies, file access and side effects

| Kind | What | Notes |
| --- | --- | --- |
| Network | None | The plugin makes no network requests at all |
| Models, APIs, services | None | It calls no model and depends on no online service; it needs only ZCode and the system components built into macOS (AppKit, WebKit) |
| What runs | Only built-in macOS programs: `/usr/bin/osascript` (scripting; runs the hook forwarder and the dog), `/bin/sh` (appends one line to the record file and starts the dog in the background), `/usr/bin/lsappinfo` (checks whether ZCode is still running), `/usr/bin/sqlite3` (read-only queries on ZCode's local databases), `/usr/bin/open` (brings ZCode to the front) | No binaries, no third-party dependencies |
| Hooks | Subscribes to 6 events: `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`, `Stop`; configured in `hooks/hooks.json` | Every event runs `hooks/notify.js`: it appends one line, posts one notification and exits; 5-second timeout; it exits silently on failure, so it never slows ZCode down |
| MCP servers | None | — |
| Writes | Data directory: `~/Library/Application Support/zcode-desktop-pet/` (or the directory ZCode assigns to the plugin) | `events.jsonl`, log `pet.log`, settings `settings.json`, window position `window-pos.json`, lock `pet.lock/` |
| Reads | ZCode config `~/.zcode/cli/config.json` | Only to see whether this plugin is disabled |
| Reads (opened read-only) | ZCode local databases `~/.zcode/v2/tasks-index.sqlite`, `~/.zcode/cli/db/db.sqlite` | Session titles; per-turn results, used to detect a manual stop |
| Data from hooks | Session id, working directory (only the last path segment is kept as the project name), tool name, first line of the error | Written only to the local record file; nothing is sent anywhere |
| Other side effects | When you click a row in the panel, ZCode is launched a second time (it finds that it is already running, un-minimizes its window and the new process exits) and then brought to the front with `open -b` | Happens only when you click |
| Third-party code, assets, services | None | The dog artwork is pixel art drawn by the author in code; no third-party image assets are included. Code and artwork are published under the MIT license (see License) |

## Known limitations

1. **The menu bar icon may be invisible.** When the right side of the menu bar is already full (common on MacBooks with a notch), the system places new icons behind the notch. The dog itself is not affected. To get a hidden dog back, wait for its next reminder (it shows itself), or disable and re-enable the plugin in ZCode.
2. **It depends on ZCode's internal files.** Session titles and manual-stop detection read ZCode's local databases; if a ZCode update changes their format, those two things may stop working (hook-based reminders for finished, interrupted, etc. keep working).
3. **macOS only, and only tested on macOS 26.** Other systems do not have `osascript`, so the hook exits quietly and the dog never appears; not tested on Windows or Linux.
4. The dog must be started by the hooks. Running `pet.js` directly in another way may steal keyboard focus.
5. **The bubble and panel texts are Chinese only.** There is no English interface yet.

## Porting to another OS

Replace `hooks/notify.js` and `macos/pet.js` with scripts for that system and keep the contract: the hook appends one JSON line per event to `events.jsonl` in the data directory, then wakes the dog by whatever mechanism the system offers. The fields of each line are the `payload` in `hooks/notify.js`.

## License

MIT, see [LICENSE](LICENSE).
