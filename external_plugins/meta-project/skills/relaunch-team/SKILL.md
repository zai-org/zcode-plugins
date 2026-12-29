---
name: relaunch-team
license: MIT
compatibility: "Requires Python 3.10+ and Git"
description: >-
  OPTIONAL skill (installation binding `orchestrator-hosted`, scenario
  `handoff_relay` enabled): recreates the role chats that manage launched on
  this installation — archives them, relaunches every role from its stored
  system prompt on the recorded model defaults, and writes a manage report
  with an empty changes list. Touches neither registry, passports, telemetry
  nor tasks. Triggers: "relaunch team", "recreate role chats", "reset the
  chats", "перезапусти команду", "пересоздай чаты".
---

# Relaunch Team: Recreate the Launched Role Chats

The team stays; only its chats are replaced. The flow reuses the launch procedure of `manage-meta-project` and changes nothing else.

---

## When to invoke skill

* The user asks to recreate, reset or relaunch the role chats of this installation: "relaunch team", "recreate role chats", "reset the chats", "перезапусти команду", "пересоздай чаты".
* The recorded role chats went stale or lost their context, and the user wants them back the way `manage` launched them.

---

## Execution steps

### Phase 0: Probe (read-only, before anything is archived)

1. **Binding, relay and recorded chats.** One command states all three:
   ```bash
   python scripts/handoff_channel.py doctor --from-actor <qualified actor_id>
   ```
   Proceed only on `Dispatcher binding: orchestrator-hosted`, `Relay policy: enabled` and a non-empty list of recorded chats. A `standalone` binding, a disabled relay or `Recorded chats: none` means there is nothing to relaunch: stop and report.
2. **Recorded chats and model defaults.** `python scripts/manage_reports.py latest --installation <installation_id> --type manage --json` returns the `launch` section: `roles` with the session ids and `models` with the default per role. Compare each default with `ListModels`.
3. **Admission of the relaunch report.** A relaunch moves no registry, so its manage report carries an empty `changes[]`; the engine admits that only when the registry is unchanged since the referenced init report. After a deployment it has changed: re-certify first with a repeat run of `init-meta-project` (non-destructive, no new scenario questions) and reference that init run. Without it the intake refuses with `stale report`.

### Phase 1: Confirm

Show one table — role, recorded chat id, model — and wait for the user's confirmation before anything is archived. A default that `ListModels` no longer offers is named to the user, who picks the replacement: never pick another model for the role.

### Phase 2: Archive

For every recorded chat: on ZCode call `SetSessionArchived` with `archived = true`, then `ListSessions(archived: "only")` and confirm each id is archived; on Antigravity call `python adapters/relay.py conv-update --from-actor <dispatcher actor_id> --conversation <uuid> --archive`, then `python adapters/relay.py conv-list --from-actor <dispatcher actor_id> --include-archived --json` to confirm each UUID is archived. Archiving does not interrupt a running chat: a busy chat is reported to the user, not relaunched twice.

### Phase 3: Relaunch

Launch each role through `manage-meta-project/references/session-launch.md`: its activation block, its verdict line, its rules. Precondition 4 of that reference (no live chat recorded) is met by this relaunch. Record every attempt: the new session id, the model, the verdict.

### Phase 4: Report

Write the manage report with `python scripts/manage_reports.py manage --action create ...`: an empty `changes[]`, the roles and bindings as they are, and the new `launch` section. Report to the user: a table of role, model, new chat and status; every `needs_attention` chat as a manual action.

### Invariants

- Only chats recorded in `launch.roles` with a `session_id` are touched, never by title.
- Touches neither registry, passports, telemetry nor tasks: the relaunch is not a manage run and writes no step or telemetry row of its own.
- Never pick another model for the role; a missing default is a question.
- No chat is deleted: the old chats are archived and stay in the harness.
