import Foundation

enum KnowledgeCapabilityError: Error, Equatable { case invalid, conflict, unavailable }

struct StoredResponsesCapability: Equatable, Sendable {
    let id: String
    let capability: ResponsesKnowledgeCapability
    let status: String
}

extension ResponsesKnowledgeCapability {
    func validateForRegistration() throws {
        let provider = try limits.provider.validated()
        guard provider == limits.provider, provider.scope == .llm, provider.enabled,
              limits.providerRevision > 0, limits.maximumInputTokens > 0, limits.maximumOutputTokens > 0 else {
            throw KnowledgeCapabilityError.invalid
        }
        for reference in [protocolEvidenceID, limits.evidenceID] {
            guard !reference.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  reference.utf8.count <= 512,
                  !reference.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else {
                throw KnowledgeCapabilityError.invalid
            }
        }
        if case let .shared(totalTokens) = limits.window, totalTokens <= 0 { throw KnowledgeCapabilityError.invalid }
    }
}

/// Stores explicitly supplied evidence/limits; it does not discover or fabricate model capabilities.
/// Records contain no credentials, source transcript or generated content. All calls are local-only.
extension LibraryDatabase {
    func activeResponsesCapability(providerID: String) throws -> StoredResponsesCapability? {
        guard let id = try query("SELECT id FROM llm_response_capabilities WHERE provider_id=? AND status='ACTIVE'", [providerID]).first?[0] else { return nil }
        return try requireActiveResponsesCapability(id: id)
    }

    func responsesCapability(id: String) throws -> StoredResponsesCapability? {
        guard let row = try query("SELECT capability_json,status,provider_id,provider_revision FROM llm_response_capabilities WHERE id=?", [id]).first else { return nil }
        guard let data = row[0]?.data(using: .utf8), let status = row[1] else { throw KnowledgeCapabilityError.invalid }
        let capability = try JSONDecoder().decode(ResponsesKnowledgeCapability.self, from: data)
        try capability.validateForRegistration()
        guard row[2] == capability.limits.provider.id, row[3] == String(capability.limits.providerRevision) else {
            throw KnowledgeCapabilityError.invalid
        }
        return .init(id: id, capability: capability, status: status)
    }

    func requireActiveResponsesCapability(id: String) throws -> StoredResponsesCapability {
        guard let record = try responsesCapability(id: id), record.status == "ACTIVE" else { throw KnowledgeCapabilityError.unavailable }
        try requireCapabilityProfile(record.capability)
        return record
    }

    private func requireCapabilityProfile(_ capability: ResponsesKnowledgeCapability) throws {
        let limits = capability.limits
        guard let profile = try providerRecords().first(where: { $0.configuration.id == limits.provider.id }),
              profile.configuration == limits.provider, profile.revision == limits.providerRevision,
              profile.account != nil else { throw KnowledgeCapabilityError.unavailable }
    }

    /// CAS replacement. Reusing a revoked ID never revives it, even with identical fields.
    func registerResponsesCapability(id: String, capability: ResponsesKnowledgeCapability,
                                     expectedActiveID: String?) throws -> StoredResponsesCapability {
        guard UUID(uuidString: id)?.uuidString == id else { throw KnowledgeCapabilityError.invalid }
        try capability.validateForRegistration()
        try transaction {
            try requireCapabilityProfile(capability)
            if let previous = try responsesCapability(id: id) {
                guard previous.capability == capability else { throw KnowledgeCapabilityError.conflict }
                guard previous.status == "ACTIVE" else { throw KnowledgeCapabilityError.unavailable }
                return
            }
            let activeID = try query("SELECT id FROM llm_response_capabilities WHERE provider_id=? AND status='ACTIVE'", [capability.limits.provider.id]).first?[0]
            guard activeID == expectedActiveID else { throw KnowledgeCapabilityError.conflict }
            if let activeID { try revokeResponsesCapability(id: activeID) }
            let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
            let json = String(decoding: try encoder.encode(capability), as: UTF8.self)
            try execute("""
                INSERT INTO llm_response_capabilities(id,provider_id,provider_revision,capability_json,status,registered_at)
                VALUES(?,?,?,?,'ACTIVE',?)
                """, [id,capability.limits.provider.id,String(capability.limits.providerRevision),json,String(Date().timeIntervalSince1970)])
        }
        return try requireActiveResponsesCapability(id: id)
    }

    /// Trigger atomically cancels bound PENDING tasks and clears staging, never the current bundle.
    func revokeResponsesCapability(id: String) throws {
        guard try responsesCapability(id: id) != nil else { throw KnowledgeCapabilityError.unavailable }
        try execute("UPDATE llm_response_capabilities SET status='REVOKED' WHERE id=?", [id])
    }

    /// Capability selection is part of the confirmed request. No retroactive binding of an old task.
    func reserveResponsesAIBundle(id: String, episodeID: Int, provenance: AIBundleProvenance,
                                 capabilityID: String, confirmed: Bool, transcriptionTaskID: String? = nil) throws -> AIBundleAttempt {
        guard confirmed else { throw AIContentError.confirmationRequired }
        try transaction {
            let record = try requireActiveResponsesCapability(id: capabilityID)
            let limits = record.capability.limits
            guard provenance.providerID == limits.provider.id, provenance.model == limits.provider.model else {
                throw KnowledgeCapabilityError.conflict
            }
            if let previous = try aiBundleAttempt(id: id) {
                guard previous.episodeID == episodeID, previous.input.provenance == provenance,
                      try boundResponsesCapabilityID(attemptID: id) == capabilityID else { throw KnowledgeCapabilityError.conflict }
                // Repeated confirmation never restarts a terminal request or advances generation.
                if previous.status == "PENDING" { _ = try requireResponsesAIBundle(previous) }
                return
            }
            let attempt = try reserveAIBundle(id: id, episodeID: episodeID, provenance: provenance, confirmed: true,
                                             transcriptionTaskID: transcriptionTaskID)
            try execute("INSERT INTO ai_response_capability_bindings(attempt_id,capability_id) VALUES(?,?)", [id,capabilityID])
            _ = try requireResponsesAIBundle(attempt)
        }
        return try aiBundleAttempt(id: id)!
    }

    func boundResponsesCapabilityID(attemptID: String) throws -> String? {
        try query("SELECT capability_id FROM ai_response_capability_bindings WHERE attempt_id=?", [attemptID]).first?[0]
    }

    /// Also used inside publication/staging transactions for any capability-bound attempt.
    /// Legacy storage-only attempts stay readable; they cannot enter the Responses factory.
    func requireBoundResponsesCapabilityIfPresent(_ attempt: AIBundleAttempt) throws {
        guard let id = try boundResponsesCapabilityID(attemptID: attempt.id) else { return }
        let record = try requireActiveResponsesCapability(id: id)
        guard record.capability.limits.provider.id == attempt.input.provenance.providerID,
              record.capability.limits.provider.model == attempt.input.provenance.model else {
            throw KnowledgeCapabilityError.conflict
        }
    }

    func requireResponsesAIBundle(_ attempt: AIBundleAttempt) throws -> StoredResponsesCapability {
        var record: StoredResponsesCapability?
        try transaction {
            guard let id = try boundResponsesCapabilityID(attemptID: attempt.id) else { throw KnowledgeCapabilityError.unavailable }
            let current = try requireActiveResponsesCapability(id: id)
            try requireAIBundleStage(attempt: attempt, provider: current.capability.limits.provider,
                                    providerRevision: current.capability.limits.providerRevision)
            record = current
        }
        return record!
    }
}
