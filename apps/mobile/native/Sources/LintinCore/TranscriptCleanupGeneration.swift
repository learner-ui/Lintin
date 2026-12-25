import CryptoKit
import Foundation

/// A real transcript.cleanup stage on the existing confirmed, metered task.
/// No new provider facade, hidden retry, web search or raw-ASR mutation.
struct TranscriptCleanupGeneration {
    let catalog: ProductionPromptCatalog
    let runner: KnowledgeStepRunner
    let profile: ProviderProfile
    let maximumOutputTokens: Int
    let maximumRequestBytes: Int
    var maximumConcurrentBatches = 2
    var maximumPacketRows = 64
    var maximumPacketCharacters = 12_000

    struct Result {
        let segments: [[String: Any]]
        let auditJSON: String
        let sha256: String
        let promptVersion: String
        fileprivate init(segments: [[String: Any]], auditJSON: String, sha256: String, promptVersion: String) {
            self.segments = segments; self.auditJSON = auditJSON; self.sha256 = sha256; self.promptVersion = promptVersion
        }
    }

    static func json(_ value: Any) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes, .fragmentsAllowed]), as: UTF8.self)
    }

    static func batches(_ segments: [TranscriptSegment], maximumCharacters: Int = 48_000) throws -> [[[String: Any]]] {
        var batches: [[[String: Any]]] = [], current: [[String: Any]] = [], count = 0
        for segment in segments {
            let item: [String: Any] = ["segment_id": String(segment.index), "start_seconds": segment.start,
                "end_seconds": segment.end, "speaker": segment.speaker as Any? ?? NSNull(), "raw_text": segment.text,
                "candidate_text": TranscriptCleanupValidation.normalize(segment.text)]
            // The six-field Python json.dumps shape includes eleven separator
            // spaces and floating timestamps. Strings are counted after escaping.
            let size = try json(item).unicodeScalars.count + 11
                + String(segment.start).count - json(segment.start).count
                + String(segment.end).count - json(segment.end).count
            if !current.isEmpty && count + size > maximumCharacters { batches.append(current); current = []; count = 0 }
            current.append(item); count += size
        }
        if !current.isEmpty { batches.append(current) }
        return batches
    }

    func generate(_ input: KnowledgeEpisodeInput, segments: [TranscriptSegment]) async throws -> Result {
        let definition = try catalog.prompt("transcript.cleanup")
        let initialBatches = try Self.batches(segments)
        guard !initialBatches.isEmpty, segments.count == input.source.segmentCount else { throw KnowledgeStageError.invalidRequest }
        let meta = input.input.sourceMeta
        let title = input.input.episodeTitle, podcast = meta["podcast"] as? String ?? "", author = meta["podcast_author"] as? String ?? ""
        let notes = meta["show_notes"] as? String ?? "", language = meta["transcript_language"] as? String ?? "und"
        let fullExcerpt = initialBatches.flatMap { $0 }.compactMap { $0["candidate_text"] as? String }.joined(separator: " ")
        let excerpt = fullExcerpt.unicodeScalars.count > 12000
            ? String(fullExcerpt.unicodeScalars.prefix(6000)) + "\n…\n" + String(fullExcerpt.unicodeScalars.suffix(6000)) : fullExcerpt
        let terms = [title, podcast, author], verified = terms + [notes]
        let latin = TranscriptCleanupNumbers.matches(#"\b[A-Z][A-Za-z0-9]*(?:[ .'-][A-Za-z0-9]+){0,3}\b"#, (verified + [excerpt]).joined(separator: " "))
        let glossary: [String: Any] = ["latin_terms": Array(Set(latin.map(KnowledgeTextContract.trim).filter { $0.unicodeScalars.count >= 2 })).sorted().prefix(80).map { $0 },
            "episode_title": title, "podcast_title": podcast, "podcast_author": author, "transcript_language": language,
            "show_notes": notes, "show_notes_format": meta["show_notes_format"] ?? "rss_description",
            "transcript_context_excerpt": excerpt, "verified_context": verified]
        func makeRequest(_ batch: [[String: Any]], _ index: Int, _ count: Int, recovery: Bool = false, packet: Int? = nil, packetCount: Int? = nil) throws -> KnowledgeStageRequest {
            var sourceMeta = meta
            sourceMeta["base_corrected_sha256"] = input.fingerprint
            sourceMeta["batch_index"] = index + 1; sourceMeta["batch_count"] = count
            sourceMeta["full_transcript_sent"] = count == 1; sourceMeta["fidelity_mode"] = "segment_preserving"
            if recovery { sourceMeta["full_transcript_sent"] = false; sourceMeta["recovery_parts"] = 2 }
            if let packet, let packetCount {
                sourceMeta["full_transcript_sent"] = false
                sourceMeta["packet_index"] = packet + 1; sourceMeta["packet_count"] = packetCount
            }
            let prompt = try definition.render(["source_meta_json": Self.json(sourceMeta), "glossary_json": Self.json(glossary),
                "segments_json": Self.json(batch), "language_instructions": input.input.languageInstructions])
            return try KnowledgeStageRequest(profile: profile, prompt: prompt, maximumOutputTokens: maximumOutputTokens, maximumRequestBytes: maximumRequestBytes)
        }
        let plan = try await KnowledgeBatchAdmission.plan(initialBatches, makeRequest: { try makeRequest($0, $1, $2) },
            admit: { try await runner.admitBatchForPlanning($0) })
        let batches = plan.map(\.items)
        let correctionVersion = definition.version + ":correction-v1"
        typealias Work = (rows: [[String: Any]], request: KnowledgeStageRequest, key: String, parent: Int, packet: Int?, count: Int?)
        var work: [Work] = []
        for (index, item) in plan.enumerated() {
            let parent = "transcript.cleanup.\(index + 1)"
            let cached = try await runner.canReuseEditorial(key: parent, request: item.request, correctionVersion: correctionVersion)
            let legacyRecovery = try await runner.hasStep(parent + ".part.1")
            let packets = cached || legacyRecovery ? [item.items] : try TranscriptCleanupPackets.split(item.items,
                maximumRows: maximumPacketRows, maximumCharacters: maximumPacketCharacters)
            for (n, rows) in packets.enumerated() {
                let split = packets.count > 1
                let request = split ? try makeRequest(rows, index, batches.count, packet: n, packetCount: packets.count) : item.request
                let key = split ? parent + ".packet.\(n + 1)" : parent
                try await runner.prepare(key: key, request: request)
                work.append((rows, request, key, index, split ? n : nil, split ? packets.count : nil))
            }
        }
        // Schedule the actual HTTP packets in two slots. Failure drains only the
        // submitted peer; it must not secretly start its remaining sibling packets.
        let jobs = work
        let outputs = try await KnowledgeBatchExecution.run(count: jobs.count, concurrency: maximumConcurrentBatches) { index in
            let job = jobs[index]
            let context = verified + [excerpt] + batches[job.parent].compactMap { $0["candidate_text"] as? String }
            return try await TranscriptCleanupRecovery.run(key: job.key, batch: job.rows, request: job.request,
                runner: runner, maximumRequestBytes: maximumRequestBytes,
                correctionVersion: correctionVersion,
                correctionInstructions: "这是逐字稿忠实审校。逐项核对本批全部 segment_id：必须是原输入的字符串ID，完整、唯一、不增不减。corrected_text 必须为1至12000字符的非空字符串，保留原话，不能用摘要代替；decision 只能是 changed 或 unchanged。changes 必须是数组，每项符合既有类型、证据与置信度约束。entity_candidates 是可选数组：没有候选请用 []；不要填 null，source_text/candidate_text 为1至160字符、context_hint 最多240字符、confidence 为0至1的数字。没有可靠修改证据时保持 candidate_text 原文及 changes: []。只返回完整JSON，不附加Markdown。",
                makeRequest: { try makeRequest($0, job.parent, batches.count, recovery: true,
                    packet: job.packet, packetCount: job.count) }) { value, sources in
                let validated = try TranscriptCleanupValidation.validate(value, sources: sources, context: context)
                return TranscriptCleanupValidation.applyContext(validated, terms: terms)
            }
        }
        let corrected = outputs.flatMap { $0["segments"] as! [[String: Any]] }
        let audit = try Self.json(["task": "transcript.cleanup", "prompt_version": definition.version,
            "entity_resolution_mode": "local_context_only", "batches": outputs])
        let hash = SHA256.hash(data: Data(audit.utf8)).map { String(format: "%02x", $0) }.joined()
        return .init(segments: corrected, auditJSON: audit, sha256: hash, promptVersion: definition.version)
    }
}
