"""Pointer, freshness, layout, budget, hygiene and manifest policy checks."""

from __future__ import annotations

import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set

from .discover import ScanConfig, STANDARD_AGENTS_SLOTS, in_scope_path
from .discover_artifacts import RECOGNIZED_AGENTS_ENTRIES
from .policy_common import (
    FRESH_SOURCE_STATS,
    RESIDENT_ENTRIES,
    count_lines,
    extract_filename_date,
    extract_verified_date,
    file_size,
    finding,
    git_unavailable_finding,
    partition_items_by_waiver,
    partition_targets_by_waiver,
    record_waived,
    resolved_str,
    suggest_slot,
)
from .probe import walk_error_path
from .util import (
    age_days,
    extract_naked_pointers,
    extract_pointers,
    git_last_commit_dates,
    parse_date,
    read_text,
    relative,
    resolve_pointer_status,
)


def resident_entries(home: Path) -> List[Path]:
    seen: Set[str] = set()
    entries: List[Path] = []
    for folder, name in RESIDENT_ENTRIES:
        path = home / folder / name
        if not os.path.isfile(path):
            continue
        try:
            real = str(path.resolve())
        except OSError:
            continue
        if real in seen:
            continue
        seen.add(real)
        entries.append(path)
    return entries


def check_scan_completeness(
    registry: Dict[str, Any],
    scoped: Optional[List[Path]],
    waivers: Sequence[Dict[str, str]] = (),
    hub: Optional[Path] = None,
    waived_out: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    scan_errors = registry.get("scan_errors") or {}
    recorded = scan_errors.get("errors")
    if isinstance(recorded, list):
        messages = [str(item) for item in recorded]
    else:
        messages = [str(item) for item in (scan_errors.get("examples") or [])]
    if scoped is not None:
        messages = [item for item in messages if in_scope_path(walk_error_path(item), scoped)]
    if not messages:
        return []

    def build(items: List[str]) -> Dict[str, Any]:
        listed = "; ".join(items[:3])
        more = len(items) - 3
        return finding(
            "scan-incomplete",
            "high",
            "Scan skipped unreadable directories",
            walk_error_path(items[0]),
            f"{len(items)} director{'y is' if len(items) == 1 else 'ies are'} unreadable, so their files "
            f"are missing from this report: {listed}" + (f" (and {more} more)" if more > 0 else ""),
            "Restore read access to the listed directories (or remove them), then re-run.",
            {"count": len(items), "examples": items[:10]},
        )

    active, waived_pairs = partition_items_by_waiver(
        "scan-incomplete", messages, walk_error_path, waivers, hub
    )
    for message, reason in waived_pairs:
        record_waived(waived_out, build([message]), reason)
    return [build(active)] if active else []


def check_resident_budget(
    home: Path,
    hub: Optional[Path],
    scope: str,
    stats: Dict[str, Any],
    resident_byte_budget: int = 20_000,
) -> List[Dict[str, Any]]:
    findings: List[Dict[str, Any]] = []
    user_agents = resident_entries(home) if scope != "hub" else []
    hub_agents = (hub / "AGENTS.md") if hub and os.path.isfile(hub / "AGENTS.md") else None
    resident_bytes = sum(file_size(path) for path in user_agents) + (
        file_size(hub_agents) if hub_agents else 0
    )
    resident_lines = sum(count_lines(path) for path in user_agents) + (
        count_lines(hub_agents) if hub_agents else 0
    )
    stats["resident_bytes"] = resident_bytes
    stats["resident_byte_budget"] = resident_byte_budget
    stats["resident_lines"] = resident_lines
    stats["resident_entries"] = len(user_agents)
    if resident_bytes > resident_byte_budget:
        label_kb = (
            f"{resident_byte_budget // 1000} KB"
            if resident_byte_budget % 1000 == 0
            else f"{resident_byte_budget} bytes"
        )
        findings.append(
            finding(
                "resident-budget",
                "medium",
                f"Resident context exceeds {label_kb}",
                str(user_agents[0] if user_agents else (hub_agents or "")),
                f"User + hub resident instruction is {resident_bytes} bytes / {resident_lines} lines.",
                "Move procedures, examples and state tables into knowledge or skills; keep only rules and pointers.",
                {
                    "bytes": resident_bytes,
                    "lines": resident_lines,
                    "target_bytes": resident_byte_budget,
                },
            )
        )
    for path in user_agents:
        lines = count_lines(path)
        if lines > 150:
            findings.append(
                finding(
                    "resident-budget",
                    "medium",
                    "User-level instruction exceeds soft line budget",
                    str(path),
                    f"{lines} lines; soft target is 150.",
                    "Demote long procedures and examples.",
                )
            )
    if hub_agents and count_lines(hub_agents) > 50:
        findings.append(
            finding(
                "resident-budget",
                "medium",
                "Hub instruction exceeds soft line budget",
                str(hub_agents),
                f"{count_lines(hub_agents)} lines; soft target is 50.",
                "Move detail into a knowledge reference doc under knowledge/general/.",
            )
        )
    return findings


def check_skill_metadata(
    skills: List[Dict[str, Any]], home: Path, stats: Dict[str, Any]
) -> List[Dict[str, Any]]:
    findings: List[Dict[str, Any]] = []
    total_skill_chars = sum(int(skill.get("description_chars", 0)) for skill in skills)
    host_skill_chars = sum(
        int(skill.get("description_chars", 0))
        for skill in skills
        if skill.get("source") in (None, "host", "mixed")
    )
    plugin_skill_chars = total_skill_chars - host_skill_chars
    stats["skill_chars"] = total_skill_chars
    stats["skill_chars_host"] = host_skill_chars
    stats["skill_chars_plugin"] = plugin_skill_chars
    for skill in skills:
        chars = int(skill.get("description_chars", 0))
        if chars <= 500:
            continue
        findings.append(
            finding(
                "skill-budget",
                "high",
                "Skill description exceeds per-item budget",
                skill.get("root", ""),
                f"{skill.get('name')} description is {chars} chars; limit is 500.",
                "Shorten the description to trigger conditions only; move detail into SKILL.md body.",
                {"skill": skill.get("name"), "chars": chars},
            )
        )
    if total_skill_chars > 6_000:
        findings.append(
            finding(
                "skill-budget",
                "high",
                "Skill metadata exceeds total budget",
                str(home / ".agents" / "skills"),
                f"Unique skill descriptions total {total_skill_chars} chars "
                f"(host: {host_skill_chars}, plugin: {plugin_skill_chars}); budget is 6,000.",
                "Trim the longest descriptions first; keep each description to one clear trigger sentence.",
                {
                    "chars": total_skill_chars,
                    "host_chars": host_skill_chars,
                    "plugin_chars": plugin_skill_chars,
                    "target": 6_000,
                },
            )
        )
    return findings


def check_skill_copy_drift(
    skills: List[Dict[str, Any]],
    waivers: Sequence[Dict[str, str]] = (),
    hub: Optional[Path] = None,
    waived_out: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    findings: List[Dict[str, Any]] = []
    host_by_base: Dict[str, List[Dict[str, Any]]] = {}
    plugin_by_base: Dict[str, List[Dict[str, Any]]] = {}

    def copy_root(copy: Dict[str, Any]) -> str:
        return str(copy.get("root") or "")

    def drift(name: Any, copies: List[Dict[str, Any]], fallback: str) -> Dict[str, Any]:
        return finding(
            "skill-copy-drift",
            "high",
            "Skill copies drifted",
            copies[0].get("root", fallback),
            f"{name} has {len({copy.get('hash') for copy in copies if copy.get('hash')})} different copies.",
            "Make copies byte-identical or replace the copy strategy with symlinks where the host supports it.",
            {"copies": copies},
        )

    for skill in skills:
        base = str(skill.get("skill_name") or skill.get("name") or "")
        copies = skill.get("copies", [])
        host_copies = [c for c in copies if c.get("source", "host") == "host"]
        plugin_copies = [c for c in copies if c.get("source") == "plugin"]
        if host_copies:
            host_by_base.setdefault(base, []).extend(host_copies)
        if plugin_copies:
            plugin_by_base.setdefault(base, []).extend(plugin_copies)
        if len(host_copies) > 1 and len({copy.get("hash") for copy in host_copies if copy.get("hash")}) > 1:
            active, waived_pairs = partition_items_by_waiver(
                "skill-copy-drift", host_copies, copy_root, waivers, hub
            )
            for copy, reason in waived_pairs:
                record_waived(waived_out, drift(skill.get("name"), [copy], skill.get("root", "")), reason)
            if len(active) > 1 and len({copy.get("hash") for copy in active if copy.get("hash")}) > 1:
                findings.append(drift(skill.get("name"), active, skill.get("root", "")))
    for base in sorted(set(host_by_base) & set(plugin_by_base)):
        host_copies = sorted(host_by_base[base], key=copy_root)
        plugin_copies = sorted(plugin_by_base[base], key=copy_root)

        def shadow(copies: List[Dict[str, Any]]) -> Dict[str, Any]:
            hosts = sorted({str(c.get("host") or "") for c in copies})
            plugins = sorted({str(c.get("host") or "") for c in plugin_copies})
            return finding(
                "skill-plugin-shadow",
                "high",
                "Host skill shadows an enabled plugin skill",
                copy_root(copies[0]),
                f"{base} exists in loose host skill root(s) ({', '.join(hosts)}) "
                f"and in enabled plugin(s) ({', '.join(plugins)}).",
                "Delete the loose host skill directory after verifying plugin parity so one source of truth remains.",
                {"skill": base, "host_copies": copies, "plugin_copies": plugin_copies},
            )

        active, waived_pairs = partition_items_by_waiver(
            "skill-plugin-shadow", host_copies, copy_root, waivers, hub
        )
        for copy, reason in waived_pairs:
            record_waived(waived_out, shadow([copy]), reason)
        if active:
            findings.append(shadow(active))
    return findings


def check_project_layout(
    projects: List[Dict[str, Any]],
    stats: Dict[str, Any],
    extra_slots: Sequence[str] = (),
) -> List[Dict[str, Any]]:
    findings: List[Dict[str, Any]] = []
    allowed_top = set(STANDARD_AGENTS_SLOTS) | RECOGNIZED_AGENTS_ENTRIES | set(extra_slots)
    for project in projects:
        if not project.get("agents_dir") or project.get("container"):
            continue
        entries = project.get("agents_entries", [])
        if entries and set(entries).issubset({"skills", "plugins", "mabb", "openspec", "todos.yaml", "todos.yml", "todos.md", "spec.md"}):
            continue
        stats["agents_dirs_total"] += 1
        if project.get("has_index"):
            stats["agents_indexed"] += 1
        unknown = [entry for entry in entries if entry not in allowed_top]
        slots_ok = set(STANDARD_AGENTS_SLOTS).issubset(set(project.get("standard_slots", [])))
        if project.get("has_index") and slots_ok and not unknown:
            stats["agents_dirs_compliant"] += 1
        elif not project.get("has_index"):
            stats["agents_dirs_missing_index"] += 1
        elif not slots_ok:
            stats["agents_dirs_missing_slots"] += 1
        else:
            stats["agents_dirs_extra_entries"] += 1
        if unknown:
            stats["misplaced_entries"] += len(unknown)
            agents_root = Path(project.get("agents_dir") or "")
            suggested = {
                entry: suggest_slot(entry, os.path.isdir(agents_root / entry))
                for entry in unknown
            }
            findings.append(
                finding(
                    "misplaced-artifact",
                    "medium",
                    "Project .agents has task-shaped top-level entries",
                    resolved_str(str(project["path"])),
                    f"{len(unknown)} top-level entr{'y' if len(unknown) == 1 else 'ies'} do not match the standard slots.",
                    "Move task bundles under evidence/, plans/, wiki/ or archive/, then add a README index.",
                    {"entries": unknown[:100], "suggested": suggested},
                )
            )
    return findings


def check_state_freshness(
    artifacts: List[Dict[str, Any]],
    projects: List[Dict[str, Any]],
    hub: Optional[Path],
    hub_layout: Dict[str, Path],
    git_failures: Dict[str, Dict[str, str]],
    stats: Dict[str, Any],
    waivers: Sequence[Dict[str, str]] = (),
    waived_out: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    findings: List[Dict[str, Any]] = []
    state_prefixes = ["handoff/", "register/", ".agents/plans/"]
    if hub_layout:
        state_prefixes.append(relative(hub_layout["projects"], hub).rstrip("/") + "/")
    state_docs = [
        item
        for item in artifacts
        if item.get("plane") == "state"
        and any(item.get("rel", "").startswith(prefix) for prefix in state_prefixes)
    ]
    stats["state_docs_total"] = len(state_docs)
    commit_dates: Dict[str, str] = {}
    if hub:
        commit_dates, log_error = git_last_commit_dates(hub)
        if log_error is not None:
            git_failures.setdefault(str(hub), {})["log"] = log_error
            commit_dates = {}
    project_roots = {str(project["id"]): Path(project["path"]) for project in projects}
    project_commit_dates: Dict[str, Dict[str, str]] = {}
    stale_missing: List[str] = []
    stale_old: List[str] = []
    for item in state_docs:
        path = Path(item["path"])
        text = read_text(path, limit=500_000)
        verified = (
            item.get("verified_at")
            or extract_verified_date(text)
            or extract_filename_date(path)
        )
        source = "declared"
        if not verified:
            project_root = project_roots.get(str(item.get("project")))
            if project_root is None:
                verified = commit_dates.get(item.get("rel", ""), "")
            else:
                key = str(project_root)
                if key not in project_commit_dates:
                    dates, log_error = git_last_commit_dates(project_root)
                    if log_error is not None:
                        git_failures.setdefault(key, {})["log"] = log_error
                        dates = {}
                    project_commit_dates[key] = dates
                verified = project_commit_dates[key].get(item.get("rel", ""), "")
            source = "git"
        if not verified and item.get("mtime"):
            verified = (
                datetime.fromtimestamp(float(item["mtime"]), tz=timezone.utc)
                .date()
                .isoformat()
            )
            source = "mtime"
        if not verified:
            stale_missing.append(resolved_str(str(path)))
            continue
        parsed = parse_date(verified)
        if parsed is None:
            stale_missing.append(resolved_str(str(path)))
            continue
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        if (datetime.now(timezone.utc) - parsed.astimezone(timezone.utc)).days <= 90:
            stats["state_docs_fresh"] += 1
            stats[FRESH_SOURCE_STATS[source]] += 1
        else:
            stale_old.append(resolved_str(str(path)))
    for group_paths, title, msg_tpl, suggestion in (
        (
            stale_missing,
            "State documents lack a verifiable freshness date",
            "{n} state document(s) have no verified_at or update date.",
            "Add verified_at to project state docs/handoffs/environment docs; refresh active ones before relying on them.",
        ),
        (
            stale_old,
            "State documents are older than 90 days",
            "{n} state document(s) are older than the 90-day SLA.",
            "Re-verify against git/runtime and update verified_at, or archive the document.",
        ),
    ):
        if not group_paths:
            continue
        active, waived_pairs = partition_targets_by_waiver("stale-state", group_paths, waivers, hub)
        if waived_pairs and waived_out is not None:
            for path_str, reason in waived_pairs:
                entry = finding(
                    "stale-state",
                    "medium",
                    title,
                    path_str,
                    msg_tpl.format(n=1),
                    suggestion,
                    {"count": 1, "examples": [path_str]},
                )
                entry["waiver_reason"] = reason
                waived_out.append(entry)
        if active:
            findings.append(
                finding(
                    "stale-state",
                    "medium",
                    title,
                    active[0],
                    msg_tpl.format(n=len(active)),
                    suggestion,
                    {"count": len(active), "examples": active[:10]},
                )
            )
    stats["git_probe_failures"] = len(git_failures)
    active_repos, waived_pairs = partition_items_by_waiver(
        "git-unavailable", list(git_failures), str, waivers, hub
    )
    for repo, reason in waived_pairs:
        record_waived(waived_out, git_unavailable_finding({repo: git_failures[repo]}), reason)
    if active_repos:
        findings.append(
            git_unavailable_finding({repo: git_failures[repo] for repo in active_repos})
        )
    return findings


def resident_pointer_files(
    existing: Sequence[Dict[str, Any]], home: Path
) -> List[Dict[str, Any]]:
    """Host instruction entries as pointer files, deduplicated by real path
    against the files already in the scan (a root that contains the entry
    must not count it twice; host symlinks to one file count once)."""
    known: Set[str] = set()
    for item in existing:
        known.add(resolved_str(item["path"]))
    files: List[Dict[str, Any]] = []
    for path in resident_entries(home):
        real = resolved_str(str(path))
        if real in known:
            continue
        known.add(real)
        files.append({"path": str(path), "kind": "instruction", "plane": "host"})
    return files


def check_pointers(
    artifacts: List[Dict[str, Any]],
    structured_notes: List[Dict[str, Any]],
    hub: Optional[Path],
    home: Path,
    config: ScanConfig,
    stats: Dict[str, Any],
) -> List[Dict[str, Any]]:
    findings: List[Dict[str, Any]] = []
    discovered_pointer_files = [
        item
        for item in artifacts
        if Path(item["path"]).suffix.lower() == ".md"
        and (
            Path(item["path"]).name in {"AGENTS.md", "CLAUDE.md"}
            or (
                Path(item["path"]).name == "README.md"
                and (
                    item.get("kind") in {"instruction", "tool"}
                    or item.get("path", "").endswith(
                        (
                            "/knowledge/README.md",
                            "/tools/README.md",
                            "/.agents/README.md",
                            "/.agents/wiki/README.md",
                        )
                    )
                )
            )
        )
    ]
    seen_pointer_paths = {item["path"] for item in discovered_pointer_files}
    discovered_pointer_files += [
        item for item in structured_notes if item["path"] not in seen_pointer_paths
    ]
    resident: List[Dict[str, Any]] = []
    if getattr(config, "scope", "machine") != "hub":
        resident = resident_pointer_files(discovered_pointer_files, home)
    stats["pointer_files_resident"] = len(resident)
    pointer_files = resident + discovered_pointer_files
    stats["pointer_files_total"] = len(pointer_files)
    scanned_pointer_files = pointer_files[:500]
    stats["pointer_files_scanned"] = len(scanned_pointer_files)
    broken_by_file: List[Dict[str, Any]] = []
    naked_by_file: List[Dict[str, Any]] = []
    for item in scanned_pointer_files:
        path = Path(item["path"])
        text = read_text(path, limit=1_000_000)
        pointers = extract_pointers(text)
        broken: List[str] = []
        for pointer in pointers:
            resolved, unverified = resolve_pointer_status(
                pointer, path, hub, home, config_roots=config.roots
            )
            if unverified:
                stats["pointers_unverified"] += 1
                continue
            if resolved is None:
                continue
            stats["pointers_checked"] += 1
            if os.path.exists(resolved):
                stats["pointers_valid"] += 1
            else:
                broken.append(pointer)
                stats["broken_pointers"] += 1
        if broken:
            broken_by_file.append(
                finding(
                    "broken-pointer",
                    "high",
                    "Broken context pointer",
                    resolved_str(str(path)),
                    f"{len(broken)} pointer(s) do not resolve.",
                    "Fix the path or replace it with a pointer that states when to read the target.",
                    {"pointers": broken[:10]},
                )
            )
        naked = extract_naked_pointers(text)
        if naked:
            stats["naked_pointers"] += len(naked)
            naked_by_file.append(
                finding(
                    "naked-pointer",
                    "medium",
                    "Path in prose is not machine-verifiable",
                    resolved_str(str(path)),
                    f"{len(naked)} file path(s) sit outside a link or code span, so the pointer check never sees them.",
                    "Wrap each path in a markdown link or inline code (CTX-03, reference/spec.md).",
                    {"paths": naked[:10]},
                )
            )
    findings.extend(broken_by_file)
    findings.extend(naked_by_file)
    return findings


def check_governance_overlap(
    registry: Dict[str, Any],
    waivers: Sequence[Dict[str, str]] = (),
    hub: Optional[Path] = None,
    waived_out: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    governance_docs = [str(item) for item in registry.get("governance_docs") or []]

    def overlap(docs: List[str]) -> Dict[str, Any]:
        return finding(
            "governance-overlap",
            "high",
            "Too many documents claim to define context governance",
            docs[0],
            f"{len(docs)} primary framework documents are present.",
            "Keep one primary framework and label the rest as facets or history.",
            {"docs": docs},
        )

    active, waived_pairs = partition_items_by_waiver(
        "governance-overlap", governance_docs, str, waivers, hub
    )
    for doc, reason in waived_pairs:
        record_waived(waived_out, overlap([doc]), reason)
    return [overlap(active)] if len(active) > 4 else []


def check_tmp_hygiene(
    projects: List[Dict[str, Any]],
    waivers: Sequence[Dict[str, str]] = (),
    hub: Optional[Path] = None,
    waived_out: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    tmp_old = [
        str(path)
        for project in projects
        if project.get("agents_dir") and os.path.isdir(Path(project["agents_dir"]) / "tmp")
        for path in (Path(project["agents_dir"]) / "tmp").rglob("*")
        if os.path.isfile(path) and (age_days(path) or 0.0) > 14
    ]
    if not tmp_old:
        return []

    def overdue(paths: List[str]) -> Dict[str, Any]:
        return finding(
            "tmp-overdue",
            "low",
            "Temporary files exceed the 14-day TTL",
            paths[0],
            f"{len(paths)} file(s) in .agents/tmp are older than 14 days.",
            "Archive what matters and delete the rest; tmp is not a knowledge store.",
            {"count": len(paths), "examples": paths[:10]},
        )

    active, waived_pairs = partition_items_by_waiver("tmp-overdue", tmp_old, str, waivers, hub)
    for path, reason in waived_pairs:
        record_waived(waived_out, overdue([path]), reason)
    return [overdue(active)] if active else []


def check_plugin_manifests(
    registry: Dict[str, Any],
    waivers: Sequence[Dict[str, str]] = (),
    hub: Optional[Path] = None,
    waived_out: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    findings: List[Dict[str, Any]] = []
    manifests = registry.get("plugin_manifests", {})
    usable: Dict[str, Optional[str]] = {}
    for key, value in sorted(manifests.items()):
        if not isinstance(value, dict):
            continue
        path = str(value.get("path") or "")
        version = value.get("version")
        reason = value.get("error")
        if reason is None and not (isinstance(version, str) and version.strip()):
            reason = "declares no version"
        usable[key] = None if (not value.get("exists") or reason is not None) else version
        if not value.get("exists"):
            findings.append(
                finding(
                    "host-manifest-drift",
                    "high",
                    "Plugin manifest is missing",
                    path,
                    f"plugin manifest missing: {path}",
                    "Reinstall or repair the plugin so every host manifest (codex, zcode, package) is present.",
                    {"key": key, "path": path},
                )
            )
        elif reason is not None:
            findings.append(
                finding(
                    "host-manifest-drift",
                    "high",
                    "Plugin manifest is unusable",
                    path,
                    f"plugin manifest unusable: {path} ({reason})",
                    "Repair or delete the file, then reinstall the plugin so every host manifest "
                    "(codex, zcode, package) is a JSON object carrying the plugin version.",
                    {"key": key, "path": path, "reason": reason},
                )
            )
    versions = {key: usable[key] for key in manifests if key in usable}
    if len(set(versions.values())) > 1:
        active, waived_pairs = partition_items_by_waiver(
            "host-manifest-drift",
            list(versions),
            lambda key: str(manifests[key].get("path") or ""),
            waivers,
            hub,
        )

        def disagree(remaining: List[str]) -> Dict[str, Any]:
            compared = {key: versions[key] for key in remaining}
            lead = "package" if "package" in compared else remaining[0]
            return finding(
                "host-manifest-drift",
                "high",
                "Plugin manifests disagree on version",
                str(manifests[lead].get("path", "")),
                f"Manifest versions: {compared}",
                "Synchronize Codex, ZCode and package versions before release.",
                {"versions": compared},
            )

        for key, reason in waived_pairs:
            record_waived(waived_out, disagree([key]), reason)
        if len({versions[key] for key in active}) > 1:
            findings.append(disagree(active))
    return findings
