#!/usr/bin/env python3
"""Recording evidence rules — the same ones for preflight, render and verify — and
the per-take cache that keeps a take shared by several segments from being probed
and hashed once per segment."""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING

from dv_core import (
    DEMO_STAGE_KIND,
    EVIDENCE_KINDS,
    FPS,
    RenderError,
    duration,
    is_finite_number,
    load_json_safe,
    probe_video,
    sha256,
)

if TYPE_CHECKING:
    from dv_episode import Validation


class ProbeCache:
    """One ffprobe and one sha256 per take path, however many segments share it."""

    def __init__(self) -> None:
        self._probes: dict[Path, tuple[int, int, float]] = {}
        self._durations: dict[Path, float] = {}
        self._digests: dict[Path, str] = {}

    def probe(self, path: Path) -> tuple[int, int, float]:
        if path not in self._probes:
            self._probes[path] = probe_video(path)
            self._durations[path] = self._probes[path][2]
        return self._probes[path]

    def duration(self, path: Path) -> float:
        if path not in self._durations:
            self._durations[path] = duration(path)
        return self._durations[path]

    def digest(self, path: Path) -> str:
        if path not in self._digests:
            self._digests[path] = sha256(path)
        return self._digests[path]


def load_evidence(prefix: str, path: Path, report: Validation) -> dict | None:
    try:
        evidence = load_json_safe(path, reject_surrogates=False)
    except RenderError as exc:
        message = str(exc)
        if message.startswith(f"invalid JSON in {path}: "):
            detail = message[len(f"invalid JSON in {path}: "):]
            report.errors.append(f"{prefix}: invalid evidence JSON {path.name}: {detail}")
        else:
            report.errors.append(f"{prefix}: {message}")
        return None
    if not isinstance(evidence, dict):
        report.errors.append(f"{prefix}: evidence must be an object: {path.name}")
        return None
    return evidence


def check_duration_match(prefix: str, source: Path, recorded: object, report: Validation,
                         actual: float | None = None) -> bool:
    try:
        actual_s = duration(source) if actual is None else actual
        recorded_s = float(recorded)
        if isinstance(recorded, bool) or not is_finite_number(recorded_s):
            raise ValueError(f"non-finite duration {recorded!r}")
    except (RenderError, TypeError, ValueError) as exc:
        report.errors.append(f"{prefix}: evidence duration unreadable: {exc}")
        return False
    if abs(actual_s - recorded_s) > 0.2:
        report.errors.append(
            f"{prefix}: evidence duration {recorded_s:.2f}s != source {actual_s:.2f}s"
        )
    return True


def check_browser_evidence(prefix: str, source: Path, declared: bool,
                           report: Validation, cache: ProbeCache | None = None,
                           evidence: dict | None = None) -> dict | None:
    """Browser source recordings need a matching <shot>.evidence.json. A caller that
    already read the file passes it as `evidence`."""
    before = len(report.errors)
    if evidence is None:
        path = source.with_suffix(".evidence.json")
        if not path.is_file():
            if declared:
                report.errors.append(
                    f"{prefix}: browser shot needs {path.name}; "
                    "record with a scripted browser screencast tool that writes evidence"
                )
            return None
        evidence = load_evidence(prefix, path, report)
        if evidence is None:
            return None
    kind = evidence.get("kind")
    if not isinstance(kind, str) or kind not in EVIDENCE_KINDS:
        report.errors.append(f"{prefix}: evidence kind {kind!r} is not a browser recording")
    port = evidence.get("port")
    if port is not None and (not isinstance(port, int) or isinstance(port, bool) or port <= 0):
        report.errors.append(f"{prefix}: evidence port {port!r} must be a positive integer")
    if evidence.get("video") not in (None, source.name):
        report.errors.append(
            f"{prefix}: evidence video {evidence.get('video')!r} does not match {source.name}"
        )
    digest = cache.digest(source) if cache else sha256(source)
    if evidence.get("sha256") != digest:
        report.errors.append(f"{prefix}: evidence sha256 does not match {source.name}")
    actual_dur = cache.duration(source) if cache else None
    check_duration_match(prefix, source, evidence.get("video_s"), report, actual=actual_dur)
    try:
        frames = int(evidence.get("frames") or 0)
    except (TypeError, ValueError):
        frames = 0
    if frames < 1:
        report.errors.append(f"{prefix}: evidence has no captured frames")
    if len(report.errors) == before:
        report.notes.append(
            f"{prefix}: evidence kind={kind} port={port} frames={frames} "
            f"sha={str(evidence.get('sha256'))[:12]}"
        )
    return evidence


def check_demo_stage_evidence(prefix: str, source: Path, report: Validation,
                              cache: ProbeCache | None = None,
                              evidence: dict | None = None) -> None:
    """Headless stage recording: kind=demo-stage-recording, self-checks all passed.
    A caller that already read the file passes it as `evidence`."""
    before = len(report.errors)
    if evidence is None:
        path = source.with_suffix(".evidence.json")
        if not path.is_file():
            report.errors.append(
                f"{prefix}: demo-stage shot needs {path.name}; "
                "record with a headless scripted-stage tool that writes evidence"
            )
            return
        evidence = load_evidence(prefix, path, report)
        if evidence is None:
            return
    if evidence.get("kind") != DEMO_STAGE_KIND:
        report.errors.append(
            f"{prefix}: evidence kind {evidence.get('kind')!r} is not a demo-stage recording"
        )
    if evidence.get("status") != "passed":
        report.errors.append(
            f"{prefix}: demo-stage evidence status {evidence.get('status')!r} != 'passed'"
        )
    checks = evidence.get("checks")
    if not isinstance(checks, list) or not checks:
        report.errors.append(f"{prefix}: demo-stage evidence has no self-checks")
    else:
        failed = []
        for index, item in enumerate(checks):
            if not isinstance(item, dict):
                failed.append(f"checks[{index}] is not an object")
            elif item.get("passed") is not True:
                failed.append(str(item.get("id")))
        if failed:
            report.errors.append(f"{prefix}: demo-stage self-checks failed: {', '.join(failed)}")
    capture = evidence.get("capture")
    if not isinstance(capture, dict):
        report.errors.append(f"{prefix}: demo-stage evidence lacks capture block")
        capture = {}
    if capture.get("headless") is not True:
        report.errors.append(
            f"{prefix}: demo-stage recording must be headless (capture.headless=true)"
        )
    if capture.get("window_visible") is not False:
        report.errors.append(
            f"{prefix}: demo-stage window was visible; recording must not steal focus"
        )
    video = evidence.get("video")
    if not isinstance(video, dict):
        report.errors.append(f"{prefix}: demo-stage evidence lacks video block")
        return
    digest = cache.digest(source) if cache else sha256(source)
    if video.get("sha256") != digest:
        report.errors.append(f"{prefix}: evidence sha256 does not match {source.name}")
    if video.get("fps") != FPS:
        report.errors.append(f"{prefix}: demo-stage evidence fps {video.get('fps')!r} != {FPS}")
    frames = video.get("frames")
    if not isinstance(frames, int) or isinstance(frames, bool) or frames < 1:
        report.errors.append(f"{prefix}: demo-stage evidence has no captured frames")
    actual_dur = cache.duration(source) if cache else None
    if check_duration_match(prefix, source, video.get("duration_s"), report, actual=actual_dur) \
            and len(report.errors) == before:
        scene = evidence.get("scene")
        report.notes.append(
            f"{prefix}: demo-stage scene={(scene or {}).get('id') if isinstance(scene, dict) else None} "
            f"frames={frames} sha={str(video.get('sha256'))[:12]}"
        )


def check_evidence_size(prefix: str, evidence: dict | None, width: int, height: int,
                        report: Validation) -> None:
    """Browser/window evidence carries a size; demo-stage evidence does not."""
    if evidence is None:
        return
    if [width, height] != [1920, 1080]:
        report.errors.append(
            f"{prefix}: evidence-backed source must be 1920x1080, got {width}x{height}"
        )
    if evidence.get("size") != [width, height]:
        report.errors.append(
            f"{prefix}: evidence size {evidence.get('size')!r} != source {width}x{height}"
        )
