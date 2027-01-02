#!/usr/bin/env python3
"""Self-contained delivery-demo renderer: episode.json -> screen_demo.mp4.

Subcommands:
  render <build-dir>                    render all segments + run the built-in gate
  gate --video <mp4> [--work <dir>] [--timeline <timeline.json>]
                                        run the delivery gate on any mp4 (attachment gate)

Requires: python3.9+, ffmpeg & ffprobe on PATH,
`pip install "edge-tts>=7.3.1" Pillow`.

Fail-loud by design: preflight violations, missing recordings, out-of-range speed
and gate hard failures all abort with a nonzero exit.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

import argparse
import bisect
import json
import os
import subprocess
import tempfile
from collections.abc import Callable, Iterator

from dv_core import (
    CLIPS_DIR,
    DEFAULT_CHIPS,
    DEFAULT_LAYOUT,
    FPS,
    H,
    LEAD,
    OUTPUT_DIRS,
    PAD_TOLERANCE,
    PHASE_LABELS,
    SEVERITIES,
    STAGING_ARTIFACT,
    W,
    RenderError,
    check_tools,
    content_sha256,
    crop_error,
    duration,
    is_finite_number,
    load_json_safe,
    printable,
    run,
    video_duration,
    sha256,
    write_text_atomic,
)
from dv_draw import card_frame, header, load_fonts, repro_panel, subtitle
from dv_episode import validate
from dv_gate import quality_gate
from dv_notes import (
    bind_feedback_evidence,
    write_delivery_note,
    write_feedback_markdown,
    write_feedback_report,
    write_report,
)
from dv_plan import Planned, prepare, problems, retime_notice, summary
from dv_review import build_review
from dv_tts import group_lines


def segment_filter(crop: list[int] | None, layout: str, speed: float,
                   _seconds: float | None = None) -> str:
    """Per-segment ffmpeg vf chain.

    crop=None shows the whole recording — frame geometry is opt-in only, so a
    missing crop can never silently hide screen edges again. "banded" fits the
    frame into the 1800x866 content box above the subtitle band; "fullbleed"
    fits it onto the full 1920x1080 canvas (16:9 sources map 1:1).
    """
    parts = []
    if crop is not None:
        x, y, w, h = crop
        parts.append(f"crop={w}:{h}:{x}:{y}")
    if layout == "fullbleed":
        box, pad = f"scale={W}:{H}", f"pad={W}:{H}:(ow-iw)/2:(oh-ih)/2"
    else:
        box, pad = "scale=1800:866", f"pad={W}:{H}:(ow-iw)/2:66"
    # speed > 1 fast-forwards: output timestamps are the source ones divided by speed
    parts.append(
        f"setpts=(PTS-STARTPTS)/{speed:.6f},{box}:force_original_aspect_ratio=decrease"
        f":flags=lanczos,eq=brightness=-0.035,{pad}:color=0x10182b")
    # tpad only covers frame-count rounding and a sparse last frame; a take that ends
    # early still falls short here
    parts.append(f"fps={FPS},tpad=stop_mode=clone:stop_duration={PAD_TOLERANCE}")
    return ",".join(parts)


def narration_filter() -> str:
    return f"adelay={round(LEAD * 1000)}:all=1,apad"


def header_chips(item: Planned, feedback: dict | None) -> tuple:
    segment = item.segment
    case = (PHASE_LABELS.get(segment.get("phase", ""), "") if feedback
            else segment.get("case", ""))
    return SEVERITIES.get((feedback or {}).get("severity", ""), ("", None)), case


def subtitle_state(lines: list, starts: list, frame_index: int):
    """The subtitle line on screen and how many of its chars have been spoken."""
    t = frame_index / FPS * 1000 - LEAD * 1000
    index = bisect.bisect_right(starts, t) - 1
    if index < 0 or t > lines[index][-1]["end_ms"] + 180:
        return None
    return lines[index], sum(1 for char in lines[index] if char["start_ms"] <= t)


def encode_frames(build: Path, segment_id: str, seconds: float, frames: Iterator[bytes],
                  decode_error: Callable[[], str]) -> Path:
    """Feed raw RGB frames to one ffmpeg encoder, writing clips/<id>.mp4.

    stderr goes to a temp file: an unread stderr PIPE deadlocks past 64KB.
    A failure inside the frame source is reported together with both ffmpeg logs.
    """
    clips = build / CLIPS_DIR
    clips.mkdir(exist_ok=True)
    output = clips / f"{segment_id}.mp4"
    encode_log = tempfile.TemporaryFile()
    encode = subprocess.Popen(
        ["ffmpeg", "-nostdin", "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
         "-s", f"{W}x{H}", "-r", str(FPS), "-i", "pipe:0", "-an", "-t", str(seconds),
         "-c:v", "libx264", "-preset", "fast", "-crf", "19", "-pix_fmt", "yuv420p",
         str(output)],
        stdin=subprocess.PIPE, stderr=encode_log)
    failure, broken = "", False
    try:
        for content in frames:
            encode.stdin.write(content)
    except RenderError as exc:
        failure = str(exc)
    except BrokenPipeError:
        broken = True
    finally:
        try:
            encode.stdin.close()
        except BrokenPipeError:
            broken = True
        encode.wait()
        encode_log.seek(0)
        error = encode_log.read().decode(errors="replace")
        encode_log.close()
    if failure or broken or encode.returncode or decode_error():
        parts = [failure or "video encoding failed:", decode_error(), error]
        raise RenderError("\n".join(part for part in parts if part))
    return output


def shot_frames(item: Planned, build: Path, feedback: dict | None, layout: str,
                chips: str, log: dict) -> Iterator[bytes]:
    from PIL import Image, ImageDraw
    segment, source = item.segment, item.source
    start, end = float(segment["start"]), float(segment["end"])
    if not 0 <= start < end <= source.duration + 0.1:
        raise RenderError(f"invalid recording interval: {segment['id']}")
    crop = segment.get("crop")
    if crop is not None:
        error = crop_error(segment["id"], crop, source.width, source.height)
        if error:
            raise RenderError(error)
    vf = segment_filter(crop, layout, item.speed)
    fonts = load_fonts()
    severity, case = header_chips(item, feedback)
    lines = group_lines(item.narration.chars)
    starts = [line[0]["start_ms"] for line in lines]
    repro_steps = list((feedback or {}).get("repro") or [])
    show_repro = bool(feedback) and segment.get("phase") == "repro" and bool(repro_steps)
    decode_log = tempfile.TemporaryFile()
    decode = subprocess.Popen(
        ["ffmpeg", "-nostdin", "-v", "error", "-ss", str(start), "-t", str(end - start),
         "-i", str(source.path), "-vf", vf, "-frames:v", str(round(item.seconds * FPS)),
         "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
        stdout=subprocess.PIPE, stderr=decode_log)
    frame_count = round(item.seconds * FPS)
    try:
        for frame_index in range(frame_count):
            content = decode.stdout.read(W * H * 3)
            if len(content) != W * H * 3:
                raise RenderError(
                    f"{segment['id']}: recording ends after {frame_index} of {frame_count} "
                    "frames; the take delivers less than its header promises (truncated "
                    f"recording, or a last frame gap over {PAD_TOLERANCE:g}s) -- re-record "
                    "the take or end the segment earlier")
            frame = Image.frombytes("RGB", (W, H), content)
            draw = ImageDraw.Draw(frame)
            header(draw, fonts, severity, case, segment["label"], chips)
            if show_repro:
                repro_panel(draw, fonts, repro_steps)
            state = subtitle_state(lines, starts, frame_index)
            if state is not None:
                subtitle(draw, fonts, state[0], layout, state[1])
            yield frame.tobytes()
    finally:
        decode.stdout.close()
        failed = decode.wait()
        decode_log.seek(0)
        if failed:
            log["decode"] = decode_log.read().decode(errors="replace")
        decode_log.close()


def card_frames(item: Planned, feedback: dict | None, chips: str) -> Iterator[bytes]:
    from PIL import ImageDraw
    segment = item.segment
    fonts = load_fonts()
    severity, case = header_chips(item, feedback)
    title = segment.get("title") or segment["text"]
    base = card_frame(fonts, title, severity, case, segment.get("label") or "", chips)
    narrated = item.narration if segment.get("text") not in (None, title) else None
    lines = group_lines(narrated.chars) if narrated else []
    starts = [line[0]["start_ms"] for line in lines]
    for frame_index in range(round(item.seconds * FPS)):
        state = subtitle_state(lines, starts, frame_index) if lines else None
        if state is None:
            yield base.tobytes()
            continue
        frame = base.copy()
        subtitle(ImageDraw.Draw(frame), fonts, state[0], "fullbleed", state[1])
        yield frame.tobytes()


def write_audio(item: Planned, build: Path) -> Path:
    """Narration for narrated segments, digital silence for silent cards."""
    wav = build / CLIPS_DIR / f"{item.segment['id']}.wav"
    if item.narration is None:
        run(["ffmpeg", "-nostdin", "-y", "-v", "error", "-f", "lavfi", "-i",
             "anullsrc=r=44100:cl=stereo", "-t", str(item.seconds),
             "-ar", "44100", "-ac", "2", "-c:a", "pcm_s16le", str(wav)])
    else:
        run(["ffmpeg", "-nostdin", "-y", "-v", "error", "-i", str(item.narration.mp3),
             "-af", narration_filter(), "-t", str(item.seconds),
             "-ar", "44100", "-ac", "2", "-c:a", "pcm_s16le", str(wav)])
    return wav


def render_item(item: Planned, build: Path, feedback: dict | None = None,
                layout: str = DEFAULT_LAYOUT, chips: str = DEFAULT_CHIPS) -> Path:
    log = {"decode": ""}
    if item.kind == "card":
        clip = encode_frames(build, item.segment["id"], item.seconds,
                             card_frames(item, feedback, chips), lambda: "")
    else:
        clip = encode_frames(build, item.segment["id"], item.seconds,
                             shot_frames(item, build, feedback, layout, chips, log),
                             lambda: log["decode"])
    write_audio(item, build)
    speed = f" {item.speed:.2f}x" if item.speed is not None else ""
    print(f"RENDERED {item.segment['id']}: {item.seconds:.2f}s{speed}", flush=True)
    return clip


def timeline_entry(item: Planned, start: float) -> dict:
    segment = item.segment
    entry = {"id": segment["id"], "kind": item.kind,
             "start": round(start, 3), "end": round(start + item.seconds, 3)}
    for key in ("label", "case"):
        if segment.get(key):
            entry[key] = segment[key]
    if item.kind == "card":
        entry["title"] = segment.get("title") or segment["text"]
        if segment.get("text"):
            entry["text"] = segment["text"]
        return entry
    entry.update({
        "source": segment["shot"],
        "source_start": segment["start"], "source_end": segment["end"],
        "speed": round(item.speed, 3), "source_sha256": item.take_digest,
    })
    if item.evidence_digest:
        entry["source_evidence_sha256"] = item.evidence_digest
    return entry


def loudnorm_finalize(raw: Path, final: Path) -> None:
    """Two-pass loudnorm (single pass drifts 1-1.5 LU); video stream copied."""
    probe = subprocess.run(
        ["ffmpeg", "-nostdin", "-i", str(raw), "-af",
         "loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json", "-f", "null", "-"],
        capture_output=True, text=True, encoding="utf-8", errors="replace")
    if probe.returncode:
        raise RenderError(f"loudness measurement failed:\n{probe.stderr[-1000:]}")
    try:
        raw_json = probe.stderr[probe.stderr.rindex("{"):probe.stderr.rindex("}") + 1]
        meas = json.loads(raw_json)
        values = {key: float(meas[key]) for key in (
            "input_i", "input_tp", "input_lra", "input_thresh"
        )}
        if not all(is_finite_number(v) for v in values.values()):
            raise ValueError(f"non-finite loudness values: {values}")
        af = ("loudnorm=I=-14:TP=-1.5:LRA=11:"
              f"measured_I={meas['input_i']}:measured_TP={meas['input_tp']}:"
              f"measured_LRA={meas['input_lra']}:measured_thresh={meas['input_thresh']}:linear=true")
    except (ValueError, KeyError, TypeError, json.JSONDecodeError) as exc:
        raise RenderError(
            f"loudness measurement returned unusable JSON ({exc}):\n{probe.stderr[-1000:]}"
        ) from exc
    run(["ffmpeg", "-nostdin", "-y", "-v", "error", "-i", str(raw), "-af", af,
         "-ar", "44100", "-ac", "2", "-c:a", "aac", "-b:a", "192k", "-c:v", "copy", str(final)])


def assemble(build: Path, clips: list, offset: float) -> Path:
    """Concatenate the clips, mux the narration and normalize loudness.

    The result is staged under a temporary name and renamed over
    screen_demo.mp4 only once it is complete, so an interrupted re-render never
    destroys the previous gated artifact.
    """
    parts = build / CLIPS_DIR
    video_list = parts / "_video.txt"
    write_text_atomic(video_list, "".join(f"file '{clip.name}'\n" for clip in clips))
    picture = parts / "_picture.mp4"
    run(["ffmpeg", "-nostdin", "-y", "-v", "error", "-f", "concat", "-safe", "0",
         "-i", str(video_list), "-c", "copy", "-movflags", "+faststart", str(picture)])
    audio_list = parts / "_audio.txt"
    write_text_atomic(audio_list, "".join(f"file '{clip.stem}.wav'\n" for clip in clips))
    narration_wav = parts / "_voice.wav"
    run(["ffmpeg", "-nostdin", "-y", "-v", "error", "-f", "concat", "-safe", "0",
         "-i", str(audio_list), "-c:a", "pcm_s16le", str(narration_wav)])
    assembled = parts / "_assembled.mp4"
    run(["ffmpeg", "-nostdin", "-y", "-v", "error", "-i", str(picture), "-i", str(narration_wav),
         "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac",
         "-ar", "44100", "-ac", "2", "-t", str(offset), str(assembled)])
    staging = build / STAGING_ARTIFACT
    try:
        loudnorm_finalize(assembled, staging)
        measured = duration(staging)
    except BaseException:
        staging.unlink(missing_ok=True)
        raise
    if abs(measured - offset) > 0.15:
        staging.unlink()
        raise RenderError(f"final duration {measured:.3f}s != expected {offset:.3f}s")
    os.replace(staging, build / "screen_demo.mp4")
    return build / "screen_demo.mp4"


def clear_stale(build: Path) -> None:
    """Drop a half-written artifact and stray temp files left by an interrupted run."""
    stale = [build / STAGING_ARTIFACT]
    for folder in (build, *(build / name for name in OUTPUT_DIRS)):
        for pattern in ("*.tmp", "*.part"):
            stale += folder.glob(pattern)
    for path in stale:
        path.unlink(missing_ok=True)


def cmd_render(build: Path) -> int:
    validation = validate(build)
    for note in validation.notes:
        print(f"OK {printable(note)}", flush=True)
    for warning in validation.warnings:
        print(f"WARN: {printable(warning)}", flush=True)
    if validation.errors:
        raise RenderError(
            "preflight failed; fix the material, not the thresholds:\n"
            + "\n".join(f"  - {error}" for error in validation.errors))
    episode = validation.episode
    segments = episode["segments"]
    feedback = episode.get("issue") if episode.get("intent") == "feedback" else None
    layout, chips = validation.layout, validation.chips

    clear_stale(build)
    planned = prepare(build, validation)
    issues = problems(planned)
    if issues:
        raise RenderError(
            "nothing rendered yet; fix these first:\n"
            + "\n".join(f"  - {issue}" for issue in issues)
        )
    print(f"PLAN {summary(planned)}", flush=True)
    tracks, timeline, retimed, offset = [], [], [], 0.0
    for item in planned:
        tracks.append(render_item(item, build, feedback, layout, chips))
        timeline.append(timeline_entry(item, offset))
        notice = retime_notice(item)
        if notice:
            retimed.append({"id": item.segment["id"], "speed": round(item.speed, 3)})
            note = "feedback.generated.md" if feedback is not None else "delivery.generated.md"
            print(f"WARN {notice}; it is disclosed in {note}", flush=True)
        offset += item.seconds

    final = assemble(build, tracks, offset)
    write_cover(build, final)
    timeline_path = build / "timeline.json"
    write_text_atomic(timeline_path, json.dumps(timeline, ensure_ascii=False, indent=2))
    cards = [{"start": item["start"], "end": item["end"]}
             for item in timeline if item["kind"] == "card"]
    report = quality_gate(final, build / "quality_gate", cards, timeline=timeline)
    report["episode"] = {"file": "episode.json", "sha256": content_sha256(episode)}
    report["timeline"] = {"file": "timeline.json", "sha256": sha256(timeline_path)}
    if feedback is not None:
        feedback_report_path = write_feedback_report(build, feedback, segments, report)
        markdown_path = write_feedback_markdown(build, feedback, segments, timeline, report,
                                                retimed)
        binding = bind_feedback_evidence(
            build / "quality_gate" / "report.json",
            report,
            feedback_report_path,
            markdown_path,
        )
        print(
            f"FEEDBACK {feedback_report_path} {markdown_path} "
            f"sha256={binding['sha256']} markdown_sha256={binding['markdown_sha256']}",
            flush=True,
        )
    else:
        note_path = write_delivery_note(build, episode, timeline, report, retimed)
        report["delivery"] = {"file": note_path.name, "sha256": sha256(note_path)}
        write_report(build / "quality_gate" / "report.json", report)
        print(f"NOTE {note_path}", flush=True)
    draft = build_review(build, final, timeline, report["video_sha256"])
    print(f"NOTE review packet: {draft.parent} -- look at sheet_*.png and frames/, "
          "complete critic.draft.json as visual-critic.json, then run "
          "verify_delivery.py", flush=True)
    print(f"COMPLETE {final} duration={duration(final):.3f}s "
          f"gate={report['status']} score={report['score']['total']}", flush=True)
    for notice in report["notices"]:
        print(f"NOTE {notice['code']}: {notice['message']}", flush=True)
    if report["status"] != "pass":
        for failure in report["hard_failures"]:
            print(f"HARD FAIL {failure['code']}: {failure['message']}", flush=True)
        return 1
    return 0


def write_cover(build: Path, final: Path) -> None:
    """cover.png is the frame at 2s. Seeking past the last frame makes ffmpeg write
    nothing and exit 0, so a video of 2s or shorter is sampled 0.1s before its end;
    the loudnorm pass stretches the audio past the video, so the video track's own
    length decides."""
    video_s = video_duration(final)
    at = "2" if video_s > 2 else f"{video_s - 0.1:.3f}"
    cover = build / "cover.png"
    cover.unlink(missing_ok=True)
    run(["ffmpeg", "-nostdin", "-y", "-v", "error", "-ss", at, "-i", str(final),
         "-frames:v", "1", str(cover)])
    if not cover.is_file() or cover.stat().st_size == 0:
        raise RenderError(f"no cover frame could be taken from {final} ({video_s:.3f}s)")


def load_timeline(timeline_path: Path) -> list[dict]:
    """Read a rendered timeline.json for gating the same mp4 again."""
    try:
        data = load_json_safe(timeline_path, reject_surrogates=False)
    except RenderError as exc:
        message = str(exc)
        if message.startswith(f"invalid JSON in {timeline_path}: "):
            detail = message[len(f"invalid JSON in {timeline_path}: "):]
            raise RenderError(f"cannot read timeline {timeline_path}: {detail}") from exc
        raise
    if not isinstance(data, list):
        raise RenderError(f"timeline must be a JSON array: {timeline_path}")
    return data


def card_intervals(timeline_path: Path, data: list | None = None) -> list[dict]:
    """Card intervals from a rendered timeline, for gating the same mp4 again."""
    if data is None:
        data = load_timeline(timeline_path)
    intervals = []
    for item in data:
        if not isinstance(item, dict) or item.get("kind") != "card":
            continue
        start, end = item.get("start"), item.get("end")
        if not (is_finite_number(start) and is_finite_number(end) and 0 <= start < end):
            raise RenderError(f"invalid card interval in {timeline_path}: {item!r}")
        intervals.append({"start": float(start), "end": float(end)})
    return intervals


def _has_render_bindings(report_path: Path) -> bool:
    if not report_path.is_file():
        return False
    try:
        existing = load_json_safe(report_path, reject_surrogates=False)
    except RenderError:
        return False
    return isinstance(existing, dict) and any(
        isinstance(existing.get(key), dict) and existing.get(key)
        for key in ("episode", "timeline", "delivery", "feedback")
    )


def cmd_gate(video: Path, work: Path, timeline: Path | None = None) -> int:
    check_tools()
    if not video.is_file():
        raise RenderError(f"missing video: {video}")
    target_report = work / "report.json"
    if _has_render_bindings(target_report):
        raise RenderError(
            f"refusing to overwrite render-bound report {target_report}; "
            "a render.py artifact is already gated by its own render -- "
            "use a separate --work directory for an attachment gate, or re-render with render.py"
        )
    timeline_data = load_timeline(timeline) if timeline else None
    exempt = card_intervals(timeline, timeline_data) if timeline else None
    report = quality_gate(video, work, exempt, timeline=timeline_data)
    print(f"GATE={report['status'].upper()} video={video} "
          f"score={report['score']['total']} profile={report['profile']} "
          f"report={target_report}", flush=True)
    for failure in report["hard_failures"]:
        print(f"HARD FAIL {failure['code']}: {printable(failure['message'])}", flush=True)
    for warning in report["warnings"]:
        print(f"WARN {warning['code']}: {printable(warning['message'])}", flush=True)
    for notice in report["notices"]:
        print(f"NOTE {notice['code']}: {printable(notice['message'])}", flush=True)
    flagged = {failure["code"] for failure in report["hard_failures"]}
    if timeline is None and flagged & {"B101", "T301", "T304", "E301"}:
        print("NOTE: if the flagged span sits inside a title or closing card, pass "
              "--timeline <build>/timeline.json", flush=True)
    if timeline is not None and report.get("exempt"):
        print(f"NOTE: {len(report['exempt']['intervals'])} card interval(s) were taken from "
              f"{timeline.name}; the gate cannot prove that timeline belongs to this video",
              flush=True)
    return 0 if report["status"] == "pass" else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    render_parser = sub.add_parser("render", help="render episode.json and run the gate")
    render_parser.add_argument("build", type=Path, help="build directory holding episode.json")
    gate_parser = sub.add_parser("gate", help="delivery gate for any mp4 (attachment gate)")
    gate_parser.add_argument("--video", type=Path, required=True)
    gate_parser.add_argument("--work", type=Path,
                             help="directory for report.json (default: "
                                  "quality_gate-attachment next to the video)")
    gate_parser.add_argument("--timeline", type=Path,
                             help="timeline.json of a render whose cards may stay static")
    args = parser.parse_args()
    try:
        if args.command == "render":
            return cmd_render(args.build.expanduser().resolve())
        timeline = args.timeline.expanduser().resolve() if args.timeline else None
        video = args.video.expanduser().resolve()
        work = (args.work.expanduser().resolve() if args.work
                else video.with_name("quality_gate-attachment"))
        return cmd_gate(video, work, timeline)
    except (RenderError, OSError) as exc:
        print(f"FAIL: {printable(str(exc))}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
