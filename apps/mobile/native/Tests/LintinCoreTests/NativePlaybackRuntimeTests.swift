import AVFoundation
import XCTest
@testable import LintinCore

final class NativePlaybackRuntimeTests: XCTestCase {
    @MainActor func testObserverRemovalDoesNotResetRestoredSelectionOrOtherObservers() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("db.sqlite")
        let db = try LibraryDatabase(url: url)
        try db.saveFeed(feedURL: "https://example.com/rss", title: "Test", episodes: [
            .init(guid: "1", title: "One", audioURL: "https://example.com/one.mp3")
        ], refreshedAt: 1)
        _ = try db.replaceQueue([1], current: 1)
        try db.savePlayback(episodeID: 1, position: 12, updatedAt: 1)
        let avPlayer = AVPlayer()
        let runtime = NativePlaybackRuntime(repository: try FeedRefreshService(databaseURL: url),
            engine: NativeAudioPlayer(player: avPlayer))
        var firstEvents = 0; var secondEvents = 0; var queueEvents = 0
        let first = runtime.observe(playback: { _ in firstEvents += 1 }, queue: { _ in })
        let second = runtime.observe(playback: { _ in secondEvents += 1 }, queue: { _ in queueEvents += 1 })
        try await runtime.queue.restore()
        XCTAssertGreaterThan(firstEvents, 0)
        let detachedCount = firstEvents
        runtime.removeObserver(first)
        runtime.removeObserver(first) // idempotent teardown
        try runtime.engine.setRate(1.5)
        XCTAssertEqual(firstEvents, detachedCount)
        XCTAssertGreaterThan(secondEvents, detachedCount)
        XCTAssertGreaterThan(queueEvents, 0)
        XCTAssertEqual(runtime.engine.snapshot.position, 12)
        XCTAssertEqual(runtime.engine.snapshot.episodeID, 1)
        XCTAssertNil(avPlayer.currentItem, "Reattaching a view must not autoplay or fetch audio")
        runtime.removeObserver(second)
    }

    @MainActor func testRealPlaybackAndCheckpointSurviveDetachedUI() async throws {
        guard let address = ProcessInfo.processInfo.environment["LINTIN_AUDIO_SMOKE_URL"] else {
            throw XCTSkip("Provide an authorized real audio fixture URL")
        }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("db.sqlite")
        let db = try LibraryDatabase(url: url)
        try db.saveFeed(feedURL: "https://example.com/rss", title: "Test", episodes: [
            .init(guid: "1", title: "Real audio", audioURL: address)
        ], refreshedAt: 1)
        let avPlayer = AVPlayer(); avPlayer.isMuted = true
        let runtime = NativePlaybackRuntime(repository: try FeedRefreshService(databaseURL: url),
            engine: NativeAudioPlayer(player: avPlayer))
        defer { runtime.engine.pause() }
        var events = 0
        let view = runtime.observe(playback: { _ in events += 1 }, queue: { _ in })
        try await runtime.queue.play(1)
        let deadline = Date().addingTimeInterval(15)
        while runtime.engine.snapshot.position < 0.25 && Date() < deadline {
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        XCTAssertEqual(runtime.engine.snapshot.status, "playing")
        XCTAssertGreaterThan(runtime.engine.snapshot.position, 0.2)
        runtime.removeObserver(view)
        let count = events; let position = runtime.engine.snapshot.position
        try await Task.sleep(nanoseconds: 600_000_000)
        XCTAssertEqual(events, count)
        XCTAssertGreaterThan(runtime.engine.snapshot.position, position + 0.2)
        runtime.engine.pause()
        let persistedDeadline = Date().addingTimeInterval(3)
        while try await runtime.repository.playbackSource(episodeID: 1).position < position + 0.2,
              Date() < persistedDeadline { try await Task.sleep(nanoseconds: 50_000_000) }
        let saved = try await runtime.repository.playbackSource(episodeID: 1)
        XCTAssertEqual(saved.position, runtime.engine.snapshot.position, accuracy: 0.15)
        let replacement = runtime.observe(playback: { _ in events += 1 }, queue: { _ in })
        try await runtime.queue.restore()
        XCTAssertEqual(runtime.engine.snapshot.status, "paused")
        XCTAssertEqual(runtime.engine.snapshot.position, saved.position, accuracy: 0.15)
        XCTAssertGreaterThan(events, count)
        runtime.removeObserver(replacement)
    }
}
