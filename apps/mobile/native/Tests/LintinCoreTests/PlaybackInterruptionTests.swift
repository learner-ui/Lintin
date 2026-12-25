import XCTest
@testable import LintinCore

final class PlaybackInterruptionTests: XCTestCase {
    @MainActor func testExplicitPlayReclaimsSessionWithoutAnEndedNotification() async throws {
        var activations = 0
        var refuse = false
        let player = NativeAudioPlayer(sessionActivation: {
            activations += 1
            if refuse { throw PlaybackControlError.sessionUnavailable }
        })
        let audio = PlaybackSource(episodeID: 1, title: "Audio", podcastTitle: "Podcast",
            url: URL(string: "http://127.0.0.1:9/fixture.mp3")!, position: 12)
        try player.restore(audio)
        player.interruptionBegan()
        do { try await player.resume(userInitiated: false); XCTFail("automatic resume during interruption") }
        catch PlaybackControlError.interrupted {}
        XCTAssertEqual(activations, 0)
        let clip = PlaybackSource(episodeID: 1, title: "Clip", podcastTitle: "Podcast",
            url: URL(fileURLWithPath: "/tmp/unused-clip.m4a"), position: 0, clipID: "clip")
        do {
            try await player.loadClip(clip, review: ClipReviewQueue(clipIDs: ["clip"], index: 0, autoplayNext: true), userInitiated: false)
            XCTFail("automatic clip advancement during interruption")
        } catch PlaybackControlError.interrupted {}
        XCTAssertNil(player.reviewQueue, "automatic advancement cannot mutate selection while interrupted")
        XCTAssertEqual(activations, 0)
        refuse = true
        do { try await player.resume(); XCTFail("activation denied") }
        catch PlaybackControlError.sessionUnavailable {}
        XCTAssertEqual(player.snapshot.status, "paused")
        refuse = false
        try await player.resume()
        XCTAssertEqual(activations, 2, "explicit playback retries AVAudioSession even without interruption-ended")
        XCTAssertNil(player.snapshot.error)
        player.pause()
        await player.interruptionEnded(shouldResume: true)
        XCTAssertEqual(activations, 2, "late system notification cannot restart a user-paused player")
    }

    @MainActor func testExternalSessionInterruptionDoesNotBlockExplicitAudioSelection() async throws {
        let player = NativeAudioPlayer()
        let youtube = PlaybackSource(episodeID: 1, title: "Video", podcastTitle: "Channel",
            url: URL(string: "https://www.youtube.com/watch?v=AAAAAAAAAA1")!, position: 0, youtubeVideoID: "AAAAAAAAAA1")
        try await player.load(youtube)
        player.interruptionBegan()
        XCTAssertEqual(player.snapshot.youtubeVideoID, "AAAAAAAAAA1")
        let audio = PlaybackSource(episodeID: 2, title: "Audio", podcastTitle: "Podcast",
            url: URL(string: "http://127.0.0.1:9/fixture.mp3")!, position: 0)
        try await player.load(audio)
        XCTAssertEqual(player.snapshot.episodeID, 2)
        XCTAssertNil(player.snapshot.youtubeVideoID)
        player.pause()
    }

    func testResumeRequiresPriorIntentAndSystemPermission() {
        var policy = PlaybackInterruptionPolicy()
        XCTAssertFalse(policy.end(shouldResume: true))
        policy.begin(wantedPlayback: false)
        XCTAssertFalse(policy.end(shouldResume: true))
        policy.begin(wantedPlayback: true)
        XCTAssertFalse(policy.end(shouldResume: false))
        policy.begin(wantedPlayback: true)
        XCTAssertTrue(policy.end(shouldResume: true))
        XCTAssertFalse(policy.end(shouldResume: true), "Duplicate ended event cannot resume again")
    }

    func testPauseOrRouteDisconnectOverridesPriorPlayIntent() {
        var policy = PlaybackInterruptionPolicy()
        policy.begin(wantedPlayback: true)
        policy.cancelResume()
        XCTAssertFalse(policy.end(shouldResume: true))
    }

    func testRepeatedBeginDoesNotLoseResumeIntentOrOverridePause() {
        var policy = PlaybackInterruptionPolicy()
        policy.begin(wantedPlayback: true)
        policy.begin(wantedPlayback: false)
        XCTAssertTrue(policy.end(shouldResume: true))
        policy.begin(wantedPlayback: true)
        policy.cancelResume()
        policy.begin(wantedPlayback: true)
        XCTAssertFalse(policy.end(shouldResume: true))
    }
}
