# Claude Code Channel Provider — Reference (Wave R, `relay-handoff`)

Verified 2026-12-01 against https://code.claude.com/docs/en/channels-reference.
The channel is a research preview: **the protocol may change** — re-verify before
relying on any detail below.

## What a channel is
A channel is an MCP server that runs on the same machine as Claude Code, spawned as a
subprocess and communicating over stdio. It pushes events into an open session so Claude
can react to things happening outside the terminal. Meta-Project uses it as the
reference delivery provider for handoff packets (`adapters/relay.py serve`).

## Wire contract (as of 2026-12-01)
- **Capability declaration:** the server declares the `experimental` capability
  `claude/channel` (required) so Claude Code registers a notification listener.
- **Permission capability:** the server may declare `claude/channel/permission` — only
  when senders are authenticated, because anyone who can reply through such a channel
  can approve or deny tool use in the session. Meta-Project does NOT declare it.
- **Inbound delivery:** the server emits the JSON-RPC notification
  `notifications/claude/channel` with `params.content` (string) and `params.meta`
  (string-to-string map; identifier-safe keys). The event arrives in the session wrapped
  in a `<channel>` tag; each `meta` entry becomes an attribute of that tag, and the
  `source` attribute is set automatically from the server's configured name.
- **No ack on the wire:** Claude Code does not acknowledge notifications; events queue
  and are processed in order on the next turn. Delivery confirmation is application
  logic — hence the packet `ack` subcommand on the meta-project side.
- **Replies:** a two-way channel exposes a normal MCP tool; Claude calls it to send
  messages back. Meta-project's reply tool is `handoff_reply`.
- **Registration:** declare the server in `.mcp.json` and start the session with
  `--channels`. In the research preview a custom (non-allowlisted) server is loaded with
  `--dangerously-load-development-channels server:<name>`; interactive sessions only.
- **Lifetime:** events arrive only while the session is open. If the session has not
  loaded the server as a channel (or policy blocks it), events are dropped silently —
  which is exactly why the hook banner (`hook-inbox`) is the universal fallback.

## Provider interface (five lines)
1. Detect capability: is the receiver's harness running this provider right now?
2. Deliver: move the inbox packet's content into the receiver's session context.
3. Reply path: how the receiver answers (channel tool or `send` back to the inbox).
4. After delivery/ack, the packet moves from `inbox/` to the sibling `delivered/` directory.
5. No capability: the packet simply waits in the inbox for the session-start banner.

## Provider table
| Provider | Harness | Delivery latency | Requirements |
| :--- | :--- | :--- | :--- |
| `claude-channel` | Claude Code | Instant (into the open session) | Channel server (`serve`) registered via `.mcp.json`, session started with `--channels` (+ dev flag in the research preview), session open |
| `zcode-session` | ZCode with native session tools | Instant when the chat is idle, queued when busy | `orchestrator-hosted` on the sender's installation, `scenario.handoff_relay: enabled`, a live launched chat for the target role; the sender marks delivery with `delivered --via zcode-session` (loop: `references/dispatcher-loop.md`) |
| `antigravity-agentapi` | Antigravity (`orchestrator-hosted`) | Instant when the conversation is idle, queued when busy | `orchestrator-hosted` binding + `antigravity` harness + `scenario.handoff_relay: enabled` on the sender's installation, a recorded (or newly started) role conversation for the target role; the sender pushes via `push` (the app's own `agentapi` CLI, the message is the doorbell, `--title`/`--model` on a new conversation) and marks delivery with `delivered --via antigravity-agentapi`; conversation lifecycle (`conv-create-idle`/`conv-status`/`conv-update`/`conv-list`) runs through the dispatcher-only loopback client (loop: `references/dispatcher-loop.md`) |
| `hook-inbox` | Any harness with the session-start hook installed | Next session start | Meta-Project hooks installed; no server, no flags |

A new harness becomes a new provider through the same five-line interface — never a new
algorithm. `claude-channel` and `hook-inbox` are receiver-side: the receiver's channel
server moves the packet when it pushes it, and the receiver's `ack` is the other way to
`delivered/`. `zcode-session` and `antigravity-agentapi` are sender-push providers: only
there does the sender mark the packet delivered.
