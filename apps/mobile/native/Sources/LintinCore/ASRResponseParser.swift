import Foundation

enum ASRResponseParser {
    /// Immutable provider word clocks for the separate reading projection.
    static func timedWords(_ data: Data, provider: ProviderKind) throws -> [ASRSentenceSegments.Word] {
        switch provider {
        case .assemblyAI:
            let response = try JSONDecoder().decode(AssemblyResponse.self, from: data)
            guard response.status == "completed" else { throw ASRTransportError.invalidResponse }
            return (response.words ?? []).map { .init(text: $0.text, start: $0.start / 1000, end: $0.end / 1000, speaker: $0.speaker) }
        case .elevenLabs:
            return try JSONDecoder().decode(ElevenResponse.self, from: data).words.compactMap {
                guard let start = $0.start, let end = $0.end else { return nil }
                return .init(text: $0.text, start: start, end: end, speaker: $0.speaker_id, kind: $0.type)
            }
        case .openAICompatible: return []
        }
    }
    private struct AssemblyResponse: Decodable {
        let status: String
        let text: String?
        let language_code: String?
        let utterances: [AssemblySpan]?
        let words: [AssemblySpan]?
    }
    private struct AssemblySpan: Decodable { let start: Double; let end: Double; let text: String; let speaker: String? }
    private struct ElevenResponse: Decodable { let text: String; let language_code: String?; let words: [ElevenWord] }
    private struct ElevenWord: Decodable {
        let text: String; let start: Double?; let end: Double?; let speaker_id: String?; let type: String
    }

    static func assemblyAI(_ data: Data) throws -> ASRTranscriptResult {
        do {
            let response = try JSONDecoder().decode(AssemblyResponse.self, from: data)
            guard response.status == "completed" else { throw ASRTransportError.invalidResponse }
            let sentences = try ASRSentenceSegments.build((response.words ?? []).map {
                .init(text: $0.text, start: $0.start / 1000, end: $0.end / 1000, speaker: $0.speaker)
            })
            let spans = sentences.isEmpty ? (response.utterances ?? []).map {
                ASRSpan(start: $0.start / 1000, end: $0.end / 1000, text: $0.text, speaker: $0.speaker)
            } : sentences
            guard response.text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty != false || !spans.isEmpty else {
                throw ASRTransportError.invalidResponse
            }
            let result = ASRTranscriptResult(rawResponse: data, spans: spans, language: response.language_code)
            _ = try result.validate()
            return result
        } catch { throw ASRTransportError.invalidResponse }
    }

    static func elevenLabs(_ data: Data) throws -> ASRTranscriptResult {
        do {
            let response = try JSONDecoder().decode(ElevenResponse.self, from: data)
            var words: [ASRSentenceSegments.Word] = []
            for word in response.words {
                guard let start = word.start, let end = word.end else { continue }
                words.append(.init(text: word.text, start: start, end: end, speaker: word.speaker_id, kind: word.type))
            }
            let spans = try ASRSentenceSegments.build(words)
            guard response.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !spans.isEmpty else {
                throw ASRTransportError.invalidResponse
            }
            let result = ASRTranscriptResult(rawResponse: data, spans: spans, language: response.language_code)
            _ = try result.validate()
            return result
        } catch { throw ASRTransportError.invalidResponse }
    }
}
