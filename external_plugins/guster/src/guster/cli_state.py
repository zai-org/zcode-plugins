"""CLI state persistence, scan config assembly, and shared formatting helpers."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import stat
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .config import (
    cli_roots,
    default_roots,
    default_state_dir,
    load_config,
    parse_doctor_config,
    parse_hub,
    parse_max_depth,
    parse_roots,
    parse_zones,
)
from .discover import ScanConfig, scan
from .metrics import compute_metrics
from .policy import run_policy
from .probe import declared_entry
from .util import load_json_strict, now_iso, save_json, state_lock


def state_dir_from(args: argparse.Namespace) -> Path:
    if args.state_dir:
        return Path(args.state_dir).expanduser()
    return default_state_dir(Path.home())


def build_config(args: argparse.Namespace) -> ScanConfig:
    home = Path.home()
    base_state = Path(args.state_dir).expanduser() if args.state_dir else default_state_dir(home)
    config_path = base_state / "config.json"
    unconfigured = not os.path.isfile(config_path)
    local = load_config(config_path)

    hub: Optional[Path] = None
    arg_hub = getattr(args, "hub", None)
    if arg_hub:
        hub = Path(arg_hub).expanduser()
        if not hub.is_absolute():
            hub = hub.resolve()
        info = declared_entry(hub, "hub")
        if info is None:
            raise ValueError(f"hub directory does not exist: {hub.resolve()}")
        if not stat.S_ISDIR(info.st_mode):
            raise ValueError(f"hub is not a directory: {hub.resolve()}")
    elif "hub" in local:
        hub = parse_hub(local["hub"], config_path, require_dir=True)

    explicit_roots = cli_roots(getattr(args, "root", None))
    scope = getattr(args, "scope", "auto") or "auto"
    if scope == "auto":
        scope = "machine" if not explicit_roots else ("project" if len(explicit_roots) == 1 else "group")
    if scope in {"project", "group"} and not explicit_roots:
        raise ValueError("--scope project|group needs at least one --root")
    if scope == "hub" and hub is None:
        raise ValueError("--scope hub needs --hub or an attached hub")
    auto_roots = False
    if scope == "hub":
        roots: List[Path] = []
    elif explicit_roots:
        roots = explicit_roots
    elif "roots" in local:
        roots = parse_roots(local.get("roots"), config_path)
    else:
        roots = default_roots(home)
        if not roots:
            raise ValueError(
                "no workspace roots configured and none of "
                "~/Projects, ~/code, ~/dev, ~/src exists — "
                "run `guster init --root <path>` to configure Guster"
            )
        auto_roots = True

    state_dir = base_state
    if not args.state_dir and (scope != "machine" or explicit_roots):
        key = "|".join([scope] + sorted(str(root.resolve()) for root in roots) + [str(hub or "")])
        state_dir = base_state / "scoped" / hashlib.sha1(key.encode()).hexdigest()[:10]

    plugin_root = Path(__file__).resolve().parents[2]
    zones = parse_zones(local.get("zones", []), config_path)
    resident_budget, extra_slots = parse_doctor_config(local.get("doctor"), config_path)

    return ScanConfig(
        home=home,
        hub=hub,
        roots=roots,
        state_dir=state_dir,
        plugin_root=plugin_root,
        max_depth=parse_max_depth(local.get("scan_max_depth", 5), config_path),
        scope=scope,
        zones=zones,
        unconfigured=unconfigured,
        auto_roots=auto_roots,
        resident_byte_budget=resident_budget,
        extra_agents_slots=extra_slots,
    )


def ensure_state(config: ScanConfig) -> None:
    config.state_dir.mkdir(parents=True, exist_ok=True)
    (config.state_dir / "plans").mkdir(parents=True, exist_ok=True)
    (config.state_dir / "backups").mkdir(parents=True, exist_ok=True)


def load_previous_registry(config: ScanConfig) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    data, error = load_json_strict(config.state_dir / "registry.json")
    if error is not None:
        return None, error
    return (data if isinstance(data, dict) else None), None


def do_scan(
    config: ScanConfig, write: bool = True
) -> Tuple[Dict[str, Any], Optional[Dict[str, Any]], Optional[str]]:
    if not write:
        previous, baseline_error = load_previous_registry(config)
        return scan(config), previous, baseline_error
    ensure_state(config)
    with state_lock(config.state_dir):
        previous, baseline_error = load_previous_registry(config)
        registry = scan(config)
        save_json(config.state_dir / "registry.json", registry)
    return registry, previous, baseline_error


def registry_shape_error(data: Dict[str, Any]) -> Optional[str]:
    for key, kind in (("plugin", dict), ("summary", dict), ("workspaces", list), ("zones", list)):
        if key in data and not isinstance(data[key], kind):
            return f"'{key}' is not a {kind.__name__}"
    if any(not isinstance(item, str) for item in data.get("workspaces", [])):
        return "'workspaces' must hold strings"
    if any(not isinstance(item, dict) for item in data.get("zones", [])):
        return "'zones' must hold objects"
    if data.get("version") != 1:
        return f"unsupported registry version {data.get('version')!r}"
    return None


def load_registry(config: ScanConfig) -> Optional[Dict[str, Any]]:
    path = config.state_dir / "registry.json"
    data, error = load_json_strict(path)
    if error is not None:
        print(f"[guster] warning: {path} is corrupt ({error}); rescanning", file=sys.stderr)
        return None
    if data is None:
        return None
    if not isinstance(data, dict):
        print(f"[guster] warning: {path} is not a JSON object; rescanning", file=sys.stderr)
        return None
    shape_error = registry_shape_error(data)
    if shape_error is not None:
        print(
            f"[guster] warning: {path} has an unexpected shape ({shape_error}); rescanning",
            file=sys.stderr,
        )
        return None
    return data


def evaluate(
    registry: Dict[str, Any],
    config: ScanConfig,
    previous_registry: Optional[Dict[str, Any]] = None,
    previous_error: Optional[str] = None,
) -> Dict[str, Any]:
    policy_result = run_policy(
        registry,
        config,
        previous_registry=previous_registry,
        previous_registry_error=previous_error,
    )
    metric_result = compute_metrics(registry, policy_result)
    return {"policy": policy_result, "metrics": metric_result}


def scan_and_evaluate(
    args: argparse.Namespace,
    *,
    write_registry: bool = True,
    write_policy: bool = False,
    write_metric: bool = False,
) -> Tuple[ScanConfig, Dict[str, Any], Dict[str, Any]]:
    config = build_config(args)
    registry, previous, baseline_error = do_scan(config, write=write_registry)
    result = evaluate(
        registry, config, previous_registry=previous, previous_error=baseline_error
    )
    if write_policy:
        write_findings(config, result["policy"])
    if write_metric:
        append_metric(config, result["metrics"])
    return config, registry, result


class CliUsageError(ValueError):
    """Invalid CLI option values that must fail fast with exit code 2."""


def parse_filter_flags(
    severity: Optional[str] = None,
    rule: Optional[str] = None,
    limit: Optional[int] = None,
) -> Tuple[Optional[set], Optional[set], Optional[int]]:
    from .policy_common import SEVERITY_ORDER
    from .rules import RULES_BY_NAME

    allowed_severities: Optional[set] = None
    if severity is not None:
        parts = [part.strip().lower() for part in severity.split(",") if part.strip()]
        if not parts:
            raise CliUsageError("--severity must not be empty")
        for part in parts:
            if part not in SEVERITY_ORDER:
                raise CliUsageError(
                    f"unknown severity {part!r}; expected one of {', '.join(SEVERITY_ORDER)}"
                )
        if len(parts) == 1:
            threshold = SEVERITY_ORDER[parts[0]]
            allowed_severities = {lvl for lvl, rank in SEVERITY_ORDER.items() if rank <= threshold}
        else:
            allowed_severities = set(parts)

    allowed_rules: Optional[set] = None
    if rule is not None:
        parts = [part.strip() for part in rule.split(",") if part.strip()]
        if not parts:
            raise CliUsageError("--rule must not be empty")
        unknown = [part for part in parts if part not in RULES_BY_NAME]
        if unknown:
            raise CliUsageError(
                f"unknown rule {unknown[0]!r}; valid rules: {', '.join(sorted(RULES_BY_NAME))}"
            )
        allowed_rules = set(parts)

    if limit is not None and limit <= 0:
        raise CliUsageError("--limit must be a positive integer")

    return allowed_severities, allowed_rules, limit


def validate_prune_flags(
    keep_days: int = 14,
    keep_plans: int = 20,
    max_metrics_lines: int = 500,
) -> None:
    if keep_days < 0:
        raise CliUsageError("--keep-days must be >= 0")
    if keep_plans < 0:
        raise CliUsageError("--keep-plans must be >= 0")
    if max_metrics_lines < 0:
        raise CliUsageError("--max-metrics-lines must be >= 0")


def filter_policy_result(
    policy_result: Dict[str, Any],
    *,
    severity: Optional[str] = None,
    rule: Optional[str] = None,
    limit: Optional[int] = None,
) -> Tuple[Dict[str, Any], List[Dict[str, Any]]]:
    allowed_severities, allowed_rules, checked_limit = parse_filter_flags(
        severity=severity, rule=rule, limit=limit
    )
    filtered = list(policy_result.get("findings", []))
    total_before = len(filtered)
    is_filtered = bool(allowed_severities is not None or allowed_rules is not None)
    if allowed_severities is not None:
        filtered = [item for item in filtered if item.get("severity") in allowed_severities]
    if allowed_rules is not None:
        filtered = [item for item in filtered if item.get("rule") in allowed_rules]
    matched = list(filtered)
    if checked_limit is not None:
        filtered = filtered[:checked_limit]
    view = dict(policy_result)
    view["findings"] = filtered
    if is_filtered or checked_limit is not None:
        view["filter"] = {
            "severity": severity,
            "rule": rule,
            "limit": checked_limit,
            "total_unfiltered": total_before,
            "matched": len(matched),
            "returned": len(filtered),
        }
    return view, matched


def append_metric(config: ScanConfig, metric_result: Dict[str, Any]) -> None:
    ensure_state(config)
    with state_lock(config.state_dir):
        path = config.state_dir / "metrics.jsonl"
        line = {
            "at": metric_result.get("generated_at", now_iso()),
            "scope": metric_result.get("scope"),
            "chi": metric_result.get("chi"),
            "dims": metric_result.get("dims"),
            "unscored_dims": metric_result.get("unscored_dims"),
            "metrics": metric_result.get("metrics", {}),
            "scores": metric_result.get("scores", {}),
        }
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        with os.fdopen(fd, "a", encoding="utf-8") as handle:
            handle.write(json.dumps(line, ensure_ascii=False) + "\n")


def _read_metric_lines(path: Path) -> List[str]:
    if not os.path.isfile(path):
        return []
    try:
        raw = path.read_text(encoding="utf-8", errors="replace")
    except OSError as exc:
        print(f"[guster] warning: cannot read {path} ({exc}); trend unavailable", file=sys.stderr)
        return []
    return [line for line in raw.splitlines() if line.strip()]


def last_metric(config: ScanConfig) -> Optional[Dict[str, Any]]:
    path = config.state_dir / "metrics.jsonl"
    lines = _read_metric_lines(path)
    if not lines:
        return None
    try:
        item = json.loads(lines[-1])
    except ValueError as exc:
        print(f"[guster] warning: {path} last line is corrupt ({exc}); no cached metric shown", file=sys.stderr)
        return None
    if not isinstance(item, dict):
        print(f"[guster] warning: {path} last line is not a JSON object; no cached metric shown", file=sys.stderr)
        return None
    item.setdefault("generated_at", item.get("at"))
    return item


def trend_snapshots(config: ScanConfig) -> List[Dict[str, Any]]:
    path = config.state_dir / "metrics.jsonl"
    snapshots: List[Dict[str, Any]] = []
    for line in _read_metric_lines(path)[-10:]:
        try:
            item = json.loads(line)
        except ValueError:
            continue
        if isinstance(item, dict):
            snapshots.append(item)
    return snapshots


def print_trend(snapshots: Sequence[Dict[str, Any]]) -> None:
    if not snapshots:
        return
    print("")
    print("Recent trend:")
    for item in snapshots:
        chi = item.get("chi")
        print(f"  {item.get('at')}  CHI {'n/a' if chi is None else chi}")


def write_findings(config: ScanConfig, policy_result: Dict[str, Any]) -> None:
    ensure_state(config)
    with state_lock(config.state_dir):
        save_json(config.state_dir / "findings.json", policy_result)


def doctor_exit_code(findings: Sequence[Dict[str, Any]]) -> int:
    severities = {item["severity"] for item in findings}
    if "critical" in severities:
        return 3
    if "high" in severities:
        return 2
    return 0


def result_mode(result: Dict[str, Any]) -> str:
    if result.get("dry_run"):
        return "DRY RUN"
    return "APPLIED" if result.get("ok") else "FAILED"


def print_counts(result: Dict[str, Any]) -> None:
    applied, skipped = result.get("applied", 0), result.get("skipped", 0)
    if result.get("dry_run"):
        print(f"  would apply: {applied}")
        print(f"  manual (skipped): {skipped}")
    else:
        print(f"  applied: {applied}")
        print(f"  skipped: {skipped}")


def print_scan_summary(registry: Dict[str, Any], config: ScanConfig) -> None:
    summary = registry.get("summary", {})
    print("Guster scan")
    print(f"  workspaces: {', '.join(registry.get('workspaces', []))}")
    print(f"  hub:        {registry.get('hub') or '(none)'}")
    if config.scope == "hub":
        print(
            f"  registered: {summary.get('registry_entries', 0)} "
            f"(scanned roots: {summary.get('projects', 0)})"
        )
    else:
        print(f"  projects:   {summary.get('projects', 0)}")
    print(f"  .agents:    {summary.get('agents_dirs', 0)} (indexed {summary.get('agents_with_index', 0)})")
    skills_note = "" if config.scope == "hub" else " (host + enabled plugin roots)"
    print(f"  skills:     {summary.get('skills', 0)} unique / {summary.get('skill_copies', 0)} copies{skills_note}")
    print(f"  knowledge:  {summary.get('knowledge', 0)}")
    print(f"  state:      {summary.get('state', 0)}")
    print(f"  evidence:   {summary.get('evidence', 0)}")
    print(f"  credentials:{summary.get('secret_files', 0)} files; {summary.get('inline_bearers', 0)} inline")
    print(f"  registry:   {config.state_dir / 'registry.json'}")


def metrics_reference_line(config: ScanConfig) -> str:
    if config.plugin_root is None:
        return "Definitions & targets: see the guster skill reference (metrics.md)"
    reference = config.plugin_root / "skills" / "guster" / "reference" / "metrics.md"
    if os.path.isfile(reference):
        return f"Definitions & targets: {reference}"
    return "Definitions & targets: see the guster skill reference (metrics.md)"


def _dir_bytes(path: Path) -> int:
    if os.path.islink(path) or os.path.isfile(path):
        try:
            return os.lstat(path).st_size
        except OSError:
            return 0
    total = 0
    for cur, _dirs, files in os.walk(path):
        for fname in files:
            try:
                total += os.lstat(Path(cur) / fname).st_size
            except OSError:
                continue
    return total


def _latest_tree_mtime(path: Path) -> float:
    latest = os.lstat(path).st_mtime
    for cur, dirs, files in os.walk(path):
        cur_path = Path(cur)
        latest = max(latest, os.lstat(cur_path).st_mtime)
        for name in list(dirs) + list(files):
            latest = max(latest, os.lstat(cur_path / name).st_mtime)
    return latest


def prune_state_dir(
    state_dir: Path,
    *,
    dry_run: bool = False,
    keep_days: int = 14,
    keep_plans: int = 20,
    max_metrics_lines: int = 500,
) -> Dict[str, Any]:
    import shutil
    import time

    validate_prune_flags(keep_days, keep_plans, max_metrics_lines)
    cutoff = time.time() - (keep_days * 86400.0)
    scoped_removed: List[str] = []
    plans_removed: List[str] = []
    backups_removed: List[str] = []
    bytes_freed = 0

    def _run_prune() -> Tuple[int, int, int]:
        nonlocal bytes_freed
        scoped_dir = state_dir / "scoped"
        if os.path.isdir(scoped_dir):
            for entry in sorted(scoped_dir.iterdir()):
                if not entry.is_dir() or os.path.islink(entry):
                    continue
                latest_mtime = _latest_tree_mtime(entry)
                if latest_mtime < cutoff:
                    size = _dir_bytes(entry)
                    if not dry_run:
                        shutil.rmtree(entry)
                    bytes_freed += size
                    scoped_removed.append(str(entry))

        plans_dir = state_dir / "plans"
        if os.path.isdir(plans_dir):
            plan_files = sorted(
                (p for p in plans_dir.iterdir() if p.is_file() and p.suffix.lower() == ".json"),
                key=lambda item: item.stat().st_mtime,
                reverse=True,
            )
            for index, plan_file in enumerate(plan_files):
                st = plan_file.stat()
                if index >= keep_plans or st.st_mtime < cutoff:
                    if not dry_run:
                        plan_file.unlink()
                    bytes_freed += st.st_size
                    plans_removed.append(str(plan_file))

        backups_dir = state_dir / "backups"
        if os.path.isdir(backups_dir):
            for entry in sorted(backups_dir.iterdir()):
                mtime = os.lstat(entry).st_mtime
                if mtime < cutoff:
                    size = _dir_bytes(entry)
                    if not dry_run:
                        if entry.is_dir() and not entry.is_symlink():
                            shutil.rmtree(entry)
                        else:
                            entry.unlink()
                    bytes_freed += size
                    backups_removed.append(str(entry))

        metrics_before = 0
        metrics_after = 0
        metrics_path = state_dir / "metrics.jsonl"
        if os.path.isfile(metrics_path):
            old_size = metrics_path.stat().st_size
            raw_lines = metrics_path.read_text(encoding="utf-8", errors="replace").splitlines()
            non_empty = [line for line in raw_lines if line.strip()]
            metrics_before = len(non_empty)
            valid_lines: List[str] = []
            for line in non_empty:
                try:
                    parsed = json.loads(line)
                except ValueError:
                    continue
                if isinstance(parsed, dict):
                    valid_lines.append(json.dumps(parsed, ensure_ascii=False))
            kept = valid_lines[-max_metrics_lines:] if max_metrics_lines > 0 else []
            metrics_after = len(kept)
            new_content = ("\n".join(kept) + "\n") if kept else ""
            new_size = len(new_content.encode("utf-8"))
            if metrics_after != metrics_before or new_size < old_size:
                if not dry_run:
                    from .util import write_private

                    write_private(metrics_path, new_content)
                bytes_freed += max(0, old_size - new_size)
        return metrics_before, metrics_after, max(0, metrics_before - metrics_after)

    if not dry_run and os.path.isdir(state_dir):
        with state_lock(state_dir):
            m_before, m_after, m_dropped = _run_prune()
    else:
        m_before, m_after, m_dropped = _run_prune()

    return {
        "ok": True,
        "dry_run": dry_run,
        "state_dir": str(state_dir),
        "keep_days": keep_days,
        "keep_plans": keep_plans,
        "max_metrics_lines": max_metrics_lines,
        "scoped_pruned": len(scoped_removed),
        "plans_pruned": len(plans_removed),
        "backups_pruned": len(backups_removed),
        "metrics_lines_before": m_before,
        "metrics_lines_after": m_after,
        "metrics_lines_pruned": m_dropped,
        "bytes_freed": bytes_freed,
        "paths": {
            "scoped": scoped_removed,
            "plans": plans_removed,
            "backups": backups_removed,
        },
    }
