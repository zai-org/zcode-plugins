"""Markdown pointer extraction, naked-pointer detection, index checks and resolution."""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import List, Optional, Sequence, Tuple

from .fs_git import is_git_root
from .yaml_lite import strip_frontmatter


POINTER_SUFFIXES = {
    ".md",
    ".json",
    ".yaml",
    ".yml",
    ".toml",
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
    ".sql",
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".svg",
    ".mp4",
    ".mov",
    ".jsonl",
    ".csv",
}

NAKED_POINTER_TOKEN_RE = re.compile(
    r"(?<![A-Za-z0-9_.:/`~@-])(?:~/|\.{1,2}/|/)?(?:[A-Za-z0-9_.-]+/)+[A-Za-z0-9_.-]+"
)

_KNOWN_ABS_ROOTS = (
    "/Users/",
    "/home/",
    "/tmp/",
    "/Applications/",
    "/System/",
    "/opt/",
    "/usr/",
    "/var/",
    "/etc/",
    "/private/",
    "/Volumes/",
)


def is_indexed(name: str, index_text: str, rel_path: Optional[str] = None) -> bool:
    """An index row naming the file (or its subzone-relative path when given).

    When `rel_path` (e.g. `projects/a.md`) is supplied and the index uses paths
    with slashes, a match on a different subzone (`general/a.md`) does not count.
    Markdown link targets tolerate `#anchor` and optional `"title"` suffixes.
    """
    if rel_path:
        norm_rel = rel_path.replace("\\", "/").lstrip("./")
        if f"`{norm_rel}`" in index_text or f"/{norm_rel}`" in index_text:
            return True
        if re.search(
            rf"\((?:[^)\s]*?/)?{re.escape(norm_rel)}(?:[#?][^)\s]*)?(?:\s+[\"'][^\"']*[\"'])?\)",
            index_text,
        ):
            return True
        if "/" in norm_rel:
            # Bare filename matches only if the index doesn't prefix a different directory.
            if f"`{name}`" in index_text:
                return True
            if re.search(
                rf"\({re.escape(name)}(?:[#?][^)\s]*)?(?:\s+[\"'][^\"']*[\"'])?\)",
                index_text,
            ):
                return True
            stem = Path(name).stem
            if f"`{stem}`" in index_text:
                return True
            return re.search(rf"^\|\s*{re.escape(stem)}\s*\|", index_text, re.MULTILINE) is not None

    if f"`{name}`" in index_text or f"/{name}`" in index_text:
        return True
    stem = Path(name).stem
    if f"`{stem}`" in index_text:
        return True
    if re.search(
        rf"\((?:[^)\s]*?/)?{re.escape(name)}(?:[#?][^)\s]*)?(?:\s+[\"'][^\"']*[\"'])?\)",
        index_text,
    ):
        return True
    return re.search(rf"^\|\s*{re.escape(stem)}\s*\|", index_text, re.MULTILINE) is not None


def _line_at(text: str, offset: int) -> str:
    start = text.rfind("\n", 0, offset) + 1
    end = text.find("\n", offset)
    return text[start : end if end != -1 else len(text)]


def _is_remote_command(line: str) -> bool:
    if re.search(r"\bssh\s+(?:-[\w-]+\s+)*[A-Za-z0-9._-]+", line):
        return True
    return re.search(r"\b(?:scp|rsync)\b[^\n]*?[A-Za-z0-9._-]+:~/", line) is not None


def _is_placeholder(pointer: str) -> bool:
    if any(token in pointer for token in ("<", ">", "*", "{", "}", "$", "|")):
        return True
    return re.search(r"(?:N{2,}|Y{4}|X{3,}|x{3,}|0[xX][-_/])", pointer) is not None


_HOST_QUALIFIED_POINTER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]+:(?:/(?!\/)|~/)")


def is_host_qualified_pointer(candidate: str) -> bool:
    return _HOST_QUALIFIED_POINTER_RE.match(candidate) is not None


def _looks_like_pointer(candidate: str) -> bool:
    if not candidate or _is_placeholder(candidate):
        return False
    if any(char.isspace() for char in candidate):
        return False
    if candidate.startswith(("http://", "https://", "mailto:", "tel:", "#", "...")):
        return False
    if is_host_qualified_pointer(candidate):
        return True
    suffix = Path(candidate).suffix.lower()
    if candidate.startswith("~/") or candidate.startswith(("./", "../")):
        return True
    if candidate.startswith("/"):
        return candidate.startswith(_KNOWN_ABS_ROOTS)
    if candidate.endswith("/"):
        return True
    return "/" in candidate and suffix in POINTER_SUFFIXES


def _strip_pointer(pointer: str) -> str:
    pointer = pointer.strip()
    if pointer.startswith("<") and ">" in pointer:
        pointer = pointer[1 : pointer.index(">")]
    pointer = pointer.split(" ", 1)[0]
    if pointer.startswith("file://"):
        pointer = pointer[7:]
    pointer = re.sub(r":\d+(?::\d+)?$", "", pointer)
    return pointer


_HISTORICAL_RETIRED_RE = re.compile(
    r"(?:已删|已移除|已废弃|已退役|removed|deleted|retired|deprecated)", re.IGNORECASE
)
_GENERIC_AGENTS_CONVENTION_RE = re.compile(r"^\.agents/[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]*)*$")


def _is_generic_project_agents_convention(
    cleaned: str, base_file: Path, hub: Optional[Path]
) -> bool:
    if not _GENERIC_AGENTS_CONVENTION_RE.match(cleaned):
        return False
    if base_file.name not in {"AGENTS.md", "CLAUDE.md", "README.md"}:
        return False
    if hub is not None:
        try:
            if base_file.parent.resolve() == hub.expanduser().resolve():
                return True
        except OSError:
            pass
    return not os.path.isdir(base_file.parent / ".agents")


def _is_historical_prose(line: str, candidate: str) -> bool:
    idx = line.find(candidate)
    if idx < 0:
        return False
    window = line[max(0, idx - 24) : min(len(line), idx + len(candidate) + 28)]
    if _HISTORICAL_RETIRED_RE.search(window):
        return True
    before = line[max(0, idx - 12) : idx]
    return bool(re.search(r"(?:原|旧|formerly|previously)\s*[`'\"]*$", before, re.IGNORECASE))


def extract_pointers(text: str) -> List[str]:
    text = strip_frontmatter(text)
    text = re.sub(r"```.*?```", "", text, flags=re.DOTALL)
    pointers: List[str] = []

    def add(candidate: str) -> None:
        if _looks_like_pointer(candidate) and candidate not in pointers:
            pointers.append(candidate)

    for match in re.finditer(r"\[[^\]]*\]\(([^)]+)\)", text):
        add(match.group(1).strip())
    for match in re.finditer(r"`([^`\n]+)`", text):
        candidate = match.group(1).strip()
        line = _line_at(text, match.start())
        if candidate.startswith("~/") and _is_remote_command(line):
            continue
        if candidate.endswith("/") and _is_historical_prose(line, candidate):
            continue
        add(candidate)
    return pointers


def extract_naked_pointers(text: str) -> List[str]:
    text = strip_frontmatter(text)
    residual = re.sub(r"```.*?```", "", text, flags=re.DOTALL)
    residual = re.sub(r"\[[^\]]*\]\([^)]+\)", "", residual)
    residual = re.sub(r"`[^`\n]+`", "", residual)
    found: List[str] = []
    for match in NAKED_POINTER_TOKEN_RE.finditer(residual):
        token = match.group(0).rstrip(".,;:!?\"')")
        if not token or token in found or _is_placeholder(token):
            continue
        if token.startswith(("http://", "https://", "mailto:", "tel:", "#")):
            continue
        if token.startswith(("/tmp/", "/private/tmp/", "/var/folders/")):
            continue
        if Path(token).suffix.lower() not in POINTER_SUFFIXES:
            continue
        found.append(token)
    return found


def find_repo_root(start: Path) -> Optional[Path]:
    cursor = start
    for _ in range(8):
        if is_git_root(cursor):
            return cursor
        if cursor.parent == cursor:
            return None
        cursor = cursor.parent
    return None


def resolve_pointer_status(
    pointer: str,
    base_file: Path,
    hub: Optional[Path] = None,
    home: Optional[Path] = None,
    config_roots: Optional[Sequence[Path]] = None,
) -> Tuple[Optional[Path], bool]:
    """Resolve `pointer` and flag bare relative paths whose first segment is
    absent from every anchor (`(None, True)` = unverified bare relative path).
    A host-qualified path (`remote-host:/path`, `build-box:~/path`) names
    another machine and is unverified, never a broken local pointer."""
    if not pointer or _is_placeholder(pointer):
        return None, False
    cleaned = _strip_pointer(pointer)
    lowered = cleaned.lower()
    if lowered.startswith(("http://", "https://", "mailto:", "tel:", "#")) or not cleaned:
        return None, False
    if is_host_qualified_pointer(cleaned):
        return None, True
    expanded = Path(os.path.expanduser(cleaned))
    if expanded.is_absolute():
        if str(expanded).startswith(("/tmp/", "/private/tmp/", "/var/folders/")):
            return None, False
        return expanded, False
    if cleaned.startswith(("./", "../")):
        return (base_file.parent / expanded).resolve(), False
    if _is_generic_project_agents_convention(cleaned, base_file, hub):
        return None, False
    anchor = cleaned.split("/", 1)[0]
    anchors: List[Path] = [base_file.parent]
    repo_root = find_repo_root(base_file.parent)
    if repo_root is not None and repo_root != base_file.parent:
        anchors.append(repo_root)
    if hub is not None:
        anchors.append(hub)
    if home is not None:
        anchors.append(home)
    if config_roots:
        anchors.extend(config_roots)
    if not any(os.path.exists(root / anchor) for root in anchors):
        return None, True
    candidates: List[Path] = [(root / expanded).resolve() for root in anchors]
    for candidate in candidates:
        if os.path.exists(candidate):
            return candidate, False
    return candidates[0], False


def resolve_pointer(
    pointer: str,
    base_file: Path,
    hub: Optional[Path] = None,
    home: Optional[Path] = None,
    config_roots: Optional[Sequence[Path]] = None,
) -> Optional[Path]:
    resolved, _ = resolve_pointer_status(pointer, base_file, hub, home, config_roots)
    return resolved
