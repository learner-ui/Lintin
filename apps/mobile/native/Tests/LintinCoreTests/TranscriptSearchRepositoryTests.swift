import Foundation
import XCTest
@testable import LintinCore

extension CapabilityFixture {
    func searchTranscript(_ texts: [String], episodeID: Int = 1) throws {
        let provider = try XCTUnwrap(db.latestASRTask(episodeID: 1)).provider
        let id = UUID().uuidString
        _ = try db.reserveASR(id: id, episodeID: episodeID, provider: provider, providerRevision: 1, confirmed: true)
        _ = try db.beginASRSubmission(id: id)
        _ = try db.publishASRTranscript(id: id, result: .init(
            rawResponse: try JSONSerialization.data(withJSONObject: ["synthetic": texts]),
            spans: texts.enumerated().map { .init(start: Double($0.offset * 100), end: Double($0.offset * 100 + 10), text: $0.element, speaker: "A") }, language: "zh"))
    }
}

final class TranscriptSearchRepositoryTests: XCTestCase {
    func testChineseShortEnglishMixedAndLiteralQueryUseRealFTS() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        try f.searchTranscript(["规律睡眠有助于记忆。", "SQLite FTS5 uses a local index.", "Swift 混合检索不需要云服务。", "A C++ implementation."])
        let cases: [(String, Int)] = [("睡眠",0),("关于睡眠",0),("SQLITE",1),("FTS5",1),("Swift 混合检索",2),("C++",3)]
        for (question, index) in cases {
            let result = try f.db.retrieveTranscript(question: question, scope: .episode(1))
            XCTAssertEqual(result.hits.first?.citation.sentence_ids, [index], question)
            XCTAssertEqual(result.hits.first?.citation.start_seconds, Double(index * 100), question)
            XCTAssertEqual(result.hits.first?.citation.source_layer, "raw")
        }
        for question in ["火星考古", "？？", "\" * OR NEAR(ghost) --"] {
            XCTAssertTrue(try f.db.retrieveTranscript(question: question, scope: .episode(1)).hits.isEmpty, question)
        }
        XCTAssertEqual(try f.db.query("SELECT count(*) FROM transcript_search_units"), [["4"]])
        XCTAssertEqual(try f.db.query("SELECT count(*) FROM transcript_search_fts"), [["4"]])
        XCTAssertEqual(try f.db.query("SELECT count(*) FROM transcript_retrieval_runs"), [["9"]])
        XCTAssertTrue(try f.db.query("SELECT * FROM episode_answer_runs").isEmpty)
        XCTAssertTrue(try f.db.query("SELECT * FROM ai_bundle_attempts").isEmpty)
    }

    func testLibraryMembershipAndCurrentEpisodeAreDifferentExplicitScopes() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        try f.db.saveFeed(feedURL: "https://example.invalid/feed", title: "Fixture", episodes: [
            .init(guid: "two", title: "Two", audioURL: "https://example.invalid/two"),
            .init(guid: "metadata", title: "星际航行", audioURL: "https://example.invalid/three")], refreshedAt: 2)
        try f.searchTranscript(["睡眠研究仅在第一集。"])
        try f.searchTranscript(["星际航行仅在第二集。"], episodeID: 2)
        XCTAssertTrue(try f.db.retrieveTranscript(question: "星际航行", scope: .episode(1)).hits.isEmpty)
        XCTAssertEqual(try f.db.retrieveTranscript(question: "星际航行", scope: .library).hits.map { $0.citation.episode_id }, [2])
        try f.db.execute("UPDATE episode_user_state SET in_library=0 WHERE episode_id=2")
        XCTAssertTrue(try f.db.retrieveTranscript(question: "星际航行", scope: .library).hits.isEmpty)
        XCTAssertEqual(try f.db.retrieveTranscript(question: "星际航行", scope: .episode(2)).hits.count, 1)
        XCTAssertTrue(try f.db.query("SELECT * FROM transcript_search_sources WHERE episode_id=3").isEmpty)
    }

    func testCorrectedProjectionInvalidatesRawIndexAndDeletionRemovesFTSRows() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        try f.searchTranscript(["这里讨论睡绵。"])
        let original = try f.db.retrieveTranscript(question: "睡绵", scope: .episode(1))
        let source = try XCTUnwrap(original.hits.first).source
        let projection = UUID().uuidString
        try f.db.transaction {
            try f.db.execute("INSERT INTO transcript_corrected(episode_id,id,source_task_id,source_revision,source_sha256,output_sha256,audit_json,provider_id,model,prompt_version,published_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                ["1",projection,source.taskID,String(source.revision),source.rawSHA256,String(repeating: "c", count: 64),"{}",f.profile.configuration.id,"fixture","fixture","1"])
            try f.db.execute("INSERT INTO transcript_corrected_segments(episode_id,source_index,text) VALUES(1,0,'这里讨论睡眠。')")
        }
        XCTAssertTrue(try f.db.query("SELECT * FROM transcript_search_fts").isEmpty)
        XCTAssertTrue(try f.db.retrieveTranscript(question: "睡绵", scope: .episode(1)).hits.isEmpty)
        let corrected = try f.db.retrieveTranscript(question: "睡眠", scope: .episode(1))
        XCTAssertEqual(corrected.hits.first?.source.projectionID, projection)
        XCTAssertEqual(corrected.hits.first?.citation.source_layer, "corrected")
        XCTAssertEqual(try f.db.transcriptSegments(episodeID: 1, taskID: source.taskID).first?.text, "这里讨论睡绵。")
        try f.db.deleteTranscript(episodeID: 1, expectedRevision: source.revision, confirmed: true)
        XCTAssertTrue(try f.db.query("SELECT * FROM transcript_search_fts").isEmpty)
        XCTAssertTrue(try f.db.query("SELECT * FROM transcript_search_sources").isEmpty)
        XCTAssertTrue(try f.db.retrieveTranscript(question: "睡眠", scope: .library).hits.isEmpty)
        XCTAssertEqual(try f.db.query("PRAGMA foreign_key_check"), [])
    }

    func testASRReplacementMetadataRefreshAndReopenNeverReturnStaleEvidence() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        try f.searchTranscript(["原始睡眠研究。"])
        _ = try f.db.retrieveTranscript(question: "睡眠", scope: .episode(1))
        try f.db.execute("UPDATE episodes SET title='New title' WHERE id=1")
        XCTAssertTrue(try f.db.query("SELECT * FROM transcript_search_fts").isEmpty)
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        XCTAssertEqual(try reopened.retrieveTranscript(question: "睡眠", scope: .episode(1)).hits.first?.citation.episode_title, "New title")
        try f.searchTranscript(["现在只谈火星。"])
        XCTAssertTrue(try f.db.query("SELECT * FROM transcript_search_fts").isEmpty)
        XCTAssertTrue(try reopened.retrieveTranscript(question: "睡眠", scope: .episode(1)).hits.isEmpty)
        XCTAssertEqual(try reopened.retrieveTranscript(question: "火星", scope: .episode(1)).hits.first?.citation.text, "现在只谈火星。")
        XCTAssertEqual(try reopened.query("PRAGMA integrity_check"), [["ok"]])
    }

    func testIndexFailureRollsBackWithoutPretendFallbackOrPartialSources() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        try f.searchTranscript(["睡眠研究。", "第二段睡眠研究。"])
        try f.db.execute("CREATE TRIGGER fail_search BEFORE INSERT ON transcript_search_units WHEN NEW.position=1 BEGIN SELECT RAISE(ABORT,'fixture'); END")
        XCTAssertThrowsError(try f.db.retrieveTranscript(question: "睡眠", scope: .episode(1)))
        XCTAssertTrue(try f.db.query("SELECT * FROM transcript_search_sources").isEmpty)
        XCTAssertTrue(try f.db.query("SELECT * FROM transcript_search_fts").isEmpty)
        XCTAssertTrue(try f.db.query("SELECT * FROM transcript_retrieval_runs").isEmpty)
        XCTAssertEqual(try f.db.transcript(episodeID: 1)?.segmentCount, 2)
        try f.db.execute("DROP TRIGGER fail_search")
        XCTAssertEqual(try f.db.retrieveTranscript(question: "睡眠", scope: .episode(1)).hits.count, 2)
    }
    func testSchemaTwentyFourUpgradeKeepsTranscriptAndHistory() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let original = try f.db.transcript(episodeID: 1)
        for row in try f.db.query("SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE 'transcript_search_%'") {
            try f.db.execute("DROP TRIGGER \(try XCTUnwrap(row[0]))")
        }
        try f.db.execute("ALTER TABLE episode_answer_runs DROP COLUMN retrieval_run_id")
        for table in ["transcript_search_fts", "transcript_search_units", "transcript_search_sources", "transcript_retrieval_runs"] {
            try f.db.execute("DROP TABLE \(table)")
        }
        try f.db.execute("PRAGMA user_version=24")
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        XCTAssertEqual(try reopened.transcript(episodeID: 1), original)
        XCTAssertEqual(try reopened.query("PRAGMA user_version"), [["47"]])
        XCTAssertEqual(try reopened.retrieveTranscript(question: "synthetic", scope: .episode(1)).hits.count, 1)
        XCTAssertEqual(try reopened.query("PRAGMA foreign_key_check"), [])
        XCTAssertEqual(try reopened.query("PRAGMA integrity_check"), [["ok"]])
    }

}
