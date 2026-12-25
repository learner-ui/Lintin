import AVFoundation
import XCTest
@testable import LintinCore

private actor RemovalGate {
    let entered: XCTestExpectation
    private var continuation: CheckedContinuation<Void, Never>?
    init(_ entered: XCTestExpectation) { self.entered = entered }
    func wait() async { await withCheckedContinuation { continuation in self.continuation = continuation; entered.fulfill() } }
    func release() { continuation?.resume(); continuation = nil }
}

final class LocalPlaybackTests: XCTestCase {
    /// Real decoded podcast bytes with an injected system disconnect event.
    /// This proves recovery/clock/intent handling, not the user's proxy health.
    @MainActor func testDisconnectRecoversOnceAndExplicitPlayRebuildsAfterAnotherFailure() async throws {
        let (directory, dbURL, _, _, _) = try await fixture()
        defer { try? FileManager.default.removeItem(at: directory) }
        let db = try LibraryDatabase(url: dbURL), av = AVPlayer()
        av.isMuted = true
        let engine = NativeAudioPlayer(player: av)
        defer { engine.pause() }
        try await engine.load(db.playbackSource(episodeID: 1))
        try await waitForPlayback(engine)
        try await engine.seek(to: 2)
        let original = try XCTUnwrap(av.currentItem)
        NotificationCenter.default.post(name: .AVPlayerItemFailedToPlayToEndTime, object: original,
            userInfo: [AVPlayerItemFailedToPlayToEndTimeErrorKey: URLError(.networkConnectionLost) as NSError])
        let recoveryDeadline = Date().addingTimeInterval(5)
        while av.currentItem === original && Date() < recoveryDeadline { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertFalse(av.currentItem === original)
        try await waitForPlayback(engine, after: 2)
        XCTAssertNil(engine.snapshot.error)

        let recovered = try XCTUnwrap(av.currentItem)
        NotificationCenter.default.post(name: .AVPlayerItemFailedToPlayToEndTime, object: recovered,
            userInfo: [AVPlayerItemFailedToPlayToEndTimeErrorKey: URLError(.networkConnectionLost) as NSError])
        try await Task.sleep(for: .milliseconds(500))
        XCTAssertEqual(engine.snapshot.status, "failed", "Automatic retries are bounded per Play intent")
        XCTAssertTrue(av.currentItem === recovered)
        let failedPosition = engine.snapshot.position
        try await engine.resume()
        XCTAssertFalse(av.currentItem === recovered, "Explicit Play creates a usable item even if the failed-to-end item still reports ready")
        try await waitForPlayback(engine, after: failedPosition)
        XCTAssertNil(engine.snapshot.error)
    }

    @MainActor func testPauseCancelsPendingDisconnectRecovery() async throws {
        let (directory, dbURL, _, _, _) = try await fixture()
        defer { try? FileManager.default.removeItem(at: directory) }
        let db = try LibraryDatabase(url: dbURL), av = AVPlayer()
        av.isMuted = true
        let engine = NativeAudioPlayer(player: av)
        defer { engine.pause() }
        try await engine.load(db.playbackSource(episodeID: 1))
        try await waitForPlayback(engine)
        let original = try XCTUnwrap(av.currentItem)
        NotificationCenter.default.post(name: .AVPlayerItemFailedToPlayToEndTime, object: original,
            userInfo: [AVPlayerItemFailedToPlayToEndTimeErrorKey: URLError(.timedOut) as NSError])
        let deadline = Date().addingTimeInterval(1)
        while engine.snapshot.status != "loading" && Date() < deadline { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(engine.snapshot.status, "loading")
        engine.pause()
        try await Task.sleep(for: .milliseconds(600))
        XCTAssertTrue(av.currentItem === original)
        XCTAssertEqual(av.rate, 0)
        XCTAssertEqual(engine.snapshot.status, "paused")
    }

    @MainActor private func waitForPlayback(_ engine: NativeAudioPlayer, after position: Double = 0) async throws {
        let deadline = Date().addingTimeInterval(10)
        while (engine.snapshot.status != "playing" || engine.snapshot.position < position + 0.1) && Date() < deadline {
            try await Task.sleep(for: .milliseconds(25))
        }
        XCTAssertEqual(engine.snapshot.status, "playing")
        XCTAssertGreaterThan(engine.snapshot.position, position)
        XCTAssertGreaterThan(try XCTUnwrap(engine.snapshot.duration), 2)
    }
    /// No media loaded: verifies command exclusion and release after failure, not AVPlayer file release.
    @MainActor func testImportedRemovalBarrierWithoutMediaFixture() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("library.sqlite")
        let db = try LibraryDatabase(url: url)
        let service = try FeedRefreshService(databaseURL: url, writer: db.writer)
        let controller = NativeQueueController(engine: NativeAudioPlayer(), repository: service)
        let entered = expectation(description: "Imported removal barrier active")
        let gate = RemovalGate(entered)
        let removal = Task { @MainActor in
            try await controller.removeLocalAudio(episodeID: 1) {
                await gate.wait()
                throw DownloadError.invalidFile
            }
        }
        await fulfillment(of: [entered], timeout: 5)
        do { try await controller.play(1); XCTFail() } catch DownloadError.inUse {}
        do { try await controller.step(forward: true); XCTFail() } catch DownloadError.inUse {}
        do { try await controller.restore(); XCTFail() } catch DownloadError.inUse {}
        do { try await controller.removeLocalAudio(episodeID: 1) {}; XCTFail() } catch DownloadError.inUse {}
        await gate.release()
        do { try await removal.value; XCTFail() } catch DownloadError.invalidFile {}
        try await controller.restore()
        try await controller.removeLocalAudio(episodeID: 1) {}
        XCTAssertNil(try db.playbackQueue().currentEpisodeID)
    }

    @MainActor func testDeletionBarrierRejectsPlaybackAndRecoversAfterFailure() async throws {
        let (directory, dbURL, _, _, _) = try await fixture()
        defer { try? FileManager.default.removeItem(at: directory) }
        let engine = NativeAudioPlayer()
        let service = try FeedRefreshService(databaseURL: dbURL)
        let controller = NativeQueueController(engine: engine, repository: service)
        let entered = expectation(description: "Removal barrier active")
        let gate = RemovalGate(entered)
        let removal = Task { @MainActor in
            try await controller.removeDownload(episodeID: 1) {
                await gate.wait()
                throw DownloadError.invalidFile
            }
        }
        await fulfillment(of: [entered], timeout: 5)
        do { try await controller.play(1); XCTFail("Playback entered removal barrier") } catch DownloadError.inUse {}
        do { try await controller.step(forward: true); XCTFail("Queue advanced during removal") } catch DownloadError.inUse {}
        await gate.release()
        do { try await removal.value; XCTFail("Expected deletion failure") } catch DownloadError.invalidFile {}
        try await controller.restore()
        let queue = try await service.playbackQueue()
        XCTAssertNil(queue.currentEpisodeID, "Rejected playback must not mutate selection")
    }

    private func fixture() async throws -> (URL, URL, ManagedAudioFiles, DownloadStorage, DownloadRequest) {
        guard let path = ProcessInfo.processInfo.environment["LINTIN_AUDIO_FILE"] else { throw XCTSkip("Provide authorized local audio") }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let dbURL = directory.appendingPathComponent("library.sqlite")
        let root = directory.appendingPathComponent("podcasts")
        do {
            let db = try LibraryDatabase(url: dbURL)
            try db.saveFeed(feedURL: "https://example.com/rss", title: "Offline test", episodes: [
                .init(guid: "1", title: "Local audio", audioURL: "http://127.0.0.1:9/unavailable.mp3")
            ], refreshedAt: 1)
        }
        let storage = try DownloadStorage(databaseURL: dbURL, audioRoot: root)
        let request = try await storage.begin(episodeID: 1)
        let files = try ManagedAudioFiles(root: root)
        let temporary = directory.appendingPathComponent("fixture.m4a")
        try FileManager.default.copyItem(at: URL(fileURLWithPath: path), to: temporary)
        _ = try files.stage(temporaryURL: temporary, episodeID: 1, attempt: request.attempt)
        try await storage.complete(episodeID: 1, attempt: request.attempt, statusCode: 200, mimeType: "audio/mp4")
        return (directory, dbURL, files, storage, request)
    }

    @MainActor func testOfflinePlayerActuallyAdvancesAndDeletionReleasesFile() async throws {
        let (directory, dbURL, files, storage, request) = try await fixture()
        defer { try? FileManager.default.removeItem(at: directory) }
        let db = try LibraryDatabase(url: dbURL)
        let local = try db.playbackSource(episodeID: 1)
        XCTAssertTrue(local.url.isFileURL)
        XCTAssertEqual(local.url.pathExtension, "m4a")
        XCTAssertTrue(try db.episodes()[0].hasLocalAudio)
        let avPlayer = AVPlayer(); avPlayer.isMuted = true
        let engine = NativeAudioPlayer(player: avPlayer)
        defer { engine.pause() }
        let service = try FeedRefreshService(databaseURL: dbURL)
        let controller = NativeQueueController(engine: engine, repository: service)
        try await controller.play(1)
        let deadline = Date().addingTimeInterval(10)
        while engine.snapshot.position < 0.2 && Date() < deadline { try await Task.sleep(nanoseconds: 50_000_000) }
        XCTAssertEqual(engine.snapshot.status, "playing")
        XCTAssertGreaterThan(engine.snapshot.position, 0.2)
        XCTAssertGreaterThan(try XCTUnwrap(engine.snapshot.duration), 1)
        XCTAssertTrue((avPlayer.currentItem?.asset as? AVURLAsset)?.url.isFileURL == true)
        try await controller.removeDownload(episodeID: 1) {
            await MainActor.run { XCTAssertNil(avPlayer.currentItem, "File must be released before removal") }
            try await storage.remove(episodeID: 1)
        }
        XCTAssertEqual(engine.snapshot.status, "paused")
        XCTAssertGreaterThan(engine.snapshot.position, 0.2)
        XCTAssertNil(avPlayer.currentItem, "Deletion must not automatically request the remote URL")
        XCTAssertFalse(try db.episodes()[0].hasLocalAudio)
        XCTAssertEqual(try db.playbackSource(episodeID: 1).url.absoluteString, "http://127.0.0.1:9/unavailable.mp3")
        XCTAssertEqual(try db.playbackQueue().currentEpisodeID, 1)
        XCTAssertEqual(try db.episodes().count, 1)
        XCTAssertFalse(FileManager.default.fileExists(atPath: local.url.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: try files.location(episodeID: 1, attempt: request.attempt).path))
    }

    func testMissingFileFallsBackAndLocalWorksWithoutRemoteMetadata() async throws {
        let (directory, dbURL, files, _, request) = try await fixture()
        defer { try? FileManager.default.removeItem(at: directory) }
        let db = try LibraryDatabase(url: dbURL)
        try db.execute("UPDATE episodes SET audio_url=NULL WHERE id=1")
        XCTAssertTrue(try db.playbackSource(episodeID: 1).url.isFileURL)
        try db.execute("UPDATE episodes SET audio_url='http://127.0.0.1:9/unavailable.mp3' WHERE id=1")
        try files.remove(episodeID: 1, attempt: request.attempt)
        XCTAssertFalse(try db.playbackSource(episodeID: 1).url.isFileURL)
        XCTAssertFalse(try db.episodes()[0].hasLocalAudio)
        XCTAssertEqual(try db.downloads().first?.errorCode, "FILE_MISSING")
    }

    func testPlaybackLinkCannotBeSubstitutedWithAnotherFile() async throws {
        let (directory, dbURL, _, _, _) = try await fixture()
        defer { try? FileManager.default.removeItem(at: directory) }
        let db = try LibraryDatabase(url: dbURL)
        let local = try db.playbackSource(episodeID: 1)
        try FileManager.default.removeItem(at: local.url)
        try Data("other".utf8).write(to: local.url)
        XCTAssertThrowsError(try local.validate())
        XCTAssertFalse(try db.playbackSource(episodeID: 1).url.isFileURL)
    }
}
