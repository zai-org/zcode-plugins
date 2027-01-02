---
name: malo-browser
description: "Install, configure and drive Malo Browser（马喽浏览器）：daemon + isolated browser sessions + scripted web demo recording. Use for \"malo-browser\", \"马喽浏览器\", \"马喽\", \"malo\", \"agent 浏览器\", \"演示浏览器\", \"网页演示录制\"."
metadata:
  short-description: Install and run the Malo agent browser runtime and demo tool; drive and troubleshoot it
---

# Malo Browser — install / configure / drive / troubleshoot

Malo Browser is an agent browser runtime: a long-lived daemon gives every agent an isolated
browser session on a private loopback port, and agents drive pages with 27 HTTP tools. The
same repo carries a scripted web demo tool (Stage + Recorder, scene scripts, Director
console, loopback control API). This skill is an install/config/drive/troubleshooting shell —
it does not replicate product logic; it gets the real GitHub repo running and tells an agent
how to use the runtime correctly. The full contract lives in the repo:
`docs/malo-browser.md` (daemon, leases, sessions, profiles, limits; Chinese) and `docs/malo-tools.md`
(every tool; Chinese).

## Prerequisites

- Node.js on the 22 line >= 22.12, 24.x, or >= 26 (`engines` is
  `^22.12.0 || ^24.0.0 || >=26.0.0`; the 23 and 25 lines are excluded)
- macOS (window modes and recording are verified on macOS; hidden mode uses the accessory activation policy)
- Python 3 (optional Python client `clients/python/malo_client.py` and the bundled fixture static server)
- git
- ffmpeg + ffprobe on PATH — **only needed for the demo recording mode**, not for the agent browser runtime (missing in recording mode → exit code 3)

## Install (from the GitHub repo)

The installed plugin carries the skill, docs and Python client; the Electron runtime lives in the source repo:

```bash
git clone https://github.com/Lumos-789/malo-browser.git
cd malo-browser
npm install
npm run setup        # downloads the Electron binary and builds the runtime
```

`npm install` does not download the Electron binary (the pinned `electron` package has no
install script), so `npm run setup` runs `npx install-electron && npm run build` in one
step (`ELECTRON_MIRROR` points the download at a mirror; `npm run build:daemon` rebuilds
only the main process for daemon use).

To let a plugin copy's `clients/python/malo_client.py` (in Codex, ZCode or DSH cache)
auto-spawn the daemon without switching import paths, export `MALO_REPO=/path/to/malo-browser`
(or import `clients/python/malo_client.py` from the cloned repo directly). Do not run
`npm install` inside a plugin cache directory. In sandboxed Codex runs, talking to the local
daemon needs loopback HTTP access to `127.0.0.1:7410-7499` and read/write access to
`~/.malo-browser`.

Sanity gate: `npm run typecheck && npm test` — all green before anything else (`npm test`
already runs the Python client suite).

## Agent runtime (the main use)

The daemon creates no visible window, does not take focus and does not switch Spaces. Start
it explicitly with `npm run daemon`, or let `clients/python/malo_client.py` start it on
demand (it also renews leases from a background thread and restarts an idle daemon that is
older than the repo). Broker state is written to `~/.malo-browser/broker.json` (0600).

```python
from malo_client import acquire_lease

with acquire_lease("my-agent") as lease:            # heartbeat starts with the lease
    with lease.new_session("work", profile="work") as s:   # profile = persistent login state
        s.call("navigate", {"url": "https://example.com"})
        snap = s.call("snapshot", {"sections": ["text", "buttons", "inputs"]})
        s.call("click", {"text": "Sign in"})
        s.call("fill", {"selector": "#email", "text": "user@example.com"})
        s.call("assert", {"url": "/dashboard", "timeout_ms": 10000})
```

Without the client: `POST /v1/leases` on the broker (`x-malo-broker-token`, body
`{"agent_id","holder","holder_pid"}` — `holder_pid` is your own PID; the daemon then
releases the lease and its windows seconds after your process exits. Leave it out only
when the session must outlive the process — with the client that is
`acquire_lease(..., track_holder=False)`; such a lease is reaped by the TTL or the visible
grace instead, so close it yourself), then `POST /v1/sessions` on the lease endpoint, then
`POST /v1/sessions/:id/tools/<tool>` with both `x-malo-lease-token` and
`x-malo-session-token`. `GET /v1/tools` lists every tool with its JSON Schema.

How to drive a page well:

- Read with `snapshot` (pass `sections` to get only the lists you need; `max_total_chars`
  defaults to `32000` across all sections and nested iframes, setting `total_truncated: true`
  when trimmed) and `extract` for targeted reads. `interactive[].rect` and `extract mode=rect`
  give the element center as `x`/`y`, ready for `click` / `drag`. Role-based widgets (tabs,
  options, switches) are in `widgets`.
- Every action tool accepts `observe: false` (default `true`) to skip its post-action light
  observation (`observation: null`); `run_steps` accepts `observe_steps: false` (default
  `true`) to skip intermediate action observations while still observing on the final step.
- `frames` lists every visible iframe with an index; its `content` is a nested snapshot.
  Pass `frame: <index>` to `click`, `fill`, `extract`, `assert` and the other page tools to
  act inside one — same-origin, cross-origin and nested iframes all work. If the index is
  stale the call fails and lists the frames that do exist.
- `fill` replaces a value and reads it back; a swallowed input fails with `E_FILL_NOT_LANDED`
  instead of a false success. Use `type` for editors and autocomplete boxes that listen for
  key events (`characters x delay_ms` must stay within 120 s). `press` takes a character
  (emoji included) or a named key; `modifiers` is a bitmask (Alt=1, Ctrl=2, Meta=4, Shift=8;
  Shift only changes the case of letters).
- `scroll` lands at the viewport center (pass `x`/`y` to aim at an inner scroll container)
  and returns once the position has settled.
- `upload_file` takes host paths that must exist and be readable regular files; anything
  else is a 400 naming the path, never an empty upload.
- `login` needs `username` and `password`; its `*_selector` arguments are checked for
  valid CSS syntax before anything is typed (a malformed one is a 400 naming the field).
  Auto-detection only looks inside the password field's own `<form>` (search boxes, cookie
  banners and nav links are never picked); pass `username_selector` / `submit_selector`
  when that form has none. Forms that would serialize the password into a GET query string
  are refused or blocked before anything commits — main frame, iframe-targeted and
  `target=_blank` submissions alike (`reason: "unsafe_get_form"`) — and `credentials_used` is
  `false` whenever no credentials were entered. Only an error that shows up after the submit
  counts as this attempt's `login_error`, so retrying on the same page after a failed attempt
  works; an error message the page never clears in place is reported when `timeout_ms` runs
  out. For a single-page app that only hides the form, pass `success_selector` (must become
  visible) or `success_url_contains`.
- Preflight configured outside-git accounts or daemon status without touching secrets via
  `python3 clients/python/malo_client.py accounts --json` and
  `python3 clients/python/malo_client.py status --json`. When cold-starting an isolated
  `broker_file`, pass `daemon_port=<port>` to `ensure_daemon` / `acquire_lease` / `open_session`.
- `assert` returns HTTP 200 with the verdict on `result.ok`; read `result.checks` for
  expected/actual. `run_steps` batches tools and writes a report. Unknown tool arguments
  are rejected with 400 `E_BAD_REQUEST` instead of silently ignored, and integer/number
  fields accept JSON numbers only (`"1000"`, `null`, booleans and arrays are 400).
- `wait_for` with `state: "hidden"` succeeds immediately when the element is absent from
  the DOM (matching `assert`), and `timeout_ms: 0` performs an immediate check.
- Screenshots — `observe` with `mode: "screenshot"` and the failure screenshots of actions,
  `assert` and `navigate` — have a 3 s deadline, because a capture can stall while the page
  commits a navigation. `observe` then answers 504 `E_STEP_TIMEOUT` (take it again); a failed
  step then returns after about 3 s without a screenshot path, with its real error.
- `window.open` never opens a new window: the blocked target comes back as
  `result.popup.url` (URL-embedded credentials are redacted); create the session with
  `"popup": "adopt"` to open such targets in the same page when they pass the navigation gate.

Showing the page to a human (logins, QR codes, anything interactive):

- `watch {"show": true}` shows the session's real page in a draggable, resizable window with
  a native title bar (page title and address); `{"show": false}` hides it. By default it
  does not steal keyboard focus. Closing it by hand does not end the session; the next
  `watch` brings the same page back. The right-click menu only has back / forward / reload
  plus the system editing roles — no address bar, no human-signal items.
- `focus: true` is refused unless the daemon runs with `--allow-focus`; a human who wants
  the window in front clicks it or its Dock icon.
- While a session window is on screen the session is not idle-reaped, and its lease gets
  `--visible-grace-seconds` (default 30 min) before the daemon reclaims it.
- Let the human do the interactive part themselves; the login state lands in the session's
  `profile`. Login walls and human checks are not solved inside the runtime; `login` fills
  one-shot credentials (kept in memory only, never stored in events or returned) and its
  removed watch mode answers 400 with a pointer to `watch`.

Persistent login state: create a session with `{"profile":"work"}` to keep cookies and
storage across sessions and daemon restarts; without it the session closes anonymous.
`profiles` lists, clears and previews stale profiles (`action: prune` is a dry run until
`apply: true`). Seeding a profile from a logged-in Chromium (`POST /v1/profiles/:name/import`)
requires an explicit `domains` list. Profiles are shared by name across every agent on the
machine.

Every session also writes `artifacts/events.jsonl` (path returned as `events_log`); poll
`events` with `next_after` and check `dropped`.

Rules that keep the machine usable: never try to bring a window to the front; close sessions
and release leases when done; do not start the shared daemon with
`--remote-debugging-port` — that port has no authentication and exposes every session and
profile in the daemon. Playwright-style direct CDP work belongs in its own daemon
(`--data-dir`), started explicitly.

## Demo recording mode (optional)

The same repo also carries a scripted web demo recorder (Stage + Director + YAML scenes +
1080p30 hidden recording with evidence files; requires `ffmpeg`/`ffprobe`). For recording
commands, scene schema (`schemas/scene.schema.json`), control API and outside-git account
files (`docs/accounts.md`, Chinese), follow the repo's `README.md`.

## Configure

- Daemon: `--daemon-port=7410 --port-min=7411 --port-max=7499 --lease-ttl-seconds=300
  --session-idle-seconds=300 --max-sessions=16 --max-sessions-total=64
  --artifact-ttl-hours=168 --visible-grace-seconds=1800 --profile-cache-idle-hours=72
  --profile-ttl-days=0 --idle-exit-seconds=1800 --allow-focus --proxy-server --data-dir`.
  The Python client passes extra flags at cold start via `daemon_args=` or `MALO_DAEMON_ARGS`,
  and resolves the source repo via `MALO_REPO` when imported from a plugin copy.
- A misspelled CLI flag fails fast; `--help` prints the full reference.

## Exit codes

| code | meaning |
|---|---|
| 0 | success |
| 2 | argument error or general failure (daemon startup error, port busy, selector/scene failure) |
| 3 | ffmpeg/ffprobe missing or failed (demo recording mode only) |
| 4 | recorder failure (demo recording mode only) |

## Troubleshoot

- `EBADENGINE` → wrong Node line; use a range from `engines`.
- Exit 0 with no stdout and no files in `<out>` → `ELECTRON_RUN_AS_NODE` is set; re-run with
  `env -u ELECTRON_RUN_AS_NODE npx electron ...`.
- Exit 3 / 4 → install ffmpeg, or read the take's `.evidence.json` (`status: "failed"`,
  `error.code`).
- `EADDRINUSE` → `--control-port` (control API), `--daemon-port` (broker), `--port-min` /
  `--port-max` (lease pool).
- daemon exits at once with `已有 daemon 在使用数据目录` → reuse it, or pass another `--data-dir`.
- daemon exits with `broker 文件指向仍在运行的进程 pid … 无响应` → that pid is usually an
  unrelated process that reused it; do not kill it. Make sure nothing listens on that port,
  rename or delete the data directory's `broker.json`, then start again.
- Python client says `Electron 二进制还没下载` → the `electron` package downloads its binary
  on first run, not on `npm install`; run `npx install-electron` once in the repo.
- Client says the running daemon is older than the repo but still has leases → wait for the
  other agents, or stop the daemon yourself (the error names them and the pid).
- `E_RESOURCE_LIMIT` (429) → the session cap named in the message is full; close sessions or
  raise the flag.
- `watch` returning 400 naming `--allow-focus` → `focus: true` needs a daemon started with
  that flag; otherwise the window appears without taking focus.
- `E_SELECTOR_NOT_FOUND` mentioning an iframe → the `frame` index is stale; snapshot again.
- `assert` is HTTP 200 with `result.ok: false` → the verdict; read `result.checks` and the
  failure screenshot (absent when the capture hit its 3 s deadline).
- 404 right after a page was closed over the CDP debug port → the session ended with its page.
- `${env:NAME}` in scenes only reads `SCENE_`-prefixed variables (third-party scenes cannot
  read process secrets); `E_ACCOUNT_*` → check `MALO_BROWSER_ACCOUNTS` and the `password_env`.

## Verify changes

```bash
python3 -m http.server 4788 --bind 127.0.0.1 --directory out/fixture   # in another terminal
npm run smoke:malo        # starts an isolated throwaway daemon, runs the full chain, stops it
npm run smoke:toolbar     # session window title bar (title sync, right-click menu, no signal items)
```
