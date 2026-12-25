PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS discovery_collection_episodes (
    collection_id TEXT NOT NULL REFERENCES discovery_collections(id) ON DELETE CASCADE,
    episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position >= 1),
    editorial_note TEXT,
    added_at TEXT NOT NULL,
    PRIMARY KEY(collection_id, episode_id),
    UNIQUE(collection_id, position)
);

CREATE INDEX IF NOT EXISTS idx_discovery_collection_episodes_position
ON discovery_collection_episodes(collection_id, position);

-- Migration 013 represented a collection with podcasts. Preserve those local
-- curation choices by selecting up to three recent public episodes per podcast,
-- while making the episode order an explicit collection fact from now on.
WITH ranked_episode AS (
    SELECT
        item.collection_id,
        episode.id AS episode_id,
        item.position AS podcast_position,
        ROW_NUMBER() OVER (
            PARTITION BY item.collection_id, item.podcast_id
            ORDER BY episode.published_at DESC, episode.id DESC
        ) AS episode_rank,
        item.editorial_note,
        item.added_at
    FROM discovery_collection_podcasts item
    JOIN episodes episode ON episode.podcast_id=item.podcast_id
    JOIN corpus_episode_memberships membership ON membership.episode_id=episode.id
    JOIN search_corpora corpus
      ON corpus.id=membership.corpus_id AND corpus.slug='public'
), selected_episode AS (
    SELECT * FROM ranked_episode WHERE episode_rank <= 3
), ordered_episode AS (
    SELECT
        collection_id,
        episode_id,
        ROW_NUMBER() OVER (
            PARTITION BY collection_id
            ORDER BY podcast_position, episode_rank, episode_id
        ) AS position,
        editorial_note,
        added_at
    FROM selected_episode
)
INSERT OR IGNORE INTO discovery_collection_episodes(
    collection_id, episode_id, position, editorial_note, added_at
)
SELECT collection_id, episode_id, position, editorial_note, added_at
FROM ordered_episode;
