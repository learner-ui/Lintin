import AVFoundation
import XCTest
@testable import LintinCore

final class PlaybackPreferencesTests: XCTestCase {
    @MainActor func testPreferencesApplyToRealPlayingPausedAndReplacedItems() async throws {
        guard let address = ProcessInfo.processInfo.environment["LINTIN_AUDIO_SMOKE_URL"] else {
            throw XCTSkip("Provide authorized real audio fixture URL")
        }
        let av = AVPlayer(); av.isMuted = true
        let engine = NativeAudioPlayer(player: av)
        defer { engine.pause() }
        try engine.setRate(3.5); try engine.setVolume(0.25)
        for id in [1, 2] {
            try await engine.load(PlaybackSource(episodeID: id, title: "Real fixture", podcastTitle: "Test",
                url: try XCTUnwrap(URL(string: address)), position: 0))
            let deadline = Date().addingTimeInterval(10)
            while engine.snapshot.status != "playing" && Date() < deadline { try await Task.sleep(nanoseconds: 50_000_000) }
            XCTAssertEqual(engine.snapshot.status, "playing")
            XCTAssertGreaterThan(try XCTUnwrap(engine.snapshot.duration), 15)
            XCTAssertEqual(av.rate, 3.5); XCTAssertEqual(av.volume, 0.25)
            let before = engine.snapshot.position
            try engine.setVolume(0)
            try await Task.sleep(nanoseconds: 150_000_000)
            XCTAssertGreaterThan(engine.snapshot.position, before)
            XCTAssertEqual(av.volume, 0)
            try engine.setVolume(0.25); try engine.setRate(1.25)
            XCTAssertEqual(av.rate, 1.25)
            engine.pause(); try engine.setRate(3.5)
            XCTAssertEqual(av.rate, 0, "Changing rate while paused must not resume")
        }
    }

    @MainActor func testPreferencesDriveAVPlayerAndReopenWithoutAutoplay() throws {
        let suite = "LintinPlaybackTest.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = PlaybackPreferencesStore(defaults: defaults)
        let av = AVPlayer()
        let engine = NativeAudioPlayer(player: av, preferences: store)
        try engine.setRate(3.5)
        try engine.setVolume(0.25)
        XCTAssertEqual(av.volume, 0.25)
        XCTAssertEqual(av.rate, 0, "Changing preferences cannot start playback")
        XCTAssertNil(av.currentItem)
        XCTAssertEqual(engine.snapshot.rate, 3.5)
        XCTAssertEqual(engine.snapshot.volume, 0.25)
        let reopenedAV = AVPlayer()
        let reopened = NativeAudioPlayer(player: reopenedAV,
            preferences: PlaybackPreferencesStore(defaults: try XCTUnwrap(UserDefaults(suiteName: suite))))
        XCTAssertEqual(reopened.snapshot.rate, 3.5)
        XCTAssertEqual(reopened.snapshot.volume, 0.25)
        XCTAssertEqual(reopenedAV.volume, 0.25)
        XCTAssertEqual(reopenedAV.rate, 0)
        XCTAssertNil(reopenedAV.currentItem)
        reopened.mediaServicesReset()
        XCTAssertEqual(reopened.snapshot.volume, 0.25)
        XCTAssertEqual(reopened.snapshot.rate, 3.5)
        XCTAssertEqual(reopened.snapshot.status, "idle")
    }

    @MainActor func testInvalidSettingsDoNotChangeNativeStateOrSavedValues() throws {
        let suite = "LintinPlaybackTest.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = PlaybackPreferencesStore(defaults: defaults)
        let av = AVPlayer(); let engine = NativeAudioPlayer(player: av, preferences: store)
        try engine.setRate(1.25); try engine.setVolume(0.75)
        var events = 0; engine.onSnapshot = { _ in events += 1 }
        for rate: Float in [.nan, .infinity, -.infinity, 0.49, 3.51] { XCTAssertThrowsError(try engine.setRate(rate)) }
        for volume: Float in [.nan, .infinity, -.infinity, -0.01, 1.01] { XCTAssertThrowsError(try engine.setVolume(volume)) }
        XCTAssertEqual(events, 0)
        XCTAssertEqual(store.load().rate, 1.25); XCTAssertEqual(store.load().volume, 0.75)
        XCTAssertEqual(av.volume, 0.75); XCTAssertEqual(av.rate, 0)
        try engine.setVolume(0); XCTAssertEqual(av.volume, 0)
        try engine.setVolume(1); XCTAssertEqual(av.volume, 1)
        try engine.setRate(0.5); XCTAssertEqual(engine.snapshot.rate, 0.5)
    }

    @MainActor func testCorruptStoredPreferencesFallBackWithoutReadingOtherSettings() throws {
        let suite = "LintinPlaybackTest.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = PlaybackPreferencesStore(defaults: defaults)
        for json in ["garbage", "{}", "{\"rate\":8,\"volume\":1}", "{\"rate\":1,\"volume\":-1}", "{\"rate\":true,\"volume\":1}"] {
            defaults.set(Data(json.utf8), forKey: "lintin.playback.preferences.v1")
            XCTAssertEqual(store.load().rate, 1); XCTAssertEqual(store.load().volume, 1)
        }
    }
}
