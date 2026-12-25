-- Extra API keys for one AI provider, used in rotation to spread concurrent requests
-- (user request 2026-10-29). The profile's own key stays the first key; these rows hold
-- only labels and secret-store account names, never key material.
CREATE TABLE ai_provider_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider_id INTEGER NOT NULL REFERENCES ai_providers(id) ON DELETE CASCADE,
    secret_account TEXT NOT NULL UNIQUE,
    label TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_ai_provider_keys_provider ON ai_provider_keys(provider_id, id);
