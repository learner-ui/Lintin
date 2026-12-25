"""Ask application service and HTTP boundary."""

from podcast_news_lab.ask.api import create_ask_router
from podcast_news_lab.ask.legacy_citations import LegacyCitationService
from podcast_news_lab.ask.projection import (
    grounded_extractive_answer,
    retrieval_candidate_citation,
)
from podcast_news_lab.ask.service import AskService

__all__ = [
    "AskService",
    "create_ask_router",
    "LegacyCitationService",
    "grounded_extractive_answer",
    "retrieval_candidate_citation",
]
