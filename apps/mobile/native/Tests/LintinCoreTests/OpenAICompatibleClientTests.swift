import Foundation
import XCTest
@testable import LintinCore

/// Replays scripts recorded from desktop `ai_provider.OpenAICompatibleClient` (httpx.MockTransport) and requires the
/// same request sequence, bodies and results. Synthetic key and endpoint only; no network.
final class OpenAICompatibleClientTests: XCTestCase {
    private struct Parity: Decodable {
        struct Request: Decodable { let method: String; let path: String; let body: JSONValue? }
        struct Case: Decodable {
            let name: String; let mode: String; let effort: String; let call: String
            let script: [[JSONValue]]; let requests: [Request]; let result: [String: JSONValue]; let deltas: [String]
        }
        struct Extraction: Decodable { let input: String; let output: JSONValue?; let error: String? }
        let cases: [Case]; let extraction: [Extraction]; let urls: [[JSONValue]]
    }

    /// Minimal JSON tree used to compare with Foundation objects.
    private enum JSONValue: Decodable {
        case null, bool(Bool), number(Double), string(String), array([JSONValue]), object([String: JSONValue])
        init(from decoder: Decoder) throws {
            let c = try decoder.singleValueContainer()
            if c.decodeNil() { self = .null } else if let v = try? c.decode(Bool.self) { self = .bool(v) }
            else if let v = try? c.decode(Double.self) { self = .number(v) } else if let v = try? c.decode(String.self) { self = .string(v) }
            else if let v = try? c.decode([JSONValue].self) { self = .array(v) } else { self = .object(try c.decode([String: JSONValue].self)) }
        }
        var foundation: Any {
            switch self {
            case .null: return NSNull()
            case .bool(let v): return v
            case .number(let v): return v
            case .string(let v): return v
            case .array(let v): return v.map(\.foundation)
            case .object(let v): return v.mapValues(\.foundation)
            }
        }
        var string: String? { if case .string(let v) = self { return v }; return nil }
    }

    private actor ScriptedTransport: ProviderHTTPStreamingTransport {
        private var steps: [(Int, String, Any)]
        private(set) var requests: [(method: String, path: String, body: Any?)] = []
        init(_ steps: [(Int, String, Any)]) { self.steps = steps }

        private func record(_ request: URLRequest) -> (Int, String, Any) {
            let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) }
            requests.append((request.httpMethod ?? "GET", request.url?.path ?? "", body))
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer sk-fixture")
            return steps.removeFirst()
        }
        func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
            let (status, _, payload) = record(request)
            return .init(data: try JSONSerialization.data(withJSONObject: payload, options: .fragmentsAllowed), status: status)
        }
        func stream(_ request: URLRequest, onEvent: @Sendable (Data) async throws -> Bool) async throws {
            let (status, kind, payload) = record(request)
            guard (200..<300).contains(status) else { throw ProviderTransportError.http(status) }
            XCTAssertEqual(kind, "sse")
            var text = ""
            for event in payload as? [Any] ?? [] {
                let encoded = event is String ? event as! String
                    : String(decoding: try JSONSerialization.data(withJSONObject: event), as: UTF8.self)
                text += "data: " + encoded + "\n\n"
            }
            var decoder = ProviderSSEDecoder(maximumBytes: 1 << 20)
            for byte in Data(text.utf8) {
                if let frame = try decoder.append(byte), try await !onEvent(frame) { return }
            }
        }
    }

    private actor Deltas { var values: [String] = []; func add(_ v: String) { values.append(v) } }

    func testHTTP200ErrorIsNotEmptyOutputOrProtocolFallback() async throws {
        let cases: [(Any, OpenAIErrorEnvelope)] = [
            (["type": "server_error", "code": NSNull(), "message": "private-upstream-url: EOF"], .server),
            (["type": "invalid_request_error", "code": "invalid_api_key"], .authentication),
            (["code": "insufficient_quota"], .quota), (["type": "rate_limit_error"], .rateLimited),
            (["type": "invalid_request_error"], .request), (["message": "private-response"], .unknown),
            ("private-error", .unknown)]
        for mode: ProviderAPIMode in [.chatCompletions, .responses, .auto] {
            for (error, expected) in cases {
                let payload: [String: Any] = ["error": error, "output_text": "partial",
                    "choices": [["message": ["content": "partial"]]]]
                let transport = ScriptedTransport([(200, "json", payload), (200, "json", payload)])
                let configuration = ProviderConfiguration(id: UUID().uuidString, scope: .llm, provider: .openAICompatible,
                    name: "Fixture", baseURL: "https://fixture.invalid/v1", model: "fixture", enabled: true, apiMode: mode)
                let client = OpenAICompatibleClient(configuration: configuration, apiKey: "sk-fixture", transport: transport,
                    emptyContentDelayNanoseconds: 0)
                let journal = ProcessingDiagnosticJournal(file: nil)
                await ProcessingTrace.$journal.withValue(journal) {
                    do { _ = try await client.generate(system: "system", user: "user", json: true); XCTFail("Accepted error envelope") }
                    catch { XCTAssertEqual(error as? OpenAIErrorEnvelope, expected) }
                }
                let requests = await transport.requests
                XCTAssertEqual(requests.count, 1, "Received errors are not empty-output retries or protocol fallbacks")
                let report = await journal.report()
                XCTAssertEqual(report.events.last?.detail.providerError, expected)
                XCTAssertFalse(String(decoding: try JSONEncoder().encode(report), as: UTF8.self).contains("private-"))
            }
        }
    }

    private func parity() throws -> Parity {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "OpenAICompatibleParity", withExtension: "json", subdirectory: "Resources")
            ?? Bundle.module.url(forResource: "OpenAICompatibleParity", withExtension: "json"))
        return try JSONDecoder().decode(Parity.self, from: Data(contentsOf: url))
    }

    func testRequestsAndResultsMatchDesktopClient() async throws {
        let cases = try parity().cases
        XCTAssertEqual(cases.count, 9)
        for item in cases {
            let steps = item.script.map { step -> (Int, String, Any) in
                guard case .number(let status) = step[0], let kind = step[1].string else { fatalError("script") }
                return (Int(status), kind, step[2].foundation)
            }
            let transport = ScriptedTransport(steps)
            let config = ProviderConfiguration(id: UUID().uuidString, scope: .llm, provider: .openAICompatible, name: "Fixture",
                baseURL: "https://api.example.test/v1", model: "fixture-model", enabled: true,
                apiMode: try XCTUnwrap(ProviderAPIMode(rawValue: item.mode)), reasoningEffort: item.effort)
            let client = OpenAICompatibleClient(configuration: config, apiKey: "sk-fixture", transport: transport,
                                                emptyContentDelayNanoseconds: 0)
            let deltas = Deltas()
            switch item.call {
            case "models":
                let models = try await client.listModels()
                XCTAssertEqual(models as NSArray, item.result["models"]?.foundation as? NSArray, item.name)
            default:
                let result = item.call == "stream"
                    ? try await client.stream(system: "SYSTEM", user: "USER") { await deltas.add($0) }
                    : try await client.generate(system: "SYSTEM", user: "USER", json: true)
                XCTAssertEqual(result.text, item.result["text"]?.string, item.name)
                XCTAssertEqual(result.mode, item.result["mode"]?.string, item.name)
                XCTAssertEqual(result.responseID, item.result["id"]?.string, item.name)
            }
            let recordedDeltas = await deltas.values
            XCTAssertEqual(recordedDeltas, item.deltas, item.name)
            let requests = await transport.requests
            XCTAssertEqual(requests.count, item.requests.count, item.name)
            for (recorded, expected) in zip(requests, item.requests) {
                XCTAssertEqual(recorded.method, expected.method, item.name)
                XCTAssertEqual(recorded.path, expected.path, item.name)
                switch expected.body {
                case .some(.object(let body)):
                    XCTAssertEqual(recorded.body as? NSDictionary, body.mapValues(\.foundation) as NSDictionary, item.name)
                default: XCTAssertNil(recorded.body, item.name)
                }
            }
        }
    }

    func testJSONObjectExtractionMatchesDesktop() throws {
        for item in try parity().extraction {
            if let output = item.output {
                let data = try ModelJSONObject.extract(item.input)
                XCTAssertEqual(try JSONSerialization.jsonObject(with: data) as? NSDictionary, output.foundation as? NSDictionary, item.input)
            } else {
                XCTAssertThrowsError(try ModelJSONObject.extract(item.input), item.input)
            }
        }
    }

    func testGeminiAutomaticGenerationPrefersVerifiedChatAndFallsBackOnlyOnProtocolRejection() async throws {
        let chat: [String: Any] = ["choices": [["message": ["content": "{\"ok\":true}"]]]]
        let response: [String: Any] = ["id": "resp_test", "status": "completed", "output_text": "{\"ok\":true}"]
        for fallback in [false, true] {
            let steps: [(Int, String, Any)] = fallback ? [(404, "json", [:]), (200, "json", response)] : [(200, "json", chat)]
            let transport = ScriptedTransport(steps)
            let config = ProviderConfiguration(id: UUID().uuidString, scope: .llm, provider: .openAICompatible,
                name: "Fixture", baseURL: "https://example.test/v1", model: "gemini-3.8-flash-high", enabled: true)
            let result = try await OpenAICompatibleClient(configuration: config, apiKey: "sk-fixture", transport: transport)
                .generate(system: "Return JSON", user: "Test", json: true)
            XCTAssertEqual(result.mode, fallback ? "responses" : "chat_completions")
            let paths = await transport.requests.map(\.path)
            XCTAssertEqual(paths, fallback ? ["/v1/chat/completions", "/v1/responses"] : ["/v1/chat/completions"])
        }
    }

    func testBaseURLRuleMatchesDesktop() throws {
        let urls = try parity().urls
        XCTAssertGreaterThan(urls.count, 20)
        for pair in urls {
            let input = try XCTUnwrap(pair[0].string)
            XCTAssertEqual(ProviderConfiguration.normalizedBaseURL(input, allowLocalHTTP: true), pair[1].string, input)
        }
        // ASR endpoints stay HTTPS-only, even on a LAN.
        XCTAssertNil(ProviderConfiguration.normalizedBaseURL("http://192.168.1.20/v1", allowLocalHTTP: false))
    }
}


extension OpenAICompatibleClientTests {
    func testJSONStreamKeepsFormatAndConfiguredProtocolAndStopsAtResponsesCompletion() async throws {
        for mode: ProviderAPIMode in [.chatCompletions, .responses, .auto] {
            let chat = mode != .responses
            let events: [Any] = chat ? [
                ["choices": [["delta": ["content": "{\"ok\":true}"], "finish_reason": "stop"]]], "[DONE]"
            ] : [
                ["type": "response.output_text.delta", "delta": "{\"ok\":true}"],
                ["type": "response.completed", "response": ["id": "response_fixture"]],
                ["type": "response.failed"]
            ]
            let wire = ScriptedTransport([(200, "sse", events)])
            let config = ProviderConfiguration(id: UUID().uuidString, scope: .llm, provider: .openAICompatible,
                name: "Fixture", baseURL: "https://fixture.invalid/v1", model: "gemini-fixture", enabled: true, apiMode: mode)
            let client = OpenAICompatibleClient(configuration: config, apiKey: "sk-fixture", transport: wire)
            let deltas = Deltas()
            let output = try await client.generateStream(system: "rules", user: "source") { await deltas.add($0) }
            XCTAssertEqual(output.text, "{\"ok\":true}")
            let requests = await wire.requests
            XCTAssertEqual(requests.count, 1)
            XCTAssertEqual(requests[0].path, chat ? "/v1/chat/completions" : "/v1/responses")
            let body = try XCTUnwrap(requests[0].body as? [String: Any])
            XCTAssertEqual(body["stream"] as? Bool, true)
            if chat { XCTAssertEqual((body["response_format"] as? [String: String])?["type"], "json_object") }
            else { XCTAssertEqual(((body["text"] as? [String: Any])?["format"] as? [String: String])?["type"], "json_object") }
            let received = await deltas.values; XCTAssertEqual(received, [output.text])
        }
    }

    func testReceivedTruncationIsNotParsedAsACompleteNestedJSONObject() async throws {
        for mode: ProviderAPIMode in [.chatCompletions, .responses] {
            let payload: [String: Any] = mode == .responses
                ? ["status": "incomplete", "output_text": "{\"nested\":{}}"]
                : ["choices": [["finish_reason": "length", "message": ["content": "{\"nested\":{}}"]]]]
            let wire = ScriptedTransport([(200, "json", payload)])
            let config = ProviderConfiguration(id: UUID().uuidString, scope: .llm, provider: .openAICompatible,
                name: "Fixture", baseURL: "https://fixture.invalid/v1", model: "fixture", enabled: true, apiMode: mode)
            let client = OpenAICompatibleClient(configuration: config, apiKey: "sk-fixture", transport: wire)
            do { _ = try await client.generate(system: "rules", user: "source", json: true); XCTFail("Accepted truncated output") }
            catch { XCTAssertEqual(error as? OpenAICompatibleError, .incomplete) }
            let requests = await wire.requests; XCTAssertEqual(requests.count, 1)
        }
    }

    func testJSONStreamDoesNotRetryPartialOutputOrSwitchProtocol() async throws {
        let wire = ScriptedTransport([(200, "sse", [["choices": [["delta": ["content": "{\"incomplete\":"], "finish_reason": "length"]]]])])
        let config = ProviderConfiguration(id: UUID().uuidString, scope: .llm, provider: .openAICompatible,
            name: "Fixture", baseURL: "https://fixture.invalid/v1", model: "gemini-fixture", enabled: true)
        let client = OpenAICompatibleClient(configuration: config, apiKey: "sk-fixture", transport: wire)
        do { _ = try await client.generateStream(system: "rules", user: "source") { _ in }; XCTFail("Partial result accepted") }
        catch { XCTAssertEqual(error as? OpenAICompatibleError, .incomplete) }
        let requests = await wire.requests; XCTAssertEqual(requests.count, 1)
    }
}
