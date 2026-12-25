import Foundation

// Desktop `search/legacy_service.global_search`, `library/apple_search_service.py` and
// `library/apple_catalog_service.py` over the device library and public catalog.

public struct SearchEpisode: Codable, Equatable, Sendable {
    public let id: Int
    public let podcast_id: Int
    public let title: String
    public let published_at: String?
    public let description: String
    public let duration_seconds: Double?
    public let podcast_title: String
    public let podcast_image_url: String?
    public let completed: Int
    public let transcript_status: String
    public let match_excerpt: String?
}

public struct SearchPodcast: Codable, Equatable, Sendable {
    public let id: Int
    public let title: String
    public let author: String?
    public let description: String
    public let image_url: String?
    public let episode_count: Int
    public let latest_published_at: String?
}

public struct SearchTranscriptHit: Codable, Equatable, Sendable {
    public let episode_id: Int
    public let start_seconds: Double
    public let end_seconds: Double
    public let text: String
    public let episode_title: String
    public let podcast_title: String
    public let podcast_image_url: String?
    public let rank: Double
}

public struct SearchCounts: Codable, Equatable, Sendable { public let episodes: Int; public let podcasts: Int; public let transcripts: Int }

public struct SearchPayload: Codable, Equatable, Sendable {
    public let query: String
    public let episodes: [SearchEpisode]
    public let podcasts: [SearchPodcast]
    public let transcripts: [SearchTranscriptHit]
    public let counts: SearchCounts
}

public struct CatalogResolution: Codable, Equatable, Sendable {
    public let kind: String
    public let podcast_id: Int
    public let episode_id: Int?
    public let episode_count: Int
    public var catalog_status = "CATALOGED"
}

public enum CatalogResolveError: Error, Equatable { case badRequest(String), unavailable(String) }

extension LibraryDatabase {
    /// Title/description/podcast LIKE matches (desktop's raw `%query%`), then transcript-only episodes.
    public func contentSearch(query text: String, limit: Int) throws -> SearchPayload {
        let cleaned = AppleDirectoryText.collapse(text)
        guard !cleaned.isEmpty, cleaned.count <= 200, (1...100).contains(limit) else { throw LibraryDatabaseError.invalidInput }
        let like = "%\(cleaned)%"
        let episodeColumns = """
            e.id,e.podcast_id,e.title,e.published_at,e.description,e.duration,p.title,p.artwork_url,COALESCE(u.completed,0),
            CASE WHEN EXISTS(SELECT 1 FROM transcript_assets t WHERE t.episode_id=e.id) THEN 'succeeded' ELSE 'missing' END
            """
        var payload: SearchPayload!
        try transaction {
            let episodeRows = try query("""
                SELECT \(episodeColumns) FROM episodes e JOIN podcasts p ON p.id=e.podcast_id LEFT JOIN episode_user_state u ON u.episode_id=e.id
                WHERE e.title LIKE ? OR COALESCE(e.description,'') LIKE ? OR p.title LIKE ?
                ORDER BY CASE WHEN e.title LIKE ? THEN 0 WHEN p.title LIKE ? THEN 1 ELSE 2 END,e.published_at DESC,e.id DESC LIMIT ?
                """, [like, like, like, like, like, String(limit)])
            let podcastRows = try query("""
                SELECT p.id,p.title,p.author,p.description,p.artwork_url,COUNT(e.id),MAX(e.published_at) FROM podcasts p
                LEFT JOIN episodes e ON e.podcast_id=p.id
                WHERE p.title LIKE ? OR COALESCE(p.author,'') LIKE ? OR COALESCE(p.description,'') LIKE ?
                GROUP BY p.id ORDER BY CASE WHEN p.title LIKE ? THEN 0 ELSE 1 END,MAX(e.published_at) DESC,p.id DESC LIMIT ?
                """, [like, like, like, like, String(limit)])
            // Raw transcript segments (desktop's LIKE path); the Native FTS index is built lazily for Ask.
            let transcripts = try query("""
                SELECT s.episode_id,s.start,s.end,s.text,e.title,p.title,p.artwork_url FROM transcript_segments s
                JOIN episodes e ON e.id=s.episode_id JOIN podcasts p ON p.id=e.podcast_id
                WHERE s.text LIKE ? ORDER BY e.published_at DESC,s.start LIMIT ?
                """, [like, String(limit)]).compactMap { row -> SearchTranscriptHit? in
                guard let id = row[0].flatMap(Int.init), let start = row[1].flatMap(Double.init), let end = row[2].flatMap(Double.init),
                      let text = row[3], let title = row[4], let podcast = row[5] else { return nil }
                return SearchTranscriptHit(episode_id: id, start_seconds: start, end_seconds: end, text: text, episode_title: title,
                                           podcast_title: podcast, podcast_image_url: row[6], rank: 0)
            }
            var rowsByID: [Int: [String?]] = [:]
            var ordered: [Int] = []
            for row in episodeRows { if let id = row[0].flatMap(Int.init) { rowsByID[id] = row; ordered.append(id) } }
            var transcriptOnly: [Int] = []
            for hit in transcripts where rowsByID[hit.episode_id] == nil && !transcriptOnly.contains(hit.episode_id) { transcriptOnly.append(hit.episode_id) }
            if !transcriptOnly.isEmpty && rowsByID.count < limit {
                let remaining = Array(transcriptOnly.prefix(limit - rowsByID.count))
                for row in try query("""
                    SELECT \(episodeColumns) FROM episodes e JOIN podcasts p ON p.id=e.podcast_id LEFT JOIN episode_user_state u ON u.episode_id=e.id
                    WHERE e.id IN (\(Self.placeholders(remaining.count)))
                    """, remaining.map(String.init)) {
                    if let id = row[0].flatMap(Int.init) { rowsByID[id] = row }
                }
                ordered += transcriptOnly.filter { rowsByID[$0] != nil && !ordered.contains($0) }
            }
            var excerpts: [Int: String] = [:]
            for hit in transcripts where excerpts[hit.episode_id] == nil { excerpts[hit.episode_id] = hit.text }
            let episodes = ordered.compactMap { id -> SearchEpisode? in
                guard let row = rowsByID[id], let podcast = row[1].flatMap(Int.init), let title = row[2], let podcastTitle = row[6] else { return nil }
                let excerpt = AppleDirectoryText.truncate(AppleDirectoryText.plain(excerpts[id]), 320)
                return SearchEpisode(id: id, podcast_id: podcast, title: title, published_at: row[3],
                    description: AppleDirectoryText.truncate(AppleDirectoryText.plain(row[4]), 320), duration_seconds: row[5].flatMap(Double.init),
                    podcast_title: podcastTitle, podcast_image_url: row[7], completed: row[8] == "1" ? 1 : 0,
                    transcript_status: row[9] ?? "missing", match_excerpt: excerpt.isEmpty ? nil : excerpt)
            }
            let podcasts = podcastRows.compactMap { row -> SearchPodcast? in
                guard let id = row[0].flatMap(Int.init), let title = row[1], let count = row[5].flatMap(Int.init) else { return nil }
                return SearchPodcast(id: id, title: title, author: row[2], description: AppleDirectoryText.truncate(AppleDirectoryText.plain(row[3]), 220),
                                     image_url: row[4], episode_count: count, latest_published_at: row[6])
            }
            payload = SearchPayload(query: cleaned, episodes: episodes, podcasts: podcasts, transcripts: transcripts,
                                    counts: SearchCounts(episodes: episodes.count, podcasts: podcasts.count, transcripts: transcripts.count))
        }
        return payload
    }

    /// Map directory results to already-known local identities (feed URL, Apple collection, then title).
    func markDirectory(_ payload: inout DirectorySearchPayload) throws {
        func podcastRows(feeds: [String], collections: [String], titles: [String]) throws -> [[String?]] {
            var conditions: [String] = [], values: [String?] = []
            if !feeds.isEmpty { conditions.append("p.feed_url IN (\(Self.placeholders(feeds.count)))"); values += feeds }
            if !collections.isEmpty {
                conditions.append("r.collection_id IN (\(Self.placeholders(collections.count)))"); values += collections
            }
            if !titles.isEmpty { conditions.append("p.title IN (\(Self.placeholders(titles.count)))"); values += titles }
            guard !conditions.isEmpty else { return [] }
            return try query("""
                SELECT p.id,p.feed_url,r.collection_id,p.title FROM podcasts p LEFT JOIN apple_podcast_resolutions r ON r.feed_url=p.feed_url
                WHERE \(conditions.joined(separator: " OR "))
                """, values)
        }
        let rows = try podcastRows(feeds: payload.podcasts.compactMap(\.feed_url), collections: payload.podcasts.map(\.collection_id),
                                   titles: payload.podcasts.map(\.title).reduce(into: [String]()) { if !$0.contains($1) { $0.append($1) } })
        var byFeed: [String: Int] = [:], byCollection: [String: Int] = [:], byTitle: [String: Int] = [:]
        for row in rows {
            guard let id = row[0].flatMap(Int.init) else { continue }
            if let feed = row[1] { byFeed[feed] = id }
            if let collection = row[2] { byCollection[collection] = id }
            if let title = row[3] { byTitle[AppleDirectoryText.titleIdentity(title)] = id }
        }
        for index in payload.podcasts.indices {
            let item = payload.podcasts[index]
            payload.podcasts[index].podcast_id = item.feed_url.flatMap { byFeed[$0] } ?? byCollection[item.collection_id]
                ?? byTitle[AppleDirectoryText.titleIdentity(item.title)]
        }
        var collectionPodcasts = Dictionary(payload.podcasts.compactMap { item in item.podcast_id.map { (item.collection_id, $0) } },
                                            uniquingKeysWith: { first, _ in first })
        let missing = Array(Set(payload.episodes.map(\.collection_id)).subtracting(collectionPodcasts.keys)).sorted()
        if !missing.isEmpty {
            for row in try query("""
                SELECT r.collection_id,p.id FROM apple_podcast_resolutions r JOIN podcasts p ON p.feed_url=r.feed_url
                WHERE r.collection_id IN (\(Self.placeholders(missing.count)))
                """, missing) { if let collection = row[0], let id = row[1].flatMap(Int.init) { collectionPodcasts[collection] = id } }
        }
        var byURL: [String: (Int, Int)] = [:], byTrack: [String: (Int, Int)] = [:], byEpisodeTitle: [String: (Int, Int)] = [:]
        let enclosures = Array(Set(payload.episodes.compactMap(\.enclosure_url))).sorted()
        let tracks = payload.episodes.map { "apple:\($0.track_id)" }
        if !enclosures.isEmpty || !tracks.isEmpty {
            for row in try query("""
                SELECT id,podcast_id,audio_url,guid FROM episodes
                WHERE audio_url IN (\(Self.placeholders(max(1, enclosures.count)))) OR guid IN (\(Self.placeholders(max(1, tracks.count))))
                """, (enclosures.isEmpty ? [""] : enclosures) + (tracks.isEmpty ? [""] : tracks)) {
                guard let id = row[0].flatMap(Int.init), let podcast = row[1].flatMap(Int.init) else { continue }
                if let url = row[2] { byURL[url] = (id, podcast) }
                if let guid = row[3] { byTrack[guid] = (id, podcast) }
            }
        }
        let localPodcasts = Array(Set(collectionPodcasts.values)).sorted()
        if !localPodcasts.isEmpty {
            for row in try query("SELECT id,podcast_id,title FROM episodes WHERE podcast_id IN (\(Self.placeholders(localPodcasts.count)))",
                                 localPodcasts.map(String.init)) {
                guard let id = row[0].flatMap(Int.init), let podcast = row[1].flatMap(Int.init), let title = row[2] else { continue }
                byEpisodeTitle["\(podcast):\(AppleDirectoryText.titleIdentity(title))"] = (id, podcast)
            }
        }
        for index in payload.episodes.indices {
            let item = payload.episodes[index]
            let mapped = collectionPodcasts[item.collection_id]
            var identity = item.enclosure_url.flatMap { byURL[$0] } ?? byTrack["apple:\(item.track_id)"]
            if identity == nil, let mapped { identity = byEpisodeTitle["\(mapped):\(AppleDirectoryText.titleIdentity(item.title))"] }
            payload.episodes[index].episode_id = identity?.0
            payload.episodes[index].podcast_id = identity?.1 ?? mapped
            payload.episodes[index].source_provider = "apple"
            payload.episodes[index].catalog_status = "directory"
        }
    }

    func episodeID(podcastID: Int, guid: String) throws -> Int? {
        try query("SELECT id FROM episodes WHERE podcast_id=? AND guid=?", [String(podcastID), guid]).first?[0].flatMap(Int.init)
    }
}

/// Global search and opening Apple directory results. Only a user-submitted query or an explicit
/// open reaches Apple; opening publishes metadata to the public catalog and never adds Library rows.
public actor ContentSearchService {
    private let database: LibraryDatabase
    private let feeds: any FeedFetching
    private let http: any DiscoveryJSONFetching
    private let directory: AppleDirectorySearchClient
    private let clock: @Sendable () -> Double

    public init(writer: NativeDatabaseWriter) throws {
        let session = DiscoveryJSONClient.defaultSession()
        try self.init(writer: writer, feeds: FeedClient(session: session), http: DiscoveryJSONClient(session: session))
    }

    init(writer: NativeDatabaseWriter, feeds: any FeedFetching, http: any DiscoveryJSONFetching,
         clock: @escaping @Sendable () -> Double = { Date().timeIntervalSince1970 }) throws {
        database = try LibraryDatabase(url: writer.url, writer: writer)
        self.feeds = feeds; self.http = http; self.clock = clock
        directory = AppleDirectorySearchClient(http: http, clock: clock)
    }

    public func local(query: String, limit: Int) throws -> SearchPayload { try database.contentSearch(query: query, limit: limit) }

    public func directory(query: String, country: String, podcastLimit: Int, episodeLimit: Int, expand: Bool) async throws -> DirectorySearchPayload {
        let query = AppleDirectoryText.collapse(query)
        guard (1...100).contains(query.count), country.count == 2, country.allSatisfy({ $0.isASCII && $0.isLetter }),
              (1...50).contains(podcastLimit), (1...100).contains(episodeLimit) else { throw LibraryDatabaseError.invalidInput }
        var payload = expand
            ? try await directory.regionalSearch(query: query, country: country.lowercased(), podcastLimit: podcastLimit, episodeLimit: episodeLimit)
            : try await directory.searchContent(query: query, country: country.lowercased(), podcastLimit: podcastLimit, episodeLimit: episodeLimit)
        try database.markDirectory(&payload)
        return payload
    }

    private func resolution(_ collectionID: String, country: String) async throws -> AppleResolution {
        if let cached = try database.cachedAppleResolution(collectionID: collectionID, notBefore: clock() - DiscoveryService.resolutionLifetime) {
            return cached
        }
        let resolution = try AppleDirectory.parseLookup(try await http.json(try AppleDirectory.lookupURL(collectionID: collectionID, storefront: country)),
                                                        expectedID: collectionID)
        try database.saveAppleResolution(resolution, at: clock())
        return resolution
    }

    /// Desktop `AppleCatalogService.resolve`: newest 20 dated feed items plus, for an episode, the Apple track
    /// matched to exactly one RSS item or a validated Apple metadata record (`apple:<track>`).
    public func resolve(kind: String, collectionID: String, trackID: String?, country: String) async throws -> CatalogResolution {
        let digits = { (value: String) in !value.isEmpty && value.count <= 32 && value.allSatisfy { $0.isASCII && $0.isNumber } }
        guard kind == "podcast" || kind == "episode" else { throw CatalogResolveError.badRequest("unsupported catalog result kind") }
        guard digits(collectionID), country.count == 2, country.allSatisfy({ $0.isASCII && $0.isLetter }) else {
            throw CatalogResolveError.badRequest("invalid Apple identity")
        }
        if kind == "podcast" && trackID != nil { throw CatalogResolveError.badRequest("podcast resolution does not accept a track ID") }
        if kind == "episode" && !(trackID.map(digits) ?? false) { throw CatalogResolveError.badRequest("episode resolution requires a track ID") }
        let apple: AppleResolution, feed: ParsedFeed
        var target: DirectoryEpisode?
        do {
            apple = try await resolution(collectionID, country: country.lowercased())
            guard case let .modified(parsed, _, _) = try await feeds.fetch(url: apple.feedURL, etag: nil, lastModified: nil) else {
                throw FeedError.unexpectedNotModified
            }
            feed = parsed
            if kind == "episode", let trackID {
                target = try await directory.lookupEpisode(trackID: trackID, collectionID: collectionID, country: country.lowercased())
            }
        } catch let error as CatalogResolveError { throw error }
        catch { throw CatalogResolveError.unavailable(String(describing: error)) }

        let dated = feed.episodes.enumerated().compactMap { item -> (Int, FeedEpisode, String)? in
            item.element.publishedAt.flatMap(FeedPublicationDate.normalize).map { (item.offset, item.element, $0) }
        }.sorted { $0.2 == $1.2 ? $0.0 < $1.0 : $0.2 > $1.2 }.map(\.1)
        var selected = Array(dated.prefix(20))
        var targetGUID: String?
        if let target {
            let normalize = { (value: String?) in AppleDirectoryText.collapse(value ?? "").lowercased() }
            let enclosure = normalize(target.enclosure_url), title = normalize(target.title)
            let matches = dated.filter { (!enclosure.isEmpty && normalize($0.audioURL) == enclosure) || (!title.isEmpty && normalize($0.title) == title) }
            if matches.count == 1 {
                targetGUID = matches[0].guid
                if !selected.contains(where: { $0.guid == matches[0].guid }) { selected.append(matches[0]) }
            } else {
                guard let url = target.enclosure_url else { throw CatalogResolveError.unavailable("Apple episode has no public enclosure URL") }
                guard let published = target.published_at.flatMap(FeedPublicationDate.normalize) else {
                    throw CatalogResolveError.unavailable("Apple episode has no valid publication date")
                }
                let guid = "apple:\(target.track_id)"
                targetGUID = guid
                selected.append(FeedEpisode(guid: guid, title: target.title, audioURL: url, artworkURL: target.image_url,
                    duration: target.duration_seconds.flatMap { $0 > 0 ? $0 : nil }, publishedAt: published, description: target.description,
                    webpageURL: target.apple_url.flatMap { (try? LibraryDatabase.validateWebpageURL($0)) != nil ? $0 : nil }))
            }
        }
        guard !selected.isEmpty else { throw CatalogResolveError.unavailable("the feed has no dated episodes") }
        let catalog = ParsedFeed(title: feed.title, artworkURL: feed.artworkURL, episodes: selected, skippedItems: feed.skippedItems,
                             author: feed.author ?? apple.author, description: feed.description, language: feed.language)
        let published = try database.publishPublicCatalog(feedURL: apple.feedURL, feed: catalog, source: "apple-search-open",
                                                          episodeLimit: selected.count, now: clock())
        var episodeID: Int?
        if let targetGUID {
            episodeID = try database.episodeID(podcastID: published.podcastID, guid: targetGUID)
            guard episodeID != nil else { throw CatalogResolveError.unavailable("resolved episode was not published to the catalog") }
        }
        return CatalogResolution(kind: kind, podcast_id: published.podcastID, episode_id: episodeID, episode_count: published.episodeIDs.count)
    }
}
