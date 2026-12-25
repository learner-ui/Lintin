import Foundation

public struct LibraryEpisode: Codable, Equatable {
    public let id: Int
    public let title: String
    public let podcastTitle: String
    public let artworkUrl: String?
    public let podcastArtworkUrl: String?
    public let durationSeconds: Double?
    public let positionSeconds: Double
    public let remoteAudioUrl: String?
    public let hasLocalAudio: Bool
    public let audioOrigin: String
    public let podcastID: Int
    public let publishedAt: String?
    public let description: String?
    public let lastPlayedAt: Double?
    public let userState: LibraryUserState
    public var workspaceReady: Bool = false
    public var hasTranscript: Bool = false
    public var webpageURL: String? = nil
}

public struct QueueMetadataSnapshot: Encodable {
    public let schemaVersion = 1
    public let queue: PlaybackQueue
    public let episodes: [LibraryEpisode]
}

public struct EpisodeNeighbor: Codable, Equatable {
    public let id: Int
    public let title: String
}

public struct EpisodeNavigation: Codable, Equatable {
    public let previous: EpisodeNeighbor?
    public let next: EpisodeNeighbor?
}

public struct EpisodeMetadataSnapshot: Encodable {
    public let schemaVersion = 1
    public let episode: LibraryEpisode?
    public let navigation: EpisodeNavigation
    public var related: [LibraryEpisode] = []
    private enum CodingKeys: String, CodingKey { case schemaVersion, episode, navigation, related }
    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(schemaVersion, forKey: .schemaVersion)
        try container.encode(episode, forKey: .episode)
        try container.encode(navigation, forKey: .navigation)
        try container.encode(related, forKey: .related)
    }
}

extension LibraryDatabase {
    /// No absolute paths or provider credentials cross the native bridge.
    public func episodes(state: LibraryPartition = .all) throws -> [LibraryEpisode] {
        try episodeProjection(clause: Self.libraryPartitionClause(state),
            order: "\(state == .history ? "s.updated_at" : "e.published_at") DESC,e.id DESC")
    }

    /// Podcast catalog includes saved metadata outside the user's Library partition.
    public func podcastEpisodes(id: Int, offset: Int, limit: Int, oldestFirst: Bool) throws -> [LibraryEpisode] {
        guard offset >= 0, (1...100).contains(limit) else { throw LibraryDatabaseError.invalidInput }
        _ = try podcast(id: id)
        let direction = oldestFirst ? "ASC" : "DESC"
        return try episodeProjection(clause: "e.podcast_id=?",
            order: "e.published_at \(direction),e.id \(direction) LIMIT ? OFFSET ?",
            arguments: [String(id), String(limit), String(offset)])
    }

    /// Detail routes remain readable after removal from Library; membership is not deletion.
    public func episode(id: Int) throws -> LibraryEpisode? {
        guard id > 0, id <= 9_007_199_254_740_991 else { throw LibraryDatabaseError.invalidInput }
        return try episodeProjection(clause: "e.id=?", order: "e.id", arguments: [String(id)]).first
    }

    /// Neighbors use the same podcast's stable publication order, including non-Library members.
    public func episodeMetadata(id: Int) throws -> EpisodeMetadataSnapshot {
        var result: EpisodeMetadataSnapshot!
        try transaction {
            let item = try episode(id: id)
            var previous: EpisodeNeighbor?
            var next: EpisodeNeighbor?
            if let item {
                let rows = try query("""
                    SELECT id,title,previous_id,previous_title,next_id,next_title FROM (
                        SELECT id,title,
                            lag(id) OVER episode_order AS previous_id,lag(title) OVER episode_order AS previous_title,
                            lead(id) OVER episode_order AS next_id,lead(title) OVER episode_order AS next_title
                        FROM episodes WHERE podcast_id=?
                        WINDOW episode_order AS (ORDER BY published_at DESC,id DESC)
                    ) WHERE id=?
                    """, [String(item.podcastID), String(id)])
                if let row = rows.first {
                    if let id = row[2].flatMap(Int.init), let title = row[3] { previous = EpisodeNeighbor(id: id, title: title) }
                    if let id = row[4].flatMap(Int.init), let title = row[5] { next = EpisodeNeighbor(id: id, title: title) }
                }
            }
            result = EpisodeMetadataSnapshot(episode: item, navigation: EpisodeNavigation(previous: previous, next: next))
            if let item { result.related = try relatedEpisodes(to: item) }
        }
        return result
    }

    /// Read queue identity and metadata together, independently of the visible Library partition.
    public func queueMetadata() throws -> QueueMetadataSnapshot {
        var result: QueueMetadataSnapshot!
        try transaction {
            let queue = try playbackQueue()
            let rows = try episodeProjection(clause: "e.id IN (SELECT episode_id FROM playback_queue)",
                order: "(SELECT position FROM playback_queue WHERE episode_id=e.id)")
            guard rows.map(\.id) == queue.episodeIDs else { throw LibraryDatabaseError.invalidInput }
            result = QueueMetadataSnapshot(queue: queue, episodes: rows)
        }
        return result
    }

    func episodeProjection(clause: String, order: String, arguments: [String?] = []) throws -> [LibraryEpisode] {
        try query("""
            SELECT e.id,e.title,p.title,e.artwork_url,p.artwork_url,e.duration,
                COALESCE(s.position,0),e.audio_url,
                CASE WHEN EXISTS(SELECT 1 FROM imported_audio i WHERE i.episode_id=e.id) THEN 'imported' ELSE 'rss' END,
                e.podcast_id,e.published_at,e.description,s.updated_at,
                u.starred,u.completed,u.is_read,u.in_library,u.in_inbox,u.revision,
                -- Web readiness: published knowledge and a present source transcript.
                EXISTS(SELECT 1 FROM ai_current_bundles a WHERE a.episode_id=e.id)
                  AND EXISTS(SELECT 1 FROM transcript_assets t WHERE t.episode_id=e.id),
                EXISTS(SELECT 1 FROM transcript_assets t WHERE t.episode_id=e.id),e.webpage_url
            FROM episodes e JOIN podcasts p ON p.id=e.podcast_id
            LEFT JOIN playback s ON s.episode_id=e.id
            JOIN episode_user_state u ON u.episode_id=e.id
            WHERE \(clause)
            ORDER BY \(order)
            """, arguments).map { row in
                guard let rawID = row[0], let id = Int(rawID),
                      let title = row[1], let podcast = row[2],
                      let rawPosition = row[6], let position = Double(rawPosition),
                      let podcastID = row[9].flatMap(Int.init), let revision = row[18].flatMap(Int.init) else {
                    throw LibraryDatabaseError.invalidInput
                }
                return LibraryEpisode(id: id, title: title, podcastTitle: podcast,
                    artworkUrl: row[3], podcastArtworkUrl: row[4],
                    durationSeconds: row[5].flatMap(Double.init), positionSeconds: position,
                    remoteAudioUrl: row[7], hasLocalAudio: try availableLocalAudio(episodeID: id) != nil,
                    audioOrigin: row[8]!, podcastID: podcastID, publishedAt: row[10],
                    description: row[11], lastPlayedAt: row[12].flatMap(Double.init),
                    userState: LibraryUserState(episodeID: id, starred: row[13] == "1", completed: row[14] == "1",
                        isRead: row[15] == "1", inLibrary: row[16] == "1", inInbox: row[17] == "1", revision: revision),
                    workspaceReady: row[19] == "1", hasTranscript: row[20] == "1", webpageURL: row[21])
            }
    }
}

/// What an episode share carries: its own title and podcast, plus its public RSS enclosure when there is one.
public struct EpisodeShare: Equatable, Sendable {
    public let title: String
    public let text: String
    public let url: URL?
}

extension LibraryDatabase {
    /// Never a device-local or `capacitor://` address; imported audio shares text only.
    public func episodeShare(id: Int) throws -> EpisodeShare {
        guard id > 0, let row = try query("SELECT e.title,p.title,e.audio_url FROM episodes e JOIN podcasts p ON p.id=e.podcast_id WHERE e.id=?",
                                          [String(id)]).first, let title = row[0], let podcast = row[1] else { throw LibraryDatabaseError.invalidInput }
        let url = row[2].flatMap { value in (try? Self.validateRemoteURL(value)) != nil ? URL(string: value) : nil }
        return EpisodeShare(title: title, text: "\(podcast) · \(title)", url: url)
    }
}
