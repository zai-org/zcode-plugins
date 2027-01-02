#!/usr/bin/env python3
"""Fail-loud preflight for a delivery-video screen_demo build directory.

Usage: preflight.py <build-dir>

Runs everything render.py checks before its first frame. The episode structure
(structure, recordings, intervals, crops, recording evidence, narration lints) is
reported first and all at once; then the outputs the render would write are checked
against the takes, every narration is synthesized (cached by content) and the timing
plan printed: narration and footage length and the speed per segment, the video's
total length and its card share. It also pre-scans each shot slice for black/static
frames so B101/T301/T304 risks surface before rendering (pass --no-motion-check to
skip the slice scan). This script additionally holds the build-directory naming
convention. FAIL means fix the material, not the thresholds.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

import argparse

from dv_core import BUILD_NAME, RenderError, printable
from dv_episode import validate
from dv_plan import describe, predict_gate_risks, prepare, problems, retime_notice, summary


def finish(errors: list[str], warnings: list[str]) -> int:
    for warning in warnings:
        print(f"WARN: {printable(warning)}")
    for error in errors:
        print(f"FAIL: {printable(error)}")
    if errors:
        print(f"PREFLIGHT=FAIL issues={len(errors)}")
        return 1
    print(f"PREFLIGHT=PASS warnings={len(warnings)}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build", type=Path, help="screen_demo[-<slug>] build directory")
    parser.add_argument(
        "--no-motion-check",
        action="store_true",
        help="skip per-shot black/static frame pre-scan",
    )
    args = parser.parse_args()

    build_path = args.build.expanduser()
    build = build_path.resolve()
    report = validate(build)
    if build_path.is_dir() and not BUILD_NAME.fullmatch(build_path.name):
        report.errors.append(
            f"build directory {build_path.name!r} is rejected by preflight "
            "(render.py itself accepts any directory name); "
            "use screen_demo or screen_demo-<slug> (ASCII letters, digits, _ and -)"
        )
    for note in report.notes:
        print(f"OK {note}")
    if report.errors:
        return finish(report.errors, report.warnings)
    try:
        planned = prepare(build, report)
    except RenderError as exc:
        return finish([str(exc)], report.warnings)
    warnings = []
    for item in planned:
        print(f"PLAN {describe(item)}")
        if item.problem:
            continue
        notice = retime_notice(item)
        if notice:
            warnings.append(f"{notice}; render.py calls it out again and it is disclosed "
                            "in the generated note")
    print(f"PLAN {summary(planned)}")
    plan_errors = problems(planned)
    if not plan_errors and not args.no_motion_check:
        try:
            warnings.extend(predict_gate_risks(planned))
        except RenderError as exc:
            return finish([str(exc)], report.warnings + warnings)
    return finish(plan_errors, report.warnings + warnings)


if __name__ == "__main__":
    raise SystemExit(main())
