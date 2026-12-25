# Assets, uploads, and models

```bash
mangaflow asset upload ./reference.png --mime-type image/png [--project-id <id>]
mangaflow upload show <uploadId>
mangaflow upload complete <uploadId> [--project-id <id>] [--chapter-id <id>]
mangaflow asset list [projectId] [--type character|scene|prop]
mangaflow asset create [projectId] --data @asset.json
mangaflow asset show <assetId> [projectId] --type character|scene|prop
mangaflow asset update <assetId> [projectId] --type character|scene|prop --data @patch.json
mangaflow asset delete <assetId> [projectId] --type character|scene|prop --yes
mangaflow asset image-cost <assetId> [projectId] --type character|scene|prop --data @image.json
mangaflow asset image-generate <assetId> [projectId] --type character|scene|prop --data @image.json --quote-id <id> --confirm-cost <points> [--wait]
mangaflow asset batch-image-cost [projectId] --data @asset-images.json
mangaflow asset batch-image-generate [projectId] --data @asset-images.json --quote-id <id> --confirm-cost <points> [--wait]
mangaflow asset cost [projectId] --data @asset-generation.json
mangaflow asset generate [projectId] --data @asset-generation.json --confirm-cost <points>
mangaflow asset history <assetId> [projectId] --type character|scene|prop
mangaflow asset finalize <assetId> [projectId] --type character|scene|prop --resource-id <id>

mangaflow model list [--type image|video] [--query nano] [--project-id <id>]
mangaflow model show <modelId> --type image|video [--project-id <id>]
```

Upload returns a stable `uploadId`, `resourceId`, byte count, SHA-256, MIME type, and absolute local source path. If the object upload succeeds but completion is interrupted, use `upload show` and then `upload complete`; an expired session must be restarted from `asset upload`. Pass the returned `resourceId` to asset creation; do not substitute an arbitrary remote URL. Model search is fuzzy, but generation must use a unique exact model ID. If the same numeric ID exists for image and video models, specify `--type`.

`model list` marks each listed type's server default with `isDefault:true` and summarises the defaults under `defaults` (`null` when this server does not offer that model). Resolve models by the public `modelName` from this output, and use the numeric ID with its type if multiple offers share a name. Read both from the current deployment. For reference points, pass the real project ID and read `pricing` as described in [model pricing](generation-spend.md#model-pricing).

For `happyhorse-1-0`, video references use the HappyHorse video-edit API in reference mode: exactly one MP4/MOV video (3–60 seconds, up to 100 MB), at most five reference images, and no reference audio. Read `schema.paramRequirements.video` for the video requirements. Without video input, the existing image-reference path still supports up to nine images. Do not switch an episode's generation mode to fit this input. Editing output follows the input video's aspect ratio and duration, capped at 15 seconds; manual ratio and duration settings do not control this API. Quotes and debits include verified input and output video seconds at the existing HappyHorse tariff. Obtain the normal signed quote and cost confirmation before generation; do not submit provider-only `media` or model names through the CLI.

## Character variants require their base image

Character variant quotes and generation automatically include the character's successful base image as the first reference. Generate and finish the base before quoting variants; an unrelated uploaded image cannot replace it. Use a model that supports the final image-to-image reference count. Quotes include the automatic base reference, and changing or removing that reference requires a fresh quote. Each variant refers directly to the base, rather than to another outfit.

## Choose an asset image model explicitly

Every `asset image-*`, `asset batch-image-*`, `asset cost`, and `asset generate` request must contain an explicit, positive string `modelId`. It is never safe to omit it, infer it from an asset, or fill it with `"1"`. Some legacy web/project flows use image model ID `1` as a default; it can be used here only when `episode show <chapterId>` reports `imageModelId: 1` or the user explicitly selected that exact model.

For an episode asset, first run `mangaflow episode show <chapterId>` and use its saved `imageModelId`. Confirm the model with `mangaflow model show <modelId> --type image --project-id <projectId>` before quoting. If the episode has no saved image model, run `mangaflow model list --type image --project-id <projectId>` and resolve the model with the user. If the user requests the cheapest compatible model, compare quotes with explicit model IDs as described in [model choice](generation-spend.md#model-choice), then confirm the selected quote before generation.

Use the explicit image commands for new workflows. `image-cost`/`image-generate` target exactly one asset; `batch-image-cost`/`batch-image-generate` accept one type and a non-empty `items` array. The older `asset cost/generate` commands remain compatibility aliases for the batch contract. Every generate command requires a valid signed quote and the exact accepted points; pass the quote returned by the preceding cost command. The quote includes explicit `referenceResourceIds`, valid project assets resolved from prompt `@` references, visual generation settings, and model/resolution inputs; a changed input or price is rejected before creating tasks.

Asset generation creates image candidates. The first successful image can become the current asset image; later candidates may remain unselected. After a task succeeds, use `asset history` to read the candidate list and `isCurrent` marker, then use `asset finalize` if the successful candidate is not current. Preserve `previousResourceId` or the returned recovery command. Arbitrary URLs and resources from another asset are rejected.

### Asset image default ratios

When the user has not explicitly selected a ratio, write the following value into the request before running the cost command:

| Asset type | Default ratio |
|---|---|
| `character` | `9:16` |
| `scene` | `16:9` |
| `prop` | `16:9` |

These are asset-image defaults. Do not derive them from the project's storyboard ratio and do not apply them to storyboard image/video generation. A user-specified ratio overrides the type default. The single-item cost and generate request must contain the same ratio; every item in a same-type batch must keep the ratio reviewed in that batch quote. Preserve it on an idempotent retry. If the selected model rejects the ratio, stop and report the incompatibility instead of silently changing orientation or choosing another ratio.

## Fill an episode's missing asset images before storyboard generation

Start with `mangaflow episode show <chapterId>`. Flatten `assets.characters` as type `character`, `assets.scenes` as type `scene`, and `assets.actionTools` as type `prop`. Select only records whose `image` is empty. Do not submit `episode confirm-assets` while any record has `status:1`; wait for its existing media task and read the episode again.

For one asset, use an image request without `type` or `assetId` because those are command arguments:

```json
{
  "modelId": "<image-model-id>",
  "chapterId": "<chapterId>",
  "prompt": "<asset-prompt>",
  "ratio": "9:16",
  "resolution": "<resolution>"
}
```

The example above is for a `character`. Use `"ratio":"16:9"` for a `scene` or `prop` unless the user explicitly chose another supported ratio.

Run `asset image-cost`, show the points, obtain approval, then run `asset image-generate` with the unchanged file, returned `--quote-id`, and exact `--confirm-cost`. Use `--wait`; a successful command includes `completedTask.status:"succeeded"`. Preserve the quote ID and idempotency key until the outcome is known so a retry sends an identical write request.

For multiple missing assets, create one request file per non-empty type group. Use the episode's configured image model ID or an exact compatible ID returned by `model list/show`, and preserve each asset's UUID, prompt, ratio, resolution, and applicable character generation settings:

```json
{
  "type": "character",
  "modelId": "<image-model-id>",
  "chapterId": "<chapterId>",
  "items": [
    {
      "assetId": "<character-uuid>",
      "prompt": "<asset-prompt>",
      "ratio": "9:16",
      "resolution": "<resolution>"
    }
  ]
}
```

For every group, run `asset batch-image-cost` first. Present the per-group and aggregate points to the user and obtain approval before any submission. Batch image generation is explicit opt-in: the presence of multiple missing assets does not itself authorize spending. After approval, run `asset batch-image-generate --wait` with the same unchanged files, each returned `--quote-id`, and exact group totals. Require every returned `completedTasks[]` entry to have `status:"succeeded"`; otherwise stop without confirming assets. Preserve each submission's quote ID and idempotency key until its outcome is known. Run `asset history` for each asset and `asset finalize` when the successful candidate is not current.

Finally, re-run `episode show`. Proceed to `episode confirm-assets` only when every record in `assets.characters`, `assets.scenes`, and `assets.actionTools` has a non-empty `image` and none has `status:1`. A completed media task alone is insufficient evidence because a successful candidate may still need final selection.

Image readiness and character voice matching are separate readback checks. `voiceMatching.status:"partial"` does not mean an image task failed and must not trigger image regeneration. Preserve characters that already have both `audioName` and `audioUrl`; only use `asset update --type character` for a listed unmatched/incomplete character after the user explicitly selects a `project config` voice. Verify the saved pair by reading the episode again.

`asset update` is a partial metadata patch and preserves the current image when it is omitted. `asset delete` is destructive and requires both `--yes` and the exact asset ID sent through the server confirmation header. Do not treat delete as hide or claim that it is recoverable.

## Independent tool records (CLI 0.1.3+)

```bash
mangaflow digital-human list [--page 1] [--limit 20]
mangaflow digital-human show <taskId>
mangaflow commentary list [--page 1] [--limit 20]
mangaflow commentary show <taskId>
```

Commentary records include both short-drama commentary and refined-cut tasks; inspect `functionName` rather than guessing from the title. These commands are read-only recovery/diagnostic surfaces. Creating, retrying, or deleting independent-tool tasks is deliberately not exposed until their resource-ID input, signed quote, charged/refunded points, retryability, and stable error fields are unified.

## Upload integrity and recovery

`asset upload` sends exactly the headers returned by the server (plus Content-Length). Do not add `x-tos-meta-sha256` to the presigned PUT: this SDK signs only the host header. Completion validates the object size and streams its actual bytes to verify SHA-256; client-declared object metadata is not accepted as proof. This adds one storage read during completion.

After a PUT failure, retain the uploadId and storage error. Use `upload show` with the same API environment, account and workspace. `CLI_UPLOAD_NOT_FOUND` means the session is not visible in that context; it does not establish a bucket permission problem. Do not create an asset until upload completion returns a valid resourceId.
