import XCTest
@testable import LintinCore

private struct PublicationFixtureValidator: DownloadMediaValidating {
    func validate(_ url: URL) async throws {
        guard try Data(contentsOf: url) == Data("fixture".utf8) else { throw DownloadError.invalidFile }
    }
}

/// Local protocol/fault fixtures, not real media decoding or iPhone lifecycle evidence.
final class DownloadPublicationTests: XCTestCase {
    private func fixture() throws -> (URL, URL, LibraryDatabase, ManagedAudioFiles, DownloadRequest, DownloadStorage) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let url = root.appendingPathComponent("library.sqlite")
        let db = try LibraryDatabase(url: url)
        try db.saveFeed(feedURL: "https://example.com/feed", title: "Retain", episodes: [
            .init(guid: "one", title: "One", audioURL: "https://example.com/one.mp3")
        ], refreshedAt: 1)
        let files = try ManagedAudioFiles(root: db.audioRoot)
        let request = try db.reserveDownload(episodeID: 1)
        let temporary = root.appendingPathComponent("incoming")
        try Data("fixture".utf8).write(to: temporary)
        _ = try files.stage(temporaryURL: temporary, episodeID: 1, attempt: request.attempt)
        let store = try DownloadStorage(databaseURL: url, audioRoot: db.audioRoot, validator: PublicationFixtureValidator())
        return (root,url,db,files,request,store)
    }

    func testCommitFailureKeepsValidatedFileAndIntentUntilReopen() async throws {
        let (root,url,db,files,request,store) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        try db.execute("CREATE TRIGGER publication_fault BEFORE UPDATE ON downloads WHEN NEW.state='DOWNLOADED' BEGIN SELECT RAISE(ABORT,'fixture'); END")
        do { try await store.complete(episodeID: 1, attempt: request.attempt, statusCode: 200, mimeType: "audio/mpeg"); XCTFail("Expected SQL failure") } catch {}
        XCTAssertEqual(try files.byteCount(episodeID: 1, attempt: request.attempt), 7)
        XCTAssertEqual(try db.downloadPublications().count, 1)
        XCTAssertEqual(try db.download(episodeID: 1)?.state, "DOWNLOADING")
        try await store.fail(attempt: request.attempt)
        XCTAssertEqual(try files.byteCount(episodeID: 1, attempt: request.attempt), 7, "late transport failure cannot erase validated bytes")
        try db.execute("DROP TRIGGER publication_fault")
        let reopened = try DownloadStorage(databaseURL: url, audioRoot: db.audioRoot, validator: PublicationFixtureValidator())
        try await reopened.reconcile(liveAttempts: [])
        XCTAssertEqual(try db.download(episodeID: 1)?.state, "DOWNLOADED")
        XCTAssertTrue(try db.downloadPublications().isEmpty)
        let revision = try db.downloadSnapshot().revision
        try await reopened.complete(episodeID: 1, attempt: request.attempt, statusCode: 200, mimeType: "audio/mpeg")
        XCTAssertEqual(try db.downloadSnapshot().revision, revision)
    }

    func testCheckpointBeforeRenameRevalidatesAndPublishesStagedFile() async throws {
        let (root,_,db,files,request,store) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        try db.prepareDownloadPublication(episodeID: 1, attempt: request.attempt, bytes: 7)
        try await store.reconcile(liveAttempts: [])
        XCTAssertEqual(try db.download(episodeID: 1)?.state, "DOWNLOADED")
        XCTAssertEqual(try files.byteCount(episodeID: 1, attempt: request.attempt), 7)
        XCTAssertTrue(try db.downloadPublications().isEmpty)
    }

    func testLegacyRenamedFileAlsoSurvivesRecoveryCommitFailure() async throws {
        let (root,_,db,files,request,store) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        try files.promote(episodeID: 1, attempt: request.attempt)
        try db.execute("CREATE TRIGGER publication_fault BEFORE UPDATE ON downloads WHEN NEW.state='DOWNLOADED' BEGIN SELECT RAISE(ABORT,'fixture'); END")
        do { try await store.reconcile(liveAttempts: []); XCTFail("Expected commit failure") } catch {}
        XCTAssertEqual(try files.byteCount(episodeID: 1, attempt: request.attempt), 7)
        XCTAssertEqual(try db.downloadPublications().count, 1)
        try db.execute("DROP TRIGGER publication_fault")
        try await store.reconcile(liveAttempts: [])
        XCTAssertEqual(try db.download(episodeID: 1)?.state, "DOWNLOADED")
        XCTAssertTrue(try db.downloadPublications().isEmpty)
    }

    func testCorruptCheckpointBecomesRetryableFailureWithoutPublishing() async throws {
        let (root,_,db,files,request,store) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        try db.prepareDownloadPublication(episodeID: 1, attempt: request.attempt, bytes: 7)
        try Data("invalid".utf8).write(to: files.location(episodeID: 1, attempt: request.attempt, staging: true))
        try await store.reconcile(liveAttempts: [])
        XCTAssertEqual(try db.download(episodeID: 1)?.state, "FAILED")
        XCTAssertEqual(try db.download(episodeID: 1)?.errorCode, "INVALID_DOWNLOAD")
        XCTAssertTrue(try db.downloadPublications().isEmpty)
        let retry = try await store.begin(episodeID: 1)
        XCTAssertNotEqual(retry.attempt, request.attempt)
    }

    func testExplicitCancellationInvalidatesPublicationAndLateCompletion() async throws {
        let (root,_,db,files,request,store) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        try db.prepareDownloadPublication(episodeID: 1, attempt: request.attempt, bytes: 7)
        try await store.fail(attempt: request.attempt, cancelled: true)
        do { try await store.complete(episodeID: 1, attempt: request.attempt, statusCode: 200, mimeType: "audio/mpeg"); XCTFail("Cancelled attempt revived") } catch {}
        try await store.reconcile(liveAttempts: [])
        XCTAssertEqual(try db.download(episodeID: 1)?.state, "STREAM_ONLY")
        XCTAssertTrue(try db.downloadPublications().isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: try files.location(episodeID: 1, attempt: request.attempt, staging: true).path))
    }

    func testOldPublicationCannotReplaceNewAttempt() async throws {
        let (root,_,db,files,request,store) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        try db.prepareDownloadPublication(episodeID: 1, attempt: request.attempt, bytes: 7)
        let newer = UUID().uuidString
        try db.execute("UPDATE downloads SET attempt=? WHERE episode_id=1", [newer])
        try await store.reconcile(liveAttempts: [newer])
        XCTAssertEqual(try db.download(episodeID: 1)?.attempt, newer)
        XCTAssertEqual(try db.download(episodeID: 1)?.state, "DOWNLOADING")
        XCTAssertTrue(try db.downloadPublications().isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: try files.location(episodeID: 1, attempt: request.attempt, staging: true).path))
    }

    func testSchemaFifteenUpgradeRollsBackWithoutLosingDeletionIntent() throws {
        let (root,url,db,_,request,_) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        try db.execute("UPDATE downloads SET state='FAILED' WHERE episode_id=1")
        _ = try db.prepareDownloadRemoval(episodeID: 1)
        try removeAIContentForLegacyFixture(db)
        try db.execute("DROP TABLE imported_audio_removals")
        try db.execute("DROP TABLE audio_import_publications")
        try db.execute("DROP TABLE download_publications")
        try db.execute("PRAGMA user_version=15")
        try db.execute("CREATE VIEW download_publications AS SELECT id FROM episodes")
        XCTAssertThrowsError(try LibraryDatabase(url: url))
        XCTAssertEqual(try db.query("PRAGMA user_version"), [["15"]])
        XCTAssertEqual(try db.pendingDownloadRemovals().first?.attempt, request.attempt)
        try db.execute("DROP VIEW download_publications")
        let reopened = try LibraryDatabase(url: url)
        XCTAssertEqual(try reopened.query("PRAGMA user_version"), [["47"]])
        XCTAssertEqual(try reopened.pendingDownloadRemovals().first?.attempt, request.attempt)
    }
}
