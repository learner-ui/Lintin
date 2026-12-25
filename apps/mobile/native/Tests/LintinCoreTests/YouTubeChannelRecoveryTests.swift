import Foundation
import XCTest
@testable import LintinCore

final class YouTubeChannelRecoveryTests: XCTestCase {
    func testSparseSearchSeedsFillNewerHolesWithBoundedConcurrencyAndRetry() async throws {
        let client = RecoveryChannelClient()
        let known = [1, 29].map { FeedEpisode(guid: "youtube:" + YouTubeHistoryTests.id($0), title: "Known", publishedAt: "2020-01-01T00:00:00Z") }
        let first = try await YouTubeHistorySource.load(.channel(YouTubeHistoryTests.channel), state: .init(), known: known, client: client)
        XCTAssertEqual(first.pending.count, 19)
        XCTAssertTrue(first.pending.contains { $0.guid == "youtube:" + YouTubeHistoryTests.id(28) })
        XCTAssertEqual(first.youtube?.videos.first?.id, YouTubeHistoryTests.id(25))
        let maximum = await client.maximum
        XCTAssertEqual(maximum, 4)
        var state = first; state.pending = []
        await client.allowFailedVideo()
        let second = try await YouTubeHistorySource.load(.channel(YouTubeHistoryTests.channel), state: state, known: known + first.pending, client: client)
        XCTAssertEqual(second.pending.count, 9)
        XCTAssertEqual(second.terminal, "exhausted")
        XCTAssertEqual(Set((first.pending + second.pending).map(\.guid)).count, 28)
    }

    func testChannelMetadataAndSparseRowsArePersistedWithoutFollowing() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appendingPathComponent("test.sqlite3"), db = try LibraryDatabase(url: url)
        let id = try db.saveFeed(feedURL: YouTubeMedia.channelPrefix + YouTubeHistoryTests.channel,
            title: "Search title", episodes: [.init(guid: "youtube:" + YouTubeHistoryTests.id(1), title: "Old seed", publishedAt: "2020-01-01T00:00:00Z")],
            refreshedAt: 1, subscribe: false, joinLibrary: false)
        let client = RecoveryChannelClient(), service = try FeedRefreshService(databaseURL: url, client: client)
        let result = try await service.loadCatalogHistory(id: id, requestKey: UUID().uuidString)
        XCTAssertEqual(result.added, 19)
        XCTAssertEqual(try db.podcast(id: id).author, "Test")
        XCTAssertEqual(try db.podcast(id: id).image_url, "https://example.test/avatar.jpg")
        XCTAssertEqual(try db.podcast(id: id).episode_count, 20)
        XCTAssertEqual(try db.podcast(id: id).library_episode_count, 0)
    }

    func testRefreshFallsBackWhenAtomFeedIsUnavailable() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let client = RecoveryChannelClient()
        await client.allowFailedVideo()
        let service = try FeedRefreshService(databaseURL: folder.appendingPathComponent("test.sqlite3"), client: client)
        let result = try await service.refresh(url: YouTubeMedia.channelPrefix + YouTubeHistoryTests.channel)
        XCTAssertEqual(result.receivedEpisodes, 15)
        let podcast = try await service.podcast(id: result.podcastID)
        XCTAssertEqual(podcast.image_url, "https://example.test/avatar.jpg")
        XCTAssertEqual(podcast.author, "Test")
    }

    func testLiveLexChannelAndContinuation() async throws {
        guard ProcessInfo.processInfo.environment["LINTIN_LEX_CHANNEL_LIVE"] == "1" else { throw XCTSkip("Explicit public metadata verification") }
        let started = Date(), channel = "UCSHZKyawb77ixDdsGog4iWA"
        let first = try await YouTubeHistorySource.load(.channel(channel), state: .init(), known: [], client: FeedClient())
        XCTAssertNotNil(first.youtube?.channelArtworkURL)
        XCTAssertEqual(first.youtube?.channelTitle, "Lex Fridman")
        XCTAssertGreaterThanOrEqual(first.pending.count, 18)
        var state = first; state.pending = []
        let second = try await YouTubeHistorySource.load(.channel(channel), state: state, known: first.pending, client: FeedClient())
        XCTAssertGreaterThanOrEqual(second.pending.count, 18)
        XCTAssertEqual(Set((first.pending + second.pending).map(\.guid)).count, first.pending.count + second.pending.count)
        XCTAssertFalse(second.youtube!.visited.isEmpty)
        print("LEX_PUBLIC_METADATA", first.pending.count, second.pending.count, "seconds", Date().timeIntervalSince(started))
    }
}

private actor RecoveryChannelClient: FeedFetching {
    private var fails = true
    private var active = 0
    private(set) var maximum = 0
    func allowFailedVideo() { fails = false }
    func fetch(url: String, etag: String?, lastModified: String?) async throws -> FeedResponse { throw FeedError.invalidFeed }
    func page(url: String) async throws -> (data: Data, finalURL: String) {
        if url.contains("feeds/videos.xml") { throw FeedError.http(404) }
        if !url.contains("watch?v=") {
            var data = try YouTubeHistoryTests.html(Array((0..<30).reversed()), token: nil)
            data.append(Data("<meta property=\"og:image\" content=\"https://example.test/avatar.jpg\">".utf8))
            return (data, url)
        }
        active += 1; maximum = max(maximum, active)
        defer { active -= 1 }
        try await Task.sleep(nanoseconds: 10_000_000)
        let n = Int(String(url.suffix(6)))!
        if n == 25 && fails { throw FeedError.http(500) }
        return (try YouTubeHistoryTests.watch(n), url)
    }
}
