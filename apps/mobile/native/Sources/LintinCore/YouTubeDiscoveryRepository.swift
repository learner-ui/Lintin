import Foundation

extension LibraryDatabase {
    func migrateYouTubeDiscovery() throws {
        try execute("""
            CREATE TABLE IF NOT EXISTS discovery_video_snapshots(
                id INTEGER PRIMARY KEY AUTOINCREMENT, query_json TEXT NOT NULL, fetched_at TEXT NOT NULL,
                expires_at TEXT NOT NULL, failures_json TEXT NOT NULL, item_count INTEGER NOT NULL)
            """)
        try execute("""
            CREATE TABLE IF NOT EXISTS discovery_video_rankings(
                snapshot_id INTEGER NOT NULL REFERENCES discovery_video_snapshots(id) ON DELETE CASCADE,
                episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
                position INTEGER NOT NULL, source_query TEXT NOT NULL, source_position INTEGER NOT NULL,
                PRIMARY KEY(snapshot_id,episode_id))
            """)
        try execute("PRAGMA user_version=46")
    }

    func publishYouTubeDiscovery(_ items: [YouTubeDiscoveryItem], queries: [String], failures: [String], now: Double) throws {
        guard !items.isEmpty else { throw YouTubeHistoryPage.invalid }
        let json = { (value: [String]) throws -> String in String(decoding: try JSONEncoder().encode(value), as: UTF8.self) }
        try transaction {
            try execute("INSERT INTO discovery_video_snapshots(query_json,fetched_at,expires_at,failures_json,item_count) VALUES(?,?,?,?,?)",
                [try json(queries), Self.discoveryTimestamp(now), Self.discoveryTimestamp(now + 21600), try json(failures), "0"])
            let id = try query("SELECT last_insert_rowid()")[0][0]!
            var seen = Set<String>(), position = 0
            // Round-robin topics, retaining each source's actual search position.
            for item in items.sorted(by: { ($0.position, queries.firstIndex(of: $0.query) ?? 0) < ($1.position, queries.firstIndex(of: $1.query) ?? 0) }) where seen.insert(item.episode.guid).inserted {
                var feed = ParsedFeed(title: item.channelTitle, artworkURL: item.channelArtworkURL, episodes: [item.episode], skippedItems: 0)
                feed.author = item.channelTitle
                let saved = try publishPublicCatalog(feedURL: YouTubeMedia.channelPrefix + item.channelID, feed: feed,
                    source: YouTubeDiscoverySource.provider, episodeLimit: 1, now: now)
                position += 1
                try execute("INSERT INTO discovery_video_rankings VALUES(?,?,?,?,?)", [id, String(saved.episodeIDs[0]), String(position), item.query, String(item.position)])
            }
            try execute("UPDATE discovery_video_snapshots SET item_count=? WHERE id=?", [String(position), id])
            try execute("DELETE FROM discovery_video_snapshots WHERE id NOT IN (SELECT id FROM discovery_video_snapshots ORDER BY id DESC LIMIT 3)")
        }
    }

    func youtubeDiscoveryEpisodes(limit: Int) throws -> [DiscoveryEpisode] {
        try query("""
            SELECT \(Self.discoveryEpisodeColumns),r.position FROM discovery_video_rankings r
            JOIN episodes e ON e.id=r.episode_id JOIN podcasts p ON p.id=e.podcast_id
            WHERE r.snapshot_id=(SELECT MAX(id) FROM discovery_video_snapshots) ORDER BY r.position LIMIT ?
            """, [String(limit)]).map {
                var episode = try Self.discoveryEpisode($0, sourceProvider: YouTubeDiscoverySource.provider)
                episode.source_storefront = "global"; episode.source_rank = $0[10].flatMap(Int.init)
                return episode
            }
    }

    func youtubeDiscoverySnapshot() throws -> DiscoverySnapshotRow? {
        guard let row = try query("SELECT id,fetched_at,expires_at,item_count,failures_json FROM discovery_video_snapshots ORDER BY id DESC LIMIT 1").first,
              let id = row[0].flatMap(Int.init), let fetched = row[1], let count = row[3].flatMap(Int.init) else { return nil }
        let failures = (try? JSONDecoder().decode([String].self, from: Data((row[4] ?? "[]").utf8))) ?? []
        return .init(id: id, provider: YouTubeDiscoverySource.provider, storefront: "global", fetchedAt: fetched,
                     expiresAt: row[2], itemCount: count, failureCount: failures.count)
    }
}
