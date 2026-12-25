"""Public metadata inputs and publication state for rule-based editorial curation."""

from podcast_news_lab.db import Database, now_iso


class TopicCollectionStore:
    def __init__(self, database: Database):
        self.database = database

    def candidates(self):
        with self.database.connect() as connection:
            return connection.execute(
                """
                SELECT episode.id, episode.podcast_id, episode.title,
                       episode.description, episode.published_at,
                       podcast.title AS podcast_title,
                       COALESCE(import.source_type, membership.discovery_source, 'rss')
                           AS source_type
                FROM episodes episode
                JOIN podcasts podcast ON podcast.id=episode.podcast_id
                JOIN corpus_episode_memberships membership
                    ON membership.episode_id=episode.id
                JOIN search_corpora corpus
                    ON corpus.id=membership.corpus_id AND corpus.slug='public'
                LEFT JOIN episode_import_metadata import ON import.episode_id=episode.id
                """
            ).fetchall()

    def is_manual(self, collection_id):
        with self.database.connect() as connection:
            row = connection.execute(
                "SELECT selection_basis FROM discovery_collections WHERE id=?", (collection_id,)
            ).fetchone()
        return row is not None and row[0] not in (
            "metadata_topic_editorial_v1",
            "metadata_topic_editorial_v2",
            "metadata_topic_editorial_v3",
        )

    def unpublish_automatic(self, collection_id):
        with self.database.transaction() as connection:
            connection.execute(
                "UPDATE discovery_collections SET is_published=0, updated_at=? "
                "WHERE id=? AND selection_basis IN "
                "('metadata_topic_editorial_v1','metadata_topic_editorial_v2',"
                "'metadata_topic_editorial_v3') "
                "AND is_published=1",
                (now_iso(), collection_id),
            )

    def retire_explicit(self, ids):
        with self.database.transaction() as connection:
            connection.executemany(
                "UPDATE discovery_collections SET is_published=0, updated_at=? "
                "WHERE id=? AND selection_basis='manual_editorial_v1' AND is_published=1",
                [(now_iso(), collection_id) for collection_id in ids],
            )
