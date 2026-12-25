"""Explicit read-only deployment entrypoint, separate from the personal runtime."""

from podcast_news_lab.api.beta import create_beta_app

app = create_beta_app()
