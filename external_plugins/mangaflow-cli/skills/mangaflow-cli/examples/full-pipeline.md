# Full pipeline: script to reference-mode videos

Session start, before any paid step:

```bash
mangaflow --version
mangaflow auth status
mangaflow capabilities
```

This example uses separate episode commands for a user who requested a complete episode. For a narrower request, stop when its requested output exists. For a canvas pipeline covering the same stages, submit the plan once and follow the returned run. Apply the user's existing budget and review preference. Ask only when the next action lacks necessary input or authorization.

## Stage 1 — create the episode and parse assets

```bash
mangaflow workspace use <workspace_id>
mangaflow episode create-cost --script-file ./episode-01.txt
```

Show the quoted asset-analysis points. Blocking mode waits for approval; one-shot mode proceeds with the exact quoted amount on the user's behalf.

```bash
mangaflow episode create --name "第一集" --mode ai --script-file ./episode-01.txt --confirm-cost <quoted-points>
mangaflow episode use <chapter_id>
mangaflow episode show
```

Open the episode's `webUrl` in the agent's browser side panel (if present) so the user watches assets and candidates appear live while the run proceeds.

Wait until `inferenceStatus` reaches the asset-finished state; then verify `voiceMatching` and the extracted `assets.characters/scenes/actionTools`. A `partial` voice result is reported, not auto-repaired.

Pacing: this step usually finishes within a few minutes. Re-read `episode show` after that; if it is still running, follow [task pacing](../commands/task-pacing.md) instead of polling.

## Stage 2 — asset images using the native batch command

Use the saved asset IDs from `episode show`. Submit the requested items in one native batch per supported type. Keep the extractor’s variants and saved prompts. Example for the character group:

```bash
mangaflow asset batch-image-cost --data @characters.json
mangaflow asset batch-image-generate --data @characters.json --quote-id <id> --confirm-cost <points> --wait
mangaflow asset history <assetId>   # per asset; asset finalize when the good candidate is not current
```

- **Blocking mode**: after each group finishes, present the generated images to the user, apply requested regenerations, and only then run the next group.
- **Authorized full episode**: submit the needed batches within the approved budget and summarize their results and cumulative spend.
- **Archive (if consented)**: `asset finalize` each kept candidate, then `resource download` it into `资产-assets/人物|场景|道具-…/<name>/v<n>_<resourceId>.<ext>` and append the abstracted edit-log entry.

Gate before stage 3: re-run `episode show`; every visible character/scene/prop has a non-empty `image` and none has `status:1`.

## Stage 3 — parse storyboards

```bash
mangaflow episode analysis-cost <chapter_id> --phase storyboard
mangaflow episode confirm-assets --confirm-cost <quoted-points> --think-effort high --idempotency-key <key> --wait
mangaflow storyboard list
```

If storyboards already exist, show `storyboardCount` and obtain explicit regeneration intent before `--regenerate`.

Pacing: storyboard parsing runs for minutes. `--wait` is acceptable within its timeout; if it times out, keep `task show chapter:<chapterId>` as the recovery path and apply the [task pacing schedule](../commands/task-pacing.md#check-schedule). Do not resubmit.

## Stage 4 — reference-mode videos, one at a time

A reference-mode episode (`generateType:2`, the default on current deployments — see `capabilities`) needs no preliminary image. Per shot:

```bash
mangaflow storyboard show <shot_id>
mangaflow storyboard cost <shot_id> --data @generation.json   # omit prompt; omit videoGenMethod
mangaflow storyboard generate <shot_id> --data @generation.json --quote-id <id> --confirm-cost <points> --wait
```

Verify `parameterSummary.aspectRatio` in each cost response. Wait for one video to finish before quoting the next. Budget guard: warn at 80% of the session budget, stop for re-authorization at 100%.

Pacing: one video takes minutes to tens of minutes, and a whole episode runs for hours of wall-clock time. Where the runtime has background shells, wait on `mangaflow task wait media:<taskId>` in the background so the next shot is quoted as soon as the previous video lands; otherwise follow the [task pacing schedule](../commands/task-pacing.md#check-schedule). Agree the watcher plan with the user before the first video.

Generation success creates a candidate; `storyboard history` + `storyboard finalize` select the current final when needed; with the archive enabled, download kept candidates into `资产-assets/分镜-storyboards/<shotId>/` and log each selection. Deliver with `export create` when the user asks for the finished episode.
