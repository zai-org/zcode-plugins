"""Opaque ids for the v2 memory core (26-character Crockford Base32 ULID)."""

from __future__ import annotations

import os
import time

_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def new_id() -> str:
    milliseconds = int(time.time() * 1000) & ((1 << 48) - 1)
    randomness = int.from_bytes(os.urandom(10), "big")
    value = (milliseconds << 80) | randomness
    return "".join(_ALPHABET[(value >> (5 * shift)) & 31] for shift in range(25, -1, -1))
