import Foundation

/// Explicitly supplied for a tested endpoint/model/revision. No brand or model-name inference.
/// This describes Responses + input_tokens + JSON-object support, not Chat Completions.
struct ResponsesKnowledgeCapability: Codable, Equatable, Sendable {
    let limits: KnowledgeModelLimits
    let protocolEvidenceID: String
}

enum ResponsesKnowledgeError: Error, Equatable {
    case unsupportedCapability, invalidCount, invalidResponse, incomplete, refused
}

/// Internal JSON knowledge stages only. The executor owns user/attempt authority and admission.
/// No retries, endpoint fallback, tools, history, automatic truncation or UI-triggered probe.
/// Wire contracts: openai/openai-python src/openai/{resources/responses/input_tokens.py,
/// types/responses/input_token_count_params.py,response_create_params.py,response.py}.
/// Official source: https://github.com/openai/openai-python (retrieved 2026-09-27).
struct ResponsesKnowledgePort: KnowledgeStagePort {
    private let capability: ResponsesKnowledgeCapability
    private let settings: ProviderSettingsService
    private let transport: any ProviderHTTPTransport
    private let maximumRequestBytes: Int
    private let maximumResponseBytes: Int

    init(capability: ResponsesKnowledgeCapability, settings: ProviderSettingsService,
         transport: (any ProviderHTTPTransport)? = nil,
         maximumRequestBytes: Int = 8 * 1024 * 1024, maximumResponseBytes: Int = 8 * 1024 * 1024) throws {
        guard maximumRequestBytes > 0, maximumResponseBytes > 0,
              maximumRequestBytes <= 32 * 1024 * 1024, maximumResponseBytes <= 32 * 1024 * 1024,
              !capability.protocolEvidenceID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw ResponsesKnowledgeError.unsupportedCapability
        }
        self.capability = capability
        self.settings = settings
        self.maximumRequestBytes = maximumRequestBytes
        self.maximumResponseBytes = maximumResponseBytes
        self.transport = transport ?? ProviderHTTPClient(maximumResponseBytes: maximumResponseBytes)
    }

    func measure(_ request: KnowledgeStageRequest) async throws -> KnowledgeTokenMeasurement {
        let data = try await send(request, generation: false)
        struct Count: Decodable { let object: String; let input_tokens: Int }
        guard let count = try? JSONDecoder().decode(Count.self, from: data),
              count.object == "response.input_tokens", count.input_tokens >= 0 else {
            throw ResponsesKnowledgeError.invalidCount
        }
        return receipt(request, inputTokens: count.input_tokens)
    }

    func generate(_ request: KnowledgeStageRequest) async throws -> Data {
        try Self.outputJSON(try await send(request, generation: true))
    }

    private func receipt(_ request: KnowledgeStageRequest, inputTokens: Int) -> KnowledgeTokenMeasurement {
        .init(requestFingerprint: request.fingerprint, inputTokens: inputTokens, method: .providerCount,
              counterVersion: "responses.input_tokens/" + capability.protocolEvidenceID, limits: capability.limits)
    }

    private func send(_ request: KnowledgeStageRequest, generation: Bool) async throws -> Data {
        try Task.checkCancellation()
        // Validate capability identity and structural limits before any credential or text leaves Native.
        try KnowledgeContextBudget.validate(receipt(request, inputTokens: 0), for: request)
        guard request.responseFormat == .jsonObject, request.provider.scope == .llm, request.provider.provider == .openAICompatible,
              let base = URL(string: request.provider.baseURL) else {
            throw ResponsesKnowledgeError.unsupportedCapability
        }
        // Identical model input and response-format framing for counting and generation.
        var payload: [String: Any] = ["model": request.provider.model, "instructions": request.prompt.system,
            "input": request.prompt.user, "text": ["format": ["type": "json_object"]], "truncation": "disabled"]
        if generation {
            payload["max_output_tokens"] = request.maximumOutputTokens
            payload["stream"] = false
            payload["store"] = false
        }
        let body = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys, .withoutEscapingSlashes])
        guard body.count <= maximumRequestBytes else { throw KnowledgeStageError.requestTooLarge }
        var endpoint = base.appendingPathComponent("responses")
        if !generation { endpoint.appendPathComponent("input_tokens") }
        var wire = URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: generation ? 240 : 120)
        wire.httpMethod = "POST"; wire.httpBody = body
        wire.setValue("application/json", forHTTPHeaderField: "Content-Type")
        wire.setValue("application/json", forHTTPHeaderField: "Accept")
        let secret = try await settings.llmCredential(for: request.provider, revision: request.providerRevision)
        try Task.checkCancellation()
        wire.setValue("Bearer " + secret, forHTTPHeaderField: "Authorization")
        let response: ProviderHTTPResponse
        do { response = try await transport.send(wire) }
        catch is CancellationError { throw CancellationError() }
        catch let error as ProviderTransportError { throw error }
        catch {
            try Task.checkCancellation()
            throw ProviderTransportError.unavailable
        }
        try Task.checkCancellation()
        guard (200..<300).contains(response.status) else { throw ProviderTransportError.http(response.status) }
        guard !response.data.isEmpty, response.data.count <= maximumResponseBytes else {
            throw ProviderTransportError.responseTooLarge
        }
        return response.data
    }

    private static func outputJSON(_ data: Data) throws -> Data {
        guard let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            throw ResponsesKnowledgeError.invalidResponse
        }
        try OpenAIErrorEnvelope.reject(root)
        guard root["object"] as? String == "response", let id = root["id"] as? String, !id.isEmpty else {
            throw ResponsesKnowledgeError.invalidResponse
        }
        guard root["status"] as? String == "completed" else { throw ResponsesKnowledgeError.incomplete }
        guard root["error"] == nil || root["error"] is NSNull,
              root["incomplete_details"] == nil || root["incomplete_details"] is NSNull,
              let output = root["output"] as? [[String: Any]], !output.isEmpty else {
            throw ResponsesKnowledgeError.invalidResponse
        }
        var text = ""
        var messages = 0
        for item in output {
            if item["type"] as? String == "reasoning" {
                // Do not publish or reuse reasoning; this adapter is stateless, single-turn.
                guard item["status"] == nil || item["status"] is NSNull || item["status"] as? String == "completed" else {
                    throw ResponsesKnowledgeError.incomplete
                }
                continue
            }
            guard item["type"] as? String == "message", item["role"] as? String == "assistant",
                  item["status"] as? String == "completed",
                  item["phase"] == nil || item["phase"] is NSNull || item["phase"] as? String == "final_answer",
                  let content = item["content"] as? [[String: Any]], !content.isEmpty else {
                throw ResponsesKnowledgeError.invalidResponse
            }
            messages += 1
            for part in content {
                if part["type"] as? String == "refusal" { throw ResponsesKnowledgeError.refused }
                guard part["type"] as? String == "output_text", let fragment = part["text"] as? String else {
                    throw ResponsesKnowledgeError.invalidResponse
                }
                text += fragment
            }
        }
        guard messages == 1 else {
            throw ResponsesKnowledgeError.invalidResponse
        }
        // Domain shape/evidence validation remains in KnowledgeStageExecutor's supplied validator.
        // Reuse Web's lossless wrapper extraction; never invent missing JSON/text.
        return try ModelJSONObject.extract(text)
    }
}
