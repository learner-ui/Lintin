"""Explicit account-management DTOs; credentials and private content stay excluded."""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

UserStatus = Literal["active", "invited", "disabled"]
UserRole = Literal["admin", "member"]
SignupSource = Literal["legacy", "admin_invite", "self_signup"]
UserSort = Literal["created", "credits", "usage"]
AdminAction = Literal["credits", "disable", "restore", "revoke_sessions", "role"]


class AdminUserError(Exception):
    def __init__(self, message: str, status_code: int = 409) -> None:
        super().__init__(message)
        self.status_code = status_code


class AdminUser(BaseModel):
    id: int
    email: str
    display_name: str | None
    role: UserRole
    status: UserStatus
    signup_source: SignupSource
    created_at: str
    last_login_at: str | None
    has_password: bool
    balance: int
    balance_initialized: bool
    sessions: int
    jobs_24h: int
    failed_jobs_24h: int
    ai_runs_24h: int
    debited_24h: int
    is_self: bool
    can_disable: bool
    can_restore: bool
    can_change_role: bool
    can_revoke_sessions: bool


class AdminUserSummary(BaseModel):
    total: int
    active: int
    disabled: int
    invited: int
    active_admins: int
    registered_24h: int


class AdminUserPage(BaseModel):
    users: list[AdminUser]
    total: int
    page: int
    page_size: int
    summary: AdminUserSummary


class AdminCreditEntry(BaseModel):
    id: int
    amount: int
    action_type: str
    balance_after: int
    created_at: str


class AdminAuditEntry(BaseModel):
    id: int
    actor_user_id: int | None
    action: str
    reason: str
    before: dict[str, int | str]
    after: dict[str, int | str]
    created_at: str


class AdminUserDetail(BaseModel):
    user: AdminUser
    credits: list[AdminCreditEntry]
    audit: list[AdminAuditEntry]


class AdminActionBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: UUID
    action: AdminAction
    reason: str = Field(min_length=1, max_length=200)
    mode: Literal["add", "deduct", "set"] | None = None
    amount: int | None = Field(default=None, ge=0, le=1_000_000, strict=True)
    expected_balance: int | None = Field(default=None, ge=0, strict=True)
    expected_created_at: str | None = Field(default=None, min_length=1, max_length=64)
    expected_status: UserStatus | None = None
    expected_role: UserRole | None = None
    role: UserRole | None = None


class AdminActionResult(BaseModel):
    user_id: int
    action: str
    previous: int
    balance: int
    status: UserStatus
    role: UserRole
    changed: bool
    replayed: bool = False
