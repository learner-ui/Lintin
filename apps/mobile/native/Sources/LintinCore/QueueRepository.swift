import Foundation

public enum PlaybackQueueError: Error { case staleRevision }

public struct PlaybackQueue: Codable, Equatable, Sendable {
    public let revision: Int
    public let episodeIDs: [Int]
    public let currentEpisodeID: Int?

    public init(episodeIDs: [Int], currentEpisodeID: Int?, revision: Int = 0) {
        self.episodeIDs = episodeIDs; self.currentEpisodeID = currentEpisodeID; self.revision = revision
    }

    public var previousID: Int? {
        guard let currentEpisodeID, let index = episodeIDs.firstIndex(of: currentEpisodeID), index > 0 else { return nil }
        return episodeIDs[index - 1]
    }
    public var nextID: Int? {
        guard let currentEpisodeID else { return episodeIDs.first }
        guard let index = episodeIDs.firstIndex(of: currentEpisodeID), index + 1 < episodeIDs.count else { return nil }
        return episodeIDs[index + 1]
    }
}

extension LibraryDatabase {
    /// The drawer supplies all non-current members. A stale drag cannot overwrite a newer queue.
    public func reorderQueue(_ upcoming: [Int], expectedRevision: Int) throws -> PlaybackQueue {
        var result: PlaybackQueue!
        try transaction {
            let queue = try playbackQueue()
            guard expectedRevision >= 0, queue.revision == expectedRevision else { throw PlaybackQueueError.staleRevision }
            let members = queue.episodeIDs.filter { $0 != queue.currentEpisodeID }
            guard upcoming.count == members.count, Set(upcoming) == Set(members) else {
                throw LibraryDatabaseError.invalidInput
            }
            let ids = queue.currentEpisodeID.map { [$0] + upcoming } ?? upcoming
            result = ids == queue.episodeIDs ? queue : try replaceQueue(ids, current: queue.currentEpisodeID)
        }
        return result
    }

    public func playbackQueue() throws -> PlaybackQueue {
        let ids = try query("SELECT episode_id FROM playback_queue ORDER BY position").map { row -> Int in
            guard let id = row[0].flatMap(Int.init) else { throw LibraryDatabaseError.invalidInput }
            return id
        }
        guard let session = try query("SELECT current_episode_id,revision FROM playback_session WHERE id=1").first,
              let revision = session[1].flatMap(Int.init), revision >= 0 else { throw LibraryDatabaseError.invalidInput }
        let current = session[0].flatMap(Int.init)
        guard current == nil || ids.contains(current!) else { throw LibraryDatabaseError.invalidInput }
        return PlaybackQueue(episodeIDs: ids, currentEpisodeID: current, revision: revision)
    }

    public func replaceQueue(_ ids: [Int], current: Int?) throws -> PlaybackQueue {
        guard ids.count <= 10000, Set(ids).count == ids.count, current == nil || ids.contains(current!) else {
            throw LibraryDatabaseError.invalidInput
        }
        // Validate every member before touching the existing queue.
        for id in ids { _ = try playbackSource(episodeID: id, embedded: true) }
        try transaction {
            try execute("DELETE FROM playback_queue")
            for (index, id) in ids.enumerated() {
                try execute("INSERT INTO playback_queue(position,episode_id) VALUES(?,?)", [String(index),String(id)])
            }
            try execute("UPDATE playback_session SET current_episode_id=?,revision=revision+1 WHERE id=1", [current.map(String.init)])
        }
        return try playbackQueue()
    }

    /// Play Now keeps the previous current and remaining queue. Existing members keep their order.
    public func selectQueueEpisode(_ id: Int) throws -> PlaybackSource {
        let source = try playbackSource(episodeID: id, embedded: true)
        let queue = try playbackQueue()
        let ids = queue.episodeIDs.contains(id) ? queue.episodeIDs : [id] + queue.episodeIDs
        _ = try replaceQueue(ids, current: id)
        return source
    }

    public func enqueue(_ id: Int, next: Bool) throws -> PlaybackQueue {
        _ = try playbackSource(episodeID: id, embedded: true)
        let queue = try playbackQueue()
        if queue.currentEpisodeID == id { return queue }
        var ids = queue.episodeIDs.filter { $0 != id }
        if next {
            let insertion = queue.currentEpisodeID.flatMap { ids.firstIndex(of: $0) }.map { $0 + 1 } ?? 0
            ids.insert(id, at: insertion)
        } else { ids.append(id) }
        return try replaceQueue(ids, current: queue.currentEpisodeID)
    }

    public func removeQueuedEpisode(_ id: Int, expectedRevision: Int? = nil) throws -> PlaybackQueue {
        var result: PlaybackQueue!
        try transaction {
            let queue = try playbackQueue()
            if let expectedRevision, expectedRevision != queue.revision { throw PlaybackQueueError.staleRevision }
            guard id > 0 else { throw LibraryDatabaseError.invalidInput }
            let ids = queue.episodeIDs.filter { $0 != id }
            result = ids == queue.episodeIDs ? queue : try replaceQueue(ids,
                current: queue.currentEpisodeID == id ? ids.first : queue.currentEpisodeID)
        }
        return result
    }

    /// Web Clear leaves the current player visible and playing, but removes every other member.
    public func clearUpcomingQueue(expectedRevision: Int) throws -> PlaybackQueue {
        var result: PlaybackQueue!
        try transaction {
            let queue = try playbackQueue()
            guard queue.revision == expectedRevision else { throw PlaybackQueueError.staleRevision }
            let ids = queue.currentEpisodeID.map { [$0] } ?? []
            result = ids == queue.episodeIDs ? queue : try replaceQueue(ids, current: queue.currentEpisodeID)
        }
        return result
    }

    public func stepQueue(forward: Bool, expectedCurrent: Int? = nil) throws -> PlaybackSource? {
        let queue = try playbackQueue()
        if let expectedCurrent, queue.currentEpisodeID != expectedCurrent { return nil }
        guard let id = forward ? queue.nextID : queue.previousID else { return nil }
        return try selectQueueEpisode(id)
    }
}
