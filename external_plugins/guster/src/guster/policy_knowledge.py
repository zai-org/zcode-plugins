"""Knowledge index, knowledge/v1 (CTX-11), duplicate-canonical and structured-note checks."""

from __future__ import annotations

from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from .policy_common import (
    COMMON_KNOWLEDGE_NAMES,
    KNOWLEDGE_SCHEMA,
    KNOWLEDGE_STALE_DAYS,
    KNOWLEDGE_STALE_TYPES,
    KNOWLEDGE_STATUSES,
    KNOWLEDGE_TYPES,
    REGISTRY_REMOTE_FORM,
    calendar_date,
    finding,
    partition_items_by_waiver,
    partition_targets_by_waiver,
    record_waived,
    resolved_str,
)
from .util import (
    DATE_ONLY_RE,
    NOTE_DATE_KEYS,
    is_under,
    note_header_date,
    parse_note_header,
    parse_yaml_head,
    read_text,
)


def collect_knowledge_v1(
    artifacts: List[Dict[str, Any]], knowledge_root: Optional[Path]
) -> Tuple[List[Dict[str, Any]], List[Tuple[Path, str]]]:
    docs: List[Dict[str, Any]] = []
    mismatches: List[Tuple[Path, str]] = []
    if knowledge_root is None:
        return docs, mismatches
    for item in artifacts:
        if item.get("kind") != "knowledge":
            continue
        path = Path(item["path"])
        if path.suffix.lower() not in {".yaml", ".yml"}:
            continue
        if not is_under(path, knowledge_root):
            continue
        head = parse_yaml_head(read_text(path, limit=500_000))
        declared = head.get("schema")
        if declared == KNOWLEDGE_SCHEMA:
            docs.append({"path": path, "stem": path.stem, "head": head})
        elif isinstance(declared, str) and declared.startswith(("knowledge/", "register/")):
            mismatches.append((path, declared))
    return docs, mismatches


def check_knowledge_index(
    artifacts: List[Dict[str, Any]],
    stats: Dict[str, Any],
    waivers: Sequence[Dict[str, str]] = (),
    hub: Optional[Path] = None,
    waived_out: Optional[List[Dict[str, Any]]] = None,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    findings: List[Dict[str, Any]] = []
    knowledge = [item for item in artifacts if item.get("kind") == "knowledge"]
    indexable = [
        item
        for item in knowledge
        if Path(item["path"]).name.lower() not in COMMON_KNOWLEDGE_NAMES
        and item.get("indexed") is not None
    ]
    stats["knowledge_total"] = len(indexable)
    orphan_groups: Dict[str, List[Dict[str, Any]]] = {}
    for item in indexable:
        if item.get("indexed") is True:
            stats["knowledge_indexed"] += 1
        elif item.get("indexed") is False:
            orphan_groups.setdefault(item.get("scope", "unknown"), []).append(item)

    for orphan_scope, items in orphan_groups.items():
        severity = "medium" if orphan_scope != "local" else "low"
        all_paths = [resolved_str(str(item["path"])) for item in items]
        active, waived_pairs = partition_targets_by_waiver("orphan-knowledge", all_paths, waivers, hub)
        if waived_pairs and waived_out is not None:
            for path_str, reason in waived_pairs:
                entry = finding(
                    "orphan-knowledge",
                    severity,
                    "Knowledge files are not indexed",
                    path_str,
                    f"1 knowledge file(s) in scope '{orphan_scope}' are absent from the relevant knowledge index (README or index.yaml).",
                    "Add each file to its knowledge index, or merge/delete it if obsolete.",
                    {"count": 1, "examples": [path_str]},
                )
                entry["waiver_reason"] = reason
                waived_out.append(entry)
        if not active:
            continue
        findings.append(
            finding(
                "orphan-knowledge",
                severity,
                "Knowledge files are not indexed",
                active[0],
                f"{len(active)} knowledge file(s) in scope '{orphan_scope}' are absent from the relevant knowledge index (README or index.yaml).",
                "Add each file to its knowledge index, or merge/delete it if obsolete.",
                {"count": len(active), "examples": active[:10]},
            )
        )
    return knowledge, findings


def check_knowledge_v1(
    artifacts: List[Dict[str, Any]],
    hub: Optional[Path],
    hub_layout: Dict[str, Path],
    stats: Dict[str, Any],
    waivers: Sequence[Dict[str, str]] = (),
    waived_out: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    findings: List[Dict[str, Any]] = []
    v1_docs: List[Dict[str, Any]] = []
    schema_mismatches: List[Tuple[Path, str]] = []
    knowledge_root = hub_layout.get("knowledge") if hub is not None else None
    if knowledge_root is not None:
        v1_docs, schema_mismatches = collect_knowledge_v1(artifacts, knowledge_root)
    stats["knowledge_v1_total"] = len(v1_docs)
    knowledge_yaml_stems: Set[str] = set()
    if knowledge_root is not None:
        for item in artifacts:
            if item.get("kind") != "knowledge":
                continue
            candidate = Path(item["path"])
            if candidate.suffix.lower() in {".yaml", ".yml"} and is_under(candidate, knowledge_root):
                knowledge_yaml_stems.add(candidate.stem)
    for mismatch_path, declared in schema_mismatches:
        findings.append(
            finding(
                "knowledge-format",
                "info",
                "knowledge file declares an unsupported schema",
                resolved_str(str(mismatch_path)),
                f"declares schema {declared} — current supported is {KNOWLEDGE_SCHEMA}; "
                "the file is skipped by every knowledge/v1 check.",
                f"Fix the header to '{KNOWLEDGE_SCHEMA}', or drop the schema key to keep it a plain note.",
                {"declared": declared, "current": KNOWLEDGE_SCHEMA},
            )
        )
    known_ids: Set[str] = set()
    for doc in v1_docs:
        doc_id = doc["head"].get("id")
        if isinstance(doc_id, str) and doc_id:
            known_ids.add(doc_id)
    format_bad: List[Tuple[str, List[str]]] = []
    broken_refs: List[Tuple[str, List[str]]] = []
    stale_entries: List[Tuple[str, str]] = []
    id_owners: Dict[str, List[str]] = {}
    today = datetime.now(timezone.utc).date()
    for doc in v1_docs:
        head = doc["head"]
        path_str = resolved_str(str(doc["path"]))
        issues: List[str] = []
        doc_id = head.get("id")
        if not isinstance(doc_id, str) or not doc_id:
            issues.append("id is missing")
        elif doc_id != doc["stem"]:
            issues.append(f"id {doc_id!r} does not match file stem {doc['stem']!r}")
        else:
            id_owners.setdefault(doc_id, []).append(path_str)
        doc_type = head.get("type")
        if doc_type is None:
            issues.append("type is missing (vocabulary: " + ", ".join(sorted(KNOWLEDGE_TYPES)) + ")")
        elif not isinstance(doc_type, str):
            issues.append("type must be a scalar like howto, not a list")
        elif doc_type not in KNOWLEDGE_TYPES:
            issues.append(f"type {doc_type!r} not in vocabulary {sorted(KNOWLEDGE_TYPES)}")
        if "status" in head and not isinstance(head.get("status"), str):
            issues.append("status must be a scalar like active, not a block")
        doc_status = head.get("status")
        if isinstance(doc_status, str) and doc_status not in KNOWLEDGE_STATUSES:
            issues.append(f"status {doc_status!r} not in vocabulary {sorted(KNOWLEDGE_STATUSES)}")
        topic = head.get("topic")
        if not isinstance(topic, str) or not topic.strip():
            issues.append("topic is missing or empty")
        as_of_value, updated_value = head.get("as_of"), head.get("updated")
        dates: Dict[str, Optional[date]] = {}
        for date_key in ("as_of", "updated"):
            value = head.get(date_key)
            if not isinstance(value, str) or not DATE_ONLY_RE.match(value):
                issues.append(f"{date_key} is missing or not YYYY-MM-DD: {value!r}")
                continue
            dates[date_key] = calendar_date(value)
            if dates[date_key] is None:
                issues.append(f"{date_key} is not a real calendar date: {value!r}")
        as_of_date, updated_date = dates.get("as_of"), dates.get("updated")
        if as_of_date is not None and updated_date is not None and updated_date < as_of_date:
            issues.append(f"updated {updated_value} predates as_of {as_of_value}")
        if "see_also" in head and not isinstance(head.get("see_also"), list):
            issues.append("see_also must be an inline list like [id-a, id-b]")
        see = head.get("see_also")
        if isinstance(see, list):
            missing = sorted(
                ref
                for ref in see
                if isinstance(ref, str)
                and ref
                and "/" not in ref
                and not ref.startswith("~")
                and not REGISTRY_REMOTE_FORM.match(ref)
                and ref not in known_ids
            )
            if missing:
                broken_refs.append((path_str, missing))
        if issues:
            format_bad.append((path_str, issues))
        if (
            isinstance(doc_type, str)
            and doc_type in KNOWLEDGE_STALE_TYPES
            and doc_status == "active"
            and updated_date is not None
        ):
            age = (today - updated_date).days
            if age > KNOWLEDGE_STALE_DAYS:
                stale_entries.append((path_str, updated_value))
    stats["knowledge_format_bad"] = len(format_bad)
    stats["see_also_broken"] = len(broken_refs)
    stats["knowledge_stale"] = len(stale_entries)

    def entry_path(entry: Tuple[str, Any]) -> str:
        return entry[0]

    def issue_line(path_str: str, items: List[str]) -> str:
        return f"{Path(path_str).name}: {', '.join(items[:3])}"

    def contract(entries: List[Tuple[str, List[str]]]) -> Dict[str, Any]:
        return finding(
            "knowledge-format",
            "medium",
            "knowledge/v1 files violate the format contract",
            entries[0][0],
            f"{len(entries)} file(s) declare knowledge/v1 but break the contract: "
            + "; ".join(issue_line(path_str, items) for path_str, items in entries[:5]),
            "Fix the metadata per the CTX-11 contract (reference/spec.md), or drop the schema header.",
            {
                "count": len(entries),
                "issues": [issue_line(path_str, items) for path_str, items in entries[:20]],
            },
        )

    if format_bad:
        active, waived_pairs = partition_items_by_waiver(
            "knowledge-format", format_bad, entry_path, waivers, hub
        )
        for entry, reason in waived_pairs:
            record_waived(waived_out, contract([entry]), reason)
        if active:
            findings.append(contract(active))

    def broken(entries: List[Tuple[str, List[str]]]) -> Dict[str, Any]:
        first_path, first_missing = entries[0]
        described = [
            f"{ref} (file exists but does not declare knowledge/v1)"
            if ref in knowledge_yaml_stems
            else ref
            for ref in first_missing[:5]
        ]
        return finding(
            "see-also-broken",
            "medium",
            "see_also references point at ids that do not exist",
            first_path,
            f"{len(entries)} file(s) reference unknown ids; first: {', '.join(described)}.",
            "Point see_also at existing ids only; rename both sides together, or drop the stale reference.",
            {"count": len(entries), "refs": first_missing[:10]},
        )

    if broken_refs:
        active, waived_pairs = partition_items_by_waiver(
            "see-also-broken", broken_refs, entry_path, waivers, hub
        )
        for entry, reason in waived_pairs:
            record_waived(waived_out, broken([entry]), reason)
        if active:
            findings.append(broken(active))
    duplicate_ids = {doc_id: owners for doc_id, owners in id_owners.items() if len(owners) > 1}
    stats["knowledge_duplicate_ids"] = len(duplicate_ids)

    def duplicated(ids: Dict[str, List[str]]) -> Dict[str, Any]:
        first_id, owners = sorted(ids.items())[0]
        return finding(
            "duplicate-knowledge-id",
            "medium",
            "The same knowledge id lives in more than one file",
            owners[0],
            f"{len(ids)} id(s) are duplicated; {first_id}: {owners[:3]}.",
            "One fact, one file: merge the files or split the ids so each id has exactly one home.",
            {"count": len(ids), "ids": sorted(ids)[:10]},
        )

    still: Dict[str, List[str]] = {}
    for doc_id, owners in sorted(duplicate_ids.items()):
        active, waived_pairs = partition_items_by_waiver(
            "duplicate-knowledge-id", owners, str, waivers, hub
        )
        for path_str, reason in waived_pairs:
            entry = duplicated({doc_id: owners})
            entry["path"] = path_str
            record_waived(waived_out, entry, reason)
        if len(active) > 1:
            still[doc_id] = active
    if still:
        findings.append(duplicated(still))
    if stale_entries:
        stale_paths = [path_str for path_str, _ in stale_entries]
        updated_by_path = dict(stale_entries)
        active_stale, waived_stale = partition_targets_by_waiver(
            "knowledge-stale", stale_paths, waivers, hub
        )
        if waived_stale and waived_out is not None:
            for path_str, reason in waived_stale:
                entry = finding(
                    "knowledge-stale",
                    "medium",
                    "State-flavored knowledge files are past the freshness SLA",
                    path_str,
                    f"1 active state/index file(s) not updated within {KNOWLEDGE_STALE_DAYS} days.",
                    "Re-verify the content and bump `updated`, or set status dormant/archived when it no longer needs review.",
                    {"count": 1, "files": [f"{path_str} (updated {updated_by_path[path_str]})"]},
                )
                entry["waiver_reason"] = reason
                waived_out.append(entry)
        if active_stale:
            findings.append(
                finding(
                    "knowledge-stale",
                    "medium",
                    "State-flavored knowledge files are past the freshness SLA",
                    active_stale[0],
                    f"{len(active_stale)} active state/index file(s) not updated within "
                    f"{KNOWLEDGE_STALE_DAYS} days.",
                    "Re-verify the content and bump `updated`, or set status dormant/archived when it no longer needs review.",
                    {
                        "count": len(active_stale),
                        "files": [f"{p} (updated {updated_by_path[p]})" for p in active_stale[:10]],
                        "examples": active_stale[:10],
                    },
                )
            )
    return findings


def check_duplicate_canonical(
    registry: Dict[str, Any],
    stats: Dict[str, Any],
    waivers: Sequence[Dict[str, str]] = (),
    hub: Optional[Path] = None,
    waived_out: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    multi_topics = (registry.get("topics") or {}).get("multi_topics") or []
    stats["duplicate_knowledge"] = len(multi_topics)
    if not multi_topics:
        return []

    def multi_homes(topics: List[Dict[str, Any]]) -> Dict[str, Any]:
        examples = [path for topic in topics[:4] for path in topic.get("paths", [])[:2]]
        reasons = sorted({str(topic.get("reason")) for topic in topics})
        return finding(
            "duplicate-canonical",
            "medium",
            "The same fact has more than one home",
            examples[0] if examples else "",
            f"{len(topics)} topic(s) have more than one source ({', '.join(reasons)}).",
            "Pick one canonical home and replace the others with pointers; keep a copy only when it is generated and verified.",
            {
                "count": len(topics),
                "topics": [topic.get("key") for topic in topics[:10]],
                "examples": examples[:10],
            },
        )

    still: List[Dict[str, Any]] = []
    for topic in multi_topics:
        paths = [str(path) for path in topic.get("paths", [])]
        active, waived_pairs = partition_items_by_waiver(
            "duplicate-canonical", paths, str, waivers, hub
        )
        for path_str, reason in waived_pairs:
            record_waived(waived_out, multi_homes([{**topic, "paths": [path_str]}]), reason)
        if len(active) > 1:
            still.append({**topic, "paths": active})
    return [multi_homes(still)] if still else []


def check_structured_notes(
    knowledge: List[Dict[str, Any]], stats: Dict[str, Any]
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    findings: List[Dict[str, Any]] = []
    structured_notes: List[Dict[str, Any]] = []
    for item in knowledge:
        if Path(item["path"]).suffix.lower() != ".md":
            continue
        text = read_text(Path(item["path"]), limit=200_000)
        header = parse_note_header(text)
        if header is None:
            continue
        stats["note_headers_total"] += 1
        structured_notes.append(item)
        problems: List[str] = []
        if header.get("_malformed"):
            problems.append(
                f"front-matter cannot be parsed (line {header.get('line')}: "
                f"{header.get('text')})"
            )
        elif not note_header_date(header):
            problems.append(
                "no machine-readable date (one of "
                f"{', '.join(NOTE_DATE_KEYS)} as YYYY-MM-DD)"
            )
        if problems:
            findings.append(
                finding(
                    "note-header-malformed",
                    "medium",
                    "Structured note header is not well-formed",
                    item["path"],
                    "; ".join(problems) + ".",
                    "Fix the front-matter (Obsidian properties convention: type + a "
                    "date key), or drop the type key to make it a plain note.",
                    {"problems": problems},
                )
            )
    return structured_notes, findings
