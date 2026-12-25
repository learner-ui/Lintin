import Foundation

public enum AIContentError: Error, Equatable {
    case confirmationRequired, invalidInput, transcriptRequired, conflict, staleAttempt, invalidBundle
}

/// Storage envelope only. Mirrors knowledge_pipeline.validate_knowledge_reduce_output.
/// P6 must also port chapter/source/coverage semantic validation before exposing a provider publisher.
/// Internal native API: no Bridge or UI endpoint accepts arbitrary bundles.
struct KnowledgeBundleEnvelope: Equatable, Sendable {
    let json: String

    init(data: Data) throws {
        guard !data.isEmpty, data.count <= 16 * 1024 * 1024,
              let text = String(data: data, encoding: .utf8), !text.contains("\0"),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              (try? KnowledgeOutputShape.validate(object)) != nil else {
            throw AIContentError.invalidBundle
        }
        // Preserve all fields and exact bytes, including source anchors and future optional fields.
        json = text
    }
}

struct AIBundleProvenance: Codable, Equatable, Sendable {
    let providerID: String
    let model: String
    let promptVersion: String
    let inputSHA256: String

    func validate() throws {
        guard UUID(uuidString: providerID)?.uuidString == providerID,
              [model, promptVersion].allSatisfy({ !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && $0.utf8.count <= 256 && !$0.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) }),
              inputSHA256.count == 64, inputSHA256.allSatisfy({ "0123456789abcdef".contains($0) }) else {
            throw AIContentError.invalidInput
        }
    }
}

struct AIBundleInput: Codable, Equatable, Sendable {
    /// A confirmed transcription→AI handoff keeps the original native start time.
    /// Nil means an AI-only run; legacy JSON decodes without this field.
    var processingStartedAt: Double? = nil
    let sourceTaskID: String
    let sourceRevision: Int
    let sourceSHA256: String
    let provenance: AIBundleProvenance
}

struct AIBundleAttempt: Equatable, Sendable {
    let id: String
    let episodeID: Int
    let generation: Int
    let input: AIBundleInput
    let status: String
}

struct StoredAIBundle: Equatable, Sendable {
    let attempt: AIBundleAttempt
    let envelope: KnowledgeBundleEnvelope
    let sourceAvailable: Bool
}
