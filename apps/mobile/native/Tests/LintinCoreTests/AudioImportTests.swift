import AVFoundation
import XCTest
@testable import LintinCore

private actor ImportValidationGate: DownloadMediaValidating {
    let entered: XCTestExpectation
    private var continuation: CheckedContinuation<Void, Never>?
    init(_ entered: XCTestExpectation) { self.entered = entered }
    func validate(_ url: URL) async throws {
        await withCheckedContinuation { continuation in self.continuation = continuation; entered.fulfill() }
    }
    func release() { continuation?.resume(); continuation = nil }
}

final class AudioImportTests: XCTestCase {
    @MainActor func testRealImportCopiesDecodesPersistsAndPlaysWithoutRemoteURL() async throws {
        guard let audio = ProcessInfo.processInfo.environment["LINTIN_AUDIO_FILE"] else { throw XCTSkip("Provide real audio fixture") }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let dbURL = root.appendingPathComponent("library.sqlite")
        let source = URL(fileURLWithPath: audio)
        let originalSize = try source.resourceValues(forKeys: [.fileSizeKey]).fileSize
        let importer = try AudioImportService(databaseURL: dbURL)
        let id = try await importer.importAudio(from: source, title: "导入真实音频")
        let db = try LibraryDatabase(url: dbURL)
        let episode = try XCTUnwrap(db.episodes().first)
        XCTAssertEqual(episode.id, id); XCTAssertTrue(episode.hasLocalAudio); XCTAssertNil(episode.remoteAudioUrl)
        XCTAssertEqual(episode.audioOrigin, "imported")
        XCTAssertTrue(try db.subscriptions().isEmpty); XCTAssertTrue(try db.downloads().isEmpty)
        let playback = try db.playbackSource(episodeID: id)
        XCTAssertTrue(playback.url.isFileURL); try playback.validate()
        XCTAssertThrowsError(try db.playbackSource(episodeID: id, preferLocal: false))
        XCTAssertEqual(try source.resourceValues(forKeys: [.fileSizeKey]).fileSize, originalSize)
        _ = try AudioImportService(databaseURL: dbURL)
        XCTAssertTrue(FileManager.default.fileExists(atPath: playback.url.path))
        let asset = AVURLAsset(url: playback.url)
        let duration = try await asset.load(.duration).seconds
        XCTAssertGreaterThan(duration, 0)
        let player = AVPlayer(); player.isMuted = true
        let engine = NativeAudioPlayer(player: player)
        defer { engine.pause() }
        try await engine.load(playback)
        let deadline = Date().addingTimeInterval(10)
        while engine.snapshot.position < 0.2 && Date() < deadline { try await Task.sleep(nanoseconds: 50_000_000) }
        XCTAssertEqual(engine.snapshot.status, "playing")
        XCTAssertGreaterThan(engine.snapshot.position, 0.2)
        XCTAssertNil(playback.remoteFallback)
    }

    func testInvalidAudioLeavesNoEpisodeAndPreservesOriginal() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let source = root.appendingPathComponent("invalid.mp3")
        try Data("not audio".utf8).write(to: source)
        let url = root.appendingPathComponent("library.sqlite")
        let importer = try AudioImportService(databaseURL: url)
        do { _ = try await importer.importAudio(from: source, title: "Invalid"); XCTFail("Invalid media imported") } catch {}
        let db = try LibraryDatabase(url: url)
        XCTAssertTrue(try db.episodes().isEmpty)
        XCTAssertEqual(try Data(contentsOf: source), Data("not audio".utf8))
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: db.importedAudioRoot.path).isEmpty)
    }

    func testCrashRecoveryRemovesOnlyUncommittedGeneratedFiles() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("library.sqlite")
        let db = try LibraryDatabase(url: url)
        let files = try ManagedAudioFiles(root: db.importedAudioRoot)
        let pending = files.root.appendingPathComponent(".incoming." + UUID().uuidString)
        try Data([1]).write(to: pending)
        let unknown = files.root.appendingPathComponent("keep.txt"); try Data([2]).write(to: unknown)
        let attempt = UUID().uuidString
        let orphan = try files.location(episodeID: 99, attempt: attempt)
        try FileManager.default.createDirectory(at: orphan.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data([3]).write(to: orphan)
        _ = try AudioImportService(databaseURL: url)
        XCTAssertFalse(FileManager.default.fileExists(atPath: pending.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: orphan.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: unknown.path))
    }

    func testVersionEightMigrationPreservesLibraryAndProgress() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("library.sqlite")
        do {
            let db = try LibraryDatabase(url: url)
            try db.saveFeed(feedURL: "https://example.com/feed", title: "Existing", episodes: [.init(guid: "one", title: "One")], refreshedAt: 1)
            try db.savePlayback(episodeID: 1, position: 19, updatedAt: 1)
            try db.execute("DROP TABLE imported_audio")
            try removeLibraryMetadataForLegacyFixture(db)
            try db.execute("PRAGMA user_version=8")
        }
        let migrated = try LibraryDatabase(url: url)
        XCTAssertEqual(try migrated.query("PRAGMA user_version"), [["47"]])
        XCTAssertEqual(try migrated.episodes().first?.positionSeconds, 19)
        XCTAssertTrue(try migrated.query("SELECT * FROM imported_audio").isEmpty)
    }

    func testCancellationDuringValidationCannotPublishAndRejectsConcurrentImport() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let source = root.appendingPathComponent("source.wav"); try Data([1, 2, 3]).write(to: source)
        let entered = expectation(description: "validator entered")
        let gate = ImportValidationGate(entered)
        let url = root.appendingPathComponent("library.sqlite")
        let service = try AudioImportService(databaseURL: url, validator: gate)
        let operation = Task { try await service.importAudio(from: source, title: "Cancelled") }
        await fulfillment(of: [entered], timeout: 5)
        do { _ = try await service.importAudio(from: source, title: "Duplicate"); XCTFail("Concurrent import accepted") }
        catch DownloadError.inUse {}
        operation.cancel(); await gate.release()
        do { _ = try await operation.value; XCTFail("Cancelled import published") } catch is CancellationError {}
        let db = try LibraryDatabase(url: url)
        XCTAssertTrue(try db.episodes().isEmpty)
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: db.importedAudioRoot.path).isEmpty)
        XCTAssertEqual(try Data(contentsOf: source), Data([1, 2, 3]))
    }

    func testDatabaseFailureAfterDecodeRollsBackMetadataAndRetainsSource() async throws {
        guard let audio = ProcessInfo.processInfo.environment["LINTIN_AUDIO_FILE"] else { throw XCTSkip("Provide real audio fixture") }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("library.sqlite")
        let db = try LibraryDatabase(url: url)
        try db.execute("CREATE TRIGGER fail_import BEFORE INSERT ON imported_audio BEGIN SELECT RAISE(ABORT,'fixture failure'); END")
        let service = try AudioImportService(databaseURL: url)
        do { _ = try await service.importAudio(from: URL(fileURLWithPath: audio), title: "Failed"); XCTFail("Expected storage failure") }
        catch LibraryDatabaseError.sqlite {}
        XCTAssertTrue(try db.episodes().isEmpty)
        XCTAssertTrue(try db.query("SELECT * FROM podcasts").isEmpty)
        let pending = try XCTUnwrap(db.audioImportPublications().first)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: db.importedAudioRoot.path), [".publication." + pending.attempt])
        XCTAssertTrue(FileManager.default.fileExists(atPath: audio))
        try db.execute("DROP TRIGGER fail_import")
        try await service.recoverPublications()
        XCTAssertEqual(try db.episodes().count, 1)
        XCTAssertTrue(try db.audioImportPublications().isEmpty)
    }
}
