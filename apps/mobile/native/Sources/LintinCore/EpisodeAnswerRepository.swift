import Foundation

public enum EpisodeAnswerRunError: Error {
    case confirmationRequired, busy, duplicateRequest, staleHistory, inactive, invalidInput
}

extension LibraryDatabase {
    func migrateEpisodeAnswerRuns() throws {
        if try !query("PRAGMA table_info(episode_chat_history)").contains(where: { $0[1] == "epoch" }) {
            try execute("ALTER TABLE episode_chat_history ADD COLUMN epoch INTEGER NOT NULL DEFAULT 0 CHECK(epoch>=0)")
        }
        try execute("""
            CREATE TABLE IF NOT EXISTS episode_answer_runs(
                id TEXT PRIMARY KEY, episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
                task TEXT NOT NULL DEFAULT 'episode_answer' CHECK(task='episode_answer'),
                chat_epoch INTEGER NOT NULL, capability_id TEXT NOT NULL REFERENCES llm_response_capabilities(id),
                provider_id TEXT NOT NULL, provider_revision INTEGER NOT NULL, model TEXT NOT NULL,
                prompt_version TEXT NOT NULL, input_sha256 TEXT NOT NULL, source_sha256 TEXT NOT NULL,
                source_json TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('PREPARING','IN_FLIGHT','COMPLETED','CANCELLED','FAILED','RESULT_UNKNOWN')),
                response_id TEXT, result_json TEXT, safe_error TEXT, created_at REAL NOT NULL, finished_at REAL
            )
            """)
        try execute("CREATE UNIQUE INDEX IF NOT EXISTS episode_answer_one_active ON episode_answer_runs(episode_id) WHERE status IN ('PREPARING','IN_FLIGHT')")
        try execute("PRAGMA user_version=24")
    }

    func reserveEpisodeAnswer(id: String, historyRevision: Int, source: EpisodeAnswerContext,
                              request: KnowledgeStageRequest, capabilityID: String) throws {
        guard UUID(uuidString: id)?.uuidString == id, historyRevision >= 0 else { throw EpisodeAnswerRunError.invalidInput }
        try transaction {
            guard try query("SELECT id FROM episode_answer_runs WHERE id=?", [id]).isEmpty else { throw EpisodeAnswerRunError.duplicateRequest }
            let episodeID = source.source.episodeID
            guard try episodeChatHistory(episodeID: episodeID).revision == historyRevision else { throw EpisodeAnswerRunError.staleHistory }
            try requireEpisodeAnswerSource(source)
            let capability = try requireActiveResponsesCapability(id: capabilityID)
            guard capability.capability.limits.provider == request.provider,
                  capability.capability.limits.providerRevision == request.providerRevision else { throw EpisodeAnswerRunError.inactive }
            guard try query("SELECT id FROM episode_answer_runs WHERE episode_id=? AND status IN ('PREPARING','IN_FLIGHT')", [String(episodeID)]).isEmpty else { throw EpisodeAnswerRunError.busy }
            let epoch = try query("SELECT epoch FROM episode_chat_history WHERE episode_id=?", [String(episodeID)]).first?[0] ?? "0"
            let sourceJSON = String(decoding: try JSONEncoder().encode(source.source), as: UTF8.self)
            try execute("""
                INSERT INTO episode_answer_runs(id,episode_id,chat_epoch,capability_id,provider_id,provider_revision,model,prompt_version,input_sha256,source_sha256,source_json,status,created_at,retrieval_run_id)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,'PREPARING',?,?)
                """, [id,String(episodeID),epoch,capabilityID,request.provider.id,String(request.providerRevision),
                       request.provider.model,request.prompt.version,request.fingerprint,source.fingerprint,sourceJSON,String(Date().timeIntervalSince1970),source.retrieval?.id])
        }
    }

    func requireEpisodeAnswer(id: String, source: EpisodeAnswerContext) throws {
        try transaction {
            guard let row = try query("""
                SELECT r.status,r.chat_epoch,COALESCE(h.epoch,0),r.capability_id,r.source_sha256
                FROM episode_answer_runs r LEFT JOIN episode_chat_history h ON h.episode_id=r.episode_id
                WHERE r.id=? AND r.episode_id=?
                """, [id,String(source.source.episodeID)]).first,
                  row[0] == "PREPARING" || row[0] == "IN_FLIGHT",
                  row[1] == row[2], row[4] == source.fingerprint, let capabilityID = row[3] else {
                throw EpisodeAnswerRunError.inactive
            }
            _ = try requireActiveResponsesCapability(id: capabilityID)
            try requireEpisodeAnswerSource(source)
        }
    }

    func beginEpisodeAnswer(id: String, source: EpisodeAnswerContext) throws {
        try transaction {
            try requireEpisodeAnswer(id: id, source: source)
            try execute("UPDATE episode_answer_runs SET status='IN_FLIGHT' WHERE id=? AND status='PREPARING'", [id])
            guard try query("SELECT changes()").first?[0] == "1" else { throw EpisodeAnswerRunError.inactive }
        }
    }

    func completeEpisodeAnswer(id: String, source: EpisodeAnswerContext, responseID: String, resultJSON: String) throws {
        try transaction {
            try requireEpisodeAnswer(id: id, source: source)
            try execute("UPDATE episode_answer_runs SET status='COMPLETED',response_id=?,result_json=?,finished_at=? WHERE id=? AND status='IN_FLIGHT'",
                        [responseID,resultJSON,String(Date().timeIntervalSince1970),id])
            guard try query("SELECT changes()").first?[0] == "1" else { throw EpisodeAnswerRunError.inactive }
        }
    }

    func endEpisodeAnswer(id: String, cancelled: Bool, code: String) throws {
        try execute("UPDATE episode_answer_runs SET status=?,safe_error=?,finished_at=? WHERE id=? AND status IN ('PREPARING','IN_FLIGHT')",
                    [cancelled ? "CANCELLED" : "FAILED",code,String(Date().timeIntervalSince1970),id])
    }

    /// Called once when the process-owned service opens; never retries uncertain submissions.
    func recoverEpisodeAnswers() throws {
        try execute("UPDATE episode_answer_runs SET status=CASE WHEN status='IN_FLIGHT' THEN 'RESULT_UNKNOWN' ELSE 'CANCELLED' END,safe_error='PROCESS_INTERRUPTED',finished_at=? WHERE status IN ('PREPARING','IN_FLIGHT')",
                    [String(Date().timeIntervalSince1970)])
    }
}
