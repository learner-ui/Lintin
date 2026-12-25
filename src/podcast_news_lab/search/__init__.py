"""Podcast corpus discovery and evidence retrieval."""

from podcast_news_lab.search.api import create_search_router
from podcast_news_lab.search.legacy_api import create_legacy_search_router
from podcast_news_lab.search.legacy_service import LegacySearchService
from podcast_news_lab.search.public_corpus_api import create_public_corpus_router

__all__ = [
    "LegacySearchService",
    "create_legacy_search_router",
    "create_public_corpus_router",
    "create_search_router",
]
