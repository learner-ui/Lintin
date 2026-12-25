import Foundation
import OSLog

public struct ASRTaskSnapshot: Codable, Sendable {
    public let id: String
    public let episodeID: Int
    public let status: ASRTaskStatus
    public let providerName: String
    public let model: String
    public let hasRemoteTask: Bool
    public let errorCode: ASRFailureCode?
    public var processing: ASRProcessingProgress? = nil
}

public struct ASRProcessingProgress: Codable, Sendable {
    public let activity: String
    public let progress: Int
    public let estimatedDurationSeconds: Int
    public let elapsedSeconds: Double
    public let startedAt: Double
}

public struct ASREpisodeState: Codable, Sendable {
    public let episodeID: Int
    public let transcriptRevision: Int
    public let task: ASRTaskSnapshot?
    public let transcript: TranscriptSummary?
}

/// The app must own exactly one service. UI reads never submit, resume, or poll provider requests.
public actor ASRTaskService {
    private let database: LibraryDatabase
    private let providers: ProviderSettingsService
    private let adapter: any ASRProviderAdapter
    private let media: any ASRMediaPreparing
    private let pollInterval: UInt64
    private let executionChanged: @Sendable (String, Bool) async -> Void
    private var workers: [String: Task<Void, Never>] = [:]
    private var executionEnabled = true
    private static let logger = Logger(subsystem: "app.lintin.mobile", category: "asr-tasks")

    public init(databaseURL: URL, writer: NativeDatabaseWriter? = nil, providers: ProviderSettingsService,
                executionChanged: @escaping @Sendable (String, Bool) async -> Void = { _, _ in }) throws {
        database = try LibraryDatabase(url: databaseURL, writer: writer); self.providers = providers
        self.executionChanged = executionChanged
        adapter = NativeASRProviderAdapter(); media = NativeASRMediaPreparation(); pollInterval = 5_000_000_000
        try database.recoverInterruptedASRSubmissions()
    }

    init(databaseURL: URL, providers: ProviderSettingsService, adapter: any ASRProviderAdapter,
         pollInterval: UInt64 = 5_000_000_000, media: any ASRMediaPreparing = NativeASRMediaPreparation(),
         executionChanged: @escaping @Sendable (String, Bool) async -> Void = { _, _ in }) throws {
        database = try LibraryDatabase(url: databaseURL); self.providers = providers
        self.executionChanged = executionChanged
        self.adapter = adapter; self.pollInterval = pollInterval; self.media = media
        try database.recoverInterruptedASRSubmissions()
    }

    public func state(episodeID: Int) throws -> ASREpisodeState {
        var state: ASREpisodeState?
        try database.transaction {
            guard !(try database.query("SELECT id FROM episodes WHERE id=?", [String(episodeID)])).isEmpty else {
                throw LibraryDatabaseError.invalidInput
            }
            let task = try database.latestASRTask(episodeID: episodeID)
            let revision = try database.query("SELECT transcript_revision FROM episode_content_state WHERE episode_id=?", [String(episodeID)]).first?[0].flatMap(Int.init) ?? 0
            var snapshot = task.map {
                ASRTaskSnapshot(id: $0.id, episodeID: $0.episodeID, status: $0.status, providerName: $0.provider.name,
                    model: $0.provider.model, hasRemoteTask: $0.remoteTaskID != nil, errorCode: $0.error)
            }
            if let task, let row = try database.query("SELECT a.created_at,a.updated_at,e.duration FROM asr_tasks a JOIN episodes e ON e.id=a.episode_id WHERE a.id=?", [task.id]).first,
               let started = row[0].flatMap(Double.init), let updated = row[1].flatMap(Double.init) {
                let active = task.status.active
                let preparing = task.status == .pending && workers[task.id] != nil
                // The combined processing surface continues into AI after ASR.
                // Its elapsed estimate stays below 100; COMPLETED is a separate fact.
                let status = task.status == .completed || active ? "RUNNING" : "FAILED"
                let estimate = EpisodeProcessingEstimate.calculate(status: status, aiOnly: false, duration: row[2].flatMap(Double.init),
                    startedAt: started, updatedAt: updated, now: Date().timeIntervalSince1970)
                snapshot?.processing = .init(activity: preparing ? "preparing_audio" : task.status == .pending ? "queued" : "transcribing",
                    progress: task.status == .pending && !preparing ? 0 : estimate.progress,
                    estimatedDurationSeconds: estimate.estimatedDurationSeconds, elapsedSeconds: estimate.elapsedSeconds, startedAt: started)
            }
            state = ASREpisodeState(episodeID: episodeID, transcriptRevision: revision, task: snapshot,
                                   transcript: try database.displayTranscript(episodeID: episodeID))
        }
        return state!
    }

    public func start(episodeID: Int, providerID: String, providerRevision: Int,
                      requestID: String, confirmed: Bool) async throws -> ASREpisodeState {
        guard confirmed else { throw ASRStorageError.confirmationRequired }
        let profiles = try await providers.profiles()
        guard let profile = profiles.first(where: { $0.configuration.id == providerID }), profile.hasCredential,
              profile.configuration.scope == .asr, profile.configuration.enabled, profile.revision == providerRevision else {
            throw ProviderSettingsError.conflict
        }
        let task = try database.reserveASR(id: requestID, episodeID: episodeID, provider: profile.configuration,
            providerRevision: providerRevision, confirmed: true)
        if task.status.active { schedule(task.id) }
        return try state(episodeID: episodeID)
    }

    /// Foreground recovery continues only previously confirmed PENDING / known remote tasks.
    public func resumePending(processingASRTaskID: String? = nil) throws {
        executionEnabled = true
        for task in try database.activeASRTasks() where task.status != .submitting {
            if let processingASRTaskID, processingASRTaskID != task.id { continue }
            let managed = try !database.query("SELECT id FROM episode_processing_jobs WHERE json_extract(request_json,'$.asrTaskID')=? LIMIT 1", [task.id]).isEmpty
            if managed, processingASRTaskID != task.id { continue }
            schedule(task.id)
        }
    }

    public func resumeRemote(id: String) throws {
        guard try database.requireCurrentASR(id: id).status == .waitingRemote else { throw ASRStorageError.staleTask }
        try database.recordASRPollIssue(id: id, code: nil)
        schedule(id)
    }

    public func cancel(id: String, confirmed: Bool) throws {
        guard confirmed else { throw ASRStorageError.confirmationRequired }
        try database.cancelASR(id: id)
        ProcessingTrace.journal.record(.taskCancelled, context: .init(scope: .asr, taskID: id))
        workers[id]?.cancel()
    }

    public func segments(episodeID: Int, taskID: String, offset: Int, limit: Int, projectionID: String? = nil) throws -> [TranscriptSegment] {
        try database.readingTranscriptSegments(episodeID: episodeID, taskID: taskID, projectionID: projectionID, offset: offset, limit: limit)
    }

    public func deleteTranscript(episodeID: Int, expectedRevision: Int, confirmed: Bool) throws {
        try database.deleteTranscript(episodeID: episodeID, expectedRevision: expectedRevision, confirmed: confirmed)
        for (id, worker) in workers where (try database.asrTask(id: id))?.episodeID == episodeID { worker.cancel() }
    }

    /// Stop in-flight HTTP work when its allowed execution window expires. A known remote ID remains recoverable.
    public func suspend() async {
        executionEnabled = false
        let active = Array(workers.values)
        active.forEach { $0.cancel() }
        for worker in active { await worker.value }
        // Foreground can arrive while cancellation drains. Honor the latest intent after old workers exit.
        if executionEnabled {
            do { try resumePending() }
            catch { Self.logger.error("ASR foreground recovery deferred after suspension") }
        }
    }

    private func schedule(_ id: String) {
        guard executionEnabled, workers[id] == nil else { return }
        workers[id] = Task {
            await executionChanged(id, true)
            await self.run(id)
            await executionChanged(id, false)
            workers[id] = nil
        }
    }

    func waitForWork(id: String) async { await workers[id]?.value }

    private func run(_ id: String) async {
        do {
            let task = try database.requireCurrentASR(id: id)
            let context = ProcessingDiagnosticJournal.Context(scope: .asr, taskID: id, episodeID: task.episodeID, provider: task.provider)
            await ProcessingTrace.$context.withValue(context) { await executeTask(id) }
        } catch { persistFailure(id, error: error) }
    }

    private func executeTask(_ id: String) async {
        let started = ProcessInfo.processInfo.systemUptime
        ProcessingTrace.record(.taskStarted)
        var consecutivePollFailures = 0
        do {
            while !Task.isCancelled {
                let task = try database.requireCurrentASR(id: id)
                let key = try await providers.asrCredential(for: task.provider,
                    submissionRevision: task.status == .pending ? task.providerRevision : nil)
                try Task.checkCancellation()
                if task.status == .pending {
                    // Resolve the audio before the submission is committed: a removed import fails as storage, not unknown.
                    ProcessingTrace.record(.mediaPreparing)
                    let prepared = try await media.prepare(database.asrAudioInput(for: task))
                    ProcessingTrace.record(.mediaPrepared)
                    defer { prepared.remove() }
                    try Task.checkCancellation()
                    let submitting = try database.beginASRSubmission(id: id)
                    ProcessingTrace.record(.asrSubmitting)
                    switch try await adapter.submit(task: submitting, credential: key, audio: prepared.input) {
                    case .remote(let remoteID):
                        try database.recordASRRemoteID(id: id, remoteID: remoteID)
                        ProcessingTrace.record(.asrAccepted)
                    case .completed(let result):
                        _ = try database.publishASRTranscript(id: id, result: result)
                        ProcessingTrace.record(.asrPublished, .init(elapsedMS: (ProcessInfo.processInfo.systemUptime - started) * 1000)); return
                    }
                } else if task.status == .waitingRemote {
                    let result: ASRPollResult
                    do {
                        result = try await adapter.poll(task: task, credential: key)
                        consecutivePollFailures = 0
                    } catch {
                        // GET only: retry the known remote task, never repeat its paid POST.
                        guard !Task.isCancelled, Self.transientPollError(error), consecutivePollFailures < 3 else { throw error }
                        consecutivePollFailures += 1
                        var diagnostic = ProcessingTrace.failure(error); diagnostic.retry = consecutivePollFailures
                        ProcessingTrace.record(.pollRetry, diagnostic)
                        try await Task.sleep(nanoseconds: pollInterval * UInt64(1 << (consecutivePollFailures - 1)))
                        continue
                    }
                    switch result {
                    case .completed(let result):
                        _ = try database.publishASRTranscript(id: id, result: result)
                        ProcessingTrace.record(.asrPublished, .init(elapsedMS: (ProcessInfo.processInfo.systemUptime - started) * 1000)); return
                    case .failed:
                        try database.failASR(id: id, code: .remoteFailed)
                        ProcessingTrace.record(.taskFailed); return
                    case .waiting:
                        try database.recordASRPollIssue(id: id, code: nil)
                        try await Task.sleep(nanoseconds: pollInterval)
                    }
                } else { return }
            }
        } catch {
            let cancelled = Task.isCancelled || error is CancellationError
            ProcessingTrace.record(cancelled ? .taskSuspended : .taskFailed,
                                   ProcessingTrace.failure(cancelled ? CancellationError() : error, since: started))
            persistFailure(id, error: error)
        }
    }

    private static func transientPollError(_ error: Error) -> Bool {
        if let transport = error as? ASRTransportError, [.unavailable, .timedOut, .connectionLost].contains(transport) { return true }
        if case ASRTransportError.http(let status) = error { return [408, 425, 429, 500, 502, 503, 504].contains(status) }
        return false
    }

    private func persistFailure(_ id: String, error: Error) {
        do {
            guard let task = try database.asrTask(id: id), task.status.active else { return }
            if task.status == .waitingRemote {
                ProcessingTrace.record(.pollStopped, ProcessingTrace.failure(error))
                // GET failure/cancellation does not lose the remote ID or create a second paid submission.
                if error is CancellationError { return }
                let code: ASRFailureCode = (error as? ASRTransportError) == .invalidResponse ? .invalidResult : .providerUnavailable
                try database.recordASRPollIssue(id: id, code: code)
            } else if task.status == .submitting {
                var code = ASRFailureCode.submissionUnknown
                if case ASRTransportError.http(let status) = error, (400..<500).contains(status), ![408,425].contains(status) {
                    code = status == 401 || status == 403 ? .authenticationFailed : status == 402 ? .quotaExceeded
                        : status == 429 ? .rateLimited : .requestRejected
                }
                try database.failASR(id: id, code: code)
            } else if !(error is CancellationError) {
                try database.failASR(id: id, code: error is ASRMediaError ? .mediaPreparationFailed
                    : error is LibraryDatabaseError ? .storageFailed : .providerUnavailable)
            }
        } catch {
            // Original task remains durable. Reopen/retry reads its actual state; never log provider payloads.
            Self.logger.error("ASR task state write failed; recovery will retry from persisted state")
        }
    }
}
