import Foundation

extension LibraryDatabase {
    func migrateAIContent() throws {
        try execute("""
            CREATE TABLE ai_content_state(
                episode_id INTEGER PRIMARY KEY REFERENCES episodes(id),
                generation INTEGER NOT NULL DEFAULT 0 CHECK(generation >= 0)
            )
            """)
        try execute("""
            CREATE TABLE ai_bundle_attempts(
                id TEXT PRIMARY KEY,
                episode_id INTEGER NOT NULL REFERENCES episodes(id),
                generation INTEGER NOT NULL CHECK(generation > 0),
                input_json TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('PENDING','COMPLETED','FAILED','CANCELLED')),
                staged_json TEXT,
                created_at REAL NOT NULL,
                CHECK(staged_json IS NULL OR status='PENDING')
            )
            """)
        try execute("CREATE UNIQUE INDEX ai_one_pending_episode ON ai_bundle_attempts(episode_id) WHERE status='PENDING'")
        // Not a foreign key to transcript_assets: manual transcript deletion must preserve AI.
        try execute("""
            CREATE TABLE ai_current_bundles(
                episode_id INTEGER PRIMARY KEY REFERENCES episodes(id),
                attempt_id TEXT NOT NULL UNIQUE REFERENCES ai_bundle_attempts(id),
                payload_json TEXT NOT NULL,
                published_at REAL NOT NULL
            )
            """)
        try execute("PRAGMA user_version=19")
    }
}
