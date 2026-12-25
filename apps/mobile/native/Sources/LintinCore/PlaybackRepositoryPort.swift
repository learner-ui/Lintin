import Foundation

/// Playback is selected by library/account, while the local database remains owned by FeedRefreshService.
public protocol PlaybackRepositoryPort: Sendable {
    func playbackQueue() async throws -> PlaybackQueue
    func playbackQueueIfStale(maxAge: Duration) async throws -> PlaybackQueue
    func currentPlaybackQueue() async throws -> PlaybackQueue
    func playbackSource(episodeID: Int) async throws -> PlaybackSource
    func selectQueueEpisode(_ id: Int) async throws -> PlaybackSource
    func stepQueue(forward: Bool, expectedCurrent: Int?) async throws -> PlaybackSource?
    func enqueue(_ id: Int, next: Bool) async throws -> PlaybackQueue
    func reorderQueue(_ upcoming: [Int], expectedRevision: Int) async throws -> PlaybackQueue
    func removeQueuedEpisode(_ id: Int, expectedRevision: Int?) async throws -> PlaybackQueue
    func clearUpcomingQueue(expectedRevision: Int) async throws -> PlaybackQueue
    func savePlayback(episodeID: Int, position: Double, updatedAt: Double, duration: Double?) async throws
    func queueMetadata() async throws -> QueueMetadataSnapshot
    func saveQueueAsList(name: String, expectedRevision: Int) async throws -> SavedEpisodeList
    func cachedInitialRestore() async -> CloudRestoredPlayback?
    func reconcileRestoredPlayback(playbackUntouched: Bool) async throws -> CloudRestoredPlayback?
    func flushPendingCheckpoints() async
}

public extension PlaybackRepositoryPort {
    func playbackQueueIfStale(maxAge: Duration) async throws -> PlaybackQueue {
        try await playbackQueue()
    }
    func currentPlaybackQueue() async throws -> PlaybackQueue {
        try await playbackQueue()
    }
    func cachedInitialRestore() async -> CloudRestoredPlayback? { nil }
    func reconcileRestoredPlayback(playbackUntouched: Bool) async throws -> CloudRestoredPlayback? { nil }
    func flushPendingCheckpoints() async {}
}

extension FeedRefreshService: PlaybackRepositoryPort {}

public enum PlaybackLibraryScope {
    public static func accepts(_ supplied: String?, current: UUID?, switching: Bool) -> Bool {
        !switching && (supplied ?? "local") == (current?.uuidString ?? "local")
    }
}
