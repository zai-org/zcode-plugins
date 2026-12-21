# Single generation and explicit batches

Default to one storyboard at a time:

```bash
mangaflow storyboard show shot_id
mangaflow model show model_id --type image
mangaflow storyboard cost shot_id --data @generation.json
mangaflow storyboard generate shot_id --data @generation.json --quote-id quote_id --confirm-cost <quoted-points> --wait
```

If waiting times out or fails locally, resume with `mangaflow task show media:task_id`; generation success creates a candidate and does not prove that it became the webpage's current final.

Use the following batch form only when the user explicitly requests batch image generation. Every item must use `"mediaType":"image"`; batch video requests are rejected in this project scope.

`batch.json`:

```json
{
  "items": [
    {
      "shotId": "shot_1",
      "mediaType": "image",
      "modelId": "12",
      "aspectRatio": "16:9",
      "resolution": "1K"
    },
    {
      "shotId": "shot_2",
      "mediaType": "image",
      "modelId": "12",
      "aspectRatio": "16:9",
      "resolution": "1K"
    }
  ]
}
```

```bash
mangaflow storyboard batch-cost chapter_id --data @batch.json
mangaflow storyboard batch-generate chapter_id --data @batch.json --quote-id quote_id --confirm-cost <quoted-points> --wait
```

Before the second command, compare the quote to the same ordered shot ID set in `batch.json`. Do not add other chapter shots implicitly.
