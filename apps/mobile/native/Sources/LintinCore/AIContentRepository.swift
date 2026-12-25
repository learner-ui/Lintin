import Foundation

/// P4 storage lifecycle. No network/LLM runner or public Bridge publisher is installed here.
extension LibraryDatabase {
    func aiGeneration(episodeID: Int) throws -> Int {
        guard episodeID > 0, try !query("SELECT id FROM episodes WHERE id=?", [String(episodeID)]).isEmpty else {
            throw AIContentError.invalidInput
        }
        return try query("SELECT generation FROM ai_content_state WHERE episode_id=?", [String(episodeID)]).first?[0].flatMap(Int.init) ?? 0
    }

    func aiBundleAttempt(id: String) throws -> AIBundleAttempt? {
        guard let row = try query("SELECT episode_id,generation,input_json,status FROM ai_bundle_attempts WHERE id=?", [id]).first else { return nil }
        guard let episode = row[0].flatMap(Int.init), let generation = row[1].flatMap(Int.init),
              let data = row[2]?.data(using: .utf8), let status = row[3] else { throw AIContentError.invalidInput }
        return AIBundleAttempt(id: id, episodeID: episode, generation: generation,
            input: try JSONDecoder().decode(AIBundleInput.self, from: data), status: status)
    }

    /// Request UUID is permanently bound to its input, including terminal/deleted attempts.
    /// A new confirmed generation never deletes the last successful bundle.
    func reserveAIBundle(id: String, episodeID: Int, provenance: AIBundleProvenance, confirmed: Bool,
                         transcriptionTaskID: String? = nil) throws -> AIBundleAttempt {
        guard confirmed else { throw AIContentError.confirmationRequired }
        guard UUID(uuidString: id)?.uuidString == id, episodeID > 0 else { throw AIContentError.invalidInput }
        try provenance.validate()
        try transaction {
            if let previous = try aiBundleAttempt(id: id) {
                guard previous.episodeID == episodeID, previous.input.provenance == provenance else { throw AIContentError.conflict }
                return // Never reactivate a failed, cancelled, or completed request.
            }
            guard let source = try transcript(episodeID: episodeID), source.segmentCount > 0 else { throw AIContentError.transcriptRequired }
            guard try query("SELECT id FROM ai_bundle_attempts WHERE episode_id=? AND status='PENDING'", [String(episodeID)]).isEmpty else {
                throw AIContentError.conflict
            }
            try execute("INSERT OR IGNORE INTO ai_content_state(episode_id) VALUES(?)", [String(episodeID)])
            try execute("UPDATE ai_content_state SET generation=generation+1 WHERE episode_id=?", [String(episodeID)])
            var input = AIBundleInput(sourceTaskID: source.taskID, sourceRevision: source.revision,
                sourceSHA256: source.rawSHA256, provenance: provenance)
            if let transcriptionTaskID {
                guard transcriptionTaskID == source.taskID,
                      let row = try query("SELECT created_at,status FROM asr_tasks WHERE id=? AND episode_id=?",
                                          [transcriptionTaskID, String(episodeID)]).first,
                      row[1] == "COMPLETED", let started = row[0].flatMap(Double.init), started.isFinite else {
                    throw AIContentError.conflict
                }
                input.processingStartedAt = started
            }
            let json = String(decoding: try JSONEncoder().encode(input), as: UTF8.self)
            try execute("""
                INSERT INTO ai_bundle_attempts(id,episode_id,generation,input_json,status,created_at)
                VALUES(?,?,?,?,'PENDING',?)
                """, [id,String(episodeID),String(try aiGeneration(episodeID: episodeID)),json,String(Date().timeIntervalSince1970)])
        }
        return try aiBundleAttempt(id: id)!
    }

    private func sourceMatches(_ attempt: AIBundleAttempt) throws -> Bool {
        guard let source = try transcript(episodeID: attempt.episodeID) else { return false }
        return source.taskID == attempt.input.sourceTaskID && source.revision == attempt.input.sourceRevision && source.rawSHA256 == attempt.input.sourceSHA256
    }

    private func requireCurrentAIBundle(id: String) throws -> AIBundleAttempt {
        guard let attempt = try aiBundleAttempt(id: id), attempt.status == "PENDING",
              try aiGeneration(episodeID: attempt.episodeID) == attempt.generation,
              try sourceMatches(attempt) else { throw AIContentError.staleAttempt }
        try requireBoundResponsesCapabilityIfPresent(attempt)
        return attempt
    }

    /// Read-only stage authority. Reuses the publication generation/source gate, and binds
    /// the confirmed model/destination to the current profile revision before external work.
    func requireAIBundleStage(attempt: AIBundleAttempt, provider: ProviderConfiguration, providerRevision: Int) throws {
        try transaction {
            let current = try requireCurrentAIBundle(id: attempt.id)
            guard current == attempt, provider.scope == .llm, provider.enabled,
                  current.input.provenance.providerID == provider.id,
                  current.input.provenance.model == provider.model,
                  let profile = try providerRecords().first(where: { $0.configuration.id == provider.id }),
                  profile.configuration == provider, profile.revision == providerRevision,
                  profile.account != nil else { throw AIContentError.staleAttempt }
        }
    }

    /// Persist only the complete envelope. Semantic provider validation belongs to the future P6 service.
    func stageAIBundle(id: String, envelope: KnowledgeBundleEnvelope) throws {
        try transaction {
            _ = try requireCurrentAIBundle(id: id)
            let previous = try query("SELECT staged_json FROM ai_bundle_attempts WHERE id=?", [id]).first?[0]
            guard previous == nil || previous == envelope.json else { throw AIContentError.conflict }
            try execute("UPDATE ai_bundle_attempts SET staged_json=? WHERE id=?", [envelope.json,id])
        }
    }

    /// Can resume persisted staging, but never recreates a bundle deleted after completion.
    func publishAIBundle(id: String) throws {
        try transaction {
            if let attempt = try aiBundleAttempt(id: id), attempt.status == "COMPLETED" {
                guard try query("SELECT attempt_id FROM ai_current_bundles WHERE episode_id=?", [String(attempt.episodeID)]).first?[0] == id else {
                    throw AIContentError.staleAttempt
                }
                return
            }
            let attempt = try requireCurrentAIBundle(id: id)
            guard let data = try query("SELECT staged_json FROM ai_bundle_attempts WHERE id=?", [id]).first?[0]?.data(using: .utf8) else {
                throw AIContentError.invalidBundle
            }
            let envelope = try KnowledgeBundleEnvelope(data: data)
            try execute("DELETE FROM ai_current_bundles WHERE episode_id=?", [String(attempt.episodeID)])
            try execute("INSERT INTO ai_current_bundles(episode_id,attempt_id,payload_json,published_at) VALUES(?,?,?,?)",
                [String(attempt.episodeID),id,envelope.json,String(Date().timeIntervalSince1970)])
            try execute("UPDATE ai_bundle_attempts SET status='COMPLETED',staged_json=NULL WHERE id=?", [id])
        }
    }

    func failAIBundle(id: String) throws {
        try transaction {
            _ = try requireCurrentAIBundle(id: id)
            try execute("UPDATE ai_bundle_attempts SET status='FAILED',staged_json=NULL WHERE id=?", [id])
        }
    }

    func currentAIBundle(episodeID: Int) throws -> StoredAIBundle? {
        var result: StoredAIBundle?
        try transaction {
            _ = try aiGeneration(episodeID: episodeID)
            if let row = try query("SELECT attempt_id,payload_json FROM ai_current_bundles WHERE episode_id=?", [String(episodeID)]).first {
                guard let id = row[0], let attempt = try aiBundleAttempt(id: id), let data = row[1]?.data(using: .utf8) else { throw AIContentError.invalidInput }
                result = StoredAIBundle(attempt: attempt, envelope: try KnowledgeBundleEnvelope(data: data), sourceAvailable: try sourceMatches(attempt))
            }
        }
        return result
    }

    func deleteAIContent(episodeID: Int, expectedGeneration: Int, confirmed: Bool) throws {
        guard confirmed else { throw AIContentError.confirmationRequired }
        try transaction {
            guard try aiGeneration(episodeID: episodeID) == expectedGeneration else { throw AIContentError.conflict }
            try invalidateAIContent(episodeID: episodeID, retainCurrent: false)
        }
    }

    /// Called inside ASR/manual-delete transactions; no transcript FK cascade or second writer.
    /// Minimal input identity survives, never transcript text or staged/generated response payloads.
    func invalidateAIContent(episodeID: Int, retainCurrent: Bool) throws {
        try transaction {
            try execute("INSERT OR IGNORE INTO ai_content_state(episode_id) VALUES(?)", [String(episodeID)])
            try execute("UPDATE ai_content_state SET generation=generation+1 WHERE episode_id=?", [String(episodeID)])
            try execute("UPDATE ai_bundle_attempts SET status='CANCELLED',staged_json=NULL WHERE episode_id=? AND status='PENDING'", [String(episodeID)])
            if !retainCurrent { try execute("DELETE FROM ai_current_bundles WHERE episode_id=?", [String(episodeID)]) }
        }
    }
}
