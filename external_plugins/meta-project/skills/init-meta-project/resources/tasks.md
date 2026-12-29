# Current and Active Project Tasks

Coordination registry for tasks and progress between agents and the user.
Before starting work, every agent MUST review the active task list and, if necessary, log subtasks with their authorship.

---

## Team Task Management Rules
1. **Authorship and Timestamp Logging:** Every task and subtask is logged with qualified actor attribution in the format:
   `- [ ] [<actor_id> @ YYYY-MM-DD HH:MM] Task description`
2. **Delegation (Out-of-Scope Handoff):** If a subtask exceeds the current agent's boundaries, it is logged in "Delegated Subtasks" with explicit sender and recipient actors (`[<from_actor_id> -> <to_actor_id> @ YYYY-MM-DD HH:MM]`).
3. **Step Completion:** Upon completing a task, change the status to `- [x]` and optionally append a 1-line summary result.
4. **Sanctity of Other Agents' Notes:** Agents are prohibited from deleting or modifying entries written by others. Editing is restricted to own entries (status, details). Upon finding an error in another agent's note, present the conflict description with arguments to the user.
5. **Checkpoint (pause/handoff):** An in-flight or handed-over task is marked `- [>]` and carries a compact checkpoint block (goal / decided / done: verified facts with links / open / next: single next step + executor). Update the checkpoint at milestones. On completion it collapses to `- [x]` (details go to telemetry/observations per DoD, not into this file). Context recovery (`ground-meta-project`) resumes from the last `- [>]` entry.
6. **Epistemic Triage (Probe vs Fix):** Do NOT commit unverified diagnoses or speculative `FIX` tasks. Record investigative hypotheses as `- [?] PROBE:` items and promote them to `- [ ] FIX:` ONLY after attaching verified `evidence:` via `scripts/triage_incident.py`; a probe whose evidence confirms a fact rather than a defect is closed in place by `scripts/triage_incident.py close-probe`:
   ```markdown
   - [?] PROBE: [{{ACTOR_ID}} @ {{CURRENT_DATE}}] Hypothesis statement + 1-step discriminator
   - [x] PROBE: [{{ACTOR_ID}} @ {{CURRENT_DATE}}] evidence: <command output/path/artifact>
   - [ ] FIX: [{{ACTOR_ID}} @ {{CURRENT_DATE}}] Verified fix target (promoted from PROBE)
   - [x] PROBE: [{{ACTOR_ID}} @ {{CURRENT_DATE}}] A confirmed fact, not a defect (closed in place by `close-probe`)
     - closure [{{ACTOR_ID}} @ {{CURRENT_DATE}}]: conclusion=<what the evidence confirmed> | evidence_ref=<command output/path> | sha256=<digest the recorded evidence holds>
   ```
7. **Assignments (large changes):** The intake dispatcher opens one Assignment per large change (`python scripts/record_step.py --actor-id <dispatcher_actor_id> --assignment-open --title "<text>" [--plan <path|url>] [--mode route|chain]`) and closes it with `--assignment-close <N> --summary "<text>"` only after every task under it is closed. The Assignment row is marked `**Assignment N:**` and carries `plan:` (the plan file, when there is one), `mode:` (the interaction mode of this task — the intake dispatcher alone writes the line and changes it with `--assignment-mode <N> --mode <route|chain> --summary "<text>"` when the user names the mode or it judges another mode more optimal for a task inside an already open Assignment; no other role edits it) and `status:` (how many of its task rows are closed; every write of the tool recounts the `status:` line and `--assignment-recount` does it on demand); the small changes that complete it are ordinary task rows — author stamp, status and, while in flight, a checkpoint block — standing at column 0 under it (never a heading, never a nested row: every reader of this file must see them). A role that receives a prompt reads the open Assignment and its plan, opens its own rows under it (`--open`; `--assignment <N>` names an older open Assignment) and closes them when done; unexpected work is one more task row under the same Assignment. Compaction keeps the newest three closed Assignments and everything open.

---

## Active Objective
- **Task:** {{CURRENT_OBJECTIVE}} (Brief summary of the current objective)
- **Initiator:** {{INITIATOR}} (User / Agent Role)
- **Start Date:** {{CURRENT_DATE}}

---

## Execution Plan and Checklist
- [ ] [{{ACTOR_ID}} @ {{CURRENT_DATE}}] Step 1: Preparation and context gathering
- [ ] [{{ACTOR_ID}} @ {{CURRENT_DATE}}] Step 2: Implementing minimal changes
- [ ] [{{ACTOR_ID}} @ {{CURRENT_DATE}}] Step 3: Verification with tests and linters
- [ ] [{{ACTOR_ID}} @ {{CURRENT_DATE}}] Step 4: Recording observations and task closure

**Checkpoint example (in-flight task, status `- [>]`):**
- [>] [{{ACTOR_ID}} @ {{CURRENT_DATE}}] Step 2: Implementing minimal changes
  - goal: deliver the minimal diff for the agreed objective
  - decided: approach approved by user (link the decision/report)
  - done: RED test confirmed; docs verified (facts with links)
  - open: implementation of second acceptance case
  - next: implement the remaining case — executor: `{{ACTOR_ID}}`

**Assignment example (open; the dispatcher wrote the marked row, the roles put their task rows under it):**
- [>] [{{ACTOR_ID}} @ {{CURRENT_DATE}}] **Assignment N:** Migrate the loader to the streaming API
  - plan: docs/plans/loader-migration.md
  - mode: route
  - status: open — 1 of 2 tasks closed
- [x] [{{ACTOR_ID}} @ {{CURRENT_DATE}}] Step <M>: RED tests of the streaming loader
- [ ] [{{ACTOR_ID}} @ {{CURRENT_DATE}}] Step <M+1>: Port the loader

---

## Delegated Subtasks and Blockers
- *(Example)* `[{{FROM_ACTOR_ID}} -> {{TO_ACTOR_ID}} @ {{CURRENT_DATE}}]`: HTTPS configuration required in nginx for secure cookies.
