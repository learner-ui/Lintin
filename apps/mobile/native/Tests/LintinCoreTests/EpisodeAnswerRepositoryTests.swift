import Foundation
import XCTest
@testable import LintinCore

final class EpisodeAnswerRepositoryTests: XCTestCase {
    private func reserve(_ f: CapabilityFixture, revision: Int = 0) throws -> (String, EpisodeAnswerContext) {
        let cap = try f.register(), source = try f.db.episodeAnswerContext(episodeID: 1)
        let prompt = try source.prompt(question: "本集说什么？", conversation: [], catalog: .bundled())
        let request = try KnowledgeStageRequest(profile: f.profile, prompt: prompt, maximumOutputTokens: 20,
            maximumRequestBytes: 1_000_000, responseFormat: .text)
        let id = UUID().uuidString
        try f.db.reserveEpisodeAnswer(id: id, historyRevision: revision, source: source, request: request, capabilityID: cap.id)
        return (id, source)
    }

    func testPartialHistorySavesAllowStreamButClearPermanentlyRejectsLateCompletion() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let (id, source) = try reserve(f)
        try f.db.beginEpisodeAnswer(id: id, source: source)
        _ = try f.db.saveEpisodeChatHistory(episodeID: 1, revision: 0, messagesJSON: #"[{"id":"u1","role":"user","content":"问题"}]"#)
        try f.db.requireEpisodeAnswer(id: id, source: source)
        _ = try f.db.saveEpisodeChatHistory(episodeID: 1, revision: 1, messagesJSON: "[]")
        XCTAssertEqual(try f.db.query("SELECT status,safe_error FROM episode_answer_runs WHERE id=?", [id]), [["CANCELLED", "HISTORY_CLEARED"]])
        XCTAssertThrowsError(try f.db.completeEpisodeAnswer(id: id, source: source, responseID: "r1", resultJSON: "{}"))
        XCTAssertEqual(try f.db.episodeChatHistory(episodeID: 1).messagesJSON, "[]")
        XCTAssertEqual(try f.db.query("SELECT result_json FROM episode_answer_runs"), [[nil]])
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        XCTAssertThrowsError(try reopened.requireEpisodeAnswer(id: id, source: source))
    }

    func testClearStorageFailureRollsBackHistoryEpochAndRunTogether() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let (id, source) = try reserve(f)
        _ = try f.db.saveEpisodeChatHistory(episodeID: 1, revision: 0, messagesJSON: #"[{"id":"u1","role":"user","content":"问题"}]"#)
        try f.db.execute("CREATE TRIGGER fail_answer_clear BEFORE UPDATE ON episode_answer_runs BEGIN SELECT RAISE(ABORT,'fixture'); END")
        XCTAssertThrowsError(try f.db.saveEpisodeChatHistory(episodeID: 1, revision: 1, messagesJSON: "[]"))
        XCTAssertEqual(try f.db.episodeChatHistory(episodeID: 1).revision, 1)
        XCTAssertEqual(try f.db.query("SELECT epoch FROM episode_chat_history"), [["0"]])
        try f.db.requireEpisodeAnswer(id: id, source: source)
    }

    func testRecoveryNeverResubmitsAndAIContentDeletionDoesNotOwnChat() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let (id, source) = try reserve(f)
        let generation = try f.db.aiGeneration(episodeID: 1)
        try f.db.deleteAIContent(episodeID: 1, expectedGeneration: generation, confirmed: true)
        try f.db.requireEpisodeAnswer(id: id, source: source)
        try f.db.beginEpisodeAnswer(id: id, source: source)
        try f.db.recoverEpisodeAnswers()
        XCTAssertEqual(try f.db.query("SELECT status FROM episode_answer_runs"), [["RESULT_UNKNOWN"]])
        XCTAssertThrowsError(try f.db.completeEpisodeAnswer(id: id, source: source, responseID: "r1", resultJSON: "{}"))
        XCTAssertTrue(try f.db.query("SELECT * FROM ai_bundle_attempts").isEmpty)
    }

    func testSourceReplacementAndCapabilityRevocationRejectOutput() throws {
        for action in ["source", "provider"] {
            let f = try CapabilityFixture(); defer { f.clean() }
            let (id, source) = try reserve(f)
            if action == "source" {
                try f.db.deleteTranscript(episodeID: 1, expectedRevision: source.source.revision, confirmed: true)
            } else {
                let cap = try XCTUnwrap(f.db.query("SELECT capability_id FROM episode_answer_runs").first?[0])
                try f.db.revokeResponsesCapability(id: cap)
            }
            XCTAssertThrowsError(try f.db.requireEpisodeAnswer(id: id, source: source))
        }
    }

    func testSchema23UpgradePreservesMessagesAndAddsEmptyIndependentRunStore() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let before = try f.db.saveEpisodeChatHistory(episodeID: 1, revision: 0, messagesJSON: #"[{"id":"u","role":"user","content":"保留"}]"#)
        try f.db.execute("DROP TABLE episode_answer_runs")
        try f.db.execute("ALTER TABLE episode_chat_history DROP COLUMN epoch")
        try f.db.execute("PRAGMA user_version=23")
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        XCTAssertEqual(try reopened.episodeChatHistory(episodeID: 1), before)
        XCTAssertEqual(try reopened.query("SELECT epoch FROM episode_chat_history"), [["0"]])
        XCTAssertTrue(try reopened.query("SELECT * FROM episode_answer_runs").isEmpty)
        XCTAssertEqual(try reopened.query("PRAGMA user_version"), [["47"]])
    }
}
