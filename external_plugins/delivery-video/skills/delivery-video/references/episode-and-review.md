# Episode, takes and review details

## episode.json fields

`render.py render <build>` reads `<build>/episode.json`. `preflight.py` enforces build directory names matching `screen_demo` or `screen_demo-<slug>` (ASCII letters, digits, `_`, `-`); `render.py` itself accepts any directory name.

| Field | Required | Notes |
| --- | --- | --- |
| `voice` | yes | edge-tts voice, e.g. `zh-CN-YunxiNeural`, `en-US-AndrewNeural` |
| `rate` | no | speech rate, default `+5%`, format `+N%` or `-N%` |
| `title` | no | heading of `delivery.generated.md` (not used in feedback mode); never drawn on screen |
| `layout` | no | `fullbleed` (default, 1:1 on 1920x1080 with backing box behind subtitles) or `banded` (1800x866 box above a dark subtitle band) |
| `chips` | no | `top-left` (default) or `top-right` for the chip row (severity, case/phase, label), each on its own backing box |
| `evidence` | no | version facts carried into `delivery.generated.md` and bound with the episode: object with string, finite number (non-boolean) or list-of-those values |
| `intent` | no | `delivery` (default) or `feedback`; feedback requires `issue`, and delivery rejects `issue` and `phase` |
| `issue` | for feedback | defect report metadata, see below |
| `segments` | yes | non-empty array with unique `id`s (case-insensitive); each item is `shot` (default) or `card` |
| `segments[].id` | yes | ASCII file stem: starts with letter/digit, then letters/digits/`_`/`-` |
| `segments[].kind` | no | `shot` (default) or `card` |
| `segments[].case` | no | acceptance-case chip (e.g. `D-02`), max 24 width units (Latin counts ~0.55) |
| `segments[].phase` | for feedback | `context`, `repro`, `actual`, `expected` or `impact`; rejected on delivery episodes |
| `segments[].label` | shots | short chip, max 24 width units; optional on cards |
| `segments[].shot` | shots | relative path inside the build directory, outside renderer outputs (`screen_demo.mp4`, `tts/`, `review/`, `clips/`, `quality_gate/`; checked case-insensitively after symlink resolution). Paths with control chars or lone surrogates are rejected |
| `segments[].start` / `end` | shots | finite seconds with `0 <= start < end <= source_duration + 0.1` |
| `segments[].source` | shots | `browser` (`<shot-stem>.evidence.json` required), `demo-stage` (headless-stage evidence required), or `window` / omitted |
| `segments[].crop` | shots | `[x, y, w, h]` source pixels, bounds-checked; omit to keep full frame |
| `segments[].title` | cards | single line, max 40 speech units; wrapped automatically |
| `segments[].duration` | silent cards | finite `1..8` seconds (default `2.5`); rejected on narrated cards |
| `segments[].text` | shots: yes; cards: no | single paragraph without newlines; soft-warned past 50 speech units |

### Cards and C301 allowance

A `kind: "card"` segment draws a dark canvas, accent bar, wrapped `title` and chips, carrying no `shot`/`start`/`end`/`source`/`crop`. With `text` it is narrated and lasts as long as the narration (subtitles show when `text != title`); without `text` it lasts `duration`.

Card intervals are cut out of black, freeze and silence scans and listed in `report.json` under `exempt`; `T304` is measured against non-card footage only. Allowance: cards may cover up to **25% of the video**, or in videos shorter than 32s up to **8s**, provided **cards never exceed real footage** (e.g. 6s in 20s and 8s in 31s pass; 8.1s in 31s and 5.1s in 10s fail `C301`). Both `preflight.py` and `render.py` enforce `C301` before rendering.

### Feedback issues

| Field | Required | Notes |
| --- | --- | --- |
| `issue.title` | yes | one sentence naming the wrong behaviour |
| `issue.severity` | yes | `blocker`, `critical`, `major` or `minor` |
| `issue.expected` | yes | what a correct build must show |
| `issue.actual` | yes | what this build actually shows |
| `issue.id` | no | ticket or case id |
| `issue.environment` | no | build, environment, account or data |
| `issue.repro` | no | up to 12 non-empty strings; first 5 render in the top-right overlay during `phase: "repro"` |

At least one segment must use `phase: "actual"`. `render.py` writes `feedback.json` and `feedback.generated.md` and binds both into `quality_gate/report.json`. Report only the current build — never mix footage from an older build or claim an unproven fix.

### Generated files

| File | Contents |
| --- | --- |
| `screen_demo.mp4` | 1920x1080, 30fps, h264, loudness-normalized (target −14 LUFS / −1.5 dBTP ceiling; high-peak speech typically measures around −15 LUFS). Staged as `screen_demo.rendering.mp4` and renamed atomically |
| `timeline.json` | per-segment kind, in-video range, label/case, source range, speed, `source_sha256` and (when present) `source_evidence_sha256` |
| `cover.png` | frame at 2s (or `video_duration - 0.1s` when the video track is ≤2s); render fails if no frame is extracted |
| `clips/` | per-segment `.mp4`/`.wav` and `_`-prefixed assembly files; safe to delete after delivery |
| `review/frames/<id>-start\|mid\|end.png` | full-resolution start, middle and end frame of each segment |
| `review/sheet_NN.png` | contact sheets (6 segments per sheet) captioned with range and playback speed |
| `review/critic.draft.json` | review skeleton bound to artifact SHA256 (`visual-critic.json` is never written by the renderer) |
| `delivery.generated.md` | delivery mode: facts, SHA256, `evidence` block, segment table, gate warnings, retime notes (bound; do not edit) |
| `feedback.json` / `feedback.generated.md` | feedback mode: structured issue + ticket-ready draft (both bound; do not edit) |
| `quality_gate/report.json` | `delivery-v1` gate report, checks, exempt intervals and SHA256 bindings |

### Choosing time ranges & preflight motion check

- Leave 0.3–0.8s before the action so the entry reads; keep feedback and read-back in range.
- Aim for 15–35 characters per narration segment; give key results their own segment.
- Playback speed (`footage / narration`) must stay within `0.3x..3x`; outside `0.7x..1.5x` is warned and disclosed.
- Preflight pre-scans each shot slice with `blackdetect` + `freezedetect` (scaled by planned speed) and warns early on `B101`, `T301` and `T304` with suggested moving ranges (pass `--no-motion-check` to skip). Because burned subtitles and re-encoding can slightly shift pixel diffs, these are advisory warnings while the post-render gate remains authoritative.
- If a result page is static under narration: keep the page changing (scroll/expand/live state), keep the still shot under 2s on screen (with total still share <20%), or end on a `kind: "card"` segment.

### Evidence & narration cache

- **Browser evidence** (`source: "browser"`): `<shot-stem>.evidence.json` contract is in [recording.md](recording.md).
- **Demo-stage evidence** (`source: "demo-stage"`): `kind: "demo-stage-recording"`, `status: "passed"`, non-empty `checks` (each an object with `passed: true`), `capture.headless: true`, `capture.window_visible: false`, and `video` matching `sha256`, `fps: 30`, `frames >= 1`, `duration_s` within 0.2s. Preflight, render and verify report a failed or damaged self-check the same way (`demo-stage self-checks failed`).
- **Narration cache**: content-addressed at `tts/<id>.<key>.mp3` + `.json` (`key` = hash of text + voice + rate), written atomically. Changing narration, voice or rate re-synthesizes automatically. Transient TTS network/empty-response errors retry once before failing cleanly. A clock cache with a damaged word entry is refused as `corrupt TTS clock cache` instead of mistiming subtitles. Legacy `tts/<id>.mp3|.json` files without a key are ignored and listed once by preflight.
- **Plan line semantics**: on each segment line, `footage` is the source range (`end - start`) and `narration` is the on-screen segment duration (`audio + 0.15s lead + 0.45s tail`, frame-aligned). On the summary line, `footage` is the total on-screen time of all shot segments (as opposed to `cards`).

## visual-critic.json & scoring rubric

Start from `review/critic.draft.json`, keep only frames you actually viewed, score all five dimensions (`0..1`), set `status: "pass"` (or `"fail"` with `critical` items), name `reviewer`, and save as `visual-critic.json` at the build root.

```json
{
  "status": "pass",
  "critical": [],
  "dimensions": {
    "subtitle_legibility": 0.95,
    "subtitle_safe_margins": 0.96,
    "interface_legibility": 0.90,
    "composition": 0.92,
    "business_content_alignment": 0.95
  },
  "reviewed_frames": [
    {"time_s": 0.6, "segment": "01-entry", "frame": "review/frames/01-entry-start.png"},
    {"time_s": 8.0, "segment": "01-entry", "frame": "review/frames/01-entry-mid.png"},
    {"time_s": 11.2, "segment": "03-result", "frame": "review/frames/03-result-end.png"}
  ],
  "observations": ["Subtitles complete; no controls covered.", "Result matches narration."],
  "limitations": ["Static frames only; does not prove DB consistency."],
  "reviewer": "independent-review",
  "video_sha256": "<artifact SHA256>"
}
```

`verify_delivery.py` enforces: `status == "pass"`, `critical` an empty array, matching `video_sha256`, non-empty `reviewer`, every dimension in `0.8..1.0`, every listed `frame` exists on disk inside the build, every segment has ≥1 reviewed frame in its range, and both the first second and last second are covered. It also requires a well-formed gate report: `hard_failures`, `warnings`, `notices` and `score.total` of the types the gate writes, and a measured `checks.loudness_lufs` (missing, `null` or non-numeric fails).

### Scoring rubric (pass floor: 0.80 per dimension)

| Dimension | 0.90–1.00 (Strong) | 0.80–0.89 (Acceptable) | < 0.80 (Fail — record in `critical` & fix) |
| --- | --- | --- | --- |
| `subtitle_legibility` | Crisp font, high contrast, karaoke highlight clean, no clipped/garbled text | Minor density or brief overlap with low-importance chrome, still effortlessly readable | Unreadable contrast, garbled glyphs, truncated lines or missing CJK characters |
| `subtitle_safe_margins` | Subtitles and chips sit cleanly inside edges without covering controls or results | Slight touch on non-critical border or footer, primary controls fully visible | Subtitles or chips cover the action button, result text, toast or clip off-frame |
| `interface_legibility` | Crisp 1080p UI text and data values clearly readable at 1:1 | Slight scaling softness or dense table, key values still unambiguously readable | Blurry upscaled UI, smeared text or unreadable numbers/states |
| `composition` | Clean crop, no unrelated windows/notifications/PII, balanced framing | Minor extra chrome or whitespace without hiding the subject | Unrelated desktop clutter, notifications, leaked PII/credentials, or awkward clipping |
| `business_content_alignment` | Every spoken claim matches the visible state; ending clearly shows the result (or reproduced defect) | Minor wording imprecision, core action and result still match | Narration contradicts screen, skips result read-back, ends on spinner/loading, or fakes progress |

## Quality gate codes (`profile: delivery-v1`)

Every gate run and `verify_delivery.py` also perform a whole-file `ffmpeg -xerror` decode (`M104`). Note: a file cut cleanly on a frame boundary decodes without error and is not caught by `M104`. The gate never passes on a check it could not run: a scan ffmpeg did not finish is `M106`/`E103`, and a file without a usable container duration is `M105`.

| Code | Meaning | Fix |
| --- | --- | --- |
| `M100`/`M103` | missing or non-h264 video | render via `render.py`; never hand re-encode a gated file |
| `M101`/`M102` | wrong resolution (≠1920x1080) or fps (≠30) | re-record/re-render; never upscale low-res output |
| `M104` | whole-file decode error | artifact damaged/truncated; restore gated file or re-render |
| `M105` | container reports no usable duration (missing, `N/A`, zero or not a number); spans, cards and bitrate are not judged | not a well-formed delivery file; remux to mp4 or re-render with `render.py` |
| `M106` | black + freeze scan did not finish (`B101`/`T301`/`T304` not evaluated; the message carries the ffmpeg error) | repair the ffmpeg installation or the file, then gate again |
| `M111` | low bitrate density (<1000 kbps, notice only) | inspect text at 1:1; sparse UIs can compress legitimately |
| `E101` | no audio stream | render with narration via `render.py` |
| `E102` | non-AAC audio (warn only) | `render.py` emits AAC; external mp4s warn without failing |
| `E103` | silence scan did not finish (`E301` not evaluated; the message carries the ffmpeg error) | as `M106` |
| `B101` | black frames (warn ≥0.3s, hard ≥1.0s) | window off-screen/occluded; trim or re-record the named segment |
| `T301` | static freeze (warn ≥0.8s, hard ≥2.0s) | trim still span, keep page moving, keep shot <2s, or close on a card |
| `T304` | frozen share ≥20% of non-card footage | cut waiting/idle spans across segments or close on a card |
| `E301` | long silence (warn ≥2.0s, hard ≥5.0s) | keep narration on results, cut idle gaps |
| `C301` | cards exceed allowance | shorten cards or add real footage |
| `L101`/`L102` | integrated loudness outside `[-30, -5]` LUFS or unmeasurable | re-render with narration (`L102` carries the ffmpeg error) |

## delivery.md template

````markdown
# <Feature> delivery demo

## Running version
- Environment: <env>
- Frontend/backend/local version: <SHA or release>
- Verification entry: <probe/start command>

## Real evidence
- <ticket/request id/page read-back/db bounds>
- The video covers <page operations>; <DB consistency/full regression> is covered by <evidence>.

## Case results (optional, for 2+ cases)
| Case | Result | Evidence | Video range |
| --- | --- | --- | --- |
| <F-01> | PASS / FAIL / OBS | <take or page evidence> | <start–end in artifact> |

## Artifact
- File: <absolute path>
- Duration/resolution/fps/codec: <...>
- SHA256: <...>
- Recipe: <episode.json absolute path>
- Takes: <directory>
- Gate: <report.json absolute path>, PASS, <score>
- Visual review: <visual-critic.json path>

## Commands actually run
```bash
<key recording/render/gate commands>
```

## Boundaries
- Proven: <...>
- Not proven: <...>

## Status
Awaiting user review — not uploaded / not published.
````

## Common failures

| Symptom | Fix |
| --- | --- |
| `missing or empty recording` / `interval ends at … beyond source duration` | check `shot` path and `0 <= start < end <= duration` |
| `issue is only valid when intent is 'feedback'` | add `"intent": "feedback"` or remove `issue` |
| `recording speed … outside 0.3x..3x` | adjust range or narration length per the suggested real-time window, or split the segment |
| `recording ends after N of M frames` | take is truncated; re-record or end the segment earlier |
| `shot … is a file the renderer writes` / `these outputs would overwrite a take` | move takes out of `tts/`, `review/`, `clips/`, `quality_gate/` and away from output filenames |
| `gate risk B101/T301/T304` in preflight | trim to the suggested moving source range, keep page moving, or close on a card |
| `refusing to overwrite render-bound report` | do not run `render.py gate` against a render's `quality_gate/`; pass a separate `--work` or re-render |
| `narration synthesis failed` | check network/voice and rerun (finished segments stay cached); if it ends with `pip install --force-reinstall`, repair `edge-tts` |
| `corrupt TTS clock cache` | delete the named cache file and rerun (also when a word entry is damaged or does not fit the narration) |
| `demo-stage self-checks failed` | the stage tool recorded a failed self-check, or the evidence file is damaged; re-record the stage take |
| `label/case is too long for the chip row` | keep chip within 24 width units and move detail to narration |
| `… is not valid UTF-8` / `contains a lone surrogate escape` / `is nested too deep to read` / `contains a control character` | fix malformed bytes, `\ud800` escapes, deep nesting or control chars in the named file |
| `missing visual review` / `… below the 0.8 pass floor` | inspect `review/sheet_NN.png` and `review/frames/`, score ≥0.8 or fix material, save `visual-critic.json` |
| `… was edited after rendering` / `quality report is not bound` / `decode integrity` | restore intact files or re-render with `render.py` |
| `quality report … must be an array` / `must be an object` / `loudness was never measured` | the gate report is damaged or hand-edited; restore it or re-render with `render.py` |
| `the container reports no duration` / `container duration 'N/A' …` (`M105`) | raw video streams and some containers carry no duration: remux to mp4 (`ffmpeg -i in -c copy out.mp4`) or re-render, then gate again |
| `… scan did not complete (ffmpeg exit N)` (`M106`/`E103`) | the gate's ffmpeg scan could not run and the gate does not pass on it; the message carries the ffmpeg error — repair ffmpeg or the file, then gate again |
| Portrait need | this pipeline is 16:9 landscape by design; use a portrait recipe instead of hard-cropping |
