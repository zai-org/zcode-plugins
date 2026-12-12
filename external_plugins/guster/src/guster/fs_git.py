"""File I/O, atomic writes, locking, filesystem walks and git queries."""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
import re
import stat
import subprocess
import tempfile
import time
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, Iterator, List, Optional, Sequence, Set, Tuple

from .probe import list_dir, probe_exists, probe_is_dir, probe_listed, record_walk_error, stat_entry

try:
    import fcntl
except ImportError:  # pragma: no cover - non-POSIX hosts
    fcntl = None  # type: ignore[assignment]


EXCLUDE_DIRS = {
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    "build",
    "dist",
    "out",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".next",
    ".nuxt",
    ".venv",
    "venv",
    "target",
    ".idea",
    ".vscode",
}

TEXT_SUFFIXES = {
    ".md",
    ".markdown",
    ".txt",
    ".json",
    ".yaml",
    ".yml",
    ".toml",
    ".ini",
    ".cfg",
    ".conf",
    ".sh",
    ".bash",
    ".zsh",
    ".py",
    ".js",
    ".mjs",
    ".ts",
    ".tsx",
    ".jsx",
    ".go",
    ".java",
    ".kt",
    ".rs",
    ".rb",
    ".php",
    ".sql",
}

CREDENTIAL_KEY_WORDS = (
    "password",
    "passwd",
    "pwd",
    "token",
    "secret",
    "apikey",
    "accesskey",
    "privatekey",
    "authorization",
    "credential",
    "bearer",
)

GIT_NOT_FOUND = "git is not installed or not on PATH"


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def today_iso() -> str:
    return datetime.now().astimezone().date().isoformat()


def read_text(path: Path, limit: Optional[int] = None) -> str:
    if limit is None:
        try:
            return path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            return ""
    try:
        with path.open("r", encoding="utf-8", errors="replace") as handle:
            return handle.read(limit)
    except OSError:
        return ""


def _replace_atomically(path: Path, text: str, mode: Optional[int]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if mode is None:
        try:
            mode = stat.S_IMODE(os.stat(path).st_mode)
        except OSError:
            umask = os.umask(0)
            os.umask(umask)
            mode = 0o666 & ~umask
    fd, tmp_name = tempfile.mkstemp(
        dir=str(path.parent), prefix=f".{path.name}.", suffix=".tmp"
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
        os.chmod(tmp_name, mode)
        os.replace(tmp_name, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp_name)
        raise


def write_text(path: Path, text: str) -> None:
    _replace_atomically(path, text, None)


def write_private(path: Path, text: str) -> None:
    _replace_atomically(path, text, 0o600)


@contextmanager
def state_lock(state_dir: Path) -> Iterator[None]:
    state_dir.mkdir(parents=True, exist_ok=True)
    handle = (state_dir / ".lock").open("w")
    try:
        if fcntl is not None:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        yield
    finally:
        handle.close()


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_text(text: str) -> str:
    return sha256_bytes(text.encode("utf-8"))


def sha256_file(path: Path) -> str:
    try:
        return sha256_bytes(path.read_bytes())
    except OSError:
        return ""


def is_under(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except (OSError, ValueError):
        return False


def relative(path: Path, base: Path) -> str:
    try:
        return str(path.resolve().relative_to(base.resolve()))
    except (OSError, ValueError):
        return str(path)


def slugify(value: str) -> str:
    value = value.strip().lower()
    value = re.sub(r"[^a-z0-9._-]+", "-", value)
    value = re.sub(r"-{2,}", "-", value).strip("-")
    return value or "item"


def unique_suffix(length: int = 3) -> str:
    return os.urandom(length).hex()


def human_bytes(value: int) -> str:
    if value < 1024:
        return f"{value} B"
    if value < 1024 * 1024:
        return f"{value / 1024:.1f} KB"
    return f"{value / (1024 * 1024):.1f} MB"


def json_dumps(data: Any, pretty: bool = True) -> str:
    return json.dumps(data, ensure_ascii=False, indent=2 if pretty else None, sort_keys=False)


def load_json_strict(path: Path) -> Tuple[Any, Optional[str]]:
    try:
        raw = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return None, None
    except (OSError, UnicodeDecodeError) as exc:
        return None, str(exc)
    try:
        return json.loads(raw), None
    except ValueError as exc:
        return None, str(exc)


def save_json(path: Path, data: Any) -> None:
    write_private(path, json_dumps(data) + "\n")


def is_credential_key(name: str) -> bool:
    normalized = re.sub(r"[^a-z0-9]", "", name.lower())
    return any(word in normalized for word in CREDENTIAL_KEY_WORDS)


def first_heading(text: str, fallback: str = "") -> str:
    for line in text.splitlines():
        if line.startswith("# "):
            return line[2:].strip()
    return fallback


def iter_files(
    root: Path,
    suffixes: Optional[Set[str]] = None,
    max_depth: Optional[int] = None,
    skip_dirs: Optional[Set[str]] = None,
    errors: Optional[List[str]] = None,
    prune: Optional[Callable[[Path], bool]] = None,
) -> Iterator[Path]:
    if not probe_exists(root, errors):
        return
    skip = EXCLUDE_DIRS if skip_dirs is None else skip_dirs
    root = root.resolve()
    for current, dirs, files in os.walk(root, onerror=lambda exc: record_walk_error(errors, exc, root)):
        current_path = Path(current)
        depth = len(current_path.relative_to(root).parts)
        if max_depth is not None and depth >= max_depth:
            dirs[:] = []
        dirs[:] = sorted(d for d in dirs if d not in skip and not (prune and prune(current_path / d)))
        for name in sorted(files):
            path = current_path / name
            if suffixes is not None and path.suffix.lower() not in suffixes:
                continue
            if not probe_listed(path, errors):
                continue
            yield path


HUB_NON_PROJECT_DIRS = {
    "knowledge",
    "register",
    "archive",
    "reports",
    "output",
    "handoff",
    "tmp",
    "generated-images",
    "generated-videos",
}


def is_git_root(path: Path) -> bool:
    return os.path.exists(path / ".git")


def find_git_roots(
    roots: Sequence[Path],
    max_depth: int = 5,
    errors: Optional[List[str]] = None,
    descend_roots: Optional[Set[Path]] = None,
    allow_nested_under_descend: bool = False,
) -> List[Path]:
    found: List[Path] = []
    seen: Set[str] = set()
    descend_resolved: Set[str] = set()
    for item in descend_roots or ():
        try:
            descend_resolved.add(str(item.resolve()))
        except OSError:
            continue

    def visit(path: Path, depth: int, inside_descend: bool) -> None:
        try:
            resolved = str(path.resolve())
        except OSError:
            return
        if resolved in seen:
            return
        seen.add(resolved)
        if not probe_is_dir(path, errors):
            return
        is_repo = probe_exists(path / ".git", errors)
        is_descend_hub = resolved in descend_resolved
        if is_repo:
            found.append(path)
            if not is_descend_hub and not (allow_nested_under_descend and inside_descend):
                return
        if depth >= max_depth:
            return
        next_inside = inside_descend or is_descend_hub
        for entry in list_dir(path, errors):
            if entry.name in EXCLUDE_DIRS or entry.name.startswith("."):
                continue
            if is_repo and is_descend_hub and entry.name in HUB_NON_PROJECT_DIRS:
                continue
            if probe_is_dir(entry, errors):
                visit(entry, depth + 1, next_inside)

    for root in roots:
        visit(root, 0, False)
    return sorted(found, key=lambda item: str(item))


def _run_git(root: Path, args: Sequence[str], timeout: int) -> Tuple[Optional[bytes], Optional[str], str]:
    try:
        result = subprocess.run(
            ["git", "-C", str(root), *args],
            check=False,
            capture_output=True,
            timeout=timeout,
        )
    except FileNotFoundError:
        return None, GIT_NOT_FOUND, ""
    except subprocess.TimeoutExpired:
        return None, f"timed out after {timeout} seconds", ""
    except OSError as exc:
        return None, f"could not be started: {exc}", ""
    stderr = result.stderr.decode("utf-8", errors="replace")
    if result.returncode != 0:
        detail = stderr.strip().splitlines()[0].strip() if stderr.strip() else ""
        return None, f"exited with status {result.returncode}" + (f": {detail[:200]}" if detail else ""), stderr
    return result.stdout, None, stderr


def has_git_dir(root: Path) -> bool:
    return stat_entry(root / ".git") is not None


def git_tracked(root: Path) -> Tuple[Optional[Set[str]], Optional[str]]:
    try:
        repository = has_git_dir(root)
    except OSError as exc:
        return None, f"cannot tell whether it is a git repository: {exc.strerror}"
    if not repository:
        return set(), None
    output, error, _ = _run_git(root, ["ls-files", "-z"], timeout=10)
    if output is None:
        return None, error
    tracked: Set[str] = set()
    for raw in output.split(b"\x00"):
        if not raw:
            continue
        tracked.add(raw.decode("utf-8", errors="replace"))
    return tracked, None


def git_last_commit_dates(root: Path) -> Tuple[Optional[Dict[str, str]], Optional[str]]:
    try:
        repository = has_git_dir(root)
    except OSError as exc:
        return None, f"cannot tell whether it is a git repository: {exc.strerror}"
    if not repository:
        return {}, None
    output, error, stderr = _run_git(
        root, ["log", "--format=%x00%cI", "--name-only"], timeout=30
    )
    if error is not None:
        if "does not have any commits yet" in stderr:
            return {}, None
        return None, error
    dates: Dict[str, str] = {}
    current = ""
    for line in output.decode("utf-8", errors="replace").splitlines():
        if line.startswith("\x00"):
            current = line[1:].strip()
            continue
        rel = line.strip()
        if not rel or not current:
            continue
        dates.setdefault(rel, current)
    return dates, None


def age_days(path: Path) -> Optional[float]:
    try:
        return max(0.0, (time.time() - path.stat().st_mtime) / 86400.0)
    except OSError:
        return None


def parse_date(value: str) -> Optional[datetime]:
    value = (value or "").strip()
    if not value:
        return None
    for fmt in ("%Y-%m-%d", "%Y/%m/%d", "%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(value, fmt)
        except ValueError:
            continue
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None
