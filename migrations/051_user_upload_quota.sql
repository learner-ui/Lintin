-- Per-user upload space (ADR 0002). NULL uses the plan default (free: 100 MB).
ALTER TABLE users ADD COLUMN upload_quota_bytes INTEGER CHECK (upload_quota_bytes IS NULL OR upload_quota_bytes >= 0);
