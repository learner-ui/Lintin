import Foundation

public struct CatalogHistoryStatus: Codable, Equatable {
    public let status: String
    public let has_more: Bool
    public var added: Int = 0
}

struct CatalogHistoryState: Codable {
    var pending: [FeedEpisode] = []
    var status = "unknown"
    var terminal = "exhausted"
    var sourceURL: String?
    var checkedAt: Double = 0
    var youtube: YouTubeHistoryCursor?
    var publicStatus: CatalogHistoryStatus { .init(status: status, has_more: !["exhausted", "limited"].contains(status)) }
}

extension LibraryDatabase {
    func refreshYouTubeChannelMetadata(_ id: Int, cursor: YouTubeHistoryCursor) throws {
        guard let title = cursor.channelTitle, !title.isEmpty else { return }
        let podcast = try podcast(id: id)
        if case .youtube(.channel(let expected)) = try FeedSource.classify(podcast.feed_url) {
            guard cursor.channelID == expected else { throw YouTubeHistoryPage.invalid }
        } else { throw YouTubeHistoryPage.invalid }
        if let artwork = cursor.channelArtworkURL { try Self.validateRemoteURL(artwork) }
        try execute("UPDATE podcasts SET title=?,author=?,artwork_url=COALESCE(?,artwork_url),description=COALESCE(?,description) WHERE id=?",
            [title, title, cursor.channelArtworkURL, cursor.channelDescription, String(id)])
    }

    func migrateCatalogHistory() throws {
        try execute("CREATE TABLE IF NOT EXISTS podcast_catalog_history(podcast_id INTEGER PRIMARY KEY REFERENCES podcasts(id) ON DELETE CASCADE, state_json TEXT NOT NULL)")
        try execute("CREATE TABLE IF NOT EXISTS podcast_catalog_history_requests(podcast_id INTEGER NOT NULL REFERENCES podcasts(id) ON DELETE CASCADE, request_key TEXT NOT NULL, result_json TEXT NOT NULL, PRIMARY KEY(podcast_id,request_key))")
        try execute("PRAGMA user_version=45")
    }

    func catalogHistoryState(_ id: Int) throws -> CatalogHistoryState {
        _ = try podcast(id: id)
        guard let value = try query("SELECT state_json FROM podcast_catalog_history WHERE podcast_id=?", [String(id)]).first?[0] else { return .init() }
        let state = try JSONDecoder().decode(CatalogHistoryState.self, from: Data(value.utf8))
        if state.youtube != nil, state.youtube?.selectionVersion != 2 { return .init() }
        // Upgrade the previous feed-only terminal state immediately, without waiting for its TTL.
        if state.youtube == nil, state.status == "limited", case .youtube = try FeedSource.classify(podcast(id: id).feed_url) { return .init() }
        return Date().timeIntervalSince1970 - state.checkedAt >= 86400 ? .init() : state
    }

    func catalogHistoryKnown(_ id: Int) throws -> [FeedEpisode] {
        try query("SELECT guid,title,audio_url,duration,published_at FROM episodes WHERE podcast_id=?", [String(id)]).map {
            .init(guid: $0[0] ?? "", title: $0[1] ?? "", audioURL: $0[2], duration: $0[3].flatMap(Double.init), publishedAt: $0[4])
        }
    }

    func catalogHistoryReplay(_ id: Int, key: String) throws -> CatalogHistoryStatus? {
        guard let value = try query("SELECT result_json FROM podcast_catalog_history_requests WHERE podcast_id=? AND request_key=?", [String(id), key]).first?[0] else { return nil }
        return try JSONDecoder().decode(CatalogHistoryStatus.self, from: Data(value.utf8))
    }

    func publishCatalogHistory(_ id: Int, key: String, state: CatalogHistoryState) throws -> CatalogHistoryStatus {
        var state = state
        let feed = try subscriptions().first { $0.id == id }
        let podcast = try podcast(id: id)
        guard let feed else { throw LibraryDatabaseError.invalidInput }
        // Refresh may have added metadata while the network request was in flight.
        if case .youtube = try FeedSource.classify(podcast.feed_url) {
            let known = try catalogHistoryKnown(id), keys = Set(known.map(\.guid)), urls = Set(known.compactMap(\.audioURL))
            state.pending = state.pending.filter { !keys.contains($0.guid) && !urls.contains($0.audioURL ?? "") }
        } else {
            state.pending = CatalogHistoryIdentity.older(state.pending, known: try catalogHistoryKnown(id))
        }
        let batch = Array(state.pending.prefix(20))
        state.pending.removeFirst(batch.count)
        state.status = state.pending.isEmpty ? state.terminal : "more"
        state.checkedAt = Date().timeIntervalSince1970
        var result = state.publicStatus; result.added = batch.count
        try transaction {
            _ = try saveFeed(feedURL: feed.feedURL, title: podcast.title, artworkURL: podcast.image_url,
                episodes: batch, etag: feed.etag, lastModified: feed.lastModified,
                refreshedAt: feed.lastRefreshAt ?? 0, joinLibrary: false)
            try execute("INSERT INTO podcast_catalog_history VALUES(?,?) ON CONFLICT(podcast_id) DO UPDATE SET state_json=excluded.state_json",
                [String(id), String(decoding: try JSONEncoder().encode(state), as: UTF8.self)])
            try execute("INSERT INTO podcast_catalog_history_requests VALUES(?,?,?)", [String(id), key, String(decoding: try JSONEncoder().encode(result), as: UTF8.self)])
        }
        return result
    }
}
