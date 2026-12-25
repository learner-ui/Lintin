import XCTest
@testable import LintinCore

private struct ImportPublicationValidator: DownloadMediaValidating {
    func validate(_ url: URL) async throws {
        guard try Data(contentsOf: url) == Data("fixture".utf8) else { throw DownloadError.invalidFile }
    }
}

/// Inert bytes and fault injection verify storage semantics, not real decoding or device lifecycle.
final class AudioImportPublicationTests: XCTestCase {
    private func fixture() throws -> (URL, URL, LibraryDatabase, URL, AudioImportService) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let url = root.appendingPathComponent("library.sqlite")
        let writer = try NativeDatabaseWriter(url: url)
        let db = try LibraryDatabase(url: url, writer: writer)
        let original = root.appendingPathComponent("original.mp3")
        try Data("fixture".utf8).write(to: original)
        let service = try AudioImportService(databaseURL: url, writer: writer, validator: ImportPublicationValidator())
        return (root, url, db, original, service)
    }

    private func pending(_ db: LibraryDatabase, attempt: String = UUID().uuidString) throws -> URL {
        let source = db.importedAudioRoot.appendingPathComponent(".publication." + attempt)
        try Data("fixture".utf8).write(to: source)
        let metadata = try AudioImportMetadata(title: "Saved title", description: "Description", keywords: "Keywords", speakers: "Speaker")
        try db.prepareAudioImportPublication(.init(attempt: attempt, title: metadata.title, bytes: 7, metadata: metadata))
        return source
    }

    func testSQLFailureAfterPromotionRetainsSourceAndReopenPublishesOnce() async throws {
        let (root, url, db, original, service) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let draft = try await service.prepareAudio(from: original)
        try db.execute("CREATE TRIGGER reject_commit BEFORE DELETE ON audio_import_publications BEGIN SELECT RAISE(ABORT,'fixture'); END")
        do {
            _ = try await service.commitAudio(token: draft.token, metadata: AudioImportMetadata(title: "Saved title", keywords: "Keep"))
            XCTFail("Expected rollback after file promotion")
        } catch LibraryDatabaseError.sqlite {}
        XCTAssertTrue(try db.episodes().isEmpty)
        XCTAssertEqual(try db.audioImportPublications().count, 1)
        let retained = db.importedAudioRoot.appendingPathComponent(".publication." + draft.token)
        XCTAssertEqual(try Data(contentsOf: retained), try Data(contentsOf: original))
        try db.execute("DROP TRIGGER reject_commit")
        let reopened = try AudioImportService(databaseURL: url, writer: db.writer, validator: ImportPublicationValidator())
        XCTAssertTrue(FileManager.default.fileExists(atPath: retained.path))
        try await reopened.recoverPublications()
        let id = try XCTUnwrap(db.importedEpisode(attempt: draft.token))
        let replay = try await reopened.commitAudio(token: draft.token, metadata: AudioImportMetadata(title: "Late edit"))
        XCTAssertEqual(id, replay)
        XCTAssertEqual(try db.episodes().count, 1)
        XCTAssertEqual(try db.episodes().first?.title, "Saved title")
        XCTAssertEqual(try db.query("SELECT keywords FROM audio_import_metadata"), [["Keep"]])
        XCTAssertEqual(try db.availableImportedAudio(episodeID: id)?.attempt, draft.token)
        XCTAssertTrue(try db.audioImportPublications().isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: retained.path))
        XCTAssertEqual(try Data(contentsOf: original), Data("fixture".utf8))
    }

    func testNavigationCleanupRetainsAcceptedSaveForRecovery() async throws {
        let (root, url, db, original, service) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let draft = try await service.prepareAudio(from: original)
        try db.execute("CREATE TRIGGER reject_episode BEFORE INSERT ON imported_audio BEGIN SELECT RAISE(ABORT,'fixture'); END")
        do { _ = try await service.commitAudio(token: draft.token, metadata: AudioImportMetadata(title: "Accepted")); XCTFail() } catch {}
        try await service.discardAudio(token: draft.token) // Form unmount: release draft only.
        XCTAssertEqual(try db.audioImportPublications().map(\.attempt), [draft.token])
        XCTAssertFalse(FileManager.default.fileExists(atPath: db.importedAudioRoot.appendingPathComponent(".incoming." + draft.token).path))
        try db.execute("DROP TRIGGER reject_episode")
        let reopened = try AudioImportService(databaseURL: url, writer: db.writer, validator: ImportPublicationValidator())
        try await reopened.recoverPublications()
        XCTAssertEqual(try db.episodes().first?.title, "Accepted")
        XCTAssertEqual(try db.episodes().count, 1)
        XCTAssertEqual(try Data(contentsOf: original), Data("fixture".utf8))
    }

    func testCheckpointBeforeMetadataAndOrphanedFinalAreRecovered() async throws {
        let (root, url, db, _, _) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let attempt = UUID().uuidString
        let source = try pending(db, attempt: attempt)
        let files = try ManagedAudioFiles(root: db.importedAudioRoot)
        let orphan = try files.location(episodeID: 99, attempt: attempt)
        try FileManager.default.createDirectory(at: orphan.deletingLastPathComponent(), withIntermediateDirectories: true)
        try FileManager.default.linkItem(at: source, to: orphan)
        let reopened = try AudioImportService(databaseURL: url, writer: db.writer, validator: ImportPublicationValidator())
        XCTAssertFalse(FileManager.default.fileExists(atPath: orphan.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: source.path))
        try await reopened.recoverPublications()
        try await reopened.recoverPublications()
        XCTAssertEqual(try db.episodes().count, 1)
        XCTAssertEqual(try db.episodes().first?.description, "Description")
        XCTAssertEqual(try db.query("SELECT keywords,speakers FROM audio_import_metadata"), [["Keywords", "Speaker"]])
    }

    func testDiscardInvalidatesAcceptedSaveBeforeRestart() async throws {
        let (root, url, db, original, service) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let draft = try await service.prepareAudio(from: original)
        try db.execute("CREATE TRIGGER reject_episode BEFORE INSERT ON imported_audio BEGIN SELECT RAISE(ABORT,'fixture'); END")
        do { _ = try await service.commitAudio(token: draft.token, metadata: AudioImportMetadata(title: "Discard")); XCTFail() } catch {}
        XCTAssertEqual(try db.audioImportPublications().count, 1)
        try await service.discardAudio(token: draft.token, cancelPendingSave: true)
        try db.execute("DROP TRIGGER reject_episode")
        let reopened = try AudioImportService(databaseURL: url, writer: db.writer, validator: ImportPublicationValidator())
        try await reopened.recoverPublications()
        do { _ = try await reopened.commitAudio(token: draft.token, metadata: AudioImportMetadata(title: "Late")); XCTFail() }
        catch LibraryDatabaseError.invalidInput {}
        XCTAssertTrue(try db.audioImportPublications().isEmpty)
        XCTAssertTrue(try db.episodes().isEmpty)
        XCTAssertEqual(try Data(contentsOf: original), Data("fixture".utf8))
    }

    func testInvalidPendingFileDoesNotBlockIndependentValidRecoveryOrNewImport() async throws {
        let (root, _, db, original, service) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let invalid = UUID().uuidString, valid = UUID().uuidString
        let source = try pending(db, attempt: invalid)
        try Data("invalid".utf8).write(to: source) // Same length, media validation must still reject.
        _ = try pending(db, attempt: valid)
        do { try await service.recoverPublications(); XCTFail("Corrupt file accepted") } catch DownloadError.invalidFile {}
        XCTAssertNil(try db.importedEpisode(attempt: invalid))
        XCTAssertNotNil(try db.importedEpisode(attempt: valid))
        XCTAssertEqual(try db.audioImportPublications().map(\.attempt), [invalid])
        XCTAssertTrue(FileManager.default.fileExists(atPath: source.path), "Retain failed unique source for diagnosis")
        _ = try await service.importAudio(from: original, title: "Independent import")
        XCTAssertEqual(try db.episodes().count, 2)
    }

    func testCheckpointFailureKeepsDraftAndDoesNotAutoPublish() async throws {
        let (root, _, db, original, service) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let draft = try await service.prepareAudio(from: original)
        try db.execute("CREATE TRIGGER reject_checkpoint BEFORE INSERT ON audio_import_publications BEGIN SELECT RAISE(ABORT,'fixture'); END")
        do { _ = try await service.commitAudio(token: draft.token, metadata: AudioImportMetadata(title: "Retry")); XCTFail() } catch {}
        XCTAssertTrue(try db.audioImportPublications().isEmpty)
        XCTAssertTrue(try db.episodes().isEmpty)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: db.importedAudioRoot.path), [".incoming." + draft.token])
        try db.execute("DROP TRIGGER reject_checkpoint")
        _ = try await service.commitAudio(token: draft.token, metadata: AudioImportMetadata(title: "Retry"))
        XCTAssertEqual(try db.episodes().count, 1)
    }

    func testSymlinkPublicationCannotReadOrDeleteExternalFile() async throws {
        let (root, url, db, original, _) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let source = try pending(db)
        try FileManager.default.removeItem(at: source)
        try FileManager.default.createSymbolicLink(at: source, withDestinationURL: original)
        let reopened = try AudioImportService(databaseURL: url, writer: db.writer, validator: ImportPublicationValidator())
        do { try await reopened.recoverPublications(); XCTFail("Symlink accepted") } catch DownloadError.invalidFile {}
        XCTAssertTrue(try db.episodes().isEmpty)
        XCTAssertEqual(try Data(contentsOf: original), Data("fixture".utf8))
    }

    func testSchemaSixteenMigrationRollsBackAndPreservesImportedIdentity() throws {
        let (root, url, db, _, _) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let id = try db.insertImportedAudio(title: "Existing", attempt: UUID().uuidString, bytes: 7)
        try db.savePlayback(episodeID: id, position: 42, updatedAt: 1)
        try removeAIContentForLegacyFixture(db)
        try db.execute("DROP TABLE imported_audio_removals")
        try db.execute("DROP TABLE audio_import_publications")
        try db.execute("PRAGMA user_version=16")
        try db.execute("CREATE VIEW audio_import_publications AS SELECT id FROM episodes")
        XCTAssertThrowsError(try LibraryDatabase(url: url, writer: db.writer))
        XCTAssertEqual(try db.query("PRAGMA user_version"), [["16"]])
        XCTAssertEqual(try db.query("SELECT position FROM playback WHERE episode_id=?", [String(id)]).first?[0].flatMap(Double.init), 42)
        try db.execute("DROP VIEW audio_import_publications")
        let migrated = try LibraryDatabase(url: url, writer: db.writer)
        XCTAssertEqual(try migrated.query("PRAGMA user_version"), [["47"]])
        XCTAssertEqual(try migrated.episodes().first?.id, id)
        XCTAssertEqual(try migrated.episodes().first?.audioOrigin, "imported")
    }
}
