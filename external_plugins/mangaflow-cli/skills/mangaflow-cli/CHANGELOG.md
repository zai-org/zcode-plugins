# mangaflow-cli skill changelog

Versioning: `metadata.version` in SKILL.md. Minor bump for additive strategy/reference content, patch bump for corrections; a CLI contract change (new/removed commands, changed quote semantics) requires a minor bump and an entry under "CLI compat". The 1.0 engineering baseline is permanent content — rules may be clarified, never silently removed; a removal is a major bump with an explicit migration note.

## 1.32 (2026-12-15)

- **CLI compat** — CLI 0.1.46 adds `workflow runs` and `workflow script-*` for history and heading-based imports. Check `features.workflowRunHistory`, `features.workflowScriptImport` and `features.workflowRecoveryDetails`. Recovery quotes describe scope and incomplete estimates. Wait receipts add `finalStatus` and `finalRevision`. Replay commands preserve the API and profile.

- **CLI compat** — CLI 0.1.46 shows the source of each media setting before interactive confirmation. APIs with `features.workflowDialogDraft` use synced per-user, per-project dialog settings for new episode quotes.

## 1.31 (2026-12-15)

- **CLI compat** — CLI 0.1.45 adds workflow pause, confirmed stop, single-task retry and recovery quotes with revised settings on APIs exposing `features.workflowBatchControls`.

## 1.30 (2026-12-11)

- **CLI compat** — CLI 0.1.44 adds native workflow episode and asset-only batch quotes, submission, progress, issue details and recovery on APIs exposing the matching capabilities.

## 1.29 (2026-12-09)

- Choose Canvas by default for one episode or a straightforward request. Use the project/episode workflow for complex work. Honor explicit routing and continue the user's identified existing work.

## 1.28.1 (2026-12-09)

- Clarify how to read project-scoped reference points, compare task quotes, and use Film Center configuration, submission and recovery commands. The Skill continues to use CLI 0.1.41 commands.

## 1.28 (2026-12-09)

- **CLI compat** — CLI 0.1.41 selects ready clips for canvas auto-edit quotes, returns the exact request for submission, and adds Film Center module configuration, standalone series, publishing materials, artifact review, and comment attachments. Use the matching test API for these server commands.

## 1.27 (2026-12-09)

- **CLI compat** — CLI 0.1.40 adds `canvas generate cheapest` and `storyboard cheapest` to compare model quotes for the same output settings. On updated servers, canvas continuation uses the latest saved generation settings when the request omits them.

## 1.26 (2026-12-09)

- **CLI compat** — CLI 0.1.39 adds `pipeline run` to quote, confirm and start a single canvas run. The default plan includes all six phases. Reuse the original quote and request key to recover an uncertain submission.

## 1.25 (2026-12-09)

- **CLI compat** — CLI 0.1.38 supports applying and restoring candidates on a selected timeline clip, recovers standalone upload registration, and reports film editor lease conflicts with recovery commands. Film review can filter issues by status and link a saved repair receipt.

## 1.24 (2026-12-08)

- **CLI compat** — CLI 0.1.37 adds `canvas image-edit cancel` for pending legacy crops and includes a recovery command when polling is interrupted. Updated servers use Seed Audio 1.5 for new one-click runs when available. The image editing guide includes model, resolution, and character targeting examples.

## 1.23

- **CLI compat** — With `features.storyboardDirector` enabled, the storyboard commands can read the open native desk, set and save character poses, and capture camera images for the workspace library. Ordinary CLI project creation uses the available workflow model defaults advertised by the server.

## 1.22

- **CLI compat** — Updated servers show the effective subtitle, music, and sound-effects settings in `film auto-edit cost`. The guide uses the server defaults in its example and explains how to disable individual settings.

## 1.21

- **CLI compat** — On updated servers, canvas pipeline quotes report the inferred H3 storyboard template. A quote for reusing incompatible storyboards returns `PIPELINE_STORYBOARD_MODE_MISMATCH`. The pipeline guide covers deliberate reuse and regeneration.

## 1.20 (2026-12-07)

- **CLI compat** — CLI 0.1.36 adds `canvas styles` and accepts preset IDs and exact names in `canvas project-create --style`. Listing and name lookup require a server with `features.canvasStyleCatalog`.

## 1.19.1 (2026-12-07)

- Use natural-language prompts for agent-authored image generation, including generation with references. Follow the user's language preference without imposing the H3 image template.

## 1.19 (2026-12-04)

- Submit explicit one-click defaults for the video and image models, storyboard template, and the separate video, character, scene and prop aspect ratios. Preserve individual user overrides.

## 1.18 (2026-12-04)

- Match canvas storyboard templates to the selected video model and verify both values at quote time. Include a MiniMax H3 batch example and checks for saved prompts.

## 1.17 (2026-12-01)

- Explain when to use a native batch, approve a representative sample, or refine a single result. Document the native asset button for batch creation of image and voice nodes and the follow-up generation plan.

## 1.16 (2026-12-01)

- Add the native canvas button workflows, expected results for each node and generation diagnostics.

## 1.15.1 (2026-12-01)

- Document the verified order for signed-in browser operations, upload-to-edit handoff, saved-state recovery, and reuse of a video in cloud auto-edit.

## 1.15 (2026-12-01)

- CLI compat — 0.1.32 places local image, audio and video files into native canvas nodes and provides commands to resume an interrupted upload. Browser tool receipts include the status command for the original request.
- The media, candidate and spending guides cover native editing after upload, availability of original generation context and handling actual-usage charges under a fixed budget.

## 1.14.1 (2026-12-01)

- CLI 0.1.31 bundles guidance for provider readiness, failed generation receipts and refunds after a successful cloud quote.

## 1.14 (2026-12-01)

- CLI 0.1.30 supports resuming video registration after an interrupted upload, placing a registered video in its canvas, and reusing the same node on retry. The film delivery strategy covers exact durations, partial outputs and settlement across variants.

## 1.13 (2026-11-30)

- CLI compat — 0.1.29 lets `canvas tools` discover the deployment's tool catalog from a fresh working directory. With a selected canvas, it still checks that canvas and returns its tool contract.

## 1.12 (2026-11-30)

- CLI 0.1.28 adds cloud auto-edit, editor, dialogue, shot candidate, review and sharing commands. The strategy index routes by requested outcome and delegates extraction, image batches and pipeline phases to the native commands. Fixed quotes and usage-metered reviews retain their own confirmation and settlement.

## 1.11 (2026-11-30)

- CLI compat — 0.1.27 adds native generation, image editing, media, scripts, analysis, versions, library, frame and export commands. Read canvas tool contract 2 for each command’s execution mode. Browser actions return the saved revision and a recoverable request ID.

## 1.10 (2026-11-30)

- CLI compat — 0.1.26 adds `canvas prompt --stdin` and `--file`. The connected API advertises `canvasInteractions`. Draft text and model choices are ephemeral until the final versioned graph edit succeeds.

## 1.9 (2026-11-30)

- CLI 0.1.25 adds deployed tool discovery, canvas result links and native director layout, generation and application.
- Video HD uses a signed, source-specific quote and returns charge, refund and canvas application status. The image-tool command reads the deployed parameter catalog.

## 1.8 (2026-11-30)

- The entrypoint routes by task. Canvas edits, pipeline runs, episode production, point budgets and project archiving each have a focused guide. WorkBuddy packages the same guides.
- The canvas import example reads both versions, preserves the write key and checks the resulting nodes before any paid stage.
- **CLI compat**: CLI 0.1.24 adds `--expected-write-epoch` to canvas graph writes and `--idempotency-key` to paid pipeline submissions. Check command help when using an older executable.

## 1.7 (2026-11-24)

- **CLI compat**: needs the CLI build that ships the `canvas` and `pipeline` command groups, and a server whose `capabilities` reports `features.canvas`, `canvasPipeline` and `canvasPresence`. Canvas routes need the token's canvas permissions: a token issued before them answers `CLI_SCOPE_REQUIRED`, and the user runs `mangaflow login web` once more. Exit `12` now also covers a canvas edit that waits for the user's approval; exit `13` also covers a waited run that ended `paused`.
- **Canvas reference** (`commands/canvas.md`): projects, canvases, a compact view (`canvas show`), nodes, changes, bounded graph edits (`canvas edit`), script import and the marker heartbeat; the `pipeline` commands (cost, start, status, tasks, pause, stop, continue, retry, wait); the edit contract's commands; the confirmation, conflict and lock codes.
- **Canvas or workflow** (SKILL.md): the user's explicit choice wins; otherwise a whole drama produced in bulk goes through the workflow, and a few images or videos or single-point creative work goes through the canvas.
- **Canvas safety rules** (SKILL.md): read before every write and pass `--expected-revision`; never edit while a batch run holds the canvas; deletions, disconnects and media clears wait for the user's agreement and `--approve`; the person may be editing the same canvas. Canvas is no longer listed as out of scope.
- **Pricing stays with the server**: the Skill only says to run `pipeline cost`, show the phases and points, and start with that quote and the exact amount. It holds no canvas price and no way to compute one.
- **Live viewing** (SKILL.md): on a canvas every edit appears at once on the open page beside a blinking `<user>的 CLI` marker.
- `examples/canvas-run.md`: script to storyboards on a canvas the user is watching. The WorkBuddy skill points at the canvas reference.

## 1.6 (2026-11-24)

- **CLI compat**: needs the CLI build that ships `mangaflow capabilities`, the exit-code taxonomy (`10` upgrade, `11` sign in, `12` confirmation missing, `13` not completed) and `task wait --poll-interval <ms>`. `capabilities` also needs a server that publishes it; an older server answers `CLI_CAPABILITIES_UNSUPPORTED` and the Skill falls back to `model list` plus server-side defaults. `auth status` keeps exit code 1 for a false result.
- **Defaults are read from the server, not from this Skill** (SKILL.md, `commands/project-episode.md`, `video-selection.md`, `asset-model.md`, `task-pacing.md`, `examples/full-pipeline.md`, `batch-generation.md`): model names, resolutions, prices, the default generation mode and the default project profile are no longer written here. A creation request that omits settings leaves them to the server; the applied values come from `capabilities` (`defaults`) and models from `model list` (`isDefault`, `defaults`). Every confirmed amount comes from the preceding quote. The 1.0 baseline rule is unchanged — apply defaults instead of asking, resolve models by stable name — only its values moved to runtime, because they differ per deployment (the test environment offers neither built-in default model).
- **Model menu** (SKILL.md): the "standard profile" option is the server's default profile as reported by `capabilities`.
- Start list gains the once-per-session `capabilities` step.

## 1.5 (2026-11-23)

- **Long tasks: suspend, schedule, resume** (SKILL.md): remote tasks run without the agent, so anything longer than a few minutes is submitted without `--wait` and the turn is released. A watcher is created only after the user agrees to the plan (estimate, check times, what a wake-up may do unattended, how to cancel); the habit is remembered as `longTaskWatch`, one watcher serves a whole project, and it is removed when done. Wake-ups follow the interaction mode: blocking → check, archive, report; one-shot → continue within the remaining budget.
- **Task pacing reference** (`commands/task-pacing.md`): duration baselines measured from local test-environment task timestamps (one image ≈0.5–1 min; one video ≈7 min median, 15 min P90, 89 min longest; workflow-batch video tasks ≈10.7 h median); stage estimate with measured-rate correction; check schedule (first check at about 75% of the estimate, then quarter-estimate intervals, doubling when late, stop-and-report deadline); three wake-up mechanisms (background waiter, scheduled wake-up, handoff) with vendor-documented limits, a self-contained wake-up prompt template, and the wake-up routine.
- `项目文档-PROJECT.md` now carries the in-flight task refs (submit time, estimate, next check) and the watcher on duty, which makes it the entry point for context-free wake-ups.
- Start list gains a "never hold the turn open" step; `examples/full-pipeline.md` gains pacing notes at stages 1, 3 and 4. The `--wait` examples of the engineering baseline are unchanged — the pacing rule decides when they apply.

## 1.4 (2026-11-23)

- **Side-panel browser: authorization and live viewing** (SKILL.md): desktop agents with an embedded browser panel open the `login web` verification URL there (system browser as fallback); the logged-in panel session is reused to open the bound resource's `webUrl` so the user watches generation happen live in the product (assets appearing, shot-history candidates appending, videos landing) while the agent continues; result presentation now pairs local preview/download with the web deep link in the same panel. The web UI is never scraped as a data source — state is read back through CLI commands.

## 1.3 (2026-11-23)

- **Archive docs as handover documents** (SKILL.md): `项目文档-PROJECT.md` always-current state snapshot (updated at stage boundaries: goal/models+rationale/budget status/stage progress with IDs/recovery pointers), `记录-edit-log.md` abstracted entries restating user instructions with zero conversation context — written so any agent can resume a long task mid-stream.
- **Folder authorization and naming contract** (SKILL.md): folders created only after the user authorizes the exact shown path; base location pure Chinese (default `./漫画流工作区/`), folders below it mixed Chinese-English (`<中文>-<slug>`), files keep technical `v<n>_<resourceId>` names.
- `examples/full-pipeline.md` archive paths updated to the new naming contract.

## 1.2 (2026-11-23)

- **Project archive (systematic work)** (SKILL.md): consent-based local archive for design-project-style sessions — versioned asset tree (`mangaflow-work/<project>/assets/…` with `v<n>_<resourceId>` naming), `PROJECT.md` index, append-only `log/edit-log.md` (target/model/points/outcome + agent-authored prompt text); kept candidates downloaded after each finalize, rejected ones skipped unless requested; server remains source of truth. Preference `projectArchive` added.
- `examples/full-pipeline.md`: archive proposal at session start; download+log steps at the asset-image and video stages.

## 1.1 (2026-11-23)

- **Strategy layer** (SKILL.md): `Scope and production model` — reference-video (`generateType:2`) declared the product's primary mode; canonical 4-stage pipeline with gates; script routing (short script → pipeline, complete script/novel → novel adaptation); standalone routing.
- **Interaction modes and budget** (SKILL.md): one-shot（批量一次性生成） vs blocking（阻断确认）, habit remembered in `.mangaflow-preferences.json`; asset images confirmed per batch; session point budget with 80% warn / 100% stop.
- **Model menu before spending** (SKILL.md): menu-style model presentation (trait + real probe-quote price), explicit cheapest/best/default recommendation, choice persisted.
- **Free generation (low-restriction mode)** (SKILL.md): narrative → pipeline, material → free generation with agent-authored prompts; generation lands in empty storyboard slots so candidates/history stay visible; results shown to the user immediately after each run.
- **Prompt craft** (`commands/prompt-craft.md`): image five-section format, edit preservation-list format, H3 video base modes and full-reference six-section format — fused from the local `h3-prompt-writing` and `H3本地生图` skills, with an external-skill enrichment rule.
- **Example** (`examples/full-pipeline.md`): end-to-end script-to-video run with stage gates and both interaction modes.
- Engineering baseline (1.0) preserved verbatim.

## 1.0

- Initial engineering baseline: operational rules for cost confirmation, idempotency, quote contracts, asset gates, voice matching, storyboard bindings, member/annotation/report surfaces; command references (`account`, `project-episode`, `storyboard-task`, `asset-model`, `project-workflows`); installer scripts; examples (`create-episode`, `batch-generation`). Targets CLI 0.1.x.
