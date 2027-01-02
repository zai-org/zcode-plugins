from __future__ import annotations

import json
import os
import shutil
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .config import ConfigError, default_roots, load_config, parse_hub, parse_roots, parse_zones
from .layout import resolve_hub_layout
from .util import is_under, now_iso, unique_suffix, write_private, write_text


class ApplyError(RuntimeError):
    pass


BACKUPS_KEEP = 10


def prune_backups(state_dir: Path, keep: int = BACKUPS_KEEP) -> List[str]:
    """Keep the newest `keep` plan backup directories; hub-config files and
    anything unexpected in backups/ stay untouched."""
    root = state_dir / "backups"
    if not root.is_dir():
        return []

    def stamp(item: Path) -> float:
        try:
            return item.stat().st_mtime
        except OSError:
            return 0.0

    dirs = sorted(
        (item for item in root.iterdir() if item.is_dir()),
        key=stamp,
        reverse=True,
    )
    removed: List[str] = []
    for item in dirs[keep:]:
        try:
            shutil.rmtree(item)
        except OSError:
            continue
        removed.append(str(item))
    return removed


def allowed_bases(state_dir: Path, extra_bases: Optional[Sequence[Path]] = None) -> List[Path]:
    """Directories a plan may write into: state dir, configured roots (or defaults),
    declared zones, attached hub plus its external sections, and caller extra_bases."""
    bases: List[Path] = [state_dir]
    config_path = state_dir / "config.json"
    data = load_config(config_path)
    if "roots" in data:
        bases.extend(parse_roots(data["roots"], config_path))
    else:
        bases.extend(default_roots(Path.home()))
    if "zones" in data:
        for item in parse_zones(data["zones"], config_path):
            bases.append(Path(item["path"]).expanduser())
    if "hub" in data:
        hub = parse_hub(data["hub"], config_path, require_dir=True)
        bases.append(hub)
        if os.path.isfile(hub / "hub.yaml"):
            try:
                layout = resolve_hub_layout(hub)
            except ValueError:
                layout = {}
            hub_resolved = hub.resolve()
            for section in layout.values():
                if section != hub_resolved and hub_resolved not in section.parents:
                    bases.append(section)
    bases.extend(extra_bases or [])
    return bases


def _outside_error(
    index: int,
    kind: str,
    field: str,
    path: Path,
    bases: Sequence[Path],
) -> Optional[str]:
    try:
        resolved = path.resolve()
    except OSError:
        return f"op {index}: cannot resolve {kind} {field}: {path}"
    if any(is_under(resolved, base) for base in bases):
        return None
    return (
        f"op {index}: {kind} {field} is outside the allowed bases: {path} "
        f"(resolved {resolved}); allowed bases: " + ", ".join(str(base) for base in bases)
    )


def _missing_dirs(path: Path) -> List[Path]:
    """The not-yet-existing directories from `path` up to the nearest existing
    ancestor, nearest first."""
    missing: List[Path] = []
    probe = path
    while not probe.exists() and probe != probe.parent:
        missing.append(probe)
        probe = probe.parent
    return missing


def preflight(
    plan: Dict[str, Any],
    bases: Optional[Sequence[Path]] = None,
) -> List[str]:
    errors: List[str] = []
    operations = plan.get("operations", [])
    if not isinstance(operations, list):
        return ["plan operations must be a list"]
    for index, operation in enumerate(operations, start=1):
        if not isinstance(operation, dict):
            errors.append(f"op {index}: operation is not a JSON object")
            continue
        kind = operation.get("kind")
        if not isinstance(kind, str) or not kind:
            errors.append(f"op {index}: missing operation kind")
            continue
        if kind == "move":
            if "pointer" in operation:
                errors.append(
                    f"op {index}: pointer updates are no longer applied by `apply`; "
                    "update the referenced file with a write op"
                )
                continue
            src_value = operation.get("src")
            dst_value = operation.get("dst")
            missing = [
                key
                for key, value in (("src", src_value), ("dst", dst_value))
                if not isinstance(value, str) or not value
            ]
            if missing:
                errors.append(f"op {index}: move needs string field(s): {', '.join(missing)}")
                continue
            src = Path(src_value)
            dst = Path(dst_value)
            if not src.exists():
                errors.append(f"op {index}: source does not exist: {src}")
            if os.path.lexists(dst):
                errors.append(f"op {index}: destination already exists: {dst}")
            if src == dst:
                errors.append(f"op {index}: source and destination are identical")
            if bases is not None:
                for field, value in (("src", src), ("dst", dst)):
                    error = _outside_error(index, kind, field, value, bases)
                    if error:
                        errors.append(error)
        elif kind in {"write", "mkdir"}:
            value = operation.get("path")
            if not isinstance(value, str) or not value:
                errors.append(f"op {index}: {kind} needs a string 'path'")
                continue
            path = Path(value)
            if kind == "mkdir":
                if path.exists() and not path.is_dir():
                    errors.append(f"op {index}: target exists and is not a directory: {path}")
            else:
                if not isinstance(operation.get("content"), str):
                    errors.append(f"op {index}: write needs a string 'content'")
                elif path.exists() and not path.is_file():
                    errors.append(f"op {index}: target is not a file: {path}")
            if bases is not None:
                error = _outside_error(index, kind, "path", path, bases)
                if error:
                    errors.append(error)
        elif kind != "manual":
            errors.append(f"op {index}: unknown operation kind: {kind}")
    return errors


def apply_plan(
    plan: Dict[str, Any],
    state_dir: Path,
    dry_run: bool = True,
    yes: bool = False,
    extra_bases: Optional[Sequence[Path]] = None,
) -> Dict[str, Any]:
    if not dry_run and not yes:
        raise ApplyError("refusing to write without --yes")
    bases = allowed_bases(state_dir, extra_bases)
    errors = preflight(plan, bases)
    if errors:
        return {
            "ok": False,
            "dry_run": dry_run,
            "plan": plan.get("id"),
            "errors": errors,
            "applied": 0,
            "skipped": 0,
        }

    plan_id = plan.get("id") or "plan"
    backup_dir = state_dir / "backups" / plan_id
    if not is_under(backup_dir, state_dir / "backups"):
        # A slug-hostile plan id must never escape the backup area, not even
        # when apply_plan is called as a library without load_plan's validation.
        raise ApplyError(f"plan id {plan_id!r} escapes the backup directory; refusing to apply")
    undo: List[Tuple[str, Dict[str, Any]]] = []
    applied = 0
    skipped = 0

    if dry_run:
        for operation in plan.get("operations", []):
            if operation.get("kind") == "manual":
                skipped += 1
            else:
                applied += 1
        return {
            "ok": True,
            "dry_run": True,
            "plan": plan_id,
            "errors": [],
            "applied": applied,
            "skipped": skipped,
            "operations": plan.get("operations", []),
        }

    if backup_dir.exists():
        # Never overwrite a previous run's rollback material for the same id.
        backup_dir = state_dir / "backups" / f"{plan_id}-{unique_suffix()}"
    backup_dir.mkdir(parents=True, exist_ok=True)
    try:
        for index, operation in enumerate(plan.get("operations", []), start=1):
            kind = operation.get("kind")
            if kind == "manual":
                skipped += 1
                continue
            if kind == "mkdir":
                path = Path(operation["path"])
                late = _outside_error(index, kind, "path", path, bases)
                if late:
                    raise ApplyError(late)
                created = _missing_dirs(path)
                path.mkdir(parents=True, exist_ok=True)
                # Reversed undo must rmdir the deepest level first, so the
                # shallowest created level is appended last.
                for fresh in reversed(created):
                    undo.append(("mkdir", {"path": str(fresh)}))
                applied += 1
            elif kind == "move":
                src = Path(operation["src"])
                dst = Path(operation["dst"])
                for field, value in (("src", src), ("dst", dst)):
                    late = _outside_error(index, kind, field, value, bases)
                    if late:
                        raise ApplyError(late)
                backup = backup_dir / f"{index:03d}-{src.name}"
                if src.is_dir():
                    shutil.copytree(src, backup)
                else:
                    shutil.copy2(src, backup)
                created = _missing_dirs(dst.parent)
                dst.parent.mkdir(parents=True, exist_ok=True)
                # Recorded ahead of the move: reversed undo restores the source
                # first, then removes the parents it leaves empty.
                for fresh in reversed(created):
                    undo.append(("mkdir", {"path": str(fresh)}))
                undo.append(
                    (
                        "move",
                        {
                            "src": str(src),
                            "dst": str(dst),
                            "backup": str(backup),
                            "symlink": os.readlink(src) if src.is_symlink() else None,
                        },
                    )
                )
                shutil.move(str(src), str(dst))
                applied += 1
            elif kind == "write":
                path = Path(operation["path"])
                late = _outside_error(index, kind, "path", path, bases)
                if late:
                    raise ApplyError(late)
                backup = backup_dir / f"{index:03d}-{path.name}"
                existed = path.exists()
                if existed:
                    shutil.copy2(path, backup)
                # Ahead of the write in undo: reversed undo removes the file, then its empty parents.
                for fresh in reversed(_missing_dirs(path.parent)):
                    undo.append(("mkdir", {"path": str(fresh)}))
                undo.append(("write", {"path": str(path), "backup": str(backup)}))
                if existed or not is_under(path, state_dir):
                    write_text(path, operation["content"])
                else:
                    write_private(path, operation["content"])
                applied += 1
            else:
                raise ApplyError(f"unsupported operation: {kind}")
    except Exception as exc:
        rollback_error: Optional[BaseException] = None
        residual: List[str] = []
        try:
            residual = rollback(undo)
        except BaseException as undo_exc:  # noqa: BLE001 - reported, never hidden
            rollback_error = undo_exc
        if rollback_error is not None:
            # Both the apply and the rollback failed: keep the root cause and
            # name the recovery material instead of swallowing either.
            raise ApplyError(
                f"apply failed ({exc}); rollback also failed ({rollback_error}) — "
                f"backups for manual recovery: {backup_dir}"
            ) from exc
        if residual:
            raise ApplyError(
                f"apply failed and was rolled back: {exc}; "
                f"directories left behind (not empty or in use): {', '.join(residual)}"
            ) from exc
        raise ApplyError(f"apply failed and was rolled back: {exc}") from exc

    pruned = prune_backups(state_dir)
    return {
        "ok": True,
        "dry_run": False,
        "plan": plan_id,
        "errors": [],
        "applied": applied,
        "skipped": skipped,
        "backup": str(backup_dir),
        "pruned_backups": pruned,
        "finished_at": now_iso(),
    }


def rollback(undo: List[Tuple[str, Dict[str, Any]]]) -> List[str]:
    """Reverse applied operations; returns created-directory paths that could
    not be removed (non-empty or busy) so the caller can name them."""
    residual: List[str] = []
    for kind, payload in reversed(undo):
        if kind == "mkdir":
            path = Path(payload["path"])
            if not path.is_dir():
                continue
            try:
                path.rmdir()
            except OSError:
                residual.append(str(path))
        elif kind == "move":
            src = Path(payload["src"])
            dst = Path(payload["dst"])
            backup = Path(payload["backup"])
            if dst.is_symlink():
                dst.unlink()
            elif dst.exists():
                if dst.is_dir():
                    shutil.rmtree(dst)
                else:
                    dst.unlink()
            link_target = payload.get("symlink")
            if link_target is not None:
                # A cross-device move creates the destination link before it
                # removes the source: a failure in between leaves the source link.
                if not (src.is_symlink() and os.readlink(src) == link_target):
                    src.parent.mkdir(parents=True, exist_ok=True)
                    os.symlink(link_target, src)
            elif backup.is_dir():
                shutil.copytree(backup, src, dirs_exist_ok=True)
            elif backup.exists():
                src.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(backup, src)
        elif kind == "write":
            path = Path(payload["path"])
            backup = Path(payload["backup"])
            if backup.exists():
                shutil.copy2(backup, path)
            elif path.exists():
                path.unlink()
    return residual


def _no_roots_error(home: Path) -> ValueError:
    return ValueError(
        f"no workspace roots detected under {home} "
        "(looked for ~/Projects, ~/code, ~/dev, ~/src); "
        "pass --root <path> to declare where your projects live"
    )


def init_home(
    state_dir: Path,
    yes: bool = False,
    dry_run: bool = True,
    home: Optional[Path] = None,
    roots: Optional[List[Path]] = None,
) -> Dict[str, Any]:
    """First run writes the config with the detected or given roots. On an
    already-initialized machine `roots` are added to the configured ones, so
    `init --root` is never a success-shaped no-op; a broken config still refuses.
    A valid config that carries no `roots` yet (written by `hub init`,
    `hub attach` or `zones add`) is completed the same way, keeping its keys."""
    operations = [
        {"kind": "mkdir", "path": str(state_dir)},
        {"kind": "mkdir", "path": str(state_dir / "plans")},
        {"kind": "mkdir", "path": str(state_dir / "backups")},
    ]
    config_path = state_dir / "config.json"
    added: List[Path] = []
    resolved_home = (home or Path.home()).expanduser().resolve()
    if not config_path.exists():
        if roots is None:
            roots = default_roots(resolved_home)
        if not roots:
            raise _no_roots_error(resolved_home)
        config: Dict[str, Any] = {
            "version": 1,
            "roots": [str(root) for root in roots],
            "scan_max_depth": 5,
        }
        added = list(roots)
        operations.append(
            {
                "kind": "write",
                "path": str(config_path),
                "content": json.dumps(
                    config,
                    ensure_ascii=False,
                    indent=2,
                )
                + "\n",
            }
        )
    else:
        try:
            data = load_config(config_path)
            if "roots" in data:
                parse_roots(data["roots"], config_path)
        except ConfigError as exc:
            raise ValueError(
                f"config exists but invalid ({exc}); fix or remove {config_path} "
                "then re-run `guster init --root <path>`"
            ) from exc
        existing = list(data["roots"]) if "roots" in data else []
        if not existing and roots is None:
            roots = default_roots(resolved_home)
        if not existing and not roots:
            raise _no_roots_error(resolved_home)
        known = {str(Path(item).expanduser().resolve()) for item in existing}
        added = [root for root in (roots or []) if str(root.resolve()) not in known]
        if added:
            # Other keys (scan_max_depth, hub, zones) and the spelling of the
            # existing roots survive the merge.
            merged = dict(data)
            merged["roots"] = existing + [str(root) for root in added]
            operations.append(
                {
                    "kind": "write",
                    "path": str(config_path),
                    "content": json.dumps(merged, ensure_ascii=False, indent=2) + "\n",
                }
            )
    plan = {
        "version": 1,
        # Same slug discipline as planner.new_plan_id so a saved init plan can
        # still pass load_plan's id check when re-applied by hand.
        "id": f"init-home-{now_iso().replace(':', '').replace('-', '').replace('+', 'p')}-{unique_suffix()}",
        "created_at": now_iso(),
        "title": "Initialize Guster state home",
        "notes": "Creates the local state directory and default config.",
        "operations": operations,
    }
    result = apply_plan(plan, state_dir, dry_run=dry_run, yes=yes)
    result["added_roots"] = [str(root) for root in added]
    return result
