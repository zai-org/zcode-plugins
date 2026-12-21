# Projects and episodes

For an ordinary drama project (`projectType:0`), omitted `marketType`, `projectStyleId` (or the legacy placeholder `0`) and `aspectRatio` (or `0`) receive the server's creation defaults, listed under `defaults.project` in `mangaflow capabilities`. New ordinary CLI projects also persist the enabled models listed under `defaults.workflow` for image and multi-reference video when those models are available. Check both `project config` and `episode show` to see the saved selections. Explicit valid choices remain unchanged. The server rejects a missing or ambiguous default style record or an invalid positive ID instead of saving `0`. Do not apply these ordinary-project defaults to commentary or Canvas projects.

Discover canvas presets with `canvas styles [--search <text>]` and pass the returned ID or exact name to `canvas project-create --style`. For compatibility, `--style live-action`, `--style 3d-anime` and `--style 2d-anime` select the corresponding generic preset from the canvas style catalog. The returned `project.styleName` is the selected catalog name. Omitting the style selects the first recommended preset, as in the web creation dialog.

Once the [workflow route](strategy-list.md#默认选路) has been selected, omit unspecified episode settings. The server applies and saves its default generation mode, models and resolution from `defaults.workflow` in `mangaflow capabilities`. Do not ask the user to choose them, and do not fill them in from memory: model names, resolutions and prices differ between deployments. Read the applied settings back with `episode show`. Resolve a model the user does name by stable `modelName` from `model list`/`model show`, never by a guessed database ID. An explicit user choice overrides only the corresponding default. Defaults do not waive cost confirmation or asset-completeness checks.

**Script routing inside the workflow.** For a finished script with episode headings, use `workflow script-parse` and `workflow script-create` to preview and save episodes. For [one-click generation](workflow-batch.md) from a new episode script, use `episode create --mode manual --script-file` to save the script for batch analysis without spending points. For immediate standalone analysis, quote first and use `episode create --mode ai --script-file`. A complete script or novel that needs synopsis/character/outline passes, multi-episode planning, or episode-by-episode script production must use the novel-adaptation feature first: the CLI novel commands below edit the persisted synopsis, characters, outlines, and episode scripts, while the AI breakdown/polish/batch script generation runs through the web handoff. The novel pipeline's per-episode scripts then feed the ordinary episode pipeline. Do not hand-split a complete script into multiple manually created episodes to bypass the novel feature, and do not push a full novel through a single `episode create`.

Project creation accepts `mangaConfig` for commentary (`projectType:1`): `speechRate` 150–600 (default 350) and `targetDuration` 30–360 seconds (default 60). Read back `project show` after creation. `episode list --owner <owner.uid> --cursor <cursor>` filters with the public creator ID before pagination; inspect returned owner/statistics fields rather than guessing from names.

```bash
mangaflow project list [--workspace-id <workspaceId>] [--name <query>]
mangaflow project create --name "Name" [--description "..."] [--data @project.json]
mangaflow project show <projectId>
mangaflow project use <projectId>
mangaflow project config <projectId>
mangaflow project config-update <projectId> --data @config-patch.json
mangaflow project update <projectId> --data @patch.json
mangaflow project delete <projectId> --yes

mangaflow episode list [projectId]
mangaflow episode create [projectId] --name "Episode 1" --mode manual
mangaflow episode create-cost [projectId] --script-file script.txt [--data @generation.json]
mangaflow episode create [projectId] --name "Episode 1" --mode ai --script-file script.txt --confirm-cost <points>
mangaflow episode show <chapterId>
mangaflow episode use <chapterId>
mangaflow episode analysis-cost <chapterId> [--content-url <url>] [--phase asset|storyboard] [--think-effort low|high|max]
mangaflow episode update <chapterId> --data @patch.json [--confirm-cost <points>]
mangaflow episode confirm-assets <chapterId> --confirm-cost <points> [--think-effort low|high|max] [--wait] [--timeout <seconds>] [--idempotency-key <key>]
mangaflow episode confirm-assets <chapterId> --regenerate --confirm-cost <points> [--think-effort low|high|max] [--wait] [--idempotency-key <key>]
mangaflow episode import-validate <file-or-resourceId> [projectId] --name "Episode 1"
mangaflow episode import <file-or-resourceId> [projectId] --name "Episode 1" [--idempotency-key <key>]
mangaflow episode co-creator-list [chapterId]
mangaflow episode co-creator-candidates [chapterId]
mangaflow episode co-creator-add [chapterId] --data @members.json [--idempotency-key <key>]
mangaflow episode co-creator-remove [chapterId] --data @members.json [--idempotency-key <key>]
mangaflow episode delete <chapterId> --yes
```

MangaFlow exposes an episode as `chapterId`; preserve that ID exactly. Use `generateType:1` only when the user explicitly chooses the image-first/first-last-frame workflow. AI creation requires script content and automatically starts asset analysis. Analysis is priced per request: run `create-cost` (or `analysis-cost`) to obtain the quote, show the user the returned points, and pass exactly that value with `--confirm-cost`. The price does not change with `thinkEffort`, script length, `generateType`, video model, internal retries, or repair passes. `create` obtains a fresh quote bound to that configuration and rejects changes before creating the episode. Manual creation does not start analysis and does not need cost confirmation.

When script analysis and asset extraction finish successfully, `episode show` reports `progress:100` together with the asset-finished inference state; reading an older completed episode also repairs any persisted progress below 100. The same normalization applies after storyboard parsing finishes. The episode may still remain in its processing lifecycle while it waits for asset images to be completed and explicitly confirmed before storyboard generation.

## Automatic character voice matching (CLI 0.1.15+)

`episode create --mode ai` and `episode update` with `startAnalysis:true` enter the same server-side unified asset extraction used by the webpage. After the first extraction produces character name, gender, age, body type, and voice description, the server runs its second-pass character-to-system-voice matcher before persisting the asset-finished state. It groups variants by logical character, reuses an existing project binding, validates the selected system voice against the stored library, and writes `audioName/audioUrl` without replacing a complete existing binding. This is part of episode analysis and does not require another CLI submission or another cost confirmation.

Wait until `inferenceStatus` reaches the asset-finished or storyboard-finished state, then run `mangaflow episode show <chapterId>`. The response adds `voiceMatching`:

- `pending`: extraction has not reached a state where matching results are final.
- `complete`: every returned character has both `audioName` and `audioUrl`; an episode with no characters is also complete.
- `partial`: at least one character is unmatched or has only one of the two persisted audio fields. Inspect `unmatchedCharacters` and `incompleteCharacters` by `assetId`; do not infer success from progress alone.

The configured soft failure mode intentionally allows assets to finish when individual voices cannot be matched. Preserve all complete bindings. For a `partial` result, report the exact affected characters and stop automatic voice work. If the user explicitly chooses a replacement, read `project config` and select a stable `voiceId`; system voice options expose `source`, `gender`, and `age` so the requested character tuple can be checked before `asset update --type character --data '{"voiceId":"system:<id>"}'`. Read the episode again and require both fields to match the selected option. Do not choose a user-owned voice, overwrite an existing binding, or reproduce the server's semantic matching locally without explicit user direction.

Project-level `asset analyze` / `asset import-selection` is a separate candidate-import workflow and does not represent episode parsing or its automatic voice-matching stage. Never use it as a substitute when the user asks to parse a specific episode.

For CSV, JSON, or XLSX storyboard import, pass a local file or reuse a completed CLI-upload `resourceId`. `import-validate` uploads when needed and returns the normalized row count, a ten-row preview, file SHA-256, and a recovery command without creating an episode. `import` performs the same validation, requires the matching digest server-side, creates the episode and storyboards atomically, then returns the episode readback. If the submission response is lost or its outcome is unknown, reuse the printed `resourceId` and the same explicit `--idempotency-key`; do not re-upload the local file under that key. If the server returns a recorded failed result, fix the cause and submit with a new key.

Updating `contentUrl` alone only saves the script URL. To explicitly start analysis for an existing AI episode, opt in with `startAnalysis`:

```json
{
  "contentUrl": "https://example.com/episode-1.txt",
  "startAnalysis": true,
  "thinkEffort": "high"
}
```

`thinkEffort` accepts only `low`, `high`, or `max` and is stored as the episode's default for the later storyboard-analysis step. It can also be changed independently with `mangaflow episode update <chapterId> --data '{"thinkEffort":"max"}'`; this does not start analysis or deduct points. Read back `episode show` and require the saved value to match before using it for a quote or confirmation.

Pass the analysis patch with `mangaflow episode update <chapterId> --data @patch.json --confirm-cost <points>`. Use `analysis-cost` first to review the points. When `episode update` starts analysis and changes `generateType`, `videoModelId`, or `thinkEffort`, the CLI includes those requested values in the quote automatically. The quote and submission are bound to the episode, content length, SHA-256 of the fetched text, generation mode, video model, think effort, and resolved pricing tier; a changed file, model, mode, effort, or price is rejected before analysis. Updating without `startAnalysis` is free and does not need confirmation. A project or episode returned by the server includes a web URL for handoff to the visual editor.

Multi-reference video mode is the creation default on current deployments; confirm it with `defaults.workflow.generateType`. To override the mode with an explicit compatible model, for example call `episode update <chapterId> --data '{"generateType":2,"videoModelId":23,"defaultResolution":"480P"}'`. To use image-first/first-last-frame instead, explicitly send `generateType:1` and a model with `firstLastFrame` support. `episode create` and `episode update` read back the saved configuration and fail with `CLI_EPISODE_CONFIG_NOT_PERSISTED` if any explicitly requested mode, model, resolution, or think effort differs. Inspect the returned `chapterId` and field differences; do not generate in the old configuration. Repeating the same idempotency key replays the previous result; use a new key only for a deliberate new update.

## Confirm assets and generate storyboards (CLI 0.1.9+)

This command matches the project page's **确认资产并生成分镜** action. It performs a server-side readback before starting: every visible item in `assets.characters`, `assets.scenes`, and `assets.actionTools` must have a non-empty `image`, and no item may still have `status:1`. A rejected response returns `details.summary`, `generatingAssets`, `missingAssets`, and a recovery command; use the single or same-type batch image commands described in [asset-model.md](asset-model.md), then repeat this readback. Never treat task submission or a still-running task as image completion.

When all assets are ready, quote the storyboard step, show the points to the user, and start the chapter task with exactly that value:

```bash
mangaflow episode analysis-cost <chapterId> --phase storyboard
mangaflow episode confirm-assets <chapterId> \
  --confirm-cost <quoted-points> \
  --think-effort high \
  --idempotency-key <caller-preserved-key> \
  --wait
```

`confirm-assets` obtains a fresh signed storyboard quote automatically and checks `--confirm-cost` before starting. The quote does not change with `thinkEffort`, but a changed effort still needs a matching new quote because the effort is bound into it.

Without `--wait`, retain the returned `task.ref` such as `chapter:<chapterId>` and recover with `mangaflow task show <ref>`, `mangaflow task wait <ref>`, or `mangaflow episode show <chapterId>`. A timeout does not cancel generation. `CLI_STORYBOARD_INFERENCE_ACTIVE` means the original task is still running; wait instead of submitting again.

If `episode show` already contains storyboards, the command rejects by default. Display `storyboardCount` and obtain explicit user approval before rerunning with `--regenerate`; regeneration can replace prior generated structure and therefore is not inferred from a generic request. Reuse the same idempotency key when recovering an unknown response outcome, but use a new key only for an intentional new submission.

Co-creator commands operate only inside the selected project episode. Start with `co-creator-candidates`; use the returned numeric `workspaceUserId`, not a user UID or display ID:

```json
{
  "workspaceUserIds": [123, 456]
}
```

`co-creator-add` and `co-creator-remove` accept batches and reuse the webpage permission service. Never pass a candidate with `canAdd:false`. Under the explicit-co-creator contract, the episode/project creator and workspace owner/admin already have edit access, are not inserted into `ChapterCoCreator`, and cannot be removed; `co-creator-add` rejects the entire batch with `CLI_CO_CREATOR_DEFAULT_AUTHORIZED` instead of silently skipping them. A non-explicit project member is rejected with `CLI_CO_CREATOR_NOT_PROJECT_MEMBER`, so add the project relation first when appropriate. A successful add returns `requestedWorkspaceUserIds`, `addedWorkspaceUserIds`, and the authoritative `list`; verify every requested target before claiming success. Preserve an explicit idempotency key when recovering an uncertain write response, and never downgrade a workspace role merely to make a member appear in the explicit co-creator list.

`workspace use`, `project use`, and `episode use` must leave only public string IDs in `.mangaflow.json`. Verify the returned context after binding; never copy a numeric database `workspaceId` from a project response into local context. Credentials remain in the separate mode-0600 credential store.

Read `project config` before creating with explicit choices or changing style/model settings. `options.projectStyles` is the drama-style list and is distinct from `options.imageStyles`; use its IDs for `projectStyleId`. Use `options.ratios` IDs for `aspectRatio`. `selected.projectStyleId` and `selected.aspectRatio` are the persisted selections. After creation, run both `project show <projectId>` and `project config <projectId>` and require the created project's `projectStyleId`, `aspectRatio`, `ratioInfo.ratio`, and selected values to agree. A newly created ordinary project with omitted choices must read back with the project style and ratio that `capabilities` reported as defaults, while an old project may still physically store `0`; the server reads that as its default ratio for generation and does not silently backfill it.

Use only stable IDs returned under `options`; `config-update` is a partial patch and preserves omitted fields. When an existing built-in `styleId` is supplied with a changed `stylePrompt`, the service intentionally stores it as custom style (`styleId: 0`). Do not confuse `projectStyleId`/`ProjectStyle` with the separate image-style `styleId`/`ImageStyle` fields.

## Novel adaptation readback and manual edits (CLI 0.1.3+)

```bash
mangaflow novel show [projectId]
mangaflow novel synopsis [projectId]
mangaflow novel synopsis-update [projectId] --data @synopsis.json
mangaflow novel character-list [projectId]
mangaflow novel character-save [projectId] --data @character.json
mangaflow novel outline-list [projectId]
mangaflow novel outline-update <outlineId> [projectId] --data @outline.json
mangaflow novel script-list [projectId]
mangaflow novel script-update <episodeNumber> [projectId] --data @script.json
```

Character `personality` is a JSON string array such as `["敏锐", "克制"]`; pass plain tag values without webpage-only `#` markers. Every write returns the saved record, so retain that readback as the new source version. These commands edit persisted synopsis, characters, outlines, and episode scripts. AI breakdown, polish, batch script generation, version history, and Word export are not yet exposed through the CLI; use the web handoff for those operations and do not claim that a manual update created a historical version.
