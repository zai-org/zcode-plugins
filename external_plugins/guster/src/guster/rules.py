"""Single source of truth for Guster policy rules, CTX mappings, hints and caps."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, Optional, Tuple


@dataclass(frozen=True)
class RuleSpec:
    name: str
    ctx: Optional[str]
    default_severity: str
    hint: Optional[str] = None
    cap: Optional[int] = None


RULE_SPECS: Tuple[RuleSpec, ...] = (
    RuleSpec(
        "secret-in-git",
        "CTX-08",
        "critical",
        "rotate the exposed credential, then remove it from the git index/history",
        cap=20,
    ),
    RuleSpec(
        "secret-inline",
        "CTX-08",
        "high",
        "replace inline tokens with environment references and rotate them",
    ),
    RuleSpec(
        "secret-outside-root",
        "CTX-08",
        "high",
        "register or move unregistered credential files into the canonical root",
    ),
    RuleSpec(
        "secret-undeclared",
        "CTX-08",
        "medium",
        "register credential files in ~/.agents/credentials/registry.md",
    ),
    RuleSpec(
        "secret-missing",
        "CTX-08",
        "medium",
        "rotate or drop stale credential registry rows",
    ),
    RuleSpec(
        "broken-pointer",
        "CTX-03",
        "high",
        "fix the pointer path or replace it with a when-to-read pointer",
        cap=100,
    ),
    RuleSpec(
        "naked-pointer",
        "CTX-03",
        "medium",
        "wrap naked paths in a link or inline code (CTX-03)",
        cap=100,
    ),
    RuleSpec(
        "misplaced-artifact",
        "CTX-05",
        "medium",
        "move task bundles under a standard slot (`guster plan move`)",
    ),
    RuleSpec(
        "stale-state",
        "CTX-04",
        "medium",
        "refresh verified_at on state documents or archive them",
    ),
    RuleSpec(
        "orphan-knowledge",
        "CTX-02",
        "medium",
        "index knowledge files in their knowledge index (README or index.yaml), or delete them",
    ),
    RuleSpec(
        "duplicate-canonical",
        "CTX-06",
        "medium",
        "keep one canonical home and turn the rest into pointers",
    ),
    RuleSpec(
        "skill-budget",
        "CTX-07",
        "high",
        "trim skill descriptions to one trigger sentence",
    ),
    RuleSpec(
        "skill-copy-drift",
        "CTX-06",
        "high",
        "make drifted skill copies byte-identical",
    ),
    RuleSpec(
        "skill-plugin-shadow",
        "CTX-06",
        "high",
        "remove the loose host skill directory that shadows an enabled plugin skill",
    ),
    RuleSpec(
        "resident-budget",
        "CTX-01",
        "medium",
        "demote resident detail into knowledge or skills",
    ),
    RuleSpec(
        "registry-drift",
        "CTX-10",
        "medium",
        "reconcile the register rows with scanned projects (CTX-10)",
    ),
    RuleSpec(
        "registry-format",
        "CTX-10",
        "medium",
        "fix the register/v1 header and rows (unique id, spec.path, dates)",
    ),
    RuleSpec(
        "knowledge-format",
        "CTX-11",
        "medium",
        "fix knowledge/v1 metadata per the CTX-11 contract, or drop the schema header",
    ),
    RuleSpec(
        "see-also-broken",
        "CTX-11",
        "medium",
        "point see_also at existing ids, or drop the stale reference",
    ),
    RuleSpec(
        "duplicate-knowledge-id",
        "CTX-11",
        "medium",
        "merge the files or split the ids so each id has one home",
    ),
    RuleSpec(
        "knowledge-stale",
        "CTX-11",
        "medium",
        "re-verify and bump `updated`, or set status dormant/archived",
    ),
    RuleSpec(
        "hub-manifest-missing",
        None,
        "high",
        "point the hub config at a real hub (`guster hub init`)",
    ),
    RuleSpec(
        "note-header-malformed",
        "CTX-09",
        "medium",
        "fix note front-matter (type key + machine-readable date)",
    ),
    RuleSpec(
        "git-unavailable",
        None,
        "high",
        "make git answer for the failing repositories (the finding names the cause)",
    ),
    RuleSpec(
        "tmp-overdue",
        "CTX-05",
        "low",
        "archive or delete overdue files in .agents/tmp",
    ),
    RuleSpec(
        "governance-overlap",
        None,
        "high",
        "reduce competing frameworks to one primary document",
    ),
    RuleSpec(
        "host-manifest-drift",
        None,
        "high",
        "repair the missing or damaged manifest, or synchronize plugin manifest versions",
    ),
    RuleSpec(
        "scan-incomplete",
        None,
        "high",
        "restore read access to the unreadable directories, then re-run the scan",
    ),
    RuleSpec("out-of-scope", None, "info"),
    RuleSpec("finding-cap", None, "info"),
)

RULES_BY_NAME: Dict[str, RuleSpec] = {spec.name: spec for spec in RULE_SPECS}
COMMON_KNOWLEDGE_NAMES = frozenset({"readme.md", "agents.md", "index.md", "skill.md"})
WAIVABLE_RULES = frozenset(
    spec.name for spec in RULE_SPECS if spec.name not in {"out-of-scope", "finding-cap"}
)
RULE_ACTION_HINTS: Dict[str, str] = {
    spec.name: spec.hint for spec in RULE_SPECS if spec.hint is not None
}
FINDING_CAPS: Tuple[Tuple[str, int], ...] = tuple(
    (spec.name, spec.cap) for spec in RULE_SPECS if spec.cap is not None
)
