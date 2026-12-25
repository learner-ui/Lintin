import CryptoKit
import Foundation

enum KnowledgeStageError: Error, Equatable {
    case providerRejected(OpenAIErrorEnvelope)
    case invalidRequest, requestTooLarge, unavailableBudget, mismatchedMeasurement
    case inputLimit, outputLimit, contextLimit, authorityRejected
    case measurementFailed, generationFailed, responseTooLarge, invalidOutput
    case httpStatus(Int), incompleteResponse, emptyResponse
    case requestTimedOut, localEndpointTimedOut, connectionLost
}

/// Immutable complete prompt identity. No credential, Bridge payload or model-name heuristics.
struct KnowledgeStageRequest {
    enum ResponseFormat: String { case jsonObject = "json_object", text }
    let provider: ProviderConfiguration
    let providerRevision: Int
    let prompt: ProductionPrompt.Rendered
    let maximumOutputTokens: Int
    let fingerprint: String
    let responseFormat: ResponseFormat

    init(profile: ProviderProfile, prompt: ProductionPrompt.Rendered, maximumOutputTokens: Int,
         maximumRequestBytes: Int, responseFormat: ResponseFormat = .jsonObject) throws {
        let provider = try profile.configuration.validated()
        guard provider.scope == .llm, provider.enabled, profile.hasCredential, profile.revision > 0,
              !prompt.promptID.isEmpty, !prompt.version.isEmpty, maximumOutputTokens > 0,
              maximumRequestBytes > 0 else { throw KnowledgeStageError.invalidRequest }
        // Include all fields affecting this stage. Wire adapters must meter
        // their complete model request, including system instructions and response format.
        let bytes = try JSONSerialization.data(withJSONObject: [
            "provider_id": provider.id, "revision": profile.revision, "base_url": provider.baseURL,
            "model": provider.model, "prompt_id": prompt.promptID, "prompt_version": prompt.version,
            "system": prompt.system, "user": prompt.user, "response_format": responseFormat.rawValue,
            "maximum_output_tokens": maximumOutputTokens
        ], options: [.sortedKeys, .withoutEscapingSlashes])
        guard bytes.count <= maximumRequestBytes else { throw KnowledgeStageError.requestTooLarge }
        self.provider = provider
        self.providerRevision = profile.revision
        self.prompt = prompt
        self.maximumOutputTokens = maximumOutputTokens
        self.responseFormat = responseFormat
        self.fingerprint = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }
}

/// Model limits for one exact provider revision.
/// `providerCount` (explicitly registered, Responses `input_tokens`) admits a request only after the provider counts
/// it. `characterBounds` is desktop/Web behavior for the current service: no pre-count and no output cap on the wire;
/// each task keeps its own character bound (160,000 source characters, 48,000-character map chunks, …) and a
/// provider context error fails the run without retry.
struct KnowledgeModelLimits: Codable, Equatable, Sendable {
    enum Window: Codable, Equatable, Sendable { case separateInputOutput, shared(totalTokens: Int) }
    enum Admission: String, Codable, Sendable { case providerCount, characterBounds }
    let provider: ProviderConfiguration
    let providerRevision: Int
    let maximumInputTokens: Int
    let maximumOutputTokens: Int
    let window: Window
    let evidenceID: String
    var admission: Admission = .providerCount

    enum CodingKeys: String, CodingKey { case provider, providerRevision, maximumInputTokens, maximumOutputTokens, window, evidenceID, admission }

    init(provider: ProviderConfiguration, providerRevision: Int, maximumInputTokens: Int, maximumOutputTokens: Int,
         window: Window, evidenceID: String, admission: Admission = .providerCount) {
        self.provider = provider; self.providerRevision = providerRevision
        self.maximumInputTokens = maximumInputTokens; self.maximumOutputTokens = maximumOutputTokens
        self.window = window; self.evidenceID = evidenceID; self.admission = admission
    }

    /// Records registered before schema34 carry no admission: they were explicit provider-count registrations.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(provider: try c.decode(ProviderConfiguration.self, forKey: .provider),
                  providerRevision: try c.decode(Int.self, forKey: .providerRevision),
                  maximumInputTokens: try c.decode(Int.self, forKey: .maximumInputTokens),
                  maximumOutputTokens: try c.decode(Int.self, forKey: .maximumOutputTokens),
                  window: try c.decode(Window.self, forKey: .window), evidenceID: try c.decode(String.self, forKey: .evidenceID),
                  admission: try c.decodeIfPresent(Admission.self, forKey: .admission) ?? .providerCount)
    }

    /// The automatic limits of the current service (desktop parity). Token fields are nominal, never sent.
    static func characterBounds(provider: ProviderConfiguration, revision: Int) -> Self {
        .init(provider: provider, providerRevision: revision, maximumInputTokens: 2_000_000, maximumOutputTokens: 131_072,
              window: .separateInputOutput, evidenceID: "desktop-parity/character-bounds", admission: .characterBounds)
    }
}

struct KnowledgeTokenMeasurement {
    enum Method { case providerCount, verifiedTokenizer, estimate, characterBounds }
    let requestFingerprint: String
    let inputTokens: Int
    let method: Method
    let counterVersion: String
    let limits: KnowledgeModelLimits
}

/// Pure admission decision, not a tokenizer, automatic truncation, or fee estimate.
enum KnowledgeContextBudget {
    static func validate(_ measurement: KnowledgeTokenMeasurement, for request: KnowledgeStageRequest) throws {
        let limits = measurement.limits
        guard measurement.requestFingerprint == request.fingerprint,
              limits.provider == request.provider, limits.providerRevision == request.providerRevision else {
            throw KnowledgeStageError.mismatchedMeasurement
        }
        if limits.admission == .characterBounds {
            // Desktop parity: the task's character bound was already applied; nothing is counted before sending.
            guard measurement.method == .characterBounds, request.maximumOutputTokens <= limits.maximumOutputTokens else {
                throw KnowledgeStageError.unavailableBudget
            }
            return
        }
        guard measurement.method != .estimate, measurement.method != .characterBounds,
              !measurement.counterVersion.isEmpty, !limits.evidenceID.isEmpty,
              measurement.inputTokens >= 0, limits.maximumInputTokens > 0, limits.maximumOutputTokens > 0 else {
            throw KnowledgeStageError.unavailableBudget
        }
        guard measurement.inputTokens <= limits.maximumInputTokens else { throw KnowledgeStageError.inputLimit }
        guard request.maximumOutputTokens <= limits.maximumOutputTokens else { throw KnowledgeStageError.outputLimit }
        if case let .shared(totalTokens) = limits.window {
            guard totalTokens > 0 else { throw KnowledgeStageError.unavailableBudget }
            // Subtraction avoids overflow for malformed/adversarial capability values.
            guard measurement.inputTokens <= totalTokens,
                  request.maximumOutputTokens <= totalTokens - measurement.inputTokens else {
                throw KnowledgeStageError.contextLimit
            }
        }
    }
}
