import Foundation
import XCTest
@testable import LintinCore

final class EpisodeAnswerServiceTests: XCTestCase {
    private actor Wire: ProviderHTTPStreamingTransport {
        let database: LibraryDatabase
        let pause: Bool
        var sends = 0
        var streams = 0
        var requestBodies: [String] = []
        init(_ database: LibraryDatabase, pause: Bool = false) { self.database = database; self.pause = pause }
        func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
            sends += 1
            requestBodies.append(String(decoding: request.httpBody ?? Data(), as: UTF8.self))
            XCTAssertEqual(try database.query("SELECT status FROM episode_answer_runs"), [["PREPARING"]])
            return .init(data: Data(#"{"object":"response.input_tokens","input_tokens":80}"#.utf8), status: 200)
        }
        func stream(_ request: URLRequest, onEvent: @Sendable (Data) async throws -> Bool) async throws {
            streams += 1
            XCTAssertEqual(try database.query("SELECT status FROM episode_answer_runs"), [["IN_FLIGHT"]])
            let delta = Data(#"{"type":"response.output_text.delta","item_id":"m1","delta":"本集答案[1]。"}"#.utf8)
            _ = try await onEvent(delta)
            if pause { try await Task.sleep(nanoseconds: 30_000_000_000) }
            _ = try await onEvent(Data(#"{"type":"response.completed","response":{"id":"r1","object":"response","status":"completed","output":[{"id":"m1","type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"本集答案[1]。"}]}]}}"#.utf8))
        }
    }
    private actor Events {
        var source: String?
        var deltas: [String] = []
        func add(_ event: EpisodeAnswerEvent) {
            switch event { case .sources(let json): source = json; case .delta(let text): deltas.append(text) }
        }
    }
    private func answer(_ service: EpisodeAnswerService, cap: String, id: String = UUID().uuidString,
                        confirmed: Bool = true, question: String = "本集说什么？", onEvent: @escaping @Sendable (EpisodeAnswerEvent) async throws -> Void = { _ in }) async throws -> String {
        try await service.answer(episodeID: 1, requestID: id, capabilityID: cap, historyRevision: 0,
            question: question, conversationJSON: "[]", confirmed: confirmed, onEvent: onEvent)
    }

    func testConfirmedAnswerStreamsOriginalSourcesAndPersistsIndependentAudit() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let cap = try f.register(), wire = Wire(f.db), events = Events()
        let service = try EpisodeAnswerService(writer: f.writer, settings: f.settings, transport: wire)
        let id = UUID().uuidString
        let result = try await answer(service, cap: cap.id, id: id, onEvent: { await events.add($0) })
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(result.utf8)) as? [String: Any])
        XCTAssertEqual(payload["answer"] as? String, "本集答案[1]。")
        let deltas = await events.deltas; XCTAssertEqual(deltas, ["本集答案[1]。"])
        let source = await events.source; XCTAssertTrue(source?.contains("Synthetic source") == true)
        XCTAssertEqual(try f.db.query("SELECT task,status,response_id,result_json FROM episode_answer_runs"), [["episode_answer","COMPLETED","r1",result]])
        XCTAssertTrue(try f.db.query("SELECT * FROM ai_bundle_attempts").isEmpty)
        XCTAssertEqual(try f.db.episodeChatHistory(episodeID: 1).revision, 0)
        do { _ = try await answer(service, cap: cap.id, id: id); XCTFail("duplicate resubmitted") } catch { }
        let sends = await wire.sends; XCTAssertEqual(sends, 1)
    }

    func testUnconfirmedPreCancelledAndBackgroundRequestsNeverContactProvider() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let cap = try f.register(), wire = Wire(f.db)
        let service = try EpisodeAnswerService(writer: f.writer, settings: f.settings, transport: wire)
        do { _ = try await answer(service, cap: cap.id, confirmed: false); XCTFail() }
        catch EpisodeAnswerRunError.confirmationRequired { }
        let id = UUID().uuidString; try await service.cancel(requestID: id)
        do { _ = try await answer(service, cap: cap.id, id: id); XCTFail() } catch is CancellationError { }
        await service.suspend()
        do { _ = try await answer(service, cap: cap.id); XCTFail() } catch EpisodeAnswerRunError.busy { }
        let sends = await wire.sends; XCTAssertEqual(sends, 0)
        XCTAssertTrue(try f.db.query("SELECT * FROM episode_answer_runs").isEmpty)
    }

    func testClearOrProviderRevocationDuringDeltaRejectsLateResult() async throws {
        for action in ["clear", "provider"] {
            let f = try CapabilityFixture(); defer { f.clean() }
            let cap = try f.register(), wire = Wire(f.db)
            let service = try EpisodeAnswerService(writer: f.writer, settings: f.settings, transport: wire)
            do {
                _ = try await answer(service, cap: cap.id) { event in
                    if case .delta = event {
                        if action == "clear" { _ = try f.db.saveEpisodeChatHistory(episodeID: 1, revision: 0, messagesJSON: "[]") }
                        else { try f.db.revokeResponsesCapability(id: cap.id) }
                    }
                }
                XCTFail("invalidated answer completed")
            } catch { }
            XCTAssertEqual(try f.db.query("SELECT result_json FROM episode_answer_runs"), [[nil]])
            XCTAssertEqual(try f.db.query("SELECT status FROM episode_answer_runs"), [[action == "clear" ? "CANCELLED" : "FAILED"]])
        }
    }

    func testSuspendCancelsWaitingStreamAndForegroundDoesNotResubmit() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let cap = try f.register(), wire = Wire(f.db, pause: true), events = Events()
        let service = try EpisodeAnswerService(writer: f.writer, settings: f.settings, transport: wire)
        let operation = Task { try await self.answer(service, cap: cap.id, onEvent: { await events.add($0) }) }
        for _ in 0..<100 {
            if await !events.deltas.isEmpty { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let received = await events.deltas; XCTAssertFalse(received.isEmpty)
        await service.suspend()
        do { _ = try await operation.value; XCTFail() } catch is CancellationError { }
        await service.becameActive()
        XCTAssertEqual(try f.db.query("SELECT status,result_json FROM episode_answer_runs"), [["CANCELLED",nil]])
        let sends = await wire.sends, streams = await wire.streams
        XCTAssertEqual(sends, 1); XCTAssertEqual(streams, 1)
        _ = try EpisodeAnswerService(writer: f.writer, settings: f.settings, transport: wire)
        let after = await wire.sends; XCTAssertEqual(after, 1)
    }
    func testLongTranscriptRetrievesTailStreamsAndAuditsActualPartialCoverage() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        try f.searchTranscript(Array(repeating: String(repeating: "甲", count: 400) + "。", count: 401) + ["睡眠支持记忆，尾部证据不得截断。"])
        let full = try f.db.episodeAnswerContext(episodeID: 1)
        let cap = try f.register(), wire = Wire(f.db), events = Events()
        let service = try EpisodeAnswerService(writer: f.writer, settings: f.settings, transport: wire)
        let result = try await answer(service, cap: cap.id, question: "睡眠", onEvent: { await events.add($0) })
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(result.utf8)) as? [String: Any])
        let retrieval = try XCTUnwrap(payload["retrieval"] as? [String: Any])
        XCTAssertEqual(retrieval["coverage"] as? String, "retrieved_passages")
        XCTAssertEqual(retrieval["active_pipeline"] as? String, "local_fts5")
        let retrievalID = try XCTUnwrap(retrieval["run_id"] as? String)
        XCTAssertEqual(try f.db.query("SELECT status,source_sha256,retrieval_run_id FROM episode_answer_runs"), [["COMPLETED",full.fingerprint,retrievalID]])
        let citations = try XCTUnwrap(payload["citations"] as? [[String: Any]])
        XCTAssertEqual(citations.count, 1)
        XCTAssertEqual(citations[0]["sentence_ids"] as? [Int], [401])
        XCTAssertEqual(citations[0]["start_seconds"] as? Double, 40100)
        let sourceJSON = await events.source
        XCTAssertTrue(sourceJSON?.contains("尾部证据不得截断") == true)
        let bodies = await wire.requestBodies
        XCTAssertEqual(bodies.count, 1)
        XCTAssertTrue(bodies[0].contains("本轮仅有相关检索片段"))
        XCTAssertTrue(bodies[0].contains("尾部证据不得截断"))
        XCTAssertFalse(bodies[0].contains(String(repeating: "甲", count: 400)))
        XCTAssertEqual(try f.db.query("SELECT count(*) FROM transcript_search_units"), [["402"]])
    }

    func testLongTranscriptNoEvidenceNeverContactsModelAndPersistsEmptyRetrieval() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        try f.searchTranscript([String(repeating: "背景。", count: 54000)])
        let cap = try f.register(), wire = Wire(f.db)
        let service = try EpisodeAnswerService(writer: f.writer, settings: f.settings, transport: wire)
        do { _ = try await answer(service, cap: cap.id, question: "睡眠"); XCTFail("No-evidence request reached model") }
        catch EpisodeAnswerError.noEvidence { }
        let sends = await wire.sends, streams = await wire.streams
        XCTAssertEqual(sends, 0); XCTAssertEqual(streams, 0)
        XCTAssertEqual(try f.db.query("SELECT candidates_json,selected_ids_json FROM transcript_retrieval_runs"), [["[]","[]"]])
        XCTAssertTrue(try f.db.query("SELECT * FROM episode_answer_runs").isEmpty)
    }

    func testRetrievedEvidenceDeletionDuringStreamingCannotPublishAnswer() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        try f.searchTranscript([String(repeating: "背景。", count: 54000), "睡眠研究。"])
        let source = try XCTUnwrap(f.db.transcript(episodeID: 1)), cap = try f.register(), wire = Wire(f.db)
        let service = try EpisodeAnswerService(writer: f.writer, settings: f.settings, transport: wire)
        do {
            _ = try await answer(service, cap: cap.id, question: "睡眠") { event in
                if case .delta = event { try f.db.deleteTranscript(episodeID: 1, expectedRevision: source.revision, confirmed: true) }
            }
            XCTFail("Deleted source still published")
        } catch EpisodeAnswerError.staleSource { }
        XCTAssertEqual(try f.db.query("SELECT status,result_json FROM episode_answer_runs"), [["FAILED",nil]])
        XCTAssertTrue(try f.db.query("SELECT * FROM transcript_search_fts").isEmpty)
    }

}
