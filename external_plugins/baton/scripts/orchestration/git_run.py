"""The single git subprocess wrapper shared by every orchestration module."""

from __future__ import annotations

import subprocess
from pathlib import Path

#: Prepended to the git calls whose output is parsed as paths: git C-quotes a
#: path outside ASCII as octal escapes unless core.quotePath is off. Such
#: output is split on "\n" only: str.splitlines() also splits a path on U+2028.
UNQUOTED_PATHS = ("-c", "core.quotePath=false")


def run_git(
    args: list[str],
    *,
    cwd: str | Path,
    error: type[Exception],
    timeout: int = 30,
    check: bool = True,
) -> subprocess.CompletedProcess:
    """Run ``git <args>`` in ``cwd`` and raise ``error`` on failure.

    ``error`` is the caller's exception type (``WorktreeError``,
    ``ReceiptError``), so each module keeps its own failure surface while
    sharing one implementation. A process that cannot be spawned — git
    missing, ``cwd`` not a directory, any other OS error — and a timeout
    always raise; a non-zero exit raises only when ``check`` is set (tolerant
    callers inspect ``returncode`` themselves).

    Output is decoded as UTF-8 whatever the process locale: git prints a
    path as it is stored, and under a non-UTF-8 locale the locale decode
    either crashed the read or garbled the name. A byte that is not UTF-8
    (a file name in some other encoding) shows as ``\\xNN`` instead.
    """
    try:
        result = subprocess.run(
            ["git", *args],
            cwd=str(cwd),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="backslashreplace",
            timeout=timeout,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise error(f"git {' '.join(args)} failed: {exc}") from exc
    if check and result.returncode != 0:
        detail = (result.stderr or "").strip() or (result.stdout or "").strip()
        raise error(
            f"git {' '.join(args)} failed (exit {result.returncode}): "
            f"{detail or 'no output'}"
        )
    return result


__all__ = ["UNQUOTED_PATHS", "run_git"]
