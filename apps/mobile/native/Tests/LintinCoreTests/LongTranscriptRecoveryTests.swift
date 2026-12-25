import XCTest
@testable import LintinCore

/// Long synthetic transcript and scripted replies: tests batching/persistence,
/// not real-model quality, timing or provider reliability.
final class LongTranscriptRecoveryTests: XCTestCase {
    private actor EchoWire: ProviderHTTPTransport {
        let failAt: Int?
        private(set) var generated = 0
        init(failAt: Int? = nil) { self.failAt = failAt }
        func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
            if request.url?.path.hasSuffix("input_tokens") == true {
                return .init(data: Data("{\"object\":\"response.input_tokens\",\"input_tokens\":80}".utf8), status: 200)
            }
            generated += 1
            if generated == failAt { throw ProviderTransportError.timedOut }
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: request.httpBody!) as? [String: Any])
            let input = try XCTUnwrap(body["input"] as? String)
            let start = try XCTUnwrap(input.range(of: "<transcript_segments>\n")), end = try XCTUnwrap(input.range(of: "\n</transcript_segments>"))
            let batch = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(input[start.upperBound..<end.lowerBound].utf8)) as? [[String: Any]])
            let output = ["segments": batch.map { ["segment_id": $0["segment_id"]!, "corrected_text": $0["candidate_text"]!,
                                                    "decision": "unchanged", "changes": []] as [String: Any] }]
            let text = String(decoding: try JSONSerialization.data(withJSONObject: output), as: UTF8.self)
            let response: [String: Any] = ["id": "fixture", "object": "response", "status": "completed", "output": [
                ["type": "message", "role": "assistant", "status": "completed", "content": [["type": "output_text", "text": text]]]]]
            return .init(data: try JSONSerialization.data(withJSONObject: response), status: 200)
        }
    }

    func testTwoHourTranscriptRetriesOnlyUncompletedBatchesAndPreservesRawClock() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let asr = try XCTUnwrap(f.db.providerRecords().first { $0.configuration.scope == .asr })
        let sourceID = UUID().uuidString
        _ = try f.db.reserveASR(id: sourceID, episodeID: 1, provider: asr.configuration, providerRevision: 1, confirmed: true)
        _ = try f.db.beginASRSubmission(id: sourceID)
        let text = "这是一段验证长播客批次恢复的合成原文，时间与来源标识应当保留，任何没有支持的模型修改都不会覆盖证据。"
        var spans: [ASRSpan] = []
        for index in 0..<2000 {
            spans.append(.init(start: Double(index) * 3.6, end: Double(index + 1) * 3.6,
                               text: text, speaker: index % 2 == 0 ? "A" : "B"))
        }
        _ = try f.db.publishASRTranscript(id: sourceID, result: .init(rawResponse: Data("{\"fixture\":true}".utf8), spans: spans, language: "zh"))
        let input = try f.db.knowledgeEpisodeInput(episodeID: 1), capability = try f.register()
        let provenance = AIBundleProvenance(providerID: f.profile.configuration.id, model: f.profile.configuration.model,
            promptVersion: "long-cleanup-fixture", inputSHA256: input.fingerprint)
        let old = try f.db.reserveResponsesAIBundle(id: UUID().uuidString, episodeID: 1, provenance: provenance,
                                                   capabilityID: capability.id, confirmed: true)
        let segments = try stride(from: 0, to: input.source.segmentCount, by: 500).flatMap {
            try f.db.transcriptSegments(episodeID: 1, taskID: sourceID, offset: $0, limit: 500)
        }
        let batchCount = try TranscriptCleanupGeneration.batches(segments).count
        XCTAssertGreaterThan(batchCount, 3)
        func cleanup(_ attempt: AIBundleAttempt, _ wire: EchoWire) async throws -> TranscriptCleanupGeneration {
            try await .init(catalog: .bundled(), runner: KnowledgeStepRunner(writer: f.writer, settings: f.settings,
                attempt: attempt, maximumResponseBytes: 2_000_000, transport: wire), profile: f.profile,
                maximumOutputTokens: 20, maximumRequestBytes: 2_000_000)
        }
        let first = EchoWire(failAt: 2)
        do { _ = try await cleanup(old, first).generate(input, segments: segments); XCTFail("expected interruption") }
        catch KnowledgeStageError.requestTimedOut {}
        XCTAssertEqual(try f.db.knowledgeEpisodeState(episodeID: 1).status, "RESULT_UNKNOWN")
        XCTAssertNil(try f.db.correctedTranscript(episodeID: 1))
        let cached = try f.db.captureKnowledgeCheckpoints(old)
        var next: AIBundleAttempt!
        try f.db.transaction {
            try f.db.execute("UPDATE ai_bundle_attempts SET status='CANCELLED' WHERE id=?", [old.id])
            next = try f.db.reserveResponsesAIBundle(id: UUID().uuidString, episodeID: 1, provenance: provenance,
                capabilityID: capability.id, confirmed: true)
            try f.db.adoptKnowledgeCheckpoints(cached, into: next)
        }
        let retry = EchoWire()
        let result = try await cleanup(next, retry).generate(input, segments: segments)
        try f.db.publishTranscriptCleanup(result, attempt: next, input: input)
        let calls = await retry.generated
        XCTAssertEqual(calls, 46 - cached.steps.count, "The 2,000-row fixture has 46 bounded packets; every saved packet is reused")
        let raw = try stride(from: 0, to: input.source.segmentCount, by: 500).flatMap {
            try f.db.transcriptSegments(episodeID: 1, taskID: sourceID, offset: $0, limit: 500)
        }
        XCTAssertEqual(raw, segments)
        let corrected = try stride(from: 0, to: input.source.segmentCount, by: 500).flatMap {
            try f.db.correctedTranscriptSegments(episodeID: 1, taskID: sourceID, projectionID: next.id, offset: $0, limit: 500)
        }
        XCTAssertEqual(corrected.map(\.start), raw.map(\.start)); XCTAssertEqual(corrected.map(\.end), raw.map(\.end))
        XCTAssertEqual(corrected.map(\.speaker), raw.map(\.speaker))
        XCTAssertEqual(try f.db.query("PRAGMA foreign_key_check"), [])
    }
}
