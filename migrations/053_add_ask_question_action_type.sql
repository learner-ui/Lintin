-- Migration 053: Add 'ask_question' to credit_transactions action_type check constraint
CREATE TABLE IF NOT EXISTS credit_transactions_v2 (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL,
    action_type TEXT NOT NULL CHECK (action_type IN ('initial_grant', 'daily_checkin', 'transcribe_process', 'read_unlock', 'first_publisher_rebate', 'manual_adjustment', 'ask_question')),
    title TEXT NOT NULL,
    reference_id TEXT,
    balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
    expires_at TEXT,
    created_at TEXT NOT NULL
);

INSERT INTO credit_transactions_v2 (id, user_id, amount, action_type, title, reference_id, balance_after, expires_at, created_at)
SELECT id, user_id, amount, action_type, title, reference_id, balance_after, expires_at, created_at
FROM credit_transactions;

DROP TABLE credit_transactions;

ALTER TABLE credit_transactions_v2 RENAME TO credit_transactions;

CREATE INDEX IF NOT EXISTS idx_credit_transactions_user ON credit_transactions(user_id, created_at DESC);
