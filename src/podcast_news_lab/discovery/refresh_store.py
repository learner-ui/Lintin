"""Local single-host refresh ownership and retry state; snapshots stay in SQLite."""

import fcntl
import hashlib
import json
import os
import tempfile
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path

from podcast_news_lab.db import Database


class DiscoveryRefreshStore:
    def __init__(self, database: Database, root: Path, editorial_path: Path | None = None):
        self.database = database
        self.root = root.resolve() / "discovery-refresh"
        self.path = self.root / "state.json"
        self.editorial_path = editorial_path

    @contextmanager
    def lock(self):
        self.root.mkdir(parents=True, exist_ok=True)
        fd = os.open(self.root / "worker.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, "w") as stream:
            try:
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                yield False
                return
            try:
                yield True
            finally:
                fcntl.flock(stream, fcntl.LOCK_UN)

    def load(self):
        if not self.path.exists():
            return {}
        value = json.loads(self.path.read_text())
        if not isinstance(value, dict):
            raise ValueError("Invalid discovery refresh state")
        return value

    def save(self, state):
        fd, name = tempfile.mkstemp(prefix=".state-", dir=self.root)
        try:
            with os.fdopen(fd, "w") as stream:
                json.dump(state, stream)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(name, self.path)
        finally:
            Path(name).unlink(missing_ok=True)

    def sources(self):
        """Refresh only already configured sources, retaining their provenance."""
        with self.database.connect() as connection:
            apple = connection.execute("""
                SELECT storefront AS scope, expires_at FROM discovery_snapshots
                WHERE id IN (SELECT MAX(id) FROM discovery_snapshots
                    WHERE provider='apple-marketing-tools' AND status='SUCCEEDED'
                    GROUP BY storefront)
            """).fetchall()
            youtube = connection.execute("""
                SELECT scope, expires_at, query_json FROM discovery_episode_snapshots
                WHERE id IN (SELECT MAX(id) FROM discovery_episode_snapshots
                    WHERE provider='youtube-yt-dlp-search' AND status='SUCCEEDED' GROUP BY scope)
            """).fetchall()
            xyzrank = connection.execute("""
                SELECT storefront AS scope, expires_at FROM discovery_snapshots
                WHERE id IN (SELECT MAX(id) FROM discovery_snapshots
                    WHERE provider='xyzrank-xiaoyuzhou' AND status='SUCCEEDED')
            """).fetchall()
            popularity = connection.execute("""
                SELECT MAX(fetched_at) FROM podcast_popularity
                WHERE provider='xyzrank-xiaoyuzhou'
            """).fetchone()[0]
        sources = (
            [dict(row, provider="apple") for row in apple]
            + [
                dict(row, provider="youtube", queries=json.loads(row["query_json"]))
                for row in youtube
            ]
            + [dict(row, provider="xyzrank") for row in xyzrank]
        )
        if popularity:
            # The search popularity list, once seeded by `discovery sync-popularity`.
            expires = datetime.fromisoformat(popularity) + timedelta(days=1)
            sources.append(
                {
                    "provider": "popularity",
                    "scope": "xyzrank",
                    "expires_at": expires.isoformat(),
                    "interval_seconds": 86400,
                }
            )
        if self.editorial_path is not None:
            revision = (
                hashlib.sha256(self.editorial_path.read_bytes()).hexdigest()
                if self.editorial_path.is_file()
                else "missing"
            )
            sources.append(
                {
                    "provider": "editorial",
                    "scope": "local",
                    "interval_seconds": 86400,
                    "revision": revision,
                }
            )
        return sources
