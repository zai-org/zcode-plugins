---
name: delivery-video
description: Produce trustworthy delivery/acceptance demo videos — or defect/feedback report videos — from real screen recordings with narration, subtitles and a deterministic quality gate. Use when the user says "record a delivery video", "make a feature demo", "acceptance demo video", "bug report video", "record the defect", "录交付视频", "录个演示", "功能演示", "验收演示视频", "问题反馈视频", "缺陷复现视频", "把 bug 录下来". Renders real recordings only — no static screenshots, mocks or old footage stitched into a video.
metadata:
  short-description: Record, render and gate trustworthy delivery demo videos
---

# Delivery Video

Turn a feature that actually runs into a reviewable delivery video. The video proves only what really happened on screen: never stitch static screenshots, mocks, stale recordings or test logs into a "demo".

## Prerequisites

Pipeline scripts live in `scripts/` beside this file:

- `preflight.py` — validates the build, synthesizes cached narration, prints the timing plan and pre-scans each shot slice for black/static gate risks (`--no-motion-check` skips the slice scan)
- `render.py` — renders `episode.json` into `screen_demo.mp4` + runs the built-in quality gate (`render` / `gate` subcommands)
- `verify_delivery.py` — verifies the artifact, every gate binding, per-shot evidence and the visual review record

Host requirements: `python3` (3.9+; `py -3` on Windows when needed), `ffmpeg` and `ffprobe` on PATH, `pip install "edge-tts>=7.3.1" Pillow` (edge-tts ≤7.2.8 can return HTTP 403), and a CJK font (`fonts-noto-cjk` on minimal Linux). Use the same Python interpreter for preflight, render and verification (create a venv outside the plugin directory under PEP 668). If any prerequisite is missing, stop and report it.

## Completion criteria

A delivery is done only when every condition holds:

- Live version evidence (git SHA, deployed/local version, real ticket/account/request IDs) is recorded in `episode.json`'s `evidence` block so it travels into `delivery.generated.md` and is bound with the render.
- Every shot segment points at a real recording with a traceable time range.
- The artifact is rendered by `render.py`: 1920x1080, 30fps, h264 with narration and burned subtitles (AAC is produced; non-AAC audio is a warning `E102`, not a hard failure).
- The last segment ends on a **result state** — visible and read back, never a spinner or black frame. For `intent: "feedback"`, the result state is the **defect still being reproduced**, never an unproven fix.
- `quality_gate/report.json` has `status: "pass"` and empty `hard_failures` — never loosen thresholds.
- `visual-critic.json` is complete (bound to this artifact, reviewer named, all five dimensions ≥0.8, every segment plus first and last second covered, frame paths on disk). For external deliveries, use a second model or window that has not seen the maker's conclusions.
- Anything posted to a ticket, chat or customer channel was gated first, and the uploaded file matches the gated SHA256. Posting or publishing waits for explicit user confirmation in that turn.
- `delivery.md`, written on top of `delivery.generated.md` in the target project, records version, evidence, absolute artifact path, SHA256, actual commands, boundaries and "not yet uploaded/published".

The evidence chain is mechanical: `quality_gate/report.json` binds the artifact SHA256, `episode.json`, `timeline.json`, the generated note and every take's SHA256. Any post-render edit fails `verify_delivery.py` — re-render instead of patching around it.

## Workflow

### 1. Define what this demo must prove

Confirm from the request and target project: audience, the 2–5 key results, environment/version/test data, sensitive regions to crop out, and output location. Ask once only when missing info would materially change shots or wording; otherwise default to internal delivery, 60–120s, user's language, real test environment, 1920x1080 landscape.

For 2+ acceptance cases, list them first in `<target-project>/cases.md` (template `examples/cases.example.md` in the plugin root): case id, what it proves, entry, precondition/data, expected observable result. Keep it with the target project, never inside the plugin.

### 2. Verify first, record second

Run the core flow live on the current version before recording and keep API/page/DB evidence. If the feature is broken, versions mismatch or data cannot be reproduced, stop and report the blocker. Narration facts must come from that same real run.

### 3. Write the storyboard and narration

One segment proves one result:

| ID | case | visual | real action & verification | narration |
| --- | --- | --- | --- | --- |
| 01-entry | F-01 | feature entry | open the page, current version visible | one sentence: what this demo solves |
| 02-action | F-01 | key operation | real click/submit, save evidence | what the user did, what the system answered |
| 03-result | F-01 | result read-back | refresh/read back, result still there | the business outcome, not internals |

- Give a short background opening (a narrated opening card or one sentence in the first segment) stating what the feature is, who it is for and what problem is covered; later cases explain only their delta and result.
- External deliveries state user-visible facts only. Preflight hard-fails the Chinese AI-cliche template `这…不是…而是/是` (Chinese only; English phrasing is not matched), warns on internal jargon (`工作流/管线/接口/数据库/后端/前端/部署/构建` and ASCII word-bounded `pipeline/docker/commit/refactor/api/database/deploy/build` — a term touching Chinese characters still counts), warns when a segment exceeds ~50 spoken units, and flags ambiguous Mandarin polyphones — rewrite flagged polyphones to unambiguous words (e.g. `一行` → `一条`); never claim an unverified audio reading.

### 4. Record the real screen

See [references/recording.md](references/recording.md) for platform tools and browser evidence format. Rules across all tools:

- One segment = one continuous real operation; keep success feedback and read-back in the same take when possible. Never overwrite old takes or splice separate runs into one "success".
- Scripted browser takes (`source: "browser"`) require a matching `<take>.evidence.json`; `source: "demo-stage"` requires headless-stage evidence.
- Use dedicated test data; record at 1920x1080+; never name a take `screen_demo.mp4` or put it inside `tts/`, `review/`, `clips/`, or `quality_gate/`.
- **Avoid gate-failing static shots**: ≥2s unchanged picture fails `T301`, and ≥20% frozen footage fails `T304`. A cursor, spinner or small highlight moving over a static result page does not clear `freezedetect`. Keep the page itself changing while narrated (scroll/panel transition/live update), keep a still shot under 2s on screen, or close on a `kind: "card"` segment.
- For multi-case deliveries, run one case at a time with fresh state (`F-01-entry.mp4`, etc.) and track PASS / FAIL / OBS per case; never silently drop a failing case. If the user is watching a case-by-case walkthrough, run one case, report its result, and wait before starting the next.

### 5. Assemble episode.json and preflight it

Build directory: `build/screen_demo-<slug>/` (ASCII letters, digits, `_`, `-`). Full field contract, card allowance math, feedback rules and gate codes: [references/episode-and-review.md](references/episode-and-review.md).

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
     "start": 0.5, "end": 8.4,
     "text": "Open the order detail page, change the owner and save; the task list and the save action are both here."},
    {"id": "99-close", "kind": "card", "title": "Case F-01 passed", "duration": 1}
  ]
}
```

Key design choices (details in [references/episode-and-review.md](references/episode-and-review.md)):
- **Geometry**: `layout` defaults to `fullbleed` (1:1 for 1080p); `crop` (`[x, y, w, h]`) is opt-in and bounds-checked. `chips` defaults to `top-left`; use `top-right` when the app header sits top-left.
- **Timing**: speed = footage ÷ narration, hard-checked to `0.3x..3x` (never clamped), warned and disclosed outside `0.7x..1.5x`. Playing a static shot faster does not fix freeze share because its on-screen duration is fixed by narration.
- **Cards**: `kind: "card"` frames openings, section breaks or closing results without footage and is exempt from black/freeze/silence scans (capped by `C301`).

Run preflight before rendering:

```bash
python3 <skill>/scripts/preflight.py build/screen_demo-<slug>
```

Preflight validates structure, take safety and card share, synthesizes narration into the content-addressed cache (`tts/`), prints the `PLAN` timing table, and pre-scans each shot slice to warn on `B101`/`T301`/`T304` risks with suggested moving ranges before you spend time rendering. Fix every `FAIL` and address `gate risk` warnings before rendering.

### 6. Render

```bash
python3 <skill>/scripts/render.py render build/screen_demo-<slug>
```

Re-runs validation, renders clips and karaoke subtitles, concatenates, normalizes audio (target −14 LUFS with −1.5 dBTP true-peak ceiling; high-peak speech typically lands around −15 LUFS), writes `screen_demo.mp4`, `timeline.json`, `cover.png`, `delivery.generated.md` (or feedback files), `review/` and `quality_gate/report.json`. Nonzero exit or `gate=fail` = fix the named segment/issue (gate messages name the offending segment IDs) and re-render. Editing narration needs no manual cache cleanup.

### 7. Review frames and verify

Inspect `review/sheet_NN.png` and open full-resolution `review/frames/<id>-start|mid|end.png` whenever needed. Fill `review/critic.draft.json` using the scoring rubric in [references/episode-and-review.md](references/episode-and-review.md), keep only frames actually viewed, name the `reviewer`, and save as `visual-critic.json`. Then run:

```bash
python3 <skill>/scripts/verify_delivery.py build/screen_demo-<slug>
```

### 8. Write the delivery note

Keep `delivery.generated.md` untouched (it is bound into `report.json`). Write `delivery.md` in the target project (template in [references/episode-and-review.md](references/episode-and-review.md)) adding commands run, real evidence and unproven boundaries. Reply with conclusion first, then artifact path, duration, gate result, SHA256 and unproven items.

### 9. Gate an external mp4 (attachment gate)

A video from step 6 is already gated by its own render. For any other mp4 before posting:

```bash
python3 <skill>/scripts/render.py gate --video <absolute mp4 path> [--timeline <build>/timeline.json]
```

Writes to `quality_gate-attachment/` next to the video unless `--work` is given, and refuses to overwrite a directory that already holds a render-bound `report.json`. Pass `--timeline <build>/timeline.json` only when the video contains static `kind: "card"` segments so their intervals are exempted from black/freeze/silence checks. A file without a container duration (raw video streams) fails as `M105`: remux it to mp4 first. Never re-encode a gated file by hand.

## Feedback mode (defect evidence)

Set `"intent": "feedback"` and add an `issue` block (`title`, `severity`, `expected`, `actual` required; `id`, `environment`, `repro` optional). Putting `issue` or `phase` on a delivery episode (without `intent: "feedback"`) is rejected. At least one segment must carry `phase: "actual"`. Full contract: [references/episode-and-review.md](references/episode-and-review.md).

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
     "start": 0.5, "end": 5.0, "text": "照着三个步骤操作，保存后回到列表。"},
    {"id": "02-actual", "phase": "actual", "label": "现象", "shot": "take-01.mp4",
     "start": 12.0, "end": 17.3, "text": "列表这里仍然是旧总额，和刚才保存的数值对不上。"}
  ]
}
```

## Common shapes & boundaries

- **Web/desktop UI**: crop to content area so controls and read-back stay clear. **CLI/API / no-UI**: record real terminal commands/responses; mask secrets; never fabricate a UI.
- **No fakes**: never use static screenshots, mocks or stale takes; never shrink below 1920x1080/30fps to cut size (trim duration instead).
- **No side effects without consent**: never touch production data or trigger notifications to capture a shot; no public upload until the user explicitly says "send".
- **No gaming the gate**: never loosen thresholds, delete gate evidence or fill `visual-critic.json` without inspecting frames. Never leak company source, customer data or credentials into public paths.
