import Foundation
import XCTest
@testable import LintinCore

/// Temporary data, in-memory credentials, and synthetic HTTP only. No real provider calls.
final class KnowledgeStepRunnerTests: XCTestCase {
    private actor Wire: ProviderHTTPTransport {
        let output: String
        let failAt: Int?
        let beforeReturn: ((Int) async throws -> Void)?
        private(set) var calls = 0
        init(output: String = "{\"answer\":1}", failAt: Int? = nil,
             beforeReturn: ((Int) async throws -> Void)? = nil) {
            self.output = output; self.failAt = failAt; self.beforeReturn = beforeReturn
        }
        func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
            calls += 1
            try await beforeReturn?(calls)
            if calls == failAt { throw URLError(.timedOut) }
            if request.url?.path.hasSuffix("/input_tokens") == true {
                return .init(data: Data("{\"object\":\"response.input_tokens\",\"input_tokens\":80}".utf8), status: 200)
            }
            return .init(data: try JSONSerialization.data(withJSONObject: ["id": "resp_fixture", "object": "response",
                "status": "completed", "error": NSNull(), "incomplete_details": NSNull(), "output": [
                ["id": "msg_fixture", "type": "message", "role": "assistant", "status": "completed", "content": [["type": "output_text", "text": output]]]
            ]]), status: 200)
        }
    }
    private actor Gate {
        private var pending: CheckedContinuation<Void, Never>?
        private var arrived = false
        private var observer: CheckedContinuation<Void, Never>?
        func block() async {
            arrived = true; observer?.resume(); observer = nil
            await withCheckedContinuation { pending = $0 }
        }
        func wait() async { if !arrived { await withCheckedContinuation { observer = $0 } } }
        func release() { pending?.resume(); pending = nil }
    }
    private func runner(_ f: CapabilityFixture, _ attempt: AIBundleAttempt, _ wire: Wire) async throws -> KnowledgeStepRunner {
        try await .init(writer: f.writer, settings: f.settings, attempt: attempt, maximumResponseBytes: 100_000, transport: wire)
    }
    private func answer(_ object: Any) throws -> Int {
        guard let value = (object as? [String: Any])?["answer"] as? Int, value == 1 else { throw KnowledgeStageError.invalidOutput }
        return value
    }

    func testLocalAPITimeoutKeepsUnknownSubmissionAndActionableNetworkContext() async throws {
        for (baseURL, expected, code) in [
            ("http://192.168.1.10:8318/v1", KnowledgeStageError.localEndpointTimedOut, "LOCAL_ENDPOINT_TIMEOUT"),
            ("https://example.invalid/v1", .requestTimedOut, "REQUEST_TIMEOUT")
        ] {
            let f = try CapabilityFixture(baseURL: baseURL); defer { f.clean() }
            let attempt = try f.reserve(f.register().id)
            let wire = Wire(beforeReturn: { if $0 == 2 { throw ProviderTransportError.timedOut } })
            let owner = try await runner(f, attempt, wire)
            do {
                _ = try await owner.runEditorial(key: "transcript.cleanup.1", request: f.request(), maximumRequestBytes: 100_000, validate: answer)
                XCTFail("Timeout was accepted")
            } catch { XCTAssertEqual(error as? KnowledgeStageError, expected) }
            let state = try f.db.knowledgeEpisodeState(episodeID: 1)
            XCTAssertEqual(state.status, "RESULT_UNKNOWN"); XCTAssertEqual(state.errorCode, code)
            XCTAssertNil(try f.db.knowledgeStep(attemptID: attempt.id, key: "transcript.cleanup.1.correction"))
            let diagnostics = try await ProcessingDiagnosticRepository(writer: f.writer).snapshot()
            XCTAssertEqual(diagnostics.knowledgeSteps.first?.error, code)
            XCTAssertFalse(String(decoding: try JSONEncoder().encode(diagnostics), as: UTF8.self).contains("192.168."))
            do {
                _ = try await owner.run(key: "transcript.cleanup.1", request: f.request(), validate: answer)
                XCTFail("Unknown request was replayed")
            } catch { XCTAssertEqual(error as? KnowledgeStepError, .resultUnknown) }
            let calls = await wire.calls; XCTAssertEqual(calls, 2, "One count + one generation; no automatic resend or correction")
        }
    }

    func testEditorialAuthorityRevocationDoesNotBecomeCorrection() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let capability = try f.register(), attempt = try f.reserve(capability.id)
        let wire = Wire(output: "{}", beforeReturn: { if $0 == 2 { try f.db.revokeResponsesCapability(id: capability.id) } })
        let owner = try await runner(f, attempt, wire)
        do {
            _ = try await owner.runEditorial(key: "plan", request: f.request(), maximumRequestBytes: 100_000, validate: answer)
            XCTFail("Revoked editorial stage continued")
        } catch { XCTAssertEqual(error as? KnowledgeStageError, .authorityRejected) }
        let calls = await wire.calls; XCTAssertEqual(calls, 2)
        XCTAssertNil(try f.db.knowledgeStep(attemptID: attempt.id, key: "plan.correction"))
    }

    func testSuccessReopensRevalidatesAndReusesExactBytesWithoutHTTP() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), wire = Wire(output: "{ \"answer\" : 1 }")
        let first = try await runner(f, attempt, wire)
        let one = try await first.run(key: "spine/plan", request: f.request(), validate: answer)
        XCTAssertEqual(one, 1)
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "spine/plan")?.output, Data("{ \"answer\" : 1 }".utf8))
        let reopened = try await runner(f, attempt, wire)
        let two = try await reopened.run(key: "spine/plan", request: f.request(), validate: answer)
        XCTAssertEqual(two, 1)
        do {
            _ = try await reopened.run(key: "spine/plan", request: f.request()) { _ -> Int in throw KnowledgeStageError.invalidOutput }
            XCTFail("Cached output bypassed current validator")
        } catch { XCTAssertEqual(error as? KnowledgeStageError, .invalidOutput) }
        let calls = await wire.calls; XCTAssertEqual(calls, 2)
        XCTAssertNil(try f.db.currentAIBundle(episodeID: 1))
        let rows = try f.db.query("SELECT * FROM knowledge_steps").description
        XCTAssertFalse(rows.contains("fixture-key-never-persisted")); XCTAssertFalse(rows.contains("Synthetic source"))
    }

    func testExplicitReplacementReusesOnlyExactValidatedStepsAndRevalidatesWithoutHTTP() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let capability = try f.register(), old = try f.reserve(capability.id)
        let wire = Wire(output: "{\"answer\":1}")
        let first = try await runner(f, old, wire)
        _ = try await first.run(key: "transcript.cleanup.1", request: f.request(), validate: answer)
        let request = try f.request()
        _ = try f.db.prepareKnowledgeStep(attempt: old, key: "transcript.cleanup.2", request: request)
        let run = try f.db.claimKnowledgeStep(attempt: old, key: "transcript.cleanup.2", request: request)
        try f.db.finishKnowledgeStep(attemptID: old.id, key: "transcript.cleanup.2", runID: run, failure: .resultUnknown)
        let captured = try f.db.captureKnowledgeCheckpoints(old)
        XCTAssertEqual(captured.steps.map(\.key), ["transcript.cleanup.1"])
        var next: AIBundleAttempt!
        try f.db.transaction {
            try f.db.execute("UPDATE ai_bundle_attempts SET status='CANCELLED' WHERE id=?", [old.id])
            next = try f.reserve(capability.id)
            try f.db.adoptKnowledgeCheckpoints(captured, into: next)
        }
        XCTAssertNil(try f.db.knowledgeStep(attemptID: old.id, key: "transcript.cleanup.1")?.output)
        let replay = try await runner(f, next, wire)
        let value = try await replay.run(key: "transcript.cleanup.1", request: request, validate: answer)
        XCTAssertEqual(value, 1)
        let calls = await wire.calls; XCTAssertEqual(calls, 2, "successful old stage requires no new count or generation")
        do {
            _ = try await replay.run(key: "transcript.cleanup.1", request: request) { _ -> Int in throw KnowledgeStageError.invalidOutput }
            XCTFail("reused stage bypassed validator")
        } catch KnowledgeStageError.invalidOutput {}
        XCTAssertNil(try f.db.knowledgeStep(attemptID: next.id, key: "transcript.cleanup.2"))
    }

    func testReplacementCandidateWithDifferentRequestOrSourceIsNeverReused() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let capability = try f.register(), old = try f.reserve(capability.id), request = try f.request()
        _ = try f.db.prepareKnowledgeStep(attempt: old, key: "transcript.cleanup.1", request: request)
        let run = try f.db.claimKnowledgeStep(attempt: old, key: "transcript.cleanup.1", request: request)
        try f.db.completeKnowledgeStep(attempt: old, key: "transcript.cleanup.1", request: request, runID: run,
            output: Data("{\"answer\":1}".utf8), maximumBytes: 1000)
        let captured = try f.db.captureKnowledgeCheckpoints(old)
        try f.db.execute("UPDATE ai_bundle_attempts SET status='CANCELLED' WHERE id=?", [old.id])
        let next = try f.reserve(capability.id)
        try f.db.adoptKnowledgeCheckpoints(captured, into: next)
        let changed = try KnowledgeStageRequest(profile: f.profile, prompt: .init(promptID: "fixture", version: "v1", system: "Return JSON", user: "different source"), maximumOutputTokens: 20, maximumRequestBytes: 100000)
        let prepared = try f.db.prepareKnowledgeStep(attempt: next, key: "transcript.cleanup.1", request: changed)
        XCTAssertEqual(prepared.status, "READY"); XCTAssertNil(prepared.output)
        try f.db.deleteAIContent(episodeID: 1, expectedGeneration: next.generation, confirmed: true)
        XCTAssertThrowsError(try f.db.adoptKnowledgeCheckpoints(captured, into: next))
        XCTAssertNil(try f.db.knowledgeStep(attemptID: next.id, key: "reuse.transcript.cleanup.1")?.output)
    }

    func testTransportUncertaintySurvivesReopenAndBlocksOtherStepsWithoutRetry() async throws {
        for failAt in [2] {
            let f = try CapabilityFixture(); defer { f.clean() }
            let attempt = try f.reserve(f.register().id), wire = Wire(failAt: failAt)
            let first = try await runner(f, attempt, wire)
            do { _ = try await first.run(key: "plan", request: f.request(), validate: answer); XCTFail("Failure hidden") }
            catch { XCTAssertEqual(error as? KnowledgeStageError, failAt == 1 ? .measurementFailed : .generationFailed) }
            XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "plan")?.status, "RESULT_UNKNOWN")
            let reopened = try await runner(f, attempt, wire)
            for key in ["plan", "reading"] {
                do { _ = try await reopened.run(key: key, request: f.request(), validate: answer); XCTFail("Unknown result auto-retried") }
                catch { XCTAssertEqual(error as? KnowledgeStepError, .resultUnknown) }
            }
            let calls = await wire.calls; XCTAssertEqual(calls, failAt)
            XCTAssertNil(try f.db.currentAIBundle(episodeID: 1))
        }
    }

    func testMeasurementFailureNeverRecordsAnUnknownGeneration() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), wire = Wire(failAt: 1)
        let first = try await runner(f, attempt, wire)
        do { _ = try await first.run(key: "plan", request: f.request(), validate: answer); XCTFail("Failure hidden") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .measurementFailed) }
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "plan")?.status, "READY")
        let next = try await runner(f, attempt, wire)
        let value = try await next.run(key: "plan", request: f.request(), validate: answer)
        XCTAssertEqual(value, 1)
        let calls = await wire.calls; XCTAssertEqual(calls, 3)
    }

    func testInvalidDomainOutputIsTerminalAndCannotBeCachedOrRetried() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), wire = Wire(output: "{\"answer\":2}")
        let owner = try await runner(f, attempt, wire)
        do { _ = try await owner.run(key: "plan", request: f.request(), validate: answer); XCTFail("Invalid output cached") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .invalidOutput) }
        let record = try XCTUnwrap(f.db.knowledgeStep(attemptID: attempt.id, key: "plan"))
        XCTAssertEqual(record.status, "FAILED"); XCTAssertNil(record.output)
        do { _ = try await owner.run(key: "plan", request: f.request(), validate: answer); XCTFail("Terminal step retried") }
        catch { XCTAssertEqual(error as? KnowledgeStepError, .terminal) }
        let calls = await wire.calls; XCTAssertEqual(calls, 2)
    }

    func testCheckpointStorageFailureLeavesUnknownWithoutResubmission() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), wire = Wire()
        let owner = try await runner(f, attempt, wire)
        try f.db.execute("CREATE TRIGGER fixture_disk_failure BEFORE UPDATE OF output_json ON knowledge_steps BEGIN SELECT RAISE(ABORT,'fixture'); END")
        do { _ = try await owner.run(key: "plan", request: f.request(), validate: answer); XCTFail("Checkpoint loss hidden") }
        catch { XCTAssertTrue(error is LibraryDatabaseError) }
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "plan")?.status, "RESULT_UNKNOWN")
        XCTAssertNil(try f.db.knowledgeStep(attemptID: attempt.id, key: "plan")?.output)
        do { _ = try await owner.run(key: "plan", request: f.request(), validate: answer); XCTFail("Unknown retried") }
        catch { XCTAssertEqual(error as? KnowledgeStepError, .resultUnknown) }
        let calls = await wire.calls; XCTAssertEqual(calls, 2)
    }

    func testFailureToRecordUnknownIsExplicitAndDoesNotReleaseLiveClaim() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), wire = Wire(failAt: 2)
        let owner = try await runner(f, attempt, wire)
        try f.db.execute("CREATE TRIGGER fixture_audit_failure BEFORE UPDATE ON knowledge_steps WHEN NEW.status='RESULT_UNKNOWN' BEGIN SELECT RAISE(ABORT,'fixture'); END")
        do { _ = try await owner.run(key: "plan", request: f.request(), validate: answer); XCTFail("Audit loss hidden") }
        catch { XCTAssertEqual(error as? KnowledgeStepError, .checkpointWriteFailed) }
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "plan")?.status, "IN_FLIGHT")
        let reopened = try await runner(f, attempt, wire)
        do { _ = try await reopened.run(key: "plan", request: f.request(), validate: answer); XCTFail("In-flight claim reclaimed") }
        catch { XCTAssertEqual(error as? KnowledgeStepError, .busy) }
        let calls = await wire.calls; XCTAssertEqual(calls, 2)
    }

    func testPublicationRetiresCheckpointAndDoesNotTurnItIntoADeletedBundleCache() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), wire = Wire(output: try f.envelope().json)
        let owner = try await runner(f, attempt, wire)
        // Storage/retirement integration only; shape validation is not full production
        // semantic validation and this fixture is not a completed knowledge task graph.
        let envelope = try await owner.run(key: "final", request: f.request()) {
            try KnowledgeBundleEnvelope(data: JSONSerialization.data(withJSONObject: $0))
        }
        try f.db.stageAIBundle(id: attempt.id, envelope: envelope)
        try f.db.publishAIBundle(id: attempt.id)
        XCTAssertEqual(try f.db.currentAIBundle(episodeID: 1)?.envelope, envelope)
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "final")?.status, "RETIRED")
        XCTAssertNil(try f.db.knowledgeStep(attemptID: attempt.id, key: "final")?.output)
        try f.db.deleteAIContent(episodeID: 1, expectedGeneration: attempt.generation, confirmed: true)
        do { _ = try await owner.run(key: "final", request: f.request(), validate: answer); XCTFail("Deleted bundle resurrected") }
        catch { XCTAssertFalse(error is CancellationError) }
        XCTAssertNil(try f.db.currentAIBundle(episodeID: 1))
        let calls = await wire.calls; XCTAssertEqual(calls, 2)
    }

    func testConcurrentRunnersCannotDuplicateRequestOrRecoverLiveOwner() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), gate = Gate()
        let wire = Wire(beforeReturn: { if $0 == 2 { await gate.block() } })
        let owner = try await runner(f, attempt, wire), request = try f.request()
        let task = Task { try await owner.run(key: "plan", request: request, validate: self.answer) }
        await gate.wait()
        let competing = try await runner(f, attempt, wire)
        do { _ = try await competing.run(key: "plan", request: request, validate: answer); XCTFail("Duplicate generation") }
        catch { XCTAssertEqual(error as? KnowledgeStepError, .busy) }
        // A database write while the transport is suspended proves no write transaction
        // spans network I/O. Constructing another runner did not retire the live claim.
        try f.db.savePlayback(episodeID: 1, position: 17, updatedAt: 1)
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "plan")?.status, "IN_FLIGHT")
        await gate.release(); let value = try await task.value; XCTAssertEqual(value, 1)
        let calls = await wire.calls; XCTAssertEqual(calls, 2)
    }

    func testCancellationAfterSubmissionIsUnknownAndNeverImplicitlyResubmitted() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), gate = Gate()
        let wire = Wire(beforeReturn: { if $0 == 2 { await gate.block() } })
        let owner = try await runner(f, attempt, wire), request = try f.request()
        let task = Task { try await owner.run(key: "plan", request: request, validate: self.answer) }
        await gate.wait(); task.cancel(); await gate.release()
        do { _ = try await task.value; XCTFail("Cancellation ignored") } catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "plan")?.status, "RESULT_UNKNOWN")
        let calls = await wire.calls; XCTAssertEqual(calls, 2)
    }

    func testCancellationDuringMeasurementCanResumeWithoutUnknownGeneration() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), gate = Gate()
        let wire = Wire(beforeReturn: { if $0 == 1 { await gate.block() } })
        let owner = try await runner(f, attempt, wire), request = try f.request()
        let task = Task { try await owner.run(key: "plan", request: request, validate: self.answer) }
        await gate.wait(); task.cancel(); await gate.release()
        do { _ = try await task.value; XCTFail("Cancellation ignored") } catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "plan")?.status, "READY")
        let resumed = try await runner(f, attempt, wire)
        let value = try await resumed.run(key: "plan", request: request, validate: answer)
        XCTAssertEqual(value, 1)
        let calls = await wire.calls; XCTAssertEqual(calls, 3, "Cancelled count, fresh count and exactly one generation")
    }

    func testCompletedMalformedJSONIsKnownFailureAndUsesOneCorrection() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), wire = Wire(output: "{\"answer\":")
        let owner = try await runner(f, attempt, wire)
        do { _ = try await owner.runEditorial(key: "plan", request: f.request(), maximumRequestBytes: 100_000, validate: answer); XCTFail("Malformed JSON accepted") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .invalidOutput) }
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "plan")?.status, "FAILED")
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "plan.correction")?.status, "FAILED")
        let calls = await wire.calls; XCTAssertEqual(calls, 4)
    }

    func testRevocationDuringGenerationRejectsLateCheckpointAndLeavesAuditOnly() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let capability = try f.register(), attempt = try f.reserve(capability.id), gate = Gate()
        let wire = Wire(beforeReturn: { if $0 == 2 { await gate.block() } })
        let owner = try await runner(f, attempt, wire), request = try f.request()
        let task = Task { try await owner.run(key: "plan", request: request, validate: self.answer) }
        await gate.wait(); try f.db.revokeResponsesCapability(id: capability.id); await gate.release()
        do { _ = try await task.value; XCTFail("Late output accepted") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .authorityRejected) }
        let record = try XCTUnwrap(f.db.knowledgeStep(attemptID: attempt.id, key: "plan"))
        XCTAssertEqual(record.status, "RETIRED"); XCTAssertNil(record.output)
        XCTAssertNil(try f.db.currentAIBundle(episodeID: 1))
    }
}
