"""Hosted guest preview: the explicit public read-only surface (ADR 0001 游客预览).

Guests get a narrow projection of public catalog content — home rails, metadata
search, episode previews and admin-published samples. Personal data, locked
transcripts and every write stay behind the session gate.
"""

from podcast_news_lab.public_view.access import is_public_read
from podcast_news_lab.public_view.api import create_public_router
from podcast_news_lab.public_view.service import PublicViewService
from podcast_news_lab.public_view.store import PublicViewStore

__all__ = [
    "PublicViewService",
    "PublicViewStore",
    "create_public_router",
    "is_public_read",
]
