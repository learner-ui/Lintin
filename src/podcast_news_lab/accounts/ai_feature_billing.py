"""Per-use AI feature charging in hosted mode (ADR 0001 §7): charge first, refund on failure."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.accounts.credits_service import CreditsService


class AIFeatureMeter:
    """Charges one use for the acting user and returns how to refund it.

    Services whose model call can finish in the background take this as a plain callable,
    so they refund from wherever the work fails without depending on accounts.
    """

    def __init__(self, credits: CreditsService, *, feature: str, title: str) -> None:
        self._credits = credits
        self._feature = feature
        self._title = title

    def __call__(self) -> Callable[[], None]:
        receipt = self._credits.charge_ai_feature(
            current_user_id(), feature=self._feature, title=self._title
        )
        return lambda: self._credits.refund_ai_feature(receipt)


class BilledAIFeature:
    """Charges one service method per call; every other attribute passes through unchanged."""

    def __init__(self, service: Any, *, method: str, meter: AIFeatureMeter) -> None:
        self._service = service
        self._method = method
        self._meter = meter

    def __getattr__(self, name: str) -> Any:
        attribute = getattr(self._service, name)
        return self._billed(attribute) if name == self._method else attribute

    def _billed(self, call: Callable[..., Any]) -> Callable[..., Any]:
        def billed(*args: Any, **kwargs: Any) -> Any:
            refund = self._meter()
            try:
                return call(*args, **kwargs)
            except BaseException:
                refund()
                raise

        return billed
