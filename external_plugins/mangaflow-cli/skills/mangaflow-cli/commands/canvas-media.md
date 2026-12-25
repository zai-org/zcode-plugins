# Operate on saved media nodes

Read the canvas and node first. The commands under `canvas media` use the original source node. Browser-rendered operations run in a signed-in tab for that canvas. Read the returned node IDs and share the canvas link. Crop, split, frame capture, audio trim, model import and director capture cost zero points.

## Place local media

Use `mangaflow canvas upload <canvasId> "<file>" --position 480,120` to upload an image, audio track or video into its native node. Position is optional. Use the returned `nodeId` to crop the image, trim the recording or capture a video frame. Open the returned `webUrl` to show the result.

If interrupted after transfer, use the registration command printed on stderr with the same canvas and resource IDs. For an image or audio file this is `canvas upload-complete <canvasId> <resourceId>`. For video it is `film auto-edit upload-canvas-complete <canvasId> <resourceId>`. After registration use `canvas attach-upload <canvasId> <resourceId>` to recover the saved node.

For upload followed by browser editing, read the uploaded node and wait for it to appear in the signed-in canvas before sending the next command. For trimming, check the saved duration first, submit the desired interval, then read the same audio node again and verify its new duration. Read [browser tool recovery](canvas-tools.md#run-and-recover-a-browser-tool) if the CLI loses the receipt or the browser is behind.

## Edit a saved node

| Command after `mangaflow canvas media` | Input | Result |
| --- | --- | --- |
| `crop <nodeId> [canvasId] --data @crop.json` | `{"x":10,"y":10,"width":80,"height":80}` in percentages of the source image. Optional `ratio` is `original`, `1:1`, `4:3`, `3:4`, `16:9` or `9:16`. | New cropped image node |
| `grid-split <nodeId> [canvasId] --data @grid.json` | `{"rows":2,"columns":3}`; each axis supports 1–5 cells. Optional `rowCuts` and `columnCuts` run from 0 to 1. To choose cells, pass `"cells":[{"row":0,"column":1}]` with zero-based indices. | Storyboard group and individual image nodes |
| `frame <nodeId> [canvasId] --data @frame.json` | `{"mode":"current","seconds":1.5}`. Omit seconds to use playback position. `first` and `last` accept no timestamp. | New image node |
| `trim <nodeId> [canvasId] --data @trim.json` | `{"startSeconds":1.25,"endSeconds":4.5}`, both within the original audio and at least 0.1 seconds apart | Replaces the source audio with the selected interval |
| `director-import <nodeId> [canvasId] --file model.glb --add-to-scene` | GLB, FBX or OBJ up to 100 MB. Omit `--add-to-scene` to keep the model in the scene's model library. To recover a request, reuse the printed `--upload-id` with the same request key. | Imported model ID in the saved scene |
| `director-capture <nodeId> [canvasId] --data @capture.json` | `{"cameraIds":["cam-a","cam-b"],"preset":"current","aspectRatio":"9:16"}`. Use `cameraId` for one camera or omit both to use the current view. Choose `current`, `four` or `twelve` views per camera. Optional `includeLabels` controls capture labels. | Capture IDs, applied node IDs, actual aspect ratios and pixel dimensions |
| `director-pose <nodeId> [canvasId] --data @pose.json` | `{"objectId":"character-1","preset":"walk","controls":{"head.yaw":15}}`. Use `crowdId` for a group. Read character IDs from the saved scene. | Updates the original character or group and returns the resulting rigs |

Use `canvas media crop` for the original editor's percentage coordinates. For source-pixel coordinates, check `canvas tools` for `image-crop-pixels`, then use `canvas image-edit crop` with a saved resource ID when enabled. If the server reports `AGENT_DISABLED`, convert the rectangle to percentages using the source dimensions and use `canvas media crop`.

For director AI generation with a reference image, `canvas director generate` accepts `{"requestId":"<UUID>","referenceImageUrl":"<uploaded HTTPS image>"}` and an optional `prompt`. Read the generation receipt and apply the candidate as described in [director commands](canvas-tools.md).

Native capture ratios are `auto`, `1:1`, `2:1`, `3:4`, `4:3`, `16:9`, `21:9`, and `9:16`. The renderer determines the PNG size, for example 1280 × 2276 for `9:16`. Omit `aspectRatio` to use the scene's saved setting. A list can contain up to 20 distinct camera IDs.

The 20 native pose presets are `stand`, `t-pose`, `walk`, `run`, `sit`, `crouch`, `kneel-one`, `kneel-two`, `hands-on-hips`, `lean`, `bow`, `think`, `fight`, `kick`, `throw`, `push`, `wave`, `reach`, `cross-arms`, and `phone`. Joint overrides use the panel's −90 to 90 degree range. Body, torso and head accept `pitch/yaw/roll`; left/right shoulders and hips accept `pitch/spread/twist`; elbows and knees accept `bend`.

## Canvas video subtitle removal

Use `{"eraseType":"standard"}` for automatic removal. For region removal use `{"eraseType":"pro","coordinate":[{"x":20,"y":800,"width":700,"height":90}]}`; provide 1–20 rectangles in the source video's pixel coordinates.

```bash
mangaflow canvas media subtitle cost <nodeId> <canvasId> --data @erase.json
mangaflow canvas media subtitle start <nodeId> <canvasId> --data @erase.json --quote-id <id> --confirm-cost <points> --idempotency-key <key>
mangaflow canvas media subtitle wait <taskId> <canvasId> --timeout 1800
mangaflow canvas media subtitle show <taskId> <canvasId>
```

Use the quoted amount and the user's authorization. The source video remains in place. The new video node appears while processing. On completion read the application status and billing receipt, including any pending refund, then read the resulting node. An open browser tab is optional for this server-side workflow.
