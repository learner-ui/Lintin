#if os(iOS)
import MediaPlayer
import XCTest
@testable import LintinCore

final class SystemAudioIntegrationTests: XCTestCase {
    @MainActor func testPublishesToTheApplicationEndpointAndClearsOnIdle() throws {
        let player = NativeAudioPlayer()
        let integration = SystemAudioIntegration(player: player)
        func state(id: Int?, status: String, position: Double) -> NativePlaybackSnapshot {
            .init(schemaVersion: 1, sessionId: "fixture", sequence: 1, episodeID: id,
                  title: "Fixture episode", status: status, position: position, duration: 120,
                  rate: 1.5, volume: 1, error: nil, hasPrevious: false, hasNext: true)
        }
        integration.update(state(id: 42, status: "playing", position: 12), podcastTitle: "Fixture podcast", artworkURL: nil)
        let center = MPNowPlayingInfoCenter.default()
        let info = try XCTUnwrap(center.nowPlayingInfo)
        XCTAssertEqual(info[MPMediaItemPropertyTitle] as? String, "Fixture episode")
        XCTAssertEqual(info[MPMediaItemPropertyAlbumTitle] as? String, "Fixture podcast")
        XCTAssertEqual(info[MPNowPlayingInfoPropertyExternalContentIdentifier] as? String, "lintin:episode:42")
        XCTAssertEqual((info[MPNowPlayingInfoPropertyPlaybackRate] as? NSNumber)?.doubleValue, 1.5)
        XCTAssertEqual(info[MPNowPlayingInfoPropertyElapsedPlaybackTime] as? Double, 12)
        XCTAssertTrue(MPRemoteCommandCenter.shared().nextTrackCommand.isEnabled)
        XCTAssertFalse(MPRemoteCommandCenter.shared().previousTrackCommand.isEnabled)
        integration.update(state(id: 42, status: "paused", position: 20), podcastTitle: "Fixture podcast", artworkURL: nil)
        XCTAssertEqual((center.nowPlayingInfo?[MPNowPlayingInfoPropertyPlaybackRate] as? NSNumber)?.doubleValue, 0)
        integration.invalidatePublication()
        integration.update(state(id: 43, status: "playing", position: 0), podcastTitle: "Next podcast", artworkURL: nil)
        XCTAssertEqual(center.nowPlayingInfo?[MPNowPlayingInfoPropertyExternalContentIdentifier] as? String, "lintin:episode:43")
        integration.update(state(id: 43, status: "failed", position: 20), podcastTitle: "Next podcast", artworkURL: nil)
        XCTAssertTrue(MPRemoteCommandCenter.shared().playCommand.isEnabled, "System Play must remain available for a selected failed episode")
        XCTAssertTrue(MPRemoteCommandCenter.shared().togglePlayPauseCommand.isEnabled)
        XCTAssertFalse(MPRemoteCommandCenter.shared().changePlaybackPositionCommand.isEnabled)
        integration.update(state(id: nil, status: "idle", position: 0), podcastTitle: nil, artworkURL: nil)
        XCTAssertNil(center.nowPlayingInfo)
        XCTAssertFalse(MPRemoteCommandCenter.shared().playCommand.isEnabled)
    }

    @MainActor func testSteady4HzTicksDoNotSpamNowPlayingCenterOrRemoteCommands() {
        var now: TimeInterval = 500
        let player = NativeAudioPlayer()
        let integration = SystemAudioIntegration(player: player, clock: { now })
        let baselinePublishes = integration.nowPlayingPublishCountForTesting
        let baselineCommands = integration.commandUpdateCountForTesting

        for tick in 0..<240 {
            now = 500 + Double(tick) * 0.25
            let snapshot = NativePlaybackSnapshot(
                schemaVersion: 1,
                sessionId: "fixture",
                sequence: tick + 1,
                episodeID: 77,
                title: "Thermal Test Episode",
                status: "playing",
                position: Double(tick) * 0.25,
                duration: 3600,
                rate: 1.0,
                volume: 1.0,
                error: nil,
                hasPrevious: false,
                hasNext: true
            )
            integration.update(snapshot, podcastTitle: "Podcast", artworkURL: nil)
        }
        XCTAssertEqual(integration.nowPlayingPublishCountForTesting - baselinePublishes, 2, "Only t=0s and t=30s should publish over 60s of 4Hz ticks")
        XCTAssertEqual(integration.commandUpdateCountForTesting - baselineCommands, 1, "Remote command capabilities should update once when unchanged")
    }
}
#endif
