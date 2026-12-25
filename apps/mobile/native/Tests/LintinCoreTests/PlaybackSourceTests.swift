import XCTest
@testable import LintinCore

extension LibraryDatabaseTests {
    func testPlaybackSourceResolvesOnlyStoredHTTPSourceAndPosition() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            try db.saveFeed(feedURL: "https://example.com/feed", title: "播客", episodes: [
                .init(guid: "audio", title: "音频", audioURL: "https://example.com/audio.mp3"),
                .init(guid: "none", title: "无音源")
            ], refreshedAt: 1)
            let items = try db.episodes()
            let id = try XCTUnwrap(items.first { $0.title == "音频" }?.id)
            try db.savePlayback(episodeID: id, position: 123, updatedAt: 1)
            let source = try db.playbackSource(episodeID: id)
            XCTAssertEqual(source.url.absoluteString, "https://example.com/audio.mp3")
            XCTAssertEqual(source.position, 123)
            XCTAssertEqual(source.podcastTitle, "播客")
            try db.execute("UPDATE podcasts SET artwork_url='https://example.com/podcast.jpg'")
            XCTAssertEqual(try db.playbackSource(episodeID: id).artworkURL?.absoluteString, "https://example.com/podcast.jpg")
            try db.execute("UPDATE episodes SET artwork_url='https://example.com/episode.jpg' WHERE id=?", [String(id)])
            XCTAssertEqual(try db.playbackSource(episodeID: id).artworkURL?.absoluteString, "https://example.com/episode.jpg")
            XCTAssertThrowsError(try db.playbackSource(episodeID: 999))
            XCTAssertThrowsError(try db.playbackSource(episodeID: XCTUnwrap(items.first { $0.title == "无音源" }?.id)))
            try db.execute("UPDATE episodes SET audio_url='file:///etc/passwd' WHERE id=?", [String(id)])
            XCTAssertThrowsError(try db.playbackSource(episodeID: id))
        }
    }
}

final class NativeAudioPlayerTests: XCTestCase {
    @MainActor func testSessionAndSequenceCoverSnapshotsAndEventsWithoutStartingMedia() throws {
        let player = NativeAudioPlayer()
        let first = player.snapshot
        XCTAssertEqual(first.schemaVersion, 1)
        XCTAssertNotNil(UUID(uuidString: first.sessionId))
        let second = player.snapshot
        XCTAssertEqual(second.sessionId, first.sessionId)
        XCTAssertGreaterThan(second.sequence, first.sequence)
        var emitted: NativePlaybackSnapshot?
        player.onSnapshot = { emitted = $0 }
        try player.setRate(1.5)
        let event = try XCTUnwrap(emitted)
        XCTAssertEqual(event.sessionId, first.sessionId)
        XCTAssertGreaterThan(event.sequence, second.sequence)
        let reply = player.snapshot
        XCTAssertGreaterThan(reply.sequence, event.sequence)
        XCTAssertEqual(reply.status, "idle")
        XCTAssertNil(reply.episodeID)
        let reconnected = NativeAudioPlayer().snapshot
        XCTAssertNotEqual(reconnected.sessionId, first.sessionId)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(reply)) as? [String: Any])
        XCTAssertEqual(json["schemaVersion"] as? Int, 1)
        XCTAssertEqual(json["sessionId"] as? String, first.sessionId)
        XCTAssertEqual(json["sequence"] as? Int, reply.sequence)
        XCTAssertNil(json["revision"], "Do not publish a second obsolete ordering contract")
    }

    @MainActor func testIdleControlsRejectInvalidSeekRateAndSource() async throws {
        let player = NativeAudioPlayer()
        XCTAssertEqual(player.snapshot.status, "idle")
        XCTAssertNil(player.snapshot.episodeID)
        for rate: Float in [0, -1, .infinity, .nan, 4] { XCTAssertThrowsError(try player.setRate(rate)) }
        try player.setRate(1.5)
        XCTAssertEqual(player.snapshot.rate, 1.5)
        XCTAssertEqual(player.snapshot.status, "idle", "Rate must not start a missing item")
        do { try await player.resume(); XCTFail("Resumed without item") } catch {}
        do { try await player.seek(to: 10); XCTFail("Seeked without item") } catch {}
        let invalid = PlaybackSource(episodeID: 1, title: "invalid", podcastTitle: "test",
            url: URL(fileURLWithPath: "/tmp/not-authorized.mp3"), position: 0)
        do { try await player.load(invalid); XCTFail("Unmanaged file accepted") } catch {}
        XCTAssertEqual(player.snapshot.status, "idle")
        player.pause()
        XCTAssertEqual(player.snapshot.position, 0)
    }
}
