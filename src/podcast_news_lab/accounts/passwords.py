"""Versioned scrypt credentials. Only encoded salted hashes leave this module."""

from __future__ import annotations

import base64
import hashlib
import hmac
import re
import secrets
from threading import BoundedSemaphore

from podcast_news_lab.accounts.service import AccountError

# OWASP scrypt fallback: N=2^17, r=8, p=1. Bound concurrent memory on the 2-core host.
# https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#scrypt
_HASH_SLOTS = BoundedSemaphore(2)
_DUMMY_SALT = b"lintin-no-user-v1"


class PasswordBusy(AccountError):
    status_code = 429


def validate_password(password: str) -> None:
    if (
        not 8 <= len(password) <= 128
        or not re.search(r"[A-Z]", password)
        or not re.search(r"[a-z]", password)
        or not re.search(r"[0-9]", password)
    ):
        raise AccountError("密码需为 8–128 位，并包含英文大写、小写字母和数字。")


def _derive(password: str, salt: bytes) -> bytes:
    if not _HASH_SLOTS.acquire(blocking=False):
        raise PasswordBusy("登录请求较多，请稍后再试。")
    try:
        return hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=2**17,
            r=8,
            p=1,
            maxmem=256 * 1024 * 1024,
            dklen=32,
        )
    finally:
        _HASH_SLOTS.release()


def hash_password(password: str) -> str:
    validate_password(password)
    salt = secrets.token_bytes(16)

    def encoded(value: bytes) -> str:
        return base64.b64encode(value).decode("ascii")

    return f"scrypt$1${encoded(salt)}${encoded(_derive(password, salt))}"


def verify_password(password: str, encoded: str | None) -> bool:
    if not isinstance(password, str) or not 1 <= len(password) <= 128:
        return False
    try:
        algorithm, version, salt_text, expected_text = (encoded or "").split("$")
        salt = base64.b64decode(salt_text, validate=True)
        expected = base64.b64decode(expected_text, validate=True)
        if algorithm != "scrypt" or version != "1" or len(salt) != 16 or len(expected) != 32:
            raise ValueError("unsupported credential")
    except (ValueError, TypeError):
        # Unknown/unconfigured accounts take the same expensive path.
        _derive(password, _DUMMY_SALT)
        return False
    return hmac.compare_digest(_derive(password, salt), expected)
