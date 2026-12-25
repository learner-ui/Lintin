import Foundation

/// Explicitly authorized local-library Ask. Reads never generate or resume work.
/// Uses its own task/history, while sharing the actual FTS and Responses transport.
public actor LibraryAskService {
    private let database: LibraryDatabase
    private let writer: NativeDatabaseWriter
    private let settings: ProviderSettingsService
    private let transport: any ProviderHTTPStreamingTransport
    private let catalog: ProductionPromptCatalog
    private var worker: Task<String, Error>?
    private var workerID: String?
    private var foreground = true
    private var cancelledBeforeStart: Set<String> = []

    public init(writer: NativeDatabaseWriter, settings: ProviderSettingsService) throws {
        self.writer=writer; self.settings=settings
        transport=ProviderHTTPClient(maximumResponseBytes: 8 * 1024 * 1024)
        database=try LibraryDatabase(url: writer.url, writer: writer); catalog=try .bundled()
        try database.execute("UPDATE library_ask_runs SET status=CASE WHEN status='IN_FLIGHT' THEN 'RESULT_UNKNOWN' ELSE 'CANCELLED' END,safe_error='PROCESS_INTERRUPTED',finished_at=? WHERE status IN ('PREPARING','IN_FLIGHT')", [String(Date().timeIntervalSince1970)])
    }

    init(writer: NativeDatabaseWriter, settings: ProviderSettingsService, transport: any ProviderHTTPStreamingTransport) throws {
        self.writer=writer; self.settings=settings; self.transport=transport
        database=try LibraryDatabase(url: writer.url, writer: writer); catalog=try .bundled()
        try database.execute("UPDATE library_ask_runs SET status=CASE WHEN status='IN_FLIGHT' THEN 'RESULT_UNKNOWN' ELSE 'CANCELLED' END,safe_error='PROCESS_INTERRUPTED',finished_at=? WHERE status IN ('PREPARING','IN_FLIGHT')", [String(Date().timeIntervalSince1970)])
    }

    public func history() throws -> String { try database.libraryAskHistoryJSON() }
    public func saved(id: String? = nil, question: String? = nil) throws -> String? {
        try database.libraryAskSavedJSON(id: id, question: question)
    }

    /// Share persisted content, not a device-only URL or a fresh model request.
    public func shareText(id: String) throws -> String {
        struct Saved: Decodable { let question: String; let answer: String; let citations: [EpisodeAnswerCitation] }
        guard let json = try saved(id: id) else { throw LibraryAskError.invalidInput }
        let value = try JSONDecoder().decode(Saved.self, from: Data(json.utf8))
        let sources = value.citations.enumerated().map { index, source in
            let seconds = Int(source.start_seconds)
            let timestamp = String(format: "%02d:%02d", seconds / 60, seconds % 60)
            return "\(index + 1). \(source.podcast_title) / \(source.episode_title) · \(timestamp) — \(source.text)"
        }
        return (["# " + value.question, value.answer, "## 来源"] + sources).joined(separator: "\n\n")
    }

    public func answer(requestID: String, question: String, capabilityID: String, confirmed: Bool) async throws -> String {
        guard confirmed else { throw LibraryAskError.confirmationRequired }
        guard UUID(uuidString: requestID)?.uuidString == requestID, (2...500).contains(question.unicodeScalars.count),
              await settings.usesWriter(writer) else { throw LibraryAskError.invalidInput }
        try Task.checkCancellation()
        if cancelledBeforeStart.remove(requestID) != nil { throw CancellationError() }
        guard foreground, worker == nil else { throw LibraryAskError.busy }
        guard try database.query("SELECT id FROM library_ask_runs WHERE id=?", [requestID]).isEmpty else { throw LibraryAskError.duplicateRequest }
        let retrieval = try database.retrieveTranscript(question: question, scope: .library)
        guard !retrieval.hits.isEmpty else {
            return try payload(question: question, answer: "资料库中没有找到可引用的逐字稿证据。请尝试更具体的主题，或先转录相关节目。", retrieval: retrieval, ai: nil)
        }
        let capability = try database.requireActiveResponsesCapability(id: capabilityID).capability
        let blocks = retrieval.hits.enumerated().map { index, hit in
            let c=hit.citation
            return "[\(index+1)] \(c.podcast_title) / \(c.episode_title)\n时间："
                + String(format: "%.2f", locale: Locale(identifier: "en_US_POSIX"), c.start_seconds) + " 秒\n原文：" + c.text
        }.joined(separator: "\n\n")
        let prompt=try catalog.prompt("library.ask").render(["conversation_prefix":"", "question":question,"source_blocks":blocks])
        let limits=capability.limits
        let request=try KnowledgeStageRequest(profile: .init(configuration: limits.provider, revision: limits.providerRevision, hasCredential: true),
            prompt: prompt, maximumOutputTokens: limits.maximumOutputTokens, maximumRequestBytes: 8 * 1024 * 1024, responseFormat: .text)
        try database.reserveLibraryAsk(id: requestID, question: question, retrieval: retrieval, request: request, capabilityID: capabilityID)
        let task=Task { try await self.execute(id: requestID, question: question, retrieval: retrieval, request: request, capability: capability) }
        workerID=requestID; worker=task
        defer { if workerID == requestID { worker=nil; workerID=nil } }
        return try await withTaskCancellationHandler(operation: { try await task.value }, onCancel: { task.cancel() })
    }

    public func cancel(requestID: String) throws {
        guard UUID(uuidString: requestID)?.uuidString == requestID else { throw LibraryAskError.invalidInput }
        if workerID == requestID { worker?.cancel(); try end(id: requestID, cancelled: true) }
        else if try database.query("SELECT id FROM library_ask_runs WHERE id=?", [requestID]).isEmpty { cancelledBeforeStart.insert(requestID) }
    }
    public func suspend() async { foreground=false; worker?.cancel(); _ = await worker?.result }
    public func becameActive() { foreground=true }

    private func requireCurrent(id: String, retrieval: TranscriptSearchResult) throws {
        try Task.checkCancellation()
        guard foreground else { throw CancellationError() }
        try database.requireLibraryAsk(id: id, hits: retrieval.hits)
    }
    private func begin(id: String, retrieval: TranscriptSearchResult) throws {
        try database.transaction {
            try requireCurrent(id: id, retrieval: retrieval)
            try database.execute("UPDATE library_ask_runs SET status='IN_FLIGHT' WHERE id=? AND status='PREPARING'", [id])
            guard try database.query("SELECT changes()").first?[0] == "1" else { throw LibraryAskError.inactive }
        }
    }
    private func end(id: String, cancelled: Bool) throws {
        try database.execute("UPDATE library_ask_runs SET status=?,safe_error=?,finished_at=? WHERE id=? AND status IN ('PREPARING','IN_FLIGHT')",
            [cancelled ? "CANCELLED" : "FAILED", cancelled ? "CANCELLED" : "ASK_NOT_COMPLETED",String(Date().timeIntervalSince1970),id])
    }

    private func execute(id: String, question: String, retrieval: TranscriptSearchResult, request: KnowledgeStageRequest,
                         capability: ResponsesKnowledgeCapability) async throws -> String {
        let start=Date()
        do {
            let port=GroundedAnswerPorts.make(capability: capability, settings: settings, transport: transport)
            let result=try await port.answer(request, requireCurrentAuthority: { try await self.requireCurrent(id: id, retrieval: retrieval) },
                willGenerate: { try await self.begin(id: id, retrieval: retrieval) }, onDelta: { _ in })
            guard result.text.unicodeScalars.count <= 100_000 else { throw ProviderTransportError.responseTooLarge }
            let json=try payload(question: question, answer: result.text, retrieval: retrieval,
                ai: ["run_id":id,"provider":request.provider.name,"model":request.provider.model,"api_mode":capability.limits.auditedAPIMode,
                     "reasoning_effort":capability.limits.auditedReasoningEffort,"latency_ms":Int(Date().timeIntervalSince(start)*1000)])
            try database.transaction {
                try requireCurrent(id: id, retrieval: retrieval)
                try database.execute("UPDATE library_ask_runs SET status='COMPLETED',result_json=?,response_id=?,finished_at=? WHERE id=? AND status='IN_FLIGHT'",
                    [json,result.responseID,String(Date().timeIntervalSince1970),id])
                guard try database.query("SELECT changes()").first?[0] == "1" else { throw LibraryAskError.inactive }
            }
            return json
        } catch { try end(id: id, cancelled: error is CancellationError); throw error }
    }

    private func payload(question: String, answer: String, retrieval: TranscriptSearchResult, ai: [String: Any]?) throws -> String {
        let citations=try JSONSerialization.jsonObject(with: JSONEncoder().encode(retrieval.hits.map(\.citation)))
        let value: [String: Any]=["question":question,"answer":answer,"mode":ai == nil ? "extractive-grounded-search" : "ai-grounded-retrieval",
            "citations":citations,"ai":ai as Any? ?? NSNull(),
            "retrieval":["configured_mode":"native_lexical","active_pipeline":"local_fts5","method":"fts5_bm25",
                         "run_id":retrieval.id,"candidate_count":retrieval.candidateCount,"source_count":retrieval.hits.count,"coverage":"retrieved_passages"]]
        return String(decoding: try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]), as: UTF8.self)
    }
}
