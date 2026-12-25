import Foundation

/// Native owns automatic advancement; it works while React is suspended.
@MainActor public final class NativeQueueController {
    private let engine: NativeAudioPlayer
    private var repository: any PlaybackRepositoryPort
    private var version = 0
    private var queueRevision = -1
    private var removingAudio = false
    private var editingQueue = false
    private var switchingLibrary = false
    private var offlineEpisodeID: Int?
    private var reconciledInitialCloud = false
    private var reconcileTask: Task<Void, Never>?
    private var activeReconcileTask: Task<Void, Error>?
    public var onQueue: ((PlaybackQueue) -> Void)?
    var flushCheckpoint: (() async -> Void)?
    var onSelection: (() -> Void)?

    public init(engine: NativeAudioPlayer, repository: any PlaybackRepositoryPort) {
        self.engine = engine; self.repository = repository
        engine.onPause = { [weak self] in self?.cancelPendingTransition() }
        engine.onEnded = { [weak self] id in
            let token = self?.version
            Task { @MainActor in
                guard let self, token == self.version, !self.editingQueue, self.offlineEpisodeID != id else { return }
                do { try await self.step(forward: true, expectedCurrent: id) }
                catch { self.engine.reportSystemFailure() }
            }
        }
        engine.onSkip = { [weak self] forward in
            Task { @MainActor in
                do { try await self?.step(forward: forward) }
                catch { self?.engine.reportSystemFailure() }
            }
        }
    }

    public func restore() async throws {
        guard !removingAudio, !editingQueue, !switchingLibrary else { throw DownloadError.inUse }
        if repository is CloudPlaybackRepository {
            if engine.snapshot.episodeID != nil || reconciledInitialCloud {
                startBackgroundReconciliationIfNeeded()
                return
            }
            try await reconcileNow()
            return
        }
        let repository = self.repository
        let token = version
        let queue = try await repository.playbackQueue()
        if let id = queue.currentEpisodeID, engine.snapshot.episodeID == nil {
            let source = try await repository.playbackSource(episodeID: id)
            guard token == version else { return }
            try engine.restore(source)
        }
        guard token == version else { return }
        publish(queue)
    }

    public func reconcileNow() async throws {
        guard !removingAudio, !editingQueue, !switchingLibrary else { return }
        if let existing = activeReconcileTask {
            try await existing.value
            return
        }
        let repository = self.repository
        let token = version
        let untouched = engine.snapshot.episodeID == nil || engine.isUntouchedRestore
        let task = Task<Void, Error> { @MainActor [weak self] in
            defer { self?.activeReconcileTask = nil }
            do {
                guard let reconciled = try await repository.reconcileRestoredPlayback(playbackUntouched: untouched) else {
                    return
                }
                guard let self, token == self.version, !self.switchingLibrary else { return }
                if let source = reconciled.source, (self.engine.snapshot.episodeID == nil || self.engine.isUntouchedRestore) {
                    try self.engine.updateRestored(source)
                }
                self.publish(reconciled.queue)
                self.reconciledInitialCloud = true
            } catch {
                if let accountError = error as? CloudAccountError, accountError == .signedOut {
                    throw error
                }
                if CloudCheckpointFailureClassifier.isRetriableOrBenign(error) {
                    return
                }
                throw error
            }
        }
        activeReconcileTask = task
        try await task.value
    }

    public func startBackgroundReconciliationIfNeeded() {
        guard repository is CloudPlaybackRepository, !reconciledInitialCloud, reconcileTask == nil else { return }
        reconcileTask = Task { @MainActor [weak self] in
            defer { self?.reconcileTask = nil }
            try? await self?.reconcileNow()
        }
    }

    func seedRestoredQueue(_ queue: PlaybackQueue) {
        publish(queue)
    }

    /// Reads the playback queue while coalescing with any in-flight initial cloud reconciliation so cold-launch
    /// `queueState` mounts do not trigger a duplicate `GET /api/episodes?state=queued&limit=500`.
    public func readQueueState(maxStaleAge: Duration = .seconds(3)) async throws -> PlaybackQueue {
        guard !switchingLibrary else { throw DownloadError.inUse }
        let repository = self.repository
        let token = version
        if repository is CloudPlaybackRepository {
            if !reconciledInitialCloud && (reconcileTask != nil || activeReconcileTask != nil) {
                try await reconcileNow()
            }
            let queue = try await repository.playbackQueueIfStale(maxAge: maxStaleAge)
            guard token == version else { throw CloudAccountError.staleSession }
            publish(queue)
            return queue
        }
        let queue = try await repository.playbackQueue()
        guard token == version else { throw CloudAccountError.staleSession }
        publish(queue)
        return queue
    }

    public func play(_ id: Int, startAt: Double? = nil, localOnly: Bool = false) async throws {
        if let startAt, !startAt.isFinite || startAt < 0 { throw LibraryDatabaseError.invalidInput }
        guard !removingAudio, !editingQueue, !switchingLibrary else { throw DownloadError.inUse }
        let repository = self.repository
        onSelection?()
        version += 1; let token = version
        engine.checkpoint()
        await flushCheckpoint?()
        guard token == version else { return }
        if localOnly { _ = try await repository.playbackSource(episodeID: id).offlineOnly() }
        let selected = try await repository.selectQueueEpisode(id)
        let source = localOnly ? try selected.offlineOnly() : selected
        let queue = try await repository.currentPlaybackQueue()
        guard token == version else { return }
        publish(queue)
        try await engine.load(source, startAt: startAt)
        offlineEpisodeID = localOnly ? id : nil
    }

    public func step(forward: Bool, expectedCurrent: Int? = nil) async throws {
        guard !removingAudio, !editingQueue, !switchingLibrary else { throw DownloadError.inUse }
        let repository = self.repository
        if let expectedCurrent, engine.snapshot.episodeID != expectedCurrent { return }
        onSelection?()
        version += 1; let token = version
        engine.checkpoint()
        await flushCheckpoint?()
        guard token == version else { return }
        let source = try await repository.stepQueue(forward: forward, expectedCurrent: expectedCurrent)
        let queue = try await repository.currentPlaybackQueue()
        guard token == version else { return }
        publish(queue)
        if let source {
            try await engine.load(source, userInitiated: expectedCurrent == nil)
            offlineEpisodeID = nil
        }
    }

    public func cancelPendingTransition() { version += 1 }

    func beginLibrarySwitch() throws {
        guard !editingQueue, !removingAudio, !switchingLibrary else { throw DownloadError.inUse }
        reconcileTask?.cancel(); reconcileTask = nil
        activeReconcileTask?.cancel(); activeReconcileTask = nil
        switchingLibrary = true; version += 1
    }
    func endLibrarySwitch() { switchingLibrary = false }

    func replaceRepository(_ repository: any PlaybackRepositoryPort) throws {
        guard !editingQueue, !removingAudio else { throw DownloadError.inUse }
        reconcileTask?.cancel(); reconcileTask = nil
        activeReconcileTask?.cancel(); activeReconcileTask = nil
        reconciledInitialCloud = false
        version += 1
        self.repository = repository
        queueRevision = -1; offlineEpisodeID = nil
        engine.resetQueueForLibrary()
        publish(PlaybackQueue(episodeIDs: [], currentEpisodeID: nil))
    }

    public func removeDownload(episodeID: Int, operation: @Sendable () async throws -> Void) async throws {
        try await removeLocalAudio(episodeID: episodeID, operation: operation)
    }

    /// Shared release barrier for downloaded and uniquely imported audio. It never starts remote playback.
    public func removeLocalAudio(episodeID: Int, operation: @Sendable () async throws -> Void) async throws {
        guard !removingAudio, !editingQueue else { throw DownloadError.inUse }
        removingAudio = true; version += 1
        defer { removingAudio = false }
        engine.releaseLocalAudio(episodeID: episodeID)
        try await operation()
    }

    public func enqueue(_ id: Int, next: Bool) async throws -> PlaybackQueue {
        guard !switchingLibrary else { throw DownloadError.inUse }
        let repository = self.repository, token = version
        let queue = try await repository.enqueue(id, next: next)
        guard token == version else { throw CloudAccountError.staleSession }
        publish(queue); return queue
    }
    public func reorder(_ upcoming: [Int], expectedRevision: Int) async throws -> PlaybackQueue {
        guard !switchingLibrary else { throw DownloadError.inUse }
        let repository = self.repository, token = version
        let queue = try await repository.reorderQueue(upcoming, expectedRevision: expectedRevision)
        guard token == version else { throw CloudAccountError.staleSession }
        publish(queue); return queue
    }
    public func remove(_ id: Int, expectedRevision: Int? = nil) async throws -> PlaybackQueue {
        guard !removingAudio, !editingQueue, !switchingLibrary else { throw DownloadError.inUse }
        editingQueue = true
        defer { editingQueue = false }
        let queue = try await repository.removeQueuedEpisode(id, expectedRevision: expectedRevision)
        version += 1
        if engine.snapshot.episodeID == id || engine.snapshot.episodeID != queue.currentEpisodeID {
            let replacement: PlaybackSource?
            if let current = queue.currentEpisodeID { replacement = try await repository.playbackSource(episodeID: current) }
            else { replacement = nil }
            try engine.replaceRemovedSelection(with: replacement)
        }
        publish(queue); return queue
    }
    public func clear(expectedRevision: Int) async throws -> PlaybackQueue {
        guard !switchingLibrary else { throw DownloadError.inUse }
        let repository = self.repository, token = version
        let queue = try await repository.clearUpcomingQueue(expectedRevision: expectedRevision)
        guard token == version else { throw CloudAccountError.staleSession }
        publish(queue); return queue
    }
    private func publish(_ queue: PlaybackQueue) {
        guard queue.revision >= queueRevision else { return }
        queueRevision = queue.revision
        engine.setQueue(queue); onQueue?(queue)
    }
}
