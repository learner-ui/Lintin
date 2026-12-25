"""Password flows reuse the existing verified-email identity and session system."""

from __future__ import annotations

import hmac
import secrets
from datetime import timedelta

from podcast_news_lab.accounts.credential_store import CredentialStore
from podcast_news_lab.accounts.passwords import hash_password, verify_password
from podcast_news_lab.accounts.service import (
    CODE_TTL,
    MAX_CODE_ATTEMPTS,
    SESSION_TTL,
    AccountError,
    AccountService,
    LoginCodeInvalid,
    LoginRateLimited,
    MailUnavailable,
    SignupUnavailable,
    normalize_email,
)
from podcast_news_lab.accounts.store import CodeRateLimited, LoginCode, User


class InvalidPasswordLogin(AccountError):
    status_code = 401


class CredentialService:
    def __init__(self, accounts: AccountService, store: CredentialStore) -> None:
        self.accounts = accounts
        self.store = store

    def _reserve(self, email: str, requester: str | None) -> None:
        now = self.accounts.clock()
        try:
            self.store.reserve_attempt(
                self.accounts._keyed(f"password:{email}"),
                self.accounts._keyed(f"password-ip:{requester}") if requester else None,
                now.isoformat(),
                (now - timedelta(minutes=15)).isoformat(),
            )
        except CodeRateLimited as error:
            raise LoginRateLimited("请求过于频繁，请稍后再试。") from error

    def login(self, email: str, password: str, *, requester: str | None) -> tuple[str, User]:
        email = normalize_email(email)
        self._reserve(email, requester)
        user = self.accounts.store.user_by_email(email)
        encoded = self.store.password_hash(user.id) if user and user.status == "active" else None
        if not verify_password(password, encoded) or user is None or encoded is None:
            raise InvalidPasswordLogin(
                "邮箱或密码不正确。请检查输入，或使用验证码登录 / 重设密码。"
            )
        token = secrets.token_urlsafe(32)
        now = self.accounts.clock()
        if not self.store.open_session(
            user.id,
            encoded,
            self.accounts._token_hash(token),
            now.isoformat(),
            (now + SESSION_TTL).isoformat(),
        ):
            raise InvalidPasswordLogin("账号状态已改变，请重新登录。")
        return token, self.accounts.store.user_by_id(user.id) or user

    def request_signup(self, email: str, password: str, *, requester: str | None) -> None:
        email = normalize_email(email)
        self._reserve(email, requester)
        if not self.accounts.self_signup:
            raise SignupUnavailable("注册暂时关闭，请稍后再试。")
        if self.accounts.store.user_by_email(email):
            raise AccountError("该邮箱已有账号，请登录或使用找回密码。")
        encoded = hash_password(password)
        self.accounts.request_code(email, requester=requester, signup_password_hash=encoded)

    def send_code(self, email: str, purpose: str, *, requester: str | None) -> None:
        """Only verified existing accounts receive reset/deletion codes."""
        email = normalize_email(email)
        self._reserve(email, requester)
        mailer = self.accounts.mailer
        if mailer is None:
            raise MailUnavailable("邮件服务暂不可用，请稍后再试。")
        user = self.accounts.store.user_by_email(email)
        if user is None or user.status == "disabled":
            return
        code, code_id = self.accounts._new_code(email, requester, purpose=purpose)
        try:
            minutes = int(CODE_TTL.total_seconds() // 60)
            if hasattr(mailer, "send_account_code"):
                mailer.send_account_code(email, code, minutes=minutes, purpose=purpose)
            else:
                # Existing local capture mailers implement the original narrow port.
                mailer.send_login_code(email, code, minutes=minutes)
        except Exception as error:  # noqa: BLE001 - never expose mail/credential details
            self.accounts.store.delete_code(code_id)
            raise MailUnavailable("验证码邮件发送失败，请稍后再试。") from error

    def verified_code(self, email: str, code: str, purpose: str) -> tuple[User, LoginCode]:
        email = normalize_email(email)
        user = self.accounts.store.user_by_email(email)
        pending = self.accounts.store.open_code(email, self.accounts.clock().isoformat())
        invalid = LoginCodeInvalid("验证码无效或已过期。")
        if user is None or user.status == "disabled" or pending is None:
            raise invalid
        if pending.purpose != purpose or pending.attempts >= MAX_CODE_ATTEMPTS:
            raise invalid
        if not hmac.compare_digest(
            pending.code_hash, self.accounts._keyed(f"code:{email}:{code.strip()}")
        ):
            self.accounts.store.record_failed_attempt(pending.id)
            raise invalid
        return user, pending

    def reset_password(self, email: str, code: str, password: str) -> None:
        user, pending = self.verified_code(email, code, "password_reset")
        encoded = hash_password(password)
        if not self.store.set_password(
            user.id, pending.id, encoded, self.accounts.clock().isoformat()
        ):
            raise LoginCodeInvalid("验证码已使用或账号状态已改变。")

    def profile(self, user_id: int) -> dict:
        result = self.store.profile(user_id)
        if result is None:
            raise InvalidPasswordLogin("请重新登录。")
        return result

    def update_name(self, user_id: int, name: str) -> dict:
        name = name.strip()
        if len(name) > 60 or any(ord(char) < 32 for char in name):
            raise AccountError("昵称最多 60 个字符，不能包含控制字符。")
        self.store.update_name(user_id, name or None)
        return self.profile(user_id)
