---
name: mangaflow-cli
description: Operate MangaFlow canvases, episodes and the film center through the official CLI. Use for model and point quotes, lowest-cost media generation, automatic editing, timeline and subtitle edits, voice changes and rereads, shot candidates, AI film review, review links and exports.
metadata:
  short-description: Operate MangaFlow from the CLI
  version: "1.32"
---

# MangaFlow CLI

Use `mangaflow` for supported operations. Read state through the CLI and use returned IDs. When a requested action has no CLI command, report the available product entry point. Keep credentials out of output. Structured results go to stdout and progress and errors go to stderr. Prefer UTF-8 files passed as `--data @request.json`.

## Start

When a project supplies a test launcher, use it throughout the run, including for login, quotes and readback. In a MangaFlow checkout with `artifacts/mangaflow-test.cmd`, use that launcher and check its `deployment --features`.

1. Use `mangaflow --version` and `mangaflow auth status`. If authorization is missing or expired, use `mangaflow login web`. Retry an unavailable API before diagnosing it as an authorization problem.
2. Before writing, read `mangaflow capabilities` for supported features and environment defaults. For an older server that returns `CLI_CAPABILITIES_UNSUPPORTED`, check the relevant command and model catalog. Resolve the target in the authorized workspace. Bind it with the matching `use` command or pass the actual ID.
3. Use `mangaflow deployment --features` and `canvas tools` when checking whether a node tool is available on this API. At completion, read back the server-saved result, open its `webUrl` in the signed-in side panel when available, and share the clickable link. In an interactive CLI use `mangaflow canvas open <canvasId>`. Report actual billed, refunded and net points from the receipt.

For a tool marked `canvas-browser`, follow [run and recover a browser tool](commands/canvas-tools.md#run-and-recover-a-browser-tool) before combining it with an upload or another edit.

## Choose the route

Choose the highest-level deployed command that covers the requested outcome. Submit its required input once, keep the request or task ID, and read the result. Asset extraction owns character variants. Episode parsing also performs voice matching. Native generation owns its saved prompts, references and internal jobs. If a pipeline already covers a phase, follow that run through completion. An independently priced next action needs its own authorization.

For a creative request, choose the production route before creating resources. Follow the user's named entry point or continue the requested existing work. With no route specified, use Canvas for a single episode regardless of complexity. For other requests, judge complexity from the deliverables and their dependencies, using Canvas for straightforward work and the project/episode workflow for complex work. Apply the [routing rules](commands/strategy-list.md#默认选路) and load the matching strategy without asking the user to choose the entry point. For a specific tool request, use the operation table directly. Use the user's API and workspace. For Film Center operations, check `mangaflow film config` for the current edition and module settings. Use `mangaflow film tools` for capability discovery on older APIs without module configuration.

For a canvas creative brief, use the [canvas creative strategy](commands/strategy-canvas.md) to decide which decisions need a representative sample and which work can run as a native batch.

| Task | Read |
| --- | --- |
| Run the action behind a canvas node button and continue from its result | [Canvas node workflows](commands/canvas-node-workflows.md) |
| Find a canvas, stream a prompt, edit nodes, import a script or recover a conflict | [Canvas commands](commands/canvas.md) |
| Inspect deployed node tools, build a director scene or upscale a video | [Canvas node tools](commands/canvas-tools.md) |
| Generate an individual image, video or voice, run an image edit or retry a failed output | [Node generation](commands/canvas-generation.md) |
| Upload local media, crop, split a grid, capture frames, trim audio, remove subtitles or shoot a 3D model | [Media tools](commands/canvas-media.md) |
| Preview a script, analyze a source, manage versions and library items, convert frames or export | [Document and export nodes](commands/canvas-node-operations.md) |
| Quote, run or resume a batch canvas pipeline | [Canvas pipeline](commands/canvas-pipeline.md) |
| Automatically cut films, configure subtitles and voices at submission, download finished films or recover a task | [Automatic editing and film center](commands/film-center.md) |
| Edit a saved timeline, subtitle text or timing, timbre or reread, or audition shot candidates | [Editing a film](commands/film-editing.md) |
| Run AI review, inspect issues, comment, create or revoke a review link | [Film review and sharing](commands/film-review.md) |
| Split a manuscript by episode headings, create episodes, find past runs, start, pause, stop, adjust or retry workflow batches, including missing asset images | [Workflow batches](commands/workflow-batch.md) |
| Adapt a novel or run the episode production workflow | [Episode production](commands/episode-production.md) |
| Log in, switch accounts or inspect workspaces | [Account and workspace](commands/account.md) |
| Manage projects or episodes, parse a script and verify voice matching | [Projects and episodes](commands/project-episode.md) |
| Find enabled models, look up points or compare the lowest cost | [Model pricing and budget](commands/generation-spend.md#model-pricing) |
| Manage assets or upload files | [Assets and models](commands/asset-model.md) |
| Generate or select storyboard media, track tasks or export episodes | [Storyboard and tasks](commands/storyboard-task.md) |
| Import, process or schedule project media, manage access or reports | [Project operations](commands/project-workflows.md) |
| Author a new prompt or specify a media edit | [Prompt craft](commands/prompt-craft.md) |

Use `canvas models` for canvas capabilities. For model points, look up `pricing` with `mangaflow model list --project-id <projectId>` or `mangaflow model show <modelId> --type <type> --project-id <projectId>`. An unscoped catalog can have empty `pricing`. Use [model pricing and comparison](commands/generation-spend.md#model-pricing) to resolve the project and get task-specific points, including the lowest quoted cost.

## Before spending or changing shared state

- For paid work, read [model and budget guidance](commands/generation-spend.md). Follow the module's confirmation method. Use the signed quote and exact approved points for quoted tasks, the published rate acceptance for metered tasks, or approved configuration points when a fixed-price command confirms those directly. Keep the request and its key for recovery.
- Verify target IDs and obtain the user's destructive intent before deleting or overwriting their work. Use the operation's confirmation option when required.
- Read back the changed resource, applied node or candidate. If a long task is still running, use its task ref or run ID and [task pacing](commands/task-pacing.md). For systematic work with an agreed local archive, follow [project archiving](commands/project-archive.md).
- Exit `10` calls for a CLI upgrade, `11` for authorization and `12` for confirmation. Exit `13` means the wait did not succeed. Query the original task and follow its recovery details.
