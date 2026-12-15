"""Single source of truth for Guster config.json loading and validation."""

from __future__ import annotations

import os
import stat
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from .probe import declared_entry
from .util import load_json_strict


class ConfigError(ValueError):
    """Invalid or unreadable config.json: exit-code contract treats these as
    tool/config errors (exit 1), not plan refusals (exit 4)."""


def default_state_dir(home: Path) -> Path:
    return home / ".agents" / "guster"


def default_roots(home: Path) -> List[Path]:
    """Generic first-run candidates; empty when none exist so callers fail loud."""
    candidates = [home / name for name in ("Projects", "code", "dev", "src")]
    seen: Set[str] = set()
    roots: List[Path] = []
    for candidate in candidates:
        if candidate.is_dir():
            resolved = str(candidate.resolve())
            if resolved not in seen:
                seen.add(resolved)
                roots.append(candidate)
    return roots


def resolve_root(root: Path) -> Path:
    info = declared_entry(root, "workspace root")
    if info is None:
        raise ConfigError(f"workspace root does not exist: {root.resolve()}")
    if not stat.S_ISDIR(info.st_mode):
        raise ConfigError(f"workspace root is not a directory: {root.resolve()}")
    return root


def load_config(config_path: Path) -> Dict[str, Any]:
    if not os.path.isfile(config_path):
        return {}
    data, error = load_json_strict(config_path)
    if error is not None:
        raise ConfigError(f"cannot read Guster config {config_path}: {error}")
    if data is None:
        return {}
    if not isinstance(data, dict):
        raise ConfigError(f"Guster config must be a JSON object: {config_path}")
    return data


def parse_roots(raw: Any, config_path: Path) -> List[Path]:
    if not isinstance(raw, list):
        raise ConfigError(
            f"Guster config 'roots' must be a list of absolute paths, "
            f"got {type(raw).__name__}: {config_path}"
        )
    if not raw:
        raise ConfigError(f"Guster config 'roots' must list at least one path: {config_path}")
    roots: List[Path] = []
    for item in raw:
        if not isinstance(item, str) or not item.strip():
            raise ConfigError(
                f"Guster config 'roots' entries must be non-empty strings: {item!r} in {config_path}"
            )
        path = Path(item).expanduser()
        if not path.is_absolute():
            raise ConfigError(
                f"Guster config 'roots' entries must be absolute paths: {item!r} in {config_path}"
            )
        roots.append(resolve_root(path))
    return roots


def parse_hub(
    raw: Any,
    config_path: Path,
    *,
    require_dir: bool = True,
) -> Path:
    if not isinstance(raw, str) or not raw.strip():
        raise ConfigError(f"Guster config 'hub' must be a path string: {config_path}")
    hub = Path(raw).expanduser()
    if not hub.is_absolute():
        raise ConfigError(
            f"Guster config 'hub' must be an absolute path: {raw!r} in {config_path}"
        )
    if require_dir:
        info = declared_entry(hub, "hub")
        if info is None:
            raise ConfigError(f"hub directory does not exist: {hub.resolve()}")
        if not stat.S_ISDIR(info.st_mode):
            raise ConfigError(f"hub is not a directory: {hub.resolve()}")
    return hub


def parse_zones(raw: Any, config_path: Path) -> List[Dict[str, str]]:
    if not isinstance(raw, list):
        raise ConfigError(f"Guster config 'zones' must be a list: {config_path}")
    zones: List[Dict[str, str]] = []
    for item in raw:
        if not isinstance(item, dict) or not str(item.get("path", "")).strip():
            raise ConfigError(f"zone entry needs a 'path' in {config_path}: {item!r}")
        zone_path = Path(str(item["path"])).expanduser()
        if not zone_path.is_absolute():
            raise ConfigError(
                f"Guster config 'zones' entries must be absolute paths: {item!r} in {config_path}"
            )
        info = declared_entry(zone_path, "configured zone")
        if info is None or not stat.S_ISDIR(info.st_mode):
            raise ConfigError(f"configured zone does not exist: {zone_path.resolve()}")
        zones.append({"path": str(zone_path)})
    return zones


def parse_max_depth(raw: Any, config_path: Path) -> int:
    if isinstance(raw, bool) or not isinstance(raw, int) or raw <= 0:
        raise ConfigError(
            f"Guster config 'scan_max_depth' must be a positive integer, "
            f"got {raw!r} ({type(raw).__name__}) in {config_path}"
        )
    return raw


def parse_doctor_config(raw: Any, config_path: Path) -> Tuple[int, List[str]]:
    if raw is None:
        return 20_000, []
    if not isinstance(raw, dict):
        raise ConfigError(
            f"Guster config 'doctor' must be a JSON object, "
            f"got {type(raw).__name__}: {config_path}"
        )
    budget = raw.get("resident_byte_budget", 20_000)
    if isinstance(budget, bool) or not isinstance(budget, int) or budget <= 0:
        raise ConfigError(
            f"Guster config 'doctor.resident_byte_budget' must be a positive integer, "
            f"got {budget!r} ({type(budget).__name__}) in {config_path}"
        )
    extra_raw = raw.get("extra_agents_slots", [])
    if not isinstance(extra_raw, list):
        raise ConfigError(
            f"Guster config 'doctor.extra_agents_slots' must be a list of strings, "
            f"got {type(extra_raw).__name__}: {config_path}"
        )
    extra_slots: List[str] = []
    for item in extra_raw:
        if not isinstance(item, str) or not item.strip() or "/" in item or item in {".", ".."}:
            raise ConfigError(
                f"Guster config 'doctor.extra_agents_slots' entries must be non-empty top-level names: "
                f"{item!r} in {config_path}"
            )
        cleaned = item.strip()
        if cleaned not in extra_slots:
            extra_slots.append(cleaned)
    return budget, extra_slots


def cli_roots(raw: Optional[Sequence[str]]) -> List[Path]:
    roots: List[Path] = []
    for item in raw or []:
        path = Path(item).expanduser()
        if not path.is_absolute():
            raise ValueError(f"--root paths must be absolute: {item!r}")
        roots.append(resolve_root(path))
    return roots
