import Foundation

/// Text-only grounded Episode Answer / Library Ask: count the exact prompt, then stream one Responses request.
/// No JSON parser, bundle publishing, automatic retry or endpoint fallback.
struct ResponsesGroundedAnswerPort {
    let capability: ResponsesKnowledgeCapability
    let settings: ProviderSettingsService
    let transport: any ProviderHTTPStreamingTransport
    let maximumRequestBytes: Int

    init(capability: ResponsesKnowledgeCapability, settings: ProviderSettingsService,
         transport: any ProviderHTTPStreamingTransport = ProviderHTTPClient(maximumResponseBytes: 8 * 1024 * 1024),
         maximumRequestBytes: Int = 8 * 1024 * 1024) {
        self.capability = capability; self.settings = settings
        self.transport = transport; self.maximumRequestBytes = maximumRequestBytes
    }

    func answer(_ request: KnowledgeStageRequest,
                requireCurrentAuthority: @Sendable () async throws -> Void,
                willGenerate: @Sendable () async throws -> Void = {},
                onDelta: @Sendable (String) async throws -> Void) async throws -> ResponsesTextResult {
        guard request.responseFormat == .text, ["episode.answer", "library.ask"].contains(request.prompt.promptID),
              request.provider.provider == .openAICompatible,
              !capability.protocolEvidenceID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw ResponsesTextError.unsupportedCapability
        }
        try KnowledgeContextBudget.validate(receipt(request, tokens: 0), for: request)
        try await requireCurrentAuthority()
        let countRequest = try await wire(request, generation: false)
        let response = try await transport.send(countRequest)
        try Task.checkCancellation()
        guard (200..<300).contains(response.status) else { throw ProviderTransportError.http(response.status) }
        struct Count: Decodable { let object: String; let input_tokens: Int }
        guard response.data.count <= 32 * 1024,
              let count = try? JSONDecoder().decode(Count.self, from: response.data),
              count.object == "response.input_tokens", count.input_tokens >= 0 else {
            throw ResponsesKnowledgeError.invalidCount
        }
        try KnowledgeContextBudget.validate(receipt(request, tokens: count.input_tokens), for: request)
        try await requireCurrentAuthority()
        let streamRequest = try await wire(request, generation: true)
        let stream = ResponsesTextStream(maximumTextBytes: 512 * 1024)
        try await willGenerate()
        try await transport.stream(streamRequest) { data in
            try Task.checkCancellation()
            return try await stream.consume(data) { delta in
                try await requireCurrentAuthority()
                try await onDelta(delta)
            }
        }
        try Task.checkCancellation()
        try await requireCurrentAuthority()
        return try await stream.result()
    }

    private func receipt(_ request: KnowledgeStageRequest, tokens: Int) -> KnowledgeTokenMeasurement {
        .init(requestFingerprint: request.fingerprint, inputTokens: tokens, method: .providerCount,
              counterVersion: "responses.input_tokens/" + capability.protocolEvidenceID, limits: capability.limits)
    }

    private func wire(_ request: KnowledgeStageRequest, generation: Bool) async throws -> URLRequest {
        guard let base = URL(string: request.provider.baseURL) else { throw ResponsesTextError.unsupportedCapability }
        var payload: [String: Any] = ["model": request.provider.model, "instructions": request.prompt.system,
            "input": request.prompt.user, "text": ["format": ["type": "text"]], "truncation": "disabled"]
        if generation {
            payload["max_output_tokens"] = request.maximumOutputTokens
            payload["stream"] = true; payload["store"] = false
        }
        let body = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys, .withoutEscapingSlashes])
        guard body.count <= maximumRequestBytes else { throw KnowledgeStageError.requestTooLarge }
        var endpoint = base.appendingPathComponent("responses")
        if !generation { endpoint.appendPathComponent("input_tokens") }
        var wire = URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 120)
        wire.httpMethod = "POST"; wire.httpBody = body
        wire.setValue("application/json", forHTTPHeaderField: "Content-Type")
        wire.setValue(generation ? "text/event-stream" : "application/json", forHTTPHeaderField: "Accept")
        let secret = try await settings.llmCredential(for: request.provider, revision: request.providerRevision)
        try Task.checkCancellation()
        wire.setValue("Bearer " + secret, forHTTPHeaderField: "Authorization")
        return wire
    }
}
