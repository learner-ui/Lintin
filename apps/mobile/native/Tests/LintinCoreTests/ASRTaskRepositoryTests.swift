import Foundation
import XCTest
@testable import LintinCore

/// Test-only rollback used when constructing real legacy schema fixtures; production migrations are forward-only.
func removeASRSchemaForLegacyFixture(_ db: LibraryDatabase) throws {
    try db.execute("DROP TABLE transcript_segments")
    try db.execute("DROP TABLE transcript_assets")
    try db.execute("DROP TABLE asr_tasks")
    try db.execute("DROP TABLE episode_content_state")
}

final class ASRTaskRepositoryTests: XCTestCase {
    func testExplicitSentenceRepairPreservesRawAndIsIdempotent() throws {
        try fixture { db, _, config in
            let raw = Data(#"{"status":"completed","text":"第一句。第二句。","words":[{"text":"第一句。","start":0,"end":1000,"speaker":"A"},{"text":"第二句。","start":1000,"end":2000,"speaker":"A"}]}"#.utf8)
            let id = UUID().uuidString
            _ = try db.reserveASR(id: id, episodeID: 1, provider: config, providerRevision: 1, confirmed: true)
            _ = try db.beginASRSubmission(id: id)
            _ = try db.publishASRTranscript(id: id, result: .init(rawResponse: raw,
                spans: [.init(start: 0, end: 2, text: "第一句。第二句。", speaker: "A")], language: "zh"))
            let original = try db.query("SELECT * FROM transcript_assets")
            try db.repairUnprocessedTranscriptSentences(episodeID: 1)
            XCTAssertEqual(try db.transcript(episodeID: 1)?.segmentCount, 2)
            XCTAssertEqual(try db.query("SELECT * FROM transcript_assets"), original)
            let repaired = try db.transcriptSegments(episodeID: 1, taskID: id)
            try db.repairUnprocessedTranscriptSentences(episodeID: 1)
            XCTAssertEqual(try db.transcriptSegments(episodeID: 1, taskID: id), repaired)
            XCTAssertEqual(try db.query("SELECT count(*) FROM asr_tasks"), [["1"]])
            XCTAssertEqual(try db.query("PRAGMA foreign_key_check"), [])
        }
    }

    private func fixture(_ body: (LibraryDatabase, URL, ProviderConfiguration) throws -> Void) throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("db.sqlite")
        let db = try LibraryDatabase(url: url)
        try db.saveFeed(feedURL: "https://example.com/rss", title: "Fixture", episodes: [
            .init(guid: "1", title: "Episode", audioURL: "https://example.com/audio.mp3")
        ], refreshedAt: 1)
        let config = ProviderConfiguration(id: UUID().uuidString, scope: .asr, provider: .assemblyAI,
            name: "Fixture", baseURL: "https://example.com/v2", model: "fixture-model", enabled: true)
        try db.writeProvider(config, account: "asr.fixture-reference", revision: 1)
        try body(db, url, config)
    }

    func testConfirmedReservationIsIdempotentAndSnapshotsInput() throws {
        try fixture { db, _, config in
            let id = UUID().uuidString
            XCTAssertThrowsError(try db.reserveASR(id: id, episodeID: 1, provider: config, providerRevision: 1, confirmed: false))
            XCTAssertEqual(try db.query("SELECT count(*) FROM asr_tasks"), [["0"]])
            let task = try db.reserveASR(id: id, episodeID: 1, provider: config, providerRevision: 1, confirmed: true)
            try db.execute("UPDATE episodes SET audio_url='https://example.com/new.mp3' WHERE id=1")
            XCTAssertEqual(try db.reserveASR(id: id, episodeID: 1, provider: config, providerRevision: 1, confirmed: true), task)
            XCTAssertEqual(task.sourceURL, "https://example.com/audio.mp3")
            XCTAssertThrowsError(try db.reserveASR(id: UUID().uuidString, episodeID: 1, provider: config, providerRevision: 1, confirmed: true))
            XCTAssertThrowsError(try db.reserveASR(id: id, episodeID: 2, provider: config, providerRevision: 1, confirmed: true))
            XCTAssertThrowsError(try db.reserveASR(id: id, episodeID: 1, provider: config, providerRevision: 2, confirmed: true))
            XCTAssertFalse(try db.query("SELECT provider_json FROM asr_tasks").description.contains("fixture-reference"))
        }
    }

    func testUnknownSubmissionDoesNotResumeButKnownRemoteIDSurvivesReopen() throws {
        try fixture { db, url, config in
            let id = UUID().uuidString
            _ = try db.reserveASR(id: id, episodeID: 1, provider: config, providerRevision: 1, confirmed: true)
            _ = try db.beginASRSubmission(id: id)
            let reopened = try LibraryDatabase(url: url)
            try reopened.recoverInterruptedASRSubmissions()
            XCTAssertTrue(try reopened.activeASRTasks().isEmpty)
            XCTAssertEqual(try reopened.asrTask(id: id)?.error, .submissionUnknown)
            XCTAssertThrowsError(try reopened.beginASRSubmission(id: id))
            XCTAssertEqual(try reopened.reserveASR(id: id, episodeID: 1, provider: config, providerRevision: 1, confirmed: true).status, .failed)
            let retry = UUID().uuidString
            _ = try reopened.reserveASR(id: retry, episodeID: 1, provider: config, providerRevision: 1, confirmed: true)
            _ = try reopened.beginASRSubmission(id: retry)
            try reopened.recordASRRemoteID(id: retry, remoteID: "remote-fixture-id")
            try reopened.recordASRRemoteID(id: retry, remoteID: "remote-fixture-id")
            XCTAssertThrowsError(try reopened.recordASRRemoteID(id: retry, remoteID: "other-id"))
            let again = try LibraryDatabase(url: url)
            try again.recoverInterruptedASRSubmissions()
            XCTAssertEqual(try again.activeASRTasks().first?.remoteTaskID, "remote-fixture-id")
            XCTAssertEqual(try again.activeASRTasks().first?.status, .waitingRemote)
        }
    }

    func testCancellationRejectsLateRemoteCallbackAndFailureDoesNotResetAttempt() throws {
        try fixture { db, _, config in
            let id = UUID().uuidString
            _ = try db.reserveASR(id: id, episodeID: 1, provider: config, providerRevision: 1, confirmed: true)
            _ = try db.beginASRSubmission(id: id)
            try db.cancelASR(id: id)
            XCTAssertThrowsError(try db.recordASRRemoteID(id: id, remoteID: "late-result"))
            XCTAssertThrowsError(try db.failASR(id: id, code: .remoteFailed))
            XCTAssertEqual(try db.asrTask(id: id)?.status, .cancelled)
            XCTAssertTrue(try db.activeASRTasks().isEmpty)
        }
    }

    func testStaleProviderCannotReserveAndFailedWriteRollsBack() throws {
        try fixture { db, _, config in
            XCTAssertThrowsError(try db.reserveASR(id: UUID().uuidString, episodeID: 1, provider: config, providerRevision: 2, confirmed: true))
            try db.execute("CREATE TRIGGER fixture_reject BEFORE INSERT ON asr_tasks BEGIN SELECT RAISE(ABORT,'fixture'); END")
            XCTAssertThrowsError(try db.reserveASR(id: UUID().uuidString, episodeID: 1, provider: config, providerRevision: 1, confirmed: true))
            XCTAssertEqual(try db.query("SELECT count(*) FROM episode_content_state"), [["0"]])
            XCTAssertEqual(try db.query("SELECT count(*) FROM asr_tasks"), [["0"]])
        }
    }

    func testV7MigrationKeepsProviderPlaybackAndDownloads() throws {
        try fixture { db, url, config in
            try db.savePlayback(episodeID: 1, position: 42, updatedAt: 1)
            let download = try db.reserveDownload(episodeID: 1)
            try removeASRSchemaForLegacyFixture(db)
            try removeLibraryMetadataForLegacyFixture(db)
            try db.execute("PRAGMA user_version=7")
            let migrated = try LibraryDatabase(url: url)
            XCTAssertEqual(try migrated.providerRecords().first?.configuration, config)
            XCTAssertEqual(try migrated.playbackSource(episodeID: 1).position, 42)
            XCTAssertEqual(try migrated.downloads().first?.attempt, download.attempt)
            XCTAssertTrue(try migrated.activeASRTasks().isEmpty)
            XCTAssertEqual(try migrated.query("PRAGMA user_version"), [["47"]])
            XCTAssertEqual(try migrated.query("PRAGMA integrity_check"), [["ok"]])
        }
    }
}
