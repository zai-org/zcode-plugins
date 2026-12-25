# Canvas pipeline

Use this guide for quoted canvas runs. Check `mangaflow capabilities` for `features.canvasPipeline` and load [generation choices and budget](generation-spend.md). Read [canvas commands](canvas.md) to obtain the actual episode source node IDs and canvas version.

## Run one-click generation

```bash
mangaflow pipeline run <canvasId> --data @plan.json --wait
```

Set `sourceNodeIds` to the episode source nodes. With `phases` omitted, the command selects all six phases, including both node expansion steps. An explicit `phases` array controls the submitted scope. The command shows the server's price or estimate and generation settings on stderr, waits for terminal confirmation, then submits a single run. The final receipt contains its `runId` on stdout.

For non-interactive use, pass the exact approved amount with `--confirm-cost <points>`. The command obtains a quote and stops for confirmation if the amount differs. Supply both `--quote-id <id>` and `--confirm-cost <points>` to submit a previously reviewed quote without requesting another one. Without approval, the command returns exit 12 and quote details on stderr. An estimated quote can differ from actual charges at dispatch.

If the submit response is lost, check `pipeline status` for the original run. Recover an uncertain submission with the same plan, canvas, profile, `--quote-id`, `--confirm-cost` and `--idempotency-key` printed before the request. If a `runId` is already known, use `pipeline show` or `pipeline wait` on it.

## Quote and run

1. Read the canvas and select the requested episode `source` nodes. A plan needs `sourceNodeIds` and `phases`. Include `expectedRevision` and `expectedWriteEpoch` from the same read when binding the plan to that state. For one-click generation, [let the server resolve unspecified settings](#one-click-generation-defaults).
2. Run `mangaflow pipeline cost [canvasId] --data '@plan.json'`. Review `points`, `exact`, `pricing` and `parameterSummary`. Compare the quoted storyboard mode, batch media settings and each quoted node’s model, resolution and aspect ratio with the plan. A node’s edited fields take precedence over the batch. When `exact:false`, explain the server's estimate and the missing media used in it.
3. After the cost is authorized, run `mangaflow pipeline start [canvasId] --data '@plan.json' --quote-id <quoteId> --confirm-cost <points> --idempotency-key <key>`. Submit the same plan. Keep the returned `runId` and canvas ID.
4. Use `pipeline show <runId> [canvasId]` to check completion and `pipeline tasks <runId> [canvasId] --status failed` for failures. Verify the actual generated nodes or media with `canvas show` and `canvas node`.

The quote and run follow the Web phase order `extract-assets` → `generate-storyboards` → `expand-assets` → `generate-assets` → `expand-storyboards` → `generate-videos`. Fresh text generation requires at least 10 characters of source text. To generate fresh storyboards, use an extracted asset node or include `extract-assets`. Include the corresponding expansion before media generation when its derived nodes do not exist. Quote separate stages when assets or shots need review. Use the resulting state before preparing the next stage.

For canvas assets, `expand-assets` prepares connected image and voice nodes. `generate-assets` schedules the applicable image and voice tasks. For a fixed spending ceiling, treat `exact:false` as an estimate and check the server can enforce the remaining limit before submitting. Use the [asset button workflow](canvas-node-workflows.md#资产解析后的批量按钮) for node creation on its own or the batch media settings.

Once a plan is accepted, its listed phases belong to that run. Track its run ID through waiting or recovery. Separate node-level analysis and generation commands are for work outside that plan, or an explicitly requested edit after it finishes.

## One-click generation defaults

To use current web settings, read `generationMediaConfig` from `canvas show`. Leave `mediaConfig` fields out of the plan unless the user explicitly wants to override them. The server reads the saved panel when quoting a new run or continuing a batch. Confirm the effective settings in `parameterSummary.mediaConfig` and the quoted node settings. A browser edit is visible to CLI once its server save succeeds.

Look up model IDs for explicitly requested models with `mangaflow canvas models --type video` or `mangaflow canvas models --type image`. To override image ratios, send `ratioConfigVersion: 2` and all three `imageAspectRatios` fields. The legacy `imageAspectRatio` field explicitly applies a single ratio to all asset types.

This example selects all six phases and leaves generation settings to the server. Replace the source placeholder with an actual source node ID from `canvas show`.

```json
{
  "sourceNodeIds": ["SOURCE_NODE_ID"],
  "phases": [
    "extract-assets",
    "generate-storyboards",
    "expand-assets",
    "generate-assets",
    "expand-storyboards",
    "generate-videos"
  ]
}
```

Before submitting, verify `parameterSummary.projectMode`, `parameterSummary.storyboardMode`, and the model IDs, resolutions and ratios in `parameterSummary.mediaConfig`. For a new run, explicit `mediaConfig` fields take precedence over the canvas's saved Generation Settings panel. If the panel has no saved configuration, the server reuses settings from the canvas's last submitted run before falling back to defaults. The project mode defaults to Short Drama (`short-drama`). When resolving a storyboard template from the video model, the server considers the model name first and then its enabled template group. For `generate-assets`, check `mediaConfig.audioModelId` for the resolved voice engine. A fresh canvas defaults to Seed Audio 1.5 when it is enabled, otherwise Qwen3-TTS Voice Design. If the quote differs from the intended settings, use explicit user-approved values and quote again. A `null` mode leaves template selection to the saved node or server default.

After parsing, read the storyboard node with `canvas node` and verify `node.data.storyboardConfig.mode` and the saved `videoPrompt` of each shot. For H3, check all six headings in order using the [H3 format guide](prompt-craft.md#h3-video--full-reference-mode-ref2va-six-sections). For expanded video nodes, also check `node.data.storyboardBinding.mode` and the generation model.

### Existing storyboards

`generate-storyboards` can reuse a populated node. Older servers can retain the old prompts even when the node's mode changes. Updated servers return `PIPELINE_STORYBOARD_MODE_MISMATCH` at quote time when the saved format conflicts with the chosen template, including H3-labeled rows that lack the six headings.

- To deliver new H3 storyboard text, use an empty storyboard connected to the existing assets and select MiniMax H3 in its editor, or use an explicitly authorized regeneration. Verify the new prompts before expanding or generating videos.
- To use saved shots as written, quote the downstream phases `expand-storyboards` and `generate-videos` as needed. H3 can convert the video submission while retaining the saved storyboard text.

## Resume and retry

- After `CLI_COST_CHANGED`, check whether a run already exists and obtain a fresh quote for any new submission. After `CLI_CANVAS_PRICE_UNKNOWN`, inspect the missing prerequisites or quote a narrower stage.
- Use `cost-continue` with `continue` for the same run or its next phases. Retry a single failed task with `cost-retry` and `retry`. The retry input is `{"taskId":"<failed task ID>"}`, with any supported original overrides. Both paid pairs use the new quote, exact points and a new request key.
- On continuation, get a fresh quote and let the server fill omitted settings from the saved panel. Sending an old plan with explicit `mediaConfig` overrides the panel. For a failed-task retry, the original task configuration is the baseline. Send explicit updated settings and re-quote when the user wants a changed retry.
- For a lost submit response, query `pipeline status` first and replay an uncertain request only with the same key and payload. For a wait failure, use the known `runId`. Waiting does not cancel a run. For longer work, see [task pacing](task-pacing.md).
- `pipeline wait <runId> [canvasId]` or `--wait` reports progress and refreshes the marker when supported. Exit 13 indicates timeout, failure, pause or cancellation. Use `pipeline show` and inspect the failed tasks before any retry.

## Commands

```bash
mangaflow pipeline run [canvasId] --data @plan.json [--confirm-cost <points>] [--quote-id <id>] [--wait]
mangaflow pipeline cost [canvasId] --data @plan.json
mangaflow pipeline start [canvasId] --data @plan.json --quote-id <id> --confirm-cost <points> [--wait]
mangaflow pipeline status [canvasId]
mangaflow pipeline show <runId> [canvasId]
mangaflow pipeline tasks <runId> [canvasId] [--status failed] [--page <n>] [--page-size <n>]
mangaflow pipeline pause <runId> [canvasId]
mangaflow pipeline stop <runId> [canvasId]
mangaflow pipeline cost-continue <runId> [canvasId] --data @plan.json
mangaflow pipeline continue <runId> [canvasId] --data @plan.json --quote-id <id> --confirm-cost <points> [--wait]
mangaflow pipeline cost-retry <runId> [canvasId] --data @task.json
mangaflow pipeline retry <runId> [canvasId] --data @task.json --quote-id <id> --confirm-cost <points> [--wait]
mangaflow pipeline wait <runId> [canvasId] [--timeout <seconds>] [--poll-interval <ms>]
```

Use `mangaflow pipeline <command> --help` for options, including `--idempotency-key` on run, start, continue and retry.
