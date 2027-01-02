"""File-system probes and listings for the scan.

None of them reads a directory it could not look into as absent: given an error
sink, the directory is recorded as a scan error; given none, the OSError
propagates, so no caller can turn it into silence by accident."""

from __future__ import annotations

import errno
import os
import stat
from pathlib import Path
from typing import List, Optional

# How stat says "nothing is there": a missing path or parent, a non-directory
# component, a name too long to exist, a symlink loop.
_ABSENT_ERRNOS = (errno.ENOENT, errno.ENOTDIR, errno.ELOOP, errno.ENAMETOOLONG)


def stat_entry(path: Path) -> Optional[os.stat_result]:
    """os.stat through symlinks; None when nothing is there. Any other failure
    propagates: a directory the process may not search is unknown, never absent."""
    try:
        return os.stat(path)
    except OSError as exc:
        if exc.errno in _ABSENT_ERRNOS:
            return None
        raise


def declared_entry(path: Path, label: str) -> Optional[os.stat_result]:
    """stat_entry for a path the configuration declares. One that cannot be
    checked is refused as unknown, so "does not exist" stays a true sentence."""
    try:
        return stat_entry(path)
    except OSError as exc:
        raise ValueError(f"{label} cannot be checked: {path} ({exc.strerror})") from exc


def record_scan_error(
    errors: Optional[List[str]], directory: os.PathLike, reason: object
) -> None:
    """`<directory>: <reason>`, once per directory: probes, listings and walks
    that meet the same unreadable directory must count it once between them."""
    if errors is None:
        return
    try:
        resolved = str(Path(directory).resolve())
    except OSError:
        resolved = str(directory)
    message = f"{resolved}: {reason}"
    if message not in errors:
        errors.append(message)


def record_walk_error(errors: Optional[List[str]], exc: OSError, root: Optional[os.PathLike] = None) -> None:
    """The form os.walk hands a failed directory in: the walk's own error object."""
    record_scan_error(errors, exc.filename or root, exc.strerror or exc)


def walk_error_path(message: str) -> str:
    return message.rsplit(": ", 1)[0]


def _blocked_directory(path: Path) -> Path:
    """Where a failed lookup was stopped. stat needs search permission on every
    ancestor and none on the path itself, so the nearest ancestor that can be
    stat'ed is the directory the scan could not look into."""
    directory = path.parent
    while True:
        try:
            os.stat(directory)
        except OSError:
            if directory.parent == directory:
                return directory
            directory = directory.parent
        else:
            return directory


def _probed_stat(path: Path, errors: Optional[List[str]]) -> Optional[os.stat_result]:
    try:
        return stat_entry(path)
    except OSError as exc:
        if errors is None:
            raise
        record_scan_error(errors, _blocked_directory(path), exc.strerror or exc)
        return None


def probe_exists(path: Path, errors: Optional[List[str]] = None) -> bool:
    """os.path.exists for the scan: False when nothing is there. A directory the
    scan may not look into is recorded as a scan error instead of being read as
    absence. Without an error sink the OSError propagates: no caller may turn it
    into silence."""
    return _probed_stat(path, errors) is not None


def probe_is_file(path: Path, errors: Optional[List[str]] = None) -> bool:
    info = _probed_stat(path, errors)
    return info is not None and stat.S_ISREG(info.st_mode)


def probe_is_dir(path: Path, errors: Optional[List[str]] = None) -> bool:
    info = _probed_stat(path, errors)
    return info is not None and stat.S_ISDIR(info.st_mode)


def list_dir(path: Path, errors: Optional[List[str]] = None) -> List[Path]:
    """Directory entries sorted by name. A directory that cannot be listed is a
    scan error, never an empty directory; without an error sink the OSError propagates."""
    try:
        return sorted(path.iterdir(), key=lambda item: item.name)
    except OSError as exc:
        if errors is None:
            raise
        record_walk_error(errors, exc, path)
        return []


def probe_listed(path: Path, errors: Optional[List[str]] = None) -> bool:
    """A file a walk has just listed: False when the scan cannot stat it, as it
    must before reading. A directory that is readable but not searchable lists
    its files and refuses every one; that directory is then recorded as a scan
    error. Without an error sink the OSError propagates. A file deleted in the
    meantime is skipped."""
    try:
        os.lstat(path)
    except FileNotFoundError:
        return False
    except OSError as exc:
        if errors is None:
            raise
        record_scan_error(errors, _blocked_directory(path), exc.strerror or exc)
        return False
    return True
