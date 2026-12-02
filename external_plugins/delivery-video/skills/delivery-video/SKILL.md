---
name: delivery-video
description: Produce trustworthy delivery/acceptance demo videos — or defect/feedback report videos — from real screen recordings with narration, subtitles and a deterministic quality gate. Use when the user says "record a delivery video", "make a feature demo", "acceptance demo video", "bug report video", "record the defect", "录交付视频", "录个演示", "功能演示", "验收演示视频", "问题反馈视频", "缺陷复现视频", "把 bug 录下来". Renders real recordings only — no static screenshots, mocks or old footage stitched into a video.
metadata:
  short-description: Record, render and gate trustworthy delivery demo videos
---

# Delivery Video

Turn a feature that actually runs into a reviewable delivery video. The video proves only what really happened on screen: never stitch static screenshots, mocks, stale recordings or test logs into a "demo".

## Prerequisites

The skill ships its own pipeline in `scripts/` next to this file (locate them relative to this SKILL.md):

- `preflight.py` — check the build directory and print the timing plan; nothing is rendered
- `render.py` — render episode.json into `screen_demo.mp4` + run the built-in quality gate (`render` / `gate` subcommands)
- `verify_delivery.py` — verify the finished artifact and its evidence chain

Requires on the host: `python3` (3.9+), `ffmpeg`/`ffprobe` on PATH, and `pip install "edge-tts>=7.3.1" Pillow` (narration synthesis + frame drawing). edge-tts 7.2.8 and older can return HTTP 403 from the upstream service. If any prerequisite is missing, stop and report it — do not silently fall back to a weaker path.

Preflight checks these runtime dependencies before touching the recording. Use the same Python interpreter for preflight, render and verification: preflight synthesizes the narration into the build's cache and render reuses it. When `pip` refuses to install into the system Python (PEP 668), create a venv outside the plugin directory and use its interpreter for all three. On Windows, use `py -3` instead of `python3` when that is the installed launcher. The renderer also needs a CJK font; minimal Linux hosts may need `fonts-noto-cjk`.

## Completion criteria

A delivery is done only when all of these hold:

- Evidence the current version really runs: git SHA, deployed or local version, real test ticket/account/request IDs. Put those facts in the `evidence` block of `episode.json` so they travel into the generated note and are bound like everything else.
- Every shot segment in `episode.json` points at a real recording with a traceable time range.
- The artifact is rendered by `render.py`: 1920x1080, 30fps, h264 with narration and burned subtitles. AAC is what the renderer produces, but a non-AAC audio track is only a gate warning (`E102`), not a hard failure.
- The last segment ends on a **result state** — a title, data or success message visible and read back, never on a waiting spinner or a black frame.
- `quality_gate/report.json` has `status: "pass"` and empty `hard_failures`; never loosen thresholds to pass.
- `visual-critic.json` is complete: every segment and the ending were looked at in the `review/` packet, the five dimensions are scored, a reviewer is named. `verify_delivery.py` fails without it. For external deliveries the reviewer is a second model or window that has not seen the maker's conclusions.
- Anything posted to a ticket, chat or customer channel was gated first, and **the uploaded file is the gated file** (matching SHA256).
- `delivery.md`, written on top of the generated `delivery.generated.md`, notes version, evidence, absolute artifact path, SHA256, the actual commands, and the "not yet uploaded/published" status.

The evidence chain is mechanical: the gate report binds the artifact SHA256, `episode.json`, `timeline.json`, the generated note and every take's SHA256. `verify_delivery.py` fails when any of them changes after rendering — re-render, never edit around it.

A passing gate is not the user's acceptance. Posting to a ticket or group is a delivery action — do it only when the user asks in that turn; public upload or publishing waits for an explicit "send".

For an `intent: "feedback"` episode the same evidence rules apply, but the result state is the **defect still being reproduced**: the last segment must show the wrong behaviour or its explicit impact, never a fix that was not actually proven.

## Workflow

### 1. Define what this demo must prove

Confirm from the request and the target project:

- Audience: internal stakeholder, customer, or engineering team.
- The 2–5 key results the demo must cover.
- Environment, version, test accounts/data that can be reproduced.
- Sensitivity: customer names, contacts, internal URLs, credentials, debug panels that must be cropped out.
- Where the artifact lands.

When missing information would materially change the shots or wording, ask once; otherwise use conservative defaults: internal delivery, 60–120s, narration in the user's language, real test environment, landscape 1920x1080.

When the feature already has acceptance cases (a test-case list, a ticket checklist, a set of regression scenarios), it is recommended to write them down before recording — one row per case: case id, what it proves, entry, precondition/test data, and the expected observable result. Keep the list in the target project, beside the build directory (`cases.md`, template `examples/cases.example.md`) or in `delivery.md`. Project-specific notes stay with that project; the plugin package itself stays self-contained. This is guidance, not a gate: a single happy-path demo can skip it, but once the video covers two or more distinct flows the list is what keeps takes, narration and the final claims aligned. Do not invent cases to fill the list; use the project's real acceptance items or the user's own list.

### 2. Verify first, record second

Before recording, the same version must be demonstrable live:

- Record git state, target environment, deployed SHA or local start command.
- Run the core flow once for real; keep API/page/database evidence and ticket IDs.
- If the feature is broken, versions mismatch or data cannot be reproduced — stop and report the blocker; never pad with old footage.
- Numbers, names and states in the narration must come from that same real run; never fix numbers first and hunt for footage to match.

### 3. Write the storyboard and narration

One segment proves one result:

| ID | case | visual | real action & verification | narration |
| --- | --- | --- | --- | --- |
| 01-entry | F-01 | feature entry | open the page, current version visible | one sentence: what this demo solves |
| 02-action | F-01 | key operation | real click/submit, save evidence | what the user did, what the system answered |
| 03-result | F-01 | result read-back | refresh/read back, result still there | the business outcome, not the internals |

For external deliveries the narration states user-visible facts only — no "build", "API", "database", "pipeline", "deploy" jargon and no internal codenames. Technical acceptance may quote real commands and evidence, still exactly as run. One sentence carries one complete thought; preflight warns when one segment grows past about 50 spoken characters. The renderer hard-fails one Chinese AI-cliche template — `这…不是…而是/是` (for example 「这不是慢，而是缓存没刷新」) — and warns on internal jargon. The English "this is not X, it's Y" shape is not matched, so this red line only bites Chinese narration.

Give the video a short background opening: a narrated opening card, or one sentence in the first segment, says what this feature is, who it is for and what problem this demo covers; later cases then only explain their own delta and expected result. Keep the background in the user's language and grounded in what is actually on screen. Recommended, not a required field, and the user decides how much context they want.

### 4. Record the real screen

Use the recording tool you have — see [references/recording.md](references/recording.md) for per-platform options (macOS screen recording, OBS, scripted browser screencast). Rules that hold regardless of tool:

- One segment = one continuous real operation; the success feedback and read-back should land inside the same take when possible.
- Never overwrite old takes; new version = new filenames. Never substitute footage from a different run, and never cut pieces of different runs into one "success".
- Browser footage recorded by a scripted screencast tool should carry a `<take>.evidence.json` beside it (sha256, size, duration, frames); mark those segments `source: "browser"` — a browser segment without evidence fails preflight and render alike.
- Dedicated test accounts and data; crop unrelated customer info, contacts, debug panels.
- Record at 1920x1080 or larger: preflight calls out any take that would be upscaled to the canvas.
- Keep takes out of the renderer's own files: never named `screen_demo.mp4`, never inside `tts/`, `review/`, `clips/` or `quality_gate/`. Preflight rejects such a take — the renderer would overwrite it.
- If a take shows a long frozen frame, a blank screen, or captured notifications/privacy content — delete it and re-record. Fix the material, not the threshold.

For multi-case deliveries, run and record one case at a time: a case starts from a known state and owns its takes (for example `F-01-entry.mp4`, `F-02-result.mp4`), so footage, case id and narration point at the same run. Reset or prepare test data between cases instead of inheriting the previous case's result state, unless the cases genuinely share one continuous flow. Re-record a bad take in full; never splice half of one run with another to make a case look complete. Keep takes and the case list inside the target project's own media/build location, not inside the skill or plugin directory.

Track the outcome per case while recording: PASS, FAIL or OBS, plus the take or evidence path and the time range used in the video. A failing case is reported as failing or left out on purpose — never silently dropped so the final video looks complete. If the user is watching a case-by-case walkthrough, run one case, state its result, and wait for them to continue before starting the next.

### 5. Assemble episode.json and preflight it

Build directory: `build/screen_demo-<slug>/`. Full field reference: [references/episode-and-review.md](references/episode-and-review.md). Minimal shape:

```json
{
  "voice": "zh-CN-YunxiNeural",
  "rate": "+5%",
  "title": "Feature delivery demo",
  "evidence": {"git_sha": "<commit>", "environment": "staging"},
  "segments": [
    {"id": "00-open", "kind": "card", "title": "Order task list 2.0",
     "text": "This demo covers owner reassignment for the operations team."},
    {"id": "01-entry", "case": "F-01", "label": "Entry", "shot": "take-01.mp4",
     "start": 0.5, "end": 11.5,
     "text": "Open the order detail page; the task list and the save action are both here."},
    {"id": "99-close", "kind": "card", "title": "Both cases passed", "duration": 2}
  ]
}
```

`shot` is relative to the build directory; `start`/`end` select the range inside that same take. Frame geometry is opt-in: without `crop` the whole recording is shown. `layout` defaults to `fullbleed`, which maps a 1920x1080 recording 1:1 onto the canvas; `banded` fits it into a smaller content box above a dark subtitle band. Only declare `crop` (`[x, y, w, h]` source pixels, bounds-checked) when the frame must genuinely exclude something — a silent default that trims edges on its own was the bug class this replaced, so never re-introduce one.

The chip row (case, label) sits top-left by default, each chip on its own backing box — the label's is dark — so both stay readable over a light page. Set `"chips": "top-right"` when the product's own header sits top-left — the label must not cover what the viewer needs to see.

Each shot is timed to its narration: speed = footage seconds ÷ narration seconds. Speed is hard-checked, never clamped: outside 0.3x–3x both preflight and render fail instead of adjusting the speed, and name the lengths that keep the segment near real time — split the segment or cut information, never force it. Playback noticeably away from real time (outside 0.7x–1.5x) is called out and disclosed in the generated note.

A `kind: "card"` segment is made by the renderer and carries no `shot`, `start`, `end` or `source`. It shows `title` in large type; with `text` it is narrated and lasts as long as the narration, without `text` it lasts `duration` (1–8s, default 2.5s). Cards open the video, close it on the result, or separate sections; they frame the result and never stand in for the feature. The gate fails (`C301`) when cards exceed a quarter of the video — or 8 seconds in a short video — and whenever the cards run longer than the real footage; preflight predicts this from the plan. The last segment still has to end on a result.

When several acceptance cases share one video, give every segment the `case` id of the run it came from and keep the case order the same as the execution order. The field stays optional; it becomes the on-screen chip and makes it easy to confirm that each case has its own result segment.

Narration polyphones: preflight warns only where the Mandarin reading is genuinely open — a table row 行 outside the common 执行/银行 words, 归还, 首都, 着急/着重, 数一数 and the like. 结果, 数据, 系统, 弹出 and other everyday words stay quiet. Resolve each warning by rewriting to an unambiguous word (write 一条/这一单 instead of 一行). You cannot listen to the audio: never claim a reading was verified by ear.

Run the preflight before rendering:

```bash
python3 <skill>/scripts/preflight.py build/screen_demo-<slug>
```

It reports every structural problem at once, then checks that nothing the render writes is a take, synthesizes the narration (edge-tts, cached by content) and prints the timing plan: narration length, footage length and speed per segment, the video's total length and its card share. `PREFLIGHT=PASS` means `render.py` will not stop on any rule preflight checks; a truncated recording is only discovered while its frames are read. FIX the material on FAIL; do not bring problems to the renderer. `render.py` runs the same validation and refuses to render on any error, so skipping preflight only moves the same failure later.

### 6. Render

```bash
python3 <skill>/scripts/render.py render build/screen_demo-<slug>
```

It repeats the preflight checks, prints the plan and renders every segment: the label chip and karaoke subtitles, concatenation, loudness normalization to -14 LUFS, then the built-in gate. Output: `screen_demo.mp4`, `timeline.json`, `cover.png`, `delivery.generated.md` (or the feedback files), the `review/` packet and `quality_gate/report.json`. Nonzero exit or `gate=fail` = fix and re-render; every `HARD FAIL <code>` line maps to a fix in the gate-code table of [references/episode-and-review.md](references/episode-and-review.md).

Editing a narration line needs no cache cleanup: narration is cached by content (text, voice, rate), so a changed line is simply synthesized again.

### 7. Review the frames and record it

Look at what was rendered before claiming anything: `review/sheet_NN.png` shows one row per segment — first, middle and last frame with its in-video range and playback speed; open the full-resolution `review/frames/<id>-start|mid|end.png` whenever a tile raises a question. Check that subtitles are readable and inside the safe area, interface text is legible, the screen matches each spoken claim, and the ending is a result state.

Record the review: fill in `review/critic.draft.json` (score the dimensions, note observations and limitations, set `status`, name the `reviewer`), keep only the frames actually looked at, and save it as `visual-critic.json`. `verify_delivery.py` requires that record and checks it mechanically — bound to this artifact, a reviewer named, every dimension scored 0.8 or higher, every segment covered, the last second reviewed, and every frame path it lists still on disk.

```bash
python3 <skill>/scripts/verify_delivery.py build/screen_demo-<slug>
```

It checks decode integrity, spec (h264/1080p30; aac is checked but warn-only), the gate report bindings (artifact, script, timeline, takes, generated note), per-shot evidence and the visual review. For an external delivery the reviewer is a second model or window working from the packet without your conclusions; only then claim independent review.

### 8. Write the delivery note

The renderer writes `delivery.generated.md`: artifact facts and SHA256, the version evidence block, one row per segment with its in-video range, source range and playback speed, gate warnings and retime notes. Do not edit it — it is bound into the gate report.

In the target project (not inside this skill) write `delivery.md` on top of it, holding what only the maker knows: environment & versions, real evidence (tickets, request IDs, read-backs), the artifact's absolute path, the actual commands, what the video proves and what it does not, and status "awaiting user review — not uploaded/published". Template: [references/episode-and-review.md](references/episode-and-review.md).

Reply with the conclusion first, then the artifact path, duration, gate result, SHA256 and the unproven items. Never just "the video is done".

### 9. Gate a video this pipeline did not render

The artifact from step 6 is already gated by its own render; posting it is covered by the same rule — the uploaded file must match the gated SHA256. Any other mp4 going into a ticket, group chat or review link passes the attachment gate first; it needs no episode.json:

```bash
python3 <skill>/scripts/render.py gate --video <absolute mp4 path> --timeline <build>/timeline.json
```

The report lands in `quality_gate-attachment/` next to the video unless `--work` names another directory. `--timeline` matters only for a video with cards: it tells the gate where they sit, so their stillness is not counted as a freeze.

One artifact has exactly one gated file: record the SHA256 before upload, read it back after posting. Never re-encode a gated file by hand — that breaks the evidence chain.

## Feedback mode (defect evidence)

The same renderer and gate also produce bug/feedback videos. Set `intent: "feedback"` and add an `issue` block; delivery episodes stay unchanged when the fields are absent.

```json
{
  "intent": "feedback",
  "voice": "zh-CN-YunxiNeural",
  "issue": {
    "id": "BUG-123",
    "title": "保存金额后列表仍显示旧总额",
    "severity": "major",
    "environment": "staging / build <version>",
    "expected": "保存后列表立即显示新的总额",
    "actual": "返回列表仍显示旧总额，必须整页刷新才更新",
    "repro": ["打开订单详情", "把金额改为 1200", "保存并返回列表"]
  },
  "segments": [
    {"id": "01-repro", "phase": "repro", "label": "复现", "shot": "take-01.mp4",
     "start": 0.5, "end": 12.0, "text": "照着三个步骤操作，保存后回到列表。"},
    {"id": "02-actual", "phase": "actual", "label": "现象", "shot": "take-01.mp4",
     "start": 12.0, "end": 20.0, "text": "列表这里仍然是旧总额，和刚才保存的数值对不上。"}
  ]
}
```

Rules:

- `issue.title`, `issue.severity`, `issue.expected` and `issue.actual` are required; `severity` is one of `blocker`, `critical`, `major`, `minor`; `id`, `environment` and `repro` are optional.
- At least one segment must carry `phase: "actual"`. Allowed phases: `context`, `repro`, `actual`, `expected`, `impact`; a `phase` on a delivery episode is rejected.
- The gate report binds `episode.json`, `timeline.json`, a normalized hash of `feedback.json` and the exact bytes of `feedback.generated.md`; `verify_delivery.py` fails a report or markdown edited, missing or misbound after rendering. `feedback.generated.md` is overwritten on every render — add impact and business context in a separate note or an edited copy, never in the generated file.

Chips, cards, the repro overlay, the generated-file contract and the "report the current build only" rule: [references/episode-and-review.md](references/episode-and-review.md).

## Common shapes

- Web/desktop UI: window-level recording cropped to the content area; controls, feedback and read-back all in frame.
- CLI/API: dedicated terminal recording real commands and real responses; mask tokens, internal hosts and debug logs.
- Multi-case acceptance (recommended for 2+ cases): one real run per case, one result segment per case; the `case` field becomes the chip, and narration covers only that case's delta and result.
- Opening and closing: a narrated opening card says what the feature is and for whom; a short closing card states the result. Both are `kind: "card"` segments, and neither counts as footage.
- Defect report: one continuous take that reproduces the problem, with `phase` segments for repro and actual; the `expected` state can be one narration line or a separate real segment when an earlier build is legitimately available.
- No visual UI: show real API responses, logs or data — never fabricate a fake UI to stand in for the product.
- Engineering acceptance: terminal and evidence frames are fine, but lead with the business conclusion.

## Boundaries

- No static screenshots, animations or mock pages standing in for a real feature; if it doesn't run, fail loud. Cards may state the title and the result, never the feature itself.
- Never touch production data, send messages or fire notifications to "create a shot"; confirm test targets and recoverability before any real side effect.
- No public upload or publishing until the user explicitly says "send" — until then, local review only.
- Never shrink resolution/bitrate/fps to cut file size: deliverables are 1920x1080/30fps; control size with duration; anything re-encoded must re-run the gate, and the posted file must match the gated SHA256.
- Never end on a waiting state ("creating…/loading…"); end on the result itself.
- Never loosen the gate profile, delete gate evidence or fill in `visual-critic.json` without looking at the frames to manufacture a PASS.
- Company source, customer data, credentials and unreleased business information must not enter public repos or public media directories.
