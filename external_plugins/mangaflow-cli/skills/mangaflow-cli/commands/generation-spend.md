# Generation choices and point budget

Read this for model prices, cheapest-model requests or paid operations. Keep the same account, workspace, API base URL and profile from lookup through recovery. Use public model capabilities and platform points in the answer. A price lookup or comparison does not authorize submission.

## Interaction mode and budget

Read the nearest `.mangaflow-preferences.json` (searched from the working directory upward, same convention as `.mangaflow.json`):

```json
{ "interactionMode": "one-shot", "pointBudget": 200, "projectArchive": true, "longTaskWatch": true }
```

- Use the saved interaction mode. When the user already requests stage-by-stage review or authorizes the declared batch, use that mode. Ask once if the intended authorization is unclear. Store the preference when asked to remember it.
- In blocking mode, obtain approval for the exact cost and scope before sending each paid stage. Group character, scene and prop images into their respective reviewed batches when available.
- In one-shot mode, act within the user's approved scope and ceiling. Confirm each stage using its billing mode and report cumulative spend.
- When the user sets a hard point limit, count outstanding jobs until their final receipts arrive. For an `actual_usage` quote, check whether the service enforces a per-task maximum within the remaining budget. If only token rates are available, return the quote and continue with the fixed-price or free work.
- Estimate the total from available server quotes. State what remains unpriced. Track charged and pending points, warn at 80% of an agreed budget, and obtain renewed authorization before a stage would exceed it.

## Model pricing

Use `mangaflow canvas models` for enabled canvas models and their capabilities. For points, resolve the authorized project and pass its ID on each catalog lookup. For a workflow project, use its `projectId`, available from `mangaflow episode show <chapterId>` when starting with an episode. For a canvas, read `runtimeProjectId` from `mangaflow canvas show <canvasId>`. A `canvasId` and a canvas project URL's ID identify different resources from the runtime project.

```bash
mangaflow model list --project-id <projectId>
mangaflow model show <modelId> --type video --project-id <projectId>
```

Use `--type image` for an image model. Read the JSON `pricing` field. The image entry can include points for a default size and ratio. Video entries can include duration tiers such as `3s` with their points and size. Label these as reference points and show their settings. If `pricing` is empty, verify the project scope. Omitting `--project-id` can pick up a project from local directory context even after switching canvases. An empty object means this response has no reference points. If the user only asks which models are enabled, an unscoped catalog is enough.

Use a task-specific server quote for exact pre-submit points. Keep the requested ratio, resolution, duration, generation method and references. Use `mangaflow canvas generate cost` for a selected canvas model, `mangaflow storyboard cost` for the episode's configured model, and `mangaflow asset image-cost` for an asset image with an explicit model. For Film Center module options and billing rules, read [Film Center configuration and billing](film-center.md). The task receipt gives the actual charge, refund and net points.

## Model choice

Use the user's pinned model or the project's saved compatible configuration when applicable. When the choice is open, compare the live compatible models by capabilities, settings and quoted points. The user can accept a recommendation when confirming the cost.

When the user asks for the cheapest model, compare the same output settings and references across available models even if a default is saved. Omit `modelId` in the two comparison commands.

```bash
mangaflow canvas generate cheapest <nodeId> [canvasId] --data @request.json
mangaflow storyboard cheapest <shotId> --data @request.json
```

Use the returned `recommended` model and its resolved settings. Report the lowest verified points for those settings and mention any `unquotedModelIds` that could not be priced. `recommended: null` means the service could not verify a lowest price. If omitted default settings block comparison, read the saved settings and supply the effective values explicitly. Preserve the user's requested output.

- **Canvas.** Preserve the node's saved connections and `useConnectedReferences` setting for the comparison. Save `recommended.data` as the generation input. Use `recommended.quoteId` and the exact accepted `recommended.points` with `canvas generate start`. Requote after expiry, reauthorization, or a change to the canvas version or quoted request.
- **Storyboard.** The comparison returns no signed quote. If the recommendation differs from the episode's configured model, get authorization for that change. Use the normal `storyboard cost` flow with the chosen model and exact settings before `storyboard generate`. A comparison request by itself leaves the episode settings alone.
- **Asset image.** Get `asset image-cost` quotes for the relevant compatible models using the same input except for the explicit `modelId`. Check that each quote resolves to the same settings and references, including any automatic base image. Submit using the chosen model's matching quote after approval. See [asset model selection](asset-model.md#choose-an-asset-image-model-explicitly) for episode settings and references.

For one-click canvas generation and episode creation, let the server resolve omitted settings. Verify the resulting configuration in the one-click quote or the created episode. See [one-click generation defaults](canvas-pipeline.md#one-click-generation-defaults) and [episode video modes and model selection](video-selection.md).
