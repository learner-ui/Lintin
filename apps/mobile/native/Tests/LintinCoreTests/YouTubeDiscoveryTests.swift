import Foundation
import XCTest
@testable import LintinCore

final class YouTubeDiscoveryTests: XCTestCase {
    func testVerifiedSearchOwnerAvatarPersistsAndWrongOwnerIsRejected() async throws {
        let channel = YouTubeHistoryTests.channel
        for expected in [channel, "UCaaaaaaaaaaaaaaaaaaaaaa"] {
            let client = AvatarSearchClient(owner: expected)
            let result = try await YouTubeDiscoverySource.fetch(query: "podcast", client: client)
            XCTAssertEqual(result.first?.channelArtworkURL, expected == channel ? "https://example.test/avatar.jpg" : nil)
        }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let db = try LibraryDatabase(url: folder.appendingPathComponent("test.sqlite3"))
        let items = try await YouTubeDiscoverySource.fetch(query: "podcast", client: AvatarSearchClient(owner: channel))
        try db.publishYouTubeDiscovery(items, queries: ["podcast"], failures: [], now: 1_790_000_000)
        let podcastID = try XCTUnwrap(db.query("SELECT id FROM podcasts").first?.first.flatMap { $0 }.flatMap(Int.init))
        XCTAssertEqual(try db.podcast(id: podcastID).image_url, "https://example.test/avatar.jpg")
        XCTAssertEqual(try db.podcast(id: podcastID).author, "Test Channel")
    }
    func testSearchCollectionRejectsUnknownPayloadAndIgnoresShortsAndDuplicateVideos() throws {
        let item: [String: Any] = ["videoRenderer": ["videoId": "RCNO3k4QL5M", "title": ["runs": [["text": "Title"]]]]]
        let root: [String: Any] = ["contents": ["twoColumnSearchResultsRenderer": ["primaryContents": ["sectionListRenderer": ["contents": [["itemSectionRenderer": ["contents": [item, item, ["reelShelfRenderer": [:]]]]]]]]]]]
        let data = Data(("var ytInitialData = " + String(decoding: try JSONSerialization.data(withJSONObject: root), as: UTF8.self) + ";").utf8)
        XCTAssertEqual(try YouTubeDiscoverySource.videos(data).map(\.id), ["RCNO3k4QL5M"])
        XCTAssertThrowsError(try YouTubeDiscoverySource.videos(Data("var ytInitialData = {};".utf8)))
        XCTAssertEqual(URLComponents(string: YouTubeDiscoverySource.searchURL("AI 与科技 podcast"))?.queryItems?.first?.value, "AI 与科技 podcast")
    }

    func testSnapshotRoundRobinRestartMetadataAndFailurePreservePreviousRanking() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let url = folder.appendingPathComponent("test.sqlite3"), db = try LibraryDatabase(url: url)
        let channel = "UCAuUUnT6oDeKwE6v1NGQxug"
        func item(_ id: Int, _ query: String, _ position: Int) -> YouTubeDiscoveryItem {
            .init(query: query, position: position, channelID: channel, channelTitle: "Fixture Channel",
                  episode: .init(guid: "youtube:video\(id)", title: "Video \(id)", audioURL: "https://www.youtube.com/watch?v=\(id)",
                    artworkURL: "https://i.ytimg.com/vi/\(id)/hqdefault.jpg", publishedAt: "2026-10-01T00:00:00Z"))
        }
        let rows = [item(1, "first", 1), item(2, "first", 2), item(3, "second", 1), item(1, "second", 2)]
        try db.publishYouTubeDiscovery(rows, queries: ["first", "second"], failures: ["third:offline"], now: 1_790_000_000)
        let reopened = try LibraryDatabase(url: url)
        let videos = try reopened.youtubeDiscoveryEpisodes(limit: 20)
        XCTAssertEqual(videos.map(\.title), ["Video 1", "Video 3", "Video 2"])
        XCTAssertEqual(videos.map(\.source_rank), [1, 2, 3])
        XCTAssertEqual(try reopened.youtubeDiscoverySnapshot()?.failureCount, 1)
        XCTAssertTrue(try reopened.episodes().isEmpty, "Discovery must not add library episodes")
        XCTAssertEqual(try reopened.homeDiscovery(day: "2026-10-06").popular_episodes.count, 3)
        XCTAssertEqual(try reopened.homeDiscovery(day: "2026-10-06").metadata.providers, [YouTubeDiscoverySource.provider])
        XCTAssertThrowsError(try reopened.publishYouTubeDiscovery([], queries: ["failed"], failures: ["offline"], now: 1_790_000_100))
        XCTAssertEqual(try reopened.youtubeDiscoveryEpisodes(limit: 20), videos)
        XCTAssertEqual(try reopened.query("PRAGMA integrity_check"), [["ok"]])
    }

    func testLivePublicSearch() async throws {
        guard ProcessInfo.processInfo.environment["LINTIN_YOUTUBE_DISCOVERY_LIVE"] == "1" else { throw XCTSkip("Explicit metadata-only source test") }
        let result = try await YouTubeDiscoverySource.fetch(query: "AI Agent 与 OpenClaw podcast", client: FeedClient())
        XCTAssertEqual(result.count, 4)
        XCTAssertEqual(Set(result.map { $0.episode.guid }).count, 4)
        XCTAssertTrue(result.allSatisfy { $0.episode.artworkURL != nil && $0.episode.publishedAt != nil })
    }
}

private struct AvatarSearchClient: FeedFetching {
    let owner: String
    func fetch(url: String, etag: String?, lastModified: String?) async throws -> FeedResponse { throw FeedError.invalidFeed }
    func page(url: String) async throws -> (data: Data, finalURL: String) {
        if url.contains("watch?v=") {
            let html = String(decoding: try YouTubeHistoryTests.watch(1), as: UTF8.self)
                .replacingOccurrences(of: "\"videoDetails\":{", with: "\"videoDetails\":{\"author\":\"Test Channel\",")
            return (Data(html.utf8), url)
        }
        let video: [String: Any] = ["videoId": YouTubeHistoryTests.id(1), "title": ["runs": [["text": "Test"]]],
            "channelThumbnailSupportedRenderers": ["channelThumbnailWithLinkRenderer": [
                "navigationEndpoint": ["browseEndpoint": ["browseId": owner]],
                "thumbnail": ["thumbnails": [["url": "https://example.test/avatar.jpg"]]]]]]
        let root: [String: Any] = ["contents": ["twoColumnSearchResultsRenderer": ["primaryContents": ["sectionListRenderer": ["contents": [["itemSectionRenderer": ["contents": [["videoRenderer": video]]]]]]]]]]
        return (Data(("var ytInitialData = " + String(decoding: try JSONSerialization.data(withJSONObject: root), as: UTF8.self) + ";").utf8), url)
    }
}
