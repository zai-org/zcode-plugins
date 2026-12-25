"""Shared helpers for policy checks: findings, paths, dates, waivers and scope matching."""

from __future__ import annotations

import os
import re
from datetime import date, datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from .discover import in_scope_path
from .rules import COMMON_KNOWLEDGE_NAMES
from .util import GIT_NOT_FOUND, read_text

SEVERITY_ORDER = {"critical": 0, "high": 1, "medium": 2, "low": 3, "info": 4}
MEDIA_SUFFIXES = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".mp4", ".mov", ".wav", ".mp3"}
RESIDENT_ENTRIES = (
    (".zcode", "AGENTS.md"),
    (".dsh", "AGENTS.md"),
    (".codex", "AGENTS.md"),
    (".claude", "CLAUDE.md"),
)
DATE_HEADER_LINES = 40
VERIFIED_DATE_KEYS = r"(?:最后更新|更新时间|更新于|最近核实|最后核实|已核实|verified_at|(?i:last updated|updated))"
FRESH_SOURCE_STATS = {
    "declared": "state_docs_fresh_declared",
    "git": "state_docs_fresh_from_git",
    "mtime": "state_docs_fresh_from_mtime",
}
REGISTRY_REMOTE_FORM = re.compile(r"^[A-Za-z][A-Za-z0-9+.-]*:")

KNOWLEDGE_SCHEMA = "knowledge/v1"
KNOWLEDGE_TYPES = {"state", "howto", "principle", "pitfall", "decision", "index", "reference"}
KNOWLEDGE_STATUSES = {"active", "dormant", "superseded", "archived"}
KNOWLEDGE_STALE_TYPES = {"state", "index"}
KNOWLEDGE_STALE_DAYS = 90
REGISTER_SCHEMA = "register/v1"
REGISTER_KIND = "projects"
REGISTER_STATUSES = {"active", "pending", "planned", "on-hold", "stale", "retired"}
REGISTER_SIBLING_SPEC_REQUIRED = {
    "ports": ("port", "host", "type", "url", "project"),
    "launchd": ("label", "host", "schedule", "command", "log"),
    "mini-pc": ("ssh", "ip", "account", "role", "hardware"),
    "servers": ("ssh", "ip", "account", "role", "hardware"),
}


def finding(
    rule: str,
    severity: str,
    title: str,
    path: str,
    message: str,
    suggestion: str,
    evidence: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    return {
        "rule": rule,
        "severity": severity,
        "title": title,
        "path": path,
        "message": message,
        "suggestion": suggestion,
        "evidence": evidence or {},
    }


def resolved_str(raw: str) -> str:
    try:
        return str(Path(raw).resolve())
    except OSError:
        return raw


def count_lines(path: Path) -> int:
    text = read_text(path, limit=5_000_000)
    return len(text.splitlines()) if text else 0


def file_size(path: Path) -> int:
    try:
        return path.stat().st_size
    except OSError:
        return 0


def extract_verified_date(text: str) -> str:
    head = "\n".join(text.splitlines()[:DATE_HEADER_LINES])
    match = re.search(
        VERIFIED_DATE_KEYS + r"\s*\*{0,2}\s*[:：]\s*\*{0,2}\s*[\"']?(\d{4}[-/]\d{1,2}[-/]\d{1,2})",
        head,
    )
    return match.group(1) if match else ""


def extract_filename_date(path: Path) -> str:
    stem = path.stem.lstrip(".")
    match = re.match(r"(20\d{2})[-_]?(\d{2})[-_]?(\d{2})(?:$|[-_.])", stem)
    if not match:
        return ""
    year, month, day = match.groups()
    try:
        datetime(int(year), int(month), int(day))
    except ValueError:
        return ""
    return f"{year}-{month}-{day}"


def calendar_date(value: str) -> Optional[date]:
    """The date a `DATE_ONLY_RE` string names, or None when it names no real day."""
    try:
        return date(int(value[0:4]), int(value[5:7]), int(value[8:10]))
    except ValueError:
        return None


def suggest_slot(name: str, is_dir: bool) -> str:
    lowered = name.lower()
    if is_dir:
        if lowered in {"skills", "tools", "scripts"}:
            return "skills"
        if lowered in {"wiki", "knowledge"}:
            return "wiki"
        if any(
            key in lowered
            for key in (
                "shot", "screenshot", "截图", "review", "evidence", "audit",
                "verify", "verification", "acceptance", "visual", "frame",
                "panorama", "photo",
            )
        ):
            return "evidence"
        if any(key in lowered for key in ("scratch", "tmp", "backup", "bak", "cache")):
            return "archive"
        return "plans"
    suffix = Path(name).suffix.lower()
    if suffix in MEDIA_SUFFIXES or suffix in {".pdf", ".xlsx"}:
        return "evidence"
    if suffix in {".py", ".sh", ".mjs"}:
        return "skills"
    if suffix in {".json", ".log", ".txt", ".bak", ".tsv", ".html"}:
        return "tmp"
    return "plans"


def resolve_waiver_root(scope_path: str, hub: Optional[Path]) -> Path:
    """Resolve a waiver path: `~/` expands against HOME, absolute stays absolute,
    and relative paths resolve against the hub root (never the caller's CWD)."""
    expanded = Path(os.path.expanduser(scope_path))
    if expanded.is_absolute() or hub is None:
        return expanded
    return hub.expanduser().resolve() / expanded


def waiver_reason_for_path(
    rule: str,
    target: str,
    waivers: Sequence[Dict[str, str]],
    hub: Optional[Path] = None,
) -> Optional[str]:
    for waiver in waivers:
        if waiver["rule"] != rule:
            continue
        scope_path = waiver.get("path", "")
        if not scope_path:
            return waiver["reason"]
        if not target:
            continue
        root = resolve_waiver_root(scope_path, hub)
        try:
            resolved_target = Path(target).resolve()
            resolved_root = root.resolve()
            if resolved_target == resolved_root or resolved_root in resolved_target.parents:
                return waiver["reason"]
        except OSError:
            continue
    return None


def waiver_reason(
    item: Dict[str, Any],
    waivers: Sequence[Dict[str, str]],
    hub: Optional[Path] = None,
) -> Optional[str]:
    return waiver_reason_for_path(
        str(item.get("rule") or ""),
        str(item.get("path") or ""),
        waivers,
        hub=hub,
    )


def partition_targets_by_scope(
    targets: Sequence[str],
    scoped: Optional[List[Path]],
) -> Tuple[List[str], List[str]]:
    if scoped is None:
        return list(targets), []
    in_scope: List[str] = []
    out_of_scope: List[str] = []
    for target in targets:
        if in_scope_path(target, scoped):
            in_scope.append(target)
        else:
            out_of_scope.append(target)
    return in_scope, out_of_scope


def partition_targets_by_waiver(
    rule: str,
    targets: Sequence[str],
    waivers: Sequence[Dict[str, str]],
    hub: Optional[Path] = None,
) -> Tuple[List[str], List[Tuple[str, str]]]:
    """Split aggregated targets into (active_paths, [(waived_path, reason), ...])."""
    if not waivers:
        return list(targets), []
    active: List[str] = []
    waived: List[Tuple[str, str]] = []
    for target in targets:
        reason = waiver_reason_for_path(rule, target, waivers, hub=hub)
        if reason is None:
            active.append(target)
        else:
            waived.append((target, reason))
    return active, waived


def partition_items_by_waiver(
    rule: str,
    items: Sequence[Any],
    path_of: Callable[[Any], str],
    waivers: Sequence[Dict[str, str]],
    hub: Optional[Path] = None,
) -> Tuple[List[Any], List[Tuple[Any, str]]]:
    """The same split over records, so each waived record keeps its payload."""
    active: List[Any] = []
    waived: List[Tuple[Any, str]] = []
    for item in items:
        reason = waiver_reason_for_path(rule, path_of(item), waivers, hub)
        if reason is None:
            active.append(item)
        else:
            waived.append((item, reason))
    return active, waived


def record_waived(
    waived_out: Optional[List[Dict[str, Any]]], item: Dict[str, Any], reason: str
) -> None:
    """File one single-target copy of an aggregated finding under `waived`."""
    if waived_out is None:
        return
    item["waiver_reason"] = reason
    waived_out.append(item)


def cap_rule(findings: List[Dict[str, Any]], rule: str, limit: int) -> List[Dict[str, Any]]:
    mine = [item for item in findings if item["rule"] == rule]
    if len(mine) <= limit:
        return findings
    notice = finding(
        "finding-cap",
        "info",
        f"Only the first {limit} {rule} findings are listed",
        mine[limit]["path"],
        f"{len(mine)} {rule} finding(s) exist; {len(mine) - limit} are not listed individually.",
        "Fix the listed ones first, then re-run: the rest appears as they clear.",
        {"rule": rule, "total": len(mine), "listed": limit},
    )
    return [item for item in findings if item["rule"] != rule] + mine[:limit] + [notice]


def git_unavailable_finding(git_failures: Dict[str, Dict[str, str]]) -> Dict[str, Any]:
    repos = list(git_failures)
    total = len(repos)
    queries_by_reason: Dict[str, List[str]] = {}
    for failures in git_failures.values():
        for query, reason in failures.items():
            queries = queries_by_reason.setdefault(reason, [])
            if query not in queries:
                queries.append(query)
    causes = [
        f"{reason} ({', '.join(f'git {query}' for query in queries)})"
        for reason, queries in queries_by_reason.items()
    ]
    untracked = sum(1 for failures in git_failures.values() if "ls-files" in failures)
    undated = sum(1 for failures in git_failures.values() if "log" in failures)
    it = "it" if total == 1 else "them"
    if untracked == total and undated == total:
        unknown = f"Tracked state and commit dates are unknown for {it}."
    elif untracked == total:
        unknown = f"Tracked state is unknown for {it}."
    elif untracked == 0 and undated == total:
        unknown = (
            "Its tracked files were read; only the commit dates are unknown."
            if total == 1
            else "Their tracked files were read; only the commit dates are unknown."
        )
    else:
        unknown = f"Tracked state is unknown for {untracked} of them and commit dates for {undated}."
    action = (
        "Install git or put it on PATH, then re-run"
        if GIT_NOT_FOUND in queries_by_reason
        else "Fix git access for these repositories and re-run"
    )
    note = (
        f"SIR and FRS do not count {it} as clean."
        if untracked
        else f"SIR is unaffected; FRS falls back to file dates for {it}."
    )
    return finding(
        "git-unavailable",
        "high",
        "Repository state could not be read",
        repos[0],
        f"{total} repositor{'y' if total == 1 else 'ies'} could not be queried: "
        + "; ".join(causes)
        + f". {unknown}",
        f"{action}; {note}",
        {
            "count": total,
            "repos": repos[:10],
            "causes": causes,
            "errors": {repo: dict(git_failures[repo]) for repo in repos[:10]},
        },
    )
