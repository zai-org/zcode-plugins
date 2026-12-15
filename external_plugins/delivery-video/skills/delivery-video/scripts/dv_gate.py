#!/usr/bin/env python3
"""The deterministic delivery gate; hard failures make status=fail."""

from __future__ import annotations

import concurrent.futures
import json
import re
import subprocess
from pathlib import Path

from dv_core import (
    CARD_SHARE_MAX,
    CARD_SHORT_VIDEO_ALLOWANCE,
    PROFILE,
    RenderError,
    check_media_streams,
    is_finite_number,
    probe_json,
    sha256,
    write_text_atomic,
)

BLACK_FILTER = "blackdetect=d=0.5:pix_th=0.05"
FREEZE_FILTER = "freezedetect=n=-60dB:d=0.5"
SILENCE_FILTER = "silencedetect=n=-35dB:d=2"
BLACK_THRESHOLDS = (1.0, 0.3, "B101")
FREEZE_THRESHOLDS = (2.0, 0.8, "T301")
SILENCE_THRESHOLDS = (5.0, 2.0, "E301")
FREEZE_RATIO_HARD = 0.20


def card_allowance(total: float, card_s: float) -> float:
    """Seconds of cards a video may carry: a quarter of it, or in a short video up
    to the allowance — but never more card time than real footage."""
    return max(CARD_SHARE_MAX * total, min(CARD_SHORT_VIDEO_ALLOWANCE, total - card_s))


def card_overrun(total: float, card_s: float) -> str | None:
    """The C301 failure of a video whose cards exceed the allowance, else None."""
    if card_s <= card_allowance(total, card_s):
        return None
    return (f"static cards take {card_s:.1f}s of a {total:.1f}s video; "
            f"cards may cover {CARD_SHARE_MAX:.0%} of the video, or up "
            f"to {CARD_SHORT_VIDEO_ALLOWANCE:g}s in a short video when "
            "the footage runs longer -- cards frame the result, they "
            "must not carry the demo")


def parse_detects(log: str, prefix: str | None = None) -> list[dict]:
    """Parse ffmpeg silencedetect/blackdetect/freezedetect key=value lines.

    blackdetect prints no space after the colon; silencedetect/freezedetect do.
    When `prefix` is given ('black', 'freeze', 'silence'), only matching events
    are extracted so combined filtergraphs stay separated.
    A span still open at EOF has *_start with no *_end (kept, closed by caller).
    """
    if prefix in (None, "start"):
        start_re = re.compile(r"(\w+)_start: ?([\d.]+)")
        end_re = re.compile(r"(\w+)_end: ?([\d.]+)")
    else:
        token = re.escape(prefix)
        start_re = re.compile(rf"(?:\.|^|\s){token}_start: ?([\d.]+)")
        end_re = re.compile(rf"(?:\.|^|\s){token}_end: ?([\d.]+)")
    events, current = [], {}
    for line in log.splitlines():
        for match in start_re.finditer(line):
            current = {"start": float(match.group(match.lastindex))}
        for match in end_re.finditer(line):
            current["end"] = float(match.group(match.lastindex))
            if "start" in current:
                events.append(current)
                current = {}
    if "start" in current:
        events.append(current)
    return events


def close_open_spans(spans: list[dict], total: float) -> list[dict]:
    if total > 0:
        for span in spans:
            if "end" not in span:
                span["end"] = max(span["start"], total)
    return spans


def subtract(spans: list[dict], exempt: list[dict]) -> list[dict]:
    """Cut the exempt intervals out of every detected span."""
    kept: list[dict] = []
    for span in spans:
        pieces = [(span["start"], span["end"])]
        for interval in exempt:
            remaining = []
            for start, end in pieces:
                if interval["end"] <= start or interval["start"] >= end:
                    remaining.append((start, end))
                    continue
                if interval["start"] > start:
                    remaining.append((start, interval["start"]))
                if interval["end"] < end:
                    remaining.append((interval["end"], end))
            pieces = remaining
        kept.extend({"start": start, "end": end}
                    for start, end in pieces if end - start >= 0.05)
    return kept


def scan_video_slice(source: Path, start: float, end: float,
                     crop: list[int] | None = None,
                     speed: float = 1.0) -> tuple[list[dict], list[dict], str | None]:
    """Scan a selected take range for black and static spans in one ffmpeg pass.
    Returns (black_spans, freeze_spans, error_note) with timestamps in source-slice
    seconds (0..span). Slow playback scales down the minimum detect window so short
    source spans that stretch past thresholds on screen are still caught."""
    span = end - start
    min_d = max(0.15, min(0.5, 0.5 * speed)) if speed > 0 else 0.5
    vf_parts = []
    if crop is not None:
        x, y, w, h = crop
        vf_parts.append(f"crop={w}:{h}:{x}:{y}")
    vf_parts.append(f"blackdetect=d={min_d:.2f}:pix_th=0.05,freezedetect=n=-60dB:d={min_d:.2f}")
    try:
        scan = subprocess.run(
            ["ffmpeg", "-nostdin", "-v", "info", "-ss", f"{start:.3f}", "-t", f"{span:.3f}",
             "-i", str(source), "-vf", ",".join(vf_parts), "-an", "-f", "null", "-"],
            capture_output=True, text=True, encoding="utf-8", errors="replace")
    except OSError as exc:
        raise RenderError(f"could not run ffmpeg: {exc}") from exc
    if scan.returncode != 0:
        tail = " ".join(line.strip() for line in scan.stderr.splitlines()[-3:] if line.strip())
        return [], [], f"ffmpeg exit {scan.returncode}" + (f": {tail[-200:]}" if tail else "")
    blacks = close_open_spans(parse_detects(scan.stderr, "black"), span)
    freezes = close_open_spans(parse_detects(scan.stderr, "freeze"), span)
    return blacks, freezes, None


NULL_MUXER_NOTE = re.compile(r"^\[(null|out#0/null) @|non monotonically increasing dts to muxer")


def decode_failure(video: Path) -> str | None:
    """Why a whole-file decode is not clean, else None.

    ffmpeg exits 0 on a file that breaks off mid-stream, so the decode runs with
    -xerror and its error-level lines are read as well. The null sink's own
    complaint about repeated timestamps is not a decode error: a screen
    recording can carry duplicate dts and still be intact.
    """
    try:
        decode = subprocess.run(
            ["ffmpeg", "-nostdin", "-v", "error", "-xerror", "-i", str(video), "-f", "null", "-"],
            capture_output=True, text=True, encoding="utf-8", errors="replace")
    except OSError as exc:
        raise RenderError(f"could not run ffmpeg: {exc}") from exc
    lines, skipped = [], False
    for line in decode.stderr.splitlines():
        text = line.strip()
        if not text:
            continue
        if NULL_MUXER_NOTE.search(text):
            skipped = True
        elif "Last message repeated" in text and skipped:
            continue
        else:
            skipped = False
            lines.append(text)
    if decode.returncode == 0 and not lines:
        return None
    tail = lines[-6:]
    while len(tail) > 1 and sum(map(len, tail)) > 600:
        tail.pop(0)
    return (f"whole-file decode is not clean (ffmpeg exit {decode.returncode})"
            + (f": {'; '.join(tail)}" if tail else ""))


def _run_ffmpeg_scan(args: list[str]) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(
            args, capture_output=True, text=True, encoding="utf-8", errors="replace")
    except OSError as exc:
        raise RenderError(f"could not run ffmpeg: {exc}") from exc


def container_seconds(value: object) -> float | None:
    """ffprobe's container duration as a positive finite number of seconds, else None."""
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        return None
    try:
        seconds = float(value)
    except (ValueError, OverflowError):
        return None
    return seconds if is_finite_number(seconds) and seconds > 0 else None


def scan_failure(code: str, name: str, left_unevaluated: str,
                 scan: subprocess.CompletedProcess) -> dict:
    """A scan ffmpeg could not run to the end says which checks it left unevaluated."""
    tail = scan.stderr.strip()[-300:]
    return {"code": code,
            "message": f"{name} scan did not complete (ffmpeg exit {scan.returncode}), so "
                       f"{left_unevaluated} not evaluated" + (f": {tail}" if tail else "")}


def _segments_for_spans(spans: list[dict], timeline: list[dict] | None) -> list[str]:
    """Map offending spans to shot segment IDs by interval overlap (excluding cards)."""
    if not timeline:
        return []
    found: list[str] = []
    for span in spans:
        span_start, span_end = float(span["start"]), float(span["end"])
        matched_span: list[str] = []
        fallback_span: list[str] = []
        for item in timeline:
            if not isinstance(item, dict) or item.get("kind") == "card":
                continue
            try:
                start, end = float(item["start"]), float(item["end"])
            except (KeyError, TypeError, ValueError):
                continue
            overlap = min(span_end, end) - max(span_start, start)
            seg_id = str(item.get("id") or "")
            if not seg_id:
                continue
            if overlap > 0.05:
                matched_span.append(seg_id)
            elif overlap > 0.0:
                fallback_span.append(seg_id)
        for seg_id in (matched_span or fallback_span):
            if seg_id not in found:
                found.append(seg_id)
    return found


def _evaluate_spans(name: str, spans: list[dict], total: float, card_s: float,
                    cards: list[dict], thresholds: tuple[float, float, str],
                    hard: list[dict], warnings: list[dict], checks: dict,
                    timeline: list[dict] | None = None) -> None:
    hard_s, warn_s, code = thresholds
    closed = close_open_spans(spans, total)
    trimmed = subtract(closed, cards)
    lengths = [s["end"] - s["start"] for s in trimmed]
    checks[f"{name}_spans"] = [
        {"start": round(s["start"], 2), "end": round(s["end"], 2)} for s in trimmed]
    if not lengths:
        return
    longest = max(lengths)
    peak_spans = [s for s in trimmed if s["end"] - s["start"] == longest]
    seg_ids = _segments_for_spans(peak_spans, timeline)
    where = ", ".join(f"{s['start']:.1f}" for s in peak_spans)
    seg_note = f" (segment {', '.join(seg_ids)})" if seg_ids else ""
    if longest >= hard_s:
        hard.append({"code": code,
                     "message": f"longest {name} span {longest:.1f}s >= {hard_s}s at "
                                f"{where}{seg_note}"})
    elif longest >= warn_s:
        warnings.append({"code": code,
                         "message": f"longest {name} span {longest:.1f}s{seg_note}"})
    footage = total - card_s
    if name == "freeze" and footage > 0 and sum(lengths) / footage >= FREEZE_RATIO_HARD:
        hard.append({"code": "T304",
                     "message": f"frozen frames are {sum(lengths)/footage:.0%} of the footage; "
                                "cut waiting segments"})


def quality_gate(video: Path, work: Path, exempt: list[dict] | None = None,
                 timeline: list[dict] | None = None) -> dict:
    """Deterministic delivery gate; hard failures make status=fail.

    `exempt` holds in-video intervals that are static and silent by design
    (cards); they are cut out of every detected span before thresholds apply.
    """
    try:
        work.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise RenderError(f"cannot create the gate report directory {work}: {exc}") from exc
    notices, checks = [], {}
    info = probe_json(video)
    streams = info.get("streams") or []
    fmt = info.get("format") or {}
    total = container_seconds(fmt.get("duration"))
    cards = sorted(({"start": max(0.0, float(item["start"])),
                     "end": max(0.0, float(item["end"]))} for item in exempt or []),
                   key=lambda item: item["start"])
    card_s = (sum(max(0.0, min(item["end"], total) - item["start"]) for item in cards)
              if total is not None else None)

    video_stream, audio_stream, spec, hard, warnings = check_media_streams(streams)
    if spec:
        checks["spec"] = spec
    if total is None:
        reported = fmt.get("duration")
        hard.append({
            "code": "M105",
            "message": (
                f"container duration {reported!r} is not a positive number of seconds"
                if reported is not None else "the container reports no duration"
            ) + "; black, freeze, silence, cards and bitrate cannot be judged -- "
              "remux the video to mp4 or re-render with render.py",
        })

    if total is not None:
        bits = int(fmt.get("size") or 0) * 8
        kbps = bits / total / 1000
        checks["bitrate_kbps"] = round(kbps)
        if kbps < 1000:
            notices.append({
                "code": "M111",
                "message": (
                    f"bitrate density {kbps:.0f} kbps is low for dense 1080p "
                    "content; inspect text at 1:1 before publishing"
                ),
            })
        overrun = card_overrun(total, card_s)
        if overrun:
            hard.append({"code": "C301", "message": overrun})

    tasks: dict[str, tuple] = {"decode": (decode_failure, (video,))}
    if video_stream is not None and total is not None:
        tasks["video_scan"] = (_run_ffmpeg_scan, ([
            "ffmpeg", "-nostdin", "-v", "info", "-i", str(video),
            "-vf", f"{BLACK_FILTER},{FREEZE_FILTER}", "-an", "-f", "null", "-",
        ],))
    if audio_stream is not None:
        tasks["loudnorm"] = (_run_ffmpeg_scan, ([
            "ffmpeg", "-nostdin", "-i", str(video), "-filter_complex",
            "loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json", "-f", "null", "-",
        ],))
    if audio_stream is not None and total is not None:
        tasks["silence"] = (_run_ffmpeg_scan, ([
            "ffmpeg", "-nostdin", "-v", "info", "-i", str(video),
            "-af", SILENCE_FILTER, "-vn", "-f", "null", "-",
        ],))

    results: dict[str, object] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(tasks)) as pool:
        futures = {name: pool.submit(fn, *args) for name, (fn, args) in tasks.items()}
        for name, future in futures.items():
            results[name] = future.result()

    broken = results["decode"]
    if broken:
        hard.insert(0, {"code": "M104", "message": broken})

    if audio_stream is not None:
        ebur = results["loudnorm"]
        parsed_loudness = False
        if ebur.returncode == 0 and "{" in ebur.stderr and "}" in ebur.stderr:
            try:
                raw_json = ebur.stderr[ebur.stderr.rindex("{"):ebur.stderr.rindex("}") + 1]
                meas = json.loads(raw_json)
                integrated = float(meas["input_i"])
                parsed_loudness = is_finite_number(integrated)
            except (ValueError, KeyError, TypeError, json.JSONDecodeError):
                parsed_loudness = False
        if parsed_loudness:
            checks["loudness_lufs"] = integrated
            if not -30 <= integrated <= -5:
                hard.append({"code": "L101",
                             "message": f"integrated loudness {integrated:.1f} LUFS outside [-30,-5]"})
        else:
            checks["loudness_lufs"] = None
            hard.append({"code": "L102",
                         "message": f"loudness could not be measured (ffmpeg exit "
                                    f"{ebur.returncode}), so L101 was not evaluated: "
                                    f"{ebur.stderr.strip()[-300:]}"})

    if "video_scan" in results:
        scan = results["video_scan"]
        if scan.returncode != 0:
            hard.append(scan_failure("M106", "black and freeze",
                                     "B101, T301 and T304 were", scan))
        else:
            _evaluate_spans("black", parse_detects(scan.stderr, "black"), total, card_s, cards,
                            BLACK_THRESHOLDS, hard, warnings, checks, timeline)
            _evaluate_spans("freeze", parse_detects(scan.stderr, "freeze"), total, card_s, cards,
                            FREEZE_THRESHOLDS, hard, warnings, checks, timeline)

    if "silence" in results:
        scan = results["silence"]
        if scan.returncode != 0:
            hard.append(scan_failure("E103", "silence", "E301 was", scan))
        else:
            _evaluate_spans("silence", parse_detects(scan.stderr, "silence"), total, card_s,
                            cards, SILENCE_THRESHOLDS, hard, warnings, checks, timeline)

    status = "fail" if hard else "pass"
    score = max(0, 100 - 10 * len(hard) - 2 * len(warnings))
    report = {"profile": PROFILE, "status": status, "video": video.name,
              "video_sha256": sha256(video),
              "duration_s": round(total, 3) if total is not None else None,
              "hard_failures": hard, "warnings": warnings, "notices": notices,
              "score": {"total": score}, "checks": checks}
    if cards:
        report["exempt"] = {
            "intervals": [{"start": round(item["start"], 3), "end": round(item["end"], 3)}
                          for item in cards],
            "seconds": None if card_s is None else round(card_s, 3),
        }
    write_text_atomic(work / "report.json", json.dumps(report, ensure_ascii=False, indent=2))
    return report
