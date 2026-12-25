PRAGMA foreign_keys = ON;

ALTER TABLE discovery_snapshots
ADD COLUMN failure_count INTEGER NOT NULL DEFAULT 0 CHECK (failure_count >= 0);

CREATE TABLE IF NOT EXISTS discovery_snapshot_failures (
    snapshot_id INTEGER NOT NULL REFERENCES discovery_snapshots(id) ON DELETE CASCADE,
    external_id TEXT NOT NULL,
    title TEXT NOT NULL,
    error_message TEXT NOT NULL,
    PRIMARY KEY(snapshot_id, external_id)
);
