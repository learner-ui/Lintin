-- Null kind preserves older mixed-resource lists without reclassifying user data.
ALTER TABLE user_lists ADD COLUMN kind TEXT
    CHECK (kind IS NULL OR kind IN ('episodes', 'podcasts', 'clips'));
ALTER TABLE user_lists ADD COLUMN icon TEXT NOT NULL DEFAULT 'list-music';
