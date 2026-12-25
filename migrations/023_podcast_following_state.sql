PRAGMA foreign_keys = ON;

ALTER TABLE user_podcast_state
ADD COLUMN following INTEGER NOT NULL DEFAULT 1 CHECK(following IN (0, 1));

PRAGMA optimize;
