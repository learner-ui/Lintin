PRAGMA foreign_keys = ON;

-- A removal hides only the user's Library membership. Episode rows, media,
-- transcripts, AI artifacts, playback, queue and stars remain recoverable.
ALTER TABLE user_episode_state
ADD COLUMN in_library INTEGER NOT NULL DEFAULT 1 CHECK (in_library IN (0, 1));

CREATE INDEX IF NOT EXISTS idx_user_episode_library
ON user_episode_state(in_library, episode_id);
