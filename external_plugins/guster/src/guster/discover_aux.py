"""Secret, skill, governance-doc and plugin-manifest discovery."""

from __future__ import annotations

import os
import re
import stat
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from .layout import load_governance_docs, resolve_hub_layout
from .probe import (
    declared_entry,
    list_dir,
    probe_is_dir,
    probe_is_file,
)
from .util import (
    EXCLUDE_DIRS,
    git_tracked,
    is_git_root,
    is_under,
    iter_files,
    load_json_strict,
    parse_frontmatter,
    read_text,
    sha256_file,
    strip_inline_comment,
)

SECRET_SUFFIX_NAMES = {".env", "config.json", "credentials.json", "credentials.local.json"}
INLINE_CONFIG_FILES = [
    "~/.codex/config.toml",
    "~/.zcode/cli/config.json",
    "~/.dsh/cordis.patch.yml",
]
INLINE_PATTERNS = [
    r"\bBearer\s+([A-Za-z0-9._\-]{8,})",
    r"\b(sk-[A-Za-z0-9]{16,})",
    r"(?i)\b[A-Za-z0-9_-]*(?:api[_-]?key|access[_-]?token|auth[_-]?token|secret[_-]?key)"
    r"[\"']?\s*[:=]\s*[\"']?([A-Za-z0-9._\-]{16,})",
]
SECRET_ENV_DEPTH = 2
ENV_PLACEHOLDER_SUFFIXES = (".example", ".sample", ".template", ".dist")


def extra_skill_roots() -> List[Tuple[str, Path]]:
    roots: List[Tuple[str, Path]] = []
    for item in os.environ.get("GUSTER_EXTRA_SKILL_ROOTS", "").split(os.pathsep):
        item = item.strip()
        if not item:
            continue
        name, sep, raw = item.partition("=")
        if not sep or not name.strip() or not raw.strip():
            raise ValueError(f"GUSTER_EXTRA_SKILL_ROOTS entries must be name=path: {item!r}")
        root = Path(raw.strip()).expanduser()
        if not root.is_absolute():
            raise ValueError(
                f"GUSTER_EXTRA_SKILL_ROOTS host {name.strip()!r} directory must be an "
                f"absolute path: {root}"
            )
        host = f"GUSTER_EXTRA_SKILL_ROOTS host {name.strip()!r} directory"
        info = declared_entry(root, host)
        if info is None or not stat.S_ISDIR(info.st_mode):
            raise ValueError(f"{host} does not exist: {root}")
        roots.append((name.strip(), root))
    return roots


def _config_asset_skill_roots(home: Path, errors: Optional[List[str]]) -> List[Tuple[str, Path]]:
    cfg = home / ".config"
    if not probe_is_dir(cfg, errors):
        return []
    roots: List[Tuple[str, Path]] = []
    for child in list_dir(cfg, errors):
        if child.name.startswith(".") or not probe_is_dir(child, errors):
            continue
        assets_skills = child / "assets" / "skills"
        if probe_is_dir(assets_skills, errors):
            roots.append((f"config:{child.name}", assets_skills))
    return roots


def _zcode_plugin_skill_roots(home: Path, errors: Optional[List[str]]) -> List[Tuple[str, Path]]:
    installed_path = home / ".zcode" / "cli" / "plugins" / "installed_plugins.json"
    if not probe_is_file(installed_path, errors):
        return []
    installed, err = load_json_strict(installed_path)
    if err is not None or not isinstance(installed, dict):
        return []
    enabled_map: Dict[str, Any] = {}
    config_path = home / ".zcode" / "cli" / "config.json"
    if probe_is_file(config_path, errors):
        cfg_data, cfg_err = load_json_strict(config_path)
        if cfg_err is None and isinstance(cfg_data, dict):
            plugins_cfg = cfg_data.get("plugins")
            if isinstance(plugins_cfg, dict) and isinstance(plugins_cfg.get("enabledPlugins"), dict):
                enabled_map = plugins_cfg["enabledPlugins"]
    roots: List[Tuple[str, Path]] = []
    entries = installed.get("plugins")
    if not isinstance(entries, list):
        return []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        plugin_id = str(entry.get("id") or "").strip()
        plugin_name = str(entry.get("name") or plugin_id.split("@", 1)[0]).strip()
        if not plugin_name:
            continue
        if entry.get("enabled") is False:
            continue
        if plugin_id and enabled_map.get(plugin_id) is False:
            continue
        install_raw = str(entry.get("installPath") or "").strip()
        if not install_raw:
            continue
        skills_dir = Path(install_raw).expanduser() / "skills"
        if probe_is_dir(skills_dir, errors):
            roots.append((f"zcode-plugin:{plugin_name}", skills_dir))
    return roots


_SEMVER_RE = re.compile(r"^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$")


def _version_sort_key(name: str) -> Tuple[int, Tuple[int, ...], int, Tuple[Tuple[int, Any], ...], str]:
    match = _SEMVER_RE.match(name.strip())
    if not match or ("." not in name and "-" not in name and len(name) >= 7):
        return (0, (), 0, (), name)
    major = int(match.group(1) or 0)
    minor = int(match.group(2) or 0)
    patch = int(match.group(3) or 0)
    prerelease = match.group(4)
    if not prerelease:
        return (1, (major, minor, patch), 1, (), name)
    pre_parts: List[Tuple[int, Any]] = []
    for token in prerelease.split("."):
        if token.isdigit():
            pre_parts.append((0, int(token)))
        else:
            pre_parts.append((1, token))
    return (1, (major, minor, patch), 0, tuple(pre_parts), name)


def _codex_plugin_skill_roots(home: Path, errors: Optional[List[str]]) -> List[Tuple[str, Path]]:
    config_toml = home / ".codex" / "config.toml"
    cache_root = home / ".codex" / "plugins" / "cache"
    if not probe_is_file(config_toml, errors) or not probe_is_dir(cache_root, errors):
        return []
    section: Optional[str] = None
    enabled_ids: List[str] = []
    for raw_line in read_text(config_toml, limit=1_000_000).splitlines():
        cleaned = strip_inline_comment(raw_line)
        if not cleaned or cleaned.startswith("#"):
            continue
        match = re.match(r"""^\[plugins\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.@-]+))\]$""", cleaned)
        if match:
            section = match.group(1) or match.group(2) or match.group(3)
            continue
        if cleaned.startswith("["):
            section = None
            continue
        if section and re.match(r"^enabled\s*=\s*true$", cleaned):
            if section not in enabled_ids:
                enabled_ids.append(section)
    roots: List[Tuple[str, Path]] = []
    for plugin_id in enabled_ids:
        plugin_name, sep, marketplace = plugin_id.partition("@")
        if not sep or not plugin_name or not marketplace:
            continue
        if marketplace.startswith("openai-"):
            continue
        plugin_cache = cache_root / marketplace / plugin_name
        if not probe_is_dir(plugin_cache, errors):
            continue
        versions = [
            child
            for child in list_dir(plugin_cache, errors)
            if not child.name.startswith(".") and probe_is_dir(child, errors)
        ]
        if not versions:
            continue
        latest = sorted(versions, key=lambda p: _version_sort_key(p.name))[-1]
        skills_dir = latest / "skills"
        if probe_is_dir(skills_dir, errors):
            roots.append((f"codex-plugin:{plugin_name}", skills_dir))
    return roots


def scan_skills(home: Path, errors: Optional[List[str]] = None) -> List[Dict[str, Any]]:
    roots = (
        [
            ("agents", home / ".agents" / "skills"),
            ("codex", home / ".codex" / "skills"),
            ("dsh", home / ".dsh" / "skills"),
            ("claude", home / ".claude" / "skills"),
        ]
        + _config_asset_skill_roots(home, errors)
        + extra_skill_roots()
        + _zcode_plugin_skill_roots(home, errors)
        + _codex_plugin_skill_roots(home, errors)
    )
    raw: List[Dict[str, Any]] = []
    for host, root in roots:
        if not probe_is_dir(root, errors):
            continue
        is_plugin = host.startswith(("zcode-plugin:", "codex-plugin:"))
        plugin_name = host.split(":", 1)[1] if is_plugin else ""
        for child in list_dir(root, errors):
            skill_md = child / "SKILL.md"
            if not probe_is_file(skill_md, errors):
                continue
            text = read_text(skill_md, limit=500_000)
            frontmatter, _ = parse_frontmatter(text)
            base_name = frontmatter.get("name") or skill_md.parent.name
            description = frontmatter.get("description", "")
            raw.append(
                {
                    "name": base_name,
                    "plugin": plugin_name or None,
                    "source": "plugin" if is_plugin else "host",
                    "root": str(skill_md.parent),
                    "host": host,
                    "description": description,
                    "description_chars": len(description),
                    "hash": sha256_file(skill_md),
                }
            )

    plugin_names_by_skill: Dict[str, Set[str]] = {}
    for item in raw:
        if item["source"] == "plugin" and item["plugin"]:
            plugin_names_by_skill.setdefault(item["name"], set()).add(str(item["plugin"]))

    grouped: Dict[str, List[Dict[str, Any]]] = {}
    for item in raw:
        base = item["name"]
        if (
            item["source"] == "plugin"
            and item["plugin"]
            and len(plugin_names_by_skill.get(base, set())) > 1
        ):
            group_key = f"{item['plugin']}:{base}"
        else:
            group_key = base
        grouped.setdefault(group_key, []).append(item)

    skills: List[Dict[str, Any]] = []
    for key in sorted(grouped):
        copies = sorted(
            grouped[key],
            key=lambda item: (0 if item["source"] == "host" else 1, item["root"]),
        )
        primary = copies[0]
        sources = sorted({item["source"] for item in copies})
        skills.append(
            {
                "name": key,
                "skill_name": primary["name"],
                "source": "mixed" if len(sources) > 1 else primary["source"],
                "root": primary["root"],
                "host": primary["host"],
                "description": primary["description"],
                "description_chars": len(primary["description"]),
                "hash": primary["hash"],
                "copies": [
                    {
                        "host": item["host"],
                        "source": item["source"],
                        "plugin": item["plugin"],
                        "root": item["root"],
                        "hash": item["hash"],
                    }
                    for item in copies
                ],
            }
        )
    return skills


def is_env_secret_name(name: str) -> bool:
    if name == ".env":
        return True
    return name.startswith(".env.") and not name.lower().endswith(ENV_PLACEHOLDER_SUFFIXES)


def find_env_files(
    root: Path, max_depth: int = SECRET_ENV_DEPTH, errors: Optional[List[str]] = None
) -> List[Path]:
    found: List[Path] = []
    stack: List[Tuple[Path, int]] = [(root, 0)]
    while stack:
        current, depth = stack.pop()
        for entry in list_dir(current, errors):
            if probe_is_file(entry, errors) and is_env_secret_name(entry.name):
                found.append(entry)
            elif (
                probe_is_dir(entry, errors)
                and depth < max_depth
                and not entry.name.startswith(".")
                and entry.name not in EXCLUDE_DIRS
                and not os.path.islink(entry)
            ):
                stack.append((entry, depth + 1))
    return sorted(found)


def nearest_git_root(start: Path) -> Optional[Path]:
    cursor = start
    while True:
        if is_git_root(cursor):
            return cursor
        if cursor.parent == cursor:
            return None
        cursor = cursor.parent


def infer_secret_kind(path: Path) -> str:
    name = path.name.lower()
    if name == ".env" or name.startswith(".env."):
        return "env"
    if "token" in name or "secret" in name or "credential" in name:
        return "token"
    if name.endswith((".json", ".yaml", ".yml", ".toml")):
        return "config"
    return "file"


def scan_secret_files(
    home: Path,
    hub: Optional[Path],
    projects: Sequence[Dict[str, Any]],
    project_tracked: Dict[str, Optional[Set[str]]],
    zones: Sequence[Dict[str, str]] = (),
    include_home: bool = True,
    errors: Optional[List[str]] = None,
) -> List[Dict[str, Any]]:
    candidates: List[Path] = []
    if include_home:
        for root in (home / ".agents" / "credentials",):
            if probe_is_dir(root, errors):
                candidates.extend(
                    path
                    for path in iter_files(root, errors=errors)
                    if probe_is_file(path, errors) and path.suffix.lower() != ".md"
                )
    if hub:
        tools_root = resolve_hub_layout(hub).get("tools")
        if tools_root and probe_is_dir(tools_root, errors):
            for path in iter_files(tools_root, max_depth=3, errors=errors):
                if (
                    path.name in SECRET_SUFFIX_NAMES
                    or path.name.startswith("credentials.")
                    or path.name.endswith(".local.json")
                    or is_env_secret_name(path.name)
                ):
                    candidates.append(path)
    for zone in zones:
        candidates.extend(find_env_files(Path(zone["path"]).expanduser(), errors=errors))
    for project in projects:
        candidates.extend(find_env_files(Path(project["path"]), errors=errors))

    tracked_sets: Dict[str, Optional[Set[str]]] = {
        str(Path(key).resolve()): value for key, value in project_tracked.items()
    }
    seen: Set[str] = set()
    records: List[Dict[str, Any]] = []
    for path in candidates:
        try:
            resolved = str(path.resolve())
        except OSError:
            continue
        if resolved in seen:
            continue
        seen.add(resolved)
        canonical = is_under(path, home / ".agents" / "credentials")
        repo = nearest_git_root(Path(resolved).parent)
        tracked: Optional[bool] = False
        if repo is not None:
            repo_key = str(repo)
            if repo_key not in tracked_sets:
                tracked_sets[repo_key], _ = git_tracked(repo)
            tracked_set = tracked_sets[repo_key]
            if tracked_set is None:
                tracked = None
            else:
                tracked = str(Path(resolved).relative_to(repo)) in tracked_set
        try:
            size = path.stat().st_size
        except OSError:
            size = 0
        records.append(
            {
                "path": str(path),
                "canonical": canonical,
                "git_tracked": tracked,
                "size": size,
                "kind": infer_secret_kind(path),
            }
        )
    return records


def scan_credential_registry(home: Path, errors: Optional[List[str]] = None) -> Dict[str, Any]:
    path = home / ".agents" / "credentials" / "registry.md"
    entries: List[Dict[str, str]] = []
    warnings: List[str] = []
    present = probe_is_file(path, errors)
    if present:
        for line_no, line in enumerate(read_text(path, limit=1_000_000).splitlines(), start=1):
            stripped = line.strip()
            if not stripped.startswith("|"):
                continue
            cells = [cell.strip().replace("`", "") for cell in stripped.strip("|").split("|")]
            if cells[0] in {"ID", ""} or set(cells[0]) <= {"-", ":"}:
                continue
            if len(cells) < 6:
                warnings.append(
                    f"line {line_no}: expected at least 6 columns "
                    f"(ID|scope|site|account|kind|locations), got {len(cells)}"
                )
                continue
            entries.append(
                {
                    "id": cells[0],
                    "scope": cells[1],
                    "site": cells[2],
                    "account": cells[3],
                    "kind": cells[4],
                    "locations": cells[5],
                    "keys": cells[6] if len(cells) > 6 else "",
                    "used_by": cells[7] if len(cells) > 7 else "",
                    "status": cells[8] if len(cells) > 8 else "",
                }
            )
    return {
        "path": str(path) if present else None,
        "entries": entries,
        "parse_warnings": warnings,
    }


def scan_inline_bearers(home: Path, errors: Optional[List[str]] = None) -> List[Dict[str, Any]]:
    records: List[Dict[str, Any]] = []
    for raw in INLINE_CONFIG_FILES:
        path = home / raw[2:] if raw.startswith("~/") else Path(raw)
        if not probe_is_file(path, errors):
            continue
        text = read_text(path, limit=2_000_000)
        values: List[str] = []
        seen: Set[str] = set()
        for pattern in INLINE_PATTERNS:
            for match in re.finditer(pattern, text):
                value = match.group(1) if match.groups() else match.group(0)
                if value in seen:
                    continue
                seen.add(value)
                values.append(f"{value[:4]}...{value[-4:]}" if len(value) >= 16 else "****")
        if values:
            records.append({"path": str(path), "count": len(values), "redacted": values})
    return records


def find_governance_docs(
    home: Path, hub: Optional[Path], errors: Optional[List[str]] = None
) -> Optional[List[str]]:
    named = load_governance_docs(hub)
    if named is None:
        return None
    wanted = set(named)
    candidates: List[Path] = []
    if hub:
        general = resolve_hub_layout(hub)["knowledge"] / "general"
        if probe_is_dir(general, errors):
            candidates.extend(path for path in list_dir(general, errors) if path.name in wanted)
    wiki = home / ".agents" / "wiki"
    if probe_is_dir(wiki, errors):
        candidates.extend(
            path
            for path in list_dir(wiki, errors)
            if path.name.endswith(".md") and path.name in wanted
        )
    primary = []
    for path in candidates:
        header = "\n".join(read_text(path, limit=4000).splitlines()[:5])
        if "分册" not in header:
            primary.append(str(path))
    return sorted(primary)


def scan_plugin_manifests(plugin_root: Optional[Path]) -> Dict[str, Any]:
    if plugin_root is None:
        return {}
    manifests: Dict[str, Any] = {}
    for label, rel in (
        ("codex", ".codex-plugin/plugin.json"),
        ("zcode", ".zcode-plugin/plugin.json"),
        ("package", "package.json"),
    ):
        path = plugin_root / rel
        data, error = load_json_strict(path)
        if error is None and data is not None and not isinstance(data, dict):
            error = "not a JSON object"
        manifests[label] = {
            "path": str(path),
            "exists": os.path.isfile(path),
            "version": data.get("version") if isinstance(data, dict) else None,
            "name": data.get("name") if isinstance(data, dict) else None,
            "error": error,
        }
    return manifests
