"""Sync server for Etch S2 (accounts + encrypted sync + dual recovery).

Design constraints:
- The server stores only ciphertext for memory revisions, password hashes for
  account auth, token hashes for sessions, and wrapped key envelopes.
- Strict recovery accounts: the server sees a recovery envelope encrypted with a
  recovery code that never reaches the server; it cannot decrypt user data.
- Hosted recovery accounts: the server stores a data key sealed to a server-held
  X25519 key, so the server can assist recovery after password verification.

The HTTP server uses only the Python standard library and is meant to be run
behind TLS (for example Caddy/Nginx) in deployment.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import smtplib
import sqlite3
import ssl
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from . import __version__
from .crypto import (
    CryptoError,
    generate_identity_keypair,
    hash_password,
    public_from_private,
    seal_to_public_key,
    unseal_with_private_key,
    verify_password,
)
from .errors import EtchError
from .ids import new_id

SESSION_TTL_DAYS = 30
PAIRING_TTL_SECONDS = 600
EMAIL_CODE_TTL_SECONDS = 900
EMAIL_CODE_MAX_ATTEMPTS = 5
MAX_BODY_BYTES = 8 * 1024 * 1024
MAX_BATCH_EVENTS = 64
MAX_EVENT_CIPHERTEXT_CHARS = 4_000_000
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
DEFAULT_RATE_LIMITS: dict[str, tuple[int, int]] = {
    "register:ip": (20, 3600),
    "login:ip": (30, 900),
    "login:email": (15, 900),
    "verify:ip": (40, 900),
    "verify:account": (10, 900),
    "resend:account": (5, 3600),
    "forgot:ip": (10, 3600),
    "forgot:email": (5, 3600),
    "reset:ip": (10, 3600),
    "hosted:account": (10, 900),
}


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _future(*, days: int = 0, seconds: int = 0) -> str:
    return (datetime.now(timezone.utc) + timedelta(days=days, seconds=seconds)).strftime(
        "%Y-%m-%dT%H:%M:%S.%fZ"
    )


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def _validate_envelope(value: Any, field: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ApiError(400, "E_INPUT", f"{field} must be an object")
    encoded = _json(value)
    if len(encoded) > 256_000:
        raise ApiError(400, "E_INPUT", f"{field} is too large")
    return value


class Mailer:
    """Minimal email delivery interface used by verification/reset flows."""

    configured = True

    def send(self, to: str, subject: str, text: str) -> None:
        raise NotImplementedError


class CaptureMailer(Mailer):
    """In-memory mailer for tests and local black-box checks."""

    configured = True

    def __init__(self) -> None:
        self.messages: list[dict[str, str]] = []

    def send(self, to: str, subject: str, text: str) -> None:
        self.messages.append({"to": to, "subject": subject, "text": text})

    def last_for(self, to: str) -> dict[str, str] | None:
        target = to.strip().lower()
        for message in reversed(self.messages):
            if message["to"].lower() == target:
                return message
        return None

    def last_code(self, to: str) -> str:
        message = self.last_for(to)
        if message is None:
            raise AssertionError(f"no captured email for {to}")
        match = re.search(r"\b(\d{6})\b", message["text"])
        if match is None:
            raise AssertionError("captured email has no 6-digit code")
        return match.group(1)


class UnavailableMailer(Mailer):
    configured = False

    def send(self, to: str, subject: str, text: str) -> None:
        raise ApiError(503, "E_MAIL", "email delivery is not configured on this server")


class ResendMailer(Mailer):
    configured = True

    def __init__(self, *, api_key: str, from_address: str, timeout: int = 15) -> None:
        self.api_key = api_key
        self.from_address = from_address
        self.timeout = timeout

    def send(self, to: str, subject: str, text: str) -> None:
        payload = json.dumps(
            {"from": self.from_address, "to": [to], "subject": subject, "text": text},
            ensure_ascii=False,
        ).encode("utf-8")
        request = urllib.request.Request(
            "https://api.resend.com/emails",
            data=payload,
            headers={
                "Authorization": f"Bearer {self.api_key}",
                "Content-Type": "application/json",
                "User-Agent": "etch/0.1",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout):
                return
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise ApiError(503, "E_MAIL", f"cannot send email: {exc}") from None


class SmtpMailer(Mailer):
    configured = True

    def __init__(
        self,
        *,
        host: str,
        port: int,
        from_address: str,
        username: str | None = None,
        password: str | None = None,
        security: str = "starttls",
        timeout: int = 15,
    ) -> None:
        self.host = host
        self.port = port
        self.from_address = from_address
        self.username = username
        self.password = password
        self.security = security
        self.timeout = timeout

    def send(self, to: str, subject: str, text: str) -> None:
        message = EmailMessage()
        message["From"] = self.from_address
        message["To"] = to
        message["Subject"] = subject
        message.set_content(text)
        try:
            if self.security == "ssl":
                client: smtplib.SMTP = smtplib.SMTP_SSL(
                    self.host,
                    self.port,
                    timeout=self.timeout,
                    context=ssl.create_default_context(),
                )
            else:
                client = smtplib.SMTP(self.host, self.port, timeout=self.timeout)
            with client:
                if self.security == "starttls":
                    client.starttls(context=ssl.create_default_context())
                if self.username:
                    client.login(self.username, self.password or "")
                client.send_message(message)
        except (smtplib.SMTPException, OSError) as exc:
            raise ApiError(503, "E_MAIL", f"cannot send email: {exc}") from None


def mailer_from_env() -> Mailer:
    provider = os.environ.get("ETCH_MAIL_PROVIDER", "").strip().lower()
    if provider == "resend":
        api_key = os.environ.get("ETCH_RESEND_API_KEY", "").strip()
        from_address = os.environ.get("ETCH_MAIL_FROM", "").strip()
        if not api_key or not from_address:
            raise EtchError(
                "ETCH_MAIL_PROVIDER=resend requires ETCH_RESEND_API_KEY and ETCH_MAIL_FROM"
            )
        return ResendMailer(api_key=api_key, from_address=from_address)
    if provider == "smtp":
        host = os.environ.get("ETCH_SMTP_HOST", "").strip()
        from_address = os.environ.get("ETCH_MAIL_FROM", "").strip()
        if not host or not from_address:
            raise EtchError(
                "ETCH_MAIL_PROVIDER=smtp requires ETCH_SMTP_HOST and ETCH_MAIL_FROM"
            )
        try:
            port = int(os.environ.get("ETCH_SMTP_PORT", "587"))
        except ValueError:
            raise EtchError("ETCH_SMTP_PORT must be an integer") from None
        return SmtpMailer(
            host=host,
            port=port,
            from_address=from_address,
            username=os.environ.get("ETCH_SMTP_USERNAME") or None,
            password=os.environ.get("ETCH_SMTP_PASSWORD") or None,
            security=os.environ.get("ETCH_SMTP_SECURITY", "starttls").strip().lower(),
        )
    if provider:
        raise EtchError(f"unsupported ETCH_MAIL_PROVIDER: {provider}")
    return UnavailableMailer()


class SyncStore:
    """SQLite-backed server state for accounts, auth, recovery, pairing and sync."""

    def __init__(
        self,
        db_path: Path | str,
        *,
        hosted_private_key: str | None = None,
        mailer: Mailer | None = None,
        rate_limits: dict[str, tuple[int, int]] | None = None,
    ) -> None:
        self.path = Path(db_path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        try:
            self._conn = sqlite3.connect(
                str(self.path), timeout=10.0, check_same_thread=False, isolation_level=None
            )
            self._conn.row_factory = sqlite3.Row
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA synchronous=NORMAL")
            self._conn.execute("PRAGMA busy_timeout=10000")
        except (OSError, sqlite3.Error) as exc:
            raise EtchError(f"cannot open sync server database: {exc}") from None
        self.hosted_private_key = self._resolve_hosted_key(hosted_private_key)
        self.mailer = mailer if mailer is not None else mailer_from_env()
        self.email_delivery_configured = bool(
            getattr(self.mailer, "configured", True)
        )
        self.rate_limits = dict(DEFAULT_RATE_LIMITS)
        if rate_limits:
            self.rate_limits.update(rate_limits)
        self._ensure_schema()

    def _resolve_hosted_key(self, provided: str | None) -> str:
        value = provided or os.environ.get("ETCH_HOSTED_RECOVERY_KEY")
        if value and value.strip():
            value = value.strip()
            public_from_private(value)
            return value
        key_file = self.path.parent / "hosted_recovery.key"
        try:
            if key_file.exists():
                existing = key_file.read_text(encoding="utf-8").strip()
                if existing:
                    public_from_private(existing)
                    return existing
            private_b64, _public_b64 = generate_identity_keypair()
            key_file.write_text(private_b64 + "\n", encoding="utf-8", newline="\n")
            try:
                os.chmod(key_file, 0o600)
            except OSError:
                pass
            return private_b64
        except OSError as exc:
            raise EtchError(f"cannot store hosted recovery key: {exc}") from None

    @property
    def hosted_public_key(self) -> str:
        return public_from_private(self.hosted_private_key)

    def close(self) -> None:
        with self._lock:
            try:
                self._conn.close()
            except sqlite3.Error:
                pass

    def _ensure_schema(self) -> None:
        statements = (
            "CREATE TABLE IF NOT EXISTS accounts("
            " account_id TEXT PRIMARY KEY,"
            " email TEXT NOT NULL UNIQUE,"
            " password_salt TEXT NOT NULL,"
            " password_hash TEXT NOT NULL,"
            " recovery_mode TEXT NOT NULL,"
            " recovery_envelope TEXT,"
            " hosted_envelope TEXT,"
            " email_verified INTEGER NOT NULL DEFAULT 0,"
            " created_at TEXT NOT NULL)",
            "CREATE TABLE IF NOT EXISTS sessions("
            " token_hash TEXT PRIMARY KEY,"
            " account_id TEXT NOT NULL,"
            " device_id TEXT NOT NULL,"
            " device_name TEXT,"
            " created_at TEXT NOT NULL,"
            " expires_at TEXT NOT NULL,"
            " revoked INTEGER NOT NULL DEFAULT 0)",
            "CREATE INDEX IF NOT EXISTS idx_sessions_account ON sessions(account_id)",
            "CREATE TABLE IF NOT EXISTS devices("
            " account_id TEXT NOT NULL,"
            " device_id TEXT NOT NULL,"
            " device_name TEXT,"
            " created_at TEXT NOT NULL,"
            " last_seen_at TEXT,"
            " PRIMARY KEY(account_id, device_id))",
            "CREATE TABLE IF NOT EXISTS sync_events("
            " seq INTEGER PRIMARY KEY AUTOINCREMENT,"
            " account_id TEXT NOT NULL,"
            " client_event_id TEXT NOT NULL,"
            " device_id TEXT NOT NULL,"
            " nonce TEXT NOT NULL,"
            " ciphertext TEXT NOT NULL,"
            " created_at TEXT NOT NULL,"
            " UNIQUE(account_id, client_event_id))",
            "CREATE INDEX IF NOT EXISTS idx_sync_events_account_seq"
            " ON sync_events(account_id, seq)",
            "CREATE TABLE IF NOT EXISTS pairing_offers("
            " pair_id TEXT PRIMARY KEY,"
            " account_id TEXT NOT NULL,"
            " device_id TEXT NOT NULL,"
            " envelope TEXT NOT NULL,"
            " created_at TEXT NOT NULL,"
            " expires_at TEXT NOT NULL,"
            " claimed_at TEXT)",
            "CREATE TABLE IF NOT EXISTS email_codes("
            " account_id TEXT NOT NULL,"
            " purpose TEXT NOT NULL,"
            " code_hash TEXT NOT NULL,"
            " salt TEXT NOT NULL,"
            " expires_at TEXT NOT NULL,"
            " attempts INTEGER NOT NULL DEFAULT 0,"
            " created_at TEXT NOT NULL,"
            " PRIMARY KEY(account_id, purpose))",
            "CREATE TABLE IF NOT EXISTS rate_limits("
            " bucket TEXT PRIMARY KEY,"
            " window_start REAL NOT NULL,"
            " count INTEGER NOT NULL,"
            " updated_at TEXT NOT NULL)",
        )
        with self._lock:
            try:
                self._conn.execute("BEGIN IMMEDIATE")
                for statement in statements:
                    self._conn.execute(statement)
                columns = {
                    str(row["name"])
                    for row in self._conn.execute("PRAGMA table_info(accounts)").fetchall()
                }
                if "email_verified" not in columns:
                    # Accounts created before email verification existed stay usable.
                    self._conn.execute(
                        "ALTER TABLE accounts ADD COLUMN email_verified"
                        " INTEGER NOT NULL DEFAULT 1"
                    )
                self._conn.execute("COMMIT")
            except sqlite3.Error as exc:
                try:
                    self._conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise EtchError(f"cannot initialise sync server database: {exc}") from None

    # -- account / session -------------------------------------------------

    @staticmethod
    def _normalize_email(email: Any) -> str:
        if not isinstance(email, str) or not email.strip():
            raise ApiError(400, "E_INPUT", "email is required")
        clean = email.strip().lower()
        if len(clean) > 320 or not _EMAIL_RE.match(clean):
            raise ApiError(400, "E_INPUT", "email is invalid")
        return clean

    @staticmethod
    def _validate_password(password: Any) -> str:
        if not isinstance(password, str) or len(password) < 8:
            raise ApiError(400, "E_INPUT", "password must be at least 8 characters")
        if len(password) > 1024:
            raise ApiError(400, "E_INPUT", "password is too long")
        return password

    def _rate_limit(self, category: str, key: str) -> None:
        limit, window = self.rate_limits.get(
            category, DEFAULT_RATE_LIMITS.get(category, (20, 3600))
        )
        bucket = f"{category}:{key}"
        now = time.time()
        now_iso = _now()
        with self._lock:
            row = self._conn.execute(
                "SELECT window_start, count FROM rate_limits WHERE bucket=?", (bucket,)
            ).fetchone()
            if row is None or now - float(row["window_start"]) >= window:
                self._conn.execute(
                    "INSERT INTO rate_limits(bucket, window_start, count, updated_at)"
                    " VALUES(?,?,1,?) ON CONFLICT(bucket) DO UPDATE SET"
                    " window_start=excluded.window_start, count=1,"
                    " updated_at=excluded.updated_at",
                    (bucket, now, now_iso),
                )
                return
            if int(row["count"]) >= limit:
                raise ApiError(
                    429,
                    "E_RATE_LIMIT",
                    "too many requests; please wait and try again later",
                )
            self._conn.execute(
                "UPDATE rate_limits SET count=count+1, updated_at=? WHERE bucket=?",
                (now_iso, bucket),
            )

    @staticmethod
    def _code_hash(account_id: str, purpose: str, code: str, salt: str) -> str:
        basis = f"{account_id}|{purpose}|{code}|{salt}"
        return hashlib.sha256(basis.encode("utf-8")).hexdigest()

    def _store_email_code(self, account_id: str, purpose: str) -> str:
        code = f"{secrets.randbelow(1_000_000):06d}"
        salt = secrets.token_hex(16)
        code_hash = self._code_hash(account_id, purpose, code, salt)
        created = _now()
        expires = _future(seconds=EMAIL_CODE_TTL_SECONDS)
        self._conn.execute(
            "DELETE FROM email_codes WHERE account_id=? AND purpose=?",
            (account_id, purpose),
        )
        self._conn.execute(
            "INSERT INTO email_codes(account_id, purpose, code_hash, salt,"
            " expires_at, attempts, created_at) VALUES(?,?,?,?,?,0,?)",
            (account_id, purpose, code_hash, salt, expires, created),
        )
        return code

    def _consume_email_code(self, account_id: str, purpose: str, code: Any) -> None:
        if not isinstance(code, str) or not re.fullmatch(r"\d{6}", code.strip()):
            raise ApiError(400, "E_CODE", "verification code is invalid or expired")
        clean = code.strip()
        now = _now()
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM email_codes WHERE account_id=? AND purpose=?",
                (account_id, purpose),
            ).fetchone()
            if row is None or str(row["expires_at"]) <= now:
                if row is not None:
                    self._conn.execute(
                        "DELETE FROM email_codes WHERE account_id=? AND purpose=?",
                        (account_id, purpose),
                    )
                raise ApiError(400, "E_CODE", "verification code is invalid or expired")
            expected = str(row["code_hash"])
            actual = self._code_hash(
                account_id, purpose, clean, str(row["salt"])
            )
            if not hmac.compare_digest(expected, actual):
                attempts = int(row["attempts"]) + 1
                if attempts >= EMAIL_CODE_MAX_ATTEMPTS:
                    self._conn.execute(
                        "DELETE FROM email_codes WHERE account_id=? AND purpose=?",
                        (account_id, purpose),
                    )
                    raise ApiError(
                        429,
                        "E_RATE_LIMIT",
                        "too many invalid code attempts; request a new code",
                    )
                self._conn.execute(
                    "UPDATE email_codes SET attempts=? WHERE account_id=? AND purpose=?",
                    (attempts, account_id, purpose),
                )
                raise ApiError(400, "E_CODE", "verification code is invalid or expired")
            self._conn.execute(
                "DELETE FROM email_codes WHERE account_id=? AND purpose=?",
                (account_id, purpose),
            )

    def _send_code_email(self, to: str, purpose: str, code: str) -> None:
        if purpose == "verify_email":
            subject = "Etch 邮箱验证码"
            action = "验证你的邮箱"
        else:
            subject = "Etch 密码重置验证码"
            action = "重置密码"
        text = (
            f"你的 Etch 验证码是：{code}\n\n"
            f"该验证码用于{action}，{EMAIL_CODE_TTL_SECONDS // 60} 分钟内有效。\n"
            "如果这不是你本人的操作，请忽略这封邮件。\n"
        )
        self.mailer.send(to, subject, text)

    def _issue_session(
        self, account_id: str, device_id: str, device_name: str | None
    ) -> str:
        token = secrets.token_urlsafe(32)
        created = _now()
        self._conn.execute(
            "INSERT INTO sessions(token_hash, account_id, device_id, device_name,"
            " created_at, expires_at, revoked) VALUES(?,?,?,?,?,?,0)",
            (
                _token_hash(token),
                account_id,
                device_id,
                device_name,
                created,
                _future(days=SESSION_TTL_DAYS),
            ),
        )
        self._conn.execute(
            "INSERT INTO devices(account_id, device_id, device_name, created_at,"
            " last_seen_at) VALUES(?,?,?,?,?)"
            " ON CONFLICT(account_id, device_id) DO UPDATE SET"
            " device_name=COALESCE(excluded.device_name, devices.device_name),"
            " last_seen_at=excluded.last_seen_at",
            (account_id, device_id, device_name, created, created),
        )
        return token

    def _account_public(self, row: sqlite3.Row) -> dict[str, Any]:
        return {
            "accountId": str(row["account_id"]),
            "email": str(row["email"]),
            "recoveryMode": str(row["recovery_mode"]),
            "emailVerified": bool(row["email_verified"]),
            "createdAt": str(row["created_at"]),
        }

    def register(
        self,
        *,
        email: Any,
        password: Any,
        recovery_mode: Any,
        recovery_envelope: Any = None,
        hosted_envelope: Any = None,
        device_id: Any = None,
        device_name: Any = None,
        strict_confirmed: Any = False,
        client_ip: str = "unknown",
    ) -> dict[str, Any]:
        clean_email = self._normalize_email(email)
        clean_password = self._validate_password(password)
        self._rate_limit("register:ip", client_ip)
        if recovery_mode not in {"strict", "hosted"}:
            raise ApiError(400, "E_INPUT", "recoveryMode must be 'strict' or 'hosted'")
        if recovery_mode == "strict":
            if strict_confirmed is not True:
                raise ApiError(
                    400,
                    "E_CONFIRM",
                    "strict recovery mode requires explicit confirmation "
                    "(strictConfirmed=true); losing the recovery code and all "
                    "unlocked devices makes data unrecoverable",
                )
            if recovery_envelope is None:
                raise ApiError(400, "E_INPUT", "recoveryEnvelope is required for strict mode")
            recovery_envelope = _validate_envelope(recovery_envelope, "recoveryEnvelope")
            hosted_envelope = None
        else:
            if hosted_envelope is None:
                raise ApiError(400, "E_INPUT", "hostedEnvelope is required for hosted mode")
            hosted_envelope = _validate_envelope(hosted_envelope, "hostedEnvelope")
            recovery_envelope = None
        if not isinstance(device_id, str) or not device_id.strip():
            device_id = new_id()
        else:
            device_id = device_id.strip()[:128]
        if device_name is not None:
            device_name = str(device_name).strip()[:128] or None
        salt, password_hash = hash_password(clean_password)
        account_id = new_id()
        created = _now()
        verify_code = ""
        with self._lock:
            try:
                self._conn.execute("BEGIN IMMEDIATE")
                existing = self._conn.execute(
                    "SELECT account_id, email_verified FROM accounts WHERE email=?",
                    (clean_email,),
                ).fetchone()
                if existing is not None:
                    if int(existing["email_verified"]) != 0:
                        raise ApiError(
                            409, "E_CONFLICT", "an account with this email already exists"
                        )
                    old_id = str(existing["account_id"])
                    for table in (
                        "sync_events",
                        "pairing_offers",
                        "sessions",
                        "devices",
                        "email_codes",
                        "accounts",
                    ):
                        self._conn.execute(
                            f"DELETE FROM {table} WHERE account_id=?", (old_id,)
                        )
                self._conn.execute(
                    "INSERT INTO accounts(account_id, email, password_salt, password_hash,"
                    " recovery_mode, recovery_envelope, hosted_envelope,"
                    " email_verified, created_at) VALUES(?,?,?,?,?,?,?,0,?)",
                    (
                        account_id,
                        clean_email,
                        salt,
                        password_hash,
                        recovery_mode,
                        _json(recovery_envelope) if recovery_envelope is not None else None,
                        _json(hosted_envelope) if hosted_envelope is not None else None,
                        created,
                    ),
                )
                token = self._issue_session(account_id, device_id, device_name)
                verify_code = self._store_email_code(account_id, "verify_email")
                self._conn.execute("COMMIT")
            except ApiError:
                try:
                    self._conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise
            except sqlite3.IntegrityError:
                try:
                    self._conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise ApiError(
                    409, "E_CONFLICT", "an account with this email already exists"
                ) from None
            except sqlite3.Error as exc:
                try:
                    self._conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise ApiError(500, "E_IO", f"cannot create account: {exc}") from None
        self._send_code_email(clean_email, "verify_email", verify_code)
        return {
            "ok": True,
            "accountId": account_id,
            "email": clean_email,
            "recoveryMode": recovery_mode,
            "deviceId": device_id,
            "token": token,
            "emailVerified": False,
            "needsEmailVerification": True,
            "verificationSent": True,
        }

    def login(
        self,
        *,
        email: Any,
        password: Any,
        device_id: Any = None,
        device_name: Any = None,
        client_ip: str = "unknown",
    ) -> dict[str, Any]:
        clean_email = self._normalize_email(email)
        clean_password = self._validate_password(password)
        self._rate_limit("login:ip", client_ip)
        self._rate_limit("login:email", clean_email)
        if not isinstance(device_id, str) or not device_id.strip():
            device_id = new_id()
        else:
            device_id = device_id.strip()[:128]
        if device_name is not None:
            device_name = str(device_name).strip()[:128] or None
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM accounts WHERE email=?", (clean_email,)
            ).fetchone()
            if row is None or not verify_password(
                clean_password, str(row["password_salt"]), str(row["password_hash"])
            ):
                raise ApiError(401, "E_AUTH", "invalid email or password")
            try:
                self._conn.execute("BEGIN IMMEDIATE")
                token = self._issue_session(
                    str(row["account_id"]), device_id, device_name
                )
                self._conn.execute("COMMIT")
            except sqlite3.Error as exc:
                try:
                    self._conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise ApiError(500, "E_IO", f"cannot create session: {exc}") from None
        verified = bool(row["email_verified"])
        response: dict[str, Any] = {
            "ok": True,
            "accountId": str(row["account_id"]),
            "email": str(row["email"]),
            "recoveryMode": str(row["recovery_mode"]),
            "deviceId": device_id,
            "token": token,
            "emailVerified": verified,
        }
        if not verified:
            response["needsEmailVerification"] = True
        return response

    def revoke_session(self, token: Any) -> dict[str, Any]:
        if not isinstance(token, str) or not token.strip():
            raise ApiError(401, "E_AUTH", "authentication required")
        with self._lock:
            cursor = self._conn.execute(
                "UPDATE sessions SET revoked=1 WHERE token_hash=? AND revoked=0",
                (_token_hash(token.strip()),),
            )
        if int(cursor.rowcount) == 0:
            raise ApiError(401, "E_AUTH", "session is invalid or expired")
        return {"ok": True, "revoked": True}

    def authenticate(self, token: Any) -> dict[str, Any]:
        if not isinstance(token, str) or not token.strip():
            raise ApiError(401, "E_AUTH", "authentication required")
        now = _now()
        with self._lock:
            row = self._conn.execute(
                "SELECT s.*, a.email, a.recovery_mode, a.email_verified FROM sessions s"
                " JOIN accounts a ON a.account_id = s.account_id"
                " WHERE s.token_hash=? AND s.revoked=0",
                (_token_hash(token.strip()),),
            ).fetchone()
            if row is None or str(row["expires_at"]) <= now:
                raise ApiError(401, "E_AUTH", "session is invalid or expired")
            self._conn.execute(
                "UPDATE devices SET last_seen_at=? WHERE account_id=? AND device_id=?",
                (now, str(row["account_id"]), str(row["device_id"])),
            )
        return {
            "accountId": str(row["account_id"]),
            "deviceId": str(row["device_id"]),
            "deviceName": row["device_name"],
            "email": str(row["email"]),
            "recoveryMode": str(row["recovery_mode"]),
            "emailVerified": bool(row["email_verified"]),
        }

    def verify_email(
        self, account_id: str, *, code: Any, client_ip: str = "unknown"
    ) -> dict[str, Any]:
        self._rate_limit("verify:ip", client_ip)
        self._rate_limit("verify:account", account_id)
        with self._lock:
            row = self._conn.execute(
                "SELECT email_verified FROM accounts WHERE account_id=?", (account_id,)
            ).fetchone()
            if row is None:
                raise ApiError(404, "E_NOT_FOUND", "account not found")
            if bool(row["email_verified"]):
                return {"ok": True, "emailVerified": True, "alreadyVerified": True}
        self._consume_email_code(account_id, "verify_email", code)
        with self._lock:
            self._conn.execute(
                "UPDATE accounts SET email_verified=1 WHERE account_id=?", (account_id,)
            )
        return {"ok": True, "emailVerified": True}

    def resend_verification(
        self, account_id: str, *, client_ip: str = "unknown"
    ) -> dict[str, Any]:
        self._rate_limit("resend:account", account_id)
        with self._lock:
            row = self._conn.execute(
                "SELECT email, email_verified FROM accounts WHERE account_id=?",
                (account_id,),
            ).fetchone()
            if row is None:
                raise ApiError(404, "E_NOT_FOUND", "account not found")
            if bool(row["email_verified"]):
                return {"ok": True, "emailVerified": True, "alreadyVerified": True}
            email = str(row["email"])
            code = self._store_email_code(account_id, "verify_email")
        self._send_code_email(email, "verify_email", code)
        return {"ok": True, "emailVerified": False, "verificationSent": True}

    def forgot_password(
        self, email: Any, *, client_ip: str = "unknown"
    ) -> dict[str, Any]:
        clean_email = self._normalize_email(email)
        self._rate_limit("forgot:ip", client_ip)
        self._rate_limit("forgot:email", clean_email)
        with self._lock:
            row = self._conn.execute(
                "SELECT account_id FROM accounts WHERE email=?", (clean_email,)
            ).fetchone()
        if row is not None:
            account_id = str(row["account_id"])
            with self._lock:
                code = self._store_email_code(account_id, "password_reset")
            self._send_code_email(clean_email, "password_reset", code)
        return {
            "ok": True,
            "sent": True,
            "message": "If the account exists, a reset code has been sent.",
        }

    def reset_password(
        self,
        *,
        email: Any,
        code: Any,
        new_password: Any,
        client_ip: str = "unknown",
    ) -> dict[str, Any]:
        clean_email = self._normalize_email(email)
        clean_password = self._validate_password(new_password)
        self._rate_limit("reset:ip", client_ip)
        with self._lock:
            row = self._conn.execute(
                "SELECT account_id FROM accounts WHERE email=?", (clean_email,)
            ).fetchone()
        if row is None:
            raise ApiError(400, "E_CODE", "reset code is invalid or expired")
        account_id = str(row["account_id"])
        self._consume_email_code(account_id, "password_reset", code)
        salt, password_hash = hash_password(clean_password)
        with self._lock:
            try:
                self._conn.execute("BEGIN IMMEDIATE")
                self._conn.execute(
                    "UPDATE accounts SET password_salt=?, password_hash=?,"
                    " email_verified=1 WHERE account_id=?",
                    (salt, password_hash, account_id),
                )
                cursor = self._conn.execute(
                    "UPDATE sessions SET revoked=1 WHERE account_id=?", (account_id,)
                )
                self._conn.execute("COMMIT")
            except sqlite3.Error as exc:
                try:
                    self._conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise ApiError(500, "E_IO", f"cannot reset password: {exc}") from None
        return {
            "ok": True,
            "passwordReset": True,
            "emailVerified": True,
            "sessionsRevoked": int(cursor.rowcount),
        }

    def get_account(self, account_id: str) -> dict[str, Any]:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM accounts WHERE account_id=?", (account_id,)
            ).fetchone()
        if row is None:
            raise ApiError(404, "E_NOT_FOUND", "account not found")
        return self._account_public(row)

    def get_recovery(self, account_id: str) -> dict[str, Any]:
        with self._lock:
            row = self._conn.execute(
                "SELECT recovery_mode, recovery_envelope, hosted_envelope, email"
                " FROM accounts WHERE account_id=?",
                (account_id,),
            ).fetchone()
        if row is None:
            raise ApiError(404, "E_NOT_FOUND", "account not found")
        mode = str(row["recovery_mode"])
        if mode == "strict":
            envelope = json.loads(str(row["recovery_envelope"]))
            return {
                "accountId": account_id,
                "email": str(row["email"]),
                "recoveryMode": "strict",
                "recoveryEnvelope": envelope,
            }
        return {
            "accountId": account_id,
            "email": str(row["email"]),
            "recoveryMode": "hosted",
            "hostedRecovery": True,
        }

    def hosted_recover(
        self,
        account_id: str,
        *,
        password: Any,
        device_public_key: Any,
        client_ip: str = "unknown",
    ) -> dict[str, Any]:
        clean_password = self._validate_password(password)
        self._rate_limit("hosted:account", account_id)
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM accounts WHERE account_id=?", (account_id,)
            ).fetchone()
            if row is None:
                raise ApiError(404, "E_NOT_FOUND", "account not found")
            if not bool(row["email_verified"]):
                raise ApiError(403, "E_UNVERIFIED", "verify your email address first")
            if not verify_password(
                clean_password, str(row["password_salt"]), str(row["password_hash"])
            ):
                raise ApiError(401, "E_AUTH", "invalid account password")
            if str(row["recovery_mode"]) != "hosted" or not row["hosted_envelope"]:
                raise ApiError(400, "E_INPUT", "account is not in hosted recovery mode")
            envelope = json.loads(str(row["hosted_envelope"]))
        try:
            dek = unseal_with_private_key(self.hosted_private_key, envelope)
            if len(dek) != 32:
                raise CryptoError("invalid data key")
            resealed = seal_to_public_key(str(device_public_key), dek)
        except CryptoError as exc:
            raise ApiError(500, "E_CRYPTO", str(exc)) from None
        return {
            "ok": True,
            "recoveryMode": "hosted",
            "envelope": resealed,
        }

    # -- pairing -----------------------------------------------------------

    def create_pairing(
        self, account_id: str, device_id: str, envelope: Any
    ) -> dict[str, Any]:
        clean = _validate_envelope(envelope, "envelope")
        pair_id = new_id()
        created = _now()
        expires = _future(seconds=PAIRING_TTL_SECONDS)
        with self._lock:
            try:
                self._conn.execute(
                    "INSERT INTO pairing_offers(pair_id, account_id, device_id, envelope,"
                    " created_at, expires_at, claimed_at) VALUES(?,?,?,?,?,?,NULL)",
                    (pair_id, account_id, device_id, _json(clean), created, expires),
                )
            except sqlite3.Error as exc:
                raise ApiError(500, "E_IO", f"cannot create pairing offer: {exc}") from None
        return {"ok": True, "pairId": pair_id, "expiresAt": expires}

    def claim_pairing(self, account_id: str, pair_id: str) -> dict[str, Any]:
        now = _now()
        with self._lock:
            try:
                self._conn.execute("BEGIN IMMEDIATE")
                row = self._conn.execute(
                    "SELECT * FROM pairing_offers WHERE pair_id=?", (pair_id,)
                ).fetchone()
                if row is None or str(row["account_id"]) != account_id:
                    raise ApiError(404, "E_NOT_FOUND", "pairing offer not found")
                if row["claimed_at"] is not None:
                    raise ApiError(409, "E_CONFLICT", "pairing offer was already used")
                if str(row["expires_at"]) <= now:
                    raise ApiError(409, "E_CONFLICT", "pairing offer has expired")
                self._conn.execute(
                    "UPDATE pairing_offers SET claimed_at=? WHERE pair_id=?",
                    (now, pair_id),
                )
                self._conn.execute("COMMIT")
            except ApiError:
                try:
                    self._conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise
            except sqlite3.Error as exc:
                try:
                    self._conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise ApiError(500, "E_IO", f"cannot claim pairing offer: {exc}") from None
        return {"ok": True, "envelope": json.loads(str(row["envelope"]))}

    # -- encrypted sync events --------------------------------------------

    def push_events(
        self, account_id: str, device_id: str, events: Any
    ) -> dict[str, Any]:
        if not isinstance(events, list):
            raise ApiError(400, "E_INPUT", "events must be an array")
        if len(events) > MAX_BATCH_EVENTS:
            raise ApiError(400, "E_INPUT", f"at most {MAX_BATCH_EVENTS} events per push")
        clean: list[dict[str, str]] = []
        for index, event in enumerate(events):
            if not isinstance(event, dict):
                raise ApiError(400, "E_INPUT", f"events[{index}] must be an object")
            client_event_id = event.get("clientEventId")
            nonce = event.get("nonce")
            ciphertext = event.get("ciphertext")
            if (
                not isinstance(client_event_id, str)
                or not client_event_id.strip()
                or len(client_event_id) > 128
            ):
                raise ApiError(400, "E_INPUT", f"events[{index}].clientEventId is invalid")
            if not isinstance(nonce, str) or not nonce or len(nonce) > 128:
                raise ApiError(400, "E_INPUT", f"events[{index}].nonce is invalid")
            if (
                not isinstance(ciphertext, str)
                or not ciphertext
                or len(ciphertext) > MAX_EVENT_CIPHERTEXT_CHARS
            ):
                raise ApiError(400, "E_INPUT", f"events[{index}].ciphertext is invalid")
            clean.append(
                {
                    "clientEventId": client_event_id.strip(),
                    "nonce": nonce,
                    "ciphertext": ciphertext,
                }
            )
        results: list[dict[str, Any]] = []
        with self._lock:
            try:
                self._conn.execute("BEGIN IMMEDIATE")
                for event in clean:
                    existing = self._conn.execute(
                        "SELECT seq FROM sync_events WHERE account_id=? AND client_event_id=?",
                        (account_id, event["clientEventId"]),
                    ).fetchone()
                    if existing is not None:
                        results.append(
                            {
                                "clientEventId": event["clientEventId"],
                                "seq": int(existing["seq"]),
                                "duplicate": True,
                            }
                        )
                        continue
                    cursor = self._conn.execute(
                        "INSERT INTO sync_events(account_id, client_event_id, device_id,"
                        " nonce, ciphertext, created_at) VALUES(?,?,?,?,?,?)",
                        (
                            account_id,
                            event["clientEventId"],
                            device_id,
                            event["nonce"],
                            event["ciphertext"],
                            _now(),
                        ),
                    )
                    results.append(
                        {
                            "clientEventId": event["clientEventId"],
                            "seq": int(cursor.lastrowid),
                            "duplicate": False,
                        }
                    )
                self._conn.execute("COMMIT")
            except sqlite3.Error as exc:
                try:
                    self._conn.execute("ROLLBACK")
                except sqlite3.Error:
                    pass
                raise ApiError(500, "E_IO", f"cannot store sync events: {exc}") from None
        return {"ok": True, "results": results}

    def pull_events(
        self, account_id: str, *, cursor: Any = 0, limit: Any = 100
    ) -> dict[str, Any]:
        try:
            cursor_value = int(cursor)
            limit_value = int(limit)
        except (TypeError, ValueError):
            raise ApiError(400, "E_INPUT", "cursor and limit must be integers") from None
        if cursor_value < 0 or limit_value < 1:
            raise ApiError(400, "E_INPUT", "cursor must be >= 0 and limit >= 1")
        limit_value = min(limit_value, 200)
        with self._lock:
            rows = self._conn.execute(
                "SELECT seq, client_event_id, device_id, nonce, ciphertext, created_at"
                " FROM sync_events WHERE account_id=? AND seq>?"
                " ORDER BY seq ASC LIMIT ?",
                (account_id, cursor_value, limit_value + 1),
            ).fetchall()
        has_more = len(rows) > limit_value
        rows = rows[:limit_value]
        events = [
            {
                "seq": int(row["seq"]),
                "clientEventId": str(row["client_event_id"]),
                "deviceId": str(row["device_id"]),
                "nonce": str(row["nonce"]),
                "ciphertext": str(row["ciphertext"]),
                "createdAt": str(row["created_at"]),
            }
            for row in rows
        ]
        next_cursor = events[-1]["seq"] if events else cursor_value
        return {"ok": True, "events": events, "nextCursor": next_cursor, "hasMore": has_more}


def _make_handler(store: SyncStore) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        server_version = "etch-sync/" + __version__

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

        def _send_json(self, status: int, payload: dict[str, Any]) -> None:
            body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode(
                "utf-8"
            )
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.close_connection = True
            self.end_headers()
            self.wfile.write(body)

        def _telemetry(self, _status: int) -> None:
            return

        def _read_json(self) -> dict[str, Any]:
            length_header = self.headers.get("Content-Length")
            if length_header is None:
                return {}
            try:
                length = int(length_header)
            except ValueError:
                raise ApiError(400, "E_INPUT", "invalid Content-Length") from None
            if length < 0 or length > MAX_BODY_BYTES:
                raise ApiError(413, "E_INPUT", "request body is too large")
            if length == 0:
                return {}
            raw = self.rfile.read(length)
            try:
                value = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, ValueError):
                raise ApiError(400, "E_INPUT", "request body must be valid JSON") from None
            if not isinstance(value, dict):
                raise ApiError(400, "E_INPUT", "request body must be a JSON object")
            return value

        def _client_ip(self) -> str:
            remote = str(self.client_address[0]) if self.client_address else "unknown"
            if remote in {"127.0.0.1", "::1"}:
                forwarded = self.headers.get("X-Forwarded-For", "")
                if forwarded.strip():
                    return forwarded.split(",")[0].strip()[:128]
            return remote

        def _auth(self, *, require_verified: bool = False) -> dict[str, Any]:
            header = self.headers.get("Authorization", "")
            if not header.startswith("Bearer "):
                raise ApiError(401, "E_AUTH", "authentication required")
            auth = store.authenticate(header[len("Bearer ") :])
            if require_verified and not auth.get("emailVerified"):
                raise ApiError(403, "E_UNVERIFIED", "verify your email address first")
            return auth

        def _handle(self, method: str) -> None:
            parsed = urlparse(self.path)
            path = parsed.path.rstrip("/") or "/"
            query = parse_qs(parsed.query)
            try:
                if method == "GET":
                    payload = self._get(path, query)
                    status = 200
                else:
                    payload = self._post(path)
                    status = 201 if path == "/v1/accounts" else 200
                self._send_json(status, payload)
            except ApiError as exc:
                self._send_json(
                    exc.status, {"ok": False, "error": {"code": exc.code, "message": exc.message}}
                )
            except EtchError as exc:
                envelope = exc.to_envelope()
                self._send_json(
                    500,
                    {
                        "ok": False,
                        "error": {
                            "code": "E_INTERNAL",
                            "message": envelope["error"].get("message", "internal error"),
                        },
                    },
                )
            except Exception:
                self._send_json(
                    500,
                    {
                        "ok": False,
                        "error": {"code": "E_INTERNAL", "message": "internal server error"},
                    },
                )

        def _get(self, path: str, query: dict[str, list[str]]) -> dict[str, Any]:
            if path == "/v1/health":
                return {"ok": True, "service": "etch-sync", "version": __version__}
            if path == "/v1/info":
                return {
                    "ok": True,
                    "service": "etch-sync",
                    "version": __version__,
                    "recoveryModes": ["strict", "hosted"],
                    "hostedRecoveryPublicKey": store.hosted_public_key,
                    "emailVerification": True,
                    "emailDeliveryConfigured": store.email_delivery_configured,
                }
            if path == "/v1/account":
                auth = self._auth()
                return {
                    "ok": True,
                    "account": store.get_account(auth["accountId"]),
                    "deviceId": auth["deviceId"],
                }
            if path == "/v1/account/recovery":
                auth = self._auth(require_verified=True)
                return {"ok": True, **store.get_recovery(auth["accountId"])}
            if path == "/v1/sync/pull":
                auth = self._auth(require_verified=True)
                cursor = query.get("cursor", ["0"])[0]
                limit = query.get("limit", ["100"])[0]
                return store.pull_events(auth["accountId"], cursor=cursor, limit=limit)
            raise ApiError(404, "E_NOT_FOUND", "route not found")

        def _post(self, path: str) -> dict[str, Any]:
            if path == "/v1/accounts":
                body = self._read_json()
                return store.register(
                    email=body.get("email"),
                    password=body.get("password"),
                    recovery_mode=body.get("recoveryMode"),
                    recovery_envelope=body.get("recoveryEnvelope"),
                    hosted_envelope=body.get("hostedEnvelope"),
                    device_id=body.get("deviceId"),
                    device_name=body.get("deviceName"),
                    strict_confirmed=body.get("strictConfirmed"),
                    client_ip=self._client_ip(),
                )
            if path == "/v1/sessions":
                body = self._read_json()
                return store.login(
                    email=body.get("email"),
                    password=body.get("password"),
                    device_id=body.get("deviceId"),
                    device_name=body.get("deviceName"),
                    client_ip=self._client_ip(),
                )
            if path == "/v1/sessions/logout":
                header = self.headers.get("Authorization", "")
                if not header.startswith("Bearer "):
                    raise ApiError(401, "E_AUTH", "authentication required")
                token = header[len("Bearer ") :]
                self._auth()
                return store.revoke_session(token)
            if path == "/v1/account/email/verify":
                auth = self._auth()
                body = self._read_json()
                return store.verify_email(
                    auth["accountId"],
                    code=body.get("code"),
                    client_ip=self._client_ip(),
                )
            if path == "/v1/account/email/resend":
                auth = self._auth()
                return store.resend_verification(
                    auth["accountId"], client_ip=self._client_ip()
                )
            if path == "/v1/account/password/forgot":
                body = self._read_json()
                return store.forgot_password(
                    body.get("email"), client_ip=self._client_ip()
                )
            if path == "/v1/account/password/reset":
                body = self._read_json()
                return store.reset_password(
                    email=body.get("email"),
                    code=body.get("code"),
                    new_password=body.get("newPassword"),
                    client_ip=self._client_ip(),
                )
            if path == "/v1/account/recovery/hosted":
                auth = self._auth(require_verified=True)
                body = self._read_json()
                return store.hosted_recover(
                    auth["accountId"],
                    password=body.get("password"),
                    device_public_key=body.get("devicePublicKey"),
                    client_ip=self._client_ip(),
                )
            if path == "/v1/pairings":
                auth = self._auth(require_verified=True)
                body = self._read_json()
                return store.create_pairing(
                    auth["accountId"], auth["deviceId"], body.get("envelope")
                )
            if path == "/v1/sync/push":
                auth = self._auth(require_verified=True)
                body = self._read_json()
                return store.push_events(
                    auth["accountId"], auth["deviceId"], body.get("events")
                )
            match = re.match(r"^/v1/pairings/([^/]+)/claim$", path)
            if match:
                auth = self._auth(require_verified=True)
                return store.claim_pairing(auth["accountId"], match.group(1))
            raise ApiError(404, "E_NOT_FOUND", "route not found")

        def do_GET(self) -> None:  # noqa: N802
            self._handle("GET")

        def do_POST(self) -> None:  # noqa: N802
            self._handle("POST")

    return Handler


def create_server(
    db_path: Path | str,
    *,
    host: str = "127.0.0.1",
    port: int = 0,
    hosted_private_key: str | None = None,
    mailer: Mailer | None = None,
    rate_limits: dict[str, tuple[int, int]] | None = None,
) -> tuple[ThreadingHTTPServer, SyncStore]:
    store = SyncStore(
        db_path,
        hosted_private_key=hosted_private_key,
        mailer=mailer,
        rate_limits=rate_limits,
    )
    server = ThreadingHTTPServer((host, port), _make_handler(store))
    server.daemon_threads = True
    return server, store


def serve_forever(
    db_path: Path | str,
    *,
    host: str = "127.0.0.1",
    port: int = 8787,
    hosted_private_key: str | None = None,
) -> None:
    server, store = create_server(
        db_path, host=host, port=port, hosted_private_key=hosted_private_key
    )
    host_value, port_value = server.server_address[:2]
    print(f"etch sync server listening on http://{host_value}:{port_value}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.shutdown()
        server.server_close()
        store.close()


def main() -> None:
    import argparse

    parser = argparse.ArgumentParser(description="Etch sync server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument(
        "--db",
        default=os.environ.get("ETCH_SYNC_DB")
        or str(Path.home() / ".etch-server" / "sync.db"),
        help="SQLite database path (default: ~/.etch-server/sync.db)",
    )
    args = parser.parse_args()
    serve_forever(Path(args.db), host=args.host, port=args.port)


if __name__ == "__main__":
    main()
