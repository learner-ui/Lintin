PRAGMA foreign_keys = ON;

-- Before following became explicit, a podcast-level library membership was the
-- durable signal that the user had added the source. Preserve only that legacy
-- intent; directory/search/import presence by itself must not imply following.
INSERT INTO user_podcast_state(
    podcast_id, starred, notifications_enabled, following, updated_at
)
SELECT
    podcast.id,
    0,
    0,
    1,
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM podcasts podcast
WHERE NOT EXISTS (
    SELECT 1
    FROM user_podcast_state state
    WHERE state.podcast_id=podcast.id
)
AND EXISTS (
    SELECT 1
    FROM corpus_podcast_memberships membership
    JOIN search_corpora corpus ON corpus.id=membership.corpus_id
    WHERE membership.podcast_id=podcast.id
      AND corpus.slug='library'
);

-- Materialize an explicit negative state for all remaining catalog podcasts so
-- later code cannot reinterpret missing rows as a user action.
INSERT INTO user_podcast_state(
    podcast_id, starred, notifications_enabled, following, updated_at
)
SELECT
    podcast.id,
    0,
    0,
    0,
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM podcasts podcast
WHERE NOT EXISTS (
    SELECT 1
    FROM user_podcast_state state
    WHERE state.podcast_id=podcast.id
);

CREATE TABLE user_podcast_state_opt_in (
    podcast_id INTEGER PRIMARY KEY REFERENCES podcasts(id) ON DELETE CASCADE,
    starred INTEGER NOT NULL DEFAULT 0 CHECK(starred IN (0, 1)),
    notifications_enabled INTEGER NOT NULL DEFAULT 0
        CHECK(notifications_enabled IN (0, 1)),
    updated_at TEXT NOT NULL,
    following INTEGER NOT NULL DEFAULT 0 CHECK(following IN (0, 1))
);

INSERT INTO user_podcast_state_opt_in(
    podcast_id, starred, notifications_enabled, updated_at, following
)
SELECT podcast_id, starred, notifications_enabled, updated_at, following
FROM user_podcast_state;

DROP TABLE user_podcast_state;
ALTER TABLE user_podcast_state_opt_in RENAME TO user_podcast_state;

PRAGMA optimize;
