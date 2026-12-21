# Storyboards, generation, and tasks

Costs and confirmed amounts support one decimal place (for example `--confirm-cost 0.3`). Pass the exact returned quote amount. Quotes issued before a pricing-rule upgrade must be requested and confirmed again; never round the amount to an integer.

```bash
mangaflow storyboard list [chapterId]
mangaflow storyboard create [chapterId] --data @storyboard.json
mangaflow storyboard show <shotId>
mangaflow storyboard update <shotId> --data @patch.json
mangaflow storyboard director-scene <shotId>
mangaflow storyboard director-pose <shotId> --data @pose.json
mangaflow storyboard director-capture <shotId> --data @capture.json
mangaflow storyboard director-status <requestId> <shotId>
mangaflow storyboard director-captures
mangaflow storyboard director-capture-add <shotId> --capture-id <captureId> [--idempotency-key <key>]
mangaflow storyboard assets-set <shotId> --data @bindings.json [--idempotency-key <key>]
mangaflow storyboard reorder <shotId> --index <one-based-position>
mangaflow storyboard delete <shotId> --yes
mangaflow storyboard history [chapterId]
mangaflow storyboard finalize <shotId> --resource-id <resourceId>
mangaflow storyboard unfinalize <shotId> --resource-id <resourceId>
mangaflow storyboard cheapest <shotId> --data @generation.json
mangaflow storyboard cost <shotId> --data @generation.json
mangaflow storyboard generate <shotId> --data @generation.json --quote-id <id> --confirm-cost <points> [--wait] [--timeout 1800] [--idempotency-key <key>]
mangaflow storyboard batch-cost [chapterId] --data @batch.json
mangaflow storyboard batch-generate [chapterId] --data @batch.json --quote-id <id> --confirm-cost <points> [--wait] [--timeout 1800] [--idempotency-key <key>]

mangaflow task show <kind>:<taskId>
mangaflow task wait <kind>:<taskId> [--timeout 1800] [--poll-interval 3000]

mangaflow export create [chapterId] [--wait] [--output /absolute/path/episode.zip]
mangaflow export show <exportId>
mangaflow export wait <exportId> [--timeout 1800]
mangaflow export download <exportId> --output /absolute/path/episode.zip

mangaflow resource show <resourceId>
mangaflow resource download <resourceId> --output /absolute/path/file [--force]
```

Generation input uses `mediaType: image|video` and may include `prompt`, `modelId`, `aspectRatio`, `resolution`, `duration`, and `referenceResourceIds`. For video, omitting `duration` bills and generates at the model's default duration; an explicit `duration` must be a positive value the model supports, otherwise the cost call rejects it before any quote is issued. In an image-first episode, the first `referenceResourceIds` entry for a video request is the explicit first frame and an optional second entry is the explicit last frame; more than two are rejected. A single-shot `modelId`, when supplied, must match the episode's configured model because the reused project service charges and generates with that configuration; change the episode model first when needed. Query the model when parameter requirements are unknown. Task refs such as `media:<id>` and `export:<id>` are opaque; pass the complete returned ref back to `task show` or `task wait` without reconstructing it. `task wait` polls every 3 seconds; `--poll-interval <ms>` (500–60000) lowers the request rate during long generations.

For a lowest-cost lookup, omit `modelId` from `storyboard cheapest` and follow [model choice](generation-spend.md#model-choice) before switching a saved episode model or submitting a paid generation.

Keep any colons inside the task ID. For example, after a timeout on `pipeline:run:one`, run `mangaflow task show pipeline:run:one` to query the original run.

For a `chapter:<chapterId>` ref, asset extraction completion is an intermediate `running` state because storyboard parsing has not finished yet, even though the episode-phase progress is 100. Storyboard completion is terminal: `task show` and `task wait` report `succeeded` with `progress:100`, including for older rows whose stored progress was lower.

`aspectRatio` rules: when the request omits it the server resolves the project default (for example `9:16`) and that resolved value is what the quote prices, so always read `parameterSummary.aspectRatio` from the `cost` response and treat it as authoritative — do not assume the request default silently matched. The server persists the resolved `aspectRatio`, `resolution`, and `duration` onto the media task (`customParam`), the resource record (`width`/`height`, and `duration` for video once generation completes), and the storyboard history entries, so task cards and `resource show` read the ratio back without re-deriving it. Explicitly passing the already-read project ratio in `generation.json` is still recommended so request, quote, and persisted values cannot drift apart.

Storyboard positions are one-based. `reorder` resolves the stable `shotId` to the internal row, delegates to the webpage ordering service, and returns the complete ordered episode list; use that readback instead of assuming the requested position was accepted unchanged.

### Pose and capture from the storyboard director desk

Check `features.storyboardDirector` in `mangaflow deployment --features`. Sign in to the web app with the same account and workspace, select the target storyboard, and open its director desk. Keep that browser tab visible while a command runs.

1. Run `storyboard director-scene <shotId>` to read the live character, crowd, and camera IDs and supported pose controls.
2. Run `storyboard director-pose <shotId> --data @pose.json`. The input can be `{"objectId":"<characterId>","controls":{"head.yaw":20}}`. Supply either `objectId` or `crowdId` and a `preset`, joint `controls`, or both. The receipt includes the saved scene revision and the affected rigs.
3. Run `storyboard director-capture <shotId> --data @capture.json`. For example, use `{"cameraId":"<cameraId>","aspectRatio":"9:16","preset":"current"}`. Capture also accepts `cameraIds` for multiple cameras, with `four` or `twelve` views per camera. Confirm the returned screenshot URL shows the intended framing.
4. Pass that `captureId` to `storyboard director-capture-add`. Quote and generate with `{"mediaType":"image"}` and omit the prompt override so the server uses the saved references.

Use `--idempotency-key` to recover the same operation after interruption and `storyboard director-status <requestId> <shotId>` to read its receipt. `--no-wait` returns immediately so another process can read the receipt later.

For an existing reference, `storyboard director-captures` lists up to 100 of your screenshots in the token workspace. Choose by source, camera and preview. `storyboard director-capture-add` appends the original image to the shot's saved image prompt and returns the updated storyboard. Reattaching the same URL preserves a single reference. A canvas capture can reach the library even when the canvas command reports a save failure. Check the library before retrying.

`storyboard update` patches the supplied text fields. Supplying an image or video prompt replaces that entire prompt, including its reference tokens. Keep the tokens when editing the text of that prompt. `imageResourceIds` is candidate history and cannot be used to attach a reference.

Create and update cover storyboard text, prompts, role, and dialogue. Do not send legacy `resourceIds`: that field was never persisted by the project service and remains rejected. Use `assets-set` for typed project assets. Its payload is the complete desired set:

```json
{
  "items": [
    {
      "type": "character",
      "assetId": "character-uuid",
      "resourceId": "selected-image-resource-id",
      "targets": ["image", "video"]
    }
  ]
}
```

`type` is `character`, `scene`, or `prop`; `assetId` is the asset UUID from `asset list`; optional `resourceId` must be that asset's current image or one of its image candidates. Commentary projects only support the current asset image: first `asset finalize` if a historical candidate is intended. `targets` explicitly selects the image prompt, video prompt, or both. Commentary projects store the same bindings in their project-specific asset-name fields, so targets are accepted but ignored there. The command removes prior typed/name references (including dialogue/text fields), writes the complete new set, then returns an enriched `previous` storyboard snapshot and the new `storyboard` readback. Run `storyboard show` first, keep that snapshot and the idempotency key, and pass `{"items":[]}` only when intentionally clearing all bindings. Ambiguous names across project asset types and split storyboards are rejected before writing.

Prefer the single-item `cost` → `generate --quote-id --confirm-cost` flow. Cost output includes a signed `quoteId`, exact points, expiry, and the server-resolved generation summary. Preserve the JSON input and caller-chosen idempotency key unchanged and submit that exact quote; `generate` does not obtain a replacement quote. Verify `parameterSummary.aspectRatio` (and `resolution`/`duration` for video) in the cost response before confirming: the server charges exactly the quoted points, so a mismatch between intended and resolved ratio must be resolved before `generate`, not after. A saved prompt, chapter `generateType`, model capability declaration, resolved asset/frame version or order, mode, ratio, resolution, duration, or price change invalidates the quote even when the point total is unchanged. The quote ID and points are persisted with the media task for billing traceability; `task show` reports `billing` with `chargedPoints`/`refundedPoints`/`netPoints` once recorded, `status: "pending_sync"` while the ledger row is not yet visible (display as «billing info pending», never as 0), and a `reason` (for example `free`) on zero-charge records that are intentionally free. `batch-cost` and `batch-generate` are image-only opt-in commands in this project scope: use them only when the user explicitly asks for batch image generation, then verify the exact shot IDs and quoted total before submission. Videos must use the single-item flow and finish one at a time.

For ordinary storyboard generation, omit `prompt` from `generation.json`; the server reads the current `imagePrompt` or `videoPrompt` and preserves it as `originPrompt`. Do not parse or rewrite `[@人物/场景/道具:...]` tokens in the client or Skill, remove tags, add camera instructions, manufacture image numbers, fabricate a frame, or switch orientation/model/episode mode after failure. The server shares the webpage parser and returns prompt-source/hash, chapter mode, effective model/module/task type, frame roles, and stable ordered reference identities in `parameterSummary`. Only include `prompt` when the user explicitly requests a verbatim transient override. Normally omit `videoGenMethod`; the server derives it from `chapter.generateType`. An explicit value must match that chapter mode and cannot override it.

## Generation-time prompt preparation

Prompt optimization is explicit through the webpage's optimize button. Image generation and non-H3 video generation do not automatically optimize the saved/overridden text or apply older automatic-polish artifacts.

For `minimax-hailuo-h3` video only, the server recognizes the six ordered H3 sections. Structured H3 skips optimization and still undergoes reference/speech validation. Free text and incomplete H3 are converted once before quote compilation; this also applies to manually edited and historical prompts. The original remains the quote source and stored history, and the converted submission is bound by the same quote. Pending conversion requires retrying the same cost request; failed conversion stops before generation billing. Do not rewrite it in the client, change model/mode, or bypass quote confirmation. Changes to the source text, selected references or parameters require a fresh quote.

Independent narration does not require a project narrator-voice setting. If no narrator audio reference is available, project H3 submission omits only that narrator's Audio reference from the submission copy and preserves the dialogue and speaker identity. Explicitly supplied narrator references remain usable. Character timbre references are still required; missing or ambiguous character bindings stop before generation. This does not repair speaker ownership in saved prompts or relax explicit canvas audio bindings.

## Canvas storyboard modes

When `mangaflow capabilities` exposes `features.canvasPipeline`, a plan that includes `generate-storyboards` can set its parser template with `storyboardMode`. Select the video model with `mediaConfig.videoModelId`, using the ID from `canvas models --type video`. The plan mode takes precedence. Updated servers infer `minimax-h3` for the H3 video model when the plan omits the mode. Otherwise the server falls back to the saved storyboard mode and then `seedance`.

| Video model name | Matching `storyboardMode` |
| --- | --- |
| `minimax-hailuo-h3` | `minimax-h3` |
| `wan3.0-video` | `wan-3.0` |
| `seedance-2-5` | `seedance-2.5` |
| `seedance-2-0` and its Mini, Fast and super-resolution variants | `seedance` |

For a fresh storyboard, set the matching mode when the user has chosen a model and left the format open. Respect an explicitly requested or saved template. Some video models have no dedicated parser template. Use the intended supported template and verify generation-method compatibility separately. A full reference-video run requires `supportsReferenceVideo`.

Before paid submission, verify `parameterSummary.storyboardMode` and the chosen video model in the quote. Follow the [pipeline guide for existing storyboards](canvas-pipeline.md#existing-storyboards) when the saved prompts use a different format.

### One-click generation defaults

For a new one-click run, send the user's explicit settings with both `pipeline cost` and `pipeline start`. The server applies these defaults when the canvas has no applicable saved settings. Verify the effective settings in the quote.

| Setting | Default when unspecified | Request field |
| --- | --- | --- |
| Video model | MiniMax H3, catalog name `minimax-hailuo-h3` | `mediaConfig.videoModelId` |
| Storyboard format | Match the selected video model. MiniMax H3 uses `minimax-h3`. | `storyboardMode` |
| Video aspect ratio | `9:16` | `mediaConfig.videoAspectRatio` |
| Video resolution | `720P` for H3 when supported. Other video models use their configured default. | `mediaConfig.videoResolution` |
| Base and variant image model | Image 2.6 Sunburst, catalog name `gpt-image-2.6-sunburst` | `mediaConfig.baseImageModelId`, `mediaConfig.variantImageModelId` |
| Image resolution | `1K` when supported | `mediaConfig.imageResolution` |
| Character image aspect ratio | `9:16` | `mediaConfig.imageAspectRatios.character` |
| Scene image aspect ratio | `16:9` | `mediaConfig.imageAspectRatios.scene` |
| Prop image aspect ratio | `1:1` | `mediaConfig.imageAspectRatios.prop` |
| Voice engine | Seed Audio 1.5 when available, otherwise Qwen3-TTS Voice Design | `mediaConfig.audioModelId` |

Resolve explicitly requested model IDs from the enabled canvas model catalog. For an explicit category-ratio override, send `mediaConfig.ratioConfigVersion: 2` with all three `mediaConfig.imageAspectRatios` keys.

## Episode video workflows

Read `episode show <chapterId>` and the configured video model with `model show <modelId> --type video --project-id <projectId>` before spending points.

For `generateType:1` (and historical `0`), require `capabilities.firstLastFrame:true` and `schema.inputImageCounts` containing `1`. This is a two-stage image-first workflow:

1. Quote `{"mediaType":"image"}` with `storyboard cost`, show and confirm the image points, then call `storyboard generate --wait` with an image-stage idempotency key.
2. Require the returned media task to be `succeeded`. Its media task ID is the exact generated image resource; keep it even if another candidate later becomes current.
3. Create the video input with `mediaType:"video"` and `referenceResourceIds:["<exact-image-resource-id>"]`. Do not add an asset image or the storyboard's latest image. Quote again, show and confirm the separate video points, then generate with a different preserved idempotency key.
4. If image wait times out, resume its task reference. If video fails, reuse the same completed image resource for a reviewed video retry; do not rerun the image stage unless requested.

For `generateType:2`, do not generate a preliminary image. Require `capabilities.reference:true`, then use the ordinary video cost/generate flow. The server parses the saved `videoPrompt` and official asset tags. Missing referenced assets or incompatible input counts stop before charging; do not fall back to image-first mode.

If the configured model lacks the chapter-required capability, stop and ask the user to explicitly change the episode model/configuration. A model that only advertises `firstAndlastVideo` cannot run a `generateType:2` reference request, and ordinary person/scene asset images are never promoted to first/last frames.

Generation creates a task and, on success, a media candidate; it does not change the current final. Use `storyboard history` to read candidates and current `keptImages`/`keptVideos`, then `finalize` with the exact candidate resourceId. `unfinalize` only clears that exact current resource and fails on a mismatch, so capture the previous current resourceId before replacing it when rollback matters.

`resource show` and `resource download` only expose resources after project/episode authorization. Downloads use an atomic temporary file, refuse to replace an existing path unless `--force` is explicit, and return the absolute path, MIME type, and byte count. Retry with the same resourceId after transport failures. `resource show` also returns the persisted generation metadata — `aspectRatio`, `width`, `height`, and `duration` — where `duration` is `null` for images (render as no duration, never `0s`) and the real container duration in seconds for completed videos (while metadata has not been parsed yet it may still be the requested duration; treat non-positive values as pending, not as zero-length).

Episode export is asynchronous. Without `--wait`, return its opaque task reference. `show`/`wait` recover the task by export ID, and `download` can fetch a completed job later. Successful downloads report absolute path, byte count, SHA-256, and MIME type. CLI 0.1.7 adds category, final/all-candidate, multipart, multi-episode, explicit media-set and rough-cut exports; read [project-workflows.md](project-workflows.md) for the inputs and resume contract. Default media selection is now final only; ask for `mediaSelection:all` explicitly when all candidates are wanted.
