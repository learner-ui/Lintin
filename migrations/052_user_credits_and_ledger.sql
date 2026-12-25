-- Per-user credits and immutable transactions ledger (ADR 0001 section 7, 2026-10-27)
CREATE TABLE IF NOT EXISTS user_credits (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    balance INTEGER NOT NULL DEFAULT 100 CHECK (balance >= 0),
    total_earned INTEGER NOT NULL DEFAULT 100,
    total_spent INTEGER NOT NULL DEFAULT 0,
    last_checkin_date TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS credit_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL,
    action_type TEXT NOT NULL CHECK (action_type IN ('initial_grant', 'daily_checkin', 'transcribe_process', 'read_unlock', 'first_publisher_rebate', 'manual_adjustment')),
    title TEXT NOT NULL,
    reference_id TEXT,
    balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
    expires_at TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_credit_transactions_user ON credit_transactions(user_id, created_at DESC);

-- Initialize user_credits for any existing users with 100 default credits
INSERT OR IGNORE INTO user_credits (user_id, balance, total_earned, total_spent, last_checkin_date, created_at, updated_at)
SELECT id, 100, 100, 0, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM users;

-- Write initial_grant transaction for initialized users if no transactions exist yet
INSERT INTO credit_transactions (user_id, amount, action_type, title, reference_id, balance_after, expires_at, created_at)
SELECT u.id, 100, 'initial_grant', '新用户注册体验礼包 (100积分)', NULL, 100, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM users u
WHERE NOT EXISTS (
    SELECT 1 FROM credit_transactions ct WHERE ct.user_id = u.id AND ct.action_type = 'initial_grant'
);
