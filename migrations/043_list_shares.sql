CREATE TABLE list_shares (
    list_id INTEGER PRIMARY KEY REFERENCES user_lists(id) ON DELETE CASCADE,
    token TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
);
