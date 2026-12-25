import Foundation

public enum FeedImportVisibility: String, Codable { case `public`, `private` }
public enum FeedImportError: Error { case confirmationRequired, requestConflict }

public struct FeedImportRequest {
    public let requestID: String
    public let url: String
    public let limit: Int
    public let visibility: FeedImportVisibility

    public init(requestID: String, url: String, limit: Int, visibility: String, confirmed: Bool) throws {
        guard confirmed else { throw FeedImportError.confirmationRequired }
        guard let id = UUID(uuidString: requestID), (1...100).contains(limit),
              let visibility = FeedImportVisibility(rawValue: visibility) else { throw LibraryDatabaseError.invalidInput }
        let url = url.trimmingCharacters(in: .whitespacesAndNewlines)
        guard url.count <= 2000 else { throw LibraryDatabaseError.invalidInput }
        try LibraryDatabase.validateRemoteURL(url)
        self.requestID = id.uuidString; self.url = url; self.limit = limit; self.visibility = visibility
    }
}

public struct FeedImportResult: Codable, Equatable {
    public let schemaVersion: Int
    public let requestID: String
    public let podcastID: Int
    public let episodeIDs: [Int]
}

extension LibraryDatabase {
    func migrateFeedImports() throws {
        try execute("""
            CREATE TABLE feed_import_requests(
                request_id TEXT PRIMARY KEY, source_url TEXT NOT NULL,
                episode_limit INTEGER NOT NULL CHECK(episode_limit BETWEEN 1 AND 100),
                visibility TEXT NOT NULL CHECK(visibility IN ('public','private')),
                podcast_id INTEGER REFERENCES podcasts(id), completed_at REAL
            )
            """)
        try execute("""
            CREATE TABLE feed_import_episodes(
                request_id TEXT NOT NULL REFERENCES feed_import_requests(request_id),
                episode_id INTEGER NOT NULL REFERENCES episodes(id),
                position INTEGER NOT NULL CHECK(position>=0),
                PRIMARY KEY(request_id,episode_id), UNIQUE(request_id,position)
            )
            """)
        try execute("CREATE INDEX feed_import_episode_lookup ON feed_import_episodes(episode_id)")
        try execute("""
            CREATE TABLE public_feed_episodes(
                episode_id INTEGER PRIMARY KEY REFERENCES episodes(id),
                request_id TEXT NOT NULL REFERENCES feed_import_requests(request_id)
            )
            """)
        try execute("PRAGMA user_version=14")
    }

    /// Bind the caller's id to its exact intent before network I/O. Incomplete metadata-only
    /// requests may be explicitly retried; successful requests return their persisted result.
    func prepareFeedImport(_ request: FeedImportRequest) throws -> FeedImportResult? {
        var result: FeedImportResult?
        try transaction {
            try execute("""
                INSERT INTO feed_import_requests(request_id,source_url,episode_limit,visibility)
                VALUES(?,?,?,?) ON CONFLICT(request_id) DO NOTHING
                """, [request.requestID, request.url, String(request.limit), request.visibility.rawValue])
            guard let row = try query("""
                SELECT source_url,episode_limit,visibility,podcast_id,completed_at
                FROM feed_import_requests WHERE request_id=?
                """, [request.requestID]).first,
                  row[0] == request.url, row[1] == String(request.limit), row[2] == request.visibility.rawValue else {
                throw FeedImportError.requestConflict
            }
            if row[4] != nil {
                guard let podcastID = row[3].flatMap(Int.init) else { throw LibraryDatabaseError.invalidInput }
                let ids = try query("SELECT episode_id FROM feed_import_episodes WHERE request_id=? ORDER BY position",
                                    [request.requestID]).map { row -> Int in
                    guard let id = row[0].flatMap(Int.init) else { throw LibraryDatabaseError.invalidInput }
                    return id
                }
                result = FeedImportResult(schemaVersion: 1, requestID: request.requestID,
                                          podcastID: podcastID, episodeIDs: ids)
            }
        }
        return result
    }

    /// Publish catalog, explicit import provenance and public membership in one writer transaction.
    /// An import is not a follow action; private reimport does not revoke an earlier public import.
    /// `feedURL` is the resolved feed identity (the RSS behind an Apple link, a Xiaoyuzhou podcast page); the request
    /// keeps the URL the user confirmed.
    func publishFeedImport(_ request: FeedImportRequest, feedURL: String? = nil, feed: ParsedFeed, now: Double) throws -> FeedImportResult {
        var result: FeedImportResult!
        try transaction {
            if let saved = try prepareFeedImport(request) { result = saved; return }
            guard !feed.episodes.isEmpty else { throw FeedError.invalidFeed }
            // Match Web's newest-first limit; absent dates remain absent and sort last.
            let dated: [(index: Int, episode: FeedEpisode, date: String)] = feed.episodes.enumerated().map {
                ($0.offset, $0.element, $0.element.publishedAt.flatMap(FeedPublicationDate.normalize) ?? "")
            }
            let ordered = dated.sorted { lhs, rhs in
                lhs.date == rhs.date ? lhs.index < rhs.index : lhs.date > rhs.date
            }
            let selected = ordered.prefix(request.limit).map(\.episode)
            // Do not cache validators for a limited feed snapshot: a later full refresh must fetch it.
            let podcastID = try saveFeed(feedURL: feedURL ?? request.url, title: feed.title, artworkURL: feed.artworkURL, author: feed.author, description: feed.description,
                                        episodes: selected, refreshedAt: now, subscribe: false, language: feed.language)
            var ids: [Int] = []
            for (position, episode) in selected.enumerated() {
                guard let raw = try query("SELECT id FROM episodes WHERE podcast_id=? AND guid=?",
                                          [String(podcastID), episode.guid]).first?[0], let id = Int(raw) else {
                    throw LibraryDatabaseError.invalidInput
                }
                ids.append(id)
                try execute("INSERT INTO feed_import_episodes(request_id,episode_id,position) VALUES(?,?,?)",
                            [request.requestID, String(id), String(position)])
                // An explicit new import restores removed membership, preserving all other user state.
                try execute("UPDATE episode_user_state SET in_library=1,revision=revision+1 WHERE episode_id=? AND in_library=0", [String(id)])
                if request.visibility == .public {
                    try execute("INSERT INTO public_feed_episodes(episode_id,request_id) VALUES(?,?) ON CONFLICT(episode_id) DO NOTHING",
                                [String(id), request.requestID])
                }
            }
            try execute("UPDATE feed_import_requests SET podcast_id=?,completed_at=? WHERE request_id=?",
                        [String(podcastID), String(now), request.requestID])
            result = FeedImportResult(schemaVersion: 1, requestID: request.requestID,
                                      podcastID: podcastID, episodeIDs: ids)
        }
        return result
    }
}
