"""Account, recovery and encrypted sync client flows for Etch S2.

The account data key (DEK) never leaves the device unencrypted:
- strict mode: the server stores a DEK envelope wrapped by a recovery code;
  new devices unlock via the recovery code or a one-time pairing token from an
  already-unlocked device;
- hosted mode: the server stores a DEK envelope sealed to its recovery public
  key and can re-seal the DEK to an authenticated device after password check.

Sync events are JSON payloads encrypted with AES-256-GCM under the DEK and
uploaded through the local outbox (L1 revision snapshots only; raw L0 evidence
stays on the device that captured it).
"""

from __future__ import annotations

import base64
import json
import os
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from typing import Any

from . import crypto
from .errors import (
    AuthError,
    ConfigError,
    ConflictError,
    CryptoError,
    InputError,
    NotFoundError,
    RateLimitError,
    SyncError,
    VerificationRequiredError,
)
from .memory import MemoryCore

_SERVER_KEY = "sync_server"
_ACCOUNT_KEY = "account_id"
_EMAIL_KEY = "account_email"
_TOKEN_KEY = "session_token"
_DEK_KEY = "data_key"
_MODE_KEY = "recovery_mode"
_CURSOR_KEY = "sync_cursor"
_LAST_SYNC_KEY = "last_sync_at"
_LAST_SYNC_ATTEMPT_KEY = "last_sync_attempt_at"
_VERIFIED_KEY = "email_verified"

_PUSH_BATCH = 50
_PULL_LIMIT = 100
DEFAULT_SYNC_SERVER = "https://sync.etchion.dev"

# Read/recall freshness gate: if local data is older than this, try one bounded
# catch-up sync before reading. Failures enter a cooldown so offline reads stay fast.
_READ_SYNC_FRESHNESS_SECONDS = 60.0
_READ_SYNC_COOLDOWN_SECONDS = 60.0
_READ_SYNC_BUDGET_SECONDS = 1.5
_READ_SYNC_REQUEST_TIMEOUT = 1.2

_AUTO_SYNC_LOCK = threading.Lock()
_AUTO_SYNC_BUSY = False
_AUTO_SYNC_PENDING = False
_SYNC_RUN_LOCK = threading.Lock()


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _format_timestamp(value: datetime) -> str:
    return value.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _parse_timestamp(raw: str | None) -> datetime | None:
    if not raw:
        return None
    try:
        return datetime.strptime(raw, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None


def _normalize_server_url(server: str) -> str:
    if not isinstance(server, str) or not server.strip():
        raise InputError("server URL is required")
    value = server.strip().rstrip("/")
    parsed = urllib.parse.urlparse(value)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise InputError("server URL must start with http:// or https://")
    return value


def _local_data_key(core: MemoryCore) -> bytes | None:
    raw = core.get_setting(_DEK_KEY)
    if not raw:
        return None
    try:
        key = base64.b64decode(raw.encode("ascii"), validate=True)
    except (ValueError, UnicodeEncodeError):
        raise CryptoError("stored data key is corrupted") from None
    if len(key) != crypto.KEY_BYTES:
        raise CryptoError("stored data key is corrupted")
    return key


def _store_data_key(core: MemoryCore, key: bytes) -> None:
    core.set_setting(_DEK_KEY, base64.b64encode(key).decode("ascii"))


def _configured_account(core: MemoryCore) -> dict[str, str]:
    server = core.get_setting(_SERVER_KEY)
    account_id = core.get_setting(_ACCOUNT_KEY)
    token = core.get_setting(_TOKEN_KEY)
    mode = core.get_setting(_MODE_KEY) or ""
    if not (server and account_id and token):
        raise ConfigError(
            "account sync is not configured on this device",
            hint="Run 'etch account register' or 'etch account login' first.",
        )
    return {
        "server": server,
        "accountId": account_id,
        "token": token,
        "recoveryMode": mode,
    }


def _require_unlocked(core: MemoryCore) -> tuple[dict[str, str], bytes]:
    account = _configured_account(core)
    if core.get_setting(_VERIFIED_KEY, "1") == "0":
        raise VerificationRequiredError(
            "email address is not verified yet",
            hint="Run 'etch account verify --code ...' with the code sent to your email.",
        )
    key = _local_data_key(core)
    if key is None:
        raise ConfigError(
            "account is locked on this device (data key is not available)",
            hint=(
                "Run 'etch account recover --recovery-code ...' with your recovery "
                "code or 'etch account pair <pairing-token>' from an unlocked device."
            ),
        )
    return account, key


class SyncClient:
    def __init__(
        self, server: str, token: str | None = None, *, timeout: float = 15.0
    ) -> None:
        self.server = _normalize_server_url(server)
        self.token = token
        self.timeout = timeout

    def _request(
        self,
        method: str,
        path: str,
        *,
        body: dict[str, Any] | None = None,
        auth: bool = True,
    ) -> dict[str, Any]:
        url = self.server + path
        headers = {"Accept": "application/json"}
        data: bytes | None = None
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        if auth:
            if not self.token:
                raise AuthError("not logged in to a sync server")
            headers["Authorization"] = f"Bearer {self.token}"
        request = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                raw = response.read()
        except urllib.error.HTTPError as exc:
            raw = exc.read()
            code = None
            message = f"sync server returned HTTP {exc.code}"
            try:
                parsed = json.loads(raw.decode("utf-8"))
                error = parsed.get("error") if isinstance(parsed, dict) else None
                if isinstance(error, dict):
                    code = error.get("code")
                    message = str(error.get("message") or message)
            except (UnicodeDecodeError, ValueError):
                pass
            if exc.code == 403 and code == "E_UNVERIFIED":
                raise VerificationRequiredError(message) from None
            if exc.code in {401, 403}:
                raise AuthError(message) from None
            if exc.code == 429:
                raise RateLimitError(message) from None
            if exc.code == 409:
                raise ConflictError(message) from None
            if exc.code in {400, 413}:
                raise InputError(message) from None
            if exc.code == 404:
                raise NotFoundError(message) from None
            details = [{"remoteCode": code, "httpStatus": exc.code}]
            raise SyncError(message, details=details) from None
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise SyncError(f"cannot reach sync server: {exc}") from None
        try:
            payload = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise SyncError("sync server returned invalid JSON") from None
        if not isinstance(payload, dict):
            raise SyncError("sync server returned an invalid response")
        return payload

    def info(self) -> dict[str, Any]:
        return self._request("GET", "/v1/info", auth=False)

    def health(self) -> dict[str, Any]:
        return self._request("GET", "/v1/health", auth=False)

    def register(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self._request("POST", "/v1/accounts", body=payload, auth=False)

    def login(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self._request("POST", "/v1/sessions", body=payload, auth=False)

    def logout(self) -> dict[str, Any]:
        return self._request("POST", "/v1/sessions/logout", body={})

    def account(self) -> dict[str, Any]:
        return self._request("GET", "/v1/account")

    def verify_email(self, code: str) -> dict[str, Any]:
        return self._request("POST", "/v1/account/email/verify", body={"code": code})

    def resend_verification(self) -> dict[str, Any]:
        return self._request("POST", "/v1/account/email/resend", body={})

    def forgot_password(self, email: str) -> dict[str, Any]:
        return self._request(
            "POST", "/v1/account/password/forgot", body={"email": email}, auth=False
        )

    def reset_password(
        self, email: str, code: str, new_password: str
    ) -> dict[str, Any]:
        return self._request(
            "POST",
            "/v1/account/password/reset",
            body={"email": email, "code": code, "newPassword": new_password},
            auth=False,
        )

    def recovery(self) -> dict[str, Any]:
        return self._request("GET", "/v1/account/recovery")

    def recover_hosted(
        self, password: str, device_public_key: str
    ) -> dict[str, Any]:
        return self._request(
            "POST",
            "/v1/account/recovery/hosted",
            body={"password": password, "devicePublicKey": device_public_key},
        )

    def create_pairing(self, envelope: dict[str, Any]) -> dict[str, Any]:
        return self._request("POST", "/v1/pairings", body={"envelope": envelope})

    def claim_pairing(self, pair_id: str) -> dict[str, Any]:
        quoted = urllib.parse.quote(pair_id, safe="")
        return self._request("POST", f"/v1/pairings/{quoted}/claim")

    def push(self, events: list[dict[str, str]]) -> dict[str, Any]:
        return self._request("POST", "/v1/sync/push", body={"events": events})

    def pull(self, cursor: int, limit: int = _PULL_LIMIT) -> dict[str, Any]:
        query = urllib.parse.urlencode({"cursor": cursor, "limit": limit})
        return self._request("GET", f"/v1/sync/pull?{query}")


def _default_device_name() -> str:
    try:
        name = socket.gethostname()
    except OSError:
        name = "device"
    return (name or "device")[:128]


def _validate_mode(recovery_mode: str) -> str:
    if recovery_mode not in {"strict", "hosted"}:
        raise InputError("recovery mode must be 'strict' or 'hosted'")
    return recovery_mode


def register_account(
    core: MemoryCore,
    *,
    server: str,
    email: str,
    password: str,
    recovery_mode: str = "hosted",
    device_name: str | None = None,
    confirm_strict: bool = False,
) -> dict[str, Any]:
    mode = _validate_mode(recovery_mode)
    if mode == "strict" and not confirm_strict:
        raise InputError(
            "strict recovery mode is opt-in and requires explicit confirmation",
            hint=(
                "Strict E2E cannot recover data if the recovery code and all unlocked "
                "devices are lost. Confirm explicitly (CLI: --recovery-mode strict "
                "--confirm-strict)."
            ),
        )
    if core.get_setting(_ACCOUNT_KEY):
        raise ConflictError(
            "this memory store is already bound to an account",
            hint="Use the existing account, or use a fresh ETCH_HOME for a new account.",
        )
    normalized_server = _normalize_server_url(server)
    client = SyncClient(normalized_server)
    info = client.info()
    if info.get("service") not in {None, "etch-sync"}:
        raise SyncError("the configured URL is not an etch sync server")
    key = crypto.generate_key()
    recovery_code: str | None = None
    payload: dict[str, Any] = {
        "email": email,
        "password": password,
        "recoveryMode": mode,
        "deviceId": core.device_id,
        "deviceName": device_name or _default_device_name(),
    }
    if mode == "strict":
        recovery_code = crypto.generate_recovery_code()
        normalized_code = crypto.normalize_code(recovery_code)
        payload["recoveryEnvelope"] = crypto.wrap_key(
            key, normalized_code, aad=crypto.RECOVERY_ENVELOPE_AAD
        )
        payload["strictConfirmed"] = True
    else:
        hosted_public = info.get("hostedRecoveryPublicKey")
        if not isinstance(hosted_public, str) or not hosted_public:
            raise SyncError("sync server does not advertise hosted recovery")
        payload["hostedEnvelope"] = crypto.seal_to_public_key(hosted_public, key)
    result = client.register(payload)
    core.set_setting(_SERVER_KEY, normalized_server)
    core.set_setting(_ACCOUNT_KEY, str(result["accountId"]))
    core.set_setting(_EMAIL_KEY, str(result["email"]))
    core.set_setting(_TOKEN_KEY, str(result["token"]))
    core.set_setting(_MODE_KEY, mode)
    core.set_setting(_CURSOR_KEY, "0")
    core.delete_setting(_LAST_SYNC_KEY)
    core.delete_setting(_LAST_SYNC_ATTEMPT_KEY)
    verified = bool(result.get("emailVerified", True))
    core.set_setting(_VERIFIED_KEY, "1" if verified else "0")
    _store_data_key(core, key)
    response: dict[str, Any] = {
        "ok": True,
        "accountId": result["accountId"],
        "email": result["email"],
        "recoveryMode": mode,
        "server": normalized_server,
        "deviceId": core.device_id,
        "unlocked": True,
        "emailVerified": verified,
    }
    if not verified:
        response["needsEmailVerification"] = True
    if recovery_code is not None:
        response["recoveryCode"] = recovery_code
        response["note"] = (
            "Save the recovery code now. It is not stored on the server and cannot "
            "be shown again; without it (and without a paired device) strict-mode "
            "data cannot be recovered."
        )
    else:
        response["note"] = (
            "Hosted recovery is enabled: the server can help restore the data key "
            "after verifying your account password. The server can access your "
            "encrypted data key during recovery."
        )
    if not verified:
        response["note"] = response["note"] + (
            " A verification code was sent to your email; verify it before syncing."
        )
    return response


def login_account(
    core: MemoryCore,
    *,
    server: str,
    email: str,
    password: str,
    device_name: str | None = None,
) -> dict[str, Any]:
    normalized_server = _normalize_server_url(server)
    client = SyncClient(normalized_server)
    result = client.login(
        {
            "email": email,
            "password": password,
            "deviceId": core.device_id,
            "deviceName": device_name or _default_device_name(),
        }
    )
    existing_account = core.get_setting(_ACCOUNT_KEY)
    if existing_account and existing_account != result["accountId"]:
        raise ConflictError(
            "this memory store is already bound to a different account",
            hint="Use a fresh ETCH_HOME for a different account.",
        )
    mode = str(result["recoveryMode"])
    verified = bool(result.get("emailVerified", True))
    core.set_setting(_SERVER_KEY, normalized_server)
    core.set_setting(_ACCOUNT_KEY, str(result["accountId"]))
    core.set_setting(_EMAIL_KEY, str(result["email"]))
    core.set_setting(_TOKEN_KEY, str(result["token"]))
    core.set_setting(_MODE_KEY, mode)
    core.set_setting(_VERIFIED_KEY, "1" if verified else "0")
    core.delete_setting(_LAST_SYNC_ATTEMPT_KEY)
    if core.get_setting(_CURSOR_KEY) is None:
        core.set_setting(_CURSOR_KEY, "0")
    unlocked = _local_data_key(core) is not None
    if not unlocked and mode == "hosted" and verified:
        private_b64, public_b64 = crypto.generate_identity_keypair()
        recovered = SyncClient(normalized_server, str(result["token"])).recover_hosted(
            password, public_b64
        )
        key = crypto.unseal_with_private_key(private_b64, recovered.get("envelope"))
        if len(key) != crypto.KEY_BYTES:
            raise CryptoError("hosted recovery returned an invalid data key")
        _store_data_key(core, key)
        unlocked = True
    response: dict[str, Any] = {
        "ok": True,
        "accountId": result["accountId"],
        "email": result["email"],
        "recoveryMode": mode,
        "server": normalized_server,
        "deviceId": core.device_id,
        "unlocked": unlocked,
        "emailVerified": verified,
    }
    if not verified:
        response["needsEmailVerification"] = True
        response["note"] = (
            "Logged in, but the email address is not verified yet. Verify it with "
            "the code sent to your inbox before syncing or recovering hosted data."
        )
    elif not unlocked:
        response["needsUnlock"] = ["recovery_code", "device_pairing"]
        response["note"] = (
            "Logged in. This device is locked because it does not have the data key. "
            "Run 'etch account recover --recovery-code ...' or pair with an unlocked "
            "device via 'etch account pair <pairing-token>'."
        )
    return response


def verify_email(core: MemoryCore, code: str) -> dict[str, Any]:
    account = _configured_account(core)
    if not isinstance(code, str) or not code.strip():
        raise InputError("verification code is required")
    result = SyncClient(account["server"], account["token"]).verify_email(code.strip())
    core.set_setting(_VERIFIED_KEY, "1")
    return {
        "ok": True,
        "accountId": account["accountId"],
        "emailVerified": True,
        "alreadyVerified": bool(result.get("alreadyVerified")),
    }


def resend_verification(core: MemoryCore) -> dict[str, Any]:
    account = _configured_account(core)
    result = SyncClient(account["server"], account["token"]).resend_verification()
    return {
        "ok": True,
        "accountId": account["accountId"],
        "emailVerified": bool(result.get("emailVerified", False)),
        "alreadyVerified": bool(result.get("alreadyVerified")),
        "verificationSent": bool(result.get("verificationSent", False)),
    }


def forgot_password(email: str, *, server: str = DEFAULT_SYNC_SERVER) -> dict[str, Any]:
    return SyncClient(server).forgot_password(email)


def reset_password(
    email: str,
    code: str,
    new_password: str,
    *,
    server: str = DEFAULT_SYNC_SERVER,
) -> dict[str, Any]:
    return SyncClient(server).reset_password(email, code, new_password)


_SYNC_SETTING_KEYS = (
    _SERVER_KEY,
    _ACCOUNT_KEY,
    _EMAIL_KEY,
    _TOKEN_KEY,
    _DEK_KEY,
    _MODE_KEY,
    _CURSOR_KEY,
    _LAST_SYNC_KEY,
    _LAST_SYNC_ATTEMPT_KEY,
    _VERIFIED_KEY,
)


def logout_account(core: MemoryCore) -> dict[str, Any]:
    """Sign out on this device (revoke server session when possible).

    Local memories/evidence and device_id are kept; only the account binding
    and local data key are cleared. Logging back in with the same account
    restores sync (hosted via password; strict via recovery code/pairing).
    """
    server = core.get_setting(_SERVER_KEY)
    account_id = core.get_setting(_ACCOUNT_KEY)
    token = core.get_setting(_TOKEN_KEY)
    server_revoked = False
    warning: str | None = None
    if server and token:
        try:
            SyncClient(server, token).logout()
            server_revoked = True
        except Exception as exc:
            warning = f"server session revoke failed: {exc}"
    for key in _SYNC_SETTING_KEYS:
        core.delete_setting(key)
    return {
        "ok": True,
        "loggedOut": True,
        "accountId": account_id,
        "serverRevoked": server_revoked,
        "localMemoriesKept": True,
        "warning": warning,
    }


def recover_account(core: MemoryCore, recovery_code: str) -> dict[str, Any]:
    account = _configured_account(core)
    if account["recoveryMode"] != "strict":
        raise InputError(
            "this account uses hosted recovery; use account login with its password"
        )
    normalized = crypto.normalize_code(recovery_code)
    client = SyncClient(account["server"], account["token"])
    recovery = client.recovery()
    envelope = recovery.get("recoveryEnvelope")
    if not isinstance(envelope, dict):
        raise SyncError("sync server did not return a recovery envelope")
    key = crypto.unwrap_key(
        envelope, normalized, aad=crypto.RECOVERY_ENVELOPE_AAD
    )
    _store_data_key(core, key)
    return {
        "ok": True,
        "accountId": account["accountId"],
        "recoveryMode": "strict",
        "unlocked": True,
        "deviceId": core.device_id,
    }


def create_pairing(core: MemoryCore) -> dict[str, Any]:
    account, key = _require_unlocked(core)
    secret = crypto.generate_pairing_secret()
    normalized = crypto.normalize_code(secret)
    envelope = crypto.wrap_key(key, normalized, aad=crypto.PAIRING_ENVELOPE_AAD)
    client = SyncClient(account["server"], account["token"])
    result = client.create_pairing(envelope)
    pair_id = str(result["pairId"])
    return {
        "ok": True,
        "pairId": pair_id,
        "pairingToken": f"{pair_id}.{secret}",
        "expiresAt": result.get("expiresAt"),
        "note": (
            "On the new device run 'etch account pair <pairing-token>'. The token "
            "works once and expires shortly; the server never sees the secret part."
        ),
    }


def claim_pairing(core: MemoryCore, pairing_token: str) -> dict[str, Any]:
    account = _configured_account(core)
    if _local_data_key(core) is not None:
        return {
            "ok": True,
            "accountId": account["accountId"],
            "unlocked": True,
            "alreadyUnlocked": True,
        }
    if not isinstance(pairing_token, str) or "." not in pairing_token:
        raise InputError("pairing token format is invalid")
    pair_id, secret = pairing_token.split(".", 1)
    pair_id = pair_id.strip()
    if not pair_id:
        raise InputError("pairing token format is invalid")
    normalized = crypto.normalize_code(secret)
    client = SyncClient(account["server"], account["token"])
    result = client.claim_pairing(pair_id)
    envelope = result.get("envelope")
    if not isinstance(envelope, dict):
        raise SyncError("sync server did not return a pairing envelope")
    key = crypto.unwrap_key(envelope, normalized, aad=crypto.PAIRING_ENVELOPE_AAD)
    _store_data_key(core, key)
    return {
        "ok": True,
        "accountId": account["accountId"],
        "pairId": pair_id,
        "unlocked": True,
        "deviceId": core.device_id,
    }


def sync_now(
    core: MemoryCore,
    *,
    timeout: float = 15.0,
    max_seconds: float | None = None,
) -> dict[str, Any]:
    with _SYNC_RUN_LOCK:
        return _sync_now_locked(core, timeout=timeout, max_seconds=max_seconds)


def _sync_now_locked(
    core: MemoryCore, *, timeout: float, max_seconds: float | None
) -> dict[str, Any]:
    account, key = _require_unlocked(core)
    server = account["server"]
    account_id = account["accountId"]
    client = SyncClient(server, account["token"], timeout=timeout)
    started = time.monotonic()

    def budget_exhausted() -> bool:
        return max_seconds is not None and time.monotonic() - started >= max_seconds

    pushed = 0
    pulled = 0
    applied = 0
    duplicates = 0
    skipped = 0
    failed = 0
    did_request = False
    while True:
        if budget_exhausted():
            break
        operations = core.pending_operations(limit=_PUSH_BATCH)
        if not operations:
            break
        events: list[dict[str, str]] = []
        for operation in operations:
            client_event_id = operation["opId"]
            payload = {
                "v": 1,
                "type": "memory_revision",
                "snapshot": operation["snapshot"],
            }
            encrypted = crypto.encrypt_json(
                key,
                payload,
                aad=crypto.sync_event_aad(account_id, client_event_id),
            )
            events.append(
                {
                    "clientEventId": client_event_id,
                    "nonce": encrypted["nonce"],
                    "ciphertext": encrypted["ciphertext"],
                }
            )
        did_request = True
        response = client.push(events)
        results = response.get("results")
        if not isinstance(results, list):
            raise SyncError("sync server returned an invalid push response")
        accepted = {
            str(item.get("clientEventId"))
            for item in results
            if isinstance(item, dict) and item.get("clientEventId")
        }
        accepted_op_ids = [
            operation["opId"]
            for operation in operations
            if operation["opId"] in accepted
        ]
        if not accepted_op_ids:
            raise SyncError("sync server did not accept any pushed events")
        core.mark_operations_synced(accepted_op_ids)
        pushed += len(accepted_op_ids)
        if len(operations) < _PUSH_BATCH:
            break
    try:
        cursor = int(core.get_setting(_CURSOR_KEY, "0") or "0")
    except ValueError:
        cursor = 0
    while True:
        if budget_exhausted():
            break
        did_request = True
        response = client.pull(cursor=cursor, limit=_PULL_LIMIT)
        events = response.get("events")
        if not isinstance(events, list):
            raise SyncError("sync server returned an invalid pull response")
        for event in events:
            if not isinstance(event, dict):
                continue
            client_event_id = str(event.get("clientEventId") or "")
            if event.get("deviceId") == core.device_id:
                skipped += 1
                pulled += 1
                continue
            payload = crypto.decrypt_json(
                key,
                event,
                aad=crypto.sync_event_aad(account_id, client_event_id),
            )
            if payload.get("type") == "memory_revision":
                snapshot = payload.get("snapshot")
                try:
                    result = core.apply_remote_revision(snapshot)
                except (InputError, ConflictError):
                    # Isolate a rejected remote event (bad data, legacy secret
                    # pattern, etc.) so it cannot block the rest of the queue.
                    # Database IOFailures are intentionally not caught here.
                    failed += 1
                else:
                    if result.get("applied"):
                        applied += 1
                    else:
                        duplicates += 1
            else:
                skipped += 1
            pulled += 1
        try:
            next_cursor = int(response.get("nextCursor", cursor))
        except (TypeError, ValueError):
            next_cursor = cursor
        # Cursor updates are monotonic so concurrent sync processes cannot
        # move the local cursor backwards.
        if next_cursor > cursor:
            cursor = core.advance_int_setting(_CURSOR_KEY, next_cursor)
        if not response.get("hasMore") or not events:
            break
    if did_request:
        last_sync_at = _now()
        core.set_setting(_LAST_SYNC_KEY, last_sync_at)
    else:
        last_sync_at = core.get_setting(_LAST_SYNC_KEY)
    return {
        "ok": True,
        "accountId": account_id,
        "server": server,
        "deviceId": core.device_id,
        "pushed": pushed,
        "pulled": pulled,
        "applied": applied,
        "duplicates": duplicates,
        "skipped": skipped,
        "failed": failed,
        "cursor": cursor,
        "pendingOperations": core.pending_operation_count(),
        "lastSyncAt": last_sync_at,
    }


def sync_status(core: MemoryCore) -> dict[str, Any]:
    status = core.status()
    sync = status["sync"]
    counts = {
        "activeMemories": status["activeMemories"],
        "evidenceCount": status["evidenceCount"],
    }
    if not sync["configured"]:
        return {
            "ok": True,
            "synced": False,
            "mode": "local_only",
            "reasons": ["sync_not_configured"],
            "counts": counts,
            "note": (
                "Cloud sync is not configured on this device. Register or login an "
                "account, then run etch sync (or call sync_now)."
            ),
        }
    reasons: list[str] = []
    verified = core.get_setting(_VERIFIED_KEY, "1") != "0"
    if not verified:
        reasons.append("email_not_verified")
    if not sync["unlocked"]:
        reasons.append("account_locked")
    return {
        "ok": True,
        "synced": bool(sync["lastSyncAt"]) and verified,
        "configured": True,
        "mode": "cloud_e2e",
        "accountId": sync["accountId"],
        "server": sync["server"],
        "deviceId": status["deviceId"],
        "recoveryMode": sync["recoveryMode"],
        "unlocked": sync["unlocked"],
        "emailVerified": verified,
        "pendingOperations": sync["pendingOperations"],
        "cursor": sync["cursor"],
        "lastSyncAt": sync["lastSyncAt"],
        "reasons": reasons,
        "counts": counts,
        "note": "Memories sync end-to-end encrypted; raw evidence stays device-local.",
    }


def account_status(core: MemoryCore) -> dict[str, Any]:
    status = core.status()
    sync = status["sync"]
    return {
        "ok": True,
        "configured": sync["configured"],
        "server": sync["server"],
        "email": core.get_setting(_EMAIL_KEY) if sync["configured"] else None,
        "accountId": sync["accountId"],
        "deviceId": status["deviceId"],
        "recoveryMode": sync["recoveryMode"],
        "unlocked": sync["unlocked"],
        "emailVerified": core.get_setting(_VERIFIED_KEY, "1") != "0"
        if sync["configured"]
        else None,
        "pendingOperations": sync["pendingOperations"],
        "cursor": sync["cursor"],
        "lastSyncAt": sync["lastSyncAt"],
    }


def _auto_sync_ready(core: MemoryCore) -> bool:
    if os.environ.get("ETCH_AUTO_SYNC", "1").strip() == "0":
        return False
    if core.get_setting(_VERIFIED_KEY, "1") == "0":
        return False
    return all(
        core.get_setting(key) for key in (_SERVER_KEY, _ACCOUNT_KEY, _TOKEN_KEY, _DEK_KEY)
    )


def maybe_sync_before_read(
    core: MemoryCore,
    *,
    now: datetime | None = None,
    freshness_seconds: float = _READ_SYNC_FRESHNESS_SECONDS,
    cooldown_seconds: float = _READ_SYNC_COOLDOWN_SECONDS,
    budget_seconds: float = _READ_SYNC_BUDGET_SECONDS,
    request_timeout: float = _READ_SYNC_REQUEST_TIMEOUT,
) -> dict[str, Any] | None:
    """Catch up before a recall/read when the local snapshot is stale.

    Only runs for an unlocked/verified account with auto-sync enabled, when the
    last successful sync is older than ``freshness_seconds`` and no recent
    attempt is cooling down. The sync runs on a helper thread and the caller
    waits at most ``budget_seconds``; timeouts/failures return None so the
    caller proceeds with the local snapshot. Never raises.
    """
    try:
        if not _auto_sync_ready(core):
            return None
        current = now or datetime.now(timezone.utc)
        last_sync = _parse_timestamp(core.get_setting(_LAST_SYNC_KEY))
        if (
            last_sync is not None
            and (current - last_sync).total_seconds() < freshness_seconds
        ):
            return None
        last_attempt = _parse_timestamp(core.get_setting(_LAST_SYNC_ATTEMPT_KEY))
        if (
            last_attempt is not None
            and (current - last_attempt).total_seconds() < cooldown_seconds
        ):
            return None
        core.set_setting(_LAST_SYNC_ATTEMPT_KEY, _format_timestamp(current))
        budget = max(0.05, float(budget_seconds))
        outcome: dict[str, Any] = {}

        def worker() -> None:
            try:
                with MemoryCore(home=str(core.home)) as sync_core:
                    outcome["result"] = sync_now(
                        sync_core,
                        timeout=max(0.05, min(float(request_timeout), budget)),
                        max_seconds=budget,
                    )
            except Exception:
                pass

        thread = threading.Thread(target=worker, name="etch-read-sync", daemon=True)
        thread.start()
        thread.join(timeout=budget)
        if thread.is_alive():
            return None
        return outcome.get("result")
    except Exception:
        return None


def maybe_auto_sync(core: MemoryCore) -> bool:
    """Schedule a best-effort background sync after a local memory change.

    Returns True when a configured/unlocked account exists and a sync worker was
    scheduled; failures are swallowed by the worker and never block local use.
    """
    if not _auto_sync_ready(core):
        return False
    global _AUTO_SYNC_BUSY, _AUTO_SYNC_PENDING
    with _AUTO_SYNC_LOCK:
        if _AUTO_SYNC_BUSY:
            _AUTO_SYNC_PENDING = True
            return True
        _AUTO_SYNC_BUSY = True
    threading.Thread(
        target=_auto_sync_worker,
        args=(str(core.home),),
        name="etch-auto-sync",
        daemon=True,
    ).start()
    return True


def _auto_sync_worker(home: str) -> None:
    global _AUTO_SYNC_BUSY, _AUTO_SYNC_PENDING
    while True:
        try:
            with MemoryCore(home=home) as worker:
                if (
                    worker.get_setting(_DEK_KEY)
                    and worker.get_setting(_TOKEN_KEY)
                    and worker.get_setting(_VERIFIED_KEY, "1") != "0"
                ):
                    sync_now(worker)
        except Exception:
            pass
        with _AUTO_SYNC_LOCK:
            if _AUTO_SYNC_PENDING:
                _AUTO_SYNC_PENDING = False
                continue
            _AUTO_SYNC_BUSY = False
            return
