"""Full server entrypoint; local Web continues to use asgi.py."""

from podcast_news_lab.api.server import create_server_app

app = create_server_app()
