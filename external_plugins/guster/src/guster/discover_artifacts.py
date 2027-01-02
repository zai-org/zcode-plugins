"""Artifact, hub, zone, project and topic discovery."""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from .layout import hub_projects_pruner, resolve_hub_layout
from .probe import list_dir, probe_exists, probe_is_dir, probe_is_file, record_walk_error
from .rules import COMMON_KNOWLEDGE_NAMES
from .util import (
    EXCLUDE_DIRS,
    first_heading,
    git_tracked,
    is_credential_key,
    is_git_root,
    is_indexed,
    iter_files,
    parse_frontmatter,
    parse_index_exempt_dirs,
    parse_index_paths,
    parse_register_rows,
    read_text,
    relative,
    sha256_file,
    sha256_text,
)

STANDARD_AGENTS_SLOTS = ["plans", "wiki", "evidence", "skills", "tmp", "archive"]
RECOGNIZED_AGENTS_ENTRIES = {
    "README.md",
    "AGENTS.md",
    "index.yaml",
    "index.yml",
    "todos.yaml",
    "todos.yml",
    "todos.md",
    "spec.md",
    "mabb",
    "openspec",
    "plugins",
}
ARTIFACT_KIND_PRIORITY = {
    "instruction": 0,
    "knowledge": 1,
    "plan": 2,
    "tool": 3,
    "evidence": 4,
    "state": 5,
    "archive": 6,
}
GENERIC_TOPIC_STEMS = {
    "readme",
    "index",
    "agents",
    "notes",
    "notesmd",
    "proposal",
    "tasks",
    "design",
    "spec",
    "plan",
    "todo",
    "changelog",
    "summary",
    "skill",
    "openspec",
    "config",
    "example",
    "template",
}
HASH_LIMIT = 8_000_000


def dedupe_artifacts(items: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    best: Dict[str, Tuple[int, Dict[str, Any]]] = {}
    order: List[str] = []
    for item in items:
        raw_path = item["path"]
        try:
            key = str(Path(raw_path).resolve())
        except OSError:
            key = raw_path
        rank = ARTIFACT_KIND_PRIORITY.get(str(item.get("kind")), 9)
        current = best.get(key)
        if current is None:
            order.append(key)
            best[key] = (rank, item)
        elif rank < current[0]:
            best[key] = (rank, item)
    return [best[key][1] for key in order]


def topic_key(path: Path) -> str:
    stem = path.stem.strip().lower().lstrip(".")
    stem = re.sub(r"[-_ ]?20\d{6}$", "", stem)
    stem = re.sub(r"[-_ ]?\d{4}-\d{2}-\d{2}$", "", stem)
    return stem


def derive_topics(
    artifacts: Sequence[Dict[str, Any]],
    skills: Sequence[Dict[str, Any]],
) -> Dict[str, Any]:
    knowledge_all = [
        item
        for item in artifacts
        if item.get("kind") == "knowledge"
        and Path(item["path"]).name.lower() not in {"readme.md", "agents.md"}
    ]
    knowledge = [item for item in knowledge_all if item.get("hash")]
    unhashed = sum(1 for item in knowledge_all if not item.get("hash"))
    consumed: Set[str] = set()
    topics: List[Dict[str, Any]] = []

    by_stem: Dict[str, List[Dict[str, Any]]] = {}
    for item in knowledge:
        stem = topic_key(Path(item["path"]))
        if not stem or stem in GENERIC_TOPIC_STEMS or len(stem) < 4:
            continue
        by_stem.setdefault(stem, []).append(item)
    for stem, items in sorted(by_stem.items()):
        hashes = {item["hash"] for item in items}
        if len(hashes) > 1:
            topics.append(
                {
                    "key": stem,
                    "reason": "same-name-different-content",
                    "sources": len(hashes),
                    "paths": [item["path"] for item in items],
                }
            )
            consumed.update(item["path"] for item in items)

    by_hash: Dict[str, List[Dict[str, Any]]] = {}
    for item in knowledge:
        if item["path"] in consumed:
            continue
        by_hash.setdefault(item["hash"], []).append(item)
    for digest, items in by_hash.items():
        topics.append(
            {
                "key": topic_key(Path(items[0]["path"])) or digest[:8],
                "reason": "duplicate-content" if len(items) > 1 else "single",
                "sources": len(items),
                "paths": [item["path"] for item in items],
            }
        )

    for skill in skills:
        copies = [
            copy
            for copy in (skill.get("copies") or [])
            if copy.get("source", "host") == "host"
        ]
        hashes = {copy.get("hash", "") for copy in copies if copy.get("hash")}
        if not hashes:
            hashes = {skill.get("hash", "")}
        topics.append(
            {
                "key": f"skill:{skill['name']}",
                "reason": "skill-copy-drift" if len(hashes) > 1 else "single",
                "sources": len(hashes) if len(hashes) > 1 else 1,
                "paths": [copy.get("root", "") for copy in copies] or [skill.get("root", "")],
            }
        )

    multi = [topic for topic in topics if int(topic.get("sources", 1)) > 1]
    return {
        "total": len(topics),
        "multi": len(multi),
        "multi_topics": multi,
        "unhashed": unhashed,
    }


def mark_containers(projects: List[Dict[str, Any]]) -> None:
    roots = [Path(project["path"]) for project in projects]
    for project in projects:
        root = Path(project["path"])
        project["container"] = any(root in other.parents for other in roots if other != root)


def has_project_marker(root: Path, errors: Optional[List[str]] = None) -> bool:
    return (
        probe_is_file(root / "AGENTS.md", errors)
        or probe_is_file(root / "CLAUDE.md", errors)
        or probe_is_file(root / "package.json", errors)
    )


def looks_like_project(root: Path, errors: Optional[List[str]] = None) -> bool:
    return (
        has_project_marker(root, errors)
        or probe_is_dir(root / ".agents", errors)
        or probe_is_dir(root / "skills", errors)
    )


def agents_index_present(agents_dir: Path, errors: Optional[List[str]] = None) -> bool:
    for name in ("README.md", "AGENTS.md", "index.yaml", "index.yml"):
        path = agents_dir / name
        if not probe_is_file(path, errors):
            continue
        try:
            if path.stat().st_size > 0:
                return True
        except OSError:
            continue
    return False


def unique_project_id(name: str, root: Path, taken: Optional[Set[str]] = None) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "-", name.strip()).strip("-")
    base = cleaned or sha256_text(str(root))[:10]
    if taken is not None and base in taken:
        return f"{base}-{sha256_text(str(root))[:8]}"
    return base


def find_agent_files(
    root: Path, max_depth: int = 3, errors: Optional[List[str]] = None
) -> List[Path]:
    results: List[Path] = []
    for name in ("AGENTS.md", "CLAUDE.md"):
        candidate = root / name
        if probe_is_file(candidate, errors):
            results.append(candidate)
    root_depth = len(root.resolve().parts)
    for current, dirs, _files in os.walk(
        root, onerror=lambda exc: record_walk_error(errors, exc, root)
    ):
        current_path = Path(current)
        depth = len(current_path.resolve().parts) - root_depth
        if depth >= max_depth:
            dirs[:] = []
        dirs[:] = sorted(
            d
            for d in dirs
            if d not in EXCLUDE_DIRS and not d.startswith(".git") and not is_git_root(current_path / d)
        )
        for name in ("AGENTS.md", "CLAUDE.md"):
            candidate = current_path / name
            if probe_is_file(candidate, errors) and candidate not in results:
                results.append(candidate)
    return sorted(results, key=lambda item: str(item))


def find_project_skills(root: Path, errors: Optional[List[str]] = None) -> List[str]:
    roots = [root / "skills", root / ".agents" / "skills", root / ".claude" / "skills"]
    found: List[str] = []
    for skill_root in roots:
        if not probe_is_dir(skill_root, errors):
            continue
        for child in list_dir(skill_root, errors):
            if probe_is_file(child / "SKILL.md", errors):
                found.append(str(child))
    return found


def find_project_tools(root: Path, errors: Optional[List[str]] = None) -> List[str]:
    tools_root = root / "tools"
    if not probe_is_dir(tools_root, errors):
        return []
    found: List[str] = []
    for child in list_dir(tools_root, errors):
        if probe_is_dir(child, errors) and (
            probe_exists(child / "AGENTS.md", errors) or probe_exists(child / "README.md", errors)
        ):
            found.append(str(child))
    return found


def scan_project(
    root: Path,
    group: str,
    tracked: Optional[Set[str]],
    now: str,
    taken: Optional[Set[str]] = None,
    errors: Optional[List[str]] = None,
    git_error: Optional[str] = None,
) -> Dict[str, Any]:
    agent_files = find_agent_files(root, max_depth=3, errors=errors)
    agents_dir = root / ".agents"
    agents_entries: List[str] = []
    standard_slots: List[str] = []
    has_index = False
    if probe_is_dir(agents_dir, errors):
        agents_entries = [
            item.name for item in list_dir(agents_dir, errors) if item.name != ".DS_Store"
        ]
        standard_slots = [
            slot for slot in STANDARD_AGENTS_SLOTS if probe_exists(agents_dir / slot, errors)
        ]
        has_index = agents_index_present(agents_dir, errors)

    status = "unknown"
    for agent_file in agent_files:
        text = read_text(agent_file, limit=200_000)
        match = re.search(r"\*\*状态\*\*\s*[:：]\s*(.+)", text)
        if match:
            status = match.group(1).strip()
            break

    project_id = unique_project_id(root.name, root, taken)
    return {
        "id": project_id,
        "path": str(root),
        "group": group,
        "git_root": str(root),
        "agent_files": [relative(path, root) for path in agent_files],
        "agents_dir": str(agents_dir) if probe_is_dir(agents_dir, errors) else None,
        "agents_entries": agents_entries,
        "standard_slots": standard_slots,
        "has_index": has_index,
        "skills": find_project_skills(root, errors),
        "tools": find_project_tools(root, errors),
        "status": status,
        "last_scan": now,
        "container": False,
        "git_state": "ok" if tracked is not None else "error",
        "git_error": git_error,
        "tracked_count": len(tracked) if tracked is not None else None,
    }


def _normalize_exempt_dir(value: str) -> str:
    cleaned = value.strip().replace("\\", "/")
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    return cleaned.rstrip("/")


def structured_index_text(root: Path, errors: Optional[List[str]] = None) -> str:
    """Index tokens from a structured `index.yaml`/`index.yml` in a knowledge scope.

    The durable index is an `entries:` list whose `path` fields are relative to
    the scope root. Rendering them as backticked paths lets the README matcher
    treat both index forms alike.
    """
    for name in ("index.yaml", "index.yml"):
        index_path = root / name
        if probe_is_file(index_path, errors):
            return "\n".join(
                f"`{entry}`" for entry in parse_index_paths(read_text(index_path, limit=2_000_000))
            )
    return ""


def structured_index_exempt_dirs(
    root: Path, errors: Optional[List[str]] = None
) -> List[str]:
    """Directory prefixes a structured index declares as `meta.exempt_dirs`."""
    for name in ("index.yaml", "index.yml"):
        index_path = root / name
        if probe_is_file(index_path, errors):
            prefixes = [
                _normalize_exempt_dir(value)
                for value in parse_index_exempt_dirs(read_text(index_path, limit=2_000_000))
            ]
            return [prefix for prefix in prefixes if prefix]
    return []


def is_exempt_from_index(rel_path: str, exempt_dirs: Sequence[str]) -> bool:
    rel = _normalize_exempt_dir(rel_path)
    for raw_prefix in exempt_dirs:
        prefix = _normalize_exempt_dir(raw_prefix)
        if prefix and (rel == prefix or rel.startswith(prefix + "/")):
            return True
    return False


def load_index_texts(
    home: Path,
    hub: Optional[Path],
    projects: Sequence[Dict[str, Any]],
    errors: Optional[List[str]] = None,
) -> Dict[str, str]:
    texts: Dict[str, str] = {}
    if hub:
        layout = resolve_hub_layout(hub)
        texts["hub"] = (
            read_text(layout["knowledge"] / "README.md", limit=2_000_000)
            + "\n"
            + structured_index_text(layout["knowledge"], errors)
        )
        tools_root = layout.get("tools")
        if tools_root:
            texts["tools"] = read_text(tools_root / "README.md", limit=2_000_000)
    wiki_root = home / ".agents" / "wiki"
    texts["local_wiki"] = (
        read_text(wiki_root / "README.md", limit=2_000_000)
        + "\n"
        + structured_index_text(wiki_root, errors)
    )
    for project in projects:
        agents_dir = project.get("agents_dir")
        if agents_dir:
            texts[f"project:{project['id']}"] = (
                read_text(Path(agents_dir) / "README.md", limit=1_000_000)
                + "\n"
                + structured_index_text(Path(agents_dir), errors)
            )
    return texts


def artifact_record(
    path: Path,
    kind: str,
    plane: str,
    scope: str,
    project_id: Optional[str],
    indexed: Optional[bool],
    tracked: Optional[Set[str]] = None,
    base: Optional[Path] = None,
) -> Dict[str, Any]:
    text = ""
    if path.suffix.lower() in {".md", ".markdown", ".txt", ".json", ".yaml", ".yml", ".toml"}:
        text = read_text(path, limit=1_000_000)
    frontmatter, body = parse_frontmatter(text)
    size = 0
    mtime = 0.0
    try:
        info = path.stat()
        size = info.st_size
        mtime = info.st_mtime
    except OSError:
        pass
    tracked_flag: Optional[bool] = False
    if tracked is None:
        tracked_flag = None
    elif base is not None:
        try:
            tracked_flag = str(path.resolve().relative_to(base.resolve())) in tracked
        except (OSError, ValueError):
            tracked_flag = False
    oversized = size > HASH_LIMIT
    file_hash = "" if oversized else sha256_file(path)
    return {
        "path": str(path),
        "rel": relative(path, base) if base else str(path),
        "kind": kind,
        "plane": plane,
        "scope": scope,
        "project": project_id,
        "size": size,
        "mtime": mtime,
        "hash": file_hash,
        "hash_error": not oversized and not file_hash,
        "frontmatter": {
            key: value for key, value in frontmatter.items() if not is_credential_key(key)
        },
        "title": first_heading(body if text else "", path.stem),
        "indexed": indexed,
        "git_tracked": tracked_flag,
        "verified_at": frontmatter.get("verified_at") or frontmatter.get("updated", ""),
        "stale_after": frontmatter.get("stale_after", ""),
        "status": frontmatter.get("status", ""),
    }


def scan_project_agents(
    projects: Sequence[Dict[str, Any]],
    index_texts: Dict[str, str],
    project_tracked: Dict[str, Optional[Set[str]]],
    errors: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    records: List[Dict[str, Any]] = []
    for project in projects:
        root = Path(project["path"])
        tracked = project_tracked.get(project["path"], set())
        for agent_rel in project.get("agent_files", []):
            path = root / agent_rel
            records.append(
                artifact_record(path, "instruction", "instruction", "project", project["id"], None, tracked, root)
            )
        agents_dir = project.get("agents_dir")
        if not agents_dir:
            continue
        agents_path = Path(agents_dir)
        index_text = index_texts.get(f"project:{project['id']}", "")
        exempt_dirs = structured_index_exempt_dirs(agents_path, errors)
        index_path = agents_path / "README.md"
        if probe_is_file(index_path, errors) and not os.path.islink(index_path):
            records.append(
                artifact_record(
                    index_path, "instruction", "instruction", "project", project["id"], None, tracked, root
                )
            )
        for slot, kind, plane in (
            ("plans", "plan", "state"),
            ("wiki", "knowledge", "knowledge"),
            ("evidence", "evidence", "evidence"),
            ("archive", "archive", "evidence"),
        ):
            slot_root = agents_path / slot
            if not probe_is_dir(slot_root, errors) or os.path.islink(slot_root):
                continue
            for path in iter_files(slot_root, suffixes={".md", ".json", ".yaml", ".yml"}, errors=errors):
                if "openspec" in path.parts[:-1] or os.path.islink(path):
                    continue
                rel_in_agents = relative(path, agents_path)
                if kind == "knowledge":
                    indexed = (
                        None
                        if path.name.lower() in COMMON_KNOWLEDGE_NAMES
                        or is_exempt_from_index(rel_in_agents, exempt_dirs)
                        else is_indexed(path.name, index_text, rel_in_agents)
                    )
                else:
                    indexed = None
                records.append(
                    artifact_record(path, kind, plane, "project", project["id"], indexed, tracked, root)
                )
    return records


def scan_hub_knowledge(
    hub: Optional[Path],
    index_texts: Dict[str, str],
    errors: Optional[List[str]] = None,
    home: Optional[Path] = None,
) -> List[Dict[str, Any]]:
    if not hub:
        return []
    records: List[Dict[str, Any]] = []
    tracked, _ = git_tracked(hub)
    knowledge_index = index_texts.get("hub", "")
    layout = resolve_hub_layout(hub)
    knowledge_root = layout["knowledge"]
    exempt_dirs = structured_index_exempt_dirs(knowledge_root, errors)
    knowledge_index_path = knowledge_root / "README.md"
    if probe_is_file(knowledge_index_path, errors):
        records.append(
            artifact_record(
                knowledge_index_path, "instruction", "instruction", "project", None, None, tracked, hub
            )
        )
    for name in ("AGENTS.md", "README.md"):
        entry = hub / name
        if probe_is_file(entry, errors):
            records.append(
                artifact_record(entry, "instruction", "instruction", "project", None, None, tracked, hub)
            )
    default_suffixes = {".md", ".json", ".yaml", ".yml"}
    groups: List[Tuple[Path, str, str, str, bool, Set[str]]] = []
    if probe_is_dir(knowledge_root, errors):
        for child in list_dir(knowledge_root, errors):
            if child.name.startswith(".") or child.name in EXCLUDE_DIRS or not probe_is_dir(child, errors):
                continue
            groups.append((child, "knowledge", "knowledge", child.name, True, default_suffixes))
    projects_root = layout["projects"]
    register_file = hub / "register" / "projects.yaml"
    reg_rows = (
        parse_register_rows(read_text(register_file, limit=1_000_000))
        if probe_is_file(register_file, errors)
        else []
    )
    projects_prune = hub_projects_pruner(hub, projects_root, home, reg_rows, errors=errors)
    nested_git_prune = lambda candidate: probe_exists(candidate / ".git", errors)
    groups.extend([
        (projects_root, "state", "state", "project", False, default_suffixes),
        (hub / "register", "state", "state", "project", False, default_suffixes),
        (hub / "handoff", "state", "state", "project", False, default_suffixes),
        (hub / "reports", "evidence", "evidence", "project", False, default_suffixes),
        (hub / "output", "evidence", "evidence", "project", False, default_suffixes),
        (hub / ".agents" / "plans", "plan", "state", "project", False, default_suffixes),
    ])
    for root, kind, plane, scope, check_index, suffixes in groups:
        if not probe_is_dir(root, errors):
            continue
        pruner = projects_prune if root == projects_root else nested_git_prune
        for path in iter_files(root, suffixes=suffixes, errors=errors, prune=pruner):
            indexed = None
            if check_index and kind == "knowledge":
                rel = relative(path, knowledge_root)
                if path.name.lower() in COMMON_KNOWLEDGE_NAMES or is_exempt_from_index(rel, exempt_dirs):
                    indexed = None
                else:
                    indexed = is_indexed(path.name, knowledge_index, rel)
            records.append(
                artifact_record(path, kind, plane, scope, None, indexed, tracked, hub)
            )
    strategy = hub / "strategy.md"
    if probe_is_file(strategy, errors):
        records.append(
            artifact_record(strategy, "state", "state", "project", None, None, tracked, hub)
        )
    tools_root = layout.get("tools")
    for path in iter_files(tools_root, suffixes={".md"}, max_depth=3, errors=errors) if tools_root else []:
        if path.name in {"AGENTS.md", "README.md"}:
            records.append(
                artifact_record(path, "tool", "capability", "project", None, None, tracked, hub)
            )
    return records


def scan_local_wiki(
    home: Path,
    index_texts: Dict[str, str],
    errors: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    root = home / ".agents" / "wiki"
    if not probe_is_dir(root, errors):
        return []
    index_text = index_texts.get("local_wiki", "")
    exempt_dirs = structured_index_exempt_dirs(root, errors)
    records: List[Dict[str, Any]] = []
    for path in iter_files(root, suffixes={".md"}, skip_dirs=EXCLUDE_DIRS | {"assets"}, errors=errors):
        if os.path.islink(path):
            continue
        indexed = (
            None
            if path.name.lower() in COMMON_KNOWLEDGE_NAMES
            or is_exempt_from_index(relative(path, root), exempt_dirs)
            else is_indexed(path.name, index_text, relative(path, root))
        )
        records.append(
            artifact_record(
                path,
                "knowledge",
                "knowledge",
                "local",
                None,
                indexed,
            )
        )
    return records


def count_zone_tools(root: Path, errors: Optional[List[str]] = None) -> int:
    if not probe_is_dir(root, errors):
        return 0
    count = 0
    for child in list_dir(root, errors):
        if child.name.startswith(".") or not probe_is_dir(child, errors):
            continue
        if probe_exists(child / "AGENTS.md", errors) or probe_exists(child / "README.md", errors):
            count += 1
            continue
        for grandchild in list_dir(child, errors):
            if grandchild.name.startswith(".") or not probe_is_dir(grandchild, errors):
                continue
            if probe_exists(grandchild / "AGENTS.md", errors) or probe_exists(
                grandchild / "README.md", errors
            ):
                count += 1
    return count


def scan_zones(
    zones: Sequence[Dict[str, str]],
    errors: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    records: List[Dict[str, Any]] = []
    for zone in zones:
        root = Path(zone["path"]).expanduser()
        for path in iter_files(root, suffixes={".md"}, max_depth=3, errors=errors):
            if os.path.islink(path) or path.name not in {"AGENTS.md", "README.md"}:
                continue
            records.append(
                artifact_record(path, "tool", "capability", "zone", None, None, None, root)
            )
    return records


def count_registry_entries(hub: Optional[Path], errors: Optional[List[str]] = None) -> int:
    if not hub:
        return 0
    path = hub.expanduser().resolve() / "register" / "projects.yaml"
    if not probe_is_file(path, errors):
        return 0
    return len(parse_register_rows(read_text(path, limit=1_000_000)))
