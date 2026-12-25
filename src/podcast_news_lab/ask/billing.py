"""Credit charging around Ask answers (ADR 0001 §7): charge first, refund if no answer."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.accounts.credits_service import CreditsService, QuestionReceipt
from podcast_news_lab.api.schemas import AskRequest
from podcast_news_lab.ask.guide import OUT_OF_SCOPE_MODE
from podcast_news_lab.ask.service import AskService


class EpisodeLocked(PermissionError):
    """Episode chat about a processed episode the asker has not unlocked (ADR 0001 §7)."""


class BilledAskService:
    def __init__(
        self,
        service: AskService,
        credits: CreditsService | None = None,
        episode_locked: Callable[[int], bool] | None = None,
    ) -> None:
        self.service = service
        self.credits = credits
        self.episode_locked = episode_locked

    def charge(self, request: AskRequest) -> QuestionReceipt | None:
        """Charge before answering so an empty balance fails before any model call."""
        if (
            request.episode_id is not None
            and self.episode_locked is not None
            and self.episode_locked(request.episode_id)
        ):
            raise EpisodeLocked("这期节目已有人处理完成，解锁后才能提问。")
        if self.credits is None:
            return None
        return self.credits.charge_question(
            current_user_id(), episode_id=request.episode_id, question=request.question
        )

    def answer_charged(
        self,
        request: AskRequest,
        receipt: QuestionReceipt | None,
        *,
        emit: Callable[..., Any] | None = None,
    ) -> Any:
        try:
            if emit is None:
                result = self.service.answer(request)
            else:
                result = self.service.answer(request, emit=emit)
        except Exception:
            if self.credits is not None and receipt is not None:
                self.credits.refund_question(receipt)
            raise
        # A question outside the podcast guide's scope is declined and not charged.
        declined = isinstance(result, dict) and result.get("mode") == OUT_OF_SCOPE_MODE
        if declined and self.credits is not None and receipt is not None:
            self.credits.refund_question(receipt)
        return result

    def answer(self, request: AskRequest) -> Any:
        return self.answer_charged(request, self.charge(request))
