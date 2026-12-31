"""Etch CLI (kernel command: etch).

Product commands for the v2 memory core: direct remember/search/correct/forget,
evidence view/export, pause/exclude, standard MCP server, host connect (ZCode,
DSH, ...), and host lifecycle hooks. No candidate approval queue and no
external model.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import click

from . import __version__
from .errors import EtchError, IOFailure


def _emit_error(exc: EtchError, as_json: bool) -> None:
    if as_json:
        click.echo(json.dumps(exc.to_envelope(), ensure_ascii=False), err=True)
    else:
        click.echo(f"error [{exc.code}]: {exc.message}", err=True)
        if exc.hint:
            click.echo(f"hint: {exc.hint}", err=True)
    raise SystemExit(exc.exit_code)


def _emit(payload: dict, as_json: bool) -> None:
    if as_json:
        click.echo(json.dumps(payload, ensure_ascii=False))
        return
    if not payload.get("ok", True):
        error = payload.get("error") or {}
        message = f"error [{error.get('code', 'E_INTERNAL')}]: {error.get('message', '')}"
        click.echo(message, err=True)
        raise SystemExit(1)
    if "exportedAt" in payload:
        click.echo(
            f"exported {payload['memoryCount']} memories, "
            f"{payload['evidenceCount']} evidence items"
        )
        return
    if "recordId" in payload and "statement" in payload:
        click.echo(f"{payload['recordId']} {payload.get('statement') or ''}".rstrip())
        return
    if "activeMemories" in payload:
        click.echo(
            f"memories={payload['activeMemories']} forgotten={payload['forgottenMemories']} "
            f"evidence={payload['evidenceCount']} paused={str(payload['paused']).lower()}"
        )
        return
    click.echo(json.dumps(payload, ensure_ascii=False))


@click.group(help="Etch — AI memory; kernel command: etch.")
@click.version_option(__version__, "--version", "-V", prog_name="etch", message="%(version)s")
def cli() -> None:
    pass


@cli.command("remember", help="Directly save a memory (no approval queue, no external model).")
@click.argument("statement")
@click.option("--body", default=None, help="Optional long-form detail.")
@click.option("--tag", "tags", multiple=True, help="Tag (repeatable).")
@click.option("--source", default=None, help="Optional short source label.")
@click.option("--idempotency-key", default=None, help="Optional idempotency key.")
@click.option("--state-key", default=None, help="Stable key for mutable state.")
@click.option(
    "--supersedes",
    "supersedes",
    multiple=True,
    help="Record id to mark superseded by this memory (repeatable).",
)
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def remember_command(
    statement: str,
    body: str | None,
    tags: tuple[str, ...],
    source: str | None,
    idempotency_key: str | None,
    state_key: str | None,
    supersedes: tuple[str, ...],
    as_json: bool,
) -> None:
    from .memory import MemoryCore

    try:
        with MemoryCore() as core:
            result = core.remember(
                statement,
                body=body,
                tags=list(tags),
                provenance=source,
                idempotency_key=idempotency_key,
                state_key=state_key,
                supersedes=list(supersedes),
            )
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    _emit(result, as_json)


@cli.command("search", help="Search memories and raw evidence in any language.")
@click.argument("query")
@click.option("--limit", default=8, type=int, show_default=True)
@click.option("--no-evidence", is_flag=True, help="Do not include raw evidence results.")
@click.option("--include-superseded", is_flag=True, help="Include replaced state memories.")
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def search_command(
    query: str,
    limit: int,
    no_evidence: bool,
    include_superseded: bool,
    as_json: bool,
) -> None:
    from .memory import MemoryCore

    try:
        with MemoryCore() as core:
            result = core.search(
                query,
                limit=limit,
                include_evidence=not no_evidence,
                include_superseded=include_superseded,
            )
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    if as_json:
        click.echo(json.dumps(result, ensure_ascii=False))
        return
    if not result["results"]:
        click.echo("no results")
        return
    for item in result["results"]:
        if item["kind"] == "memory":
            click.echo(f"[{item['score']:.3f}] {item['recordId']} {item['statement']}")
        else:
            click.echo(
                f"[{item['score']:.3f}] (evidence {item['evidenceId']}) {item['excerpt']}"
            )


@cli.command("memories", help="List memories.")
@click.option("--limit", default=100, type=int, show_default=True)
@click.option("--include-forgotten", is_flag=True)
@click.option("--include-superseded", is_flag=True, help="Include replaced state memories.")
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def memories_command(
    limit: int,
    include_forgotten: bool,
    include_superseded: bool,
    as_json: bool,
) -> None:
    from .memory import MemoryCore

    try:
        with MemoryCore() as core:
            records = core.list_records(
                limit=limit,
                include_forgotten=include_forgotten,
                include_superseded=include_superseded,
            )
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    payload = {"ok": True, "memories": records, "count": len(records)}
    if as_json:
        click.echo(json.dumps(payload, ensure_ascii=False))
        return
    if not records:
        click.echo("no memories")
        return
    for record in records:
        click.echo(f"{record['recordId']} [{record['status']}] {record.get('statement') or ''}")


@cli.command("get", help="Show one memory by record id.")
@click.argument("record_id")
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def get_command(record_id: str, as_json: bool) -> None:
    from .memory import MemoryCore

    try:
        with MemoryCore() as core:
            result = {"ok": True, **core.get(record_id)}
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    if as_json:
        click.echo(json.dumps(result, ensure_ascii=False))
        return
    click.echo(json.dumps(result, ensure_ascii=False, indent=2))


@cli.command("correct", help="Correct or update an existing memory by record id.")
@click.argument("record_id")
@click.option("--statement", default=None)
@click.option("--body", default=None)
@click.option("--tag", "tags", multiple=True)
@click.option("--expected-revision", default=None)
@click.option("--idempotency-key", default=None)
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def correct_command(
    record_id: str,
    statement: str | None,
    body: str | None,
    tags: tuple[str, ...],
    expected_revision: str | None,
    idempotency_key: str | None,
    as_json: bool,
) -> None:
    from .memory import MemoryCore

    kwargs: dict = {"expected_revision": expected_revision, "idempotency_key": idempotency_key}
    if statement is not None:
        kwargs["statement"] = statement
    if body is not None:
        kwargs["body"] = body
    if tags:
        kwargs["tags"] = list(tags)
    try:
        with MemoryCore() as core:
            result = core.correct(record_id, **kwargs)
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    _emit(result, as_json)


@cli.command("forget", help="Forget a memory (tombstone; restorable).")
@click.argument("record_id")
@click.option("--reason", default=None)
@click.option("--expected-revision", default=None)
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def forget_command(
    record_id: str, reason: str | None, expected_revision: str | None, as_json: bool
) -> None:
    from .memory import MemoryCore

    try:
        with MemoryCore() as core:
            result = core.forget(
                record_id, reason=reason, expected_revision=expected_revision
            )
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    _emit(result, as_json)


@cli.command("restore", help="Restore a forgotten memory.")
@click.argument("record_id")
@click.option("--source-revision", default=None)
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def restore_command(record_id: str, source_revision: str | None, as_json: bool) -> None:
    from .memory import MemoryCore

    try:
        with MemoryCore() as core:
            result = core.restore(record_id, source_revision_id=source_revision)
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    _emit(result, as_json)


@cli.command("history", help="Show revision history for one memory.")
@click.argument("record_id")
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def history_command(record_id: str, as_json: bool) -> None:
    from .memory import MemoryCore

    try:
        with MemoryCore() as core:
            revisions = core.history(record_id)
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    payload = {"ok": True, "recordId": record_id, "revisions": revisions}
    if as_json:
        click.echo(json.dumps(payload, ensure_ascii=False))
        return
    for item in revisions:
        click.echo(
            f"{item['createdAt']} {item['kind']} {item['revisionId']} "
            f"{item.get('statement') or ''}"
        )


@cli.command("evidence", help="List recent raw conversation evidence.")
@click.option("--limit", default=20, type=int, show_default=True)
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def evidence_command(limit: int, as_json: bool) -> None:
    from .memory import MemoryCore

    try:
        with MemoryCore() as core:
            items = core.list_evidence(limit=limit)
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    payload = {"ok": True, "evidence": items, "count": len(items)}
    if as_json:
        click.echo(json.dumps(payload, ensure_ascii=False))
        return
    if not items:
        click.echo("no evidence")
        return
    for item in items:
        text = " ".join(item["text"].split())[:120]
        click.echo(f"{item['capturedAt']} [{item['role']}] {item['evidenceId']} {text}")


@cli.command("export", help="Export memories and evidence as JSON.")
@click.option("--out", type=click.Path(dir_okay=False), default=None)
@click.option("--json", "as_json", is_flag=True, help="Emit full JSON on stdout.")
def export_command(out: str | None, as_json: bool) -> None:
    from .memory import MemoryCore

    try:
        with MemoryCore() as core:
            payload = core.export()
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    if out:
        try:
            content = json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
            target = Path(out)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8", newline="\n")
        except OSError as exc:
            _emit_error(IOFailure(f"cannot write export file: {exc}"), as_json)
            return
    if as_json:
        click.echo(json.dumps(payload, ensure_ascii=False))
    else:
        click.echo(
            f"exported {payload['memoryCount']} memories, {payload['evidenceCount']} evidence items"
        )


@cli.command("pause", help="Pause automatic raw capture and recall injection.")
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def pause_command(as_json: bool) -> None:
    from .memory import MemoryCore

    try:
        with MemoryCore() as core:
            result = core.pause()
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    _emit(result, as_json)


@cli.command("resume", help="Resume automatic raw capture and recall injection.")
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def resume_command(as_json: bool) -> None:
    from .memory import MemoryCore

    try:
        with MemoryCore() as core:
            result = core.resume()
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    _emit(result, as_json)


@cli.command("exclude", help="Set excluded apps/workspaces for automatic capture.")
@click.option("--apps", default=None, help="Comma-separated app names (empty clears).")
@click.option("--workspaces", default=None, help="Comma-separated workspace paths (empty clears).")
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def exclude_command(apps: str | None, workspaces: str | None, as_json: bool) -> None:
    from .memory import MemoryCore

    def split(value: str | None) -> list[str] | None:
        if value is None:
            return None
        return [item.strip() for item in value.split(",") if item.strip()]

    try:
        with MemoryCore() as core:
            result = core.set_exclusions(
                excluded_apps=split(apps), excluded_workspaces=split(workspaces)
            )
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    _emit(result, as_json)


@cli.command("status", help="Show local memory status.")
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def status_command(as_json: bool) -> None:
    from .memory import MemoryCore

    try:
        with MemoryCore() as core:
            result = core.status()
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    if as_json:
        click.echo(json.dumps(result, ensure_ascii=False))
        return
    click.echo(
        f"memories={result['activeMemories']} forgotten={result['forgottenMemories']} "
        f"evidence={result['evidenceCount']} paused={str(result['paused']).lower()} "
        f"home={result['home']}"
    )


def _resolve_password(password: str | None) -> str:
    if password is not None:
        return password
    return click.prompt("Password", hide_input=True)


@cli.group("account", help="Etch account lifecycle, recovery and device pairing.")
def account_group() -> None:
    pass


@account_group.command("register", help="Create an account and bind this device.")
@click.option(
    "--server",
    default=None,
    help="Sync server URL (default https://sync.etchion.dev).",
)
@click.option("--email", required=True, help="Account email.")
@click.option("--password", default=None, help="Account password (prompted if omitted).")
@click.option(
    "--recovery-mode",
    type=click.Choice(["hosted", "strict"]),
    default="hosted",
    show_default=True,
    help=(
        "hosted (default): email/password recovery; strict (opt-in, high risk): "
        "recovery code/device pairing only, requires --confirm-strict."
    ),
)
@click.option(
    "--confirm-strict",
    is_flag=True,
    help="Explicitly confirm strict E2E: losing the recovery code and all unlocked "
    "devices makes memory unrecoverable.",
)
@click.option("--device-name", default=None, help="Human-readable device name.")
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def account_register_command(
    server: str | None,
    email: str,
    password: str | None,
    recovery_mode: str,
    confirm_strict: bool,
    device_name: str | None,
    as_json: bool,
) -> None:
    from .memory import MemoryCore
    from .sync import DEFAULT_SYNC_SERVER, register_account

    try:
        with MemoryCore() as core:
            result = register_account(
                core,
                server=server or DEFAULT_SYNC_SERVER,
                email=email,
                password=_resolve_password(password),
                recovery_mode=recovery_mode,
                device_name=device_name,
                confirm_strict=confirm_strict,
            )
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    if as_json:
        click.echo(json.dumps(result, ensure_ascii=False))
        return
    click.echo(
        f"account {result['email']} created ({result['recoveryMode']} recovery) "
        f"on {result['server']}"
    )
    if result.get("recoveryCode"):
        click.echo(f"recovery code (save now, shown once): {result['recoveryCode']}")
    if result.get("note"):
        click.echo(result["note"])


@account_group.command("login", help="Log in on this device to an existing account.")
@click.option(
    "--server",
    default=None,
    help="Sync server URL (default https://sync.etchion.dev).",
)
@click.option("--email", required=True, help="Account email.")
@click.option("--password", default=None, help="Account password (prompted if omitted).")
@click.option("--device-name", default=None, help="Human-readable device name.")
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def account_login_command(
    server: str | None,
    email: str,
    password: str | None,
    device_name: str | None,
    as_json: bool,
) -> None:
    from .memory import MemoryCore
    from .sync import DEFAULT_SYNC_SERVER, login_account

    try:
        with MemoryCore() as core:
            result = login_account(
                core,
                server=server or DEFAULT_SYNC_SERVER,
                email=email,
                password=_resolve_password(password),
                device_name=device_name,
            )
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    if as_json:
        click.echo(json.dumps(result, ensure_ascii=False))
        return
    if result.get("unlocked"):
        click.echo(
            f"logged in as {result['email']} on {result['server']} "
            f"({result['recoveryMode']} recovery, unlocked)"
        )
    else:
        click.echo(
            f"logged in as {result['email']} on {result['server']} "
            f"({result['recoveryMode']} recovery, locked)"
        )
    if result.get("note"):
        click.echo(result["note"])


@account_group.command(
    "logout",
    help="Sign out on this device (keeps local memories; revokes server session when online).",
)
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def account_logout_command(as_json: bool) -> None:
    from .memory import MemoryCore
    from .sync import logout_account

    try:
        with MemoryCore() as core:
            result = logout_account(core)
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    if as_json:
        click.echo(json.dumps(result, ensure_ascii=False))
        return
    click.echo("logged out; local memories kept")
    if result.get("warning"):
        click.echo(f"warning: {result['warning']}")


@account_group.command("verify", help="Verify the account email with a 6-digit code.")
@click.option("--code", required=True, help="Verification code from the email.")
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def account_verify_command(code: str, as_json: bool) -> None:
    from .memory import MemoryCore
    from .sync import verify_email

    try:
        with MemoryCore() as core:
            result = verify_email(core, code)
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    if as_json:
        click.echo(json.dumps(result, ensure_ascii=False))
        return
    click.echo("email verified" if not result.get("alreadyVerified") else "already verified")


@account_group.command("resend-verification", help="Resend the email verification code.")
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def account_resend_verification_command(as_json: bool) -> None:
    from .memory import MemoryCore
    from .sync import resend_verification

    try:
        with MemoryCore() as core:
            result = resend_verification(core)
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    if as_json:
        click.echo(json.dumps(result, ensure_ascii=False))
        return
    if result.get("alreadyVerified"):
        click.echo("already verified")
    else:
        click.echo("verification code sent")


@account_group.command("forgot-password", help="Send a password reset code by email.")
@click.option("--email", required=True, help="Account email.")
@click.option("--server", default=None, help="Sync server URL (default etchion.dev).")
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def account_forgot_password_command(
    email: str, server: str | None, as_json: bool
) -> None:
    from .sync import DEFAULT_SYNC_SERVER, forgot_password

    try:
        result = forgot_password(email, server=server or DEFAULT_SYNC_SERVER)
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    if as_json:
        click.echo(json.dumps(result, ensure_ascii=False))
        return
    click.echo(result.get("message") or "if the account exists, a reset code has been sent")


@account_group.command("reset-password", help="Reset the account password with an email code.")
@click.option("--email", required=True, help="Account email.")
@click.option("--code", required=True, help="6-digit reset code from email.")
@click.option("--password", default=None, help="New password (prompted if omitted).")
@click.option("--server", default=None, help="Sync server URL (default etchion.dev).")
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def account_reset_password_command(
    email: str,
    code: str,
    password: str | None,
    server: str | None,
    as_json: bool,
) -> None:
    from .sync import DEFAULT_SYNC_SERVER, reset_password

    try:
        result = reset_password(
            email,
            code,
            _resolve_password(password),
            server=server or DEFAULT_SYNC_SERVER,
        )
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    if as_json:
        click.echo(json.dumps(result, ensure_ascii=False))
        return
    click.echo("password reset; please log in again")


@account_group.command("recover", help="Unlock this device with a recovery code.")
@click.option(
    "--recovery-code",
    default=None,
    help="Recovery code from account registration (prompted if omitted).",
)
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def account_recover_command(recovery_code: str | None, as_json: bool) -> None:
    from .memory import MemoryCore
    from .sync import recover_account

    code = recovery_code
    if code is None:
        code = click.prompt("Recovery code", hide_input=True)
    try:
        with MemoryCore() as core:
            result = recover_account(core, code)
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    if as_json:
        click.echo(json.dumps(result, ensure_ascii=False))
        return
    click.echo(
        f"unlocked account {result['accountId']} on this device ({result['recoveryMode']} recovery)"
    )


@account_group.command(
    "pair-create", help="Create a one-time pairing token from this unlocked device."
)
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def account_pair_create_command(as_json: bool) -> None:
    from .memory import MemoryCore
    from .sync import create_pairing

    try:
        with MemoryCore() as core:
            result = create_pairing(core)
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    if as_json:
        click.echo(json.dumps(result, ensure_ascii=False))
        return
    click.echo(f"pairing token (use once before {result.get('expiresAt')}):")
    click.echo(result["pairingToken"])
    if result.get("note"):
        click.echo(result["note"])


@account_group.command("pair", help="Unlock this logged-in device with a pairing token.")
@click.argument("pairing_token")
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def account_pair_command(pairing_token: str, as_json: bool) -> None:
    from .memory import MemoryCore
    from .sync import claim_pairing

    try:
        with MemoryCore() as core:
            result = claim_pairing(core, pairing_token)
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    if as_json:
        click.echo(json.dumps(result, ensure_ascii=False))
        return
    if result.get("alreadyUnlocked"):
        click.echo("this device is already unlocked")
        return
    click.echo(
        f"unlocked account {result['accountId']} on this device via device pairing"
    )


@account_group.command("status", help="Show account binding and unlock state.")
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def account_status_command(as_json: bool) -> None:
    from .memory import MemoryCore
    from .sync import account_status

    try:
        with MemoryCore() as core:
            result = account_status(core)
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    if as_json:
        click.echo(json.dumps(result, ensure_ascii=False))
        return
    if not result["configured"]:
        click.echo("account: not configured")
        return
    click.echo(
        f"account={result['email']} ({result['accountId']}) server={result['server']} "
        f"mode={result['recoveryMode']} unlocked={str(result['unlocked']).lower()} "
        f"pending={result['pendingOperations']} cursor={result['cursor']} "
        f"lastSync={result['lastSyncAt'] or 'never'}"
    )


@cli.command(
    "web",
    help="Start the local Web console (first-run account setup + memory manager).",
)
@click.option("--host", default="127.0.0.1", show_default=True)
@click.option("--port", default=8788, type=int, show_default=True)
@click.option("--no-open", is_flag=True, help="Do not open the browser automatically.")
def web_command(host: str, port: int, no_open: bool) -> None:
    from .web import serve_web

    serve_web(host=host, port=port, open_browser=not no_open)


@cli.command("sync", help="Push local changes and pull remote changes (E2E encrypted).")
@click.option("--json", "as_json", is_flag=True, help="Emit JSON.")
def sync_command(as_json: bool) -> None:
    from .memory import MemoryCore
    from .sync import sync_now

    try:
        with MemoryCore() as core:
            result = sync_now(core)
    except EtchError as exc:
        _emit_error(exc, as_json)
        return
    if as_json:
        click.echo(json.dumps(result, ensure_ascii=False))
        return
    click.echo(
        f"synced pushed={result['pushed']} pulled={result['pulled']} "
        f"applied={result['applied']} duplicates={result['duplicates']} "
        f"pending={result['pendingOperations']} cursor={result['cursor']}"
    )


@cli.command("server", help="Run the etch sync server (accounts + encrypted sync).")
@click.option("--host", default="127.0.0.1", show_default=True)
@click.option("--port", default=8787, type=int, show_default=True)
@click.option(
    "--db",
    "db_path",
    default=None,
    help="Server SQLite path (default ~/.etch-server/sync.db).",
)
def server_command(host: str, port: int, db_path: str | None) -> None:
    from .sync_server import serve_forever

    path = (
        Path(db_path).expanduser()
        if db_path
        else Path.home() / ".etch-server" / "sync.db"
    )
    try:
        serve_forever(path, host=host, port=port)
    except EtchError as exc:
        _emit_error(exc, False)


@cli.command("mcp")
def mcp_command() -> None:
    from . import mcp

    mcp.main([])


@cli.group("connect", help="One-time host integrations.")
def connect_group() -> None:
    pass


@connect_group.command(
    "zcode",
    help="Configure ZCode MCP server, recall hooks and user instructions.",
)
@click.option(
    "--config",
    "config_path",
    default=None,
    help="ZCode config path (default ~/.zcode/cli/config.json).",
)
@click.option(
    "--agents",
    "agents_path",
    default=None,
    help="ZCode AGENTS.md path (default ~/.zcode/AGENTS.md).",
)
@click.option(
    "--remove",
    is_flag=True,
    help="Remove Etch's manual ZCode MCP/hooks entries and AGENTS.md block.",
)
def connect_zcode_command(
    config_path: str | None, agents_path: str | None, remove: bool
) -> None:
    from .zcode_connect import connect_zcode, disconnect_zcode

    try:
        if remove:
            result = disconnect_zcode(
                config_path=config_path, agents_path=agents_path
            )
        else:
            result = connect_zcode(config_path=config_path, agents_path=agents_path)
    except EtchError as exc:
        _emit_error(exc, False)
        return
    click.echo(json.dumps(result, ensure_ascii=False))


@connect_group.command(
    "dsh",
    help="Configure DeepSeek Harness (DSH) MCP server.",
)
@click.option(
    "--profile",
    default="desktop",
    show_default=True,
    help="DSH profile name under $DSH_HOME/profiles.",
)
@click.option(
    "--patch",
    "patch_path",
    default=None,
    help=(
        "DSH profile cordis.patch.yml path "
        "(default $DSH_HOME/profiles/<profile>/cordis.patch.yml)."
    ),
)
@click.option(
    "--remove",
    is_flag=True,
    help="Remove Etch's DSH MCP entry.",
)
def connect_dsh_command(profile: str, patch_path: str | None, remove: bool) -> None:
    from .dsh_connect import connect_dsh, disconnect_dsh

    try:
        if remove:
            result = disconnect_dsh(profile=profile, patch_path=patch_path)
        else:
            result = connect_dsh(profile=profile, patch_path=patch_path)
    except EtchError as exc:
        _emit_error(exc, False)
        return
    click.echo(json.dumps(result, ensure_ascii=False))


@cli.group("hook", help="Host lifecycle hooks (ZCode/Claude/Cherry compatible).")
def hook_group() -> None:
    pass


def _read_hook_stdin() -> dict | None:
    try:
        raw = sys.stdin.read()
        if not raw.strip():
            return None
        payload = json.loads(raw)
    except Exception:
        return None
    return payload if isinstance(payload, dict) else None


@hook_group.command(
    "session",
    help="ZCode/Claude SessionStart hook: inject memory usage instructions.",
)
@click.option("--plain", is_flag=True, help="Print plain text instead of hookSpecificOutput JSON.")
def hook_session_command(plain: bool) -> None:
    try:
        from . import host_hooks

        result = host_hooks.handle_session()
        text = result.get("text") if isinstance(result, dict) else ""
        if not isinstance(text, str) or not text.strip():
            return
        if plain:
            click.echo(text)
        else:
            click.echo(
                json.dumps(
                    {
                        "hookSpecificOutput": {
                            "hookEventName": "SessionStart",
                            "additionalContext": text,
                        }
                    },
                    ensure_ascii=False,
                )
            )
    except Exception:
        return


@hook_group.command(
    "prompt",
    help="ZCode/Claude UserPromptSubmit hook: capture prompt and inject recall context.",
)
@click.option("--plain", is_flag=True, help="Print plain text instead of hookSpecificOutput JSON.")
def hook_prompt_command(plain: bool) -> None:
    payload = _read_hook_stdin()
    if payload is None:
        return
    try:
        from . import host_hooks

        result = host_hooks.handle_prompt(payload)
        text = result.get("text") if isinstance(result, dict) else ""
        if isinstance(text, str) and text.strip():
            if plain:
                click.echo(text)
            else:
                click.echo(
                    json.dumps(
                        {
                            "hookSpecificOutput": {
                                "hookEventName": "UserPromptSubmit",
                                "additionalContext": text,
                            }
                        },
                        ensure_ascii=False,
                    )
                )
    except Exception:
        # Fail-open: a hook must never block the host conversation.
        return


@hook_group.command(
    "stop",
    help="ZCode/Claude Stop hook: spool the assistant response as raw evidence.",
)
def hook_stop_command() -> None:
    payload = _read_hook_stdin()
    if payload is None:
        return
    try:
        from . import host_hooks

        host_hooks.handle_stop(payload)
    except Exception:
        return


def main() -> None:
    cli()
