import Foundation
import XCTest
@testable import LintinCore

/// Directory, local search and catalog opening over fixtures only: no network, no personal data.
final class ContentSearchTests: XCTestCase {
    private var root: URL!
    override func setUp() { root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString) }
    override func tearDown() { try? FileManager.default.removeItem(at: root) }

    private func database() throws -> (NativeDatabaseWriter, LibraryDatabase) {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let url = root.appendingPathComponent("library.sqlite3")
        let writer = try NativeDatabaseWriter(url: url)
        return (writer, try LibraryDatabase(url: url, writer: writer))
    }
    private static func search(_ term: String, _ country: String, _ entity: String, _ limit: Int) -> String {
        AppleDirectoryParse.searchURL(term: term, country: country, entity: entity, limit: limit).absoluteString
    }
    private static func podcast(_ id: String, _ title: String, feed: String? = nil) -> [String: Any] {
        var item: [String: Any] = ["collectionId": Int(id)!, "collectionName": title]
        if let feed { item["feedUrl"] = feed }
        return item
    }
    private static func episode(_ track: String, _ collection: String, title: String? = nil, enclosure: String? = nil,
                                released: String = "2026-09-01T08:00:00Z") -> [String: Any] {
        var item: [String: Any] = ["wrapperType": "podcastEpisode", "trackId": Int(track)!, "collectionId": Int(collection)!,
                                   "trackName": title ?? "T\(track)", "collectionName": "P", "releaseDate": released, "trackTimeMillis": 60_000]
        if let enclosure { item["episodeUrl"] = enclosure }
        return item
    }

    func testTextHelpersAndRegionsMatchDesktop() {
        // Expected strings produced by desktop `plain_text`, `truncate_text`, `_text`, `_normalized`, `search_regions`.
        XCTAssertEqual(["<p>A &amp; B</p><p>C</p>", "&lt;b&gt;粗体&lt;/b&gt; 与 &#x4E2D;文 &#39;引号&#39;", "  多个   空白\n换行  ", "<style>x</style>正文"]
            .map(AppleDirectoryText.plain), ["A & B C", "粗体 与 中文 '引号'", "多个 空白 换行", "x 正文"])
        XCTAssertEqual([("这是第一句。这是第二句，比较长一些。第三句", 16), ("no punctuation here at all for truncation", 20), ("短句。", 10),
                        ("前半。" + String(repeating: "后", count: 30), 20)].map { AppleDirectoryText.truncate($0.0, $0.1) },
                       ["这是第一句。这是第二句，比较长一…", "no punctuation here…", "短句。", "前半。" + String(repeating: "后", count: 17) + "…"])
        XCTAssertEqual(AppleDirectoryText.text("<b>Title</b> &amp; more"), "Title & more")
        XCTAssertEqual(AppleDirectoryText.text(String(repeating: "x", count: 20), limit: 10), "xxxxxxxxx…")
        XCTAssertNil(AppleDirectoryText.text("   "))
        XCTAssertEqual(["Ｈｅｌｌｏ World!", "中文 标题-2026", "Café ÄB"].map(AppleDirectoryText.normalized), ["ｈｅｌｌｏworld", "中文标题2026", "caféäb"])
        XCTAssertEqual(AppleDirectoryText.titleIdentity("Ｈｅｌｌｏ World!"), "helloworld", "local identity folds compatibility forms")
        XCTAssertEqual(AppleDirectoryParse.regions(query: "中文", primary: "cn"), ["cn", "hk", "tw", "us"])
        XCTAssertEqual(AppleDirectoryParse.regions(query: "hello", primary: "jp"), ["jp", "us", "gb", "cn"])
        XCTAssertEqual(AppleDirectoryParse.regions(query: "hi", primary: "us"), ["us", "gb", "cn"])
    }

    func testRegionalRoundRobinMatchesDesktopMerge() async throws {
        let http = DiscoveryHTTPFake()
        func set(_ region: String, _ podcasts: [[String: Any]], _ episodes: [[String: Any]]) {
            http.set(Self.search("中文", region, "podcast", 50), ["results": podcasts])
            http.set(Self.search("中文", region, "podcastEpisode", 100), ["results": episodes])
        }
        // cn's first podcast title matches the query, so its archive lookup runs (and fails, as in the desktop fixture).
        set("cn", [Self.podcast("1", "中文 A", feed: "https://a/f"), Self.podcast("2", "B"), Self.podcast("3", "C", feed: "https://c/f")],
            [Self.episode("10", "1", enclosure: "https://a/1"), Self.episode("11", "2")])
        set("hk", [Self.podcast("4", "D", feed: "https://a/f"), Self.podcast("2", "B"), Self.podcast("5", "E")],
            [Self.episode("12", "4", enclosure: "https://a/1"), Self.episode("13", "5", enclosure: "https://e/1")])
        set("us", [Self.podcast("6", "F")], [])
        let client = AppleDirectorySearchClient(http: http, clock: { 0 })
        let merged = try await client.regionalSearch(query: "中文", country: "cn", podcastLimit: 50, episodeLimit: 100)
        // Expected rows produced by desktop `regional_search` with the same per-storefront bundles.
        XCTAssertEqual(merged.podcasts.map { [$0.collection_id, $0.country!, $0.source_storefronts!.joined(separator: ","), "\($0.source_rank!)"] },
                       [["1", "cn", "cn,hk", "1"], ["6", "us", "us", "1"], ["2", "cn", "cn,hk", "2"], ["3", "cn", "cn", "3"], ["5", "hk", "hk", "3"]])
        XCTAssertEqual(merged.episodes.map { [$0.track_id, $0.country!, $0.source_storefronts!.joined(separator: ","), "\($0.source_rank!)"] },
                       [["10", "cn", "cn,hk", "1"], ["11", "cn", "cn", "2"], ["13", "hk", "hk", "2"]])
        XCTAssertEqual(merged.sources?.map { [$0.storefront, $0.status, "\($0.podcasts)", "\($0.episodes)"] },
                       [["cn", "partial", "3", "2"], ["hk", "ok", "3", "2"], ["tw", "error", "0", "0"], ["us", "ok", "1", "0"]])
        XCTAssertEqual(merged.errors.map { String($0.prefix(3)) }, ["cn:", "tw:"])
        XCTAssertTrue(merged.errors[0].contains("episode lookup 1"))
    }

    func testDirectEpisodeHitsKeepRelevanceAndArchivesOnlyFillTheBudget() async throws {
        let http = DiscoveryHTTPFake()
        http.set(Self.search("swift", "cn", "podcast", 50), ["results": [Self.podcast("1", "Swift 周刊", feed: "https://s/f"), Self.podcast("2", "Other")]])
        http.set(Self.search("swift", "cn", "podcastEpisode", 3), ["results": [Self.episode("20", "2"), Self.episode("21", "1"), ["wrapperType": "track"]]])
        http.set(AppleDirectoryParse.lookupURL(id: "1", country: "cn", limit: 3).absoluteString,
                 ["results": [Self.podcast("1", "Swift 周刊"), Self.episode("21", "1"), Self.episode("22", "1"), Self.episode("23", "1")]])
        let client = AppleDirectorySearchClient(http: http, clock: { 0 })
        let result = try await client.searchContent(query: "swift", country: "cn", podcastLimit: 50, episodeLimit: 3)
        XCTAssertEqual(result.episodes.map(\.track_id), ["20", "21", "22"])
        XCTAssertEqual(result.episodes[1].feed_url, "https://s/f", "episode inherits its ranked podcast's feed")
        XCTAssertTrue(result.errors.isEmpty)
        do { _ = try await client.searchContent(query: "missing", country: "cn", podcastLimit: 50, episodeLimit: 3); XCTFail("no provider data") }
        catch { guard case AppleDirectorySearchError.unavailable = error else { return XCTFail("\(error)") } }
    }

    func testAppleRequestsAreCachedAndBudgeted() async throws {
        let http = DiscoveryHTTPFake()
        let clock = Clock(0)
        for index in 0..<21 { http.set(Self.search("q\(index)", "cn", "podcast", 5), ["results": [Self.podcast("\(index + 1)", "P\(index)")]]) }
        let client = AppleDirectorySearchClient(http: http, clock: { clock.now })
        for index in 0..<20 { _ = try await client.searchPodcasts(query: "q\(index)", country: "cn", limit: 5) }
        _ = try await client.searchPodcasts(query: "q0", country: "cn", limit: 5)
        XCTAssertEqual(http.recorded.count, 20, "a cached response is not a new request")
        do { _ = try await client.searchPodcasts(query: "q20", country: "cn", limit: 5); XCTFail("budget") }
        catch { XCTAssertEqual(error as? AppleDirectorySearchError, .budgetExceeded) }
        clock.now = 61
        _ = try await client.searchPodcasts(query: "q20", country: "cn", limit: 5)
        XCTAssertEqual(http.recorded.count, 21)
    }

    func testLocalSearchRanksTitlesThenPodcastsThenTranscriptOnlyEpisodes() throws {
        let (_, db) = try database()
        try db.saveFeed(feedURL: "https://s/f", title: "Swift 周刊", author: "Host", description: "<p>关于 Swift &amp; iOS</p>", episodes: [
            FeedEpisode(guid: "a", title: "其他话题", audioURL: "https://s/a.mp3", publishedAt: "2026-09-02T08:00:00Z", description: "普通"),
            FeedEpisode(guid: "b", title: "Swift 并发", audioURL: "https://s/b.mp3", publishedAt: "2026-09-01T08:00:00Z")], refreshedAt: 1)
        try db.saveFeed(feedURL: "https://o/f", title: "Other", episodes: [
            FeedEpisode(guid: "c", title: "Unrelated", audioURL: "https://o/c.mp3", publishedAt: "2026-09-03T08:00:00Z", description: "mentions SWIFT here"),
            FeedEpisode(guid: "d", title: "Plain", audioURL: "https://o/d.mp3", publishedAt: "2026-09-04T08:00:00Z")], refreshedAt: 1)
        let plain = try XCTUnwrap(db.query("SELECT id FROM episodes WHERE guid='d'").first?[0])
        try db.execute("INSERT INTO asr_tasks(id,episode_id,provider_json,provider_revision,source_url,transcript_revision,status,created_at,updated_at) VALUES('t',?,'{}',1,'https://asr.invalid',0,'COMPLETED',1,1)", [plain])
        try db.execute("INSERT INTO transcript_assets(episode_id,task_id,revision,raw_json,raw_sha256,created_at) VALUES(?,'t',1,'{}',?,1)", [plain, String(repeating: "a", count: 64)])
        try db.execute("INSERT INTO transcript_segments(episode_id,source_index,start,end,text) VALUES(?,0,5,9,'我们聊 Swift 的 &amp; 宏')", [plain])
        let result = try db.contentSearch(query: "  swift ", limit: 100)
        XCTAssertEqual(result.query, "swift")
        XCTAssertEqual(result.episodes.map(\.title), ["Swift 并发", "其他话题", "Unrelated", "Plain"])
        XCTAssertEqual(result.episodes.last?.match_excerpt, "我们聊 Swift 的 & 宏"); XCTAssertEqual(result.episodes.last?.transcript_status, "succeeded")
        XCTAssertEqual(result.podcasts.map(\.title), ["Swift 周刊"]); XCTAssertEqual(result.podcasts.first?.description, "关于 Swift & iOS")
        XCTAssertEqual(result.podcasts.first?.episode_count, 2)
        XCTAssertEqual(result.counts, SearchCounts(episodes: 4, podcasts: 1, transcripts: 1))
        XCTAssertThrowsError(try db.contentSearch(query: "   ", limit: 10))
    }

    func testDirectoryResultsMapToKnownLocalIdentities() throws {
        let (_, db) = try database()
        try db.saveFeed(feedURL: "https://s/f", title: "ＳＷＩＦＴ 周刊", episodes: [
            FeedEpisode(guid: "a", title: "Episode A", audioURL: "https://s/a.mp3", publishedAt: "2026-09-02T08:00:00Z"),
            FeedEpisode(guid: "apple:903", title: "Apple-only", audioURL: "https://s/x.mp3", publishedAt: "2026-09-01T08:00:00Z"),
            FeedEpisode(guid: "c", title: "Title Match!", audioURL: "https://s/c.mp3", publishedAt: "2026-08-01T08:00:00Z")], refreshedAt: 1)
        try db.saveFeed(feedURL: "https://k/f", title: "Known", episodes: [FeedEpisode(guid: "k", title: "K", audioURL: "https://k/1.mp3")], refreshedAt: 1)
        try db.saveAppleResolution(AppleResolution(collectionID: "77", feedURL: "https://s/f", title: "S", author: nil), at: 1)
        let ids = Dictionary(uniqueKeysWithValues: try db.query("SELECT feed_url,id FROM podcasts").map { ($0[0]!, Int($0[1]!)!) })
        func podcast(_ id: String, _ title: String, _ feed: String?) -> DirectoryPodcast {
            DirectoryPodcast(collection_id: id, title: title, author: nil, image_url: nil, feed_url: feed, genre: nil, episode_count: nil, apple_url: nil)
        }
        func episode(_ track: String, _ collection: String, _ title: String, _ enclosure: String?) -> DirectoryEpisode {
            DirectoryEpisode(track_id: track, collection_id: collection, title: title, podcast_title: "P", published_at: nil, description: nil,
                             duration_seconds: nil, image_url: nil, apple_url: nil, enclosure_url: enclosure, feed_url: nil, podcast_apple_url: nil)
        }
        var payload = DirectorySearchPayload(podcasts: [podcast("77", "Renamed", nil), podcast("88", "Known", "https://k/f"),
                                                        podcast("99", "swift 周刊", nil), podcast("55", "Unknown", nil)],
            episodes: [episode("901", "12", "x", "https://s/a.mp3"), episode("903", "12", "Apple-only", nil),
                       episode("904", "77", "title match", nil), episode("905", "77", "new", nil), episode("906", "55", "none", nil)], errors: [])
        try db.markDirectory(&payload)
        XCTAssertEqual(payload.podcasts.map(\.podcast_id), [ids["https://s/f"], ids["https://k/f"], ids["https://s/f"], nil])
        let episode = { (guid: String) in try XCTUnwrap(db.query("SELECT id FROM episodes WHERE guid=?", [guid]).first?[0].flatMap(Int.init)) }
        XCTAssertEqual(payload.episodes.map(\.episode_id), [try episode("a"), try episode("apple:903"), try episode("c"), nil, nil])
        XCTAssertEqual(payload.episodes.map(\.podcast_id), [ids["https://s/f"], ids["https://s/f"], ids["https://s/f"], ids["https://s/f"], nil])
        XCTAssertTrue(payload.episodes.allSatisfy { $0.source_provider == "apple" && $0.catalog_status == "directory" })
    }

    func testOpeningDirectoryResultsPublishesCatalogMetadataOnly() async throws {
        let (writer, db) = try database()
        let http = DiscoveryHTTPFake(), feeds = DiscoveryFeedFake()
        http.set(try AppleDirectory.lookupURL(collectionID: "500", storefront: "cn").absoluteString,
                 ["resultCount": 1, "results": [["collectionId": 500, "kind": "podcast", "feedUrl": "https://r/f", "collectionName": "Resolved", "artistName": "Host"]]])
        feeds.set("https://r/f", ParsedFeed(title: "Resolved", artworkURL: nil, episodes: (0..<25).map { index in
            FeedEpisode(guid: "g\(index)", title: "Item \(index)", audioURL: "https://r/\(index).mp3",
                        publishedAt: String(format: "2026-08-%02dT08:00:00Z", 28 - index)) }, skippedItems: 0))
        // Apple Lookup answers an episode only inside its podcast's listing (a lookup by the episode's own track ID is empty).
        http.set(AppleDirectoryParse.lookupURL(id: "500", country: "cn", limit: 200).absoluteString, ["results": [
            ["wrapperType": "track", "kind": "podcast", "collectionId": 500, "collectionName": "Resolved"],
            Self.episode("7001", "500", title: "Different", enclosure: "https://r/23.mp3"),
            Self.episode("7002", "500", title: "Apple only", enclosure: "https://cdn.invalid/7002.mp3", released: "2025-01-01T00:00:00Z"),
            Self.episode("7003", "500", title: "No audio"), Self.episode("7004", "600", title: "Another podcast", enclosure: "https://r/0.mp3")]])
        let service = try ContentSearchService(writer: writer, feeds: feeds, http: http, clock: { 1_800_000_000 })

        let podcast = try await service.resolve(kind: "podcast", collectionID: "500", trackID: nil, country: "cn")
        XCTAssertEqual(podcast.episode_count, 20); XCTAssertNil(podcast.episode_id); XCTAssertEqual(podcast.catalog_status, "CATALOGED")
        XCTAssertTrue(try db.episodes(state: .all).isEmpty, "opening a directory result never adds Library rows")
        XCTAssertEqual(try db.query("SELECT feed_url FROM apple_podcast_resolutions WHERE collection_id='500'"), [["https://r/f"]])
        XCTAssertEqual(try db.query("SELECT DISTINCT discovery_source FROM discovery_public_episodes"), [["apple-search-open"]])

        // An older RSS item matched by enclosure is included and opened; an unmatched Apple track becomes an `apple:` record.
        let matched = try await service.resolve(kind: "episode", collectionID: "500", trackID: "7001", country: "CN")
        XCTAssertEqual(try db.query("SELECT guid FROM episodes WHERE id=?", [String(matched.episode_id!)]), [["g23"]])
        let synthetic = try await service.resolve(kind: "episode", collectionID: "500", trackID: "7002", country: "cn")
        XCTAssertEqual(try db.query("SELECT guid,title,audio_url FROM episodes WHERE id=?", [String(synthetic.episode_id!)]),
                       [["apple:7002", "Apple only", "https://cdn.invalid/7002.mp3"]])
        for (kind, collection, track) in [("feed", "500", nil), ("podcast", "5x", nil), ("podcast", "500", "1"), ("episode", "500", nil)] as [(String, String, String?)] {
            do { _ = try await service.resolve(kind: kind, collectionID: collection, trackID: track, country: "cn"); XCTFail("\(kind)") }
            catch { guard case CatalogResolveError.badRequest = error else { return XCTFail("\(error)") } }
        }
        for track in ["7003", "7004", "7999"] {
            do { _ = try await service.resolve(kind: "episode", collectionID: "500", trackID: track, country: "cn"); XCTFail(track) }
            catch { guard case CatalogResolveError.unavailable = error else { return XCTFail("\(error)") } }
        }
    }
}
