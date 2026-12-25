from __future__ import annotations

import re
from collections import defaultdict

from podcast_news_lab.accounts.visibility import public_episode_sql
from podcast_news_lab.db import Database, now_iso
from podcast_news_lab.discovery.contracts import DiscoveryCollection
from podcast_news_lab.discovery.projections import episode_from_row


class SQLiteDiscoveryCollectionStore:
    """Persist and project explicitly curated public episode collections."""

    def __init__(self, database: Database) -> None:
        self.database = database

    def replace_editorial_collection(
        self,
        *,
        collection_id: str,
        name: str,
        episode_ids: tuple[int, ...],
        description: str | None = None,
        image_url: str | None = None,
        curator_name: str | None = None,
        selection_basis: str = "manual_editorial_v1",
        sort_order: int = 0,
        published: bool = True,
        automatic_only: bool = False,
    ) -> None:
        normalized_id = collection_id.strip().lower()
        if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}", normalized_id):
            raise ValueError(
                "collection_id must use 1-64 lowercase letters, numbers, underscores or dashes"
            )
        normalized_name = name.strip()
        if not normalized_name:
            raise ValueError("collection name is required")
        unique_ids = tuple(dict.fromkeys(episode_ids))
        if not unique_ids or any(episode_id < 1 for episode_id in unique_ids):
            raise ValueError("at least one positive episode ID is required")
        timestamp = now_iso()
        with self.database.transaction() as connection:
            previous = connection.execute(
                "SELECT * FROM discovery_collections WHERE id=?", (normalized_id,)
            ).fetchone()
            if (
                automatic_only
                and previous
                and previous["selection_basis"]
                not in (
                    "metadata_topic_editorial_v1",
                    "metadata_topic_editorial_v2",
                    "metadata_topic_editorial_v3",
                )
            ):
                return
            expected = (
                normalized_name,
                description.strip() if description else None,
                image_url.strip() if image_url else None,
                curator_name.strip() if curator_name else None,
                selection_basis.strip() or "manual_editorial_v1",
                sort_order,
                int(published),
            )
            if previous:
                current_ids = tuple(
                    row[0]
                    for row in connection.execute(
                        "SELECT episode_id FROM discovery_collection_episodes "
                        "WHERE collection_id=? ORDER BY position",
                        (normalized_id,),
                    )
                )
                current = tuple(
                    previous[key]
                    for key in (
                        "name",
                        "description",
                        "image_url",
                        "curator_name",
                        "selection_basis",
                        "sort_order",
                        "is_published",
                    )
                )
                if current == expected and current_ids == unique_ids:
                    return
            placeholders = ",".join("?" for _ in unique_ids)
            public_ids = {
                int(row["episode_id"])
                for row in connection.execute(
                    f"""
                    SELECT membership.episode_id
                    FROM corpus_episode_memberships membership
                    JOIN search_corpora corpus ON corpus.id=membership.corpus_id
                    WHERE corpus.slug='public'
                      AND membership.episode_id IN ({placeholders})
                    """,
                    unique_ids,
                )
            }
            missing = [episode_id for episode_id in unique_ids if episode_id not in public_ids]
            if missing:
                raise ValueError(f"collection episodes are not in the public corpus: {missing}")
            connection.execute(
                """
                INSERT INTO discovery_collections(
                    id, name, description, image_url, curator_name, selection_basis,
                    sort_order, is_published, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    name=excluded.name,
                    description=excluded.description,
                    image_url=excluded.image_url,
                    curator_name=excluded.curator_name,
                    selection_basis=excluded.selection_basis,
                    sort_order=excluded.sort_order,
                    is_published=excluded.is_published,
                    updated_at=excluded.updated_at
                """,
                (
                    normalized_id,
                    normalized_name,
                    description.strip() if description else None,
                    image_url.strip() if image_url else None,
                    curator_name.strip() if curator_name else None,
                    selection_basis.strip() or "manual_editorial_v1",
                    sort_order,
                    int(published),
                    timestamp,
                    timestamp,
                ),
            )
            connection.execute(
                "DELETE FROM discovery_collection_episodes WHERE collection_id=?",
                (normalized_id,),
            )
            connection.executemany(
                """
                INSERT INTO discovery_collection_episodes(
                    collection_id, episode_id, position, added_at
                ) VALUES (?, ?, ?, ?)
                """,
                [
                    (normalized_id, episode_id, position, timestamp)
                    for position, episode_id in enumerate(unique_ids, start=1)
                ],
            )

    def unpublish_except(self, collection_ids: tuple[str, ...]) -> int:
        """Hide every other published collection; rows and memberships are kept for history."""
        placeholders = ",".join("?" for _ in collection_ids) or "''"
        with self.database.transaction() as connection:
            cursor = connection.execute(
                f"UPDATE discovery_collections SET is_published=0, updated_at=? "  # noqa: S608
                f"WHERE is_published=1 AND id NOT IN ({placeholders})",
                (now_iso(), *collection_ids),
            )
        return int(cursor.rowcount or 0)

    def editorial_collections(
        self,
        *,
        limit: int,
        episodes_per_collection: int,
    ) -> tuple[DiscoveryCollection, ...]:
        with self.database.connect() as connection:
            collection_rows = connection.execute(
                """
                SELECT id, name, description, image_url, curator_name, selection_basis
                FROM discovery_collections
                WHERE is_published=1
                ORDER BY sort_order, id
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
            if not collection_rows:
                return ()
            collection_ids = tuple(str(row["id"]) for row in collection_rows)
            placeholders = ",".join("?" for _ in collection_ids)
            episode_rows = connection.execute(
                f"""
                SELECT item.collection_id, item.position,
                       episode.id, episode.podcast_id, episode.title,
                       episode.published_at, episode.description,
                       episode.duration_seconds, podcast.title AS podcast_title,
                       podcast.image_url AS podcast_image_url,
                       COALESCE(import.image_url, episode.image_url) AS episode_image_url,
                       import.source_url AS row_source_url,
                       membership.processing_status,
                       COALESCE(import.source_type, membership.discovery_source)
                           AS source_provider,
                       NULL AS podcast_rank, '[]' AS categories_json
                FROM discovery_collection_episodes item
                JOIN episodes episode ON episode.id=item.episode_id
                JOIN podcasts podcast ON podcast.id=episode.podcast_id
                JOIN corpus_episode_memberships membership
                    ON membership.episode_id=episode.id
                JOIN search_corpora corpus
                    ON corpus.id=membership.corpus_id AND corpus.slug='public'
                LEFT JOIN episode_import_metadata import
                    ON import.episode_id=episode.id
                WHERE item.collection_id IN ({placeholders})
                  AND {public_episode_sql("episode.id")}
                ORDER BY item.collection_id, item.position
                """,
                collection_ids,
            ).fetchall()
        grouped: dict[str, list] = defaultdict(list)
        for row in episode_rows:
            grouped[str(row["collection_id"])].append(
                episode_from_row(
                    row,
                    source_provider=(
                        str(row["source_provider"]) if row["source_provider"] else None
                    ),
                )
            )
        results: list[DiscoveryCollection] = []
        for row in collection_rows:
            collection_id = str(row["id"])
            episodes = grouped.get(collection_id, [])
            if not episodes:
                continue
            results.append(
                DiscoveryCollection(
                    id=collection_id,
                    name=str(row["name"]),
                    episode_count=len(episodes),
                    episodes=tuple(episodes[:episodes_per_collection]),
                    description=str(row["description"]) if row["description"] else None,
                    image_url=str(row["image_url"]) if row["image_url"] else None,
                    curator_name=(str(row["curator_name"]) if row["curator_name"] else None),
                    selection_basis=str(row["selection_basis"]),
                )
            )
        return tuple(results)

    def editorial_collection(self, *, collection_id: str) -> DiscoveryCollection | None:
        collections = self.editorial_collections(
            limit=1000,
            episodes_per_collection=1000,
        )
        normalized_id = collection_id.strip().lower()
        return next((item for item in collections if item.id == normalized_id), None)
