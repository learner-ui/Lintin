-- Ask questions and answers (ai_runs) and job inputs (processing_jobs) are personal
-- (ADR 0001). Existing rows belong to user 1: the local owner, and on the server the first
-- administrator. Both tables are referenced by others, so they gain a column; every write
-- passes the acting user explicitly.
ALTER TABLE ai_runs ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
CREATE INDEX idx_ai_runs_user_started ON ai_runs(user_id, started_at DESC);

ALTER TABLE processing_jobs ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
CREATE INDEX idx_processing_jobs_user_created ON processing_jobs(user_id, created_at DESC);

-- Per-use AI features (translation, clip boundaries, clip summaries) are a ledger action of
-- their own; the action list is a CHECK constraint, so the table is rebuilt as in 053.
CREATE TABLE credit_transactions_v3 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL,
    action_type TEXT NOT NULL CHECK (action_type IN ('initial_grant', 'daily_checkin', 'transcribe_process', 'read_unlock', 'first_publisher_rebate', 'manual_adjustment', 'ask_question', 'ai_feature_use')),
    title TEXT NOT NULL,
    reference_id TEXT,
    balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
    expires_at TEXT,
    created_at TEXT NOT NULL
);

INSERT INTO credit_transactions_v3 (id, user_id, amount, action_type, title, reference_id, balance_after, expires_at, created_at)
SELECT id, user_id, amount, action_type, title, reference_id, balance_after, expires_at, created_at
FROM credit_transactions;

DROP TABLE credit_transactions;

ALTER TABLE credit_transactions_v3 RENAME TO credit_transactions;

CREATE INDEX IF NOT EXISTS idx_credit_transactions_user ON credit_transactions(user_id, created_at DESC);
