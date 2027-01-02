"""Register/v1 format and three-way drift checks (CTX-10)."""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from .discover import ScanConfig
from .policy_common import (
    REGISTER_KIND,
    REGISTER_SCHEMA,
    REGISTER_SIBLING_SPEC_REQUIRED,
    REGISTER_STATUSES,
    REGISTRY_REMOTE_FORM,
    finding,
    partition_targets_by_waiver,
    resolved_str,
)
from .util import (
    DATE_ONLY_RE,
    count_unread_row_items,
    has_flow_style_rows,
    has_top_level_row_keys,
    is_git_root,
    is_under,
    load_json_strict,
    parse_register_rows,
    parse_yaml_head,
    read_text,
)

_PRE_REPO_NOTE_RE = re.compile(
    r"(?<![从原旧曾])(?:仓未建|未建仓|尚未建仓|pre-repo|repo not yet created|planned repo)",
    re.IGNORECASE,
)
_PRE_REPO_TRANSITION_RE = re.compile(
    r"(?:已建仓|转入正式|现已上线|已上线|repo created|formerly pre-repo|was pre-repo)",
    re.IGNORECASE,
)
_REGISTER_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]*$")
_PORT_SPEC_RE = re.compile(r"^(\d+)(?:-(\d+))?$")


def _parse_port_spec(port_val: str) -> Tuple[bool, bool]:
    """Return `(valid, is_range)` for a port or `start-end` range within 1..65535."""
    match = _PORT_SPEC_RE.match(port_val)
    if match is None:
        return False, False
    start = int(match.group(1))
    if match.group(2) is None:
        return 1 <= start <= 65535, False
    end = int(match.group(2))
    return 1 <= start <= end <= 65535, True


def _is_placeholder_path(raw: str) -> bool:
    """`./` or `.`: the legal spec.path of a row that owns no directory."""
    return raw.strip().rstrip("/") == "."


def _is_planned_row(row: Dict[str, str]) -> bool:
    if row.get("status") in {"planned", "pending"}:
        return True
    if row.get("repo_status") in {"planned", "pending"}:
        return True
    notes = row.get("notes") or ""
    if not notes:
        return False
    for match in _PRE_REPO_NOTE_RE.finditer(notes):
        window = notes[max(0, match.start() - 16) : min(len(notes), match.end() + 28)]
        if not _PRE_REPO_TRANSITION_RE.search(window):
            return True
    return False


def _is_covered_non_git_workspace(
    resolved: Path,
    hub_root: Path,
    roots: Sequence[Path],
    zones: Sequence[Dict[str, str]],
) -> bool:
    if not os.path.isdir(resolved) or is_git_root(resolved):
        return False
    covered_bases: List[Path] = [hub_root] + list(roots)
    for item in zones:
        raw = item.get("path", "")
        if raw:
            covered_bases.append(Path(raw).expanduser())
    return any(is_under(resolved, base) for base in covered_bases)


def _known_register_hosts(register_dir: Path) -> Set[str]:
    hosts: Set[str] = {"local"}
    for fname in ("mini-pc.yaml", "servers.yaml"):
        candidate = register_dir / fname
        if not os.path.isfile(candidate):
            continue
        for row in parse_register_rows(read_text(candidate, limit=500_000)):
            rid = (row.get("id") or "").strip()
            if rid:
                hosts.add(rid)
    return hosts


def _validate_sibling_register(path: Path, known_hosts: Set[str]) -> Optional[Dict[str, Any]]:
    text = read_text(path, limit=1_000_000)
    head = parse_yaml_head(text)
    schema = head.get("schema")
    if schema != REGISTER_SCHEMA:
        return None
    kind = head.get("kind")
    stem = path.stem
    if stem not in REGISTER_SIBLING_SPEC_REQUIRED:
        return finding(
            "registry-format",
            "info",
            "Register table declares a kind v1 does not validate",
            resolved_str(str(path)),
            f"declares register/v1 kind={kind!r} — v1 validates projects, ports, launchd, mini-pc and servers only.",
            "Keep known register/v1 tables in register/<kind>.yaml.",
            {"kind": kind},
        )
    issues: List[str] = []
    if kind != stem:
        issues.append(f"kind is {kind!r}, expected {stem!r}")
    updated = head.get("updated")
    if not isinstance(updated, str) or not DATE_ONLY_RE.match(updated):
        issues.append(f"updated is missing or not YYYY-MM-DD: {updated!r}")
    rows = parse_register_rows(text, include_spec=True)
    if not rows:
        issues.append("entries must contain at least one `- id:` row")
    seen_ids: Dict[str, int] = {}
    max_as_of = ""
    allowed_statuses = {"active", "pending", "stale"} | ({"retired"} if stem == "ports" else set())
    for row in rows:
        rid = row.get("id") or ""
        if not rid or not _REGISTER_ID_RE.match(rid):
            issues.append(f"invalid id {rid!r}")
        else:
            seen_ids[rid] = seen_ids.get(rid, 0) + 1
        status = row.get("status") or ""
        if status not in allowed_statuses:
            issues.append(f"row {rid or '?'} status {status!r} not in {sorted(allowed_statuses)}")
        as_of = row.get("as_of") or ""
        if not DATE_ONLY_RE.match(as_of):
            issues.append(f"row {rid or '?'} as_of is not YYYY-MM-DD: {as_of!r}")
        elif as_of > max_as_of:
            max_as_of = as_of
        if not (row.get("name") or "").strip():
            issues.append(f"row {rid or '?'} name is missing")
        if stem == "ports":
            port_val = (row.get("spec.port") or "").strip()
            port_valid, is_port_range = _parse_port_spec(port_val)
            valid_port_range = port_valid and is_port_range
            for req in REGISTER_SIBLING_SPEC_REQUIRED[stem]:
                key = f"spec.{req}"
                optional_missing = (
                    (status == "retired" and req in ("host", "url"))
                    or (req == "url" and valid_port_range)
                )
                if key not in row and not optional_missing:
                    issues.append(f"row {rid or '?'} missing spec.{req}")
            if not port_valid:
                if not port_val or not _PORT_SPEC_RE.match(port_val):
                    issues.append(f"row {rid or '?'} spec.port {port_val!r} is not a port or range")
                else:
                    issues.append(
                        f"row {rid or '?'} spec.port {port_val!r} is out of range or inverted (1-65535)"
                    )
            for req in ("type", "project"):
                if f"spec.{req}" in row and not (row.get(f"spec.{req}") or "").strip():
                    issues.append(f"row {rid or '?'} empty spec.{req}")
            if status != "retired":
                for req in ("host", "url"):
                    if req == "url" and valid_port_range:
                        continue
                    if f"spec.{req}" in row and not (row.get(f"spec.{req}") or "").strip():
                        issues.append(f"row {rid or '?'} empty spec.{req}")
        else:
            for req in REGISTER_SIBLING_SPEC_REQUIRED[stem]:
                key = f"spec.{req}"
                if key not in row:
                    issues.append(f"row {rid or '?'} missing spec.{req}")
                elif not (row.get(key) or "").strip():
                    issues.append(f"row {rid or '?'} empty spec.{req}")
            if stem == "launchd":
                label = row.get("spec.label") or ""
                if rid and label != rid:
                    issues.append(f"row {rid} spec.label {label!r} must equal id")
                host = row.get("spec.host") or ""
                if host not in known_hosts:
                    issues.append(f"row {rid or '?'} spec.host {host!r} not in {sorted(known_hosts)}")
    for rid, count in seen_ids.items():
        if count > 1:
            issues.append(f"id {rid!r} appears {count} times")
    if isinstance(updated, str) and DATE_ONLY_RE.match(updated) and max_as_of and updated < max_as_of:
        issues.append(f"updated ({updated}) predates max as_of ({max_as_of})")
    if not issues:
        return None
    return finding(
        "registry-format",
        "medium",
        "Register table violates the register/v1 contract",
        resolved_str(str(path)),
        "; ".join(issues[:10]),
        f"Fix the register/v1 envelope and rows in {path.name}.",
        {"kind": stem, "count": len(issues), "issues": issues[:20]},
    )


def resolve_registry_row_path(raw: str, hub_root: Path, home: Path) -> Optional[Path]:
    value = raw.strip().rstrip("/")
    if not value:
        return None
    if value.startswith("~"):
        return home / value[2:]
    candidate = Path(value)
    if candidate.is_absolute():
        return candidate
    return (hub_root / candidate).resolve()


def check_registry_drift(
    registry: Dict[str, Any],
    config: ScanConfig,
    hub_layout: Dict[str, Path],
    stats: Dict[str, Any],
    previous_registry: Optional[Dict[str, Any]],
    previous_error: Optional[str] = None,
    waivers: Sequence[Dict[str, str]] = (),
    waived_out: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    findings: List[Dict[str, Any]] = []
    home = config.home
    hub = config.hub
    projects = registry.get("projects", [])
    if hub is not None and not os.path.isfile(hub / "hub.yaml") and not os.path.isfile(hub / "AGENTS.md"):
        findings.append(
            finding(
                "hub-manifest-missing",
                "high",
                "Attached hub is not recognizable as a hub",
                str(hub),
                f"{hub} has neither hub.yaml nor AGENTS.md, so no hub contract applies to it.",
                "Point config/--hub at a real hub (`guster hub init`), or drop the hub setting.",
                {"hub": str(hub)},
            )
        )
    machine_paths: Set[str] = set()
    machine_projects: Set[str] = set()
    for project in projects:
        try:
            key = str(Path(project["path"]).resolve())
        except OSError:
            continue
        machine_paths.add(key)
        if not project.get("container"):
            machine_projects.add(key)
    human_paths: Set[str] = set()
    dead_rows: List[str] = []
    unscanned_rows: List[str] = []
    register_path: Optional[Path] = None
    register_rows: List[Dict[str, str]] = []
    register_text = ""
    register_display = ""
    if hub is not None:
        register_path = hub / "register" / "projects.yaml"
        register_display = resolved_str(str(register_path))
        if not os.path.isfile(register_path) and hub_layout.get("projects") is not None:
            findings.append(
                finding(
                    "registry-drift",
                    "medium",
                    "Hub has no register/projects.yaml",
                    register_display,
                    "The hub declares a projects section but carries no register table, so the "
                    "CTX-10 three-way diff cannot run (0.9.4 replaced projects/_registry.md).",
                    "Create register/projects.yaml (register/v1 header + one row per project); "
                    "see CHANGELOG 0.9.4 for the migration.",
                    {"hub": resolved_str(str(hub))},
                )
            )
        if os.path.isfile(register_path):
            register_text = read_text(register_path, limit=1_000_000)
            register_rows = parse_register_rows(register_text, include_spec=True)
            hub_root = hub.expanduser().resolve()
            for row in register_rows:
                raw = row.get("path") or ""
                if not raw:
                    continue
                if REGISTRY_REMOTE_FORM.match(raw):
                    stats["registry_rows_remote"] += 1
                    continue
                resolved = resolve_registry_row_path(raw, hub_root, home)
                if resolved is None:
                    continue
                try:
                    key = str(resolved.resolve())
                except OSError:
                    continue
                human_paths.add(key)
                if not os.path.exists(resolved):
                    if _is_planned_row(row):
                        stats["registry_rows_planned"] = stats.get("registry_rows_planned", 0) + 1
                    else:
                        dead_rows.append(raw)
                elif (
                    not _is_placeholder_path(raw)
                    and getattr(config, "scope", "machine") == "machine"
                    and key not in machine_paths
                ):
                    if not _is_covered_non_git_workspace(
                        resolved, hub_root, config.roots, getattr(config, "zones", ())
                    ):
                        unscanned_rows.append(raw)
    stats["registry_rows"] = len(register_rows)
    stats["registry_drift_dead_rows"] = len(dead_rows)
    stats["registry_drift_unscanned_rows"] = len(unscanned_rows)
    if register_path is not None and os.path.isfile(register_path):
        format_issues: List[str] = []
        header = parse_yaml_head(register_text)
        if header.get("schema") != REGISTER_SCHEMA:
            format_issues.append(f"schema is {header.get('schema')!r}, expected '{REGISTER_SCHEMA}'")
        if header.get("kind") != REGISTER_KIND:
            format_issues.append(f"kind is {header.get('kind')!r}, expected '{REGISTER_KIND}'")
        if not register_rows and has_top_level_row_keys(register_text):
            format_issues.append(
                "no project rows parsed — expected top-level `- id:` list items under `projects:`"
            )
        unread_rows = count_unread_row_items(register_text) if not register_rows else 0
        if unread_rows:
            format_issues.append(
                f"{unread_rows} list item(s) were not read as project rows — expected "
                "`- id:` list items indented 0-2 spaces under `projects:`"
            )
        if has_flow_style_rows(register_text):
            format_issues.append(
                "flow-style rows (`- {id: ...}`) are not read; write one `- id:` list item per row"
            )
        seen_ids: Dict[str, int] = {}
        for row in register_rows:
            row_id = row.get("id") or ""
            if not row_id:
                format_issues.append("a row has no id")
            else:
                seen_ids[row_id] = seen_ids.get(row_id, 0) + 1
            if not row.get("path"):
                format_issues.append(f"row {row_id or '(no id)'} has no spec.path")
            as_of = row.get("as_of") or ""
            if as_of and not DATE_ONLY_RE.match(as_of):
                format_issues.append(f"row {row_id or '(no id)'} as_of is not YYYY-MM-DD: {as_of!r}")
            row_status = row.get("status") or ""
            if row_status and row_status not in REGISTER_STATUSES:
                format_issues.append(
                    f"row {row_id or '(no id)'} status {row_status!r} not in vocabulary "
                    f"{sorted(REGISTER_STATUSES)}"
                )
        for row_id, count in seen_ids.items():
            if count > 1:
                format_issues.append(f"id {row_id!r} appears {count} times")
        stats["registry_format_bad"] = len(format_issues)
        if format_issues:
            findings.append(
                finding(
                    "registry-format",
                    "medium",
                    "Register table violates the register/v1 contract",
                    register_display,
                    "; ".join(format_issues[:10]),
                    "Fix the header (schema/kind) and each row (unique id, spec.path, YYYY-MM-DD as_of).",
                    {"count": len(format_issues), "issues": format_issues[:20]},
                )
            )
        if dead_rows:
            findings.append(
                finding(
                    "registry-drift",
                    "medium",
                    "Register rows point at paths that do not exist",
                    register_display,
                    f"{len(dead_rows)} row(s) in the register name a path that is not on disk.",
                    "Fix the row path, or delete the row; a register row must resolve to the project directory.",
                    {"count": len(dead_rows), "rows": dead_rows[:10]},
                )
            )
        if unscanned_rows:
            findings.append(
                finding(
                    "registry-drift",
                    "medium",
                    "Register rows are outside the machine scan",
                    register_display,
                    f"{len(unscanned_rows)} registered path(s) exist but the scan never records them; "
                    "the machine table cannot see what the register claims.",
                    "Add the containing directory to the configured roots (`guster init --root <dir>`), or fix the row path.",
                    {"count": len(unscanned_rows), "rows": unscanned_rows[:10]},
                )
            )
        unregistered = sorted(machine_projects - human_paths)
        stats["registry_drift_unregistered"] = len(unregistered)
        if unregistered:
            active_unreg, waived_unreg = partition_targets_by_waiver(
                "registry-drift", unregistered, waivers, hub
            )
            if waived_unreg and waived_out is not None:
                for path_str, reason in waived_unreg:
                    entry = finding(
                        "registry-drift",
                        "low",
                        "Scanned projects are not registered in the hub",
                        path_str,
                        "1 scanned project(s) have no row in the register.",
                        "Add a register/projects.yaml row per project, or waive deliberately unregistered ones in hub.yaml.",
                        {"count": 1, "examples": [path_str]},
                    )
                    entry["waiver_reason"] = reason
                    waived_out.append(entry)
            if active_unreg:
                findings.append(
                    finding(
                        "registry-drift",
                        "low",
                        "Scanned projects are not registered in the hub",
                        active_unreg[0],
                        f"{len(active_unreg)} scanned project(s) have no row in the register.",
                        "Add a register/projects.yaml row per project, or waive deliberately unregistered ones in hub.yaml.",
                        {"count": len(active_unreg), "examples": active_unreg[:10]},
                    )
                )
    if hub is not None and os.path.isdir(hub / "register"):
        register_dir = hub / "register"
        known_hosts = _known_register_hosts(register_dir)
        try:
            register_siblings = sorted(register_dir.iterdir())
        except OSError:
            register_siblings = []
        for extra in register_siblings:
            if not os.path.isfile(extra) or extra.suffix.lower() not in {".yaml", ".yml"}:
                continue
            if register_path is not None and extra == register_path:
                continue
            sibling_finding = _validate_sibling_register(extra, known_hosts)
            if sibling_finding is not None:
                if sibling_finding["severity"] != "info":
                    stats["registry_format_bad"] = stats.get("registry_format_bad", 0) + int(
                        sibling_finding["evidence"].get("count", 1)
                    )
                findings.append(sibling_finding)
    if previous_error is not None:
        persisted_registry, baseline_error = None, previous_error
    elif previous_registry is None:
        persisted_registry, baseline_error = load_json_strict(config.state_dir / "registry.json")
    else:
        persisted_registry, baseline_error = previous_registry, None
    if baseline_error is not None:
        findings.append(
            finding(
                "registry-drift",
                "medium",
                "Machine registry baseline is corrupt",
                str(config.state_dir / "registry.json"),
                "registry baseline corrupt; drift check skipped",
                "Fix or delete registry.json so the machine↔disk drift check has a readable baseline.",
                {"error": baseline_error},
            )
        )
    elif isinstance(persisted_registry, dict) and isinstance(persisted_registry.get("projects"), list):
        persisted_paths: Set[str] = set()
        for project in persisted_registry["projects"]:
            if not isinstance(project, dict) or not project.get("path"):
                continue
            try:
                persisted_paths.add(str(Path(project["path"]).resolve()))
            except OSError:
                continue
        if persisted_paths != machine_paths:
            vanished = sorted(persisted_paths - machine_paths)
            appeared = sorted(machine_paths - persisted_paths)
            stats["registry_drift_stale_machine"] = len(vanished) + len(appeared)
            findings.append(
                finding(
                    "registry-drift",
                    "low",
                    "Machine registry is out of date with disk",
                    str(config.state_dir / "registry.json"),
                    f"{len(vanished)} project(s) listed in registry.json no longer scan; "
                    f"{len(appeared)} on disk are missing from it.",
                    "Re-run `guster scan`/`guster doctor` without --no-write to refresh the machine table.",
                    {"vanished": vanished[:10], "appeared": appeared[:10]},
                )
            )
    return findings
