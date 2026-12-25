import XCTest
@testable import LintinCore

private actor HeldImportFeed: FeedFetching {
    private var pending: CheckedContinuation<FeedResponse, Never>?
    private var waiting: CheckedContinuation<Void, Never>?
    func fetch(url: String, etag: String?, lastModified: String?) async throws -> FeedResponse {
        await withCheckedContinuation { pending = $0; waiting?.resume(); waiting = nil }
    }
    func started() async {
        if pending == nil { await withCheckedContinuation { waiting = $0 } }
    }
    func finish(_ feed: ParsedFeed) { pending?.resume(returning: .modified(feed, etag: nil, lastModified: nil)); pending = nil }
}

final class FeedImportCancellationTests: XCTestCase {
    func testImportAndRefreshShareGateAndCancelledImportCannotPublish() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("library.sqlite")
        let client = HeldImportFeed()
        let service = try FeedRefreshService(databaseURL: url, client: client)
        let intent = try FeedImportRequest(requestID: UUID().uuidString, url: "https://example.com/feed",
                                           limit: 20, visibility: "public", confirmed: true)
        let task = Task { try await service.importFeed(intent) }
        await client.started()
        do { _ = try await service.refresh(url: intent.url); XCTFail("Concurrent refresh accepted") }
        catch FeedRefreshError.alreadyRunning {}
        do { _ = try await service.importFeed(intent); XCTFail("Concurrent import accepted") }
        catch FeedRefreshError.alreadyRunning {}
        task.cancel()
        let feed = ParsedFeed(title: "Feed", artworkURL: nil,
                              episodes: [.init(guid: "one", title: "One", audioURL: "https://example.com/one.mp3")], skippedItems: 0)
        await client.finish(feed)
        do { _ = try await task.value; XCTFail("Cancelled import published") } catch is CancellationError {}
        let db = try LibraryDatabase(url: url)
        XCTAssertTrue(try db.episodes().isEmpty)
        XCTAssertTrue(try db.query("SELECT * FROM public_feed_episodes").isEmpty)
        let retry = Task { try await service.importFeed(intent) }
        await client.started(); await client.finish(feed)
        let result = try await retry.value
        XCTAssertEqual(result.episodeIDs.count, 1)
        XCTAssertEqual(try db.episodes(state: .imports).count, 1)
    }
}
