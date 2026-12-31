"""Client-side cryptography for S2 account sync and dual-mode recovery.

The sync server only ever stores ciphertext. This module provides:
- recovery/pairing codes (Crockford Base32, human-copyable);
- scrypt-wrapped data-key envelopes (strict E2E recovery and device pairing);
- AES-256-GCM event encryption keyed by the account data key;
- X25519 sealed boxes used by server-hosted recovery;
- password hashing helpers for the sync server.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
from typing import Any

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric.x25519 import (
    X25519PrivateKey,
    X25519PublicKey,
)
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from .errors import CryptoError, InputError

KEY_BYTES = 32
NONCE_BYTES = 12
SALT_BYTES = 16
KDF_N = 1 << 14
KDF_R = 8
KDF_P = 1
KDF_MAX_N = 1 << 20
HOSTED_RECOVERY_INFO = b"etch-hosted-recovery-v1"
RECOVERY_ENVELOPE_AAD = "etch-recovery-envelope-v1"
PAIRING_ENVELOPE_AAD = "etch-pairing-envelope-v1"
SYNC_EVENT_AAD_PREFIX = "etch-sync-v1"

_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def _b64e(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def _b64d(text: Any, *, field: str) -> bytes:
    if not isinstance(text, str) or not text:
        raise CryptoError(f"invalid {field}")
    try:
        return base64.b64decode(text.encode("ascii"), validate=True)
    except (ValueError, UnicodeEncodeError):
        raise CryptoError(f"invalid {field}") from None


def _crockford(data: bytes, length: int) -> str:
    bits = int.from_bytes(data, "big")
    chars = []
    for index in range(length):
        shift = 5 * (length - 1 - index)
        chars.append(_ALPHABET[(bits >> shift) & 31])
    return "".join(chars)


def _grouped(code: str, size: int = 4) -> str:
    return "-".join(code[i : i + size] for i in range(0, len(code), size))


def generate_key() -> bytes:
    return secrets.token_bytes(KEY_BYTES)


def generate_recovery_code() -> str:
    """Return a 120-bit human-copyable recovery code (24 chars, grouped)."""
    return _grouped(_crockford(secrets.token_bytes(15), 24))


def generate_pairing_secret() -> str:
    """Return a 100-bit one-time pairing secret (20 chars, grouped)."""
    return _grouped(_crockford(secrets.token_bytes(13), 20))


def normalize_code(value: Any) -> str:
    if not isinstance(value, str) or not value.strip():
        raise InputError("code must be a non-empty string")
    raw = "".join(ch for ch in value.strip().upper() if ch not in "-\t\r\n ")
    raw = raw.replace("I", "1").replace("L", "1").replace("O", "0")
    if len(raw) < 16 or any(ch not in _ALPHABET for ch in raw):
        raise InputError("code format is invalid")
    return raw


def _derive_scrypt(secret: str, salt: bytes, *, n: int, r: int, p: int) -> bytes:
    if n < 1 << 10 or n > KDF_MAX_N or n & (n - 1) != 0:
        raise CryptoError("invalid key derivation parameters")
    if not 1 <= r <= 32 or not 1 <= p <= 16:
        raise CryptoError("invalid key derivation parameters")
    try:
        return hashlib.scrypt(
            secret.encode("utf-8"),
            salt=salt,
            n=n,
            r=r,
            p=p,
            maxmem=256 * 1024 * 1024,
            dklen=KEY_BYTES,
        )
    except (ValueError, OSError) as exc:
        raise CryptoError(f"key derivation failed: {exc}") from None


def wrap_key(key: bytes, secret: str, *, aad: str = "") -> dict[str, Any]:
    """Wrap a data key with a scrypt-derived key from a recovery/pairing secret."""
    if not isinstance(key, bytes) or len(key) != KEY_BYTES:
        raise CryptoError("data key must be 32 bytes")
    salt = os.urandom(SALT_BYTES)
    nonce = os.urandom(NONCE_BYTES)
    kek = _derive_scrypt(secret, salt, n=KDF_N, r=KDF_R, p=KDF_P)
    try:
        ciphertext = AESGCM(kek).encrypt(nonce, key, aad.encode("utf-8"))
    except InvalidTag:
        raise CryptoError("cannot wrap data key") from None
    return {
        "v": 1,
        "kdf": "scrypt",
        "n": KDF_N,
        "r": KDF_R,
        "p": KDF_P,
        "salt": _b64e(salt),
        "nonce": _b64e(nonce),
        "ciphertext": _b64e(ciphertext),
    }


def unwrap_key(envelope: Any, secret: str, *, aad: str = "") -> bytes:
    if not isinstance(envelope, dict) or envelope.get("kdf") != "scrypt":
        raise CryptoError("invalid key envelope")
    try:
        n = int(envelope.get("n"))
        r = int(envelope.get("r"))
        p = int(envelope.get("p"))
    except (TypeError, ValueError):
        raise CryptoError("invalid key derivation parameters") from None
    salt = _b64d(envelope.get("salt"), field="salt")
    nonce = _b64d(envelope.get("nonce"), field="nonce")
    ciphertext = _b64d(envelope.get("ciphertext"), field="ciphertext")
    if len(nonce) != NONCE_BYTES or len(salt) < 8:
        raise CryptoError("invalid key envelope")
    kek = _derive_scrypt(secret, salt, n=n, r=r, p=p)
    try:
        key = AESGCM(kek).decrypt(nonce, ciphertext, aad.encode("utf-8"))
    except InvalidTag:
        raise CryptoError("invalid code or corrupted key envelope") from None
    except ValueError:
        raise CryptoError("invalid code or corrupted key envelope") from None
    if len(key) != KEY_BYTES:
        raise CryptoError("invalid key envelope")
    return key


def sync_event_aad(account_id: str, client_event_id: str) -> str:
    return f"{SYNC_EVENT_AAD_PREFIX}|{account_id}|{client_event_id}"


def encrypt_json(key: bytes, value: dict[str, Any], *, aad: str) -> dict[str, str]:
    if not isinstance(key, bytes) or len(key) != KEY_BYTES:
        raise CryptoError("data key must be 32 bytes")
    nonce = os.urandom(NONCE_BYTES)
    plaintext = json.dumps(
        value, ensure_ascii=False, separators=(",", ":"), sort_keys=True
    ).encode("utf-8")
    ciphertext = AESGCM(key).encrypt(nonce, plaintext, aad.encode("utf-8"))
    return {"nonce": _b64e(nonce), "ciphertext": _b64e(ciphertext)}


def decrypt_json(key: bytes, envelope: Any, *, aad: str) -> dict[str, Any]:
    if not isinstance(envelope, dict):
        raise CryptoError("invalid encrypted event")
    if not isinstance(key, bytes) or len(key) != KEY_BYTES:
        raise CryptoError("data key must be 32 bytes")
    nonce = _b64d(envelope.get("nonce"), field="nonce")
    ciphertext = _b64d(envelope.get("ciphertext"), field="ciphertext")
    if len(nonce) != NONCE_BYTES:
        raise CryptoError("invalid encrypted event")
    try:
        plaintext = AESGCM(key).decrypt(nonce, ciphertext, aad.encode("utf-8"))
    except (InvalidTag, ValueError):
        raise CryptoError("cannot decrypt sync event (wrong key or tampered data)") from None
    try:
        value = json.loads(plaintext.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise CryptoError("invalid decrypted sync event") from None
    if not isinstance(value, dict):
        raise CryptoError("invalid decrypted sync event")
    return value


# -- server-hosted recovery sealed boxes ------------------------------------


def generate_identity_keypair() -> tuple[str, str]:
    """Return (private_b64, public_b64) for an X25519 keypair."""
    private = X25519PrivateKey.generate()
    private_raw = private.private_bytes(
        serialization.Encoding.Raw,
        serialization.PrivateFormat.Raw,
        serialization.NoEncryption(),
    )
    public_raw = private.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw
    )
    return _b64e(private_raw), _b64e(public_raw)


def _load_private(value: Any) -> X25519PrivateKey:
    raw = _b64d(value, field="private key")
    if len(raw) != KEY_BYTES:
        raise CryptoError("invalid private key")
    try:
        return X25519PrivateKey.from_private_bytes(raw)
    except ValueError:
        raise CryptoError("invalid private key") from None


def _load_public(value: Any) -> X25519PublicKey:
    raw = _b64d(value, field="public key")
    if len(raw) != KEY_BYTES:
        raise CryptoError("invalid public key")
    try:
        return X25519PublicKey.from_public_bytes(raw)
    except ValueError:
        raise CryptoError("invalid public key") from None


def public_from_private(private_b64: str) -> str:
    private = _load_private(private_b64)
    return _b64e(
        private.public_key().public_bytes(
            serialization.Encoding.Raw, serialization.PublicFormat.Raw
        )
    )


def _seal_shared_key(
    shared: bytes, ephemeral_public: bytes, recipient_public: bytes
) -> bytes:
    return HKDF(
        algorithm=hashes.SHA256(),
        length=KEY_BYTES,
        salt=ephemeral_public + recipient_public,
        info=HOSTED_RECOVERY_INFO,
    ).derive(shared)


def seal_to_public_key(public_b64: str, data: bytes) -> dict[str, Any]:
    """Seal small data (the DEK) to an X25519 public key."""
    recipient = _load_public(public_b64)
    ephemeral = X25519PrivateKey.generate()
    ephemeral_public = ephemeral.public_key().public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw
    )
    recipient_public = recipient.public_bytes(
        serialization.Encoding.Raw, serialization.PublicFormat.Raw
    )
    shared = ephemeral.exchange(recipient)
    key = _seal_shared_key(shared, ephemeral_public, recipient_public)
    nonce = os.urandom(NONCE_BYTES)
    ciphertext = AESGCM(key).encrypt(nonce, data, HOSTED_RECOVERY_INFO)
    return {
        "v": 1,
        "ephemeralPublicKey": _b64e(ephemeral_public),
        "nonce": _b64e(nonce),
        "ciphertext": _b64e(ciphertext),
    }


def unseal_with_private_key(private_b64: str, envelope: Any) -> bytes:
    if not isinstance(envelope, dict):
        raise CryptoError("invalid sealed envelope")
    private = _load_private(private_b64)
    ephemeral_public_raw = _b64d(
        envelope.get("ephemeralPublicKey"), field="ephemeralPublicKey"
    )
    if len(ephemeral_public_raw) != KEY_BYTES:
        raise CryptoError("invalid sealed envelope")
    nonce = _b64d(envelope.get("nonce"), field="nonce")
    ciphertext = _b64d(envelope.get("ciphertext"), field="ciphertext")
    if len(nonce) != NONCE_BYTES:
        raise CryptoError("invalid sealed envelope")
    try:
        ephemeral_public = X25519PublicKey.from_public_bytes(ephemeral_public_raw)
        recipient_public = private.public_key().public_bytes(
            serialization.Encoding.Raw, serialization.PublicFormat.Raw
        )
        shared = private.exchange(ephemeral_public)
    except ValueError:
        raise CryptoError("invalid sealed envelope") from None
    key = _seal_shared_key(shared, ephemeral_public_raw, recipient_public)
    try:
        return AESGCM(key).decrypt(nonce, ciphertext, HOSTED_RECOVERY_INFO)
    except (InvalidTag, ValueError):
        raise CryptoError("cannot unseal hosted recovery envelope") from None


# -- server password hashing -------------------------------------------------


def hash_password(password: str) -> tuple[str, str]:
    salt = os.urandom(SALT_BYTES)
    digest = _derive_scrypt(password, salt, n=KDF_N, r=KDF_R, p=KDF_P)
    return _b64e(salt), _b64e(digest)


def verify_password(password: str, salt_b64: str, hash_b64: str) -> bool:
    try:
        salt = _b64d(salt_b64, field="salt")
        expected = _b64d(hash_b64, field="password hash")
        digest = _derive_scrypt(password, salt, n=KDF_N, r=KDF_R, p=KDF_P)
    except (CryptoError, InputError):
        return False
    return hmac.compare_digest(digest, expected)
