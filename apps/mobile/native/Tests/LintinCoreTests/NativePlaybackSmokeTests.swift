import AVFoundation
import XCTest
@testable import LintinCore

/// Opt-in runtime test against a caller-selected real, decodable audio URL; no synthetic media.
final class NativePlaybackSmokeTests: XCTestCase {
    @MainActor func testRealStreamAdvancesSeeksAndPauses() async throws {
        guard let address = ProcessInfo.processInfo.environment["LINTIN_AUDIO_SMOKE_URL"], let url = URL(string: address) else {
            throw XCTSkip("Set LINTIN_AUDIO_SMOKE_URL to an authorized real audio source")
        }
        let avPlayer = AVPlayer()
        avPlayer.isMuted = true
        let player = NativeAudioPlayer(player: avPlayer)
        defer { player.pause() }
        var checkpoints: [(Int, Double)] = []
        player.onCheckpoint = { id, position, _ in checkpoints.append((id, position)) }
        try await player.load(PlaybackSource(episodeID: 1, title: "Authorized audio smoke test",
            podcastTitle: "Local test", url: url, position: 0))
        let deadline = Date().addingTimeInterval(20)
        while (player.snapshot.status != "playing" || player.snapshot.position < 0.25) && Date() < deadline {
            if player.snapshot.status == "failed" { XCTFail("AVPlayer failed to decode source"); return }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        XCTAssertEqual(player.snapshot.status, "playing")
        XCTAssertGreaterThan(player.snapshot.position, 0.2)
        let duration = try XCTUnwrap(player.snapshot.duration)
        XCTAssertGreaterThan(duration, 2)
        player.pause()
        let paused = player.snapshot.position
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(player.snapshot.status, "paused")
        XCTAssertEqual(player.snapshot.position, paused, accuracy: 0.05)
        let target = min(2.0, duration / 2)
        try await player.seek(to: target)
        XCTAssertEqual(player.snapshot.position, target, accuracy: 0.2)
        XCTAssertEqual(player.snapshot.status, "paused", "Seeking must preserve pause")
        try player.setRate(1.5)
        try await player.resume()
        let resumedDeadline = Date().addingTimeInterval(5)
        while player.snapshot.position <= target + 0.2 && Date() < resumedDeadline { try await Task.sleep(nanoseconds: 100_000_000) }
        XCTAssertGreaterThan(player.snapshot.position, target + 0.2)
        player.pause()
        XCTAssertFalse(checkpoints.isEmpty)
        XCTAssertEqual(checkpoints.last?.0, 1)
        XCTAssertEqual(try XCTUnwrap(checkpoints.last?.1), player.snapshot.position, accuracy: 0.1)
        // Exercise engine lifecycle against decoded media. OS notifications themselves need iOS validation.
        try await player.resume()
        player.interruptionBegan()
        XCTAssertEqual(player.snapshot.status, "paused")
        player.pause() // explicit pause while interrupted must prevent auto-resume
        await player.interruptionEnded(shouldResume: true)
        XCTAssertEqual(player.snapshot.status, "paused")
        try await player.resume()
        player.interruptionBegan()
        await player.interruptionEnded(shouldResume: true)
        let lifecycleDeadline = Date().addingTimeInterval(5)
        while player.snapshot.status != "playing" && Date() < lifecycleDeadline { try await Task.sleep(nanoseconds: 100_000_000) }
        XCTAssertEqual(player.snapshot.status, "playing")
        player.interruptionBegan()
        player.mediaServicesReset()
        XCTAssertEqual(player.snapshot.status, "failed")
        XCTAssertNotNil(player.snapshot.error)
        try await player.load(PlaybackSource(episodeID: 1, title: "After media reset", podcastTitle: "Local test", url: url, position: 0))
        let resetDeadline = Date().addingTimeInterval(10)
        while (player.snapshot.status != "playing" || player.snapshot.position < 0.2) && Date() < resetDeadline { try await Task.sleep(nanoseconds: 100_000_000) }
        XCTAssertEqual(player.snapshot.status, "playing")
        XCTAssertGreaterThan(player.snapshot.position, 0.2)
        XCTAssertNil(player.snapshot.error)
    }
}
