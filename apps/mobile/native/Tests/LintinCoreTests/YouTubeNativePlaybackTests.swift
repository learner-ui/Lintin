import AVFoundation
import XCTest
@testable import LintinCore

final class YouTubeNativePlaybackTests: XCTestCase {
    @MainActor private func waitForPlayback(_ engine: NativeAudioPlayer, after position: Double) async throws {
        let deadline = Date().addingTimeInterval(30)
        while Date() < deadline, engine.snapshot.position < position || engine.snapshot.status != "playing" {
            if engine.snapshot.status == "failed" { break }
            try await Task.sleep(for: .milliseconds(100))
        }
        let error = engine.videoPlayer.currentItem?.error as NSError?
        let underlying = error?.userInfo[NSUnderlyingErrorKey] as? NSError
        XCTAssertEqual(engine.snapshot.status, "playing", "Media error domain/code: \(error?.domain ?? "none")/\(error?.code ?? 0); underlying \(underlying?.domain ?? "none")/\(underlying?.code ?? 0)")
        XCTAssertGreaterThanOrEqual(engine.snapshot.position, position)
    }

    @MainActor func testPublicVideoSwitchResumeAndRelaunchPersistRealClock() async throws {
        guard ProcessInfo.processInfo.environment["LINTIN_PUBLIC_YOUTUBE_PLAYBACK"] == "1" else {
            throw XCTSkip("Public playback smoke requires explicit opt-in")
        }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("db.sqlite"), db = try LibraryDatabase(url: root.appendingPathComponent("db.sqlite"))
        try db.saveFeed(feedURL: "https://example.com/authorized-public-video-fixture", title: "Public media smoke", episodes: [
            .init(guid: "youtube:aqz-KE-bpKQ", title: "Big Buck Bunny", audioURL: YouTubeMedia.watchPrefix + "aqz-KE-bpKQ"),
            .init(guid: "youtube:jNQXAC9IVRw", title: "Me at the zoo", audioURL: YouTubeMedia.watchPrefix + "jNQXAC9IVRw")], refreshedAt: 1)
        let player = AVPlayer(); player.isMuted = true
        let repository = try FeedRefreshService(databaseURL: url, writer: db.writer)
        let engine = NativeAudioPlayer(player: player, youtubeResolver: NativeYouTubePlaybackResolver())
        let runtime = NativePlaybackRuntime(repository: repository, engine: engine)
        defer { engine.pause() }
        try await runtime.queue.play(1, startAt: 42)
        try await waitForPlayback(engine, after: 42.5)
        try await engine.seek(to: 60)
        try await waitForPlayback(engine, after: 60.5)
        let saved = engine.snapshot.position
        try await runtime.queue.play(2, startAt: 1)
        try await waitForPlayback(engine, after: 1.5)
        try await runtime.queue.play(1)
        try await waitForPlayback(engine, after: saved)
        XCTAssertLessThan(engine.snapshot.position, saved + 4)
        engine.reportExternal(episodeID: 1, position: 0, duration: 1, playing: false, ended: true)
        XCTAssertGreaterThan(engine.snapshot.position, 59)
        try await engine.seek(to: 0)
        try await waitForPlayback(engine, after: 0.5)
        XCTAssertLessThan(engine.snapshot.position, 4)
        engine.pause()
        await runtime.queue.flushCheckpoint?()
        let persisted = try db.playbackSource(episodeID: 1, embedded: true).position
        XCTAssertEqual(persisted, engine.snapshot.position, accuracy: 0.2)
        let restoredPlayer = AVPlayer()
        let restored = NativePlaybackRuntime(repository: repository,
            engine: NativeAudioPlayer(player: restoredPlayer, youtubeResolver: NativeYouTubePlaybackResolver()))
        try await restored.queue.restore()
        XCTAssertNil(restoredPlayer.currentItem)
        XCTAssertEqual(restored.engine.snapshot.position, persisted)
        XCTAssertEqual(restored.engine.snapshot.status, "paused")
        XCTAssertGreaterThan(try XCTUnwrap(restored.engine.snapshot.duration), 60)
    }

    @MainActor func testPublicYouTubeHasDecodableCombinedStream() async throws {
        guard ProcessInfo.processInfo.environment["LINTIN_PUBLIC_YOUTUBE_PLAYBACK"] == "1" else {
            throw XCTSkip("Public playback smoke requires explicit opt-in; no provider call")
        }
        let videoID = ProcessInfo.processInfo.environment["LINTIN_YOUTUBE_VIDEO_ID"] ?? "aqz-KE-bpKQ"
        let url = try await NativeYouTubePlaybackResolver().resolve(videoID: videoID)
        let asset = AVURLAsset(url: url)
        let playable = try await asset.load(.isPlayable)
        let duration = try await asset.load(.duration).seconds
        XCTAssertTrue(playable)
        XCTAssertGreaterThan(duration, 0)
        let item = AVPlayerItem(asset: asset)
        let output = AVPlayerItemVideoOutput(pixelBufferAttributes: nil)
        item.add(output)
        let player = AVPlayer(playerItem: item)
        player.isMuted = true
        defer { player.pause(); player.replaceCurrentItem(with: nil) }
        player.play()
        let deadline = Date().addingTimeInterval(30)
        while Date() < deadline, player.currentTime().seconds < 2, item.status != .failed {
            try await Task.sleep(for: .milliseconds(100))
        }
        XCTAssertEqual(item.status, .readyToPlay)
        XCTAssertEqual(player.timeControlStatus, .playing)
        XCTAssertGreaterThan(player.currentTime().seconds, 1)
        // HLS exposes tracks after AVPlayer selects its rendition, not on the
        // unloaded master asset. Check the actual decoder's output as well.
        XCTAssertTrue(item.tracks.contains { $0.assetTrack?.mediaType == .audio })
        XCTAssertNotNil(output.copyPixelBuffer(forItemTime: player.currentTime(), itemTimeForDisplay: nil))
    }
}
