-- Keep progress independent from stars/lists/queue edits, and reject stale writers.
ALTER TABLE user_episode_state ADD COLUMN playback_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE user_episode_state ADD COLUMN playback_updated_at TEXT;
ALTER TABLE user_episode_state ADD COLUMN playback_finished INTEGER NOT NULL DEFAULT 0;
ALTER TABLE user_episode_state ADD COLUMN playback_write_id TEXT;

CREATE TABLE playback_transitions (
    -- Local mode has an implicit owner without an accounts row, like user_episode_state.
    user_id INTEGER NOT NULL,
    request_id TEXT NOT NULL,
    from_episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
    next_episode_id INTEGER REFERENCES episodes(id) ON DELETE SET NULL,
    next_revision INTEGER,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, request_id)
);
