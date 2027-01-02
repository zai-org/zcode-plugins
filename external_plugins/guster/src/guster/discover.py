"""Top-level discovery orchestrator and ScanConfig."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from . import __version__
from .config import default_roots
from .discover_artifacts import (
    ARTIFACT_KIND_PRIORITY,
    GENERIC_TOPIC_STEMS,
    HASH_LIMIT,
    STANDARD_AGENTS_SLOTS,
    agents_index_present,
    artifact_record,
    count_registry_entries,
    count_zone_tools,
    dedupe_artifacts,
    derive_topics,
    find_agent_files,
    find_project_skills,
    find_project_tools,
    has_project_marker,
    load_index_texts,
    looks_like_project,
    mark_containers,
    scan_hub_knowledge,
    scan_local_wiki,
    scan_project,
    scan_project_agents,
    scan_zones,
    topic_key,
    unique_project_id,
)
from .discover_aux import (
    ENV_PLACEHOLDER_SUFFIXES,
    INLINE_CONFIG_FILES,
    INLINE_PATTERNS,
    SECRET_ENV_DEPTH,
    SECRET_SUFFIX_NAMES,
    extra_skill_roots,
    find_env_files,
    find_governance_docs,
    infer_secret_kind,
    is_env_secret_name,
    nearest_git_root,
    scan_credential_registry,
    scan_inline_bearers,
    scan_plugin_manifests,
    scan_secret_files,
    scan_skills,
)
from .layout import resolve_hub_layout
from .probe import probe_exists, probe_is_dir
from .util import find_git_roots, git_tracked, now_iso


@dataclass
class ScanConfig:
    home: Path
    hub: Optional[Path]
    roots: List[Path]
    state_dir: Path
    plugin_root: Optional[Path] = None
    max_depth: int = 5
    scope: str = "machine"
    now: str = field(default_factory=now_iso)
    zones: List[Dict[str, str]] = field(default_factory=list)
    unconfigured: bool = False
    auto_roots: bool = False
    resident_byte_budget: int = 20_000
    extra_agents_slots: List[str] = field(default_factory=list)


def hub_scope_roots(hub: Optional[Path]) -> List[Path]:
    if not hub:
        return []
    root = hub.expanduser().resolve()
    outside = [
        section
        for section in resolve_hub_layout(hub).values()
        if section != root and root not in section.parents
    ]
    return [root] + outside


def scope_roots(config: ScanConfig) -> Optional[List[Path]]:
    if config.scope == "hub":
        return hub_scope_roots(config.hub)
    if config.scope in {"project", "group"}:
        return [root.expanduser().resolve() for root in config.roots]
    return None


def in_scope_path(value: str, roots: Sequence[Path]) -> bool:
    if not value:
        return False
    try:
        candidate = Path(value).expanduser().resolve()
    except OSError:
        return False
    return any(candidate == root or root in candidate.parents for root in roots)


def _container_git_roots(
    roots: Sequence[Path], hub: Optional[Path], zones: Sequence[Dict[str, str]]
) -> Tuple[List[Path], Set[Path]]:
    scan_roots: List[Path] = list(roots)
    seen = {str(root.resolve()) for root in roots}
    descend: Set[Path] = set()
    if hub is not None:
        hub_resolved = hub.expanduser().resolve()
        descend.add(hub_resolved)
    for root in roots:
        resolved = root.resolve()
        if hub is not None and resolved == hub.expanduser().resolve():
            descend.add(resolved)
    for item in zones:
        raw = item.get("path", "")
        if not raw:
            continue
        zone_path = Path(raw).expanduser()
        try:
            resolved_zone = str(zone_path.resolve())
        except OSError:
            continue
        if resolved_zone not in seen and any(
            zone_path.resolve() == r.resolve() or r.resolve() in zone_path.resolve().parents
            for r in roots
        ):
            continue
        if resolved_zone not in seen and roots:
            scan_roots.append(zone_path)
            seen.add(resolved_zone)
    return scan_roots, descend


def scan(config: ScanConfig) -> Dict[str, Any]:
    home = config.home
    hub = config.hub
    scope = config.scope
    walk_errors: List[str] = []
    roots = [root for root in config.roots if probe_exists(root, walk_errors)]
    zones = [
        item
        for item in config.zones
        if probe_is_dir(Path(item["path"]).expanduser(), walk_errors)
    ]
    git_scan_roots, descend_roots = _container_git_roots(
        roots,
        hub if scope == "machine" else None,
        zones if scope == "machine" else (),
    )
    git_roots = find_git_roots(
        git_scan_roots,
        max_depth=config.max_depth,
        errors=walk_errors,
        descend_roots=descend_roots,
        allow_nested_under_descend=bool(descend_roots),
    )
    project_roots: List[Path] = list(git_roots)
    known = {item.resolve() for item in project_roots}
    for root in roots:
        resolved = root.resolve()
        if resolved in known:
            continue
        if resolved == home.resolve() and not has_project_marker(root, walk_errors):
            continue
        if looks_like_project(root, walk_errors):
            project_roots.append(root)
            known.add(resolved)

    projects: List[Dict[str, Any]] = []
    project_tracked: Dict[str, Optional[Set[str]]] = {}
    used_ids: Set[str] = set()
    for root in sorted(project_roots, key=lambda item: str(item)):
        tracked, git_error = git_tracked(root)
        project_tracked[str(root)] = tracked
        project = scan_project(
            root=root,
            group=root.parent.name,
            tracked=tracked,
            git_error=git_error,
            now=config.now,
            taken=used_ids,
            errors=walk_errors,
        )
        used_ids.add(project["id"])
        projects.append(project)

    mark_containers(projects)
    index_texts = load_index_texts(home, hub, projects, walk_errors)

    artifacts: List[Dict[str, Any]] = []
    if scope != "hub":
        artifacts.extend(scan_project_agents(projects, index_texts, project_tracked, walk_errors))
        artifacts.extend(scan_zones(zones, walk_errors))
    artifacts.extend(scan_hub_knowledge(hub, index_texts, walk_errors, home=home))
    if scope != "hub":
        artifacts.extend(scan_local_wiki(home, index_texts, walk_errors))
    artifacts = dedupe_artifacts(artifacts)
    scoped = scope_roots(config)
    if scoped is not None:
        artifacts = [item for item in artifacts if in_scope_path(item["path"], scoped)]

    skills = scan_skills(home, walk_errors) if scope != "hub" else []
    topics = derive_topics(artifacts, skills)
    secret_files = scan_secret_files(
        home,
        hub,
        projects,
        project_tracked,
        zones=zones,
        include_home=scope != "hub",
        errors=walk_errors,
    )
    credential_registry = scan_credential_registry(home, walk_errors)
    inline_bearers = scan_inline_bearers(home, walk_errors) if scope != "hub" else []
    governance_docs = find_governance_docs(home, hub, walk_errors)
    if governance_docs is not None and scope == "hub" and hub:
        governance_docs = [item for item in governance_docs if in_scope_path(item, scoped or [])]
    manifests = scan_plugin_manifests(config.plugin_root) if scope != "hub" else {}

    return {
        "version": 1,
        "plugin": {"name": "guster", "version": __version__},
        "generated_at": config.now,
        "scope": config.scope,
        "home": str(home),
        "hub": str(hub) if hub else None,
        "state_dir": str(config.state_dir),
        "unconfigured": config.unconfigured,
        "auto_roots": config.auto_roots,
        "workspaces": [str(root) for root in roots],
        "scan_errors": {"count": len(walk_errors), "examples": walk_errors[:10], "errors": walk_errors},
        "zones": [
            {
                "path": str(Path(item["path"]).expanduser()),
                "tools": count_zone_tools(Path(item["path"]).expanduser(), walk_errors),
            }
            for item in zones
        ],
        "projects": projects,
        "skills": skills,
        "topics": topics,
        "artifacts": artifacts,
        "secrets": {
            "canonical_roots": [str(home / ".agents" / "credentials")],
            "files": secret_files,
            "inline_bearers": inline_bearers,
            "registry": credential_registry,
        },
        "governance_docs": governance_docs,
        "plugin_manifests": manifests,
        "summary": summarize(
            projects,
            skills,
            artifacts,
            secret_files,
            inline_bearers,
            count_registry_entries(hub, walk_errors),
        ),
    }


def summarize(
    projects: Sequence[Dict[str, Any]],
    skills: Sequence[Dict[str, Any]],
    artifacts: Sequence[Dict[str, Any]],
    secret_files: Sequence[Dict[str, Any]],
    inline_bearers: Sequence[Dict[str, Any]],
    registry_entries: int = 0,
) -> Dict[str, Any]:
    return {
        "projects": len(projects),
        "containers": sum(1 for project in projects if project.get("container")),
        "registry_entries": registry_entries,
        "agents_dirs": sum(1 for project in projects if project.get("agents_dir")),
        "agents_with_index": sum(1 for project in projects if project.get("has_index")),
        "git_errors": sum(1 for project in projects if project.get("git_state") == "error"),
        "skills": len(skills),
        "skill_copies": sum(len(skill.get("copies", [])) for skill in skills),
        "artifacts": len(artifacts),
        "knowledge": sum(1 for item in artifacts if item.get("kind") == "knowledge"),
        "state": sum(1 for item in artifacts if item.get("kind") == "state"),
        "evidence": sum(1 for item in artifacts if item.get("kind") == "evidence"),
        "secret_files": len(secret_files),
        "secret_outside_root": sum(1 for item in secret_files if not item.get("canonical")),
        "secret_in_git": sum(1 for item in secret_files if item.get("git_tracked")),
        "inline_bearer_files": len(inline_bearers),
        "inline_bearers": sum(item.get("count", 0) for item in inline_bearers),
    }


__all__ = [
    "ARTIFACT_KIND_PRIORITY",
    "ENV_PLACEHOLDER_SUFFIXES",
    "GENERIC_TOPIC_STEMS",
    "HASH_LIMIT",
    "INLINE_CONFIG_FILES",
    "INLINE_PATTERNS",
    "SECRET_ENV_DEPTH",
    "SECRET_SUFFIX_NAMES",
    "STANDARD_AGENTS_SLOTS",
    "ScanConfig",
    "agents_index_present",
    "artifact_record",
    "count_registry_entries",
    "count_zone_tools",
    "dedupe_artifacts",
    "default_roots",
    "derive_topics",
    "extra_skill_roots",
    "find_agent_files",
    "find_env_files",
    "find_governance_docs",
    "find_project_skills",
    "find_project_tools",
    "has_project_marker",
    "hub_scope_roots",
    "in_scope_path",
    "infer_secret_kind",
    "is_env_secret_name",
    "load_index_texts",
    "looks_like_project",
    "mark_containers",
    "nearest_git_root",
    "scan",
    "scan_credential_registry",
    "scan_hub_knowledge",
    "scan_inline_bearers",
    "scan_local_wiki",
    "scan_plugin_manifests",
    "scan_project",
    "scan_project_agents",
    "scan_secret_files",
    "scan_skills",
    "scan_zones",
    "scope_roots",
    "summarize",
    "topic_key",
    "unique_project_id",
]
