# quota-auto-resume

Stops high-cost agent tools when your ZCode plan quota hits a threshold, lets the agent wrap up, and resumes the paused session automatically once quota recovers.

## Why

Long agent tasks can burn through a daily plan quota mid-task and die without a handoff. quota-auto-resume watches the quota, cuts off the expensive tools at a configurable line (default 80%), and tells the agent to write a handoff and stop. A scheduled probe then resumes the paused session when quota is back.

## How it works

The plugin registers three hooks and one command. It reads the quota snapshots that the ZCode desktop client already writes to its local log after each poll. It makes **no network requests** and reads **no credentials**.

| Trigger | Behavior |
| --- | --- |
| `PreToolUse` | When model quota is at or above the threshold, denies high-cost tools (subagents, image and video generation, browser automation, etc.). When the official MCP call quota is at or above the threshold, denies `mcp__*` tools. Lightweight tools such as file reads, edits and ordinary shell commands stay available so the agent can wrap up. |
| `UserPromptSubmit` | From the warning line (default 60%) on, injects a one-line quota status into each turn. If this session was paused and quota has recovered, it tells the agent to continue from where it stopped. |
| `SessionStart` | Reports quota status on session start. On the first run only, asks the agent to create the 30-minute recovery probe with `CronCreate`. |
| `/quota-auto-resume` | Shows quota status, creates or rebuilds the probe, runs an interception dry run, or changes thresholds. |

Each denial records a pending-resume marker under `~/.zcode/quota-auto-resume/pending/`. The recovery probe is a recurring automation whose prompt contains the marker text `quota-auto-resume 额度恢复探测`; on each run the `UserPromptSubmit` hook injects what to do: resume the pending sessions through `SendToSession` if quota has recovered, otherwise reply with one line and stop.

## Configuration

Optional file `~/.zcode/quota-auto-resume/config.json`. Defaults:

```json
{
  "threshold": 80,
  "warnAt": 60,
  "maxAgeMin": 20,
  "highCost": "^(Agent|Task)$|image|video|browser|playwright|firefox|devtools|computer|(^|[^a-z])cua([^a-z]|$)|websearch|web_search|webfetch|web_reader|3d|tripo|blender|designcraft|screencast|node_repl"
}
```

- `threshold`: usage percentage at which high-cost tools are denied.
- `warnAt`: usage percentage at which the per-turn reminder starts.
- `maxAgeMin`: a snapshot older than this many minutes is treated as unknown and nothing is blocked.
- `highCost`: case-insensitive regular expression matched against tool names.

Set `threshold` to 100 to disable interception, or disable the plugin under Settings → Plugins.

## Requirements

- ZCode desktop client 4.x. The hook script runs on the Node runtime bundled with ZCode; no global Node or Python install is needed.
- The log directory is resolved from `ZCODE_DATA_BASE_DIR` (`.zcode/v2/logs` beneath it) and falls back to `~/.zcode/v2/logs`. Override with the `QUOTA_AUTO_RESUME_LOGS` environment variable.
- Quota snapshots are only written while the desktop client is running. If it has not polled within `maxAgeMin`, quota-auto-resume stays out of the way and blocks nothing.
- The log format is an internal detail of the desktop client and may change between versions. In that case the snapshot goes stale and the plugin fails open.

## Side effects

- Reads the tail (last 4 MB) of today's and yesterday's ZCode log files. Read-only.
- Writes `~/.zcode/quota-auto-resume/config.json` (only if you create it), `~/.zcode/quota-auto-resume/setup-notified`, and marker files under `~/.zcode/quota-auto-resume/pending/`.
- No network access, no credential access, no third-party code or services.

## Testing

```shell
node test/run-tests.cjs
node hooks/auto-resume-hook.cjs status
```

The test suite uses synthetic log fixtures and a temporary state directory; it does not touch your real quota state.

## License

MIT
