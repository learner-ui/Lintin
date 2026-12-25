import Foundation

/// Owns the ASR -> cleanup -> seven-output handoff independently of WebView timers.
/// The iOS host supplies execution time; this actor does not claim a background entitlement.
public actor EpisodeProcessingService {
    private let database: LibraryDatabase
    private let asr: ASRTaskService
    private let knowledge: KnowledgeGenerationService
    private var runningID: String?

    public init(writer: NativeDatabaseWriter, asr: ASRTaskService, knowledge: KnowledgeGenerationService) throws {
        database = try LibraryDatabase(url: writer.url, writer: writer)
        self.asr = asr; self.knowledge = knowledge
    }

    public func enqueue(_ request: EpisodeProcessingRequest, confirmed: Bool) throws -> EpisodeProcessingSnapshot {
        guard confirmed else { throw AIContentError.confirmationRequired }
        if let runningID, runningID != request.requestID { throw EpisodeProcessingError.busy }
        return try database.reserveProcessingJob(request)
    }

    public func state(id: String) throws -> EpisodeProcessingSnapshot {
        guard let record = try database.processingJob(id: id) else { throw EpisodeProcessingError.invalidInput }
        if record.status == "PAUSED" {
            let knowledge = try database.knowledgeEpisodeState(episodeID: record.request.episodeID)
            let asr = try record.request.asrTaskID.flatMap { try database.asrTask(id: $0) }
            if (knowledge.taskID == id && knowledge.status == "RESULT_UNKNOWN") || asr?.error == .submissionUnknown {
                return .init(request: record.request, status: "RESULT_UNKNOWN", errorCode: record.errorCode ?? "RESULT_UNKNOWN")
            }
        }
        return record
    }

    public func pending() throws -> [EpisodeProcessingSnapshot] { try database.pendingProcessingJobs() }

    /// Paused by an execution-grant expiry only; safe to continue in foreground.
    /// A paused root whose child outcome is unknown stays RESULT_UNKNOWN and is
    /// deliberately excluded: resuming it without the user could double-bill.
    public func resumablePaused() throws -> [EpisodeProcessingSnapshot] {
        try database.resumablePausedProcessingJobs().filter {
            try state(id: $0.request.requestID).status == "PAUSED"
        }
    }

    public func execute(id: String, resume: Bool = false) async throws -> EpisodeProcessingSnapshot {
        let record = try state(id: id)
        guard runningID == nil else { return record }
        guard !record.finished || (resume && record.status == "PAUSED") else { return record }
        runningID = id
        defer { runningID = nil }
        let request = record.request
        let context = ProcessingDiagnosticJournal.Context(scope: .llm, taskID: id, episodeID: request.episodeID)
        ProcessingTrace.journal.record(.nativeChainStarted, context: context)
        defer { ProcessingTrace.journal.record(.nativeChainFinished, context: context) }
        do {
            try Task.checkCancellation()
            // These methods grant execution, not new consent. The durable request
            // and each service's provider/source gates remain authoritative.
            await knowledge.setExecutionAvailable(true)
            if let asrID = request.asrTaskID {
                try database.updateProcessingJob(id, status: "TRANSCRIBING")
                try await asr.resumePending(processingASRTaskID: asrID)
                if let existing = try database.asrTask(id: asrID), existing.status == .waitingRemote, existing.error != nil {
                    try await asr.resumeRemote(id: asrID)
                }
                if let provider = request.asrProviderID, let revision = request.asrProviderRevision,
                   try database.asrTask(id: asrID) == nil {
                    _ = try await asr.start(episodeID: request.episodeID, providerID: provider,
                        providerRevision: revision, requestID: asrID, confirmed: true)
                }
                await asr.waitForWork(id: asrID)
                try Task.checkCancellation()
                let state = try await asr.state(episodeID: request.episodeID)
                guard state.task?.id == asrID, state.task?.status == .completed,
                      state.transcript?.taskID == asrID else {
                    let code = state.task?.errorCode?.rawValue ?? "ASR_NOT_COMPLETED"
                    try database.updateProcessingJob(id, status: code == "SUBMISSION_OUTCOME_UNKNOWN" ? "RESULT_UNKNOWN" : "FAILED", error: code)
                    return try self.state(id: id)
                }
            }
            try Task.checkCancellation()
            try database.requireProcessingSource(request)
            try database.updateProcessingJob(id, status: "GENERATING")
            let before = try await knowledge.state(episodeID: request.episodeID)
            if before.taskID == id, before.status == "WAITING_FOREGROUND" {
                try await knowledge.resumePending(processingRequestID: id)
            } else {
                _ = try await knowledge.start(episodeID: request.episodeID, capabilityID: request.capabilityID,
                    requestID: id, confirmed: true, replacingUnknownTaskID: request.replacingUnknownTaskID,
                    transcriptionTaskID: request.asrTaskID)
            }
            await knowledge.waitForCurrentWork()
            try Task.checkCancellation()
            let result = try await knowledge.state(episodeID: request.episodeID)
            if result.taskID == id, result.bundleID == id, result.status == "COMPLETED" {
                try database.updateProcessingJob(id, status: "SUCCEEDED")
            } else {
                try database.updateProcessingJob(id, status: result.status == "RESULT_UNKNOWN" ? "RESULT_UNKNOWN" : "FAILED",
                    error: result.errorCode ?? "KNOWLEDGE_NOT_COMPLETED")
            }
        } catch is CancellationError {
            try database.updateProcessingJob(id, status: "PAUSED", error: "EXECUTION_EXPIRED")
        } catch {
            // Only fixed codes cross the bridge; never provider response/error text.
            // A process may stop after the child checkpoint but before updating
            // this root. Reopening that child is not a known provider rejection.
            let child = try database.knowledgeEpisodeState(episodeID: request.episodeID)
            let asrChild = try request.asrTaskID.flatMap { try database.asrTask(id: $0) }
            let unknown = (child.taskID == id && child.status == "RESULT_UNKNOWN") || asrChild?.error == .submissionUnknown
            let changed = error is KnowledgeCapabilityError || error is ProviderSettingsError || (error as? KnowledgeGenerationError) == .modelChanged
            let code = unknown ? "RESULT_UNKNOWN" : changed ? "CONFIGURATION_CHANGED" : "PROCESSING_FAILED"
            try database.updateProcessingJob(id, status: unknown ? "RESULT_UNKNOWN" : "FAILED", error: code)
        }
        return try state(id: id)
    }

    public func suspend() async {
        await knowledge.suspend()
        await asr.suspend()
    }

    public func cancel(id: String) throws {
        try database.updateProcessingJob(id, status: "FAILED", error: "USER_CANCELLED")
    }
}
