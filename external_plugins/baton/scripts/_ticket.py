"""OpenSpec tasks.md parsing — the ticket source of baton.

The plan face is an OpenSpec change: ``openspec/changes/<change-id>/`` with
``proposal.md`` (why/what) and ``tasks.md`` (the task checklist). baton maps:

    change  →  feature   (``openspec/changes/<change-id>``)
    task    →  ticket    (``- [ ] 1.2 description`` in tasks.md)

Mapping rules (authoritative source: docs/ticket-format.md):

- ``## N. Section title`` starts section N; the next top-level heading (``#``
  or ``##``) that is not a numbered section ends it.
- ``- [ ] N.M text`` / ``- [x] N.M text`` is task N.M (bullet ``-``/``*``/``+``,
  checkbox ``[ ]``/``[x]``/``[X]`` all tolerated).
- A checkbox with a task id but no text (``- [ ] 1.2``) is a validation error
  naming the line — never a silently dropped ticket. So are a top-level
  checkbox without an id and an indented checkbox that carries one: both used
  to vanish.
- Lines inside a fenced code block (````` ``` `````) are not tasks; example
  checkboxes in docs stay examples.
- Ticket num = ``N * 100 + M`` (1.2 → 102, 3.4 → 304); reversible for display.
- Status: unchecked → ``ready``; checked → ``resolved``. No draft state —
  an unapproved change simply is not run.
- DAG: section-ordered. Task N.M is blocked by every task in sections that
  appear before it in the file; tasks within one section are independent
  (parallel frontier). Sections are phases in real-world tasks.md files, so
  file order is the safe dependency order.
- ``check_task`` flips ``[ ]`` → ``[x]`` for one task (the resolved
  write-back) and ``uncheck_task`` flips it back; both find the task through
  the same line scan as ``parse_tasks_md``, so they touch exactly the line the
  parser reads as that task and refuse a file the parser refuses. There is no
  in-progress projection — the durable store owns live attempt state.
"""

from __future__ import annotations

import os
import re
import uuid
from dataclasses import dataclass, field
from pathlib import Path

_SECTION_RE = re.compile(r"^##\s+(\d+)\s*[.\u3002]?\s*(.*?)\s*$")
#: Any other level-1 or level-2 heading: it closes the numbered section, so
#: checkboxes under it are not tickets (deeper headings belong to the section).
_TOP_HEADING_RE = re.compile(r"^#{1,2}(?!#)\s")
_TASK_RE = re.compile(r"^[-*+]\s*\[\s*([ xX])\s*\]\s+(\d+)\.(\d+)\s+(.+?)\s*$")
_TASK_NO_TEXT_RE = re.compile(r"^[-*+]\s*\[\s*[ xX]\s*\]\s+\d+\.\d+\s*$")
_CHECKBOX_RE = re.compile(r"^[-*+]\s*\[\s*[ xX]\s*\]")
_INDENTED_TASK_RE = re.compile(r"^\s+[-*+]\s*\[\s*[ xX]\s*\]\s+(\d+\.\d+)\s+\S")
_FENCE_RE = re.compile(r"^\s*```")
_CHANGE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")


def validate_change_id(change_id: str) -> str:
    """Return ``change_id`` when it is one safe path segment.

    A change id names both ``openspec/changes/<id>/`` and the runtime
    directory ``.dsh/baton/<id>/``. Anything that can traverse out of those
    roots (empty, ``.``, ``..``, separators) is rejected instead of being
    silently rewritten.
    """
    if not isinstance(change_id, str) or not change_id:
        raise ValueError("change id must be a non-empty string")
    if change_id in {".", ".."} or "/" in change_id or "\\" in change_id:
        raise ValueError(f"change id must be one path segment, got {change_id!r}")
    if not _CHANGE_ID_RE.match(change_id) or change_id.endswith("."):
        raise ValueError(
            "change id must match [A-Za-z0-9][A-Za-z0-9._-]* and not end with '.', "
            f"got {change_id!r}"
        )
    return change_id


@dataclass
class Ticket:
    """One OpenSpec task, parsed from tasks.md.

    Attributes:
        num: ticket number (N*100+M from task id N.M; authoritative source).
        title: the task text (with the N.M id stripped).
        what_to_build: same as title — the task text is the deliverable.
        blocked_by: nums of all tasks in earlier sections.
        status: ready (unchecked) / resolved (checked).
        criteria: single criterion — the task text itself.
        file_path: path to tasks.md (used for write-back).
        section: title of the section the task lives in.
    """

    num: int
    title: str
    what_to_build: str = ""
    blocked_by: list[int] = field(default_factory=list)
    status: str = "ready"
    criteria: list[tuple[bool, str]] = field(default_factory=list)
    file_path: str = ""
    section: str = ""

    @property
    def task_id(self) -> str:
        """Display id ``N.M`` reconstructed from num."""
        return f"{self.num // 100}.{self.num % 100}"


def task_num(section: int, item: int) -> int:
    """Composite ticket number for task ``section.item``."""
    if not 1 <= section <= 99 or not 1 <= item <= 99:
        raise ValueError(f"task id {section}.{item} out of supported range")
    return section * 100 + item


class TasksMarkdownError(ValueError):
    """tasks.md is missing or malformed."""


def _not_utf8(path: Path, exc: UnicodeDecodeError) -> TasksMarkdownError:
    return TasksMarkdownError(f"{path} is not UTF-8 encoded ({exc}); save it as UTF-8")


@dataclass(frozen=True)
class _TaskLine:
    """One task line of a scanned tasks.md."""

    lineno: int
    #: Offset of the checkbox state character in the scanned text.
    state_at: int
    section: int
    item: int
    done: bool
    text: str

    @property
    def num(self) -> int:
        return task_num(self.section, self.item)


@dataclass(frozen=True)
class _Scan:
    """What one pass over a tasks.md found: section titles in file order and
    every task line with the position of its checkbox."""

    section_titles: dict[int, str]
    section_order: list[int]
    tasks: list[_TaskLine]


def _read(path: Path) -> str:
    """tasks.md as text, a byte-order mark and the file's line endings kept."""
    try:
        with open(path, encoding="utf-8", newline="") as handle:
            return handle.read()
    except UnicodeDecodeError as exc:
        raise _not_utf8(path, exc) from exc


def _require_file(path: Path) -> None:
    if not path.is_file():
        raise TasksMarkdownError(
            f"OpenSpec tasks.md not found: {path} — a change needs "
            f"openspec/changes/<id>/proposal.md + tasks.md before baton can run it"
        )


def _scan(text: str, path: Path) -> _Scan:
    """Classify every line of ``text`` the way tasks.md is parsed.

    One scan serves the parser and both write-backs, so a flip lands on the one
    line the parser reads as the task — never on an example inside a fenced
    block or a checkbox outside any section — and a file the parser refuses is
    refused by the flip too. A leading byte-order mark is skipped here, as the
    parser always has, but ``state_at`` still counts from the very start of
    ``text``.
    """
    bom = len(text) - len(text.removeprefix("\ufeff"))
    lines = text[bom:].splitlines()
    starts: list[int] = []
    offset = bom
    for kept in text[bom:].splitlines(keepends=True):
        starts.append(offset)
        offset += len(kept)

    section_titles: dict[int, str] = {}  # section no → title (file order kept below)
    section_order: list[int] = []
    tasks: list[_TaskLine] = []
    seen_nums: set[int] = set()
    current_section: int | None = None
    in_fence = False

    for lineno, raw in enumerate(lines, start=1):
        if _FENCE_RE.match(raw):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        section_match = _SECTION_RE.match(raw)
        if section_match:
            current_section = int(section_match.group(1))
            if current_section not in section_titles:
                section_order.append(current_section)
                section_titles[current_section] = section_match.group(2)
            continue
        if _TOP_HEADING_RE.match(raw):
            current_section = None
            continue
        if current_section is None:
            continue
        if _TASK_NO_TEXT_RE.match(raw):
            raise TasksMarkdownError(
                f"task on line {lineno} of {path} has no description text: "
                f"{raw.strip()!r}"
            )
        task_match = _TASK_RE.match(raw)
        if task_match:
            done = task_match.group(1).lower() == "x"
            sec, item = int(task_match.group(2)), int(task_match.group(3))
            if sec != current_section:
                raise TasksMarkdownError(
                    f"task {sec}.{item} is listed under section {current_section} in {path}"
                )
            try:
                num = task_num(sec, item)
            except ValueError as exc:
                raise TasksMarkdownError(f"{path}: {exc}") from exc
            if num in seen_nums:
                raise TasksMarkdownError(f"duplicate task id {sec}.{item} in {path}")
            seen_nums.add(num)
            tasks.append(
                _TaskLine(
                    lineno=lineno,
                    state_at=starts[lineno - 1] + task_match.start(1),
                    section=sec,
                    item=item,
                    done=done,
                    text=task_match.group(4),
                )
            )
            continue
        # Neither shape below is a ticket, and neither may be dropped without
        # a word: an unnumbered top-level checkbox reads as work to do, and an
        # indented N.M line looks exactly like a task that never ran.
        if _CHECKBOX_RE.match(raw):
            raise TasksMarkdownError(
                f"checkbox on line {lineno} of {path} has no task id: "
                f"{raw.strip()!r} — every top-level checkbox in a section is a "
                "ticket and needs an N.M id (indent it to make it a sub-step)"
            )
        indented = _INDENTED_TASK_RE.match(raw)
        if indented:
            raise TasksMarkdownError(
                f"task {indented.group(1)} on line {lineno} of {path} is indented: "
                f"{raw.strip()!r} — tasks must start at column 0 "
                "(drop the id to make it a sub-step)"
            )

    return _Scan(section_titles, section_order, tasks)


def parse_tasks_md(path: str | Path) -> list[Ticket]:
    """Parse an OpenSpec ``tasks.md`` into tickets, ordered by num.

    Raises:
        TasksMarkdownError: file missing, no sections/tasks, duplicate or
            misfiled task ids, a task id with no text, a top-level checkbox
            without an id, an indented checkbox that carries one.
    """
    path = Path(path)
    _require_file(path)
    scan = _scan(_read(path), path)

    if not scan.section_order:
        raise TasksMarkdownError(f"no `## N.` sections found in {path}")
    if not scan.tasks:
        raise TasksMarkdownError(f"no `- [ ] N.M` tasks found in {path}")

    # Section-order DAG in file order: each section is blocked by the union of
    # all tasks in previously appearing sections.
    blocked_by_section: dict[int, list[int]] = {}
    earlier: set[int] = set()
    for sec in scan.section_order:
        blocked_by_section[sec] = sorted(earlier)
        earlier |= {task.num for task in scan.tasks if task.section == sec}

    tickets = [
        Ticket(
            num=task.num,
            title=task.text,
            what_to_build=task.text,
            blocked_by=list(blocked_by_section[task.section]),
            status="resolved" if task.done else "ready",
            criteria=[(task.done, task.text)],
            file_path=str(path),
            section=scan.section_titles[task.section],
        )
        for task in scan.tasks
    ]
    tickets.sort(key=lambda t: t.num)
    return tickets


def _task_line(path: Path, num: int) -> tuple[str, _TaskLine | None]:
    """The file's text and the line of task ``num`` — ``None`` when absent."""
    text = _read(path)
    tasks = _scan(text, path).tasks
    return text, next((task for task in tasks if task.num == num), None)


def _flip(path: Path, text: str, state_at: int, state: str) -> None:
    """Replace the one checkbox state character and rename the file into
    place: every other byte, line endings included, stays as it was."""
    tmp = path.with_name(f"{path.name}.{os.getpid()}.{uuid.uuid4().hex}.tmp")
    with open(tmp, "w", encoding="utf-8", newline="") as handle:
        handle.write(text[:state_at] + state + text[state_at + 1 :])
    tmp.replace(path)


def check_task(path: str | Path, num: int) -> None:
    """Flip task ``num`` to checked ``[x]`` in tasks.md (idempotent, atomic).

    The task is found through the parser's own line scan, so its id is read
    the way ``parse_tasks_md`` reads it (``01.02`` is task 1.2) and only the
    checkbox state character of that one line changes: bullet and bracket
    tolerance, the rest of the line and the file's line endings are preserved,
    so a CRLF checkout does not turn one flip into a whole-file diff.

    Raises:
        TasksMarkdownError: the file is missing or malformed, or the task id
            is not present.
    """
    path = Path(path)
    _require_file(path)
    text, task = _task_line(path, num)
    if task is None:
        raise TasksMarkdownError(f"task {num // 100}.{num % 100} not found in {path}")
    if task.done:
        return  # already checked — idempotent
    _flip(path, text, task.state_at, "x")


def uncheck_task(path: str | Path, num: int) -> None:
    """Flip task ``num`` back to unchecked ``[ ]`` in tasks.md (the reverse).

    The exact mirror of :func:`check_task`: the same scan, the same
    tolerance (``[x]``/``[X]``/``[ x ]``), the same byte-preserving atomic
    ``tmp`` + rename write. ``ticket_board uncheck`` reports itself as the
    ``reverse`` of a ``ticket_board check``; re-running a ticket baton already
    delivered goes through ``reopen``, which calls this on its own.

    Raises:
        TasksMarkdownError: the file is missing or malformed, or the task is
            not currently checked.
    """
    path = Path(path)
    _require_file(path)
    text, task = _task_line(path, num)
    if task is None or not task.done:
        raise TasksMarkdownError(f"task {num // 100}.{num % 100} is not checked in {path}")
    _flip(path, text, task.state_at, " ")


__all__ = [
    "TasksMarkdownError",
    "Ticket",
    "check_task",
    "parse_tasks_md",
    "task_num",
    "uncheck_task",
]
