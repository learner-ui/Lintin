import Foundation
import XCTest
@testable import LintinCore

final class CatalogHistoryTests: XCTestCase {
    final class Client: FeedFetching {
        var count = 0
        var fail = false
        var feed: ParsedFeed
        init(_ rows: [FeedEpisode]) { feed = .init(title: "Archive", artworkURL: nil, episodes: rows, skippedItems: 0) }
        func fetch(url: String, etag: String?, lastModified: String?) async throws -> FeedResponse {
            count += 1
            if fail { throw FeedError.http(503) }
            XCTAssertNil(etag); XCTAssertNil(lastModified)
            return .modified(feed, etag: nil, lastModified: nil)
        }
    }
    func row(_ index: Int, guid: String? = nil) -> FeedEpisode {
        .init(guid: guid ?? "item-\(index)", title: "Episode \(index)", audioURL: "https://example.test/\(index).mp3", duration: 600,
              publishedAt: ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: 1_700_000_000 + Double(index) * 86400)))
    }
    func testRemoteHistoryPersistsTwentyRowBatchesAndReplaysWithoutLibraryPollution() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appendingPathComponent("test.sqlite3")
        let db = try LibraryDatabase(url: url)
        let id = try db.saveFeed(feedURL: "https://example.test/feed", title: "Archive", episodes: (45..<50).map { row($0) }, etag: "saved", refreshedAt: 1)
        let client = Client((0..<50).map { row($0) } + [row(49, guid: "alias")])
        let service = try FeedRefreshService(databaseURL: url, client: client)
        let initial = try await service.catalogHistoryStatus(id: id)
        XCTAssertTrue(initial.has_more); XCTAssertEqual(client.count, 0)
        let key = UUID().uuidString
        let first = try await service.loadCatalogHistory(id: id, requestKey: key)
        XCTAssertEqual(first.added, 20); XCTAssertTrue(first.has_more)
        let replay = try await service.loadCatalogHistory(id: id, requestKey: key)
        XCTAssertEqual(replay, first); XCTAssertEqual(client.count, 1)
        let reopened = try FeedRefreshService(databaseURL: url, client: client)
        let second = try await reopened.loadCatalogHistory(id: id, requestKey: UUID().uuidString)
        let last = try await reopened.loadCatalogHistory(id: id, requestKey: UUID().uuidString)
        XCTAssertEqual(second.added, 20); XCTAssertEqual(last.added, 5); XCTAssertFalse(last.has_more)
        XCTAssertEqual(client.count, 1)
        XCTAssertEqual(try db.podcast(id: id).episode_count, 50)
        XCTAssertEqual(try db.podcast(id: id).library_episode_count, 5)
        XCTAssertEqual(try db.subscriptions().first?.etag, "saved")
        XCTAssertEqual(try db.query("PRAGMA integrity_check"), [["ok"]])
    }
    func testFailedRemoteReadRemainsRetryableAndDoesNotCacheExhaustion() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appendingPathComponent("test.sqlite3")
        let db = try LibraryDatabase(url: url)
        let id = try db.saveFeed(feedURL: "https://example.test/feed", title: "Archive", episodes: [row(4)], refreshedAt: 1)
        let client = Client((0..<5).map { row($0) }); client.fail = true
        let service = try FeedRefreshService(databaseURL: url, client: client)
        let key = UUID().uuidString
        do { _ = try await service.loadCatalogHistory(id: id, requestKey: key); XCTFail("Expected failure") } catch FeedError.http(503) {}
        let state = try await service.catalogHistoryStatus(id: id)
        XCTAssertTrue(state.has_more)
        client.fail = false
        let result = try await service.loadCatalogHistory(id: id, requestKey: key)
        XCTAssertEqual(result.added, 4)
    }
    func testCrossSourceNeedsThreeUniqueTitleDateDurationAnchors() {
        let known = (3..<6).map { row($0) }
        let source = ParsedFeed(title: "Archive", artworkURL: nil, episodes: (0..<6).map { row($0, guid: "rss-\($0)") }, skippedItems: 0)
        XCTAssertTrue(CatalogHistoryIdentity.verifies(title: "Archive", known: known, source: source))
        XCTAssertFalse(CatalogHistoryIdentity.verifies(title: "Another", known: known, source: source))
        XCTAssertFalse(CatalogHistoryIdentity.verifies(title: "Archive", known: Array(known.prefix(2)), source: source))
        XCTAssertEqual(CatalogHistoryIdentity.older(source.episodes, known: known).map(\.title), ["Episode 2", "Episode 1", "Episode 0"])
    }
}
