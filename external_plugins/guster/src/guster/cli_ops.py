"""Mutating and administrative CLI commands: plan, apply, init, hub, zones, export, credentials."""

from __future__ import annotations

import argparse
import stat
import sys
from pathlib import Path
from typing import List, Optional

from .cli_state import (
    build_config,
    do_scan,
    ensure_state,
    evaluate,
    print_counts,
    prune_state_dir,
    result_mode,
    scan_and_evaluate,
    state_dir_from,
)
from .config import ConfigError, cli_roots, load_config, parse_hub, parse_zones
from .discover import count_zone_tools, scan_credential_registry
from .executor import apply_plan, init_home
from .hub import attach_hub, default_hub_path, init_hub, validate_hub
from .planner import load_plan, plan_from_findings, plan_init_project, plan_move, save_plan
from .probe import declared_entry
from .report import redacted_registry, render_report
from .util import human_bytes, json_dumps, save_json, write_text


def cmd_plan(args: argparse.Namespace) -> int:
    if args.plan_action == "findings":
        config, _, result = scan_and_evaluate(args, write_registry=True)
        ensure_state(config)
        plan = plan_from_findings(result["policy"]["findings"])
        state_dir = config.state_dir
    elif args.plan_action == "move":
        src = Path(args.source).expanduser()
        dst = Path(args.destination).expanduser()
        plan = plan_move(src, dst)
        state_dir = state_dir_from(args)
    else:
        raise SystemExit(f"unknown plan action: {args.plan_action}")

    path = save_plan(state_dir, plan)
    if args.json:
        print(json_dumps(plan))
    elif not args.quiet:
        print(f"plan: {path}")
        print(f"operations: {len(plan.get('operations', []))}")
        for index, operation in enumerate(plan.get("operations", []), start=1):
            kind = operation.get("kind")
            if kind == "move":
                print(f"  {index}. move {operation['src']} -> {operation['dst']}")
            elif kind == "mkdir":
                print(f"  {index}. mkdir {operation['path']}")
            elif kind == "write":
                print(f"  {index}. write {operation['path']}")
            elif kind == "manual":
                print(f"  {index}. manual {operation['path']}: {operation['action']}")
        print("review the plan; apply with `guster apply <plan> --yes`.")
    return 0


def cmd_apply(args: argparse.Namespace) -> int:
    plan = load_plan(Path(args.plan).expanduser())
    result = apply_plan(
        plan,
        state_dir_from(args),
        dry_run=not args.yes,
        yes=args.yes,
    )
    if args.json:
        print(json_dumps(result))
    elif not args.quiet:
        print(f"{result_mode(result)}: {result.get('plan')}")
        print_counts(result)
        if result.get("backup"):
            print(f"  backup:  {result['backup']}")
        for error in result.get("errors") or []:
            print(f"  error: {error}")
    return 0 if result.get("ok") else 4


def cmd_init(args: argparse.Namespace) -> int:
    state_dir = state_dir_from(args)
    if args.project:
        project = Path(args.project).expanduser()
        plan = plan_init_project(project)
        path = save_plan(state_dir, plan)
        result = apply_plan(
            plan,
            state_dir,
            dry_run=not args.yes,
            yes=args.yes,
            extra_bases=[project.resolve()],
        )
        if not args.json and not args.quiet:
            print(f"plan: {path}")
            if result.get("dry_run"):
                missing: List[Path] = []
                probe = project.resolve()
                while not probe.exists() and probe != probe.parent:
                    missing.append(probe)
                    probe = probe.parent
                if missing:
                    print("  these directories do not exist yet and will be created:")
                    for entry in sorted(missing, key=lambda item: len(item.parts)):
                        print(f"    {entry}")
    else:
        explicit_roots = cli_roots(args.root)
        requested_roots = bool(explicit_roots)
        result = init_home(
            state_dir,
            yes=args.yes,
            dry_run=not args.yes,
            home=Path.home(),
            roots=explicit_roots or None,
        )
    if args.json:
        print(json_dumps(result))
    elif not args.quiet:
        print(f"{result_mode(result)}: init")
        if result.get("dry_run"):
            for index, operation in enumerate(result.get("operations") or [], start=1):
                kind = operation.get("kind")
                if kind in {"mkdir", "write"}:
                    print(f"  {index}. {kind} {operation['path']}")
        else:
            print(f"  applied: {result.get('applied', 0)}")
            print(f"  skipped: {result.get('skipped', 0)}")
        if not args.project:
            added = result.get("added_roots") or []
            if added:
                label = "would add roots" if result.get("dry_run") else "added roots"
                print(f"  {label}: {', '.join(added)}")
            elif requested_roots:
                print("  roots: already configured")
        for error in result.get("errors") or []:
            print(f"  error: {error}")
    return 0 if result.get("ok") else 4


def cmd_hub(args: argparse.Namespace) -> int:
    state_dir = state_dir_from(args)
    action = args.hub_action
    config_path = state_dir / "config.json"
    local = load_config(config_path)
    attached: Optional[Path] = None
    if "hub" in local:
        attached = parse_hub(local["hub"], config_path, require_dir=False)
    arg_path = getattr(args, "path", None)
    if attached is None and not arg_path:
        if action == "status":
            if args.json:
                print(json_dumps({"attached": False, "hub": None}))
            elif not args.quiet:
                print("no hub attached")
            return 0
        if action == "validate":
            raise ValueError("no hub attached; pass --path <hub> to validate one")
    target = Path(arg_path or attached or default_hub_path(Path.home())).expanduser()

    if action == "init":
        try:
            result = init_hub(
                target,
                state_dir,
                yes=args.yes,
                dry_run=not args.yes,
                name=args.name,
                knowledge=args.knowledge,
                projects=args.projects,
                tools=args.tools,
            )
        except ConfigError as exc:
            if args.json:
                print(json_dumps({"ok": False, "error": str(exc)}))
            else:
                print(f"[guster] {exc}", file=sys.stderr)
            return 1
        except ValueError as exc:
            if args.json:
                print(json_dumps({"ok": False, "error": str(exc)}))
            else:
                print(f"[guster] {exc}", file=sys.stderr)
            return 4
        if args.json:
            print(json_dumps(result))
        elif not args.quiet:
            print(f"{result_mode(result)}: hub {result['hub']}")
            print(f"  plan:     {result.get('plan')}")
            print_counts(result)
            if result.get("attach"):
                print(f"  config:   {result['attach']['config']}")
            paths = result.get("paths") or {}
            if paths:
                print(
                    "  paths:    "
                    f"knowledge={paths['knowledge']} "
                    f"projects={paths['projects']} "
                    f"tools={paths['tools']}"
                )
            for error in result.get("errors") or []:
                print(f"  error: {error}")
        return 0 if result.get("ok") else 4

    if action == "attach":
        result = attach_hub(state_dir, target)
        if args.json:
            print(json_dumps(result))
        elif not args.quiet:
            print(f"attached: {result['hub']}")
            print(f"  config: {result['config']}")
            if result.get("backup"):
                print(f"  backup: {result['backup']}")
            print("  run `guster scan` to refresh the registry with the hub")
        return 0

    info = validate_hub(target, strict=action == "validate")
    if args.json:
        print(json_dumps(info))
    elif not args.quiet:
        manifest = info.get("manifest") or {}
        print(f"Hub:    {info['hub']}")
        if manifest:
            print(
                "Manifest: "
                f"schema={manifest.get('schema_version') or '(absent)'} "
                f"hub={manifest.get('hub_version') or '(absent)'} "
                f"min_guster={manifest.get('min_guster') or '(absent)'}"
            )
        else:
            print("Manifest: (absent)")
        print(f"Plugin: {info['plugin']}")
        paths = info.get("paths") or {}
        if paths:
            print(
                "Paths:  "
                f"knowledge={paths.get('knowledge', '(absent)')} "
                f"projects={paths.get('projects', '(absent)')} "
                f"tools={paths.get('tools', '(absent)')}"
            )
        for error in info["errors"]:
            print(f"  error: {error}")
        for warning in info["warnings"]:
            print(f"  warning: {warning}")
        if info["ok"]:
            print("Checks: OK")
    return 0 if info["ok"] else (2 if action == "validate" else 1)


def cmd_zones(args: argparse.Namespace) -> int:
    state_dir = state_dir_from(args)
    config_path = state_dir / "config.json"
    config = load_config(config_path)
    action = args.zones_action

    if action == "list":
        zones = parse_zones(config.get("zones", []), config_path)
        if args.json:
            print(json_dumps({"zones": zones}))
        elif not args.quiet:
            if not zones:
                print("no zones configured; add one with `guster zones add <path>`")
            for item in zones:
                zone_path = Path(item["path"]).expanduser()
                print(f"{item['path']}  tools={count_zone_tools(zone_path)}")
        return 0

    zone_path = Path(args.path).expanduser()
    if not zone_path.is_absolute():
        raise ValueError(f"zone path must be an absolute path: {args.path!r}")
    raw_zones = config.get("zones", [])
    if not isinstance(raw_zones, list):
        raise ValueError(f"Guster config 'zones' must be a list: {config_path}")

    if action == "add":
        info = declared_entry(zone_path, "zone directory")
        if info is None or not stat.S_ISDIR(info.st_mode):
            raise ValueError(f"zone directory does not exist: {zone_path.resolve()}")
        for item in raw_zones:
            if isinstance(item, dict) and str(item.get("path", "")).strip():
                if Path(str(item["path"])).expanduser().resolve() == zone_path.resolve():
                    raise ValueError(f"zone already configured: {zone_path.resolve()}")
        entry = {"path": str(zone_path)}
        config.setdefault("version", 1)
        config["zones"] = raw_zones + [entry]
        zones = parse_zones(config["zones"], config_path)
        state_dir.mkdir(parents=True, exist_ok=True)
        save_json(config_path, config)
        if args.json:
            print(json_dumps({"ok": True, "added": entry, "zones": zones, "config": str(config_path)}))
        elif not args.quiet:
            print(f"added zone: {entry['path']}")
            print(f"config: {config_path}")
        return 0

    if action == "remove":
        remaining = [
            item
            for item in raw_zones
            if not (
                isinstance(item, dict)
                and str(item.get("path", "")).strip()
                and Path(str(item["path"])).expanduser().resolve() == zone_path.resolve()
            )
        ]
        if len(remaining) == len(raw_zones):
            raise ValueError(f"zone is not configured: {zone_path.resolve()}")
        if remaining:
            config["zones"] = remaining
        else:
            config.pop("zones", None)
        state_dir.mkdir(parents=True, exist_ok=True)
        save_json(config_path, config)
        if args.json:
            print(json_dumps({"ok": True, "removed": str(zone_path), "config": str(config_path)}))
        elif not args.quiet:
            print(f"removed zone: {zone_path}")
            print(f"config: {config_path}")
        return 0

    raise SystemExit(f"unknown zones action: {action}")


def cmd_export(args: argparse.Namespace) -> int:
    config, registry, result = scan_and_evaluate(args, write_registry=True)
    fmt = "json" if getattr(args, "json", False) else args.format
    out = Path(args.out).expanduser() if args.out else config.state_dir / "context-health.md"
    if fmt == "json":
        if not args.out:
            out = out.with_suffix(".json")
        elif out.suffix.lower() != ".json":
            out = out.with_suffix(".json")
        write_text(
            out,
            json_dumps(
                {
                    "registry": redacted_registry(registry),
                    "policy": result["policy"],
                    "metrics": result["metrics"],
                }
            )
            + "\n",
        )
    else:
        write_text(out, render_report(registry, result["policy"], result["metrics"]))
    if not args.quiet:
        print(f"report: {out}")
    return 0


def cmd_state(args: argparse.Namespace) -> int:
    if args.state_action != "prune":
        raise SystemExit(f"unknown state action: {args.state_action}")
    state_dir = state_dir_from(args)
    result = prune_state_dir(
        state_dir,
        dry_run=args.dry_run,
        keep_days=args.keep_days,
        keep_plans=args.keep_plans,
        max_metrics_lines=args.max_metrics_lines,
    )
    if args.json:
        print(json_dumps(result))
    elif not args.quiet:
        label = "DRY RUN: state prune" if args.dry_run else "PRUNED: state"
        verb = "would free" if args.dry_run else "freed"
        print(f"{label} ({state_dir})")
        print(f"  scoped dirs:   {result['scoped_pruned']}")
        print(f"  plans:         {result['plans_pruned']}")
        print(f"  backups:       {result['backups_pruned']}")
        print(
            f"  metrics lines: {result['metrics_lines_before']} -> "
            f"{result['metrics_lines_after']} (pruned {result['metrics_lines_pruned']})"
        )
        print(f"  {verb}: {human_bytes(result['bytes_freed'])} ({result['bytes_freed']} B)")
    return 0


def cmd_credentials(args: argparse.Namespace) -> int:
    info = scan_credential_registry(Path.home())
    entries = info.get("entries") or []
    scopes = {}
    for entry in entries:
        scopes.setdefault(entry.get("scope", "unknown"), []).append(entry)
    if args.json:
        print(
            json_dumps(
                {
                    "path": info.get("path"),
                    "entries": entries,
                    "parse_warnings": info.get("parse_warnings") or [],
                }
            )
        )
        return 0
    if not args.quiet:
        print(f"registry: {info.get('path') or '(missing)'}")
        for warning in info.get("parse_warnings") or []:
            print(f"  warning: {warning}")
        for scope in ("company", "personal", "unknown"):
            items = scopes.pop(scope, [])
            if not items:
                continue
            label = {"company": "company 公司", "personal": "personal 个人", "unknown": "unknown 未分类"}[scope]
            print(f"\n{label}（{len(items)}）")
            for entry in items:
                keys = f" [{entry['keys']}]" if entry.get("keys") not in {"", "-"} else ""
                print(f"  {entry['id']:24} {entry['site'][:16]:18} {entry['kind']:8} {entry['status']}{keys}")
        for scope, items in scopes.items():
            print(f"\n{scope}（{len(items)}）")
            for entry in items:
                print(f"  {entry['id']:24} {entry['site'][:16]:18} {entry['kind']:8} {entry['status']}")
    return 0
