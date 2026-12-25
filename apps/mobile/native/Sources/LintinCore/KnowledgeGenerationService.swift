import CryptoKit
import Foundation
import OSLog

public enum KnowledgeGenerationError: Error { case unsupportedRoute, busy, needsReconciliation, modelChanged, requestConflict }

/// Process-owned episode use case. Reads are local; only explicit start/resume can
/// count or generate externally. The existing DB generation gate owns deletion.
public actor KnowledgeGenerationService {
    private let database: LibraryDatabase
    private let writer: NativeDatabaseWriter
    private let settings: ProviderSettingsService
    private let transport: (any ProviderHTTPTransport)?
    private let executionChanged: @Sendable (String, Bool) async -> Void
    private let catalog: ProductionPromptCatalog
    private var worker: Task<Void, Never>?
    private var workerID: String?
    private var foreground = true
    private static let logger = Logger(subsystem: "app.lintin.mobile", category: "knowledge-generation")

    public init(writer: NativeDatabaseWriter, settings: ProviderSettingsService,
                executionChanged: @escaping @Sendable (String, Bool) async -> Void = { _, _ in }) throws {
        self.writer = writer; self.settings = settings; self.transport = nil
        self.executionChanged = executionChanged
        database = try LibraryDatabase(url: writer.url, writer: writer)
        catalog = try .bundled()
        try database.recoverInterruptedKnowledgeSteps()
    }

    init(writer: NativeDatabaseWriter, settings: ProviderSettingsService, transport: any ProviderHTTPTransport,
         executionChanged: @escaping @Sendable (String, Bool) async -> Void = { _, _ in }) throws {
        self.writer = writer; self.settings = settings; self.transport = transport
        self.executionChanged = executionChanged
        database = try LibraryDatabase(url: writer.url, writer: writer)
        catalog = try .bundled()
        try database.recoverInterruptedKnowledgeSteps()
    }

    public func state(episodeID: Int) throws -> KnowledgeEpisodeState {
        var snapshot = try database.knowledgeEpisodeState(episodeID: episodeID)
        // Batch admission may be metering before the final durable batch layout
        // exists. Report the actual process owner instead of a false pause.
        if foreground, worker != nil, workerID == snapshot.taskID, snapshot.status == "WAITING_FOREGROUND" {
            snapshot.status = "PENDING"
        }
        return snapshot
    }

    /// The current service only (Web: every AI feature uses the enabled default; no per-request model choice).
    public func models() async throws -> [KnowledgeModelChoice] {
        guard let current = try await settings.ensureCurrentCapability() else { return [] }
        let provider = current.capability.limits.provider
        return [.init(capabilityID: current.id, providerID: provider.id, model: provider.model,
                      providerName: provider.name, destination: provider.baseURL)]
    }

    public func document(episodeID: Int, bundleID: String) throws -> KnowledgeEpisodeContent {
        try database.knowledgeEpisodeContent(episodeID: episodeID, bundleID: bundleID)
    }

    public func content(episodeID: Int, bundleID: String) throws -> String {
        guard let bundle = try database.currentAIBundle(episodeID: episodeID), bundle.attempt.id == bundleID else {
            throw AIContentError.staleAttempt
        }
        return bundle.envelope.json
    }

    public func start(episodeID: Int, capabilityID: String, requestID: String, confirmed: Bool, replacingUnknownTaskID: String? = nil,
                      transcriptionTaskID: String? = nil) async throws -> KnowledgeEpisodeState {
        guard confirmed else { throw AIContentError.confirmationRequired }
        // A lost bridge reply must remain idempotent even if Settings changed.
        // Existing request IDs are read before resolving the current capability.
        if let existing = try database.aiBundleAttempt(id: requestID) {
            guard existing.episodeID == episodeID,
                  try database.boundResponsesCapabilityID(attemptID: requestID) == capabilityID
            else { throw KnowledgeGenerationError.requestConflict }
            let existingState = try self.state(episodeID: episodeID)
            guard existingState.status != "RESULT_UNKNOWN" else { throw KnowledgeGenerationError.needsReconciliation }
            return existingState
        }
        if workerID == requestID {
            guard try database.aiBundleAttempt(id: requestID)?.episodeID == episodeID else { throw AIContentError.conflict }
            return try self.state(episodeID: episodeID)
        }
        guard foreground, worker == nil else { throw KnowledgeGenerationError.busy }
        guard await settings.usesWriter(writer) else { throw AIContentError.invalidInput }
        guard foreground, worker == nil else { throw KnowledgeGenerationError.busy }
        let capability: StoredResponsesCapability
        do { capability = try database.requireActiveResponsesCapability(id: capabilityID) }
        catch is KnowledgeCapabilityError { throw KnowledgeGenerationError.modelChanged }
        let model = capability.capability.limits.provider.model
        let version = try graphVersion(model: model)
        var input: KnowledgeEpisodeInput!
        var attempt: AIBundleAttempt!
        try database.transaction {
            var checkpoints = try database.captureFailedKnowledgeCheckpoints(episodeID: episodeID, capabilityID: capabilityID)
            if let replacingUnknownTaskID {
                let previous = try self.state(episodeID: episodeID)
                guard previous.taskID == replacingUnknownTaskID, previous.status == "RESULT_UNKNOWN",
                      replacingUnknownTaskID != requestID else { throw KnowledgeGenerationError.needsReconciliation }
                if let previousAttempt = try database.aiBundleAttempt(id: replacingUnknownTaskID) {
                    do { checkpoints = try database.captureKnowledgeCheckpoints(previousAttempt) }
                    catch KnowledgeCapabilityError.unavailable {
                        // A deliberate model change starts fresh; old-model payloads cannot be reused.
                        checkpoints = nil
                    }
                }
                // Explicit new request only: retire the unknown attempt, never its
                // source transcript or a previously published bundle. Roll back if reservation fails.
                try database.execute("UPDATE ai_bundle_attempts SET status='CANCELLED',staged_json=NULL WHERE id=? AND status='PENDING'", [replacingUnknownTaskID])
            }
            // Replacement retires the old task first so legacy sentence repair
            // sees no active owner. Repair, fingerprint and reservation roll back together.
            try database.repairUnprocessedTranscriptSentences(episodeID: episodeID)
            input = try database.knowledgeEpisodeInput(episodeID: episodeID)
            let provenance = AIBundleProvenance(providerID: capability.capability.limits.provider.id,
                model: model, promptVersion: version, inputSHA256: input.fingerprint)
            attempt = try database.reserveResponsesAIBundle(id: requestID, episodeID: episodeID,
                provenance: provenance, capabilityID: capabilityID, confirmed: true, transcriptionTaskID: transcriptionTaskID)
            if let checkpoints { try database.adoptKnowledgeCheckpoints(checkpoints, into: attempt) }
        }
        guard attempt.status == "PENDING" else { return try self.state(episodeID: episodeID) }
        let currentState = try self.state(episodeID: episodeID)
        guard currentState.status != "RESULT_UNKNOWN", currentState.status != "FAILED" else { throw KnowledgeGenerationError.needsReconciliation }
        workerID = requestID
        worker = Task {
            await executionChanged(attempt.id, true)
            await self.execute(attempt, input: input, capability: capability)
            await executionChanged(attempt.id, false)
            if workerID == attempt.id { workerID = nil; worker = nil }
        }
        return currentState
    }

    public func remove(episodeID: Int, expectedGeneration: Int, confirmed: Bool) throws {
        let taskID = try database.knowledgeEpisodeState(episodeID: episodeID).taskID
        try database.deleteAIContent(episodeID: episodeID, expectedGeneration: expectedGeneration, confirmed: confirmed)
        if workerID == taskID { worker?.cancel() }
    }

    /// Stop at the existing runner's cancellation/checkpoint boundary. An interrupted
    /// submission stays RESULT_UNKNOWN; foreground recovery never resends that step.
    public func suspend() async {
        foreground = false
        worker?.cancel()
        await worker?.value
    }

    /// A finite iOS background lease may finish already-submitted requests.
    /// No new count, generation, correction or transient retry starts while hidden.
    public func prepareForBackground() { foreground = false }

    /// The process owner may hold a system-granted continued processing task.
    /// Execution permission is independent of whether a scene is visible.
    public func setExecutionAvailable(_ available: Bool) { foreground = available }

    private func requireForegroundRequest() throws {
        try Task.checkCancellation()
        guard foreground else { throw KnowledgeExecutionPause.foregroundRequired }
    }

    /// Resume only prior confirmed work, never create new attempts from a page read.
    public func resumePending(processingRequestID: String? = nil) async throws {
        try Task.checkCancellation()
        foreground = true
        await worker?.value
        try Task.checkCancellation()
        guard foreground, worker == nil else { return }
        for attempt in try database.pendingKnowledgeAttempts() {
            if let processingRequestID, processingRequestID != attempt.id { continue }
            if try database.processingJob(id: attempt.id) != nil, processingRequestID != attempt.id { continue }
            try Task.checkCancellation()
            guard foreground, worker == nil else { return }
            let state = try database.knowledgeEpisodeState(episodeID: attempt.episodeID)
            guard state.taskID == attempt.id, state.status == "WAITING_FOREGROUND" else { continue }
            do {
                let capability = try database.requireResponsesAIBundle(attempt)
                let input = try database.knowledgeEpisodeInput(for: attempt)
                guard attempt.input.provenance.promptVersion == (try graphVersion(model: capability.capability.limits.provider.model)) else {
                    throw AIContentError.staleAttempt
                }
                try database.requireKnowledgeInput(input, attempt: attempt)
                workerID = attempt.id
                worker = Task {
                    await executionChanged(attempt.id, true)
                    await self.execute(attempt, input: input, capability: capability)
                    await executionChanged(attempt.id, false)
                    if workerID == attempt.id { workerID = nil; worker = nil }
                }
                await worker?.value
            } catch {
                // Invalidated source/model/prompt consent is not permission to restart.
                // Keep old published content; no provider request was made here.
                guard error is AIContentError || error is KnowledgeCapabilityError else { throw error }
                try database.failAIBundle(id: attempt.id)
                Self.logger.error("Knowledge recovery requires a new explicit operation")
            }
        }
    }

    /// For lifecycle owners and integration tests, not a Bridge wait/poll endpoint.
    func waitForCurrentWork() async { await worker?.value }

    private func execute(_ attempt: AIBundleAttempt, input: KnowledgeEpisodeInput, capability: StoredResponsesCapability) async {
        let context = ProcessingDiagnosticJournal.Context(scope: .llm, taskID: attempt.id, episodeID: attempt.episodeID,
                                                          provider: capability.capability.limits.provider)
        await ProcessingTrace.$context.withValue(context) { await executeRecorded(attempt, input: input, capability: capability) }
    }

    private func executeRecorded(_ attempt: AIBundleAttempt, input: KnowledgeEpisodeInput, capability: StoredResponsesCapability) async {
        let started = ProcessInfo.processInfo.systemUptime
        ProcessingTrace.record(.taskStarted)
        do {
            try database.requireKnowledgeInput(input, attempt: attempt)
            let limits = capability.capability.limits
            let runner = try await KnowledgeStepRunner(writer: writer, settings: settings, attempt: attempt,
                maximumResponseBytes: 16 * 1024 * 1024, transport: transport,
                beforeRequest: { try await self.requireForegroundRequest() })
            var graphInput = input.input
            if input.input.sourceMeta["source_kind"] as? String == "canonical_asr" {
                let cleanup = TranscriptCleanupGeneration(catalog: catalog, runner: runner,
                    profile: .init(configuration: limits.provider, revision: limits.providerRevision, hasCredential: true),
                    maximumOutputTokens: limits.maximumOutputTokens, maximumRequestBytes: 32 * 1024 * 1024)
                var segments: [TranscriptSegment] = []
                for offset in stride(from: 0, to: input.source.segmentCount, by: 500) {
                    segments += try database.transcriptSegments(episodeID: attempt.episodeID, taskID: input.source.taskID, offset: offset, limit: 500)
                }
                let corrected = try await cleanup.generate(input, segments: segments)
                try Task.checkCancellation()
                try database.publishTranscriptCleanup(corrected, attempt: attempt, input: input)
                graphInput = try database.knowledgeEpisodeInput(episodeID: attempt.episodeID).input
            }
            let profile = ProviderProfile(configuration: limits.provider, revision: limits.providerRevision, hasCredential: true)
            let envelope: KnowledgeBundleEnvelope
            if limits.provider.model.lowercased().contains("gemini") {
                envelope = try await KnowledgeSpineGeneration(catalog: catalog, runner: runner, profile: profile,
                    maximumOutputTokens: limits.maximumOutputTokens, maximumRequestBytes: 32 * 1024 * 1024).generate(graphInput)
            } else {
                envelope = try await KnowledgeDirectGeneration(catalog: catalog, runner: runner, profile: profile,
                    maximumOutputTokens: limits.maximumOutputTokens, maximumRequestBytes: 32 * 1024 * 1024).generate(graphInput)
            }
            try Task.checkCancellation()
            // No partial bundle publication, and no write transaction spans a network await.
            try database.transaction {
                try database.requireKnowledgeInput(database.knowledgeEpisodeInput(for: attempt), attempt: attempt)
                try database.stageAIBundle(id: attempt.id, envelope: envelope)
                try database.publishAIBundle(id: attempt.id)
            }
            ProcessingTrace.record(.taskCompleted, .init(elapsedMS: (ProcessInfo.processInfo.systemUptime - started) * 1000))
        } catch {
            let paused = error is CancellationError || error is KnowledgeExecutionPause
            ProcessingTrace.record(paused ? .taskSuspended : .taskFailed, ProcessingTrace.failure(error, since: started))
            // Keep unknown submissions and recoverable successful checkpoints intact.
            // Error descriptions can contain provider/source data; log only a fixed event.
            Self.logger.error("Knowledge operation did not publish a complete bundle")
            do {
                let state = try database.knowledgeEpisodeState(episodeID: attempt.episodeID)
                if state.taskID == attempt.id, ["FAILED", "PENDING", "WAITING_FOREGROUND"].contains(state.status),
                   !paused { try database.failKnowledgeBundle(id: attempt.id) }
            } catch { Self.logger.error("Knowledge terminal state could not be recorded") }
        }
    }

    private func graphVersion(model: String) throws -> String {
        // All active prompt versions, including dedicated highlight editing, are
        // part of the consent identity, not only the last overview prompt version.
        let spine = model.lowercased().contains("gemini")
        let names = spine ? ["episode.knowledge.spine.plan", "episode.knowledge.spine.render", "episode.knowledge.spine.edit",
            "episode.knowledge.highlights.edit", "episode.knowledge.spine.summary"]
            : ["episode.knowledge", "episode.knowledge.map", "episode.knowledge.reduce"]
        let versions = try names.map { try catalog.prompt($0).version } + [catalog.prompt("transcript.cleanup").version]
        return (spine ? "cleanup-spine-v3:" : "cleanup-direct-map-v1:") + SHA256.hash(data: Data(versions.joined(separator: "\n").utf8))
            .map { String(format: "%02x", $0) }.joined()
    }
}
