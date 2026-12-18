#!/usr/bin/env python3
"""The one episode validator: preflight reports it and render refuses to run without it."""

from __future__ import annotations

import dataclasses
import shutil
import unicodedata
from pathlib import Path

from dv_core import (
    ALLOWED_SOURCES,
    CARD_DEFAULT,
    CARD_MAX,
    CARD_MIN,
    CARD_TITLE_MAX,
    CHIP_POSITIONS,
    DEFAULT_CHIPS,
    DEFAULT_LAYOUT,
    H,
    LABEL_MAX,
    LATIN_WIDTH,
    LAYOUTS,
    LEAD,
    OUTPUT_DIRS,
    RATE,
    SEGMENT_ID,
    SEGMENT_KINDS,
    SPEED_MAX,
    SPEED_MIN,
    SPEED_NOTICE,
    TAIL,
    W,
    RenderError,
    check_edge_tts_version,
    check_pillow,
    crop_error,
    feedback_errors,
    font_path,
    is_finite_number,
    is_renderer_output,
    load_json_safe,
)
from dv_evidence import (
    ProbeCache,
    check_browser_evidence,
    check_demo_stage_evidence,
    check_evidence_size,
)
from dv_lint import (
    AI_CLICHE_PATTERNS,
    INTERNAL_TERMS,
    POLYPHONES,
    Polyphone,
    check_length,
    check_polyphones,
    check_redline,
    covers,
    polyphone_hit,
    speech_units,
)


@dataclasses.dataclass
class Source:
    path: Path
    width: int
    height: int
    duration: float
    evidence: dict | None


@dataclasses.dataclass
class Validation:
    errors: list[str] = dataclasses.field(default_factory=list)
    warnings: list[str] = dataclasses.field(default_factory=list)
    notes: list[str] = dataclasses.field(default_factory=list)
    episode: dict = dataclasses.field(default_factory=dict)
    sources: dict[str, Source] = dataclasses.field(default_factory=dict)
    layout: str = DEFAULT_LAYOUT
    chips: str = DEFAULT_CHIPS

    @property
    def ok(self) -> bool:
        return not self.errors


def load_episode(path: Path) -> dict:
    if not path.is_file():
        raise RenderError(f"missing {path}")
    data = load_json_safe(path, reject_surrogates=True)
    if not isinstance(data, dict):
        raise RenderError("episode.json must be an object")
    return data


def has_unusable_chars(text: str) -> bool:
    """Control characters and lone surrogates never belong in a take's path."""
    return any(unicodedata.category(char) in ("Cc", "Cs") for char in text)


def speed_error(segment: dict, seconds: float) -> str | None:
    """Playback rate implied by a narration length and a footage range, with the
    lengths that would keep the segment near real time."""
    start, end = float(segment["start"]), float(segment["end"])
    footage = end - start
    speed = footage / seconds
    if SPEED_MIN <= speed <= SPEED_MAX:
        return None
    low, high = SPEED_NOTICE
    shortest = max(LEAD + TAIL, footage / high)
    longest = max(LEAD + TAIL, footage / low)
    narration = f"{shortest:.1f}-{longest:.1f}s" if shortest < longest else f"{longest:.1f}s"
    return (f"{segment['id']}: recording speed {speed:.2f}x outside "
            f"{SPEED_MIN:g}x..{SPEED_MAX:g}x (footage {footage:.2f}s, narration {seconds:.2f}s); "
            f"near real time ({low:g}x-{high:g}x) it needs about "
            f"{low * seconds:.1f}-{high * seconds:.1f}s of footage or {narration} of narration "
            "-- split the segment or cut information, never force it")


def chip_units(text: str) -> float:
    """Width of a chip's text in CJK-character units; a Latin character is about half."""
    return sum(LATIN_WIDTH if char.isascii() else 1.0
               for char in text if not char.isspace())


def legacy_cache_names(build: Path) -> list[str]:
    """Files from the pre-content-addressed cache (tts/<id>.mp3|.json); ignored."""
    names = [path.name for path in (build / "tts").glob("*")
             if path.is_file() and path.suffix in (".mp3", ".json") and "." not in path.stem]
    return sorted(names)


def _valid_evidence_scalar(value: object) -> bool:
    return isinstance(value, str) or is_finite_number(value)


def valid_evidence(evidence: dict) -> bool:
    for key, value in evidence.items():
        if not isinstance(key, str) or not key.strip():
            return False
        if isinstance(value, list):
            if not all(_valid_evidence_scalar(item) for item in value):
                return False
        elif not _valid_evidence_scalar(value):
            return False
    return True


def narration_text_error(text: object, required: bool) -> str | None:
    if text is None and not required:
        return None
    if not isinstance(text, str) or not text.strip():
        return "text must be a non-empty string"
    if "\n" in text or "\r" in text:
        return "text must be one paragraph without newlines"
    return None


def card_errors(segment: dict, narrated: bool) -> list[str]:
    """A card is renderer-made: a title, optional narration and no footage."""
    segment_id = segment["id"]
    errors: list[str] = []
    title = segment.get("title")
    if title is not None and (not isinstance(title, str) or not title.strip()
                              or "\n" in title or "\r" in title):
        errors.append(f"{segment_id}: card title must be a single non-empty line")
    elif isinstance(title, str) and speech_units(title) > CARD_TITLE_MAX:
        errors.append(
            f"{segment_id}: card title is too long for the frame "
            f"({speech_units(title):.0f} units, max {CARD_TITLE_MAX})"
        )
    if title is None and not narrated:
        errors.append(f"{segment_id}: card needs a title or narration")
    for key in ("shot", "source", "crop", "start", "end"):
        if segment.get(key) is not None:
            errors.append(f"{segment_id}: a card has no footage; drop {key!r}")
    duration_val = segment.get("duration", CARD_DEFAULT)
    if not narrated:
        if not is_finite_number(duration_val) or not CARD_MIN <= duration_val <= CARD_MAX:
            errors.append(
                f"{segment_id}: card duration must be a number within "
                f"{CARD_MIN:g}..{CARD_MAX:g}s"
            )
    elif "duration" in segment:
        errors.append(
            f"{segment_id}: duration applies to silent cards; "
            "a narrated card follows its narration"
        )
    return errors


def validate_episode(build: Path, episode: dict, report: Validation) -> Validation:
    build = build.expanduser().resolve()
    voice_value = episode.get("voice")
    rate_value = episode.get("rate", "+5%")
    if not (isinstance(voice_value, str) and voice_value.strip()):
        report.errors.append("voice must be a non-empty string")
    if not (isinstance(rate_value, str) and RATE.fullmatch(rate_value)):
        report.errors.append(f"rate must look like +5% or -10%, got {rate_value!r}")
    report.layout = episode.get("layout", DEFAULT_LAYOUT)
    if report.layout not in LAYOUTS:
        report.errors.append(
            f"layout must be one of {sorted(LAYOUTS)}, got {report.layout!r}"
        )
    report.chips = episode.get("chips", DEFAULT_CHIPS)
    if report.chips not in CHIP_POSITIONS:
        report.errors.append(
            f"chips must be one of {sorted(CHIP_POSITIONS)}, got {report.chips!r}"
        )
    evidence = episode.get("evidence")
    if evidence is not None and (not isinstance(evidence, dict) or not valid_evidence(evidence)):
        report.errors.append(
            "evidence must be an object of version facts (git_sha, environment, ticket ids) "
            "with string, number or list values"
        )

    segments = episode.get("segments")
    if not isinstance(segments, list) or not segments:
        report.errors.append("segments must be a non-empty array")
        return report

    cache = ProbeCache()
    seen_ids: set[str] = set()
    texts: list[str] = []
    for index, segment in enumerate(segments):
        if not isinstance(segment, dict):
            report.errors.append(f"segments[{index}]: must be an object")
            continue
        segment_id = segment.get("id")
        if not isinstance(segment_id, str) or not SEGMENT_ID.fullmatch(segment_id):
            report.errors.append(
                f"segments[{index}]: id must be ASCII letters/digits/_/- and start alphanumeric"
            )
            continue
        folded = segment_id.casefold()
        if folded in seen_ids:
            report.errors.append(f"{segment_id}: duplicate id")
            continue
        seen_ids.add(folded)

        kind = segment.get("kind", "shot")
        if kind not in SEGMENT_KINDS:
            report.errors.append(
                f"{segment_id}: kind must be one of {list(SEGMENT_KINDS)}, got {kind!r}"
            )
            continue
        label = segment.get("label")
        if (kind == "shot" or label is not None) and not (isinstance(label, str) and label.strip()):
            report.errors.append(f"{segment_id}: label must be a non-empty string")
        elif isinstance(label, str) and chip_units(label) > LABEL_MAX:
            report.errors.append(
                f"{segment_id}: label is too long for the chip row "
                f"({chip_units(label):.1f} units, max {LABEL_MAX:g}; a Latin character "
                "counts about half a unit)"
            )
        case = segment.get("case")
        if case is not None and not (isinstance(case, str) and case.strip()):
            report.errors.append(f"{segment_id}: case must be a non-empty string")
        elif isinstance(case, str) and chip_units(case) > LABEL_MAX:
            report.errors.append(
                f"{segment_id}: case is too long for the chip row "
                f"({chip_units(case):.1f} units, max {LABEL_MAX:g}; a Latin character "
                "counts about half a unit)"
            )
        text = segment.get("text")
        text_error = narration_text_error(text, required=kind == "shot")
        if text_error:
            report.errors.append(f"{segment_id}: {text_error}")
        elif isinstance(text, str):
            texts.append(text)
        if kind == "card":
            narrated = isinstance(text, str) and text_error is None
            report.errors.extend(card_errors(segment, narrated=narrated))
            continue

        shot = segment.get("shot")
        if not isinstance(shot, str) or not shot.strip() or has_unusable_chars(shot):
            report.errors.append(f"{segment_id}: shot must be a relative path")
            continue
        shot_path = Path(shot)
        if shot_path.is_absolute() or ".." in shot_path.parts:
            report.errors.append(f"{segment_id}: shot must stay inside the build directory")
            continue
        source_kind = segment.get("source")
        if source_kind is not None and not (isinstance(source_kind, str)
                                            and source_kind in ALLOWED_SOURCES):
            report.errors.append(
                f"{segment_id}: source must be one of {sorted(ALLOWED_SOURCES)}, got {source_kind!r}"
            )
            continue
        source = (build / shot_path).resolve()
        try:
            relative = source.relative_to(build)
        except ValueError:
            report.errors.append(f"{segment_id}: shot resolves outside the build directory")
            continue
        if is_renderer_output(relative):
            report.errors.append(
                f"{segment_id}: shot {shot} is a file the renderer writes into this build; "
                f"keep takes out of {', '.join(OUTPUT_DIRS)}/ and away from the output file names"
            )
            continue
        if not source.is_file() or source.stat().st_size == 0:
            report.errors.append(f"{segment_id}: missing or empty recording {source}")
            continue
        if source_kind == "demo-stage":
            check_demo_stage_evidence(segment_id, source, report, cache=cache)
            evidence_obj = None
        else:
            evidence_obj = check_browser_evidence(
                segment_id, source, source_kind == "browser", report, cache=cache
            )

        start = segment.get("start")
        end = segment.get("end")
        if not is_finite_number(start) or not is_finite_number(end):
            report.errors.append(f"{segment_id}: start and end must be numbers")
            continue
        if start < 0 or end <= start:
            report.errors.append(
                f"{segment_id}: require 0 <= start < end, got {start}..{end}"
            )
            continue
        try:
            width, height, source_duration = cache.probe(source)
        except RenderError as exc:
            report.errors.append(str(exc))
            continue
        report.sources[segment_id] = Source(source, width, height, source_duration, evidence_obj)
        check_evidence_size(segment_id, evidence_obj, width, height, report)
        if width < W or height < H:
            report.warnings.append(
                f"{segment_id}: source {width}x{height} is smaller than the {W}x{H} canvas "
                f"and will be upscaled; record at {W}x{H} or larger"
            )
        if end > source_duration + 0.1:
            report.errors.append(
                f"{segment_id}: interval ends at {end:.2f}s beyond source duration "
                f"{source_duration:.2f}s"
            )
            continue
        crop = segment.get("crop")
        if crop is not None:
            error = crop_error(segment_id, crop, width, height)
            if error:
                report.errors.append(error)
        report.notes.append(
            f"{segment_id}: {shot} {start:.2f}-{end:.2f}s "
            f"source={width}x{height} duration={source_duration:.2f}s"
        )

    report.errors.extend(feedback_errors(episode, segments))
    if texts:
        check_redline(texts, report)
        check_polyphones(texts, report)
        check_length(texts, report)
    legacy = legacy_cache_names(build)
    if legacy:
        report.warnings.append(
            "legacy TTS cache files are ignored and can be deleted: " + ", ".join(legacy)
        )
    return report


def validate(build: Path) -> Validation:
    """Every structural rule for a build directory, collected instead of raised.
    Narration timing needs the narration itself, so dv_plan checks it next."""
    build = build.expanduser().resolve()
    report = Validation()
    missing = [name for name in ("ffmpeg", "ffprobe") if shutil.which(name) is None]
    for executable in missing:
        report.errors.append(f"{executable} is not on PATH; install ffmpeg and make sure "
                             "both binaries are on PATH")
    for check in (check_edge_tts_version, check_pillow, font_path):
        try:
            check()
        except RenderError as exc:
            report.errors.append(str(exc))
    if not build.is_dir():
        report.errors.append(f"missing build directory: {build}")
        return report
    if missing:
        return report
    try:
        report.episode = load_episode(build / "episode.json")
    except RenderError as exc:
        report.errors.append(str(exc))
        return report
    return validate_episode(build, report.episode, report)
