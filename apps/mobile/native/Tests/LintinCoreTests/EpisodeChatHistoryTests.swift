import Foundation
import XCTest
@testable import LintinCore

final class EpisodeChatHistoryTests: XCTestCase {
    private func fixture(_ body: (LibraryDatabase, URL) throws -> Void) throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("history.sqlite")
        let db = try LibraryDatabase(url: url)
        try db.saveFeed(feedURL: "https://example.com/rss", title: "Fixture", episodes: [
            .init(guid: "1", title: "第一集", audioURL: nil), .init(guid: "2", title: "第二集", audioURL: nil)
        ], refreshedAt: 1)
        try body(db, url)
    }

    private let user = #"[{"id":"u1","role":"user","content":"这集谈到了什么？"}]"#

    func testHistoryReopensAndClearTombstoneRejectsLateWriter() throws {
        try fixture { db, url in
            XCTAssertEqual(try db.episodeChatHistory(episodeID: 1), .init(revision: 0, messagesJSON: "[]"))
            XCTAssertEqual(try db.query("SELECT count(*) FROM episode_chat_history"), [["0"]])
            let saved = try db.saveEpisodeChatHistory(episodeID: 1, revision: 0, messagesJSON: user)
            let reopened = try LibraryDatabase(url: url, writer: db.writer)
            XCTAssertEqual(try reopened.episodeChatHistory(episodeID: 1), saved)
            XCTAssertEqual(try reopened.episodeChatHistory(episodeID: 2).messagesJSON, "[]")
            let clear = try reopened.saveEpisodeChatHistory(episodeID: 1, revision: 1, messagesJSON: "[]")
            XCTAssertEqual(clear.revision, 2)
            XCTAssertThrowsError(try db.saveEpisodeChatHistory(episodeID: 1, revision: 1, messagesJSON: user)) {
                guard case EpisodeChatHistoryError.staleRevision = $0 else { return XCTFail("Wrong error") }
            }
            XCTAssertEqual(try db.episodeChatHistory(episodeID: 1), clear)
            XCTAssertEqual(try db.saveEpisodeChatHistory(episodeID: 1, revision: 2, messagesJSON: user).revision, 3)
        }
    }

    func testCompleteAndPartialAnswersRetainCitationsAndAuditWithoutProvider() throws {
        try fixture { db, _ in
            let json = #"[{"id":"a1","role":"assistant","content":"原文回答🌏","incomplete":true,"result":{"question":"问题","answer":"原文回答🌏","mode":"streaming","citations":[{"episode_id":1,"source_layer":"corrected","start_seconds":12.5,"end_seconds":14,"text":"依据","speaker":"S1"}],"ai":{"run_id":"run-1","model":"fixture"}}}]"#
            _ = try db.saveEpisodeChatHistory(episodeID: 1, revision: 0, messagesJSON: json)
            XCTAssertEqual(try db.episodeChatHistory(episodeID: 1).messagesJSON, json)
            let complete = json.replacingOccurrences(of: "\"incomplete\":true", with: "\"incomplete\":false")
            _ = try db.saveEpisodeChatHistory(episodeID: 1, revision: 1, messagesJSON: complete)
            XCTAssertEqual(try db.episodeChatHistory(episodeID: 1).messagesJSON, complete)
            XCTAssertEqual(try db.query("SELECT count(*) FROM ai_bundle_attempts"), [["0"]])
        }
    }

    func testInvalidMessagesAndCrossEpisodeCitationsCannotReplaceHistory() throws {
        try fixture { db, _ in
            let saved = try db.saveEpisodeChatHistory(episodeID: 1, revision: 0, messagesJSON: user)
            for json in ["{}", "[null]", #"[{"id":"","role":"user","content":"x"}]"#,
                         #"[{"id":"a","role":"assistant","content":"x","result":{"answer":"y"}}]"#,
                         #"[{"id":"a","role":"assistant","content":"x","result":{"answer":"x","citations":[{"episode_id":2}]}}]"#,
                         #"[{"id":"a","role":"system","content":"x"}]"#] {
                XCTAssertThrowsError(try db.saveEpisodeChatHistory(episodeID: 1, revision: 1, messagesJSON: json))
                XCTAssertEqual(try db.episodeChatHistory(episodeID: 1), saved)
            }
            XCTAssertThrowsError(try db.saveEpisodeChatHistory(episodeID: 99, revision: 0, messagesJSON: user))
        }
    }

    func testUpgradeFrom22PreservesLibraryAndDoesNotCreateChatRows() throws {
        try fixture { db, url in
            try db.savePlayback(episodeID: 1, position: 42, updatedAt: 1)
            try db.execute("DROP TABLE episode_chat_history")
            try db.execute("PRAGMA user_version=22")
            let reopened = try LibraryDatabase(url: url, writer: db.writer)
            XCTAssertEqual(try reopened.query("PRAGMA user_version"), [["47"]])
            XCTAssertEqual(try reopened.query("SELECT position FROM playback WHERE episode_id=1"), [["42.0"]])
            XCTAssertEqual(try reopened.query("SELECT count(*) FROM episodes"), [["2"]])
            XCTAssertEqual(try reopened.query("SELECT count(*) FROM episode_chat_history"), [["0"]])
        }
    }

    func testDeletingAIContentDoesNotDeleteChatAndFailedStorageDoesNotAdvanceRevision() throws {
        try fixture { db, _ in
            let saved = try db.saveEpisodeChatHistory(episodeID: 1, revision: 0, messagesJSON: user)
            try db.deleteAIContent(episodeID: 1, expectedGeneration: 0, confirmed: true)
            XCTAssertEqual(try db.episodeChatHistory(episodeID: 1), saved)
            try db.execute("CREATE TRIGGER fixture_chat_write_failure BEFORE UPDATE ON episode_chat_history BEGIN SELECT RAISE(ABORT,'fixture'); END")
            XCTAssertThrowsError(try db.saveEpisodeChatHistory(episodeID: 1, revision: 1, messagesJSON: "[]"))
            XCTAssertEqual(try db.episodeChatHistory(episodeID: 1), saved)
            try db.execute("DROP TRIGGER fixture_chat_write_failure")
            XCTAssertEqual(try db.saveEpisodeChatHistory(episodeID: 1, revision: 1, messagesJSON: "[]").revision, 2)
        }
    }

    func testMessageLimitsMatchWebAndInvalidWriteDoesNotCreateATombstone() throws {
        try fixture { db, _ in
            func json(_ count: Int, id: String = "u1") throws -> String {
                let message: [String: Any] = ["id": id, "role": "user", "content": String(repeating: "🌏", count: count)]
                return String(decoding: try JSONSerialization.data(withJSONObject: [message]), as: UTF8.self)
            }
            XCTAssertThrowsError(try db.saveEpisodeChatHistory(episodeID: 1, revision: 0, messagesJSON: json(100_001)))
            XCTAssertThrowsError(try db.saveEpisodeChatHistory(episodeID: 1, revision: 0, messagesJSON: json(1, id: String(repeating: "x", count: 101))))
            let tooMany = "[" + Array(repeating: #"{"id":"u","role":"user","content":"x"}"#, count: 2001).joined(separator: ",") + "]"
            XCTAssertThrowsError(try db.saveEpisodeChatHistory(episodeID: 1, revision: 0, messagesJSON: tooMany))
            XCTAssertEqual(try db.query("SELECT count(*) FROM episode_chat_history"), [["0"]])
            XCTAssertEqual(try db.saveEpisodeChatHistory(episodeID: 1, revision: 0, messagesJSON: json(100_000)).revision, 1)
        }
    }

    func testSeparateServiceActorsShareWriterAndOnlyOneConcurrentRevisionWins() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("concurrent.sqlite")
        let writer = try NativeDatabaseWriter(url: url)
        let db = try LibraryDatabase(url: url, writer: writer)
        try db.saveFeed(feedURL: "https://example.com/rss", title: "Fixture", episodes: [
            .init(guid: "1", title: "第一集", audioURL: nil)
        ], refreshedAt: 1)
        let first = try EpisodeChatHistoryService(writer: writer)
        let second = try EpisodeChatHistoryService(writer: writer)
        let message = user
        let results = await withTaskGroup(of: Bool.self) { group in
            for service in [first, second] {
                group.addTask {
                    do { _ = try await service.save(episodeID: 1, revision: 0, messagesJSON: message); return true }
                    catch EpisodeChatHistoryError.staleRevision { return false }
                    catch { XCTFail("Unexpected storage failure"); return false }
                }
            }
            var results: [Bool] = []
            for await result in group { results.append(result) }
            return results
        }
        XCTAssertEqual(results.filter { $0 }.count, 1)
        let saved = try await first.read(episodeID: 1)
        XCTAssertEqual(saved.revision, 1)
        let cleared = try await second.save(episodeID: 1, revision: 1, messagesJSON: "[]")
        let reopened = try EpisodeChatHistoryService(writer: writer)
        let read = try await reopened.read(episodeID: 1)
        XCTAssertEqual(read, cleared)
    }
}
