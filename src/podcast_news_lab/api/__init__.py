"""FastAPI application composition, lifecycle, and HTTP schemas.

The public factory is loaded lazily so importing a leaf module such as
``api.schemas`` or ``episodes.persistence`` cannot recursively construct the
whole application during package initialisation.
"""

from typing import Any

__all__ = ["AppCompatibility", "create_app"]


def __getattr__(name: str) -> Any:
    if name in __all__:
        from podcast_news_lab.api.app import create_app
        from podcast_news_lab.api.compatibility import AppCompatibility

        return {"AppCompatibility": AppCompatibility, "create_app": create_app}[name]
    raise AttributeError(name)
