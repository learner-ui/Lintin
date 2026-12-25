"""Library application services and HTTP boundaries."""

from podcast_news_lab.library.apple_catalog_api import create_apple_catalog_router
from podcast_news_lab.library.apple_catalog_service import AppleCatalogService
from podcast_news_lab.library.apple_search_api import create_apple_search_router
from podcast_news_lab.library.apple_search_service import AppleSearchService
from podcast_news_lab.library.clip_api import create_clip_router
from podcast_news_lab.library.clip_service import (
    ClipBadRequest,
    ClipCreationFailed,
    ClipError,
    ClipNotFound,
    ClipService,
    ClipUnavailable,
    ClipUnprocessable,
)
from podcast_news_lab.library.highlight_api import create_highlight_router
from podcast_news_lab.library.highlight_service import (
    HighlightBadRequest,
    HighlightNotFound,
    HighlightService,
)
from podcast_news_lab.library.list_api import create_list_router
from podcast_news_lab.library.list_service import (
    ListBadRequest,
    ListConflict,
    ListNotFound,
    ListResourceNotFound,
    ListService,
)
from podcast_news_lab.library.podcast_api import create_podcast_router
from podcast_news_lab.library.podcast_catalog_api import create_podcast_catalog_router
from podcast_news_lab.library.podcast_catalog_service import (
    PodcastCatalogNotFound,
    PodcastCatalogService,
    PodcastImportBadRequest,
)
from podcast_news_lab.library.podcast_service import PodcastNotFound, PodcastService

__all__ = [
    "HighlightBadRequest",
    "HighlightNotFound",
    "HighlightService",
    "create_highlight_router",
    "ClipError",
    "ClipBadRequest",
    "ClipNotFound",
    "ClipUnprocessable",
    "ClipUnavailable",
    "ClipCreationFailed",
    "ClipService",
    "create_clip_router",
    "AppleCatalogService",
    "create_apple_catalog_router",
    "AppleSearchService",
    "create_apple_search_router",
    "PodcastNotFound",
    "PodcastService",
    "create_podcast_router",
    "PodcastCatalogService",
    "PodcastCatalogNotFound",
    "PodcastImportBadRequest",
    "create_podcast_catalog_router",
    "ListBadRequest",
    "ListConflict",
    "ListNotFound",
    "ListResourceNotFound",
    "ListService",
    "create_list_router",
]
