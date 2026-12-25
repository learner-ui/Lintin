import Foundation
import XCTest
@testable import LintinCore

final class ResponsesGroundedAnswerPortTests: XCTestCase {
    private actor Wire: ProviderHTTPStreamingTransport {
        var requests: [URLRequest] = []
        var tokens: Int
        let complete: Bool
        init(tokens: Int = 80, complete: Bool = true) { self.tokens = tokens; self.complete = complete }
        func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
            requests.append(request)
            return .init(data: try JSONSerialization.data(withJSONObject: ["object": "response.input_tokens", "input_tokens": tokens]), status: 200)
        }
        func stream(_ request: URLRequest, onEvent: @Sendable (Data) async throws -> Bool) async throws {
            requests.append(request)
            let first: [String: Any] = ["type": "response.output_text.delta", "item_id": "m1", "delta": "根据本集[1]。"]
            guard try await onEvent(JSONSerialization.data(withJSONObject: first)), complete else { return }
            let final: [String: Any] = ["type": "response.completed", "response": ["id": "r1", "object": "response", "status": "completed",
                "output": [["id": "m1", "type": "message", "role": "assistant", "status": "completed",
                    "content": [["type": "output_text", "text": "根据本集[1]。"]]]]]]
            _ = try await onEvent(JSONSerialization.data(withJSONObject: final))
        }
    }
    private actor Gate {
        var count = 0
        var deltas: [String] = []
        let rejectAt: Int
        init(rejectAt: Int = .max) { self.rejectAt = rejectAt }
        func check() throws { count += 1; if count == rejectAt { throw EpisodeChatHistoryError.staleRevision } }
        func append(_ delta: String) { deltas.append(delta) }
    }
    private func request(_ f: CapabilityFixture, format: KnowledgeStageRequest.ResponseFormat = .text) throws -> KnowledgeStageRequest {
        let source = try f.db.episodeAnswerContext(episodeID: 1)
        let prompt = try source.prompt(question: "本集说什么？", conversation: [.init(role: "user", content: "此前问题")], catalog: .bundled())
        return try .init(profile: f.profile, prompt: prompt, maximumOutputTokens: 20, maximumRequestBytes: 1_000_000, responseFormat: format)
    }

    func testReaderSourceOriginalPromptCountAndNativeStreamUseIdenticalTextInput() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let wire = Wire(), gate = Gate(), request = try request(f)
        let port = ResponsesGroundedAnswerPort(capability: f.capability(), settings: f.settings, transport: wire)
        let result = try await port.answer(request, requireCurrentAuthority: { try await gate.check() }, onDelta: { await gate.append($0) })
        XCTAssertEqual(result.text, "根据本集[1]。")
        let deltas = await gate.deltas; XCTAssertEqual(deltas, [result.text])
        let requests = await wire.requests; XCTAssertEqual(requests.count, 2)
        XCTAssertEqual(requests.map { $0.url!.path }, ["/v1/responses/input_tokens", "/v1/responses"])
        let count = try XCTUnwrap(JSONSerialization.jsonObject(with: requests[0].httpBody!) as? [String: Any])
        var stream = try XCTUnwrap(JSONSerialization.jsonObject(with: requests[1].httpBody!) as? [String: Any])
        XCTAssertEqual(stream.removeValue(forKey: "stream") as? Bool, true)
        XCTAssertEqual(stream.removeValue(forKey: "store") as? Bool, false)
        XCTAssertEqual(stream.removeValue(forKey: "max_output_tokens") as? Int, 20)
        XCTAssertTrue(NSDictionary(dictionary: count).isEqual(to: stream))
        XCTAssertEqual((count["text"] as? [String: [String: String]])?["format"]?["type"], "text")
        XCTAssertEqual(count["truncation"] as? String, "disabled")
        XCTAssertEqual(count["input"] as? String, request.prompt.user)
        XCTAssertTrue(request.prompt.user.contains("Synthetic source")); XCTAssertTrue(request.prompt.user.contains("此前问题"))
        XCTAssertEqual(requests[1].value(forHTTPHeaderField: "Accept"), "text/event-stream")
        XCTAssertEqual(requests[1].value(forHTTPHeaderField: "Authorization"), "Bearer fixture-key-never-persisted")
        XCTAssertTrue(try f.db.query("SELECT * FROM ai_bundle_attempts").isEmpty)
        XCTAssertNotEqual(try self.request(f, format: .jsonObject).fingerprint, request.fingerprint)
    }

    func testBudgetAndRevokedAuthorityNeverGenerateAndPartialIsNotCompletion() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        for (tokens, rejectAt, expectedRequests) in [(101, Int.max, 1), (80, 1, 0), (80, 2, 1), (80, 3, 2)] {
            let wire = Wire(tokens: tokens), gate = Gate(rejectAt: rejectAt)
            let port = ResponsesGroundedAnswerPort(capability: f.capability(), settings: f.settings, transport: wire)
            do { _ = try await port.answer(request(f), requireCurrentAuthority: { try await gate.check() }, onDelta: { await gate.append($0) }); XCTFail() }
            catch { }
            let requests = await wire.requests; XCTAssertEqual(requests.count, expectedRequests)
            let deltas = await gate.deltas; XCTAssertTrue(deltas.isEmpty)
        }
        let wire = Wire(complete: false)
        do {
            _ = try await ResponsesGroundedAnswerPort(capability: f.capability(), settings: f.settings, transport: wire)
                .answer(request(f), requireCurrentAuthority: {}, onDelta: { _ in })
            XCTFail("EOF succeeded without completed event")
        } catch { XCTAssertEqual(error as? ResponsesTextError, .incomplete) }
    }

    func testCredentialRotationAfterCountingAndJSONRequestNeverStream() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let wire = Wire(), gate = Gate()
        let port = ResponsesGroundedAnswerPort(capability: f.capability(), settings: f.settings, transport: wire)
        do {
            _ = try await port.answer(request(f), requireCurrentAuthority: {
                try await gate.check()
                if await gate.count == 2 {
                    _ = try await f.settings.save(f.profile.configuration, expectedRevision: 1, credential: .replace("replacement-fixture"))
                }
            }, onDelta: { _ in XCTFail("Stale credential emitted output") })
            XCTFail("Stale provider accepted")
        } catch { }
        let requests = await wire.requests; XCTAssertEqual(requests.count, 1)
        let jsonWire = Wire()
        do {
            _ = try await ResponsesGroundedAnswerPort(capability: f.capability(), settings: f.settings, transport: jsonWire)
                .answer(request(f, format: .jsonObject), requireCurrentAuthority: {}, onDelta: { _ in })
            XCTFail("JSON task accepted")
        } catch { XCTAssertEqual(error as? ResponsesTextError, .unsupportedCapability) }
        let jsonRequests = await jsonWire.requests; XCTAssertTrue(jsonRequests.isEmpty)
    }
}
