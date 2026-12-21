# Film review, share links and comments

Run `mangaflow film config review` for the deployed review options and platform point rates. On older APIs without `film config`, check the server edition with `mangaflow film tools` and read rates with `mangaflow film review pricing`. Use the saved editor document and revision to review an edit, or the completed MP4 artifact to review the original film.

## Cloud editor

Read the saved document and its current `revision`. Start a new review of that revision with the same input file for the pricing confirmation and submission.

```json
{"revision": 12}
```

```bash
mangaflow film review cost <documentId> --data '@review.json'
mangaflow film review start <documentId> --data '@review.json' --quote-id <quoteId> --accept-metered --request-id <uuid>
mangaflow film review wait <taskId>
```

The quote binds the document revision and native Token rates. Input, cached input and output use the rates in the returned pricing details. Actual calls determine the final points. Failed attempts may also report billable use. Get the user's approval for these terms before sending `--accept-metered`. Review supports clips up to five minutes. Use `film review latest <documentId>` to recover a task ID and `film review show <taskId>` to read status, evidence and `billing.points` with settlement status. The review worker prepares the saved edit and analyzes it on the server.

For a failed task where `canRetry` is true, obtain `film review retry-cost <taskId>` and use `film review retry <taskId> --quote-id <quoteId> --accept-metered --request-id <uuid>`. A retry uses the original review source and rates. For a new run on a different saved revision, submit a new document quote.

Use `film review show <taskId> --issue-status pending` to list pending issues. Use `film review issue <taskId> <issueId> --data '@issue.json'` to update one issue. Set `status` to `pending`, `confirmed` or `ignored`. When updating `description` or `suggestion`, send the original `expectedDescription` or `expectedSuggestion` for that field to detect concurrent edits.

After saving a repair, use `film review issue <taskId> <issueId> --repair-receipt <requestId>` with the request ID from the save. You can include `--data '@issue.json'` to update the issue in the same request. The server verifies that your receipt records a changed revision of the same editor document after the reviewed revision. The issue returns the newest linked `repairReceipt`. Status and human notes change when you supply those fields. Use `film review receipt <documentId> <requestId>` to look up a receipt during its retention window. Start a fresh review of the saved revision to verify the repair.

## Original MP4 review

Use `film tasks show JOB` to find the completed MP4's `artifactId`.

```bash
mangaflow film review artifact latest JOB ARTIFACT
mangaflow film review artifact cost JOB ARTIFACT
mangaflow film review artifact start JOB ARTIFACT --quote-id QUOTE --accept-metered
```

The quote freezes the artifact and its timeline identity. Confirm the published Token rates before starting. To restart a failed original-film review, pass the same `--data '{"restartOfTaskId":"TASK"}'` to cost and start. Use the same review wait, show, issue and retry commands as for an editor review.

### Cloud share and comment

- List or manage links with `film share list <jobId>` and `film share members <jobId>`. Create a link with `film share create <jobId> --data '@share.json'`. Supply `documentId` for a live editor share or the relevant `artifactId` or `exportId` for a frozen render. Include `permission` (`view`, `comment`, `edit`), `mode` (`link` or `member`), `memberIds` (empty for link mode), and `expiresAt` (an ISO 8601 timestamp within the next 30 days or explicit `null` for a long-lived link). Follow the service's supported permission and source combinations.
- Use `film share update <shareId> --data '@share-update.json'` with `expectedVersion` and the full settings. To revoke, use `film share revoke <shareId> --data '@share-version.json'` with `expectedVersion`. Inspect an existing link with `film share resolve --data '@token.json'` holding `{"token":"<link token>"}`.
- Use `film comment list <documentId>` and `film comment replies <documentId> <commentId>`. `film comment create <documentId> --data '@comment.json'` accepts `text`, optional native `anchor` and `attachmentIds`. Use the returned `id` as `commentId` when replying, updating or deleting a root comment. Add a response with `film comment reply <documentId> <commentId> --data '@reply.json'`. For `reply-update` and `reply-delete`, include the reply's returned `id` as `replyId` in the input. Pass the share token using `shareToken` in the JSON file for access through a link. The server checks the document, link grant and posting identity.

For share and comment writes, `--request-id` accepts any locally generated UUID v4, for example one from `crypto.randomUUID()`. The CLI creates one when the option is omitted. To recover a write with an uncertain result, reuse the same ID and input.

Attach a JPG, PNG or WebP image of up to 10 MB with `film comment upload DOC IMAGE`. Add the returned `attachment.id` to the comment or reply's `attachmentIds`. For share-bound comments, pass the same `--data @scope.json` containing `shareToken` for the upload and the posting command. If verification is interrupted, use the `film comment upload-complete` command printed after transfer with the same share scope.

Create or distribute a review link and post comments only for an explicitly authorized audience and action. Read-only link holders use the review page for playback. Comment or editor access is determined by the link grant and the viewer's identity.
