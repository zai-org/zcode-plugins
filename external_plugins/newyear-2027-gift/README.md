# newyear-2027-gift (Haimeng 2027 New Year Gift)

[中文](./README_CN.md)

One sentence customizes the recipient, signature, greeting and photos, and the skill generates two ready-to-give 2027 New Year deliverables:

1. **Interactive gift (single-file HTML)**: a 3D particle galaxy with fireworks, a 5-second countdown, 7 webcam hand gestures on desktop, a 2026 Polaroid memory wall, 2027 fortune slips, a 9:16 poster export for social media, and a self-contained recipient file that opens directly in WeChat.
2. **Frameless translucent Windows desktop widget kit**: rendered with the built-in WPF runtime; draggable, with dual transparency sliders, three skins (gold / aurora / cyber), a New Year countdown, a workday countdown, a memo, tray background mode, always-on-top, click-through and start-with-Windows.

The plugin ships a single skill (`skills/newyear-2027-gift/`) and no commands, hooks, agents or MCP servers. The skill instructions and the generated pages are written in Chinese.

## Usage

After installing the plugin, start a new task, pick the `newyear-2027-gift` skill in the composer, and state the customization options in one sentence, for example:

> 用 2027 跨年礼物给「小海」做一份跨年烟花礼物，落款「海梦」，皮肤用极光，输出到 ./2027跨年礼物

| Option | Argument | Default |
| --- | --- | --- |
| Recipient nickname (max 12 characters) | `--name` | Empty; generates the generic explore edition |
| Signature (max 16 characters) | `--sign` | Empty |
| Greeting (max 60 characters) | `--blessing` | Template default |
| 3D fireworks word (max 8 characters) | `--word` | Follows the recipient nickname |
| Photos (max 6; a folder or comma-separated paths) | `--photos` | The 6 bundled sample photos |
| Sky-lantern wishes (max 6) | `--lanterns` | Template default |
| Widget skin | `--skin` | `gold` (also `aurora`, `cyber`) |
| Work start / end time | `--start-time` / `--off-time` | `09:00` / `18:00` |
| Widget opacity / card background density | `--opacity` / `--bg-alpha` | `96` / `78` |
| Output directory | `--out` | `./2027跨年专属成品` |

Additional arguments: `--hands-dir` points at a local offline copy of the hand-tracking library, `--skip-hands` skips the hand-tracking setup, and `--no-desk` skips the desktop widget.

## Output

- `2027跨年烟花礼物-直接点开.html`: the main interactive edition; photos and text can be changed in the page and exported again
- `给<昵称>的2027跨年星河.html`: generated when a recipient is named; send it over WeChat. The mobile edition and the recipient edition do not include gestures
- `我的照片/`: sample photos and a short guide; drop in your own photos and run the skill again to bundle them
- `libs/hands/`: offline hand-tracking library, so the page works when opened directly from disk
- `2027桌面摆件/`: double-click `点我启动2027桌面摆件.vbs` to start the widget

## Requirements

- Python 3 (standard library only); Pillow is needed only for custom photos (`pip install pillow`)
- The desktop widget is Windows-only (built-in PowerShell + WPF); nothing extra to install
- Gestures need desktop Chrome or Edge and a webcam; they are not available on mobile

## Network access

| When | Request | Notes |
| --- | --- | --- |
| First build, when no offline hand-tracking library is present | `https://registry.npmmirror.com/@mediapipe/hands/-/hands-0.4.1675469240.tgz` | Downloads the pinned MediaPipe Hands package into `%LOCALAPPDATA%\2027NewYearHandsCache` and reuses it afterwards; `--skip-hands` skips this entirely |
| Opening the generated page, only when the output folder lacks `libs/hands/` | `https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/` | Loads the hand-tracking script and model |

No other network requests are made: no model or third-party API calls, and nothing is uploaded. Camera frames are processed locally in the browser and are never stored or sent anywhere.

## File writes and command execution

- The build runs as `python scripts/build_gift.py`, invoked by the ZCode Agent. It writes the deliverables into the `--out` directory and, on first use, writes `%LOCALAPPDATA%\2027NewYearHandsCache`.
- When Node is installed, the script runs `node --check` on the generated script blocks as a syntax check.
- The desktop widget starts when the user double-clicks `点我启动2027桌面摆件.vbs`, which runs the sibling `widget-host.ps1` (a WPF window) with `-STA -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden`. The widget saves its settings to `%LOCALAPPDATA%\2027DeskWidgetProfile\wpf-settings.json`; a shortcut is created in the Startup folder or on the desktop only when the user ticks "start with Windows" or clicks "desktop shortcut". It never writes to the registry.
- The web page keeps personalization in the browser's localStorage; exporting a poster or re-exporting the single file is a normal browser download.

## Third-party code, assets and services

| Component | Source | License | Bundled with the plugin? |
| --- | --- | --- | --- |
| MediaPipe Hands `@mediapipe/hands@0.4.1675469240` | npm package published by Google, downloaded through the npmmirror mirror | Apache-2.0 | No; downloaded at build time and copied into the output folder |
| The 6 bundled sample photos | Sample artwork shipped with the plugin by its author | MIT (same as this plugin) | Yes; embedded in the template as base64 |

The templates embed no fonts and only reference system fonts. The icon `assets/newyear-2027-gift/icon.png` is original artwork drawn for this plugin and contains no third-party imagery.

## What has been verified

- `scripts/build_gift.py` self-checks its output; `ALL_CHECKS_PASSED` means the generated HTML parses and the key assets are complete.
- Hand-gesture classification was validated on landmark samples from 14 real hands; a 50-second continuous run and automatic recovery after a camera cut were tested with a virtual camera.
- Not covered: rendering across GPU and browser combinations, and gesture feel under different webcams and lighting.

## License

[MIT](./LICENSE)
