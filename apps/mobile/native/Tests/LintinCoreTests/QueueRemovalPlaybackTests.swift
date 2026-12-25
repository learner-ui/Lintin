import AVFoundation
import XCTest
@testable import LintinCore

final class QueueRemovalPlaybackTests: XCTestCase {
    @MainActor func testRemovePlayingCurrentPausesReplacementAndClearKeepsRealMediaPlaying() async throws {
        guard let address = ProcessInfo.processInfo.environment["LINTIN_AUDIO_SMOKE_URL"] else {
            throw XCTSkip("Provide authorized real audio fixture URL")
        }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("db.sqlite")
        let writer = try NativeDatabaseWriter(url: url)
        let db = try LibraryDatabase(url: url, writer: writer)
        try db.saveFeed(feedURL: "https://example.com/rss", title: "Queue fixture", episodes:
            (1...3).map { .init(guid: String($0), title: String($0), audioURL: address) }, refreshedAt: 1)
        _ = try db.replaceQueue([1,2,3], current: 1)
        try db.savePlayback(episodeID: 2, position: 12, updatedAt: 1)
        let repository = try FeedRefreshService(databaseURL: url, writer: writer)
        let av = AVPlayer(); av.isMuted = true
        let engine = NativeAudioPlayer(player: av)
        engine.onCheckpoint = { id, position, time in
            do { try db.savePlayback(episodeID: id, position: position, updatedAt: time) }
            catch { XCTFail("Checkpoint failed: \(error)") }
        }
        defer { engine.pause() }
        let controller = NativeQueueController(engine: engine, repository: repository)
        try await controller.play(1, startAt: 20)
        try await waitForPlayback(engine)
        let oldItem = try XCTUnwrap(av.currentItem)
        let initial = try db.playbackQueue()
        do { _ = try await controller.remove(1, expectedRevision: initial.revision - 1); XCTFail("Stale removal accepted") }
        catch PlaybackQueueError.staleRevision {}
        XCTAssertTrue(av.currentItem === oldItem)
        XCTAssertEqual(engine.snapshot.status, "playing")
        let removed = try await controller.remove(1, expectedRevision: initial.revision)
        XCTAssertEqual(removed.episodeIDs, [2,3])
        XCTAssertEqual(engine.snapshot.episodeID, 2)
        XCTAssertEqual(engine.snapshot.status, "paused")
        XCTAssertEqual(engine.snapshot.position, 12)
        XCTAssertNil(av.currentItem)
        XCTAssertEqual(av.rate, 0)
        XCTAssertGreaterThanOrEqual(try db.playbackSource(episodeID: 1).position, 19)
        // A queued callback from the detached item must not advance the replacement.
        NotificationCenter.default.post(name: .AVPlayerItemDidPlayToEndTime, object: oldItem)
        await Task.yield()
        XCTAssertEqual(engine.snapshot.episodeID, 2)
        try await engine.resume()
        try await waitForPlayback(engine)
        let retainedItem = try XCTUnwrap(av.currentItem)
        let before = engine.snapshot.position
        let cleared = try await controller.clear(expectedRevision: removed.revision)
        XCTAssertEqual(cleared.episodeIDs, [2])
        XCTAssertTrue(av.currentItem === retainedItem)
        try await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertGreaterThan(engine.snapshot.position, before)
        XCTAssertEqual(engine.snapshot.status, "playing")
        XCTAssertFalse(engine.snapshot.hasNext)
        _ = try await controller.remove(2, expectedRevision: cleared.revision)
        XCTAssertNil(av.currentItem)
        XCTAssertNil(engine.snapshot.episodeID)
        XCTAssertEqual(engine.snapshot.status, "idle")
        XCTAssertEqual(av.rate, 0)
        XCTAssertEqual(try db.episodes().count, 3)
    }

    @MainActor private func waitForPlayback(_ engine: NativeAudioPlayer) async throws {
        let deadline = Date().addingTimeInterval(15)
        while engine.snapshot.status != "playing" && Date() < deadline {
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        XCTAssertEqual(engine.snapshot.status, "playing")
        XCTAssertGreaterThan(try XCTUnwrap(engine.snapshot.duration), 30)
    }
}
