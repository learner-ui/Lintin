import AVFoundation
import XCTest
@testable import LintinCore

/// AVAudioSession activation blocks while iOS negotiates routes, so it must leave the main thread.
/// The resulting suspension point must not let a stale play override a newer pause or selection.
final class AudioSessionActivationTests: XCTestCase {
    private var root: URL!

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("lintin-session-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: root) }

    /// A Clip source: the one playable kind that may use a local file without the managed library.
    /// It takes the same load/activation path as an episode.
    private func tone(_ id: Int) throws -> PlaybackSource {
        let clipID = String(repeating: String(id), count: 32)
        let url = root.appendingPathComponent(clipID + ".m4a")
        try writeTestTone(seconds: 3, to: url)
        return PlaybackSource(episodeID: id, title: "Tone \(id)", podcastTitle: "Fixture", url: url, position: 0, clipID: clipID)
    }

    /// Waits for the decoded item to leave "loading", so the final rate reflects playback intent.
    @MainActor private func settle(_ engine: NativeAudioPlayer) async throws {
        let deadline = Date().addingTimeInterval(10)
        while engine.snapshot.status == "loading", Date() < deadline { try await Task.sleep(nanoseconds: 20_000_000) }
        XCTAssertNotEqual(engine.snapshot.status, "loading", "fixture never became ready")
    }

    @MainActor func testActivationRunsOffTheMainThreadAndPlays() async throws {
        let calls = ActivationLog()
        let player = AVPlayer(); player.isMuted = true
        let engine = NativeAudioPlayer(player: player, sessionActivation: { calls.record(Thread.isMainThread) })
        try await engine.load(try tone(1))
        try await settle(engine)
        XCTAssertEqual(calls.onMainThread, [false])
        XCTAssertGreaterThan(player.rate, 0, "control: an uninterrupted load plays")
        engine.pause()
    }

    @MainActor func testPauseDuringLoadActivationKeepsNewSelectionPaused() async throws {
        let gate = ActivationGate()
        let player = AVPlayer(); player.isMuted = true
        let engine = NativeAudioPlayer(player: player, sessionActivation: { gate.pass() })
        let loading = Task { try await engine.load(try self.tone(2)) }
        try await gate.waitUntilEntered()
        engine.pause()
        gate.open()
        try await loading.value
        try await settle(engine)
        XCTAssertEqual(engine.snapshot.episodeID, 2, "the new selection is kept")
        XCTAssertEqual(engine.snapshot.status, "paused")
        XCTAssertEqual(player.rate, 0, "a pause issued during activation is not overridden")
    }

    @MainActor func testPauseDuringResumeActivationDoesNotStartPlayback() async throws {
        let gate = ActivationGate()
        let player = AVPlayer(); player.isMuted = true
        let engine = NativeAudioPlayer(player: player, sessionActivation: { gate.pass() })
        gate.open()
        try await engine.load(try tone(3))
        try await settle(engine)
        engine.pause()
        gate.close()
        let resuming = Task { try await engine.resume() }
        try await gate.waitUntilEntered()
        engine.pause()
        gate.open()
        try await resuming.value
        XCTAssertEqual(engine.snapshot.status, "paused")
        XCTAssertEqual(player.rate, 0)
    }

    @MainActor func testNewerLoadSupersedesOneWaitingForActivation() async throws {
        let gate = ActivationGate()
        let player = AVPlayer(); player.isMuted = true
        let engine = NativeAudioPlayer(player: player, sessionActivation: { gate.pass() })
        let first = try tone(4), second = try tone(5)
        let older = Task { try await engine.load(first) }
        try await gate.waitUntilEntered()
        let newer = Task { try await engine.load(second) }
        gate.open()
        try await older.value
        try await newer.value
        try await settle(engine)
        XCTAssertEqual(engine.snapshot.episodeID, 5, "the older activation cannot reinstate its source")
        XCTAssertGreaterThan(player.rate, 0)
        engine.pause()
    }
}

private struct ActivationTimeout: Error {}

/// Thread-safe record of where the activation seam ran.
private final class ActivationLog: @unchecked Sendable {
    private let lock = NSLock()
    private var values: [Bool] = []
    func record(_ onMain: Bool) { lock.lock(); values.append(onMain); lock.unlock() }
    var onMainThread: [Bool] { lock.lock(); defer { lock.unlock() }; return values }
}

/// Holds the (off-main) activation until the test has issued its competing command.
private final class ActivationGate: @unchecked Sendable {
    private let condition = NSCondition()
    private var isOpen = false
    private var entered = 0

    func pass() {
        condition.lock()
        entered += 1; condition.broadcast()
        while !isOpen { condition.wait() }
        condition.unlock()
    }
    func open() { condition.lock(); isOpen = true; condition.broadcast(); condition.unlock() }
    func close() { condition.lock(); isOpen = false; entered = 0; condition.unlock() }

    func waitUntilEntered() async throws {
        let deadline = Date().addingTimeInterval(5)
        while true {
            condition.lock(); let ready = entered > 0; condition.unlock()
            if ready { return }
            guard Date() < deadline else { throw ActivationTimeout() }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
    }
}
