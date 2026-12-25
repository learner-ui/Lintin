import Foundation

// Desktop `discovery/apple_directory.py` + `apple_regional_search.py`: public iTunes Search/Lookup results
// for a query the user submitted. Field names match the Web `DirectoryPodcast` / `DirectoryEpisode` DTOs.

public struct DirectoryPodcast: Codable, Equatable, Sendable {
    public let collection_id: String
    public let title: String
    public let author: String?
    public let image_url: String?
    public let feed_url: String?
    public let genre: String?
    public let episode_count: Int?
    public let apple_url: String?
    public var country: String? = nil
    public var source_provider: String? = nil
    public var source_storefronts: [String]? = nil
    public var source_rank: Int? = nil
    public var podcast_id: Int? = nil
}

public struct DirectoryEpisode: Codable, Equatable, Sendable {
    public let track_id: String
    public let collection_id: String
    public let title: String
    public let podcast_title: String
    public let published_at: String?
    public let description: String?
    public let duration_seconds: Double?
    public let image_url: String?
    public let apple_url: String?
    public let enclosure_url: String?
    public let feed_url: String?
    public let podcast_apple_url: String?
    public var country: String? = nil
    public var source_provider: String? = nil
    public var source_storefronts: [String]? = nil
    public var source_rank: Int? = nil
    public var episode_id: Int? = nil
    public var podcast_id: Int? = nil
    public var catalog_status: String? = nil
}

public struct DirectorySearchSource: Codable, Equatable, Sendable {
    public let provider: String
    public let storefront: String
    public let status: String
    public let podcasts: Int
    public let episodes: Int
}

public struct DirectorySearchPayload: Codable, Equatable, Sendable {
    public var podcasts: [DirectoryPodcast]
    public var episodes: [DirectoryEpisode]
    public var errors: [String]
    public var sources: [DirectorySearchSource]? = nil
}

public enum AppleDirectorySearchError: Error, Equatable { case unavailable(String), budgetExceeded }

enum AppleDirectoryText {
    static let entities: [String: String] = ["amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "'", "nbsp": "\u{00A0}", "#39": "'"]

    /// `html.unescape` for the named and numeric references feeds and Apple descriptions carry.
    static func unescape(_ value: String) -> String {
        guard value.contains("&") else { return value }
        var output = "", index = value.startIndex
        while index < value.endIndex {
            if value[index] == "&", let end = value[index...].prefix(12).firstIndex(of: ";") {
                let name = String(value[value.index(after: index)..<end])
                var replacement: String?
                if name.hasPrefix("#x") || name.hasPrefix("#X") {
                    replacement = UInt32(name.dropFirst(2), radix: 16).flatMap(Unicode.Scalar.init).map { String(Character($0)) }
                } else if name.hasPrefix("#") {
                    replacement = UInt32(name.dropFirst()).flatMap(Unicode.Scalar.init).map { String(Character($0)) }
                } else { replacement = entities[name] }
                if let replacement { output += replacement; index = value.index(after: end); continue }
            }
            output.append(value[index]); index = value.index(after: index)
        }
        return output
    }

    static func collapse(_ value: String) -> String {
        value.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    }

    /// Desktop `_text`: strip tags, unescape, collapse whitespace, optional ellipsis limit.
    static func text(_ value: Any?, limit: Int? = nil) -> String? {
        guard let value, !(value is NSNull) else { return nil }
        let raw = value as? String ?? String(describing: value)
        let cleaned = collapse(unescape(raw.replacingOccurrences(of: "<[^>]+>", with: " ", options: .regularExpression)))
        guard !cleaned.isEmpty else { return nil }
        if let limit, cleaned.count > limit {
            return String(cleaned.prefix(limit - 1)).trimmingCharacters(in: .whitespaces) + "…"
        }
        return cleaned
    }

    /// Desktop `presentation.episode_text.plain_text`: unescape first, then keep only text nodes.
    static func plain(_ value: String?) -> String {
        collapse(unescape(value ?? "").replacingOccurrences(of: "<[^>]*>", with: " ", options: .regularExpression))
    }

    /// Desktop `truncate_text`: prefer a sentence boundary in the second half, else an ellipsis.
    static func truncate(_ value: String, _ limit: Int) -> String {
        let value = collapse(value)
        guard value.count > limit else { return value }
        let clipped = String(value.prefix(limit))
        for mark in ["。", "！", "？", ";", "；"] {
            if let range = clipped.range(of: mark, options: .backwards),
               clipped.distance(from: clipped.startIndex, to: range.lowerBound) >= limit / 2 {
                return String(clipped[..<range.upperBound])
            }
        }
        return clipped.trimmingCharacters(in: .whitespaces) + "…"
    }

    static func identity(_ value: Any?) -> String? {
        guard let value, !(value is NSNull) else { return nil }
        let raw = (value as? String ?? String(describing: value)).trimmingCharacters(in: .whitespacesAndNewlines)
        return !raw.isEmpty && raw.allSatisfy({ $0.isASCII && $0.isNumber }) ? raw : nil
    }

    /// Desktop `_normalized`: `"".join(c.casefold() for c in value if c.isalnum())` (no compatibility folding).
    static func normalized(_ value: String) -> String {
        String(String.UnicodeScalarView(value.lowercased().unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) }))
    }

    /// Desktop `AppleSearchService._title_identity`: NFKC first, then the same alphanumeric casefold.
    static func titleIdentity(_ value: String) -> String { normalized(value.precomposedStringWithCompatibilityMapping) }
}

enum AppleDirectoryParse {
    static func results(_ data: Data) throws -> [[String: Any]] {
        guard let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let results = payload["results"] as? [Any] else {
            throw AppleDirectorySearchError.unavailable("Apple directory response has no results array")
        }
        return results.compactMap { $0 as? [String: Any] }
    }

    static func podcasts(_ results: [[String: Any]]) -> [DirectoryPodcast] {
        var seen = Set<String>(), podcasts: [DirectoryPodcast] = []
        for raw in results {
            guard let id = AppleDirectoryText.identity(raw["collectionId"]), let title = AppleDirectoryText.text(raw["collectionName"]),
                  seen.insert(id).inserted else { continue }
            // Engagement-selling adverts listed as podcasts never leave the parser (CatalogSpam).
            guard !CatalogSpam.isSpamPodcast(title: title, author: AppleDirectoryText.text(raw["artistName"]),
                                             episodeCount: (raw["trackCount"] as? NSNumber)?.intValue) else { continue }
            podcasts.append(DirectoryPodcast(collection_id: id, title: title, author: AppleDirectoryText.text(raw["artistName"]),
                image_url: AppleDirectoryText.text(raw["artworkUrl600"] ?? raw["artworkUrl100"]), feed_url: AppleDirectoryText.text(raw["feedUrl"]),
                genre: AppleDirectoryText.text(raw["primaryGenreName"]), episode_count: (raw["trackCount"] as? NSNumber)?.intValue,
                apple_url: AppleDirectoryText.text(raw["collectionViewUrl"])))
        }
        return podcasts
    }

    static func episodes(_ results: [[String: Any]], podcasts: [String: DirectoryPodcast]) -> [DirectoryEpisode] {
        var seen = Set<String>(), episodes: [DirectoryEpisode] = []
        for raw in results {
            guard raw["wrapperType"] as? String == "podcastEpisode" || raw["kind"] as? String == "podcast-episode",
                  let track = AppleDirectoryText.identity(raw["trackId"]), let collection = AppleDirectoryText.identity(raw["collectionId"]),
                  let title = AppleDirectoryText.text(raw["trackName"]), let podcastTitle = AppleDirectoryText.text(raw["collectionName"]),
                  seen.insert(track).inserted, !CatalogSpam.isSpamEpisode(title: title, podcastTitle: podcastTitle) else { continue }
            let podcast = podcasts[collection]
            episodes.append(DirectoryEpisode(track_id: track, collection_id: collection, title: title, podcast_title: podcastTitle,
                published_at: AppleDirectoryText.text(raw["releaseDate"]),
                description: AppleDirectoryText.text(raw["description"] ?? raw["shortDescription"], limit: 640),
                duration_seconds: (raw["trackTimeMillis"] as? NSNumber).map { $0.doubleValue / 1000 },
                image_url: AppleDirectoryText.text(raw["artworkUrl600"] ?? raw["artworkUrl160"] ?? raw["artworkUrl100"]),
                apple_url: AppleDirectoryText.text(raw["trackViewUrl"]), enclosure_url: AppleDirectoryText.text(raw["episodeUrl"]),
                feed_url: podcast?.feed_url, podcast_apple_url: podcast?.apple_url))
        }
        return episodes
    }

    static func searchURL(term: String, country: String, entity: String, limit: Int) -> URL {
        var components = URLComponents(string: "https://itunes.apple.com/search")!
        components.queryItems = [URLQueryItem(name: "term", value: term), URLQueryItem(name: "country", value: country),
                                 URLQueryItem(name: "media", value: "podcast"), URLQueryItem(name: "entity", value: entity),
                                 URLQueryItem(name: "limit", value: String(limit))]
        return components.url!
    }

    static func lookupURL(id: String, country: String, limit: Int) -> URL {
        var components = URLComponents(string: "https://itunes.apple.com/lookup")!
        components.queryItems = [URLQueryItem(name: "id", value: id), URLQueryItem(name: "country", value: country),
                                 URLQueryItem(name: "media", value: "podcast"), URLQueryItem(name: "entity", value: "podcastEpisode"),
                                 URLQueryItem(name: "limit", value: String(limit))]
        return components.url!
    }

    /// Desktop `search_regions`: CJK queries recall cn/hk/tw/us, others us/gb/cn; primary first, at most four.
    static func regions(query: String, primary: String) -> [String] {
        let chinese = query.unicodeScalars.contains { (0x3400...0x9FFF).contains($0.value) }
        var result: [String] = []
        for region in [primary.lowercased()] + (chinese ? ["cn", "hk", "tw", "us"] : ["us", "gb", "cn"]) where !result.contains(region) {
            result.append(region)
        }
        return Array(result.prefix(4))
    }
}

/// Public Apple responses only (never credentials): 5-minute cache, 64 entries, 20 requests per minute.
actor AppleDirectorySearchClient {
    private let http: any DiscoveryJSONFetching
    private let clock: @Sendable () -> Double
    private var cache: [URL: (expires: Double, data: Data)] = [:]
    private var order: [URL] = []
    private var requests: [Double] = []
    private var pending: [URL: Task<Data, Error>] = [:]

    init(http: any DiscoveryJSONFetching, clock: @escaping @Sendable () -> Double) { self.http = http; self.clock = clock }

    func json(_ url: URL) async throws -> [[String: Any]] {
        try AppleDirectoryParse.results(try await data(url))
    }

    private func data(_ url: URL) async throws -> Data {
        let now = clock()
        if let entry = cache[url], entry.expires > now { return entry.data }
        if let task = pending[url] { return try await task.value }
        requests.removeAll { $0 <= now - 60 }
        guard requests.count < 20 else { throw AppleDirectorySearchError.budgetExceeded }
        requests.append(now)
        let http = self.http
        let task = Task { try await http.json(url) }
        pending[url] = task
        defer { pending[url] = nil }
        let data: Data
        do { data = try await task.value } catch { throw AppleDirectorySearchError.unavailable(String(describing: error)) }
        cache[url] = (clock() + 300, data)
        order.removeAll { $0 == url }; order.append(url)
        while order.count > 64 { cache[order.removeFirst()] = nil }
        return data
    }

    func searchPodcasts(query: String, country: String, limit: Int) async throws -> [DirectoryPodcast] {
        AppleDirectoryParse.podcasts(try await json(AppleDirectoryParse.searchURL(term: query, country: country, entity: "podcast", limit: limit)))
    }

    /// Desktop `search_content`: direct episode hits keep their relevance; archives of up to two title-matched
    /// podcasts only fill the remaining episode budget.
    func searchContent(query: String, country: String, podcastLimit: Int, episodeLimit: Int, matchedPodcastLimit: Int = 2) async throws -> DirectorySearchPayload {
        var errors: [String] = []
        var podcasts: [DirectoryPodcast] = []
        do { podcasts = try await searchPodcasts(query: query, country: country, limit: podcastLimit) }
        catch { errors.append("podcast search: \(error)") }
        let byID = Dictionary(podcasts.map { ($0.collection_id, $0) }, uniquingKeysWith: { first, _ in first })
        var direct: [DirectoryEpisode] = []
        do {
            direct = AppleDirectoryParse.episodes(try await json(AppleDirectoryParse.searchURL(term: query, country: country,
                entity: "podcastEpisode", limit: episodeLimit)), podcasts: byID)
        } catch { errors.append("episode search: \(error)") }
        let normalizedQuery = AppleDirectoryText.normalized(query)
        let matched = podcasts.filter { !normalizedQuery.isEmpty && AppleDirectoryText.normalized($0.title).contains(normalizedQuery) }
            .prefix(matchedPodcastLimit)
        var collected = Array(direct.prefix(episodeLimit))
        var seen = Set(collected.map(\.track_id))
        for podcast in matched where collected.count < episodeLimit {
            do {
                let archive = AppleDirectoryParse.episodes(try await json(AppleDirectoryParse.lookupURL(id: podcast.collection_id, country: country,
                    limit: episodeLimit)), podcasts: byID)
                for episode in archive where collected.count < episodeLimit && seen.insert(episode.track_id).inserted { collected.append(episode) }
            } catch { errors.append("episode lookup \(podcast.collection_id): \(error)") }
        }
        for episode in direct where collected.count < episodeLimit && seen.insert(episode.track_id).inserted { collected.append(episode) }
        if !errors.isEmpty && podcasts.isEmpty && collected.isEmpty { throw AppleDirectorySearchError.unavailable(errors.joined(separator: "; ")) }
        return DirectorySearchPayload(podcasts: podcasts, episodes: collected, errors: errors)
    }

    /// Desktop `regional_search`: storefronts round-robin into one list (cap 200 per kind), identity- and
    /// alternate-deduplicated, with each item's storefront provenance.
    func regionalSearch(query: String, country: String, podcastLimit: Int, episodeLimit: Int) async throws -> DirectorySearchPayload {
        var snapshots: [(String, DirectorySearchPayload)] = [], errors: [String] = [], sources: [DirectorySearchSource] = []
        for (index, region) in AppleDirectoryParse.regions(query: query, primary: country).enumerated() {
            do {
                let bundle = try await searchContent(query: query, country: region, podcastLimit: podcastLimit, episodeLimit: episodeLimit,
                                                     matchedPodcastLimit: index == 0 ? 2 : 0)
                snapshots.append((region, bundle))
                sources.append(DirectorySearchSource(provider: "apple", storefront: region, status: bundle.errors.isEmpty ? "ok" : "partial",
                                                     podcasts: bundle.podcasts.count, episodes: bundle.episodes.count))
                errors += bundle.errors.map { "\(region): \($0)" }
            } catch {
                errors.append("\(region): \(error)")
                sources.append(DirectorySearchSource(provider: "apple", storefront: region, status: "error", podcasts: 0, episodes: 0))
            }
        }
        guard !snapshots.isEmpty else { throw AppleDirectorySearchError.unavailable(errors.joined(separator: "; ")) }
        func merge<T>(_ items: (DirectorySearchPayload) -> [T], id: (T) -> String, alternate: (T) -> String?,
                      tag: (inout T, String, Int) -> Void, add: (inout T, String) -> Void, regions: (T) -> [String]) -> [T] {
            var merged: [T] = [], byID: [String: Int] = [:], byAlternate: [String: Int] = [:]
            let queues = snapshots.map { snapshot in items(snapshot.1).enumerated().map { (snapshot.0, $0.offset + 1, $0.element) } }
            for row in 0..<(queues.map(\.count).max() ?? 0) {
                for queue in queues where row < queue.count {
                    let (region, rank, item) = queue[row]
                    if let existing = byID[id(item)] ?? alternate(item).flatMap({ byAlternate[$0] }) {
                        if !regions(merged[existing]).contains(region) { add(&merged[existing], region) }
                        byID[id(item)] = existing
                        continue
                    }
                    guard merged.count < 200 else { continue }
                    var tagged = item
                    tag(&tagged, region, rank)
                    merged.append(tagged)
                    byID[id(item)] = merged.count - 1
                    if let key = alternate(item) { byAlternate[key] = merged.count - 1 }
                }
            }
            return merged
        }
        let podcasts = merge({ $0.podcasts }, id: { $0.collection_id }, alternate: { $0.feed_url },
            tag: { $0.country = $1; $0.source_provider = "apple"; $0.source_storefronts = [$1]; $0.source_rank = $2 },
            add: { $0.source_storefronts?.append($1) }, regions: { $0.source_storefronts ?? [] })
        let episodes = merge({ $0.episodes }, id: { $0.track_id }, alternate: { $0.enclosure_url },
            tag: { $0.country = $1; $0.source_provider = "apple"; $0.source_storefronts = [$1]; $0.source_rank = $2 },
            add: { $0.source_storefronts?.append($1) }, regions: { $0.source_storefronts ?? [] })
        return DirectorySearchPayload(podcasts: podcasts, episodes: episodes, errors: errors, sources: sources)
    }

    /// Desktop `lookup_episode`: identities come from search; metadata is re-read from Apple, never from the page.
    func lookupEpisode(trackID: String, collectionID: String, country: String) async throws -> DirectoryEpisode {
        let placeholder = DirectoryPodcast(collection_id: collectionID, title: "", author: nil, image_url: nil, feed_url: nil, genre: nil,
                                           episode_count: nil, apple_url: nil)
        // Apple Lookup returns nothing for an episode's own track ID; the podcast's lookup lists its latest 200 episodes.
        let episodes = AppleDirectoryParse.episodes(try await json(AppleDirectoryParse.lookupURL(id: collectionID, country: country, limit: 200)),
                                                    podcasts: [collectionID: placeholder])
        guard let episode = episodes.first(where: { $0.track_id == trackID && $0.collection_id == collectionID }) else {
            throw AppleDirectorySearchError.unavailable("Apple Lookup did not return episode \(trackID) for podcast \(collectionID)")
        }
        return episode
    }
}
