"""Secret and credential-registry policy checks."""

from __future__ import annotations

import glob
import os
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from .policy_common import (
    finding,
    partition_targets_by_scope,
    partition_targets_by_waiver,
    resolved_str,
)


def check_secrets(
    registry: Dict[str, Any],
    home: Path,
    stats: Dict[str, Any],
    scoped: Optional[List[Path]] = None,
    waivers: Sequence[Dict[str, str]] = (),
    hub: Optional[Path] = None,
    waived_out: Optional[List[Dict[str, Any]]] = None,
) -> Tuple[
    List[Dict[str, Any]],
    Tuple[Dict[str, Any], List[Dict[str, str]], Set[str], List[str]],
]:
    findings: List[Dict[str, Any]] = []
    secret_data = registry.get("secrets", {})
    secret_files = secret_data.get("files", [])
    inline = secret_data.get("inline_bearers", [])
    stats["secret_total"] = len(secret_files)
    stats["inline_bearers"] = sum(int(item.get("count", 0)) for item in inline)
    outside = [item for item in secret_files if not item.get("canonical")]
    stats["secret_outside_root"] = len(outside)
    stats["secret_tracking_unknown"] = sum(
        1 for item in secret_files if item.get("git_tracked") is None
    )
    registry_info = secret_data.get("registry") or {}
    entries = registry_info.get("entries") or []
    declared_paths: Set[str] = set()
    missing_locations: List[str] = []
    for entry in entries:
        for location in str(entry.get("locations", "")).split(";"):
            location = location.strip()
            if not location or location == "-":
                continue
            pattern = str(home / location[2:]) if location.startswith("~/") else os.path.expanduser(location)
            matches = glob.glob(pattern)
            if not matches:
                missing_locations.append(location)
                continue
            for match in matches:
                try:
                    declared_paths.add(str(Path(match).resolve()))
                except OSError:
                    continue
    tracked = [item for item in secret_files if item.get("git_tracked")]
    stats["secret_in_git"] = len(tracked)
    findings.extend(
        finding(
            "secret-in-git",
            "critical",
            "Credential file is tracked by git",
            item["path"],
            "A credential-bearing file is tracked; this must be removed from the index and history, not just deleted.",
            "Stop, rotate the credential, remove it from the index/history, and add an ignore rule.",
        )
        for item in tracked
    )
    outside_undeclared: List[str] = []
    for item in outside:
        try:
            if str(Path(item["path"]).resolve()) not in declared_paths:
                outside_undeclared.append(resolved_str(str(item["path"])))
        except OSError:
            continue
    stats["secret_undeclared_outside"] = len(outside_undeclared)
    in_scope_out, hidden_out = partition_targets_by_scope(outside_undeclared, scoped)
    for group_paths in (in_scope_out, hidden_out):
        if not group_paths:
            continue
        if group_paths is in_scope_out:
            active, waived_pairs = partition_targets_by_waiver(
                "secret-outside-root", group_paths, waivers, hub
            )
            if waived_pairs and waived_out is not None:
                for path_str, reason in waived_pairs:
                    entry = finding(
                        "secret-outside-root",
                        "high",
                        "Credential files are unregistered outside the canonical root",
                        path_str,
                        "1 credential-bearing file(s) live outside ~/.agents/credentials and are not in the registry.",
                        "Register each location with its scope, or move the value into the canonical root.",
                        {"count": 1, "examples": [path_str]},
                    )
                    entry["waiver_reason"] = reason
                    waived_out.append(entry)
            target_paths = active
        else:
            target_paths = group_paths
        if target_paths:
            findings.append(
                finding(
                    "secret-outside-root",
                    "high",
                    "Credential files are unregistered outside the canonical root",
                    target_paths[0],
                    f"{len(target_paths)} credential-bearing file(s) live outside"
                    " ~/.agents/credentials and are not in the registry.",
                    "Register each location with its scope, or move the value into the canonical root.",
                    {
                        "count": len(target_paths),
                        "declared_outside_root": len(outside) - len(outside_undeclared),
                        "examples": target_paths[:10],
                    },
                )
            )
    for item in inline:
        findings.append(
            finding(
                "secret-inline",
                "high",
                "Literal bearer token in host configuration",
                item["path"],
                f"{item.get('count', 0)} bearer token(s) are inline; values are redacted.",
                "Replace with an environment/credential reference supported by the host; rotate if the file was shared.",
                {"count": item.get("count", 0), "redacted": item.get("redacted", [])},
            )
        )
    return findings, (registry_info, entries, declared_paths, missing_locations)


def check_credential_registry(
    registry: Dict[str, Any],
    secrets_ctx: Tuple[Dict[str, Any], List[Dict[str, str]], Set[str], List[str]],
    stats: Dict[str, Any],
    scoped: Optional[List[Path]] = None,
    waivers: Sequence[Dict[str, str]] = (),
    hub: Optional[Path] = None,
    waived_out: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    registry_info, entries, declared_paths, missing_locations = secrets_ctx
    findings: List[Dict[str, Any]] = []
    secret_files = (registry.get("secrets") or {}).get("files", [])
    stats["credentials_registered"] = len(entries)
    stats["credentials_by_scope"] = {}
    for entry in entries:
        scope = entry.get("scope", "unknown")
        stats["credentials_by_scope"][scope] = stats["credentials_by_scope"].get(scope, 0) + 1
    if entries:
        undeclared: List[str] = []
        for item in secret_files:
            try:
                resolved = str(Path(item["path"]).resolve())
            except OSError:
                continue
            if resolved not in declared_paths:
                undeclared.append(resolved)
        stats["credentials_undeclared"] = len(undeclared)
        stats["credentials_missing"] = len(missing_locations)
        in_scope_un, hidden_un = partition_targets_by_scope(undeclared, scoped)
        for group_paths in (in_scope_un, hidden_un):
            if not group_paths:
                continue
            if group_paths is in_scope_un:
                active, waived_pairs = partition_targets_by_waiver(
                    "secret-undeclared", group_paths, waivers, hub
                )
                if waived_pairs and waived_out is not None:
                    for path_str, reason in waived_pairs:
                        entry = finding(
                            "secret-undeclared",
                            "medium",
                            "Credential file is not registered",
                            path_str,
                            "1 credential file(s) are absent from ~/.agents/credentials/registry.md.",
                            "Add an entry with scope (company/personal), site, account, location and keys.",
                            {"count": 1, "examples": [path_str]},
                        )
                        entry["waiver_reason"] = reason
                        waived_out.append(entry)
                target_paths = active
            else:
                target_paths = group_paths
            if target_paths:
                findings.append(
                    finding(
                        "secret-undeclared",
                        "medium",
                        "Credential file is not registered",
                        target_paths[0],
                        f"{len(target_paths)} credential file(s) are absent from ~/.agents/credentials/registry.md.",
                        "Add an entry with scope (company/personal), site, account, location and keys.",
                        {"count": len(target_paths), "examples": target_paths[:10]},
                    )
                )
        if missing_locations:
            findings.append(
                finding(
                    "secret-missing",
                    "medium",
                    "Registered credential location does not exist",
                    registry_info.get("path") or "",
                    f"{len(missing_locations)} registered location(s) resolve to nothing.",
                    "Rotate/restore the secret or drop the stale registry row.",
                    {"count": len(missing_locations), "examples": missing_locations[:10]},
                )
            )
    return findings
