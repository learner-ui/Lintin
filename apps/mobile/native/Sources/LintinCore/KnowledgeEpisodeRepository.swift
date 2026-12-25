import CryptoKit
import Foundation

public struct KnowledgeEpisodeState: Codable, Sendable {
    public let episodeID: Int
    public let generation: Int
    public let bundleID: String?
    public let sourceAvailable: Bool
    public let sourceKind: String
    public let taskID: String?
    public var status: String
    public var errorCode: String? = nil
    public var failedStage: String? = nil
    public var processing: KnowledgeProgress? = nil
}

public struct KnowledgeModelChoice: Codable, Sendable {
    public let capabilityID: String
    public let providerID: String
    public let model: String
    public let providerName: String
    public let destination: String
}

public struct KnowledgeEpisodeContent: Codable, Sendable {
    public let episodeID: Int
    public let bundleID: String
    public let providerID: String
    public let model: String
    public let promptVersion: String
    public let inputSHA256: String
    public let publishedAt: Double
    public let sourceAvailable: Bool
    public let json: String
}

/// Native-only snapshot. Canonical ASR is explicitly identified as uncorrected;
/// knowledge generation does not overwrite it or pretend a faithful cleanup ran.
struct KnowledgeEpisodeInput {
    let input: KnowledgeSpineGeneration.Input
    let source: TranscriptSummary
    let fingerprint: String
}

extension LibraryDatabase {
    /// Only attempts already bound to an explicitly confirmed Responses capability.
    func pendingKnowledgeAttempts() throws -> [AIBundleAttempt] {
        try query("""
            SELECT a.id FROM ai_bundle_attempts a
            JOIN ai_response_capability_bindings b ON b.attempt_id=a.id
            WHERE a.status='PENDING' ORDER BY a.created_at,a.id
            """).compactMap { row in
                guard let id = row[0] else { return nil }
                return try aiBundleAttempt(id: id)
            }
    }

    func knowledgeModelChoices() throws -> [KnowledgeModelChoice] {
        var choices: [KnowledgeModelChoice] = []
        for row in try query("SELECT id FROM llm_response_capabilities WHERE status='ACTIVE' ORDER BY registered_at,id") {
            guard let id = row[0] else { continue }
            do {
                let record = try requireActiveResponsesCapability(id: id)
                let provider = record.capability.limits.provider
                choices.append(.init(capabilityID: id, providerID: provider.id, model: provider.model,
                    providerName: provider.name, destination: provider.baseURL))
            } catch KnowledgeCapabilityError.unavailable {
                // A changed/disabled provider is not a selectable paid destination.
                continue
            }
        }
        return choices
    }

    func knowledgeEpisodeContent(episodeID: Int, bundleID: String) throws -> KnowledgeEpisodeContent {
        var result: KnowledgeEpisodeContent!
        try transaction {
            guard let bundle = try currentAIBundle(episodeID: episodeID), bundle.attempt.id == bundleID,
                  let timestamp = try query("SELECT published_at FROM ai_current_bundles WHERE episode_id=? AND attempt_id=?",
                    [String(episodeID), bundleID]).first?[0].flatMap(Double.init) else { throw AIContentError.staleAttempt }
            let provenance = bundle.attempt.input.provenance
            result = .init(episodeID: episodeID, bundleID: bundleID, providerID: provenance.providerID,
                model: provenance.model, promptVersion: provenance.promptVersion, inputSHA256: provenance.inputSHA256,
                publishedAt: timestamp, sourceAvailable: bundle.sourceAvailable, json: bundle.envelope.json)
        }
        return result
    }

    func knowledgeEpisodeInput(episodeID: Int, preferCorrected: Bool = true) throws -> KnowledgeEpisodeInput {
        var snapshot: KnowledgeEpisodeInput!
        try transaction {
            guard let episode = try episode(id: episodeID), let source = try transcript(episodeID: episodeID),
                  source.segmentCount > 0 else { throw AIContentError.transcriptRequired }
            let corrected = preferCorrected ? try correctedTranscript(episodeID: episodeID) : nil
            var segments: [TranscriptSegment] = []
            for offset in stride(from: 0, to: source.segmentCount, by: 500) {
                if let corrected {
                    segments += try correctedTranscriptSegments(episodeID: episodeID, taskID: source.taskID, projectionID: corrected.id, offset: offset, limit: 500)
                } else {
                    segments += try transcriptSegments(episodeID: episodeID, taskID: source.taskID, offset: offset, limit: 500)
                }
            }
            guard segments.count == source.segmentCount, segments.enumerated().allSatisfy({ $0.offset == $0.element.index }) else {
                throw AIContentError.staleAttempt
            }
            let sources = segments.map { KnowledgeSpineSupport.Source(id: String($0.index), text: $0.text, startSeconds: $0.start) }
            let transcript = segments.map(\.text).joined(separator: "\n\n")
            var meta: [String: Any] = ["episode_id": episodeID, "title": episode.title,
                "podcast": episode.podcastTitle, "podcast_author": "",
                "show_notes": String((episode.description ?? "").unicodeScalars.prefix(8000)),
                "show_notes_format": "rss_description", "transcript_language": source.language ?? "und",
                "duration_seconds": episode.durationSeconds as Any? ?? NSNull(),
                "source_kind": corrected == nil ? "canonical_asr" : "transcript_corrected_ai", "source_task_id": source.taskID,
                "source_revision": source.revision, "raw_response_sha256": source.rawSHA256]
            if let corrected { meta["corrected_projection_id"] = corrected.id; meta["corrected_sha256"] = corrected.sha256 }
            let bytes = try JSONSerialization.data(withJSONObject: ["metadata": meta,
                "sources": sources.map(\.json), "transcript": transcript], options: [.sortedKeys, .withoutEscapingSlashes])
            let fingerprint = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
            snapshot = .init(input: .init(episodeTitle: episode.title, transcript: transcript,
                languageInstructions: Self.knowledgeLanguage(source.language), sourceMeta: meta, sources: sources),
                source: source, fingerprint: fingerprint)
        }
        return snapshot
    }

    func knowledgeEpisodeState(episodeID: Int) throws -> KnowledgeEpisodeState {
        var state: KnowledgeEpisodeState!
        try transaction {
            let generation = try aiGeneration(episodeID: episodeID)
            let bundle = try currentAIBundle(episodeID: episodeID)
            let latest = try query("SELECT id,status FROM ai_bundle_attempts WHERE episode_id=? ORDER BY generation DESC LIMIT 1", [String(episodeID)]).first
            let taskID = latest?[0]
            var status = latest?[1] ?? "EMPTY"
            if status == "PENDING", let taskID {
                let rows = try query("SELECT status,safe_error FROM knowledge_steps WHERE attempt_id=?", [taskID])
                // An initial editorial rejection is recoverable exactly once. The correction
                // has its own row; its FAILED/UNKNOWN state still wins, and service preflight
                // failures retire the attempt. Do not show failure while correction is running.
                let states = rows.filter { !($0[0] == "FAILED" && ($0[1]?.hasPrefix("INVALID_OUTPUT:") ?? false)) }.compactMap { $0[0] }
                if states.contains("RESULT_UNKNOWN") { status = "RESULT_UNKNOWN" }
                else if states.contains("FAILED") { status = "FAILED" }
                else if !states.contains("IN_FLIGHT") { status = "WAITING_FOREGROUND" }
            }
            state = .init(episodeID: episodeID, generation: generation, bundleID: bundle?.attempt.id,
                sourceAvailable: try transcript(episodeID: episodeID) != nil, sourceKind: try correctedTranscript(episodeID: episodeID) == nil ? "canonical_asr" : "transcript_corrected_ai",
                taskID: taskID, status: status)
            if ["PENDING", "WAITING_FOREGROUND", "FAILED", "RESULT_UNKNOWN"].contains(status), let taskID {
                state.processing = try knowledgeProgress(attemptID: taskID, status: status)
            }
            if ["FAILED", "RESULT_UNKNOWN"].contains(status), let taskID,
               let row = try query("SELECT step_key,safe_error FROM knowledge_steps WHERE attempt_id=? AND safe_error IS NOT NULL ORDER BY updated_at DESC LIMIT 1", [taskID]).first {
                state.failedStage = row[0]
                let code = row[1] ?? "FAILED"
                let allowed: Set<String> = ["AUTHENTICATION_FAILED", "QUOTA_EXCEEDED", "RATE_LIMITED", "REQUEST_REJECTED",
                    "PROVIDER_UNAVAILABLE", "INCOMPLETE_OUTPUT", "EMPTY_OUTPUT", "INVALID_OUTPUT", "CONTEXT_LIMIT", "CONFIGURATION_CHANGED", "RESULT_UNKNOWN", "REQUEST_TIMEOUT", "LOCAL_ENDPOINT_TIMEOUT", "CONNECTION_LOST", "REQUEST_INTERRUPTED"]
                state.errorCode = code.hasPrefix("INVALID_OUTPUT:") ? "INVALID_OUTPUT" : allowed.union(KnowledgeValidationFailure.codes).contains(code) ? code : "FAILED"
            }
        }
        return state
    }

    /// Failed stages retain only a fixed diagnostic code; successfully validated
    /// stages remain reusable on explicit retry. No partial bundle is published.
    func failKnowledgeBundle(id: String) throws {
        try transaction {
            let failure = try query("SELECT step_key,safe_error FROM knowledge_steps WHERE attempt_id=? AND status='FAILED' ORDER BY updated_at DESC LIMIT 1", [id]).first
            try failAIBundle(id: id)
            if let key = failure?[0], let code = failure?[1] {
                let allowed: Set<String> = ["AUTHENTICATION_FAILED", "QUOTA_EXCEEDED", "RATE_LIMITED", "REQUEST_REJECTED",
                    "PROVIDER_UNAVAILABLE", "INCOMPLETE_OUTPUT", "EMPTY_OUTPUT", "INVALID_OUTPUT", "CONTEXT_LIMIT", "CONFIGURATION_CHANGED"]
                let safe = code.hasPrefix("INVALID_OUTPUT:") ? "INVALID_OUTPUT" : allowed.union(KnowledgeValidationFailure.codes).contains(code) ? code : "FAILED"
                try execute("UPDATE knowledge_steps SET safe_error=? WHERE attempt_id=? AND step_key=?", [safe,id,key])
            }
        }
    }

    /// Resume against the originally confirmed root. This task's own cleanup is
    /// a derived output, not permission to change metadata, raw evidence or a
    /// different task's selected projection halfway through paid generation.
    func knowledgeEpisodeInput(for attempt: AIBundleAttempt) throws -> KnowledgeEpisodeInput {
        let preferred = try knowledgeEpisodeInput(episodeID: attempt.episodeID)
        if preferred.fingerprint == attempt.input.provenance.inputSHA256 { return preferred }
        guard try correctedTranscript(episodeID: attempt.episodeID)?.id == attempt.id else { throw AIContentError.staleAttempt }
        let canonical = try knowledgeEpisodeInput(episodeID: attempt.episodeID, preferCorrected: false)
        guard canonical.fingerprint == attempt.input.provenance.inputSHA256 else { throw AIContentError.staleAttempt }
        return canonical
    }

    /// Exact full input identity must still match the confirmed task. A route or
    /// metadata change cannot turn a partially cached task into different content.
    func requireKnowledgeInput(_ snapshot: KnowledgeEpisodeInput, attempt: AIBundleAttempt) throws {
        guard snapshot.fingerprint == attempt.input.provenance.inputSHA256,
              snapshot.source.taskID == attempt.input.sourceTaskID,
              snapshot.source.revision == attempt.input.sourceRevision,
              snapshot.source.rawSHA256 == attempt.input.sourceSHA256 else { throw AIContentError.staleAttempt }
        _ = try requireResponsesAIBundle(attempt)
    }

    private static func knowledgeLanguage(_ language: String?) -> String {
        if language == "en" {
            return "本集逐字稿主要为英文。summary、takeaways、outline、mindmap、keywords、highlights、qa 和 coverage 的可读文本全部使用英文；不要把英文内容翻译成中文。保留节目中出现的英文人名、品牌、产品、机构和技术术语原文，除非逐字稿本身明确给出另一种名称。翻译只在用户主动触发整集翻译时进行。"
        }
        if language == "zh" || language?.hasPrefix("zh-") == true {
            return "本集逐字稿主要为中文。summary、takeaways、outline、mindmap、keywords、highlights、qa 和 coverage 使用自然、凝练的中文；保留英文品牌、人名和技术术语的原文拼写，不要将它们按读音臆写成新的词。"
        }
        // No invented Chinese-language classification for an unknown ASR language.
        return "保留逐字稿的原始语言生成所有可读文本，不要翻译；保留人名、品牌和术语的原文拼写。"
    }
}
