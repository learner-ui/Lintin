"""Request schemas for legacy routes while domains move to dedicated routers."""

from __future__ import annotations

from uuid import UUID

from pydantic import BaseModel, Field, SecretStr, StrictBool


class StateUpdate(BaseModel):
    starred: bool | None = None
    completed: bool | None = None
    is_read: bool | None = None
    in_library: bool | None = None
    queued: bool | None = None
    queue_action: str | None = Field(default=None, pattern="^(next|end)$")
    list_name: str | None = None
    play_position_seconds: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    played: bool | None = None
    expected_playback_revision: int | None = Field(default=None, ge=0)
    playback_write_id: str | None = Field(default=None, min_length=1, max_length=100)
    playback_finished: bool | None = None
    queue_after_episode_id: int | None = Field(default=None, gt=0)
    expected_account_scope: str | None = Field(default=None, max_length=100)


class PodcastStateUpdate(BaseModel):
    starred: bool | None = None
    notifications_enabled: bool | None = None
    following: bool | None = None


class HighlightCreate(BaseModel):
    episode_id: int
    start_seconds: float | None = Field(default=None, ge=0)
    end_seconds: float | None = Field(default=None, ge=0)
    selected_text: str = Field(min_length=1, max_length=5000)
    note: str | None = Field(default=None, max_length=5000)


class ClipAutoSummary(BaseModel):
    confirmed: StrictBool
    provider_id: int = Field(gt=0)
    request_id: UUID


class ClipCreate(BaseModel):
    episode_id: int
    start_seconds: float = Field(ge=0)
    end_seconds: float = Field(gt=0)
    title: str = Field(min_length=1, max_length=200)
    auto_summary: ClipAutoSummary | None = None


class YouTubeBrowserMetadata(BaseModel):
    """One video's YouTube oEmbed fields, read by a browser that can reach YouTube."""

    title: str = Field(min_length=1, max_length=500)
    author_name: str | None = Field(default=None, max_length=300)
    author_url: str | None = Field(default=None, max_length=500)
    thumbnail_url: str | None = Field(default=None, max_length=500)


class ImportRequest(BaseModel):
    url: str = Field(min_length=8, max_length=2000)
    limit: int = Field(default=20, ge=1, le=100)
    podcast_id: int | None = Field(default=None, ge=1)
    visibility: str = Field(default="private", pattern="^(private|public)$")
    youtube: YouTubeBrowserMetadata | None = None


class ProcessRequest(BaseModel):
    mode: str = Field(default="faithful", pattern="^(draft|faithful)$")
    include_ai: bool = False
    provider_id: int | None = Field(default=None, ge=1)
    asr_profile_id: int = Field(ge=1)
    confirm_asr: bool
    confirmation_id: str = Field(min_length=8, max_length=128)


class ProcessAIRequest(BaseModel):
    provider_id: int = Field(ge=1)


class AskContextMessage(BaseModel):
    role: str = Field(pattern="^(user|assistant)$")
    content: str = Field(min_length=1, max_length=1200)


class AskRequest(BaseModel):
    question: str = Field(min_length=2, max_length=500)
    episode_id: int | None = None
    limit: int = Field(default=8, ge=1, le=20)
    provider_id: int | None = Field(default=None, ge=1)
    context: list[AskContextMessage] = Field(default_factory=list, max_length=8)


class AISettingsUpdate(BaseModel):
    provider_name: str = Field(min_length=1, max_length=80)
    base_url: str = Field(min_length=8, max_length=500)
    api_mode: str = Field(pattern="^(auto|responses|chat_completions)$")
    model: str = Field(default="", max_length=200)
    reasoning_effort: str = Field(
        default="default",
        pattern="^(default|none|minimal|low|medium|high|xhigh|max)$",
    )
    enabled: bool = False
    api_key: str | None = Field(default=None, max_length=10000)
    clear_api_key: bool = False


class AIProviderCreate(AISettingsUpdate):
    is_active: bool = False


class AIProviderKeyCreate(BaseModel):
    label: str = Field(min_length=1, max_length=40)
    api_key: SecretStr = Field(min_length=1, max_length=10000)


class AIProviderKeyUpdate(BaseModel):
    enabled: StrictBool


class AIModelListDraft(BaseModel):
    provider_id: int | None = None
    base_url: str = Field(min_length=8, max_length=500)
    api_key: str | None = Field(default=None, max_length=10000)


class AIEpisodeRequest(BaseModel):
    task: str = Field(pattern="^(knowledge|review|cleanup)$")
    provider_id: int | None = Field(default=None, ge=1)


class SummaryPreviewRequest(BaseModel):
    provider_id: int | None = Field(default=None, ge=1)
    summary_profile: str | None = Field(
        default=None,
        pattern="^(legacy_v6|topic_route_v1)$",
    )
    summary_mode: str | None = Field(
        default=None,
        pattern="^(feature_lead|daily_digest|single_thesis|narrative_history|english_interview)$",
    )


class EpisodeTranslationRequest(BaseModel):
    language_code: str = Field(pattern="^(en|zh-Hans|zh-Hant|ja|ko)$")
    provider_id: int | None = Field(default=None, ge=1)


class ListCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=500)
    kind: str | None = Field(default=None, pattern="^(episodes|podcasts|clips)$")
    icon: str = Field(default="list-music", min_length=1, max_length=40, pattern="^[a-z0-9-]+$")


class ListUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=500)
    icon: str | None = Field(default=None, min_length=1, max_length=40, pattern="^[a-z0-9-]+$")
