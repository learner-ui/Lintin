import Foundation
import XCTest
@testable import LintinCore

final class LibraryAskServiceTests: XCTestCase {
    private actor Wire: ProviderHTTPStreamingTransport {
        var requests: [URLRequest] = []
        let duringStream: @Sendable () throws -> Void
        let count: Int
        init(count: Int = 80, duringStream: @escaping @Sendable () throws -> Void = {}) { self.count=count; self.duringStream=duringStream }
        func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
            requests.append(request)
            return .init(data: Data("{\"object\":\"response.input_tokens\",\"input_tokens\":\(count)}".utf8), status: 200)
        }
        func stream(_ request: URLRequest, onEvent: @Sendable (Data) async throws -> Bool) async throws {
            requests.append(request); try duringStream()
            _ = try await onEvent(Data(#"{"type":"response.output_text.delta","item_id":"m1","delta":"资料库证据[1]。"}"#.utf8))
            _ = try await onEvent(Data(#"{"type":"response.completed","response":{"id":"ask-fixture","object":"response","status":"completed","output":[{"id":"m1","type":"message","role":"assistant","status":"completed","content":[{"type":"output_text","text":"资料库证据[1]。"}]}]}}"#.utf8))
        }
    }
    func testConfirmedAskUsesOriginalPromptLocalSourcesAndSeparatePersistentHistory() async throws {
        let f=try CapabilityFixture(); defer { f.clean() }
        try f.searchTranscript(["睡眠有助于记忆。"])
        try f.db.saveFeed(feedURL: "https://example.invalid/feed", title: "Fixture", episodes: [.init(guid: "two", title: "Two", audioURL: "https://example.invalid/two")], refreshedAt: 2)
        try f.searchTranscript(["睡眠研究来自第二集。"], episodeID: 2)
        let cap=try f.register(), wire=Wire(), id=UUID().uuidString
        let service=try LibraryAskService(writer: f.writer, settings: f.settings, transport: wire)
        let result=try await service.answer(requestID: id, question: "睡眠", capabilityID: cap.id, confirmed: true)
        let value=try XCTUnwrap(JSONSerialization.jsonObject(with: Data(result.utf8)) as? [String: Any])
        let citations=try XCTUnwrap(value["citations"] as? [[String: Any]])
        XCTAssertEqual(Set(citations.compactMap { $0["episode_id"] as? Int }), [1,2])
        XCTAssertEqual(try f.db.query("SELECT task,status,prompt_version,response_id FROM library_ask_runs"), [["ask","COMPLETED","grounded-ai-v1","ask-fixture"]])
        XCTAssertTrue(try f.db.query("SELECT * FROM episode_answer_runs").isEmpty)
        XCTAssertTrue(try f.db.query("SELECT * FROM ai_bundle_attempts").isEmpty)
        let requests=await wire.requests
        XCTAssertEqual(requests.count, 2)
        let body=try XCTUnwrap(JSONSerialization.jsonObject(with: requests[1].httpBody!) as? [String: Any])
        XCTAssertEqual(body["instructions"] as? String, try ProductionPromptCatalog.bundled().prompt("library.ask").systemTemplate)
        XCTAssertTrue((body["input"] as? String)?.contains("Fixture / Two") == true)
        XCTAssertEqual(body["truncation"] as? String, "disabled")
        let reopened=try LibraryAskService(writer: f.writer, settings: f.settings, transport: wire)
        let saved=try await reopened.saved(id: id), byQuestion=try await reopened.saved(question: "睡眠"), history=try await reopened.history()
        XCTAssertEqual(saved, result); XCTAssertEqual(byQuestion, result)
        XCTAssertTrue(history.contains(id)); XCTAssertTrue(history.contains("SUCCEEDED"))
        let shared = try await reopened.shareText(id: id)
        XCTAssertTrue(shared.hasPrefix("# 睡眠")); XCTAssertTrue(shared.contains("资料库证据[1]。"))
        XCTAssertTrue(shared.contains("Fixture / Two")); XCTAssertTrue(shared.contains("00:00"))
        XCTAssertTrue(shared.contains("睡眠研究来自第二集。")); XCTAssertFalse(shared.contains("localhost"))
        do { _ = try await reopened.shareText(id: UUID().uuidString); XCTFail() }
        catch LibraryAskError.invalidInput { }
        let after=await wire.requests; XCTAssertEqual(after.count, 2, "Opening saved answers must be offline")
        do { _ = try await reopened.answer(requestID: id, question: "睡眠", capabilityID: cap.id, confirmed: true); XCTFail() }
        catch LibraryAskError.duplicateRequest { }
    }

    func testNoEvidenceAndUnconfirmedNeverContactProviderOrInventAIHistory() async throws {
        let f=try CapabilityFixture(); defer { f.clean() }
        let cap=try f.register(), wire=Wire(), service=try LibraryAskService(writer: f.writer, settings: f.settings, transport: wire)
        do { _ = try await service.answer(requestID: UUID().uuidString, question: "睡眠", capabilityID: cap.id, confirmed: false); XCTFail() }
        catch LibraryAskError.confirmationRequired { }
        XCTAssertTrue(try f.db.query("SELECT * FROM transcript_retrieval_runs").isEmpty)
        let result=try await service.answer(requestID: UUID().uuidString, question: "睡眠", capabilityID: cap.id, confirmed: true)
        XCTAssertTrue(result.contains("没有找到可引用"))
        let requests=await wire.requests; XCTAssertTrue(requests.isEmpty)
        XCTAssertTrue(try f.db.query("SELECT * FROM library_ask_runs").isEmpty)
        let history=try await service.history(); XCTAssertEqual(history, "[]")
    }

    func testBudgetAndMembershipRevocationCannotPublishOrSilentlyRetry() async throws {
        for scenario in ["budget", "membership", "transcript", "provider"] {
            let f=try CapabilityFixture(); defer { f.clean() }
            try f.searchTranscript(["睡眠研究。"])
            let cap=try f.register(), source=try XCTUnwrap(f.db.transcript(episodeID: 1))
            let wire=Wire(count: scenario == "budget" ? 101 : 80) {
                if scenario == "membership" { try f.db.execute("UPDATE episode_user_state SET in_library=0 WHERE episode_id=1") }
                if scenario == "transcript" { try f.db.deleteTranscript(episodeID: 1, expectedRevision: source.revision, confirmed: true) }
                if scenario == "provider" { try f.db.revokeResponsesCapability(id: cap.id) }
            }
            let service=try LibraryAskService(writer: f.writer, settings: f.settings, transport: wire)
            do { _ = try await service.answer(requestID: UUID().uuidString, question: "睡眠", capabilityID: cap.id, confirmed: true); XCTFail(scenario) } catch { }
            XCTAssertEqual(try f.db.query("SELECT status,result_json FROM library_ask_runs"), [["FAILED",nil]], scenario)
            let requests=await wire.requests; XCTAssertEqual(requests.count, scenario == "budget" ? 1 : 2, scenario)
        }
    }

    func testPreCancellationBackgroundAndProcessRecoveryNeverResubmit() async throws {
        let f=try CapabilityFixture(); defer { f.clean() }
        let cap=try f.register(), wire=Wire(), service=try LibraryAskService(writer: f.writer, settings: f.settings, transport: wire)
        let id=UUID().uuidString; try await service.cancel(requestID: id)
        do { _ = try await service.answer(requestID: id, question: "Synthetic", capabilityID: cap.id, confirmed: true); XCTFail() } catch is CancellationError { }
        await service.suspend()
        do { _ = try await service.answer(requestID: UUID().uuidString, question: "Synthetic", capabilityID: cap.id, confirmed: true); XCTFail() } catch LibraryAskError.busy { }
        await service.becameActive()
        let retrieval=try f.db.retrieveTranscript(question: "Synthetic", scope: .library)
        try f.db.reserveLibraryAsk(id: id, question: "Synthetic", retrieval: retrieval, request: f.request(), capabilityID: cap.id)
        try f.db.execute("UPDATE library_ask_runs SET status='IN_FLIGHT' WHERE id=?", [id])
        _ = try LibraryAskService(writer: f.writer, settings: f.settings, transport: wire)
        XCTAssertEqual(try f.db.query("SELECT status FROM library_ask_runs"), [["RESULT_UNKNOWN"]])
        let requests=await wire.requests; XCTAssertTrue(requests.isEmpty)
    }
}
