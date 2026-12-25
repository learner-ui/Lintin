import Foundation
import XCTest
@testable import LintinCore

/// Real default templates and durable native authority; only HTTP counts are synthetic.
final class KnowledgeTokenPromptIntegrationTests: XCTestCase {
    private actor CountWire: ProviderHTTPTransport {
        private(set) var requests: [URLRequest] = []
        let reduceTokens: Int
        init(reduceTokens: Int) { self.reduceTokens = reduceTokens }
        func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
            XCTAssertTrue(request.url!.path.hasSuffix("/responses/input_tokens"))
            requests.append(request)
            let count = requests.count == 1 ? 80 : reduceTokens
            return .init(data: try JSONSerialization.data(withJSONObject: ["object": "response.input_tokens", "input_tokens": count]), status: 200)
        }
    }
    private func json(_ value: Any) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes]), as: UTF8.self)
    }

    func testDefaultPromptsAdmitFullMapAndCompleteReduceWithoutGeneration() async throws {
        try await verify(reduceTokens: 80)
    }
    func testOversizedReduceNeverDropsMapResultsOrAutomaticallyRetries() async throws {
        try await verify(reduceTokens: 101)
    }
    private func verify(reduceTokens: Int) async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let record = try f.register(), attempt = try f.reserve(record.id), wire = CountWire(reduceTokens: reduceTokens)
        let executor = try await KnowledgeStageExecutor.responses(writer: f.writer, settings: f.settings,
            attempt: attempt, maximumResponseBytes: 1_000_000, transport: wire)
        let catalog = try ProductionPromptCatalog.bundled()
        let map = try catalog.prompt("episode.knowledge.map"), reduce = try catalog.prompt("episode.knowledge.reduce")
        let meta = try json(["episode_id": 1, "title": "Synthetic episode", "transcript_anchors": [], "knowledge_scope": ["mode": "map_reduce"]] as [String: Any])
        let language = "Synthetic fixture: return English JSON."
        let plan = try await KnowledgeTokenMapPlan.build(sources: [.init(title: "Synthetic section", sectionOrder: 0,
            paragraphIndex: 0, pieceIndex: 0, startSeconds: 0, text: "Synthetic source é 🙂")],
            limits: .init(maximumSourceBytes: 1_000_000, maximumChunks: 10, maximumMeasurements: 30), executor: executor) { candidate in
                let prompt = try map.render(["source_meta_json": meta, "language_instructions": language, "chunk_json": self.json(candidate.payload)])
                return try .init(profile: f.profile, prompt: prompt, maximumOutputTokens: 20, maximumRequestBytes: 1_000_000)
            }
        XCTAssertEqual(plan.chunks.count, 1)
        let output = try JSONSerialization.jsonObject(with: Data(f.envelope().json.utf8))
        let results = [KnowledgeTokenMapPlan.Result(planFingerprint: plan.fingerprint, chunkIndex: 1,
            requestFingerprint: plan.chunks[0].request.fingerprint, output: output)]
        let allEvidence = try json(plan.aggregate(results))
        do {
            _ = try await plan.admitReduction(results: [], executor: executor) { _ in
                XCTFail("Missing evidence reached rendering"); return plan.chunks[0].request
            }
            XCTFail("Incomplete reduction admitted")
        } catch { XCTAssertEqual(error as? KnowledgeTokenPlanError, .incompleteResults) }
        let before = await wire.requests; XCTAssertEqual(before.count, 1)
        let expectedReduce = try reduce.render(["source_meta_json": meta, "language_instructions": language, "map_outputs_json": allEvidence])
        do {
            let admitted = try await plan.admitReduction(results: results, executor: executor) { input in
                XCTAssertEqual(try self.json(input), allEvidence)
                return try .init(profile: f.profile, prompt: reduce.render(["source_meta_json": meta,
                    "language_instructions": language, "map_outputs_json": self.json(input)]),
                    maximumOutputTokens: 20, maximumRequestBytes: 1_000_000)
            }
            XCTAssertEqual(reduceTokens, 80)
            XCTAssertEqual(admitted.request.prompt, expectedReduce)
            XCTAssertEqual(admitted.measurement.inputTokens, reduceTokens)
        } catch {
            XCTAssertEqual(reduceTokens, 101)
            XCTAssertEqual(error as? KnowledgeStageError, .inputLimit)
        }
        let requests = await wire.requests
        XCTAssertEqual(requests.count, 2)
        for (index, request) in requests.enumerated() {
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: request.httpBody!) as? [String: Any])
            let expected = index == 0 ? plan.chunks[0].request.prompt : expectedReduce
            XCTAssertEqual(body["input"] as? String, expected.user)
            XCTAssertEqual(body["instructions"] as? String, expected.system)
            XCTAssertEqual(body["truncation"] as? String, "disabled")
        }
        XCTAssertEqual(try json(plan.aggregate(results)), allEvidence)
        XCTAssertNil(try f.db.currentAIBundle(episodeID: 1))
        XCTAssertEqual(try f.db.aiBundleAttempt(id: attempt.id)?.status, "PENDING")
    }
}
