import AVFoundation
import XCTest
@testable import LintinCore

/// Real AVPlayer playback of real Clip files (generated test tone, muted). Not a device test.
@MainActor final class ClipReviewPlaybackTests: XCTestCase {
    private var root: URL!
    private var runtimeState: (() -> String)?
    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }
    override func tearDown() async throws { try? FileManager.default.removeItem(at: root) }

    private func waitUntil(_ timeout: TimeInterval = 15, _ condition: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            guard Date() < deadline else {
                struct Timeout: Error {}
                XCTFail("AVPlayer did not reach the expected state; state=\(runtimeState?() ?? "unknown")")
                throw Timeout()
            }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
    }

    func testReviewPlaysClipsOnTheSingleEngineAdvancesNativelyAndRestoresTheEpisode() async throws {
        let databaseURL = root.appendingPathComponent("library.sqlite3")
        let tone = root.appendingPathComponent("tone.m4a")
        try writeTestTone(seconds: 12, to: tone)
        let writer = try NativeDatabaseWriter(url: databaseURL)
        let episode = try await AudioImportService(databaseURL: databaseURL, writer: writer).importAudio(from: tone, title: "测试音频")
        let clips = try ClipService(writer: writer)
        let first = try await clips.create(requestID: nil, episodeID: episode, start: 1, end: 2.2, title: "第一段")
        let second = try await clips.create(requestID: nil, episodeID: episode, start: 4, end: 5.2, title: "第二段")
        let repository = try FeedRefreshService(databaseURL: databaseURL, writer: writer)
        let player = AVPlayer(); player.isMuted = true
        let runtime = NativePlaybackRuntime(repository: repository, engine: NativeAudioPlayer(player: player),
                                            clipSource: { id in try await clips.playbackSource(id: id) })
        let engine = runtime.engine, review = try XCTUnwrap(runtime.review)
        runtimeState = { String(describing: engine.snapshot) }

        // The host's audio clock may not advance under XCTest; the end of an item is therefore signalled with the
        // same AVPlayerItemDidPlayToEndTime notification AVFoundation posts, for the item the engine really loaded.
        func finishCurrentItem() { NotificationCenter.default.post(name: .AVPlayerItemDidPlayToEndTime, object: player.currentItem) }
        try await runtime.queue.play(episode, startAt: 6)
        try await waitUntil { engine.snapshot.status == "playing" }
        engine.pause()
        let episodePosition = engine.snapshot.position
        // The pause checkpoint is persisted asynchronously. Wait until the stored
        // position stops changing instead of accepting any value within 0.3s: on a
        // slower runner the previous checkpoint (6.0) satisfied that window and the
        // real pause checkpoint (6.106) landed only after the review had started,
        // which then read as "clip playback wrote the episode resume point".
        var saved = try await repository.playbackSource(episodeID: episode).position
        var stableReads = 0
        let deadline = Date().addingTimeInterval(5)
        while Date() < deadline, stableReads < 3 {
            try await Task.sleep(nanoseconds: 100_000_000)
            let current = try await repository.playbackSource(episodeID: episode).position
            stableReads = abs(current - saved) <= 0.001 ? stableReads + 1 : 0
            saved = current
        }
        XCTAssertEqual(saved, episodePosition, accuracy: 0.3)

        try await review.start(clipIDs: [first.id, second.id], index: 0)
        try await waitUntil { engine.snapshot.clipReview?.status == "playing" }
        var state = engine.snapshot
        XCTAssertEqual(state.episodeID, episode); XCTAssertEqual(state.status, "paused", "the episode selection stays paused")
        XCTAssertEqual(state.position, episodePosition, accuracy: 0.3)
        XCTAssertEqual(state.clipReview?.clipID, first.id); XCTAssertEqual(state.clipReview?.index, 0)
        XCTAssertEqual(state.clipReview?.duration ?? 0, 1.2, accuracy: 0.3, "the engine plays the Clip file, not the episode")
        XCTAssertFalse(engine.snapshot.hasNext, "the single-episode queue has no next episode")
        XCTAssertTrue(engine.mediaSnapshot.hasNext, "system next follows the audible two-Clip queue")
        XCTAssertFalse(engine.mediaSnapshot.hasPrevious)

        // End of the first Clip advances in Native, without any JS involvement.
        let firstItem = player.currentItem
        finishCurrentItem()
        try await waitUntil { engine.snapshot.clipReview?.clipID == second.id && player.currentItem !== firstItem }
        try await waitUntil { engine.snapshot.clipReview?.status == "playing" }
        review.setAutoplay(false)
        finishCurrentItem()
        try await Task.sleep(nanoseconds: 300_000_000)
        state = engine.snapshot
        XCTAssertEqual(state.clipReview?.clipID, second.id, "autoplay off keeps the last Clip")
        XCTAssertEqual(state.clipReview?.index, 1)
        XCTAssertEqual(state.clipReview?.autoplayNext, false)
        XCTAssertTrue(engine.mediaSnapshot.hasPrevious)
        XCTAssertFalse(engine.mediaSnapshot.hasNext)
        review.pause()
        XCTAssertEqual(engine.snapshot.clipReview?.status, "paused")
        let afterClips = try await repository.playbackSource(episodeID: episode).position
        XCTAssertEqual(afterClips, saved, accuracy: 0.001, "Clip playback never writes the episode resume point")

        try await review.skip(forward: false)
        try await waitUntil { engine.snapshot.clipReview?.clipID == first.id }
        review.end()
        state = engine.snapshot
        XCTAssertNil(state.clipReview)
        XCTAssertEqual(state.episodeID, episode); XCTAssertEqual(state.status, "paused")
        XCTAssertEqual(state.position, episodePosition, accuracy: 0.3)

        XCTAssertFalse(engine.mediaSnapshot.hasNext, "leaving review restores episode navigation capabilities")
        XCTAssertFalse(engine.mediaSnapshot.hasPrevious)

        // Selecting an episode ends a review; releasing a Clip being played also ends it.
        try await review.start(clipIDs: [first.id], index: 0)
        try await waitUntil { engine.snapshot.clipReview != nil }
        review.release(clipID: first.id)
        XCTAssertNil(engine.snapshot.clipReview)
        try await review.start(clipIDs: [second.id], index: 0)
        try await waitUntil { engine.snapshot.clipReview != nil }
        try await runtime.queue.play(episode)
        XCTAssertNil(engine.snapshot.clipReview)
        XCTAssertEqual(engine.snapshot.episodeID, episode)
        engine.pause()

        do { try await review.start(clipIDs: [first.id, first.id], index: 0); XCTFail("duplicate") }
        catch { guard case LibraryDatabaseError.invalidInput = error else { return XCTFail("\(error)") } }
        do { try await review.start(clipIDs: ["../escape"], index: 0); XCTFail("path") }
        catch { guard case LibraryDatabaseError.invalidInput = error else { return XCTFail("\(error)") } }
    }
}
