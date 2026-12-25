import Foundation
import XCTest
@testable import LintinCore

final class KnowledgeFailedRecoveryTests: XCTestCase {
    private actor Wire: ProviderHTTPTransport {
        var outputs: [String]
        private(set) var calls = 0
        init(_ outputs: [String]) { self.outputs = outputs }
        func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
            calls += 1
            if request.url!.path.hasSuffix("/input_tokens") {
                return .init(data: Data(#"{"object":"response.input_tokens","input_tokens":80}"#.utf8), status: 200)
            }
            let output = outputs.isEmpty ? "{}" : outputs.removeFirst()
            let envelope: [String: Any] = ["id": "resp_fixture", "object": "response", "status": "completed", "error": NSNull(),
                "incomplete_details": NSNull(), "output": [["id": "msg_fixture", "type": "message", "role": "assistant", "status": "completed",
                    "content": [["type": "output_text", "text": output]]]]]
            return .init(data: try JSONSerialization.data(withJSONObject: envelope), status: 200)
        }
    }
    private func validate(_ value: Any) throws -> Int {
        guard (value as? [String: Int])?["answer"] == 1 else { throw KnowledgeStageError.invalidOutput }
        return 1
    }
    private func runner(_ f: CapabilityFixture, _ attempt: AIBundleAttempt, _ wire: Wire) async throws -> KnowledgeStepRunner {
        try await .init(writer: f.writer, settings: f.settings, attempt: attempt, maximumResponseBytes: 100_000, transport: wire)
    }

    func testFailureInFifthBatchReusesFirstFourOnlyAfterExplicitNewAttempt() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let cap = try f.register(), old = try f.reserve(cap.id), request = try f.request()
        let wire = Wire(Array(repeating: #"{"answer":1}"#, count: 4))
        let first = try await runner(f, old, wire)
        for i in 1...4 { _ = try await first.run(key: "transcript.cleanup.\(i)", request: request, validate: validate) }
        _ = try f.db.prepareKnowledgeStep(attempt: old, key: "transcript.cleanup.5", request: request)
        let run = try f.db.claimKnowledgeStep(attempt: old, key: "transcript.cleanup.5", request: request)
        try f.db.finishKnowledgeStep(attemptID: old.id, key: "transcript.cleanup.5", runID: run, failure: .failed, diagnostic: .invalidOutput)
        try f.db.failKnowledgeBundle(id: old.id)
        XCTAssertEqual(try f.db.knowledgeEpisodeState(episodeID: 1).status, "FAILED")
        XCTAssertNil(try f.db.currentAIBundle(episodeID: 1))
        XCTAssertThrowsError(try f.db.cachedKnowledgeStep(attempt: old, key: "transcript.cleanup.1", request: request, maximumBytes: 100_000))
        let captured = try XCTUnwrap(f.db.captureFailedKnowledgeCheckpoints(episodeID: 1, capabilityID: cap.id))
        XCTAssertEqual(captured.steps.count, 4)
        let next = try f.reserve(cap.id)
        try f.db.adoptKnowledgeCheckpoints(captured, into: next)
        let second = try await runner(f, next, wire)
        for i in 1...4 { _ = try await second.run(key: "transcript.cleanup.\(i)", request: request, validate: validate) }
        let calls = await wire.calls; XCTAssertEqual(calls, 8, "Four count/generate pairs; retry sends nothing for successful batches")
        XCTAssertEqual(try f.db.prepareKnowledgeStep(attempt: next, key: "transcript.cleanup.5", request: request).status, "READY")
        XCTAssertNil(try f.db.knowledgeStep(attemptID: old.id, key: "transcript.cleanup.1")?.output)
        try f.db.deleteAIContent(episodeID: 1, expectedGeneration: next.generation, confirmed: true)
        XCTAssertNil(try f.db.knowledgeStep(attemptID: next.id, key: "transcript.cleanup.1")?.output)
        XCTAssertNil(try f.db.captureFailedKnowledgeCheckpoints(episodeID: 1, capabilityID: cap.id))
    }

    func testCompletedCorrectionReusesExactRequestAndStillRunsCurrentValidator() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let cap = try f.register(), old = try f.reserve(cap.id), request = try f.request()
        let wire = Wire(["{}", #"{"answer":1}"#]), first = try await runner(f, old, wire)
        _ = try await first.runEditorial(key: "transcript.cleanup.1", request: request, maximumRequestBytes: 100_000,
            correctionInstructions: "Synthetic strict correction", correctionVersion: "fixture:correction-v1", validate: validate)
        try f.db.failKnowledgeBundle(id: old.id)
        let captured = try XCTUnwrap(f.db.captureFailedKnowledgeCheckpoints(episodeID: 1, capabilityID: cap.id))
        XCTAssertEqual(captured.steps.map(\.key), ["transcript.cleanup.1.correction"])
        let next = try f.reserve(cap.id); try f.db.adoptKnowledgeCheckpoints(captured, into: next)
        let second = try await runner(f, next, wire)
        let value = try await second.runEditorial(key: "transcript.cleanup.1", request: request, maximumRequestBytes: 100_000,
            correctionInstructions: "Synthetic strict correction", correctionVersion: "fixture:correction-v1", validate: validate)
        XCTAssertEqual(value, 1)
        _ = try await second.runEditorial(key: "transcript.cleanup.1", request: request, maximumRequestBytes: 100_000,
            correctionInstructions: "Synthetic strict correction", correctionVersion: "fixture:correction-v1", validate: validate)
        let calls = await wire.calls; XCTAssertEqual(calls, 4)
        XCTAssertEqual(try f.db.knowledgeProgress(attemptID: next.id).batchCompleted, 1)
        XCTAssertEqual(try f.db.knowledgeProgress(attemptID: next.id).batchCount, 1)
        do {
            _ = try await second.runEditorial(key: "transcript.cleanup.1", request: request, maximumRequestBytes: 100_000,
                correctionInstructions: "Synthetic strict correction", correctionVersion: "fixture:correction-v1") { _ -> Int in throw KnowledgeStageError.invalidOutput }
            XCTFail("Cached correction bypassed the current validator")
        } catch { XCTAssertEqual(error as? KnowledgeStageError, .invalidOutput) }
        do {
            _ = try await second.run(key: "transcript.cleanup.1.correction",
                request: request) { _ -> Int in XCTFail("wrong fingerprint reached validator"); return 1 }
            XCTFail("different fingerprint reused")
        } catch { XCTAssertEqual(error as? KnowledgeStepError, .conflict) }
    }

    func testKnowledgeCorrectionWithSpecificFeedbackSurvivesExplicitRetry() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let cap = try f.register(), old = try f.reserve(cap.id), request = try f.request()
        let wire = Wire(["{}", #"{"answer":1}"#]), first = try await runner(f, old, wire)
        func checked(_ value: Any) throws -> Int {
            guard (value as? [String: Int])?["answer"] == 1 else { throw KnowledgeSpineError.invalid("Source support must use the supplied index") }
            return 1
        }
        _ = try await first.runEditorial(key: "spine.plan", request: request, maximumRequestBytes: 100_000, validate: checked)
        try f.db.failKnowledgeBundle(id: old.id)
        let saved = try XCTUnwrap(f.db.captureFailedKnowledgeCheckpoints(episodeID: 1, capabilityID: cap.id))
        let next = try f.reserve(cap.id); try f.db.adoptKnowledgeCheckpoints(saved, into: next)
        let second = try await runner(f, next, wire)
        _ = try await second.runEditorial(key: "spine.plan", request: request, maximumRequestBytes: 100_000, validate: checked)
        let calls = await wire.calls; XCTAssertEqual(calls, 4, "Revalidated correction needs no new requests or reproduction of discarded feedback")
    }

    func testSchemaFortyUpgradePreservesDataAndFailureCheckpointIsInvalidatedByNewSource() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let cap = try f.register(), old = try f.reserve(cap.id), request = try f.request()
        let original = try f.db.query("SELECT * FROM transcript_assets")
        try f.db.execute("DROP TRIGGER knowledge_steps_attempt_terminal")
        try f.db.execute("PRAGMA user_version=40")
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        XCTAssertEqual(try reopened.query("PRAGMA user_version"), [["47"]])
        XCTAssertEqual(try reopened.query("SELECT * FROM transcript_assets"), original)
        _ = try reopened.prepareKnowledgeStep(attempt: old, key: "transcript.cleanup.1", request: request)
        let run = try reopened.claimKnowledgeStep(attempt: old, key: "transcript.cleanup.1", request: request)
        try reopened.completeKnowledgeStep(attempt: old, key: "transcript.cleanup.1", request: request, runID: run, output: Data("{}".utf8), maximumBytes: 100)
        try reopened.failKnowledgeBundle(id: old.id)
        XCTAssertEqual(try reopened.captureFailedKnowledgeCheckpoints(episodeID: 1, capabilityID: cap.id)?.steps.count, 1)
        XCTAssertNil(try reopened.captureFailedKnowledgeCheckpoints(episodeID: 1, capabilityID: UUID().uuidString))
        try reopened.deleteTranscript(episodeID: 1, expectedRevision: XCTUnwrap(reopened.transcript(episodeID: 1)).revision, confirmed: true)
        XCTAssertNil(try reopened.captureFailedKnowledgeCheckpoints(episodeID: 1, capabilityID: cap.id))
        XCTAssertNil(try reopened.knowledgeStep(attemptID: old.id, key: "transcript.cleanup.1")?.output)
        XCTAssertEqual(try reopened.query("PRAGMA foreign_key_check"), [])
    }

    func testSchemaFortyOneUpgradeKeepsExistingCheckpointAndAddsCorrectionIdentity() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let cap = try f.register(), attempt = try f.reserve(cap.id), request = try f.request()
        _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: "spine.plan", request: request)
        let run = try f.db.claimKnowledgeStep(attempt: attempt, key: "spine.plan", request: request)
        try f.db.completeKnowledgeStep(attempt: attempt, key: "spine.plan", request: request, runID: run,
                                      output: Data("{}".utf8), maximumBytes: 100)
        let source = try f.db.query("SELECT * FROM transcript_assets")
        try f.db.execute("DROP TRIGGER knowledge_correction_parent_immutable")
        try f.db.execute("ALTER TABLE knowledge_steps DROP COLUMN parent_fingerprint")
        try f.db.execute("PRAGMA user_version=41")
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        XCTAssertEqual(try reopened.query("PRAGMA user_version"), [["47"]])
        XCTAssertEqual(try reopened.cachedKnowledgeStep(attempt: attempt, key: "spine.plan", request: request, maximumBytes: 100), Data("{}".utf8))
        XCTAssertNil(try reopened.knowledgeStep(attemptID: attempt.id, key: "spine.plan")?.parentFingerprint)
        XCTAssertEqual(try reopened.query("SELECT * FROM transcript_assets"), source)
        XCTAssertEqual(try reopened.query("PRAGMA foreign_key_check"), [])
    }

    func testCorrectionCacheRejectsDifferentParentVersionAndCorruptBytes() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let cap = try f.register(), old = try f.reserve(cap.id), request = try f.request()
        let wire = Wire(["{}", #"{"answer":1}"#]), first = try await runner(f, old, wire)
        _ = try await first.runEditorial(key: "spine.plan", request: request, maximumRequestBytes: 100_000, validate: validate)
        try f.db.failKnowledgeBundle(id: old.id)
        let captured = try XCTUnwrap(f.db.captureFailedKnowledgeCheckpoints(episodeID: 1, capabilityID: cap.id))
        let next = try f.reserve(cap.id); try f.db.adoptKnowledgeCheckpoints(captured, into: next)
        let different = try KnowledgeStageRequest(profile: f.profile,
            prompt: .init(promptID: request.prompt.promptID, version: request.prompt.version,
                          system: request.prompt.system, user: request.prompt.user + " changed"),
            maximumOutputTokens: request.maximumOutputTokens, maximumRequestBytes: 100_000)
        XCTAssertNil(try f.db.cachedKnowledgeCorrection(attempt: next, key: "spine.plan", original: different,
            correctionVersion: request.prompt.version, maximumBytes: 100_000))
        XCTAssertNil(try f.db.cachedKnowledgeCorrection(attempt: next, key: "spine.plan", original: request,
            correctionVersion: "changed", maximumBytes: 100_000))
        try f.db.execute("UPDATE knowledge_steps SET output_json='{}' WHERE attempt_id=? AND step_key='reuse.spine.plan.correction'", [next.id])
        XCTAssertThrowsError(try f.db.cachedKnowledgeCorrection(attempt: next, key: "spine.plan", original: request,
            correctionVersion: request.prompt.version, maximumBytes: 100_000)) {
            XCTAssertEqual($0 as? KnowledgeStepError, .corruptCheckpoint)
        }
        XCTAssertNil(try f.db.knowledgeStep(attemptID: next.id, key: "spine.plan.correction"))
    }

    func testUnconsumedCandidatesSurviveAnotherFailureButCannotCrossModelRevocation() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let cap = try f.register(), old = try f.reserve(cap.id), request = try f.request()
        _ = try f.db.prepareKnowledgeStep(attempt: old, key: "transcript.cleanup.4", request: request)
        let run = try f.db.claimKnowledgeStep(attempt: old, key: "transcript.cleanup.4", request: request)
        try f.db.completeKnowledgeStep(attempt: old, key: "transcript.cleanup.4", request: request, runID: run, output: Data("{}".utf8), maximumBytes: 100)
        try f.db.failKnowledgeBundle(id: old.id)
        let captured = try XCTUnwrap(f.db.captureFailedKnowledgeCheckpoints(episodeID: 1, capabilityID: cap.id))
        let next = try f.reserve(cap.id); try f.db.adoptKnowledgeCheckpoints(captured, into: next)
        try f.db.failKnowledgeBundle(id: next.id)
        let again = try XCTUnwrap(f.db.captureFailedKnowledgeCheckpoints(episodeID: 1, capabilityID: cap.id))
        XCTAssertEqual(again.steps.map(\.key), ["transcript.cleanup.4"])
        let third = try f.reserve(cap.id); try f.db.adoptKnowledgeCheckpoints(again, into: third)
        XCTAssertEqual(try f.db.prepareKnowledgeStep(attempt: third, key: "transcript.cleanup.4", request: request).status, "SUCCEEDED")
        try f.db.failKnowledgeBundle(id: third.id)
        try f.db.revokeResponsesCapability(id: cap.id)
        XCTAssertThrowsError(try f.db.captureFailedKnowledgeCheckpoints(episodeID: 1, capabilityID: cap.id))
    }
}
