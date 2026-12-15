"""Guster CLI entry point: read commands and argument parser."""

from __future__ import annotations

import argparse
import sys
from typing import Any, Dict, Optional, Sequence

from . import __version__
from .cli_ops import (
    cmd_apply,
    cmd_credentials,
    cmd_export,
    cmd_hub,
    cmd_init,
    cmd_plan,
    cmd_state,
    cmd_zones,
)
from .cli_state import (
    CliUsageError,
    append_metric,
    build_config,
    do_scan,
    doctor_exit_code,
    ensure_state,
    evaluate,
    filter_policy_result,
    last_metric,
    load_previous_registry,
    load_registry,
    metrics_reference_line,
    parse_filter_flags,
    print_counts,
    print_scan_summary,
    print_trend,
    prune_state_dir,
    registry_shape_error,
    scan_and_evaluate,
    state_dir_from,
    trend_snapshots,
    write_findings,
)
from .config import (
    cli_roots,
    default_state_dir,
    load_config,
    parse_max_depth,
    parse_roots,
    parse_zones,
    resolve_root,
)
from .executor import ApplyError
from .metrics import metric_line
from .report import render_compact_report, render_report, render_status
from .util import json_dumps


def _add_io_flags(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--state-dir", default=None, help="Guster state directory.")
    parser.add_argument("--json", action="store_true", help="Emit JSON.")
    parser.add_argument("--quiet", action="store_true", help="Only print errors.")


def _add_scan_flags(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--root", action="append", default=None, help="Workspace root; repeatable.")
    parser.add_argument(
        "--scope",
        choices=["auto", "machine", "hub", "project", "group"],
        default="auto",
        help="Context scope: machine (default), hub, one project, or a group of projects.",
    )
    parser.add_argument("--hub", default=None, help="Guster Hub path.")
    _add_io_flags(parser)


def cmd_status(args: argparse.Namespace) -> int:
    config = build_config(args)
    registry = load_registry(config)
    cached = registry is not None
    if registry is None:
        registry, previous, _ = do_scan(config, write=True)
    policy_result: Optional[Dict[str, Any]] = None
    if cached:
        metric_result = last_metric(config)
    else:
        result = evaluate(registry, config, previous_registry=previous)
        policy_result = result["policy"]
        metric_result = result["metrics"]
    if args.json:
        print(
            json_dumps(
                {
                    "registry": {
                        "plugin": registry.get("plugin"),
                        "generated_at": registry.get("generated_at"),
                        "hub": registry.get("hub"),
                        "workspaces": registry.get("workspaces"),
                        "summary": registry.get("summary"),
                    },
                    "metrics": metric_result,
                    "cached": cached,
                    "findings": None if policy_result is None else len(policy_result["findings"]),
                    "scope": registry.get("scope"),
                    "state_dir": str(config.state_dir),
                    "zones": registry.get("zones", []),
                    "unconfigured": bool(registry.get("unconfigured")),
                    "auto_roots": bool(registry.get("auto_roots")),
                }
            )
        )
    elif not args.quiet:
        # When freshly evaluated, `metric_line` prints the full CHI + per-dim
        # line right below, so don't duplicate a bare CHI headline inside render_status.
        print(render_status(registry, metric_result if cached else None))
        if policy_result is None:
            print("cached registry; run `guster doctor` for a fresh evaluation")
        elif metric_result is not None:
            print(metric_line(metric_result))
            print(f"findings: {len(policy_result['findings'])}")
    return 0


def cmd_scan(args: argparse.Namespace) -> int:
    config = build_config(args)
    registry, _, _ = do_scan(config, write=not args.no_write)
    if args.json:
        print(json_dumps(registry))
    elif not args.quiet:
        print_scan_summary(registry, config)
    return 0


def _add_filter_flags(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--severity",
        default=None,
        help="Minimum severity threshold (critical|high|medium|low|info) or comma-separated levels.",
    )
    parser.add_argument(
        "--rule",
        default=None,
        help="Filter findings by rule name (comma-separated).",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=None,
        metavar="N",
        help="Maximum number of findings to emit.",
    )
    parser.add_argument(
        "--compact",
        action="store_true",
        help="Emit one-line compact output per finding for low-token agent patrols.",
    )


def cmd_doctor(args: argparse.Namespace) -> int:
    parse_filter_flags(severity=args.severity, rule=args.rule, limit=args.limit)
    _, registry, result = scan_and_evaluate(
        args,
        write_registry=not args.no_write,
        write_policy=not args.no_write,
    )
    policy_view, matched = filter_policy_result(
        result["policy"],
        severity=args.severity,
        rule=args.rule,
        limit=args.limit,
    )
    if args.json:
        print(json_dumps(policy_view, pretty=not args.compact))
    elif not args.quiet:
        if args.compact:
            print(render_compact_report(policy_view, result["metrics"]))
        else:
            print(render_report(registry, policy_view, result["metrics"]))
    return doctor_exit_code(matched)


def cmd_score(args: argparse.Namespace) -> int:
    config, _, result = scan_and_evaluate(
        args,
        write_registry=not args.no_write,
        write_metric=not args.no_write,
    )
    metric_result = result["metrics"]
    fail_reason: Optional[str] = None
    if args.fail_under is not None:
        chi = metric_result.get("chi")
        if chi is None:
            fail_reason = "CHI is not computable; no dimension has evidence"
        elif chi < args.fail_under:
            fail_reason = f"CHI {chi} is below --fail-under {args.fail_under}"
    if fail_reason is not None and args.json:
        payload: Dict[str, Any] = {"ok": False, "error": fail_reason, "metrics": metric_result}
        if args.trend:
            payload["trend"] = trend_snapshots(config)
        print(json_dumps(payload))
        return 2
    if args.json:
        if args.trend:
            print(json_dumps({**metric_result, "trend": trend_snapshots(config)}))
        else:
            print(json_dumps(metric_result))
    elif not args.quiet:
        chi = metric_result.get("chi")
        headline = f"Guster Context Health: {'n/a' if chi is None else chi} / 100"
        unscored = metric_result.get("unscored_dims") or []
        if unscored:
            scored = len(metric_result.get("scored_dims") or [])
            total = len(metric_result.get("dims") or [])
            headline += f" ({scored}/{total} dims scored)"
        print(headline)
        print("")
        dims = set(metric_result.get("dims") or [])
        for key, value in metric_result["scores"].items():
            if dims and key not in dims:
                continue
            print(f"  {key.upper():4s} {'n/a' if value is None else f'{value:6.1f}'}")
        print("")
        print(f"registry: {config.state_dir / 'registry.json'}")
        print(f"metrics:  {config.state_dir / 'metrics.jsonl'}")
        print(metrics_reference_line(config))
        if args.trend:
            print_trend(trend_snapshots(config))
    if fail_reason is not None:
        print(f"error: {fail_reason}", file=sys.stderr)
        return 2
    return 0


def cmd_check(args: argparse.Namespace) -> int:
    parse_filter_flags(severity=args.severity, rule=args.rule, limit=args.limit)
    config, registry, result = scan_and_evaluate(
        args,
        write_registry=not args.no_write,
        write_policy=not args.no_write,
        write_metric=not args.no_write,
    )
    policy_view, matched = filter_policy_result(
        result["policy"],
        severity=args.severity,
        rule=args.rule,
        limit=args.limit,
    )
    snapshots = trend_snapshots(config)
    if args.json:
        print(
            json_dumps(
                {
                    "policy": policy_view,
                    "metrics": result["metrics"],
                    "trend": snapshots,
                },
                pretty=not args.compact,
            )
        )
    elif not args.quiet:
        if args.compact:
            print(render_compact_report(policy_view, result["metrics"]))
        else:
            print(render_report(registry, policy_view, result["metrics"]))
            print_trend(snapshots)
    return doctor_exit_code(matched)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="guster",
        description="Discover, audit, plan and evolve agent context.",
        epilog="Scans refresh Guster's state files; workspace writes need a plan with --yes.",
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    subparsers = parser.add_subparsers(dest="command", required=True)

    scan_common = argparse.ArgumentParser(add_help=False)
    _add_scan_flags(scan_common)
    io_common = argparse.ArgumentParser(add_help=False)
    _add_io_flags(io_common)

    status = subparsers.add_parser("status", parents=[scan_common], help="Show plugin, registry and health status.")
    status.set_defaults(func=cmd_status)

    scan_parser = subparsers.add_parser("scan", parents=[scan_common], help="Discover context assets.")
    scan_parser.add_argument("--no-write", action="store_true", help="Do not write registry.json.")
    scan_parser.set_defaults(func=cmd_scan)

    doctor = subparsers.add_parser("doctor", parents=[scan_common], help="Run policy checks.")
    doctor.add_argument("--no-write", action="store_true", help="Do not write registry.json or findings.json.")
    _add_filter_flags(doctor)
    doctor.set_defaults(func=cmd_doctor)

    score = subparsers.add_parser("score", parents=[scan_common], help="Compute metrics and CHI.")
    score.add_argument("--no-write", action="store_true", help="Do not write registry.json or append metrics.jsonl.")
    score.add_argument("--trend", action="store_true", help="Show the last 10 metric snapshots.")
    score.add_argument(
        "--fail-under",
        type=float,
        default=None,
        metavar="CHI",
        help="Exit 2 when CHI is below this value (opt-in gate for CI).",
    )
    score.set_defaults(func=cmd_score)

    check = subparsers.add_parser(
        "check",
        parents=[scan_common],
        help="Run scan, doctor and score --trend in one pass.",
    )
    check.add_argument("--no-write", action="store_true", help="Do not write registry, findings or metrics.")
    _add_filter_flags(check)
    check.set_defaults(func=cmd_check)

    zones_parser = subparsers.add_parser("zones", help="List or manage configured machine zones.")
    zones_sub = zones_parser.add_subparsers(dest="zones_action", required=True)
    zones_list = zones_sub.add_parser("list", parents=[io_common], help="List configured zones.")
    zones_list.set_defaults(func=cmd_zones)
    zones_add = zones_sub.add_parser("add", parents=[io_common], help="Add a zone to config.json.")
    zones_add.add_argument("path", help="Zone directory (must exist).")
    zones_add.set_defaults(func=cmd_zones)
    zones_remove = zones_sub.add_parser("remove", parents=[io_common], help="Remove a configured zone.")
    zones_remove.add_argument("path", help="Zone directory as configured.")
    zones_remove.set_defaults(func=cmd_zones)

    plan = subparsers.add_parser("plan", help="Create a reviewable plan.")
    plan_sub = plan.add_subparsers(dest="plan_action", required=True)
    plan_findings = plan_sub.add_parser("findings", parents=[scan_common], help="Turn findings into a review checklist.")
    plan_findings.set_defaults(func=cmd_plan)
    plan_move_parser = plan_sub.add_parser("move", parents=[io_common], help="Plan a move with backup.")
    plan_move_parser.add_argument("--from", dest="source", required=True, help="Source path.")
    plan_move_parser.add_argument("--to", dest="destination", required=True, help="Destination path.")
    plan_move_parser.set_defaults(func=cmd_plan)

    apply_parser = subparsers.add_parser("apply", parents=[io_common], help="Apply a plan.")
    apply_parser.add_argument("plan", help="Plan JSON path.")
    apply_parser.add_argument("--yes", action="store_true", help="Actually write; without it this is a dry run.")
    apply_parser.set_defaults(func=cmd_apply)

    init = subparsers.add_parser("init", parents=[io_common], help="Initialize Guster home or a project layout.")
    init.add_argument("--root", action="append", default=None, help="Workspace root to register; repeatable.")
    init.add_argument("--project", default=None, help="Project root; omit to initialize the Guster state home.")
    init.add_argument("--yes", action="store_true", help="Actually write; without it this is a dry run.")
    init.set_defaults(func=cmd_init)

    hub = subparsers.add_parser("hub", help="Create, attach or inspect a Guster Hub.")
    hub_sub = hub.add_subparsers(dest="hub_action", required=True)
    hub_init = hub_sub.add_parser("init", parents=[io_common], help="Create a lite Guster Hub.")
    hub_init.add_argument("--path", default=None, help="Hub directory; defaults to the attached hub or the conventional Guster Hub path.")
    hub_init.add_argument("--name", default=None, help="Hub display name.")
    hub_init.add_argument("--knowledge", default="knowledge", help="Knowledge root relative to the hub.")
    hub_init.add_argument("--projects", default="projects", help="Project state root relative to the hub.")
    hub_init.add_argument("--tools", default="tools", help="Tool root relative to the hub.")
    hub_init.add_argument("--yes", action="store_true", help="Actually write; without it this is a dry run.")
    hub_init.set_defaults(func=cmd_hub)
    hub_attach = hub_sub.add_parser("attach", parents=[io_common], help="Attach an existing hub to Guster config.")
    hub_attach.add_argument("--path", default=None, help="Hub directory; defaults to the attached hub or the conventional Guster Hub path.")
    hub_attach.set_defaults(func=cmd_hub)
    hub_status = hub_sub.add_parser("status", parents=[io_common], help="Show hub manifest and validation status.")
    hub_status.add_argument("--path", default=None, help="Hub directory; defaults to the attached hub or the conventional Guster Hub path.")
    hub_status.set_defaults(func=cmd_hub)
    hub_validate = hub_sub.add_parser("validate", parents=[io_common], help="Validate a hub against the lite contract.")
    hub_validate.add_argument("--path", default=None, help="Hub directory; defaults to the attached hub or the conventional Guster Hub path.")
    hub_validate.set_defaults(func=cmd_hub)

    export = subparsers.add_parser("export", parents=[scan_common], help="Export a redacted health report.")
    export.add_argument("--format", choices=["md", "json"], default="md")
    export.add_argument("--out", default=None, help="Output path.")
    export.set_defaults(func=cmd_export)

    creds = subparsers.add_parser("credentials", parents=[io_common], help="List registered credentials by scope.")
    creds.set_defaults(func=cmd_credentials)

    state_parser = subparsers.add_parser("state", help="Manage Guster's local state directory.")
    state_sub = state_parser.add_subparsers(dest="state_action", required=True)
    state_prune = state_sub.add_parser(
        "prune",
        parents=[io_common],
        help="Prune stale scoped state directories, plans, backups and compact metrics.jsonl.",
    )
    state_prune.add_argument("--dry-run", action="store_true", help="Report counts and bytes without deleting.")
    state_prune.add_argument(
        "--keep-days",
        type=int,
        default=14,
        help="Age in days that scoped state, plans and backups must be younger than to survive (default: 14).",
    )
    state_prune.add_argument(
        "--keep-plans",
        type=int,
        default=20,
        help="Plans kept at most, newest first; a plan must also be younger than --keep-days to survive (default: 20).",
    )
    state_prune.add_argument(
        "--max-metrics-lines",
        type=int,
        default=500,
        help="Compact metrics.jsonl to the newest N valid snapshots (default: 500).",
    )
    state_prune.set_defaults(func=cmd_state)

    return parser


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except CliUsageError as exc:
        if getattr(args, "json", False):
            print(json_dumps({"ok": False, "error": str(exc)}))
        else:
            print(f"guster: error: {exc}", file=sys.stderr)
        return 2
    except (ApplyError, OSError, ValueError) as exc:
        if getattr(args, "json", False):
            print(json_dumps({"ok": False, "error": str(exc)}))
        else:
            print(f"[guster] {exc}", file=sys.stderr)
        return 1


__all__ = [
    "build_config",
    "build_parser",
    "cli_roots",
    "cmd_apply",
    "cmd_check",
    "cmd_credentials",
    "cmd_doctor",
    "cmd_export",
    "cmd_hub",
    "cmd_init",
    "cmd_plan",
    "cmd_scan",
    "cmd_score",
    "cmd_state",
    "cmd_status",
    "cmd_zones",
    "default_state_dir",
    "do_scan",
    "ensure_state",
    "evaluate",
    "filter_policy_result",
    "last_metric",
    "load_config",
    "load_previous_registry",
    "load_registry",
    "main",
    "metrics_reference_line",
    "parse_max_depth",
    "parse_roots",
    "parse_zones",
    "print_counts",
    "print_scan_summary",
    "prune_state_dir",
    "registry_shape_error",
    "resolve_root",
    "scan_and_evaluate",
    "state_dir_from",
    "trend_snapshots",
    "write_findings",
]


if __name__ == "__main__":
    raise SystemExit(main())
