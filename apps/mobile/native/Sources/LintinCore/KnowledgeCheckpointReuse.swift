import Foundation

/// Only explicitly retried failed/unknown attempts can lend successful, validated
/// stage bytes. Fresh request fingerprints and validators decide whether to reuse.
struct KnowledgeCheckpointReuse {
    struct Step {
        let key: String, fingerprint: String, promptID: String, promptVersion: String, runID: String
        let output: String, digest: String
        let parentFingerprint: String?
    }
    let input: AIBundleInput
    let capability: ResponsesKnowledgeCapability
    let steps: [Step]
    let continuationInputSHA256: String?
}

extension LibraryDatabase {
    func captureFailedKnowledgeCheckpoints(episodeID: Int, capabilityID: String) throws -> KnowledgeCheckpointReuse? {
        guard let id = try query("SELECT id FROM ai_bundle_attempts WHERE episode_id=? ORDER BY generation DESC LIMIT 1", [String(episodeID)]).first?[0],
              let attempt = try aiBundleAttempt(id: id), attempt.status == "FAILED",
              try aiGeneration(episodeID: episodeID) == attempt.generation,
              try boundResponsesCapabilityID(attemptID: id) == capabilityID,
              let source = try transcript(episodeID: episodeID), source.taskID == attempt.input.sourceTaskID,
              source.revision == attempt.input.sourceRevision, source.rawSHA256 == attempt.input.sourceSHA256 else { return nil }
        let capability = try requireActiveResponsesCapability(id: capabilityID).capability
        return try checkpointSnapshot(attempt, capability: capability)
    }

    func captureKnowledgeCheckpoints(_ attempt: AIBundleAttempt) throws -> KnowledgeCheckpointReuse {
        let capability = try requireResponsesAIBundle(attempt).capability
        return try checkpointSnapshot(attempt, capability: capability)
    }

    private func checkpointSnapshot(_ attempt: AIBundleAttempt, capability: ResponsesKnowledgeCapability) throws -> KnowledgeCheckpointReuse {
        let rows = try query("SELECT step_key,request_fingerprint,prompt_id,prompt_version,run_id,output_json,output_sha256,parent_fingerprint FROM knowledge_steps WHERE attempt_id=? AND status='SUCCEEDED' AND output_json IS NOT NULL", [attempt.id])
        let steps = try rows.map { row -> KnowledgeCheckpointReuse.Step in
            guard let key = row[0], let fingerprint = row[1], let prompt = row[2], let version = row[3],
                  let run = row[4], let output = row[5], let digest = row[6] else { throw KnowledgeStepError.corruptCheckpoint }
            // A failure before reaching a reusable later batch must not discard
            // that still-unconsumed candidate on the next explicit retry.
            let originalKey = key.hasPrefix("reuse.") ? String(key.dropFirst(6)) : key
            return .init(key: originalKey, fingerprint: fingerprint, promptID: prompt, promptVersion: version,
                         runID: run, output: output, digest: digest, parentFingerprint: row[7])
        }
        // The task may have published its own faithful cleanup before failing in
        // knowledge generation. Prove that the original root is still unchanged.
        var continuation: String?
        if try correctedTranscript(episodeID: attempt.episodeID)?.id == attempt.id,
           try knowledgeEpisodeInput(episodeID: attempt.episodeID, preferCorrected: false).fingerprint == attempt.input.provenance.inputSHA256 {
            continuation = try knowledgeEpisodeInput(episodeID: attempt.episodeID).fingerprint
        }
        return .init(input: attempt.input, capability: capability, steps: steps, continuationInputSHA256: continuation)
    }

    func adoptKnowledgeCheckpoints(_ captured: KnowledgeCheckpointReuse, into attempt: AIBundleAttempt) throws {
        let current = try requireResponsesAIBundle(attempt).capability
        guard captured.capability == current,
              captured.input.sourceTaskID == attempt.input.sourceTaskID,
              captured.input.sourceRevision == attempt.input.sourceRevision,
              captured.input.sourceSHA256 == attempt.input.sourceSHA256,
              captured.input.provenance.providerID == attempt.input.provenance.providerID,
              captured.input.provenance.model == attempt.input.provenance.model,
              captured.input.provenance.promptVersion == attempt.input.provenance.promptVersion,
              captured.input.provenance.inputSHA256 == attempt.input.provenance.inputSHA256
                || captured.continuationInputSHA256 == attempt.input.provenance.inputSHA256 else { return }
        for step in captured.steps where !step.key.hasPrefix("reuse.") && step.key.utf8.count <= 122 {
            let now = String(Date().timeIntervalSince1970)
            // Candidate rows are invisible to phase/batch progress. A mismatched
            // request simply won't consume them; deletion/terminal triggers retire them.
            try execute("INSERT INTO knowledge_steps(attempt_id,step_key,request_fingerprint,prompt_id,prompt_version,status,run_id,output_json,output_sha256,created_at,updated_at,parent_fingerprint) VALUES(?,?,?,?,?,'SUCCEEDED',?,?,?,?,?,?)",
                [attempt.id,"reuse." + step.key,step.fingerprint,step.promptID,step.promptVersion,step.runID,
                 step.output,step.digest,now,now,step.parentFingerprint])
        }
    }

    func consumeMatchingKnowledgeCheckpoint(attempt: AIBundleAttempt, key: String, request: KnowledgeStageRequest, parentFingerprint: String?) throws -> Bool {
        guard let candidate = try knowledgeStep(attemptID: attempt.id, key: "reuse." + key),
              candidate.status == "SUCCEEDED", candidate.fingerprint == request.fingerprint,
              candidate.parentFingerprint == nil || candidate.parentFingerprint == parentFingerprint else { return false }
        // The ordinary cached-stage path still verifies the digest, fresh domain
        // validation, source/generation and provider authority before use.
        try consumeKnowledgeCheckpointCandidate(attemptID: attempt.id, key: key)
        return true
    }

    func consumeKnowledgeCheckpointCandidate(attemptID: String, key: String) throws {
        let now = String(Date().timeIntervalSince1970)
        try execute("INSERT INTO knowledge_steps(attempt_id,step_key,request_fingerprint,prompt_id,prompt_version,status,run_id,output_json,output_sha256,created_at,updated_at,parent_fingerprint) SELECT attempt_id,?,request_fingerprint,prompt_id,prompt_version,status,run_id,output_json,output_sha256,?,?,parent_fingerprint FROM knowledge_steps WHERE attempt_id=? AND step_key=?",
                    [key,now,now,attemptID,"reuse." + key])
        try execute("DELETE FROM knowledge_steps WHERE attempt_id=? AND step_key=?", [attemptID,"reuse." + key])
    }
}
