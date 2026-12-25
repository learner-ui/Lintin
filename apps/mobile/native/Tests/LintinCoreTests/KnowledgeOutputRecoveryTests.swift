import XCTest
@testable import LintinCore

final class KnowledgeOutputRecoveryTests: XCTestCase {
    private actor Wire: ProviderHTTPTransport {
        let first: String
        let always: Bool
        private(set) var generations = 0
        init(_ first: String, always: Bool = false) { self.first = first; self.always = always }
        func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
            if request.url!.path.hasSuffix("/input_tokens") {
                return .init(data: Data(#"{"object":"response.input_tokens","input_tokens":80}"#.utf8), status: 200)
            }
            generations += 1
            let mode = generations == 1 || always ? first : "valid"
            var body: [String: Any] = ["id":"fixture","object":"response","status":"completed", "error":NSNull(),"incomplete_details":NSNull()]
            let text: String
            switch mode {
            case "fence": text = "```json\n{\"answer\":1}\n```"
            case "broken": text = "{\"answer\":"
            case "empty": text = ""
            case "source": text = "{\"answer\":999}"
            default: text = "{\"answer\":1}"
            }
            body["output"] = [["type":"message","role":"assistant","status":"completed", "content":[["type":"output_text","text":text]]]]
            if mode == "incomplete" { body["status"] = "incomplete"; body["incomplete_details"] = ["reason":"max_output_tokens"] }
            if mode == "auth" { body["error"] = ["type":"authentication_error","message":"must not be used in correction"] }
            return .init(data: try JSONSerialization.data(withJSONObject: body), status: 200)
        }
    }

    private func validate(_ raw: Any) throws -> Int {
        guard (raw as? [String: Int])?["answer"] == 1 else { throw KnowledgeSpineError.invalid("source support index outside original evidence") }
        return 1
    }

    func testReceivedEmptyIncompleteSyntaxAndSourceErrorsCorrectOnceWithOriginalValidator() async throws {
        for mode in ["empty","incomplete","broken","source"] {
            let f = try CapabilityFixture(); defer { f.clean() }
            let attempt = try f.reserve(f.register().id), wire = Wire(mode)
            let runner = try await KnowledgeStepRunner(writer: f.writer, settings: f.settings, attempt: attempt,
                maximumResponseBytes: 100_000, transport: wire)
            let value = try await runner.runEditorial(key: "spine.plan", request: f.request(), maximumRequestBytes: 100_000, validate: validate)
            XCTAssertEqual(value, 1)
            let count = await wire.generations; XCTAssertEqual(count, 2, mode)
            XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "spine.plan.correction")?.status, "SUCCEEDED", mode)
        }
    }

    func testRepeatedIncompleteResponseStopsAfterOneCorrectionAndIsNotUnknown() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), wire = Wire("incomplete", always: true)
        let runner = try await KnowledgeStepRunner(writer: f.writer, settings: f.settings, attempt: attempt,
            maximumResponseBytes: 100_000, transport: wire)
        do { _ = try await runner.runEditorial(key: "spine.plan", request: f.request(), maximumRequestBytes: 100_000, validate: validate); XCTFail("Incomplete published") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .incompleteResponse) }
        let count = await wire.generations; XCTAssertEqual(count, 2)
        XCTAssertEqual(try f.db.knowledgeEpisodeState(episodeID: 1).status, "FAILED")
        XCTAssertNil(try f.db.currentAIBundle(episodeID: 1))
    }

    func testFencedValidObjectNeedsNoGenerationRetryAndAuthenticationNeverCorrects() async throws {
        for mode in ["fence","auth"] {
            let f = try CapabilityFixture(); defer { f.clean() }
            let attempt = try f.reserve(f.register().id), wire = Wire(mode)
            let runner = try await KnowledgeStepRunner(writer: f.writer, settings: f.settings, attempt: attempt,
                maximumResponseBytes: 100_000, transport: wire)
            do {
                let value = try await runner.runEditorial(key: "spine.plan", request: f.request(), maximumRequestBytes: 100_000, validate: validate)
                XCTAssertEqual(mode, "fence"); XCTAssertEqual(value, 1)
            } catch { XCTAssertEqual(mode, "auth"); XCTAssertEqual(error as? KnowledgeStageError, .providerRejected(.authentication)) }
            let count = await wire.generations; XCTAssertEqual(count, 1)
            XCTAssertNil(try f.db.knowledgeStep(attemptID: attempt.id, key: "spine.plan.correction"))
        }
    }
}
