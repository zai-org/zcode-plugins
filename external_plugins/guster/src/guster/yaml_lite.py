"""Dependency-free YAML subset helpers shared by manifests, front-matter,
knowledge/v1 headers and register/v1 tables."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Tuple


_TOP_KEY = re.compile(r"^([A-Za-z_][A-Za-z0-9_-]*):(?:[ \t]+(.*))?$")
_INLINE_LIST = re.compile(r"^\[(.*)\]$")
_ROW_KEY = re.compile(r"^([A-Za-z_][A-Za-z0-9_-]*):(?:[ \t]+(.*))?$")
_ROW_ITEM = re.compile(r"^-\s+(.*)$")
_FLOW_ROW_LINE = re.compile(r"^[ \t]*-[ \t]*\{[^\n]*?\bid[ \t]*:", re.MULTILINE)
_TOP_ROW_KEY_LINE = re.compile(r"^(?:id|name):(?:\s|$)", re.MULTILINE)
_ROW_SHAPED_ITEM = re.compile(
    r"^( *)-[ \t]+([\"']?)([A-Za-z_][A-Za-z0-9_-]*)\2[ \t]*:(?=[ \t]|$)", re.MULTILINE
)

NOTE_DATE_KEYS = ("updated", "date", "lastmod", "created")
_NOTE_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}(?:[T ][\d:]+)?")
DATE_ONLY_RE = re.compile(r"^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$")


def unquote(value: str) -> str:
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in ('"', "'"):
        return value[1:-1]
    return value


def strip_inline_comment(raw: str) -> str:
    """Drop an unquoted YAML inline comment (` #...` or `\t#...`), preserving `#`
    inside single/double quotes and keeping `a#b` without preceding whitespace."""
    text = raw.strip()
    if not text:
        return ""
    quote: Optional[str] = None
    for idx, ch in enumerate(text):
        if quote is not None:
            if ch == quote and (quote == "'" or idx == 0 or text[idx - 1] != "\\"):
                quote = None
            continue
        if ch in ('"', "'"):
            quote = ch
        elif ch == "#" and (idx == 0 or text[idx - 1] in (" ", "\t")):
            return text[:idx].rstrip()
    return text


def scalar(raw: str) -> str:
    return unquote(strip_inline_comment(raw))


def frontmatter_bounds(lines: List[str], limit: Optional[int] = None) -> Optional[int]:
    """Return closing `---` line index for a leading YAML front-matter block, or None."""
    if not lines or lines[0].strip() != "---":
        return None
    stop = len(lines) if limit is None else min(len(lines), limit)
    for index in range(1, stop):
        if lines[index].strip() == "---":
            return index
    return None


def strip_frontmatter(text: str) -> str:
    """Body after a leading YAML front-matter block; header metadata is not prose."""
    if not text.startswith("---"):
        return text
    lines = text.splitlines()
    end = frontmatter_bounds(lines)
    if end is None:
        return text
    return "\n".join(lines[end + 1 :])


_BLOCK_SCALAR_RE = re.compile(r"^([|>])([+-])?$")


def _consume_block_scalar(
    lines: List[str], start: int, stop: int, indicator: str, min_indent: int = 1
) -> Tuple[str, int]:
    style = indicator[0]
    block: List[str] = []
    index = start
    block_indent = 0
    while index < stop:
        candidate = lines[index]
        if not candidate.strip():
            block.append("")
            index += 1
            continue
        leading = len(candidate) - len(candidate.lstrip(" \t"))
        if leading < min_indent:
            break
        if not block_indent:
            block_indent = leading
        elif leading < block_indent:
            break
        block.append(candidate[min(leading, block_indent) :].rstrip())
        index += 1
    if style == "|":
        rendered = "\n".join(block).strip()
    else:
        rendered = re.sub(r"\s+", " ", " ".join(block)).strip()
    return rendered, index


def parse_frontmatter(text: str) -> Tuple[Dict[str, str], str]:
    """Parse the small YAML frontmatter subset used by agent files.

    Supports scalar keys, quoted values and literal/folded blocks (`|`, `|-`,
    `|+`, `>`, `>-`, `>+`).
    """
    if not text.startswith("---"):
        return {}, text
    lines = text.splitlines()
    end = frontmatter_bounds(lines)
    if end is None:
        return {}, text

    data: Dict[str, str] = {}
    index = 1
    while index < end:
        line = lines[index]
        if not line.strip() or line.lstrip().startswith("#"):
            index += 1
            continue
        if line.startswith((" ", "\t")) or ":" not in line:
            index += 1
            continue
        key, raw = line.split(":", 1)
        key = key.strip()
        value = strip_inline_comment(raw)
        if _BLOCK_SCALAR_RE.match(value):
            data[key], index = _consume_block_scalar(lines, index + 1, end, value, min_indent=1)
            continue
        data[key] = unquote(value)
        index += 1
    return data, "\n".join(lines[end + 1 :])


def parse_note_header(text: str) -> Optional[Dict[str, Any]]:
    """Parse a knowledge note's YAML front-matter (CTX-09, Obsidian properties)."""
    lines = text.splitlines()
    if not text.startswith("---") or not lines or lines[0].strip() != "---":
        return None
    keys: Dict[str, Any] = {}
    list_key: Optional[str] = None
    malformed: Optional[Dict[str, Any]] = None
    end: Optional[int] = None
    limit = min(len(lines), 80)
    index = 1
    while index < limit:
        line = lines[index]
        if line.strip() == "---":
            end = index
            break
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            index += 1
            continue
        if stripped.startswith("- ") and list_key is not None:
            value = scalar(stripped[2:])
            if value:
                keys[list_key].append(value)
            index += 1
            continue
        match = re.match(r"^([A-Za-z0-9_-]+):\s*(.*)$", stripped)
        if not match:
            if malformed is None:
                malformed = {"line": index + 1, "text": stripped[:60]}
            index += 1
            continue
        key = match.group(1)
        cleaned = strip_inline_comment(match.group(2))
        if _BLOCK_SCALAR_RE.match(cleaned):
            keys[key], index = _consume_block_scalar(lines, index + 1, limit, cleaned, min_indent=1)
            list_key = None
            continue
        value = unquote(cleaned)
        if value:
            keys[key] = value
            list_key = None
        else:
            keys[key] = []
            list_key = key
        index += 1
    note_type = keys.get("type")
    if isinstance(note_type, list):
        note_type = note_type[0] if note_type else ""
    if not note_type or not str(note_type).strip().strip("[]"):
        return None
    if malformed is not None:
        return {"_malformed": True, **malformed}
    if end is None:
        return {"_malformed": True, "line": len(lines), "text": "front-matter not closed"}
    return keys


def note_header_date(header: Dict[str, Any]) -> Optional[str]:
    for key in NOTE_DATE_KEYS:
        value = header.get(key)
        if isinstance(value, str) and _NOTE_DATE_RE.match(value.strip()):
            return value.strip()
    return None


def parse_yaml_head(text: str) -> Dict[str, Any]:
    """Parse the metadata face of a knowledge/v1 file without PyYAML.

    Strips unquoted inline comments before checking inline-list `[...]` syntax
    so `see_also: []  # comment` (as shipped in the skeleton) parses as a list.
    """
    data: Dict[str, Any] = {}
    for line in text.lstrip("\ufeff").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if line[:1] in (" ", "\t") or stripped.startswith("- "):
            continue
        match = _TOP_KEY.match(line)
        if match is None:
            continue
        key = match.group(1)
        raw = strip_inline_comment(match.group(2) or "")
        inline = _INLINE_LIST.match(raw)
        if inline:
            items = [unquote(item) for item in inline.group(1).split(",") if item.strip()]
            data[key] = items
        elif raw == "" or _BLOCK_SCALAR_RE.match(raw):
            data[key] = None
            if key in ("body", "history"):
                break
        else:
            data[key] = unquote(raw)
    return data


def _nested_block_follows(lines: List[str], start: int, indent: int) -> bool:
    """Whether the next content line is indented under the key that sits at `indent`."""
    for candidate in lines[start:]:
        stripped = candidate.strip()
        if not stripped or stripped.startswith("#"):
            continue
        return len(candidate) - len(candidate.lstrip(" ")) > indent
    return False


def parse_register_rows(text: str, *, include_spec: bool = False) -> List[Dict[str, str]]:
    """Parse the rows of a register/v1 table (`register/*.yaml`)."""
    rows: List[Dict[str, str]] = []
    current: Optional[Dict[str, str]] = None
    row_indent = 0
    key_indent = 0
    spec_indent = 0
    in_spec = False
    lines = text.lstrip("\ufeff").splitlines()
    index = 0
    while index < len(lines):
        line = lines[index]
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            index += 1
            continue
        indent = len(line) - len(line.lstrip(" "))
        item = _ROW_ITEM.match(stripped)
        if item is not None:
            if current is not None and indent > row_indent:
                index += 1
                continue
            current = None
            payload = item.group(1)
            match = _ROW_KEY.match(payload)
            if match is not None and match.group(1) == "id" and indent <= 2:
                current = {"id": scalar(match.group(2) or "")}
                rows.append(current)
                row_indent, key_indent, spec_indent, in_spec = indent, 0, 0, False
            index += 1
            continue
        if current is None:
            index += 1
            continue
        if indent <= row_indent:
            current = None
            index += 1
            continue
        if not key_indent:
            key_indent = indent
        if indent > key_indent and not in_spec:
            index += 1
            continue
        match = _ROW_KEY.match(stripped)
        if match is None:
            index += 1
            continue
        key = match.group(1)
        raw = strip_inline_comment(match.group(2) or "")
        if indent == key_indent:
            in_spec, spec_indent = False, 0
        if in_spec:
            if not spec_indent:
                spec_indent = indent
            if indent == spec_indent:
                if _BLOCK_SCALAR_RE.match(raw):
                    val, index = _consume_block_scalar(
                        lines, index + 1, len(lines), raw, min_indent=spec_indent + 1
                    )
                    if key == "path":
                        current["path"] = val
                    if include_spec:
                        current[f"spec.{key}"] = val
                        if key == "repo_status":
                            current["repo_status"] = val
                    continue
                if raw and key == "path":
                    current["path"] = unquote(raw)
                if include_spec:
                    if raw:
                        current[f"spec.{key}"] = unquote(raw)
                        if key == "repo_status":
                            current["repo_status"] = unquote(raw)
                    elif _nested_block_follows(lines, index + 1, indent):
                        current[f"spec.{key}"] = "<block>"
                    else:
                        current[f"spec.{key}"] = ""
        elif key == "spec" and raw == "":
            in_spec = True
        elif key == "spec" and raw.startswith("{"):
            inline = re.search(r"[{,]\s*path\s*:\s*([^,}]+)", raw)
            if inline:
                current["path"] = scalar(inline.group(1))
            if include_spec:
                for sub_match in re.finditer(r"[{,]\s*([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*([^,}]+)", raw):
                    sub_key = sub_match.group(1)
                    sub_val = scalar(sub_match.group(2))
                    current[f"spec.{sub_key}"] = sub_val
                    if sub_key == "repo_status":
                        current["repo_status"] = sub_val
        elif key in ("status", "as_of", "name", "notes") and _BLOCK_SCALAR_RE.match(raw):
            val, index = _consume_block_scalar(
                lines, index + 1, len(lines), raw, min_indent=key_indent + 1
            )
            if key != "notes" or include_spec:
                current[key] = val
            continue
        elif raw and key in ("status", "as_of", "name"):
            current[key] = unquote(raw)
        elif include_spec and raw and key == "notes":
            current["notes"] = unquote(raw)
        index += 1
    return rows


def has_flow_style_rows(text: str) -> bool:
    return _FLOW_ROW_LINE.search(text) is not None


def has_top_level_row_keys(text: str) -> bool:
    return _TOP_ROW_KEY_LINE.search(text) is not None


def count_unread_row_items(text: str) -> int:
    return sum(
        1
        for match in _ROW_SHAPED_ITEM.finditer(text)
        if len(match.group(1)) > 2 or match.group(2) or match.group(3) != "id"
    )


_INDEX_BLOCK_PATH = re.compile(r"^(?:path|\"path\"|'path')[ \t]*:", re.MULTILINE)
_BLOCK_MAPPING_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_-]*[ \t]*:(?:[ \t]|$)")


def _index_field_value(item: str, start: int, *, in_flow: bool = False) -> str:
    while start < len(item) and item[start] in " \t":
        start += 1
    if start >= len(item):
        return ""
    if item[start] == '"':
        chars: List[str] = []
        cursor = start + 1
        while cursor < len(item):
            char = item[cursor]
            if char == "\\" and cursor + 1 < len(item):
                chars.append(item[cursor + 1])
                cursor += 2
                continue
            if char == '"':
                break
            chars.append(char)
            cursor += 1
        return "".join(chars)
    if item[start] == "'":
        chars = []
        cursor = start + 1
        while cursor < len(item):
            char = item[cursor]
            if char == "'":
                if cursor + 1 < len(item) and item[cursor + 1] == "'":
                    chars.append("'")
                    cursor += 2
                    continue
                break
            chars.append(char)
            cursor += 1
        return "".join(chars)
    end = len(item)
    separators = (",", "}", "\n") if in_flow else ("\n",)
    for separator in separators:
        position = item.find(separator, start)
        if position != -1:
            end = min(end, position)
    return strip_inline_comment(item[start:end])


def _skip_quoted(text: str, start: int) -> int:
    quote = text[start]
    cursor = start + 1
    while cursor < len(text):
        char = text[cursor]
        if quote == '"' and char == "\\" and cursor + 1 < len(text):
            cursor += 2
            continue
        if char == quote:
            if quote == "'" and cursor + 1 < len(text) and text[cursor + 1] == "'":
                cursor += 2
                continue
            return cursor + 1
        cursor += 1
    return len(text)


def _flow_map_field(item: str, target_key: str) -> str:
    """Extract a top-level scalar field from a flow mapping `{...}`, scanning outside quotes."""
    open_brace = item.find("{")
    if open_brace == -1:
        return ""
    idx = open_brace + 1
    length = len(item)
    depth = 0
    expecting_key = True
    while idx < length:
        ch = item[idx]
        if ch in " \t\r\n":
            idx += 1
            continue
        if ch == "#" and (idx == 0 or item[idx - 1] in " \t\r\n"):
            nl = item.find("\n", idx)
            idx = length if nl == -1 else nl + 1
            continue
        if depth == 0 and expecting_key:
            if ch == "}":
                break
            if ch in ('"', "'"):
                key = _index_field_value(item, idx, in_flow=True)
                idx = _skip_quoted(item, idx)
            else:
                key_start = idx
                while idx < length and item[idx] not in ":,{}[] \t\r\n":
                    idx += 1
                key = item[key_start:idx]
            while idx < length and item[idx] in " \t":
                idx += 1
            if idx < length and item[idx] == ":":
                idx += 1
                if key == target_key:
                    return _index_field_value(item, idx, in_flow=True)
                expecting_key = False
            else:
                expecting_key = False
            continue
        if ch in ('"', "'"):
            idx = _skip_quoted(item, idx)
        elif ch in "{[":
            depth += 1
            idx += 1
        elif ch in "}]":
            if depth == 0:
                break
            depth -= 1
            idx += 1
        elif ch == "," and depth == 0:
            expecting_key = True
            idx += 1
        else:
            idx += 1
    return ""


def _split_flow_sequence(raw: str) -> List[str]:
    """Split an inline YAML flow sequence `[a, b, ...]` outside quotes and nested brackets."""
    text = raw.strip()
    if not (text.startswith("[") and text.endswith("]")):
        return []
    inner = text[1:-1]
    parts: List[str] = []
    start = 0
    idx = 0
    depth = 0
    length = len(inner)
    while idx < length:
        ch = inner[idx]
        if ch in ('"', "'"):
            idx = _skip_quoted(inner, idx)
            continue
        if ch in "{[":
            depth += 1
        elif ch in "}]" and depth > 0:
            depth -= 1
        elif ch == "," and depth == 0:
            piece = inner[start:idx].strip()
            if piece:
                parts.append(piece)
            start = idx + 1
        idx += 1
    tail = inner[start:].strip()
    if tail:
        parts.append(tail)
    return parts


def _collect_block_list_items(lines: List[str], start: int, base_indent: int) -> List[str]:
    """Collect block-list items starting at `start`, preserving nested sub-lists and bare `-`."""
    items: List[str] = []
    current: List[str] = []
    in_item = False
    item_indent: Optional[int] = None
    first_key_indent: Optional[int] = None
    for line in lines[start:]:
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        indent = len(line) - len(line.lstrip(" "))
        if in_item and item_indent is not None and indent > item_indent:
            if first_key_indent is None:
                first_key_indent = indent
            cut = min(indent, first_key_indent)
            current.append(line[cut:].rstrip())
            continue
        if stripped.startswith("- ") or stripped == "-":
            if indent < base_indent:
                break
            if item_indent is None:
                item_indent = indent
            elif indent != item_indent:
                break
            if in_item:
                items.append("\n".join(current))
            in_item = True
            if len(stripped) > 1:
                after_dash = line[indent + 1 :]
                rest = after_dash.strip()
                lead_spaces = len(after_dash) - len(after_dash.lstrip(" "))
                first_key_indent = indent + 1 + lead_spaces
                current = [rest]
            else:
                first_key_indent = None
                current = []
        else:
            break
    if in_item:
        items.append("\n".join(current))
    return items


def _index_item_path(item: str) -> str:
    stripped = item.lstrip()
    if stripped.startswith("{"):
        return _flow_map_field(stripped, "path")
    match = _INDEX_BLOCK_PATH.search(item)
    if match is None:
        return ""
    return _index_field_value(item, match.end(), in_flow=False)


def parse_index_paths(text: str) -> List[str]:
    """Return the `path` column of a structured YAML knowledge index.

    Anchored to column-0 `entries:`; each item's `path` is relative to the
    knowledge scope root. Both inline flow-map rows (`- {path: general/a.yaml}`)
    and block mappings (including nested sub-lists and bare `-` items) are
    accepted. Rows without a path are ignored.
    """
    lines = text.lstrip("\ufeff").splitlines()
    raw_items: List[str] = []
    for index, line in enumerate(lines):
        if not line or line[0] in (" ", "\t") or line.startswith("#"):
            continue
        cleaned = strip_inline_comment(line)
        match = re.match(r"^entries[ \t]*:(.*)$", cleaned)
        if match is None:
            continue
        rest = match.group(1).strip()
        if not rest:
            raw_items = _collect_block_list_items(lines, index + 1, 0)
        elif rest.startswith("[") and rest.endswith("]"):
            raw_items = _split_flow_sequence(rest)
        break
    paths: List[str] = []
    for item in raw_items:
        value = _index_item_path(item)
        if value:
            paths.append(value)
    return paths


def _exempt_item_value(item: str) -> str:
    stripped = item.strip()
    if not stripped:
        return ""
    if stripped.startswith("{"):
        return _flow_map_field(stripped, "path")
    path_val = _index_item_path(item)
    if path_val:
        return path_val
    if "\n" in item or _BLOCK_MAPPING_KEY_RE.match(stripped):
        return ""
    return _index_field_value(stripped, 0, in_flow=False)


def parse_index_exempt_dirs(text: str) -> List[str]:
    """Return `meta.exempt_dirs` prefixes of a structured knowledge index.

    Anchored to `exempt_dirs:` under column-0 `meta:`. Accepts plain scalar
    string lists, inline flow lists (`[a/, b/]`), and `{path: ...}` mappings.
    """
    lines = text.lstrip("\ufeff").splitlines()
    in_meta = False
    meta_child_indent: Optional[int] = None
    raw_items: List[str] = []
    for index, line in enumerate(lines):
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if line[0] not in (" ", "\t"):
            cleaned = strip_inline_comment(line)
            if re.match(r"^meta[ \t]*:[ \t]*$", cleaned):
                in_meta = True
                meta_child_indent = None
            else:
                in_meta = False
            continue
        if not in_meta:
            continue
        indent = len(line) - len(line.lstrip(" "))
        if meta_child_indent is None:
            meta_child_indent = indent
        if indent != meta_child_indent:
            continue
        cleaned = strip_inline_comment(line)
        match = re.match(r"^exempt_dirs[ \t]*:(.*)$", cleaned)
        if match is None:
            continue
        rest = match.group(1).strip()
        if not rest:
            raw_items = _collect_block_list_items(lines, index + 1, indent)
        elif rest.startswith("[") and rest.endswith("]"):
            raw_items = _split_flow_sequence(rest)
        break
    values: List[str] = []
    for item in raw_items:
        value = _exempt_item_value(item)
        if value:
            values.append(value)
    return values
