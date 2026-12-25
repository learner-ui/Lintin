import Foundation
import XCTest
@testable import LintinCore

/// Synthetic protocol fixtures, not captured provider success or verified model limits.
final class ResponsesKnowledgePortTests: XCTestCase {
    private final class Secrets: ProviderSecretStore, @unchecked Sendable {
        private let lock = NSLock()
        private var values: [String: String] = [:]
        func insert(_ secret: String, account: String) throws { lock.withLock { values[account] = secret } }
        func read(account: String) throws -> String? { lock.withLock { values[account] } }
        func remove(account: String) throws { _ = lock.withLock { values.removeValue(forKey: account) } }
    }
    private actor Transport: ProviderHTTPTransport {
        var requests: [URLRequest] = []
        var responses: [ProviderHTTPResponse]
        init(_ responses: [ProviderHTTPResponse]) { self.responses = responses }
        func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
            try Task.checkCancellation()
            requests.append(request)
            guard !responses.isEmpty else { throw ProviderTransportError.unavailable }
            return responses.removeFirst()
        }
    }
    private struct Setup {
        let directory: URL
        let settings: ProviderSettingsService
        let profile: ProviderProfile
        let request: KnowledgeStageRequest
        let capability: ResponsesKnowledgeCapability
        func port(_ transport: Transport, requestBytes: Int = 1_000_000, responseBytes: Int = 1_000_000) throws -> ResponsesKnowledgePort {
            try .init(capability: capability, settings: settings, transport: transport,
                      maximumRequestBytes: requestBytes, maximumResponseBytes: responseBytes)
        }
    }
    private func setup(inputLimit: Int = 100, revision: Int = 1, evidence: String = "synthetic-fixture") async throws -> Setup {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let settings = try ProviderSettingsService(databaseURL: directory.appendingPathComponent("db.sqlite"), secrets: Secrets())
        let config = ProviderConfiguration(id: UUID().uuidString, scope: .llm, provider: .openAICompatible,
            name: "Offline test only", baseURL: "https://example.invalid/gateway/v1", model: "fixture-model", enabled: true)
        let profile = try await settings.save(config, expectedRevision: nil, credential: .replace("fixture-secret"))
        let request = try KnowledgeStageRequest(profile: profile,
            prompt: .init(promptID: "offline.protocol", version: "v1", system: "Return JSON only", user: "逐字稿 é 👩🏽‍💻 {原文}"),
            maximumOutputTokens: 20, maximumRequestBytes: 1_000_000)
        let capability = ResponsesKnowledgeCapability(limits: .init(provider: profile.configuration, providerRevision: revision,
            maximumInputTokens: inputLimit, maximumOutputTokens: 20, window: .shared(totalTokens: 120), evidenceID: evidence),
            protocolEvidenceID: evidence)
        return .init(directory: directory, settings: settings, profile: profile, request: request, capability: capability)
    }
    private func response(_ body: Any, status: Int = 200) throws -> ProviderHTTPResponse {
        .init(data: try JSONSerialization.data(withJSONObject: body), status: status)
    }
    private func count(_ tokens: Any = 80) throws -> ProviderHTTPResponse {
        try response(["object": "response.input_tokens", "input_tokens": tokens])
    }
    private func message(_ content: [[String: Any]] = [["type": "output_text", "text": "{\"ok\":true}"]]) -> [String: Any] {
        ["id": "msg_fixture", "type": "message", "role": "assistant", "status": "completed", "content": content]
    }
    private func envelope(_ items: [[String: Any]]) -> [String: Any] {
        ["id": "resp_fixture", "object": "response", "status": "completed", "error": NSNull(),
         "incomplete_details": NSNull(), "output": items]
    }
    private func run(_ s: Setup, _ transport: Transport) async throws -> [String: Any] {
        let executor = KnowledgeStageExecutor(port: try s.port(transport), maximumResponseBytes: 1_000_000,
            requireCurrentAuthority: { _ in /* Synthetic explicit authority, no live job. */ })
        return try await executor.run(s.request) { try XCTUnwrap($0 as? [String: Any]) }
    }

    func testCountAndGenerateShareExactInputAndOnlyNativeHasCredential() async throws {
        let s = try await setup(); defer { try? FileManager.default.removeItem(at: s.directory) }
        let output = envelope([["id": "reason_fixture", "type": "reasoning", "summary": [], "encrypted_content": "not-published"], message()])
        let transport = try Transport([count(), response(output)])
        let result = try await run(s, transport)
        XCTAssertEqual(result["ok"] as? Bool, true)
        let requests = await transport.requests
        XCTAssertEqual(requests.map { $0.url!.absoluteString }, [
            "https://example.invalid/gateway/v1/responses/input_tokens", "https://example.invalid/gateway/v1/responses"])
        let first = try XCTUnwrap(JSONSerialization.jsonObject(with: requests[0].httpBody!) as? [String: Any])
        var second = try XCTUnwrap(JSONSerialization.jsonObject(with: requests[1].httpBody!) as? [String: Any])
        XCTAssertEqual(second.removeValue(forKey: "max_output_tokens") as? Int, 20)
        XCTAssertEqual(second.removeValue(forKey: "store") as? Bool, false)
        XCTAssertEqual(second.removeValue(forKey: "stream") as? Bool, false)
        XCTAssertTrue(NSDictionary(dictionary: first).isEqual(to: second))
        XCTAssertEqual(first["instructions"] as? String, s.request.prompt.system)
        XCTAssertEqual(first["input"] as? String, s.request.prompt.user)
        XCTAssertEqual(first["truncation"] as? String, "disabled")
        XCTAssertEqual((first["text"] as? [String: [String: String]])?["format"]?["type"], "json_object")
        for request in requests {
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer fixture-secret")
            XCTAssertNil(request.value(forHTTPHeaderField: "xi-api-key"))
            XCTAssertFalse(String(decoding: request.httpBody!, as: UTF8.self).contains("fixture-secret"))
        }
    }

    func testMalformedOrOverBudgetCountsNeverGenerate() async throws {
        let s = try await setup(); defer { try? FileManager.default.removeItem(at: s.directory) }
        // Annotated: mixed literals need a stable element type on older toolchains.
        let cases: [Any] = [true, -1, 1.5, "80", NSNull(), 1e100]
        for tokens in cases {
            let transport = try Transport([count(tokens)])
            do { _ = try await run(s, transport); XCTFail("Invalid count accepted") }
            catch { XCTAssertEqual(error as? KnowledgeStageError, .measurementFailed) }
            let sent = await transport.requests; XCTAssertEqual(sent.count, 1)
        }
        for body: [String: Any] in [["input_tokens": 80], ["object": "wrong", "input_tokens": 80]] {
            let transport = try Transport([response(body)])
            do { _ = try await run(s, transport); XCTFail("Unknown count schema accepted") }
            catch { XCTAssertEqual(error as? KnowledgeStageError, .measurementFailed) }
        }
        let over = try Transport([count(101)])
        do { _ = try await run(s, over); XCTFail("Over budget generated") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .inputLimit) }
        let sent = await over.requests; XCTAssertEqual(sent.count, 1)
        let zero = try Transport([count(0)])
        let measured = try await s.port(zero).measure(s.request)
        XCTAssertEqual(measured.inputTokens, 0)
    }

    func testMissingCapabilityAndStaleRevisionNeverSend() async throws {
        for (input, revision, evidence) in [(0, 1, "fixture"), (100, 2, "fixture"), (100, 1, "")] {
            let s = try await setup(inputLimit: input, revision: revision, evidence: evidence)
            defer { try? FileManager.default.removeItem(at: s.directory) }
            let transport = Transport([])
            do { _ = try await s.port(transport).measure(s.request); XCTFail("Invalid capability accepted") }
            catch { }
            let requests = await transport.requests; XCTAssertTrue(requests.isEmpty)
        }
    }

    func testIncompleteRefusalToolsAndMalformedJSONCannotBecomeSuccess() async throws {
        let s = try await setup(); defer { try? FileManager.default.removeItem(at: s.directory) }
        var incomplete = envelope([message()]); incomplete["status"] = "incomplete"
        var failed = envelope([message()]); failed["error"] = ["message": "private response"]
        var partial = envelope([message()]); partial["incomplete_details"] = ["reason": "max_output_tokens"]
        var unfinishedMessage = message(); unfinishedMessage["status"] = "in_progress"
        var commentary = message(); commentary["phase"] = "commentary"
        let invalid: [[String: Any]] = [incomplete, failed, partial, envelope([]), envelope([unfinishedMessage]),
            envelope([commentary]), envelope([message(), message()]),
            envelope([["type": "function_call", "arguments": "{}"]]),
            envelope([message([["type": "refusal", "refusal": "no"]])]),
            envelope([message([["type": "output_text", "text": "[]"]])]),
            envelope([message([["type": "output_text", "text": NSNull()]])]),
            ["output_text": "{\"ok\":true}"]]
        for (index, body) in invalid.enumerated() {
            let transport = try Transport([count(), response(body)])
            do { _ = try await run(s, transport); XCTFail("Invalid response accepted") }
            catch { XCTAssertEqual(error as? KnowledgeStageError,
                index == 0 ? .incompleteResponse : index == 1 ? .providerRejected(.unknown) : index == 8 ? .providerRejected(.request) : .invalidOutput) }
            let sent = await transport.requests; XCTAssertEqual(sent.count, 2)
        }
        let fenced = envelope([message([["type": "output_text", "text": "```json\n{\"ok\":true}\n```"]])])
        let fencedTransport = try Transport([count(), response(fenced)])
        let fencedOutput = try await run(s, fencedTransport)
        XCTAssertEqual(fencedOutput["ok"] as? Bool, true)
        let fragments = message([["type": "output_text", "text": "{\"ok\":"], ["type": "output_text", "text": "true}"]])
        let transport = try Transport([count(), response(envelope([fragments]))])
        let output = try await run(s, transport); XCTAssertEqual(output["ok"] as? Bool, true)
    }

    func testHTTPFailuresOnlyRetryKnownTransientGenerationOnce() async throws {
        let s = try await setup(); defer { try? FileManager.default.removeItem(at: s.directory) }
        for code in [302, 401, 403, 404, 429, 500] {
            for generation in [false, true] {
                var replies: [ProviderHTTPResponse] = generation ? [try count()] : []
                replies.append(try response(["error": "private reflected value"], status: code))
                if generation && code == 500 { replies.append(try response(["error": "private reflected value"], status: code)) }
                let transport = Transport(replies)
                do { _ = try await run(s, transport); XCTFail("HTTP error accepted") }
                catch { XCTAssertEqual(error as? KnowledgeStageError, generation ? .httpStatus(code) : .measurementFailed) }
                let requests = await transport.requests; XCTAssertEqual(requests.count, generation ? (code == 500 ? 3 : 2) : 1)
                if generation && code == 500 { XCTAssertEqual(requests[1].httpBody, requests[2].httpBody) }
            }
        }
        let transport = Transport([])
        do { _ = try await run(s, transport); XCTFail("Transport failure accepted") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .measurementFailed) }
        let requests = await transport.requests; XCTAssertEqual(requests.count, 1)
    }

    func testWireSizeAndResponseBoundsFailClosed() async throws {
        let s = try await setup(); defer { try? FileManager.default.removeItem(at: s.directory) }
        let empty = Transport([])
        do { _ = try await s.port(empty, requestBytes: 1).measure(s.request); XCTFail("Large request accepted") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .requestTooLarge) }
        let requests = await empty.requests; XCTAssertTrue(requests.isEmpty)
        for body in [Data(), Data(repeating: 32, count: 129)] {
            let transport = Transport([.init(data: body, status: 200)])
            do { _ = try await s.port(transport, responseBytes: 128).measure(s.request); XCTFail("Invalid response size") }
            catch { XCTAssertEqual(error as? ProviderTransportError, .responseTooLarge) }
        }
    }

    func testCredentialRotationBetweenCountAndGenerationRejectsSubmission() async throws {
        let s = try await setup(); defer { try? FileManager.default.removeItem(at: s.directory) }
        let transport = try Transport([count(), response(envelope([message()]))])
        let port = try s.port(transport)
        _ = try await port.measure(s.request)
        _ = try await s.settings.save(s.profile.configuration, expectedRevision: 1, credential: .replace("rotated-fixture"))
        do { _ = try await port.generate(s.request); XCTFail("Rotated profile accepted") }
        catch ProviderSettingsError.credentialRequired { }
        let requests = await transport.requests; XCTAssertEqual(requests.count, 1)
    }

    func testCancellationBeforeRequestDoesNotReadOrSend() async throws {
        let s = try await setup(); defer { try? FileManager.default.removeItem(at: s.directory) }
        let transport = Transport([]); let port = try s.port(transport)
        let task = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            return try await port.measure(s.request)
        }
        do { _ = try await task.value; XCTFail("Cancelled request accepted") }
        catch is CancellationError { }
        let requests = await transport.requests; XCTAssertTrue(requests.isEmpty)
    }
}
