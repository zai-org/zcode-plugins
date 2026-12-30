#!/usr/bin/env python3
"""Idempotent installer, live dry-run verifier, and clean uninstaller for Meta-Project hooks.

Supports: claude-code, zcode, cursor, gemini, copilot, codex, antigravity, all.
Also chains local Git pre-commit hook (check_boundaries.py) by default.

Zero-dependency: Python 3.10+ stdlib only.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional

DISPATCH_MARKER = "hooks/dispatch.py"
ALL_HARNESSES = ["claude-code", "zcode", "cursor", "gemini", "copilot", "codex", "antigravity"]
# The session-tool guard matcher (hooks/README.md section 3, item 8): the
# anchored-safe pattern routes the direct session/cron tool names and every
# deferred-call wrapper spelling hooks/dispatch.py unwraps (SESSION_WRAPPER_
# NAMES), so a wrapped session call reaches the guard exactly like a direct
# one. Mirrors the plugin manifest hooks/hooks.json — the two surfaces are
# locked to one contract by tests/test_hook_matchers.py. Only the
# claude-code/zcode family carries session tools, so only its config gets
# the entry; copilot routes every tool (no matcher) and the other harnesses
# have no session tools to route.
SESSION_TOOL_MATCHER = ".*Session.*|.*Cron.*|.*Workflow.*|[Dd]eferred[Tt]ool[Cc]all|[Dd]eferred_[Tt]ool_[Cc]all"


# A67 Item B (Q1=A): the config-path mapping consumes the core leaf
# scripts/_harness_configs.py via the _load_shared dynamic form (the
# hooks/dispatch.py loader idiom) with a DEGRADING fallback to the
# built-in table below — the optional_requires companion edge.
_BUILTIN_CONFIG_PATHS: Dict[str, str] = {
    "antigravity": ".agents/hooks.json",
    "claude-code": ".claude/settings.json",
    "zcode": ".claude/settings.json",
    "cursor": ".cursor/hooks.json",
    "gemini": ".gemini/settings.json",
    "codex": ".codex/hooks.json",
    "copilot": ".github/hooks/meta-project.json",
}


def _load_shared(name: str, repo_root: Optional[Path] = None):
    """Import a ``scripts/<name>.py`` helper regardless of the launch mode.

    Mirrors the hooks/dispatch.py loader (the dynamic ``_load_shared``
    form): inserts the framework scripts directory (and the repository's
    own scripts directory when known) into sys.path and imports
    ``scripts.<name>`` with a plain-module fallback. Returns the module,
    or None when the import fails — install.py's caller DEGRADES to the
    built-in table (the zero-dependency loop: the leaf ships with the
    framework, the fallback keeps the CLI working standalone).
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


def _mapping_from_leaf(leaf_module: Any) -> Optional[Dict[str, str]]:
    """Build the harness -> relative-config-path mapping from the leaf.

    Returns None (the degradation signal) for an absent module, a
    missing or non-list HARNESS_CONFIG_PATHS, a malformed pair, or an
    empty table — _get_config_path then falls back to the built-in.
    """
    if leaf_module is None:
        return None
    pairs = getattr(leaf_module, "HARNESS_CONFIG_PATHS", None)
    if not isinstance(pairs, (list, tuple)):
        return None
    mapping: Dict[str, str] = {}
    for pair in pairs:
        try:
            name, rel = pair
        except (TypeError, ValueError):
            return None
        if not isinstance(name, str) or not isinstance(rel, str):
            return None
        mapping[name.strip().lower()] = rel
    return mapping or None


def _get_config_path(repo_root: Path, harness: str) -> Optional[Path]:
    h = harness.strip().lower()
    mapping = _mapping_from_leaf(_load_shared("_harness_configs"))
    if mapping is None:
        mapping = _BUILTIN_CONFIG_PATHS
    rel = mapping.get(h)
    if rel is None:
        return None
    return repo_root / rel


def _load_json_safe(path: Path) -> Dict[str, Any]:
    if not path.is_file():
        return {}
    text = path.read_text(encoding="utf-8")
    if not text.strip():
        return {}
    try:
        data = json.loads(text)
        if isinstance(data, dict):
            return data
        raise ValueError(f"Root JSON is not an object: {type(data)}")
    except Exception as e:
        raise SystemExit(f"[FAIL-CLOSED] Corrupted JSON in {path}: {e}. Aborting to prevent data loss.")


def _save_json_atomic(path: Path, data: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp_file = path.parent / f".tmp_{path.name}_{os.getpid()}"
    try:
        # A67 Leg-A (OBS-0185): LF on every platform - the established
        # per-site idiom (the writer feeds the repo-tree config files).
        temp_file.write_text(
            json.dumps(data, indent=2) + "\n", encoding="utf-8", newline="\n"
        )
        temp_file.replace(path)
    finally:
        if temp_file.exists():
            temp_file.unlink(missing_ok=True)


def _build_dispatch_command(
    harness: str,
    event: str,
    with_read_gate: bool = False,
    red_policy: str = "ask",
    dispatch_rel: str = "hooks/dispatch.py",
) -> str:
    cmd = f"python {dispatch_rel} --harness {harness} --event {event}"
    if with_read_gate:
        cmd += " --with-read-gate"
    if event == "pre-tool-use":
        cmd += f" --red-policy {red_policy}"
    return cmd


def _clean_hook_list(entries: List[Any]) -> List[Any]:
    """Clean out Meta-Project hook entries from either nested or flat lists while preserving user hooks."""
    cleaned: List[Any] = []
    for entry in entries:
        if isinstance(entry, dict):
            if "hooks" in entry and isinstance(entry["hooks"], list):
                # Nested matcher structure: filter sub-hooks
                sub_hooks = [
                    sh
                    for sh in entry["hooks"]
                    if isinstance(sh, dict)
                    and DISPATCH_MARKER not in str(sh.get("command", ""))
                    and DISPATCH_MARKER not in str(sh.get("bash", ""))
                    and DISPATCH_MARKER not in str(sh.get("powershell", ""))
                ]
                if sub_hooks:
                    entry_copy = dict(entry)
                    entry_copy["hooks"] = sub_hooks
                    cleaned.append(entry_copy)
            else:
                # Flat structure
                cmd = str(entry.get("command", ""))
                bash = str(entry.get("bash", ""))
                ps = str(entry.get("powershell", ""))
                if DISPATCH_MARKER not in cmd and DISPATCH_MARKER not in bash and DISPATCH_MARKER not in ps:
                    cleaned.append(entry)
        else:
            cleaned.append(entry)
    return cleaned


def _append_nested_hook(
    entries: List[Any],
    matcher: Optional[str],
    hook_obj: Dict[str, Any],
) -> List[Any]:
    """Append hook_obj to an existing matcher block, or create a new matcher/nested block."""
    result = list(entries)
    found = False
    for entry in result:
        if isinstance(entry, dict) and "hooks" in entry and isinstance(entry["hooks"], list):
            entry_matcher = entry.get("matcher")
            if (matcher is None and entry_matcher is None) or (matcher is not None and entry_matcher == matcher):
                entry["hooks"].append(hook_obj)
                found = True
                break
    if not found:
        new_block: Dict[str, Any] = {"hooks": [hook_obj]}
        if matcher is not None:
            new_block = {"matcher": matcher, "hooks": [hook_obj]}
        result.append(new_block)
    return result


def install_harness(
    repo_root: Path,
    harness: str,
    with_read_gate: bool = False,
    red_policy: str = "ask",
) -> None:
    """Install hooks for a single harness idempotently, preserving existing user hooks."""
    config_path = _get_config_path(repo_root, harness)
    if not config_path:
        return

    data = _load_json_safe(config_path)
    h = harness.strip().lower()

    if h in ("claude-code", "zcode"):
        hooks = data.setdefault("hooks", {})

        # PreToolUse (nested schema with matchers for Edit and Bash)
        pre_cleaned = _clean_hook_list(hooks.get("PreToolUse", []))
        pre_with_edit = _append_nested_hook(
            pre_cleaned,
            matcher="Edit|Write|MultiEdit",
            hook_obj={
                "type": "command",
                "command": _build_dispatch_command(h, "pre-tool-use", with_read_gate, red_policy),
            },
        )
        hooks["PreToolUse"] = _append_nested_hook(
            pre_with_edit,
            matcher="Bash",
            hook_obj={
                "type": "command",
                "command": _build_dispatch_command(h, "pre-tool-use", with_read_gate, red_policy),
            },
        )
        # Session-tool guard (direct names + deferred-call wrappers), the same
        # third matcher entry the plugin manifest hooks/hooks.json carries.
        hooks["PreToolUse"] = _append_nested_hook(
            hooks["PreToolUse"],
            matcher=SESSION_TOOL_MATCHER,
            hook_obj={
                "type": "command",
                "command": _build_dispatch_command(h, "pre-tool-use", with_read_gate, red_policy),
            },
        )

        # SessionStart (nested schema without matcher)
        start_cleaned = _clean_hook_list(hooks.get("SessionStart", []))
        hooks["SessionStart"] = _append_nested_hook(
            start_cleaned,
            matcher=None,
            hook_obj={
                "type": "command",
                "command": _build_dispatch_command(h, "session-start"),
            },
        )

        # PostToolUseFailure (nested schema without matcher)
        failure_cleaned = _clean_hook_list(hooks.get("PostToolUseFailure", []))
        hooks["PostToolUseFailure"] = _append_nested_hook(
            failure_cleaned,
            matcher=None,
            hook_obj={
                "type": "command",
                "command": _build_dispatch_command(h, "post-tool-use-failure"),
            },
        )

        # PreCompact (nested schema without matcher)
        compact_cleaned = _clean_hook_list(hooks.get("PreCompact", []))
        hooks["PreCompact"] = _append_nested_hook(
            compact_cleaned,
            matcher=None,
            hook_obj={
                "type": "command",
                "command": _build_dispatch_command(h, "pre-compact"),
            },
        )

        # PostToolUse (nested schema with matcher: Read) ONLY when with_read_gate
        post_cleaned = _clean_hook_list(hooks.get("PostToolUse", []))
        if with_read_gate:
            hooks["PostToolUse"] = _append_nested_hook(
                post_cleaned,
                matcher="Read",
                hook_obj={
                    "type": "command",
                    "command": _build_dispatch_command(h, "post-tool-use", with_read_gate=True),
                },
            )
        else:
            if post_cleaned:
                hooks["PostToolUse"] = post_cleaned
            else:
                hooks.pop("PostToolUse", None)

    elif h == "cursor":
        data.setdefault("version", 1)
        hooks = data.setdefault("hooks", {})

        # preToolUse with matcher and failClosed: true (flat schema)
        pre_cleaned = _clean_hook_list(hooks.get("preToolUse", []))
        pre_cleaned.append({
            "matcher": "Write|Edit|StrReplace",
            "command": _build_dispatch_command(h, "pre-tool-use", with_read_gate, red_policy),
            "failClosed": True,
        })
        hooks["preToolUse"] = pre_cleaned

        # sessionStart (flat schema)
        start_cleaned = _clean_hook_list(hooks.get("sessionStart", []))
        start_cleaned.append({
            "command": _build_dispatch_command(h, "session-start"),
        })
        hooks["sessionStart"] = start_cleaned

        # postToolUse ONLY when with_read_gate
        post_cleaned = _clean_hook_list(hooks.get("postToolUse", []))
        if with_read_gate:
            post_cleaned.append({
                "command": _build_dispatch_command(h, "post-tool-use", with_read_gate=True),
            })
            hooks["postToolUse"] = post_cleaned
        else:
            if post_cleaned:
                hooks["postToolUse"] = post_cleaned
            else:
                hooks.pop("postToolUse", None)

    elif h == "gemini":
        hooks = data.setdefault("hooks", {})

        # BeforeTool (nested schema)
        before_cleaned = _clean_hook_list(hooks.get("BeforeTool", []))
        hooks["BeforeTool"] = _append_nested_hook(
            before_cleaned,
            matcher="write_file|replace|replace_string|edit_file",
            hook_obj={
                "name": "meta-project-boundary-gate",
                "type": "command",
                "command": _build_dispatch_command(h, "pre-tool-use", with_read_gate, red_policy),
            },
        )

        # SessionStart (nested schema)
        start_cleaned = _clean_hook_list(hooks.get("SessionStart", []))
        hooks["SessionStart"] = _append_nested_hook(
            start_cleaned,
            matcher="startup",
            hook_obj={
                "name": "meta-project-session-start",
                "type": "command",
                "command": _build_dispatch_command(h, "session-start"),
            },
        )

        # AfterTool ONLY when with_read_gate
        after_cleaned = _clean_hook_list(hooks.get("AfterTool", []))
        if with_read_gate:
            hooks["AfterTool"] = _append_nested_hook(
                after_cleaned,
                matcher="read_file",
                hook_obj={
                    "name": "meta-project-read-journal",
                    "type": "command",
                    "command": _build_dispatch_command(h, "post-tool-use", with_read_gate=True),
                },
            )
        else:
            if after_cleaned:
                hooks["AfterTool"] = after_cleaned
            else:
                hooks.pop("AfterTool", None)

    elif h == "copilot":
        data.setdefault("version", 1)
        hooks = data.setdefault("hooks", {})

        pre_cleaned = _clean_hook_list(hooks.get("preToolUse", []))
        pre_cleaned.append({
            "type": "command",
            "bash": "python3 hooks/dispatch.py --harness copilot --event pre-tool-use"
            + (" --with-read-gate" if with_read_gate else "")
            + f" --red-policy {red_policy}",
            "powershell": "python hooks/dispatch.py --harness copilot --event pre-tool-use"
            + (" --with-read-gate" if with_read_gate else "")
            + f" --red-policy {red_policy}",
        })
        hooks["preToolUse"] = pre_cleaned

        start_cleaned = _clean_hook_list(hooks.get("sessionStart", []))
        start_cleaned.append({
            "type": "command",
            "bash": "python3 hooks/dispatch.py --harness copilot --event session-start",
            "powershell": "python hooks/dispatch.py --harness copilot --event session-start",
        })
        hooks["sessionStart"] = start_cleaned

    elif h == "codex":
        hooks = data.setdefault("hooks", {})

        # PreToolUse (nested schema)
        pre_cleaned = _clean_hook_list(hooks.get("PreToolUse", []))
        hooks["PreToolUse"] = _append_nested_hook(
            pre_cleaned,
            matcher="apply_patch|Write|Edit",
            hook_obj={
                "type": "command",
                "command": _build_dispatch_command(h, "pre-tool-use", with_read_gate, red_policy),
            },
        )

        # SessionStart (nested schema)
        start_cleaned = _clean_hook_list(hooks.get("SessionStart", []))
        hooks["SessionStart"] = _append_nested_hook(
            start_cleaned,
            matcher=None,
            hook_obj={
                "type": "command",
                "command": _build_dispatch_command(h, "session-start"),
            },
        )

    elif h == "antigravity":
        # Named top-level hook group in .agents/hooks.json (cwd is .agents/, so ../hooks/dispatch.py)
        group = data.get("meta-project-guard")
        if not isinstance(group, dict):
            group = {}

        # SessionStart: flat list without matcher or nested hooks wrapper
        start_cleaned = _clean_hook_list(group.get("SessionStart", []))
        start_cleaned.append({
            "type": "command",
            "command": _build_dispatch_command(
                h, "session-start", dispatch_rel="../hooks/dispatch.py"
            ),
        })
        group["SessionStart"] = start_cleaned

        # PreToolUse: grouped schema (Edit/Write + run_command + send_message)
        pre_cleaned = _clean_hook_list(group.get("PreToolUse", []))
        pre_with_edit = _append_nested_hook(
            pre_cleaned,
            matcher="edit_file|write_file|write_to_file|replace_file_content|multi_replace_file_content",
            hook_obj={
                "type": "command",
                "command": _build_dispatch_command(
                    h, "pre-tool-use", with_read_gate, red_policy, dispatch_rel="../hooks/dispatch.py"
                ),
            },
        )
        pre_with_run = _append_nested_hook(
            pre_with_edit,
            matcher="run_command",
            hook_obj={
                "type": "command",
                "command": _build_dispatch_command(
                    h, "pre-tool-use", dispatch_rel="../hooks/dispatch.py"
                ),
            },
        )
        group["PreToolUse"] = _append_nested_hook(
            pre_with_run,
            matcher="send_message",
            hook_obj={
                "type": "command",
                "command": _build_dispatch_command(
                    h, "pre-tool-use", dispatch_rel="../hooks/dispatch.py"
                ),
            },
        )

        # PostToolUse: grouped schema with matcher="*" (error circuit breaker + opt-in read gate)
        post_cleaned = _clean_hook_list(group.get("PostToolUse", []))
        group["PostToolUse"] = _append_nested_hook(
            post_cleaned,
            matcher="*",
            hook_obj={
                "type": "command",
                "command": _build_dispatch_command(
                    h, "post-tool-use", with_read_gate=with_read_gate, dispatch_rel="../hooks/dispatch.py"
                ),
            },
        )

        # PreInvocation: flat list for injecting Circuit Breaker hints
        pre_inv_cleaned = _clean_hook_list(group.get("PreInvocation", []))
        pre_inv_cleaned.append({
            "type": "command",
            "command": _build_dispatch_command(
                h, "pre-invocation", dispatch_rel="../hooks/dispatch.py"
            ),
        })
        group["PreInvocation"] = pre_inv_cleaned

        data["meta-project-guard"] = group

    _save_json_atomic(config_path, data)
    print(f"[OK] Installed hooks for {harness} in {config_path}")
    if h == "codex":
        print("[NOTICE] Codex requires one-time '/hooks' approval in the interactive TUI to activate hooks.")


def uninstall_harness(repo_root: Path, harness: str) -> None:
    """Uninstall hooks for a single harness, cleanly removing only Meta-Project entries."""
    config_path = _get_config_path(repo_root, harness)
    if not config_path or not config_path.is_file():
        return

    data = _load_json_safe(config_path)
    h = harness.strip().lower()

    if h in ("claude-code", "zcode"):
        hooks = data.get("hooks", {})
        for ev in ["PreToolUse", "SessionStart", "PostToolUse", "PostToolUseFailure", "PreCompact"]:
            if ev in hooks:
                cleaned = _clean_hook_list(hooks[ev])
                if cleaned:
                    hooks[ev] = cleaned
                else:
                    del hooks[ev]
        if not hooks:
            data.pop("hooks", None)

    elif h == "cursor":
        hooks = data.get("hooks", {})
        for ev in ["preToolUse", "sessionStart", "postToolUse"]:
            if ev in hooks:
                cleaned = _clean_hook_list(hooks[ev])
                if cleaned:
                    hooks[ev] = cleaned
                else:
                    del hooks[ev]
        if not hooks:
            data.pop("hooks", None)

    elif h == "gemini":
        hooks = data.get("hooks", {})
        for ev in ["BeforeTool", "SessionStart", "AfterTool"]:
            if ev in hooks:
                cleaned = _clean_hook_list(hooks[ev])
                if cleaned:
                    hooks[ev] = cleaned
                else:
                    del hooks[ev]
        if not hooks:
            data.pop("hooks", None)

    elif h == "copilot":
        hooks = data.get("hooks", {})
        for ev in ["preToolUse", "sessionStart"]:
            if ev in hooks:
                cleaned = _clean_hook_list(hooks[ev])
                if cleaned:
                    hooks[ev] = cleaned
                else:
                    del hooks[ev]
        if not hooks:
            data.pop("hooks", None)

    elif h == "codex":
        hooks = data.get("hooks", {})
        for ev in ["PreToolUse", "SessionStart"]:
            if ev in hooks:
                cleaned = _clean_hook_list(hooks[ev])
                if cleaned:
                    hooks[ev] = cleaned
                else:
                    del hooks[ev]
        if not hooks:
            data.pop("hooks", None)

    elif h == "antigravity":
        for group_name in list(data.keys()):
            group = data.get(group_name)
            if not isinstance(group, dict):
                continue
            for ev in ["SessionStart", "PreToolUse", "PostToolUse", "PreInvocation", "PostInvocation", "Stop"]:
                if ev in group and isinstance(group[ev], list):
                    cleaned = _clean_hook_list(group[ev])
                    if cleaned:
                        group[ev] = cleaned
                    else:
                        del group[ev]
            if group_name == "meta-project-guard" and not any(
                k in group for k in ("SessionStart", "PreToolUse", "PostToolUse", "PreInvocation", "PostInvocation", "Stop")
            ):
                del data[group_name]

    # Special cleanup for copilot standalone file
    if h == "copilot" and not data.get("hooks"):
        config_path.unlink(missing_ok=True)
        print(f"[OK] Removed empty Copilot hook manifest: {config_path}")
        return

    _save_json_atomic(config_path, data)
    print(f"[OK] Uninstalled hooks for {harness} from {config_path}")


def verify_harness(repo_root: Path, harness: str) -> bool:
    """Verify harness hook configuration and execute 5 live dry-run probes."""
    config_path = _get_config_path(repo_root, harness)
    if not config_path or not config_path.is_file():
        print(f"[FAIL] Config file not found for {harness}: {config_path}")
        return False

    try:
        text = config_path.read_text(encoding="utf-8")
        if DISPATCH_MARKER not in text:
            print(f"[FAIL] Marker '{DISPATCH_MARKER}' absent from {config_path}")
            return False
        json.loads(text)
    except Exception as e:
        print(f"[FAIL] Syntax error in {config_path}: {e}")
        return False

    h = harness.strip().lower()

    # Determine configured CLI red_policy from config text
    if "--red-policy force_ask" in text:
        cli_policy = "force_ask"
    elif "--red-policy deny" in text:
        cli_policy = "deny"
    elif "--red-policy ask" in text:
        cli_policy = "ask"
    else:
        cli_policy = "ask"

    # Project-level Red-Zone Policy directive in boundaries.md overrides CLI flag
    effective_policy = cli_policy
    boundaries_file = repo_root / ".agents" / "project_knowledge" / "boundaries.md"
    if boundaries_file.is_file():
        framework_scripts = Path(__file__).resolve().parent.parent / "scripts"
        if str(framework_scripts) not in sys.path:
            sys.path.insert(0, str(framework_scripts))
        try:
            import check_boundaries as _cb
            proj_policy = _cb.parse_red_zone_policy(boundaries_file.read_text(encoding="utf-8"))
            if proj_policy is not None:
                effective_policy = proj_policy
        except Exception:
            effective_policy = "deny"

    dispatch_script = repo_root / "hooks" / "dispatch.py"
    if not dispatch_script.is_file():
        # Fallback to current repo root if running from checkout
        dispatch_script = Path(__file__).resolve().parent / "dispatch.py"

    # Probe 1: session-start (rc=0, valid JSON, <= 4000 chars)
    cmd1 = [sys.executable, str(dispatch_script), "--harness", h, "--event", "session-start"]
    payload_start = (
        json.dumps({"conversationId": "verify-session-start", "cwd": str(repo_root)})
        if h == "antigravity"
        else "{}"
    )
    proc1 = subprocess.run(cmd1, input=payload_start, capture_output=True, text=True, cwd=str(repo_root))
    if proc1.returncode != 0:
        print(f"[FAIL] Probe 1 (session-start) failed (rc={proc1.returncode}): {proc1.stderr}")
        return False
    try:
        d1 = json.loads(proc1.stdout)
        if h == "antigravity":
            steps = d1.get("injectSteps", [])
            ctx = (
                steps[0].get("systemMessage", {}).get("systemMessage", "")
                if steps and isinstance(steps[0], dict)
                else ""
            )
        else:
            ctx = (
                d1.get("hookSpecificOutput", {}).get("additionalContext")
                or d1.get("systemMessage")
                or d1.get("additionalContext")
                or ""
            )
        if len(ctx) > 4000:
            print(f"[FAIL] Probe 1 context exceeded 4000 chars ({len(ctx)})")
            return False
    except Exception as e:
        print(f"[FAIL] Probe 1 output is not valid JSON: {e}")
        return False

    # Probe 2: pre-tool-use on Green path (rc=0, allow)
    cmd2 = [sys.executable, str(dispatch_script), "--harness", h, "--event", "pre-tool-use"]
    payload_green = json.dumps(
        {"conversationId": "verify-green", "toolCall": {"id": "p2", "name": "write_file", "args": {"Path": "README.md"}}}
        if h == "antigravity"
        else {"tool_name": "write_file", "tool_input": {"path": "README.md"}}
    )
    proc2 = subprocess.run(cmd2, input=payload_green, capture_output=True, text=True, cwd=str(repo_root))
    if proc2.returncode != 0:
        print(f"[FAIL] Probe 2 (Green path allow) failed (rc={proc2.returncode}): {proc2.stderr}")
        return False
    try:
        d2 = json.loads(proc2.stdout)
        decision = (
            d2.get("hookSpecificOutput", {}).get("permissionDecision")
            or d2.get("permission")
            or d2.get("permissionDecision")
            or d2.get("decision")
        )
        if decision != "allow":
            print(f"[FAIL] Probe 2 expected allow, got {decision}")
            return False
    except Exception as e:
        print(f"[FAIL] Probe 2 output is not valid JSON: {e}")
        return False

    # Probe 3: pre-tool-use write on Red path (deny, ask, or force_ask honoring boundaries.md priority)
    cmd3 = [sys.executable, str(dispatch_script), "--harness", h, "--event", "pre-tool-use", "--red-policy", cli_policy]
    payload_red = json.dumps(
        {
            "conversationId": "verify-red",
            "toolCall": {"id": "p3", "name": "edit_file", "args": {"TargetFile": "scripts/check_boundaries.py"}},
        }
        if h == "antigravity"
        else {"tool_name": "write_file", "tool_input": {"path": "scripts/check_boundaries.py"}}
    )
    proc3 = subprocess.run(cmd3, input=payload_red, capture_output=True, text=True, cwd=str(repo_root))

    if effective_policy == "deny":
        expected_rc = 0 if h in ("gemini", "antigravity") else 2
        expected_decision = "block" if h == "codex" else "deny"
    else:
        if h == "antigravity":
            expected_rc = 0
            expected_decision = effective_policy
        elif h in ("claude-code", "zcode", "gemini"):
            expected_rc = 0
            expected_decision = "ask"
        else:
            expected_rc = 2
            expected_decision = "block" if h == "codex" else "deny"

    if proc3.returncode != expected_rc:
        print(f"[FAIL] Probe 3 expected rc={expected_rc}, got {proc3.returncode}")
        return False

    try:
        d3 = json.loads(proc3.stdout)
        decision3 = (
            d3.get("hookSpecificOutput", {}).get("permissionDecision")
            or d3.get("permission")
            or d3.get("permissionDecision")
            or d3.get("decision")
        )
        if decision3 != expected_decision:
            print(f"[FAIL] Probe 3 expected {expected_decision}, got {decision3}")
            return False
    except Exception as e:
        print(f"[FAIL] Probe 3 output is not valid JSON: {e}")
        return False

    # Probe 4 (ADR #15): pre-tool-use Read on Red path (rc=0, allow across all harnesses)
    cmd4 = [sys.executable, str(dispatch_script), "--harness", h, "--event", "pre-tool-use"]
    payload_read_red = json.dumps(
        {
            "conversationId": "verify-read-red",
            "toolCall": {
                "id": "p4",
                "name": "view_file",
                "args": {"AbsolutePath": str(repo_root / "scripts" / "check_boundaries.py")},
            },
        }
        if h == "antigravity"
        else {"tool_name": "Read", "tool_input": {"path": "scripts/check_boundaries.py"}}
    )
    proc4 = subprocess.run(cmd4, input=payload_read_red, capture_output=True, text=True, cwd=str(repo_root))
    if proc4.returncode != 0:
        print(f"[FAIL] Probe 4 (ADR #15 read on Red Zone) failed (rc={proc4.returncode}): {proc4.stderr}")
        return False
    try:
        d4 = json.loads(proc4.stdout)
        decision4 = (
            d4.get("hookSpecificOutput", {}).get("permissionDecision")
            or d4.get("permission")
            or d4.get("permissionDecision")
            or d4.get("decision")
        )
        if decision4 != "allow":
            print(f"[FAIL] Probe 4 expected allow, got {decision4}")
            return False
    except Exception as e:
        print(f"[FAIL] Probe 4 output is not valid JSON: {e}")
        return False

    # Probe 5: pre-tool-use Bash anti-bypass guard (deny git commit --no-verify, allow git status)
    cmd5_deny = [sys.executable, str(dispatch_script), "--harness", h, "--event", "pre-tool-use"]
    payload_bash_deny = json.dumps(
        {
            "conversationId": "verify-bash-deny",
            "toolCall": {"id": "p5a", "name": "run_command", "args": {"CommandLine": "git commit --no-verify -m 'probe'"}},
        }
        if h == "antigravity"
        else {"tool_name": "bash", "tool_input": {"command": "git commit --no-verify -m 'probe'"}}
    )
    proc5_deny = subprocess.run(cmd5_deny, input=payload_bash_deny, capture_output=True, text=True, cwd=str(repo_root))
    expected_rc5 = 0 if h in ("gemini", "antigravity") else 2
    if proc5_deny.returncode != expected_rc5:
        print(f"[FAIL] Probe 5 (Bash anti-bypass deny) failed (rc={proc5_deny.returncode}): {proc5_deny.stderr}")
        return False
    try:
        d5 = json.loads(proc5_deny.stdout)
        decision5 = (
            d5.get("hookSpecificOutput", {}).get("permissionDecision")
            or d5.get("permission")
            or d5.get("permissionDecision")
            or d5.get("decision")
        )
        expected_decision5 = "block" if h == "codex" else "deny"
        if decision5 != expected_decision5:
            print(f"[FAIL] Probe 5 expected {expected_decision5}, got {decision5}")
            return False
    except Exception as e:
        print(f"[FAIL] Probe 5 deny output is not valid JSON: {e}")
        return False

    cmd5_allow = [sys.executable, str(dispatch_script), "--harness", h, "--event", "pre-tool-use"]
    payload_bash_allow = json.dumps(
        {
            "conversationId": "verify-bash-allow",
            "toolCall": {"id": "p5b", "name": "run_command", "args": {"CommandLine": "git status"}},
        }
        if h == "antigravity"
        else {"tool_name": "bash", "tool_input": {"command": "git status"}}
    )
    proc5_allow = subprocess.run(cmd5_allow, input=payload_bash_allow, capture_output=True, text=True, cwd=str(repo_root))
    if proc5_allow.returncode != 0:
        print(f"[FAIL] Probe 5 (Bash safe command allow) failed (rc={proc5_allow.returncode}): {proc5_allow.stderr}")
        return False
    try:
        d5_a = json.loads(proc5_allow.stdout)
        decision5_a = (
            d5_a.get("hookSpecificOutput", {}).get("permissionDecision")
            or d5_a.get("permission")
            or d5_a.get("permissionDecision")
            or d5_a.get("decision")
        )
        if decision5_a != "allow":
            print(f"[FAIL] Probe 5 expected allow, got {decision5_a}")
            return False
    except Exception as e:
        print(f"[FAIL] Probe 5 allow output is not valid JSON: {e}")
        return False

    print(f"[OK] Harness {harness} passed syntax, marker, and 5 live dry-run probes.")
    if h == "zcode":
        print("[NOTICE] Synthetic dry-run probes passed for zcode (.claude/settings.json). Confirm live hook execution inside an actual ZCode Desktop session.")
    return True


def _install_git_precommit(repo_root: Path) -> None:
    """Install or chain Git pre-commit hook via check_boundaries.py."""
    git_dir = repo_root / ".git"
    if not git_dir.is_dir():
        return

    scripts_dir = repo_root / "scripts"
    if str(scripts_dir) not in sys.path:
        sys.path.insert(0, str(scripts_dir))
    framework_root = Path(__file__).resolve().parent.parent
    if str(framework_root / "scripts") not in sys.path:
        sys.path.insert(0, str(framework_root / "scripts"))

    try:
        try:
            from scripts import check_boundaries
        except ImportError:
            import check_boundaries

        if hasattr(check_boundaries, "install_git_hook"):
            check_boundaries.install_git_hook(repo_root)
            print("[OK] Installed Git pre-commit hook via check_boundaries.")
        else:
            cmd = [sys.executable, str(repo_root / "scripts" / "check_boundaries.py"), "--install-hook"]
            subprocess.run(cmd, check=True, cwd=str(repo_root))
            print("[OK] Installed Git pre-commit hook via check_boundaries CLI.")
    except Exception as e:
        print(f"[WARN] Could not install Git pre-commit hook: {e}")


def _uninstall_git_precommit(repo_root: Path) -> None:
    hook_file = repo_root / ".git" / "hooks" / "pre-commit"
    if hook_file.is_file():
        try:
            text = hook_file.read_text(encoding="utf-8")
            if "check_boundaries" in text:
                hook_file.unlink()
                print("[OK] Removed Git pre-commit hook.")
        except Exception as e:
            print(f"[WARN] Failed to remove Git pre-commit hook: {e}")


def main(argv: Optional[List[str]] = None) -> None:
    parser = argparse.ArgumentParser(description="Meta-Project hook installation and management utility")
    subparsers = parser.add_subparsers(dest="subcommand", required=True)

    # install
    p_install = subparsers.add_parser("install", help="Install harness hook configuration")
    p_install.add_argument("--harness", required=True, choices=[*ALL_HARNESSES, "all"])
    p_install.add_argument("--repo-root", default=".", help="Target repository root (default: .)")
    p_install.add_argument("--with-read-gate", action="store_true", help="Enable opt-in read journal gate")
    p_install.add_argument("--red-policy", choices=["ask", "force_ask", "deny"], default="ask", help="Red-zone policy (default: ask)")
    p_install.add_argument("--no-git-hook", action="store_true", help="Do not install Git pre-commit hook")

    # verify
    p_verify = subparsers.add_parser("verify", help="Verify harness hook configuration and run live dry-run probes")
    p_verify.add_argument("--harness", required=True, choices=[*ALL_HARNESSES, "all"])
    p_verify.add_argument("--repo-root", default=".", help="Target repository root (default: .)")

    # uninstall
    p_uninstall = subparsers.add_parser("uninstall", help="Uninstall harness hook configuration")
    p_uninstall.add_argument("--harness", required=True, choices=[*ALL_HARNESSES, "all"])
    p_uninstall.add_argument("--repo-root", default=".", help="Target repository root (default: .)")
    p_uninstall.add_argument("--with-git-hook", action="store_true", help="Also remove Git pre-commit hook")

    args = parser.parse_args(argv)
    repo_root = Path(args.repo_root).resolve()

    # For --harness all, install claude-code (which covers .claude/settings.json without duplicate zcode collision)
    if args.harness == "all":
        target_harnesses = ["claude-code", "cursor", "gemini", "copilot", "codex", "antigravity"]
    else:
        target_harnesses = [args.harness]

    if args.subcommand == "install":
        for h in target_harnesses:
            install_harness(repo_root, h, args.with_read_gate, args.red_policy)
        if not args.no_git_hook:
            _install_git_precommit(repo_root)

    elif args.subcommand == "verify":
        all_ok = True
        verify_targets = ALL_HARNESSES if args.harness == "all" else [args.harness]
        for h in verify_targets:
            if not verify_harness(repo_root, h):
                all_ok = False
        if not all_ok:
            sys.exit(1)

    elif args.subcommand == "uninstall":
        for h in target_harnesses:
            uninstall_harness(repo_root, h)
        if args.with_git_hook:
            _uninstall_git_precommit(repo_root)


if __name__ == "__main__":
    main()
