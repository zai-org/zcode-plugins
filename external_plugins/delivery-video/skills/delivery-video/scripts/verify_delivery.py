#!/usr/bin/env python3
"""Verify a rendered screen_demo delivery artifact and its quality evidence.

Usage: verify_delivery.py <build-dir>

Checks the final mp4 spec (h264/1920x1080/30fps/aac), decode integrity, the
quality-gate report bindings (the script, timeline, takes and generated note),
per-shot evidence files and the visual review record. FAIL means fix the material.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

import argparse
import json
import shutil

import dv_episode
from dv_core import (
    CRITIC_MIN_SCORE,
    DEMO_STAGE_KIND,
    DIMENSIONS,
    PROFILE,
    RenderError,
    check_media_streams,
    content_sha256,
    is_finite_number,
    load_json_safe,
    printable,
    run_json,
    sha256,
)
from dv_evidence import (
    ProbeCache,
    check_browser_evidence,
    check_demo_stage_evidence,
    check_evidence_size,
    load_evidence,
)
from dv_gate import decode_failure


def probe(path: Path) -> dict:
    return run_json([
        "ffprobe", "-v", "error",
        "-show_entries",
        "stream=codec_name,codec_type,width,height,avg_frame_rate:format=duration,size",
        "-of", "json", str(path),
    ])


def load_json(path: Path) -> object:
    return load_json_safe(path, reject_surrogates=True)


def bound_path(build: Path, name: object, fallback: str, errors: list[str], label: str):
    """Resolve a name from a JSON file inside the build, or report it and return None."""
    if not isinstance(name, str) or not name:
        name = fallback
    if dv_episode.has_unusable_chars(name):
        errors.append(f"{label} path contains a control character or lone surrogate: "
                      f"{ascii(name)}")
        return None
    path = (build / name).resolve()
    try:
        path.relative_to(build)
    except ValueError:
        errors.append(f"{label} path resolves outside the build directory: {name}")
        return None
    return path


def json_kind(value: object) -> str:
    """The JSON type of a report field, for the FAIL line that rejects it."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "a boolean"
    if isinstance(value, (int, float)):
        return "a number"
    if isinstance(value, str):
        return "a string"
    if isinstance(value, list):
        return "an array"
    return "an object"


def item_list_error(value: object, field: str, path: Path) -> str | None:
    """Why a report's warnings or notices cannot be listed, else None."""
    if not isinstance(value, list):
        return (f"quality report {field} must be an array of objects, "
                f"got {json_kind(value)}: {path}")
    for index, item in enumerate(value):
        if not isinstance(item, dict):
            return (f"quality report {field}[{index}] must be an object, "
                    f"got {json_kind(item)}: {path}")
    return None


def check_shot(prefix: str, shot: Path, evidence_path: Path, errors: list[str],
               cache: ProbeCache, source_kind: object = None) -> None:
    """The same evidence rules preflight and render applied before the take was used."""
    if not shot.is_file():
        errors.append(f"{prefix}: shot file is missing: {shot.name}")
        return
    report = dv_episode.Validation()
    evidence = load_evidence(prefix, evidence_path, report)
    if evidence is not None:
        if source_kind == "demo-stage" or (
            source_kind is None and evidence.get("kind") == DEMO_STAGE_KIND
        ):
            check_demo_stage_evidence(prefix, shot, report, cache, evidence)
        else:
            check_browser_evidence(prefix, shot, True, report, cache, evidence)
            try:
                width, height, _ = cache.probe(shot)
                check_evidence_size(prefix, evidence, width, height, report)
            except RenderError as exc:
                report.errors.append(f"{prefix}: shot unreadable: {exc}")
    errors.extend(report.errors)


def check_shot_evidence(build: Path, errors: list[str], warnings: list[str],
                        episode: object = None, episode_loaded: bool = False,
                        cache: ProbeCache | None = None) -> int:
    """Per-shot evidence check: browser/stage shots need a matching evidence file."""
    cache = cache or ProbeCache()
    if not episode_loaded:
        episode_path = build / "episode.json"
        if not episode_path.is_file():
            errors.append(f"missing {episode_path}")
            return 0
        try:
            episode = load_json(episode_path)
        except RenderError as exc:
            errors.append(str(exc))
            return 0
    if episode is None:
        return 0
    segments = episode.get("segments") if isinstance(episode, dict) else None
    if not isinstance(segments, list) or not segments:
        errors.append("episode.json has no segments")
        return 0

    checked = 0
    referenced: set[Path] = set()
    for index, segment in enumerate(segments):
        if not isinstance(segment, dict):
            errors.append(f"segments[{index}] must be an object")
            continue
        prefix = segment.get("id") or f"segments[{index}]"
        if segment.get("kind", "shot") == "card":
            continue
        shot_name = segment.get("shot")
        if not isinstance(shot_name, str) or not shot_name \
                or dv_episode.has_unusable_chars(shot_name):
            errors.append(f"{prefix}: shot must be a relative path")
            continue
        shot = (build / shot_name).resolve()
        try:
            shot.relative_to(build)
        except ValueError:
            errors.append(f"{prefix}: shot resolves outside the build directory")
            continue
        source_kind = segment.get("source")
        evidence_path = shot.with_suffix(".evidence.json")
        if evidence_path.is_file():
            referenced.add(evidence_path.resolve())
            check_shot(prefix, shot, evidence_path, errors, cache, source_kind)
            checked += 1
        elif source_kind in ("browser", "demo-stage"):
            errors.append(
                f"{prefix}: source={source_kind} but {evidence_path.name} is missing"
            )
        elif not shot.is_file():
            errors.append(f"{prefix}: shot file is missing: {shot.name}")

    for evidence_path in sorted(build.rglob("*.evidence.json")):
        if evidence_path.resolve() not in referenced:
            warnings.append(f"{evidence_path.name}: evidence not referenced by episode.json")
    return checked


def check_bindings(build: Path, episode: object, gate: dict, errors: list[str],
                   cache: ProbeCache | None = None):
    """The script, timeline, takes and generated note must still be what was rendered."""
    cache = cache or ProbeCache()
    binding = gate.get("episode")
    if not isinstance(binding, dict) or not binding.get("sha256"):
        errors.append(
            "quality report has no episode binding (rendered or re-gated before this "
            "check existed, or by the attachment gate); re-render with render.py"
        )
    elif isinstance(episode, dict) and binding["sha256"] != content_sha256(episode):
        errors.append("episode.json was edited after rendering (sha256 mismatch); re-render")

    timeline = None
    binding = gate.get("timeline")
    if not isinstance(binding, dict) or not binding.get("sha256"):
        errors.append("quality report has no timeline binding; re-render with render.py")
    else:
        path = bound_path(build, binding.get("file"), "timeline.json", errors, "timeline")
        if path is not None:
            if not path.is_file():
                errors.append(f"{path.name}: timeline is missing")
            elif cache.digest(path) != binding["sha256"]:
                errors.append(f"{path.name} was edited after rendering (sha256 mismatch); re-render")
            else:
                try:
                    timeline = load_json(path)
                except RenderError as exc:
                    errors.append(str(exc))
    if isinstance(timeline, list):
        for item in timeline:
            if not isinstance(item, dict) or not item.get("source_sha256"):
                continue
            name = item.get("source")
            if not isinstance(name, str) or not name:
                errors.append(f"{item.get('id')}: timeline entry names no source take")
                continue
            path = bound_path(build, name, "", errors, "take")
            if path is None:
                continue
            if not path.is_file():
                errors.append(f"{name}: take is missing")
            elif cache.digest(path) != item["source_sha256"]:
                errors.append(f"{name}: take changed after rendering (sha256 mismatch); "
                              "re-record or re-render")
            evidence_digest = item.get("source_evidence_sha256")
            if not evidence_digest:
                continue
            evidence_path = path.with_suffix(".evidence.json")
            if not evidence_path.is_file():
                errors.append(f"{evidence_path.name}: take evidence is missing")
            elif cache.digest(evidence_path) != evidence_digest:
                errors.append(f"{evidence_path.name}: take evidence changed after rendering "
                              "(sha256 mismatch)")

    feedback_bound = isinstance(gate.get("feedback"), dict) and bool(gate.get("feedback"))
    binding = gate.get("delivery")
    if isinstance(binding, dict) and binding.get("sha256"):
        path = bound_path(build, binding.get("file"), "delivery.generated.md", errors,
                          "delivery note")
        if path is not None:
            if not path.is_file():
                errors.append(f"{path.name}: delivery note is missing")
            elif sha256(path) != binding["sha256"]:
                errors.append(f"{path.name} was edited after rendering (sha256 mismatch)")
    elif not feedback_bound:
        errors.append(
            "quality report has no delivery note binding "
            "(quality_gate/report.json.delivery is missing); re-render with render.py"
        )
    return timeline if isinstance(timeline, list) else None


def check_feedback_report(build: Path, digest: str, gate: dict) -> list[str]:
    """Check feedback.json and feedback.generated.md against the gate binding."""
    errors: list[str] = []
    feedback_path = build / "feedback.json"
    if not feedback_path.is_file():
        return [f"feedback episode is missing {feedback_path.name}"]
    try:
        feedback = load_json(feedback_path)
    except RenderError as exc:
        return [str(exc)]
    if not isinstance(feedback, dict):
        return [f"feedback report must be an object: {feedback_path}"]
    artifact = feedback.get("artifact")
    if not isinstance(artifact, dict) or artifact.get("sha256") != digest:
        errors.append("feedback report is not bound to this artifact (sha256 mismatch)")
    gate_block = feedback.get("gate")
    if not isinstance(gate_block, dict) or gate_block.get("status") != "pass":
        errors.append("feedback report gate status is not 'pass'")
    segments = feedback.get("segments")
    phases = [
        item.get("phase")
        for item in (segments if isinstance(segments, list) else [])
        if isinstance(item, dict)
    ]
    if "actual" not in phases:
        errors.append("feedback report has no 'actual' segment")

    binding = gate.get("feedback") if isinstance(gate, dict) else None
    has_binding = isinstance(binding, dict) and bool(binding)
    if not has_binding:
        errors.append(
            "quality report has no feedback report binding "
            "(quality_gate/report.json.feedback is missing); re-render the feedback episode"
        )
        binding = {}
    if binding.get("report") not in (None, feedback_path.name):
        errors.append(
            "quality report feedback binding points at "
            f"{binding.get('report')!r}, expected {feedback_path.name!r}"
        )
    markdown_name = binding.get("markdown")
    if not isinstance(markdown_name, str) or not markdown_name:
        markdown_name = "feedback.generated.md"
    if dv_episode.has_unusable_chars(markdown_name):
        errors.append("feedback markdown path contains a control character or lone "
                      f"surrogate: {ascii(markdown_name)}")
        markdown_name = "feedback.generated.md"
    markdown_path = (build / markdown_name).resolve()
    try:
        markdown_path.relative_to(build)
    except ValueError:
        errors.append(
            "feedback markdown path resolves outside the build directory: "
            f"{markdown_name}"
        )
        markdown_path = build / "feedback.generated.md"
    if not markdown_path.is_file():
        errors.append(f"feedback markdown is missing: {markdown_path.name}")
    elif has_binding and binding.get("markdown_sha256") != sha256(markdown_path):
        errors.append(
            "feedback markdown was edited after rendering "
            f"({markdown_path.name} sha256 mismatch)"
        )
    if has_binding and binding.get("sha256") != content_sha256(feedback):
        errors.append(
            "feedback report content was edited after rendering "
            "(feedback.json sha256 mismatch); re-render or restore feedback.json"
        )
    return errors


def check_critic(build: Path, digest: str, timeline: object, length: float,
                 errors: list[str]) -> None:
    """The visual review is a record, not a formality: bound to this artifact,
    attributed to a reviewer, scored at the pass floor, and covering every segment,
    the opening and the ending."""
    path = build / "visual-critic.json"
    if not path.is_file():
        errors.append(
            f"missing visual review: {path} -- look at review/sheet_*.png and "
            "review/frames/, complete review/critic.draft.json, save it as "
            "visual-critic.json"
        )
        return
    try:
        critic = load_json(path)
    except RenderError as exc:
        errors.append(str(exc))
        return
    if not isinstance(critic, dict):
        errors.append(f"visual critic must be an object: {path}")
        return
    if critic.get("status") != "pass":
        errors.append(f"visual critic status is {critic.get('status')!r}")
    critical = critic.get("critical")
    if not isinstance(critical, list):
        errors.append(f"visual critic critical must be an array, got {json_kind(critical)}")
    elif critical:
        errors.append(f"visual critic has {len(critical)} critical item(s)")
    if critic.get("video_sha256") != digest:
        errors.append("visual critic video_sha256 does not match the current artifact")
    reviewer = critic.get("reviewer")
    if not isinstance(reviewer, str) or not reviewer.strip():
        errors.append("visual critic names no reviewer")
    dimensions = critic.get("dimensions")
    for name in DIMENSIONS:
        score = dimensions.get(name) if isinstance(dimensions, dict) else None
        if not is_finite_number(score) or not 0 <= score <= 1:
            errors.append(f"visual critic dimension {name} is not scored (a 0..1 number)")
        elif score < CRITIC_MIN_SCORE:
            errors.append(
                f"visual critic dimension {name} scores {score:.2f}, below the "
                f"{CRITIC_MIN_SCORE:g} pass floor: fix the material or record the problem "
                "under critical"
            )
    frames = critic.get("reviewed_frames")
    if not isinstance(frames, list) or not frames:
        errors.append("visual critic lists no reviewed frames")
        return
    times = []
    for frame in frames:
        if not isinstance(frame, dict):
            errors.append("visual critic reviewed_frames entries must be objects")
            continue
        value = frame.get("time_s")
        if is_finite_number(value):
            times.append(float(value))
        name = frame.get("frame")
        if name is None:
            continue
        target = bound_path(build, name, "", errors, "reviewed frame")
        if target is not None and not target.is_file():
            errors.append(f"visual critic reviewed frame does not exist: {name}")
    if isinstance(timeline, list):
        for item in timeline:
            if not isinstance(item, dict):
                continue
            try:
                start, end = float(item["start"]), float(item["end"])
            except (KeyError, TypeError, ValueError):
                continue
            if not any(start - 0.05 <= time <= end + 0.05 for time in times):
                errors.append(f"visual critic reviewed no frame inside segment {item.get('id')}")
    if length > 0 and not any(time <= 1.0 for time in times):
        errors.append("visual critic reviewed no frame in the first second")
    if length > 0 and not any(time >= length - 1.0 for time in times):
        errors.append(
            "visual critic reviewed no frame in the last second; "
            "the video must end on a result state"
        )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build", type=Path, help="screen_demo[-<slug>] build directory")
    args = parser.parse_args()

    build = args.build.expanduser().resolve()
    video = build / "screen_demo.mp4"
    errors: list[str] = []
    warnings: list[str] = []

    missing_tools = [
        name for name in ("ffmpeg", "ffprobe") if shutil.which(name) is None
    ]
    if missing_tools:
        return fail(
            [
                f"{name} is not on PATH; install ffmpeg and make sure both binaries are available"
                for name in missing_tools
            ],
            warnings,
        )

    if not video.is_file() or video.stat().st_size == 0:
        return fail([f"missing or empty artifact: {video}"], warnings)

    try:
        data = probe(video)
    except (RenderError, json.JSONDecodeError) as exc:
        return fail([str(exc)], warnings)
    streams = data.get("streams") or []
    _, _, _, stream_hard, stream_warnings = check_media_streams(streams)
    errors.extend(item["message"] for item in stream_hard)
    warnings.extend(item["message"] for item in stream_warnings)

    raw_duration = data.get("format", {}).get("duration")
    length = 0.0
    try:
        parsed_duration = float(raw_duration)
    except (TypeError, ValueError):
        parsed_duration = None
    if parsed_duration is None or not is_finite_number(parsed_duration) or parsed_duration <= 1:
        errors.append(f"invalid duration: {raw_duration}")
    else:
        length = parsed_duration
    try:
        broken = decode_failure(video)
    except RenderError as exc:
        return fail([str(exc)], warnings)
    if broken:
        errors.append(f"decode integrity: {broken}")

    report_path = build / "quality_gate" / "report.json"
    gate: dict = {}
    notices: list[str] = []
    score: object = None
    if not report_path.is_file():
        errors.append(f"missing quality report: {report_path}")
    else:
        malformed = False
        try:
            loaded = load_json(report_path)
        except RenderError as exc:
            errors.append(str(exc))
            malformed = True
        else:
            if isinstance(loaded, dict):
                gate = loaded
            else:
                errors.append(f"quality report must be an object: {report_path}")
                malformed = True
        if not malformed:
            if gate.get("status") != "pass":
                errors.append(f"quality gate status is {gate.get('status')!r} in {report_path}")
            hard = gate.get("hard_failures")
            if not isinstance(hard, list):
                errors.append(f"quality report hard_failures must be an array, "
                              f"got {json_kind(hard)}: {report_path}")
            elif hard:
                errors.append(f"quality gate has {len(hard)} hard failure(s) in {report_path}")
            if gate.get("profile") != PROFILE:
                errors.append(
                    f"quality report profile is {gate.get('profile')!r}; "
                    "re-render with render.py"
                )
            checks = gate.get("checks")
            if not isinstance(checks, dict):
                errors.append(f"quality report checks must be an object, "
                              f"got {json_kind(checks)}: {report_path}")
            elif not is_finite_number(checks.get("loudness_lufs")):
                loudness = checks.get("loudness_lufs")
                state = ("missing" if "loudness_lufs" not in checks else json_kind(loudness))
                errors.append(
                    f"loudness was never measured for this artifact (loudness_lufs is {state}); "
                    "re-render: an unmeasurable artifact now fails the gate as L102"
                )
            for field, label, target in (("warnings", "quality warning ", warnings),
                                         ("notices", "", notices)):
                problem = item_list_error(gate.get(field), field, report_path)
                if problem:
                    errors.append(problem)
                else:
                    target.extend(f"{label}{item.get('code')}: {item.get('message')}"
                                  for item in gate[field])
            score_block = gate.get("score")
            score = score_block.get("total") if isinstance(score_block, dict) else score_block
            if not is_finite_number(score):
                errors.append(f"quality report score.total must be a number, "
                              f"got {json_kind(score)}: {report_path}")
                score = None
    digest = sha256(video)
    if gate and gate.get("video_sha256") != digest:
        errors.append(
            "quality report is not bound to this artifact "
            "(video_sha256 missing or mismatched); re-render with render.py"
        )
    episode_path = build / "episode.json"
    episode = None
    episode_loaded = False
    if not episode_path.is_file():
        errors.append(f"missing {episode_path}")
        episode_loaded = True
    else:
        try:
            episode = load_json(episode_path)
        except RenderError as exc:
            errors.append(str(exc))
        episode_loaded = True
    cache = ProbeCache()
    timeline = check_bindings(build, episode, gate, errors, cache) if gate else None
    binding = gate.get("feedback") if isinstance(gate, dict) else None
    feedback_episode = isinstance(episode, dict) and episode.get("intent") == "feedback"
    if feedback_episode or (isinstance(binding, dict) and binding):
        errors.extend(check_feedback_report(build, digest, gate))
    check_critic(build, digest, timeline, length, errors)

    evidence_checked = check_shot_evidence(
        build, errors, warnings, episode=episode, episode_loaded=episode_loaded, cache=cache
    )
    segment_count = len(timeline) if isinstance(timeline, list) else 0
    for notice in notices:
        print(f"NOTE: {printable(notice)}")
    for warning in warnings:
        print(f"WARN: {printable(warning)}")
    if errors:
        return fail(errors, [])
    print(
        f"DELIVERY=PASS video={video} duration={length:.3f}s "
        f"sha256={digest} score={score} profile={gate.get('profile')} "
        f"segments={segment_count} evidence_checked={evidence_checked} report={report_path}"
    )
    return 0


def fail(errors: list[str], warnings: list[str]) -> int:
    for warning in warnings:
        print(f"WARN: {printable(warning)}")
    for error in errors:
        print(f"FAIL: {printable(error)}")
    print(f"DELIVERY=FAIL issues={len(errors)}")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
