import Foundation

extension LibraryDatabase {
    func migrateKnowledgeCapabilities() throws {
        // Retain the non-secret capability snapshot after profile deletion for task identity.
        // Deliberately no cascading FK from provider_profiles to this audit record.
        try execute("""
            CREATE TABLE llm_response_capabilities(
                id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, provider_revision INTEGER NOT NULL CHECK(provider_revision > 0),
                capability_json TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('ACTIVE','REVOKED')),
                registered_at REAL NOT NULL
            )
            """)
        try execute("CREATE UNIQUE INDEX llm_response_one_active ON llm_response_capabilities(provider_id) WHERE status='ACTIVE'")
        try execute("""
            CREATE TABLE ai_response_capability_bindings(
                attempt_id TEXT PRIMARY KEY REFERENCES ai_bundle_attempts(id),
                capability_id TEXT NOT NULL REFERENCES llm_response_capabilities(id)
            )
            """)
        try execute("CREATE INDEX ai_response_capability_lookup ON ai_response_capability_bindings(capability_id)")
        try execute("""
            CREATE TRIGGER llm_response_snapshot_immutable BEFORE UPDATE OF id,provider_id,provider_revision,capability_json,registered_at
            ON llm_response_capabilities BEGIN SELECT RAISE(ABORT,'Capability snapshot is immutable'); END
            """)
        try execute("""
            CREATE TRIGGER llm_response_no_reactivation BEFORE UPDATE OF status ON llm_response_capabilities
            WHEN OLD.status='REVOKED' AND NEW.status!='REVOKED'
            BEGIN SELECT RAISE(ABORT,'Revoked capability cannot reactivate'); END
            """)
        try execute("""
            CREATE TRIGGER ai_response_binding_immutable BEFORE UPDATE ON ai_response_capability_bindings
            BEGIN SELECT RAISE(ABORT,'Attempt capability binding is immutable'); END
            """)
        try execute("""
            CREATE TRIGGER llm_response_revoke_attempts AFTER UPDATE OF status ON llm_response_capabilities
            WHEN OLD.status='ACTIVE' AND NEW.status='REVOKED' BEGIN
                UPDATE ai_bundle_attempts SET status='CANCELLED',staged_json=NULL
                WHERE status='PENDING' AND id IN (
                    SELECT attempt_id FROM ai_response_capability_bindings WHERE capability_id=NEW.id
                );
            END
            """)
        try execute("""
            CREATE TRIGGER llm_response_profile_changed AFTER UPDATE ON provider_profiles
            WHEN NEW.id IS NOT OLD.id OR NEW.revision IS NOT OLD.revision OR NEW.scope IS NOT OLD.scope OR NEW.provider IS NOT OLD.provider
              OR NEW.name IS NOT OLD.name OR NEW.base_url IS NOT OLD.base_url OR NEW.model IS NOT OLD.model
              OR NEW.enabled IS NOT OLD.enabled OR NEW.secret_account IS NOT OLD.secret_account
            BEGIN UPDATE llm_response_capabilities SET status='REVOKED' WHERE provider_id=OLD.id AND status='ACTIVE'; END
            """)
        try execute("""
            CREATE TRIGGER llm_response_profile_deleted AFTER DELETE ON provider_profiles
            BEGIN UPDATE llm_response_capabilities SET status='REVOKED' WHERE provider_id=OLD.id AND status='ACTIVE'; END
            """)
        try execute("PRAGMA user_version=20")
    }
}
