import Foundation

extension LibraryDatabase {
    func migrateKnowledgeSubmissionBoundary() throws {
        if try !query("PRAGMA table_info(knowledge_steps)").contains(where: { $0[1] == "generation_submitted" }) {
            // Older IN_FLIGHT rows may have sent generation: never assume otherwise.
            try execute("ALTER TABLE knowledge_steps ADD COLUMN generation_submitted INTEGER NOT NULL DEFAULT 1 CHECK(generation_submitted IN (0,1))")
        }
        try execute("PRAGMA user_version=43")
    }

    func migrateKnowledgeCorrectionIdentity() throws {
        if try !query("PRAGMA table_info(knowledge_steps)").contains(where: { $0[1] == "parent_fingerprint" }) {
            try execute("ALTER TABLE knowledge_steps ADD COLUMN parent_fingerprint TEXT")
        }
        try execute("""
            CREATE TRIGGER IF NOT EXISTS knowledge_correction_parent_immutable BEFORE UPDATE OF parent_fingerprint ON knowledge_steps
            BEGIN SELECT RAISE(ABORT,'Knowledge correction parent is immutable'); END
            """)
        try execute("DROP TRIGGER IF EXISTS knowledge_parallel_claim_guard")
        try execute("""
            CREATE TRIGGER knowledge_parallel_claim_guard BEFORE UPDATE OF status ON knowledge_steps
            WHEN NEW.status='IN_FLIGHT' AND OLD.status!='IN_FLIGHT' AND EXISTS(
                SELECT 1 FROM knowledge_steps WHERE status='IN_FLIGHT' AND
                (NEW.parallel_edit=0 OR parallel_edit=0 OR attempt_id!=NEW.attempt_id OR owner_id!=NEW.owner_id
                 OR (NEW.step_key LIKE 'transcript.cleanup.%')!=(step_key LIKE 'transcript.cleanup.%')))
            BEGIN SELECT RAISE(ABORT,'Knowledge stage cannot overlap'); END
            """)
        try execute("PRAGMA user_version=42")
    }

    func migrateFailedKnowledgeCheckpoints() throws {
        // Failed output is never a checkpoint. Keep only successful stage bytes
        // for the next explicitly confirmed attempt; generation/deletion still purges them.
        try execute("DROP TRIGGER IF EXISTS knowledge_steps_attempt_terminal")
        try execute("""
            CREATE TRIGGER knowledge_steps_attempt_terminal AFTER UPDATE OF status ON ai_bundle_attempts
            WHEN NEW.status!='PENDING' BEGIN
                UPDATE knowledge_steps SET status='RETIRED',output_json=NULL,output_sha256=NULL,safe_error=NULL
                WHERE attempt_id=NEW.id AND NOT (NEW.status='FAILED' AND status='SUCCEEDED');
            END
            """)
        try execute("PRAGMA user_version=41")
    }

    func migrateKnowledgeEditConcurrency() throws {
        let columns = try query("PRAGMA table_info(knowledge_steps)").compactMap { $0[1] }
        if !columns.contains("parallel_edit") {
            try execute("ALTER TABLE knowledge_steps ADD COLUMN parallel_edit INTEGER NOT NULL DEFAULT 0 CHECK(parallel_edit IN (0,1))")
        }
        if !columns.contains("claim_slot") {
            try execute("ALTER TABLE knowledge_steps ADD COLUMN claim_slot INTEGER NOT NULL DEFAULT 0 CHECK(claim_slot IN (0,1))")
        }
        try execute("DROP INDEX knowledge_one_inflight")
        try execute("CREATE UNIQUE INDEX knowledge_one_inflight ON knowledge_steps(claim_slot) WHERE status='IN_FLIGHT'")
        // Exclusive stages and different attempts/processes cannot overlap, even
        // if a future caller accidentally bypasses the repository admission guard.
        try execute("""
            CREATE TRIGGER IF NOT EXISTS knowledge_parallel_claim_guard BEFORE UPDATE OF status ON knowledge_steps
            WHEN NEW.status='IN_FLIGHT' AND OLD.status!='IN_FLIGHT' AND EXISTS(
                SELECT 1 FROM knowledge_steps WHERE status='IN_FLIGHT' AND
                (NEW.parallel_edit=0 OR parallel_edit=0 OR attempt_id!=NEW.attempt_id OR owner_id!=NEW.owner_id))
            BEGIN SELECT RAISE(ABORT,'Knowledge stage cannot overlap'); END
            """)
        try execute("PRAGMA user_version=36")
    }

    func migrateKnowledgeSteps() throws {
        try execute("""
            CREATE TABLE knowledge_steps(
                attempt_id TEXT NOT NULL REFERENCES ai_bundle_attempts(id), step_key TEXT NOT NULL,
                request_fingerprint TEXT NOT NULL, prompt_id TEXT NOT NULL, prompt_version TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('READY','IN_FLIGHT','SUCCEEDED','FAILED','RESULT_UNKNOWN','RETIRED')),
                run_id TEXT, owner_id TEXT, output_json TEXT, output_sha256 TEXT, safe_error TEXT,
                created_at REAL NOT NULL, updated_at REAL NOT NULL,
                PRIMARY KEY(attempt_id,step_key),
                CHECK((output_json IS NULL) = (output_sha256 IS NULL)),
                CHECK(status='SUCCEEDED' OR output_json IS NULL),
                CHECK(status!='IN_FLIGHT' OR (run_id IS NOT NULL AND owner_id IS NOT NULL))
            )
            """)
        try execute("CREATE UNIQUE INDEX knowledge_one_inflight ON knowledge_steps((1)) WHERE status='IN_FLIGHT'")
        try execute("""
            CREATE TRIGGER knowledge_step_identity_immutable
            BEFORE UPDATE OF attempt_id,step_key,request_fingerprint,prompt_id,prompt_version,created_at ON knowledge_steps
            BEGIN SELECT RAISE(ABORT,'Knowledge step identity is immutable'); END
            """)
        // All terminal paths (including capability revocation) retire recoverable payloads.
        // Successfully published bundle bytes remain owned by ai_current_bundles.
        try execute("""
            CREATE TRIGGER knowledge_steps_attempt_terminal AFTER UPDATE OF status ON ai_bundle_attempts
            WHEN NEW.status!='PENDING' BEGIN
                UPDATE knowledge_steps SET status='RETIRED',output_json=NULL,output_sha256=NULL,safe_error=NULL
                WHERE attempt_id=NEW.id;
            END
            """)
        try execute("""
            CREATE TRIGGER knowledge_steps_generation_changed AFTER UPDATE OF generation ON ai_content_state
            WHEN NEW.generation!=OLD.generation BEGIN
                UPDATE knowledge_steps SET status='RETIRED',output_json=NULL,output_sha256=NULL,safe_error=NULL
                WHERE attempt_id IN (SELECT id FROM ai_bundle_attempts
                    WHERE episode_id=NEW.episode_id AND generation!=NEW.generation);
            END
            """)
        try execute("PRAGMA user_version=21")
    }
}
