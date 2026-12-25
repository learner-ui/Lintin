import XCTest
import AVFoundation
@testable import LintinCore

final class OfflinePlaybackTests: XCTestCase {
    @MainActor func testMissingOfflineAudioDoesNotSelectQueueOrStartNetworkPlayback() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("library.sqlite")
        let db = try LibraryDatabase(url: url)
        try db.saveFeed(feedURL: "https://example.com/rss", title: "Offline", episodes: [
            .init(guid: "1", title: "Remote", audioURL: "https://example.com/remote.mp3")
        ], refreshedAt: 1)
        let player = AVPlayer()
        let engine = NativeAudioPlayer(player: player)
        let repository = try FeedRefreshService(databaseURL: url, writer: db.writer)
        let controller = NativeQueueController(engine: engine, repository: repository)
        do { try await controller.play(1, localOnly: true); XCTFail("Accepted remote audio") }
        catch PlaybackSourceError.offlineAudioMissing {}
        XCTAssertNil(player.currentItem)
        XCTAssertNil(try db.playbackQueue().currentEpisodeID)
    }

    @MainActor func testLocalOnlyDecodesAndDoesNotAutomaticallyAdvanceToRemote() async throws {
        guard let path = ProcessInfo.processInfo.environment["LINTIN_AUDIO_FILE"] else { throw XCTSkip("Provide authorized local audio") }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("library.sqlite")
        let db = try LibraryDatabase(url: url)
        try db.saveFeed(feedURL: "https://example.com/rss", title: "Offline", episodes: [
            .init(guid: "1", title: "Downloaded", audioURL: "http://127.0.0.1:9/one.mp3"),
            .init(guid: "2", title: "Remote", audioURL: "http://127.0.0.1:9/two.mp3")
        ], refreshedAt: 1)
        let storage = try DownloadStorage(databaseURL: url, audioRoot: root.appendingPathComponent("podcasts"))
        let request = try await storage.begin(episodeID: 1)
        let files = try ManagedAudioFiles(root: root.appendingPathComponent("podcasts"))
        let temporary = root.appendingPathComponent("fixture.m4a")
        try FileManager.default.copyItem(at: URL(fileURLWithPath: path), to: temporary)
        _ = try files.stage(temporaryURL: temporary, episodeID: 1, attempt: request.attempt)
        try await storage.complete(episodeID: 1, attempt: request.attempt, statusCode: 200, mimeType: "audio/mp4")
        let source = try db.playbackSource(episodeID: 1).offlineOnly()
        XCTAssertTrue(source.url.isFileURL)
        XCTAssertNil(source.remote(position: 0))
        _ = try db.replaceQueue([1,2], current: nil)
        let player = AVPlayer(); player.isMuted = true
        let engine = NativeAudioPlayer(player: player)
        defer { engine.pause() }
        let repository = try FeedRefreshService(databaseURL: url, writer: db.writer)
        let controller = NativeQueueController(engine: engine, repository: repository)
        try await controller.play(1, localOnly: true)
        let deadline = Date().addingTimeInterval(10)
        while engine.snapshot.position < 0.2 && Date() < deadline { try await Task.sleep(nanoseconds: 50_000_000) }
        XCTAssertEqual(engine.snapshot.status, "playing")
        XCTAssertGreaterThan(engine.snapshot.position, 0.2)
        let duration = try XCTUnwrap(engine.snapshot.duration)
        XCTAssertGreaterThan(duration, 1)
        try await engine.seek(to: duration - 0.1)
        try await Task.sleep(nanoseconds: 700_000_000)
        XCTAssertEqual(try db.playbackQueue().currentEpisodeID, 1)
        XCTAssertEqual(engine.snapshot.episodeID, 1)
        XCTAssertTrue((player.currentItem?.asset as? AVURLAsset)?.url.isFileURL == true)
    }

    func testOfflinePlaybackRejectsRemoteAndVideoWithoutNetworkFallback() throws {
        let remote = PlaybackSource(episodeID: 1, title: "fixture", podcastTitle: "fixture",
            url: URL(string: "https://example.com/audio.mp3")!, position: 0)
        XCTAssertThrowsError(try remote.offlineOnly()) { error in
            XCTAssertEqual(error as? PlaybackSourceError, .offlineAudioMissing)
        }
        let video = PlaybackSource(episodeID: 2, title: "fixture", podcastTitle: "fixture",
            url: URL(string: "https://www.youtube.com/watch?v=abcdefghijk")!, position: 0, youtubeVideoID: "abcdefghijk")
        XCTAssertThrowsError(try video.offlineOnly())
    }
}
