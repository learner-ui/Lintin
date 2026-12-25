-- Additive operations audit. Account erasure keeps the action but removes links
-- to erased identities; no email, password, cookie or private content is copied.
CREATE TABLE admin_user_actions (
    id INTEGER PRIMARY KEY,
    request_id TEXT NOT NULL,
    actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    target_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    reason TEXT NOT NULL,
    payload_sha256 TEXT NOT NULL,
    before_json TEXT NOT NULL,
    after_json TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(actor_user_id, request_id)
);
CREATE INDEX idx_admin_user_actions_target ON admin_user_actions(target_user_id, id DESC);
CREATE INDEX idx_admin_user_actions_actor ON admin_user_actions(actor_user_id, id DESC);
CREATE INDEX idx_admin_credit_time ON credit_transactions(user_id, datetime(created_at));
CREATE INDEX idx_admin_job_time ON processing_jobs(user_id, datetime(created_at));
CREATE INDEX idx_admin_ai_time ON ai_runs(user_id, datetime(started_at));
