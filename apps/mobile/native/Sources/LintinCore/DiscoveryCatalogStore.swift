import Foundation

struct DiscoveryRankingEntry: Equatable {
    let position: Int
    let podcastID: Int
    let externalID: String
    let categories: [String]
    var providerScore: Double? = nil
}

struct DiscoveryRankingFailure: Equatable {
    let externalID: String
    let title: String
    let error: String
}

struct AppleResolution: Equatable {
    let collectionID: String
    let feedURL: String
    let title: String
    let author: String?
}

struct DiscoveryRefreshRecord: Equatable {
    var status: String
    var failures: Int
    var lastAttempt: Double?
    var nextAttempt: Double
    var revision: String?
    var errorType: String?
}

extension LibraryDatabase {
    /// Repair absent RSS artwork from the same verified Apple chart identity, including 304 refreshes.
    func repairMissingDiscoveryArtwork(podcastID: Int, artwork: String?) throws {
        guard let artwork else { return }
        try Self.validateRemoteURL(artwork)
        try execute("UPDATE podcasts SET artwork_url=? WHERE id=? AND (artwork_url IS NULL OR trim(artwork_url)='')", [artwork, String(podcastID)])
    }

    static func discoveryTimestamp(_ seconds: Double) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: Date(timeIntervalSince1970: seconds))
    }

    /// Desktop `public_corpus_store.sync_catalog(processing_policy="metadata_only")`: newest dated items only,
    /// public membership recorded, and no new Library/Inbox rows unless the user already follows the podcast.
    func publishPublicCatalog(feedURL: String, feed: ParsedFeed, source: String, episodeLimit: Int, now: Double) throws -> (podcastID: Int, episodeIDs: [Int]) {
        guard (1...50).contains(episodeLimit), !source.isEmpty else { throw LibraryDatabaseError.invalidInput }
        let dated = feed.episodes.enumerated().compactMap { item -> (Int, FeedEpisode, String)? in
            guard let date = item.element.publishedAt.flatMap(FeedPublicationDate.normalize) else { return nil }
            return (item.offset, item.element, date)
        }.sorted { $0.2 == $1.2 ? $0.0 < $1.0 : $0.2 > $1.2 }.prefix(episodeLimit).map(\.1)
        guard !dated.isEmpty else { throw FeedError.invalidFeed }
        var result: (Int, [Int])!
        try transaction {
            // A followed podcast keeps its own Library refresh validators and schedule untouched.
            let existing = try query("SELECT subscribed,etag,last_modified,last_refresh_at FROM podcasts WHERE feed_url=?", [feedURL]).first
            let podcastID = try saveFeed(feedURL: feedURL, title: feed.title, artworkURL: feed.artworkURL, author: feed.author,
                description: feed.description, episodes: Array(dated), etag: existing?[1], lastModified: existing?[2],
                refreshedAt: existing?[3].flatMap(Double.init) ?? now, subscribe: false, language: feed.language,
                joinLibrary: existing?[0] == "1")
            let seen = Self.discoveryTimestamp(now)
            try execute("INSERT INTO discovery_public_podcasts(podcast_id,discovery_source,first_seen_at) VALUES(?,?,?) ON CONFLICT(podcast_id) DO NOTHING",
                        [String(podcastID), source, seen])
            var ids: [Int] = []
            for episode in dated {
                guard let id = try query("SELECT id FROM episodes WHERE podcast_id=? AND guid=?", [String(podcastID), episode.guid]).first?[0]
                    .flatMap(Int.init) else { throw LibraryDatabaseError.invalidInput }
                try execute("INSERT INTO discovery_public_episodes(episode_id,discovery_source,first_seen_at) VALUES(?,?,?) ON CONFLICT(episode_id) DO NOTHING",
                            [String(id), source, seen])
                ids.append(id)
            }
            result = (podcastID, ids)
        }
        return result
    }

    /// One auditable chart snapshot; only the newest three per source are retained on the device.
    @discardableResult
    func replaceDiscoverySnapshot(provider: String, storefront: String, sourceURL: String, fetchedAt: Double, expiresAt: Double?,
                                  entries: [DiscoveryRankingEntry], failures: [DiscoveryRankingFailure]) throws -> Int {
        guard !entries.isEmpty else { throw LibraryDatabaseError.invalidInput }
        var snapshotID = 0
        try transaction {
            try execute("""
                INSERT INTO discovery_snapshots(provider,storefront,kind,source_url,status,fetched_at,expires_at,item_count,failure_count)
                VALUES(?,?,'POPULAR_PODCASTS',?,'SUCCEEDED',?,?,?,?)
                """, [provider, storefront, sourceURL, Self.discoveryTimestamp(fetchedAt), expiresAt.map(Self.discoveryTimestamp),
                      String(entries.count), String(failures.count)])
            guard let id = try query("SELECT last_insert_rowid()").first?[0].flatMap(Int.init) else { throw LibraryDatabaseError.invalidInput }
            snapshotID = id
            for entry in entries {
                let categories = String(data: try JSONSerialization.data(withJSONObject: entry.categories), encoding: .utf8) ?? "[]"
                try execute("""
                    INSERT INTO discovery_podcast_rankings(snapshot_id,position,podcast_id,external_id,categories_json,provider_score)
                    VALUES(?,?,?,?,?,?)
                    """, [String(id), String(entry.position), String(entry.podcastID), entry.externalID, categories, entry.providerScore.map { String($0) }])
            }
            for failure in failures {
                try execute("INSERT INTO discovery_snapshot_failures(snapshot_id,external_id,title,error_message) VALUES(?,?,?,?)",
                            [String(id), failure.externalID, failure.title, String(failure.error.prefix(1000))])
            }
            try execute("""
                DELETE FROM discovery_snapshots WHERE provider=? AND storefront=? AND id NOT IN (
                    SELECT id FROM discovery_snapshots WHERE provider=? AND storefront=? ORDER BY fetched_at DESC,id DESC LIMIT 3)
                """, [provider, storefront, provider, storefront])
        }
        return snapshotID
    }

    func cachedAppleResolution(collectionID: String, notBefore: Double) throws -> AppleResolution? {
        guard let row = try query("SELECT feed_url,title,author FROM apple_podcast_resolutions WHERE collection_id=? AND resolved_at>=?",
                                  [collectionID, String(notBefore)]).first, let feed = row[0], let title = row[1] else { return nil }
        return AppleResolution(collectionID: collectionID, feedURL: feed, title: title, author: row[2])
    }

    func saveAppleResolution(_ resolution: AppleResolution, at: Double) throws {
        try execute("""
            INSERT INTO apple_podcast_resolutions(collection_id,feed_url,title,author,resolved_at) VALUES(?,?,?,?,?)
            ON CONFLICT(collection_id) DO UPDATE SET feed_url=excluded.feed_url,title=excluded.title,author=excluded.author,resolved_at=excluded.resolved_at
            """, [resolution.collectionID, resolution.feedURL, resolution.title, resolution.author, String(at)])
    }

    func discoveryFeedValidators(feedURL: String) throws -> (etag: String?, lastModified: String?)? {
        guard try !query("SELECT 1 FROM discovery_public_podcasts d JOIN podcasts p ON p.id=d.podcast_id WHERE p.feed_url=?", [feedURL]).isEmpty,
              let row = try query("SELECT etag,last_modified FROM discovery_feed_validators WHERE feed_url=?", [feedURL]).first else { return nil }
        return (row[0], row[1])
    }

    func saveDiscoveryFeedValidators(feedURL: String, etag: String?, lastModified: String?, at: Double) throws {
        try execute("""
            INSERT INTO discovery_feed_validators(feed_url,etag,last_modified,checked_at) VALUES(?,?,?,?)
            ON CONFLICT(feed_url) DO UPDATE SET etag=excluded.etag,last_modified=excluded.last_modified,checked_at=excluded.checked_at
            """, [feedURL, etag, lastModified, String(at)])
    }

    /// Already-published catalog items for a feed whose conditional GET reported no change.
    func publicCatalog(feedURL: String) throws -> (podcastID: Int, episodeIDs: [Int])? {
        guard let podcast = try query("SELECT d.podcast_id FROM discovery_public_podcasts d JOIN podcasts p ON p.id=d.podcast_id WHERE p.feed_url=?",
                                      [feedURL]).first?[0].flatMap(Int.init) else { return nil }
        let episodes = try query("""
            SELECT e.id FROM episodes e JOIN discovery_public_episodes d ON d.episode_id=e.id WHERE e.podcast_id=?
            ORDER BY e.published_at DESC,e.id DESC
            """, [String(podcast)]).compactMap { $0[0].flatMap(Int.init) }
        return episodes.isEmpty ? nil : (podcast, episodes)
    }

    func discoveryRefreshRecords() throws -> [String: DiscoveryRefreshRecord] {
        var records: [String: DiscoveryRefreshRecord] = [:]
        for row in try query("SELECT source_key,status,failures,last_attempt,next_attempt,revision,error_type FROM discovery_refresh_state") {
            guard let key = row[0], let status = row[1], let failures = row[2].flatMap(Int.init), let next = row[4].flatMap(Double.init) else { continue }
            records[key] = DiscoveryRefreshRecord(status: status, failures: failures, lastAttempt: row[3].flatMap(Double.init),
                                                  nextAttempt: next, revision: row[5], errorType: row[6])
        }
        return records
    }

    func saveDiscoveryRefreshRecord(_ key: String, _ record: DiscoveryRefreshRecord) throws {
        try execute("""
            INSERT INTO discovery_refresh_state(source_key,status,failures,last_attempt,next_attempt,revision,error_type) VALUES(?,?,?,?,?,?,?)
            ON CONFLICT(source_key) DO UPDATE SET status=excluded.status,failures=excluded.failures,last_attempt=excluded.last_attempt,
                next_attempt=excluded.next_attempt,revision=excluded.revision,error_type=excluded.error_type
            """, [key, record.status, String(record.failures), record.lastAttempt.map { String($0) }, String(record.nextAttempt),
                  record.revision, record.errorType])
    }

    /// Latest successful snapshot expiry per Apple storefront (desktop refresh `sources()`).
    func appleSnapshotExpiries() throws -> [String: Double] {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        var result: [String: Double] = [:]
        for row in try query("""
            SELECT storefront,expires_at FROM discovery_snapshots WHERE id IN (
                SELECT MAX(id) FROM discovery_snapshots WHERE provider='apple-marketing-tools' AND status='SUCCEEDED' GROUP BY storefront)
            """) {
            guard let storefront = row[0] else { continue }
            result[storefront] = row[1].flatMap { formatter.date(from: $0)?.timeIntervalSince1970 } ?? 0
        }
        return result
    }

    // MARK: Editorial collections (desktop `collection_store.py` / `topic_collection_store.py`)

    static let automaticSelectionBases: Set<String> = ["metadata_topic_editorial_v1", "metadata_topic_editorial_v2", "metadata_topic_editorial_v3"]

    func isManualCollection(_ id: String) throws -> Bool {
        guard let basis = try query("SELECT selection_basis FROM discovery_collections WHERE id=?", [id]).first?[0] else { return false }
        return !Self.automaticSelectionBases.contains(basis)
    }

    func replaceEditorialCollection(id: String, name: String, episodeIDs: [Int], description: String?, curatorName: String?,
                                    selectionBasis: String, sortOrder: Int, automaticOnly: Bool, now: Double) throws {
        let id = id.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard id.range(of: "^[a-z0-9][a-z0-9_-]{0,63}$", options: .regularExpression) != nil else { throw LibraryDatabaseError.invalidInput }
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        var unique: [Int] = []
        for episode in episodeIDs where !unique.contains(episode) { unique.append(episode) }
        guard !name.isEmpty, !unique.isEmpty, unique.allSatisfy({ $0 > 0 }) else { throw LibraryDatabaseError.invalidInput }
        let timestamp = Self.discoveryTimestamp(now)
        try transaction {
            let previous = try query("SELECT name,description,image_url,curator_name,selection_basis,sort_order,is_published FROM discovery_collections WHERE id=?", [id]).first
            if automaticOnly, let basis = previous?[4], !Self.automaticSelectionBases.contains(basis) { return }
            let expected: [String?] = [name, description, nil, curatorName, selectionBasis, String(sortOrder), "1"]
            if let previous {
                let current = try query("SELECT episode_id FROM discovery_collection_episodes WHERE collection_id=? ORDER BY position", [id])
                    .compactMap { $0[0].flatMap(Int.init) }
                if previous == expected && current == unique { return }
            }
            let publicIDs = Set(try query("SELECT episode_id FROM public_corpus_episodes WHERE episode_id IN (\(Self.placeholders(unique.count)))",
                                          unique.map(String.init)).compactMap { $0[0].flatMap(Int.init) })
            guard unique.allSatisfy(publicIDs.contains) else { throw LibraryDatabaseError.invalidInput }
            try execute("""
                INSERT INTO discovery_collections(id,name,description,image_url,curator_name,selection_basis,sort_order,is_published,created_at,updated_at)
                VALUES(?,?,?,NULL,?,?,?,1,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,
                image_url=excluded.image_url,curator_name=excluded.curator_name,selection_basis=excluded.selection_basis,
                sort_order=excluded.sort_order,is_published=excluded.is_published,updated_at=excluded.updated_at
                """, [id, name, description, curatorName, selectionBasis, String(sortOrder), timestamp, timestamp])
            try execute("DELETE FROM discovery_collection_episodes WHERE collection_id=?", [id])
            for (index, episode) in unique.enumerated() {
                try execute("INSERT INTO discovery_collection_episodes(collection_id,episode_id,position,added_at) VALUES(?,?,?,?)",
                            [id, String(episode), String(index + 1), timestamp])
            }
        }
    }

    func unpublishAutomaticCollection(_ id: String, now: Double) throws {
        try execute("""
            UPDATE discovery_collections SET is_published=0,updated_at=? WHERE id=? AND is_published=1
              AND selection_basis IN ('metadata_topic_editorial_v1','metadata_topic_editorial_v2','metadata_topic_editorial_v3')
            """, [Self.discoveryTimestamp(now), id])
    }

    func retireManualCollections(_ ids: [String], now: Double) throws {
        for id in ids {
            try execute("UPDATE discovery_collections SET is_published=0,updated_at=? WHERE id=? AND selection_basis='manual_editorial_v1' AND is_published=1",
                        [Self.discoveryTimestamp(now), id])
        }
    }

    /// Public metadata inputs for rule-based curation.
    func topicCandidates() throws -> [[String?]] {
        try query("""
            SELECT e.id,e.podcast_id,e.title,e.description,e.published_at,p.title,
                COALESCE(CASE WHEN EXISTS(SELECT 1 FROM feed_import_episodes f WHERE f.episode_id=e.id) THEN 'rss' END,m.discovery_source,'rss')
            FROM episodes e JOIN podcasts p ON p.id=e.podcast_id JOIN public_corpus_episodes m ON m.episode_id=e.id
            WHERE e.published_at IS NOT NULL
            """)
    }
}
