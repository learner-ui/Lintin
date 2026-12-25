import CryptoKit
import Foundation
import XCTest
@testable import LintinCore

final class TranscriptRepositoryTests: XCTestCase {
    private func fixture(_ body: (LibraryDatabase, URL, ProviderConfiguration) throws -> Void) throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("db.sqlite")
        let db = try LibraryDatabase(url: url)
        try db.saveFeed(feedURL: "https://example.com/rss", title: "Fixture", episodes: [
            .init(guid: "1", title: "节目", audioURL: "https://example.com/audio.mp3")
        ], refreshedAt: 1)
        let config = ProviderConfiguration(id: UUID().uuidString, scope: .asr, provider: .assemblyAI,
            name: "Fixture", baseURL: "https://example.com/v2", model: "fixture-model", enabled: true)
        try db.writeProvider(config, account: "asr.fixture-reference", revision: 1)
        try body(db, url, config)
    }

    private func start(_ db: LibraryDatabase, _ config: ProviderConfiguration) throws -> String {
        let id = UUID().uuidString
        _ = try db.reserveASR(id: id, episodeID: 1, provider: config, providerRevision: 1, confirmed: true)
        _ = try db.beginASRSubmission(id: id)
        return id
    }

    private func response(_ text: String = "原始原文") -> ASRTranscriptResult {
        ASRTranscriptResult(rawResponse: Data("{\n \"text\": \"\(text)\", \"fixture\": true\n}".utf8),
            spans: [.init(start: 0.1, end: 1.8, text: text, speaker: "speaker_0"),
                    .init(start: 1.5, end: 2.1, text: "重叠说话保留", speaker: "speaker_1")], language: "zh")
    }

    func testExactRawBytesHashSpeakerTimingAndPagingSurviveReopen() throws {
        try fixture { db, url, config in
            let id = try start(db, config)
            let result = response()
            let summary = try db.publishASRTranscript(id: id, result: result)
            XCTAssertEqual(summary.revision, 1)
            XCTAssertEqual(summary.rawSHA256, SHA256.hash(data: result.rawResponse).map { String(format: "%02x", $0) }.joined())
            XCTAssertEqual(try db.query("SELECT raw_json FROM transcript_assets").first?[0], String(data: result.rawResponse, encoding: .utf8))
            XCTAssertEqual(try db.asrTask(id: id)?.status, .completed)
            let reopened = try LibraryDatabase(url: url)
            XCTAssertEqual(try reopened.transcript(episodeID: 1), summary)
            let page = try reopened.transcriptSegments(episodeID: 1, taskID: id, offset: 1, limit: 1)
            XCTAssertEqual(page, [.init(index: 1, start: 1.5, end: 2.1, text: "重叠说话保留", speaker: "speaker_1")])
            XCTAssertThrowsError(try reopened.transcriptSegments(episodeID: 1, taskID: id, limit: 501))
            XCTAssertThrowsError(try reopened.transcriptSegments(episodeID: 1, taskID: UUID().uuidString))
            XCTAssertThrowsError(try reopened.execute("UPDATE transcript_assets SET raw_json='{}'"))
            XCTAssertThrowsError(try reopened.execute("UPDATE transcript_segments SET text='rewritten'"))
            XCTAssertGreaterThan(summary.contentBytes, result.rawResponse.count)
        }
    }

    func testAtomicReplacementInvalidatesDependentProjectionOnlyAfterSuccess() throws {
        try fixture { db, _, config in
            let first = try start(db, config)
            let old = try db.publishASRTranscript(id: first, result: response())
            // A fixture projection models the required AI foreign-key contract, not a fake AI implementation.
            try db.execute("CREATE TABLE fixture_ai(transcript_task_id TEXT NOT NULL REFERENCES transcript_assets(task_id) ON DELETE CASCADE, text TEXT)")
            try db.execute("INSERT INTO fixture_ai VALUES(?,'existing user content')", [first])
            let retry = try start(db, config)
            try db.execute("CREATE TRIGGER fixture_insert_failure BEFORE INSERT ON transcript_segments WHEN NEW.source_index=1 BEGIN SELECT RAISE(ABORT,'fixture'); END")
            XCTAssertThrowsError(try db.publishASRTranscript(id: retry, result: response("新稿")))
            XCTAssertEqual(try db.transcript(episodeID: 1), old)
            XCTAssertEqual(try db.transcriptRevision(episodeID: 1), 1)
            XCTAssertEqual(try db.asrTask(id: retry)?.status, .submitting)
            XCTAssertEqual(try db.query("SELECT text FROM fixture_ai"), [["existing user content"]])
            try db.execute("DROP TRIGGER fixture_insert_failure")
            let new = try db.publishASRTranscript(id: retry, result: response("新稿"))
            XCTAssertEqual(new.revision, 2)
            XCTAssertEqual(try db.query("SELECT count(*) FROM fixture_ai"), [["0"]])
            XCTAssertEqual(try db.transcriptSegments(episodeID: 1, taskID: retry).first?.text, "新稿")
            XCTAssertThrowsError(try db.transcriptSegments(episodeID: 1, taskID: first))
            try db.execute("INSERT INTO fixture_ai VALUES(?,'new user content')", [retry])
            XCTAssertEqual(try db.publishASRTranscript(id: retry, result: response("新稿")), new)
            XCTAssertEqual(try db.query("SELECT text FROM fixture_ai"), [["new user content"]])
        }
    }

    func testDeletionCancelsPendingReplacementAndLateResponsesCannotResurrect() throws {
        try fixture { db, _, config in
            let first = try start(db, config)
            _ = try db.publishASRTranscript(id: first, result: response())
            try db.savePlayback(episodeID: 1, position: 42, updatedAt: 1)
            let audio = try db.reserveDownload(episodeID: 1)
            let retry = try start(db, config)
            try db.recordASRRemoteID(id: retry, remoteID: "remote-fixture")
            XCTAssertThrowsError(try db.deleteTranscript(episodeID: 1, expectedRevision: 0, confirmed: true))
            XCTAssertThrowsError(try db.deleteTranscript(episodeID: 1, expectedRevision: 1, confirmed: false))
            try db.deleteTranscript(episodeID: 1, expectedRevision: 1, confirmed: true)
            XCTAssertNil(try db.transcript(episodeID: 1))
            XCTAssertEqual(try db.query("SELECT count(*) FROM transcript_segments"), [["0"]])
            XCTAssertEqual(try db.asrTask(id: retry)?.status, .cancelled)
            XCTAssertThrowsError(try db.publishASRTranscript(id: retry, result: response()))
            XCTAssertThrowsError(try db.publishASRTranscript(id: first, result: response()))
            XCTAssertEqual(try db.downloads().first?.attempt, audio.attempt)
            XCTAssertEqual(try db.playbackSource(episodeID: 1).position, 42)
            let fresh = try start(db, config)
            XCTAssertEqual(try db.publishASRTranscript(id: fresh, result: response()).revision, 3)
        }
    }

    func testInvalidRawAndTimingCannotReplaceExistingTranscript() throws {
        try fixture { db, _, config in
            let first = try start(db, config)
            let old = try db.publishASRTranscript(id: first, result: response())
            let retry = try start(db, config)
            let valid = response()
            let invalid: [ASRTranscriptResult] = [
                .init(rawResponse: Data("not JSON".utf8), spans: valid.spans, language: nil),
                .init(rawResponse: Data("[]".utf8), spans: valid.spans, language: nil),
                .init(rawResponse: valid.rawResponse, spans: [.init(start: .nan, end: 1, text: "x", speaker: nil)], language: nil),
                .init(rawResponse: valid.rawResponse, spans: [.init(start: 2, end: 1, text: "x", speaker: nil)], language: nil),
                .init(rawResponse: valid.rawResponse, spans: [.init(start: -1, end: 1, text: "x", speaker: nil)], language: nil),
                .init(rawResponse: valid.rawResponse, spans: [.init(start: 0, end: 1, text: "x\0y", speaker: nil)], language: nil),
                .init(rawResponse: valid.rawResponse, spans: valid.spans.reversed(), language: nil)
            ]
            for item in invalid { XCTAssertThrowsError(try db.publishASRTranscript(id: retry, result: item)) }
            try db.failASR(id: retry, code: .invalidResult)
            XCTAssertEqual(try db.transcript(episodeID: 1), old)
            XCTAssertEqual(try db.transcriptRevision(episodeID: 1), 1)
        }
    }
}
