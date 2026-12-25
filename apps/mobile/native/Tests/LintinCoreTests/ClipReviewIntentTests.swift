import AVFoundation
import XCTest
@testable import LintinCore

@MainActor final class ClipReviewIntentTests: XCTestCase {
    private final class Gate {
        var blocked = true
        var waiting: CheckedContinuation<Void, Never>?
        func wait() async { if blocked { await withCheckedContinuation { waiting = $0 } } }
        func release() { waiting?.resume(); waiting = nil }
    }

    func testPendingClipCannotOverridePauseEndDeletionOrEpisodeSelection() async throws {
        for action in ["pause", "systemPause", "end", "delete", "episode"] {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: root) }
            let file = root.appendingPathComponent("tone.m4a")
            try writeTestTone(seconds: 2, to: file)
            let writer = try NativeDatabaseWriter(url: root.appendingPathComponent("db.sqlite"))
            let id = try await AudioImportService(databaseURL: writer.url, writer: writer).importAudio(from: file, title: "Fixture")
            let repo = try FeedRefreshService(databaseURL: writer.url, writer: writer)
            let gate = Gate(), clipID = String(repeating: "a", count: 32)
            let clipFile = root.appendingPathComponent(clipID + ".m4a")
            try FileManager.default.copyItem(at: file, to: clipFile)
            let player = AVPlayer(); player.isMuted = true
            let runtime = NativePlaybackRuntime(repository: repo, engine: NativeAudioPlayer(player: player, sessionActivation: {}), clipSource: { _ in
                await gate.wait()
                return PlaybackSource(episodeID: id, title: "Clip", podcastTitle: "Fixture", url: clipFile, position: 0, clipID: clipID)
            })
            let review = try XCTUnwrap(runtime.review)
            let pending = Task { try await review.start(clipIDs: [clipID], index: 0) }
            while gate.waiting == nil { await Task.yield() }
            switch action {
            case "pause": review.pause()
            case "systemPause": runtime.engine.pause()
            case "end": review.end()
            case "delete": review.release(clipID: clipID)
            default: try await runtime.queue.play(id)
            }
            gate.release(); try await pending.value
            XCTAssertNil(runtime.engine.snapshot.clipReview, action)
            if action == "episode" { XCTAssertEqual(runtime.engine.snapshot.episodeID, id) }
            runtime.engine.pause()
        }
    }

    func testPauseWhileMovingKeepsCurrentClipPaused() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let first = String(repeating: "a", count: 32), second = String(repeating: "b", count: 32)
        for id in [first, second] { try writeTestTone(seconds: 2, to: root.appendingPathComponent(id + ".m4a")) }
        let gate = Gate(); gate.blocked = false
        let player = AVPlayer(); player.isMuted = true
        let engine = NativeAudioPlayer(player: player, sessionActivation: {})
        let review = NativeClipReviewController(engine: engine) { id in
            await gate.wait()
            return PlaybackSource(episodeID: 1, title: id, podcastTitle: "Fixture", url: root.appendingPathComponent(id + ".m4a"), position: 0, clipID: id)
        }
        try await review.start(clipIDs: [first, second], index: 0)
        gate.blocked = true
        let pending = Task { try await review.move(to: 1) }
        while gate.waiting == nil { await Task.yield() }
        review.pause(); gate.release(); try await pending.value
        XCTAssertEqual(engine.snapshot.clipReview?.clipID, first)
        XCTAssertEqual(player.rate, 0)
        engine.setQueue(PlaybackQueue(episodeIDs: [1, 2], currentEpisodeID: 1))
        gate.blocked = false
        try await review.move(to: 1)
        XCTAssertTrue(engine.snapshot.hasNext, "episode queue has another item")
        XCTAssertFalse(engine.mediaSnapshot.hasNext, "audible Clip is the last item")
        XCTAssertTrue(engine.mediaSnapshot.hasPrevious)
        review.end()
    }
}
