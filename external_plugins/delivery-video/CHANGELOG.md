# Changelog

## 1.6.1 (2026-12-14)

Review fixes: seven places where malformed input or a failed ffmpeg run ended in a
bare traceback, a wrong count, or a passing gate.

Behavior changes to know before upgrading:

- The quality gate fails when one of its scans does not finish. The black + freeze
  scan and the silence scan ran without a return-code check — only the loudness
  measurement had one — so an ffmpeg that could not run the filter was read as
  "nothing detected" and the gate passed with `score=100` (reproduced with a real
  ffmpeg: a rejected filter exits 234). Each is now its own hard failure, `M106` for
  the black + freeze scan and `E103` for the silence scan, naming the ffmpeg exit
  code and error and the checks left unevaluated (`B101`/`T301`/`T304`, `E301`). The
  partial log of a failed scan is not read as detections.
- A file whose container reports no usable duration fails as `M105` instead of
  crashing or skipping checks. A missing duration used to become `0`, which skipped
  the bitrate notice and `C301` and crashed with `KeyError: 'end'` on a span still
  open at the end of the file; `N/A` crashed at `float()`; `inf` wrote `Infinity`
  into the report. Such a file now gets one `M105` saying that spans, cards and
  bitrate cannot be judged — remux to mp4 or re-render — while decode and loudness
  are still evaluated. There is no fallback to the video track's duration on purpose:
  the one real case found (a raw `.h264` stream) has none on the track either, and
  `verify_delivery.py` already rejects such a file.
- `verify_delivery.py` rejects a malformed gate report with `FAIL:` lines instead of
  a traceback or a pass: `checks`, `hard_failures`, `warnings`, `notices` and
  `score.total` must have the types the gate writes. A report without a loudness
  measurement no longer passes — `checks.loudness_lufs` was read with a default of
  `0`, so a missing key looked measured; missing, `null` and non-numeric values all
  fail now. `visual-critic.json` must carry `critical` as an array (the review draft
  always writes one; a missing key used to pass).
- Internal-jargon warnings for the Latin terms (`pipeline`, `docker`, `commit`,
  `refactor`, `api`, `database`, `deploy`, `build`) are bounded by ASCII word
  characters. Python's `\b` counts Han characters as word characters, so
  `调用api接口` was never warned about; it is now, and `rapid`, `capital`,
  `building` or `apidocs` still are not.

### Fixes

- A demo-stage evidence file whose `checks` holds an entry that is not an object is a
  `FAIL:` line on preflight, render and verify (`demo-stage self-checks failed:
  checks[0] is not an object`). All three ended in an `AttributeError` traceback.
- A narration clock cache with a damaged word entry is the documented `corrupt TTS
  clock cache … ; delete it to re-synthesize` error. 1.6.0 only checked that `words`
  was a list: an entry that is not an object or a text timestamp was a bare
  traceback on preflight and render, and a missing `end_ms` silently timed the word
  to one millisecond. Every entry must now be an object with a text `char` and
  finite, non-negative `start_ms <= end_ms`. A cached boundary that does not fit the
  narration is reported the same way, because the file name binds the narration; a
  fresh synthesis keeps its "rewrite the segment" advice. An empty `char` is still
  skipped, exactly as the live path does, so a cache the renderer wrote always reads
  back.
- `verify_delivery.py` reads a take once per run however many segments share it. It
  hashed, probed and parsed the take and its evidence once per timeline entry and
  again per segment. On a two-segment build sharing one take with demo-stage
  evidence: take hashed 4 → 1, evidence file hashed 2 → 1, evidence file parsed
  4 → 2 (once per segment), duration probe 2 → 1. The evidence rules and the
  per-take probe cache moved out of `dv_episode.py` (574 lines) into the new
  `dv_evidence.py`; preflight and render behave as before.
- Docs: the gate-code table and the common-failure table list `M105`, `M106`, `E103`
  and the new `FAIL:` lines; the skill says the Latin jargon terms are matched at
  ASCII word boundaries and that a file without a container duration fails the
  attachment gate; both READMEs say the gate does not pass on a check it could not
  run.

Side effects are unchanged: nothing new is written, deleted or sent anywhere; the
new outcomes are report entries and `FAIL:` lines.

- Tests: 261 → 282. Every regression for a defect was run against the 1.6.0 code
  first and failed there (a traceback, a passing gate or a passing verification);
  four positive controls pass on both versions by design, and the shared-take
  regression is backed by the before/after counts above measured on the same build.

## 1.6.0

Behavior changes to know before upgrading:

- Delivery episodes (without `"intent": "feedback"`) now reject an `issue` block
  before rendering, matching the existing rejection of `phase` on delivery
  episodes. Previously, forgetting `"intent": "feedback"` silently rendered a
  delivery video and omitted `feedback.json`.
- `render.py gate` refuses to overwrite a directory whose `report.json` already
  carries render bindings (`episode`, `timeline`, `delivery` or `feedback`),
  preventing accidental attachment-gate runs from stripping a rendered build's
  evidence chain. Pass a separate `--work` directory or re-render with
  `render.py render`.
- `verify_delivery.py` replaces the misleading `shots=` count on its `DELIVERY=PASS`
  line with `segments=<total> evidence_checked=<count>`, so window-recorded
  deliveries no longer report `shots=0`, and aligns its stream-spec `FAIL:`
  wording with `dv_gate.py` via the shared `check_media_streams` helper.

### First-pass gate readiness & performance

- `preflight.py` now pre-scans each planned shot slice with `blackdetect` and
  `freezedetect` in parallel (scaled by each segment's planned playback speed)
  and warns on `B101`/`T301`/`T304` risks before rendering, suggesting moving
  source ranges when idle spans exist. Pass `--no-motion-check` to skip the slice
  scan.
- `dv_gate.py` now maps `B101`/`T301`/`E301` spans back to segment IDs when a
  timeline is available, so gate failures point directly at the offending segment.
- `dv_tts.py` retries transient edge-tts network/empty-response failures once
  (with a 1.5s pause) before failing cleanly, while still failing immediately on
  import or value errors.
- Gate checks run concurrently (decode, combined `blackdetect+freezedetect`
  video pass, `loudnorm`, `silencedetect`), review frame extraction runs in
  parallel, and `dv_episode.py` caches `ffprobe` / `sha256` per take path.

### Fixes & refactoring

- Quality gate video scans (`B101`, `T301`, `T304`) now run whenever a video
  stream exists, instead of being skipped when an artifact lacks an audio track.
- Unified safe JSON loading (`dv_core.load_json_safe`) across `episode.json`,
  evidence files, `timeline.json`, `verify_delivery.py` and `dv_tts.read_clock`,
  fixing raw tracebacks on corrupt UTF-8 or deeply nested TTS clock caches.
- Unified stream specification checks (`dv_core.check_media_streams` and
  `parse_fps`) between `dv_gate.py` and `verify_delivery.py`; `verify_delivery.py`
  reads `episode.json` once instead of twice.
- Rejected non-finite numbers (`NaN`/`Infinity`) for segment `start`, `end`,
  card `duration`, `evidence` values and critic scores, and rejected booleans in
  `evidence`.
- Fixed inverted `user-invocable` frontmatter handling in `index.js` (`true`
  now keeps `userInvocable: true`).
- Guarded `render.loudnorm_finalize` and `dv_gate` against missing/malformed
  loudnorm JSON output and escaped `render.py` `OK`/`WARN`/`FAIL` lines with
  `printable()`.
- Expanded `INTERNAL_TERMS` with word-bounded `api`, `database`, `deploy`,
  `build` to match the skill documentation, and extracted narration lint rules
  into `dv_lint.py` (keeping `dv_episode.py` under 600 lines).
- Cleaned up unused `title` in `examples/feedback-episode.example.json`,
  aligned `feedback_markdown` take fingerprint bullet with `timeline.json`, and
  trimmed duplicate rules across `SKILL.md` and `references/episode-and-review.md`
  while adding a concrete 5-dimension visual-critic scoring rubric and accurate
  loudness-ceiling notes.

## 1.5.0

Behavior changes to know before upgrading:

- The quality gate decodes the whole file once and fails it as `M104` when ffmpeg
  reports a decode error. The three scans and the loudness measurement only
  looked at ffmpeg's exit code, which stays 0 when a file breaks off mid-stream,
  and a quick probe still reports the promised length: a copy of an artifact cut
  to 55% of its bytes passed with `score=100`. The decode runs with `-xerror` and
  its error-level lines are read as well. The null sink's note about repeated
  timestamps does not count, because a screen recording can carry duplicate
  timestamps and still be intact. `verify_delivery.py` runs the same check and
  reports `decode integrity`. Every gate run costs one more full decode. A file
  cut exactly at a frame boundary raises no decode error and is still not caught:
  the decoded frame count is not compared with the header.
- A `case` wider than about 24 character widths (a Latin letter counts about
  half) is rejected before rendering, like a label. It used to be drawn at any
  length and pushed the label chip off the frame while preflight and the gate
  still passed.

### Fixes

- `verify_delivery.py` says `re-render with render.py` when the artifact was
  replaced after its gate or the report comes from another profile. The old hint
  was `rerun the gate`, and following it ran `render.py gate` over the bound
  report and dropped its episode, timeline and note bindings.
- The shipped recipes pass preflight as written. `examples/episode.example.json`
  failed `C301` with 8.2 seconds of cards and fast-forwarded two segments, and its
  opening narration promised an "empty selection check" the recipe does not
  contain. The minimal shape in `SKILL.md` failed `C301` as well and said "both
  cases passed" over one case. The feedback example and the feedback block in
  `SKILL.md` played at about 2.5x and 1.6x. Every shot range now matches its
  narration length.
- `cover.png` is written for a video of 2 seconds or shorter as well. `render.py`
  took the frame at 2s; ffmpeg writes nothing when that seek lands past the last
  frame and still exits 0, so a 1.6-second artifact was reported `gate=pass
  score=100` with no cover, or with the cover of the previous, longer render. Such
  a video now contributes its frame from 0.1s before its end, the old cover is
  removed before the new one is taken, and a render whose cover frame cannot be
  extracted fails instead of succeeding. Which side of 2s a video is on is decided
  by the video track's own length, not the container's: the loudnorm pass stretches
  the audio past the video's end, and by the container length a video track of
  exactly 2.000s was sent to the 2s seek, where no frame lives, and failed.
- A directory `render.py` cannot write into is a `FAIL:` line on every path. With a
  read-only `quality_gate/`, `render.py gate` and `render.py render` both ended in
  a traceback — the render after the whole video had been rendered — and a
  never-rendered build on a read-only root ended in one at `clips/`. 1.4.0 had
  promised the `FAIL:` line for the narration cache and the gate report directory
  only.
- The `T304` message and the gate-code table no longer suggest raising the playback
  speed. A narrated shot stays on screen exactly as long as its narration, so a
  wider range played faster changes nothing while it adds more of the same still
  page: reproduced here, the failures came back identical at 1.5x. `SKILL.md` and
  the references now state the rule (2 seconds of unchanged picture fail `T301`,
  and a still result page counts) and the three ways out. Two of their details are
  measured, not assumed: a mouse cursor, a spinner or a highlight moving over the
  page does not save it — what counts is the page itself changing — and keeping the
  still shot under 2 seconds only holds while still frames stay under a fifth of
  the footage.
- The npm package no longer ships `__pycache__`. `files` listed the whole `scripts/`
  directory, which npm packs regardless of `.gitignore`, so six stale `.pyc` files
  went out with it; it now lists `skills/delivery-video/scripts/*.py`.
- `npm test` names a missing dependency and exits non-zero. On a Python 3.9
  interpreter without `edge-tts`, it reported `OK (skipped=75)` and exited 0.
  It now checks for `ffmpeg`/`ffprobe` and the `edge-tts` and `Pillow` packages
  first, and runs Python with `-B` so the tests no longer write bytecode into the
  checkout. Running `unittest` directly still skips.
- Text that did not match the code. Cards may cover a quarter of the video, or up
  to 8 seconds in a video shorter than 32 seconds but never more than the real
  footage — the quarter rule does not bite in a short video. The README's
  side-effect section says what a render overwrites and deletes, and its output
  list names `cover.png`. `render.py --help` names `--timeline`. The
  common-failure table quotes the real messages. The visual review has to cover
  the first and the last second, not only the last. The `examples/` template is
  placed in the plugin root. The plan's two `footage` figures are told apart.
  Preflight's missing-ffmpeg error carries the install step, and its rejected-name
  error the allowed slug characters. Both READMEs gain the ZCode install, upgrade
  and uninstall commands.
- Malformed input and a broken `edge-tts` installation end in a `FAIL:` line
  instead of a traceback. An evidence file whose `kind` is not a string — an array,
  for instance — crashed preflight, `render.py` and `verify_delivery.py` on the set
  lookup. An `edge-tts` package that is installed but does not import, because a
  dependency is missing or its files are damaged, crashed preflight and `render.py`
  with a bare `ImportError`: the dependency check reads the package metadata only.
  A `feedback.json` whose `artifact` or `gate` block is not an object, or whose
  `segments` is not an array, crashed `verify_delivery.py`. A `shot` holding a NUL
  byte or a lone surrogate crashed at the path call in the validator. In
  `verify_delivery.py` the NUL crashed at the path call and the lone surrogate one
  step earlier: the whole `episode.json` is hashed for its binding first, and strict
  UTF-8 cannot encode a lone surrogate, so the shot check was never reached. The
  content hash now takes a lone surrogate; every payload without one keeps its bytes
  and its hash, so existing gate-report bindings and narration cache keys stay valid.
  Each case now takes the line that already covers it:
  `evidence kind … is not a browser recording`; `narration synthesis failed for
  <id>`, followed by `pip install --force-reinstall` when the cause is an import
  error; `feedback report is not bound to this artifact`, `feedback report gate
  status is not 'pass'` or `feedback report has no 'actual' segment`; and `shot
  must be a relative path`. That last line now rejects a `shot` with any control
  character up front; only a NUL used to crash, and the rest went on to `missing or
  empty recording`. In `verify_delivery.py` a lone surrogate anywhere in
  `episode.json` or `feedback.json` is named by file and position when the file is
  read; an earlier take of this change left them as the usual sha256-mismatch
  line, but a voice, label or segment `id` holding one sailed through that check
  and crashed later, so the readers refuse the whole file instead (see the next
  entry). The same holds for an `episode.json` that is not valid UTF-8 at all.
- Every entry point refuses an `episode.json` or `feedback.json` whose bytes are
  not valid UTF-8 or that holds a lone surrogate (`\ud800`-style escapes decode to
  one), with a single `FAIL:` line that names the file and where the text sits.
  These bytes used to end in a traceback at every one of the three entry points,
  and in the nastiest form the damage was done first: a `label` or `case` holding a
  lone surrogate passed preflight, rendered every clip, replaced the artifact and
  only then died writing `timeline.json`, leaving a `timeline.json.tmp` and an
  artifact that no longer matched the old report. A `voice` with a lone surrogate
  reached the synthesis call and its error echoed back into a `FAIL:` line that
  could not be printed. A path field in a bound report (`timeline.json` binding, a
  take name, a reviewed frame, the feedback markdown name) holding a NUL crashed
  `verify_delivery.py` at the path call. And a `FAIL:` line that itself has to
  carry a lone surrogate — a demo-stage evidence self-check id, for instance —
  still ended in a traceback at the `print`. FAIL and WARN lines now escape the
  characters they cannot print (`\ud800` form) instead of failing, and the check
  that a path stays inside the build rejects control characters up front. The same
  refusal covers an `*.evidence.json` whose bytes are not valid UTF-8 (it used to
  end in a traceback at all three entry points), the `timeline.json` passed to
  `render.py gate --timeline` (same), and a file nested too deep for the JSON
  reader, which reports `is nested too deep to read` instead of a `RecursionError`.
- `tests/test_e2e.py` is split by theme into `test_e2e` (render) and
  `test_e2e_verify` (verification) over a shared `e2e_common` module, for staying
  under the project's 800-line file cap; the assertions are unchanged and the two
  modules share one baseline render per process.

### Tests

- Tests grew from 172 to 244. New files: `test_gate_real` (a truncated, a
  too-quiet and a silent-tail file against real ffmpeg), `test_evidence_rules`
  (evidence sha256, evidence duration and the interval against the real take, in
  preflight and in verify), `test_render_output` (subtitle clock, normalized
  loudness, final-duration check, stale review frames, the chip row after a
  render, the three read-only directories, the cover of a short video and of a
  normal one, a cover ffmpeg does not write), `test_chip_row` and `test_examples`
  (the shipped recipes at three narration tempos, offline). `test_gate` gains the
  `M104`, `L101` and `E301` stubs and the exact `T304` message; `test_episode` and
  `test_feedback_binding` gain the case limit and the two re-render hints;
  `test_preflight` gains the missing-tool and slug-character cases;
  `test_render` gains the `--help` line; `test_plugin.mjs` gains the payload
  check. `tests/check_deps.py` is the dependency check `npm test` runs first.
  Later rounds added `test_malformed_inputs` (episode bytes that are not UTF-8 or
  hold a lone surrogate, at the preflight and render entries, and the full render
  path that once died writing `timeline.json`) and, in `test_feedback_binding`,
  the same bytes at the verify entry, a FAIL line that carries a lone surrogate,
  and NUL bytes in the path fields of a bound report. The render-cover cases now
  cover the video-track lengths on both sides of 2s. The end-to-end render and
  verification cases live in `test_e2e` and `test_e2e_verify` over the shared
  `e2e_common` module. The malformed-input cases otherwise land where they fit:
  `test_evidence_rules`
  (a non-string evidence `kind` in preflight, in render and in the evidence check
  verify reuses), `test_e2e` (the same `kind` and a `shot` with a NUL byte or a lone
  surrogate at the `verify_delivery.py` entry), `test_episode` (the characters a
  `shot` may not hold), `test_core` (the content hash of a lone surrogate, and its
  unchanged bytes without one), `test_feedback_binding` (wrongly typed `artifact`,
  `gate` and `segments` blocks in `feedback.json`),
  `test_preflight` (an installed `edge-tts` that does
  not import, at both entry points) and `test_tts` (the same at the synthesis
  call). Each new assertion was checked against a mutant of the code it guards.

## 1.4.0

Behavior changes to know before upgrading:

- `preflight.py` synthesizes the narration. It used to report a PASS with the caveat
  "speed range not checked" whenever a line was not cached; it now synthesizes every
  missing line (edge-tts, cached by content, so the render reuses it) and checks every
  segment's speed, and it runs the renderer's take-safety check. `PREFLIGHT=PASS`
  therefore means `render.py` will not stop on any rule preflight checks; a recording
  that delivers fewer frames than its header promises is still only found while the
  render reads them. A preflight on a machine without network access now fails on the
  narration instead of passing.
- Cards over their allowance stop a render before the first frame. `render.py` used to
  render the whole video and fail it in the gate (`C301`); the plan knows the card share
  up front, so preflight reports it and render refuses to start.
- The label is drawn on a dark backing box, next to the case chip. On the default
  `fullbleed` layout it used to be bare text over the page, close to invisible on a
  light header.
- A label wider than about 24 character widths (a Latin letter counts about half) is
  rejected before rendering; it used to be drawn regardless of length, off the frame
  when it was long.
- `render.py gate` writes its report to `quality_gate-attachment/` next to the video
  when `--work` is not given.
- A narration cache or gate report directory that cannot be written is a `FAIL:` line
  instead of a traceback.

### Added

- Episode-level `chips`: `top-left` (default) or `top-right`. The segment label is burned
  into the top-left corner, which is where most products keep their own header; the
  mirrored row keeps both readable.
- The preflight prints a timing plan: narration length, footage length and speed per
  segment, then the video's total length split into footage and cards.
- A speed outside 0.3x–3x names the footage and narration lengths that keep the segment
  near real time (0.7x–1.5x), instead of only the numbers that failed.

### Docs

- `SKILL.md` states each rule once and moves the gate-code table next to the quality
  report it explains, with a row for every code the gate can raise; a video rendered by
  `render.py` is already gated and is not gated again before posting.
- Prerequisites explain the venv to use when the system Python refuses `pip install`.

## 1.3.1

- `C301` no longer blocks a normal narrated opening and closing card in a short video.
  1.3.0 failed any video whose cards exceeded 25% of its length, which a 5-second
  narrated opening and a closing card do in everything under about 30 seconds. Cards
  may now take up to 8 seconds regardless of the share, provided the real footage
  runs at least as long as the cards; a slideshow still fails.

## 1.3.0

Behavior changes to know before upgrading:

- Default `layout` is now `fullbleed`: the recording fills the 1920x1080 canvas (1:1 for a
  1080p take). `banded` is still available and unchanged.
- `verify_delivery.py` requires `visual-critic.json`; the `--require-critic` flag is gone.
- The narration cache is content-addressed (`tts/<id>.<key>.mp3|.json`). Files named
  `tts/<id>.mp3|.json` from earlier versions are ignored (preflight lists them) and an
  existing build synthesizes its narration once more.
- Artifacts rendered by earlier versions fail verification until re-rendered, because the
  gate report now has to bind the episode and the timeline.

### Evidence chain

- `quality_gate/report.json` binds `episode.json`, `timeline.json` and `delivery.generated.md`
  next to the artifact SHA256; `timeline.json` records each take's SHA256 and playback speed.
  `verify_delivery.py` fails when any of them, or a take, changed after rendering, and on
  reports without the episode and timeline bindings.
- Playback outside 0.7x–1.5x is called out during the render and disclosed in the generated
  note.
- Optional `evidence` block in `episode.json` carries version facts into the note.

### Render pipeline

- All narration is synthesized and every duration rule is checked before the first frame is
  rendered; every offending segment is listed at once.
- edge-tts service and network failures raise a clean `FAIL:` naming the segment instead of
  a traceback; nothing is left behind on failure.
- `render.py` runs the same validation as `preflight.py` and refuses to render on any error.
  A browser segment without evidence, a slash in a segment id, a corrupt cache and a bad
  evidence `frames` field all end in `FAIL:` lines.
- Karaoke subtitles: spoken characters are lit, the rest wait in grey.
- The scripts no longer write bytecode into the plugin directory, and ffmpeg no longer reads
  stdin.

### Cards

- New `kind: "card"` segment: a renderer-made title card, narrated or silent (`duration`,
  1–8s).
- The gate cuts card intervals out of the black, freeze and silence scans (`exempt` in the
  report) and fails with `C301` when cards cover more than 25% of the video.
  `render.py gate --timeline` supplies the card intervals for an attachment check.

### Review

- The render writes a `review/` packet: full-resolution start/mid/end frames per segment,
  contact sheets and `critic.draft.json`. The per-segment `preview_*.png` files are gone.
- `visual-critic.json` is checked mechanically: bound to the artifact, reviewer named, five
  dimensions scored, every segment and the first and last second reviewed.

### Lint

- The polyphone lint only flags genuinely open readings (206 warnings down to 11 on the same
  220 real narration segments); everyday words such as 结果, 数据, 系统 and 弹出 stay quiet.
- New warnings for narration longer than about 50 spoken characters and for takes smaller
  than the canvas.

### After the independent audit

- A segment id matching its take file no longer destroys the take. Per-segment clips and
  the assembly files live in `clips/` (assembly files start with `_`, which no segment id
  can), take fingerprints are taken before anything is rendered, and preflight rejects a
  take that sits where the renderer writes (`screen_demo.mp4`, `tts/`, `review/`, `clips/`,
  `quality_gate/`).
- The final artifact is staged and renamed once complete, so an interrupted re-render
  leaves the previous artifact intact; timeline, report, notes and the review draft are
  written atomically.
- A take that ends earlier than its header says fails with the real reason instead of
  freezing its last frame; a failed frame source reports both ffmpeg logs.
- Segment ids, rates and build-directory names must match as a whole (a trailing newline
  no longer slips through).
- `case`, `label`, `source`, `phase` and `intent` must be strings; a wrong type is a
  `FAIL:` line instead of a crash after synthesis or a traceback.
- Feedback videos disclose playback speed and retime notes too, and the on-screen retime
  warning names the note that actually exists.
- `verify_delivery.py` requires the `delivery` binding, re-applies the preflight evidence
  rules to evidence-backed takes and checks the evidence fingerprint recorded in the
  timeline.
- A visual review needs every dimension at 0.8 or higher, and any `frame` path it lists
  must exist.
- `L102`: a failed loudness measurement is a hard failure instead of a pass with
  `loudness_lufs: null`.
- A narrated card checks its cached narration in preflight like a shot does.
- Repro steps are cut to the panel width by measured pixels; a Latin run wider than a
  subtitle line is broken instead of running off the canvas.
- `render.py gate --timeline` says that it cannot prove the timeline belongs to the video.
- Tests skip instead of erroring when edge-tts or Pillow is missing from the interpreter.
- Subtitle lines break at spoken-word boundaries: when the length cap falls inside a
  word, the word moves to the next line (checked against the live edge-tts service).

### After a second audit pass

- Playback speed had been inverted since the first release: a segment reported as
  fast-forwarded played its first moments in slow motion, and a slowed segment sped up
  and then froze on its last frame. Output timestamps now divide by the speed, so a
  1.5x segment really shows 1.5 source seconds per output second. The padding that
  replaces the open-ended clone is 0.2s, for frame-count rounding and a sparse last
  frame only.
- Take placement is judged by where the file really lives: case variants such as
  `CLIPS/x.mp4` and symlinks into an output folder are rejected, two segment ids that
  differ only by case are duplicates, and the renderer checks every file it is about
  to write against the takes before rendering anything.
- A failed or interrupted render leaves no staging artifact and no `.tmp` file behind;
  the next render clears any it finds.
- `verify_delivery.py` rejects a report whose loudness was never measured.
- A short Latin word at the end of a full subtitle line moves to the next line instead
  of being cut in half.

### Fixes

- Subtitles and chips use the Simplified-Chinese font face. Face 0 of the macOS collections
  is the Traditional one (PingFang HK, Heiti TC), so Simplified narration used to render with
  Traditional glyph forms and centered punctuation. PingFang is preferred over Heiti and the
  macOS asset location is searched as well.
- The narration lead-in is derived from one constant instead of a hard-coded 150 ms.
- `package.json` `files` lists the whole `scripts/` directory.
- `render.py` is split into `dv_core`, `dv_episode`, `dv_tts`, `dv_gate`, `dv_draw`,
  `dv_notes` and `dv_review` behind the three entry points. Tests grew from 31 to 106,
  including an offline end-to-end render; 138 after the two audit rounds.

## 1.2.5

- An unparsable `avg_frame_rate` (`0/0`) no longer escapes as a bare traceback:
  the quality gate records an `M102` failure and `verify_delivery.py` prints a
  `FAIL:` line; the same division in `render.py` is guarded (tests 29 → 31).
- Preflight and verify error messages say `evidence-backed source` / shot
  instead of `browser`, matching the `source` values the evidence rule covers.
- `check_narration` drops a redundant second `in text` test.

## 1.2.4

- Review-fix round (9 items). Docs: `episode-and-review.md` still said a static
  stretch is only worth cutting past ~8s; the gate's hard threshold is 2s
  (`T301`, with `T304` at 20% of the video), and the doc now says ~2s.
- `render.py` no longer aborts with a bare traceback on malformed input: invalid
  JSON, a non-object episode, a segment that is not an object with a string id,
  duplicate ids and non-numeric `start`/`end` all raise `RenderError` and print
  the usual `FAIL:` line. `verify_delivery.py` likewise skips non-object segments
  with a `FAIL:` entry instead of crashing on `segment.get`.
- Fixed a decode/encode deadlock window in `render_segment`: both ffmpeg
  processes ran with `stderr=PIPE` that nobody read until after the frame loop,
  so a >64KB log froze both pipes. stderr now goes to temp files that are read
  after both processes have exited.
- A failed loudness measurement (`ebur`) is no longer silently skipped: the gate
  prints a `WARN` and records `loudness_lufs: null` in `checks`.
- `verify_delivery.py` now reads `avg_frame_rate` like the gate in `render.py`,
  instead of `r_frame_rate`, so both fps checks judge the same number.
- `.codex-plugin/plugin.json`: description aligned with the current
  `.zcode-plugin` wording (defect/feedback capability up front) and the retired
  `pi` keyword dropped.
- `examples/episode.example.json` no longer crops all three segments: absent
  crop (full frame) is the documented recommendation; explicit `crop` stays an
  opt-in documented in `references/episode-and-review.md`.
- `index.js` parses the SKILL.md frontmatter with a small hand-rolled parser
  (flat scalars plus one nesting level for `metadata`) and the `yaml` dependency
  is gone from `package.json` — the frontmatter is our own controlled subset, so
  the plugin now installs with zero npm dependencies.

## 1.2.3

- New icon: 1-bit monochrome pixel camera, clapperboard and glowing play
  button. Part of the shared pixel family across the six plugins; no code
  changes.

## 1.2.2

- **Fixed the dead black-frame check.** `parse_detects` required a space after the
  colon, but ffmpeg prints blackdetect as `black_start:6 black_end:11.966667` with
  no space (silencedetect/freezedetect do print one). A 12s video whose last 6s are
  pure black passed the gate with empty `black_spans`; the regex now accepts both
  formats, so `B101` fires again.
- Detect spans that run to the end of the video are no longer dropped:
  freezedetect emits only `freeze_start` (no `freeze_end`) when the freeze reaches
  EOF, and such spans are now closed at the total duration, so a frozen tail
  triggers `T301`/`T304`.
- Feedback tamper-proofing can no longer be switched off by editing `episode.json`
  (which sits outside every hash chain): `verify_delivery.py` now checks the
  report/markdown hash bindings whenever the gate report carries a `feedback`
  block, not only while episode.json still declares `intent: "feedback"`.
- `preflight.py` no longer demands a `size` field or a 1920x1080 resolution from
  demo-stage evidence, matching the documented demo-stage contract
  (sha256/fps/frames/duration) and `verify_delivery.py`. The build-name rejection
  message now attributes the check to preflight — render.py accepts any directory
  name; preflight is what rejects it.

## 1.2.1

- Docs fix: `references/recording.md` still claimed "the renderer crops to a 1080p
  canvas" — the opposite of the 1.2.0 fix. It now says recordings are scaled/padded
  onto the 1080p canvas and the full frame is shown unless a segment declares an
  explicit `crop`, matching SKILL.md and `episode-and-review.md`.
- `render.py` and `preflight.py` no longer duplicate the crop validation: one shared
  `crop_error()` (in `render.py`) is collected by preflight and raised by render.
  Both entry points reject exactly the same inputs as before; render's message for a
  negative-origin or non-positive crop now names that problem instead of the old
  "exceeds source".
- Comment cleanup: dropped the `LAYOUTS` block comment duplicated by
  `segment_filter`'s docstring, the behavior-restating half of the polyphone comment,
  and a divider comment.

## 1.2.0

- **Root-caused the "only the middle of the screen is recorded" failure.** `render.py`
  used to apply a hard-coded `DEFAULT_CROP = [260, 64, 1340, 780]` to every segment
  that did not declare `crop`, silently trimming 260 px off the left and 320 px off the
  right of any full-window 1920x1080 recording (and `preflight.py` validated browser
  takes against the same silent default while demo-stage takes were validated as full
  frame — the two defaults even disagreed). Frame geometry is now opt-in everywhere:
  `crop` absent = the whole recording is shown; an explicit crop is bounds-checked
  against the real source pixels in both preflight and render and fails loud.
- New episode-level `layout` field: `banded` (default, unchanged dark-canvas look with
  the 1800x866 content box) or `fullbleed` (recording scaled onto the full 1920x1080
  canvas; 16:9 sources map 1:1; case chip stays top-left and subtitles get a dark
  backing box so they stay readable over light pages). Use `fullbleed` when every
  pixel of the screen must stay visible.
- Polyphone lint in `preflight.py`: narration containing 行/重/还/都/长/得/着/差/数/干/应/结/系/弹/屏
  produces a per-occurrence warning with context (e.g. table-row 行 háng vs walking 行
  xíng — prefer 一条/这一单), so TTS mispronunciations are caught before render instead
  of after delivery.
- Tests: `tests/test_render.py` covers full-frame default, explicit-crop placement and
  fullbleed geometry.

## 1.1.2

- Feedback reports are now fully bound to the evidence chain. `render.py` writes the
  artifact SHA256 plus, into `quality_gate/report.json`, a normalized hash of the
  `feedback.json` fields and the exact `feedback.generated.md` bytes.
- `verify_delivery.py` recomputes both hashes. Editing `issue.title`/`issue.actual` (or
  any other report field), editing the markdown, deleting the markdown, or rendering
  with an older report that has no feedback binding now fails with a specific message
  instead of `DELIVERY=PASS`. The video-side binding (artifact SHA256, truncated video,
  stripped audio, re-encoded resolution) is unchanged.
- Tests: `tests/test_feedback_binding.py` covers clean pass, edited title, edited actual,
  edited markdown and deleted markdown; `tests/test_render.py` covers canonical hash
  normalization. Feedback artifacts rendered by 1.1.1 must be re-rendered to gain the
  binding.

## 1.1.1

- Feedback/defect report mode: `intent: "feedback"` plus an `issue` block adds severity
  and phase chips, a repro-steps overlay, and writes `feedback.json` and
  `feedback.generated.md` bound to the artifact SHA256. Quality-gate rules are unchanged.

## 1.0.x (2026-10-31 → 2026-11-02)

- 1.0.0 — first ZCode release: real-recording pipeline (`preflight`/`render`/`verify`), the built-in `delivery-v1` gate, bilingual READMEs.
- 1.0.1 — narration/TTS, subtitle line-breaking and low-bitrate false-positive fixes; preflight checks render dependencies early.
- 1.0.2 — default warnings cleaned up; auditable notices kept.
- 1.0.3 / 1.0.4 — DSH runtime skill registration, then registration scoped to each Agent (plugin shell: `package.json` + `index.js` + `cordis.patch.yml`).
- 1.0.5 / 1.0.6 — desktop-environment hardening; case-driven recording guidance.
