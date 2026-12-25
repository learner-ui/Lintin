"""Email-code login, sessions and self signup for the hosted mode (ADR 0001)."""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
import sqlite3
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path

from podcast_news_lab.accounts.mailer import Mailer
from podcast_news_lab.accounts.store import (
    AccountStore,
    CodeRateLimited,
    EmailAlreadyRegistered,
    SignupBudgetExhausted,
    User,
)

CODE_TTL = timedelta(minutes=10)
SESSION_TTL = timedelta(days=30)
SESSION_REFRESH = timedelta(days=1)
MAX_CODE_ATTEMPTS = 5
RESEND_INTERVAL = timedelta(seconds=60)
CODE_WINDOW = timedelta(hours=1)
MAX_CODES_PER_EMAIL = 5
MAX_CODES_PER_REQUESTER = 20
ROLES = {"admin", "member"}
EMAIL_PATTERN = re.compile(r"[^@\s]+@[^@\s]+\.[^@\s]+")

# Self-signup welcome grant default (ADR 0001 游客预览): self-registered members only.
# The lazy ``INITIAL_GRANT = 100`` path in credits_store keeps serving legacy and
# invited accounts and is deliberately not touched by the new flow.
SIGNUP_INITIAL_CREDITS = 200
SIGNUP_DAILY_CODE_CAP = 100
SIGNUP_DAILY_ACCOUNT_CAP = 50


class AccountError(Exception):
    status_code = 400

    def __init__(self, detail: str) -> None:
        self.detail = detail
        super().__init__(detail)


class InvalidEmail(AccountError):
    pass


class LoginCodeInvalid(AccountError):
    pass


class LoginRateLimited(AccountError):
    status_code = 429


class MailUnavailable(AccountError):
    status_code = 503


class SignupUnavailable(AccountError):
    """Self signup is off, or the day's signup budget is spent (the code stays valid)."""

    status_code = 429


def normalize_email(value: str) -> str:
    email = value.strip().lower()
    if len(email) > 254 or EMAIL_PATTERN.fullmatch(email) is None:
        raise InvalidEmail("请输入有效的邮箱地址。")
    return email


def load_or_create_secret(path: Path) -> bytes:
    """Server-side key for login-code and requester hashes; never leaves the data root."""

    if path.is_file():
        return bytes.fromhex(path.read_text(encoding="utf-8").strip())
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    value = secrets.token_bytes(32)
    path.write_text(value.hex() + "\n", encoding="utf-8")
    path.chmod(0o600)
    return value


def _iso(value: datetime) -> str:
    return value.isoformat()


class AccountService:
    def __init__(
        self,
        store: AccountStore,
        *,
        secret: bytes,
        mailer: Mailer | None,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
        self_signup: bool = False,
        signup_initial_credits: int = SIGNUP_INITIAL_CREDITS,
        signup_daily_code_cap: int = SIGNUP_DAILY_CODE_CAP,
        signup_daily_account_cap: int = SIGNUP_DAILY_ACCOUNT_CAP,
    ) -> None:
        self.store = store
        self.secret = secret
        self.mailer = mailer
        self.clock = clock
        self.self_signup = self_signup
        self.signup_initial_credits = signup_initial_credits
        self.signup_daily_code_cap = signup_daily_code_cap
        self.signup_daily_account_cap = signup_daily_account_cap

    def _keyed(self, value: str) -> str:
        return hmac.new(self.secret, value.encode(), hashlib.sha256).hexdigest()

    @staticmethod
    def _token_hash(token: str) -> str:
        return hashlib.sha256(token.encode()).hexdigest()

    def _new_code(
        self, email: str, requester: str | None, *, purpose: str, password_hash: str | None = None
    ) -> tuple[str, int]:
        now = self.clock()
        requester_hash = self._keyed(f"requester:{requester}") if requester else None
        code = f"{secrets.randbelow(1_000_000):06d}"
        try:
            code_id = self.store.add_code(
                email=email,
                code_hash=self._keyed(f"code:{email}:{code}"),
                password_hash=password_hash,
                requester_hash=requester_hash,
                created_at=_iso(now),
                expires_at=_iso(now + CODE_TTL),
                purpose=purpose,
                limits={
                    "since": _iso(now - CODE_WINDOW),
                    "cooldown": _iso(now - RESEND_INTERVAL),
                    "day_start": _iso(now.replace(hour=0, minute=0, second=0, microsecond=0)),
                    "email_cap": MAX_CODES_PER_EMAIL,
                    "requester_cap": MAX_CODES_PER_REQUESTER,
                    "signup_cap": self.signup_daily_code_cap,
                },
            )
        except CodeRateLimited as error:
            raise LoginRateLimited("请求过于频繁，请稍后再试。") from error
        return code, code_id

    def request_code(
        self, email: str, *, requester: str | None, signup_password_hash: str | None = None
    ) -> None:
        """Send a code; the response never reveals invitation or registration state."""

        email = normalize_email(email)
        if self.mailer is None:
            raise MailUnavailable("邮件服务尚未配置，暂时无法发送验证码。")
        user = self.store.user_by_email(email)
        if signup_password_hash and user is not None:
            raise AccountError("该邮箱已有账号，请登录或使用找回密码。")
        if user is not None and user.status == "disabled":
            return
        purpose = "login" if user is not None else "signup"
        if purpose == "signup" and not self.self_signup:
            # Invite-only deployments stay silent for unknown addresses.
            return
        code, code_id = self._new_code(
            email, requester, purpose=purpose, password_hash=signup_password_hash
        )
        try:
            self.mailer.send_login_code(email, code, minutes=int(CODE_TTL.total_seconds() // 60))
        except Exception as error:  # noqa: BLE001 - delivery failures map to one HTTP error
            self.store.delete_code(code_id)
            raise MailUnavailable("验证码邮件发送失败，请稍后再试。") from error

    def issue_code(self, email: str) -> str:
        """Administrator terminal path when mail is not configured; prints, never logs."""

        email = normalize_email(email)
        user = self.store.user_by_email(email)
        if user is None or user.status == "disabled":
            raise LoginCodeInvalid("该邮箱没有可用的邀请。")
        code, _ = self._new_code(email, None, purpose="login")
        return code

    def verify_code(self, email: str, code: str) -> tuple[str, User]:
        email = normalize_email(email)
        invalid = LoginCodeInvalid("验证码无效或已过期。")
        user = self.store.user_by_email(email)
        now = self.clock()
        pending = self.store.open_code(email, _iso(now))
        if user is not None and user.status == "disabled":
            raise invalid
        if pending is None:
            raise invalid
        if pending.purpose not in {"login", "signup"}:
            raise invalid
        if user is None and pending.purpose != "signup":
            raise invalid
        if pending.attempts >= MAX_CODE_ATTEMPTS:
            raise invalid
        if not hmac.compare_digest(self._keyed(f"code:{email}:{code.strip()}"), pending.code_hash):
            self.store.record_failed_attempt(pending.id)
            raise invalid
        token = secrets.token_urlsafe(32)
        if pending.purpose == "signup" and user is None:
            if not self.self_signup:
                raise SignupUnavailable("注册暂时关闭，请稍后再试。")
            return token, self._register(email=email, code_id=pending.id, token=token, now=now)
        if not self.store.consume_code_and_open_session(
            code_id=pending.id,
            user_id=user.id,
            token_hash=self._token_hash(token),
            now=_iso(now),
            expires_at=_iso(now + SESSION_TTL),
        ):
            raise invalid
        return token, self.store.user_by_id(user.id) or user

    def _register(self, *, email: str, code_id: int, token: str, now: datetime) -> User:
        """Create the member account, its session and the one-time 200-credit grant atomically."""

        grant_title = f"注册礼包（{self.signup_initial_credits}积分）"
        try:
            user = self.store.register_and_open_session(
                code_id=code_id,
                email=email,
                token_hash=self._token_hash(token),
                now=_iso(now),
                expires_at=_iso(now + SESSION_TTL),
                day_start=now.strftime("%Y-%m-%d"),
                daily_account_cap=self.signup_daily_account_cap,
                initial_credits=self.signup_initial_credits,
                grant_title=grant_title,
                welcome_identity=self._keyed(f"welcome:{email}"),
            )
        except SignupBudgetExhausted as error:
            # The code was not consumed: the visitor can register the next day.
            raise SignupUnavailable("今日注册名额已满，请明天再试。") from error
        except EmailAlreadyRegistered as error:
            raise LoginCodeInvalid("该邮箱刚刚完成注册，请直接登录。") from error
        except sqlite3.IntegrityError as error:
            raise LoginCodeInvalid("注册请求冲突，请重新获取验证码。") from error
        return user

    def session_user(self, token: str | None) -> User | None:
        if not token:
            return None
        now = self.clock()
        token_hash = self._token_hash(token)
        resolved = self.store.session_with_user(token_hash, _iso(now))
        if resolved is None:
            return None
        session, user = resolved
        if user.status == "disabled":
            return None
        if datetime.fromisoformat(session.last_seen_at) < now - SESSION_REFRESH:
            self.store.extend_session(token_hash, now=_iso(now), expires_at=_iso(now + SESSION_TTL))
        return user

    def logout(self, token: str | None) -> None:
        if token:
            self.store.revoke_session(self._token_hash(token), _iso(self.clock()))

    def invite(self, email: str, *, role: str = "member") -> User:
        if role not in ROLES:
            raise AccountError("Unknown role")
        return self.store.upsert_invite(normalize_email(email), role, _iso(self.clock()))

    def disable(self, email: str) -> bool:
        return self.store.disable(normalize_email(email), _iso(self.clock()))

    def users(self) -> list[User]:
        return self.store.list_users()
