#!/usr/bin/env python3
"""Unified stdlib event dispatcher for Meta-Project thin hooks layer.

Supported harnesses: claude-code, zcode, cursor, gemini, copilot, codex, antigravity.
Supported events: pre-tool-use, post-tool-use, session-start, post-tool-use-failure, pre-compact, pre-invocation.

Zero-dependency: Python 3.10+ stdlib only.
"""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import io
import json
import os
import re
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

# The utf-8 output contract (CI windows-3.12 red, run 52110318542): the deny
# reasons carry the owner word «делаем тоже» (Wave U (d)) — on a cp1252 host
# locale the stderr echo backslashreplace-escaped the Cyrillic (and sent the
# em dash out as a raw cp1252 byte), so the stderr copy of the reason never
# matched the decoded JSON reason. Both streams are utf-8 regardless of the
# host locale, set EARLY — before any write; the test consumer decodes utf-8
# to match (tests/test_hooks.py). Neither side alone works: the producer
# must emit utf-8 and the consumer must decode utf-8. A captured or absent
# stream has nothing to reconfigure — the battery runner swaps sys.stdout
# for a StringIO and the in-process importer tests must not break on the
# import side effect (the battery caught the plain-call form, 3 errors).
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8")
    except AttributeError:
        pass  # a StringIO / replaced / absent stream: it carries str, no encoding

try:
    # W15 P2-1: the adapter domain is the ROOT adapters/ — one canonical
    # form (the repo root on sys.path); the W12 dual mirror collapsed with
    # the placement (a root package has no second leg).
    from adapters.harness import detect_host_harness
except ImportError:
    detect_host_harness = None


def _load_shared(name: str, repo_root: Optional[Path] = None):
    """Import a framework helper (``scripts/<name>.py`` or the root
    ``adapters/<name>.py``) regardless of the launch mode.

    When this file is executed as a script — how the plugin runs it — the
    module-level ``from adapters.harness import ...`` fast path above fails
    silently: sys.path[0] is hooks/, so neither the framework root (the
    ``adapters`` namespace package) nor the ``scripts`` package is
    importable at that moment and the imported name stays None. The loader
    inserts the framework root and scripts directory (and the repository's
    own directories when known) into sys.path and imports ``scripts.<name>``
    with a plain-module fallback (the dotted name ``adapters.harness``
    resolves through the root namespace package). Returns the module, or
    None when both imports fail (callers must stay fail-closed).

    Framework paths go in at the FRONT of sys.path so a target repository
    that ships its own scripts/ directory (a registered meta-project) can
    never shadow the framework helper modules.
    """
    framework_root = Path(__file__).resolve().parent.parent
    for p_dir in [framework_root / "scripts", framework_root]:
        if str(p_dir) not in sys.path:
            sys.path.insert(0, str(p_dir))
    if repo_root is not None:
        for p_dir in [Path(repo_root) / "scripts", Path(repo_root)]:
            if str(p_dir) not in sys.path:
                sys.path.append(str(p_dir))
    try:
        from importlib import import_module

        try:
            return import_module(f"scripts.{name}")
        except ImportError:
            return import_module(name)
    except Exception:
        return None


def _find_repo_root(cwd_hint: Optional[Path] = None) -> Optional[Path]:
    """Find meta-project repository root by searching upward for boundaries.md."""
    curr = (cwd_hint or Path.cwd()).resolve()
    for _ in range(64):
        if (curr / ".agents" / "project_knowledge" / "boundaries.md").is_file():
            return curr
        if curr.parent == curr:
            break
        curr = curr.parent
    return None


def _extract_tool_name(payload: Dict[str, Any]) -> str:
    """Extract tool name across snake_case and Antigravity camelCase (toolCall.name) payloads."""
    tool_call = payload.get("toolCall")
    if isinstance(tool_call, dict) and tool_call.get("name"):
        return str(tool_call["name"]).strip()
    return str(payload.get("tool_name", "")).strip()


def _extract_tool_input(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Extract tool input dict across snake_case (tool_input) and Antigravity camelCase (toolCall.args)."""
    tool_call = payload.get("toolCall")
    if isinstance(tool_call, dict) and "args" in tool_call and tool_call["args"] is not None:
        raw_input: Any = tool_call["args"]
    else:
        raw_input = payload.get("tool_input", {})

    if isinstance(raw_input, str):
        try:
            parsed = json.loads(raw_input)
            raw_input = parsed if isinstance(parsed, dict) else {"input": raw_input}
        except Exception:
            raw_input = {"input": raw_input}
    return raw_input if isinstance(raw_input, dict) else {}


def _extract_session_id(payload: Dict[str, Any]) -> Optional[str]:
    """Extract session/conversation identifier across harnesses."""
    sid = payload.get("session_id")
    if sid is None or sid == "":
        sid = payload.get("conversationId")
    return str(sid) if sid else None


def _failure_window_token(repo_root: Optional[Path], payload: Dict[str, Any]) -> str:
    """Compute stable temp-cache token scoped to repo root and session/conversation."""
    session_id = _extract_session_id(payload) or "default-session"
    repo_token = (
        hashlib.sha256(str(repo_root.resolve()).encode("utf-8")).hexdigest()[:12]
        if repo_root is not None
        else "norepo"
    )
    return hashlib.sha256(f"{repo_token}:{session_id}".encode("utf-8")).hexdigest()[:16]


# Patch grammar shared by the extractor and the fail-closed discriminator
# (packet h-123da623e6a3, FIX 1): the apply_patch line shapes, and any
# patch marker that makes a text field "patch-shaped".
_PATCH_FILE_RE = re.compile(
    r"^\*\*\*\s*(?:Update|Add|Delete)\s*File:\s*(.+)$", re.IGNORECASE
)
_PATCH_SHAPE_RE = re.compile(
    r"\*\*\*\s*(?:Begin|End)\s*Patch|^\*\*\*\s*(?:Update|Add|Delete)\s*File:",
    re.IGNORECASE | re.MULTILINE,
)

# Mutation tool names: a payload naming one of these IS a file request even
# when no path could be parsed - the fail-closed discriminator's name side.
_MUTATION_TOOL_NAMES = frozenset({
    "apply_patch", "write", "write_file", "edit", "str_replace",
    "create_file", "delete_file", "move_file", "rename_file",
})


def _extract_paths_from_payload(payload: Dict[str, Any]) -> List[str]:
    """Extract candidate target file paths from hook payload."""
    tool_input = _extract_tool_input(payload)
    if not tool_input:
        return []

    extracted: List[str] = []

    # Patch bodies: the standard shape carries them in tool_input.patch/input;
    # the DOCUMENTED Codex apply_patch is a freeform grammar tool (lark
    # "start: begin_patch hunk+ end_patch", "do not wrap the patch in JSON" -
    # codex-rs/core/src/tools/handlers/apply_patch_spec.rs) whose body rides
    # tool_input.command (packet h-123da623e6a3, FIX 1). Every patch-shaped
    # text field is scanned; Update/Add/Delete File lines all land, in every
    # patch, deduplicated in first-seen order.
    patch_text = ""
    for key in ("patch", "input", "command"):
        val = tool_input.get(key)
        if val:
            patch_text += str(val) + "\n"
    if patch_text:
        for line in patch_text.splitlines():
            m = _PATCH_FILE_RE.match(line.strip())
            if m:
                path = m.group(1).strip()
                if path and path not in extracted:
                    extracted.append(path)

    # Candidate path keys
    candidate_keys = [
        "file_path",
        "path",
        "TargetFile",
        "target_file",
        "AbsolutePath",
        "Path",
        "file",
    ]
    for key in candidate_keys:
        if key in tool_input and tool_input[key]:
            val = str(tool_input[key]).strip()
            if val and val not in extracted:
                extracted.append(val)

    return extracted


def _payload_names_file_request(payload: Dict[str, Any]) -> bool:
    """The fail-closed discriminator (packet h-123da623e6a3, FIX 1).

    True when the payload NAMES a file mutation: a mutation tool name
    (apply_patch, write_file, edit, ...) or any patch-shaped text field (a
    patch/input/command carrying a Begin/End Patch marker or a line-anchored
    Update/Add/Delete File line). False for a non-file tool (bash, search,
    status) with no mutation name and no patch shape - the allow branch's
    premise. The caller BLOCKS an unparseable file request instead of
    letting it fall into the non-file allow (the pre-fix fail-open)."""
    tool_name = _extract_tool_name(payload).strip().lower()
    if tool_name in _MUTATION_TOOL_NAMES:
        return True
    tool_input = _extract_tool_input(payload)
    for key in ("patch", "input", "command"):
        val = tool_input.get(key)
        if val and _PATCH_SHAPE_RE.search(str(val)):
            return True
    return False


def _emit_response(
    harness: str,
    event: str,
    decision: str,
    reason: str = "",
    context: str = "",
) -> None:
    """Format and print the exact JSON response for the target harness on stdout."""
    harness_norm = harness.strip().lower()
    event_norm = event.strip().lower()
    res: Dict[str, Any] = {}

    if event_norm == "session-start":
        if harness_norm in ("claude-code", "zcode", "codex"):
            # codex joins the hookSpecificOutput shape per its generated
            # output schema (session-start.command.output.schema.json:
            # top-level additionalProperties false; hookSpecificOutput
            # .hookEventName is a REQUIRED const "SessionStart" - the
            # top-level additionalContext this branch used is not in the
            # schema; packet h-123da623e6a3, FIX 2).
            res = {
                "hookSpecificOutput": {
                    "hookEventName": "SessionStart",
                    "additionalContext": context,
                }
            }
        elif harness_norm == "antigravity":
            res = (
                {"injectSteps": [{"systemMessage": {"systemMessage": context}}]}
                if context
                else {}
            )
        elif harness_norm == "gemini":
            # Gemini doc (geminicli.com/docs/hooks/reference/, #sessionstart):
            # hookSpecificOutput.additionalContext is the injection channel
            # ("Injected as the first turn in history"); systemMessage is a
            # SEPARATE user-visible field, so the context no longer rides it
            # (packet h-123da623e6a3, FIX 2).
            res = {"hookSpecificOutput": {"additionalContext": context}}
        else:
            # cursor, copilot keep their current shape
            res = {"additionalContext": context}

    elif event_norm == "pre-invocation":
        if not context:
            res = {}
        elif harness_norm == "antigravity":
            res = {"injectSteps": [{"systemMessage": {"systemMessage": context}}]}
        elif harness_norm in ("claude-code", "zcode"):
            res = {
                "hookSpecificOutput": {
                    "hookEventName": "PreInvocation",
                    "additionalContext": context,
                }
            }
        elif harness_norm == "gemini":
            res = {"systemMessage": context}
        else:
            res = {"additionalContext": context}

    elif event_norm in ("post-tool-use-failure", "pre-compact"):
        if not context:
            res = {}
        elif harness_norm == "antigravity":
            res = {"injectSteps": [{"systemMessage": {"systemMessage": context}}]}
        elif harness_norm in ("claude-code", "zcode"):
            res = {
                "hookSpecificOutput": {
                    "hookEventName": (
                        "PostToolUseFailure" if event_norm == "post-tool-use-failure" else "PreCompact"
                    ),
                    "additionalContext": context,
                }
            }
        elif harness_norm == "gemini":
            res = {"systemMessage": context}
        else:
            res = {"additionalContext": context}

    elif event_norm == "post-tool-use":
        res = {}

    else:  # pre-tool-use
        if harness_norm in ("claude-code", "zcode"):
            output: Dict[str, Any] = {
                "hookEventName": "PreToolUse",
                "permissionDecision": decision,
            }
            if decision in ("deny", "ask") and reason:
                output["permissionDecisionReason"] = reason
            res = {"hookSpecificOutput": output}

        elif harness_norm == "antigravity":
            if decision == "allow":
                res = {"decision": "allow"}
            elif decision in ("ask", "force_ask"):
                res = {"decision": decision, "reason": reason}
            else:
                res = {"decision": "deny", "reason": reason}

        elif harness_norm == "gemini":
            if decision == "allow":
                res = {"decision": "allow"}
            elif decision == "ask":
                res = {"decision": "ask", "reason": reason, "systemMessage": reason}
            else:
                res = {"decision": "deny", "reason": reason, "systemMessage": reason}

        elif harness_norm == "cursor":
            if decision == "allow":
                res = {"permission": "allow"}
            else:
                res = {"permission": "deny", "user_message": reason, "agent_message": reason}

        elif harness_norm == "copilot":
            if decision == "allow":
                res = {"permissionDecision": "allow"}
            else:
                res = {"permissionDecision": "deny", "permissionDecisionReason": reason}

        elif harness_norm == "codex":
            if decision == "allow":
                res = {"decision": "allow"}
            else:
                res = {"decision": "block", "reason": reason}

    # Strict stdout purity: print ONLY JSON
    sys.stdout.write(json.dumps(res))
    sys.stdout.flush()


def _echo_deny_reason(harness: str, reason: str) -> None:
    """A21 G1 (packet h-53c2bd29016c): the Tier 2 deny text must reach a
    blocked model. ZCode and Claude Code surface only the stderr of an exit-2
    hook run and never see the stdout JSON carrying the reason, so the
    permissionDecisionReason is echoed to stderr BEFORE the exit 2, beside
    the unchanged JSON. The allow path, every other harness and every other
    guard keep the old shape: stderr stays empty there."""
    if harness.strip().lower() in ("claude-code", "zcode") and reason:
        sys.stderr.write(reason + "\n")
        sys.stderr.flush()


def _handle_session_start(
    repo_root: Optional[Path],
    harness: str,
    payload: Optional[Dict[str, Any]] = None,
) -> None:
    """Handle session-start event with read-only context gathering (budget <= 4000)."""
    if repo_root is None:
        _emit_response(harness, "session-start", decision="allow", context="")
        sys.exit(0)

    # Ensure scripts directory and framework root are in sys.path
    framework_root = Path(__file__).resolve().parent.parent
    for p_dir in [repo_root, repo_root / "scripts", framework_root, framework_root / "scripts"]:
        if str(p_dir) not in sys.path:
            sys.path.insert(0, str(p_dir))

    context_parts: List[str] = []

    # 1. State and facts_digest via inspect_meta_project
    try:
        try:
            from scripts import inspect_meta_project
        except ImportError:
            import inspect_meta_project

        target_harness = harness
        detect_fn = detect_host_harness
        if detect_fn is None:
            # Script/plugin mode: the module-level fast-path import failed,
            # so host detection would be silently skipped. Resolve the helper
            # through the robust loader before giving up (Wave R, Part 2).
            # W12: the detection adapter is the loader target — the dotted
            # name resolves through the package path (W15 P2-1: the root
            # adapters/ namespace, covered by the framework-root insertion).
            harness_module = _load_shared("adapters.harness", repo_root)
            if harness_module is not None:
                detect_fn = getattr(harness_module, "detect_host_harness", None)
        detected = None
        if detect_fn:
            detected = detect_fn()
            if detected:
                if harness == "antigravity":
                    target_harness = "antigravity"
                elif harness in ("claude-code", "zcode") and detected == "zcode":
                    target_harness = "zcode"
                elif detected == "antigravity" and harness == "zcode" and (
                    os.environ.get("ZCODE_PROJECT_DIR") or os.environ.get("ZCODE_SESSION_ID")
                ):
                    target_harness = "zcode"
                else:
                    target_harness = detected

        with contextlib.redirect_stdout(io.StringIO()):
            report = inspect_meta_project.inspect_repository(
                repo_root,
                target_harness=target_harness,
                detected_harness=detected,
            )
            digest = inspect_meta_project.compute_facts_digest(repo_root, report)

        state = report.get("state", "UNKNOWN")
        proj_id = report.get("project_id", "unregistered")
        inst_id = (
            report.get("runtime_context", {}).get("target_installation")
            or report.get("resolved_target_installation")
            or report.get("installation_id")
            or "unbound"
        )
        context_parts.append(f"Meta-Project Environment: State={state} | Project={proj_id} | Installation={inst_id}")

        # Owner decision 2026-11-30 (issue #3): resolved transient-subagent
        # policy (fail-closed: not declared -> disabled).
        sub_policy = report.get("subagents")
        if isinstance(sub_policy, dict):
            if sub_policy.get("policy") == "enabled":
                sub_text = "enabled (declared in the scenario)"
            elif sub_policy.get("source") == "registry":
                sub_text = "disabled (declared in the scenario)"
            else:
                sub_text = "disabled (not declared in the scenario; default)"
            context_parts.append(f"Transient Subagents: {sub_text}")

        # Owner decision 2026-12-01 (Wave R): pending handoff-relay packets,
        # reported only when the scenario enables the relay (fail-closed:
        # absent/unreadable registry or resolver -> nothing added). Counting
        # is strictly read-only: *.json in .agents/handoffs/<role>/inbox/,
        # zero writes, no lock files.
        try:
            registry_file = repo_root / ".agents" / "meta-project.json"
            registry = None
            if registry_file.is_file():
                try:
                    registry = json.loads(registry_file.read_text(encoding="utf-8"))
                except Exception:
                    registry = None
            identity_module = _load_shared("verify_identity", repo_root)
            resolver = (
                getattr(identity_module, "resolve_handoff_relay_policy", None)
                if identity_module is not None
                else None
            )
            if (
                isinstance(registry, dict)
                and callable(resolver)
                and resolver(registry).get("policy") == "enabled"
            ):
                per_role: Dict[str, int] = {}
                handoffs_dir = repo_root / ".agents" / "handoffs"
                if handoffs_dir.is_dir():
                    for role_dir in handoffs_dir.iterdir():
                        inbox_dir = role_dir / "inbox"
                        if not role_dir.is_dir() or not inbox_dir.is_dir():
                            continue
                        count = sum(1 for p in inbox_dir.glob("*.json") if p.is_file())
                        if count > 0:
                            per_role[role_dir.name] = count
                if per_role:
                    total = sum(per_role.values())
                    breakdown = ", ".join(
                        f"{role} ({cnt})" for role, cnt in sorted(per_role.items())
                    )
                    context_parts.append(
                        f"Handoff relay: {total} packet(s) pending — {breakdown}; "
                        "read with: python scripts/handoff_channel.py list --role <your role>; "
                        # Lane W (packet h-9e4356c41ae9): the actionable
                        # receiver-side wake — the session-start counterpart
                        # of the dispatcher-loop watch discipline.
                        "wake the receiver: python scripts/handoff_channel.py watch --role <receiver> --json"
                    )
        except Exception:
            pass

        # Active slices
        slices = [s for s, h in digest.get("slices", {}).items() if h is not None]
        context_parts.append(f"Active Knowledge Slices: {', '.join(slices) if slices else 'none'}")
    except Exception:
        context_parts.append(f"Meta-Project Environment: active at {repo_root.name}")

    # Lane N3 item 1b: inside an Antigravity conversation, inject the identity
    # block of the recorded role, or an explicit unresolved-identity block (the
    # passport rule: fail closed and report an unresolved identity). Only the
    # conversation id is read — from the payload or ANTIGRAVITY_CONVERSATION_ID;
    # the CSRF token is never read. For every other harness the variable is
    # absent and nothing is added.
    conversation_id = None
    if isinstance(payload, dict):
        _cid = payload.get("conversationId")
        if isinstance(_cid, str) and _cid:
            conversation_id = _cid
    if not conversation_id:
        conversation_id = os.environ.get("ANTIGRAVITY_CONVERSATION_ID") or None
    if conversation_id:
        try:
            _identity = _load_shared("verify_identity", repo_root)
            _hosted_check = (
                getattr(_identity, "has_hosted_antigravity_installation", None)
                if _identity is not None
                else None
            )
            _load_reg = (
                getattr(_identity, "load_registry", None)
                if _identity is not None
                else None
            )
            _is_hosted_ag = False
            if callable(_load_reg) and callable(_hosted_check):
                _reg, _ = _load_reg(repo_root)
                _is_hosted_ag = bool(_hosted_check(_reg))
            _resolver = (
                getattr(_identity, "resolve_conversation_identity", None)
                if _identity is not None and _is_hosted_ag
                else None
            )
            if callable(_resolver):
                try:
                    _role, _inst, _actor = _resolver(repo_root, conversation_id)
                    context_parts.append(
                        f"Meta-Project Identity: actor={_actor} | role={_role} "
                        f"| installation={_inst}"
                    )
                except ValueError:
                    context_parts.append(
                        "Meta-Project Identity: UNRESOLVED — this conversation is "
                        "not recorded in any manage report launch section; fail "
                        "closed and report an unresolved identity, do not act on "
                        "an assumed role."
                    )
        except Exception:
            pass

    # 2. Epistemic check: open hypotheses/probes from tasks.md via triage_incident
    tasks_file = repo_root / ".agents" / "project_knowledge" / "tasks.md"
    if tasks_file.is_file():
        try:
            try:
                from scripts import triage_incident
            except ImportError:
                import triage_incident

            # One classification for every surface (ledger engine polish II):
            # the form of a row decides, never a diagnostic id it names.
            tasks_text = tasks_file.read_text(encoding="utf-8")
            open_items = triage_incident.open_unverified_items(tasks_text)
            if open_items:
                context_parts.append(
                    f"Epistemic Alert: {len(open_items)} open unverified item(s) in tasks.md: "
                    + "; ".join(open_items[:3])
                )
        except Exception:
            pass

    # 3. Compact memory advisory via compact_memory in-memory dry-run
    obs_file = repo_root / ".agents" / "project_knowledge" / "observations.md"
    needs_compact: List[str] = []
    if obs_file.is_file():
        try:
            try:
                from scripts import compact_memory
            except ImportError:
                import compact_memory

            obs_text = obs_file.read_text(encoding="utf-8")
            c_obs, _, _ = compact_memory.compact_observations(obs_text)
            if c_obs:
                needs_compact.append("observations.md")
        except Exception:
            pass

    if tasks_file.is_file():
        try:
            try:
                from scripts import compact_memory
            except ImportError:
                import compact_memory

            tasks_text = tasks_file.read_text(encoding="utf-8")
            c_tasks, _, _ = compact_memory.compact_tasks(tasks_text)
            if c_tasks:
                needs_compact.append("tasks.md")
        except Exception:
            pass

    if needs_compact:
        context_parts.append(
            f"Memory Advisory: {', '.join(needs_compact)} recommend running scripts/compact_memory.py --dry-run."
        )

    # 4. Post-compaction grounding
    if isinstance(payload, dict) and (payload.get("source") == "compact" or payload.get("trigger") == "compact"):
        context_parts.append(
            "Post-Compaction Grounding:\n"
            "Distinguish verified FACTS vs HYPOTHESES (unverified assumptions). "
            "Re-read AGENTS.md and active knowledge slices before acting on assumptions."
        )

    rendered = "\n".join(context_parts)
    # Hard budget: <= 4000 characters
    if len(rendered) > 4000:
        rendered = rendered[:3997] + "..."

    _emit_response(harness, "session-start", decision="allow", context=rendered)
    sys.exit(0)


def _record_tool_failure(
    repo_root: Optional[Path],
    payload: Dict[str, Any],
    tool_name: str,
    store_pending: bool = False,
) -> Optional[str]:
    """Track tool failure in a 5-minute tempdir sliding window; return Circuit Breaker Hint at >=2."""
    token = _failure_window_token(repo_root, payload)
    journal_path = Path(tempfile.gettempdir()) / f"meta-project-failures-{token}.json"

    now = time.time()
    failures: List[Dict[str, Any]] = []

    if journal_path.is_file():
        try:
            raw = json.loads(journal_path.read_text(encoding="utf-8"))
            if isinstance(raw, list):
                failures = [
                    f for f in raw
                    if isinstance(f, dict) and now - f.get("ts", 0) < 300
                ][-63:]
        except Exception:
            failures = []

    failures.append({"tool": tool_name, "ts": now})
    try:
        journal_path.write_text(json.dumps(failures), encoding="utf-8")
    except Exception:
        pass

    same_tool_failures = sum(1 for f in failures if f.get("tool") == tool_name)
    if same_tool_failures >= 2:
        hint = (
            f"[Circuit Breaker Hint] Repeated tool failure ({same_tool_failures}x) detected for '{tool_name}'. "
            "Per Meta-Project North Stars: STOP iterative blind fixes, inspect error traces, "
            "verify assumptions against boundaries/weak_spots, and consider triage-incident before retrying."
        )
        if store_pending:
            hint_path = Path(tempfile.gettempdir()) / f"meta-project-failure-hint-{token}.txt"
            try:
                hint_path.write_text(hint, encoding="utf-8")
            except Exception:
                pass
        return hint
    return None


def _handle_post_tool_use(
    repo_root: Optional[Path],
    harness: str,
    payload: Dict[str, Any],
    with_read_gate: bool,
) -> None:
    """Handle post-tool-use event: read journal (--with-read-gate) and Antigravity error tracking."""
    tool_name = _extract_tool_name(payload).lower()

    # Antigravity reports tool errors through PostToolUse with truthy payload["error"]
    if harness.strip().lower() == "antigravity" and payload.get("error"):
        _record_tool_failure(repo_root, payload, tool_name or "unknown-tool", store_pending=True)
        _emit_response(harness, "post-tool-use", decision="allow")
        sys.exit(0)

    if not with_read_gate or repo_root is None:
        _emit_response(harness, "post-tool-use", decision="allow")
        sys.exit(0)

    session_id = _extract_session_id(payload)
    if not session_id:
        _emit_response(harness, "post-tool-use", decision="allow")
        sys.exit(0)

    if tool_name in READ_TOOLS:
        paths = _extract_paths_from_payload(payload)
        if paths:
            target_path = paths[0]
            try:
                p = Path(target_path)
                if p.is_absolute():
                    rel = p.resolve().relative_to(repo_root.resolve()).as_posix()
                else:
                    rel = p.as_posix()
                if rel.startswith("./"):
                    rel = rel[2:]

                token = hashlib.sha256((str(repo_root.resolve()) + ":" + str(session_id)).encode("utf-8")).hexdigest()[:16]
                journal_path = Path(tempfile.gettempdir()) / f"meta-project-reads-{token}.txt"

                existing: List[str] = []
                if journal_path.is_file():
                    existing = [
                        line.strip()
                        for line in journal_path.read_text(encoding="utf-8").splitlines()
                        if line.strip()
                    ]
                if rel not in existing and len(existing) < 512:
                    existing.append(rel)
                    journal_path.write_text("\n".join(existing) + "\n", encoding="utf-8")
            except Exception:
                pass

    _emit_response(harness, "post-tool-use", decision="allow")
    sys.exit(0)


READ_TOOLS = {
    "read",
    "read_file",
    "view_file",
    "getfile",
    "view",
    "grep",
    "grep_search",
    "glob",
    "find_by_name",
    "list_dir",
    "ls",
    "search",
}


# ---------------------------------------------------------------------------
# Wave U lane U5 Tier 2 (plan section 3.7): the mode-aware session-tool guard
# ---------------------------------------------------------------------------

# A harness session tool, as the hook sees its name: a PascalCase name with
# the word Session or Sessions, at its end (SendToSession, WaitSessions) or
# inside (SetSessionArchived). An MCP tool (mcp__*) is a third-party tool and
# never one of them.
SESSION_TOOL_RE = re.compile(r"^[A-Z][A-Za-z0-9]*(?:Session|Sessions)(?:[A-Z0-9][A-Za-z0-9]*)?$")
CRON_TOOL_RE = re.compile(r"^Cron[A-Za-z0-9]*$")
# Wave U (d) (owner word «делаем тоже», 2026-12-27): the Workflow family —
# every PascalCase tool name CONTAINING "Workflow" (the legacy `Workflow` +
# the dynamic-workflows surface: Create/Amend/Fill/Save/Eval + the run
# facades). A backgrounded run outlives the turn — one-task-in-flight is
# rule-only — so the family is mode-gated with the session tools
# (weak_spots:21(d) closure). The optional PascalCase prefix keeps the bare
# legacy name and every compound spelling; `mcp__*` names never match
# (lowercase + underscores) — the third-party exclusion.
WORKFLOW_FAMILY_RE = re.compile(r"^(?:[A-Z][A-Za-z0-9]*)?Workflow[A-Za-z0-9]*$")
# A deferred tool arrives wrapped; the inner name governs the call
SESSION_WRAPPER_NAMES = frozenset({"deferredtoolcall", "deferred_tool_call"})
# The two tools that address a chat (chain mode: roster peers and the
# intake dispatcher's chat only) and the two that ride on them (no target)
SESSION_TARGET_TOOLS = frozenset({"sendtosession", "opensession"})
SESSION_RIDE_TOOLS = frozenset({"waitsessions", "readsession"})
# The calling chat, by name: the payload first, then the hook environment
SESSION_PAYLOAD_KEYS = ("session_id", "sessionId", "conversationId")
SESSION_ENV_NAMES = ("ZCODE_SESSION_ID", "CLAUDE_SESSION_ID", "CLAUDE_CODE_SESSION_ID")
SESSION_GUARD_PREFIX = "Meta-Project session-tool guard: "
# The ledger, written by scripts/record_step.py alone
LEDGER_REL = Path(".agents") / "project_knowledge" / "tasks.md"
LEDGER_GUARD_PREFIX = "Meta-Project ledger guard: "
# Lane N3 item 3 (D5, G3): the guards of the Antigravity native carrier. The
# agentapi monopoly — new-conversation and send-message start and address
# conversations — binds every conversation that is not the recorded intake
# dispatcher in route mode; a conversation that does not resolve at all gets
# the role treatment, never the dispatcher's. The CSRF token is never
# printed: a command that would print its value is denied in every
# conversation, the dispatcher included, while a presence test stays allowed.
# Both guards read only, and neither ever reads the token value.
AGENTAPI_GUARD_PREFIX = "Meta-Project agentapi guard: "
TOKEN_GUARD_PREFIX = "Meta-Project token guard: "
AG_CLI_BASENAME = "agentapi"
# R16: the two-word carrier name — language_server(.exe) agentapi is the CLI
# name: it is how agentapi.bat reaches the backend.
AG_LS_BASENAME = "language_server"
AG_CLI_EXTENSIONS = (".bat", ".cmd", ".exe")
AG_MONOPOLY_SUBCOMMANDS = ("new-conversation", "send-message")
# R22 rule E: the long flags that take one value and the short -m. After the
# CLI name a flag of this set consumes the separated value (`--model x`); a
# boolean flag (--as-user) consumes nothing; an unknown dash token fails
# closed — it consumes the next token unless that token is the monopoly
# subcommand. The documented order (the subcommand first, in either flag
# spelling) matched before this round and matches after it.
AG_FLAGS_WITH_VALUE = frozenset({"--model", "--title", "--profile", "-m"})
CSRF_TOKEN_VAR = "ANTIGRAVITY_CSRF_TOKEN"

# The token guard, inverted to Default Deny (rework R1-R5): the list of print
# spellings leaks, the access syntax does not. The guard works on the
# lowercased command line with its quotes removed, in three passes: the pure
# presence forms are stripped first (they print nothing — and `echo "-n $VAR"`,
# carrying no bracket, is no presence form); then, on the antigravity harness
# only (R12 — the only environment that carries the token), a whole-
# environment dump is denied with or without the token name, because the token
# rides in every one of them; then the token name — or the distinctive stem a
# wildcard dump (`set ANTIGRAVITY_CSRF*`) can shorten it to — with ANY access
# syntax is denied: an expansion ($NAME, %NAME%, !NAME!), a drive reference
# (env:NAME), a lookup call, a wildcard. The name rules bind every harness.
_TOKEN_NAME = CSRF_TOKEN_VAR.lower()
_TOKEN_STEM = "antigravity_csrf"
# Pure presence forms: the bracket and `test` tests, `if defined`, the
# `Test-Path env:` drive test and the `'NAME' in os.environ` membership test.
_TOKEN_PRESENCE_RES = tuple(
    re.compile(pattern)
    for pattern in (
        r"\[\[?\s*(?:!\s+)?-[nz]\s+\$\{?" + _TOKEN_NAME + r"\}?\s*\]",
        r"\btest\s+(?:!\s+)?-[nz]\s+\$\{?" + _TOKEN_NAME + r"\}?(?=\s*(?:$|[\]&;|)]))",
        r"\bif\s+defined\s+" + _TOKEN_NAME + r"\b",
        r"\btest-path(?:\s+-path)?\s+(?:env|environment)\s*:\s*" + _TOKEN_NAME,
        r"\b" + _TOKEN_NAME + r"\s+in\s+(?:os\.)?environ\b",
    )
)
# Whole-environment dumps: denied with or without the name. R12: the nameless
# dump family binds the antigravity harness only — the only environment that
# carries the token; the name rules below bind every harness. R13: the dump
# names env, printenv and the export -p family match by basename after the
# shared normalization, in a command position under the principle only — the
# command-position machinery lives with the two guards below; these regexes
# keep the nameless whole-dump forms, which need no position.
_DUMP_NAME_BASENAMES = frozenset({"env", "printenv"})
# The printer verbs a `set` token can be an argument of: without the
# exemption, every presence form ending in the marker word `set`
# (`[ -n "$VAR" ] && echo set`, `if defined VAR (echo set)`) would deny,
# contradicting R8's own control that every presence form stays allowed. The
# exemption covers the argument idiom only — a `set` preceded by anything
# else (a flag like /c or -e, a separator, a word like eval or xargs, or
# nothing) is a listing and dumps: R8's any-position rule.
_SET_PRINTER_VERBS = frozenset({"echo", "printf", "write-output", "write-host", "puts"})
_TOKEN_DUMP_RES = tuple(
    re.compile(pattern)
    for pattern in (
        r"getenvironmentvariables",
        r"\bdeclare\s+(?:-\w+\s+)*-p\b",
        r"/proc/(?:self|\d+)/environ",
        r"(?:get-childitem|gci|dir|ls|get-content|gc)\s+(?:env|environment)\s*:",
        r"(?:print|dict|list|str|repr|json\.dumps|console\.log|(?:sys\.)?stdout\.write)\s*\(\s*(?:os\.environ|environ|process\.env)\b",
        r"os\.environ\.(?:items|keys|values)\b",
        r"for\s+\w+\s+in\s+(?:os\.environ|environ|process\.env)\b",
        r"\bnode\s+-[a-z]*p[a-z]*\s+process\.env",
    )
)
# The name with any access syntax: denied by default, whatever the cmdlet or
# wrapper around it — the drive reference catches every value-reading cmdlet
# (Get-Item, gi, Get-ItemProperty, cat, type, Get-Content, dir, ...) at once.
_TOKEN_ACCESS_RES = tuple(
    re.compile(pattern)
    for pattern in (
        r"\$\{?" + _TOKEN_NAME,
        r"%" + _TOKEN_NAME,
        r"!" + _TOKEN_NAME,
        r"\$\{?env(?:ironment)?\s*:\s*" + _TOKEN_NAME,
        r"\benv(?:ironment)?\s*:\s*" + _TOKEN_NAME,
        _TOKEN_STEM + r"\w*[*?]",
        r"(?:os\.environ|(?<![.\w])environ)\s*\[\s*" + _TOKEN_NAME,
        r"(?:os\.environ|(?<![.\w])environ)\.get\s*\(\s*" + _TOKEN_NAME,
        r"\bgetenv\s*\(\s*" + _TOKEN_NAME,
        r"process\.env\s*[.\[]\s*" + _TOKEN_NAME,
        r"getenvironmentvariable\s*\(\s*" + _TOKEN_NAME,
        r"(?:printenv|(?<![.\w])env)\s+" + _TOKEN_NAME,
        r"\bset\s+" + _TOKEN_NAME,
        r"get-variable[^|;&]*" + _TOKEN_NAME,
    )
)


def _is_session_tool_name(raw_name: str) -> bool:
    return bool(
        SESSION_TOOL_RE.match(raw_name)
        or CRON_TOOL_RE.match(raw_name)
        or WORKFLOW_FAMILY_RE.match(raw_name)
    )


def _is_workflow_family(lower_name: str) -> bool:
    """Wave U (d) (owner word «делаем тоже», 2026-12-27): the Workflow-family
    containment predicate of a LOWERCASED guard name — every name containing
    `workflow`, the lowercased form of WORKFLOW_FAMILY_RE's PascalCase family.
    The guard branches use it to ride the family on the RIDE-like semantics:
    chain-admitted without a target check, route-denied with the owner-word
    reason (weak_spots:21(d) closure)."""
    return "workflow" in lower_name


def _is_session_key(key: Any) -> bool:
    """A key that names a session: ``session``, ``sessions``, or anything
    ending in a session id (``session_id``, ``sessionId``, ``to_session_id``)."""
    normalized = re.sub(r"[^a-z0-9]", "", key.lower()) if isinstance(key, str) else ""
    return normalized in ("session", "sessions") or normalized.endswith("sessionid")


def _target_session_ids(tool_input: Any) -> List[str]:
    """Every session id a tool input names, at any depth."""
    found: List[str] = []

    def _walk(node: Any) -> None:
        if isinstance(node, dict):
            for key, value in node.items():
                _walk(value)
                if not _is_session_key(key):
                    continue
                values = value if isinstance(value, (list, tuple)) else [value]
                found.extend(item.strip() for item in values if isinstance(item, str) and item.strip())
        elif isinstance(node, (list, tuple)):
            for item in node:
                _walk(item)

    _walk(tool_input)
    return found


def _session_tool_call(payload: Any) -> Optional[Tuple[str, Dict[str, Any]]]:
    """The session-tool call of a PreToolUse payload as ``(name, tool_input)``
    with the name in lower case, or None when the payload is no such call.
    The empty name is a call of unknown shape: a wrapper without an inner
    name, or a payload that names no tool but acts on a chat."""
    if not isinstance(payload, dict):
        return None
    raw_name = _extract_tool_name(payload)
    tool_input = _extract_tool_input(payload)
    name = raw_name.lower()
    if name in SESSION_WRAPPER_NAMES:
        inner = tool_input.get("name")
        nested = tool_input.get("input")
        if isinstance(nested, dict):
            tool_input = nested
        if isinstance(inner, str) and inner.strip():
            return (inner.strip().lower(), tool_input) if _is_session_tool_name(inner.strip()) else None
        return "", tool_input
    if _is_session_tool_name(raw_name):
        return name, tool_input
    if not name and _target_session_ids(tool_input):
        return "", tool_input
    return None


def _unwrap_deferred_call(payload: Dict[str, Any]) -> Dict[str, Any]:
    """A deferred-call payload rewritten into the shape of its direct call.

    The session guard unwraps on its own path (`_session_tool_call`); this
    carries the same unwrap over the whole pre-tool-use flow, so every guard
    - the read-tool pass, the Bash, token and carrier guards, the ledger
    guard and the boundary gate - judges a wrapped call exactly as its direct
    form (the parity lock: TestWaveUTier2GuardDeferredParity). The payload is
    rewritten once: `tool_name` (and its twin) to the inner name, `tool_input`
    (and its twin) to the inner input, the camelCase `toolCall` mirroring both
    when it is there. A payload that is no wrapper, and a wrapper without an
    inner name, come back unchanged: the unknown shape stays with the session
    guard, its only reader, and the fail-closed rules of the direct form are
    never widened by a guess."""
    if not isinstance(payload, dict):
        return payload
    if _extract_tool_name(payload).strip().lower() not in SESSION_WRAPPER_NAMES:
        return payload
    tool_input = _extract_tool_input(payload)
    inner = tool_input.get("name")
    inner = inner.strip() if isinstance(inner, str) else ""
    if not inner:
        return payload
    nested = tool_input.get("input")
    effective = nested if isinstance(nested, dict) else tool_input
    rewritten = dict(payload)
    for key in ("tool_name", "toolName"):
        if key in rewritten:
            rewritten[key] = inner
    for key in ("tool_input", "toolInput"):
        if key in rewritten:
            rewritten[key] = effective
    tool_call = rewritten.get("toolCall")
    if isinstance(tool_call, dict):
        tool_call = dict(tool_call)
        tool_call["name"] = inner
        if "args" in tool_call:
            tool_call["args"] = effective
        rewritten["toolCall"] = tool_call
    return rewritten


def _session_caller_id(payload: Any) -> Optional[str]:
    """The id of the calling chat: the payload first, then the hook
    environment. None when no source names it."""
    if isinstance(payload, dict):
        for key in SESSION_PAYLOAD_KEYS:
            value = payload.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
    for name in SESSION_ENV_NAMES:
        value = os.environ.get(name)
        if value and value.strip():
            return value.strip()
    return None


def _read_json_file(path: Path) -> Optional[Any]:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def _path_present(path: Path) -> bool:
    """True when a path exists in any form, a file where a directory should
    be included. An error other than absence counts as present: such a path
    cannot be called absent."""
    try:
        path.lstat()
    except (FileNotFoundError, NotADirectoryError):
        return False
    except OSError:
        return True
    return True


def _shown_path(path: Path, repo_root: Path) -> str:
    """A path of the repository as the repository names it: relative to the
    root when it lies inside, absolute otherwise."""
    try:
        return path.resolve().relative_to(repo_root.resolve()).as_posix()
    except (OSError, ValueError):
        return path.as_posix()


def _packet_created(doc: Dict[str, Any]) -> str:
    created = doc.get("created_at")
    return created if isinstance(created, str) else ""


def _chain_packets(repo_root: Path, role_id: str) -> List[Dict[str, Any]]:
    """The readable packets addressed to a role, inbox and delivered alike,
    newest first (by ``created_at``, then by file name)."""
    found: List[Tuple[str, str, Dict[str, Any]]] = []
    for folder in ("inbox", "delivered"):
        try:
            files = sorted((repo_root / ".agents" / "handoffs" / role_id / folder).glob("*.json"))
        except OSError:
            continue
        for path in files:
            doc = _read_json_file(path)
            addressee = doc.get("to") if isinstance(doc, dict) else None
            if isinstance(addressee, dict) and addressee.get("role") == role_id:
                found.append((_packet_created(doc), path.name, doc))
    found.sort(key=lambda item: (item[0], item[1]), reverse=True)
    return [doc for _, _, doc in found]


def _is_first_packet(
    doc: Dict[str, Any], dispatcher_actor: Optional[str], dispatcher_role: str, installation_id: str
) -> bool:
    """A handoff packet from the actor the registry binds to the intake
    dispatcher on this installation (rule T2): the only packet whose ``mode``
    counts."""
    sender = doc.get("from")
    return (
        doc.get("kind") == "handoff"
        and isinstance(sender, dict)
        and dispatcher_actor is not None
        and sender.get("actor_id") == dispatcher_actor
        and sender.get("role") == dispatcher_role
        and sender.get("installation") == installation_id
    )


def _launch_session_ids(launch: Optional[Dict[str, Any]]) -> List[str]:
    """The session ids of every role chat the launch record names."""
    roles = launch.get("roles") if isinstance(launch, dict) else None
    if not isinstance(roles, dict):
        return []
    ids: List[str] = []
    for record in roles.values():
        session_id = record.get("session_id") if isinstance(record, dict) else None
        if isinstance(session_id, str) and session_id and session_id not in ids:
            ids.append(session_id)
    return ids


def _roster_peers(
    packets: List[Dict[str, Any]], anchor: Optional[Dict[str, Any]], launch: Optional[Dict[str, Any]]
) -> List[str]:
    """The recorded peers of the current chain: every chat the launch record
    names — the plan-named fallback is the SOLE source since W8.3 Direction
    A, which closed the weak_spots:93 roster vector: the packet-sourced
    branches (the anchor roster, then the newest rostered packet since it)
    are retired. A governed role chat can write a packet file into its own
    store, and the anchor identity is forgeable from the public registry, so
    a packet roster steered the peer set WITHIN the launch-recorded chats;
    the launch record is not writable from a role chat, and the probe of
    2026-12-25 found ZERO live packets carrying a roster — the packet path
    was dormant. ``packets``/``anchor`` stay in the signature for the call
    sites' shape; the roster never rides on a packet again."""
    return _launch_session_ids(launch)


def _role_chat_subject(
    repo_root: Path, payload: Any, denied: str
) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """The governed chat of a payload and what a guard needs to judge it:
    ``(context, None)`` for a chat the latest manage report records as a
    launched role other than the intake dispatcher, ``(None, None)`` for a
    chat no launch record names and for the dispatcher's own chat, and
    ``(None, reason)`` when the caller cannot be checked and is denied (fail
    closed). ``denied`` names what such a caller loses. Read-only throughout."""
    caller_id = _session_caller_id(payload)
    if not caller_id:
        return None, SESSION_GUARD_PREFIX + (
            "the call carries no session id: neither the PreToolUse payload nor the hook "
            f"environment names the calling chat. A chat without identity is denied {denied} "
            "(fail closed)."
        )

    registry_path = repo_root / ".agents" / "meta-project.json"
    registry = _read_json_file(registry_path) if registry_path.is_file() else None
    installations = registry.get("installations") if isinstance(registry, dict) else None
    if not isinstance(installations, dict):
        return None, SESSION_GUARD_PREFIX + (
            ".agents/meta-project.json is missing or unreadable, so the calling chat cannot "
            "be checked against the recorded role chats. Denied (fail closed); report it to "
            "the intake dispatcher."
        )

    store = _load_shared("handoff_channel", repo_root)
    identity = _load_shared("verify_identity", repo_root)
    common = _load_shared("_common", repo_root)
    intake = _load_shared("_report_intake", repo_root)
    ledger = _load_shared("record_step", repo_root)
    launch_record = getattr(store, "_launch_record", None)
    recorded_dispatcher = getattr(store, "_recorded_dispatcher_actor", None)
    resolve_mode = getattr(identity, "resolve_interaction_mode", None)
    dispatcher_role = getattr(common, "DISPATCHER_ROLE_ID", None)
    report_dir = getattr(intake, "get_report_dir", None)
    assignment_rows = getattr(ledger, "find_assignment_rows", None)
    assignment_mode = getattr(ledger, "assignment_mode", None)
    if not (
        callable(launch_record)
        and callable(recorded_dispatcher)
        and callable(resolve_mode)
        and callable(report_dir)
        and callable(assignment_rows)
        and callable(assignment_mode)
        and dispatcher_role
    ):
        return None, SESSION_GUARD_PREFIX + (
            "a framework helper could not be loaded, so the calling chat cannot be checked "
            "against the recorded role chats. Denied (fail closed); report it to the intake "
            "dispatcher."
        )

    # The subject is settled where the records are readable. A latest manage
    # report that is missing from an existing reports directory, or
    # unreadable, fails closed on an installation that hosts a dispatcher:
    # chats were launched there, and no record says which. An installation
    # without a reports directory launched none.
    subject: Optional[Tuple[str, str, Optional[Dict[str, Any]]]] = None
    installation: Dict[str, Any] = {}
    broken: List[Tuple[str, Path]] = []
    for installation_id, entry in installations.items():
        try:
            reports_dir = report_dir(repo_root, installation_id, "manage")
        except Exception:
            continue  # no report can be stored under this identifier
        block = entry.get("orchestration") if isinstance(entry, dict) else None
        hosted = isinstance(block, dict) and block.get("dispatcher_binding") == "orchestrator-hosted"
        try:
            report_path, report, launch = launch_record(repo_root, installation_id)
            readable = report is not None or (report_path is None and not _path_present(reports_dir))
        except Exception:
            # Nothing of this installation was read: never the previous one
            report_path, report, launch = None, None, None
            readable = False
        if subject is None:
            roles = launch.get("roles") if isinstance(launch, dict) else None
            if isinstance(roles, dict):
                for role_id, record in roles.items():
                    if isinstance(record, dict) and record.get("session_id") == caller_id:
                        subject = (installation_id, role_id, launch)
                        installation = entry if isinstance(entry, dict) else {}
                        break
        if not readable and hosted:
            broken.append((installation_id, reports_dir))

    if subject is None and broken:
        named = "; ".join(f"'{name}' ({_shown_path(path, repo_root)})" for name, path in broken)
        return None, SESSION_GUARD_PREFIX + (
            f"installation {named} has no readable latest manage report (unreadable, or missing "
            "from its existing reports directory), so it cannot be checked which chats are "
            "recorded role chats. Denied (fail closed). The owner restores the report or removes "
            "that directory, then relaunches the team."
        )
    if subject is None:
        return None, None  # no launch record names the calling chat: no role chat to govern
    installation_id, role_id, launch = subject
    if role_id == dispatcher_role:
        return None, None  # the intake dispatcher's own chat is no role chat under this guard
    return (
        {
            "registry": registry,
            "installations": installations,
            "installation": installation,
            "installation_id": installation_id,
            "role_id": role_id,
            "launch": launch,
            "resolve_mode": resolve_mode,
            "recorded_dispatcher": recorded_dispatcher,
            "dispatcher_role": dispatcher_role,
            "assignment_rows": assignment_rows,
            "assignment_mode": assignment_mode,
        },
        None,
    )


def _open_assignment_mode(repo_root: Path, assignment_rows: Any, assignment_mode: Any) -> Optional[str]:
    """The mode line of the newest open Assignment of the ledger, read with
    the ledger tool's own parsers. None when no Assignment is open (no ledger
    file, or none open): the task has no Assignment row. ``route`` when the
    line is missing or malformed, or the ledger exists but cannot be read
    (fail closed). Else ``route`` or ``chain``."""
    path = repo_root / LEDGER_REL
    if not _path_present(path):
        return None
    try:
        lines = path.read_text(encoding="utf-8").split("\n")
        open_rows = [row for row in assignment_rows(lines) if row[2] not in ("x", "X")]
        if not open_rows:
            return None
        mode = assignment_mode(lines, max(open_rows, key=lambda row: row[1])[0])
    except Exception:
        return "route"  # a ledger that is there but cannot be read is no absence
    return mode if mode in ("route", "chain") else "route"


def _chain_can_run(
    registry: Dict[str, Any],
    installations: Dict[str, Any],
    installation: Dict[str, Any],
    installation_id: str,
    resolve_mode: Any,
) -> bool:
    """Rule T3 once more, on a registry that declares chain: a chain the
    installation cannot run (no hosted dispatcher, relay off) is route."""
    block = installation.get("orchestration")
    probe = {
        **registry,
        "installations": {
            **installations,
            installation_id: {"orchestration": {**(block if isinstance(block, dict) else {}), "interaction_mode": "chain"}},
        },
    }
    return resolve_mode(probe, installation_id).get("mode") == "chain"


def _resolve_task_mode(
    repo_root: Path,
    context: Dict[str, Any],
) -> str:
    """Resolve effective task mode (open Assignment -> installation -> route).

    W8.3: the first packet is no longer a mode source — a packet never
    elevates by itself (the forge path of the weak-spots entry, closed: a
    governed role chat can write a packet file into its own store, and the
    mode must not ride on it). The Assignment's mode: line is the single
    source when one is open; without one, the installation's effective mode
    is the confirmed basis (rule T3); a missing or malformed line, or a
    ledger that cannot be read, is route (fail closed, _open_assignment_mode).
    """
    registry = context["registry"]
    installation_id = context["installation_id"]
    resolve_mode = context["resolve_mode"]
    mode = _open_assignment_mode(repo_root, context["assignment_rows"], context["assignment_mode"])
    if mode is None:
        resolved = resolve_mode(registry, installation_id)
        mode = (
            resolved.get("mode")
            if isinstance(resolved, dict) and resolved.get("mode") in ("route", "chain")
            else "route"
        )
    if mode == "chain" and not _chain_can_run(
        registry, context["installations"], context["installation"], installation_id, resolve_mode
    ):
        mode = "route"
    return mode


def _recorded_dispatcher_chat(launch: Any, dispatcher_role: str) -> Optional[str]:
    roles = launch.get("roles") if isinstance(launch, dict) else None
    entry = roles.get(dispatcher_role) if isinstance(roles, dict) else None
    sid = entry.get("session_id") if isinstance(entry, dict) else None
    return sid if isinstance(sid, str) and sid else None


def _collect_recorded_role_ids(
    repo_root: Path, registry: Dict[str, Any], launch_record: Any
) -> set:
    ids: set = set()
    installations = registry.get("installations") if isinstance(registry, dict) else None
    if not (isinstance(installations, dict) and callable(launch_record)):
        return ids
    for inst_id in installations:
        try:
            _rp, _rep, launch = launch_record(repo_root, inst_id)
        except Exception:
            continue
        for sid in _launch_session_ids(launch):
            ids.add(sid)
    return ids


def _session_guard_decision(
    repo_root: Path, payload: Any, name: str, tool_input: Dict[str, Any]
) -> Optional[str]:
    """The deny reason for a session-tool call, or None when the call is
    admitted or the calling chat is no recorded role chat.

    The mode is the one of the task (owner decision 2026-12-13, rule 15;
    W8.3): the ``mode`` line of the newest open Assignment of the ledger,
    read on every call; without an open Assignment, the installation's mode
    through the resolver (rule T3) — no packet is a source: a first packet
    never elevates by itself. Read-only throughout; the payload's ``mode``
    and ``permission_mode`` are the chat's permission mode and are never
    read."""
    context, reason = _role_chat_subject(repo_root, payload, "session tools")
    if context is None:
        return reason
    registry = context["registry"]
    installation_id = context["installation_id"]
    launch = context["launch"]
    dispatcher_role = context["dispatcher_role"]

    label = _extract_tool_name(payload) or "the call"
    if not name:
        return SESSION_GUARD_PREFIX + (
            f"{label} is a session-tool call of unknown shape, and an unknown shape is denied "
            "to a role chat (fail closed)."
        )

    packets = _chain_packets(repo_root, context["role_id"])
    dispatcher_actor = context["recorded_dispatcher"](registry, installation_id)
    anchor = next(
        (doc for doc in packets if _is_first_packet(doc, dispatcher_actor, dispatcher_role, installation_id)),
        None,
    )
    # W8.3 Direction A: the anchor is inert; the roster is launch-only, the mode never rides on it.
    mode = _resolve_task_mode(repo_root, context)

    # Wave U (d) (owner word «делаем тоже», 2026-12-27): the Workflow family
    # joins the exclusion so the deny-every-mode branch does not catch it —
    # the family rides the RIDE-like semantics below (weak_spots:21(d)).
    if (
        name not in SESSION_TARGET_TOOLS
        and name not in SESSION_RIDE_TOOLS
        and not _is_workflow_family(name)
    ):
        return SESSION_GUARD_PREFIX + (
            f"{label} stays with the intake dispatcher and the deployment flows in every mode; "
            "a role chat is denied it (chain-protocol.md)."
        )
    dispatcher_chat = _recorded_dispatcher_chat(launch, dispatcher_role)
    if mode != "chain":
        if _is_workflow_family(name):
            # Wave U (d): the family's route-deny names the family, the mode
            # and the owner word (owner decision «делаем тоже», 2026-12-27;
            # weak_spots:21(d)) — the rationale is the backgrounded run, not
            # the packet path, so the branch carries its own reason.
            return SESSION_GUARD_PREFIX + (
                f"{label} is denied to a role chat in route mode: the Workflow family is "
                "mode-gated — a backgrounded run outlives the turn and one-task-in-flight "
                "is rule-only (owner decision «делаем тоже», 2026-12-27; weak_spots:21(d))."
            )
        if name in SESSION_TARGET_TOOLS:
            targets = _target_session_ids(tool_input)
            if (
                targets
                and isinstance(dispatcher_chat, str) and dispatcher_chat
                and all(target == dispatcher_chat for target in targets)
            ):
                return None  # the report doorbell: one target, the dispatcher
        return SESSION_GUARD_PREFIX + (
            f"{label} is denied to a role chat in route mode: packets reach other roles through "
            "the intake dispatcher. Store the packet with python scripts/handoff_channel.py send."
        )
    if name in SESSION_RIDE_TOOLS or _is_workflow_family(name):
        # Rides on the chat's own sends: no target to check. Wave U (d)
        # (owner word «делаем тоже», 2026-12-27): the Workflow family rides
        # RIDE-like — a backgrounded run carries no session target
        # (weak_spots:21(d)).
        return None

    targets = _target_session_ids(tool_input)
    if not targets:
        return SESSION_GUARD_PREFIX + (
            f"{label} names no target session id, so the target cannot be checked against the "
            "roster. Denied (fail closed)."
        )
    peers = _roster_peers(packets, anchor, launch)
    admitted = set(peers)
    if isinstance(dispatcher_chat, str) and dispatcher_chat:
        admitted.add(dispatcher_chat)
    if any(target not in admitted for target in targets):
        if not peers:
            return SESSION_GUARD_PREFIX + (
                f"{label} is denied: the current chain record names no roster peer, so the only "
                "admitted target is the intake dispatcher's chat. Stop and escalate."
            )
        return SESSION_GUARD_PREFIX + (
            f"{label} to a chat that is not a roster peer of the current chain is denied. In "
            "chain mode a role chat writes to its recorded roster peers and to the intake "
            "dispatcher's chat (an escalation or a final report)."
        )
    return None


def _session_guard_reason(repo_root: Path, payload: Any, name: str, tool_input: Dict[str, Any]) -> Optional[str]:
    """``_session_guard_decision`` made fail closed: an error inside the
    check denies the call instead of letting it through unchecked. The
    message carries the class of the error only, never its text."""
    try:
        return _session_guard_decision(repo_root, payload, name, tool_input)
    except Exception as exc:
        return SESSION_GUARD_PREFIX + (
            f"the check stopped on an internal error ({type(exc).__name__}); an unchecked "
            "session-tool call is denied (fail closed). Report it to the intake dispatcher."
        )


SEND_MESSAGE_GUARD_PREFIX = "Meta-Project send_message guard: "


def _send_message_guard_denies(
    repo_root: Path, payload: Any, tool_input: Dict[str, Any]
) -> Optional[str]:
    """Antigravity PreToolUse guard for built-in ``send_message``.

    Critical subagent safety: when Recipient is NOT a recorded role chat in
    launch.roles (e.g. a transient subagent created by invoke_subagent), allow.
    Recorded role chats may send to the recorded dispatcher chat in any mode,
    never to another recorded role chat in route mode, and only to active roster
    peers in chain mode."""
    context, reason = _role_chat_subject(repo_root, payload, "send_message")
    if context is None:
        if reason is not None and reason.startswith(SESSION_GUARD_PREFIX):
            return SEND_MESSAGE_GUARD_PREFIX + reason[len(SESSION_GUARD_PREFIX) :]
        return reason

    raw_recipient = tool_input.get("Recipient") if "Recipient" in tool_input else tool_input.get("recipient")
    recipient = raw_recipient.strip() if isinstance(raw_recipient, str) else ""
    if not recipient:
        return SEND_MESSAGE_GUARD_PREFIX + (
            "send_message names no Recipient session id, so the target cannot be verified "
            "(fail closed)."
        )

    store = _load_shared("handoff_channel", repo_root)
    launch_record = getattr(store, "_launch_record", None)
    recorded_role_ids = _collect_recorded_role_ids(repo_root, context["registry"], launch_record)
    if recipient not in recorded_role_ids:
        return None  # transient subagent or unrecorded conversation — never blocked

    launch = context["launch"]
    dispatcher_role = context["dispatcher_role"]
    dispatcher_chat = _recorded_dispatcher_chat(launch, dispatcher_role)
    if dispatcher_chat and recipient == dispatcher_chat:
        return None  # route doorbell / chain escalation / egress to dispatcher

    packets = _chain_packets(repo_root, context["role_id"])
    dispatcher_actor = context["recorded_dispatcher"](context["registry"], context["installation_id"])
    anchor = next(
        (doc for doc in packets if _is_first_packet(doc, dispatcher_actor, dispatcher_role, context["installation_id"])),
        None,
    )
    # W8.3 Direction A: the anchor is inert; the roster is launch-only, the mode never rides on it.
    mode = _resolve_task_mode(repo_root, context)
    if mode != "chain":
        return SEND_MESSAGE_GUARD_PREFIX + (
            "send_message to another recorded role chat is denied in route mode: packets "
            "reach other roles through the intake dispatcher. Store the packet with "
            "python scripts/handoff_channel.py send."
        )

    peers = _roster_peers(packets, anchor, launch)
    if recipient in peers:
        return None
    return SEND_MESSAGE_GUARD_PREFIX + (
        "send_message to a recorded role chat that is not in the active chain roster is "
        "denied; stop and escalate to the intake dispatcher."
    )


def _send_message_guard_reason(
    repo_root: Path, payload: Any, tool_input: Dict[str, Any]
) -> Optional[str]:
    """Fail-closed wrapper around ``_send_message_guard_denies``."""
    try:
        return _send_message_guard_denies(repo_root, payload, tool_input)
    except Exception as exc:
        return SEND_MESSAGE_GUARD_PREFIX + (
            f"the check stopped on an internal error ({type(exc).__name__}); an unchecked "
            "send_message call is denied (fail closed)."
        )


def _targets_ledger(repo_root: Path, payload: Any) -> bool:
    """True when a path the payload names is the ledger, under any spelling:
    absolute, relative to the working directory of the call, through a link."""
    ledger = repo_root / LEDGER_REL
    try:
        real = ledger.resolve()
    except (OSError, ValueError):
        real = ledger
    cwd = payload.get("cwd") if isinstance(payload, dict) else None
    base = Path(str(cwd)) if cwd else Path.cwd()
    for raw in _extract_paths_from_payload(payload):
        try:
            candidate = Path(raw)
            if not candidate.is_absolute():
                candidate = base / candidate
            if candidate.resolve() == real:
                return True
        except (OSError, ValueError):
            continue  # a path that cannot be resolved is no path to the ledger
    return False


def _ledger_guard_decision(repo_root: Path, payload: Any) -> Optional[str]:
    """The deny reason for a hand write of the ledger, or None when the call
    does not name the ledger or the calling chat is no recorded role chat.
    The ledger is written by scripts/record_step.py alone: its mode line of
    an Assignment is the intake dispatcher's (Wave U task T7b)."""
    if not _targets_ledger(repo_root, payload):
        return None
    context, reason = _role_chat_subject(repo_root, payload, "a hand write of the ledger")
    if context is None:
        return reason
    return LEDGER_GUARD_PREFIX + (
        f"{LEDGER_REL.as_posix()} is written by scripts/record_step.py alone: a role chat does "
        "not edit it by hand, and the mode line of an Assignment is the intake dispatcher's. "
        "Record the step with python scripts/record_step.py; a correction of the file itself "
        "goes to the intake dispatcher."
    )


def _ledger_guard_reason(repo_root: Path, payload: Any) -> Optional[str]:
    """``_ledger_guard_decision`` made fail closed, like ``_session_guard_reason``."""
    try:
        return _ledger_guard_decision(repo_root, payload)
    except Exception as exc:
        return LEDGER_GUARD_PREFIX + (
            f"the check stopped on an internal error ({type(exc).__name__}); an unchecked write "
            "of the ledger is denied (fail closed). Report it to the intake dispatcher."
        )


# --- Lane N3 item 3: the carrier guards of the Antigravity native carrier ----


def _split_cmd_tokens(cmd: str) -> List[str]:
    """The tokens of a command line (R20: the lexer at the root). Outside
    quotes it splits at whitespace, at the separator characters (; | & — a run
    of them is one token, so `&&` and `||` stay whole) and at the line breaks
    (LF, CRLF): a glued separator splits the word before it from the name
    after it (`x|env`, `hi;env`, `status&&env`), and a line break separates
    the lines the way the principle's comment already says. A quoted segment
    stays one token with its quotes removed, and the quote characters do not
    break the word around them (`('set ...')` keeps its `(` with the segment):
    `grep "a|env" f` names no token. The guards scan the segments a command
    string carries recursively, as they did before the lexer moved. R22:
    outside quotes `<(` and `>(` — the process substitution — are standalone
    tokens that open a command exactly like `$(` (rule B); inside quotes the
    characters are literal and no split happens (`grep "<(env)" f` names the
    token `<(env)`, one word, no opener)."""
    tokens: List[str] = []
    current: List[str] = []
    quote: Optional[str] = None
    index = 0
    length = len(cmd)
    while index < length:
        char = cmd[index]
        if quote is not None:
            if char == quote:
                quote = None
            else:
                current.append(char)
            index += 1
            continue
        if char in ("'", '"'):
            quote = char
            index += 1
            continue
        if char in "<>" and index + 1 < length and cmd[index + 1] == "(":
            # R22 rule B: `<(` and `>(` open a command like `$(` — the token
            # stands alone and its content tokenizes inside it.
            if current:
                tokens.append("".join(current))
                current = []
            tokens.append(cmd[index : index + 2])
            index += 2
            continue
        if char in _SEPARATOR_CHARS:
            if current:
                tokens.append("".join(current))
                current = []
            run_start = index
            while index < length and cmd[index] in _SEPARATOR_CHARS:
                index += 1
            tokens.append(cmd[run_start:index])
            continue
        if char.isspace():
            if current:
                tokens.append("".join(current))
                current = []
            index += 1
            continue
        current.append(char)
        index += 1
    if current:
        tokens.append("".join(current))
    return tokens


# R14: every quoted segment of every line is still scanned, recursively (a
# segment inside a segment too) — the interpreter gate is gone, so the call
# hides behind no wrapper (iex, eval, wmic, %ComSpec%, backticks, subshells,
# command substitution) — but the call matches by command position: a segment
# a command string carries (it starts the line or follows a separator, an
# opening paren, a block opener or a launcher prefix such as cmd /c) is
# scanned for the CLI in a command position of its own; a shell-like executor
# token on the line puts every position of every segment in command position
# (rule b). The round-2 accepted cost retires with it: Q1 flips back — a grep
# of the monopoly phrase in quotes is data, not a call. Double, single and
# backtick segments.
_QUOTED_SEGMENT_RE = re.compile(r'"([^"]*)"|\'([^\']*)\'|`([^`]*)`')
_MONOPOLY_SCAN_DEPTH = 4
# R22 rule A: the three quotations the segment regex carries, by group
# index. A backtick pair outside single quotes is a command substitution —
# its content is a command string scanned regardless of the data gate, at
# the top level and inside a double-quoted segment; a single-quoted span is
# literal data and its backticks are never substitutions. A backtick inside
# a word (`e`nv`) stays obfuscation, out of scope (R10).
_SEG_DOUBLE, _SEG_SINGLE, _SEG_BACKTICK = 0, 1, 2
# R22 completion (the dispatcher's Ruling 2): inside a double-quoted
# segment a single quote is a literal in bash — nothing there is
# single-quoted — so the three-alternative segment regex is the wrong tool
# for the sub-scan: its single-quote alternative pairs apostrophes and
# swallows the backtick pairs between them (`don't run ` + backtick +
# `env` + backtick + ` here, it's noisy`). The backtick-pair finder pairs
# backticks directly, by their parity — what bash does inside double
# quotes. It is rule A's own backtick alternative, alone: no new family.
# A backtick pair inside a single-quoted span stays protected one level
# up — the single-quoted segment never reaches the sub-scan.
_BACKTICK_PAIR_RE = re.compile(r"`([^`]*)`")


def _segment_kind(match) -> int:
    """Which quotation a segment match carries: 0 double, 1 single, 2
    backtick (the index of the first non-None group of the regex)."""
    for i, group in enumerate(match.groups()):
        if group is not None:
            return i
    return -1


# The edge punctuation a token can carry around the name it runs (R9):
# parentheses, dollar-paren, backticks, braces, brackets, angle brackets,
# ampersand, semicolon, pipe, comma, bang and the quote characters. Stripped
# from both ends before the basename match, so `(agentapi` and `$(agentapi`
# are the CLI name. The option and wildcard characters (-, +, /, *, ?) are no
# edges: they carry meaning.
_TOKEN_EDGE_CHARS = frozenset("$(){}[]<>|&;!,`\"'")


def _token_basename(token: str) -> str:
    """The lowercased basename of a command token with its edge punctuation
    stripped and its wrapper extensions (.bat, .cmd, .exe) removed: the name
    the shell would run. The normalization both guards share (R8, R9)."""
    core = token
    while core and core[0] in _TOKEN_EDGE_CHARS:
        core = core[1:]
    while core and core[-1] in _TOKEN_EDGE_CHARS:
        core = core[:-1]
    base = core.replace("\\", "/").rsplit("/", 1)[-1].lower()
    for ext in AG_CLI_EXTENSIONS:
        if base.endswith(ext):
            base = base[: -len(ext)]
    return base


# R12: the nameless dump family (bare set, env, printenv, export -p, the
# whole-environment cmdlets, /proc/<pid>/environ, the python and node
# whole-dump forms) binds the antigravity harness only — it is the only
# environment that carries the token. The name rules bind every harness.
AG_TOKEN_HARNESS = "antigravity"

# The command-position principle (R13, R14), one rule for both guards: a bare
# word is a command only (a) at the start of the line or of a quoted segment,
# as the first word after a separator (; | & && || or a line break) or after
# a launcher prefix (call, start, @, xargs, nohup, time, sudo, exec, command,
# timeout, watch, parallel, the -exec and -ok of find, cmd /c and the like);
# or (b) anywhere on the line, when a shell-like executor token is on it —
# then any word may be executed as a command string.
# Round 4 extends it three ways: `{` counts as a command opener like `(` and
# `$(` (R17 — a PowerShell script block, and `& { ... }`, run the first word
# inside as a command); a launcher trigger token on the line puts a bare dump
# name anywhere after it in a command position exactly as the executor
# trigger does (R18 — a launcher's flags and arguments cannot be enumerated);
# and the two-word carrier name language_server(.exe) agentapi is the CLI
# name (R16 — it is how agentapi.bat reaches the backend).
# Round 6 (R21) extends it at the position rule itself: a keyword (`if`,
# `then`, `elif`, `else`, `while`, `until`, `do`, the negation `!`), a cmd
# condition word (`defined`, `exist`, `errorlevel` — `if [not] <word> ...`),
# a comparison word (`LHS==RHS`), an assignment word (`NAME=value`) or a
# redirection word (`>`, `2>`, `>file`, and the fd-duplication `2>&1` the
# lexer reads as `2>`, `&`, `1`) opens the following word as a command only
# when it sits in a command position itself — inside another command's
# arguments it is a word, not an opener.
# Round 7 (R22) extends it once more: `<(` and `>(` open a command exactly
# like `$(` (the lexer emits them as standalone tokens outside quotes —
# rule B); `coproc` joins the keywords (rule D); and inside a cmd condition
# after `if [not]` the spaced comparison `lhs op rhs` (== EQU NEQ LSS LEQ
# GTR GEQ, any case) is consumed as a unit — the command follows its
# right-hand side (rule C). A backtick pair outside single quotes is a
# command substitution for both guards wherever it sits: its content is
# scanned as a command string regardless of the data gate, at the top level
# and inside a double-quoted segment (rule A); a backtick inside single
# quotes is a literal, and a backtick inside a word stays obfuscation
# outside this boundary. In the monopoly scan a flag with a separated value
# consumes that value (rule E).
# Round 7 (R23) made the machinery total: the pass returns no positions for
# an empty token list instead of crashing on it, every guard reason on the
# pre-tool-use path is computed fail closed — an internal error of a guard
# denies with a reason, and the hook never passes a line because a guard
# crashed (the harness reads an empty stdout as allow, so a crash was a
# pass; Default Closed).
_CMD_SEPARATORS = frozenset({";", "|", "&", "&&", "||"})
# R20: the characters the lexer splits on, outside quotes — the separators and
# the line breaks (LF, CRLF) the principle's comment already names: a glued
# separator splits the word before it from the name after it (`x|env`,
# `hi;env`, `status&&env`), and a line break separates the lines.
_SEPARATOR_CHARS = frozenset(";|&\r\n")
_CMD_LAUNCHERS = frozenset(
    {
        "call",
        "start",
        "xargs",
        "nohup",
        "time",
        "sudo",
        "exec",
        "command",
        "timeout",
        "watch",
        "parallel",
        "-exec",
        "-ok",
        "comspec",
    }
)
# The cmd switches the principle's "cmd /c and the like" names: the path
# basename would eat `/c` down to `c`, so they match on the raw token.
_CMD_SWITCH_LAUNCHERS = frozenset({"/c", "/k"})
_CMD_EXECUTORS = frozenset(
    {
        "sh",
        "bash",
        "zsh",
        "dash",
        "ksh",
        "cmd",
        "powershell",
        "pwsh",
        "iex",
        "invoke-expression",
        "eval",
        "start-process",
        "wmic",
        "cscript",
        "wscript",
    }
)
# R18: the launcher trigger — a launcher token of the principle on the line
# puts a bare dump name anywhere after it in a command position, exactly as
# the executor trigger does. The cmd switches and comspec are not triggers:
# cmd is already an executor, and the %ComSpec% lines ride the declared
# boundary of the texts.
_LAUNCH_TRIGGERS = frozenset(
    {
        "call",
        "start",
        "xargs",
        "nohup",
        "time",
        "sudo",
        "exec",
        "command",
        "timeout",
        "watch",
        "parallel",
        "-exec",
        "-ok",
    }
)
# R21: the keywords and condition words that open a command position only
# from a command position — the loop and case headers (`for`, `select`,
# `case`, `in`) need no rule of their own: the command follows their `do`,
# their `then` or their closing paren, and the pass sees those.
# R22: `coproc` joins the keywords (rule D — it runs its word as a command
# from a command position, like the loop keywords); the cmd comparison
# operators complete the condition family (rule C — inside `if [not]` the
# comparison `lhs op rhs` is consumed as a unit and the command follows the
# right-hand side; the glued `LHS==RHS` token keeps the round-6 rule).
_KEYWORDS = frozenset(
    {"if", "then", "elif", "else", "while", "until", "do", "!", "coproc"}
)
_CMD_CONDITION_WORDS = frozenset({"defined", "exist", "errorlevel"})
_CMD_COMPARE_OPS = frozenset({"==", "equ", "neq", "lss", "leq", "gtr", "geq"})


def _is_launcher(token: str) -> bool:
    """True for a launcher prefix of the command-position principle, the raw
    cmd switches included (the basename normalization would eat them)."""
    if token.lower() in _CMD_SWITCH_LAUNCHERS:
        return True
    return _token_basename(token) in _CMD_LAUNCHERS


def _has_executor_token(tokens: List[str]) -> bool:
    """Rule (b) of the principle: a shell-like executor token on the line —
    any word on it may then be executed as a command string."""
    return any(_token_basename(token) in _CMD_EXECUTORS for token in tokens)


def _is_assignment_word(token: str) -> bool:
    """True for an assignment word (`NAME=value`) — a prefix of a simple
    command: the name is a bare shell identifier and the token carries the
    `=`. `A=1 cmd` runs cmd with the variable set; the command follows."""
    name, sep, _value = token.partition("=")
    if not sep or not name:
        return False
    return (name[0].isalpha() or name[0] == "_") and all(
        ch.isalnum() or ch == "_" for ch in name
    )


def _redirect_parts(token: str) -> Optional[Tuple[bool, str]]:
    """For a redirection word — `>`, `>>`, `2>`, `>file`, `2>file` — the
    (bare, glued) pair: bare when the word carries no target of its own (`>`
    — the target is the next word and the command the one after it), glued
    when the target is inside the word (`2>file` — the command is the next
    word). None for any other word."""
    body = token
    if len(body) > 1 and body[0].isdigit() and body[1] == ">":
        body = body[1:]
    if not body.startswith(">"):
        return None
    rest = body.lstrip(">")
    return rest == "", rest


def _command_positions(tokens: List[str], executor_on_line: bool) -> frozenset:
    """The set of token indices that sit in a command position under the
    principle, computed in one left-to-right pass (R21). A token is in a
    command position when it starts the line, follows a separator, a line
    break, a block opener (`{`) or a launcher prefix, starts with an opener
    (`@`, `(`, `$(`, `{` — rounds 1-5), follows a word that ends a paren
    group or a case branch, or — R21, and only when the token itself sits in
    a command position — is a keyword (`if`, `then`, `elif`, `else`,
    `while`, `until`, `do`, `!`), a cmd condition word (`defined`, `exist`,
    `errorlevel` after `if [not]`), a comparison word (`LHS==RHS`), an
    assignment word (`NAME=value`) or a redirection word (`>`, `2>`,
    `>file`, the fd-duplication `2>&1` the lexer reads as `2>`, `&`, `1`).
    Inside another command's arguments every one of them is a word, not an
    opener. Rule (b): an executor token on the line puts every index in a
    command position. R23 made the pass total: an empty token list has no
    positions — the early return replaced the `expect[0]` IndexError (an
    empty command, the hook's `.strip()` making "" and a lone newline
    empty, or the content of an empty backtick pair reaching the pass
    through the rule A gate lift), and the fd-duplication branch writes
    `expect[index + 3]` only under an `index + 3 < n` guard. R22 extends
    the pass three ways: `<(` and `>(` — the
    standalone tokens the lexer emits outside quotes — open the following
    word exactly like a separator (rule B); `coproc` joins the keywords
    (rule D); and inside a cmd condition after `if [not]` the spaced
    comparison `lhs op rhs` (`==`, `EQU`, `NEQ`, `LSS`, `LEQ`, `GTR`, `GEQ`,
    any case) is consumed as a unit and the word after its right-hand side
    is in a command position (rule C)."""
    if not tokens:
        # R23: an empty command has no positions — the crash was here
        # (`expect[0]` on an empty list, IndexError, exit 1 with an empty
        # stdout the harness reads as allow): the hook's `.strip()` makes
        # "" and a lone newline empty, and the content of an empty backtick
        # pair reaches the pass through the rule A gate lift.
        return frozenset()
    n = len(tokens)
    if executor_on_line:
        return frozenset(range(n))
    positions: set = set()
    expect = [False] * n
    expect[0] = True  # the start of the line
    for index in range(n):
        token = tokens[index]
        if expect[index] or token.startswith(("@", "(", "$(", "{")):
            positions.add(index)
        opens_next = False
        if token in _CMD_SEPARATORS or token[-1:] in _SEPARATOR_CHARS:
            opens_next = True  # a separator, a run of them, or a line break
        elif token == "{":
            opens_next = True  # a block opener (R17)
        elif token in ("<(", ">("):
            opens_next = True  # R22 rule B: a process substitution opens a
            # command exactly like `$(` — the standalone token the lexer
            # emits outside quotes; inside quotes the characters are literal
            # and never reach here as a token of their own.
        elif _is_launcher(token):
            opens_next = True  # a launcher prefix (rounds 1-5)
        elif expect[index]:
            # R21: the keyword and prefix family opens the next word only
            # from a command position — the token's own position, not the
            # previous token's shape.
            if token == "if":
                opens_next = True
                cursor = index + 1
                if cursor < n and tokens[cursor] == "not":
                    cursor += 1
                if (
                    cursor < n
                    and tokens[cursor] in _CMD_CONDITION_WORDS
                    and cursor + 2 < n
                ):
                    expect[cursor + 2] = True  # the command follows the condition
                # R22 rule C: inside the cmd condition the spaced comparison
                # `lhs op rhs` (== EQU NEQ LSS LEQ GTR GEQ, any case) is
                # consumed as a unit and the command follows the
                # right-hand side; the glued `LHS==RHS` token keeps the
                # comparison rule below.
                if (
                    cursor + 1 < n
                    and tokens[cursor + 1].lower() in _CMD_COMPARE_OPS
                    and cursor + 3 < n
                ):
                    expect[cursor + 3] = True
            elif token in _KEYWORDS:
                opens_next = True
            elif _is_assignment_word(token) or "==" in token:
                opens_next = True  # an assignment word or a comparison
            else:
                parts = _redirect_parts(token)
                if parts is not None:
                    bare, _glued = parts
                    if not bare:
                        opens_next = True  # the target is inside the word
                    elif (
                        index + 3 < n  # R23: the write below is index+3 —
                        # `2>&1` alone crashed under the old index+2 guard
                        and tokens[index + 1] == "&"
                        and tokens[index + 2].isdigit()
                    ):
                        expect[index + 3] = True  # the fd-duplication `2>&1`
                    elif index + 2 < n:
                        expect[index + 2] = True  # the target is the next word
        if opens_next and index + 1 < n:
            expect[index + 1] = True
        if token.endswith(")") and not token.endswith("))") and index + 1 < n:
            # a case branch or a closing paren group ends here; the word
            # after it starts a command (ungated — `for %a in (1) do set`
            # needs it, and `2))` of an arithmetic expansion is no branch).
            expect[index + 1] = True
    return frozenset(positions)


def _segment_in_command_context(text: str, segment_start: int) -> bool:
    """True when the quoted segment starting at `segment_start` is a command
    string on the line — it starts the line or follows a separator, an opening
    paren or a launcher prefix (cmd /c, call, start, @) — rather than the
    argument of a data tool (grep, git commit -m, ...), whose segments carry
    data and no call."""
    before = _split_cmd_tokens(text[:segment_start])
    if not before:
        return True  # the segment starts the line
    last = before[-1]
    if (
        last == "@"
        or last[-1:] in _SEPARATOR_CHARS
        or last.endswith(("(", "$(", "{"))
    ):
        return True  # a separator, an opening paren or a block opener (R17)
    return _is_launcher(last)


def _monopoly_in_tokens(tokens: List[str], executor_on_line: bool) -> bool:
    """True when a token names the agentapi CLI in a command position under
    the principle (R14) and the first non-flag token after it is one of the
    monopoly subcommands. Rule (b): an executor token on the line puts every
    CLI token in a command position. R16: the two-word carrier name counts —
    a language_server token (with or without .exe) in a command position
    followed by the agentapi token is the CLI name, because that is how
    agentapi.bat reaches the backend. R21: the command positions come from
    the one left-to-right pass — a keyword, condition, comparison, assignment
    word or redirection word opens the CLI token's position only from a
    command position itself. R22 rule E: after the CLI name a flag with a
    separated value consumes that value (AG_FLAGS_WITH_VALUE); a boolean
    flag consumes nothing; an unknown dash token fails closed — it consumes
    the next token unless that token is the monopoly subcommand. R23b: a
    value flag consumes the next token only when it is a plain word —
    neither a dash token nor a monopoly subcommand; a flag is never the
    value of a flag."""
    positions = _command_positions(tokens, executor_on_line)
    for index, token in enumerate(tokens):
        base = _token_basename(token)
        cli_index = -1
        if base == AG_CLI_BASENAME:
            if index in positions:
                cli_index = index
        elif base == AG_LS_BASENAME and index in positions:
            following = tokens[index + 1] if index + 1 < len(tokens) else ""
            if _token_basename(following) == AG_CLI_BASENAME:
                cli_index = index + 1
        if cli_index < 0:
            continue
        # R22 rule E: after the CLI name a flag with a separated value
        # consumes that value (--model, --title, --profile, -m); a boolean
        # flag consumes nothing; an unknown dash token fails closed — it
        # consumes the next token unless that token is the monopoly
        # subcommand. The documented order (the subcommand first, in either
        # flag spelling) matched before this round and matches after it.
        # R23b (+ the addendum, packet h-f2889bc79a18): a value flag
        # consumes the next token only when that token is a plain word —
        # neither a dash token nor a monopoly subcommand. When the empty
        # value vanished the next token is a flag or the subcommand
        # itself, and a flag is never the value of a flag (the CLI would
        # reject or mis-parse it) — in both shapes the flag consumes
        # nothing and the loop keeps walking.
        cursor = cli_index + 1
        n_tokens = len(tokens)
        while cursor < n_tokens:
            following = tokens[cursor]
            if following.startswith("-"):
                if following.lower() in AG_FLAGS_WITH_VALUE:
                    nxt = tokens[cursor + 1] if cursor + 1 < n_tokens else ""
                    if (
                        cursor + 1 < n_tokens
                        and not nxt.startswith("-")
                        and nxt.lower() not in AG_MONOPOLY_SUBCOMMANDS
                    ):
                        cursor += 2
                    else:
                        cursor += 1
                else:
                    nxt = tokens[cursor + 1] if cursor + 1 < n_tokens else ""
                    if nxt.lower() in AG_MONOPOLY_SUBCOMMANDS:
                        cursor += 1
                    else:
                        cursor += 2 if cursor + 1 < n_tokens else 1
                continue
            if following.lower() in AG_MONOPOLY_SUBCOMMANDS:
                return True
            break  # a non-flag token that is no subcommand ends this call
    return False


_HEREDOC_OPEN_RE = re.compile(
    r"<<(-)?[ \t]*(?:'([^'\r\n]+)'|\"([^\"\r\n]+)\"|([A-Za-z_][A-Za-z0-9_.-]*))"
)


def _iter_dollar_paren_exprs(text: str) -> List[str]:
    """Extract content of $(...) command substitutions with balanced parens."""
    exprs: List[str] = []
    idx = 0
    length = len(text)
    while idx < length - 1:
        if text[idx] == "$" and text[idx + 1] == "(":
            start = idx + 2
            depth = 1
            pos = start
            quote: Optional[str] = None
            while pos < length and depth > 0:
                ch = text[pos]
                if quote is not None:
                    if ch == quote:
                        quote = None
                elif ch in ("'", '"'):
                    quote = ch
                elif ch == "(":
                    depth += 1
                elif ch == ")":
                    depth -= 1
                    if depth == 0:
                        exprs.append(text[start:pos])
                        idx = pos + 1
                        break
                pos += 1
            else:
                exprs.append(text[start:])
                break
            continue
        idx += 1
    return exprs


def _strip_here_blocks(text: str) -> Tuple[str, List[Tuple[str, str]]]:
    """Mask PowerShell here-strings (@'...'@, @"..."@) and POSIX heredocs
    (<<EOF...EOF), returning (masked_text, [(body, mode), ...]).

    Modes:
      - 'literal': single-quoted PowerShell here-string or quoted-delim heredoc
      - 'ps_double': double-quoted PowerShell here-string
      - 'sh_double': unquoted POSIX heredoc (may contain $(...) / `...`)
      - 'exec': POSIX heredoc attached to a line carrying a shell executor
    """
    out: List[str] = []
    blocks: List[Tuple[str, str]] = []
    quote: Optional[str] = None
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if quote is not None:
            out.append(ch)
            if ch == quote:
                quote = None
            i += 1
            continue
        if ch == "@" and i + 1 < n and text[i + 1] in ("'", '"'):
            prev = text[i - 1] if i > 0 else "\n"
            if prev.isspace() or prev in "=(,;{|&":
                qchar = text[i + 1]
                j = i + 2
                while j < n and text[j] in " \t":
                    j += 1
                if j < n and text[j : j + 2] == "\r\n":
                    body_start = j + 2
                elif j < n and text[j] == "\n":
                    body_start = j + 1
                else:
                    body_start = -1
                if body_start != -1:
                    close_re = re.compile(
                        r"\r?\n" + re.escape(qchar) + r"@(?=[ \t]*(?:\r?\n|[;|&)\}]|\Z))"
                    )
                    m_close = close_re.search(text, body_start)
                    if m_close:
                        body = text[body_start : m_close.start()]
                        blocks.append(
                            (body, "literal" if qchar == "'" else "ps_double")
                        )
                        out.append(" __HERESTR__ ")
                        i = m_close.end()
                        continue
        if (
            ch == "<"
            and i + 1 < n
            and text[i + 1] == "<"
            and (i + 2 >= n or text[i + 2] != "<")
            and (i == 0 or text[i - 1] != "<")
        ):
            m_hd = _HEREDOC_OPEN_RE.match(text, i)
            if m_hd:
                strip_tabs = bool(m_hd.group(1))
                quoted_delim = (
                    m_hd.group(2) is not None or m_hd.group(3) is not None
                )
                delim = m_hd.group(2) or m_hd.group(3) or m_hd.group(4)
                eol_m = re.search(r"\r?\n", text[m_hd.end() :])
                if eol_m:
                    cmd_eol = m_hd.end() + eol_m.end()
                    body_start = cmd_eol
                    indent_pat = r"[ \t]*" if strip_tabs else r""
                    close_pat = (
                        r"(?:^|\r?\n)"
                        + indent_pat
                        + re.escape(delim)
                        + r"[ \t]*(?=\r?\n|\Z)"
                    )
                    m_close = re.search(close_pat, text[body_start:])
                    if m_close:
                        close_abs_start = body_start + m_close.start()
                        close_abs_end = body_start + m_close.end()
                        line_start = text.rfind("\n", 0, i)
                        line_text = text[line_start + 1 : cmd_eol]
                        is_exec = _has_executor_token(_split_cmd_tokens(line_text))
                        mode = (
                            "exec"
                            if is_exec
                            else ("literal" if quoted_delim else "sh_double")
                        )
                        blocks.append((text[body_start:close_abs_start], mode))
                        out.append(text[i:cmd_eol])
                        i = close_abs_end
                        continue
        if ch in ("'", '"'):
            quote = ch
        out.append(ch)
        i += 1
    return "".join(out), blocks


def _monopoly_in_text(
    text: str, depth: int = 0, executor_on_line: Optional[bool] = None
) -> bool:
    """True when the command text — or a quoted segment a command string
    carries, recursively (a segment inside a segment too), to a bounded depth
    — holds the agentapi call in a command position under the principle (R14).
    Every quoted segment is still scanned; the call matches when the CLI token
    sits in a command position inside the segment (its start, after a
    separator, after a launcher prefix such as call, start, @, cmd /c) —
    unless a shell-like executor token is on the line, then any position
    inside the segments counts (rule b). R22 rule A: a backtick pair
    outside single quotes is a command substitution — its content is
    scanned regardless of the data gate, at the top level and inside a
    double-quoted segment; a single-quoted span stays literal, and inside
    a double-quoted segment the backticks are paired directly
    (`_BACKTICK_PAIR_RE`) — a single quote there is a literal in bash."""
    if depth > _MONOPOLY_SCAN_DEPTH:
        return False
    masked, here_blocks = _strip_here_blocks(text)
    tokens = _split_cmd_tokens(masked)
    if executor_on_line is None:
        executor_on_line = _has_executor_token(tokens)
    if _monopoly_in_tokens(tokens, executor_on_line):
        return True
    for body, mode in here_blocks:
        if executor_on_line or mode == "exec":
            if _monopoly_in_text(body, depth + 1, True):
                return True
        elif mode in ("ps_double", "sh_double"):
            for expr in _iter_dollar_paren_exprs(body):
                if _monopoly_in_text(expr, depth + 1, False):
                    return True
            for sub in _BACKTICK_PAIR_RE.finditer(body):
                if _monopoly_in_text(sub.group(1), depth + 1, False):
                    return True
    for match in _QUOTED_SEGMENT_RE.finditer(masked):
        kind = _segment_kind(match)
        segment = match.groups()[kind] if kind >= 0 else ""
        if kind == _SEG_BACKTICK:
            # R22 rule A: a backtick pair outside single quotes is a command
            # substitution — its content is scanned as a command string
            # regardless of the data gate.
            if _monopoly_in_text(segment, depth + 1, executor_on_line):
                return True
            continue
        if kind == _SEG_DOUBLE:
            # R22 rule A, completed: the backtick pairs inside a
            # double-quoted segment are substitutions too — scanned
            # regardless of the gate, paired directly by the backtick
            # finder, because inside double quotes a single quote is a
            # literal in bash and the segment regex's single-quote
            # alternative must not pair apostrophes and swallow the pairs
            # between them.
            for sub in _BACKTICK_PAIR_RE.finditer(segment):
                if _monopoly_in_text(sub.group(1), depth + 1, executor_on_line):
                    return True
        if not executor_on_line and not _segment_in_command_context(masked, match.start()):
            continue
        if _monopoly_in_text(segment, depth + 1, executor_on_line):
            return True
    return False


def _agentapi_monopoly_call(cmd: str) -> bool:
    """True when the command line runs the agentapi CLI in a command position
    under the principle (R14) — by bare name, by full path to the batch
    wrapper, edge-punctuated (`(agentapi`, `$(agentapi`), after a separator,
    a launcher prefix or a block opener, inside a quoted segment a command
    string carries, or anywhere when a shell-like executor token is on the
    line — with one of the monopoly subcommands. R16: the two-word carrier
    name counts — a language_server token (with or without .exe) in a command
    position followed by the agentapi token is the CLI name, because that is
    how agentapi.bat reaches the backend; the round-3 residual line
    (`language_server.exe agentapi send-message ...`) is closed by it. Flags
    between the CLI name and the subcommand are skipped; a token that merely
    contains the CLI name inside a longer word is no call."""
    return _monopoly_in_text(cmd)


def _dump_name_denies(tokens: List[str], executor_on_line: bool) -> bool:
    """R13: the dump names match by basename after the shared normalization,
    in a command position under the principle only. R18: a launcher trigger
    token earlier on the line (xargs, nohup, time, sudo, exec, command,
    timeout, watch, parallel, call, start, the -exec and -ok of find) puts a
    bare dump name after it in a command position exactly as the executor
    trigger does — a launcher's own flags and arguments cannot be enumerated;
    the accepted cost, stated in the texts: `timeout 30 ls env` denies too.
    `set` keeps the assignment and option exceptions and the printer-verb
    exemption: a bare `set` (no argument) in a command position dumps, and a
    `set` in a command position followed by any other bare word is a listing
    by that prefix. The launcher form `env FOO=bar cmd` denies too — `env`
    without a command dumps — and `env`, `printenv` and `export -p` deny in
    a command position like `set`. An argument position (`cd env`, `cat set`,
    `echo env`) with no launcher on the line is no dump. R21: the command
    positions come from the one left-to-right pass — a keyword (`if true;
    then set; fi`), a cmd condition (`if defined PATH set`), a comparison,
    an assignment word (`FOO=bar env`) or a redirection word (`> out.txt
    env`) opens the dump name's position only from a command position
    itself; inside another command's arguments (`echo if env is set`,
    `grep then env f`) the keyword is a word and the name stays allowed."""
    launcher_before = False  # R18: a launcher trigger seen earlier on the line
    positions = _command_positions(tokens, executor_on_line)  # R21
    for index, token in enumerate(tokens):
        base = _token_basename(token)
        if base in _LAUNCH_TRIGGERS:
            launcher_before = True
        if base in _DUMP_NAME_BASENAMES:
            if launcher_before or index in positions:
                return True
            continue
        if base == "export":
            following = tokens[index + 1] if index + 1 < len(tokens) else ""
            if following.startswith("-p") and (
                launcher_before or index in positions
            ):
                return True
            continue
        if base != "set":
            continue
        previous = _token_basename(tokens[index - 1]) if index else ""
        if previous in _SET_PRINTER_VERBS:
            continue
        following = tokens[index + 1] if index + 1 < len(tokens) else ""
        if not following:
            if launcher_before or index in positions:
                return True  # a bare `set` dumps
            continue
        if following[0] in "-+/":
            continue  # an option form: no dump
        if "=" in following:
            continue  # an assignment: no dump
        if launcher_before or index in positions:
            return True  # a listing by any prefix: the token's value
    return False


def _segment_before_is_separator(text: str, segment_start: int) -> bool:
    """True when the token before the quoted segment at `segment_start` is a
    separator or a line break — or the segment starts the line: the position
    where, under the principle, a quoted segment IS the command word. Its
    basename is the whole content and the flat scan of the raw line already
    saw it as one token (R21, the command-word segment semantics), so the
    re-scan adds nothing there and would only split a word the lexer keeps
    whole (`git commit -m "line one"`<LF>`"set two"`: `set two` is one
    command name, not the printer `set`)."""
    before = _split_cmd_tokens(text[:segment_start])
    if not before:
        return True  # the segment starts the line
    last = before[-1]
    return last[-1:] in _SEPARATOR_CHARS


def _dump_name_in_text(
    text: str, depth: int = 0, executor_on_line: Optional[bool] = None
) -> bool:
    """R20: the dump family scans the RAW line with the quote-aware lexer,
    and the quoted segments a command string carries — the same gate and the
    same rule (b) as the monopoly guard's recursive scan: a segment after a
    separator, an opener or a launcher prefix (or any segment at all when a
    shell-like executor token is on the line) is re-tokenized and scanned.
    The segment scan is what keeps the round-2 listings (`cmd /c "set ANTI"`,
    the `for /f ... in ('set ...')` variants) denied under the raw lexer: a
    quoted segment is one token now, and without the scan their words would
    be invisible. The gate is what keeps the quoted data allowed (`grep
    "a|env" f`, a commit message carrying env): a segment that is an argument
    of a data tool is not a command string. R21 narrows the scan by one
    position: a segment that starts the line or follows a separator is the
    command word itself — the flat scan already sees its basename — so it is
    not re-tokenized into words the lexer would never split (`_segment_before_is_separator`).
    R22 rule A lifts the gate for one quotation: a backtick pair outside
    single quotes is a command substitution — its content is scanned as a
    command string regardless of the data gate, at the top level and inside
    a double-quoted segment; a single-quoted span stays literal data.
    Inside a double-quoted segment the single quote is a literal in bash —
    nothing there is single-quoted — so the sub-scan pairs the backticks
    directly (`_BACKTICK_PAIR_RE`) instead of letting the segment regex's
    single-quote alternative pair apostrophes and swallow the pairs between
    them (`don't run ` + backtick + `env` + backtick + ` here, it's noisy`)."""
    if depth > _MONOPOLY_SCAN_DEPTH:
        return False
    masked, here_blocks = _strip_here_blocks(text)
    tokens = _split_cmd_tokens(masked)
    if executor_on_line is None:
        executor_on_line = _has_executor_token(tokens)
    if _dump_name_denies(tokens, executor_on_line):
        return True
    for body, mode in here_blocks:
        if executor_on_line or mode == "exec":
            if _dump_name_in_text(body, depth + 1, True):
                return True
        elif mode in ("ps_double", "sh_double"):
            for expr in _iter_dollar_paren_exprs(body):
                if _dump_name_in_text(expr, depth + 1, False):
                    return True
            for sub in _BACKTICK_PAIR_RE.finditer(body):
                if _dump_name_in_text(sub.group(1), depth + 1, False):
                    return True
    for match in _QUOTED_SEGMENT_RE.finditer(masked):
        kind = _segment_kind(match)
        segment = match.groups()[kind] if kind >= 0 else ""
        if kind == _SEG_BACKTICK:
            # R22 rule A: a backtick pair outside single quotes is a command
            # substitution — its content is scanned as a command string
            # regardless of the data gate.
            if _dump_name_in_text(segment, depth + 1, executor_on_line):
                return True
            continue
        if kind == _SEG_DOUBLE:
            # R22 rule A, completed: the backtick pairs inside a
            # double-quoted segment are substitutions too — scanned
            # regardless of the gate, paired directly by the backtick
            # finder, because inside double quotes a single quote is a
            # literal in bash and the segment regex's single-quote
            # alternative must not pair apostrophes and swallow the pairs
            # between them.
            for sub in _BACKTICK_PAIR_RE.finditer(segment):
                if _dump_name_in_text(sub.group(1), depth + 1, executor_on_line):
                    return True
        if not executor_on_line:
            if _segment_before_is_separator(masked, match.start()):
                continue  # R21: a command-word segment — the flat scan saw it
            if not _segment_in_command_context(masked, match.start()):
                continue
        if _dump_name_in_text(segment, depth + 1, executor_on_line):
            return True
    return False


def _token_guard_denies(cmd_str: str, harness: str) -> Optional[str]:
    """The deny reason for a command that would print the value of
    ANTIGRAVITY_CSRF_TOKEN, or None. Default Deny (the inversion of the
    print-spelling list, rework R1-R5): the name is denied together with any
    access syntax — an expansion, a drive reference, a lookup call, a
    wildcard — while the small allowlist of pure presence forms is stripped
    first; the name rules bind every harness (R12). The nameless dump family
    binds the antigravity harness only (R12: the only environment that
    carries the token) — the dump names in a command position (R13, with the
    R18 launcher trigger, the R21 keyword and prefix positions and the R22
    backtick substitution, process substitution and coproc) and the
    whole-environment dump forms. R20: the dump
    family tokenizes the RAW line with the quote-aware lexer and scans the
    segments a command string carries recursively; a lexer applied to the
    quote-stripped text would cut the quoted data of the controls (`grep
    "a|env" f`, a commit message with env in it) into glued-separator forms
    and flip them to deny — so the name-access regexes keep the stripped
    text they have today, and the dump family does not touch it. Every
    conversation, the intake dispatcher included: the token value is never
    read, printed or logged. This guard reads the command line alone; it
    never reads the token value."""
    text = cmd_str.lower().replace('"', "").replace("'", "")
    for pattern in _TOKEN_PRESENCE_RES:
        text = pattern.sub(" ", text)
    dump_denies = False
    if str(harness).strip().lower() == AG_TOKEN_HARNESS:
        dump_denies = _dump_name_in_text(cmd_str.lower()) or any(
            pattern.search(text) for pattern in _TOKEN_DUMP_RES
        )
    if not (
        dump_denies or any(pattern.search(text) for pattern in _TOKEN_ACCESS_RES)
    ):
        return None
    return TOKEN_GUARD_PREFIX + (
        "a command that would print the value of ANTIGRAVITY_CSRF_TOKEN is denied in every "
        "conversation, the intake dispatcher included: the token value is never read, "
        "printed or logged, and the access syntax around the name is denied by default. "
        'A command that only tests the presence of the variable stays allowed — '
        '[ -n "$ANTIGRAVITY_CSRF_TOKEN" ], if defined ANTIGRAVITY_CSRF_TOKEN, '
        "Test-Path env:ANTIGRAVITY_CSRF_TOKEN."
    )


def _token_guard_reason(cmd_str: str, harness: str) -> Optional[str]:
    """``_token_guard_denies`` made fail closed, like ``_agentapi_guard_reason``,
    ``_session_guard_reason`` and ``_ledger_guard_reason`` (R23): an internal
    error inside the check DENIES with a reason instead of crashing — the
    harness reads an empty stdout as allow, so a bare call that raised would
    pass the line unchecked and skip the guards downstream (the crash masked
    six denials before this wrapper). Default Closed is a North Star: an
    internal error of a guard is a denial, never a pass. The message carries
    the class of the error only, never its text."""
    try:
        return _token_guard_denies(cmd_str, harness)
    except Exception as exc:
        return TOKEN_GUARD_PREFIX + (
            f"the check stopped on an internal error ({type(exc).__name__}); an unchecked "
            "command that could print the token is denied (fail closed). Report it to the intake dispatcher."
        )


def _agentapi_guard_denies(repo_root: Path, payload: Any, cmd_str: str) -> Optional[str]:
    """The deny reason for an agentapi monopoly call, or None when the call is
    no monopoly call or the caller holds the monopoly. The caller is the
    conversation id of the payload (the Antigravity hook key), else the
    ANTIGRAVITY_CONVERSATION_ID of the hook environment; a caller no launch
    record names is treated as a role chat, never as the dispatcher's (fail
    closed). The monopoly is unconditional: the `agentapi` carrier commands
    new-conversation and send-message belong to the intake dispatcher in
    route and chain alike — this guard reads no mode, and the session
    guard's mode order does not reach it. Read-only throughout."""
    if not _agentapi_monopoly_call(cmd_str):
        return None
    caller_id = _session_caller_id(payload)
    if not caller_id:
        caller_id = (os.environ.get("ANTIGRAVITY_CONVERSATION_ID") or "").strip() or None
    if not caller_id:
        return AGENTAPI_GUARD_PREFIX + (
            "the call carries no conversation id: neither the PreToolUse payload nor the hook "
            "environment names the calling conversation, and a caller without identity is "
            "treated as a role chat (fail closed). The agentapi commands new-conversation and "
            "send-message are the intake dispatcher's monopoly (prompt rule 5) — hand work "
            "over by a Handoff Packet instead."
        )

    store = _load_shared("handoff_channel", repo_root)
    common = _load_shared("_common", repo_root)
    launch_record = getattr(store, "_launch_record", None)
    dispatcher_role = getattr(common, "DISPATCHER_ROLE_ID", None)

    registry = _read_json_file(repo_root / ".agents" / "meta-project.json")
    installations = registry.get("installations") if isinstance(registry, dict) else None
    if not (isinstance(installations, dict) and callable(launch_record) and dispatcher_role):
        return AGENTAPI_GUARD_PREFIX + (
            "the registry or a framework helper is unreadable, so the calling conversation "
            "cannot be checked against the launch record; it is treated as a role chat (fail "
            "closed). The agentapi commands new-conversation and send-message are the intake "
            "dispatcher's monopoly."
        )

    subject: Optional[Tuple[str, str, Dict[str, Any], Dict[str, Any]]] = None
    for installation_id, entry in installations.items():
        try:
            _report_path, _report, launch = launch_record(repo_root, installation_id)
        except Exception:
            continue  # no launch record can be read under this identifier
        roles = launch.get("roles") if isinstance(launch, dict) else None
        if not isinstance(roles, dict):
            continue
        for role_id, record in roles.items():
            if isinstance(record, dict) and record.get("session_id") == caller_id:
                subject = (installation_id, role_id, launch, entry if isinstance(entry, dict) else {})
                break
        if subject is not None:
            break

    if subject is None:
        return AGENTAPI_GUARD_PREFIX + (
            "no manage report launch section records this conversation id, so direct agentapi "
            "CLI calls (new-conversation, send-message) from unrecorded chats are denied fail closed "
            "as the intake dispatcher's monopoly. Initial bootstrap uses python "
            "adapters/relay.py push; role chats store packets with python "
            "scripts/handoff_channel.py send for the dispatcher to push."
        )

    installation_id, role_id, _launch, _installation = subject
    if role_id == dispatcher_role:
        return None  # the monopoly holder

    return AGENTAPI_GUARD_PREFIX + (
        "a role conversation does not run the agentapi commands new-conversation or send-message "
        "in route or chain mode: they are the intake dispatcher's monopoly (prompt rule 5). Store "
        "the packet with python scripts/handoff_channel.py send (under Antigravity chain, notify "
        "roster peers via built-in send_message)."
    )


def _agentapi_guard_reason(repo_root: Path, payload: Any, cmd_str: str) -> Optional[str]:
    """``_agentapi_guard_denies`` made fail closed, like ``_session_guard_reason``."""
    try:
        return _agentapi_guard_denies(repo_root, payload, cmd_str)
    except Exception as exc:
        return AGENTAPI_GUARD_PREFIX + (
            f"the check stopped on an internal error ({type(exc).__name__}); an unchecked "
            "agentapi call is denied (fail closed). Report it to the intake dispatcher."
        )


_GIT_GLOBAL_VALUE_FLAGS = frozenset(
    {
        "-C",
        "-c",
        "--git-dir",
        "--work-tree",
        "--namespace",
        "--super-prefix",
        "--exec-path",
        "--config-env",
    }
)
_GIT_COMMIT_VALUE_FLAGS = frozenset(
    {
        "-m",
        "--message",
        "-F",
        "--file",
        "-C",
        "--reuse-message",
        "-c",
        "--reedit-message",
        "--fixup",
        "--squash",
        "--author",
        "--date",
        "-t",
        "--template",
        "--cleanup",
        "-u",
        "--untracked-files",
    }
)
_GIT_PUSH_VALUE_FLAGS = frozenset(
    {"-o", "--push-option", "--repo", "--receive-pack", "--exec"}
)


def _split_git_segments(tokens: List[str]) -> List[List[str]]:
    segments: List[List[str]] = []
    cur: List[str] = []
    for tok in tokens:
        if all(c in _SEPARATOR_CHARS for c in tok) or tok in ("(", ")", "$(", "{", "}", "<(", ">("):
            if cur:
                segments.append(cur)
                cur = []
            continue
        cleaned = tok
        for opener in ("$(", "(", "{", "&"):
            if cleaned.startswith(opener) and len(cleaned) > len(opener):
                if cur:
                    segments.append(cur)
                    cur = []
                cleaned = cleaned[len(opener) :]
        ends_group = cleaned.endswith((")", "}")) and len(cleaned) > 1
        if ends_group:
            cur.append(cleaned.rstrip(")}"))
            segments.append(cur)
            cur = []
        else:
            cur.append(cleaned)
    if cur:
        segments.append(cur)
    return segments


def _git_bypass_in_segment(seg: List[str]) -> Optional[str]:
    idx = 0
    n = len(seg)
    while idx < n:
        tok = seg[idx]
        low = tok.lower()
        if _is_assignment_word(tok) or _is_launcher(tok) or low in _KEYWORDS or low in {"env", "@"}:
            idx += 1
            continue
        break
    if idx >= n or _token_basename(seg[idx].lstrip("@")) != "git":
        return None
    idx += 1
    while idx < n:
        tok = seg[idx]
        if tok in _GIT_GLOBAL_VALUE_FLAGS:
            idx += 2
            continue
        if tok.startswith("-"):
            idx += 1
            continue
        break
    if idx >= n:
        return None
    subcmd = seg[idx].lower()
    idx += 1
    if subcmd == "commit":
        while idx < n:
            tok = seg[idx]
            if tok in _GIT_COMMIT_VALUE_FLAGS:
                idx += 2
                continue
            if tok == "--no-verify" or tok == "-n" or (
                tok.startswith("-") and not tok.startswith("--") and "n" in tok[1:]
            ):
                return "Bypassing pre-commit checks with 'git commit --no-verify' is denied by Meta-Project policy"
            idx += 1
    elif subcmd == "push":
        while idx < n:
            tok = seg[idx]
            if tok in _GIT_PUSH_VALUE_FLAGS:
                idx += 2
                continue
            if (
                tok in ("--force", "-f", "--force-with-lease")
                or tok.startswith("--force-with-lease=")
                or (tok.startswith("-") and not tok.startswith("--") and "f" in tok[1:])
            ):
                return "Force-pushing with 'git push --force' is denied by Meta-Project policy"
            idx += 1
    return None


def _git_bypass_denies(
    text: str, depth: int = 0, executor_on_line: Optional[bool] = None
) -> Optional[str]:
    if depth > _MONOPOLY_SCAN_DEPTH:
        return None
    masked, here_blocks = _strip_here_blocks(text)
    tokens = _split_cmd_tokens(masked)
    if executor_on_line is None:
        executor_on_line = _has_executor_token(tokens)
    for seg in _split_git_segments(tokens):
        reason = _git_bypass_in_segment(seg)
        if reason:
            return reason
    for body, mode in here_blocks:
        if executor_on_line or mode == "exec":
            reason = _git_bypass_denies(body, depth + 1, True)
            if reason:
                return reason
        elif mode in ("ps_double", "sh_double"):
            for expr in _iter_dollar_paren_exprs(body):
                reason = _git_bypass_denies(expr, depth + 1, False)
                if reason:
                    return reason
            for sub in _BACKTICK_PAIR_RE.finditer(body):
                reason = _git_bypass_denies(sub.group(1), depth + 1, False)
                if reason:
                    return reason
    for match in _QUOTED_SEGMENT_RE.finditer(masked):
        kind = _segment_kind(match)
        segment = match.groups()[kind] if kind >= 0 else ""
        if kind == _SEG_BACKTICK:
            reason = _git_bypass_denies(segment, depth + 1, executor_on_line)
            if reason:
                return reason
            continue
        if kind == _SEG_DOUBLE:
            for sub in _BACKTICK_PAIR_RE.finditer(segment):
                reason = _git_bypass_denies(sub.group(1), depth + 1, executor_on_line)
                if reason:
                    return reason
        if not executor_on_line and not _segment_in_command_context(masked, match.start()):
            continue
        reason = _git_bypass_denies(segment, depth + 1, executor_on_line)
        if reason:
            return reason
    return None


def _handle_pre_tool_use(
    repo_root: Optional[Path],
    harness: str,
    payload: Dict[str, Any],
    with_read_gate: bool,
    red_policy: str,
) -> None:
    """Handle pre-tool-use event: boundary gate + optional read-journal gate."""
    if repo_root is None:
        _emit_response(harness, "pre-tool-use", decision="allow")
        sys.exit(0)

    # A deferred tool arrives wrapped: unwrap once, here, so that every guard
    # below - the session guard included - judges the call as its direct form.
    payload = _unwrap_deferred_call(payload)
    tool_name = _extract_tool_name(payload).lower()

    # Wave U lane U5 Tier 2: a recorded role chat loses every session tool
    # outside the chain allowance (plan section 3.7). The guard reads only.
    session_call = _session_tool_call(payload)
    if session_call is not None:
        reason = _session_guard_reason(repo_root, payload, session_call[0], session_call[1])
        if reason is not None:
            _emit_response(harness, "pre-tool-use", decision="deny", reason=reason)
            _echo_deny_reason(harness, reason)  # A21 G1: the refusal must be visible
            sys.exit(0 if harness in ("gemini", "antigravity") else 2)

    if harness == "antigravity" and tool_name == "send_message":
        sm_reason = _send_message_guard_reason(repo_root, payload, _extract_tool_input(payload))
        if sm_reason is not None:
            _emit_response(harness, "pre-tool-use", decision="deny", reason=sm_reason)
            sys.exit(0)
        _emit_response(harness, "pre-tool-use", decision="allow", reason="Authorized send_message target")
        sys.exit(0)

    # ADR #15 (Read Permissions vs Write Restrictions):
    # Read-only and non-mutating inspection tools are NEVER restricted by boundary gates,
    # even when targeting Red Zone files (boundaries.md, check_boundaries.py, test_integrity.py).
    # This guarantees that agents can freely read boundaries and weak spots without deadlocking.
    if tool_name in READ_TOOLS:
        _emit_response(harness, "pre-tool-use", decision="allow", reason="Read-only operation allowed (ADR #15)")
        sys.exit(0)

    # Wave Z3.2: Narrow anti-bypass Bash guard
    if tool_name in ("bash", "shell", "run_command", "execute_command", "terminal"):
        tool_input = _extract_tool_input(payload)
        cmd_str = str(
            tool_input.get("command")
            or tool_input.get("CommandLine")
            or tool_input.get("cmd")
            or tool_input.get("input")
            or ""
        ).strip()

        # Lane N3 item 3 (D5, G3): the CSRF token is never printed — in every
        # conversation, the dispatcher included — and the agentapi monopoly
        # binds every role conversation in route mode. Both guards read only,
        # and both stand before the override: a secret and a monopoly are not
        # red-zone permissions.
        # R23: every guard reason on this path is computed fail closed, each
        # in its own try/except — an exception in one guard can never skip
        # another, and an internal error of a guard denies the line: the
        # harness reads an empty stdout as allow, so a crash is a pass.
        token_reason = _token_guard_reason(cmd_str, harness)
        if token_reason is not None:
            _emit_response(harness, "pre-tool-use", decision="deny", reason=token_reason)
            sys.exit(0 if harness in ("gemini", "antigravity") else 2)

        carrier_reason = _agentapi_guard_reason(repo_root, payload, cmd_str)
        if carrier_reason is not None:
            _emit_response(harness, "pre-tool-use", decision="deny", reason=carrier_reason)
            sys.exit(0 if harness in ("gemini", "antigravity") else 2)

        # Check override
        if os.environ.get("META_PROJECT_ALLOW_RED_ZONE") == "1":
            _emit_response(
                harness,
                "pre-tool-use",
                decision="allow",
                reason="Override active (META_PROJECT_ALLOW_RED_ZONE=1)",
            )
            sys.exit(0)

        # Deny git commit with --no-verify or -n
        # Deny git push with --force, -f, or --force-with-lease
        # R23: the reason is computed inside its own guard — an internal
        # error here denies (fail closed) and can never skip the guards
        # above or pass the line.
        deny_reason: Optional[str] = None
        try:
            deny_reason = _git_bypass_denies(cmd_str)
        except Exception as exc:
            deny_reason = (
                "Meta-Project policy: the git bypass check stopped on an internal error "
                f"({type(exc).__name__}); the line is denied (fail closed). "
                "Report it to the intake dispatcher."
            )

        if deny_reason:
            _emit_response(harness, "pre-tool-use", decision="deny", reason=deny_reason)
            sys.exit(0 if harness in ("gemini", "antigravity") else 2)

        _emit_response(harness, "pre-tool-use", decision="allow", reason="Safe shell command allowed")
        sys.exit(0)

    raw_paths = _extract_paths_from_payload(payload)
    if not raw_paths:
        if _payload_names_file_request(payload):
            # FAIL-CLOSED (packet h-123da623e6a3, FIX 1): the payload names a
            # file mutation (apply_patch tool or patch-shaped text) but no
            # target path could be parsed. An unparseable file request is
            # BLOCKED, never allowed - the pre-fix code let it fall into the
            # non-file branch below (fail-open). The discriminator is
            # _payload_names_file_request: a non-file tool (bash, search,
            # status) carries no mutation name and no patch shape.
            _emit_response(
                harness,
                "pre-tool-use",
                decision="deny",
                reason=(
                    "the payload names a file mutation but no target path "
                    "could be parsed - failing closed; report the tool or "
                    "patch format to the intake dispatcher"
                ),
            )
            sys.exit(0 if harness in ("gemini", "antigravity") else 2)
        # Non-file tool (e.g. bash, search, status) -> allow
        _emit_response(harness, "pre-tool-use", decision="allow")
        sys.exit(0)

    # Normalize paths relative to repo_root
    rel_paths: List[str] = []
    repo_root_res = repo_root.resolve()
    for raw in raw_paths:
        p = Path(raw)
        if p.is_absolute():
            try:
                rel = p.resolve().relative_to(repo_root_res).as_posix()
                rel_paths.append(rel)
            except ValueError:
                # File outside repository root -> do not govern
                continue
        else:
            norm = p.as_posix()
            if norm.startswith("./"):
                norm = norm[2:]
            rel_paths.append(norm)

    if not rel_paths:
        # All target files were outside repo root -> allow
        _emit_response(harness, "pre-tool-use", decision="allow")
        sys.exit(0)

    # Wave U task T7b: the ledger is written by scripts/record_step.py alone;
    # a role chat does not edit it by hand. The guard reads only.
    reason = _ledger_guard_reason(repo_root, payload)
    if reason is not None:
        _emit_response(harness, "pre-tool-use", decision="deny", reason=reason)
        _echo_deny_reason(harness, reason)  # A21 G1: the refusal must be visible
        sys.exit(0 if harness in ("gemini", "antigravity") else 2)

    # Load and parse boundaries.md
    boundaries_file = repo_root / ".agents" / "project_knowledge" / "boundaries.md"
    if not boundaries_file.is_file():
        # boundaries.md was unexpectedly missing inside repo -> fail closed
        _emit_response(harness, "pre-tool-use", decision="deny", reason="boundaries.md is missing or unreadable")
        sys.exit(0 if harness in ("gemini", "antigravity") else 2)

    try:
        boundaries_content = boundaries_file.read_text(encoding="utf-8")
        if not boundaries_content.strip():
            raise ValueError("boundaries.md is empty")
    except Exception as e:
        _emit_response(harness, "pre-tool-use", decision="deny", reason=f"Failed to read boundaries.md: {e}")
        sys.exit(0 if harness in ("gemini", "antigravity") else 2)

    # Ensure repo_root, repo_root/scripts, and framework root are in sys.path
    framework_root = Path(__file__).resolve().parent.parent
    for p_dir in [repo_root, repo_root / "scripts", framework_root, framework_root / "scripts"]:
        if str(p_dir) not in sys.path:
            sys.path.insert(0, str(p_dir))

    try:
        try:
            from scripts import check_boundaries
        except ImportError:
            import check_boundaries

        zones = check_boundaries.parse_boundaries(boundaries_content)
        project_policy = check_boundaries.parse_red_zone_policy(boundaries_content)
    except Exception as e:
        _emit_response(harness, "pre-tool-use", decision="deny", reason=f"Failed to parse boundaries.md: {e}")
        sys.exit(0 if harness in ("gemini", "antigravity") else 2)

    # Priority contract: boundaries.md directive > CLI --red-policy > default ("ask").
    # Settings inside Yellow Zone .agents/meta-project.json are intentionally ignored.
    effective_policy = project_policy if project_policy is not None else (red_policy or "ask")
    if effective_policy not in ("ask", "force_ask", "deny"):
        effective_policy = "deny"

    # Classify all extracted paths. Most restrictive zone wins: black/red > yellow > green
    zone_priority = {"black": 4, "red": 3, "yellow": 2, "green": 1}
    most_restrictive_zone = "green"
    most_restrictive_reason = "Green Zone (Unrestricted)"
    most_restrictive_path = rel_paths[0]
    highest_prio = 0

    for rpath in rel_paths:
        z, r = check_boundaries.classify_path(rpath, zones)
        prio = zone_priority.get(z, 4)
        if prio > highest_prio:
            highest_prio = prio
            most_restrictive_zone = z
            most_restrictive_reason = r
            most_restrictive_path = rpath

    # Evaluate decision matrix
    if most_restrictive_zone in ("red", "black"):
        # 1. Environment override
        if os.environ.get("META_PROJECT_ALLOW_RED_ZONE") == "1":
            _emit_response(
                harness,
                "pre-tool-use",
                decision="allow",
                reason=f"Override active (META_PROJECT_ALLOW_RED_ZONE=1) for {most_restrictive_path}",
            )
            sys.exit(0)

        # 2. Interactive ask / force_ask policy on supported harnesses
        if effective_policy in ("ask", "force_ask"):
            if harness == "antigravity":
                _emit_response(
                    harness,
                    "pre-tool-use",
                    decision=effective_policy,
                    reason=f"Target file '{most_restrictive_path}' is in {most_restrictive_zone.title()} Zone ({most_restrictive_reason}). Confirm modification.",
                )
                sys.exit(0)
            if harness in ("claude-code", "zcode", "gemini"):
                _emit_response(
                    harness,
                    "pre-tool-use",
                    decision="ask",
                    reason=f"Target file '{most_restrictive_path}' is in {most_restrictive_zone.title()} Zone ({most_restrictive_reason}). Confirm modification.",
                )
                sys.exit(0)

        # 3. Fail-closed deny
        _emit_response(
            harness,
            "pre-tool-use",
            decision="deny",
            reason=f"Target file '{most_restrictive_path}' is in {most_restrictive_zone.title()} Zone ({most_restrictive_reason}). Modification denied.",
        )
        sys.exit(0 if harness in ("gemini", "antigravity") else 2)

    elif most_restrictive_zone == "yellow":
        if with_read_gate:
            session_id = _extract_session_id(payload)
            if session_id:
                token = hashlib.sha256((str(repo_root_res) + ":" + str(session_id)).encode("utf-8")).hexdigest()[:16]
                journal_path = Path(tempfile.gettempdir()) / f"meta-project-reads-{token}.txt"
                read_files: set[str] = set()
                if journal_path.is_file():
                    try:
                        read_files = {
                            line.strip()
                            for line in journal_path.read_text(encoding="utf-8").splitlines()
                            if line.strip()
                        }
                    except Exception:
                        pass

                # Require boundaries.md
                has_read_boundaries = any("boundaries.md" in rf for rf in read_files)
                if not has_read_boundaries:
                    _emit_response(
                        harness,
                        "pre-tool-use",
                        decision="deny",
                        reason="Modifying Yellow Zone files requires reading .agents/project_knowledge/boundaries.md first (--with-read-gate)",
                    )
                    sys.exit(0 if harness in ("gemini", "antigravity") else 2)

                # Require weak_spots.md if relevant
                weak_spots_file = repo_root / ".agents" / "project_knowledge" / "weak_spots.md"
                if weak_spots_file.is_file():
                    try:
                        ws_text = weak_spots_file.read_text(encoding="utf-8")
                        target_name = Path(most_restrictive_path).name
                        target_stem = Path(most_restrictive_path).stem
                        if target_name in ws_text or target_stem in ws_text or most_restrictive_path in ws_text:
                            has_read_weak_spots = any("weak_spots.md" in rf for rf in read_files)
                            if not has_read_weak_spots:
                                _emit_response(
                                    harness,
                                    "pre-tool-use",
                                    decision="deny",
                                    reason=f"Target '{most_restrictive_path}' is referenced in weak_spots.md; reading .agents/project_knowledge/weak_spots.md is required first (--with-read-gate)",
                                )
                                sys.exit(0 if harness in ("gemini", "antigravity") else 2)
                    except Exception:
                        pass

        _emit_response(harness, "pre-tool-use", decision="allow", reason=most_restrictive_reason)
        sys.exit(0)

    else:
        # Green Zone
        _emit_response(harness, "pre-tool-use", decision="allow", reason=most_restrictive_reason)
        sys.exit(0)


def _handle_post_tool_use_failure(
    repo_root: Optional[Path],
    harness: str,
    payload: Dict[str, Any],
) -> None:
    """Handle post-tool-use-failure with sliding window circuit breaker in tempdir."""
    tool_name = _extract_tool_name(payload).lower() or "unknown-tool"
    hint = _record_tool_failure(repo_root, payload, tool_name, store_pending=False)
    _emit_response(harness, "post-tool-use-failure", decision="allow", context=hint or "")
    sys.exit(0)


def _handle_pre_invocation(
    repo_root: Optional[Path],
    harness: str,
    payload: Dict[str, Any],
) -> None:
    """Handle pre-invocation event: inject and consume any pending Circuit Breaker Hint once."""
    token = _failure_window_token(repo_root, payload)
    hint_path = Path(tempfile.gettempdir()) / f"meta-project-failure-hint-{token}.txt"
    hint = ""
    if hint_path.is_file():
        try:
            hint = hint_path.read_text(encoding="utf-8").strip()
            hint_path.unlink(missing_ok=True)
        except Exception:
            hint = ""
    _emit_response(harness, "pre-invocation", decision="allow", context=hint)
    sys.exit(0)


def _handle_pre_compact(
    repo_root: Optional[Path],
    harness: str,
    payload: Dict[str, Any],
) -> None:
    """Handle pre-compact read-only advisory."""
    if repo_root is None:
        _emit_response(harness, "pre-compact", decision="allow", context="")
        sys.exit(0)

    # Ensure scripts directory and framework root are in sys.path
    framework_root = Path(__file__).resolve().parent.parent
    p_dirs = [framework_root, framework_root / "scripts"]
    if repo_root is not None:
        p_dirs.extend([repo_root, repo_root / "scripts"])
    for p_dir in p_dirs:
        if str(p_dir) not in sys.path:
            sys.path.insert(0, str(p_dir))

    advisories: List[str] = []

    # Check open probes in tasks.md via triage_incident
    tasks_file = repo_root / ".agents" / "project_knowledge" / "tasks.md"
    if tasks_file.is_file():
        try:
            try:
                from scripts import triage_incident
            except ImportError:
                import triage_incident

            # One classification for every surface (ledger engine polish II):
            # the form of a row decides, never a diagnostic id it names.
            tasks_text = tasks_file.read_text(encoding="utf-8")
            open_items = triage_incident.open_unverified_items(tasks_text)
            if open_items:
                advisories.append(
                    f"Pre-Compact Epistemic Advisory: {len(open_items)} unverified diagnostic item(s) pending: "
                    + "; ".join(open_items[:3])
                )
        except Exception:
            pass

    # Check compaction status
    obs_file = repo_root / ".agents" / "project_knowledge" / "observations.md"
    if obs_file.is_file() and tasks_file.is_file():
        try:
            try:
                from scripts import compact_memory
            except ImportError:
                import compact_memory

            obs_text = obs_file.read_text(encoding="utf-8")
            tasks_text = tasks_file.read_text(encoding="utf-8")
            c_obs, _, _ = compact_memory.compact_observations(obs_text)
            c_tasks, _, _ = compact_memory.compact_tasks(tasks_text)
            if c_obs or c_tasks:
                advisories.append("Pre-Compact Memory Advisory: Memory tables ready for compaction.")
        except Exception:
            pass

    if advisories:
        msg = "\n".join(advisories)
        _emit_response(harness, "pre-compact", decision="allow", context=msg)
    else:
        _emit_response(harness, "pre-compact", decision="allow", context="")
    sys.exit(0)


def main(argv: Optional[List[str]] = None) -> None:
    parser = argparse.ArgumentParser(description="Meta-Project thin hooks event dispatcher")
    parser.add_argument(
        "--harness",
        required=True,
        choices=["claude-code", "zcode", "cursor", "gemini", "copilot", "codex", "antigravity"],
        help="Target coding agent harness",
    )
    parser.add_argument(
        "--event",
        required=True,
        choices=[
            "pre-tool-use",
            "post-tool-use",
            "session-start",
            "post-tool-use-failure",
            "pre-compact",
            "pre-invocation",
        ],
        help="Hook event to handle",
    )
    parser.add_argument(
        "--with-read-gate",
        action="store_true",
        help="Enforce reading boundaries/weak_spots prior to Yellow Zone modifications",
    )
    parser.add_argument(
        "--red-policy",
        choices=["ask", "force_ask", "deny"],
        default="ask",
        help="Policy for Red Zone actions (default: ask)",
    )
    args = parser.parse_args(argv)

    # Read stdin payload
    raw_stdin = sys.stdin.read()
    payload: Dict[str, Any] = {}
    if raw_stdin.strip():
        try:
            payload = json.loads(raw_stdin)
        except Exception:
            # If JSON is malformed and repo has boundaries -> fail closed
            cwd_hint = Path.cwd()
            repo_root = _find_repo_root(cwd_hint)
            if repo_root is not None:
                _emit_response(args.harness, args.event, decision="deny", reason="Malformed JSON payload on stdin")
                sys.exit(0 if args.harness in ("gemini", "antigravity") else 2)
            else:
                _emit_response(args.harness, args.event, decision="allow", reason="")
                sys.exit(0)

    # Resolve repo root
    cwd_hint = None
    if isinstance(payload, dict) and payload.get("cwd"):
        cwd_hint = Path(str(payload["cwd"]))
    repo_root = _find_repo_root(cwd_hint)

    if args.event == "session-start":
        _handle_session_start(repo_root, args.harness, payload)
    elif args.event == "post-tool-use":
        _handle_post_tool_use(repo_root, args.harness, payload, args.with_read_gate)
    elif args.event == "pre-tool-use":
        _handle_pre_tool_use(repo_root, args.harness, payload, args.with_read_gate, args.red_policy)
    elif args.event == "post-tool-use-failure":
        _handle_post_tool_use_failure(repo_root, args.harness, payload)
    elif args.event == "pre-compact":
        _handle_pre_compact(repo_root, args.harness, payload)
    elif args.event == "pre-invocation":
        _handle_pre_invocation(repo_root, args.harness, payload)


if __name__ == "__main__":
    main()
