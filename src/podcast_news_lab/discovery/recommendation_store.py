"""Explicit local listening signals, independent of imported episode volume."""

from collections import defaultdict

from podcast_news_lab.accounts.actor import current_user_id
from podcast_news_lab.db import Database


class DiscoveryRecommendationStore:
    def __init__(self, database: Database):
        self.database = database

    def signals(self, rankings):
        user_id = current_user_id()
        with self.database.connect() as connection:
            follows = connection.execute(
                "SELECT podcast_id, following, starred FROM user_podcast_state WHERE user_id=?",
                (user_id,),
            ).fetchall()
            interactions = connection.execute(
                """
                SELECT episode.podcast_id,
                    MAX(COALESCE(state.starred,0))*3 AS starred,
                    MAX(COALESCE(state.queued,0))*2 AS queued,
                    MIN(3,SUM(CASE WHEN state.play_position_seconds>=60
                        OR state.completed=1 THEN 1 ELSE 0 END)) AS played
                FROM user_episode_state state JOIN episodes episode ON episode.id=state.episode_id
                WHERE state.user_id=?
                GROUP BY episode.podcast_id
            """,
                (user_id,),
            ).fetchall()
            excluded = {
                int(row[0])
                for row in connection.execute(
                    "SELECT episode_id FROM user_episode_state "
                    "WHERE user_id=? AND (completed=1 OR is_read=1)",
                    (user_id,),
                )
            }
        weights = {
            int(r["podcast_id"]): float(r["following"] or 0) * 4 + float(r["starred"] or 0) * 3
            for r in follows
        }
        for row in interactions:
            pid = int(row["podcast_id"])
            weights[pid] = min(
                12, weights.get(pid, 0) + row["starred"] + row["queued"] + row["played"]
            )
        affinity: dict[str, float] = defaultdict(float)
        for item in rankings:
            for category in item.categories:
                affinity[category.casefold()] += weights.get(item.podcast_id, 0) / max(
                    1, len(item.categories)
                )
        return weights, dict(affinity), excluded
