# Generate media in a canvas node

Use this guide when the user requests an individual image, video, audio or native image edit. For a multi-stage episode plan, use the [canvas pipeline](canvas-pipeline.md). Follow the [generation and spending guidance](generation-spend.md) before submission.

Read `canvas show` and `canvas node` for the actual target, prompt and settings. Use `canvas models` to find image and video settings supported by the deployment. Use `canvas generate voices` to find preset TTS voice IDs. A media node can receive a new output or keep its source and add another node.

Match the target kind before quoting. Use `media-image` with `mode:image`, `media-video` with `mode:video`, and `media-audio` with `mode:audio` or `voice_design`. For a script, source, asset or storyboard, follow the [node button workflow](canvas-node-workflows.md).

When drafting a new image prompt, write it in [natural language](image-prompt-writing.md) and pass that text as `prompt`.

```json
{
  "mode": "image",
  "modelId": 7,
  "prompt": "雨夜，小窗映出室内暖光",
  "ratio": "16:9",
  "resolution": "2K"
}
```

Use the model ID and per-resolution `ratioOptions` returned by the live catalog. Supported models can use `adaptive` or `21:9` ratios and `3K` resolution. Set a fixed `seed` only if `supportsSeed` is true. For video, read `ratioOptions[].durations` and specify `duration` in seconds. Select `videoGenMethod` of `reference` or `keyframe` using `supportsReferenceVideo` and `supportsFirstLastFrame`. Keyframe mode requires one or two connected images in first-frame and last-frame order. `audio` uses a preset voice `modelId`, the speech text in `prompt`, and optional `speedFactor` and `volumeFactor`. `voice_design` uses a voice description in `prompt` and an optional `previewText`.

For a one-off video override, pass `{"mode":"video","modelId":16,"resolution":"480P","ratio":"16:9"}` at the top level. Set `approveReplace:true` when authorized to replace existing media. `aspectRatio` is an alias for `ratio`. With just `{"mode":"video"}`, the CLI reads the node prompt and resolves settings from the node and the canvas's saved Generation Settings panel.

```bash
mangaflow canvas generate cost <nodeId> [canvasId] --data '@request.json'
mangaflow canvas generate start <nodeId> [canvasId] --data '@request.json' --quote-id <quoteId> --confirm-cost <points> --idempotency-key <key>
mangaflow canvas generate show <taskId> [canvasId]
```

When the user asks for the lowest price, run `mangaflow canvas generate cheapest <nodeId> [canvasId] --data '@request.json'` with no `modelId`. Keep the requested ratio, resolution, duration, method and references. The command compares the same output settings using server quotes. Save `recommended.data` and use that request, `recommended.quoteId`, and the approved `recommended.points` with `start`. If saved settings cannot be quoted, read the live catalog and supply the effective output settings explicitly.

The quote binds the node, canvas revision and write epoch to the effective request. Pass the same file to `start` after the user authorizes the points. By default, `resultMode:"replace"` fills the original node and keeps its position and connections. If the node has media, use `approveReplace:true` after the user agrees to overwrite it, then obtain a quote for that request. For a separate result, specify `resultMode:"new_node"`. The new card is placed near the original node and inherits its current incoming connections in order.

For cloud generation, a successful quote confirms pricing. Check `show` or `wait` for delivery and settlement. If the worker reports `CLI_CANVAS_PROVIDER_NOT_CONFIGURED`, keep the task ID and return the charged, refunded and net points. Resume after the deployment has a configured provider. For `AGENT_GENERATION_FAILED` on an older server, inspect the receipt before deciding whether to retry. A catalog entry alone cannot confirm that a provider has accepted work.

## Native image editing

Use `canvas image-tools` and read the `features` array for live constraints, available models and enabled tools. The source and any mask node must point to a saved canvas image resource in object storage. Read a PNG mask through its node ID and verify it matches the source dimensions. Supply `featureId` and the fields required by that feature in `@edit.json`.

| Operation | Settings |
| --- | --- |
| F01 upscale | `resolution` such as `2K`, optional `autoSelectResolution:true`, or the paid `gridSplit` mode below. The source is preserved. |
| F02 expand | Provide `aspectRatio` and a required normalized `canvasTransform`. See the fit calculation below. |
| F03 erase, F06 redraw | F03 needs a `maskNodeId`. F06 needs a `prompt` and accepts an optional `maskNodeId`. |
| F07–F09 character sheets | `targetCharacter` with text, point or the native node binding. |
| F18 angle | `multiAngle` with `azimuth`, `elevation` and `framing`. |
| F19 lighting | `lighting` with `version:1`, `smartEnabled` and the requested light settings. |
| Other native edits | Follow the live `features` entry. Check the feature’s enabled models and dimensions before quoting. |

```bash
mangaflow canvas image-edit cost <nodeId> [canvasId] --data '@edit.json'
mangaflow canvas image-edit start <nodeId> [canvasId] --data '@edit.json' --quote-id <quoteId> --confirm-cost <points> --idempotency-key <key>
mangaflow canvas image-edit show <taskId> [canvasId]
mangaflow canvas image-edit wait <taskId> [canvasId]
```

Set `outputCount` to the number of images needed. It defaults to one, and the feature's live `outputCountRange` defines the allowed values. When generating multiple images, use `resultMode:"new_node"` to keep the source and create a result card for each output. The quote includes `outputCount`, `pointsPerOutput`, and the total.

### Image edit parameters

For a feature with a selectable model, set `modelAlias` to an enabled `models[].alias` from `mangaflow canvas image-tools <canvasId>`, for example `"nano2"` or `"image2"`. The default suggestion is in `defaults.modelAlias`. The fields `modelId` and `model` are invalid for image edits. For a tool with a `fixedModelAlias` such as F02, omit the model field.

Choose a `resolutionOptions[].tier` supported by that feature. `resolution` and `resolutionTier` are aliases. If both are present they must match. Omit both to use the default tier. F07–F09 support 1K, 2K and 4K. F02 supports 1080P, 2K and 4K.

### F07–F09 character selection

Use one of these complete `--data` objects for a quote. Each selection method works with F07, F08 and F09. Replace the example model with one enabled in this workspace. Save one JSON block as `edit.json` and pass it to the cost command above.

**Text.** Describe the character in `targetCharacter.text` using 1–500 characters.

```json
{"featureId":"F07","modelAlias":"nano2","resolution":"1K","targetCharacter":{"type":"text","text":"画面左侧穿红衣的人"}}
```

**Point.** Measure from the top-left of the source image. Divide the horizontal pixel position by the image width and the vertical position by its height. Both coordinates range from 0 to 1.

```json
{"featureId":"F08","modelAlias":"image2","resolutionTier":"1K","targetCharacter":{"type":"point","point":{"x":0.35,"y":0.4}}}
```

**Node binding.** Use this only if the source image node already has the intended character binding. The source node ID goes on the command line. The object takes no `nodeId` or `characterId`.

```json
{"featureId":"F09","modelAlias":"nano2","resolution":"1K","targetCharacter":{"type":"nodeBinding"}}
```

### F02 proportional expansion

`canvasTransform` describes the original image inside the target canvas. Its top-left corner is `(x,y)`. Coordinates and sizes are fractions of the target dimensions. Keep the rectangle inside the canvas and leave at least `minExpansionPixels` on one dimension.

For a fixed aspect ratio, compute `r = (sourceWidth / sourceHeight) / (targetWidth / targetHeight)`. The service checks `width / height = r` within 1% after rounding target pixels. To center the largest fit, set `width = min(1,r)`, `height = min(1,1/r)`, `x = (1-width)/2`, and `y = (1-height)/2`. When the ratios match, shrink both dimensions by the same factor before centering to leave space for expansion.

For a 1440 × 2474 source and a 3:4 target, a centered 2K edit uses the following request.

```json
{"featureId":"F02","aspectRatio":"3:4","resolution":"2K","canvasTransform":{"x":0.111964,"y":0,"width":0.776072,"height":1}}
```

### Paid F01 grid upscale

Check the F01 `gridSplit` capability in `canvas image-tools` for availability and enabled factors. Provide normalized row and column cuts with endpoints at 0 and 1. Choose the cells to upscale using zero-based row and column indices. The service freezes their pixel bounds and target sizes in the quote. If a workflow has already recorded the source SHA-256, provide it as `expectedSourceHash` to verify the source against that snapshot.

```json
{
  "featureId": "F01",
  "resultMode": "new_node",
  "gridSplit": {
    "version": 1,
    "rows": 2,
    "columns": 2,
    "rowCuts": [0, 0.5, 1],
    "columnCuts": [0, 0.5, 1],
    "cells": [{ "row": 0, "column": 0 }, { "row": 1, "column": 1 }],
    "upscaleFactor": 2
  }
}
```

Use the same `image-edit cost`, `start` and `show` commands. The selected cells set the number of outputs, and the upscale factor sets the dimensions of each cell. Omit `resolution` and `autoSelectResolution` in grid mode. On the canvas, the selected results appear as connected image cards in a storyboard frame.

F05 is a separate pixel crop with no generation charge. Use `canvas image-edit crop <nodeId> [canvasId] --data '@crop.json' --idempotency-key <key>` with integer `x`, `y`, `width`, and `height`. `format` defaults to `png`. Read the resulting task with `canvas image-edit show`; successful output is applied to a new image node. New crops use the native editor and may already be complete when the command returns. To stop a pending F05 job submitted to the older queue, use `canvas image-edit cancel <taskId> [canvasId]`. This only affects your own pending crop in that canvas. Completed crops are preserved.

## Verify and recover

- `show` returns the task phase and billing. For `canvas generate`, `succeeded` with `targetNodeId` and `appliedRevision` confirms the writeback. Read that target with `canvas node`. When automatic writeback is blocked, for example by a canvas edit or lock after submission, the completed media can remain a `candidate`. `canvas generate wait` prints the candidate receipt and exits with code 14. Failure, cancellation and timeout still use code 13.
- To save a generation candidate, read the current canvas and pass its revision and write epoch as `expectedRevision` and `expectedWriteEpoch` to `mangaflow canvas generate apply <taskId> <canvasId> --data '@versions.json'`. Applying an existing result is free. Apply follows the quoted result mode. If an in-place write is no longer safe, for example because another result filled the node, the completed media goes to a new connected card. Read the receipt's `targetNodeId` to confirm where it was saved.
- For groups, inspect `outputs` for each card's node ID, status, resource ID and refund status. `partial_success` is terminal. `wait` prints the full receipt and exits with code 13. Read successful output nodes and pass a failed result's node ID to `cost-retry` and `retry` to retry that output on its original card.
- When `wait` loses its connection, the server may still be working. `CLI_TASK_WAIT_INTERRUPTED` (exit 13) includes `details.taskId`, `details.canvasId` and a read-only `details.recoverWith` command such as `mangaflow canvas image-edit show task-1 board-1`. Check that receipt or resume `wait` with the same IDs. Avoid starting another paid task.
- If the network failed during submission and you received no task ID, repeat the exact submission with the original quote and request key. A fresh quote is needed after `CLI_COST_CHANGED`, a version conflict or a changed request.
- Use the matching command group’s `cost-retry <taskId>` and `retry <taskId> --quote-id <quoteId> --confirm-cost <points>` for one terminal failed paid task. Inspect the original charge/refund status first. A native image-edit candidate can also be saved to a new node with `canvas image-edit apply` using the current canvas revision and write epoch.
- For a native image edit started in the web canvas, read the failed node. Pass its node ID to `canvas image-edit cost-retry` and `retry`, or use its native task ID for a single-output failure. The service reads the original parameters and validated media snapshot before quoting. A still-connected failed result card receives the retry output.

Standalone image and video quotes use the current request, the node’s explicitly saved settings, the canvas configuration saved by the web panel, then the server defaults. When switching to a different model, choose resolution and ratio supported by that model. Check `parameterSummary.fieldSources` for `user_request`, `user_override`, `canvas_config`, or `server_default`. If settings change after quoting, read the current canvas and node and get a new quote. After completion read the node and reconcile its generation settings and billing receipt.
