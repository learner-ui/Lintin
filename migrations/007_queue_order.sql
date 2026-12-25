ALTER TABLE user_episode_state ADD COLUMN queue_position INTEGER;

UPDATE user_episode_state
SET queue_position = rowid
WHERE queued = 1;

CREATE INDEX IF NOT EXISTS idx_user_episode_state_queue_order
ON user_episode_state(queued, queue_position);
