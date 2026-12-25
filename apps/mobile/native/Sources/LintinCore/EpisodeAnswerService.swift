import Foundation

public enum EpisodeAnswerEvent: Sendable {
    case sources(String)
    case delta(String)
}

/// Process-owned current-episode Chat, independent from knowledge generation.
/// Explicit confirmation is required for every answer; interrupted streams never resume.
public actor EpisodeAnswerService {
    private let database: LibraryDatabase
    private let writer: NativeDatabaseWriter
    private let settings: ProviderSettingsService
    private let transport: any ProviderHTTPStreamingTransport
    private let catalog: ProductionPromptCatalog
    private var worker: Task<String, Error>?
    private var workerID: String?
    private var workerEpisodeID: Int?
    private var foreground = true
    private var cancelledBeforeStart: Set<String> = []

    public init(writer: NativeDatabaseWriter, settings: ProviderSettingsService) throws {
        self.writer = writer; self.settings = settings
        transport = ProviderHTTPClient(maximumResponseBytes: 8 * 1024 * 1024)
        database = try LibraryDatabase(url: writer.url, writer: writer)
        catalog = try .bundled()
        try database.recoverEpisodeAnswers()
    }

    init(writer: NativeDatabaseWriter, settings: ProviderSettingsService,
         transport: any ProviderHTTPStreamingTransport) throws {
        self.writer = writer; self.settings = settings; self.transport = transport
        database = try LibraryDatabase(url: writer.url, writer: writer)
        catalog = try .bundled()
        try database.recoverEpisodeAnswers()
    }

    public func answer(episodeID: Int, requestID: String, capabilityID: String, historyRevision: Int,
                       question: String, conversationJSON: String, confirmed: Bool,
                       onEvent: @escaping @Sendable (EpisodeAnswerEvent) async throws -> Void) async throws -> String {
        guard confirmed else { throw EpisodeAnswerRunError.confirmationRequired }
        guard UUID(uuidString: requestID)?.uuidString == requestID else { throw EpisodeAnswerRunError.invalidInput }
        guard await settings.usesWriter(writer) else { throw EpisodeAnswerRunError.invalidInput }
        try Task.checkCancellation()
        if cancelledBeforeStart.remove(requestID) != nil { throw CancellationError() }
        guard foreground, worker == nil else { throw EpisodeAnswerRunError.busy }
        let conversation = try JSONDecoder().decode([EpisodeAnswerContext.Message].self, from: Data(conversationJSON.utf8))
        let source = try database.episodeAnswerContext(episodeID: episodeID, question: question)
        let capability = try database.requireActiveResponsesCapability(id: capabilityID).capability
        let limits = capability.limits
        let prompt = try source.prompt(question: question, conversation: conversation, catalog: catalog)
        let request = try KnowledgeStageRequest(profile: .init(configuration: limits.provider,
            revision: limits.providerRevision, hasCredential: true), prompt: prompt,
            maximumOutputTokens: limits.maximumOutputTokens, maximumRequestBytes: 8 * 1024 * 1024, responseFormat: .text)
        try database.reserveEpisodeAnswer(id: requestID, historyRevision: historyRevision, source: source,
                                          request: request, capabilityID: capabilityID)
        let task = Task { try await self.execute(id: requestID, question: question, source: source,
                                                request: request, capability: capability, onEvent: onEvent) }
        workerID = requestID; workerEpisodeID = episodeID; worker = task
        defer { if workerID == requestID { worker = nil; workerID = nil; workerEpisodeID = nil } }
        return try await withTaskCancellationHandler(operation: { try await task.value }, onCancel: { task.cancel() })
    }

    public func cancel(requestID: String) throws {
        guard UUID(uuidString: requestID)?.uuidString == requestID else { throw EpisodeAnswerRunError.invalidInput }
        if workerID == requestID {
            worker?.cancel()
            try database.endEpisodeAnswer(id: requestID, cancelled: true, code: "USER_CANCELLED")
        } else if try database.query("SELECT id FROM episode_answer_runs WHERE id=?", [requestID]).isEmpty {
            // Bridge cancellation may arrive before its matching start dispatch.
            cancelledBeforeStart.insert(requestID)
        }
    }

    public func historyCleared(episodeID: Int) {
        if workerEpisodeID == episodeID { worker?.cancel() }
    }

    public func suspend() async {
        foreground = false
        worker?.cancel()
        // Observe the terminal result; answer() owns propagation and the durable outcome.
        _ = await worker?.result
    }

    public func becameActive() { foreground = true }

    private func requireCurrent(id: String, source: EpisodeAnswerContext) throws {
        try Task.checkCancellation()
        guard foreground else { throw CancellationError() }
        try database.requireEpisodeAnswer(id: id, source: source)
    }

    private func begin(id: String, source: EpisodeAnswerContext) throws {
        try requireCurrent(id: id, source: source)
        try database.beginEpisodeAnswer(id: id, source: source)
    }

    private func execute(id: String, question: String, source: EpisodeAnswerContext, request: KnowledgeStageRequest,
                         capability: ResponsesKnowledgeCapability,
                         onEvent: @escaping @Sendable (EpisodeAnswerEvent) async throws -> Void) async throws -> String {
        let started = Date()
        do {
            try requireCurrent(id: id, source: source)
            let citationsJSON = String(decoding: try JSONEncoder().encode(source.citations), as: UTF8.self)
            try await onEvent(.sources(citationsJSON))
            let port = GroundedAnswerPorts.make(capability: capability, settings: settings, transport: transport)
            let result = try await port.answer(request,
                requireCurrentAuthority: { try await self.requireCurrent(id: id, source: source) },
                willGenerate: { try await self.begin(id: id, source: source) },
                onDelta: { try await onEvent(.delta($0)) })
            try requireCurrent(id: id, source: source)
            guard result.text.unicodeScalars.count <= 100_000 else { throw ProviderTransportError.responseTooLarge }
            let payload: [String: Any] = ["question": question, "answer": result.text, "mode": "ai-grounded-retrieval",
                "citations": try JSONSerialization.jsonObject(with: Data(citationsJSON.utf8)),
                "ai": ["run_id": id, "provider": request.provider.name, "model": request.provider.model,
                       "api_mode": capability.limits.auditedAPIMode, "reasoning_effort": capability.limits.auditedReasoningEffort, "latency_ms": Int(Date().timeIntervalSince(started) * 1000)],
                "retrieval": ["configured_mode": "native_lexical",
                              "active_pipeline": source.retrieval == nil ? "episode_transcript" : "local_fts5",
                              "method": source.retrieval == nil ? "full_transcript" : "fts5_bm25",
                              "coverage": source.retrieval == nil ? "full_transcript" : "retrieved_passages",
                              "run_id": source.retrieval?.id as Any? ?? NSNull(),
                              "source_count": source.citations.count]]
            let json = String(decoding: try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]), as: UTF8.self)
            try database.completeEpisodeAnswer(id: id, source: source, responseID: result.responseID, resultJSON: json)
            return json
        } catch {
            // Never persist untrusted provider error bodies or credentials. A storage
            // failure is propagated instead of pretending the terminal audit succeeded.
            try database.endEpisodeAnswer(id: id, cancelled: error is CancellationError,
                                          code: error is CancellationError ? "CANCELLED" : "ANSWER_NOT_COMPLETED")
            throw error
        }
    }
}
