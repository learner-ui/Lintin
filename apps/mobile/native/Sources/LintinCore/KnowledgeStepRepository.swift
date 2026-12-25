import CryptoKit
import Foundation

enum KnowledgeStepError: Error, Equatable { case invalidKey, conflict, busy, resultUnknown, terminal, corruptCheckpoint, checkpointWriteFailed }
enum KnowledgeStepFailure: String { case resultUnknown = "RESULT_UNKNOWN", failed = "FAILED" }

/// One Native app process owns this database. Multiple facades/runners share the epoch;
/// reopening a facade is NOT evidence that another in-process operation stopped.
enum KnowledgeProcessIdentity { static let id = UUID().uuidString }

struct KnowledgeStepRecord {
    let attemptID: String
    let key: String
    let fingerprint: String
    let status: String
    let runID: String?
    let ownerID: String?
    let output: Data?
    let outputSHA256: String?
    let safeError: String?
    let parentFingerprint: String?
}

extension LibraryDatabase {
    func knowledgeStep(attemptID: String, key: String) throws -> KnowledgeStepRecord? {
        guard let row = try query("""
            SELECT request_fingerprint,status,run_id,owner_id,output_json,output_sha256,safe_error,parent_fingerprint
            FROM knowledge_steps WHERE attempt_id=? AND step_key=?
            """, [attemptID,key]).first,
              let fingerprint = row[0], let status = row[1] else { return nil }
        return .init(attemptID: attemptID, key: key, fingerprint: fingerprint, status: status,
                     runID: row[2], ownerID: row[3], output: row[4]?.data(using: .utf8), outputSHA256: row[5], safeError: row[6], parentFingerprint: row[7])
    }

    /// Request intent stores only identity, not credentials, prompt text or source copies.
    func prepareKnowledgeStep(attempt: AIBundleAttempt, key: String, request: KnowledgeStageRequest, parentFingerprint: String? = nil) throws -> KnowledgeStepRecord {
        let allowed = Set("abcdefghijklmnopqrstuvwxyz0123456789._:/-".utf8)
        guard !key.isEmpty, key.utf8.count <= 128, key.utf8.allSatisfy({ allowed.contains($0) }) else { throw KnowledgeStepError.invalidKey }
        try transaction {
            try requireKnowledgeStepAuthority(attempt, request)
            if let parentFingerprint {
                guard key.hasSuffix(".correction"),
                      try knowledgeStep(attemptID: attempt.id, key: String(key.dropLast(11)))?.fingerprint == parentFingerprint else {
                    throw KnowledgeStepError.conflict
                }
            }
            if let previous = try knowledgeStep(attemptID: attempt.id, key: key) {
                guard previous.fingerprint == request.fingerprint,
                      previous.parentFingerprint == nil || previous.parentFingerprint == parentFingerprint else { throw KnowledgeStepError.conflict }
                return
            }
            if try consumeMatchingKnowledgeCheckpoint(attempt: attempt, key: key, request: request, parentFingerprint: parentFingerprint) { return }
            let now = String(Date().timeIntervalSince1970)
            try execute("""
                INSERT INTO knowledge_steps(attempt_id,step_key,request_fingerprint,prompt_id,prompt_version,status,created_at,updated_at,parent_fingerprint)
                VALUES(?,?,?,?,?,'READY',?,?,?)
                """, [attempt.id,key,request.fingerprint,request.prompt.promptID,request.prompt.version,now,now,parentFingerprint])
        }
        return try knowledgeStep(attemptID: attempt.id, key: key)!
    }

    /// Commit before count/generation. An uncertain call is never automatically reclaimed.
    func claimKnowledgeStep(attempt: AIBundleAttempt, key: String, request: KnowledgeStageRequest,
                            parallelBatch: Bool = false, generationPending: Bool = false) throws -> String {
        let family = Self.parallelKnowledgeFamily(key: key, promptID: request.prompt.promptID)
        guard !parallelBatch || family != nil else { throw KnowledgeStepError.conflict }
        let runID = UUID().uuidString
        try transaction {
            try requireKnowledgeStepAuthority(attempt, request)
            guard let record = try knowledgeStep(attemptID: attempt.id, key: key), record.fingerprint == request.fingerprint else {
                throw KnowledgeStepError.conflict
            }
            if record.status == "RESULT_UNKNOWN" { throw KnowledgeStepError.resultUnknown }
            guard record.status == "READY" else { throw record.status == "IN_FLIGHT" ? KnowledgeStepError.busy : KnowledgeStepError.terminal }
            guard try query("SELECT step_key FROM knowledge_steps WHERE attempt_id=? AND status='RESULT_UNKNOWN'", [attempt.id]).isEmpty else {
                throw KnowledgeStepError.resultUnknown
            }
            let active = try query("SELECT attempt_id,owner_id,parallel_edit,claim_slot,step_key,prompt_id FROM knowledge_steps WHERE status='IN_FLIGHT'")
            guard active.isEmpty || (parallelBatch && active.count < 2 && active.allSatisfy({
                $0[0] == attempt.id && $0[1] == KnowledgeProcessIdentity.id && $0[2] == "1"
                    && Self.parallelKnowledgeFamily(key: $0[4] ?? "", promptID: $0[5] ?? "") == family
            })) else { throw KnowledgeStepError.busy }
            let slot = active.contains(where: { $0[3] == "0" }) ? 1 : 0
            try execute("""
                UPDATE knowledge_steps SET status='IN_FLIGHT',run_id=?,owner_id=?,updated_at=?,parallel_edit=?,claim_slot=?,generation_submitted=?,safe_error=NULL
                WHERE attempt_id=? AND step_key=?
                """, [runID,KnowledgeProcessIdentity.id,String(Date().timeIntervalSince1970),parallelBatch ? "1" : "0",String(slot),generationPending ? "0" : "1",attempt.id,key])
        }
        return runID
    }

    /// Persist the uncertainty boundary immediately before the generation port.
    /// Count/admission holds a slot but is safe to resume after interruption.
    func markKnowledgeGenerationSubmitted(attempt: AIBundleAttempt, key: String, request: KnowledgeStageRequest, runID: String) throws {
        try transaction {
            try requireKnowledgeStepAuthority(attempt, request)
            guard let record = try knowledgeStep(attemptID: attempt.id, key: key), record.status == "IN_FLIGHT",
                  record.fingerprint == request.fingerprint, record.runID == runID,
                  record.ownerID == KnowledgeProcessIdentity.id else { throw KnowledgeStepError.conflict }
            try execute("UPDATE knowledge_steps SET generation_submitted=1,updated_at=? WHERE attempt_id=? AND step_key=?",
                        [String(Date().timeIntervalSince1970),attempt.id,key])
        }
    }

    private static func parallelKnowledgeFamily(key: String, promptID: String) -> String? {
        if key.range(of: #"^transcript\.cleanup\.[0-9]+(?:\.packet\.[0-9]+)?(?:\.part\.[12])?(?:\.correction)?$"#, options: .regularExpression) != nil,
           promptID == "transcript.cleanup" { return "cleanup" }
        if key.range(of: #"^spine\.edit\.[0-9]+(?:\.correction)?$"#, options: .regularExpression) != nil,
           ["episode.knowledge.spine.edit", "episode.knowledge.highlights.edit"].contains(promptID) { return "edit" }
        return nil
    }

    /// Only the exact live claim can commit already validated bytes. No SQLite write
    /// transaction is held across the network or the caller's domain validation.
    func completeKnowledgeStep(attempt: AIBundleAttempt, key: String, request: KnowledgeStageRequest,
                               runID: String, output: Data, maximumBytes: Int) throws {
        guard maximumBytes > 0, !output.isEmpty, output.count <= maximumBytes,
              let json = String(data: output, encoding: .utf8) else { throw KnowledgeStepError.corruptCheckpoint }
        _ = try JSONSerialization.jsonObject(with: output, options: [.fragmentsAllowed])
        try transaction {
            try requireKnowledgeStepAuthority(attempt, request)
            guard let record = try knowledgeStep(attemptID: attempt.id, key: key), record.fingerprint == request.fingerprint,
                  record.status == "IN_FLIGHT", record.runID == runID, record.ownerID == KnowledgeProcessIdentity.id else {
                throw KnowledgeStepError.conflict
            }
            try execute("""
                UPDATE knowledge_steps SET status='SUCCEEDED',output_json=?,output_sha256=?,updated_at=?
                WHERE attempt_id=? AND step_key=?
                """, [json,knowledgeOutputDigest(output),String(Date().timeIntervalSince1970),attempt.id,key])
        }
    }

    func cachedKnowledgeStep(attempt: AIBundleAttempt, key: String, request: KnowledgeStageRequest, maximumBytes: Int) throws -> Data {
        var result: Data?
        try transaction {
            try requireKnowledgeStepAuthority(attempt, request)
            guard let record = try knowledgeStep(attemptID: attempt.id, key: key), record.fingerprint == request.fingerprint,
                  record.status == "SUCCEEDED" else {
                throw KnowledgeStepError.corruptCheckpoint
            }
            result = try checkedKnowledgeOutput(record, maximumBytes: maximumBytes)
        }
        return result!
    }

    /// A correction is a separate audited request, bound to its immutable original
    /// request fingerprint. Reuse does not require regenerating discarded feedback.
    func cachedKnowledgeCorrection(attempt: AIBundleAttempt, key: String, original: KnowledgeStageRequest,
                                   correctionVersion: String, maximumBytes: Int) throws -> Data? {
        var result: Data?
        try transaction {
            try requireKnowledgeStepAuthority(attempt, original)
            let correctionKey = key + ".correction"
            guard let name = try query("""
                SELECT step_key FROM knowledge_steps WHERE attempt_id=? AND step_key IN (?,?) AND status='SUCCEEDED'
                  AND parent_fingerprint=? AND prompt_id=? AND prompt_version=? ORDER BY step_key LIMIT 1
                """, [attempt.id,correctionKey,"reuse." + correctionKey,original.fingerprint,original.prompt.promptID,correctionVersion]).first?[0],
                  let record = try knowledgeStep(attemptID: attempt.id, key: name) else { return }
            result = try checkedKnowledgeOutput(record, maximumBytes: maximumBytes)
            if name.hasPrefix("reuse.") { try consumeKnowledgeCheckpointCandidate(attemptID: attempt.id, key: correctionKey) }
        }
        return result
    }

    private func checkedKnowledgeOutput(_ record: KnowledgeStepRecord, maximumBytes: Int) throws -> Data {
        guard let output = record.output, maximumBytes > 0, !output.isEmpty, output.count <= maximumBytes,
              record.outputSHA256 == knowledgeOutputDigest(output) else { throw KnowledgeStepError.corruptCheckpoint }
        return output
    }

    /// Safe status plus optional local validator feedback; never provider exception text or credentials.
    /// False means a delete/revoke/terminal transition already retired this claim.
    @discardableResult
    func finishKnowledgeStep(attemptID: String, key: String, runID: String, failure: KnowledgeStepFailure, invalidOutputFeedback: String? = nil,
                             validationCode: String? = nil,
                             diagnostic: KnowledgeStageError? = nil, interrupted: Bool = false) throws -> Bool {
        var changed = false
        try transaction {
            guard let record = try knowledgeStep(attemptID: attemptID, key: key), record.status == "IN_FLIGHT",
                  record.runID == runID, record.ownerID == KnowledgeProcessIdentity.id else { return }
            if failure == .resultUnknown,
               try query("SELECT generation_submitted FROM knowledge_steps WHERE attempt_id=? AND step_key=?", [attemptID,key]).first?[0] == "0" {
                try execute("UPDATE knowledge_steps SET status='READY',run_id=NULL,owner_id=NULL,safe_error=NULL,updated_at=? WHERE attempt_id=? AND step_key=?",
                            [String(Date().timeIntervalSince1970),attemptID,key])
                changed = true
                return
            }
            let safeError: String
            if failure == .failed {
                safeError = invalidOutputFeedback.map { "INVALID_OUTPUT:" + $0 }
                    ?? validationCode.flatMap { KnowledgeValidationFailure.codes.contains($0) ? $0 : nil }
                    ?? diagnostic?.safeCode ?? failure.rawValue
            } else if interrupted { safeError = "REQUEST_INTERRUPTED" }
            else if let diagnostic, [.requestTimedOut, .localEndpointTimedOut, .connectionLost].contains(diagnostic) { safeError = diagnostic.safeCode }
            else { safeError = failure.rawValue }
            try execute("""
                UPDATE knowledge_steps SET status=?,safe_error=?,updated_at=? WHERE attempt_id=? AND step_key=?
                """, [failure.rawValue, safeError,
                    String(Date().timeIntervalSince1970),attemptID,key])
            changed = true
        }
        return changed
    }

    /// Native single-process bootstrap only. Never infer death from elapsed time, a
    /// polling timeout or another facade. A different process epoch cannot still own
    /// a call in this app process; uncertain requests remain manual reconciliation.
    func recoverInterruptedKnowledgeSteps() throws {
        try execute("""
            UPDATE knowledge_steps SET status=CASE generation_submitted WHEN 0 THEN 'READY' ELSE 'RESULT_UNKNOWN' END,
                safe_error=CASE generation_submitted WHEN 0 THEN NULL ELSE 'RESULT_UNKNOWN' END,updated_at=?
            WHERE status='IN_FLIGHT' AND owner_id!=?
            """, [String(Date().timeIntervalSince1970),KnowledgeProcessIdentity.id])
    }

    private func requireKnowledgeStepAuthority(_ attempt: AIBundleAttempt, _ request: KnowledgeStageRequest) throws {
        _ = try requireResponsesAIBundle(attempt)
        try requireAIBundleStage(attempt: attempt, provider: request.provider, providerRevision: request.providerRevision)
    }

    private func knowledgeOutputDigest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}
