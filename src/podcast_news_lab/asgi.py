"""ASGI entrypoint with the only process-level default application instance."""

from podcast_news_lab.web_api import create_app

app = create_app()
