import Foundation

/// Native-only durable step owner, with two bounded independent editorial slots.
/// This is not a replacement for the original
/// spine/map task graph, a background daemon, or permission to automatically retry.
actor KnowledgeStepRunner {
    private static let genericValidationFeedback = "Output must be valid JSON and satisfy this stage's source and structure constraints"
    private let database: LibraryDatabase
    private let attempt: AIBundleAttempt
    private let executor: KnowledgeStageExecutor
    private let maximumResponseBytes: Int
    private let requiresMeasuredBatchAdmission: Bool
    private var measurements: [String: KnowledgeTokenMeasurement] = [:]

    init(writer: NativeDatabaseWriter, settings: ProviderSettingsService, attempt: AIBundleAttempt,
         maximumResponseBytes: Int, transport: (any ProviderHTTPTransport)? = nil,
         beforeRequest: @escaping () async throws -> Void = {}) async throws {
        var executor = try await KnowledgeStageExecutor.responses(writer: writer, settings: settings,
            attempt: attempt, maximumResponseBytes: maximumResponseBytes, transport: transport)
        executor.beforeRequest = beforeRequest
        let database = try LibraryDatabase(url: writer.url, writer: writer)
        try database.recoverInterruptedKnowledgeSteps()
        self.database = database; self.attempt = attempt
        self.executor = executor; self.maximumResponseBytes = maximumResponseBytes
        self.requiresMeasuredBatchAdmission = try database.requireResponsesAIBundle(attempt).capability.limits.admission == .providerCount
    }

    func hasStep(_ key: String) throws -> Bool {
        try database.knowledgeStep(attemptID: attempt.id, key: key) != nil
            || database.knowledgeStep(attemptID: attempt.id, key: "reuse." + key) != nil
    }

    /// Persist planned batch identities before starting them so read-only progress
    /// knows the real denominator. This does not claim or submit any request.
    func prepare(key: String, request: KnowledgeStageRequest) throws {
        _ = try database.prepareKnowledgeStep(attempt: attempt, key: key, request: request)
    }

    /// A new packet plan cannot bypass an already submitted unknown request.
    /// Cached parents/corrections retain their original fingerprint and validator.
    func canReuseEditorial(key: String, request: KnowledgeStageRequest, correctionVersion: String) throws -> Bool {
        let record = try database.prepareKnowledgeStep(attempt: attempt, key: key, request: request)
        guard !["IN_FLIGHT", "RESULT_UNKNOWN"].contains(record.status) else { throw KnowledgeStepError.terminal }
        if record.status == "SUCCEEDED" { return true }
        return try database.cachedKnowledgeCorrection(attempt: attempt, key: key, original: request,
            correctionVersion: correctionVersion, maximumBytes: maximumResponseBytes) != nil
    }

    func runID(_ key: String) throws -> String {
        guard let record = try database.knowledgeStep(attemptID: attempt.id, key: key) else { throw KnowledgeStepError.conflict }
        if record.status == "SUCCEEDED", let id = record.runID { return id }
        guard let correction = try database.knowledgeStep(attemptID: attempt.id, key: key + ".correction"),
              correction.status == "SUCCEEDED", correction.parentFingerprint == record.fingerprint,
              let id = correction.runID else { throw KnowledgeStepError.conflict }
        return id
    }

    func admitForPlanning(_ request: KnowledgeStageRequest) async throws {
        measurements[request.fingerprint] = try await executor.admit(request)
    }

    /// Automatic Web-parity profiles have no token counter; do not add probes.
    func admitBatchForPlanning(_ request: KnowledgeStageRequest) async throws {
        guard requiresMeasuredBatchAdmission else { return }
        let existing = try database.query("SELECT step_key FROM knowledge_steps WHERE attempt_id=? AND (request_fingerprint=? OR parent_fingerprint=?) AND status='SUCCEEDED' LIMIT 1",
                                          [attempt.id,request.fingerprint,request.fingerprint])
        if existing.isEmpty { try await admitForPlanning(request) }
    }

    func planMap(sources: [KnowledgeMapChunks.Piece], limits: KnowledgeTokenMapPlan.Limits, initialGroups: [Range<Int>]? = nil,
                 makeRequest: (KnowledgeTokenMapPlan.Candidate) throws -> KnowledgeStageRequest) async throws -> KnowledgeTokenMapPlan {
        try await KnowledgeTokenMapPlan.build(sources: sources, limits: limits, executor: executor, initialGroups: initialGroups,
                                              makeRequest: makeRequest)
    }

    func admitReduction(_ plan: KnowledgeTokenMapPlan, results: [KnowledgeTokenMapPlan.Result],
                        makeRequest: ([[String: Any]]) throws -> KnowledgeStageRequest) async throws -> KnowledgeStageRequest {
        try await plan.admitReduction(results: results, executor: executor, makeRequest: makeRequest).request
    }

    func run<Output>(key: String, request: KnowledgeStageRequest, editorial: Bool = false, parallelBatch: Bool = false,
                     parentFingerprint: String? = nil,
                     validate: (Any) throws -> Output) async throws -> Output {
        var context = ProcessingDiagnosticJournal.Context(scope: .llm, taskID: attempt.id, episodeID: attempt.episodeID, provider: request.provider)
        context.step = ProcessingDiagnosticJournal.Context.safeStep(key)
        context.promptFingerprint = ProcessingDiagnosticJournal.Context.fingerprint(request.prompt.promptID + ":" + request.prompt.version)
        return try await ProcessingTrace.$context.withValue(context) {
            try await runRecorded(key: key, request: request, editorial: editorial, parallelBatch: parallelBatch,
                parentFingerprint: parentFingerprint, validate: validate)
        }
    }

    private func runRecorded<Output>(key: String, request: KnowledgeStageRequest, editorial: Bool, parallelBatch: Bool,
                                    parentFingerprint: String?,
                                    validate: (Any) throws -> Output) async throws -> Output {
        let started = ProcessInfo.processInfo.systemUptime
        ProcessingTrace.record(.stepStarted)
        try Task.checkCancellation()
        let record = try database.prepareKnowledgeStep(attempt: attempt, key: key, request: request, parentFingerprint: parentFingerprint)
        if record.status == "SUCCEEDED" {
            let data = try database.cachedKnowledgeStep(attempt: attempt, key: key, request: request, maximumBytes: maximumResponseBytes)
            let output: Output
            do { output = try validate(JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])) }
            catch is CancellationError { throw CancellationError() }
            catch { throw KnowledgeStageError.invalidOutput }
            // Cache identity is necessary, not sufficient: always revalidate domain rules
            // and current source/generation/provider authority, without a new HTTP call.
            try await executor.checkAuthority(request)
            ProcessingTrace.record(.stepCached)
            return output
        }
        let runID = try database.claimKnowledgeStep(attempt: attempt, key: key, request: request, parallelBatch: parallelBatch, generationPending: true)
        var feedback = Self.genericValidationFeedback
        var validationCode: String?
        do {
            let measurement = measurements.removeValue(forKey: request.fingerprint)
            let result = try await executor.runWithData(request, measurement: measurement, beforeGeneration: {
                try await self.markSubmitted(key: key, request: request, runID: runID)
            }) { object in
                do { return try validate(object) }
                catch let KnowledgeSpineError.invalid(message) {
                    // Only local domain diagnostics; never stringify transport/provider exceptions.
                    feedback = message
                    validationCode = KnowledgeValidationFailure.code(message)
                    throw KnowledgeSpineError.invalid(message)
                } catch let KnowledgeChapterError.invalid(message) {
                    feedback = message
                    validationCode = KnowledgeValidationFailure.code(message)
                    throw KnowledgeChapterError.invalid(message)
                }
            }
            try database.completeKnowledgeStep(attempt: attempt, key: key, request: request, runID: runID,
                                               output: result.data, maximumBytes: maximumResponseBytes)
            ProcessingTrace.record(.stepCompleted, .init(elapsedMS: (ProcessInfo.processInfo.systemUptime - started) * 1000,
                                                         responseBytes: result.data.count))
            return result.output
        } catch {
            ProcessingTrace.record(.stepFailed, ProcessingTrace.failure(error, since: started))
            // Generic transport/cancellation/storage failures can occur after submission.
            // Do not guess reception/fees or automatically resubmit a synchronous request.
            let failure: KnowledgeStepFailure
            if let stage = error as? KnowledgeStageError,
               ![.measurementFailed, .generationFailed, .requestTimedOut, .localEndpointTimedOut, .connectionLost].contains(stage) {
                failure = .failed
            } else { failure = .resultUnknown }
            let stage = error as? KnowledgeStageError
            if stage == .incompleteResponse { feedback = "The previous response was incomplete. Return complete JSON within the response limit; keep all required entries and source constraints, and remove redundant wording." }
            else if stage == .emptyResponse { feedback = "The previous response contained no output. Return the required complete JSON using only the supplied sources." }
            do { try database.finishKnowledgeStep(attemptID: attempt.id, key: key, runID: runID, failure: failure,
                invalidOutputFeedback: editorial && Self.canCorrect(stage) ? feedback : nil,
                validationCode: error as? KnowledgeStageError == .invalidOutput ? validationCode : nil,
                diagnostic: error as? KnowledgeStageError, interrupted: error is CancellationError) }
            catch { throw KnowledgeStepError.checkpointWriteFailed }
            throw error
        }
    }

    private func markSubmitted(key: String, request: KnowledgeStageRequest, runID: String) throws {
        try Task.checkCancellation()
        try database.markKnowledgeGenerationSubmitted(attempt: attempt, key: key, request: request, runID: runID)
    }

    private static func canCorrect(_ error: KnowledgeStageError?) -> Bool {
        error == .invalidOutput || error == .incompleteResponse || error == .emptyResponse
    }

    /// Production editorial stages permit exactly one source-preserving correction.
    /// Keep its own durable identity: resume skips the failed initial request, never
    /// replays an unknown submission, and revalidates a successful correction normally.
    func runEditorial<Output>(key: String, request: KnowledgeStageRequest, maximumRequestBytes: Int,
                              parallelBatch: Bool = false,
                              correctionInstructions: String? = nil,
                              correctionVersion: String? = nil,
                              validate: (Any) throws -> Output) async throws -> Output {
        func correctionRequest(_ feedback: String) throws -> KnowledgeStageRequest {
            let prompt = request.prompt
            let instructions = correctionInstructions ?? "重新核对提供的索引范围与原文，修正输出；不要猜索引、放宽来源或把没有依据的断言挪到合法索引。返回完整JSON。"
            let user = prompt.user + "\n<validation_feedback>\n上一份输出未通过：" + feedback
                + "。" + instructions + "\n</validation_feedback>"
            return try KnowledgeStageRequest(
                profile: .init(configuration: request.provider, revision: request.providerRevision, hasCredential: true),
                prompt: .init(promptID: prompt.promptID, version: correctionVersion ?? prompt.version, system: prompt.system, user: user),
                maximumOutputTokens: request.maximumOutputTokens, maximumRequestBytes: maximumRequestBytes)
        }
        let initial = try database.prepareKnowledgeStep(attempt: attempt, key: key, request: request)
        if ["READY", "FAILED"].contains(initial.status),
           let data = try database.cachedKnowledgeCorrection(attempt: attempt, key: key, original: request,
                correctionVersion: correctionVersion ?? request.prompt.version, maximumBytes: maximumResponseBytes) {
            let result: Output
            do { result = try validate(JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])) }
            catch is CancellationError { throw CancellationError() }
            catch { throw KnowledgeStageError.invalidOutput }
            try await executor.checkAuthority(request)
            var context = ProcessingDiagnosticJournal.Context(scope: .llm, taskID: attempt.id, episodeID: attempt.episodeID, provider: request.provider)
            context.step = ProcessingDiagnosticJournal.Context.safeStep(key + ".correction")
            ProcessingTrace.journal.record(.stepCached, context: context)
            return result
        }
        if initial.status != "FAILED" {
            do { return try await run(key: key, request: request, editorial: true, parallelBatch: parallelBatch, validate: validate) }
            catch let error as KnowledgeStageError where Self.canCorrect(error) { /* Read only persisted local feedback below. */ }
        }
        guard let failed = try database.knowledgeStep(attemptID: attempt.id, key: key),
              failed.status == "FAILED", let safeError = failed.safeError,
              safeError.hasPrefix("INVALID_OUTPUT:") else { throw KnowledgeStepError.terminal }
        let feedback = String(safeError.dropFirst("INVALID_OUTPUT:".count))
        let correction = try correctionRequest(feedback)
        return try await run(key: key + ".correction", request: correction, parallelBatch: parallelBatch,
            parentFingerprint: request.fingerprint, validate: validate)
    }

}
