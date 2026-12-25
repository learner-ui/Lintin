import Foundation

public enum LibraryAskError: Error { case confirmationRequired, invalidInput, busy, duplicateRequest, staleSource, inactive }

extension LibraryDatabase {
    func migrateLibraryAsk() throws {
        try execute("""
            CREATE TABLE IF NOT EXISTS library_ask_runs(
                id TEXT PRIMARY KEY, task TEXT NOT NULL DEFAULT 'ask' CHECK(task='ask'), question TEXT NOT NULL,
                capability_id TEXT NOT NULL REFERENCES llm_response_capabilities(id),
                retrieval_run_id TEXT NOT NULL REFERENCES transcript_retrieval_runs(id),
                provider_name TEXT NOT NULL, model TEXT NOT NULL, prompt_version TEXT NOT NULL, input_sha256 TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('PREPARING','IN_FLIGHT','COMPLETED','CANCELLED','FAILED','RESULT_UNKNOWN')),
                result_json TEXT, response_id TEXT, created_at REAL NOT NULL, finished_at REAL, safe_error TEXT
            )
            """)
        try execute("CREATE UNIQUE INDEX IF NOT EXISTS library_ask_one_active ON library_ask_runs(task) WHERE status IN ('PREPARING','IN_FLIGHT')")
        try execute("PRAGMA user_version=26")
    }

    func requireLibraryAskSources(_ hits: [TranscriptSearchHit]) throws {
        for hit in hits {
            guard try query("SELECT in_library FROM episode_user_state WHERE episode_id=?", [String(hit.citation.episode_id)]).first?[0] == "1" else { throw LibraryAskError.staleSource }
            try requireEpisodeAnswerSource(.init(source: hit.source, citations: [hit.citation], fingerprint: ""))
        }
    }

    func reserveLibraryAsk(id: String, question: String, retrieval: TranscriptSearchResult, request: KnowledgeStageRequest, capabilityID: String) throws {
        try transaction {
            guard try query("SELECT id FROM library_ask_runs WHERE id=?", [id]).isEmpty else { throw LibraryAskError.duplicateRequest }
            guard try query("SELECT id FROM library_ask_runs WHERE status IN ('PREPARING','IN_FLIGHT')").isEmpty else { throw LibraryAskError.busy }
            try requireLibraryAskSources(retrieval.hits)
            let capability = try requireActiveResponsesCapability(id: capabilityID)
            guard capability.capability.limits.provider == request.provider,
                  capability.capability.limits.providerRevision == request.providerRevision else { throw LibraryAskError.inactive }
            try execute("""
                INSERT INTO library_ask_runs(id,question,capability_id,retrieval_run_id,provider_name,model,prompt_version,input_sha256,status,created_at)
                VALUES(?,?,?,?,?,?,?,?,'PREPARING',?)
                """, [id,question,capabilityID,retrieval.id,request.provider.name,request.provider.model,
                       request.prompt.version,request.fingerprint,String(Date().timeIntervalSince1970)])
        }
    }

    func requireLibraryAsk(id: String, hits: [TranscriptSearchHit]) throws {
        try transaction {
            guard let row = try query("SELECT status,capability_id FROM library_ask_runs WHERE id=?", [id]).first,
                  row[0] == "PREPARING" || row[0] == "IN_FLIGHT", let capability = row[1] else { throw LibraryAskError.inactive }
            _ = try requireActiveResponsesCapability(id: capability)
            try requireLibraryAskSources(hits)
        }
    }

    func libraryAskHistoryJSON() throws -> String {
        let formatter = ISO8601DateFormatter()
        let rows = try query("SELECT id,question,provider_name,model,created_at,finished_at,retrieval_run_id FROM library_ask_runs WHERE status='COMPLETED' ORDER BY created_at DESC LIMIT 100")
        let items = try rows.map { row -> [String: Any] in
            guard let id=row[0], let question=row[1], let provider=row[2], let model=row[3],
                  let start=row[4].flatMap(Double.init), let end=row[5].flatMap(Double.init), let retrieval=row[6] else { throw LibraryAskError.invalidInput }
            return ["id":id,"task":"ask","question":question,"provider_name":provider,"model":model,"status":"SUCCEEDED",
                    "started_at":formatter.string(from: Date(timeIntervalSince1970: start)),"latency_ms":Int((end-start)*1000),"retrieval_run_id":retrieval]
        }
        return String(decoding: try JSONSerialization.data(withJSONObject: items), as: UTF8.self)
    }

    func libraryAskSavedJSON(id: String?, question: String?) throws -> String? {
        if let id { return try query("SELECT result_json FROM library_ask_runs WHERE id=? AND status='COMPLETED'", [id]).first?[0] }
        guard let question else { throw LibraryAskError.invalidInput }
        return try query("SELECT result_json FROM library_ask_runs WHERE question=? AND status='COMPLETED' ORDER BY created_at DESC LIMIT 1", [question]).first?[0]
    }
}
