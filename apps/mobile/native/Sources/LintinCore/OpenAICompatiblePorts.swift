import Foundation

/// JSON knowledge stages over the current service (desktop parity): no pre-count, any API mode, desktop JSON-object
/// extraction. Authority, admission of the task's character bound and output validation stay with the executor.
struct OpenAICompatibleKnowledgePort: KnowledgeStagePort {
    let capability: ResponsesKnowledgeCapability
    let settings: ProviderSettingsService
    let transport: any ProviderHTTPTransport
    let maximumRequestBytes: Int

    func measure(_ request: KnowledgeStageRequest) async throws -> KnowledgeTokenMeasurement {
        .init(requestFingerprint: request.fingerprint, inputTokens: 0, method: .characterBounds,
              counterVersion: capability.limits.evidenceID, limits: capability.limits)
    }

    func generate(_ request: KnowledgeStageRequest) async throws -> Data {
        try Task.checkCancellation()
        try KnowledgeContextBudget.validate(try await measure(request), for: request)
        guard request.responseFormat == .jsonObject, request.provider.scope == .llm, request.provider.provider == .openAICompatible else {
            throw ResponsesKnowledgeError.unsupportedCapability
        }
        let secret = try await settings.llmCredential(for: request.provider, revision: request.providerRevision)
        try Task.checkCancellation()
        let client = OpenAICompatibleClient(configuration: request.provider, apiKey: secret, transport: transport,
                                            maximumRequestBytes: maximumRequestBytes, requestTimeout: 240)
        let result: OpenAICompatibleClient.Result
        if transport is any ProviderHTTPStreamingTransport, let taskID = ProcessingTrace.context?.taskID {
            let progress = KnowledgeResponseProgress.shared
            let transfer = await progress.begin(taskID: taskID.uuidString, expectedBytes: request.prompt.user.utf8.count)
            do {
                result = try await client.generateStream(system: request.prompt.system, user: request.prompt.user) { delta in
                    try Task.checkCancellation()
                    await progress.received(transfer, bytes: delta.utf8.count)
                }
                await progress.finish(transfer)
            } catch { await progress.finish(transfer); throw error }
        } else {
            result = try await client.generate(system: request.prompt.system, user: request.prompt.user, json: true)
        }
        try Task.checkCancellation()
        return try ModelJSONObject.extract(result.text)
    }
}

enum KnowledgePorts {
    /// Explicit provider-count registrations keep the strict Responses adapter; the current service's automatic
    /// capability follows desktop semantics.
    static func make(capability: ResponsesKnowledgeCapability, settings: ProviderSettingsService,
                     transport: (any ProviderHTTPTransport)?, maximumRequestBytes: Int = 8 * 1024 * 1024,
                     maximumResponseBytes: Int = 8 * 1024 * 1024) throws -> any KnowledgeStagePort {
        switch capability.limits.admission {
        case .providerCount:
            return try ResponsesKnowledgePort(capability: capability, settings: settings, transport: transport,
                                              maximumRequestBytes: maximumRequestBytes, maximumResponseBytes: maximumResponseBytes)
        case .characterBounds:
            return OpenAICompatibleKnowledgePort(capability: capability, settings: settings,
                transport: transport ?? ProviderHTTPClient(maximumResponseBytes: maximumResponseBytes), maximumRequestBytes: maximumRequestBytes)
        }
    }
}

/// Grounded text answers (Episode Chat, Library Ask), streamed.
protocol GroundedAnswerPort {
    func answer(_ request: KnowledgeStageRequest, requireCurrentAuthority: @Sendable () async throws -> Void,
                willGenerate: @Sendable () async throws -> Void,
                onDelta: @Sendable (String) async throws -> Void) async throws -> ResponsesTextResult
}

extension ResponsesGroundedAnswerPort: GroundedAnswerPort {}

/// Desktop streaming over the current service: Responses stream, or Chat Completions stream (fallback in `auto`).
/// The answer text keeps the Responses adapter's 512 KiB bound; every delta re-checks authority first.
struct OpenAICompatibleAnswerPort: GroundedAnswerPort {
    let capability: ResponsesKnowledgeCapability
    let settings: ProviderSettingsService
    let transport: any ProviderHTTPStreamingTransport
    var maximumRequestBytes = 8 * 1024 * 1024
    var maximumTextBytes = 512 * 1024

    func answer(_ request: KnowledgeStageRequest, requireCurrentAuthority: @Sendable () async throws -> Void,
                willGenerate: @Sendable () async throws -> Void,
                onDelta: @Sendable (String) async throws -> Void) async throws -> ResponsesTextResult {
        guard request.responseFormat == .text, ["episode.answer", "library.ask"].contains(request.prompt.promptID),
              request.provider.provider == .openAICompatible else { throw ResponsesTextError.unsupportedCapability }
        try KnowledgeContextBudget.validate(.init(requestFingerprint: request.fingerprint, inputTokens: 0, method: .characterBounds,
            counterVersion: capability.limits.evidenceID, limits: capability.limits), for: request)
        try await requireCurrentAuthority()
        let secret = try await settings.llmCredential(for: request.provider, revision: request.providerRevision)
        try Task.checkCancellation()
        let client = OpenAICompatibleClient(configuration: request.provider, apiKey: secret, transport: transport,
                                            maximumRequestBytes: maximumRequestBytes)
        try await willGenerate()
        let budget = TextBudget(maximum: maximumTextBytes)
        let result = try await client.stream(system: request.prompt.system, user: request.prompt.user) { delta in
            try Task.checkCancellation()
            try await budget.add(delta)
            try await requireCurrentAuthority()
            try await onDelta(delta)
        }
        try Task.checkCancellation()
        try await requireCurrentAuthority()
        return ResponsesTextResult(responseID: result.responseID ?? "", text: result.text, usage: result.usage)
    }

    private actor TextBudget {
        let maximum: Int
        var used = 0
        init(maximum: Int) { self.maximum = maximum }
        func add(_ delta: String) throws {
            used += delta.utf8.count
            guard used <= maximum else { throw ProviderTransportError.responseTooLarge }
        }
    }
}

enum GroundedAnswerPorts {
    static func make(capability: ResponsesKnowledgeCapability, settings: ProviderSettingsService,
                     transport: any ProviderHTTPStreamingTransport) -> any GroundedAnswerPort {
        switch capability.limits.admission {
        case .providerCount: return ResponsesGroundedAnswerPort(capability: capability, settings: settings, transport: transport)
        case .characterBounds: return OpenAICompatibleAnswerPort(capability: capability, settings: settings, transport: transport)
        }
    }
}

extension KnowledgeModelLimits {
    /// Answer audits name the protocol actually configured: explicit registrations are Responses-only.
    var auditedAPIMode: String { admission == .providerCount ? "responses" : provider.apiMode.rawValue }
    var auditedReasoningEffort: String {
        admission == .providerCount || provider.reasoningEffort == "default" ? "" : provider.reasoningEffort
    }
}
