PRAGMA foreign_keys = ON;

ALTER TABLE user_episode_state
ADD COLUMN in_inbox INTEGER NOT NULL DEFAULT 0 CHECK(in_inbox IN (0, 1));

INSERT INTO user_episode_state(episode_id, in_inbox, updated_at)
SELECT DISTINCT membership.episode_id, 1, datetime('now')
FROM corpus_episode_memberships membership
JOIN search_corpora corpus ON corpus.id=membership.corpus_id
WHERE corpus.slug='library'
ON CONFLICT(episode_id) DO UPDATE SET in_inbox=1;

INSERT INTO user_podcast_state(
    podcast_id, starred, notifications_enabled, following, updated_at
)
SELECT id, 0, 0, 0, datetime('now')
FROM podcasts
WHERE feed_url LIKE 'local://%'
ON CONFLICT(podcast_id) DO NOTHING;

CREATE INDEX IF NOT EXISTS idx_user_episode_state_inbox
ON user_episode_state(in_inbox, episode_id);

PRAGMA optimize;
