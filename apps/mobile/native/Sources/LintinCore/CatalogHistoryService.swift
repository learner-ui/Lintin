import Foundation

extension FeedRefreshService {
    /// Read-only status. Page opening never fetches remote archives.
    public func catalogHistoryStatus(id: Int) throws -> CatalogHistoryStatus {
        try database.catalogHistoryState(id).publicStatus
    }

    /// Same metadata-only, twenty-row batch and idempotency boundary as Web.
    public func loadCatalogHistory(id: Int, requestKey: String) async throws -> CatalogHistoryStatus {
        guard UUID(uuidString: requestKey) != nil else { throw LibraryDatabaseError.invalidInput }
        if let replay = try database.catalogHistoryReplay(id, key: requestKey) { return replay }
        let podcast = try database.podcast(id: id)
        guard inFlight.insert(podcast.feed_url).inserted else { throw FeedRefreshError.alreadyRunning }
        defer { inFlight.remove(podcast.feed_url) }
        var state = try database.catalogHistoryState(id)
        if state.pending.isEmpty && state.publicStatus.has_more {
            let known = try database.catalogHistoryKnown(id)
            if case .youtube(let target) = try FeedSource.classify(podcast.feed_url) {
                state.youtube = try await YouTubeHistorySource.initialCursor(target, saved: state.youtube, client: client)
                try Task.checkCancellation()
                if let cursor = state.youtube { try database.refreshYouTubeChannelMetadata(id, cursor: cursor) }
                state = try await YouTubeHistorySource.load(target, state: state, known: known, client: client)
            } else {
                let (feed, source, terminal) = try await historySource(podcast, known: known, source: state.sourceURL)
                state.pending = CatalogHistoryIdentity.older(feed.episodes, known: known)
                state.sourceURL = source
                state.terminal = terminal
            }
            try Task.checkCancellation()
        }
        return try database.publishCatalogHistory(id, key: requestKey, state: state)
    }

    private func historySource(_ podcast: SavedListPodcast, known: [FeedEpisode], source: String?) async throws -> (ParsedFeed, String, String) {
        func rss(_ url: String) async throws -> ParsedFeed {
            guard case let .modified(feed, _, _) = try await client.fetch(url: url, etag: nil, lastModified: nil) else { throw FeedError.unexpectedNotModified }
            return feed
        }
        switch try FeedSource.classify(podcast.feed_url) {
        case .xiaoyuzhou:
            let page = try await client.page(url: podcast.feed_url)
            guard case .xiaoyuzhou = try FeedSource.classify(page.finalURL) else { throw ExternalFeedError.unsupportedPage }
            let publicFeed = try XiaoyuzhouPage.parse(page.data, limit: 50).feed
            var candidates: [String]
            if let source, source != podcast.feed_url { candidates = [source] }
            else {
                let url = AppleDirectoryParse.searchURL(term: podcast.title, country: "cn", entity: "podcast", limit: 5)
                let found = AppleDirectoryParse.podcasts(try AppleDirectoryParse.results(await client.json(url: url)))
                candidates = Array(found.filter { CatalogHistoryIdentity.title($0.title) == CatalogHistoryIdentity.title(podcast.title) }.compactMap(\.feed_url).prefix(3))
            }
            for candidate in candidates {
                if var url = URLComponents(string: candidate), url.scheme == "https", url.host == "s1.proxy.wavpub.com" {
                    url.host = "proxy.wavpub.com"
                    if let repaired = url.string { candidates.append(repaired) }
                }
            }
            var failure: Error?
            for candidate in candidates {
                guard case .rss = try FeedSource.classify(candidate) else { continue }
                do {
                    let feed = try await rss(candidate)
                    if CatalogHistoryIdentity.verifies(title: podcast.title, known: known + publicFeed.episodes, source: feed) {
                        return (feed, candidate, feed.skippedItems > 0 ? "limited" : "exhausted")
                    }
                } catch { failure = error }
            }
            if let failure { throw failure } // An outage must remain retryable, not cached as no history.
            return (publicFeed, podcast.feed_url, "limited")
        case .youtube:
            throw ExternalFeedError.unsupportedSource // Routed through the persistent channel cursor above.
        default:
            let feed = try await rss(podcast.feed_url)
            return (feed, podcast.feed_url, feed.skippedItems > 0 ? "limited" : "exhausted")
        }
    }
}
