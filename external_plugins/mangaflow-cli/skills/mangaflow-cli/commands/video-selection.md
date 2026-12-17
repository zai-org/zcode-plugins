# Video mode, model selection, and points

## Prefer reference-to-video

New episodes take the server's default mode (`capabilities` → `defaults.workflow.generateType`), reference-to-video (`generateType:2`, 参考生视频/多参生视频) on current deployments. Do not set a mode unless the user asks for a different one. Generate directly from the server-resolved reference assets without creating a preliminary storyboard image. Asset images required by the episode workflow still need to be completed.

Use image-first/first-last-frame video (`generateType:1`) only when the user explicitly requests that workflow or a concrete task constraint requires it. Explain the constraint, extra image generation, and combined image/video points before obtaining agreement to the exception. A cheaper image-first-only model, a saved legacy `generateType:0/1`, a missing reference asset, or a failed reference request does not by itself justify switching modes.

Inspect an existing episode before choosing settings. Preserve the user's explicit mode/model requirements. If its saved settings conflict with the intended reference workflow, explain the change and use `episode update` with the resolved compatible model ID and `generateType:2`, then verify the readback before quoting generation. Do not override mode inside a storyboard request.

## Select and explain the model

- If the user names a video model, resolve its exact ID with `model list`/`model show` and use it. Verify capability, reference count/types, ratio, resolution, duration, and audio requirements. Report its price before spending. If it is unavailable or incompatible, explain the specific issue and let the user choose a change; do not silently substitute another model or mode.
- If the user does not name a video model, run `mangaflow model list --type video --project-id <projectId>` and inspect compatible candidates with `model show <modelId> --type video --project-id <projectId>`. Recommend an affordable option that meets the requested result, explain why it fits, and show its current price and estimated points for the requested duration, resolution, and shot count. Explain useful alternatives when they materially change quality, capability, or cost. A saved model or the server's default (marked `isDefault` in `model list`) is a candidate, not permission to skip the recommendation.
- For an explicit lowest-price request on a saved shot, use `storyboard cheapest` with the actual output and references. See [model choice](generation-spend.md#model-choice).
- Compare total points for equivalent outputs, including required image stages and billable input media. Prefer an economical supported resolution when unspecified; start from the server's default (`capabilities` → `defaults.workflow.videoResolution`) without treating it as a reason to override the user's requested quality. Preserve the requested duration, orientation, references, audio, and other explicit settings. Explain tradeoffs instead of claiming the cheapest model always meets them.

Read current `pricing` and `schema` from model output; do not invent prices, currency conversions, or assume all rates are per second. State the actual pricing unit, applicable resolution/duration tier, and points for the intended clip. If pricing is absent or ambiguous, say the price is unverified and obtain the appropriate cost quote before claiming an amount or charging. Model prices are estimates; the signed generation quote is authoritative. Follow the host's server-access authorization rules when running these reads.

Persist the selected `videoModelId`, `generateType`, and supported `defaultResolution` explicitly during episode creation/update, then read them back. A storyboard request's model must match the episode. Do not create temporary paid generations or repeatedly change episode settings merely to compare prices. The user can accept the recommended model with the normal explicit cost confirmation; a separate model confirmation is unnecessary when that confirmation identifies the model and settings.

## Communicate points throughout the task

Before paid work, give an approximate stage breakdown and total or range for the requested scope: analysis, required asset images, any approved preliminary storyboard images, videos, and other requested paid operations. Use the matching `*-cost` commands when inputs are available. When counts or settings are unknown, state the assumptions and update the estimate after analysis; do not present an unknown stage as free or promise a fixed total.

Before each submission, show the model, mode, relevant resolution/duration, exact quoted points, and expected remaining task total. Obtain explicit acceptance of the cost and pass the unchanged quote and exact amount to generation. An earlier rough estimate does not authorize charges. If a new model, higher price, retry, or additional image stage increases the estimate, explain the reason and obtain the required cost confirmation before that spend.

At stage boundaries, report billed points and remaining estimated points. Use returned `billing.chargedPoints`, `refundedPoints`, and `netPoints` when available; treat `pending_sync` as pending, never as zero. Separate expected charges from confirmed debits/refunds. At completion, summarize known net points and identify any still-pending billing. Keep videos sequential and preserve the existing quote, idempotency, and recovery rules in [storyboard-task.md](storyboard-task.md).
