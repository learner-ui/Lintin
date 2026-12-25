import AVFoundation
import XCTest
@testable import LintinCore

private actor VideoResolutionGate: YouTubePlaybackResolving {
    private var pending: [String: CheckedContinuation<URL, Error>] = [:]
    func resolve(videoID: String) async throws -> URL {
        try await withCheckedThrowingContinuation { pending[videoID] = $0 }
    }
    func waiting(_ id: String) -> Bool { pending[id] != nil }
    func finish(_ id: String, failure: Bool = false) {
        let continuation = pending.removeValue(forKey: id)
        if failure { continuation?.resume(throwing: YouTubePlaybackError.unavailableStream) }
        else { continuation?.resume(returning: URL(string: "http://127.0.0.1:9/authorized-fixture.m3u8")!) }
    }
}

final class YouTubePlaybackOwnershipTests: XCTestCase {
    private func source(_ id: Int, position: Double = 42) -> PlaybackSource {
        let video = id == 1 ? "AAAAAAAAAA1" : "BBBBBBBBBB2"
        return PlaybackSource(episodeID: id, title: "Video", podcastTitle: "Channel",
                              url: URL(string: YouTubeMedia.watchPrefix + video)!, position: position, youtubeVideoID: video)
    }
    private func wait(_ resolver: VideoResolutionGate, _ id: String) async throws {
        let deadline = Date().addingTimeInterval(2)
        while !(await resolver.waiting(id)), Date() < deadline { try await Task.sleep(for: .milliseconds(10)) }
        let waiting = await resolver.waiting(id); XCTAssertTrue(waiting)
    }

    @MainActor func testRestoreDoesNotResolveAndLoadingCannotOverwriteSavedPosition() async throws {
        let resolver = VideoResolutionGate(), player = AVPlayer()
        let engine = NativeAudioPlayer(player: player, youtubeResolver: resolver)
        try engine.restore(source(1))
        XCTAssertNil(player.currentItem)
        XCTAssertEqual(engine.snapshot.status, "paused")
        var checkpoints = 0
        engine.onCheckpoint = { _, _, _ in checkpoints += 1 }
        let loading = Task { try await engine.resume() }
        try await wait(resolver, "AAAAAAAAAA1")
        XCTAssertEqual(engine.snapshot.position, 42)
        XCTAssertEqual(engine.snapshot.status, "loading")
        engine.reportExternal(episodeID: 1, position: 0, duration: 600, playing: false, ended: true)
        engine.checkpoint()
        XCTAssertEqual(checkpoints, 0)
        XCTAssertEqual(engine.snapshot.position, 42, "an old iframe cannot change the native clock")
        engine.pause()
        await resolver.finish("AAAAAAAAAA1")
        try await loading.value
        XCTAssertNil(player.currentItem, "a late result must not start after Pause")
        XCTAssertEqual(engine.snapshot.status, "paused")
        XCTAssertEqual(engine.snapshot.position, 42)
        XCTAssertEqual(player.audiovisualBackgroundPlaybackPolicy, .continuesIfPossible)
    }

    @MainActor func testLaterSelectionOwnsPlayerEvenWhenOldResolutionFailsLate() async throws {
        let resolver = VideoResolutionGate(), player = AVPlayer()
        let engine = NativeAudioPlayer(player: player, youtubeResolver: resolver)
        let first = Task { try await engine.load(source(1)) }
        try await wait(resolver, "AAAAAAAAAA1")
        let second = Task { try await engine.load(source(2, position: 84)) }
        try await wait(resolver, "BBBBBBBBBB2")
        await resolver.finish("AAAAAAAAAA1", failure: true)
        try await first.value
        XCTAssertEqual(engine.snapshot.episodeID, 2)
        XCTAssertEqual(engine.snapshot.position, 84)
        XCTAssertNil(engine.snapshot.error)
        engine.pause()
        await resolver.finish("BBBBBBBBBB2")
        try await second.value
        XCTAssertNil(player.currentItem)
    }

    @MainActor func testSeekDuringResolutionRetainsExplicitZeroAndFailureIsRetryable() async throws {
        let resolver = VideoResolutionGate()
        let engine = NativeAudioPlayer(youtubeResolver: resolver)
        let first = Task { try await engine.load(source(1)) }
        try await wait(resolver, "AAAAAAAAAA1")
        try await engine.seek(to: 0)
        XCTAssertEqual(engine.snapshot.position, 0)
        await resolver.finish("AAAAAAAAAA1", failure: true)
        do { try await first.value; XCTFail("expected resolution failure") } catch YouTubePlaybackError.unavailableStream {}
        XCTAssertEqual(engine.snapshot.status, "failed")
        let retry = Task { try await engine.resume() }
        try await wait(resolver, "AAAAAAAAAA1")
        XCTAssertEqual(engine.snapshot.position, 0)
        XCTAssertEqual(engine.snapshot.status, "loading")
        engine.pause(); await resolver.finish("AAAAAAAAAA1"); try await retry.value
    }

    @MainActor func testSwitchFlushesCheckpointBeforeReadingResumePosition() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("db.sqlite"), db = try LibraryDatabase(url: root.appendingPathComponent("db.sqlite"))
        try db.saveFeed(feedURL: YouTubeMedia.channelPrefix + "UCabcdefghijklmnopqrstuv", title: "Channel", episodes: [
            .init(guid: "youtube:AAAAAAAAAA1", title: "One", audioURL: YouTubeMedia.watchPrefix + "AAAAAAAAAA1"),
            .init(guid: "youtube:BBBBBBBBBB2", title: "Two", audioURL: YouTubeMedia.watchPrefix + "BBBBBBBBBB2")], refreshedAt: 1)
        let runtime = NativePlaybackRuntime(repository: try FeedRefreshService(databaseURL: url, writer: db.writer))
        try await runtime.queue.play(1, startAt: 42)
        runtime.engine.reportExternal(episodeID: 1, position: 73, duration: 600, playing: true, ended: false)
        try await runtime.queue.play(2)
        try await runtime.queue.play(1)
        XCTAssertEqual(runtime.engine.snapshot.position, 73)
        XCTAssertEqual(try db.playbackSource(episodeID: 1, embedded: true).position, 73)
        XCTAssertEqual(try db.playbackSource(episodeID: 1, embedded: true).duration, 600)
        try db.savePlayback(episodeID: 1, position: 74, updatedAt: Date().timeIntervalSince1970, duration: 20)
        XCTAssertEqual(try db.playbackSource(episodeID: 1, embedded: true).duration, 600, "existing metadata is preserved")
        XCTAssertThrowsError(try db.savePlayback(episodeID: 1, position: 0, updatedAt: 0, duration: .nan))
        runtime.engine.pause()
    }
}
