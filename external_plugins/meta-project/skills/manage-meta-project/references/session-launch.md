# Session Launch — Reference (Wave S, `manage-meta-project`)

One launch algorithm, three callers. It brings a role chat to life on this harness: creates it, makes the role confirm its identity, and records the result. The handoff packet stays the unit of work between roles; this reference changes nothing about that.

## Callers

| Caller | When | Writes a manage report |
| :--- | :--- | :--- |
| `manage-meta-project` Phase 5 | first deployment under `orchestrator-hosted` | yes, with the `launch` section |
| the relaunch flow | the owner replaces stale role chats | yes, with an empty `changes[]` |
| the intake dispatcher | a recorded role chat was lost | no — it reports to the user |

## Preconditions — refuse otherwise

1. The target installation's registry block reads `orchestration.dispatcher_binding: orchestrator-hosted` (`python scripts/inspect_meta_project.py --json`).
2. The role has an active binding on this installation and a generated `.agents/team/<role_id>/system_prompt.md`.
3. A model default exists for the role: `launch.models` of the latest manage report. A missing or disabled model is named to the user, never substituted silently.
4. No live chat is recorded for the role, or this is an explicit relaunch.
5. This session exposes the harness's session tools (ZCode: `ListProjects`, `ListModels`, `CreateSession`, `SendToSession`, `WaitSessions`, `ReadSession`, `InterruptSession`) and the user authorized the deployment.
6. Every stored prompt to be sent still carries every rule of the template: `python scripts/sync_templates.py --check --prompts` reports 0 drift. A drift is repaired by `python scripts/sync_templates.py --write --prompts` before the launch, never by hand; a prompt the mechanism refuses is the user's decision, and that role is launched as `skipped` until it is taken.

## Per role

1. Compose the prompt: the role's `system_prompt.md` verbatim, a blank line, then the activation block below with `<ACTOR_ID>` filled in. For the intake dispatcher append one line: `You are the entry point for this installation: the user sends requests here, and you route them by handoff packets through the zcode-session provider of relay-handoff.`
2. `ListProjects`, then `CreateSession(project, prompt, model = <the role's default>)`. A refusal such as `Model selection is missing or ambiguous` means the model id is not selectable on this host, even if `ListModels` lists it (observed 2026-12-07 for plan rows): record the role as `failed` with the refusal text and name the model to the user. Never pick another model for the role.
3. `RenameSession` to `[mp:<installation_id>] <Role title>` — findability only; never infer identity from a title.
4. `WaitSessions` on the returned operation: `timeoutMs` 300000, at most three rounds.
5. `ReadSession(view = "messages")` and take the last assistant message that has text. A line that starts with `ACTIVATED |` is success; anything else is not. The `summary` view carries no message text, and tool output is never visible to the launcher — the verdict line is the contract.
6. Not activated and the chat is idle: one `SendToSession(sessionId, "продолжай: <what is missing>")`, then step 4 again. Once.
7. `needs_attention`: stop. The chat waits for the user; list it under manual actions.

### Session states and the readiness gate

Three states, each with its own evidence:

1. **Created** — `CreateSession` returned. The `session_id` recorded in `launch.roles` is the record of this state; the record is the source of the chat's id, never a registry listing and never a title.
2. **Accepting messages** — `OpenSession` on that exact recorded id succeeded. The readiness gate before the first `SendToSession`, the step-6 nudge included: the host refuses a send to a not-yet-opened chat with `proto.sessionNotFound`, and the runtime loads lazily on open.
3. **Role confirmed** — the `ACTIVATED |` verdict line arrived and `activation` is `verified`.

On `proto.sessionNotFound` for a recorded chat: the exact `session_id` from the RECORD, `OpenSession` on it, then the same send repeated — bounded at three rounds in total. Exhaustion is not a retry problem: the role records `needs_attention` and the launch stops. A retry opens the recorded chat, never creates — creation is once per launch batch, and no chat is flooded.

### Activation block

```
ACTIVATION (meta-project). Before any other work:
1. Read AGENTS.md and the knowledge slices (ground-meta-project).
2. Run: python scripts/verify_identity.py --check --actor <ACTOR_ID>
   and confirm that it resolves to your own actor_id.
3. Reply with exactly one line:
   ACTIVATED | <actor_id> | identity=<N> errors | state=<STATE> | session_tools=<comma-separated tool names, or none>
   or ACTIVATION_FAILED | <reason>.
4. Then wait for the first task. Do not start work. Do not write telemetry.
```

## Per role — the Antigravity carrier

The steps above are the ZCode session-tools path. On an Antigravity
installation the launcher has no ZCode session tools (`ListModels`,
`WaitSessions`, `ReadSession`, `RenameSession` are absent, and
`get-conversation-metadata` returns `"modelName": ""`). Use the **canonical
two-phase launch** (`agentapi new-conversation` with `--title` and `--model`:
`Phase A` bootstrap spawn, then `Phase B` confirm); `ConversationService`
(`conv-status`, `conv-update`, `conv-list`) stays the lifecycle surface.

1. Preconditions 1-4 and 6 stand unchanged; precondition 5 is read against
   the carrier: the launcher runs inside an Antigravity agent terminal
   (`ANTIGRAVITY_LS_ADDRESS` set, `agentapi` on PATH — `handoff_channel.py
   doctor` states the provider), and the user authorized the deployment.
   Record `"antigravity/default"` as the model placeholder in `launch.models`
   and `launch.roles.<role_id>.model` when Antigravity exposes no model list
   (or pass an explicit model alias such as `flash`/`pro` to `push`).
2. **Canonical two-phase launch (`Phase A` bootstrap, then `Phase B` confirm):**
   - **Phase A (Bootstrap — short packet, spawn, Phase-A manage report):**
     Compose the short packet instructing direct `read_file` of
     `.agents/team/<role_id>/system_prompt.md` + `.agents/project_knowledge/`,
     spawn each role chat via `python adapters/relay.py push
     --from-actor <dispatcher actor_id> --role <role_id> --packet <packet_id> [--title "[mp:<installation_id>] <Role title>"] [--model <model>]`
     (reserved for `agent-intake-dispatcher` under `orchestrator-hosted` on
     `antigravity`; `agentapi new-conversation` returns the UUID). A missing
     CLI, an absent environment or an unexpected answer fails closed; record
     that role as `failed` with the refusal text and do not attempt another
     start on its own. Write the Phase-A `manage` report immediately with every
     spawned UUID and `activation: "needs_attention"` (never infer identity from
     a title).
   - **Phase B (Confirm — verify identity, full prompt/slices, `send_message`):**
     Push a short confirmation packet (`push ... --conversation <uuid>` via
     `agentapi send-message`, omitting `--model` on `--conversation`; or
     built-in `send_message` from the dispatcher) to each recorded chat
     requiring: (a) `python scripts/verify_identity.py --check --actor <ACTOR_ID>`
     (verifies registry, actor admission, and `ANTIGRAVITY_CONVERSATION_ID`),
     (b) direct `read_file` verification of the full
     `.agents/team/<role_id>/system_prompt.md` and `.agents/project_knowledge/`
     slices (never embedding the full prompt in packet stdout, which
     truncates; large packets use `read --path-only`), and (c) replying with
     the single verdict line
     `ACTIVATED | <actor_id> | identity=0 errors | state=<STATE> | session_tools=send_message`
     (or `session_tools=none` if built-in `send_message` is unavailable)
     to the launcher conversation UUID via Antigravity's built-in
     `send_message` tool (Antigravity's return channel — never
     `agentapi send-message`). One idle nudge stands in for the
     `SendToSession` retry: a short packet pushed to `<uuid>`, once.
   - After receiving the `ACTIVATED | ...` lines (or ledger confirmation),
     write the verified `manage` report (`activation: "verified"`). When
     launching a new `agent-intake-dispatcher` chat, retire/archive the prior
     dispatcher conversation (`conv-update --archive`) so subsequent work
     enters through the newly recorded dispatcher UUID.
3. **Lifecycle tools & `conv-create-idle` limitation (`ConversationService`):**
   Use `conv-status`, `conv-update`, and `conv-list` for lifecycle inspection
   and archiving/labeling. Do **not** use `conv-create-idle` + `push --conversation`
   to spawn role chats: idle containers created without a user turn cannot be
   woken by agent `agentapi send-message` or built-in `send_message` (`--as-user`
   is sidecar-only).

## Interaction mode at launch

`route` is the shipped loop and needs no evidence. `chain` is admitted only on capability this launch has seen — no role chat exists at init, so the check cannot live there.

1. Read the effective mode of the installation: the `interaction_mode` block of `python scripts/inspect_meta_project.py --json` (`mode`, `source`, `note`), never the raw registry key — the resolver has already turned a `chain` that cannot run into `route`. Under `route` go straight on; the verdict still carries the tools.
2. The activation verdict of every chat ends with `session_tools=` and the session tools that chat can see.
   - **On ZCode:** under `chain` all four must be named by every chat of the deployment, dispatcher and roles alike: `SendToSession`, `OpenSession`, `WaitSessions`, `ReadSession`.
   - **On Antigravity:** chats reporting `session_tools=send_message` (built-in `send_message` guarded by `PreToolUse`) satisfy the `chain` capability check; `session_tools=none` triggers fallback to `route`.
3. Capability satisfied everywhere (`SendToSession`/`OpenSession`/`WaitSessions`/`ReadSession` on ZCode, or `send_message` on Antigravity): record `launch.interaction_mode: chain`. Any chat names fewer: the installation falls back to `route` — set `interaction_mode` back to `route` through `set_orchestration` (declared in `changes[]`), record `launch.interaction_mode: route`, name the chat and the missing tools under `remaining_manual_actions`, and tell the user explicitly that `chain` is unavailable on this installation until the capability is evidenced. The chat itself stays launched.

A self-report is a declaration, not a proof: the first refused peer send in a chain stops and escalates (`relay-handoff`); it never falls back silently.

A mode change on a live installation (`set_orchestration`) needs no relaunch — the stored prompt stores no mode. A task with an open Assignment finishes under its line whatever the installation becomes; a task without an Assignment row follows the installation's effective mode. The next launch under `chain` runs this check again.

## Rules

- The launcher must never approve a permission for another chat: the session tools cannot do it, and a role must not be hurried past a gate.
- A child chat's permission mode is inherited at creation — a harness fact, not a launcher choice. Confirmation neither changes nor approves it: the chat keeps its own mode, and the never-approve rule above stands.
- One launch per role at a time. Every chat of a deployment is created by the agent running manage.
- Record every attempt: session id, model, verdict.
- The telemetry row `Role initialization | Role activated` in the profile stays what it always was — deployment paperwork written at materialization. The live fact of activation is the verdict line in the manage report.

## The `launch` section of the manage report

```json
"launch": {
  "binding": "orchestrator-hosted",
  "interaction_mode": "chain",
  "models": {"agent-intake-dispatcher": "<model id>", "agent-dev-lead": "<model id>"},
  "roles": {
    "agent-dev-lead": {
      "session_id": "sess_...",
      "model": "<model id>",
      "observed_model": "<observed modelName or unknown>",
      "activation": "verified",
      "attempts": 1,
      "detail": "ACTIVATED | <actor_id> | identity=0 errors | state=HEALTHY_REGISTERED | session_tools=SendToSession, OpenSession, WaitSessions, ReadSession"
    }
  }
}
```

- `interaction_mode` is the mode actually launched, `route` or `chain`; it has to equal the effective mode the local registry resolves — `python scripts/manage_reports.py manage --action create` refuses a mismatch.
- `activation` is one of `verified`, `needs_attention`, `failed`, `skipped`. A `skipped` role carries no `session_id`.
- `models` and `roles` cover the same roles, each role's `model` equals its default, and every launched role is bound on the report's installation.
- `observed_model` is optional and additive: the `modelName` actually observed for the chat when the host reports a non-empty one, else the token `unknown`. Antigravity has no model list and `get-conversation-metadata` returns an empty `modelName` — «неизвестно» is the prose, `unknown` is the token the record carries. The requested model stays in `model`; the observed one never replaces it, and the engine does not distinguish a placeholder from a real id.
- On a successful activation (`verified`) whose `observed_model` differs from `model`, the role's `detail` names both and the discrepancy — surfaced, never silent. The refusal path is unchanged: a refused model records `failed` with the refusal text and names the model to the user.
- `python scripts/manage_reports.py manage --action create` refuses a malformed section (`validate_launch_section` in `scripts/_report_models.py`).
- Session ids are host-local: verify that the chat still exists before using it.
- The latest report is the source of the model defaults: `python scripts/manage_reports.py latest --installation <installation_id> --type manage --json`.

## After the launch

Report to the user: a table of role, model, chat and status; the dispatcher chat as the entry point; every `needs_attention` chat as a manual action. Say which model ids (provider and plan names) the report now contains.
