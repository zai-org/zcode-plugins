# Task pacing (long-running work)

Use this when a submitted task will outlive a short inline wait. Keep the returned task reference or canvas run ID. When the user asks you to monitor through completion, continue checking in the active session with an interval appropriate to the task.

## Inline wait or suspend

`--wait` and `task wait` poll the server every 3 seconds by default and give up at `--timeout` (default 1800 seconds) with `CLI_TASK_WAIT_TIMEOUT` and exit code 13; the remote task keeps running either way. `task wait --poll-interval <ms>` (500–60000) lowers the request rate during long waits.

If polling fails after transport retries, `CLI_TASK_WAIT_INTERRUPTED` (exit 13) means the task status is unknown. Use `details.recoverWith` to read the original task, then resume waiting if needed. Repeating a paid submission can start a second task.

| Expected duration | What to do |
|---|---|
| Under about 5 minutes | `--wait` is fine; keep the turn |
| Longer, or any multi-item batch | Submit without `--wait`, keep the task ref, release the turn |

## Baselines for the first estimate

Measured from task timestamps in the local test environment (October–November 2026). Its engines were local or low-cost ones (ComfyUI MiniMax H3, 即梦 CLI), so production engines will differ: treat these as the starting guess only. Record what you actually observe, and prefer the project's own numbers from then on.

| Work | Samples | Typical (median) | Slow (P90) | Longest seen |
|---|---|---|---|---|
| Asset extraction, one script (LLM) | 7 | 1 min | 2.6 min | 2.6 min |
| Storyboard parsing, one script (LLM) | 22 | 2–5 min | 10–12 min | 12 min |
| Novel adaptation: episode outline (LLM) | 6 | 3 min | — | 4 min |
| Novel adaptation: batch script generation (LLM) | 11 | ≈14 min (mean) | — | 22 min |
| One image (asset or storyboard) | 745 | 0.5–1 min | 1.4 min | 4.6 min |
| One video, 15-second clip | 350 | 7 min | 15 min | 89 min |
| Canvas pipeline: one video node, from creation | 84 | 31 min | 71 min | 89 min |
| Workflow batch: one storyboard-image task, from creation | 441 | 14 min | 32 min | 2.1 h |
| Workflow batch: one storyboard-video task, from creation | 289 | 10.7 h | 17.7 h | 19.7 h |

How to read the table:

- "From creation" rows are created when the run starts and finish after queueing behind other items, so they describe the wait for the Nth item, not compute time. The largest run observed held 461 video tasks and finished 289 of them in 20.1 hours.
- Failures are not fast in general. Some image failures surfaced within about 16 seconds, but video failures here were mostly declared around 63 minutes, and canvas video failures around 66 minutes. A long silence proves nothing in either direction.

## Estimating a stage

- Serial time is item count × per-item time. Engines may run several items at once, so correct by what you observe rather than an assumed parallelism. CLI scope keeps videos strictly one at a time, so a video stage is close to serial.
- Once three or more items of the stage have finished, switch to the measured rate: rate = finished ÷ elapsed since the first finish; remaining ≈ (total − finished) ÷ rate.

## Check schedule

1. First check at about 75% of the estimate, never sooner than 5 minutes after submission.
2. Then every quarter of the estimate, bounded between 5 minutes and 4 hours.
3. Past 1.5× the estimate: double the interval and tell the user once that the task is overrunning.
4. Past the longest duration in the table, or the longest seen in this project: stop scheduling. Read `task show` and the history, record what you find, and hand the decision to the user. Never resubmit a charged generation to "see if it works this time".

Worked examples: a 7-minute video → first check at 5 minutes, then every 5 minutes. A 30-minute parse → first check at 22 minutes, then every 7.5 minutes. A 10-hour video stage → first check at 7.5 hours, then every 2.5 hours.

## Choosing the wake-up mechanism

| Mechanism | Use when | Cost while waiting | Limits |
|---|---|---|---|
| A. Background waiter | The runtime keeps background shells alive and re-invokes the agent when one exits | No agent tokens | Bounded by the runtime's maximum background lifetime; ends with the session |
| B. Scheduled wake-up | A is unavailable, or the stage outlives any session | One agent turn per fire | Coarse minimum intervals, jitter, fresh context |
| C. Handoff | Neither exists (headless run, unknown runtime) | None | Nothing happens until the user returns |

Prefer A for a serial video stage: the next video is quoted the moment the previous one finishes. A scheduled monitor whose interval is longer than one item throttles the stage to one item per wake.

### A. Background waiter

```bash
# Run in the background. Exits 0 when the task is terminal, 2 after 6 hours; about one CLI request per 30 seconds.
end=$((SECONDS + 6 * 3600))
until mangaflow task wait media:<taskId> --timeout 30; do
  [ "$SECONDS" -ge "$end" ] && exit 2
  sleep 270
done
```

When it exits, read `task show <ref>` and continue. Any other failure — network error, expired session — also returns to the loop, so the waiter always ends by the deadline at the latest. The CLI's poll interval is fixed at 3 seconds inside a wait, which is why the wait window is short and the sleep is long. For a stage with several refs, wait on the one expected to finish last. If the stage outlives the waiter, start a fresh one.

### B. Scheduled wake-up

- A **one-shot** wake-up ("in N minutes") suits a single task with a known estimate.
- A **recurring monitor with a stop condition** suits a whole stage or pipeline. Stop conditions: the stage is complete and needs the user, any failure, budget exhausted, all stages done, past the deadline, or the user cancelled.

What the vendors documented in November 2026 — plan around it, and re-check the runtime's own docs if a mechanism misbehaves:

- Every fire consumes model usage even when it reports nothing, and inactive tasks may be paused automatically (OpenAI). Active tasks are capped (OpenAI: 3–15 by plan; Claude Code: 50 per session).
- Minimum intervals differ: Claude Code `/loop` 1 minute, its desktop and cloud scheduled tasks 1 minute and 1 hour; OpenAI recurring tasks up to hourly on paid plans and once a day on Free.
- Jitter and missed fires exist: Claude Code may run hourly-or-slower tasks up to 30 minutes late and does not catch up missed fires.
- Context differs. Session-bound loops inherit the conversation but fire only while the session is open and idle (Claude Code `/loop`, which expires 7 days after creation). Durable scheduled tasks start fresh, and cloud-run ones cannot see local files at all, so the prompt must carry the archive path, the refs and the interaction mode. In runtimes where a scheduled run may not create further automations (ZCode), the interactive session creates the single recurring monitor and the run pauses itself at a stop condition.

Wake-up prompt — it must stand on its own:

```text
Resume the MangaFlow project "<project name>". You have no earlier conversation; rely on files and the CLI only.
1. Run `mangaflow auth status`. If not logged in, stop and report; do not start a login.
2. Read `<archive>/项目文档-PROJECT.md`. In-flight task refs (fallback if the file is missing): <kind:id, kind:id …>.
3. For each ref run `mangaflow task show <ref>`. Never resubmit a task to check on it.
4. Per task: succeeded → verify by readback (`episode show` / `storyboard history` / `asset history`),
   archive kept results, append the edit-log entry. Failed → record the error and stop; do not retry a
   charged generation. Still running → note status and next check time in PROJECT.md, then end.
5. Interaction mode: <one-shot | blocking>. one-shot: continue within the remaining <N> points, warning
   at 80% and stopping at 100%. blocking: report and stop; confirm nothing.
6. When every stage is done, a failure needs the user, or the budget is exhausted: <pause or remove this scheduled task>.
```

### C. Handoff

Say plainly that this runtime cannot wake itself:

```text
Submitted: <what>, task ref <kind:id>. Expected to finish in about <estimate>.
I can't check back on my own here — message me after that and I'll continue from the saved state.
To check yourself: mangaflow task show <kind:id>. To watch live: <webUrl>.
```

## The wake-up routine

Every check, by any mechanism, follows the same steps — orient from the document, act on one stage, verify before claiming anything, leave the document current:

1. `mangaflow auth status`; if the session has expired, stop and report instead of starting a login unattended.
2. Read `项目文档-PROJECT.md`. It names the in-flight refs, the interaction mode and the budget status. Without an archive, the wake-up prompt itself must carry them.
3. `task show` each in-flight ref. Do not resubmit because a task "seems stuck"; `CLI_STORYBOARD_INFERENCE_ACTIVE` means the original task is still running.
4. Act on the outcome as in the prompt template above, and show results the way the main flow does (candidate list plus the web deep link).
5. Update `项目文档-PROJECT.md` and append `记录-edit-log.md` entries, including the actual duration of each finished item. Those measured durations replace the baselines for this project.
