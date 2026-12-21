# Script, analysis, versions, library and export nodes

Commands below follow `mangaflow canvas`. Pass a canvas ID or bind it first with `canvas use <canvasId>`. Read `canvas show` for the current revision and write epoch. `deployment --features` and `canvas tools` identify the connected server contract. Browser actions return a request ID and web URL. A signed-in canvas tab runs the native operation. The CLI opens the link if the queue has no active tab. Recover a receipt with `browser-status <requestId> [canvasId]`.

## Scripts

For the native sequence from script to connected source, asset and storyboard nodes, use [canvas node workflows](canvas-node-workflows.md).

1. Run `scripts preview [canvasId] --file script.docx` for the parsed text, numbered episodes, revision and epoch. TXT and Markdown use UTF-8.
2. For selected episodes, send `scripts apply [canvasId] --data @selection.json --idempotency-key <key>`. Copy the chosen objects from the preview into `episodes`, set `expectedRevision` and `expectedWriteEpoch`, and supply the script node as `originNodeId` to connect the resulting source nodes. Read the returned `nodeIds`.
3. For a single import that also creates or updates the script node, use `script-import [canvasId] --file script.docx`. This graph operation supports up to 40 episodes and 60,000 characters. For larger scripts, preview and apply the required episodes to a saved script node.

## Analyze an existing source

Connect the saved source node to its asset or storyboard target. For storyboard analysis, include the connected asset node if needed. Choose `asset` or `storyboard` as the kind.

```bash
mangaflow canvas analysis cost asset <targetNodeId> [canvasId] --data @input.json
mangaflow canvas analysis start asset <targetNodeId> [canvasId] --data @input.json --quote-id <quoteId> --confirm-cost <points> --idempotency-key <key>
mangaflow canvas analysis show asset <taskId> [canvasId]
mangaflow canvas analysis cancel asset <taskId> [canvasId]
```

The input contains `sourceNodeId` and optionally `assetNodeId` for a storyboard. Use the returned task ID and read the target after completion. Analysis uses the native task worker. Its signed quote is independent of the batch pipeline switch.

## Saved asset and storyboard versions

Use `versions list <kind> <nodeId> [canvasId] --page 1` and `versions show <kind> <nodeId> [canvasId] --saved-version 3`. To save the current node, call `versions save <kind> <nodeId> [canvasId] --data @versions.json` with the current `expectedRevision` and `expectedWriteEpoch`. To restore, include `targetVersion`, use `versions restore` and read the node afterwards.

For an asset workbook, get the template URL with `assets template`. Use `assets preview <assetNodeId> [canvasId] --file assets.xlsx` to read the parsed rows. `assets import` with the same arguments appends new names. A replacement requires `--replace --confirm-resource-id <assetNodeId>`. Read the returned applied and skipped counts.

## Library and frames

- `library list [canvasId] --type image --scope canvas` returns saved resource IDs. Other types are `video` and `audio`. Scope `all` searches accessible history. Optional filters are `--page` and `--keyword`. Use `library apply <libraryNodeId> [canvasId] --data @item.json` with `{"id":"<returned id>","type":"image","scope":"canvas"}` to place the selected asset.
- `frame storyboard <frameId> [canvasId] --data @layout.json` converts a group of images using the existing canvas layout. Optional `{"layout":{"rows":1,"columns":2}}` selects a grid. `frame download <frameId> [canvasId]` downloads the native ZIP archive.
- For frame colors, dimensions, voice calibration text and sub-shot duration, see the `node_update` fields in the [graph guide](canvas.md).

For multiple items, pass `{"items":[{"id":"<id>","type":"image"},{"id":"<id>","type":"audio"}],"scope":"all"}` to `library apply` or `library download`. Results follow selection order. Download accepts `sequentialMediaNames:true`. Use `library list --favorite-only`, `--sort asc`, `--created-from` and `--created-before` for filtered history. Timestamps include a timezone. `library favorite --data` accepts a single `{id,type,favorite}` or an `items` list to favorite together. `library delete --data @items.json --confirm-resource-id <canvasId>` deletes the explicitly listed history records.

## Export a connected selection

Use `export files <exportNodeId> [canvasId] --data @options.json`. For example, `{"format":"txt","scope":"connected","fields":["videoPrompt","talk"],"separator":"paragraph"}`. Data formats are `xlsx`, `json` and `txt`. Choose scope `connected`, `segment` with its number, `node` with `nodeId`, or `item` with `nodeId` and zero-based `itemIndex`. TXT also accepts `expandRefs` and separators `line` or `jsonl`. Use `{"format":"zip"}` for connected audio. Read `fileName`, item counts and any failed downloads in the receipt. Files arrive through the browser download manager.

For a cloud Jianying project, connect completed video nodes or storyboards with completed video outputs. Use `canvas export jianying-cost <exportNodeId> [canvasId] --data @options.json`. Use the cloud options from `film tools`, including `subtitles`, `music`, `soundEffects` and `strength`. Submit identical options with `canvas export jianying-start`, the signed quote and approved points. Read the job with `canvas export jianying-show <taskId> [canvasId]`, then download its generated draft using `film tasks download <taskId> --kind draft --output draft.zip`. To change a cut, import that job into the [cloud film editor](film-editing.md).

To obtain a direct download URL for saved canvas data, use `export data [canvasId] --data @options.json`. Pass `format` of `xlsx`, `json` or `txt` and a native scope of `project`, `segment`, `node` or `item`. For an asset table, use `{"format":"xlsx","scope":"node","nodeId":"<assetNodeId>"}`. Share both the returned `url` and `webUrl`.
