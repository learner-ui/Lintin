import XCTest
@testable import LintinCore

private actor ImportFeedClient: FeedFetching {
    var requests = 0
    var responses: [Result<FeedResponse, Error>]
    init(_ responses: [Result<FeedResponse, Error>]) { self.responses = responses }
    func fetch(url: String, etag: String?, lastModified: String?) async throws -> FeedResponse {
        XCTAssertNil(etag); XCTAssertNil(lastModified)
        requests += 1
        return try responses.removeFirst().get()
    }
}

final class FeedImportTests: XCTestCase {
    private var directory: URL!
    private var url: URL { directory.appendingPathComponent("library.sqlite") }
    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: directory) }
    private func request(_ visibility: String = "private", id: String = UUID().uuidString, limit: Int = 2) throws -> FeedImportRequest {
        try FeedImportRequest(requestID: id, url: "https://example.com/feed", limit: limit, visibility: visibility, confirmed: true)
    }
    private func feed() -> ParsedFeed {
        ParsedFeed(title: "Feed", artworkURL: nil, episodes: [
            .init(guid: "old", title: "Old", audioURL: "https://example.com/old.mp3", publishedAt: "2020-01-01T00:00:00Z"),
            .init(guid: "undated", title: "No date", audioURL: "https://example.com/undated.mp3"),
            .init(guid: "new", title: "New", audioURL: "https://example.com/new.mp3", publishedAt: "2026-01-01T00:00:00Z")
        ], skippedItems: 0)
    }

    func testPrivateImportLimitsNewestFirstWithoutFollowingOrPublicMembership() async throws {
        let client = ImportFeedClient([.success(.modified(feed(), etag: "partial", lastModified: "date"))])
        let service = try FeedRefreshService(databaseURL: url, client: client)
        let intent = try request()
        let result = try await service.importFeed(intent)
        let db = try LibraryDatabase(url: url)
        XCTAssertEqual(try db.episodes(state: .imports).map(\.title), ["New", "Old"])
        XCTAssertEqual(result.episodeIDs, try db.episodes(state: .imports).map(\.id))
        XCTAssertFalse(try XCTUnwrap(db.subscriptions().first).subscribed)
        XCTAssertNil(try db.subscriptions().first?.etag)
        XCTAssertTrue(try db.episodes(state: .inbox).isEmpty)
        XCTAssertEqual(try db.query("SELECT count(*) FROM public_feed_episodes"), [["0"]])
        // Reopen and replay: no second network fetch, metadata update or membership resurrection.
        let removed = try XCTUnwrap(result.episodeIDs.first)
        _ = try db.setLibraryState(episodeID: removed, field: .inLibrary, value: false, expectedRevision: 0)
        let reopened = try FeedRefreshService(databaseURL: url, client: client)
        let replay = try await reopened.importFeed(intent)
        XCTAssertEqual(replay, result)
        let count = await client.requests
        XCTAssertEqual(count, 1)
        XCTAssertFalse(try db.libraryUserState(episodeID: removed).inLibrary)
    }

    func testPublicImportOnlyMarksSelectedEpisodesAndPreservesUserState() throws {
        let db = try LibraryDatabase(url: url)
        try db.saveFeed(feedURL: "https://example.com/feed", title: "Existing", episodes: feed().episodes,
                        refreshedAt: 1, subscribe: true)
        let first = try db.publishFeedImport(request("public", limit: 1), feed: feed(), now: 2)
        let id = try XCTUnwrap(first.episodeIDs.first)
        try db.savePlayback(episodeID: id, position: 42, updatedAt: 2)
        _ = try db.setLibraryState(episodeID: id, field: .starred, value: true, expectedRevision: 0)
        _ = try db.selectQueueEpisode(id)
        let queue = try db.playbackQueue()
        let before = try db.episodes()
        _ = try db.publishFeedImport(request("private", limit: 1), feed: feed(), now: 3)
        XCTAssertEqual(try db.episodes(), before)
        XCTAssertEqual(try db.playbackQueue(), queue)
        XCTAssertEqual(try db.query("SELECT episode_id FROM public_feed_episodes"), [[String(id)]])
        XCTAssertEqual(try db.episodes(state: .imports).count, 1)
        XCTAssertTrue(try XCTUnwrap(db.subscriptions().first).subscribed)
    }

    func testFailedFetchCanRetrySameIntentAfterReopenWithoutPartialImport() async throws {
        let client = ImportFeedClient([.failure(FeedError.http(503)), .success(.modified(feed(), etag: nil, lastModified: nil))])
        let intent = try request()
        let service = try FeedRefreshService(databaseURL: url, client: client)
        do { _ = try await service.importFeed(intent); XCTFail("503 accepted") } catch FeedError.http(503) {}
        let db = try LibraryDatabase(url: url)
        XCTAssertTrue(try db.episodes().isEmpty)
        XCTAssertEqual(try db.query("SELECT completed_at FROM feed_import_requests"), [[nil]])
        let reopened = try FeedRefreshService(databaseURL: url, client: client)
        _ = try await reopened.importFeed(intent)
        XCTAssertEqual(try db.episodes(state: .imports).count, 2)
        XCTAssertEqual(try db.query("SELECT count(*) FROM feed_import_requests"), [["1"]])
    }

    func testInvalidIntentAndReboundRequestAreRejected() throws {
        for (address, limit, visibility, confirmed) in [
            ("https://example.com/feed", 2, "private", false),
            ("file:///tmp/feed", 2, "private", true),
            ("https://secret:key@example.com/feed", 2, "private", true),
            ("https://example.com/feed", 0, "private", true),
            ("https://example.com/feed", 101, "private", true),
            ("https://example.com/feed", 2, "unknown", true)
        ] {
            XCTAssertThrowsError(try FeedImportRequest(requestID: UUID().uuidString, url: address,
                                                      limit: limit, visibility: visibility, confirmed: confirmed))
        }
        XCTAssertThrowsError(try request(id: "invalid"))
        let db = try LibraryDatabase(url: url)
        let intent = try request()
        XCTAssertNil(try db.prepareFeedImport(intent))
        for other in [try request("public", id: intent.requestID), try request(id: intent.requestID, limit: 1),
                      try FeedImportRequest(requestID: intent.requestID, url: "https://example.com/other",
                                            limit: 2, visibility: "private", confirmed: true)] {
            XCTAssertThrowsError(try db.prepareFeedImport(other)) { error in
                guard case FeedImportError.requestConflict = error else { return XCTFail("Wrong error: \(error)") }
            }
        }
        XCTAssertTrue(try db.episodes().isEmpty)
        XCTAssertEqual(try db.query("SELECT count(*) FROM feed_import_requests"), [["1"]])
    }

    func testPublicationFailureRollsBackMetadataAndMembershipThenRetries() throws {
        let db = try LibraryDatabase(url: url)
        let intent = try request("public")
        _ = try db.prepareFeedImport(intent)
        // Fail after catalog and import provenance have been written inside the same transaction.
        try db.execute("CREATE TRIGGER reject_public BEFORE INSERT ON public_feed_episodes BEGIN SELECT RAISE(ABORT,'fixture'); END")
        XCTAssertThrowsError(try db.publishFeedImport(intent, feed: feed(), now: 1))
        XCTAssertTrue(try db.subscriptions().isEmpty)
        XCTAssertTrue(try db.episodes().isEmpty)
        XCTAssertTrue(try db.query("SELECT * FROM feed_import_episodes").isEmpty)
        XCTAssertEqual(try db.query("SELECT completed_at FROM feed_import_requests"), [[nil]])
        try db.execute("DROP TRIGGER reject_public")
        let saved = try db.publishFeedImport(intent, feed: feed(), now: 2)
        XCTAssertEqual(saved.episodeIDs.count, 2)
        XCTAssertEqual(try db.query("SELECT count(*) FROM public_feed_episodes"), [["2"]])
        let empty = ParsedFeed(title: "Empty", artworkURL: nil, episodes: [], skippedItems: 0)
        XCTAssertThrowsError(try db.publishFeedImport(request(), feed: empty, now: 3))
        XCTAssertEqual(try db.episodes().count, 2)
    }
}
