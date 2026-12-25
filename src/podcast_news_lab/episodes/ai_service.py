"""Application service for episode AI task dispatch."""

from __future__ import annotations

from typing import Any

from podcast_news_lab.episodes.cleanup_service import EpisodeCleanupService
from podcast_news_lab.episodes.knowledge_service import EpisodeKnowledgeService
from podcast_news_lab.episodes.review_service import EpisodeReviewService


class EpisodeAIService:
    """Dispatch one episode AI task to its task-specific application service."""

    def __init__(
        self,
        *,
        knowledge: EpisodeKnowledgeService,
        review: EpisodeReviewService,
        cleanup: EpisodeCleanupService,
    ) -> None:
        self.knowledge = knowledge
        self.review = review
        self.cleanup = cleanup

    def generate(
        self,
        episode_id: int,
        *,
        task: str,
        provider_id: int | None,
    ) -> dict[str, Any]:
        if task == "cleanup":
            return self.cleanup.generate(episode_id, provider_id=provider_id)
        if task == "knowledge":
            return self.knowledge.generate(episode_id, provider_id=provider_id)
        if task == "review":
            return self.review.generate(episode_id, provider_id=provider_id)
        raise ValueError(f"Unsupported episode AI task: {task}")
