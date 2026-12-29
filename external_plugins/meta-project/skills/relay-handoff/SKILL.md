---
name: relay-handoff
license: MIT
compatibility: "Requires Python 3.10+ and Git"
description: >-
  OPTIONAL skill (scenario handoff_relay: enabled): delivers a structured Handoff Packet
  into another role's session — instantly via a channel provider (Claude Code channel
  server), native session tools (ZCode, orchestrator-hosted), or the app's own agentapi
  CLI (the push helper, Antigravity orchestrator-hosted), otherwise at the next
  session start via the session-start hook banner.
  Triggers: "relay handoff", "deliver handoff packet", "send packet to <role>",
  "передай пакет", "handoff relay".
---

# Relay Handoff: Packet Delivery Into Another Role's Session

Optional skill that moves a structured Handoff Packet from the sender's session into the
receiver's session without the user copy-pasting it. Packets are small JSON files in
`<repo>/.agents/handoffs/<to_role>/inbox/`, delivered by a provider. One universal
algorithm on the Claude channel model, with a slot for other harnesses as providers.

**Opt-in gate:** the skill acts ONLY when the scenario in `.agents/meta-project.json`
declares `handoff_relay: enabled`. Absent key, explicit null, `disabled`, or an unreadable
registry all mean disabled: never send, and `scripts/handoff_channel.py` refuses to run.
Enabling it is an owner decision recorded in the scenario block (with a Decision-RTL);
no skill flips it on its own.

---

## When to invoke skill

* The user asks to hand work to another role's session: "relay handoff", "deliver handoff
  packet", "send packet to <role>", "передай пакет", "handoff relay".
* A `triage-incident promote` or an approved plan produced a Handoff Packet and the user
  wants it delivered into the receiver's live session instead of pasted by hand.
* The session-start banner shows `Handoff relay: N packet(s) pending — <role> (<count>)`,
  or a channel event delivered a packet into this session: switch to the receiving side
  (Phase 5).

---

## Execution steps

### Phase 0: Probe (read-only, before anything is sent)
1. **Relay enabled and my actor admitted?** One command answers both and runs the
   channel protocol self-test without touching the repository:
   ```bash
   python scripts/handoff_channel.py doctor --from-actor <qualified actor_id>
   ```
   It prints the relay policy (`enabled`/`disabled` and its source) and the role the actor
   resolves to. `disabled`, an unknown or inactive actor, or a refusal means the relay is
   off: stop and report, do not send.
2. **Which delivery provider does the TARGET role's harness have?** Never guess the
   harness from the registry for the target role — state the assumption and confirm with
   the user when unsure. Provider by target context: `claude-channel` (Claude Code with
   the channel server running — instant delivery into the open session), `zcode-session`
   (ZCode with native session tools — an `orchestrator-hosted` installation and a live
   launched chat for the target role), `antigravity-agentapi` (Antigravity — an
   `orchestrator-hosted` installation on the `antigravity` harness; the sender pushes into
   a role conversation through the app's own `agentapi` CLI), `hook-inbox` (any harness
   with the session-start hook — delivery at the next session start), otherwise none (fall
   back to the user-mediated handoff, manage rules 1-2).

### Phase 1: Build the packet from facts, not memory
Gather facts by commands: raw `git log --oneline <range>` and `git diff --stat` for what
the sender did; battery summary lines (`python tests/run_parallel.py`) and concrete test
ids for what the receiver must verify; the handoff boundary (what stays with the sender,
what the receiver owns next); the recommended prompt for the receiver. The packet file is
never written or edited by hand — the CLI assembles it (Phase 3).

### Phase 2: Authority derives from delegation_level
`scripts/handoff_channel.py send` derives `authority` from the scenario `delegation_level`:
- `autonomous` -> `autonomous`: the receiver may execute without further confirmation.
- `controlled` -> `approved_plan` only when the user approved a plan in this session
  (pass `--plan-ref`); without an approved plan it degrades to `notify_only`.
- `strictly_manual` (or anything else) -> `notify_only`: the receiver reports back, the
  user drives.
- An escalation (`--kind escalation`) is always `notify_only`: a stop signal never carries
  execute authority.
Never claim `approved_plan` without a plan the user actually approved. Authority is
textual, not hook-enforced: the receiver still respects boundaries and user mediation.

### Phase 3: Send
```bash
python scripts/handoff_channel.py send --from-actor <qualified actor_id> --to-role <role_id> \
  [--skill <skill directory name>] --subject "<single line>" --body-file <body.md> \
  [--facts-json <json object or path>] [--plan-ref "<approved plan reference>"] [--dry-run] [--json] \
  [--kind handoff|escalation|rework] [--attempt <fix round>] [--roster <JSON array or path>] \
  [--mode route|chain]
```
`--body "<text>"` replaces `--body-file` for a short packet; `--facts-json` carries the
gathered facts as flat string values (commit ranges, battery summary). Run with `--dry-run`
first to see the exact packet. The command writes
`<repo>/.agents/handoffs/<to_role>/inbox/<created_utc YYYYMMDDTHHMMSSZ>-<packet_id>.json`
(`packet_id` = `h-` + 12 hex) and prints the packet id and location. Nothing outside
`.agents/handoffs/` is written; packets are local working state and are never committed.
On any refusal (exit 2) nothing is written.
The Wave U flags (the chain protocol, `references/chain-protocol.md`) are additive: a packet
that names none of them is the Wave S packet. `--kind` defaults to `handoff`; `escalation`
is a stop signal to the intake dispatcher only; `rework` carries its `--attempt`. `--attempt`
is the fix round of a verdict, on a rework or an escalation only — 3 fix rounds, the round
after them is an escalation.
`--roster` is the role chats of the task (`[{"role": "...", "session_id": "..."}]`), each
equal to the latest manage report's `launch.roles`; the target must be a member. `--mode`
is admitted from the recorded dispatcher only, on the first packet of a task; `chain` needs
the `orchestrator-hosted` binding and a roster.

### Phase 4: Delivery providers (one interface, many harnesses)
A provider is any mechanism that moves an inbox packet into the receiver's context. The
provider interface, in five lines: (1) detect capability — is the receiver's harness
running this provider now; (2) deliver — push the packet into the session; (3) reply
path — how the receiver answers; (4) after delivery/ack the packet moves to the sibling
`delivered/` directory; (5) no capability -> the packet waits in the inbox for the hook
banner. The Claude Code channel is the reference provider; a new harness becomes a new
provider, never a new algorithm. Wire protocol and provider table:
`references/channel-protocol.md`.

#### `zcode-session`: the sender delivers
Automatic mode implies `handoff_relay: enabled` and the `orchestrator-hosted`
binding on the sender's installation; `doctor` states both. Under this
provider the sender pushes the packet into the role chat itself and then marks
it: a packet is sent before it is delivered (at-least-once), and only the sender
may mark it.
1. `python scripts/handoff_channel.py send ...` stores the packet and prints
   its id (Phase 3).
2. `python scripts/handoff_channel.py read --role <role_id> --packet <packet_id>` gives
   the text; `SendToSession` pushes it into the role chat.
3. `python scripts/handoff_channel.py delivered --from-actor <qualified actor_id> --role <role_id> --packet <packet_id> --via zcode-session` moves the packet to `delivered/`.
4. `WaitSessions`, then `ReadSession` for the result. The loop, its wait budget,
   its recovery ladder and its escalation: `references/dispatcher-loop.md`; the
   `chain` mode, in which roster peers send to each other:
   `references/chain-protocol.md`.

Under `route` the push leg does not exist for a role chat: the packet waits in
the inbox, and the target role's chat rings the **report doorbell** —
`SendToSession` toward the intake dispatcher's recorded chat with the packet
id + subject as the prompt (Rule 5's one exception, packet h-9e4356c41ae9).
The doorbell is notification only — it never substitutes the packet — and the
dispatcher's `watch` is the belt: full JSON (`--json`), metadata JSON
(`--json --summary-only`: the agreed key set - never body/facts/roster) or
the compact text line (`references/dispatcher-loop.md`).

#### `antigravity-agentapi`: the sender delivers through the app CLI
Automatic mode implies `handoff_relay: enabled`, the `orchestrator-hosted` binding and an
`antigravity` harness on the sender's installation; `doctor` states all three. The sender
pushes a stored packet into a role conversation through the app's own `agentapi` CLI, then
marks it: a packet is sent before it is delivered (at-least-once), and only the sender may
mark it. The `push` helper never reads the CSRF token — the `agentapi` child reads its own
environment; the dispatcher-only loopback `conv-*` lifecycle commands read the token in
memory alone, for the request header, and never print or log it.
1. `python scripts/handoff_channel.py send ...` stores the packet and prints its id.
2. `python adapters/relay.py push --from-actor <actor> --role <role_id> --packet <packet_id> [--conversation <id>] [--title <t>] [--model <m>]` starts a role conversation (no `--conversation`; `--title` and `--model` apply there) or sends to a recorded one (`--title` only, `--model` refused); the message is the doorbell — the pointer line plus the subject — and the receiver reads the packet with `read` (`--path-only` / `--out` for a large packet). The push leaves the packet pending. On an `orchestrator-hosted` Antigravity installation the dispatcher also owns the conversation lifecycle through the loopback client: `conv-create-idle`, `conv-status`, `conv-update`, `conv-list` (`references/dispatcher-loop.md`).
3. `python scripts/handoff_channel.py delivered --from-actor <actor> --role <role_id> --packet <packet_id> --via antigravity-agentapi` moves the packet to `delivered/`.

### Phase 5: Receiving side
- Instant (`claude-channel`): the packet arrives as a `notifications/claude/channel`
  event wrapped in a `<channel source="...">` tag while the session is open.
- Fallback (`hook-inbox`): the session-start banner line
  `Handoff relay: N packet(s) pending — <role> (<count>); read with: python scripts/handoff_channel.py list --role <your role>`.
- Work the queue: `list --role <my role>` (pending packets) ->
  `read --role <my role> --packet <packet_id>` (the body; add `--json` for the whole packet:
  `kind`, `attempt`, `mode`, `roster`) ->
  `ack --role <my role> --packet <packet_id>` (the file moves to `delivered/`).
- Reply: through the channel server's `handoff_reply` tool when working over
  `claude-channel` (it writes a `kind: reply` packet into the original sender's inbox);
  otherwise a new `send` to the original sender's role, quoting the packet id.

### Phase 6: Closeout
Record the step as usual with `scripts/record_step.py --actor-id <actor_id>`
(open/done/close), referencing the packet id. Never commit packets; never edit a packet
file by hand — send a new packet or a reply instead.

### Invariants
- User-mediated by default: the relay shortens transport, it does not bypass manage
  rules 1-2 (the user still owns cross-role authorization under `controlled`/`strictly_manual`).
- Zero writes outside `.agents/handoffs/`.
- Nothing is sent when the relay is disabled (fail-closed opt-in gate).
- Packets are machine artifacts: never edited by hand, never committed.
