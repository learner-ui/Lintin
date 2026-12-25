import Foundation
import XCTest
import YouTubeKit
@testable import LintinCore

final class DeviceRepairTests: XCTestCase {
    func testMediaRangesRejectGapsOversizedResponsesAndTruncatedIdentity() throws {
        let range = try NativeASRMediaPreparation.contentRange("bytes 1048576-2097151/3000000", start: 1048576, status: 206)
        XCTAssertEqual(range?.end, 2097151)
        XCTAssertEqual(range?.total, 3000000)
        for header in [nil, "bytes 1-100/200", "bytes 0-2097151/3000000", "bytes 0-100/100", "bytes 0-100/*"] {
            XCTAssertThrowsError(try NativeASRMediaPreparation.contentRange(header, start: 0, status: 206))
        }
    }
    /// Public Blender Big Buck Bunny sample; downloaded to temporary storage and immediately removed.
    func testPublicYouTubeAudioPreparation() async throws {
        guard ProcessInfo.processInfo.environment["LINTIN_PUBLIC_YOUTUBE_AUDIO_SMOKE"] == "1" else {
            throw XCTSkip("Full public media smoke is opt-in; no provider request")
        }
        let prepared = try await NativeASRMediaPreparation().prepare(.remote("https://www.youtube.com/watch?v=aqz-KE-bpKQ"))
        defer { prepared.remove() }
        guard case .file(let file) = prepared.input else { return XCTFail("Expected decoded audio file") }
        XCTAssertGreaterThan(file.bytes, 0)
        XCTAssertNotNil(prepared.temporaryFile)
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.url.path))
        prepared.remove()
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.url.path))
    }
    func testPublicYouTubeLocalExtractionMetadata() async throws {
        guard ProcessInfo.processInfo.environment["LINTIN_PUBLIC_YOUTUBE_SMOKE"] == "1" else {
            throw XCTSkip("Public extraction metadata smoke is opt-in; no audio download or provider request")
        }
        let streams = try await YouTube(videoID: "aqz-KE-bpKQ", methods: [.local]).streams
        XCTAssertFalse(streams.filterAudioOnly().filter { $0.fileExtension == .m4a }.isEmpty)
    }
    func testLargeOrdinaryRSSArchiveParsesWithoutDownloadingEnclosures() throws {
        let description = String(repeating: "a", count: 9 * 1024 * 1024)
        let xml = "<rss><channel><title>Archive</title><item><title>Episode</title><guid>one</guid><pubDate>Tue, 29 Sep 2026 00:00:00 GMT</pubDate><enclosure url=\"https://example.com/audio.mp3\"/><description>\(description)</description></item></channel></rss>"
        let result = try RSSParser.parse(Data(xml.utf8), baseURL: URL(string: "https://example.com/feed")!)
        XCTAssertEqual(result.episodes.count, 1)
        XCTAssertEqual(result.episodes[0].description?.count, description.count)
    }

    func testRelatedIncludesUnfollowedPublicEpisodesButNeverItselfOrUnrelatedPrivateMetadata() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let db = try LibraryDatabase(url: root.appendingPathComponent("test.sqlite3"))
        try db.execute("INSERT INTO podcasts(id,feed_url,title) VALUES(1,'https://example.com/1','One'),(2,'https://example.com/2','Two')")
        try db.execute("INSERT INTO episodes(id,podcast_id,guid,title) VALUES(1,1,'1','机器人机械设计'),(2,1,'2','同播客单集'),(3,2,'3','机器人机械控制'),(4,2,'4','机器人机械分析')")
        try db.execute("UPDATE episode_user_state SET in_library=0")
        try db.execute("INSERT INTO discovery_public_episodes(episode_id,discovery_source,first_seen_at) VALUES(3,'fixture',1)")
        let snapshot = try db.episodeMetadata(id: 1)
        XCTAssertEqual(snapshot.related.map(\.id), [2,3])
        XCTAssertTrue(try db.episodes().isEmpty)
    }

    /// Explicit opt-in public metadata smoke. Temporary DB only; no audio or provider calls.
    func testPublicCoffeeAndLatteSearchOpen() async throws {
        guard ProcessInfo.processInfo.environment["LINTIN_PUBLIC_CATALOG_SMOKE"] == "1" else {
            throw XCTSkip("Public network smoke is opt-in")
        }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let writer = try NativeDatabaseWriter(url: root.appendingPathComponent("test.sqlite3"))
        let service = try ContentSearchService(writer: writer)
        let db = try LibraryDatabase(url: writer.url, writer: writer)
        for (query, id) in [("声动早咖啡", "1573189055"), ("半拿铁", "1615939013")] {
            let found = try await service.directory(query: query, country: "cn", podcastLimit: 5, episodeLimit: 3, expand: false)
            XCTAssertTrue(found.podcasts.contains { $0.collection_id == id }, query)
            let opened = try await service.resolve(kind: "podcast", collectionID: id, trackID: nil, country: "cn")
            XCTAssertGreaterThan(opened.episode_count, 0)
            XCTAssertFalse(try db.podcastEpisodes(id: opened.podcast_id, offset: 0, limit: 20, oldestFirst: false).isEmpty)
            XCTAssertTrue(try db.episodes().isEmpty, "Public browsing must not follow podcasts")
        }
    }
}
