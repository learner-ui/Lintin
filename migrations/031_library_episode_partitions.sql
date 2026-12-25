PRAGMA foreign_keys = ON;

ALTER TABLE user_episode_state
ADD COLUMN last_played_at TEXT;

-- Older builds only persisted a playback position. Preserve those known plays
-- as a compatibility history without treating every state mutation as a play.
UPDATE user_episode_state
SET last_played_at=updated_at
WHERE play_position_seconds > 0
  AND last_played_at IS NULL;

-- Inbox is an explicit followed-source queue. Earlier refresh/import paths put
-- every library episode here, including catalog/import records the user never
-- followed. Clear only the invalid queue flag; keep every episode and artifact.
UPDATE user_episode_state
SET in_inbox=0
WHERE in_inbox=1
  AND episode_id IN (
      SELECT episode.id
      FROM episodes episode
      LEFT JOIN user_podcast_state podcast_state
        ON podcast_state.podcast_id=episode.podcast_id
      LEFT JOIN episode_import_metadata import
        ON import.episode_id=episode.id
      LEFT JOIN user_episode_state episode_state
        ON episode_state.episode_id=episode.id
      WHERE COALESCE(podcast_state.following, 0)<>1
         OR COALESCE(episode_state.completed, 0)=1
         OR COALESCE(import.source_type, '')='local_upload'
  );

CREATE INDEX IF NOT EXISTS idx_user_episode_state_last_played
ON user_episode_state(last_played_at DESC, episode_id);

CREATE INDEX IF NOT EXISTS idx_episode_import_metadata_partition
ON episode_import_metadata(source_type, request_url, created_at DESC);

PRAGMA optimize;
