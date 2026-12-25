import XCTest
@testable import LintinCore

private actor ScriptedFeed: FeedFetching {
    var requests: [(String?, String?)] = []
    var responses: [Result<FeedResponse, Error>]
    init(_ responses: [Result<FeedResponse, Error>]) { self.responses = responses }
    func fetch(url: String, etag: String?, lastModified: String?) async throws -> FeedResponse {
        requests.append((etag, lastModified))
        return try responses.removeFirst().get()
    }
}

private actor SuspendedFeed: FeedFetching {
    private var pending: CheckedContinuation<FeedResponse, Never>?
    private var waiter: CheckedContinuation<Void, Never>?
    func fetch(url: String, etag: String?, lastModified: String?) async throws -> FeedResponse {
        await withCheckedContinuation { continuation in
            pending = continuation
            waiter?.resume(); waiter = nil
        }
    }
    func waitUntilStarted() async {
        if pending != nil { return }
        await withCheckedContinuation { waiter = $0 }
    }
    func finish(_ response: FeedResponse) { pending?.resume(returning: response); pending = nil }
}

final class FeedRefreshTests: XCTestCase {
    func testDuplicateRefreshIsRejectedAndCancelledResponseCannotWrite() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let client = SuspendedFeed()
        let service = try FeedRefreshService(databaseURL: directory.appendingPathComponent("library.db"), client: client)
        let task = Task { try await service.refresh(url: "https://example.com/feed", subscribe: true) }
        await client.waitUntilStarted()
        do { _ = try await service.refresh(url: "https://example.com/feed"); XCTFail("Duplicate accepted") }
        catch FeedRefreshError.alreadyRunning {} catch { XCTFail("Unexpected \(error)") }
        task.cancel()
        let feed = try RSSParser.parse(Data("<rss><channel><title>Feed</title></channel></rss>".utf8), baseURL: URL(string: "https://example.com/feed")!)
        await client.finish(.modified(feed, etag: nil, lastModified: nil))
        do { _ = try await task.value; XCTFail("Cancelled response accepted") }
        catch is CancellationError {} catch { XCTFail("Unexpected \(error)") }
        let rows = try await service.subscriptions()
        XCTAssertTrue(rows.isEmpty)
        // A cancelled request releases its gate, so a later retry can actually fetch.
        let retry = Task { try await service.refresh(url: "https://example.com/feed", subscribe: true) }
        await client.waitUntilStarted()
        await client.finish(.modified(feed, etag: nil, lastModified: nil))
        _ = try await retry.value
        let retriedRows = try await service.subscriptions()
        XCTAssertEqual(retriedRows.count, 1)
    }

    func test200Then304ThenFailurePreservesPersistedFeed() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let feed = try RSSParser.parse(Data("<rss><channel><title>Feed</title><item><title>Episode</title><guid>a</guid><enclosure url='https://example.com/a.mp3'/></item></channel></rss>".utf8), baseURL: URL(string: "https://example.com/feed")!)
        let client = ScriptedFeed([.success(.modified(feed, etag: "v1", lastModified: "date")),
                                   .success(.notModified), .failure(FeedError.http(503))])
        let service = try FeedRefreshService(databaseURL: directory.appendingPathComponent("library.db"), client: client)
        let first = try await service.refresh(url: "https://example.com/feed", subscribe: true)
        XCTAssertEqual(first.receivedEpisodes, 1)
        let second = try await service.refresh(url: "https://example.com/feed")
        XCTAssertEqual(first.podcastID, second.podcastID)
        XCTAssertTrue(second.notModified)
        do { _ = try await service.refresh(url: "https://example.com/feed"); XCTFail("503 accepted") }
        catch FeedError.http(503) {} catch { XCTFail("Unexpected \(error)") }
        let episodes = try await service.episodes()
        let subscriptions = try await service.subscriptions()
        let requests = await client.requests
        XCTAssertEqual(episodes.count, 1)
        XCTAssertEqual(subscriptions.first?.etag, "v1")
        XCTAssertEqual(subscriptions.first?.subscribed, true)
        XCTAssertNil(requests[0].0)
        XCTAssertEqual(requests[1].0, "v1")
        XCTAssertEqual(requests[1].1, "date")
    }

    /// Desktop `refresh-library` on the device: followed feeds only, due ones only, conditional validators, one at a time.
    func testSubscriptionPassRefreshesDueFollowedFeedsWithTheirValidators() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        func feed(_ items: [String]) throws -> ParsedFeed {
            let body = items.map { "<item><title>\($0)</title><guid>\($0)</guid><pubDate>Mon, 01 Sep 2026 00:00:00 GMT</pubDate><enclosure url='https://example.com/\($0).mp3'/></item>" }.joined()
            return try RSSParser.parse(Data("<rss><channel><title>Feed</title>\(body)</channel></rss>".utf8), baseURL: URL(string: "https://example.com/feed")!)
        }
        let client = ScriptedFeed([
            .success(.modified(try feed(["a1"]), etag: "A1", lastModified: nil)),   // follow A
            .success(.modified(try feed(["b1"]), etag: "B1", lastModified: nil)),   // follow B
            .success(.modified(try feed(["c1"]), etag: "C1", lastModified: nil)),   // catalog C (not followed)
            .success(.notModified),                                                  // pass 1: A unchanged
            .success(.modified(try feed(["b1", "b2"]), etag: "B2", lastModified: nil)), // pass 1: B has a new item
            .failure(FeedError.unexpectedNotModified),                               // pass 3: A fails
            .success(.notModified),                                                  // pass 3: B unchanged
        ])
        let service = try FeedRefreshService(databaseURL: directory.appendingPathComponent("library.db"), client: client)
        _ = try await service.refresh(url: "https://example.com/a", subscribe: true)
        _ = try await service.refresh(url: "https://example.com/b", subscribe: true)
        _ = try await service.refresh(url: "https://example.com/c")
        let first = await service.refreshSubscriptions(refreshedBefore: Date().timeIntervalSince1970 + 60)
        XCTAssertEqual(first, .init(checked: 2, changed: 1, failed: 0))
        let requests = await client.requests
        XCTAssertEqual(requests.suffix(2).map(\.0), ["A1", "B1"], "each feed sends its own validator")
        let library = try await service.episodes().map(\.title)
        XCTAssertTrue(library.contains("b2"), "a new item of a followed podcast joins the library")
        XCTAssertFalse(library.contains("c1"), "a catalog podcast is never refreshed into the library")
        let none = await service.refreshSubscriptions(refreshedBefore: 0)
        XCTAssertEqual(none, .init(checked: 0, changed: 0, failed: 0), "nothing is due")
        let forced = await service.refreshSubscriptions(refreshedBefore: nil)
        XCTAssertEqual(forced, .init(checked: 2, changed: 0, failed: 1), "a failing feed is counted and the pass continues")
    }
}
