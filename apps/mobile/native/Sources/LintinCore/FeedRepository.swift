import Foundation

public struct FeedEpisode: Codable {
    public let guid: String
    public let title: String
    public let audioURL: String?
    public let artworkURL: String?
    public let duration: Double?
    public let publishedAt: String?
    public let description: String?
    public let webpageURL: String?

    public init(guid: String, title: String, audioURL: String? = nil,
                artworkURL: String? = nil, duration: Double? = nil,
                publishedAt: String? = nil, description: String? = nil, webpageURL: String? = nil) {
        self.guid = guid; self.title = title; self.audioURL = audioURL
        self.artworkURL = artworkURL; self.duration = duration
        self.publishedAt = publishedAt; self.description = description
        self.webpageURL = webpageURL
    }
}

public struct FeedSubscription: Codable, Equatable {
    public let id: Int
    public let feedURL: String
    public let title: String
    public let subscribed: Bool
    public let etag: String?
    public let lastModified: String?
    public let lastRefreshAt: Double?
}

extension LibraryDatabase {
    /// HTTP(S) metadata only. Reject credentials and local file schemes at the native boundary.
    static func validateRemoteURL(_ value: String) throws {
        guard let url = URLComponents(string: value),
              ["https", "http"].contains(url.scheme?.lowercased() ?? ""),
              let host = url.host, !host.isEmpty, url.user == nil, url.password == nil,
              url.fragment == nil else { throw LibraryDatabaseError.invalidInput }
    }

    /// A publisher's webpage may include an anchor; media URL validation stays unchanged.
    static func validateWebpageURL(_ value: String) throws {
        guard var url = URLComponents(string: value) else { throw LibraryDatabaseError.invalidInput }
        url.fragment = nil
        guard let withoutFragment = url.string else { throw LibraryDatabaseError.invalidInput }
        try validateRemoteURL(withoutFragment)
    }

    public func subscriptions() throws -> [FeedSubscription] {
        try query("SELECT id,feed_url,title,subscribed,etag,last_modified,last_refresh_at FROM podcasts WHERE feed_url<>? ORDER BY id",
                  [Self.importedFeed]).map { row in
            guard let id = row[0].flatMap(Int.init), let url = row[1], let title = row[2] else {
                throw LibraryDatabaseError.invalidInput
            }
            return FeedSubscription(id: id, feedURL: url, title: title, subscribed: row[3] == "1",
                etag: row[4], lastModified: row[5], lastRefreshAt: row[6].flatMap(Double.init))
        }
    }

    /// Called only after a successful parsed feed response. Never delete episodes absent from a later feed.
    @discardableResult
    public func saveFeed(feedURL: String, title: String, artworkURL: String? = nil, author: String? = nil, description: String? = nil,
                         episodes: [FeedEpisode], etag: String? = nil,
                         lastModified: String? = nil, refreshedAt: Double,
                         subscribe: Bool = false, language: String? = nil, joinLibrary: Bool = true) throws -> Int {
        try Self.validateRemoteURL(feedURL)
        guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              refreshedAt.isFinite, refreshedAt >= 0 else { throw LibraryDatabaseError.invalidInput }
        if let artworkURL { try Self.validateRemoteURL(artworkURL) }
        var ids = Set<String>()
        for episode in episodes {
            guard !episode.guid.isEmpty, !episode.title.isEmpty, ids.insert(episode.guid).inserted,
                  episode.duration == nil || (episode.duration!.isFinite && episode.duration! > 0) else {
                throw LibraryDatabaseError.invalidInput
            }
            if let url = episode.audioURL { try Self.validateRemoteURL(url) }
            if let url = episode.artworkURL { try Self.validateRemoteURL(url) }
            if let url = episode.webpageURL { try Self.validateWebpageURL(url) }
            if let date = episode.publishedAt, FeedPublicationDate.normalize(date) == nil {
                throw LibraryDatabaseError.invalidInput
            }
        }
        var podcastID = 0
        try transaction {
            try execute("""
                INSERT INTO podcasts(feed_url,title,artwork_url,subscribed,etag,last_modified,last_refresh_at,resolved_at)
                VALUES(?,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ',?,'unixepoch')) ON CONFLICT(feed_url) DO UPDATE SET
                title=excluded.title,artwork_url=excluded.artwork_url,
                subscribed=CASE WHEN excluded.subscribed=1 THEN 1 ELSE podcasts.subscribed END,
                etag=excluded.etag,last_modified=excluded.last_modified,last_refresh_at=excluded.last_refresh_at
                """, [feedURL,title,PodcastArtwork.secure(artworkURL),subscribe ? "1" : "0",etag,lastModified,String(refreshedAt),String(refreshedAt)])
            guard let raw = try query("SELECT id FROM podcasts WHERE feed_url=?", [feedURL]).first?[0],
                  let id = Int(raw) else { throw LibraryDatabaseError.invalidInput }
            podcastID = id
            try execute("UPDATE podcasts SET author=COALESCE(?,author),description=COALESCE(?,description),language=COALESCE(?,language) WHERE id=?",
                        [author, description, language, String(id)])
            // Desktop Library = library corpus membership: catalog-only saves (unfollowed refresh, public
            // discovery) keep metadata readable without adding new rows to the user's Library or Inbox.
            let known = joinLibrary ? [] : Set(try query("SELECT guid FROM episodes WHERE podcast_id=?", [String(id)]).compactMap { $0[0] })
            for episode in episodes {
                try execute("""
                    INSERT INTO episodes(podcast_id,guid,title,audio_url,artwork_url,duration,published_at,description,webpage_url) VALUES(?,?,?,?,?,?,?,?,?)
                    ON CONFLICT(podcast_id,guid) DO UPDATE SET title=excluded.title,audio_url=excluded.audio_url,
                    artwork_url=excluded.artwork_url,duration=excluded.duration,
                    published_at=COALESCE(excluded.published_at,episodes.published_at),
                    description=COALESCE(excluded.description,episodes.description),
                    webpage_url=COALESCE(excluded.webpage_url,episodes.webpage_url)
                    """, [String(id),episode.guid,episode.title,episode.audioURL,PodcastArtwork.secure(episode.artworkURL),episode.duration.map { String($0) },
                           episode.publishedAt.flatMap(FeedPublicationDate.normalize),episode.description,episode.webpageURL])
                if !joinLibrary && !known.contains(episode.guid) {
                    try execute("UPDATE episode_user_state SET in_library=0,in_inbox=0 WHERE episode_id=(SELECT id FROM episodes WHERE podcast_id=? AND guid=?)",
                                [String(id), episode.guid])
                }
            }
            if joinLibrary { try joinUnclaimedFeedEpisodes(podcastID: id) }
        }
        return podcastID
    }

    public func setSubscribed(podcastID: Int, subscribed: Bool) throws {
        try requirePodcast(podcastID)
        try transaction {
            try execute("UPDATE podcasts SET subscribed=? WHERE id=?", [subscribed ? "1" : "0", String(podcastID)])
            if subscribed { try joinUnclaimedFeedEpisodes(podcastID: podcastID) }
        }
    }

    /// Discovery may already have saved the newest episodes as catalog-only.
    /// Following/refreshing must claim those rows too, not just newly inserted ones.
    /// A user removal increments revision and is deliberately never resurrected.
    private func joinUnclaimedFeedEpisodes(podcastID: Int) throws {
        try execute("""
            UPDATE episode_user_state SET in_library=1,
                in_inbox=(SELECT subscribed FROM podcasts WHERE id=?)
            WHERE in_library=0 AND revision=0
              AND episode_id IN (SELECT id FROM episodes WHERE podcast_id=?)
            """, [String(podcastID), String(podcastID)])
    }

    /// Repair pre-existing catalog-first follow omissions once on upgrade.
    /// Revision zero distinguishes untouched discovery rows from deliberate removal.
    func migrateFollowedCatalogMembership() throws {
        for row in try query("SELECT id FROM podcasts WHERE subscribed=1") {
            if let id = row[0].flatMap(Int.init) { try joinUnclaimedFeedEpisodes(podcastID: id) }
        }
        try execute("PRAGMA user_version=37")
    }

    /// 304 retains metadata and repairs unclaimed episodes in a followed feed.
    public func recordNotModified(podcastID: Int, refreshedAt: Double) throws {
        guard refreshedAt.isFinite, refreshedAt >= 0 else { throw LibraryDatabaseError.invalidInput }
        try requirePodcast(podcastID)
        try transaction {
            try execute("UPDATE podcasts SET last_refresh_at=? WHERE id=?", [String(refreshedAt),String(podcastID)])
            if try query("SELECT subscribed FROM podcasts WHERE id=?", [String(podcastID)]).first?[0] == "1" {
                try joinUnclaimedFeedEpisodes(podcastID: podcastID)
            }
        }
    }

    private func requirePodcast(_ id: Int) throws {
        guard id > 0, !(try query("SELECT id FROM podcasts WHERE id=?", [String(id)])).isEmpty else {
            throw LibraryDatabaseError.invalidInput
        }
    }
}
