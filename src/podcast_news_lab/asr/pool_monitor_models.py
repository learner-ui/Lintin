"""Read-only, explicitly selected ASR pool fields safe for the admin browser."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, Field

Amount = Annotated[float, Field(ge=0, allow_inf_nan=False)]
Count = Annotated[int, Field(ge=0)]
Label = Annotated[str, Field(max_length=160)]


class PoolHealth(BaseModel):
    status: Literal["ok"]
    total_accounts: Count
    ready_accounts: Count
    total_remaining_credits_usd: Amount
    total_remaining_duration_u35_pro_display: Label


class PoolAccount(BaseModel):
    id: int
    label: Label
    provider: Literal["assemblyai", "elevenlabs"]
    quota_unit: Literal["usd", "credits"]
    enabled: bool
    status: Literal["ready", "disabled", "cooldown", "exhausted", "auth_error"]
    remaining_credits_usd: Amount
    remaining_duration_display: Label
    used_seconds: Amount
    in_flight_count: Count
    completed_jobs_count: Count
    failed_jobs_count: Count
    last_success_at: datetime | None = None
    cooldown_until: datetime | None = None


class PoolJob(BaseModel):
    transcript_id: Label
    account_id: int
    account_label: Label
    provider: Literal["assemblyai", "elevenlabs"]
    quota_unit: Literal["usd", "credits"]
    status: Literal["queued", "processing", "completed", "error", "failed", "submitted"]
    audio_duration_seconds: Amount | None = None
    billed_credits_usd: Amount
    created_at: datetime
    updated_at: datetime


class PoolSnapshot(BaseModel):
    configured: bool
    checked_at: datetime
    health: PoolHealth | None = None
    accounts: list[PoolAccount] = Field(default_factory=list)
    jobs: list[PoolJob] = Field(default_factory=list)
