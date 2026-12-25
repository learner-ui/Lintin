import Foundation
import OSLog
#if os(iOS)
import UIKit
#endif

/// Retained by the application, never by a WebView. Bridges only attach observers.
@MainActor public final class NativePlaybackRuntime {
    private let fallbackRepository: any PlaybackRepositoryPort
    public let localRepository: FeedRefreshService?
    public var repository: FeedRefreshService {
        get throws {
            guard let localRepository else { throw CloudAccountError.signedOut }
            return localRepository
        }
    }
    public private(set) var playbackRepository: any PlaybackRepositoryPort
    public private(set) var isCloud = false
    private var switchingLibrary = false
    private var acceptingCheckpoints = true
    private var libraryEpoch: UInt64 = 0
    private var activeEpochCheckpoints: [UUID: Task<Void, Never>] = [:]
    private let checkpointDrainTimeout: Duration
    public let engine: NativeAudioPlayer
    public let queue: NativeQueueController
    /// Present when the host supplies managed Clip sources; review shares this runtime's engine.
    public let review: NativeClipReviewController?
    private struct Observer {
        let playback: (NativePlaybackSnapshot) -> Void
        let queue: (PlaybackQueue) -> Void
    }
    private var observers: [UUID: Observer] = [:]
    private var pendingCheckpoint: Task<Void, Never>?
    private var foregroundFlushTask: Task<Void, Never>?
    private var foregroundObserver: NSObjectProtocol?
    private static let logger = Logger(subsystem: "app.lintin.mobile", category: "playback")

    public convenience init(repository: FeedRefreshService, engine suppliedEngine: NativeAudioPlayer? = nil,
                            clipSource: ((String) async throws -> PlaybackSource)? = nil,
                            checkpointDrainTimeout: Duration = .seconds(2)) {
        self.init(defaultPlaybackRepository: repository, localRepository: repository, engine: suppliedEngine,
                  clipSource: clipSource, checkpointDrainTimeout: checkpointDrainTimeout)
    }

    public init(defaultPlaybackRepository: any PlaybackRepositoryPort, localRepository: FeedRefreshService? = nil,
                engine suppliedEngine: NativeAudioPlayer? = nil,
                clipSource: ((String) async throws -> PlaybackSource)? = nil,
                checkpointDrainTimeout: Duration = .seconds(2)) {
        let engine = suppliedEngine ?? NativeAudioPlayer()
        self.fallbackRepository = defaultPlaybackRepository
        self.localRepository = localRepository
        self.playbackRepository = defaultPlaybackRepository
        self.checkpointDrainTimeout = checkpointDrainTimeout
        self.engine = engine
        let queue = NativeQueueController(engine: engine, repository: defaultPlaybackRepository)
        self.queue = queue
        let review = clipSource.map { NativeClipReviewController(engine: engine, clipSource: $0) }
        self.review = review
        if let review {
            queue.onSelection = { [weak review] in review?.end() }
            review.onStart = { [weak queue] in queue?.cancelPendingTransition() }
            engine.onPause = { [weak queue, weak review] in
                queue?.cancelPendingTransition()
                review?.cancelPendingTransition()
            }
            engine.onSkip = { [weak engine, weak queue, weak review] forward in
                Task { @MainActor in
                    guard let engine, let queue, let review else { return }
                    do { if review.isActive { try await review.skip(forward: forward) } else { try await queue.step(forward: forward) } }
                    catch { engine.reportSystemFailure() }
                }
            }
        }
        engine.onSnapshot = { [weak self] state in
            guard let self else { return }
            for observer in Array(self.observers.values) { observer.playback(state) }
        }
        queue.onQueue = { [weak self] state in
            guard let self else { return }
            for observer in Array(self.observers.values) { observer.queue(state) }
        }
        // Persistence survives detaching all UI observers. Only sanitized diagnostics leave this layer.
        engine.onCheckpoint = { [weak self] id, position, updatedAt in
            guard let self, self.acceptingCheckpoints else { return }
            let previous = self.pendingCheckpoint
            let repository = self.playbackRepository
            let capturedEpoch = self.libraryEpoch
            let wasCloud = self.isCloud
            let duration = self.engine.snapshot.duration
            let taskID = UUID()
            #if os(iOS)
            let token = UIApplication.shared.applicationState == .active ? UIBackgroundTaskIdentifier.invalid
                : UIApplication.shared.beginBackgroundTask(withName: "Save playback position")
            #endif
            let task = Task { @MainActor [weak self] in
                #if os(iOS)
                defer { if token != .invalid { UIApplication.shared.endBackgroundTask(token) } }
                #endif
                defer { self?.activeEpochCheckpoints.removeValue(forKey: taskID) }
                await previous?.value
                guard let self, !Task.isCancelled, capturedEpoch == self.libraryEpoch else { return }
                do {
                    try await repository.savePlayback(episodeID: id, position: position, updatedAt: updatedAt, duration: duration)
                    guard !Task.isCancelled, capturedEpoch == self.libraryEpoch else { return }
                    self.engine.clearSyncFailure()
                } catch {
                    guard !Task.isCancelled, capturedEpoch == self.libraryEpoch else { return }
                    if CloudCheckpointFailureClassifier.isRetriableOrBenign(error) {
                        return
                    }
                    Self.logger.error("Playback checkpoint failed; persisted position may be stale")
                    if wasCloud && self.isCloud && self.acceptingCheckpoints {
                        self.engine.reportSyncFailure()
                    }
                }
            }
            self.activeEpochCheckpoints[taskID] = task
            self.pendingCheckpoint = task
        }
        queue.flushCheckpoint = { [weak self] in await self?.pendingCheckpoint?.value }
        #if os(iOS)
        foregroundObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.willEnterForegroundNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                await self?.flushPendingCheckpoints()
            }
        }
        #endif
    }

    deinit {
        foregroundFlushTask?.cancel()
        if let foregroundObserver {
            NotificationCenter.default.removeObserver(foregroundObserver)
        }
    }

    public func flushPendingCheckpoints() async {
        guard acceptingCheckpoints, !switchingLibrary else { return }
        if let inFlight = foregroundFlushTask {
            await inFlight.value
            return
        }
        let repository = playbackRepository
        let capturedEpoch = libraryEpoch
        let task = Task { @MainActor [weak self] in
            defer { self?.foregroundFlushTask = nil }
            await repository.flushPendingCheckpoints()
            guard let self, capturedEpoch == self.libraryEpoch else { return }
            self.engine.clearSyncFailure()
        }
        foregroundFlushTask = task
        await task.value
    }

    private func drainPendingCheckpoint(_ pending: Task<Void, Never>, outgoing: [Task<Void, Never>]) async {
        let timeout = checkpointDrainTimeout
        var finished = false
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let waiter = Task { @MainActor in
                await pending.value
                guard !finished else { return }
                finished = true
                continuation.resume()
            }
            let timer = Task { @MainActor in
                try? await Task.sleep(for: timeout)
                guard !Task.isCancelled, !finished else { return }
                finished = true
                waiter.cancel()
                for task in outgoing { task.cancel() }
                pending.cancel()
                continuation.resume()
            }
            Task { @MainActor in
                await pending.value
                timer.cancel()
            }
        }
    }

    /// Drain checkpoints against the old account before exposing IDs from the next library.
    public func switchLibrary(to selected: (any PlaybackRepositoryPort)?) async throws {
        guard !switchingLibrary else { throw DownloadError.inUse }
        switchingLibrary = true
        defer { switchingLibrary = false }
        try queue.beginLibrarySwitch()
        defer { queue.endLibrarySwitch() }
        engine.pause()
        queue.cancelPendingTransition()
        review?.end()
        engine.checkpoint()
        acceptingCheckpoints = false
        let outgoing = Array(activeEpochCheckpoints.values)
        if let pending = pendingCheckpoint {
            await drainPendingCheckpoint(pending, outgoing: outgoing)
        }
        libraryEpoch &+= 1
        for task in outgoing { task.cancel() }
        activeEpochCheckpoints.removeAll()
        pendingCheckpoint = nil
        try engine.replaceRemovedSelection(with: nil)
        let next = selected ?? fallbackRepository
        try queue.replaceRepository(next)
        playbackRepository = next
        isCloud = selected != nil
        acceptingCheckpoints = true
        if let restored = await next.cachedInitialRestore() {
            if let source = restored.source {
                try? engine.restore(source)
            }
            queue.seedRestoredQueue(restored.queue)
        }
    }

    /// Subscribe before reading snapshots, matching the bridge's event-before-read contract.
    public func observe(playback: @escaping (NativePlaybackSnapshot) -> Void,
                        queue: @escaping (PlaybackQueue) -> Void) -> UUID {
        let id = UUID()
        observers[id] = Observer(playback: playback, queue: queue)
        return id
    }

    public func removeObserver(_ id: UUID) { observers.removeValue(forKey: id) }
}
