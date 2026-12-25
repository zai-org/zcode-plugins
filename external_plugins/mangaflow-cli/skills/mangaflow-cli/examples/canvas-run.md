# Import a script and verify the canvas

This example starts with script import only. Generation is a separate quoted operation. Replace every placeholder with a value read from the same workspace.

```bash
mangaflow capabilities
mangaflow canvas projects --search "雨夜"
mangaflow canvas list <canvasProjectId>
mangaflow canvas show <canvasId>
```

Use the board's `webUrl` if the user wants to watch. Save the actual `revision` and `writeEpoch` from the last command. If the board already has a script, read that node and verify the user wants to update it before importing.

```bash
mangaflow canvas script-import <canvasId> --file './雨夜来客.txt' --expected-revision <revision> --expected-write-epoch <writeEpoch> --idempotency-key <requestKey>
mangaflow canvas show <canvasId> --kind source
mangaflow canvas node <sourceNodeId> <canvasId>
```

Verify the episode count, script content and source node IDs. Check the unfiltered `canvas show` to verify connections to the script node. If the first response is uncertain, follow [graph write recovery](../commands/canvas.md#write-and-recover).

Continue with the [canvas pipeline](../commands/canvas-pipeline.md) only when the user wants the next processing or generation stage. Build the plan from the verified source IDs and confirm the quote through that guide.
