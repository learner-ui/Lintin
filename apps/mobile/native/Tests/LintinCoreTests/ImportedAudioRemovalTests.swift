import XCTest
@testable import LintinCore

private struct RemovalFixtureValidator: DownloadMediaValidating {
    func validate(_ url: URL) async throws {
        guard try Data(contentsOf: url) == Data("fixture".utf8) else { throw DownloadError.invalidFile }
    }
}

/// Storage tests use inert bytes. They do not prove media decoding or device playback.
final class ImportedAudioRemovalTests: XCTestCase {
    private func fixture() async throws -> (URL, URL, LibraryDatabase, AudioImportService, Int, String) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let url = root.appendingPathComponent("library.sqlite")
        let db = try LibraryDatabase(url: url)
        let original = root.appendingPathComponent("original.mp3")
        try Data("fixture".utf8).write(to: original)
        let service = try AudioImportService(databaseURL: url, writer: db.writer, validator: RemovalFixtureValidator())
        let draft = try await service.prepareAudio(from: original)
        let id = try await service.commitAudio(token: draft.token, metadata: AudioImportMetadata(
            title: "Keep title", description: "Keep description", keywords: "Keep keywords", speakers: "Keep speakers"))
        return (root, url, db, service, id, draft.token)
    }

    func testManagementProjectionDistinguishesPendingRemovedAndMissingWithoutHistoricalBytes() async throws {
        let (root, _, db, service, id, attempt) = try await fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let available = try await service.audioState(episodeID: id)
        XCTAssertEqual(available.status, "available"); XCTAssertEqual(available.bytes, 7)
        let files = try ManagedAudioFiles(root: db.importedAudioRoot)
        let location = try files.location(episodeID: id, attempt: attempt)
        try FileManager.default.removeItem(at: location)
        let missing = try await service.audioState(episodeID: id)
        XCTAssertEqual(missing.status, "missing"); XCTAssertNil(missing.bytes)
        _ = try db.prepareImportedAudioRemoval(episodeID: id, expectedAttempt: attempt)
        let pending = try await service.audioState(episodeID: id)
        XCTAssertEqual(pending.status, "removalPending"); XCTAssertNil(pending.bytes)
        try await service.removeAudio(episodeID: id, expectedAttempt: attempt)
        let removed = try await service.audioState(episodeID: id)
        XCTAssertEqual(removed.status, "removed"); XCTAssertNil(removed.bytes)
        XCTAssertEqual(try db.query("SELECT byte_count FROM imported_audio"), [["7"]])
        let encoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(removed)) as! [String: Any]
        XCTAssertEqual(Set(encoded.keys), ["schemaVersion","episodeID","status"])
        XCTAssertThrowsError(try db.importedAudioState(episodeID: 0))
        XCTAssertThrowsError(try db.importedAudioState(episodeID: id + 100))
    }

    func testRemovalKeepsMetadataTranscriptQueueAndReceiptWithoutRevival() async throws {
        let (root, _, db, service, id, attempt) = try await fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        try db.savePlayback(episodeID: id, position: 42, updatedAt: 1)
        let state = try db.setLibraryState(episodeID: id, field: .starred, value: true, expectedRevision: 0)
        // Seed a real transcript through its repository; no provider request or local-file ASR claim.
        let config = ProviderConfiguration(id: UUID().uuidString, scope: .asr, provider: .assemblyAI,
            name: "Fixture", baseURL: "https://example.com/v2", model: "fixture", enabled: true)
        try db.writeProvider(config, account: "fixture-only", revision: 1)
        try db.execute("UPDATE episodes SET audio_url='https://example.com/fixture.mp3' WHERE id=?", [String(id)])
        let queue = try db.enqueue(id, next: true)
        let task = UUID().uuidString
        _ = try db.reserveASR(id: task, episodeID: id, provider: config, providerRevision: 1, confirmed: true)
        _ = try db.beginASRSubmission(id: task)
        let transcript = try db.publishASRTranscript(id: task, result: .init(rawResponse: Data("{}".utf8),
            spans: [.init(start: 0, end: 2, text: "Keep transcript", speaker: "speaker")], language: "en"))
        try db.execute("UPDATE episodes SET audio_url=NULL WHERE id=?", [String(id)])
        let segments = try db.transcriptSegments(episodeID: id, taskID: task)
        let raw = try db.query("SELECT raw_json FROM transcript_assets")
        try await service.removeAudio(episodeID: id, expectedAttempt: attempt)
        try await service.removeAudio(episodeID: id, expectedAttempt: attempt)
        let episode = try XCTUnwrap(db.episodes().first)
        XCTAssertEqual(episode.title, "Keep title"); XCTAssertEqual(episode.description, "Keep description")
        XCTAssertEqual(episode.audioOrigin, "imported"); XCTAssertFalse(episode.hasLocalAudio)
        XCTAssertNil(episode.remoteAudioUrl); XCTAssertEqual(episode.positionSeconds, 42)
        XCTAssertEqual(try db.query("SELECT keywords,speakers FROM audio_import_metadata"), [["Keep keywords","Keep speakers"]])
        XCTAssertEqual(try db.libraryUserState(episodeID: id), state)
        XCTAssertEqual(try db.playbackQueue(), queue)
        XCTAssertEqual(try db.transcript(episodeID: id), transcript)
        XCTAssertEqual(try db.transcriptSegments(episodeID: id, taskID: task), segments)
        XCTAssertEqual(try db.query("SELECT raw_json FROM transcript_assets"), raw)
        XCTAssertThrowsError(try db.playbackSource(episodeID: id))
        let replay = try await service.commitAudio(token: attempt, metadata: AudioImportMetadata(title: "Late save"))
        XCTAssertEqual(replay, id); XCTAssertNil(try db.availableImportedAudio(episodeID: id))
        XCTAssertEqual(try db.episodes().count, 1)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent("original.mp3")), Data("fixture".utf8))
    }

    func testPreparedIntentReopensAndRemovesEveryManagedAlias() async throws {
        let (root, url, db, _, id, attempt) = try await fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let files = try ManagedAudioFiles(root: db.importedAudioRoot)
        let final = try files.location(episodeID: id, attempt: attempt)
        let aliases = ["partial","resume","playback.mp3"].map { final.deletingLastPathComponent().appendingPathComponent(attempt + "." + $0) }
            + [".incoming.",".publication."].map { files.root.appendingPathComponent($0 + attempt) }
        for alias in aliases { try FileManager.default.linkItem(at: final, to: alias) }
        try db.prepareAudioImportPublication(.init(attempt: attempt, title: "Stale", bytes: 7, metadata: nil))
        _ = try db.prepareImportedAudioRemoval(episodeID: id, expectedAttempt: attempt)
        XCTAssertNil(try db.availableImportedAudio(episodeID: id))
        XCTAssertTrue(try db.audioImportPublications().isEmpty)
        XCTAssertTrue(FileManager.default.fileExists(atPath: final.path))
        let reopened = try AudioImportService(databaseURL: url, writer: db.writer, validator: RemovalFixtureValidator())
        try await reopened.recoverStorage()
        for path in aliases + [final] { XCTAssertFalse(FileManager.default.fileExists(atPath: path.path), path.lastPathComponent) }
        XCTAssertTrue(try db.pendingImportedAudioRemovals().isEmpty)
        XCTAssertEqual(try db.query("SELECT completed FROM imported_audio_removals"), [["1"]])
        try await reopened.recoverStorage()
        XCTAssertEqual(try db.episodes().count, 1)
    }

    func testSQLFailureAfterFileRemovalRemainsRecoverable() async throws {
        let (root, url, db, service, id, attempt) = try await fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let file = try ManagedAudioFiles(root: db.importedAudioRoot).location(episodeID: id, attempt: attempt)
        try db.execute("CREATE TRIGGER removal_fault BEFORE UPDATE ON imported_audio_removals BEGIN SELECT RAISE(ABORT,'fixture'); END")
        do { try await service.removeAudio(episodeID: id, expectedAttempt: attempt); XCTFail() } catch LibraryDatabaseError.sqlite {}
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
        XCTAssertEqual(try db.pendingImportedAudioRemovals().count, 1)
        XCTAssertNil(try db.availableImportedAudio(episodeID: id))
        try db.execute("DROP TRIGGER removal_fault")
        let reopened = try AudioImportService(databaseURL: url, writer: db.writer, validator: RemovalFixtureValidator())
        try await reopened.recoverStorage()
        XCTAssertTrue(try db.pendingImportedAudioRemovals().isEmpty)
        XCTAssertEqual(try db.importedEpisode(attempt: attempt), id)
    }

    func testIntentFailureAndStaleIdentityPreserveFile() async throws {
        let (root, _, db, service, id, attempt) = try await fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        try db.execute("CREATE TRIGGER intent_fault BEFORE INSERT ON imported_audio_removals BEGIN SELECT RAISE(ABORT,'fixture'); END")
        do { try await service.removeAudio(episodeID: id, expectedAttempt: attempt); XCTFail() } catch LibraryDatabaseError.sqlite {}
        XCTAssertNotNil(try db.availableImportedAudio(episodeID: id))
        XCTAssertTrue(try db.pendingImportedAudioRemovals().isEmpty)
        try db.execute("DROP TRIGGER intent_fault")
        do { try await service.removeAudio(episodeID: id, expectedAttempt: UUID().uuidString); XCTFail() } catch LibraryDatabaseError.invalidInput {}
        XCTAssertNotNil(try db.availableImportedAudio(episodeID: id))
        do { _ = try await service.removalAttempt(episodeID: id + 1); XCTFail() } catch LibraryDatabaseError.invalidInput {}
    }

    func testOldIntentCannotDeleteReplacementAttempt() async throws {
        let (root, url, db, _, id, attempt) = try await fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let files = try ManagedAudioFiles(root: db.importedAudioRoot)
        _ = try db.prepareImportedAudioRemoval(episodeID: id, expectedAttempt: attempt)
        let newer = UUID().uuidString
        try Data("newdata".utf8).write(to: files.location(episodeID: id, attempt: newer))
        try db.execute("UPDATE imported_audio SET attempt=? WHERE episode_id=?", [newer,String(id)])
        let reopened = try AudioImportService(databaseURL: url, writer: db.writer, validator: RemovalFixtureValidator())
        try await reopened.recoverStorage()
        XCTAssertEqual(try db.availableImportedAudio(episodeID: id)?.attempt, newer)
        XCTAssertEqual(try files.byteCount(episodeID: id, attempt: newer), 7)
        XCTAssertFalse(FileManager.default.fileExists(atPath: try files.location(episodeID: id, attempt: attempt).path))
        XCTAssertTrue(try db.pendingImportedAudioRemovals().isEmpty)
    }

    func testSymlinkCannotDeleteOutsideRootAndCanRetryAfterRepair() async throws {
        let (root, _, db, service, id, attempt) = try await fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let file = try ManagedAudioFiles(root: db.importedAudioRoot).location(episodeID: id, attempt: attempt)
        let directory = file.deletingLastPathComponent(), outside = root.appendingPathComponent("outside")
        try FileManager.default.moveItem(at: directory, to: outside)
        try FileManager.default.createSymbolicLink(at: directory, withDestinationURL: outside)
        do { try await service.removeAudio(episodeID: id, expectedAttempt: attempt); XCTFail() } catch DownloadError.invalidFile {}
        XCTAssertEqual(try Data(contentsOf: outside.appendingPathComponent(file.lastPathComponent)), Data("fixture".utf8))
        XCTAssertEqual(try db.pendingImportedAudioRemovals().count, 1)
        try FileManager.default.removeItem(at: directory)
        try FileManager.default.moveItem(at: outside, to: directory)
        try await service.removeAudio(episodeID: id, expectedAttempt: attempt)
        XCTAssertTrue(try db.pendingImportedAudioRemovals().isEmpty)
    }

    func testFailedRemovalDoesNotBlockIndependentRecoveryOrLibrary() async throws {
        let (root, url, db, service, id, attempt) = try await fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let original = root.appendingPathComponent("original.mp3")
        let other = try await service.importAudio(from: original, title: "Other removal")
        let otherAttempt = try await service.removalAttempt(episodeID: other)
        _ = try db.prepareImportedAudioRemoval(episodeID: id, expectedAttempt: attempt)
        _ = try db.prepareImportedAudioRemoval(episodeID: other, expectedAttempt: otherAttempt)
        let directory = db.importedAudioRoot.appendingPathComponent(String(id))
        let outside = root.appendingPathComponent("outside")
        try FileManager.default.moveItem(at: directory, to: outside)
        try FileManager.default.createSymbolicLink(at: directory, withDestinationURL: outside)
        let pending = UUID().uuidString
        try FileManager.default.copyItem(at: original, to: db.importedAudioRoot.appendingPathComponent(".publication." + pending))
        try db.prepareAudioImportPublication(.init(attempt: pending, title: "Accepted save", bytes: 7, metadata: nil))
        let reopened = try AudioImportService(databaseURL: url, writer: db.writer, validator: RemovalFixtureValidator())
        do { try await reopened.recoverStorage(); XCTFail() } catch DownloadError.invalidFile {}
        XCTAssertEqual(try db.pendingImportedAudioRemovals().map(\.episodeID), [id])
        XCTAssertNil(try db.availableImportedAudio(episodeID: other))
        XCTAssertNotNil(try db.importedEpisode(attempt: pending))
        XCTAssertEqual(try db.episodes().count, 3)
        XCTAssertEqual(try Data(contentsOf: outside.appendingPathComponent(attempt + ".audio")), Data("fixture".utf8))
        _ = try await reopened.importAudio(from: original, title: "Independent new import")
        XCTAssertEqual(try db.episodes().count, 4)
        try FileManager.default.removeItem(at: directory)
        try FileManager.default.moveItem(at: outside, to: directory)
        try await reopened.recoverStorage()
        XCTAssertTrue(try db.pendingImportedAudioRemovals().isEmpty)
        XCTAssertTrue(try db.audioImportPublications().isEmpty)
    }

    func testSchemaSeventeenFailurePreservesPublicationAndIdentity() async throws {
        let (root, url, db, _, id, attempt) = try await fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let pending = UUID().uuidString
        try db.prepareAudioImportPublication(.init(attempt: pending, title: "Pending", bytes: 7, metadata: nil))
        try removeAIContentForLegacyFixture(db)
        try db.execute("DROP TABLE imported_audio_removals")
        try db.execute("PRAGMA user_version=17")
        try db.execute("CREATE VIEW imported_audio_removals AS SELECT id FROM episodes")
        XCTAssertThrowsError(try LibraryDatabase(url: url, writer: db.writer))
        XCTAssertEqual(try db.query("PRAGMA user_version"), [["17"]])
        XCTAssertEqual(try db.importedEpisode(attempt: attempt), id)
        XCTAssertEqual(try db.audioImportPublications().map(\.attempt), [pending])
        try db.execute("DROP VIEW imported_audio_removals")
        let migrated = try LibraryDatabase(url: url, writer: db.writer)
        XCTAssertEqual(try migrated.query("PRAGMA user_version"), [["47"]])
        XCTAssertNotNil(try migrated.availableImportedAudio(episodeID: id))
        XCTAssertEqual(try migrated.audioImportPublications().map(\.attempt), [pending])
    }
}
