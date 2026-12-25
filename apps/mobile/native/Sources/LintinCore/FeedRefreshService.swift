import Foundation

public enum FeedRefreshError: Error { case alreadyRunning }

/// Outcome of one subscription pass: feeds checked, feeds that changed (not 304), and feeds that failed.
public struct SubscriptionRefreshSummary: Codable, Equatable, Sendable {
    public let checked: Int
    public let changed: Int
    public let failed: Int
}

/// Read-only import preview (desktop `/api/podcasts/import-preview`): the podcast title and artwork, nothing saved.
public struct FeedPreview: Codable, Equatable, Sendable {
    public let title: String
    public let imageURL: String?
    public let url: String
}

public struct FeedRefreshResult: Codable {
    public let podcastID: Int
    public let notModified: Bool
    public let receivedEpisodes: Int
    public let skippedItems: Int
}

/// All database access is serialized by this actor. Network awaits do not hold a SQLite transaction.
public actor FeedRefreshService {
    let database: LibraryDatabase
    let client: any FeedFetching
    var inFlight = Set<String>()

    public init(databaseURL: URL, writer: NativeDatabaseWriter? = nil, client: any FeedFetching = FeedClient()) throws {
        database = try LibraryDatabase(url: databaseURL, writer: writer)
        self.client = client
    }

    public func episodes(state: LibraryPartition = .all) throws -> [LibraryEpisode] { try database.episodes(state: state) }
    public func episode(id: Int) throws -> LibraryEpisode? { try database.episode(id: id) }
    public func podcast(id: Int) throws -> SavedListPodcast { try database.podcast(id: id) }
    public func libraryPodcasts() throws -> [SavedListPodcast] { try database.libraryPodcasts() }
    public func podcastEpisodes(id: Int, offset: Int, limit: Int, oldestFirst: Bool) throws -> [LibraryEpisode] {
        try database.podcastEpisodes(id: id, offset: offset, limit: limit, oldestFirst: oldestFirst)
    }
    public func episodeMetadata(id: Int) throws -> EpisodeMetadataSnapshot { try database.episodeMetadata(id: id) }
    public func episodeShare(id: Int) throws -> EpisodeShare { try database.episodeShare(id: id) }
    public func episodeExport(id: Int, kind: String) throws -> EpisodeExportFile { try database.episodeExport(id: id, kind: kind) }
    public func setLibraryState(episodeID: Int, field: LibraryStateField, value: Bool, expectedRevision: Int) throws -> LibraryUserState {
        try database.setLibraryState(episodeID: episodeID, field: field, value: value, expectedRevision: expectedRevision)
    }
    public func dismissLibraryInbox() throws -> Int { try database.dismissLibraryInbox() }
    public func subscriptions() throws -> [FeedSubscription] { try database.subscriptions() }
    public func playbackSource(episodeID: Int) throws -> PlaybackSource { try database.playbackSource(episodeID: episodeID, embedded: true) }
    public func savePlayback(episodeID: Int, position: Double, updatedAt: Double, duration: Double? = nil) throws {
        try database.savePlayback(episodeID: episodeID, position: position, updatedAt: updatedAt, duration: duration)
    }
    public func playbackQueue() throws -> PlaybackQueue { try database.playbackQueue() }
    public func queueMetadata() throws -> QueueMetadataSnapshot { try database.queueMetadata() }
    public func saveQueueAsList(name: String, expectedRevision: Int) throws -> SavedEpisodeList {
        try database.saveQueueAsList(name: name, expectedRevision: expectedRevision)
    }
    public func episodeLists() throws -> [SavedEpisodeList] { try database.episodeLists() }
    public func reorderQueue(_ upcoming: [Int], expectedRevision: Int) throws -> PlaybackQueue {
        try database.reorderQueue(upcoming, expectedRevision: expectedRevision)
    }
    public func selectQueueEpisode(_ id: Int) throws -> PlaybackSource { try database.selectQueueEpisode(id) }
    public func enqueue(_ id: Int, next: Bool) throws -> PlaybackQueue { try database.enqueue(id, next: next) }
    public func removeQueuedEpisode(_ id: Int, expectedRevision: Int? = nil) throws -> PlaybackQueue {
        try database.removeQueuedEpisode(id, expectedRevision: expectedRevision)
    }
    public func clearUpcomingQueue(expectedRevision: Int) throws -> PlaybackQueue {
        try database.clearUpcomingQueue(expectedRevision: expectedRevision)
    }
    public func stepQueue(forward: Bool, expectedCurrent: Int? = nil) throws -> PlaybackSource? {
        try database.stepQueue(forward: forward, expectedCurrent: expectedCurrent)
    }

    public func refresh(url: String, subscribe: Bool = false) async throws -> FeedRefreshResult {
        let url = url.trimmingCharacters(in: .whitespacesAndNewlines)
        try LibraryDatabase.validateRemoteURL(url)
        guard inFlight.insert(url).inserted else { throw FeedRefreshError.alreadyRunning }
        defer { inFlight.remove(url) }
        let existing = try database.subscriptions().first { $0.feedURL == url }
        let response = try await fetch(stored: url, etag: existing?.etag, lastModified: existing?.lastModified)
        try Task.checkCancellation()
        let now = Date().timeIntervalSince1970
        switch response {
        case .notModified:
            guard let existing else { throw FeedError.unexpectedNotModified }
            try database.recordNotModified(podcastID: existing.id, refreshedAt: now)
            if subscribe { try database.setSubscribed(podcastID: existing.id, subscribed: true) }
            return FeedRefreshResult(podcastID: existing.id, notModified: true, receivedEpisodes: 0, skippedItems: 0)
        case let .modified(feed, etag, lastModified):
            // Refreshing an unfollowed catalog podcast (desktop catalog-refresh) never adds its items to the Library.
            let id = try database.saveFeed(feedURL: url, title: feed.title, artworkURL: feed.artworkURL, author: feed.author, description: feed.description,
                episodes: feed.episodes, etag: etag, lastModified: lastModified, refreshedAt: now, subscribe: subscribe,
                language: feed.language, joinLibrary: subscribe || existing?.subscribed == true)
            return FeedRefreshResult(podcastID: id, notModified: false,
                                     receivedEpisodes: feed.episodes.count, skippedItems: feed.skippedItems)
        }
    }

    /// Desktop `refresh-library` on the device (there is no server job): every followed feed last refreshed before
    /// `cutoff` (all of them when nil), one at a time with its conditional validators; new items join the library as
    /// for any followed podcast. A failing feed is counted and skipped; a feed already refreshing is skipped.
    public func refreshSubscriptions(refreshedBefore cutoff: Double?, limit: Int = 100) async -> SubscriptionRefreshSummary {
        let due = ((try? database.subscriptions()) ?? []).filter { feed in
            feed.subscribed && (cutoff.map { (feed.lastRefreshAt ?? 0) < $0 } ?? true)
        }.prefix(max(0, limit))
        var changed = 0, failed = 0, checked = 0
        for feed in due {
            if Task.isCancelled { break }
            checked += 1
            do { if !(try await refresh(url: feed.feedURL, subscribe: true)).notModified { changed += 1 } }
            catch FeedRefreshError.alreadyRunning { continue }
            catch { failed += 1 }
        }
        return .init(checked: checked, changed: changed, failed: failed)
    }

    public func importFeed(_ request: FeedImportRequest) async throws -> FeedImportResult {
        try Task.checkCancellation()
        if let saved = try database.prepareFeedImport(request) { return saved }
        guard inFlight.insert(request.url).inserted else { throw FeedRefreshError.alreadyRunning }
        defer { inFlight.remove(request.url) }
        // Explicit import needs the current requested subset, not a 304 of an earlier partial snapshot.
        let feedURL: String, feed: ParsedFeed
        switch try FeedSource.classify(request.url) {
        case .youtube(let target): (feedURL, feed) = try await youtube(target, limit: request.limit, client: client)
        case .rss(let url): feedURL = url; feed = try await modified(client.fetch(url: url, etag: nil, lastModified: nil))
        case .apple(let collectionID):
            // Desktop `resolve_apple_url`: the podcast is saved under its RSS feed, which later refreshes use.
            let resolution = try AppleDirectory.parseLookup(try await client.json(url: AppleDirectory.lookupURL(collectionID: collectionID)),
                                                            expectedID: collectionID)
            feedURL = resolution.feedURL.trimmingCharacters(in: .whitespacesAndNewlines)
            try LibraryDatabase.validateRemoteURL(feedURL)
            feed = try await modified(client.fetch(url: feedURL, etag: nil, lastModified: nil))
        case .xiaoyuzhou(let url):
            (feedURL, feed) = try await xiaoyuzhou(url, limit: request.limit)
        }
        try Task.checkCancellation()
        return try database.publishFeedImport(request, feedURL: feedURL, feed: feed, now: Date().timeIntervalSince1970)
    }

    /// OPML preview: metadata only, no database write, no audio, no follow.
    public func preview(url: String) async throws -> FeedPreview {
        switch try FeedSource.classify(url) {
        case .youtube(let target):
            let (feedURL, feed) = try await youtube(target, limit: 1, client: client)
            return FeedPreview(title: feed.title, imageURL: feed.artworkURL, url: feedURL)
        case .rss(let url):
            let feed = try modified(await client.fetch(url: url, etag: nil, lastModified: nil))
            return FeedPreview(title: feed.title, imageURL: feed.artworkURL, url: url)
        case .apple(let collectionID):
            let resolution = try AppleDirectory.parseLookup(try await client.json(url: AppleDirectory.lookupURL(collectionID: collectionID)),
                                                            expectedID: collectionID)
            let feed = try modified(await client.fetch(url: resolution.feedURL, etag: nil, lastModified: nil))
            return FeedPreview(title: feed.title, imageURL: feed.artworkURL, url: resolution.feedURL)
        case .xiaoyuzhou(let url):
            let (feedURL, feed) = try await xiaoyuzhou(url, limit: 1)
            return FeedPreview(title: feed.title, imageURL: feed.artworkURL, url: feedURL)
        }
    }

    /// A stored feed URL: RSS with conditional validators, or a Xiaoyuzhou page / YouTube channel (always re-read; no validators).
    private func fetch(stored url: String, etag: String?, lastModified: String?) async throws -> FeedResponse {
        switch try FeedSource.classify(url) {
        case .xiaoyuzhou: return .modified(try await xiaoyuzhou(url, limit: 100).feed, etag: nil, lastModified: nil)
        // A followed YouTube channel re-reads its public feed (latest uploads).
        case .youtube(let target): return .modified(try await youtube(target, limit: YouTubeMedia.feedLimit, client: client).feed, etag: nil, lastModified: nil)
        default: return try await client.fetch(url: url, etag: etag, lastModified: lastModified)
        }
    }

    private func xiaoyuzhou(_ url: String, limit: Int) async throws -> (feedURL: String, feed: ParsedFeed) {
        let page = try await client.page(url: url)
        // A redirect must stay on the public Xiaoyuzhou site.
        guard case .xiaoyuzhou = try FeedSource.classify(page.finalURL) else { throw ExternalFeedError.unsupportedPage }
        return try XiaoyuzhouPage.parse(page.data, limit: limit)
    }

    private func modified(_ response: FeedResponse) throws -> ParsedFeed {
        guard case let .modified(feed, _, _) = response else { throw FeedError.unexpectedNotModified }
        return feed
    }
}
