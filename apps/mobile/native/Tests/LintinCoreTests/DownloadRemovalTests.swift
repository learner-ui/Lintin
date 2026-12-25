import XCTest
@testable import LintinCore

/// Inert local bytes exercise file/SQL recovery, not media decoding or device playback.
final class DownloadRemovalTests: XCTestCase {
    private func fixture() throws -> (URL, URL, LibraryDatabase, ManagedAudioFiles, String) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let url = root.appendingPathComponent("library.sqlite")
        let db = try LibraryDatabase(url: url)
        try db.saveFeed(feedURL: "https://example.com/feed", title: "Retain", episodes: [
            .init(guid: "one", title: "One", audioURL: "https://example.com/one.mp3"),
            .init(guid: "two", title: "Two", audioURL: "https://example.com/two.mp3")
        ], refreshedAt: 1, subscribe: true)
        try db.savePlayback(episodeID: 1, position: 42, updatedAt: 1)
        let files = try ManagedAudioFiles(root: db.audioRoot)
        let attempt = try db.reserveDownload(episodeID: 1).attempt
        let path = try files.location(episodeID: 1, attempt: attempt)
        try FileManager.default.createDirectory(at: path.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("fixture".utf8).write(to: path)
        try db.transitionDownload(attempt: attempt, state: "DOWNLOADED", bytes: 7)
        return (root, url, db, files, attempt)
    }

    func testIntentSurvivesReopenAndRecoveryIsIdempotent() async throws {
        let (root, url, db, files, attempt) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let first = try db.prepareDownloadRemoval(episodeID: 1)
        XCTAssertEqual(try db.prepareDownloadRemoval(episodeID: 1), first)
        XCTAssertEqual(try files.byteCount(episodeID: 1, attempt: attempt), 7)
        XCTAssertThrowsError(try db.playbackSource(episodeID: 1)) { error in
            guard case DownloadError.inUse = error else { return XCTFail("Unexpected error \(error)") }
        }
        let reopened = try DownloadStorage(databaseURL: url, audioRoot: db.audioRoot)
        try await reopened.reconcile(liveAttempts: [])
        XCTAssertEqual(try db.download(episodeID: 1)?.state, "STREAM_ONLY")
        XCTAssertTrue(try db.pendingDownloadRemovals().isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: try files.location(episodeID: 1, attempt: attempt).path))
        let revision = try db.downloadSnapshot().revision
        try await reopened.reconcile(liveAttempts: [])
        try await reopened.remove(episodeID: 1)
        XCTAssertEqual(try db.downloadSnapshot().revision, revision)
        XCTAssertEqual(try db.episodes().count, 2)
        XCTAssertEqual(try db.episodes().first(where: { $0.id == 1 })?.positionSeconds, 42)
    }

    func testDatabaseFailureAfterFileDeleteRetainsIntentForNextLaunch() async throws {
        let (root, url, db, files, attempt) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        try db.execute("CREATE TRIGGER removal_fault BEFORE UPDATE ON downloads BEGIN SELECT RAISE(ABORT,'fixture'); END")
        let store = try DownloadStorage(databaseURL: url, audioRoot: db.audioRoot)
        do { try await store.remove(episodeID: 1); XCTFail("Expected SQL failure") } catch {}
        XCTAssertFalse(FileManager.default.fileExists(atPath: try files.location(episodeID: 1, attempt: attempt).path))
        XCTAssertEqual(try db.pendingDownloadRemovals().count, 1)
        XCTAssertEqual(try db.download(episodeID: 1)?.state, "DOWNLOADED")
        try db.execute("DROP TRIGGER removal_fault")
        let reopened = try DownloadStorage(databaseURL: url, audioRoot: db.audioRoot)
        try await reopened.reconcile(liveAttempts: [])
        XCTAssertEqual(try db.download(episodeID: 1)?.state, "STREAM_ONLY")
        XCTAssertTrue(try db.pendingDownloadRemovals().isEmpty)
    }

    func testIntentWriteFailureAndActiveDownloadNeverDeleteFiles() async throws {
        let (root, url, db, files, attempt) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try DownloadStorage(databaseURL: url, audioRoot: db.audioRoot)
        try db.execute("CREATE TRIGGER intent_fault BEFORE INSERT ON download_removals BEGIN SELECT RAISE(ABORT,'fixture'); END")
        do { try await store.remove(episodeID: 1); XCTFail("Expected intent failure") } catch {}
        XCTAssertEqual(try files.byteCount(episodeID: 1, attempt: attempt), 7)
        XCTAssertTrue(try db.pendingDownloadRemovals().isEmpty)
        try db.execute("DROP TRIGGER intent_fault")
        try db.execute("UPDATE downloads SET state='DOWNLOADING' WHERE episode_id=1")
        do { try await store.remove(episodeID: 1); XCTFail("Expected active download rejection") }
        catch { guard case DownloadError.inUse = error else { return XCTFail("Unexpected error \(error)") } }
        XCTAssertEqual(try files.byteCount(episodeID: 1, attempt: attempt), 7)
        XCTAssertTrue(try db.pendingDownloadRemovals().isEmpty)
    }

    func testOldIntentCannotRemoveNewAttemptOrOverwriteItsRecord() async throws {
        let (root, url, db, files, old) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        _ = try db.prepareDownloadRemoval(episodeID: 1)
        let newer = UUID().uuidString
        try Data("newdata".utf8).write(to: files.location(episodeID: 1, attempt: newer))
        try db.execute("UPDATE downloads SET attempt=? WHERE episode_id=1", [newer])
        let store = try DownloadStorage(databaseURL: url, audioRoot: db.audioRoot)
        try await store.reconcile(liveAttempts: [])
        XCTAssertEqual(try db.download(episodeID: 1)?.attempt, newer)
        XCTAssertEqual(try db.download(episodeID: 1)?.state, "DOWNLOADED")
        XCTAssertEqual(try files.byteCount(episodeID: 1, attempt: newer), 7)
        XCTAssertFalse(FileManager.default.fileExists(atPath: try files.location(episodeID: 1, attempt: old).path))
        XCTAssertTrue(try db.pendingDownloadRemovals().isEmpty)
    }

    func testSymlinkFailurePreservesIntentAndNeverDeletesOutsideRoot() async throws {
        let (root, url, db, files, attempt) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let directory = try files.location(episodeID: 1, attempt: attempt).deletingLastPathComponent()
        let outside = root.appendingPathComponent("outside")
        try FileManager.default.moveItem(at: directory, to: outside)
        try FileManager.default.createSymbolicLink(at: directory, withDestinationURL: outside)
        let store = try DownloadStorage(databaseURL: url, audioRoot: db.audioRoot)
        do { try await store.remove(episodeID: 1); XCTFail("Expected path rejection") } catch {}
        XCTAssertEqual(try db.pendingDownloadRemovals().count, 1)
        XCTAssertTrue(FileManager.default.fileExists(atPath: outside.appendingPathComponent(attempt + ".audio").path))
        try FileManager.default.removeItem(at: directory)
        try FileManager.default.moveItem(at: outside, to: directory)
        try await store.reconcile(liveAttempts: [])
        XCTAssertTrue(try db.pendingDownloadRemovals().isEmpty)
    }

    func testVersionFourteenMigrationRollsBackAndPreservesAssets() throws {
        let (root, url, db, files, attempt) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        try removeAIContentForLegacyFixture(db)
        try db.execute("DROP TABLE imported_audio_removals")
        try db.execute("DROP TABLE audio_import_publications")
        try db.execute("DROP TABLE download_publications")
        try db.execute("DROP TABLE download_removals")
        try db.execute("PRAGMA user_version=14")
        try db.execute("CREATE VIEW download_removals AS SELECT id FROM episodes")
        XCTAssertThrowsError(try LibraryDatabase(url: url))
        XCTAssertEqual(try db.query("PRAGMA user_version"), [["14"]])
        XCTAssertEqual(try files.byteCount(episodeID: 1, attempt: attempt), 7)
        try db.execute("DROP VIEW download_removals")
        let reopened = try LibraryDatabase(url: url)
        XCTAssertEqual(try reopened.query("PRAGMA user_version"), [["47"]])
        XCTAssertEqual(try reopened.download(episodeID: 1)?.state, "DOWNLOADED")
        XCTAssertEqual(try reopened.episodes().first(where: { $0.id == 1 })?.positionSeconds, 42)
    }
}
