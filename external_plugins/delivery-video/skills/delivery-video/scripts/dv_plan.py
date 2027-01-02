#!/usr/bin/env python3
"""What a render plans before its first frame: nothing it writes may be a take, every
narration is synthesized (cached by content) and every segment timed. preflight.py
prints the plan, render.py refuses to go on while it has a problem."""

from __future__ import annotations

import asyncio
import concurrent.futures
import dataclasses
from pathlib import Path

from dv_core import (
    CARD_DEFAULT,
    CLIPS_DIR,
    SPEED_NOTICE,
    STAGING_ARTIFACT,
    RenderError,
    same_file_key,
    sha256,
)
from dv_episode import Source, Validation, speed_error
from dv_gate import (
    BLACK_THRESHOLDS,
    FREEZE_RATIO_HARD,
    FREEZE_THRESHOLDS,
    card_overrun,
    scan_video_slice,
)
from dv_tts import Narration, cache_files, synth

# Only segments with a single clear active window get a concrete start/end suggestion.
_MIN_ACTIVE_SLICE_S = 0.25


@dataclasses.dataclass
class Planned:
    """One segment with its narration ready; `problem` is set when its speed is
    out of range, so there is no clip to render for it."""
    segment: dict
    seconds: float
    source: Source | None = None
    narration: Narration | None = None
    speed: float | None = None
    take_digest: str | None = None
    evidence_digest: str | None = None
    problem: str | None = None

    @property
    def kind(self) -> str:
        return self.segment.get("kind", "shot")


def plan_segments(build: Path, segments: list, sources: dict, voice: str,
                  rate: str) -> list[Planned]:
    """Phase 1 of a render: a segment with a bad speed costs no render time. Take
    fingerprints are taken here, before anything could touch a take."""
    planned, take_digests = [], {}
    for segment in segments:
        narration = None
        if segment.get("text"):
            narration = asyncio.run(synth(segment, voice, rate, build))
        if segment.get("kind", "shot") == "card":
            seconds = narration.seconds if narration else float(
                segment.get("duration", CARD_DEFAULT))
            planned.append(Planned(segment, seconds, narration=narration))
            continue
        source = sources[segment["id"]]
        if source.path not in take_digests:
            evidence = source.path.with_suffix(".evidence.json")
            take_digests[source.path] = (
                sha256(source.path), sha256(evidence) if evidence.is_file() else None)
        take_digest, evidence_digest = take_digests[source.path]
        span = float(segment["end"]) - float(segment["start"])
        planned.append(Planned(segment, narration.seconds, source, narration,
                               span / narration.seconds, take_digest, evidence_digest,
                               speed_error(segment, narration.seconds)))
    return planned


def seconds_by_kind(planned: list[Planned]) -> tuple[float, float]:
    """The video's planned length and how much of it is cards."""
    total = sum(item.seconds for item in planned)
    return total, sum(item.seconds for item in planned if item.kind == "card")


def guard_outputs(build: Path, segments: list, sources: dict, voice: str, rate: str) -> None:
    """Last line of defence for takes: nothing the render is about to write may be a
    take, however the take's path is spelled (case, symlinks)."""
    takes = {same_file_key(source.path) for source in sources.values()}
    outputs = [build / name for name in (
        "screen_demo.mp4", STAGING_ARTIFACT, "timeline.json", "cover.png",
        "delivery.generated.md", "feedback.json", "feedback.generated.md")]
    outputs += [build / "quality_gate" / "report.json", build / "review" / "critic.draft.json"]
    outputs += [build / CLIPS_DIR / name for name in (
        "_video.txt", "_audio.txt", "_picture.mp4", "_voice.wav", "_assembled.mp4")]
    for segment in segments:
        segment_id = segment["id"]
        outputs += [build / CLIPS_DIR / f"{segment_id}.mp4",
                    build / CLIPS_DIR / f"{segment_id}.wav"]
        outputs += [build / "review" / "frames" / f"{segment_id}-{mark}.png"
                    for mark in ("start", "mid", "end")]
        if segment.get("text"):
            outputs += list(cache_files(build, segment_id, segment["text"], voice, rate))
    hits = sorted(str(path) for path in outputs if same_file_key(path) in takes)
    if hits:
        raise RenderError("refusing to render: these outputs would overwrite a take: "
                          + ", ".join(hits))


def prepare(build: Path, validation: Validation) -> list[Planned]:
    """What both entry points do once the structure validates: make sure nothing the
    render writes is a take, then plan every segment."""
    episode = validation.episode
    voice, rate = episode["voice"], episode.get("rate", "+5%")
    guard_outputs(build, episode["segments"], validation.sources, voice, rate)
    return plan_segments(build, episode["segments"], validation.sources, voice, rate)


def problems(planned: list[Planned]) -> list[str]:
    """Everything that stops the render before its first frame, the gate's C301
    included: the plan already knows the video's length and its card share."""
    found = [item.problem for item in planned if item.problem]
    overrun = card_overrun(*seconds_by_kind(planned))
    if overrun:
        found.append(f"C301: {overrun}")
    return found


def retime_notice(item: Planned) -> str | None:
    """The notice for a segment played away from real time, else None."""
    if item.speed is None or SPEED_NOTICE[0] <= item.speed <= SPEED_NOTICE[1]:
        return None
    return (f"{item.segment['id']}: playback {item.speed:.2f}x -- the footage is "
            f"{'fast-forwarded' if item.speed > 1 else 'slowed down'}")


def _active_ranges(span: float, bad_spans: list[dict]) -> list[tuple[float, float]]:
    """Complement of bad spans inside [0, span], sorted by source time."""
    merged: list[tuple[float, float]] = []
    for item in sorted(bad_spans, key=lambda s: s["start"]):
        s = max(0.0, float(item["start"]))
        e = min(span, float(item["end"]))
        if e <= s:
            continue
        if merged and s <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], e))
        else:
            merged.append((s, e))
    active: list[tuple[float, float]] = []
    cursor = 0.0
    for s, e in merged:
        if s - cursor >= _MIN_ACTIVE_SLICE_S:
            active.append((cursor, s))
        cursor = max(cursor, e)
    if span - cursor >= _MIN_ACTIVE_SLICE_S:
        active.append((cursor, span))
    return active


def predict_gate_risks(planned: list[Planned]) -> list[str]:
    """Pre-scan planned shot slices for black/freeze risks that would fail B101/T301/T304
    after a full render. Runs in parallel across shot segments and returns advisory
    warnings with concrete source ranges; never blocks preflight on its own because
    burned subtitles and re-encoding can slightly shift pixel diffs."""
    shots = [item for item in planned if item.kind == "shot" and item.source is not None
             and item.speed and not item.problem]
    if not shots:
        return []

    def _scan_one(item: Planned) -> tuple[Planned, list[dict], list[dict], str | None]:
        seg = item.segment
        blacks, freezes, scan_err = scan_video_slice(
            item.source.path, float(seg["start"]), float(seg["end"]),
            seg.get("crop"), speed=item.speed,
        )
        return item, blacks, freezes, scan_err

    scanned: list[tuple[Planned, list[dict], list[dict], str | None]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=min(4, len(shots))) as pool:
        futures = [pool.submit(_scan_one, item) for item in shots]
        for future in futures:
            scanned.append(future.result())

    warnings: list[str] = []
    black_hard = BLACK_THRESHOLDS[0]
    freeze_hard = FREEZE_THRESHOLDS[0]
    total_footage = sum(item.seconds for item in shots)
    projected_freeze_s = 0.0

    for item, blacks, freezes, scan_err in scanned:
        seg = item.segment
        seg_id = seg["id"]
        if scan_err:
            warnings.append(
                f"{seg_id}: preflight motion pre-scan could not inspect this slice "
                f"({scan_err}); render may fail while reading frames"
            )
            continue
        src_start = float(seg["start"])
        span = float(seg["end"]) - src_start
        speed = item.speed

        if blacks:
            worst = max(blacks, key=lambda s: s["end"] - s["start"])
            rendered_s = (worst["end"] - worst["start"]) / speed
            if rendered_s >= black_hard:
                warnings.append(
                    f"{seg_id}: gate risk B101 -- black frames at source "
                    f"{src_start + worst['start']:.2f}-{src_start + worst['end']:.2f}s "
                    f"(~{rendered_s:.1f}s rendered >= {black_hard:g}s); trim or re-record"
                )

        if freezes:
            rendered_lengths = [(s["end"] - s["start"]) / speed for s in freezes]
            seg_freeze_s = sum(rendered_lengths)
            projected_freeze_s += seg_freeze_s
            worst = max(freezes, key=lambda s: s["end"] - s["start"])
            worst_rendered = (worst["end"] - worst["start"]) / speed
            if worst_rendered >= freeze_hard:
                active = _active_ranges(span, freezes)
                if active:
                    best = max(active, key=lambda pair: pair[1] - pair[0])
                    hint = (f"try trimming to moving range "
                            f"{src_start + best[0]:.2f}-{src_start + best[1]:.2f}s "
                            "(or split / close on a card)")
                else:
                    hint = ("the whole range is static -- keep the page moving, keep the shot "
                            "under 2s, or close on a kind='card' segment")
                warnings.append(
                    f"{seg_id}: gate risk T301 -- static frames at source "
                    f"{src_start + worst['start']:.2f}-{src_start + worst['end']:.2f}s "
                    f"(~{worst_rendered:.1f}s rendered >= {freeze_hard:g}s at {speed:.2f}x); {hint}"
                )

    if total_footage > 0 and projected_freeze_s / total_footage >= FREEZE_RATIO_HARD:
        warnings.append(
            f"gate risk T304 -- static frames cover ~{projected_freeze_s / total_footage:.0%} "
            f"of planned footage (~{projected_freeze_s:.1f}s of {total_footage:.1f}s, "
            f"gate fails at {FREEZE_RATIO_HARD:.0%}); trim idle spans or close on a card"
        )
    return warnings


def describe(item: Planned) -> str:
    """One plan line per segment: what it shows and how its narration fits it."""
    segment = item.segment
    if item.kind == "card":
        shown = f"narration {item.seconds:.2f}s" if item.narration else f"{item.seconds:.2f}s"
        return f"{segment['id']}: card, {shown}"
    footage = float(segment["end"]) - float(segment["start"])
    return (f"{segment['id']}: narration {item.seconds:.2f}s, footage {footage:.2f}s, "
            f"speed {item.speed:.2f}x")


def summary(planned: list[Planned]) -> str:
    total, cards = seconds_by_kind(planned)
    return (f"{len(planned)} segment(s), {total:.2f}s in total "
            f"(footage {total - cards:.2f}s, cards {cards:.2f}s)")
