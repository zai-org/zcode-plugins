# Canvas node tools

Use this guide when the user asks to call a node's native tool. Read the canvas with `mangaflow canvas show <canvasId>` and use the resulting node IDs, revision and write epoch. Pass UTF-8 JSON as `--data '@request.json'`.

## Check the environment

- `mangaflow deployment` reads the selected API's public compatibility and release metadata. Add `--features` for the authenticated feature flags. A locally installed CLI version alone does not confirm the server deployment.
- `mangaflow canvas tools` lists the connected server's tool contract, commands, pricing and execution modes. An explicit canvas ID or a saved binding opens the catalog for that canvas. If an older server returns `canvas_selection_needed`, use a listed `toolsCommand` or use `listCommand` to see other canvases in the project. Contract 2 marks native browser actions with `canvas-browser`. Check configuration, model availability and task completion through the specific operation.
- `mangaflow canvas image-tools <canvasId>` reads the native image feature catalog. It returns current feature-specific controls and limits. Use [node generation](canvas-generation.md) to submit, quote, retry and read the applied image.
- Use [canvas pipeline](canvas-pipeline.md) for quoted asset-image and storyboard-video batch runs when enabled. For subtitle removal and director import/capture use [media tools](canvas-media.md). For versions, library, frames and exports use [document operations](canvas-node-operations.md).

## Run and recover a browser tool

1. Run `canvas open <canvasId>`. Use a browser signed in to the same account as the CLI. Wait for the target canvas to load. After an upload or graph edit, read the saved target with `canvas node <nodeId> <canvasId>` and check that the same node appears in the open canvas.
2. Submit the native tool with an idempotency key. Use one mutating browser command at a time on the same canvas. Keep the receipt's request ID and wait for its terminal state before running the next operation.
3. On an interrupted call, run the printed `resumeArgs` or `canvas browser-status <requestId> <canvasId>` on the same API and workspace. For `queued`, bring the signed-in target canvas to the foreground. For `running`, poll the original request.
4. For `failed` or `expired`, read the affected node, scene or downloaded file before retrying. If the edit is already saved, return the saved result. If the expected output is absent, reload the target canvas, re-read its latest state and submit once with a fresh key. On a lock conflict, wait for the current workflow to unlock the canvas first.
5. On success, verify the resulting node IDs and saved state, or verify the file named in a browser download receipt. Return the authoritative `webUrl`.

## 3D director

Create or identify a `director-3d` node with [graph commands](canvas.md). For a deterministic layout or white model, use `mangaflow canvas director layout <nodeId> <canvasId> --data '@layout.json' --idempotency-key <key>`. A successful response has `application:applied` and the immutable scene reference. Use the actual versions from the current read, not the example numbers.

```json
{
  "expectedRevision": 12,
  "expectedWriteEpoch": 3,
  "layout": {
    "aspectRatio": "16:9",
    "backgroundColor": "#151519",
    "objects": [
      {
        "name": "白模人物",
        "kind": "character",
        "bodyType": "mannequin",
        "color": "#E6E6E6",
        "transform": { "position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1] }
      }
    ],
    "cameras": [
      { "name": "主机位", "position": [3, 2, 4], "target": [0, 1, 0], "fov": 42 }
    ]
  }
}
```

Objects are `character` or `prop`. Rotation is in radians. Scenes require 1–32 objects and 1–4 cameras. For props use `geometryType` such as `box` or `sphere`. The native compiler validates transforms and the scene document. `mangaflow canvas director models <canvasId>` lists public 3D assets, and `mangaflow canvas director scene <sceneId> <canvasId> --revision <n>` reads a saved scene version.

For full-fidelity editing, read the original scene revision, modify its returned `document`, then pass `{"document":<native document>,"expectedRevision":<canvas revision>,"expectedWriteEpoch":<epoch>,"replace":true}` to `director layout` after confirming replacement with the user. Choose either `document` or `layout`. The native scene document supports up to 200 objects and 20 cameras, camera focus targets, existing model assets, character rigs, crowds, scene settings and viewport guides. For a local character or crowd pose change, use `canvas media director-pose`. For multi-camera capture and output pixel sizes, see [media tools](canvas-media.md).

For native AI layout, send `{"requestId":"<UUID>","prompt":"<editable scene description>"}` to `mangaflow canvas director generate <nodeId> <canvasId> --data '@generate.json'`. Query `mangaflow canvas director status <nodeId> <requestId> <canvasId>`. When it succeeds, pass current `expectedRevision` and `expectedWriteEpoch` to `mangaflow canvas director apply <nodeId> <requestId> <canvasId> --data '@apply.json'`. An unapplied result is a candidate. For an existing scene, confirm the replacement with the user, then include `replace:true` and use a fresh operation key. On conflict, re-read the node before preparing a new request.

## Video upscale

Use a saved video node. Supported resolution values are `720P`, `1080P`, `2K` and `4K`, and style values are `REAL` and `MANGA`. Write e.g. `{"resolution":"1080P","styleType":"REAL"}` to `hd.json`.

```bash
mangaflow canvas video-hd cost <sourceNodeId> <canvasId> --data '@hd.json'
mangaflow canvas video-hd start <sourceNodeId> <canvasId> --data '@hd.json' --quote-id <quoteId> --confirm-cost <points> --idempotency-key <key>
mangaflow canvas video-hd wait <taskId> <canvasId> --timeout 1800
mangaflow canvas video-hd show <taskId> <canvasId>
```

Show the quote and obtain the required authorization before submission. The quote binds the canvas versions, source, resolution and style. Save the task ID and output node ID. Reuse the exact request and its key after an uncertain response, or re-read and re-quote after a confirmed conflict. A successful provider status can precede canvas application. Wait for the application receipt, then read the resulting node with `mangaflow canvas node`.

## Confirm synchronization and present the result

For task-based work, report the canvas application state and `billing.chargedPoints`, `billing.refundedPoints` and `billing.netPoints` from the final receipt. If refunds or billing are pending, state that explicitly. Use the returned `webUrl` in the signed-in side panel and include it as a clickable link in the result. In a terminal, `mangaflow canvas open <canvasId>` opens that link. The browser and CLI read the same saved canvas.
