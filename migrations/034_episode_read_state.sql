ALTER TABLE user_episode_state ADD COLUMN is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1));
CREATE INDEX IF NOT EXISTS idx_user_episode_read ON user_episode_state(is_read);
