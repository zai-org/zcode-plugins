"""Policy engine orchestration: runs all rule families, applies scoping, waivers and caps."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from .discover import ScanConfig, in_scope_path, scope_roots
from .layout import load_waivers, resolve_hub_layout
from .policy_checks import (
    check_governance_overlap,
    check_plugin_manifests,
    check_pointers,
    check_project_layout,
    check_resident_budget,
    check_scan_completeness,
    check_skill_copy_drift,
    check_skill_metadata,
    check_state_freshness,
    check_tmp_hygiene,
    resident_entries,
)
from .policy_common import (
    SEVERITY_ORDER,
    cap_rule,
    count_lines,
    extract_filename_date,
    extract_verified_date,
    file_size,
    finding,
    resolved_str,
    suggest_slot,
    waiver_reason,
)
from .policy_knowledge import (
    check_duplicate_canonical,
    check_knowledge_index,
    check_knowledge_v1,
    check_structured_notes,
    collect_knowledge_v1,
)
from .policy_register import check_registry_drift, resolve_registry_row_path
from .policy_secrets import check_credential_registry, check_secrets
from .rules import FINDING_CAPS


def _seed_stats(registry: Dict[str, Any]) -> Dict[str, Any]:
    governance = registry.get("governance_docs")
    return {
        "pointers_checked": 0,
        "pointers_valid": 0,
        "pointers_unverified": 0,
        "broken_pointers": 0,
        "naked_pointers": 0,
        "agents_dirs_total": 0,
        "agents_dirs_compliant": 0,
        "agents_dirs_missing_index": 0,
        "agents_dirs_missing_slots": 0,
        "agents_dirs_extra_entries": 0,
        "knowledge_total": 0,
        "knowledge_indexed": 0,
        "agents_index_total": 0,
        "agents_indexed": 0,
        "state_docs_total": 0,
        "state_docs_fresh": 0,
        "state_docs_fresh_declared": 0,
        "state_docs_fresh_from_git": 0,
        "state_docs_fresh_from_mtime": 0,
        "duplicate_knowledge": 0,
        "note_headers_total": 0,
        "governance_docs": None if governance is None else len(governance),
        "misplaced_entries": 0,
        "resident_entries": 0,
        "secret_total": 0,
        "secret_outside_root": 0,
        "secret_in_git": 0,
        "secret_tracking_unknown": 0,
        "secret_undeclared_outside": 0,
        "pointer_files_total": 0,
        "pointer_files_scanned": 0,
        "pointer_files_resident": 0,
        "git_probe_failures": 0,
        "inline_bearers": 0,
        "registry_rows": 0,
        "registry_rows_remote": 0,
        "registry_drift_dead_rows": 0,
        "registry_drift_unscanned_rows": 0,
        "registry_drift_unregistered": 0,
        "registry_drift_stale_machine": 0,
        "registry_format_bad": 0,
        "knowledge_v1_total": 0,
        "knowledge_format_bad": 0,
        "see_also_broken": 0,
        "knowledge_duplicate_ids": 0,
        "knowledge_stale": 0,
        "scan_walk_errors": int((registry.get("scan_errors") or {}).get("count") or 0),
    }


def run_policy(
    registry: Dict[str, Any],
    config: ScanConfig,
    previous_registry: Optional[Dict[str, Any]] = None,
    previous_registry_error: Optional[str] = None,
) -> Dict[str, Any]:
    findings: List[Dict[str, Any]] = []
    waived: List[Dict[str, Any]] = []
    stats = _seed_stats(registry)
    home = config.home
    hub = config.hub
    scope = getattr(config, "scope", "machine")
    hub_layout = resolve_hub_layout(hub) if hub else {}
    artifacts = registry.get("artifacts", [])
    projects = registry.get("projects", [])
    git_failures: Dict[str, Dict[str, str]] = {
        str(project.get("path") or project.get("id")): {
            "ls-files": project.get("git_error") or "reason not recorded"
        }
        for project in projects
        if project.get("git_state") == "error"
    }
    skills = registry.get("skills", [])
    scoped = scope_roots(config)
    waivers = load_waivers(hub)

    findings.extend(check_scan_completeness(registry, scoped, waivers=waivers, hub=hub, waived_out=waived))
    findings.extend(
        check_resident_budget(
            home,
            hub,
            scope,
            stats,
            resident_byte_budget=getattr(config, "resident_byte_budget", 20_000),
        )
    )
    if scope != "hub":
        findings.extend(check_skill_metadata(skills, home, stats))
        findings.extend(check_skill_copy_drift(skills, waivers=waivers, hub=hub, waived_out=waived))
    knowledge, knowledge_index_findings = check_knowledge_index(
        artifacts, stats, waivers=waivers, hub=hub, waived_out=waived
    )
    findings.extend(knowledge_index_findings)
    findings.extend(
        check_knowledge_v1(
            artifacts, hub, hub_layout, stats, waivers=waivers, waived_out=waived
        )
    )
    findings.extend(
        check_duplicate_canonical(registry, stats, waivers=waivers, hub=hub, waived_out=waived)
    )
    structured_notes, note_findings = check_structured_notes(knowledge, stats)
    findings.extend(note_findings)
    findings.extend(
        check_project_layout(
            projects,
            stats,
            extra_slots=getattr(config, "extra_agents_slots", ()),
        )
    )
    findings.extend(
        check_state_freshness(
            artifacts,
            projects,
            hub,
            hub_layout,
            git_failures,
            stats,
            waivers=waivers,
            waived_out=waived,
        )
    )
    findings.extend(check_pointers(artifacts, structured_notes, hub, home, config, stats))
    secrets_findings, secrets_ctx = check_secrets(
        registry, home, stats, scoped=scoped, waivers=waivers, hub=hub, waived_out=waived
    )
    findings.extend(secrets_findings)
    findings.extend(
        check_credential_registry(
            registry,
            secrets_ctx,
            stats,
            scoped=scoped,
            waivers=waivers,
            hub=hub,
            waived_out=waived,
        )
    )
    findings.extend(
        check_governance_overlap(registry, waivers=waivers, hub=hub, waived_out=waived)
    )
    findings.extend(check_tmp_hygiene(projects, waivers=waivers, hub=hub, waived_out=waived))
    findings.extend(
        check_plugin_manifests(registry, waivers=waivers, hub=hub, waived_out=waived)
    )
    findings.extend(
        check_registry_drift(
            registry,
            config,
            hub_layout,
            stats,
            previous_registry,
            previous_registry_error,
            waivers=waivers,
            waived_out=waived,
        )
    )

    if scoped is not None:
        kept = [item for item in findings if in_scope_path(item.get("path", ""), scoped)]
        hidden = [item for item in findings if not in_scope_path(item.get("path", ""), scoped)]
        stats["scoped_hidden_findings"] = len(hidden)
        if hidden:
            by_rule: Dict[str, int] = {}
            for item in hidden:
                by_rule[item["rule"]] = by_rule.get(item["rule"], 0) + 1
            kept.append(
                finding(
                    "out-of-scope",
                    "info",
                    f"Machine-level findings hidden in {scope} scope",
                    "",
                    f"{len(hidden)} finding(s) sit outside the {scope} scope.",
                    "Run `guster doctor` without --root for the machine-wide view.",
                    {"by_rule": by_rule},
                )
            )
        findings = kept

    if waivers:
        kept = []
        for item in findings:
            reason = waiver_reason(item, waivers, hub=hub)
            if reason is None:
                kept.append(item)
            else:
                item["waiver_reason"] = reason
                waived.append(item)
        findings = kept
    if waived:
        stats["waived_findings"] = len(waived)

    for rule, limit in FINDING_CAPS:
        findings = cap_rule(findings, rule, limit)

    findings.sort(
        key=lambda item: (SEVERITY_ORDER.get(item["severity"], 9), item["rule"], item["path"])
    )
    for index, item in enumerate(findings, start=1):
        item["id"] = f"F{index:04d}"
    return {"findings": findings, "waived": waived, "stats": stats}


__all__ = [
    "FINDING_CAPS",
    "SEVERITY_ORDER",
    "collect_knowledge_v1",
    "count_lines",
    "extract_filename_date",
    "extract_verified_date",
    "file_size",
    "finding",
    "resident_entries",
    "resolve_registry_row_path",
    "resolved_str",
    "run_policy",
    "suggest_slot",
]
