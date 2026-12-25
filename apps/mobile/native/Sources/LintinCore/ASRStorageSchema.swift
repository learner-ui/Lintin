import Foundation

extension LibraryDatabase {
    func migrateASRStorage() throws {
        try transaction {
            try execute("""
                CREATE TABLE episode_content_state(
                    episode_id INTEGER PRIMARY KEY REFERENCES episodes(id),
                    transcript_revision INTEGER NOT NULL DEFAULT 0 CHECK(transcript_revision >= 0)
                )
                """)
            try execute("""
                CREATE TABLE asr_tasks(
                    id TEXT PRIMARY KEY, episode_id INTEGER NOT NULL REFERENCES episodes(id),
                    provider_json TEXT NOT NULL, provider_revision INTEGER NOT NULL CHECK(provider_revision > 0),
                    source_url TEXT NOT NULL, transcript_revision INTEGER NOT NULL CHECK(transcript_revision >= 0),
                    status TEXT NOT NULL CHECK(status IN ('PENDING','SUBMITTING','WAITING_REMOTE','COMPLETED','FAILED','CANCELLED')),
                    remote_task_id TEXT, error_code TEXT, created_at REAL NOT NULL, updated_at REAL NOT NULL,
                    CHECK(status != 'WAITING_REMOTE' OR remote_task_id IS NOT NULL)
                )
                """)
            try execute("CREATE UNIQUE INDEX asr_one_active_episode ON asr_tasks(episode_id) WHERE status IN ('PENDING','SUBMITTING','WAITING_REMOTE')")
            try execute("""
                CREATE TABLE transcript_assets(
                    episode_id INTEGER PRIMARY KEY REFERENCES episodes(id), task_id TEXT NOT NULL UNIQUE REFERENCES asr_tasks(id),
                    revision INTEGER NOT NULL CHECK(revision > 0), raw_json TEXT NOT NULL, raw_sha256 TEXT NOT NULL,
                    language TEXT, created_at REAL NOT NULL
                )
                """)
            // Publication explicitly deletes then inserts in one transaction. No in-place raw editing.
            try execute("CREATE TRIGGER transcript_no_update BEFORE UPDATE ON transcript_assets BEGIN SELECT RAISE(ABORT,'immutable transcript'); END")
            try execute("""
                CREATE TABLE transcript_segments(
                    episode_id INTEGER NOT NULL REFERENCES transcript_assets(episode_id) ON DELETE CASCADE,
                    source_index INTEGER NOT NULL CHECK(source_index >= 0),
                    start REAL NOT NULL CHECK(start >= 0), end REAL NOT NULL CHECK(end >= start),
                    text TEXT NOT NULL, speaker TEXT, PRIMARY KEY(episode_id,source_index)
                )
                """)
            try execute("CREATE TRIGGER transcript_segment_no_update BEFORE UPDATE ON transcript_segments BEGIN SELECT RAISE(ABORT,'immutable transcript segment'); END")
            try execute("PRAGMA user_version=8")
        }
    }
}
