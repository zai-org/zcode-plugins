"""One-time DeepSeek Harness (DSH) MCP setup.

DSH loads MCP servers from ``@deepseek-ai/dsh-mcp-client`` entries in the
profile patch file (``$DSH_HOME/profiles/<profile>/cordis.patch.yml``). This
module appends a marker-delimited patch entry for the local Etch MCP server,
backing up the existing file first. No credentials or memory content are
written to the patch file.

DSH injects the MCP server's own ``instructions`` into the system prompt, so
no AGENTS.md edit is needed.
"""

from __future__ import annotations

import os
import re
import shutil
import sys
import tempfile
from pathlib import Path
from typing import Any

from .errors import EtchError

DSH_BEGIN = "# ETCH-MEMORY:DSH:BEGIN"
DSH_END = "# ETCH-MEMORY:DSH:END"
ENTRY_ID = "mcp-etch"
SERVER_NAME = "etch"

_SERVER_NAME_RE = re.compile(
    r"^\s*serverName:\s*(['\"]?)etch\1\s*(?:#.*)?$", re.MULTILINE
)
_ENTRY_ID_RE = re.compile(r"^\s*-\s*id:\s*['\"]?mcp-etch['\"]?\s*(?:#.*)?$", re.MULTILINE)


def _default_home() -> Path:
    raw = os.environ.get("DSH_HOME", "").strip()
    return Path(raw).expanduser() if raw else Path.home() / ".dsh"


def _default_patch_path(profile: str) -> Path:
    return _default_home() / "profiles" / profile / "cordis.patch.yml"


def _atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _sq(value: str) -> str:
    """Render a YAML single-quoted scalar (backslashes stay literal)."""
    return "'" + value.replace("'", "''") + "'"


def _patch_block(python: str) -> str:
    return "\n".join(
        [
            DSH_BEGIN,
            "- insert:",
            f"    - id: {ENTRY_ID}",
            "      name: '@deepseek-ai/dsh-mcp-client'",
            "      config:",
            f"        serverName: {_sq(SERVER_NAME)}",
            "        transport: stdio",
            f"        command: {_sq(python)}",
            "        args: ['-m', 'etch', 'mcp']",
            "        env:",
            "          ETCH_HOST_APP: 'dsh'",
            "          PYTHONUTF8: '1'",
            "          PYTHONIOENCODING: 'utf-8'",
            DSH_END,
        ]
    )


def _strip_block(text: str) -> tuple[str, str | None]:
    """Return (text without Etch block, original block or None)."""
    has_begin = DSH_BEGIN in text
    has_end = DSH_END in text
    if not has_begin and not has_end:
        return text, None
    if not has_begin or not has_end:
        raise EtchError(
            "DSH patch has incomplete Etch markers (ETCH-MEMORY:DSH:BEGIN/END)."
        )
    start = text.index(DSH_BEGIN)
    end = text.index(DSH_END)
    if end < start or text.count(DSH_BEGIN) != 1 or text.count(DSH_END) != 1:
        raise EtchError(
            "DSH patch has malformed Etch markers (ETCH-MEMORY:DSH:BEGIN/END)."
        )
    after_end = end + len(DSH_END)
    block = text[start:after_end]
    before = text[:start].rstrip()
    after = text[after_end:].lstrip("\r\n")
    if before and after:
        remaining = before + "\n\n" + after
    elif before:
        remaining = before + "\n"
    elif after:
        remaining = after
    else:
        remaining = ""
    return remaining, block


def _normalize_empty_sequence(text: str) -> str:
    """Drop a bare ``[]`` document placeholder so a YAML sequence can be added."""
    lines = text.splitlines()
    content = [line for line in lines if line.strip() and not line.lstrip().startswith("#")]
    if content == ["[]"]:
        kept = [line for line in lines if line.strip() != "[]"]
        return ("\n".join(kept).rstrip() + "\n") if any(line.strip() for line in kept) else ""
    return text


def _append_block(text: str, block: str) -> str:
    base = text.rstrip()
    if not base:
        return block + "\n"
    return base + "\n\n" + block + "\n"


def connect_dsh(
    *, profile: str = "desktop", patch_path: Path | str | None = None
) -> dict[str, Any]:
    patch = (
        Path(patch_path)
        if patch_path is not None
        else _default_patch_path(profile)
    )
    existed = patch.exists()
    original: str | None = None
    if existed:
        try:
            original = patch.read_text(encoding="utf-8")
        except OSError as exc:
            raise EtchError(f"DSH patch could not be read: {patch}") from exc

    python = str(Path(sys.executable).resolve())
    block = _patch_block(python)
    text = original or ""
    text, existing_block = _strip_block(text)
    if existing_block is None:
        if _SERVER_NAME_RE.search(text):
            raise EtchError(
                f"DSH patch already configures MCP serverName 'etch' without Etch "
                f"markers: {patch}. Remove that entry first."
            )
        if _ENTRY_ID_RE.search(text):
            raise EtchError(
                f"DSH patch already uses entry id '{ENTRY_ID}' without Etch markers: "
                f"{patch}. Remove that entry first."
            )
    text = _normalize_empty_sequence(text)
    updated = _append_block(text, block)
    changed = updated != (original or "")
    if changed:
        if existed and original is not None:
            shutil.copyfile(patch, patch.with_name(patch.name + ".etch-backup"))
        _atomic_write(patch, updated)
    return {
        "ok": True,
        "patchPath": str(patch),
        "profile": profile,
        "patchChanged": changed,
        "created": not existed,
        "entryId": ENTRY_ID,
        "serverName": SERVER_NAME,
        "command": python,
    }


def disconnect_dsh(
    *, profile: str = "desktop", patch_path: Path | str | None = None
) -> dict[str, Any]:
    patch = (
        Path(patch_path)
        if patch_path is not None
        else _default_patch_path(profile)
    )
    if not patch.exists():
        return {
            "ok": True,
            "patchPath": str(patch),
            "profile": profile,
            "patchChanged": False,
            "removedServerName": SERVER_NAME,
        }
    try:
        original = patch.read_text(encoding="utf-8")
    except OSError as exc:
        raise EtchError(f"DSH patch could not be read: {patch}") from exc
    remaining, block = _strip_block(original)
    if block is None:
        return {
            "ok": True,
            "patchPath": str(patch),
            "profile": profile,
            "patchChanged": False,
            "removedServerName": SERVER_NAME,
        }
    if not remaining.strip():
        updated = "[]\n"
    else:
        updated = remaining
    changed = updated != original
    if changed:
        shutil.copyfile(patch, patch.with_name(patch.name + ".etch-backup"))
        _atomic_write(patch, updated)
    return {
        "ok": True,
        "patchPath": str(patch),
        "profile": profile,
        "patchChanged": changed,
        "removedServerName": SERVER_NAME,
    }
