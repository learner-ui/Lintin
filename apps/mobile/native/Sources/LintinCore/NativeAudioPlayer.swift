import AVFoundation
import Foundation

public struct NativePlaybackSnapshot: Codable, Sendable {
    public let schemaVersion: Int
    public let sessionId: String
    public let sequence: Int
    public let episodeID: Int?
    public let title: String?
    public let status: String
    public let position: Double
    public let duration: Double?
    public let rate: Float
    public let volume: Float
    public let error: String?
    public let hasPrevious: Bool
    public let hasNext: Bool
    /// While a Clip plays, the fields above describe the paused episode selection and this the Clip.
    public var clipReview: ClipReviewSnapshot? = nil
    /// Canonical video identity. A configured resolver keeps playback native.
    public var youtubeVideoID: String? = nil
}

public struct ClipReviewSnapshot: Codable, Sendable, Equatable {
    public let clipIDs: [String]
    public let index: Int
    public let autoplayNext: Bool
    public let clipID: String
    public let status: String
    public let position: Double
    public let duration: Double?
    public let error: String?
}

struct ClipReviewQueue: Equatable { var clipIDs: [String]; var index: Int; var autoplayNext: Bool }

/// AVPlayer outlives the WebView's rendering lifecycle; JS receives snapshots, never media ownership.
@MainActor public final class NativeAudioPlayer {
    nonisolated public static let defaultPeriodicCheckpointInterval: TimeInterval = 30
    nonisolated public static let foregroundTimeObserverInterval: TimeInterval = 0.25
    nonisolated public static let backgroundTimeObserverInterval: TimeInterval = 5.0

    private var player: AVPlayer
    private var source: PlaybackSource?
    private var itemObservation: NSKeyValueObservation?
    private var controlObservation: NSKeyValueObservation?
    private var timeObserver: Any?
    private var isBackgrounded = false
    private var endObserver: NSObjectProtocol?
    private var failureObserver: NSObjectProtocol?
    private var recoveryTask: Task<Void, Never>?
    private var recoveryAttempts = 0
    private var failureHandledItem: ObjectIdentifier?
    private var lastKnownPosition: Double?
    private var wantsPlayback = false
    private var preparing = false
    private var preparingSeek = false
    private var selectedRate: Float = 1
    private var selectedVolume: Float = 1
    private let preferences: PlaybackPreferencesStore?
    private let periodicCheckpointInterval: TimeInterval
    private let clock: () -> Date
    private var lastCheckpoint = Date.distantPast
    private var lastCheckpointedEpisodeID: Int?
    private var lastCheckpointedPosition: Double?
    private let sessionId = UUID().uuidString
    private var sequence = 0
    private var queue = PlaybackQueue(episodeIDs: [], currentEpisodeID: nil)
    private var interruption = PlaybackInterruptionPolicy()
    private static let syncFailureMessage = "播放进度未能同步到云端，请检查网络或重新登录；重新播放前请留意进度。"
    private var systemError: String?
    private let sessionActivation: (() throws -> Void)?
    private let youtubeResolver: (any YouTubePlaybackResolving)?
    private var resolvingVideo: Task<URL, Error>?
    private var loadGeneration = 0
    /// Bumped by every play/pause/interruption command; an activation that finishes after a newer command is stale.
    private var commandEpoch = 0
    private var preparedPosition: Double?
    /// Read-only media surface attachment; control and lifetime remain here.
    public var videoPlayer: AVPlayer { player }
    #if os(iOS)
    private var systemAudio: SystemAudioIntegration?
    #endif
    public var onSnapshot: ((NativePlaybackSnapshot) -> Void)?
    public var onCheckpoint: ((Int, Double, Double) -> Void)?
    public var onEnded: ((Int) -> Void)?
    public var onSkip: ((Bool) -> Void)?
    public var onPause: (() -> Void)?
    public var onClipEnded: ((String) -> Void)?
    /// Episode selection held paused while a Clip plays; restored when the review ends.
    private var reviewSaved: PlaybackSource?
    private var reviewSavedDuration: Double?
    private(set) var reviewQueue: ClipReviewQueue?
    /// Clock of an external (YouTube) selection, reported by the embedded player.
    private var externalPosition: Double = 0
    private var externalDuration: Double?
    private var isExternal: Bool { youtubeResolver == nil && source?.youtubeVideoID != nil && source?.clipID == nil }

    public init(player: AVPlayer = AVPlayer(), preferences: PlaybackPreferencesStore? = nil,
                sessionActivation: (() throws -> Void)? = nil,
                youtubeResolver: (any YouTubePlaybackResolving)? = nil,
                periodicCheckpointInterval: TimeInterval = NativeAudioPlayer.defaultPeriodicCheckpointInterval,
                clock: @escaping () -> Date = Date.init) {
        self.player = player
        self.youtubeResolver = youtubeResolver
        self.sessionActivation = sessionActivation
        self.preferences = preferences
        self.periodicCheckpointInterval = max(5, periodicCheckpointInterval)
        self.clock = clock
        let saved = preferences?.load() ?? .initial
        selectedRate = saved.rate
        selectedVolume = saved.volume
        player.volume = saved.volume
        installPlayerObservers()
        #if os(iOS)
        systemAudio = SystemAudioIntegration(player: self)
        #endif
    }

    private func installPlayerObservers() {
        // A video layer must not make audio stop when the app is backgrounded.
        // https://developer.apple.com/documentation/avfoundation/avplayer/audiovisualbackgroundplaybackpolicy
        player.audiovisualBackgroundPlaybackPolicy = .continuesIfPossible
        installPeriodicTimeObserver()
        controlObservation = player.observe(\.timeControlStatus, options: [.new]) { [weak self] _, _ in
            Task { @MainActor in self?.emit() }
        }
    }

    private func installPeriodicTimeObserver() {
        if let timeObserver {
            player.removeTimeObserver(timeObserver)
            self.timeObserver = nil
        }
        let intervalSeconds = isBackgrounded ? Self.backgroundTimeObserverInterval : Self.foregroundTimeObserverInterval
        let timescale: CMTimeScale = isBackgrounded ? 60 : 600
        timeObserver = player.addPeriodicTimeObserver(
            forInterval: CMTime(seconds: intervalSeconds, preferredTimescale: timescale),
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                self?.handlePeriodicTimeTick()
            }
        }
    }

    /// Switches AVPlayer's periodic observer cadence between foreground (4Hz smooth scrubber/transcript)
    /// and background (0.2Hz low-power maintenance) and emits an immediate snapshot upon foreground resume.
    public func setBackgrounded(_ backgrounded: Bool) {
        guard isBackgrounded != backgrounded else { return }
        isBackgrounded = backgrounded
        installPeriodicTimeObserver()
        if !backgrounded, source != nil {
            emit()
        }
    }

    func handlePeriodicTimeTick() {
        emit()
        maybePeriodicCheckpoint()
    }

    private func maybePeriodicCheckpoint() {
        guard wantsPlayback, clock().timeIntervalSince(lastCheckpoint) >= periodicCheckpointInterval else { return }
        checkpoint()
    }

    var isActivelyPlayingOrPreparing: Bool {
        wantsPlayback || preparing || player.timeControlStatus != .paused
    }

    deinit {
        recoveryTask?.cancel()
        resolvingVideo?.cancel()
        if let timeObserver { player.removeTimeObserver(timeObserver) }
        if let endObserver { NotificationCenter.default.removeObserver(endObserver) }
        if let failureObserver { NotificationCenter.default.removeObserver(failureObserver) }
    }

    public var snapshot: NativePlaybackSnapshot {
        appSnapshot(from: mediaSnapshot)
    }

    private func appSnapshot(from media: NativePlaybackSnapshot) -> NativePlaybackSnapshot {
        guard let clipID = source?.clipID, let review = reviewQueue else { return media }
        // One engine: the episode selection stays paused while its Clip review is audible.
        var state = NativePlaybackSnapshot(schemaVersion: 1, sessionId: sessionId, sequence: media.sequence,
            episodeID: reviewSaved?.episodeID, title: reviewSaved?.title, status: reviewSaved == nil ? "idle" : "paused",
            position: reviewSaved?.position ?? 0, duration: reviewSavedDuration, rate: selectedRate, volume: player.volume,
            error: nil, hasPrevious: queue.previousID != nil, hasNext: queue.nextID != nil)
        state.clipReview = ClipReviewSnapshot(clipIDs: review.clipIDs, index: review.index, autoplayNext: review.autoplayNext,
            clipID: clipID, status: media.status, position: media.position, duration: media.duration, error: media.error)
        return state
    }

    /// What is actually audible; the system Now Playing surface follows this.
    var mediaSnapshot: NativePlaybackSnapshot {
        // Reads and events share one clock; a delayed command response cannot rewind the UI.
        sequence += 1
        return buildMediaSnapshot(sequence: sequence)
    }

    func currentMediaSnapshotForNowPlaying() -> NativePlaybackSnapshot {
        buildMediaSnapshot(sequence: sequence)
    }

    private func buildMediaSnapshot(sequence: Int) -> NativePlaybackSnapshot {
        let hasPrevious = source?.clipID != nil ? (reviewQueue?.index ?? 0) > 0 : queue.previousID != nil
        let hasNext = source?.clipID != nil
            ? reviewQueue.map { $0.index + 1 < $0.clipIDs.count } ?? false : queue.nextID != nil
        if isExternal {
            var state = NativePlaybackSnapshot(schemaVersion: 1, sessionId: sessionId, sequence: sequence, episodeID: source?.episodeID, title: source?.title,
                status: systemError != nil ? "failed" : wantsPlayback ? "playing" : "paused", position: externalPosition, duration: externalDuration,
                rate: selectedRate, volume: player.volume, error: systemError, hasPrevious: hasPrevious, hasNext: hasNext)
            state.youtubeVideoID = source?.youtubeVideoID
            return state
        }
        let failed = recoveryTask == nil && (player.currentItem?.status == .failed || player.status == .failed || systemError != nil)
        let duration = player.currentItem?.duration.seconds
        let status = source == nil ? "idle" : failed ? "failed" : preparing ? "loading"
            : player.timeControlStatus == .playing ? "playing"
            : player.timeControlStatus == .waitingToPlayAtSpecifiedRate ? "buffering" : "paused"
        var state = NativePlaybackSnapshot(schemaVersion: 1, sessionId: sessionId, sequence: sequence, episodeID: source?.episodeID, title: source?.title, status: status,
            position: position, duration: duration.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } ?? source?.duration,
            rate: selectedRate, volume: player.volume, error: systemError ?? (failed ? "音频无法播放，请重试。" : nil),
            hasPrevious: hasPrevious, hasNext: hasNext)
        state.youtubeVideoID = source?.youtubeVideoID
        return state
    }

    /// The embedded YouTube player's report for the current external selection: its clock, whether it plays, or its
    /// end (which advances the queue exactly like an audio item ending). Reports for another selection are ignored.
    public func reportExternal(episodeID: Int, position: Double?, duration: Double?, playing: Bool?, ended: Bool) {
        guard isExternal, source?.episodeID == episodeID else { return }
        if let position, position.isFinite, position >= 0 { externalPosition = position }
        if let duration, duration.isFinite, duration > 0 { externalDuration = duration }
        if let playing { wantsPlayback = playing }
        if ended {
            let advance = wantsPlayback || playing == nil
            wantsPlayback = false; checkpoint(); emit()
            if advance { onEnded?(episodeID) }
            return
        }
        maybePeriodicCheckpoint()
        emit()
    }

    public func setQueue(_ queue: PlaybackQueue) {
        guard queue.revision >= self.queue.revision else { return }
        self.queue = queue; emit()
    }

    /// True while a cold-restored paused selection has not yet loaded media or been acted on by playback.
    public var isUntouchedRestore: Bool {
        source != nil && source?.clipID == nil && player.currentItem == nil && !preparing && !wantsPlayback && systemError == nil
    }

    /// Restore a paused selection without creating an AVPlayerItem or contacting its host.
    public func restore(_ saved: PlaybackSource) throws {
        guard source == nil, saved.position.isFinite, saved.position >= 0 else { return }
        try saved.validate()
        source = saved; wantsPlayback = false; preparing = false
        lastKnownPosition = saved.position
        preparedPosition = saved.position
        if saved.youtubeVideoID != nil { externalPosition = saved.position; externalDuration = nil }
        emit()
    }

    /// Reconcile a cold-restored paused selection with fresher server metadata/position without activating audio.
    public func updateRestored(_ updated: PlaybackSource) throws {
        guard source == nil || isUntouchedRestore, updated.position.isFinite, updated.position >= 0 else { return }
        if source == nil {
            try restore(updated)
            return
        }
        try updated.validate()
        let unchanged = source?.episodeID == updated.episodeID
            && source?.title == updated.title
            && source?.duration == updated.duration
            && abs(position - updated.position) < 0.5
        source = updated
        lastKnownPosition = updated.position
        preparedPosition = updated.position
        if updated.youtubeVideoID != nil { externalPosition = updated.position }
        if !unchanged { emit() }
    }

    func resetQueueForLibrary() {
        queue = PlaybackQueue(episodeIDs: [], currentEpisodeID: nil)
        emit()
    }

    public func load(_ newSource: PlaybackSource, startAt: Double? = nil, userInitiated: Bool = true) async throws {
        if let startAt, !startAt.isFinite || startAt < 0 { throw LibraryDatabaseError.invalidInput }
        try newSource.validate()
        guard newSource.position.isFinite, newSource.position >= 0 else { throw LibraryDatabaseError.invalidInput }
        // WKWebView owns its own audio session. Its interruption notification
        // must not permanently bar an explicit handoff back to AVPlayer.
        // A genuine AVPlayer interruption still blocks automatic resume.
        guard userInitiated || !interruption.interrupted else { throw PlaybackControlError.interrupted }
        commandEpoch += 1
        if userInitiated || source?.episodeID != newSource.episodeID || source?.clipID != newSource.clipID || source?.url != newSource.url {
            cancelRecovery(); recoveryAttempts = 0
        }
        if newSource.clipID == nil, source?.clipID != nil {
            // Selecting an episode ends any Clip review; the saved selection is superseded.
            reviewQueue = nil; reviewSaved = nil; reviewSavedDuration = nil
        }
        if startAt == nil, source?.clipID == newSource.clipID, source?.episodeID == newSource.episodeID, source?.url == newSource.url, player.currentItem != nil, player.currentItem?.status != .failed, player.status != .failed, systemError == nil {
            try await resume(userInitiated: userInitiated); return
        }
        loadGeneration += 1
        let generation = loadGeneration
        resolvingVideo?.cancel(); resolvingVideo = nil
        if newSource.youtubeVideoID != nil, youtubeResolver == nil {
            interruption = PlaybackInterruptionPolicy()
            // External media: release any audio item (saving its position) and hand the clock to the embedded player.
            checkpoint()
            player.pause(); clearItemObservers()
            player.replaceCurrentItem(with: nil)
            let initialExternalPosition = startAt ?? newSource.position
            systemError = nil; source = newSource; preparing = false; wantsPlayback = true
            externalPosition = initialExternalPosition; externalDuration = nil
            if newSource.clipID == nil {
                lastCheckpoint = clock()
                if startAt != nil || lastCheckpointedEpisodeID != newSource.episodeID {
                    lastCheckpointedEpisodeID = nil
                    lastCheckpointedPosition = nil
                }
            }
            emit(); return
        }
        // A pause or interruption while iOS activates the session still selects the new
        // source, prepared paused; only a newer load supersedes this one entirely.
        let playWhenReady = try await activateSession()
        guard generation == loadGeneration else { return }
        if player.status == .failed { recreatePlayer() }
        if playWhenReady { interruption = PlaybackInterruptionPolicy() }
        systemError = nil
        checkpoint()
        player.pause()
        clearItemObservers()
        source = newSource; wantsPlayback = playWhenReady; preparing = true
        preparingSeek = false
        preparedPosition = startAt ?? newSource.position
        lastKnownPosition = preparedPosition
        if newSource.clipID == nil {
            lastCheckpoint = clock()
            if startAt != nil || lastCheckpointedEpisodeID != newSource.episodeID {
                lastCheckpointedEpisodeID = nil
                lastCheckpointedPosition = nil
            }
        }
        failureHandledItem = nil
        player.replaceCurrentItem(with: nil)
        let mediaURL: URL
        if let id = newSource.youtubeVideoID, let youtubeResolver {
            emit()
            let task = Task { try await youtubeResolver.resolve(videoID: id) }
            resolvingVideo = task
            do { mediaURL = try await task.value }
            catch {
                guard generation == loadGeneration else { return }
                resolvingVideo = nil; preparing = false; wantsPlayback = false
                systemError = "无法加载 YouTube 音视频，请检查网络后重试。"; emit()
                throw error
            }
            guard generation == loadGeneration else { return }
            if Task.isCancelled { pause(); return }
            resolvingVideo = nil
        } else { mediaURL = newSource.url }
        let item = AVPlayerItem(asset: AVURLAsset(url: mediaURL, options: newSource.httpCookies.isEmpty ? nil
            : [AVURLAssetHTTPCookiesKey: newSource.httpCookies]))
        player.replaceCurrentItem(with: item)
        itemObservation = item.observe(\.status, options: [.initial, .new]) { [weak self] item, _ in
            Task { @MainActor in
                guard let self, generation == self.loadGeneration, self.player.currentItem === item else { return }
                if item.status == .readyToPlay {
                    guard self.preparing, !self.preparingSeek else { return }
                    self.preparingSeek = true
                    // HLS may be ready before AVPlayerItem publishes a finite
                    // duration. Read the selected asset before deciding whether
                    // a saved end-of-episode checkpoint means restart at zero.
                    let itemDuration = item.duration.seconds
                    let duration = itemDuration.isFinite && itemDuration > 0 ? itemDuration
                        : ((try? await item.asset.load(.duration).seconds) ?? itemDuration)
                    guard generation == self.loadGeneration, self.player.currentItem === item,
                          item.status == .readyToPlay, self.failureHandledItem != ObjectIdentifier(item) else { return }
                    let end = duration.isFinite && duration > 0 ? duration : nil
                    // A transcript timestamp is an explicit destination, not an old resume checkpoint.
                    let requested = self.preparedPosition ?? newSource.position
                    let start = startAt != nil
                        ? (end.map { min(requested, max(0, $0 - 0.05)) } ?? requested)
                        : (end.map { requested >= $0 - 1 ? 0 : min(requested, $0) } ?? requested)
                    // Mark before awaiting so repeated KVO ready notifications cannot seek twice.
                    if start > 0 { await self.player.seek(to: CMTime(seconds: start, preferredTimescale: 600)) }
                    guard generation == self.loadGeneration, self.player.currentItem === item,
                          item.status == .readyToPlay, self.failureHandledItem != ObjectIdentifier(item) else { return }
                    self.preparing = false
                    self.preparedPosition = nil
                    if self.wantsPlayback { self.player.rate = self.selectedRate }
                } else if item.status == .failed { self.handlePlaybackFailure(item, error: item.error, generation: generation) }
                self.emit()
            }
        }
        endObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.player.currentItem === item else { return }
                let advance = self.wantsPlayback
                self.wantsPlayback = false; self.checkpoint(); self.emit()
                if advance {
                    if let clipID = newSource.clipID { self.onClipEnded?(clipID) } else { self.onEnded?(newSource.episodeID) }
                }
            }
        }
        failureObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime, object: item, queue: .main) { [weak self] note in
            let error = note.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? NSError
            Task { @MainActor in self?.handlePlaybackFailure(item, error: error ?? item.error, generation: generation) }
        }
        emit()
    }

    public func resume(userInitiated: Bool = true) async throws {
        guard userInitiated || !interruption.interrupted else { throw PlaybackControlError.interrupted }
        commandEpoch += 1
        if userInitiated { recoveryAttempts = 0 }
        if isExternal { interruption = PlaybackInterruptionPolicy(); systemError = nil; wantsPlayback = true; emit(); return }
        if recoveryTask != nil || player.currentItem == nil || player.currentItem?.status == .failed || player.status == .failed || systemError != nil, let source {
            let resumePosition = position
            let explicitSeekWhileCold = player.currentItem == nil && abs(resumePosition - source.position) > 0.05
            try await load(source.withPosition(resumePosition), startAt: explicitSeekWhileCold ? resumePosition : nil, userInitiated: userInitiated)
            return
        }
        guard player.currentItem != nil, player.currentItem?.status != .failed else { throw LibraryDatabaseError.invalidInput }
        guard try await activateSession() else { return }
        // Other apps need not send an interruption-ended event. Explicit Play
        // reacquires the session; clear the interruption only after iOS accepts it.
        interruption = PlaybackInterruptionPolicy()
        systemError = nil
        wantsPlayback = true
        if !preparing {
            let item = player.currentItem
            if let duration = snapshot.duration, position >= duration - 0.1 {
                await player.seek(to: .zero)
                guard player.currentItem === item, wantsPlayback else { return }
            }
            player.rate = selectedRate
        }
        emit()
    }

    public func pause() {
        commandEpoch += 1
        cancelRecovery()
        interruption.cancelResume()
        onPause?()
        if resolvingVideo != nil {
            loadGeneration += 1; resolvingVideo?.cancel(); resolvingVideo = nil; preparing = false
        }
        wantsPlayback = false; player.pause(); checkpoint(); emit()
    }

    func reportSyncFailure() {
        systemError = Self.syncFailureMessage
        emit()
    }

    func clearSyncFailure() {
        guard systemError == Self.syncFailureMessage else { return }
        systemError = nil
        emit()
    }

    /// Queue removal releases the old item and restores the replacement paused, without network I/O.
    public func replaceRemovedSelection(with saved: PlaybackSource?) throws {
        try saved?.validate()
        pause()
        clearItemObservers()
        player.replaceCurrentItem(with: nil)
        source = nil; preparing = false; systemError = nil
        lastKnownPosition = nil
        preparedPosition = nil
        lastCheckpoint = .distantPast
        lastCheckpointedEpisodeID = nil
        lastCheckpointedPosition = nil
        if let saved { try restore(saved) } else { emit() }
    }

    /// Detach an open local file before deletion, retaining a paused remote selection and its position.
    public func releaseLocalAudio(episodeID: Int) {
        if let saved = reviewSaved, saved.episodeID == episodeID, saved.localAudio != nil {
            // The paused selection behind a Clip review must not point at a deleted file.
            reviewSaved = saved.remote(position: saved.position)
        }
        guard let current = source, current.episodeID == episodeID, current.localAudio != nil else { return }
        let savedPosition = position
        pause()
        clearItemObservers()
        player.replaceCurrentItem(with: nil)
        source = current.remote(position: savedPosition)
        lastKnownPosition = savedPosition
        preparing = false
        systemError = source == nil ? "本地音频已释放，该节目没有可用的在线音源。" : nil
        emit()
    }

    func interruptionBegan() {
        // The external player's own session owns interruption handling. Echoing
        // that event into the native policy can deadlock YouTube -> RSS switching.
        guard !isExternal else { return }
        commandEpoch += 1
        cancelRecovery()
        onPause?()
        interruption.begin(wantedPlayback: wantsPlayback)
        wantsPlayback = false; player.pause(); checkpoint(); emit()
    }

    func interruptionEnded(shouldResume: Bool) async {
        guard interruption.end(shouldResume: shouldResume) else { return }
        do { try await resume(userInitiated: false) }
        catch PlaybackControlError.sessionUnavailable, PlaybackControlError.interrupted, is CancellationError {
            // System declined automatic session reclamation (e.g. overlapping call/alarm); stay cleanly paused without a false error banner.
            wantsPlayback = false; player.pause(); emit()
        }
        catch { reportSystemFailure() }
    }

    func mediaServicesReset() {
        checkpoint()
        pause()
        interruption = PlaybackInterruptionPolicy()
        recreatePlayer()
        preparing = false
        systemError = source == nil ? nil : "音频服务已重置，请重新播放。"
        emit()
    }

    func reportSystemFailure() { commandEpoch += 1; cancelRecovery(); systemError = "系统播放操作失败，请重新播放。"; wantsPlayback = false; player.pause(); emit() }

    public func seek(to seconds: Double) async throws {
        if preparing, source?.youtubeVideoID != nil, youtubeResolver != nil {
            guard seconds.isFinite, seconds >= 0 else { throw LibraryDatabaseError.invalidInput }
            preparedPosition = seconds; emit(); return
        }
        if isExternal {
            guard seconds.isFinite, seconds >= 0 else { throw LibraryDatabaseError.invalidInput }
            externalPosition = externalDuration.map { min(seconds, $0) } ?? seconds
            #if os(iOS)
            systemAudio?.markPositionDiscontinuity()
            #endif
            checkpoint(); emit(); return
        }
        if let currentSource = source, currentSource.clipID == nil, player.currentItem == nil, !preparing, !wantsPlayback {
            guard seconds.isFinite, seconds >= 0 else { throw LibraryDatabaseError.invalidInput }
            let target = currentSource.duration.map { min(seconds, $0) } ?? seconds
            preparedPosition = target
            lastKnownPosition = target
            let now = clock()
            lastCheckpoint = now
            lastCheckpointedEpisodeID = currentSource.episodeID
            lastCheckpointedPosition = target
            onCheckpoint?(currentSource.episodeID, target, now.timeIntervalSince1970)
            #if os(iOS)
            systemAudio?.markPositionDiscontinuity()
            #endif
            emit()
            return
        }
        guard seconds.isFinite, seconds >= 0, let item = player.currentItem, item.status == .readyToPlay, !preparing else {
            throw LibraryDatabaseError.invalidInput
        }
        let duration = item.duration.seconds
        let target = duration.isFinite && duration > 0 ? min(seconds, duration) : seconds
        await player.seek(to: CMTime(seconds: target, preferredTimescale: 600))
        guard player.currentItem === item else { return }
        #if os(iOS)
        systemAudio?.markPositionDiscontinuity()
        #endif
        checkpoint(); emit()
    }

    public func setRate(_ rate: Float) throws {
        guard rate.isFinite, (0.5...3.5).contains(rate) else { throw LibraryDatabaseError.invalidInput }
        try preferences?.save(rate: rate, volume: selectedVolume)
        selectedRate = rate
        if wantsPlayback && !preparing { player.rate = rate }
        emit()
    }

    public func setVolume(_ volume: Float) throws {
        guard volume.isFinite, (0...1).contains(volume) else { throw LibraryDatabaseError.invalidInput }
        try preferences?.save(rate: selectedRate, volume: volume)
        selectedVolume = volume
        player.volume = volume
        emit()
    }

    public func checkpoint() {
        // Do not overwrite a saved resume point with a loading item's transient zero, or with a Clip's time.
        guard let source, source.clipID == nil else { return }
        if !isExternal { guard !preparing, player.currentItem?.status == .readyToPlay else { return } }
        let now = clock()
        let currentPos = position
        if lastCheckpointedEpisodeID == source.episodeID,
           let prevPos = lastCheckpointedPosition,
           abs(currentPos - prevPos) < 0.05,
           now.timeIntervalSince(lastCheckpoint) < periodicCheckpointInterval {
            return
        }
        lastCheckpoint = now
        lastCheckpointedEpisodeID = source.episodeID
        lastCheckpointedPosition = currentPos
        onCheckpoint?(source.episodeID, currentPos, now.timeIntervalSince1970)
    }

    private var position: Double {
        if isExternal { return externalPosition }
        if let preparedPosition { return preparedPosition }
        if player.currentItem == nil || player.currentItem?.status == .failed { return lastKnownPosition ?? source?.position ?? 0 }
        let value = player.currentTime().seconds; return value.isFinite ? max(0, value) : 0
    }
    private func emit() {
        if !preparing, player.currentItem?.status == .readyToPlay {
            let current = player.currentTime().seconds
            if current.isFinite { lastKnownPosition = max(0, current) }
        }
        let media = mediaSnapshot
        #if os(iOS)
        systemAudio?.update(media, podcastTitle: source?.podcastTitle, artworkURL: source?.artworkURL)
        #endif
        onSnapshot?(appSnapshot(from: media))
    }

    private func clearItemObservers() {
        itemObservation = nil
        for observer in [endObserver, failureObserver].compactMap({ $0 }) { NotificationCenter.default.removeObserver(observer) }
        endObserver = nil; failureObserver = nil
    }

    private func recreatePlayer() {
        clearItemObservers(); controlObservation = nil
        if let timeObserver { player.removeTimeObserver(timeObserver); self.timeObserver = nil }
        let muted = player.isMuted
        player.pause(); player = AVPlayer(); player.isMuted = muted; player.volume = selectedVolume
        installPlayerObservers()
        #if os(iOS)
        systemAudio?.invalidatePublication()
        #endif
        PlaybackDiagnosticJournal.shared.record(.playerRecreated)
    }

    private func cancelRecovery() {
        guard let recoveryTask else { return }
        recoveryTask.cancel(); self.recoveryTask = nil; preparing = false
        PlaybackDiagnosticJournal.shared.record(.recoveryCancelled)
    }

    private func handlePlaybackFailure(_ item: AVPlayerItem, error: Error?, generation: Int) {
        guard generation == loadGeneration, player.currentItem === item,
              failureHandledItem != ObjectIdentifier(item) else { return }
        failureHandledItem = ObjectIdentifier(item)
        let failure = PlaybackFailure(error)
        PlaybackDiagnosticJournal.shared.record(.itemFailed, failure: failure, retry: recoveryAttempts)
        let savedPosition = position
        preparedPosition = savedPosition
        let fallbackSource = source?.localAudio == nil ? source?.remote(position: savedPosition) : nil
        guard wantsPlayback, !interruption.interrupted, (failure.transient || fallbackSource != nil), recoveryAttempts < 1, let source else {
            preparing = false; wantsPlayback = false; player.pause()
            systemError = failure.transient ? "音频网络连接中断，点击播放可重试。" : "音频无法播放，请重试。"
            emit(); return
        }
        recoveryAttempts += 1; preparing = true; player.pause()
        PlaybackDiagnosticJournal.shared.record(.recoveryScheduled, failure: failure, retry: recoveryAttempts)
        recoveryTask = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .milliseconds(350)) } catch { return }
            guard let self, !Task.isCancelled, generation == self.loadGeneration, self.wantsPlayback,
                  !self.interruption.interrupted else { return }
            self.recoveryTask = nil
            PlaybackDiagnosticJournal.shared.record(.recoveryStarted, retry: self.recoveryAttempts)
            let retrySource = fallbackSource ?? source
            do { try await self.load(retrySource, startAt: savedPosition, userInitiated: false) }
            catch {
                guard self.source?.episodeID == source.episodeID, !Task.isCancelled else { return }
                self.preparing = false; self.wantsPlayback = false
                self.systemError = "音频重新连接失败，点击播放可重试。"; self.emit()
            }
        }
        emit()
    }

    /// Start or move within a Clip review. The first Clip saves the current episode selection, paused.
    func loadClip(_ clip: PlaybackSource, review: ClipReviewQueue, userInitiated: Bool = true) async throws {
        guard userInitiated || !interruption.interrupted else { throw PlaybackControlError.interrupted }
        guard clip.clipID != nil, review.clipIDs.indices.contains(review.index), review.clipIDs[review.index] == clip.clipID else {
            throw LibraryDatabaseError.invalidInput
        }
        if source?.clipID == nil {
            let current = mediaSnapshot
            reviewSaved = source.map { PlaybackSource(episodeID: $0.episodeID, title: $0.title, podcastTitle: $0.podcastTitle, url: $0.url,
                position: current.position, localAudio: $0.localAudio, remoteFallback: $0.remoteFallback, youtubeVideoID: $0.youtubeVideoID, artworkURL: $0.artworkURL) }
            reviewSavedDuration = current.duration
        }
        reviewQueue = review
        try await load(clip, startAt: 0, userInitiated: userInitiated)
    }

    func setReviewAutoplay(_ value: Bool) {
        guard source?.clipID != nil, reviewQueue != nil else { return }
        reviewQueue?.autoplayNext = value; emit()
    }

    /// Stop the Clip and restore the saved episode selection paused, without network I/O.
    func endClipReview() {
        guard source?.clipID != nil else { reviewQueue = nil; return }
        let saved = reviewSaved
        reviewQueue = nil; reviewSaved = nil; reviewSavedDuration = nil
        do { try replaceRemovedSelection(with: saved) }
        catch { try? replaceRemovedSelection(with: nil) }
    }
    /// AVAudioSession activation blocks while iOS negotiates routes (e.g. Bluetooth), so it runs
    /// off the main thread. Returns false when a newer command (pause, interruption, another
    /// load or resume) arrived while waiting; the caller then leaves the newer intent in place.
    private func activateSession() async throws -> Bool {
        let epoch = commandEpoch
        if let sessionActivation {
            try await AudioSessionActivation.perform(sessionActivation)
            return epoch == commandEpoch
        }
        #if os(iOS)
        do {
            try await AudioSessionActivation.perform(AudioSessionActivation.activateSystemSession)
            PlaybackDiagnosticJournal.shared.record(.audioSessionActivated)
        } catch {
            PlaybackDiagnosticJournal.shared.record(.audioSessionFailed)
            throw PlaybackControlError.sessionUnavailable
        }
        #endif
        return epoch == commandEpoch
    }
}

/// One private serial queue for every AVAudioSession change, so activations never overlap
/// and never block the main thread (Xcode reports main-thread activation as a hang risk).
enum AudioSessionActivation {
    private static let queue = DispatchQueue(label: "app.lintin.audio-session", qos: .userInitiated)

    static func perform(_ work: @escaping () throws -> Void) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            queue.async {
                do { try work(); continuation.resume() } catch { continuation.resume(throwing: error) }
            }
        }
    }

    static func activateSystemSession() throws {
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        // Re-applying the category while the session is active is itself a reported hang risk;
        // set it only when another component changed it.
        if session.category != .playback || session.mode != .spokenAudio {
            try session.setCategory(.playback, mode: .spokenAudio)
        }
        try session.setActive(true)
        #endif
    }
}
