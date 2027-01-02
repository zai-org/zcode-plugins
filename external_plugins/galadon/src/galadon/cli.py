from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

from . import __version__
from .adapters import DeployError, adapter_for
from .config import (
    LAYOUTS,
    STACKS,
    TEMPLATES,
    ConfigError,
    ProjectConfig,
    load_config,
    render_probe_expect,
)
from .extensions import template_dir
from .gates import check_learn, run_checks
from .layouts import ensure_agent_slots, layout_listing
from .loop import (
    CHECKS_PATH,
    dump_payload,
    infer_phase,
    next_payload,
    unchecked_acceptance,
    uncommitted_paths,
    update_agents_block,
)
from .ports import DeployContext, ProbeResult
from .templates import FileTemplateProvider, TemplateError
from .util import GitError, StateFileError, git_context, now_iso, write_json


def _root(value: str) -> Path:
    return Path(value).expanduser().resolve()


def _load(args: argparse.Namespace) -> tuple[Path, ProjectConfig]:
    """Read the config for the requested environment and restore the local
    `.agents/` slots a fresh clone lacks. A `--dry-run` writes nothing, so it
    restores none."""
    root = _root(args.path)
    config = load_config(root, env=getattr(args, "env", "") or None)
    if getattr(args, "dry_run", False):
        return root, config
    restored = ensure_agent_slots(root, config)
    if restored:
        print(
            f"galadon: recreated {len(restored)} missing local slot(s) under .agents/ "
            f"({', '.join(restored)}); they are gitignored by design, so a fresh "
            "clone starts without them",
            file=sys.stderr,
        )
    return root, config


def _sync_agents(root: Path, config) -> dict:
    payload = next_payload(root, config)
    update_agents_block(root, payload)
    return payload


def _require_confirmation(config, args: argparse.Namespace, action: str) -> None:
    if config.deploy.protected and not args.yes_prod:
        raise ConfigError(
            f"{config.deploy.env} is a production environment; "
            f"{action} requires --yes-prod in the current session"
        )


def _kept_config_refusal(
    root: Path, current: ProjectConfig, asked: dict[str, str | None]
) -> ConfigError | None:
    """Why `init --force` cannot do what the flags ask — None when it can. The
    `galadon.yaml` that is already there is kept, so only what it names can be
    rendered."""
    problems: list[str] = []
    flags: list[str] = []
    if (current.layout, current.stack) != (asked["layout"], asked["stack"]):
        problems.append(f"layout {current.layout} / {current.stack}")
        flags.append(f"--layout {current.layout}")
        if current.layout != "none":
            flags.append(f"--stack {current.stack}")
    # `--template` and `--role` are the file's unless the flags name another.
    for name in ("template", "role"):
        kept = getattr(current, name)
        if asked[name] and asked[name] != kept:
            problems.append(f"{name} {kept}")
            flags.append(f"--{name} {kept}")
    if not problems:
        return None
    return ConfigError(
        f"{root} already has a galadon.yaml with {' and '.join(problems)}; init keeps that file "
        f"and only adds missing files, so run again with {' '.join(flags)}"
    )


def cmd_init(args: argparse.Namespace) -> int:
    if args.list_layouts:
        print(layout_listing())
        return 0
    root = _root(args.path)
    stack = args.stack if args.layout != "none" else "none"
    config_path = root / "galadon.yaml"
    if root.exists() and any(root.iterdir()) and not args.force:
        raise ConfigError(
            f"{root} is not empty; use --force to add the missing Galadon files "
            "(the files already there are kept)"
        )
    current = None
    if config_path.is_file():
        # Rendering only adds files, so the yaml is never rewritten: a layout,
        # stack, profile or role it does not name could not be honoured.
        current = load_config(root)
        refusal = _kept_config_refusal(
            root,
            current,
            {"layout": args.layout, "stack": stack, "template": args.template, "role": args.role},
        )
        if refusal is not None:
            raise refusal
    template = current.template if current else args.template or "web"
    role = current.role if current else args.role or "solo"
    # Nothing is created before the template root and profile are known to be
    # usable: a bad `--template` must not leave an empty directory behind.
    # A project that already has a config keeps its own name in added files.
    name = (current.name if current else "") or args.name or root.name
    provider = FileTemplateProvider(template_dir(current) if current else None)
    result = provider.render(
        root,
        template,
        role,
        name,
        layout=args.layout,
        stack=stack,
    )
    for directory in ("spec", "wiki", "verify", "release", ".galadon"):
        (root / directory).mkdir(parents=True, exist_ok=True)
    config = load_config(root)
    payload = _sync_agents(root, config)
    if args.json:
        print(
            json.dumps(
                {
                    "root": str(root),
                    "layout": config.layout,
                    "stack": config.stack,
                    **result,
                    **payload,
                },
                ensure_ascii=False,
                indent=2,
            )
        )
    else:
        print(f"Galadon initialized: {root}")
        print(f"  template: {config.template}")
        print(f"  layout:   {config.layout} / {config.stack}")
        print(f"  role:     {config.role}")
        print(f"  phase:    {payload['phase']}")
        print(f"  next:     {payload['next']}")
        if result["skipped"]:
            print(f"  kept {len(result['skipped'])} existing file(s), none overwritten:")
            for relative in result["skipped"]:
                print(f"    {relative}")
    return 0


def cmd_next(args: argparse.Namespace) -> int:
    root, config = _load(args)
    payload = _sync_agents(root, config)
    if args.json:
        print(dump_payload(payload))
    else:
        print(f"{config.name}: {payload['phase']} / {payload['role']}")
        print(payload["next"])
    return 0


def cmd_check(args: argparse.Namespace) -> int:
    root, config = _load(args)
    phase = infer_phase(root, config)
    # `done` is the learn gate passed: the retro and the layout are all it has.
    report = check_learn(root, config) if phase in {"learn", "done"} else run_checks(root, config)
    payload = _sync_agents(root, config)
    if args.json:
        # `phase` is the loop's phase, as the text output and `next` report it.
        print(
            json.dumps(
                {**report, "phase": payload["phase"], "next": payload},
                ensure_ascii=False,
                indent=2,
            )
        )
    else:
        print(f"Galadon check: {'PASS' if report['ok'] else 'FAIL'}")
        for item in report["results"]:
            print(f"  [{item['code']}] {item['id']}: {item.get('stdout', '').strip()}")
            # A failure that only went to stderr showed as an empty line; the
            # reason was in the evidence file and nowhere else.
            if item["code"] != 0 and item.get("stderr", "").strip():
                for line in item["stderr"].strip().splitlines():
                    print(f"      {line}")
        print(f"  phase: {payload['phase']}")
        print(f"  next:  {payload['next']}")
    return 0 if report["ok"] else 1


def cmd_new(args: argparse.Namespace) -> int:
    root, config = _load(args)
    phase = infer_phase(root, config)
    if phase != "done":
        raise ConfigError(
            f"the current loop is still in {phase}; finish it before starting a new one"
        )
    archive = root / ".galadon" / "history" / now_iso().replace(":", "-")
    archived: list[str] = []
    # The retro goes with them: left in place it satisfied the next loop's
    # learn gate, so every loop after the first skipped its retro.
    for relative in (CHECKS_PATH, config.paths.release, config.paths.retro):
        source = root / relative
        if source.is_file():
            archive.mkdir(parents=True, exist_ok=True)
            destination = archive / source.name
            shutil.move(str(source), str(destination))
            archived.append(str(destination.relative_to(root)))
    payload = _sync_agents(root, config)
    if args.json:
        print(json.dumps({"archived": archived, "next": payload}, ensure_ascii=False, indent=2))
    else:
        print(f"Galadon new loop: {config.name}")
        for item in archived:
            print(f"  archived: {item}")
        print(f"  phase: {payload['phase']}")
        print(f"  next:  {payload['next']}")
    return 0


def _ship_plan(config, adapter, ctx, refusals: list[str]) -> dict:
    plan = {
        "project": config.name,
        "env": config.deploy.env,
        "adapter": adapter.name,
        "target": adapter.describe(ctx),
        "build": config.deploy.build or "(no command)",
        "migrate": config.deploy.migrate or "(no command)",
        "release": config.deploy.release or "(no command)",
        "probe": config.deploy.probe_url or "(not configured: ship will fail)",
        "checks": "not run by --dry-run",
    }
    if refusals:
        plan["would_refuse"] = refusals
    if config.deploy.protected:
        plan["requires"] = "--yes-prod"
    return plan


def cmd_ship(args: argparse.Namespace) -> int:
    root, config = _load(args)
    ctx = DeployContext(root=root, config=config, env=config.deploy.env)
    phase = infer_phase(root, config)
    if phase in {"learn", "done"}:
        raise ConfigError("this change has already shipped; write the retro or start a new spec")

    context = git_context(root)
    uncommitted = uncommitted_paths(root, config, context)
    unchecked = unchecked_acceptance(root, config)
    adapter = adapter_for(config, root)

    refusals: list[str] = []
    if uncommitted:
        refusals.append(
            f"uncommitted changes would ship under commit {context.commit or '(unknown)'}: "
            f"{', '.join(uncommitted)}; commit them first"
        )
    if unchecked:
        refusals.append(
            f"{unchecked} acceptance criteria in {config.paths.spec} are still unchecked; "
            "tick each one once it is verified"
        )
    no_commit = None
    if getattr(adapter, "requires_commit", False) and not context.commit:
        no_commit = (
            f"the {adapter.name} adapter names each release after the git commit, but this project "
            "has none — it is not in a repository, or the repository around it does not track it; "
            "commit it first"
        )
        refusals.append(no_commit)

    if args.dry_run:
        # A preview only: it runs nothing, writes nothing and moves no phase.
        plan = _ship_plan(config, adapter, ctx, refusals)
        if args.json:
            print(json.dumps(plan, ensure_ascii=False, indent=2))
        else:
            for key, value in plan.items():
                if isinstance(value, list):
                    print(f"{key}:")
                    for item in value:
                        print(f"  - {item}")
                else:
                    print(f"{key}: {value}")
        return 0

    if uncommitted:
        raise ConfigError(refusals[0])
    if unchecked:
        raise ConfigError(
            f"{unchecked} acceptance criteria in {config.paths.spec} are still unchecked; "
            "ship refuses to release a spec nobody has verified — tick each one once it is verified"
        )
    if no_commit:
        raise ConfigError(no_commit)
    _require_confirmation(config, args, "a release to it")

    report = run_checks(root, config)
    if not report["ok"]:
        payload = _sync_agents(root, config)
        print("Galadon ship refused: verification failed", file=sys.stderr)
        print(payload["next"], file=sys.stderr)
        return 2

    print(f"Galadon ship: {ctx.env} -> {adapter.describe(ctx)}", file=sys.stderr)
    if context.toplevel is not None and not context.versioned:
        print(
            f"galadon: {root} is inside the repository {context.toplevel} but not tracked "
            "by it; this release carries no commit",
            file=sys.stderr,
        )
    ctx.commit = context.commit or ""
    if "{{COMMIT}}" in config.deploy.probe_expect:
        # Before the build, not after: a build has side effects of its own.
        render_probe_expect(config.deploy.probe_expect, context.commit)
    preflight = getattr(adapter, "preflight", None)
    if preflight is not None:
        result = preflight(ctx) or {}
        for note in result.get("notes") or []:
            print(f"galadon: {note}", file=sys.stderr)

    artifact = adapter.build(ctx)
    adapter.migrate(ctx)
    release = adapter.release(ctx, artifact)
    build_commit = str(release.metadata.get("commit") or context.commit or "")

    try:
        probe = adapter.probe(ctx, release)
        if not isinstance(probe, ProbeResult):
            raise TypeError(f"probe() returned {type(probe).__name__}, not a ProbeResult")
    except DeployError as exc:
        probe = ProbeResult(ok=False, detail=str(exc), url=config.deploy.probe_url or None)
    except Exception as exc:  # the release is live: any failure still has to roll back and be recorded
        probe = ProbeResult(
            ok=False, detail=f"{type(exc).__name__}: {exc}", url=config.deploy.probe_url or None
        )

    rollback = None
    if not probe.ok:
        rollback = {
            "attempted": True,
            "ok": False,
            "superseded": False,
            "version": None,
            "error": None,
            "probe": None,
        }
        try:
            adapter.rollback(ctx, release)
        except DeployError as exc:
            _record_rollback(rollback, release, str(exc))
        except Exception as exc:  # never leave a failed release live because the rollback crashed
            _record_rollback(rollback, release, f"{type(exc).__name__}: {exc}")
        else:
            _record_rollback(rollback, release)
        if rollback.get("superseded"):
            print(
                "galadon: probe failed; current was switched to a later release, "
                f"so nothing was rolled back: {rollback.get('live') or 'no release'} is live",
                file=sys.stderr,
            )
        elif rollback.get("ok") and rollback.get("first_release"):
            stopped = " and the service stopped" if rollback.get("service_stopped") else ""
            print(
                f"galadon: probe failed; this was the first release, so nothing is left live: "
                f"current removed{stopped}",
                file=sys.stderr,
            )
        elif rollback.get("ok"):
            live = rollback.get("actual") or rollback.get("version") or "(unknown)"
            target = f" at {rollback['target']}" if rollback.get("target") else ""
            print(
                f"galadon: probe failed; rolled back automatically: "
                f"release {live} is live again{target}",
                file=sys.stderr,
            )
        elif rollback.get("error"):
            print(
                f"galadon: probe failed; rollback failed: {rollback['error']}",
                file=sys.stderr,
            )

    actual_commit = probe.actual
    if rollback is not None and rollback.get("ok"):
        actual_commit = rollback.get("actual") or rollback.get("version")
    record = {
        "ok": probe.ok,
        "at": now_iso(),
        "env": ctx.env,
        "adapter": adapter.name,
        "commit": build_commit or None,
        "actual_commit": actual_commit,
        "artifact": {
            "path": str(artifact.path.relative_to(root)) if artifact.path.is_relative_to(root) else str(artifact.path),
            "digest": artifact.digest,
        },
        "probe": {
            "ok": probe.ok,
            "detail": probe.detail,
            "url": probe.url,
            "actual": probe.actual,
        },
        "pruned": list(release.metadata.get("pruned") or []),
    }
    if rollback is not None:
        record["rollback"] = rollback
    write_json(root / config.paths.release, record)
    payload = _sync_agents(root, config)
    if args.json:
        print(json.dumps({"release": record, "next": payload}, ensure_ascii=False, indent=2))
    else:
        print(f"Galadon ship: {'PASS' if probe.ok else 'FAIL'} ({ctx.env})")
        print(f"  probe: {probe.detail}")
        if rollback is not None:
            if rollback.get("superseded"):
                print(
                    "  rollback: skipped; current was switched to a later release "
                    f"({rollback.get('live') or 'no release'})"
                )
            elif rollback.get("ok") and rollback.get("first_release"):
                print("  rollback: first release; nothing is live")
            elif rollback.get("ok"):
                live = rollback.get("actual") or rollback.get("version")
                print(f"  rollback: release {live} is live again")
            elif rollback.get("error"):
                print(f"  rollback: failed: {rollback['error']}")
        if record["pruned"]:
            print(f"  pruned: {', '.join(record['pruned'])}")
        print(f"  next:  {payload['next']}")
    return 0 if probe.ok else 1


_UNREPORTED_ROLLBACK = (
    "rollback() reported no boolean `ok`: a DeployPort writes its outcome to "
    "release.metadata['rollback'], and one without `ok` true or false counts as failed"
)
_ROLLBACK_WITHOUT_REASON = (
    "rollback() reported ok false without an error; it should name why in "
    "release.metadata['rollback']['error']"
)


def _record_rollback(rollback: dict, release, error: str | None = None) -> None:
    """Merge what the port wrote into the record. A rollback that raised, or
    that left no boolean `ok`, is recorded as failed."""
    info = release.metadata.get("rollback")
    info = info if isinstance(info, dict) else {}
    rollback.update(info)
    rollback["attempted"] = True
    if error is None and not isinstance(info.get("ok"), bool):
        error = _UNREPORTED_ROLLBACK
    rollback["ok"] = error is None and info["ok"] is True
    if not rollback["ok"] and not rollback.get("superseded") and error is None and not rollback.get("error"):
        error = _ROLLBACK_WITHOUT_REASON
    if error is not None:
        rollback["error"] = error


def cmd_bootstrap(args: argparse.Namespace) -> int:
    root, config = _load(args)
    _require_confirmation(config, args, "provisioning it")
    adapter = adapter_for(config, root)
    ctx = DeployContext(root=root, config=config, env=config.deploy.env)
    print(f"Galadon bootstrap: {ctx.env} -> {adapter.describe(ctx)}", file=sys.stderr)
    result = adapter.bootstrap(ctx)
    if not args.json:
        print(f"Galadon bootstrap: {ctx.env}")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


def cmd_teardown(args: argparse.Namespace) -> int:
    if not args.yes:
        raise ConfigError("teardown removes what bootstrap provisioned; pass --yes to confirm")
    root, config = _load(args)
    _require_confirmation(config, args, "removing it")
    adapter = adapter_for(config, root)
    ctx = DeployContext(root=root, config=config, env=config.deploy.env)
    print(f"Galadon teardown: {ctx.env} -> {adapter.describe(ctx)}", file=sys.stderr)
    result = adapter.teardown(ctx)
    if not args.json:
        print(f"Galadon teardown: {ctx.env}")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="galadon")
    parser.add_argument("--version", action="version", version=f"galadon {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)

    init = sub.add_parser("init", help="Initialize an engineering workspace.")
    init.add_argument("--path", default=".", help="Target directory.")
    init.add_argument("--name", default="", help="Project name; defaults to the directory name.")
    init.add_argument(
        "--template",
        default=None,
        help=f"Template profile: {', '.join(TEMPLATES)} (default: web); a custom template root may add more.",
    )
    init.add_argument(
        "--role",
        choices=["solo", "six-ring", "orchestrator"],
        default=None,
        help="Role preset to write into galadon.yaml (default: solo).",
    )
    init.add_argument(
        "--layout",
        choices=list(LAYOUTS),
        default="none",
        help="Project layering contract; the default renders the base template only.",
    )
    init.add_argument(
        "--stack",
        choices=list(STACKS),
        default="python",
        help="Code skeleton and checks; only used together with --layout.",
    )
    init.add_argument(
        "--list-layouts",
        action="store_true",
        help="Print the layouts and stacks this build ships, then exit.",
    )
    init.add_argument(
        "--force",
        action="store_true",
        help="Add the missing Galadon files to a non-empty directory; existing files are kept.",
    )
    init.add_argument("--json", action="store_true")
    init.set_defaults(func=cmd_init)

    next_cmd = sub.add_parser("next", help="Show the current phase and one next action.")
    next_cmd.add_argument("--path", default=".")
    next_cmd.add_argument("--json", action="store_true")
    next_cmd.set_defaults(func=cmd_next)

    check = sub.add_parser("check", help="Run the current phase gate.")
    check.add_argument("--path", default=".")
    check.add_argument("--json", action="store_true")
    check.set_defaults(func=cmd_check)

    new_cmd = sub.add_parser(
        "new",
        help="Start a new iteration by archiving the check record, the release record and the retro.",
    )
    new_cmd.add_argument("--path", default=".")
    new_cmd.add_argument("--json", action="store_true")
    new_cmd.set_defaults(func=cmd_new)

    ship = sub.add_parser("ship", help="Build, verify, release and probe.")
    ship.add_argument("--path", default=".")
    ship.add_argument(
        "--env", default="", help="Target environment; defaults to deploy.env in galadon.yaml."
    )
    ship.add_argument(
        "--dry-run",
        action="store_true",
        help="Print the plan and the refusals the loop can see; run no check and change nothing.",
    )
    ship.add_argument(
        "--yes-prod",
        action="store_true",
        help="Confirm a release to a production environment.",
    )
    ship.add_argument("--json", action="store_true")
    ship.set_defaults(func=cmd_ship)

    bootstrap = sub.add_parser("bootstrap", help="Provision the deployment target (adapter-defined).")
    bootstrap.add_argument("--path", default=".")
    bootstrap.add_argument("--env", default="")
    bootstrap.add_argument("--yes-prod", action="store_true", help="Confirm production provisioning.")
    bootstrap.add_argument("--json", action="store_true")
    bootstrap.set_defaults(func=cmd_bootstrap)

    teardown = sub.add_parser("teardown", help="Remove what bootstrap provisioned (adapter-defined).")
    teardown.add_argument("--path", default=".")
    teardown.add_argument("--env", default="")
    teardown.add_argument("--yes", action="store_true", help="Confirm the destructive teardown.")
    teardown.add_argument("--yes-prod", action="store_true", help="Confirm production teardown.")
    teardown.add_argument("--json", action="store_true")
    teardown.set_defaults(func=cmd_teardown)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except (
        ConfigError,
        TemplateError,
        DeployError,
        FileNotFoundError,
        GitError,
        StateFileError,
        UnicodeDecodeError,
    ) as exc:
        print(f"galadon: {exc}", file=sys.stderr)
        return 2
