"""In-site popularity signals for discovery v4 (ADR 0002).

Only aggregate counts across users are read, and private episodes never contribute.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta

from podcast_news_lab.db import Database
from podcast_news_lab.discovery.popularity import SiteSignals

PUBLIC_EPISODE = """NOT EXISTS (
    SELECT 1 FROM episode_private_access private_access
    WHERE private_access.episode_id={column}
)"""


class SiteSignalsStore:
    def __init__(self, database: Database) -> None:
        self.database = database

    def load(self, now: datetime) -> SiteSignals:
        month = (now - timedelta(days=30)).isoformat()
        week = (now - timedelta(days=7)).isoformat()
        activity: dict[int, float] = defaultdict(float)
        with self.database.connect() as connection:
            followers = dict(
                connection.execute(
                    "SELECT podcast_id, COUNT(*) FROM user_podcast_state "
                    "WHERE following=1 GROUP BY podcast_id"
                ).fetchall()
            )
            processed = dict(
                connection.execute(
                    f"""
                    SELECT episode.podcast_id, COUNT(DISTINCT request.episode_id)
                    FROM user_episode_processing_requests request
                    JOIN asr_runs run ON run.id=request.asr_run_id AND run.status='SUCCEEDED'
                    JOIN episodes episode ON episode.id=request.episode_id
                    WHERE request.requested_at>=? AND {PUBLIC_EPISODE.format(column="episode.id")}
                    GROUP BY episode.podcast_id
                    """,  # noqa: S608 - constant fragment
                    (month,),
                ).fetchall()
            )
            # Processing is the strongest signal of interest, then saving, then listening.
            for episode_id, users in connection.execute(
                f"""
                SELECT request.episode_id, COUNT(DISTINCT request.user_id)
                FROM user_episode_processing_requests request
                JOIN asr_runs run ON run.id=request.asr_run_id AND run.status='SUCCEEDED'
                WHERE request.requested_at>=?
                  AND {PUBLIC_EPISODE.format(column="request.episode_id")}
                GROUP BY request.episode_id
                """,  # noqa: S608 - constant fragment
                (week,),
            ):
                activity[int(episode_id)] += 3 * users
            for episode_id, starred, played in connection.execute(
                f"""
                SELECT state.episode_id,
                       SUM(state.starred=1 AND state.updated_at>=?),
                       SUM(state.last_played_at>=?)
                FROM user_episode_state state
                WHERE (state.updated_at>=? OR state.last_played_at>=?)
                  AND {PUBLIC_EPISODE.format(column="state.episode_id")}
                GROUP BY state.episode_id
                """,  # noqa: S608 - constant fragment
                (week, week, week, week),
            ):
                activity[int(episode_id)] += 2 * int(starred or 0) + int(played or 0)
        return SiteSignals(
            podcast_followers={int(k): int(v) for k, v in followers.items()},
            podcast_processed={int(k): int(v) for k, v in processed.items()},
            episode_activity=dict(activity),
        )

    def follows_by_user(self) -> dict[int, set[int]]:
        follows: dict[int, set[int]] = defaultdict(set)
        with self.database.connect() as connection:
            for user_id, podcast_id in connection.execute(
                "SELECT user_id, podcast_id FROM user_podcast_state WHERE following=1"
            ):
                follows[int(user_id)].add(int(podcast_id))
        return dict(follows)

    def latest_published(self, podcast_ids: tuple[int, ...]) -> dict[int, str | None]:
        if not podcast_ids:
            return {}
        placeholders = ",".join("?" for _ in podcast_ids)
        with self.database.connect() as connection:
            rows = connection.execute(
                f"SELECT podcast_id, MAX(published_at) FROM episodes "  # noqa: S608
                f"WHERE podcast_id IN ({placeholders}) GROUP BY podcast_id",
                podcast_ids,
            ).fetchall()
        return {int(row[0]): row[1] for row in rows}
