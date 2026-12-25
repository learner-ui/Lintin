import CryptoKit
import Foundation

public enum EpisodeAnswerError: Error { case transcriptRequired, retrievalRequired, noEvidence, invalidInput, staleSource }

struct EpisodeAnswerCitation: Codable, Equatable, Sendable {
    let episode_id: Int
    let episode_title: String
    let podcast_title: String
    let podcast_image_url: String?
    let start_seconds: Double
    let end_seconds: Double
    let text: String
    let speaker: String?
    let source_layer: String
    let sentence_ids: [Int]
}

struct EpisodeAnswerContext {
    struct Message: Codable { let role: String; let content: String }
    let source: TranscriptSummary
    let citations: [EpisodeAnswerCitation]
    let fingerprint: String
    var retrieval: TranscriptSearchResult? = nil

    func prompt(question: String, conversation: [Message], catalog: ProductionPromptCatalog) throws -> ProductionPrompt.Rendered {
        guard (2...500).contains(question.unicodeScalars.count), conversation.count <= 8,
              conversation.allSatisfy({ ["user", "assistant"].contains($0.role) && (1...1200).contains($0.content.unicodeScalars.count) }) else {
            throw EpisodeAnswerError.invalidInput
        }
        guard let first = citations.first else { throw EpisodeAnswerError.transcriptRequired }
        // The Web path switches to the episode-scoped retriever at this threshold.
        // This is a source-selection threshold, not a model token budget. Retrieved
        // windows still pass through the provider's actual token-count admission.
        guard retrieval != nil || citations.reduce(0, { $0 + $1.text.unicodeScalars.count }) <= 160_000 else { throw EpisodeAnswerError.retrievalRequired }
        let dialogue = conversation.map { ($0.role == "user" ? "用户" : "助手") + "：" + $0.content }.joined(separator: "\n")
        let coverage = retrieval == nil ? "" : "本轮仅有相关检索片段；不要声称读过或概括了整集。\n"
        let prefix = dialogue.isEmpty ? "" : "最近对话（只用于理解指代，不是事实来源）：\n" + dialogue + "\n\n"
        let blocks = citations.enumerated().map { index, citation in
            "[\(index + 1)] 时间：" + String(format: "%.2f", locale: Locale(identifier: "en_US_POSIX"), citation.start_seconds)
                + " 秒\n原文：" + citation.text
        }.joined(separator: "\n\n")
        return try catalog.prompt("episode.answer").render([
            "conversation_prefix": coverage + prefix, "question": question,
            "source_blocks": first.podcast_title + " / " + first.episode_title + "\n\n" + blocks])
    }

    /// Port of ask/episode_context.py: group complete clauses; preserve all source text.
    static func citations(episodeID: Int, title: String, podcast: String, image: String?,
                          layer: String, segments: [TranscriptSegment]) -> [EpisodeAnswerCitation] {
        var result: [EpisodeAnswerCitation] = [], pending: [TranscriptSegment] = []
        var size = 0
        func flush() {
            guard let first = pending.first, let last = pending.last else { return }
            result.append(.init(episode_id: episodeID, episode_title: title, podcast_title: podcast,
                podcast_image_url: image, start_seconds: first.start, end_seconds: last.end,
                text: pending.map { KnowledgeTextContract.trim($0.text) }.joined(separator: " "),
                speaker: first.speaker, source_layer: layer, sentence_ids: pending.map(\.index)))
            pending.removeAll(keepingCapacity: true); size = 0
        }
        for segment in segments where !KnowledgeTextContract.trim(segment.text).isEmpty {
            if let first = pending.first, first.speaker != segment.speaker { flush() }
            pending.append(segment); size += segment.text.unicodeScalars.count
            if (size >= 60 || segment.end - pending[0].start >= 15),
               let ending = KnowledgeTextContract.trim(segment.text).last, "。！？.!?\"”".contains(ending) { flush() }
        }
        flush()
        return result
    }
}

extension LibraryDatabase {
    func requireEpisodeAnswerSource(_ context: EpisodeAnswerContext) throws {
        guard let citation = context.citations.first,
              try displayTranscript(episodeID: context.source.episodeID) == context.source,
              let episode = try episode(id: context.source.episodeID),
              episode.title == citation.episode_title, episode.podcastTitle == citation.podcast_title,
              episode.podcastArtworkUrl == citation.podcast_image_url else { throw EpisodeAnswerError.staleSource }
    }

    func episodeTranscriptSegments(source: TranscriptSummary) throws -> [TranscriptSegment] {
        let episodeID = source.episodeID
        var segments: [TranscriptSegment] = []
        for offset in stride(from: 0, to: source.segmentCount, by: 500) {
            segments += try readingTranscriptSegments(episodeID: episodeID, taskID: source.taskID, projectionID: source.projectionID, offset: offset, limit: 500)
        }
        guard segments.count == source.segmentCount else { throw EpisodeAnswerError.staleSource }
        return segments
    }

    func episodeAnswerContext(episodeID: Int, question: String) throws -> EpisodeAnswerContext {
        guard (2...500).contains(question.unicodeScalars.count) else { throw EpisodeAnswerError.invalidInput }
        let full = try episodeAnswerContext(episodeID: episodeID)
        if full.citations.reduce(0, { $0 + $1.text.unicodeScalars.count }) <= 160_000 { return full }
        let retrieval = try retrieveTranscript(question: question, scope: .episode(episodeID))
        guard !retrieval.hits.isEmpty else { throw EpisodeAnswerError.noEvidence }
        guard retrieval.hits.allSatisfy({ $0.source == full.source }) else { throw EpisodeAnswerError.staleSource }
        let selected = EpisodeAnswerContext(source: full.source, citations: retrieval.hits.map(\.citation),
            fingerprint: full.fingerprint, retrieval: retrieval)
        try requireEpisodeAnswerSource(full)
        try requireEpisodeAnswerSource(selected)
        return selected
    }

    func episodeAnswerContext(episodeID: Int) throws -> EpisodeAnswerContext {
        var context: EpisodeAnswerContext!
        try transaction {
            guard let episode = try episode(id: episodeID), let source = try displayTranscript(episodeID: episodeID),
                  source.segmentCount > 0 else { throw EpisodeAnswerError.transcriptRequired }
            let segments = try episodeTranscriptSegments(source: source)
            let citations = EpisodeAnswerContext.citations(episodeID: episodeID, title: episode.title,
                podcast: episode.podcastTitle, image: episode.podcastArtworkUrl,
                layer: source.sourceKind == "transcript_raw" || source.projectionID == nil ? "raw" : "corrected", segments: segments)
            let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
            var bytes = try encoder.encode(source); bytes.append(try encoder.encode(citations))
            context = .init(source: source, citations: citations,
                fingerprint: SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined())
        }
        return context
    }
}
