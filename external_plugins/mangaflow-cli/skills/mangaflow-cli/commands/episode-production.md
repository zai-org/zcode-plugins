# Episode production and standalone media

Use this guide after selecting MangaFlow's project → episode → storyboard workflow according to the [routing rules](strategy-list.md#默认选路).

Use the saved episode mode or the server default for new episodes. In reference mode (`generateType:2`), each shot's video uses server-resolved asset references. In image-first mode, quote the image and video separately. See [video-selection.md](video-selection.md) and [storyboard-task.md](storyboard-task.md).

For one-click production or a request to fill an episode’s missing asset images, use the [native workflow batch](workflow-batch.md). For a finished manuscript with episode headings, preview with `workflow script-parse` and save the reviewed episodes with `workflow script-create`. For a single new episode in that batch, save the ready script with `episode create --mode manual --script-file` so the batch performs phase 1.

Pick the native operation for the first missing user deliverable. If a canvas pipeline already includes the requested phases, use that run. For the project/episode entry point, the following are separately callable product operations:

1. **Parse script assets** — `episode create --mode ai` starts extraction, variant handling and automatic character voice matching. Submit the script as written and read back the saved result. An extraction-only request ends here.
2. **Generate the requested asset images** — use the returned assets and their saved prompts. A native image batch accepts a single asset type; group its IDs accordingly. Get the quote and submit each authorized group once. Check saved outputs before confirming assets in the episode workflow.
3. **Parse storyboards** — `episode confirm-assets` starts storyboard inference (priced by `episode analysis-cost --phase storyboard`).
4. **Generate videos** — per shot, `storyboard cost` → `storyboard generate`, following the episode's `generateType`.

A script already written for one episode can start at stage 1. For a novel or script that needs adaptation, synopsis, characters or multi-episode planning, use the [novel workflow](project-episode.md) first and use the resulting episode scripts.

For command syntax and recovery, read [project-episode.md](project-episode.md) for analysis and voice matching, [asset-model.md](asset-model.md) for explicit models and asset image completion, and [storyboard-task.md](storyboard-task.md) for prompt preservation, reference binding, task tracking and candidate selection. The [worked episode example](../examples/full-pipeline.md) follows the same sequence.

## Agent-authored media inside an episode

Route by intent, not by artifact count:

- **Narrative or control-driven work** (story continuity, per-shot framing, voice, storyboards) → the episode production sequence above.
- **Material work** — for images, clips or repeated edits requested inside an episode, author and iterate on the prompt with [prompt craft](prompt-craft.md). Quote the configured result, generate it and show the candidate.

For media the user wants saved inside an episode, generate through an empty storyboard slot (`storyboard create` then its cost/generate flow). Each candidate and edit appends to that shot's visible history. For repeated edits against one source, pass `referenceResourceIds` and append to the same slot. When the user asks you to author an original prompt in a new slot, pass that prompt explicitly. Apply [generation-spend.md](generation-spend.md) before running it.

Deliver the saved result and link at the requested level: an asset list for extraction, candidate previews for selection, or the episode result for a complete run. Read individual history when the user needs a comparison, a replacement or recovery.
