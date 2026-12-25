# Read and edit a canvas

Use `mangaflow capabilities` and check `features.canvas`. Use `canvas projects --search "<name>"` to find the project, `canvas list <canvasProjectId>` to find its canvases, and `canvas show <canvasId>` to verify the intended board. IDs come from the result. `canvas use <canvasId>` binds later commands in the working directory and returns the link at `remote.webUrl`.

A new `canvas project-create --name "<name>"` returns the first board as `canvas.canvasId` and `canvas.webUrl`. The token selects the authorized workspace. If a known canvas is missing, check the workspace with `mangaflow account info` and use the corresponding authorized CLI profile.

When the user requests a project style, check `features.canvasStyleCatalog` and run `mangaflow canvas styles --search "偶像"` (or omit the filter for the full list). Choose the matching preset, then use its ID or exact name, for example `mangaflow canvas project-create --name "舞台日记" --style "韩系高颜值偶像剧风"`. If multiple presets fit, use their returned names to clarify the choice. Verify `project.styleName` in the creation receipt.

## Common operations

- `canvas show [canvasId] [--kind <kind>] [--query <text>]` returns node summaries, visible edges, `revision`, `writeEpoch` and the latest server-saved Generation Settings panel in `generationMediaConfig`. Use `canvas node <nodeId> [canvasId]` to read the node's saved `node.data`, including its generation settings and edits. Both reads use `canvas:read` for the authorized canvas.
- `canvas changes <revision> [canvasId]` reads incremental document changes. If it asks for a full reload, use `canvas show`.
- `canvas script-import [canvasId] --file script.txt` imports a DOCX, UTF-8 text or Markdown script. Use `--preview` or the [selection workflow](canvas-node-operations.md) to inspect parsed episodes. It updates the board's script node and creates or updates episode source nodes. Check the source nodes and edges after import. Use [the worked example](../examples/canvas-run.md) for a checked import.
- `canvas edit [canvasId] --data '@ops.json'` applies one or more graph operations. Keep each batch focused on the requested edit. Check the written fields with `canvas node` or `canvas show`.
- `mangaflow canvas --help` lists management commands. Use `canvas models --type image` or `--type video` for live generation settings. Use the [canvas pipeline guide](canvas-pipeline.md) for paid runs.

## Upload local media

```bash
mangaflow canvas upload CANVAS_ID ./reference.png
mangaflow canvas upload CANVAS_ID ./voice.wav --position 480,120
```

The server validates and places the native image, audio or video node for zero points. Use the returned `nodeId`, `resourceId` and `webUrl` to verify placement. Images support JPEG, PNG, GIF, WebP, BMP and SVG up to 20 MiB, with width and height above 300 pixels. SVG is placed as a rasterized PNG. Audio supports MP3, WAV, M4A, AAC, OGG and FLAC up to 100 MiB. Video uses the existing canvas video upload.

Use the resume command printed after transfer if registration is interrupted. After registration, use `canvas attach-upload CANVAS_ID RESOURCE_ID` to retry placement without sending the file again. Read the latest canvas revision before retrying a stale placement.

## Live prompt editing

For an existing image or video node, check `features.canvasInteractions` in `mangaflow deployment --features`. With CLI 0.1.26 or later, pipe a UTF-8 text producer into `mangaflow canvas prompt <nodeId> [canvasId] --stdin` to show the actual input as it arrives. For a finished draft use `--file prompt.txt`. To apply model settings with it, pass `--config @settings.json` with a valid native `generationConfig` from the model catalog (see below). This edits the node and costs zero points.

The canvas shows its CLI pointer while the command edits a node. With **跟随 CLI 视角** enabled, the node's prompt field shows the live draft and its parameter control displays the selected values. The viewer controls when the parameter menu opens and closes. A viewer who takes over the editor works from their local or saved value.

The first frame captures the board versions. EOF commits the full prompt and settings together. On conflict, inspect the newer node before retrying. For recovery with an explicit idempotency key, reuse the original input and both original version flags. Read back the saved node and share the returned `webUrl`.

## Write and recover

Read `canvas show` immediately before preparing a graph write. Pass its `revision` and `writeEpoch` via `--expected-revision <n> --expected-write-epoch <n>`. For `canvas edit`, the object form also accepts numeric `expectedRevision`, numeric `expectedWriteEpoch` and an optional `summary`. Flags take precedence. Check `--help` if the CLI is older and update it for write-epoch protection.

- `CANVAS_REVISION_CONFLICT` or `CANVAS_WRITE_EPOCH_CONFLICT` means the board changed. Re-read it, inspect the affected nodes, and rebuild the edit against current versions.
- `CANVAS_PIPELINE_LOCKED` means a run holds the canvas. Use `pipeline status [canvasId]` and resume edits when it unlocks.
- `CLI_CANVAS_OPERATION_INVALID` includes `details.validationIssues` with field paths on current builds. Correct the payload and send a new request.
- Delete, disconnect, clear existing media and large edits can require `CLI_CANVAS_APPROVAL_REQUIRED` (exit 12). Show the user affected targets and apply `--approve` after consent. Canvas and project deletion require the exact target in `--confirm-resource-id`.
- Use `--idempotency-key <key>` (8–128 characters from `A-Za-z0-9._:-`). Replay the same key and exact request after an uncertain response. Use a fresh key after a confirmed rejection, a changed approval flag, or any other payload change.
- `CLI_SCOPE_REQUIRED` on a board calls for signing in again with canvas permissions.

When the deployed canvas supports `features.canvasPresence` and the browser is subscribed, graph edits and runs can show a temporary CLI pointer. It can appear in the activity area while the node is loading. Verify material results through CLI readback. Read the [node tool catalog](canvas-tools.md) for the CLI commands and native browser requirements.

## Graph operation reference

`canvas edit --data` takes an array of commands, or an object holding them:

```json
{"operations":[{"command":"node_create","nodeId":"note-1","kind":"text","title":"Note","content":"…"}]}
```

IDs match `^[A-Za-z0-9_:-]{1,128}$`. A new node without a `position` is placed to the right of everything already on the canvas.

| Command | Fields |
|---|---|
| `script_import` | `nodeId`, `text` (≤ 60000 chars); one `source` node per episode under the canvas's 剧本 node, created first when the canvas has none. A canvas keeps one 剧本 node: a `nodeId` it does not have yet lands on the existing one. |
| `node_create` | `nodeId`, `kind`, `title`, `content?`, `prompt?`, `position?`, `generationConfig?` |
| `node_update` | `nodeId`, `title?`, `content?`, `prompt?`, `position?`, `generationConfig?`, text/frame `size:{width,height}`, frame `groupColor`, audio `spokenText`, storyboard-item `duration` (seconds as a string, e.g. `"6"`) |
| `node_copy` | `nodeId`, `newNodeId`, `position?` |
| `node_delete` | `nodeId` |
| `node_clear_media` | `nodeId` (image, video or audio nodes that are not generating) |
| `edge_connect` / `edge_disconnect` | `edgeId`, and `source` + `target` to connect |
| `group` | `nodeId`, `parentId` (a frame) or `null` to ungroup |
| `layout` | `nodeIds` (≤ 50), `columns`, `origin {x,y}`, `gapX`, `gapY` |
| `assets_set` | `nodeId` (asset node), `expand`, `items` (≤ 40: `id`, `type` character/scene/prop, `name`, `prompt`) |
| `storyboards_set` | `nodeId` (storyboard node), `expand`, `generationConfig?`, `items` (≤ 40: `id`, `index`, `title`, `prompt`, `duration` like `6s`, …) |
| `assets_expand` / `storyboards_expand` | `nodeId`; turns saved items into nodes |
| `prompt_references_connect` | `nodeId`; connects the nodes a prompt names with `@` |
| `audio_from_asset` | `nodeId`, `assetNodeId`, `itemId`; makes a voice node from a character |

For image prompt references, use the exact title, for example `参考@导演台 · 主机位-shot-06 的姿态`, or delimit it as `【@导演台 · 主机位-shot-06】`. To select by node ID, use `[@截图:canvas:<referenceNodeId>]` in the prompt. This also works for duplicate titles. Run `prompt_references_connect` with the receiving image node's ID, then check the incoming edge with `canvas show`. A positional label such as `@图1` resolves only if it is an actual node name. You can also use `edge_connect` with the reference image as `source` and the receiving image as `target`.

Prompt connections use the same connection checks as canvas wires. Existing valid connections are reused. If a connection is broken, the command can create a fresh wire and preserve the broken record. A new image reference marks the receiving node's inputs as changed while preserving its current image.

If the quote returns `AGENT_REFERENCE_PENDING`, check that the prompt names the intended node, the incoming edge is present, and the source node has a finished image. Fix the reference before quoting again.

Kinds for `node_create`: `text`, `source`, `script-parser`, `asset`, `storyboard`, `storyboard-item`, `media-image`, `media-video`, `media-audio`, `frame`, `export`, `media-library`, `director-3d`.

`generationConfig` is `{"modelId":<from canvas models>,"aspectRatio":"9:16","resolution":"720P"}` plus `videoDuration` (`"6s"`) and `videoGenMethod` (`reference` or `keyframe`) for video. Only enabled models are accepted, and the server checks ratio, resolution and duration against the model. Commands cannot set media URLs, task IDs or anything billed; the server fills those in.
