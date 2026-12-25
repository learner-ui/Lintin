import AVFoundation
import XCTest
@testable import LintinCore

final class NativeQueueControllerTests: XCTestCase {
    @MainActor func testReorderPublishesQueueWithoutCreatingMediaOrChangingRestoredProgress() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("db.sqlite")
        let writer = try NativeDatabaseWriter(url: url)
        let db = try LibraryDatabase(url: url, writer: writer)
        try db.saveFeed(feedURL: "https://example.com/rss", title: "Queue", episodes:
            (1...3).map { .init(guid: String($0), title: String($0), audioURL: "https://example.com/\($0).mp3") }, refreshedAt: 1)
        let initial = try db.replaceQueue([1,2,3], current: 1)
        try db.savePlayback(episodeID: 1, position: 25, updatedAt: 1)
        let repository = try FeedRefreshService(databaseURL: url, writer: writer)
        let player = AVPlayer()
        let engine = NativeAudioPlayer(player: player)
        let controller = NativeQueueController(engine: engine, repository: repository)
        try await controller.restore()
        var published: [PlaybackQueue] = []
        controller.onQueue = { published.append($0) }
        let result = try await controller.reorder([3,2], expectedRevision: initial.revision)
        XCTAssertEqual(published, [result])
        XCTAssertEqual(result.episodeIDs, [1,3,2])
        XCTAssertEqual(engine.snapshot.episodeID, 1)
        XCTAssertEqual(engine.snapshot.position, 25)
        XCTAssertEqual(engine.snapshot.status, "paused")
        XCTAssertNil(player.currentItem)
        do {
            _ = try await controller.reorder([2,3], expectedRevision: initial.revision)
            XCTFail("Stale order accepted")
        } catch PlaybackQueueError.staleRevision {}
        XCTAssertEqual(published.count, 1)
        XCTAssertEqual(try db.playbackQueue(), result)
    }

    @MainActor func testTimestampPlaybackSelectsEpisodeAndSeeksBeforePlayingIncludingSameEpisode() async throws {
        guard let address = ProcessInfo.processInfo.environment["LINTIN_AUDIO_SMOKE_URL"] else {
            throw XCTSkip("Provide an authorized real audio fixture URL")
        }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("db.sqlite")
        let db = try LibraryDatabase(url: url)
        try db.saveFeed(feedURL: "https://example.com/rss", title: "Test", episodes: [
            .init(guid: "1", title: "One", audioURL: address), .init(guid: "2", title: "Two", audioURL: address)
        ], refreshedAt: 1)
        let service = try FeedRefreshService(databaseURL: url)
        let player = AVPlayer(); player.isMuted = true
        let engine = NativeAudioPlayer(player: player)
        defer { engine.pause() }
        let queue = NativeQueueController(engine: engine, repository: service)
        for invalid in [Double.nan, .infinity, -1] {
            do { try await queue.play(2, startAt: invalid); XCTFail("Invalid timestamp accepted") } catch {}
        }
        let empty = try await service.playbackQueue()
        XCTAssertNil(empty.currentEpisodeID)
        XCTAssertNil(player.currentItem)
        for (id, start) in [(1, 15.0), (2, 8.0), (2, 3.0)] {
            try await queue.play(id, startAt: start)
            let deadline = Date().addingTimeInterval(15)
            while engine.snapshot.status != "playing" && Date() < deadline {
                try await Task.sleep(nanoseconds: 50_000_000)
            }
            XCTAssertEqual(engine.snapshot.status, "playing")
            XCTAssertEqual(engine.snapshot.episodeID, id)
            XCTAssertEqual(engine.snapshot.position, start, accuracy: 0.8)
            let snapshot = try await service.playbackQueue()
            XCTAssertEqual(snapshot.currentEpisodeID, id)
            engine.pause()
        }
    }

    @MainActor func testOldQueueCannotOverwriteNewNavigationBoundaries() {
        let engine = NativeAudioPlayer()
        engine.setQueue(PlaybackQueue(episodeIDs: [1,2], currentEpisodeID: 2, revision: 5))
        XCTAssertTrue(engine.snapshot.hasPrevious)
        XCTAssertFalse(engine.snapshot.hasNext)
        var staleQueueEvents = 0
        engine.onSnapshot = { _ in staleQueueEvents += 1 }
        engine.setQueue(PlaybackQueue(episodeIDs: [1,2], currentEpisodeID: 1, revision: 4))
        XCTAssertTrue(engine.snapshot.hasPrevious)
        XCTAssertFalse(engine.snapshot.hasNext)
        XCTAssertEqual(staleQueueEvents, 0, "An older queue must not publish a playback change")
    }

    @MainActor func testRestoreDoesNotCreateMediaAndPauseCancelsPendingAdvance() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let path = directory.appendingPathComponent("db.sqlite")
        do {
            let db = try LibraryDatabase(url: path)
            try db.saveFeed(feedURL: "https://example.com/feed", title: "Feed", episodes: [
                .init(guid: "1", title: "One", audioURL: "https://example.com/one.mp3"),
                .init(guid: "2", title: "Two", audioURL: "https://example.com/two.mp3")
            ], refreshedAt: 1)
            _ = try db.replaceQueue([1,2], current: 1)
            try db.savePlayback(episodeID: 1, position: 25, updatedAt: 1)
        }
        let service = try FeedRefreshService(databaseURL: path)
        let avPlayer = AVPlayer()
        let engine = NativeAudioPlayer(player: avPlayer)
        let controller = NativeQueueController(engine: engine, repository: service)
        try await controller.restore()
        XCTAssertNil(avPlayer.currentItem, "Restoration must not contact the audio host")
        XCTAssertEqual(engine.snapshot.status, "paused")
        XCTAssertEqual(engine.snapshot.position, 25)
        XCTAssertTrue(engine.snapshot.hasNext)
        // An ended callback is queued before a later user pause. It must lose its authority to advance.
        engine.onEnded?(1)
        engine.pause()
        await Task.yield()
        let queue = try await service.playbackQueue()
        XCTAssertEqual(queue.currentEpisodeID, 1)
        XCTAssertNil(avPlayer.currentItem)
    }

    @MainActor func testRealEndedAdvancesWithoutJavaScript() async throws {
        guard let address = ProcessInfo.processInfo.environment["LINTIN_AUDIO_SMOKE_URL"] else {
            throw XCTSkip("Provide an authorized real audio fixture URL")
        }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let path = directory.appendingPathComponent("db.sqlite")
        do {
            let db = try LibraryDatabase(url: path)
            try db.saveFeed(feedURL: "https://example.com/feed", title: "Queue fixture", episodes: [
                .init(guid: "first", title: "First playback", audioURL: address),
                .init(guid: "second", title: "Second playback", audioURL: address)
            ], refreshedAt: 1)
            _ = try db.replaceQueue([1,2], current: nil)
        }
        let service = try FeedRefreshService(databaseURL: path)
        let avPlayer = AVPlayer(); avPlayer.isMuted = true
        let engine = NativeAudioPlayer(player: avPlayer)
        defer { engine.pause() }
        let controller = NativeQueueController(engine: engine, repository: service)
        try await controller.play(1)
        let readyDeadline = Date().addingTimeInterval(15)
        while (engine.snapshot.status != "playing" || engine.snapshot.duration == nil) && Date() < readyDeadline {
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        let duration = try XCTUnwrap(engine.snapshot.duration)
        XCTAssertGreaterThan(duration, 1)
        try await engine.seek(to: duration - 0.3)
        let nextDeadline = Date().addingTimeInterval(15)
        while (engine.snapshot.episodeID != 2 || engine.snapshot.position < 0.2) && Date() < nextDeadline {
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        XCTAssertEqual(engine.snapshot.episodeID, 2)
        XCTAssertEqual(engine.snapshot.status, "playing")
        XCTAssertGreaterThan(engine.snapshot.position, 0.2)
        XCTAssertTrue(engine.snapshot.hasPrevious)
        XCTAssertFalse(engine.snapshot.hasNext)
        let queue = try await service.playbackQueue()
        XCTAssertEqual(queue.currentEpisodeID, 2)
        XCTAssertEqual(queue.episodeIDs, [1,2])
        try await controller.step(forward: false)
        XCTAssertEqual(engine.snapshot.episodeID, 1)
    }
}
