"""Credit pricing rules (ADR 0001 §7, user decisions 2026-10-27).

- Processing an episode costs its duration price once, by whoever starts the transcription.
  Joining a run that is already in progress, or re-sending the same request, costs nothing.
  If the transcription fails, the charge is refunded once, whenever the failure is seen.
- An episode someone else processed is unlocked for 3 credits; 1 of them goes back to the
  first processor, never more in total than that processor paid for the episode. An episode
  processed before accounts existed has no processing record and belongs to the owner (user 1).
- Episode Chat costs 1 credit per question and Library Ask 2; a failed answer is refunded.
- Translating an episode, an AI clip range and a clip summary cost 1 credit each, refunded
  if the work fails (user decisions 2026-10-29).

Ledger references tie every entry to its subject so refunds and rebates stay idempotent:
  episode:<id>:asr:<confirmation>   processing charge (and its refund)
  episode:<id>:unlock                an unlock by the entry's user
  episode:<id>:rebate:<unlocker>     a rebate paid to the first processor
  ai:<feature>:<uuid>                one per-use AI feature request (and its refund)
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Any

from podcast_news_lab.accounts.actor import LOCAL_OWNER
from podcast_news_lab.accounts.credits_store import CreditsStore

UNLOCK_COST = 3
UNLOCK_REBATE = 1
FAILED_RUN_STATUSES = frozenset({"FAILED", "STOPPED"})
QUESTION_COST = {"episode": 1, "library": 2}
AI_FEATURE_COST = 1


class EpisodeNotProcessed(LookupError):
    """There is nothing to unlock until someone has processed the episode."""


@dataclass(frozen=True)
class QuestionReceipt:
    user_id: int
    amount: int
    reference: str


def _processing_reference(episode_id: int, confirmation_id: str) -> str:
    return f"episode:{episode_id}:asr:{confirmation_id}"


class CreditsService:
    def __init__(self, store: CreditsStore) -> None:
        self.store = store

    # Processing -------------------------------------------------------------------------

    def charge_processing(
        self,
        user_id: int,
        *,
        episode_id: int,
        title: str,
        duration_seconds: float | None,
        confirmation_id: str,
    ) -> int:
        estimate = self.store.estimate_cost(duration_seconds)
        amount = int(estimate["required_credits"])
        self.store.deduct(
            user_id,
            amount=amount,
            action_type="transcribe_process",
            title=f"单集处理: {title} ({estimate['duration_minutes']}分钟)",
            reference_id=_processing_reference(episode_id, confirmation_id),
        )
        return amount

    def refund_processing(
        self, user_id: int, *, episode_id: int, confirmation_id: str, amount: int, title: str
    ) -> bool:
        reference = _processing_reference(episode_id, confirmation_id)
        refunded = self.store.refund(user_id, amount=amount, title=title, reference_id=reference)
        return refunded is not None

    def paid_processing(self, user_id: int, episode_id: int) -> bool:
        """This user's charge for the episode still stands; a run that failed is refunded first,
        so a refund and a free retry never both happen."""
        self.settle(episode_id=episode_id, user_id=user_id)
        return bool(self._open_charges(episode_id=episode_id, user_id=user_id))

    def _open_charges(self, *, episode_id: int | None = None, user_id: int | None = None):
        like = f"episode:{episode_id}:asr:%" if episode_id is not None else "episode:%:asr:%"
        charges = self.store.entries(
            action_type="transcribe_process", reference_like=like, user_id=user_id
        )
        refunded = {
            row["reference_id"]
            for row in self.store.entries(
                action_type="manual_adjustment", reference_like=like, user_id=user_id
            )
        }
        return [row for row in charges if row["reference_id"] not in refunded]

    def settle(self, *, episode_id: int | None = None, user_id: int | None = None) -> int:
        """Refund processing charges whose transcription ended without a result."""
        charges = self._open_charges(episode_id=episode_id, user_id=user_id)
        statuses = self.store.run_statuses(
            [str(row["reference_id"]).rsplit(":asr:", 1)[1] for row in charges]
        )
        refunded = 0
        for row in charges:
            confirmation = str(row["reference_id"]).rsplit(":asr:", 1)[1]
            if statuses.get(confirmation) in FAILED_RUN_STATUSES and self.store.refund(
                int(row["user_id"]),
                amount=-int(row["amount"]),
                title="单集处理失败",
                reference_id=str(row["reference_id"]),
            ):
                refunded += 1
        return refunded

    # Access and unlocking ------------------------------------------------------------------

    def _paid_processing(self, episode_id: int) -> list[dict[str, Any]]:
        return self._open_charges(episode_id=episode_id)

    def has_access(self, user_id: int, episode_id: int) -> bool:
        if any(int(row["user_id"]) == user_id for row in self._paid_processing(episode_id)):
            return True
        if self.store.entries(
            action_type="read_unlock", reference_like=f"episode:{episode_id}:unlock",
            user_id=user_id,
        ):  # fmt: skip
            return True
        if self.store.processed_by(user_id, episode_id):
            return True
        # Episodes processed before accounts existed carry no processing record. They were
        # processed by the owner (user 1), who also holds all earlier personal data (049).
        return user_id == LOCAL_OWNER.user_id and not self.store.processing_attributed(episode_id)

    def unlock(self, user_id: int, episode_id: int, *, processed: bool) -> dict[str, Any]:
        """Charge the unlock price once and pay the first processor's capped rebate."""
        if self.has_access(user_id, episode_id):
            return {"unlocked": True, "charged": 0, "credits": self.store.get_or_create(user_id)}
        if not processed:
            raise EpisodeNotProcessed("This episode has not been processed yet")
        credits = self.store.apply(
            user_id,
            amount=-UNLOCK_COST,
            action_type="read_unlock",
            title=f"解锁已处理单集 #{episode_id}",
            reference_id=f"episode:{episode_id}:unlock",
        )
        paid = self._paid_processing(episode_id)
        if paid:
            processor = int(paid[0]["user_id"])
            cap = sum(-int(row["amount"]) for row in paid if int(row["user_id"]) == processor)
            given = sum(
                int(row["amount"])
                for row in self.store.entries(
                    action_type="first_publisher_rebate",
                    reference_like=f"episode:{episode_id}:rebate:%",
                    user_id=processor,
                )
            )
            rebate = min(UNLOCK_REBATE, max(0, cap - given))
            if rebate and processor != user_id:
                self.store.apply(
                    processor,
                    amount=rebate,
                    action_type="first_publisher_rebate",
                    title=f"首发处理返还：单集 #{episode_id} 被解锁",
                    reference_id=f"episode:{episode_id}:rebate:{user_id}",
                    once=True,
                )
        return {"unlocked": True, "charged": UNLOCK_COST, "credits": credits}

    # Questions ------------------------------------------------------------------------------

    def charge_question(
        self, user_id: int, *, episode_id: int | None, question: str
    ) -> QuestionReceipt:
        scope = "episode" if episode_id is not None else "library"
        amount = QUESTION_COST[scope]
        reference = f"ask:{uuid.uuid4().hex}"
        title = (
            f"单集问答: {question[:30]}" if scope == "episode" else f"跨播客问答: {question[:30]}"
        )
        self.store.deduct(
            user_id, amount=amount, action_type="ask_question", title=title, reference_id=reference
        )
        return QuestionReceipt(user_id=user_id, amount=amount, reference=reference)

    def refund_question(self, receipt: QuestionReceipt) -> None:
        self.store.refund(
            receipt.user_id,
            amount=receipt.amount,
            title="提问未完成",
            reference_id=receipt.reference,
        )

    # Administration -----------------------------------------------------------------------

    def adjust(
        self,
        user_id: int,
        *,
        add: int | None = None,
        set_to: int | None = None,
        reason: str = "管理员调整",
    ) -> tuple[int, int]:
        """Grant (``add``) or set a balance; every change is a manual_adjustment entry."""
        if (add is None) == (set_to is None):
            raise ValueError("Give add or set_to")
        return self.store.adjust_balance(user_id, add=add, set_to=set_to, reason=reason)

    # Per-use AI features ------------------------------------------------------------------

    def charge_ai_feature(self, user_id: int, *, feature: str, title: str) -> QuestionReceipt:
        """Charge before the model runs so an empty balance fails first."""
        reference = f"ai:{feature}:{uuid.uuid4().hex}"
        self.store.deduct(
            user_id,
            amount=AI_FEATURE_COST,
            action_type="ai_feature_use",
            title=title,
            reference_id=reference,
        )
        return QuestionReceipt(user_id=user_id, amount=AI_FEATURE_COST, reference=reference)

    def refund_ai_feature(self, receipt: QuestionReceipt) -> None:
        self.store.refund(
            receipt.user_id,
            amount=receipt.amount,
            title="AI 功能未完成",
            reference_id=receipt.reference,
        )
