# Baton Architecture — The Deterministic Control Plane Is the Core IP

> This document explains why baton is not "scaffolding" but the deterministic
> layer that makes session-subagent execution safe.

## Each System's Strengths

**Baton's `SessionController`** (`scripts/orchestration/session_controller.py`):
- Strength: deterministic scheduling. It owns claim, lease, worktree, receipt
  verification, integration, recovery, and completion. The model never decides
  ticket state.
- It is the **sole** execution scheduler — the CLI delegates to it.

**OpenSpec** (the plan face):
- Strength: spec-driven decomposition. A change carries a `proposal.md`
  (why/what, human-approved) and a `tasks.md` checklist (sections = phases,
  `N.M` tasks), each task fitting one context window.
- Weakness: it does not execute; it only produces `.md` files.

**Native session subagents** (DSH `subagent` tool):
- Strength: real isolated context per task, full tool access, report back to
  the main session.
- Weakness: free-text output is unreliable for state decisions; a model saying
  "done" is not evidence.

The granularity aligns: **one assignment ≈ one task** (both "doable in one
context window").

## The Three Breaks (the reason baton exists)

| # | Break | Symptom | baton solution |
|---|---|---|---|
| 1 | **Dependency** | tasks have a section-order DAG; what runs next must respect it | `SessionController.actions()` computes the frontier fresh on every call and atomically claims distinct unchecked tasks |
| 2 | **Concurrency** | ≤5 parallel tasks must not collide on a shared workspace | one isolated git worktree per assignment; serial integration under a repository-scoped lock |
| 3 | **State** | a subagent finishing is not the same as a task being done | a **sealed receipt** (verification commands run green in the worktree) is the only accepted success evidence; the controller integrates the branch, **re-runs the verification commands on the merged tree**, finalizes the attempt, and flips the task's `[x]` in tasks.md |

### Why the sealed receipt solves the state problem

A subagent's terminal lifecycle event (`completed`/`failed`/`canceled`) is **not**
success. `reconcile` only honors a sealed receipt written by
`scripts/receipt.py seal` — which runs the packet's declared verification
commands on a clean, advanced HEAD in the assignment worktree. A terminal event
without a sealed receipt flips the attempt to `unknown` and returns a `recover`
action. It is never silently marked successful.

A sealed receipt is hash-bound local evidence (packet hash, claim-token hash,
clean advanced HEAD, exit-0 verification results). `seal` digests the whole
envelope body — canonical JSON (sorted keys, no whitespace, `receiptHash`
excluded) — into `receiptHash`, and `reconcile` recomputes it from the file
*before* merging: an edited `exitCode`, `changed_files`, `commit_sha`, or any
other field is rejected with the changed segment named, and surfaces as a
`recover` (reason `receipt-invalid`) that does not derail the rest of the
batch; the file on disk is read again on every call, so re-sealing it in place
— the recover's own advice — lands it. The receipt's ticket/assignment/revision are also checked against the
attempt before integration, so a receipt for another ticket can never leave an
attempt stuck in `integrating`. It bounds state transitions; it is not a
cryptographic guarantee against a subagent that edits files directly (the
digest has no secret).

### Why the merged tree is verified too

A receipt proves one branch is green *on its own*. With capacity above one,
two independently green branches can break each other once merged (an API
renamed on one, a new caller of the old name on the other), and a conflict
resolution is verified by nobody. Before 0.5.0 the controller trusted the
per-branch receipts and could report `complete` on a red integration branch.

So every merge is followed by the controller's own verification run on the
integration worktree — inside the integration lock, so nothing else merges
onto an unverified tip. A red result parks the attempt in `blocked-review`
(`post-merge-verification-failed`) and returns a `repair_integration` action;
the merge commit is kept (nothing is reset) and the outcome is recorded per
integration HEAD, so other receipts wait, no new ticket branches from the red
base, and a later call re-reads the recorded result instead of re-running the
suite. Once a fix is committed, the next reconcile re-verifies and finalizes.
This also moves the trust boundary: what lands on the integration branch is
what the *controller* saw pass, not what a subagent reported.

A verification that cannot run at all (a timeout, a command that cannot
start) parks the attempt the same way, with the error in the repair prompt —
the merge did land, so it is never reported as "nothing was merged". The
recorded outcome is keyed by the commit *and* the verification commands:
correcting the commands re-verifies the same commit, and passing `--verify`
again forces a re-run after an environment fix.

The rule is the same for a red base nobody is parked on (the owning attempt
was abandoned): the base check re-verifies the commit when HEAD moved, when
the commands changed, or when `--verify` is passed after a run that could not
happen — and takes the integration lock only then. It used to look at HEAD
alone, so a corrected command was stored for the next packets while the block
kept showing the result of the old ones.

A re-verification that cannot run is that same block, not a worktree failure.
`verify_integration_head` records the outcome and raises; the raise is a
`WorktreeError` subclass and used to land in the handler for worktree
preparation, so the batch said `blocked: integration-worktree` and sent the
operator to repair a worktree that was fine — and the re-check that follows a
rejected repair escaped `actions` altogether. The block now carries the error
as its reason and asks for runnable commands, not for a fixed tree.

The run itself must read the merged source, not bytecode left behind by the
previous one. A default `.pyc` counts as valid while the source's mtime
(whole seconds) and size match, so a same-length edit landing in the same
second — a repair committed right after the red run, or two merges verified
back to back in one call — used to execute the old bytecode and record the
old outcome for the new tree. Every verification run therefore compiles into
a throwaway `PYTHONPYCACHEPREFIX` directory and writes no `__pycache__` into
the integration worktree; other ignored caches still survive merges and
belong to the verification commands.

A verification command runs in its own process group, and that group dies
with the call: a timeout kills it, and so does any other exceptional exit —
`SIGINT`, or the `SIGTERM`/`SIGHUP` the real CLI entry points turn into an
orderly unwind (`exit_on_terminate_signals`) so the integration lock and the
bytecode-cache directory are released. Before, only a timeout did: a CLI
killed by a harness timeout left the command's processes running as orphans
and the lock behind. `SIGKILL` stays out of reach by nature; the lock it
leaves is recovered on the next call — once its dead owner is seen, or, when
the crash hit between creating the lock and writing its pid, once the file is
ten seconds old. An empty lock used to pass for a live owner for two hours:
every later call waited out its whole lock timeout and reported
`integration-lock-busy`.

The hold applies on every path. `reconcile` and `adopt` never integrate a
receipt directly; the receipt pass inside `actions` does it, after the red-base
check — one waiting receipt used to merge onto a red base and produce two
repair actions for one worktree. `adopt` runs that check, and reads the run's
commands, before it revives the attempt: every check that can refuse has run
by the time the attempt leaves its retired state.

Two rules keep concurrent sessions from inventing failures. One `actions()`
call waits for a busy integration lock at most once — a single timeout shared
by every pending receipt, the rest are reported `integration-lock-busy` and
retried on the next call — instead of once per receipt. And a receipt another
process already finalized is not an error: the loser of a double reconcile
reads a terminal attempt (and a branch the winner's `complete` may already
have cleaned up) and reports nothing rather than a failed merge.

### Why leases are 7200 s of silence

A claim's lease is **7200 s (2 h)** — there is no CLI flag and no renewal entry
point a subagent could call (the constructor takes an override, used by tests
only). It is not two hours of wall clock, though: the dispatch prompt tells the
subagent to refresh a heartbeat file after each milestone, and baton also reads
the worktree (a freshly edited file, a new commit). Recent activity moves the
deadline; `expire_execution_attempts()` runs before every batch and marks an
attempt `unknown` with `failure_code=lease-expired` only once it has been
silent for that long. Activity can keep an attempt alive for at most three
leases (6 h), so a zombie that keeps touching files still ends.

A worktree probe that cannot run — git missing, a `git status` that hangs past
its timeout — is an unknown signal, not an empty one. It used to escape as a
bare traceback through `actions`, `status` and `abandon`. The lease is then
renewed on the heartbeat alone, the batch carries an `activity-probe-failed`
warning, and `status` reports the cause as `probe_error`.

Every git call whose output baton reads as paths runs with
`core.quotePath=false` (`UNQUOTED_PATHS` in `git_run.py`): git C-quotes a
path outside ASCII as octal escapes, and the escapes name no file. The
activity probe, the receipt's `changed_files` and the integrator's conflict
and dirty-file lists used to read them as they were, so a subagent editing
only such files looked silent and its lease ran out, and a receipt recorded
`"\350\257\264..."` where the file name belonged.

Unquoting puts raw bytes on the pipe, so `run_git` reads git's output as
UTF-8 whatever the process locale: decoded in a locale that cannot represent
a name, the read itself raises — no envelope, no receipt. Two limits are
deliberate. A name whose bytes are not UTF-8 (a GBK archive unpacked on
Linux) is recorded with its byte values (`legacy-\xd6\xd0\xce\xc4.txt`) and
names no file, so it is not activity; a name the host's filesystem encoding
cannot hold is not activity either, and no longer aborts the probe. And a
path list is split on `"\n"` only, because `str.splitlines()` also splits on
U+2028 — a character an unquoted name may carry. `git worktree list
--porcelain` prints a project path the same way; it was still cut with
`splitlines()`, so a project directory holding U+2028 had every one of its
worktrees parse as the same truncated path — cleanup found nothing to remove,
and a locked integration worktree was handed to the run as usable.

A ticket that goes silent is therefore re-dispatched without racing a subagent
that is merely slow — and without silently deadlocking on one that died.

### Why automatic retries have a budget

An expired lease is retryable: the next `actions` supersedes the stale attempt
and re-claims the ticket. Before 0.5.0 that loop had no ceiling and left no
trace. Now a ticket gets **3 automatic attempts** (`MAX_ATTEMPTS_PER_TICKET`);
each retry is announced in the batch's `warnings` (`lease-expired-retried`,
carrying the stale attempt's `agent_id` so the session can stop a subagent that
is still running), and once the budget is spent the `recover` blocks for an
operator — `reopen <N.M>` grants a fresh budget. The budget counts every
attempt, so a ticket retired by hand three times is locked out too; it then
surfaces as `blocked: retry-budget-spent` instead of silently leaving the run
incomplete with nothing to say.

One ``actions()`` call judges each lease exactly once (the sweep at its top);
the claim at its end does not judge again, or an attempt whose lease ran out
in between would be re-issued and replaced in the same batch.

## The Loop

```
main session (mechanical forwarder)
  ├─ actions      → session_control.py <project> <change> actions
  │                 SessionController.actions(): recover/reconcile sealed receipts,
  │                 claim frontier, prepare worktrees + packets, return action batch
  ├─ for each dispatch: subagent(prompt, cwd) → agent_id
  ├─ bind         → bind the agent_id to the assignment
  ├─ wait         → wait for the subagent terminal lifecycle event
  └─ reconcile    → session_control.py <project> <change> reconcile ...
                    sealed receipt → integrate → verify the merged tree → succeeded;
                    otherwise unknown + recover
```

The main session adds **no** orchestration of its own. It forwards the
deterministic actions verbatim and reports objective lifecycle events back.
The cognitive phase is the project's OpenSpec workflow — baton has no
self-built Grill/Brief/approval state machine.

## Attempt States

Every state is live; nothing is listed that the machine does not write.

| State | Meaning | Leaves by |
|---|---|---|
| `leased` | claimed, no agent bound yet | `bind` → `spawned`; lease expiry → `unknown`; retire |
| `spawned` | an agent is bound and working | receipt integrated → `succeeded`; expiry → `unknown`; retire |
| `integrating` | a sealed receipt is being verified and merged | `succeeded`; `blocked-review` |
| `blocked-review` | parked on recorded failure evidence (a preserved conflict, a branch that moved after the seal, a red merged tree, a redefined ticket); never expires | repair / resolve / restore → resumes; `abandon` |
| `unknown` | no receipt and no live lease; needs an operator unless the ticket still has retry budget | retry (superseded), `superseded-by-receipt`, `reopen` |
| `succeeded` | terminal: verified, integrated, `[x]` written | `reopen` voids the receipt |
| `superseded` | terminal: replaced by a retry or a reopen | `adopt` if a valid receipt arrives late |
| `abandoned` | terminal: operator escape hatch | `adopt` if a valid receipt arrives late |

`ACTIVE_ATTEMPT_STATES` (`store_base.py`) is the single source for "owns the
ticket": capacity counting and the one-active-attempt-per-ticket index (the
SQL is generated from it) both read it.

## Module Dependencies

```
session_controller.py ──→ plan_store.py (durable: queue.db)
   │   ├──→ receipt_flow.py ──→ integrator.py ──→ worktree.py (git)
   │   ├──→ integrator.py (lock_wait_deadline: one lock wait per call)
   │   ├──→ relay.py (relay_facts / suggest_action: the relay block of status)
   │   ├──→ lease_flow.py ──→ relay.py, plan_store.py
   │   ├──→ dispatch_flow.py ──→ worktree.py, relay.py (heartbeat path)
   │   ├──→ operator_flow.py ──→ relay.py, orchestration.receipt, receipt_flow.py
   │   └──→ run_settings.py ──→ plan_store.py (run_settings table)
plan_store.py ──→ _ticket.py (OpenSpec tasks.md parser)
plan_store.py ──→ attempt_store.py ──→ _frontier.py (shared frontier judgment)
plan_store.py ──→ budget_store.py (lease renewal, retry budget, reopen)
ticket_board.py ──→ _frontier.py (DAG frontier, observability)
session_control.py ──→ session_controller.py (thin CLI adapter)
receipt.py / session_control.py ──→ orchestration.receipt (exit_on_terminate_signals, utf8_stdio; at the real entry points only)
ticket_board.py ──→ orchestration.receipt (utf8_stdio; at the real entry point only)
every git call ──→ git_run.py (the single subprocess wrapper)
```

- `session_controller.py`: the scheduling loop — `actions` (two passes:
  reconcile sealed receipts, then resolve stale attempts and claim) and
  `reconcile`.
- `receipt_flow.py`: sealed-receipt reconciliation — verify, integrate, verify
  the merged tree, finalize; the ticket-redefinition guard; the red-base check.
- `lease_flow.py`: lease renewal from activity, retry budgets, recover actions.
- `dispatch_flow.py`: the assignment worktree, the immutable packet and the
  dispatch prompt.
- `operator_flow.py`: `abandon`, `adopt`, `reopen`.
- `run_settings.py`: what a run remembers between calls (verification commands,
  capacity, base branch) and how the integration branch relates to its base.
- `plan_store.py` / `attempt_store.py`: durable plan store (`queue.db`) — plan
  revisions (synced from tasks.md), execution attempts, leases, sealed receipts,
  run settings, completion facts.
- `relay.py`: read-only relay judgments — elapsed vs the lease budget, receipt
  existence, worktree/heartbeat activity, the suggested action, and the abandon
  guard verdict; `activity_epoch` is also what renews a lease.
- `_ticket.py`: OpenSpec tasks.md parsing — the ticket source the plan store
  reads on every sync.
- `_frontier.py`: DAG frontier — `compute_frontier` labels claimable cards on
  the board, and the shared `is_frontier_ticket` predicate drives the claim
  loop, so board and claim cannot drift apart.

## Why the plan face is OpenSpec tasks.md

- The user's projects already live in the OpenSpec workflow
  (`openspec/changes/<id>/`): proposal → approval → tasks → archive. Baton
  adopts it as-is instead of inventing a parallel ticket format.
- Sections are phases in real tasks.md files; making section order the
  dependency order (earlier sections block later ones; tasks within a section
  are parallel) is the safe default and needs zero extra syntax.
- Checkbox state is the status: `[x]` resolved, `[ ]` ready. Baton's only
  write-back is flipping a checkbox on integration — no dual status fields to
  drift. The flip is an uncommitted edit in the main working tree; commit it
  with the merge. It goes through the parser's own line scan, so it touches
  exactly the line the parser reads as the task (a leading-zero id included,
  a fenced example never), and it is written inside the transaction that
  records the delivery: a tasks.md that cannot take it leaves the attempt
  unfinalized instead of recording a delivery tasks.md knows nothing about.
- Packets are immutable, so a task whose text is edited while in flight is
  parked for an operator instead of being delivered against wording nobody
  implemented.

See [ticket-format.md](ticket-format.md) for the exact parsing rules.

## Repository Boundary

`<project>` must be the root of its own git repository. Baton creates
`baton/*` branches and worktrees at the repository root and hands each
subagent a whole-repository checkout; pointed at a directory inside some other
repository it used to adopt that repo silently. It now refuses, and the
`.dsh/baton/` exclusion it writes is repository-relative and verified with git
itself.

Validation comes before the first write. `actions` and `reopen` check the
target — the project path is a directory, its `tasks.md` parses, and it is a
repository root — before anything is created, and the store refuses an
assignment lookup (`bind`, `reconcile`, `abandon`, `adopt`) while no
`queue.db` exists instead of creating one. The plan store's own connect still
creates its directories; that is what the gates are for. Before them, a path
that did not exist came away with a whole `.dsh/baton/` tree on the way to
the error that refused it, a mistyped change-id left a `queue.db`, and a
directory inside another repository got a plan store plus two lines in the
enclosing repository's `info/exclude`. The refused-target batch carries
`generation: 0`: nothing of the run exists, so nothing is recorded either.

Preparing a worktree is the one git step that scales with the size of the
repository, so `git worktree add` and `git worktree remove` get a 30-minute
timeout (`WORKTREE_TIMEOUT_SECONDS`) instead of `run_git`'s 30 s default, which
used to cut the checkout off on a large repository. What a cut-off leaves
behind is a worktree git still holds `locked`, its checkout complete or not —
and git still answers "inside a work tree" for it — so a locked worktree is
refused with the command that removes it instead of being reused. A base branch
that does not exist (`main` is the default) is named, with the local branches
that do, before git reports `invalid reference`.

Cleanup — the automatic one at `complete` and the `cleanup` verb alike — keeps
the worktree and the branch of every attempt that still owns its ticket,
leased or parked. The subagent flow commits right before sealing, so a clean
worktree is no sign of a finished attempt; the verb used to remove it under a
running subagent and delete its branch.

The envelope goes out as UTF-8 whatever the process locale. Its JSON keeps
non-ASCII characters as themselves, and a `print` in a non-UTF-8 locale
failed on the first one it met — the em dash of a dispatch prompt, a file
name in `changed_files` — after the work was done. Every real CLI entry point
now reconfigures stdout and stderr (`utf8_stdio`): the control CLI and the
receipt CLI, and the board generator, which used to build the board and then
die on the project path in its own summary line. What the stream still cannot
encode is escaped, which inside a JSON string is the same value.

A git process that cannot be spawned at all — git missing, a project path
that is a plain file — raises the caller's own error type like every other
git failure (`run_git`), so the verb answers with its error envelope; only a
missing executable was wrapped before, and `cleanup` pointed at a plain file
printed a bare `NotADirectoryError`.

## History

- **v1** — external `ralph.sh` bash loop spawning headless `zcode -p`.
- **v2** — loop moved into Python (`SerialExecutor`/`ParallelExecutor`), still headless subprocesses.
- **v3** — subprocesses replaced by subagents, but coordination used a shared PRD + `passes:true` flags. This caused overwrite-induced ticket loss, batches mis-marked complete, and double-writes.
- **v4** — `SessionController` is the sole deterministic scheduler. No PRD, no `passes` flags, isolated worktrees, sealed receipts, capacity-≤3 sliding window (3 was the cap at the time; the whole repository is ≤5 now). Ralph permanently retired.
- **v5** — OpenSpec is the single plan face: tasks.md is the ticket source, the self-built cognitive layer (CompleteFlow/Grill/Brief/Planner/Approval) and the amendment engine are retired, and live-plan edits are plain tasks.md edits picked up as new plan revisions.
- **v6** — the local MCP adapter is dropped: the CLI is the only control surface while the plugin is still iterating.
- **v7 (current)** — the merged tree is verified by the controller; leases follow activity; retries have a budget; the CLI speaks one envelope.
