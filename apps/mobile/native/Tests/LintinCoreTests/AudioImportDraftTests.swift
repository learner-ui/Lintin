import XCTest
@testable import LintinCore

private struct ImportFixtureValidator: DownloadMediaValidating {
    func validate(_ url: URL) async throws {}
}

/// Storage protocol tests with inert bytes; these do not claim AVFoundation decoding/playback.
final class AudioImportDraftTests: XCTestCase {
    func testStagedRealAudioDecodesOnlyOnSaveAndRetainsOriginal() async throws {
        guard let audio = ProcessInfo.processInfo.environment["LINTIN_AUDIO_FILE"] else { throw XCTSkip("Provide real audio fixture") }
        let (root, url, _) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let source = URL(fileURLWithPath: audio)
        let size = try source.resourceValues(forKeys: [.fileSizeKey]).fileSize
        let service = try AudioImportService(databaseURL: url)
        let draft = try await service.prepareAudio(from: source)
        let db = try LibraryDatabase(url: url)
        XCTAssertTrue(try db.episodes().isEmpty)
        let id = try await service.commitAudio(token: draft.token, metadata: AudioImportMetadata(title: "Real staged audio"))
        let playback = try db.playbackSource(episodeID: id)
        try playback.validate()
        try await AudioDownloadValidator().validate(playback.url)
        XCTAssertEqual(try source.resourceValues(forKeys: [.fileSizeKey]).fileSize, size)
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: db.importedAudioRoot.path).allSatisfy { !$0.hasPrefix(".incoming.") })
    }

    func testDecodeFailureKeepsSelectionUntilExplicitDiscard() async throws {
        let (root, url, source) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let service = try AudioImportService(databaseURL: url)
        let draft = try await service.prepareAudio(from: source)
        do { _ = try await service.commitAudio(token: draft.token, metadata: AudioImportMetadata(title: "Invalid media")); XCTFail("Invalid bytes published") }
        catch {}
        let db = try LibraryDatabase(url: url)
        XCTAssertTrue(try db.episodes().isEmpty)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: db.importedAudioRoot.path).count, 1)
        try await service.discardAudio(token: draft.token)
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: db.importedAudioRoot.path).isEmpty)
    }

    private func fixture() throws -> (URL, URL, URL) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let source = root.appendingPathComponent("original.mp3")
        try Data([1, 2, 3, 4]).write(to: source)
        return (root, root.appendingPathComponent("library.sqlite"), source)
    }

    func testSelectionDoesNotPublishAndExplicitCommitPersistsMetadataIdempotently() async throws {
        let (root, url, source) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let writer = try NativeDatabaseWriter(url: url)
        let service = try AudioImportService(databaseURL: url, writer: writer, validator: ImportFixtureValidator())
        let draft = try await service.prepareAudio(from: source)
        XCTAssertEqual(draft.name, "original.mp3"); XCTAssertEqual(draft.bytes, 4)
        XCTAssertNotNil(UUID(uuidString: draft.token))
        let db = try LibraryDatabase(url: url, writer: writer)
        XCTAssertTrue(try db.episodes().isEmpty)
        let metadata = try AudioImportMetadata(title: "  标题 ", description: " 说明 ", keywords: "关键词", speakers: "甲,乙")
        let id = try await service.commitAudio(token: draft.token, metadata: metadata)
        let replay = try await service.commitAudio(token: draft.token, metadata: metadata)
        XCTAssertEqual(replay, id); XCTAssertEqual(try db.episodes().count, 1)
        XCTAssertEqual(try db.episodes().first?.title, "标题")
        XCTAssertEqual(try db.episodes().first?.description, "说明")
        XCTAssertEqual(try db.query("SELECT keywords,speakers FROM audio_import_metadata"), [["关键词", "甲,乙"]])
        let reopened = try AudioImportService(databaseURL: url, writer: writer, validator: ImportFixtureValidator())
        let retried = try await reopened.commitAudio(token: draft.token, metadata: metadata)
        XCTAssertEqual(retried, id)
        XCTAssertEqual(try Data(contentsOf: source), Data([1, 2, 3, 4]))
    }

    func testDiscardReplacementUnknownTokenAndRestartNeverPublish() async throws {
        let (root, url, source) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let service = try AudioImportService(databaseURL: url, validator: ImportFixtureValidator())
        let first = try await service.prepareAudio(from: source)
        let second = try await service.prepareAudio(from: source)
        let metadata = try AudioImportMetadata(title: "Title")
        for token in [first.token, "../../outside", UUID().uuidString] {
            do { _ = try await service.commitAudio(token: token, metadata: metadata); XCTFail("Unknown receipt accepted") }
            catch LibraryDatabaseError.invalidInput {}
        }
        try await service.discardAudio(token: first.token) // stale cleanup cannot discard the newer selection
        try await service.discardAudio(token: second.token)
        let abandoned = try await service.prepareAudio(from: source)
        let reopened = try AudioImportService(databaseURL: url, validator: ImportFixtureValidator())
        do { _ = try await reopened.commitAudio(token: abandoned.token, metadata: metadata); XCTFail("Stale receipt accepted") }
        catch LibraryDatabaseError.invalidInput {}
        let db = try LibraryDatabase(url: url)
        XCTAssertTrue(try db.episodes().isEmpty)
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: db.importedAudioRoot.path).isEmpty)
        XCTAssertTrue(FileManager.default.fileExists(atPath: source.path))
    }

    func testPublicationFailurePreservesDraftAndRollsBackAllMetadata() async throws {
        let (root, url, source) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let db = try LibraryDatabase(url: url)
        let service = try AudioImportService(databaseURL: url, validator: ImportFixtureValidator())
        let draft = try await service.prepareAudio(from: source)
        let metadata = try AudioImportMetadata(title: "Title", keywords: "Keep")
        try db.execute("CREATE TRIGGER reject_metadata BEFORE INSERT ON audio_import_metadata BEGIN SELECT RAISE(ABORT,'fixture'); END")
        do { _ = try await service.commitAudio(token: draft.token, metadata: metadata); XCTFail("Expected rollback") }
        catch LibraryDatabaseError.sqlite {}
        XCTAssertTrue(try db.episodes().isEmpty)
        XCTAssertTrue(try db.query("SELECT * FROM imported_audio").isEmpty)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: db.importedAudioRoot.path).filter { $0.hasPrefix(".incoming.") }.count, 1)
        try db.execute("DROP TRIGGER reject_metadata")
        _ = try await service.commitAudio(token: draft.token, metadata: metadata)
        XCTAssertEqual(try db.episodes().count, 1)
    }

    func testMetadataBoundsAndInvalidSelectionPreservePreviousDraft() async throws {
        let (root, url, source) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        XCTAssertThrowsError(try AudioImportMetadata(title: " \n "))
        XCTAssertThrowsError(try AudioImportMetadata(title: String(repeating: "😀", count: 101)))
        XCTAssertThrowsError(try AudioImportMetadata(title: "Title", keywords: String(repeating: "x", count: 1001)))
        XCTAssertThrowsError(try AudioImportMetadata(title: "Title", speakers: "bad\0input"))
        let service = try AudioImportService(databaseURL: url, validator: ImportFixtureValidator())
        let draft = try await service.prepareAudio(from: source)
        let empty = root.appendingPathComponent("empty.wav"); try Data().write(to: empty)
        let large = root.appendingPathComponent("large.wav"); FileManager.default.createFile(atPath: large.path, contents: nil)
        let handle = try FileHandle(forWritingTo: large)
        try handle.truncate(atOffset: 500 * 1024 * 1024 + 1); try handle.close()
        for rejected in [empty, large, URL(string: "https://example.com/audio.mp3")!] {
            do { _ = try await service.prepareAudio(from: rejected); XCTFail("Invalid file accepted") }
            catch DownloadError.invalidFile {}
        }
        _ = try await service.commitAudio(token: draft.token, metadata: AudioImportMetadata(title: "Kept"))
        XCTAssertEqual(try LibraryDatabase(url: url).episodes().count, 1)
    }

    func testVersionTwelveMigrationFailureRetainsOldDataAndVersion() throws {
        let (root, url, _) = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let db = try LibraryDatabase(url: url)
        let id = try db.insertImportedAudio(title: "Original", attempt: UUID().uuidString, bytes: 4)
        try db.savePlayback(episodeID: id, position: 42, updatedAt: 1)
        try removeFeedImportsForLegacyFixture(db)
        try db.execute("DROP TABLE audio_import_metadata")
        try db.execute("PRAGMA user_version=12")
        try db.execute("CREATE VIEW audio_import_metadata AS SELECT id FROM episodes")
        XCTAssertThrowsError(try LibraryDatabase(url: url))
        XCTAssertEqual(try db.query("PRAGMA user_version"), [["12"]])
        // A failed migration must be inspectable with the old schema, not the new snapshot projection.
        XCTAssertEqual(try db.query("SELECT position FROM playback WHERE episode_id=?", [String(id)]).first?[0].flatMap(Double.init), 42)
        try db.execute("DROP VIEW audio_import_metadata")
        let migrated = try LibraryDatabase(url: url)
        XCTAssertEqual(try migrated.query("PRAGMA user_version"), [["47"]])
        XCTAssertEqual(try migrated.episodes().first?.positionSeconds, 42)
        XCTAssertTrue(try migrated.query("SELECT * FROM audio_import_metadata").isEmpty)
    }
}
