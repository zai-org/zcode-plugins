"""Shared error types for the etch kernel."""

from __future__ import annotations

EXIT_BUSINESS = 1
EXIT_CONFIG = 3


class EtchError(Exception):
    code = "E_INTERNAL"
    exit_code = EXIT_BUSINESS

    def __init__(
        self,
        message: str,
        *,
        hint: str | None = None,
        details: list | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.hint = hint
        self.details = list(details or [])

    def to_envelope(self) -> dict:
        error: dict = {"code": self.code, "message": self.message}
        if self.hint:
            error["hint"] = self.hint
        error["details"] = self.details
        return {"ok": False, "error": error}


class ConfigError(EtchError):
    code = "E_ENV"
    exit_code = EXIT_CONFIG


class InputError(EtchError):
    code = "E_INPUT"


class NotFoundError(EtchError):
    code = "E_NOT_FOUND"


class ConflictError(EtchError):
    code = "E_CONFLICT"


class IOFailure(EtchError):
    code = "E_IO"


class LedgerError(EtchError):
    code = "E_LEDGER"


class AuthError(EtchError):
    code = "E_AUTH"


class SyncError(EtchError):
    code = "E_SYNC"


class CryptoError(EtchError):
    code = "E_CRYPTO"


class VerificationRequiredError(EtchError):
    code = "E_UNVERIFIED"


class RateLimitError(EtchError):
    code = "E_RATE_LIMIT"
