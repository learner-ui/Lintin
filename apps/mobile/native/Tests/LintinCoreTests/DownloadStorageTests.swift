import Foundation
import XCTest
@testable import LintinCore

private struct FixtureValidator: DownloadMediaValidating {
    func validate(_ url: URL) async throws {
        guard try Data(contentsOf: url) == Data("fixture".utf8) else { throw DownloadError.invalidFile }
    }
}

final class DownloadStorageTests: XCTestCase {
    func testResumeBlobIsNativeOnlyAndBoundToFailedSource() async throws {
        let (directory, dbURL, root) = try fixture()
        defer { try? FileManager.default.removeItem(at: directory) }
        let files = try ManagedAudioFiles(root: root)
        let store = try DownloadStorage(databaseURL: dbURL, audioRoot: root, validator: FixtureValidator())
        let first = try await store.begin(episodeID: 1)
        let blob = Data("opaque-system-fixture".utf8)
        try await store.fail(attempt: first.attempt, resumeData: blob)
        let path = try files.checkedLocation(episodeID: 1, attempt: first.attempt, suffix: "resume")
        XCTAssertEqual(try FileManager.default.attributesOfItem(atPath: path.path)[.posixPermissions] as? NSNumber, 0o600)
        let reopened = try DownloadStorage(databaseURL: dbURL, audioRoot: root, validator: FixtureValidator())
        try await reopened.reconcile(liveAttempts: [])
        let retry = try await reopened.begin(episodeID: 1)
        XCTAssertEqual(retry.resumeData, blob)
        XCTAssertFalse(FileManager.default.fileExists(atPath: path.path))
        try await reopened.fail(attempt: retry.attempt, resumeData: blob)
        try LibraryDatabase(url: dbURL).execute("UPDATE episodes SET audio_url='https://example.com/replaced.mp3' WHERE id=1")
        let changed = try await reopened.begin(episodeID: 1)
        XCTAssertNil(changed.resumeData)
        try await reopened.fail(attempt: changed.attempt, cancelled: true, resumeData: blob)
        XCTAssertNil(try files.resumeData(episodeID: 1, attempt: changed.attempt))
        let snapshot = try await reopened.snapshot()
        XCTAssertFalse(String(decoding: try JSONEncoder().encode(snapshot), as: UTF8.self).contains("opaque-system-fixture"))
    }

    func testManagedCleanupKeepsLiveFilesAndUnknownNames() throws {
        let (directory, _, root) = try fixture()
        defer { try? FileManager.default.removeItem(at: directory) }
        let files = try ManagedAudioFiles(root: root)
        let current = UUID().uuidString, stale = UUID().uuidString
        let episode = root.appendingPathComponent("1")
        try FileManager.default.createDirectory(at: episode, withIntermediateDirectories: true)
        let active = try files.location(episodeID: 1, attempt: current, staging: true)
        let orphan = try files.location(episodeID: 1, attempt: stale)
        let probe = episode.appendingPathComponent(UUID().uuidString + ".probe.m4a")
        let unknown = episode.appendingPathComponent("keep-notes.txt")
        for file in [active, orphan, probe, unknown] { try Data("test".utf8).write(to: file) }
        let record = DownloadRecord(episodeID: 1, attempt: current, state: "DOWNLOADING", receivedBytes: 0, expectedBytes: nil, errorCode: nil)
        XCTAssertEqual(try files.cleanOrphans(records: [record]), 1)
        XCTAssertTrue(FileManager.default.fileExists(atPath: active.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: probe.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: unknown.path))
        XCTAssertEqual(try files.cleanOrphans(records: []), 2)
        XCTAssertTrue(FileManager.default.fileExists(atPath: unknown.path))
    }

    func testV5MigrationPreservesDownloadAndRevisionRollsBackWithTransaction() throws {
        let (directory, dbURL, _) = try fixture()
        defer { try? FileManager.default.removeItem(at: directory) }
        var attempt = ""
        do {
            let db = try LibraryDatabase(url: dbURL)
            attempt = try db.reserveDownload(episodeID: 1).attempt
            try db.updateDownloadProgress(attempt: attempt, received: 512, expected: 1024)
            for event in ["insert", "update", "delete"] { try db.execute("DROP TRIGGER downloads_revision_\(event)") }
            try db.execute("DROP TABLE download_revision")
            try removeLibraryMetadataForLegacyFixture(db)
            try db.execute("PRAGMA user_version=5")
            try removeASRSchemaForLegacyFixture(db)
            try db.execute("DROP TABLE provider_profiles")
            try db.execute("DROP TABLE provider_secret_cleanup")
        }
        let db = try LibraryDatabase(url: dbURL)
        XCTAssertEqual(try db.downloads().first?.attempt, attempt)
        XCTAssertEqual(try db.downloads().first?.receivedBytes, 512)
        XCTAssertEqual(try db.downloadSnapshot().revision, 0)
        XCTAssertThrowsError(try db.transaction {
            try db.updateDownloadProgress(attempt: attempt, received: 700, expected: 1024)
            throw DownloadError.invalidFile
        })
        XCTAssertEqual(try db.downloadSnapshot().revision, 0)
        XCTAssertEqual(try db.downloads().first?.receivedBytes, 512)
        try db.updateDownloadProgress(attempt: attempt, received: 600, expected: 1024)
        XCTAssertEqual(try db.downloadSnapshot().revision, 1)
    }

    func testSnapshotRevisionAndStorageAccountingSurviveRemovalAndReopen() async throws {
        let (directory, dbURL, root) = try fixture()
        defer { try? FileManager.default.removeItem(at: directory) }
        let files = try ManagedAudioFiles(root: root)
        let store = try DownloadStorage(databaseURL: dbURL, audioRoot: root, validator: FixtureValidator())
        let initial = try await store.snapshot()
        let request = try await store.begin(episodeID: 1)
        let started = try await store.snapshot()
        XCTAssertGreaterThan(started.revision, initial.revision)
        try stage(files, request: request, directory: directory)
        try await store.complete(episodeID: 1, attempt: request.attempt, statusCode: 200, mimeType: "audio/mpeg")
        let complete = try await store.snapshot()
        XCTAssertGreaterThan(complete.revision, started.revision)
        XCTAssertEqual(complete.downloadedBytes, 7)
        try await store.remove(episodeID: 1)
        let removed = try await store.snapshot()
        XCTAssertGreaterThan(removed.revision, complete.revision)
        XCTAssertEqual(removed.downloadedBytes, 0)
        let reopened = try DownloadStorage(databaseURL: dbURL, audioRoot: root, validator: FixtureValidator())
        let saved = try await reopened.snapshot()
        XCTAssertEqual(saved.revision, removed.revision)
    }

    func testV4MigrationAndProgressDoNotOverwriteNewerBytes() throws {
        let (directory, dbURL, _) = try fixture()
        defer { try? FileManager.default.removeItem(at: directory) }
        do {
            let db = try LibraryDatabase(url: dbURL)
            _ = try db.replaceQueue([1], current: 1)
            try db.execute("DROP TABLE downloads")
            try db.execute("DROP TABLE download_revision")
            try removeLibraryMetadataForLegacyFixture(db)
            try db.execute("PRAGMA user_version=4")
            try removeASRSchemaForLegacyFixture(db)
            try db.execute("DROP TABLE provider_profiles")
            try db.execute("DROP TABLE provider_secret_cleanup")
        }
        let db = try LibraryDatabase(url: dbURL)
        XCTAssertEqual(try db.query("PRAGMA user_version"), [["47"]])
        XCTAssertEqual(try db.playbackQueue().currentEpisodeID, 1)
        XCTAssertEqual(try db.playbackSource(episodeID: 1).position, 42)
        let request = try db.reserveDownload(episodeID: 1)
        try db.updateDownloadProgress(attempt: request.attempt, received: 20, expected: 100)
        try db.updateDownloadProgress(attempt: request.attempt, received: 10, expected: 100)
        XCTAssertEqual(try db.downloads().first?.receivedBytes, 20)
        XCTAssertThrowsError(try db.updateDownloadProgress(attempt: request.attempt, received: -1, expected: nil))
        try db.transitionDownload(attempt: request.attempt, state: "STREAM_ONLY")
        let retry = try db.reserveDownload(episodeID: 1)
        try db.updateDownloadProgress(attempt: request.attempt, received: 99, expected: 100)
        XCTAssertEqual(try db.downloads().first?.attempt, retry.attempt)
        XCTAssertEqual(try db.downloads().first?.receivedBytes, 0)
    }

    private func fixture() throws -> (URL, URL, URL) {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let dbURL = directory.appendingPathComponent("library.sqlite")
        let db = try LibraryDatabase(url: dbURL)
        try db.saveFeed(feedURL: "https://example.com/rss", title: "Feed", episodes: [
            .init(guid: "1", title: "One", audioURL: "https://example.com/audio.mp3")
        ], refreshedAt: 1)
        try db.savePlayback(episodeID: 1, position: 42, updatedAt: 1)
        return (directory, dbURL, directory.appendingPathComponent("podcasts"))
    }

    private func stage(_ files: ManagedAudioFiles, request: DownloadRequest, directory: URL, data: Data = Data("fixture".utf8)) throws {
        let temporary = directory.appendingPathComponent(UUID().uuidString)
        try data.write(to: temporary)
        _ = try files.stage(temporaryURL: temporary, episodeID: request.episodeID, attempt: request.attempt)
    }

    func testCompletionAndDuplicateCallbackKeepFileAndReopenRecord() async throws {
        let (directory, dbURL, root) = try fixture()
        defer { try? FileManager.default.removeItem(at: directory) }
        let files = try ManagedAudioFiles(root: root)
        let store = try DownloadStorage(databaseURL: dbURL, audioRoot: root, validator: FixtureValidator())
        let request = try await store.begin(episodeID: 1)
        do { _ = try await store.begin(episodeID: 1); XCTFail("Duplicate download accepted") } catch {}
        try stage(files, request: request, directory: directory)
        try await store.complete(episodeID: 1, attempt: request.attempt, statusCode: 200, mimeType: "audio/mpeg")
        try stage(files, request: request, directory: directory)
        try await store.complete(episodeID: 1, attempt: request.attempt, statusCode: 200, mimeType: "audio/mpeg")
        XCTAssertEqual(try files.byteCount(episodeID: 1, attempt: request.attempt), 7)
        XCTAssertFalse(FileManager.default.fileExists(atPath: try files.location(episodeID: 1, attempt: request.attempt, staging: true).path))
        let reopened = try DownloadStorage(databaseURL: dbURL, audioRoot: root, validator: FixtureValidator())
        let record = try await reopened.records().first
        XCTAssertEqual(record?.state, "DOWNLOADED")
        XCTAssertEqual(record?.receivedBytes, 7)
        XCTAssertEqual(try LibraryDatabase(url: dbURL).playbackSource(episodeID: 1).position, 42)
        let payload = String(decoding: try JSONEncoder().encode(record), as: UTF8.self)
        XCTAssertFalse(payload.contains(root.path))
        XCTAssertFalse(payload.contains("example.com"))
    }

    func testCancellationAndLateCompletionCannotDamageRetry() async throws {
        let (directory, dbURL, root) = try fixture()
        defer { try? FileManager.default.removeItem(at: directory) }
        let files = try ManagedAudioFiles(root: root)
        let store = try DownloadStorage(databaseURL: dbURL, audioRoot: root, validator: FixtureValidator())
        let old = try await store.begin(episodeID: 1)
        try await store.fail(attempt: old.attempt, cancelled: true)
        let retry = try await store.begin(episodeID: 1)
        try stage(files, request: old, directory: directory)
        do { try await store.complete(episodeID: 1, attempt: old.attempt, statusCode: 200, mimeType: "audio/mpeg"); XCTFail("Stale completion accepted") } catch {}
        let record = try await store.records().first
        XCTAssertEqual(record?.attempt, retry.attempt)
        XCTAssertEqual(record?.state, "DOWNLOADING")
        XCTAssertFalse(FileManager.default.fileExists(atPath: try files.location(episodeID: 1, attempt: old.attempt, staging: true).path))
    }

    func testRejectHTTPErrorAndNonAudioWithoutLeavingFiles() async throws {
        let (directory, dbURL, root) = try fixture()
        defer { try? FileManager.default.removeItem(at: directory) }
        let files = try ManagedAudioFiles(root: root)
        let store = try DownloadStorage(databaseURL: dbURL, audioRoot: root, validator: FixtureValidator())
        for (status, mime, data) in [(404, "audio/mpeg", "fixture"), (200, "text/html", "fixture"), (200, "audio/mpeg", "invalid")] {
            let request = try await store.begin(episodeID: 1)
            try stage(files, request: request, directory: directory, data: Data(data.utf8))
            do { try await store.complete(episodeID: 1, attempt: request.attempt, statusCode: status, mimeType: mime); XCTFail("Invalid download accepted") } catch {}
            let state = try await store.records().first?.state
            XCTAssertEqual(state, "FAILED")
            XCTAssertFalse(FileManager.default.fileExists(atPath: try files.location(episodeID: 1, attempt: request.attempt, staging: true).path))
        }
    }

    func testRecoveryAdoptsValidatedRenameAndDetectsMissingFile() async throws {
        let (directory, dbURL, root) = try fixture()
        defer { try? FileManager.default.removeItem(at: directory) }
        let files = try ManagedAudioFiles(root: root)
        let store = try DownloadStorage(databaseURL: dbURL, audioRoot: root, validator: FixtureValidator())
        let request = try await store.begin(episodeID: 1)
        try stage(files, request: request, directory: directory)
        try files.promote(episodeID: 1, attempt: request.attempt)
        try await store.reconcile(liveAttempts: [])
        let recovered = try await store.records().first
        XCTAssertEqual(recovered?.state, "DOWNLOADED")
        try files.remove(episodeID: 1, attempt: request.attempt)
        try await store.reconcile(liveAttempts: [])
        let missing = try await store.records().first
        XCTAssertEqual(missing?.state, "FAILED")
        XCTAssertEqual(missing?.errorCode, "FILE_MISSING")
        let retry = try await store.begin(episodeID: 1)
        try await store.reconcile(liveAttempts: [retry.attempt])
        let live = try await store.records().first
        XCTAssertEqual(live?.state, "DOWNLOADING")
        try await store.reconcile(liveAttempts: [])
        let lost = try await store.records().first
        XCTAssertEqual(lost?.state, "FAILED")
    }

    func testGeneratedPathsRejectTraversalAndSymlinks() throws {
        let (directory, _, root) = try fixture()
        defer { try? FileManager.default.removeItem(at: directory) }
        let files = try ManagedAudioFiles(root: root)
        XCTAssertThrowsError(try files.location(episodeID: 1, attempt: "../escape"))
        XCTAssertThrowsError(try files.location(episodeID: -1, attempt: UUID().uuidString))
        let outside = directory.appendingPathComponent("outside")
        try FileManager.default.createDirectory(at: outside, withIntermediateDirectories: true)
        try FileManager.default.createSymbolicLink(at: root.appendingPathComponent("1"), withDestinationURL: outside)
        XCTAssertThrowsError(try files.location(episodeID: 1, attempt: UUID().uuidString))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: outside.path), [])
    }

    func testActualAudioValidationAndPersistence() async throws {
        guard let path = ProcessInfo.processInfo.environment["LINTIN_AUDIO_FILE"] else { throw XCTSkip("Provide an authorized real audio fixture") }
        let (directory, dbURL, root) = try fixture()
        defer { try? FileManager.default.removeItem(at: directory) }
        let files = try ManagedAudioFiles(root: root)
        let store = try DownloadStorage(databaseURL: dbURL, audioRoot: root)
        let request = try await store.begin(episodeID: 1)
        try stage(files, request: request, directory: directory, data: Data(contentsOf: URL(fileURLWithPath: path)))
        try await store.complete(episodeID: 1, attempt: request.attempt, statusCode: 200, mimeType: "audio/mp4")
        let record = try await store.records().first
        XCTAssertEqual(record?.state, "DOWNLOADED")
        XCTAssertGreaterThan(try files.byteCount(episodeID: 1, attempt: request.attempt), 0)
    }
}
