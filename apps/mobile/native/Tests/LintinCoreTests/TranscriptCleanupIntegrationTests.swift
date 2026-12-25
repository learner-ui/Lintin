import Foundation
import XCTest
@testable import LintinCore

final class TranscriptCleanupIntegrationTests: XCTestCase {
    private actor Wire: ProviderHTTPTransport {
        let output: [String: Any]
        let correction: [String: Any]?
        let networkFailure: Bool
        private(set) var calls = 0
        private(set) var bodies: [String] = []
        init(_ output: [String: Any], correction: [String: Any]? = nil, networkFailure: Bool = false) {
            self.output = output; self.correction = correction; self.networkFailure = networkFailure
        }
        func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
            if request.url!.path.hasSuffix("/input_tokens") {
                return .init(data: Data("{\"object\":\"response.input_tokens\",\"input_tokens\":80}".utf8), status: 200)
            }
            calls += 1; bodies.append(String(decoding: request.httpBody!, as: UTF8.self))
            if networkFailure { throw ProviderTransportError.timedOut }
            let output = calls > 1 ? correction ?? self.output : self.output
            return .init(data: try JSONSerialization.data(withJSONObject: ["id": "resp_cleanup_fixture", "object": "response", "status": "completed",
                "error": NSNull(), "incomplete_details": NSNull(), "output": [["id": "msg_cleanup", "type": "message", "role": "assistant", "status": "completed",
                "content": [["type": "output_text", "text": TranscriptCleanupGeneration.json(output)]]]]]), status: 200)
        }
    }
    private func prepare(_ f: CapabilityFixture) throws -> (KnowledgeEpisodeInput, AIBundleAttempt, [TranscriptSegment]) {
        let input = try f.db.knowledgeEpisodeInput(episodeID: 1), cap = try f.register()
        let p = f.profile.configuration
        let attempt = try f.db.reserveResponsesAIBundle(id: UUID().uuidString, episodeID: 1,
            provenance: .init(providerID: p.id, model: p.model, promptVersion: "cleanup-integration", inputSHA256: input.fingerprint), capabilityID: cap.id, confirmed: true)
        return (input, attempt, try f.db.transcriptSegments(episodeID: 1, taskID: input.source.taskID))
    }
    private func graph(_ f: CapabilityFixture, _ attempt: AIBundleAttempt, _ wire: Wire) async throws -> TranscriptCleanupGeneration {
        try await .init(catalog: .bundled(), runner: KnowledgeStepRunner(writer: f.writer, settings: f.settings, attempt: attempt,
            maximumResponseBytes: 1_000_000, transport: wire), profile: f.profile, maximumOutputTokens: 20, maximumRequestBytes: 1_000_000)
    }
    private var punctuation: [String: Any] {
        ["segments": [["segment_id": "0", "corrected_text": "Synthetic source.", "decision": "changed", "changes": []]]]
    }
    func testPublishPrefersCorrectedReaderAndKnowledgeButRetainsCanonicalAndAudit() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let (input, attempt, segments) = try prepare(f), wire = Wire(punctuation)
        let cleanup = try await graph(f, attempt, wire)
        let result = try await cleanup.generate(input, segments: segments)
        XCTAssertNil(try f.db.correctedTranscript(episodeID: 1))
        try f.db.publishTranscriptCleanup(result, attempt: attempt, input: input)
        let repeated = try await cleanup.generate(input, segments: segments)
        try f.db.publishTranscriptCleanup(repeated, attempt: attempt, input: input)
        let calls = await wire.calls; XCTAssertEqual(calls, 1, "Checkpoint validation is local, not a paid replay")
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        XCTAssertEqual(try reopened.transcriptSegments(episodeID: 1, taskID: input.source.taskID), segments)
        XCTAssertEqual(try reopened.query("SELECT raw_json FROM transcript_assets"), [["{}"]])
        XCTAssertEqual(try reopened.displayTranscript(episodeID: 1)?.projectionID, attempt.id)
        let corrected = try reopened.correctedTranscriptSegments(episodeID: 1, taskID: input.source.taskID, projectionID: attempt.id, offset: 0, limit: 100)
        XCTAssertEqual(corrected.first?.text, "Synthetic source."); XCTAssertEqual(corrected.first?.start, segments.first?.start)
        XCTAssertEqual(corrected.first?.end, segments.first?.end); XCTAssertEqual(corrected.first?.speaker, segments.first?.speaker)
        XCTAssertEqual(try reopened.knowledgeEpisodeInput(episodeID: 1).input.transcript, "Synthetic source.")
        XCTAssertEqual(try reopened.knowledgeEpisodeInput(for: attempt).fingerprint, input.fingerprint)
        XCTAssertTrue(try XCTUnwrap(reopened.correctedTranscript(episodeID: 1)).auditJSON.contains("punctuation"))
        XCTAssertGreaterThan(try XCTUnwrap(reopened.transcript(episodeID: 1)).contentBytes, input.source.contentBytes)
        XCTAssertThrowsError(try reopened.correctedTranscriptSegments(episodeID: 1, taskID: input.source.taskID, projectionID: UUID().uuidString, offset: 0, limit: 100))
        try reopened.deleteAIContent(episodeID: 1, expectedGeneration: attempt.generation, confirmed: true)
        XCTAssertNotNil(try reopened.correctedTranscript(episodeID: 1))
        try reopened.deleteTranscript(episodeID: 1, expectedRevision: input.source.revision, confirmed: true)
        XCTAssertNil(try reopened.correctedTranscript(episodeID: 1)); XCTAssertTrue(try reopened.query("SELECT * FROM transcript_corrected_segments").isEmpty)
        XCTAssertThrowsError(try reopened.publishTranscriptCleanup(result, attempt: attempt, input: input))
        XCTAssertEqual(try reopened.query("PRAGMA foreign_key_check"), [])
    }
    func testMetadataChangeDuringCleanupCannotPublishOrChangeConfirmedInput() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let (input, attempt, segments) = try prepare(f), wire = Wire(punctuation)
        let result = try await graph(f, attempt, wire).generate(input, segments: segments)
        try f.db.execute("UPDATE episodes SET title='Changed metadata' WHERE id=1")
        XCTAssertThrowsError(try f.db.publishTranscriptCleanup(result, attempt: attempt, input: input))
        XCTAssertNil(try f.db.correctedTranscript(episodeID: 1))
        XCTAssertEqual(try f.db.transcriptSegments(episodeID: 1, taskID: input.source.taskID), segments)
    }
    func testInvalidResponseCannotPublishPartialProjection() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let (input, attempt, segments) = try prepare(f), wire = Wire(["segments": []])
        do { _ = try await graph(f, attempt, wire).generate(input, segments: segments); XCTFail("Invalid cleanup accepted") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .invalidOutput) }
        XCTAssertNil(try f.db.correctedTranscript(episodeID: 1))
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "transcript.cleanup.1")?.status, "FAILED")
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "transcript.cleanup.1.correction")?.status, "FAILED")
        let calls = await wire.calls; XCTAssertEqual(calls, 2, "One correction only; persistent invalidity still fails")
        XCTAssertEqual(try f.db.transcriptSegments(episodeID: 1, taskID: input.source.taskID), segments)
    }

    func testReceivedInvalidCleanupGetsOneStrictCorrectionAndThenReusesIt() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let (input, attempt, segments) = try prepare(f)
        let wire = Wire(["segments": [["segment_id": 0, "corrected_text": "bad"]]], correction: punctuation)
        let cleanup = try await graph(f, attempt, wire)
        let result = try await cleanup.generate(input, segments: segments)
        XCTAssertEqual(result.segments.first?["corrected_text"] as? String, "Synthetic source.")
        XCTAssertEqual(try f.db.knowledgeProgress(attemptID: attempt.id).batchCompleted, 1)
        XCTAssertEqual(try f.db.knowledgeProgress(attemptID: attempt.id).batchCount, 1)
        _ = try await cleanup.generate(input, segments: segments)
        let calls = await wire.calls; XCTAssertEqual(calls, 2, "Resume must not resend either request")
        let bodies = await wire.bodies
        XCTAssertTrue(bodies[1].contains("原输入的字符串ID"))
        XCTAssertTrue(bodies[1].contains("validation_feedback")); XCTAssertTrue(bodies[1].contains("entity_candidates"))
        XCTAssertEqual(try f.db.query("SELECT prompt_version FROM knowledge_steps WHERE step_key='transcript.cleanup.1.correction'"), [[result.promptVersion + ":correction-v1"]])
        try f.db.publishTranscriptCleanup(result, attempt: attempt, input: input)
        XCTAssertEqual(try f.db.transcriptSegments(episodeID: 1, taskID: input.source.taskID), segments)
    }

    func testUnknownTransportFailureNeverBecomesAnAutomaticCleanupCorrection() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let (input, attempt, segments) = try prepare(f), wire = Wire(punctuation, networkFailure: true)
        do { _ = try await graph(f, attempt, wire).generate(input, segments: segments); XCTFail("timeout") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .requestTimedOut) }
        let calls = await wire.calls; XCTAssertEqual(calls, 1)
        XCTAssertNil(try f.db.knowledgeStep(attemptID: attempt.id, key: "transcript.cleanup.1.correction"))
        XCTAssertEqual(try f.db.knowledgeEpisodeState(episodeID: 1).status, "RESULT_UNKNOWN")
    }
    func testSchemaTwentyOneUpgradePreservesRawAndPlayback() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let original = try f.db.transcript(episodeID: 1)
        try f.db.execute("DROP TABLE transcript_corrected_segments"); try f.db.execute("DROP TABLE transcript_corrected")
        try f.db.execute("PRAGMA user_version=21")
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        XCTAssertEqual(try reopened.transcript(episodeID: 1), original)
        XCTAssertEqual(try reopened.query("PRAGMA user_version"), [["47"]])
        XCTAssertEqual(try reopened.query("PRAGMA integrity_check"), [["ok"]])
    }
}
