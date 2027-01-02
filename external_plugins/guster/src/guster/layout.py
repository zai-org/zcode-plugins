from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Dict, List, Optional

from .rules import WAIVABLE_RULES
from .util import read_text
from .yaml_lite import scalar, strip_inline_comment


DEFAULT_PATHS = {
    "knowledge": "knowledge",
    "projects": "projects",
    "tools": "tools",
}
HUB_CORE_SECTIONS = ("knowledge", "projects")


def load_manifest(path: Path) -> Dict[str, Any]:
    """Parse the small flat YAML subset used by hub.yaml, including one paths map."""
    data: Dict[str, Any] = {}
    current: Optional[str] = None
    for raw_line in read_text(path).splitlines():
        if not raw_line.strip() or raw_line.lstrip().startswith("#"):
            continue
        indent = len(raw_line) - len(raw_line.lstrip(" "))
        line = raw_line.strip()
        if ":" not in line:
            continue
        key, raw_value = line.split(":", 1)
        key = key.strip()
        value = scalar(raw_value)
        if indent == 0:
            current = key if key == "paths" and not value else None
            if current:
                data.setdefault("paths", {})
            else:
                data[key] = value
        elif current == "paths":
            data.setdefault("paths", {})[key] = value
    return data


def validate_layout_value(value: str, key: str) -> str:
    raw = str(value).strip()
    if not raw:
        raise ValueError(f"hub path '{key}' is empty")
    if raw.startswith("~"):
        raise ValueError(f"hub path '{key}' must be relative to the hub")
    path = Path(raw)
    if path.is_absolute():
        raise ValueError(f"hub path '{key}' must be relative to the hub")
    if ".." in path.parts:
        raise ValueError(f"hub path '{key}' must not contain '..'")
    if raw in {".", "./"}:
        raise ValueError(f"hub path '{key}' must not be the hub root")
    return str(path)


def is_external_layout_value(raw: str) -> bool:
    text = str(raw).strip()
    return text.startswith("~") or Path(text).is_absolute()


def resolve_layout_entry(raw: str, key: str, hub_root: Path) -> Path:
    text = str(raw).strip()
    if not text:
        raise ValueError(f"hub path '{key}' is empty")
    if is_external_layout_value(text):
        return Path(text).expanduser().resolve()
    value = validate_layout_value(text, key)
    candidate = (hub_root / value).resolve()
    if candidate == hub_root or hub_root not in candidate.parents:
        raise ValueError(f"hub path '{key}' escapes the hub: {value}")
    return candidate


def hub_schema_version(manifest: Dict[str, Any]) -> str:
    """The manifest's format major version; a manifest without the key is schema 1."""
    return str(manifest.get("schema_version", "1"))


def resolve_hub_layout(hub: Path) -> Dict[str, Path]:
    root = hub.expanduser().resolve()
    manifest = load_manifest(root / "hub.yaml")
    raw_paths = manifest.get("paths")
    paths = raw_paths if isinstance(raw_paths, dict) else {}
    resolved: Dict[str, Path] = {}
    if hub_schema_version(manifest) == "2":
        for key in HUB_CORE_SECTIONS:
            if key not in paths:
                raise ValueError(f"hub schema 2 must declare the '{key}' section")
        for key, raw in paths.items():
            resolved[key] = resolve_layout_entry(str(raw), key, root)
    else:
        for key, default in DEFAULT_PATHS.items():
            resolved[key] = resolve_layout_entry(str(paths.get(key, default)), key, root)
    if len(set(resolved.values())) != len(resolved):
        raise ValueError("hub paths must point to distinct directories")
    return resolved


def load_governance_docs(hub: Optional[Path]) -> Optional[List[str]]:
    if hub is None:
        return None
    manifest = Path(hub) / "hub.yaml"
    if not os.path.isfile(manifest):
        return None
    docs: List[str] = []
    in_block = False
    for raw_line in read_text(manifest).splitlines():
        if not raw_line.strip() or raw_line.lstrip().startswith("#"):
            continue
        indent = len(raw_line) - len(raw_line.lstrip(" "))
        line = raw_line.strip()
        if indent == 0:
            in_block = strip_inline_comment(line) == "governance_docs:"
            continue
        if not in_block or not line.startswith("- "):
            continue
        name = scalar(line[2:])
        if not name:
            raise ValueError(f"governance_docs entry must name a file in {manifest}")
        docs.append(name)
    return docs or None


def _git_ignored_children(hub_root: Path, directory: Path, errors: Optional[List[str]]) -> set:
    import subprocess

    from .fs_git import has_git_dir
    from .probe import list_dir, probe_is_dir

    try:
        if not has_git_dir(hub_root):
            return set()
    except OSError:
        return set()
    if not probe_is_dir(directory, errors):
        return set()
    rels: List[str] = []
    by_rel: Dict[str, Path] = {}
    for child in list_dir(directory, errors):
        if child.name.startswith(".") or not probe_is_dir(child, errors):
            continue
        try:
            rel = child.resolve().relative_to(hub_root).as_posix()
        except (OSError, ValueError):
            continue
        rels.append(rel)
        by_rel[rel] = child.resolve()
    if not rels:
        return set()
    try:
        proc = subprocess.run(
            ["git", "-C", str(hub_root), "check-ignore", "--stdin"],
            input="\n".join(rels),
            text=True,
            capture_output=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return set()
    if proc.returncode not in (0, 1):
        return set()
    return {by_rel[line.strip()] for line in proc.stdout.splitlines() if line.strip() in by_rel}


def hub_projects_pruner(
    hub: Path,
    projects_root: Path,
    home: Optional[Path],
    registered_rows: List[Dict[str, str]],
    errors: Optional[List[str]] = None,
):
    from .probe import probe_exists, probe_is_dir

    hub_root = hub.expanduser().resolve()
    registered_dirs = set()
    for row in registered_rows:
        raw = (row.get("path") or "").strip().rstrip("/")
        if not raw or ":" in raw.split("/", 1)[0]:
            continue
        if raw.startswith("~"):
            if home is None:
                continue
            candidate = home / raw[2:]
        else:
            path_obj = Path(raw)
            candidate = path_obj if path_obj.is_absolute() else (hub_root / path_obj)
        try:
            resolved = candidate.resolve()
        except OSError:
            continue
        if resolved != hub_root and probe_is_dir(resolved, errors):
            registered_dirs.add(resolved)

    ignored_containers = _git_ignored_children(hub_root, projects_root, errors)

    def prune(candidate: Path) -> bool:
        if probe_exists(candidate / ".git", errors):
            return True
        try:
            resolved = candidate.resolve()
        except OSError:
            return False
        return resolved in registered_dirs or resolved in ignored_containers

    return prune


def load_waivers(hub: Optional[Path]) -> List[Dict[str, str]]:
    """Read `doctor.waivers` from `<hub>/hub.yaml`.

    Requires `doctor:` at column 0 and `waivers:` beneath it so unrelated keys
    ending with `waivers:` never enter the block. Rejects unknown rule names
    fail-loud instead of silently ignoring typos or CTX-XX IDs.
    """
    if hub is None:
        return []
    manifest = Path(hub) / "hub.yaml"
    if not os.path.isfile(manifest):
        return []
    waivers: List[Dict[str, str]] = []
    current: Optional[Dict[str, str]] = None
    in_doctor = False
    in_waivers = False
    waivers_indent = 0
    for raw_line in read_text(manifest).splitlines():
        if not raw_line.strip() or raw_line.lstrip().startswith("#"):
            continue
        indent = len(raw_line) - len(raw_line.lstrip(" "))
        line = raw_line.strip()
        if indent == 0:
            in_doctor = strip_inline_comment(line) == "doctor:"
            in_waivers = False
            current = None
            continue
        if not in_doctor:
            continue
        if not in_waivers:
            cleaned = strip_inline_comment(line)
            if cleaned == "waivers:":
                in_waivers = True
                waivers_indent = indent
                current = None
            continue
        if indent <= waivers_indent and not line.startswith("- "):
            in_waivers = False
            current = None
            continue
        if line.startswith("- "):
            current = {}
            waivers.append(current)
            line = line[2:].strip()
        if current is None or ":" not in line:
            continue
        key, raw_value = line.split(":", 1)
        current[key.strip()] = scalar(raw_value)
    valid_rules = ", ".join(sorted(WAIVABLE_RULES))
    result: List[Dict[str, str]] = []
    for entry in waivers:
        rule = entry.get("rule", "").strip()
        reason = entry.get("reason", "").strip()
        if not rule or not reason:
            raise ValueError(f"doctor waiver needs rule and reason in {manifest}")
        if rule not in WAIVABLE_RULES:
            raise ValueError(
                f"unknown doctor waiver rule {rule!r} in {manifest}; "
                f"use a doctor rule name (not a CTX id): {valid_rules}"
            )
        result.append(
            {"rule": rule, "path": entry.get("path", "").strip(), "reason": reason}
        )
    return result
