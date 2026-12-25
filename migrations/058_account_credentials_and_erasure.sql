-- Verified email identity remains the account key. Never store plaintext passwords.
ALTER TABLE users ADD COLUMN display_name TEXT;
ALTER TABLE users ADD COLUMN password_hash TEXT;
ALTER TABLE auth_login_codes ADD COLUMN password_hash TEXT;

CREATE TABLE auth_password_attempts (
    id INTEGER PRIMARY KEY,
    identity_hash TEXT NOT NULL,
    requester_hash TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX idx_password_attempt_identity ON auth_password_attempts(identity_hash, created_at);
CREATE INDEX idx_password_attempt_requester ON auth_password_attempts(requester_hash, created_at);

-- Opaque keyed marker prevents deleting/recreating an account to farm welcome credits.
CREATE TABLE account_welcome_grants (
    identity_hash TEXT PRIMARY KEY,
    granted_at TEXT NOT NULL
);

-- Durable cleanup after account deletion; rows disappear once their managed file is gone.
CREATE TABLE account_erasure_files (
    path TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    last_error TEXT
);
