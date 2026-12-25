import Foundation
import XCTest
@testable import LintinCore

final class YouTubeHistoryTests: XCTestCase {
    static let channel = "UCAuUUnT6oDeKwE6v1NGQxug"
    static func id(_ n: Int) -> String { String(format: "video%06d", n) }
    static func item(_ n: Int) -> [String: Any] {
        ["richItemRenderer": ["content": ["videoRenderer": ["videoId": id(n), "title": ["runs": [["text": "Video \(n)"]]]]]]]
    }
    static func items(_ numbers: [Int], token: String?) -> [[String: Any]] {
        numbers.map(item) + (token.map { [["continuationItemRenderer": ["continuationEndpoint": ["continuationCommand": ["token": $0]]]]] } ?? [])
    }
    static func html(_ numbers: [Int], token: String?) throws -> Data {
        let root: [String: Any] = ["contents": ["twoColumnBrowseResultsRenderer": ["tabs": [["tabRenderer": ["selected": true,
            "endpoint": ["commandMetadata": ["webCommandMetadata": ["url": "/@test/videos"]]],
            "content": ["richGridRenderer": ["contents": items(numbers, token: token)]]]]]]]]
        let json = String(decoding: try JSONSerialization.data(withJSONObject: root), as: UTF8.self)
        return Data("<meta property=\"og:title\" content=\"Test\"><script>\"externalId\":\"\(channel)\";\"INNERTUBE_CLIENT_VERSION\":\"test-version\";var ytInitialData = \(json);</script>".utf8)
    }
    static func watch(_ n: Int, channel: String = channel, date: String? = nil) throws -> Data {
        let date = date ?? ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: 1_600_000_000 + Double(n) * 86400))
        let root: [String: Any] = ["videoDetails": ["videoId": id(n), "channelId": channel, "title": "Video \(n)", "lengthSeconds": "600", "shortDescription": "Quoted \"text\" and brace }"], "microformat": ["playerMicroformatRenderer": ["publishDate": date]]]
        return Data(("var ytInitialPlayerResponse = " + String(decoding: try JSONSerialization.data(withJSONObject: root), as: UTF8.self) + ";").utf8)
    }
    final class Client: FeedFetching {
        var calls = 0, watches = 0, fail = false, repeatToken = false
        func fetch(url: String, etag: String?, lastModified: String?) async throws -> FeedResponse { throw FeedError.invalidFeed }
        func page(url: String) async throws -> (data: Data, finalURL: String) {
            if url.hasSuffix("/videos") { return (try html(Array((35..<65).reversed()), token: "page2"), url) }
            watches += 1
            let n = Int(String(url.suffix(6)))!
            return (try watch(n), url)
        }
        func youtubeHistory(continuation: String, clientVersion: String) async throws -> Data {
            calls += 1
            if fail { throw FeedError.http(503) }
            let rows = continuation == "page2" ? Array((5..<35).reversed()) : Array((0..<5).reversed())
            let next = repeatToken ? continuation : continuation == "page2" ? "page3" : nil
            return try JSONSerialization.data(withJSONObject: ["onResponseReceivedActions": [["appendContinuationItemsAction": ["continuationItems": items(rows, token: next)]]]])
        }
    }
    func testPublicPageFixturesAndRendererVariants() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "YouTubeHistory", withExtension: "json"))
        let fixture = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
        let initial = try YouTubeHistoryPage.initial(Data((fixture["initialHTML"] as! String).utf8), expectedChannel: Self.channel)
        XCTAssertEqual(initial.videos.map(\.id).first, "RCNO3k4QL5M")
        XCTAssertEqual(initial.continuation, "fixture-page-2")
        let next = try YouTubeHistoryPage.continuation(JSONSerialization.data(withJSONObject: fixture["continuation"]!))
        XCTAssertEqual(next.0.count, 2); XCTAssertNil(next.1)
        let episode = try YouTubeHistoryPage.episode(Data((fixture["watchHTML"] as! String).utf8), video: initial.videos[0], channelID: Self.channel)
        XCTAssertEqual(episode.publishedAt, "2026-10-05T15:00:04.000Z")
        XCTAssertEqual(episode.duration, 889)
        XCTAssertEqual(try YouTubeHistoryPage.initial(Self.html([2, 2, 1], token: nil), expectedChannel: Self.channel).videos.count, 2)
    }
    func testMalformedAndWrongIdentityNeverMeanExhausted() throws {
        XCTAssertThrowsError(try YouTubeHistoryPage.initial(Self.html([1], token: nil), expectedChannel: "UCxxxxxxxxxxxxxxxxxxxxxx"))
        for json in ["{}", "{\"error\":{}}", "{\"onResponseReceivedActions\":[{\"appendContinuationItemsAction\":{\"continuationItems\":[{\"unknownRenderer\":{}}]}}]}"] {
            XCTAssertThrowsError(try YouTubeHistoryPage.continuation(Data(json.utf8)))
        }
        let video = YouTubeHistoryVideo(id: Self.id(1), title: "Test")
        XCTAssertThrowsError(try YouTubeHistoryPage.episode(Self.watch(2), video: video, channelID: Self.channel))
        XCTAssertThrowsError(try YouTubeHistoryPage.episode(Self.watch(1, channel: "other"), video: video, channelID: Self.channel))
        XCTAssertThrowsError(try YouTubeHistoryPage.episode(Self.watch(1, date: "two weeks ago"), video: video, channelID: Self.channel))
        XCTAssertEqual(try YouTubeHistoryPage.episode(Self.watch(1, date: "2020-01-02"), video: video, channelID: Self.channel).publishedAt, "2020-01-02T00:00:00.000Z")
    }
    func testPagingBeyondFeedRestartReplayRetryAndOldLimitedUpgrade() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appendingPathComponent("test.sqlite3"), client = Client()
        let db = try LibraryDatabase(url: url)
        let known = try (50..<65).map { try YouTubeHistoryPage.episode(Self.watch($0), video: .init(id: Self.id($0), title: "Video"), channelID: Self.channel) }
        let id = try db.saveFeed(feedURL: YouTubeMedia.channelPrefix + Self.channel, title: "Test", episodes: known, etag: "saved", refreshedAt: 1)
        var old = CatalogHistoryState(); old.status = "limited"; old.terminal = "limited"
        _ = try db.publishCatalogHistory(id, key: UUID().uuidString, state: old)
        let service = try FeedRefreshService(databaseURL: url, client: client)
        let status = try await service.catalogHistoryStatus(id: id)
        XCTAssertTrue(status.has_more); XCTAssertEqual(client.calls, 0)
        let key = UUID().uuidString
        client.fail = true
        do { _ = try await service.loadCatalogHistory(id: id, requestKey: key); XCTFail("Expected failure") } catch FeedError.http(503) {}
        XCTAssertNil(try db.catalogHistoryReplay(id, key: key)); XCTAssertEqual(try db.podcast(id: id).episode_count, 15)
        client.fail = false
        let first = try await service.loadCatalogHistory(id: id, requestKey: key)
        XCTAssertEqual(first.added, 20); XCTAssertTrue(first.has_more)
        let count = client.calls, watches = client.watches
        let replay = try await service.loadCatalogHistory(id: id, requestKey: key)
        XCTAssertEqual(first, replay); XCTAssertEqual(client.calls, count); XCTAssertEqual(client.watches, watches)
        let reopened = try FeedRefreshService(databaseURL: url, client: client)
        let second = try await reopened.loadCatalogHistory(id: id, requestKey: UUID().uuidString)
        let third = try await reopened.loadCatalogHistory(id: id, requestKey: UUID().uuidString)
        XCTAssertEqual(second.added, 20); XCTAssertEqual(third.added, 10); XCTAssertFalse(third.has_more)
        XCTAssertEqual(try db.podcast(id: id).episode_count, 65)
        XCTAssertEqual(try db.podcast(id: id).library_episode_count, 15)
        XCTAssertEqual(try db.subscriptions().first?.etag, "saved")
        XCTAssertEqual(try db.query("PRAGMA integrity_check"), [["ok"]])
    }
    func testRepeatedTokenFailsWithoutPublishingCursor() async throws {
        let client = Client(); client.repeatToken = true
        var state = CatalogHistoryState()
        state.youtube = .init(channelID: Self.channel, clientVersion: "v", continuation: "page2", videos: [])
        do { _ = try await YouTubeHistorySource.load(.channel(Self.channel), state: state, known: [], client: client); XCTFail("Expected failure") }
        catch { XCTAssertEqual(client.calls, 1) }
    }

    func testAlreadyKnownPagesAreScannedWithoutVideoRequests() async throws {
        let client = Client()
        let known = (0..<65).map { FeedEpisode(guid: "youtube:" + Self.id($0), title: "Known") }
        let result = try await YouTubeHistorySource.load(.channel(Self.channel), state: .init(), known: known, client: client)
        XCTAssertTrue(result.pending.isEmpty); XCTAssertEqual(result.terminal, "exhausted")
        XCTAssertEqual(client.calls, 2); XCTAssertEqual(client.watches, 0)
    }

    func testCancelledHistoryCannotSaveRowsOrReceipt() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appendingPathComponent("test.sqlite3"), db = try LibraryDatabase(url: url)
        let id = try db.saveFeed(feedURL: YouTubeMedia.channelPrefix + Self.channel, title: "Test", episodes: [], refreshedAt: 1)
        let held = HeldYouTubePage(), service = try FeedRefreshService(databaseURL: url, client: held)
        let key = UUID().uuidString
        let task = Task { try await service.loadCatalogHistory(id: id, requestKey: key) }
        await held.started(); task.cancel(); await held.finish(try Self.html([1], token: nil))
        do { _ = try await task.value; XCTFail("Cancelled request published") } catch is CancellationError {}
        XCTAssertEqual(try db.podcast(id: id).episode_count, 0)
        XCTAssertNil(try db.catalogHistoryReplay(id, key: key))
    }

    func testLivePublicMetadataPaging() async throws {
        guard ProcessInfo.processInfo.environment["LINTIN_YOUTUBE_LIVE"] == "1" else { throw XCTSkip("Explicit public metadata probe only") }
        let first = try await YouTubeHistorySource.load(.channel(Self.channel), state: .init(), known: [], client: FeedClient())
        XCTAssertEqual(first.pending.count, 20); XCTAssertEqual(first.terminal, "more")
        var state = first; state.pending = []
        let second = try await YouTubeHistorySource.load(.channel(Self.channel), state: state, known: first.pending, client: FeedClient())
        XCTAssertEqual(second.pending.count, 20); XCTAssertFalse(second.youtube!.visited.isEmpty)
        XCTAssertEqual(Set((first.pending + second.pending).map(\.guid)).count, 40)
    }
}

private actor HeldYouTubePage: FeedFetching {
    var pending: CheckedContinuation<Data, Never>?
    var waiting: CheckedContinuation<Void, Never>?
    func fetch(url: String, etag: String?, lastModified: String?) async throws -> FeedResponse { throw FeedError.invalidFeed }
    func page(url: String) async throws -> (data: Data, finalURL: String) {
        let data = await withCheckedContinuation { pending = $0; waiting?.resume(); waiting = nil }
        return (data, url)
    }
    func started() async { if pending == nil { await withCheckedContinuation { waiting = $0 } } }
    func finish(_ data: Data) { pending?.resume(returning: data); pending = nil }
}
