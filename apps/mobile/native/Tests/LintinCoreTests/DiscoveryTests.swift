import CryptoKit
import Foundation
import XCTest
@testable import LintinCore

func removeDiscoveryViewsForLegacyFixture(_ db: LibraryDatabase) throws {
    try db.execute("DROP VIEW IF EXISTS public_corpus_episodes")
    try db.execute("DROP VIEW IF EXISTS public_corpus_podcasts")
}

/// Public-metadata fixtures only: no network, no personal data, no audio download.
final class DiscoveryHTTPFake: DiscoveryJSONFetching, @unchecked Sendable {
    private let lock = NSLock()
    private var responses: [String: Data] = [:]
    private(set) var calls: [String] = []
    var delay: UInt64 = 0
    func set(_ url: String, _ body: Any) { lock.withLock { responses[url] = try! JSONSerialization.data(withJSONObject: body) } }
    func json(_ url: URL) async throws -> Data {
        if delay > 0 { try await Task.sleep(nanoseconds: delay) }
        return try lock.withLock {
            calls.append(url.absoluteString)
            guard let data = responses[url.absoluteString] else { throw DiscoveryHTTPError.http(404) }
            return data
        }
    }
    var recorded: [String] { lock.withLock { calls } }
}

final class DiscoveryFeedFake: FeedFetching, @unchecked Sendable {
    private let lock = NSLock()
    private var feeds: [String: ParsedFeed] = [:]
    private(set) var calls: [(String, String?)] = []
    func set(_ url: String, _ feed: ParsedFeed) { lock.withLock { feeds[url] = feed } }
    func fetch(url: String, etag: String?, lastModified: String?) async throws -> FeedResponse {
        try lock.withLock {
            calls.append((url, etag))
            guard let feed = feeds[url] else { throw FeedError.invalidFeed }
            if let etag, etag == "etag:\(url)" { return .notModified }
            return .modified(feed, etag: "etag:\(url)", lastModified: nil)
        }
    }
    var recorded: [(String, String?)] { lock.withLock { calls } }
}

final class DiscoveryTests: XCTestCase {
    private var root: URL!
    override func setUp() { root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString) }
    override func tearDown() { try? FileManager.default.removeItem(at: root) }

    private func database() throws -> (NativeDatabaseWriter, LibraryDatabase) {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let url = root.appendingPathComponent("library.sqlite3")
        let writer = try NativeDatabaseWriter(url: url)
        return (writer, try LibraryDatabase(url: url, writer: writer))
    }

    static func chart(_ items: [(String, String, [String])]) -> Any {
        ["feed": ["results": items.map { ["kind": "podcasts", "id": $0.0, "name": $0.1, "genres": $0.2.map { ["name": $0] }] }]]
    }
    static func lookup(_ id: String, _ feed: String, _ title: String) -> Any {
        ["resultCount": 1, "results": [["collectionId": Int(id)!, "kind": "podcast", "feedUrl": feed, "collectionName": title]]]
    }
    static func feed(_ title: String, count: Int, day: Int = 27, language: String? = nil, undated: Bool = false) -> ParsedFeed {
        var episodes = (0..<count).map { index in
            FeedEpisode(guid: "\(title)-\(index)", title: "\(title) \(index)", audioURL: "https://audio.invalid/\(index).mp3",
                        publishedAt: String(format: "2026-09-%02dT08:00:00.000Z", max(1, day - index)))
        }
        if undated { episodes.append(FeedEpisode(guid: "\(title)-undated", title: "\(title) undated", audioURL: "https://audio.invalid/u.mp3")) }
        return ParsedFeed(title: title, artworkURL: nil, episodes: episodes, skippedItems: 0, language: language)
    }
    static let chartCN = "https://rss.marketingtools.apple.com/api/v2/cn/podcasts/top/10/podcasts.json"
    static func lookupURL(_ id: String) -> String { "https://itunes.apple.com/lookup?id=\(id)&entity=podcast&country=cn" }

    // MARK: Contracts

    func testMissingArtworkIsRepairedFromChartIncludingUnchangedFeed() async throws {
        let (writer, db) = try database(), http = DiscoveryHTTPFake(), feeds = DiscoveryFeedFake()
        http.set(Self.chartCN, ["feed": ["results": [["kind": "podcasts", "id": "111", "name": "Public", "artworkUrl100": "https://is1-ssl.mzstatic.com/cover.jpg"]]]])
        http.set(Self.lookupURL("111"), Self.lookup("111", "https://a.invalid/feed", "Public"))
        feeds.set("https://a.invalid/feed", Self.feed("Public", count: 2))
        let service = try DiscoveryService(writer: writer, feeds: feeds, http: http, editorial: DiscoveryTopicCuration.bundledConfig, pause: { _ in })
        _ = try await service.syncApple(storefront: "cn")
        XCTAssertEqual(try db.query("SELECT artwork_url FROM podcasts"), [["https://is1-ssl.mzstatic.com/cover.jpg"]])
        try db.execute("UPDATE podcasts SET artwork_url=NULL")
        _ = try await service.syncApple(storefront: "cn")
        XCTAssertNotNil(feeds.recorded.last?.1)
        XCTAssertEqual(try db.query("SELECT artwork_url FROM podcasts"), [["https://is1-ssl.mzstatic.com/cover.jpg"]])
        try db.execute("UPDATE podcasts SET artwork_url='https://publisher.invalid/good.jpg'")
        _ = try await service.syncApple(storefront: "cn")
        XCTAssertEqual(try db.query("SELECT artwork_url FROM podcasts"), [["https://publisher.invalid/good.jpg"]])
    }

    func testParserLanguageAndAppleContractsMatchDesktopRules() throws {
        let rss = Data("<rss><channel><title>T</title><language> zh-CN </language><item><title>A</title><guid>a</guid><enclosure url=\"https://a.invalid/a.mp3\" type=\"audio/mpeg\"/></item></channel></rss>".utf8)
        XCTAssertEqual(try RSSParser.parse(rss, baseURL: URL(string: "https://a.invalid/feed")!).language, "zh-CN")
        let atom = Data("<feed xml:lang=\"en\"><title>T</title><entry><title>A</title><id>a</id><link rel=\"enclosure\" href=\"https://a.invalid/a.mp3\"/></entry></feed>".utf8)
        XCTAssertEqual(try RSSParser.parse(atom, baseURL: URL(string: "https://a.invalid/feed")!).language, "en")

        let chartData = try JSONSerialization.data(withJSONObject: ["feed": ["results": [
            ["kind": "podcasts", "id": "12", "name": " One ", "genres": [["name": "Technology"], ["name": " "], ["id": "x"]]],
            ["kind": "songs", "id": "13", "name": "Song"], ["kind": "podcasts", "id": "x1", "name": "Bad id"],
            ["kind": "podcasts", "id": "14", "name": ""]]]])
        let chart = try AppleDirectory.parseChart(chartData, storefront: "cn", sourceURL: Self.chartCN)
        XCTAssertEqual(chart.podcasts, [AppleChartPodcast(externalID: "12", title: "One", categories: ["Technology"])])
        XCTAssertThrowsError(try AppleDirectory.parseChart(try JSONSerialization.data(withJSONObject: ["feed": ["results": []]]), storefront: "cn", sourceURL: ""))
        XCTAssertThrowsError(try AppleDirectory.chartURL(storefront: "zh-hans", limit: 10))
        XCTAssertThrowsError(try AppleDirectory.chartURL(storefront: "cn", limit: 101))
        XCTAssertEqual(try AppleDirectory.chartURL(storefront: "CN", limit: 10).absoluteString, Self.chartCN)

        let valid = try JSONSerialization.data(withJSONObject: Self.lookup("12", "https://f.invalid/rss", " Show "))
        XCTAssertEqual(try AppleDirectory.parseLookup(valid, expectedID: "12"), AppleResolution(collectionID: "12", feedURL: "https://f.invalid/rss", title: "Show", author: nil))
        for (body, reason) in [(Self.lookup("99", "https://f.invalid/rss", "Show"), "collectionId"), (["resultCount": 0, "results": []], "resultCount"),
                               (Self.lookup("12", "ftp://f.invalid/rss", "Show"), "feedUrl")] as [(Any, String)] {
            XCTAssertThrowsError(try AppleDirectory.parseLookup(try JSONSerialization.data(withJSONObject: body), expectedID: "12")) { error in
                XCTAssertEqual(error as? AppleDirectoryError, .invalidLookup(reason))
            }
        }
        XCTAssertThrowsError(try AppleDirectory.lookupURL(collectionID: "12&x=1"))
    }

    // MARK: Sync and Library isolation

    func testSyncPublishesMetadataOnlyCatalogOutsideTheLibraryAndAuditsFailures() async throws {
        let (writer, db) = try database()
        try db.saveFeed(feedURL: "https://lib.invalid/feed", title: "Followed", episodes: [Self.feed("Followed", count: 1).episodes[0]],
                        etag: "library-etag", lastModified: "library-lm", refreshedAt: 5, subscribe: true)
        let http = DiscoveryHTTPFake(), feeds = DiscoveryFeedFake()
        http.set(Self.chartCN, Self.chart([("111", "Public A", ["Technology"]), ("222", "No lookup", []), ("333", "Broken feed", []), ("444", "Followed", ["News"])]))
        http.set(Self.lookupURL("111"), Self.lookup("111", "https://a.invalid/feed", "Public A"))
        http.set(Self.lookupURL("333"), Self.lookup("333", "https://c.invalid/feed", "Broken feed"))
        http.set(Self.lookupURL("444"), Self.lookup("444", "https://lib.invalid/feed", "Followed"))
        feeds.set("https://a.invalid/feed", Self.feed("Public A", count: 35, language: "zh-CN", undated: true))
        feeds.set("https://lib.invalid/feed", Self.feed("Followed", count: 2))
        let waits = WaitRecorder()
        let clock = Clock(1_800_000_000)
        let service = try DiscoveryService(writer: writer, feeds: feeds, http: http, editorial: { try DiscoveryTopicCuration.bundledConfig() },
                                           clock: { clock.now }, pause: { waits.record($0) })
        let snapshot = try await service.syncApple(storefront: "cn")

        XCTAssertEqual(try db.query("SELECT provider,storefront,item_count,failure_count FROM discovery_snapshots WHERE id=?", [String(snapshot)]),
                       [["apple-marketing-tools", "cn", "2", "2"]])
        XCTAssertEqual(try db.query("SELECT external_id,title FROM discovery_snapshot_failures ORDER BY external_id"), [["222", "No lookup"], ["333", "Broken feed"]])
        let publicA = try XCTUnwrap(db.query("SELECT id FROM podcasts WHERE feed_url='https://a.invalid/feed'").first?[0])
        XCTAssertEqual(try db.query("SELECT position,external_id,categories_json FROM discovery_podcast_rankings WHERE snapshot_id=? ORDER BY position", [String(snapshot)]),
                       [["1", "111", "[\"Technology\"]"], ["4", "444", "[\"News\"]"]])
        // Bounded thirty-item editorial corpus; none joins the Library or Inbox.
        let items = try db.query("SELECT e.title,u.in_library,u.in_inbox FROM episodes e JOIN episode_user_state u ON u.episode_id=e.id WHERE e.podcast_id=? ORDER BY e.published_at DESC", [publicA])
        XCTAssertEqual(Set(items.map { $0[0]! }), Set((0..<30).map { "Public A \($0)" }))
        XCTAssertTrue(items.allSatisfy { $0[1] == "0" && $0[2] == "0" })
        XCTAssertEqual(try db.query("SELECT language FROM podcasts WHERE id=?", [publicA]), [["zh-CN"]])
        XCTAssertFalse(try db.episodes(state: .all).contains { $0.podcastTitle == "Public A" })
        XCTAssertFalse(try db.libraryPodcasts().contains { $0.title == "Public A" })
        // A followed podcast keeps Library semantics and its own refresh validators.
        XCTAssertEqual(try db.query("SELECT etag,last_modified,last_refresh_at FROM podcasts WHERE feed_url='https://lib.invalid/feed'"), [["library-etag", "library-lm", "5.0"]])
        XCTAssertEqual(try db.episodes(state: .all).filter { $0.podcastTitle == "Followed" }.count, 2)
        // Apple Lookup is paced like desktop (3.1 s between lookups).
        XCTAssertEqual(waits.values.count, 3); XCTAssertTrue(waits.values.allSatisfy { abs($0 - 3.1) < 0.001 })

        // Later refresh: cached resolutions, conditional GET, a new snapshot, no duplicate items.
        clock.now += 3_600
        let lookups = http.recorded.filter { $0.contains("lookup") }.count
        _ = try await service.syncApple(storefront: "cn")
        XCTAssertEqual(http.recorded.filter { $0.contains("lookup") }.count, lookups + 1, "only the unresolved ID is looked up again")
        XCTAssertEqual(feeds.recorded.last { $0.0 == "https://a.invalid/feed" }?.1, "etag:https://a.invalid/feed")
        XCTAssertEqual(try db.query("SELECT count(*) FROM discovery_public_episodes e JOIN episodes x ON x.id=e.episode_id WHERE x.podcast_id=?", [publicA]), [["30"]])
        XCTAssertEqual(try db.query("SELECT count(*) FROM discovery_snapshots"), [["3"]], "bootstrap plus two completed snapshots")
    }

    func testRefreshOfAnUnfollowedPodcastKeepsNewItemsOutOfTheLibrary() async throws {
        let (writer, db) = try database()
        try db.saveFeed(feedURL: "https://imported.invalid/feed", title: "Imported", episodes: [Self.feed("Imported", count: 1).episodes[0]], refreshedAt: 1)
        try db.saveFeed(feedURL: "https://follow.invalid/feed", title: "Follow", episodes: [Self.feed("Follow", count: 1).episodes[0]], refreshedAt: 1, subscribe: true)
        let feeds = DiscoveryFeedFake()
        feeds.set("https://imported.invalid/feed", Self.feed("Imported", count: 3))
        feeds.set("https://follow.invalid/feed", Self.feed("Follow", count: 3))
        let service = try FeedRefreshService(databaseURL: writer.url, writer: writer, client: feeds)
        _ = try await service.refresh(url: "https://imported.invalid/feed")
        _ = try await service.refresh(url: "https://follow.invalid/feed")
        let library = try db.episodes(state: .all).map(\.title)
        XCTAssertTrue(library.contains("Imported 0")); XCTAssertFalse(library.contains("Imported 1")); XCTAssertFalse(library.contains("Imported 2"))
        XCTAssertTrue(["Follow 0", "Follow 1", "Follow 2"].allSatisfy(library.contains))
        XCTAssertEqual(try db.podcastEpisodes(id: 1, offset: 0, limit: 10, oldestFirst: false).count, 3, "catalog still shows every item")
    }

    // MARK: Desktop parity

    private func seedCharts(_ db: LibraryDatabase) throws -> [Int: Int] {
        var ids: [Int: Int] = [:]
        for fixture in 1...15 {
            let feed = Self.feed("Fixture \(fixture)", count: 2, day: 28 - fixture, language: fixture % 2 == 0 ? "en-US" : (fixture == 3 ? nil : "zh"))
            ids[fixture] = try db.publishPublicCatalog(feedURL: "https://f\(fixture).invalid/feed", feed: feed, source: "apple-top", episodeLimit: 8, now: 1).podcastID
        }
        let charts: [(String, String, [(Int, [String])])] = [
            ("apple-marketing-tools", "cn", [(1, ["Technology"]), (2, ["News"]), (3, ["Technology", "Business"]), (4, []), (5, ["News"]), (6, ["Technology"])]),
            ("podcast-index", "cn", [(12, ["Technology"]), (2, ["News"]), (13, ["Society"])]),
            ("apple-marketing-tools", "us", [(3, ["Business"]), (7, ["Technology"]), (8, ["Comedy"]), (9, ["Technology"])]),
            ("apple-marketing-tools", "jp", [(10, ["Technology"]), (1, ["Technology"]), (11, ["Music"])]),
            ("apple-marketing-tools", "de", [(14, ["Technology"]), (15, [])]),
        ]
        for (provider, storefront, items) in charts {
            try db.replaceDiscoverySnapshot(provider: provider, storefront: storefront, sourceURL: "https://chart.invalid/\(storefront)", fetchedAt: 10,
                expiresAt: 20, entries: items.enumerated().map { DiscoveryRankingEntry(position: $0.offset + 1, podcastID: ids[$0.element.0]!,
                externalID: "\($0.element.0)", categories: $0.element.1) }, failures: [])
        }
        return ids
    }

    func testMixedRankingsAndProjectionsMatchDesktopOutput() throws {
        let (_, db) = try database()
        let ids = try seedCharts(db)
        let fixture = Dictionary(uniqueKeysWithValues: ids.map { ($0.value, $0.key) })
        let snapshots = try db.currentDiscoverySnapshots(storefront: nil)
        func mixed(_ limit: Int, _ category: String? = nil) throws -> [[String]] {
            try db.mixedRankings(snapshots: snapshots, limit: limit, category: category).map { ["\(fixture[$0.podcastID]!)", $0.storefront, $0.provider, "\($0.sourcePosition)"] }
        }
        // Expected values produced by desktop `SQLiteDiscoverySnapshotStore.mixed_rankings` on the same rows.
        let apple = "apple-marketing-tools", index = "podcast-index"
        XCTAssertEqual(try mixed(10), [["1","cn",apple,"1"],["12","cn",index,"1"],["2","cn",apple,"2"],["3","cn",apple,"3"],["10","jp",apple,"1"],
                                       ["7","us",apple,"2"],["8","us",apple,"3"],["14","de",apple,"1"],["13","cn",index,"3"],["4","cn",apple,"4"]])
        XCTAssertEqual(try mixed(30).map { $0[0] }, ["1","12","2","3","10","7","8","14","13","4","5","6","11","9","15"])
        XCTAssertEqual(try mixed(10, "technology"), [["1","cn",apple,"1"],["12","cn",index,"1"],["3","cn",apple,"3"],["6","cn",apple,"6"],
                                                      ["10","jp",apple,"1"],["7","us",apple,"2"],["9","us",apple,"4"],["14","de",apple,"1"]])

        let podcasts = try db.discoveryPodcasts(limit: 5)
        XCTAssertEqual(podcasts.map { fixture[$0.id]! }, [1, 12, 2, 3, 10])
        XCTAssertEqual(podcasts.map(\.rank), [1, 2, 3, 4, 5])
        XCTAssertEqual(podcasts[1].source_provider, index); XCTAssertEqual(podcasts[0].category, "Technology"); XCTAssertEqual(podcasts[0].episode_count, 2)
        // Declared language only: `zh` matches `zh`, `en` matches `en-US`, undeclared (fixture 3) is excluded.
        XCTAssertEqual(try db.discoveryPodcasts(limit: 30, language: "zh").map { fixture[$0.id]! }, [1, 7, 13, 5, 11, 9, 15])
        XCTAssertEqual(try db.discoveryPodcasts(limit: 30, language: "en").map { fixture[$0.id]! }, [12, 2, 10, 8, 14, 4, 6])
        // Popular episodes: one recent item per ranked podcast, then the next round.
        let episodes = try db.discoveryEpisodes(latest: false, limit: 17)
        XCTAssertEqual(episodes.prefix(15).map { fixture[$0.podcast_id]! }, [1, 12, 2, 3, 10, 7, 8, 14, 13, 4, 5, 6, 11, 9, 15])
        XCTAssertEqual(episodes[15].podcast_id, ids[1]); XCTAssertEqual(episodes[16].podcast_id, ids[12])
        XCTAssertEqual(episodes[0].title, "Fixture 1 0"); XCTAssertEqual(episodes[15].title, "Fixture 1 1")
        XCTAssertEqual(episodes[0].processing_status, "CATALOGED"); XCTAssertEqual(episodes[0].podcast_rank, 1)
        XCTAssertEqual(try db.discoveryEpisodes(latest: false, limit: 5, category: "Comedy").map { fixture[$0.podcast_id]! }, [8, 8])
        XCTAssertThrowsError(try db.discoveryEpisodes(latest: false, limit: 0))
    }

    func testForYouRecommendationMatchesDesktop() {
        func episode(_ id: Int, _ podcast: Int, _ category: String?, _ published: String, _ rank: Int?) -> DiscoveryEpisode {
            DiscoveryEpisode(id: id, podcast_id: podcast, title: "E\(id)", published_at: published, description: nil, duration_seconds: nil,
                             podcast_title: "P\(podcast)", podcast_image_url: nil, episode_image_url: nil, category: category, podcast_rank: rank,
                             processing_status: "CATALOGED", source_storefront: nil, source_rank: nil, source_provider: nil, source_score: nil)
        }
        let pool = [episode(101, 1, "Technology", "2026-09-27T08:00:00.000Z", 1), episode(102, 1, "Technology", "2026-09-20T08:00:00.000Z", 1),
            episode(103, 1, "Technology", "2026-08-01T08:00:00.000Z", 1), episode(104, 2, "News", "2026-09-28T01:00:00.000Z", 2),
            episode(105, 2, "News", "2026-09-26T01:00:00.000Z", 2), episode(106, 3, "Business", "2026-06-01T00:00:00.000Z", 3),
            episode(107, 3, "Business", "2026-09-10T00:00:00.000Z", 3), episode(108, 4, nil, "2026-09-25T00:00:00.000Z", nil),
            episode(109, 4, nil, "not a date", nil), episode(110, 5, "Comedy", "2025-09-28T00:00:00.000Z", 9),
            episode(111, 5, "Comedy", "2026-09-28T00:00:00.000Z", 9), episode(112, 6, "technology", "2026-09-01T00:00:00.000Z", 12),
            episode(113, 6, "Technology", "2026-09-02T00:00:00.000Z", 0), episode(101, 1, "Technology", "2026-09-27T08:00:00.000Z", 4)]
        // Expected ids produced by desktop `recommendations.recommend` with the same arguments.
        let result = DiscoveryRecommendations.recommend(pool, affinity: ["technology": 3.5, "news": 1.0], podcastWeights: [1: 4, 3: 7, 5: 0],
                                                        excluded: [105], limit: 9, day: "2026-09-28")
        XCTAssertEqual(result.map(\.id), [101, 102, 107, 111, 106, 112, 104, 108, 113])
        XCTAssertEqual(result.first?.podcast_rank, 4, "a repeated id keeps its last value")
        XCTAssertTrue(DiscoveryRecommendations.recommend(pool, affinity: [:], limit: 0, day: "2026-09-28").isEmpty)
    }

    func testLatestListsOnlyUserProcessedEpisodesWithTheirLocalAudio() async throws {
        let (writer, db) = try database()
        let tone = root.appendingPathComponent("tone.m4a")
        try writeTestTone(seconds: 2, to: tone)
        let imported = try await AudioImportService(databaseURL: writer.url, writer: writer).importAudio(from: tone, title: "本机导入")
        try db.saveFeed(feedURL: "https://remote.invalid/feed", title: "Remote", episodes: [Self.feed("Remote", count: 1).episodes[0]], refreshedAt: 1)
        let remote = try XCTUnwrap(db.query("SELECT id FROM episodes WHERE title='Remote 0'").first?[0].flatMap(Int.init))
        // Read-projection fixture: the rows a completed user-started ASR task publishes (task, immutable raw, segments).
        func transcribe(_ episode: Int, status: String = "COMPLETED") throws {
            let task = UUID().uuidString
            try db.execute("INSERT INTO asr_tasks(id,episode_id,provider_json,provider_revision,source_url,transcript_revision,status,created_at,updated_at) VALUES(?,?,'{}',1,'https://asr.invalid/source',0,?,10,20)",
                           [task, String(episode), status])
            try db.execute("INSERT INTO transcript_assets(episode_id,task_id,revision,raw_json,raw_sha256,language,created_at) VALUES(?,?,1,'{}',?,'zh',20)",
                           [String(episode), task, String(repeating: "a", count: 64)])
            try db.execute("INSERT INTO transcript_segments(episode_id,source_index,start,end,text) VALUES(?,0,0,1,'逐字稿')", [String(episode)])
        }
        XCTAssertTrue(try db.discoveryEpisodes(latest: true, limit: 10).isEmpty, "local audio without a transcript is not Latest")
        try transcribe(remote)
        XCTAssertTrue(try db.discoveryEpisodes(latest: true, limit: 10).isEmpty, "a transcript without local audio is not Latest")
        try transcribe(imported)
        let latest = try db.discoveryEpisodes(latest: true, limit: 10)
        XCTAssertEqual(latest.map(\.id), [imported])
        XCTAssertEqual(latest.first?.processing_status, "SEARCHABLE"); XCTAssertEqual(latest.first?.source_provider, "local_upload")
        XCTAssertEqual(latest.first?.published_at, "", "an undated upload keeps an empty date, never an invented one")
        try FileManager.default.removeItem(at: root.appendingPathComponent("imported-audio"))
        XCTAssertTrue(try db.discoveryEpisodes(latest: true, limit: 10).isEmpty, "a missing file is not listed")
    }

    // MARK: Editorial rules

    func testEditorialCurationFollowsDesktopTopicRules() throws {
        let (_, db) = try database()
        func publish(_ url: String, _ title: String, _ items: [(String, String?, String)]) throws {
            let feed = ParsedFeed(title: title, artworkURL: nil, episodes: items.enumerated().map {
                FeedEpisode(guid: "\(url)-\($0.offset)", title: $0.element.0, audioURL: "https://audio.invalid/\($0.offset).mp3",
                            publishedAt: $0.element.2, description: $0.element.1) }, skippedItems: 0)
            _ = try db.publishPublicCatalog(feedURL: url, feed: feed, source: "apple-top", episodeLimit: 8, now: 1)
        }
        try publish("https://a.invalid/feed", "A", [("OpenClaw 入门", nil, "2026-09-20T00:00:00.000Z"), ("openclaw入门!", nil, "2026-09-19T00:00:00.000Z"),
                                                    ("Weekly", "<p>OpenClaw</p> in description only", "2026-09-26T00:00:00.000Z")])
        try publish("https://b.invalid/feed", "B", [("智能体实践", "OpenClaw 与智能体", "2026-09-18T00:00:00.000Z"), ("openclawed tools", nil, "2026-09-25T00:00:00.000Z"),
                                                    ("OpenClaw 旧闻", nil, "2025-01-01T00:00:00.000Z")])
        let json: [String: Any] = ["topics": [["id": "agents", "name": "AI Agent", "description": "测试", "keywords": ["OpenClaw", "智能体", "openclaw"],
                                               "window_days": 30, "min_episodes": 2, "min_podcasts": 2, "max_per_podcast": 1, "limit": 3, "sort_order": 1]]]
        let config = try DiscoveryTopicCuration.parse(try JSONSerialization.data(withJSONObject: json))
        XCTAssertEqual(config.briefs.first?.keywords, ["openclaw", "智能体"])
        let now = DiscoveryTopicCuration.parseDate("2026-09-28T00:00:00.000Z")!
        let outcome = try DiscoveryTopicCuration.curate(database: db, config: config, now: now, retire: [])
        let titles = { (ids: [Int]) in try ids.map { try db.query("SELECT title FROM episodes WHERE id=?", [String($0)]).first![0]! } }
        XCTAssertEqual(outcome.first?.status, "ready")
        // B's two-keyword title+description outranks A; A's duplicate normalized title and description-only match are excluded.
        XCTAssertEqual(try titles(outcome.first!.episodeIDs), ["智能体实践", "OpenClaw 入门"])
        let collections = try db.discoveryCollections(limit: 10)
        XCTAssertEqual(collections.map(\.id), ["agents"]); XCTAssertEqual(collections.first?.selection_basis, "metadata_topic_editorial_v3")
        XCTAssertEqual(collections.first?.curator_name, "Local editorial rules")
        XCTAssertEqual(try db.discoveryCollection(id: " AGENTS ")?.episode_count, 2)

        // Below threshold unpublishes the automatic collection; a manual one with the same id is preserved.
        try db.execute("DELETE FROM discovery_public_episodes WHERE episode_id IN (SELECT id FROM episodes WHERE title='智能体实践')")
        XCTAssertEqual(try DiscoveryTopicCuration.curate(database: db, config: config, now: now, retire: []).first?.status, "below_threshold")
        XCTAssertTrue(try db.discoveryCollections(limit: 10).isEmpty)
        try db.execute("UPDATE discovery_collections SET selection_basis='manual_editorial_v1',is_published=1 WHERE id='agents'")
        XCTAssertEqual(try DiscoveryTopicCuration.curate(database: db, config: config, now: now, retire: []).first?.status, "manual_preserved")

        let invalid: [String: Any] = ["topics": [["id": "x", "name": "X", "description": "d", "keywords": ["k"], "min_episodes": 2, "min_podcasts": 3, "limit": 3, "max_per_podcast": 1]]]
        XCTAssertThrowsError(try DiscoveryTopicCuration.parse(try JSONSerialization.data(withJSONObject: invalid)))
    }

    func testBundledEditorialConfigIsTheDesktopFile() throws {
        let repository = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let desktop = try Data(contentsOf: repository.appendingPathComponent("config/editorial-topics.json"))
        let bundled = try DiscoveryTopicCuration.bundledConfig()
        XCTAssertEqual(bundled.revision, SHA256.hash(data: desktop).map { String(format: "%02x", $0) }.joined())
        XCTAssertEqual(bundled.briefs, try DiscoveryTopicCuration.parse(desktop).briefs)
    }

    // MARK: Refresh schedule and Home

    func testColdStartPublishesBeforeLaterLookupsAndReconnectRetriesFailedSources() async throws {
        let (writer, db) = try database()
        let http = DiscoveryHTTPFake(), feeds = DiscoveryFeedFake(), clock = Clock(1_800_000_000)
        let service = try DiscoveryService(writer: writer, feeds: feeds, http: http,
            editorial: { try DiscoveryTopicCuration.parse(Data("{\"topics\":[]}".utf8)) }, clock: { clock.now }, pause: { _ in })
        _ = await service.tick() // Initially offline: no fixture responses.
        http.set(Self.chartCN, Self.chart([("111", "A", []), ("222", "B", [])]))
        for (id, title) in [("111", "A"), ("222", "B")] {
            let url = "https://\(id).invalid/feed"
            http.set(Self.lookupURL(id), Self.lookup(id, url, title))
            feeds.set(url, Self.feed(title, count: 4))
        }
        clock.now += 31
        let progress = Box<[(Int, Int, Bool)]>([])
        let results = await service.tick(retryFailures: true) {
            let home = try! await service.home()
            progress.value += [(home.popular_podcasts.count, http.recorded.filter { $0.contains("lookup") }.count, home.refreshing == true)]
        }
        XCTAssertEqual(results.first?.status, "succeeded", "network recovery does not wait 15 minutes")
        XCTAssertTrue(progress.value.contains { $0.0 == 1 && $0.1 == 1 && $0.2 }, "first card is readable before the second lookup")
        XCTAssertTrue(progress.value.contains { $0.0 == 2 && $0.2 }, "completed region is visible during the remaining refresh")
        let home = try await service.home()
        XCTAssertNil(home.refreshing)
        XCTAssertEqual(home.popular_podcasts.count, 2)
        XCTAssertFalse(home.for_you.isEmpty)
        XCTAssertTrue(try db.libraryPodcasts().isEmpty)
        let idle = await service.tick()
        XCTAssertTrue(idle.allSatisfy { $0.status == "not_due" })
    }

    func testLivePublicDiscoveryColdStart() async throws {
        guard ProcessInfo.processInfo.environment["LINTIN_LIVE_DISCOVERY"] == "1" else { throw XCTSkip("Opt-in public metadata network check") }
        let (writer, db) = try database()
        let service = try DiscoveryService(writer: writer)
        let start = Date()
        for region in ["cn", "us"] {
            _ = try await service.syncApple(storefront: region) {
                let home = try! await service.home()
                print("PUBLIC_DISCOVERY_PROGRESS seconds=\(Date().timeIntervalSince(start)) podcasts=\(home.popular_podcasts.count)")
            }
            _ = try await service.curateEditorial()
        }
        let home = try await service.home()
        print("PUBLIC_DISCOVERY_RESULT podcasts=\(home.metadata.public_podcast_count) episodes=\(home.metadata.public_episode_count) collections=\(home.collections.count)")
        XCTAssertFalse(home.popular_podcasts.isEmpty)
        XCTAssertFalse(home.popular_episodes.isEmpty)
        XCTAssertFalse(home.for_you.isEmpty)
        XCTAssertFalse(home.collections.isEmpty)
        XCTAssertTrue(try db.libraryPodcasts().isEmpty)
    }

    func testRefreshTickFollowsDesktopScheduleBackoffAndSingleFlight() async throws {
        let (writer, db) = try database()
        let http = DiscoveryHTTPFake(), feeds = DiscoveryFeedFake()
        http.set(Self.chartCN, Self.chart([("111", "Public A", ["Technology"])]))
        http.set(Self.lookupURL("111"), Self.lookup("111", "https://a.invalid/feed", "Public A"))
        feeds.set("https://a.invalid/feed", Self.feed("Public A", count: 3))
        let clock = Clock(1_800_000_000)
        let revision = Box("v1")
        let service = try DiscoveryService(writer: writer, feeds: feeds, http: http, editorial: {
            try DiscoveryTopicCuration.parse(Data("{\"topics\":[],\"note\":\"\(revision.value)\"}".utf8))
        }, clock: { clock.now }, pause: { _ in })
        let first = await service.tick()
        XCTAssertEqual(first.map(\.source), DiscoveryMix.appleStorefronts.map { "apple:\($0)" } + ["editorial:local"])
        XCTAssertEqual(first.map(\.status), ["succeeded"] + Array(repeating: "failed", count: 6) + ["succeeded"])
        XCTAssertEqual(try db.query("SELECT failures,next_attempt-last_attempt FROM discovery_refresh_state WHERE source_key='apple:us'"), [["1", "900.0"]])
        let idle = await service.tick()
        XCTAssertTrue(idle.allSatisfy { $0.status == "not_due" })
        clock.now += 901
        let retry = await service.tick()
        XCTAssertEqual(retry.filter { $0.status == "failed" }.count, 6); XCTAssertEqual(retry.first?.status, "not_due")
        XCTAssertEqual(try db.query("SELECT failures,next_attempt-last_attempt FROM discovery_refresh_state WHERE source_key='apple:us'"), [["2", "1800.0"]])
        revision.value = "v2"
        let changed = await service.tick()
        XCTAssertEqual(changed.last?.status, "succeeded", "a changed editorial config is due immediately")

        http.delay = 200_000_000
        clock.now += 30_000
        async let running = service.tick()
        try await Task.sleep(nanoseconds: 50_000_000)
        let concurrent = await service.tick()
        XCTAssertEqual(concurrent.map(\.status), ["already_running"])
        _ = await running
    }

    func testHomeAssemblesPublicSectionsAndAuditableMetadata() async throws {
        let (writer, db) = try database()
        let ids = try seedCharts(db)
        try db.execute("UPDATE podcasts SET subscribed=1 WHERE id=?", [String(ids[13]!)])
        let service = try DiscoveryService(writer: writer, feeds: DiscoveryFeedFake(), http: DiscoveryHTTPFake(),
            editorial: { try DiscoveryTopicCuration.parse(Data("{\"topics\":[]}".utf8)) }, clock: { 1_790_000_000 }, pause: { _ in })
        let home = try await service.home()
        XCTAssertEqual(home.popular_podcasts.count, 15); XCTAssertEqual(home.popular_episodes.count, 24); XCTAssertEqual(home.for_you.count, 18)
        XCTAssertTrue(home.collections.isEmpty); XCTAssertTrue(home.latest.isEmpty)
        XCTAssertEqual(home.metadata.ranking_basis["popular_podcasts"], "weighted_provider_scope_interleave_v2")
        XCTAssertEqual(home.metadata.storefronts, ["cn", "jp", "us", "de"])
        XCTAssertEqual(home.metadata.source_snapshots.map { "\($0.storefront):\($0.provider)" },
                       ["cn:apple-marketing-tools", "cn:podcast-index", "jp:apple-marketing-tools", "us:apple-marketing-tools", "de:apple-marketing-tools"])
        XCTAssertEqual(home.metadata.public_podcast_count, 15); XCTAssertEqual(home.metadata.public_episode_count, 30)
        XCTAssertTrue(home.for_you.contains { $0.podcast_id == ids[13]! }, "a followed podcast adds interest")
        let encoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(home)) as! [String: Any]
        XCTAssertEqual(Set(encoded.keys), ["collections", "for_you", "popular_episodes", "popular_podcasts", "latest", "metadata"])
    }

    func testSchema31UpgradeAddsDiscoveryWithoutTouchingExistingRows() throws {
        let (writer, db) = try database()
        try db.saveFeed(feedURL: "https://keep.invalid/feed", title: "Keep", episodes: [Self.feed("Keep", count: 1).episodes[0]], refreshedAt: 1)
        for statement in ["DROP VIEW public_corpus_episodes", "DROP VIEW public_corpus_podcasts", "DROP TABLE discovery_podcast_rankings",
                          "DROP TABLE discovery_snapshot_failures", "DROP TABLE discovery_snapshots", "DROP TABLE discovery_collection_episodes",
                          "DROP TABLE discovery_collections", "DROP TABLE discovery_public_episodes", "DROP TABLE discovery_public_podcasts",
                          "DROP TABLE apple_podcast_resolutions", "DROP TABLE discovery_feed_validators", "DROP TABLE discovery_refresh_state",
                          "ALTER TABLE podcasts DROP COLUMN language", "PRAGMA user_version=31"] { try db.execute(statement) }
        let upgraded = try LibraryDatabase(url: writer.url, writer: writer)
        XCTAssertEqual(try upgraded.query("PRAGMA user_version"), [["47"]])
        XCTAssertEqual(try upgraded.query("SELECT title,language FROM podcasts"), [["Keep", nil]])
        XCTAssertEqual(try upgraded.episodes(state: .all).map(\.title), ["Keep 0"])
        XCTAssertTrue(try upgraded.discoveryCollections(limit: 10).isEmpty)
    }
}

final class Clock: @unchecked Sendable {
    private let lock = NSLock(); private var value: Double
    init(_ value: Double) { self.value = value }
    var now: Double { get { lock.withLock { value } } set { lock.withLock { value = newValue } } }
}
final class Box<T>: @unchecked Sendable {
    private let lock = NSLock(); private var stored: T
    init(_ value: T) { stored = value }
    var value: T { get { lock.withLock { stored } } set { lock.withLock { stored = newValue } } }
}
final class WaitRecorder: @unchecked Sendable {
    private let lock = NSLock(); private var stored: [Double] = []
    func record(_ value: Double) { lock.withLock { stored.append(value) } }
    var values: [Double] { lock.withLock { stored } }
}
