import Foundation

/// Governs `MPNowPlayingInfoCenter` and `MPRemoteCommandCenter` mutations so `0.25s` playback ticks
/// do not flood `mediaremoted`, SpringBoard, Dynamic Island, or Bluetooth AVRCP with redundant IPC.
/// Apple's Now Playing center interpolates elapsed time automatically from `ElapsedPlaybackTime` + `PlaybackRate`.
public struct NowPlayingPublicationPolicy: Sendable {
    public static let defaultDriftToleranceSeconds: Double = 3.0
    public static let defaultPlayingResyncIntervalSeconds: TimeInterval = 30.0

    public struct CommandAvailability: Equatable, Sendable {
        public let hasEpisode: Bool
        public let available: Bool
        public let hasNext: Bool
        public let hasPrevious: Bool

        public init(state: NativePlaybackSnapshot) {
            let hasEpisode = state.episodeID != nil
            let available = hasEpisode && state.status != "failed"
            self.hasEpisode = hasEpisode
            self.available = available
            self.hasNext = available && state.hasNext
            self.hasPrevious = available && state.hasPrevious
        }
    }

    public enum InfoDecision: Equatable, Sendable {
        case skip
        case publish
        case clear
    }

    public struct Evaluation: Equatable, Sendable {
        public let info: InfoDecision
        public let updateCommands: Bool
        public let commands: CommandAvailability
    }

    private struct PublishedRecord: Equatable, Sendable {
        let episodeID: Int
        let clipID: String?
        let title: String?
        let podcastTitle: String?
        let hasArtwork: Bool
        let status: String
        let rate: Float
        let duration: Double?
        let position: Double
        let publishedAt: TimeInterval
    }

    public let driftToleranceSeconds: Double
    public let playingResyncIntervalSeconds: TimeInterval
    private var lastPublished: PublishedRecord?
    private var lastCommands: CommandAvailability?
    private var clearedOnce = false

    public init(
        driftToleranceSeconds: Double = NowPlayingPublicationPolicy.defaultDriftToleranceSeconds,
        playingResyncIntervalSeconds: TimeInterval = NowPlayingPublicationPolicy.defaultPlayingResyncIntervalSeconds
    ) {
        self.driftToleranceSeconds = max(0.5, driftToleranceSeconds)
        self.playingResyncIntervalSeconds = max(5.0, playingResyncIntervalSeconds)
    }

    public mutating func invalidate() {
        lastPublished = nil
        lastCommands = nil
        clearedOnce = false
    }

    public mutating func markPositionDiscontinuity() {
        lastPublished = nil
    }

    public mutating func evaluate(
        state: NativePlaybackSnapshot,
        podcastTitle: String?,
        hasArtwork: Bool,
        now: TimeInterval
    ) -> Evaluation {
        let commands = CommandAvailability(state: state)
        let updateCommands = commands != lastCommands
        lastCommands = commands

        guard let episodeID = state.episodeID else {
            let shouldClear = lastPublished != nil || !clearedOnce
            lastPublished = nil
            clearedOnce = true
            return Evaluation(info: shouldClear ? .clear : .skip, updateCommands: updateCommands, commands: commands)
        }

        clearedOnce = false

        guard let previous = lastPublished else {
            record(episodeID: episodeID, state: state, podcastTitle: podcastTitle, hasArtwork: hasArtwork, now: now)
            return Evaluation(info: .publish, updateCommands: updateCommands, commands: commands)
        }

        let structuralChange = previous.episodeID != episodeID
            || previous.clipID != state.clipReview?.clipID
            || previous.title != state.title
            || previous.podcastTitle != podcastTitle
            || previous.hasArtwork != hasArtwork
            || previous.status != state.status
            || abs(previous.rate - state.rate) > 0.001
            || Self.durationChanged(previous.duration, state.duration)

        if structuralChange {
            record(episodeID: episodeID, state: state, podcastTitle: podcastTitle, hasArtwork: hasArtwork, now: now)
            return Evaluation(info: .publish, updateCommands: updateCommands, commands: commands)
        }

        let elapsedWall = max(0, now - previous.publishedAt)
        let effectiveRate = previous.status == "playing" ? Double(previous.rate) : 0.0
        let interpolatedPosition = previous.position + elapsedWall * effectiveRate
        let drift = abs(state.position - interpolatedPosition)

        if drift >= driftToleranceSeconds || (state.status == "playing" && elapsedWall >= playingResyncIntervalSeconds) {
            record(episodeID: episodeID, state: state, podcastTitle: podcastTitle, hasArtwork: hasArtwork, now: now)
            return Evaluation(info: .publish, updateCommands: updateCommands, commands: commands)
        }

        return Evaluation(info: .skip, updateCommands: updateCommands, commands: commands)
    }

    private mutating func record(
        episodeID: Int,
        state: NativePlaybackSnapshot,
        podcastTitle: String?,
        hasArtwork: Bool,
        now: TimeInterval
    ) {
        lastPublished = PublishedRecord(
            episodeID: episodeID,
            clipID: state.clipReview?.clipID,
            title: state.title,
            podcastTitle: podcastTitle,
            hasArtwork: hasArtwork,
            status: state.status,
            rate: state.rate,
            duration: state.duration,
            position: state.position,
            publishedAt: now
        )
    }

    static func durationChanged(_ lhs: Double?, _ rhs: Double?) -> Bool {
        switch (lhs, rhs) {
        case (nil, nil):
            return false
        case let (.some(a), .some(b)):
            return abs(a - b) >= 0.5
        default:
            return true
        }
    }
}

/// Suppresses time-only `playerStateChanged` Capacitor bridge IPC events while the host app is in `.background`,
/// allowing iOS to suspend `WKWebView` WebContent during screen-locked playback while still delivering real state
/// transitions (`pause`, `ended`, track advance, error) and an immediate snapshot on `willEnterForeground`.
public struct PlaybackBridgeForwardingGate: Sendable {
    private var lastForwarded: NativePlaybackSnapshot?
    public private(set) var suppressedBackgroundTicks = 0

    public init() {}

    public mutating func shouldForward(_ state: NativePlaybackSnapshot, isBackground: Bool) -> Bool {
        guard isBackground else {
            lastForwarded = state
            suppressedBackgroundTicks = 0
            return true
        }
        if let previous = lastForwarded, Self.isTimeOnlyDelta(from: previous, to: state) {
            suppressedBackgroundTicks += 1
            return false
        }
        lastForwarded = state
        suppressedBackgroundTicks = 0
        return true
    }

    public mutating func foregroundResyncSnapshot(current: NativePlaybackSnapshot) -> NativePlaybackSnapshot? {
        let needsSync = suppressedBackgroundTicks > 0
            || lastForwarded == nil
            || !Self.isEquivalent(lastForwarded!, current)
        suppressedBackgroundTicks = 0
        guard needsSync else { return nil }
        lastForwarded = current
        return current
    }

    static func isTimeOnlyDelta(from lhs: NativePlaybackSnapshot, to rhs: NativePlaybackSnapshot) -> Bool {
        lhs.sessionId == rhs.sessionId
            && lhs.episodeID == rhs.episodeID
            && lhs.title == rhs.title
            && lhs.status == rhs.status
            && !NowPlayingPublicationPolicy.durationChanged(lhs.duration, rhs.duration)
            && abs(lhs.rate - rhs.rate) <= 0.001
            && abs(lhs.volume - rhs.volume) <= 0.001
            && lhs.error == rhs.error
            && lhs.hasPrevious == rhs.hasPrevious
            && lhs.hasNext == rhs.hasNext
            && lhs.youtubeVideoID == rhs.youtubeVideoID
            && isTimeOnlyClipDelta(lhs.clipReview, rhs.clipReview)
    }

    private static func isTimeOnlyClipDelta(_ lhs: ClipReviewSnapshot?, _ rhs: ClipReviewSnapshot?) -> Bool {
        switch (lhs, rhs) {
        case (nil, nil):
            return true
        case let (.some(a), .some(b)):
            return a.clipIDs == b.clipIDs
                && a.index == b.index
                && a.autoplayNext == b.autoplayNext
                && a.clipID == b.clipID
                && a.status == b.status
                && !NowPlayingPublicationPolicy.durationChanged(a.duration, b.duration)
                && a.error == b.error
        default:
            return false
        }
    }

    private static func isEquivalent(_ lhs: NativePlaybackSnapshot, _ rhs: NativePlaybackSnapshot) -> Bool {
        isTimeOnlyDelta(from: lhs, to: rhs)
            && abs(lhs.position - rhs.position) < 0.05
            && abs((lhs.clipReview?.position ?? 0) - (rhs.clipReview?.position ?? 0)) < 0.05
    }
}

/// Centralized native URLCache cap and memory-pressure purge entry point.
public enum NativeMemoryBudget {
    public static let sharedURLCacheMemoryBytes = 4 * 1024 * 1024
    public static let sharedURLCacheDiskBytes = 16 * 1024 * 1024

    public static func makeBoundedURLCache(directory: URL? = nil) -> URLCache {
        URLCache(
            memoryCapacity: sharedURLCacheMemoryBytes,
            diskCapacity: sharedURLCacheDiskBytes,
            directory: directory
        )
    }

    public static func configureProcessURLCache() {
        let current = URLCache.shared
        if current.memoryCapacity > sharedURLCacheMemoryBytes || current.diskCapacity > sharedURLCacheDiskBytes {
            URLCache.shared = makeBoundedURLCache()
        }
    }

    public static func purgeTransientCaches() {
        URLCache.shared.removeAllCachedResponses()
        FileCloudPlaybackStateStore.shared.evictMemoryCache()
        #if os(iOS)
        NowPlayingArtwork.clearCache()
        #endif
    }
}
