import Foundation

public struct DiscoveryTickResult: Codable, Equatable, Sendable {
    public let source: String
    public let status: String
}

/// Public discovery metadata (desktop `discovery/sync.py`, `refresh_service.py`, `refresh_worker.py`).
/// Refresh is metadata-only: charts, Apple Lookup and RSS item metadata; audio is never fetched here.
public actor DiscoveryService {
    static let appleProvider = "apple-marketing-tools"
    static let appleSource = "apple-top"
    static let chartLimit = 10, episodesPerPodcast = 30
    static let lookupInterval = 3.1, resolutionLifetime = 7.0 * 86_400
    static let appleInterval = 21_600.0, editorialInterval = 86_400.0

    private let database: LibraryDatabase
    private let feeds: any FeedFetching
    private let http: any DiscoveryJSONFetching
    private let editorial: () throws -> DiscoveryTopicCuration.Config
    private let clock: @Sendable () -> Double
    private let pause: @Sendable (Double) async throws -> Void
    private var lastLookup: Double?
    private var ticking = false

    public init(writer: NativeDatabaseWriter) throws {
        let session = DiscoveryJSONClient.defaultSession()
        try self.init(writer: writer, feeds: FeedClient(session: session), http: DiscoveryJSONClient(session: session),
                      editorial: DiscoveryTopicCuration.bundledConfig)
    }

    init(writer: NativeDatabaseWriter, feeds: any FeedFetching, http: any DiscoveryJSONFetching,
         editorial: @escaping () throws -> DiscoveryTopicCuration.Config,
         clock: @escaping @Sendable () -> Double = { Date().timeIntervalSince1970 },
         pause: @escaping @Sendable (Double) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000)) }) throws {
        database = try LibraryDatabase(url: writer.url, writer: writer)
        self.feeds = feeds; self.http = http; self.editorial = editorial; self.clock = clock; self.pause = pause
    }

    // MARK: Reads

    public func home() throws -> HomeDiscovery {
        var home = try database.homeDiscovery(day: DiscoveryRecommendations.utcDay(Date(timeIntervalSince1970: clock())))
        home.refreshing = ticking ? true : nil
        if !ticking && home.popular_podcasts.isEmpty {
            home.refresh_failed = try database.discoveryRefreshRecords().values.contains { $0.status == "failed" } ? true : nil
        }
        return home
    }
    public func podcasts(limit: Int, category: String?, language: String?) throws -> [DiscoveryPodcast] {
        try database.discoveryPodcasts(limit: limit, category: category, language: language)
    }
    public func episodes(latest: Bool, limit: Int, category: String?, language: String?) throws -> [DiscoveryEpisode] {
        try database.discoveryEpisodes(latest: latest, limit: limit, category: category, language: language)
    }
    public func collections(limit: Int) throws -> [DiscoveryCollection] { try database.discoveryCollections(limit: limit) }
    public func collection(id: String) throws -> DiscoveryCollection? { try database.discoveryCollection(id: id) }

    // MARK: Sync

    /// One storefront chart: every resolvable podcast is saved metadata-only; failures are isolated and audited.
    func syncApple(storefront: String, onChange: @Sendable () async -> Void = {}) async throws -> Int {
        let url = try AppleDirectory.chartURL(storefront: storefront, limit: Self.chartLimit)
        let chart = try AppleDirectory.parseChart(try await http.json(url), storefront: storefront, sourceURL: url.absoluteString)
        var entries: [DiscoveryRankingEntry] = []
        var failures: [DiscoveryRankingFailure] = []
        let cold = try database.appleSnapshotExpiries()[storefront] == nil
        for (index, item) in chart.podcasts.enumerated() {
            do {
                let resolution = try await resolve(item.externalID, storefront: storefront)
                let podcastID = try await syncFeed(resolution.feedURL, fallbackArtwork: item.imageURL)
                entries.append(DiscoveryRankingEntry(position: index + 1, podcastID: podcastID, externalID: item.externalID, categories: item.categories))
                // First install must not wait for every RSS in seven regions. Only bootstrap an absent
                // snapshot; a refresh of an existing chart keeps the complete old chart until commit.
                if cold && entries.count == 1 {
                    _ = try database.replaceDiscoverySnapshot(provider: Self.appleProvider, storefront: chart.storefront,
                        sourceURL: chart.sourceURL, fetchedAt: clock(), expiresAt: clock(), entries: entries, failures: failures)
                    await onChange()
                }
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                failures.append(DiscoveryRankingFailure(externalID: item.externalID, title: item.title, error: String(describing: error)))
            }
        }
        guard !entries.isEmpty else { throw AppleDirectoryError.invalidChart }
        let now = clock()
        return try database.replaceDiscoverySnapshot(provider: Self.appleProvider, storefront: chart.storefront, sourceURL: chart.sourceURL,
            fetchedAt: now, expiresAt: now + Self.appleInterval, entries: entries, failures: failures)
    }

    private func resolve(_ collectionID: String, storefront: String) async throws -> AppleResolution {
        if let cached = try database.cachedAppleResolution(collectionID: collectionID, notBefore: clock() - Self.resolutionLifetime) {
            return cached
        }
        // Desktop paces Apple Lookup at one request per 3.1 seconds.
        if let lastLookup { let wait = Self.lookupInterval - (clock() - lastLookup); if wait > 0 { try await pause(wait) } }
        defer { lastLookup = clock() }
        let resolution = try AppleDirectory.parseLookup(try await http.json(try AppleDirectory.lookupURL(collectionID: collectionID, storefront: storefront)),
                                                        expectedID: collectionID)
        try database.saveAppleResolution(resolution, at: clock())
        return resolution
    }

    private func syncFeed(_ feedURL: String, fallbackArtwork: String?) async throws -> Int {
        let validators = try database.discoveryFeedValidators(feedURL: feedURL)
        var response = try await feeds.fetch(url: feedURL, etag: validators?.etag, lastModified: validators?.lastModified)
        if case .notModified = response {
            if let saved = try database.publicCatalog(feedURL: feedURL) {
                try database.repairMissingDiscoveryArtwork(podcastID: saved.podcastID, artwork: fallbackArtwork)
                return saved.podcastID
            }
            response = try await feeds.fetch(url: feedURL, etag: nil, lastModified: nil)
        }
        guard case let .modified(feed, etag, lastModified) = response else { throw FeedError.unexpectedNotModified }
        let now = clock()
        let published = try database.publishPublicCatalog(feedURL: feedURL, feed: feed, source: Self.appleSource,
                                                          episodeLimit: Self.episodesPerPodcast, now: now)
        try database.repairMissingDiscoveryArtwork(podcastID: published.podcastID, artwork: fallbackArtwork)
        try database.saveDiscoveryFeedValidators(feedURL: feedURL, etag: etag, lastModified: lastModified, at: now)
        return published.podcastID
    }

    func curateEditorial() throws -> [TopicCollectionOutcome] {
        // The desktop worker curates without retiring manual collections; retirement is an explicit CLI action.
        try DiscoveryTopicCuration.curate(database: database, config: try editorial(), now: Date(timeIntervalSince1970: clock()), retire: [])
    }

    func syncYouTube(queries: [String]) async throws {
        var items: [YouTubeDiscoveryItem] = [], failures: [String] = []
        for query in queries {
            do { items += try await YouTubeDiscoverySource.fetch(query: query, client: feeds) }
            catch is CancellationError { throw CancellationError() }
            catch { failures.append(query + ":" + String(describing: type(of: error))) }
        }
        try Task.checkCancellation()
        try database.publishYouTubeDiscovery(items, queries: queries, failures: failures, now: clock())
    }

    // MARK: Refresh tick

    /// One bounded pass over configured sources (default Apple storefronts, then editorial rules).
    /// Sources are independent; a failure backs off 15 min × 2^(n-1), at most 6 h, and never blocks the others.
    public func tick(retryFailures: Bool = false, onChange: @escaping @Sendable () async -> Void = {}) async -> [DiscoveryTickResult] {
        guard !ticking else { return [DiscoveryTickResult(source: "*", status: "already_running")] }
        ticking = true
        defer { ticking = false }
        await onChange()
        var results: [DiscoveryTickResult] = []
        do {
            let expiries = try database.appleSnapshotExpiries()
            let config = try? editorial()
            let revision = config?.revision ?? "missing"
            var sources: [(key: String, due: Double, revision: String?, interval: Double, run: () async throws -> Void)] =
                DiscoveryMix.appleStorefronts.map { storefront in
                    ("apple:\(storefront)", expiries[storefront] ?? 0, nil, Self.appleInterval, { _ = try await self.syncApple(storefront: storefront, onChange: onChange) })
                }
            let queries = Array((config?.briefs ?? []).prefix(12)).map { $0.name + " podcast" }
            if !queries.isEmpty {
                sources.append(("youtube:global", 0, revision, Self.appleInterval, { try await self.syncYouTube(queries: queries) }))
            }
            sources.append(("editorial:local", 0, revision, Self.editorialInterval, { _ = try await self.curateEditorial() }))
            var records = try database.discoveryRefreshRecords()
            for source in sources {
                if Task.isCancelled { break }
                let previous = records[source.key]
                let now = clock()
                let changed = source.revision != nil && source.revision != previous?.revision
                let retry = retryFailures && previous?.status == "failed"
                if !changed && !retry && now < max(source.due, previous?.nextAttempt ?? 0) {
                    results.append(DiscoveryTickResult(source: source.key, status: "not_due")); continue
                }
                // Persist before I/O so an interrupted run retries after 15 minutes, not in a loop.
                var running = previous ?? DiscoveryRefreshRecord(status: "running", failures: 0, lastAttempt: nil, nextAttempt: 0, revision: nil, errorType: nil)
                running.status = "running"; running.lastAttempt = now; running.nextAttempt = now + 900; running.revision = source.revision ?? previous?.revision
                try database.saveDiscoveryRefreshRecord(source.key, running)
                var record: DiscoveryRefreshRecord
                do {
                    try await source.run()
                    record = DiscoveryRefreshRecord(status: "succeeded", failures: 0, lastAttempt: now, nextAttempt: clock() + source.interval,
                                                    revision: source.revision, errorType: nil)
                } catch {
                    let failures = min((previous?.failures ?? 0) + 1, 10)
                    record = DiscoveryRefreshRecord(status: "failed", failures: failures, lastAttempt: now,
                        nextAttempt: clock() + min(900 * pow(2, Double(failures - 1)), 21_600), revision: source.revision,
                        errorType: String(describing: type(of: error)))
                }
                try database.saveDiscoveryRefreshRecord(source.key, record)
                records[source.key] = record
                results.append(DiscoveryTickResult(source: source.key, status: record.status))
                if record.status == "succeeded" {
                    // Re-evaluate topics as the corpus grows, not once a day against the first empty corpus.
                    // A failed early curation forces the audited editorial source below to run again.
                    if source.key.hasPrefix("apple:") {
                        do { _ = try curateEditorial() } catch { records["editorial:local"] = nil }
                    }
                    await onChange()
                }
            }
        } catch {
            results.append(DiscoveryTickResult(source: "*", status: "failed"))
        }
        return results
    }
}
