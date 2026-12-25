import Foundation
import XCTest
@testable import LintinCore

func removeKnowledgeStepsForLegacyFixture(_ db: LibraryDatabase) throws {
    // Newer schema first: discovery views reference public_feed_episodes and episodes, which older fixtures reshape.
    try removeDiscoveryViewsForLegacyFixture(db)
    try db.execute("DROP TRIGGER IF EXISTS knowledge_steps_attempt_terminal")
    try db.execute("DROP TRIGGER IF EXISTS knowledge_steps_generation_changed")
    try db.execute("DROP TABLE knowledge_steps")
}

final class KnowledgeStepRepositoryTests: XCTestCase {
    func testUnknownResponseDiagnosticsPersistAndRemainUnknown() throws {
        for (error, expected, interrupted) in [(KnowledgeStageError.requestTimedOut, "REQUEST_TIMEOUT", false),
                                              (.connectionLost, "CONNECTION_LOST", false),
                                              (.generationFailed, "REQUEST_INTERRUPTED", true)] {
            let f = try CapabilityFixture(); defer { f.clean() }
            let attempt = try f.reserve(f.register().id), request = try f.request()
            _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: "transcript.cleanup.1", request: request)
            let run = try f.db.claimKnowledgeStep(attempt: attempt, key: "transcript.cleanup.1", request: request)
            try f.db.finishKnowledgeStep(attemptID: attempt.id, key: "transcript.cleanup.1", runID: run,
                failure: .resultUnknown, diagnostic: error, interrupted: interrupted)
            let state = try f.db.knowledgeEpisodeState(episodeID: 1)
            XCTAssertEqual(state.status, "RESULT_UNKNOWN")
            XCTAssertEqual(state.errorCode, expected)
            XCTAssertEqual(state.failedStage, "transcript.cleanup.1")
            XCTAssertThrowsError(try f.db.claimKnowledgeStep(attempt: attempt, key: "transcript.cleanup.1", request: request))
        }
    }

    func testProcessingClockUsesConfirmedASRHandoffAndTerminalProgressFreezes() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let source = try XCTUnwrap(f.db.transcript(episodeID: 1))
        try f.db.execute("UPDATE asr_tasks SET created_at=100,updated_at=160 WHERE id=?", [source.taskID])
        try f.db.execute("UPDATE episodes SET duration=7200 WHERE id=1")
        let attempt = try f.db.reserveResponsesAIBundle(id: UUID().uuidString, episodeID: 1, provenance: f.provenance,
            capabilityID: f.register().id, confirmed: true, transcriptionTaskID: source.taskID)
        XCTAssertEqual(attempt.input.processingStartedAt, 100)
        let request = try f.request()
        _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: "transcript.cleanup.1", request: request)
        try f.db.execute("UPDATE knowledge_steps SET updated_at=200 WHERE attempt_id=?", [attempt.id])
        let active = try f.db.knowledgeProgress(attemptID: attempt.id, status: "PENDING", now: 1000)
        XCTAssertEqual(active.estimatedDurationSeconds, 1800)
        XCTAssertEqual(active.progress, 45)
        let stopped = try f.db.knowledgeProgress(attemptID: attempt.id, status: "RESULT_UNKNOWN", now: 9999)
        let stoppedAgain = try f.db.knowledgeProgress(attemptID: attempt.id, status: "RESULT_UNKNOWN", now: 20000)
        XCTAssertEqual(stopped.progress, stoppedAgain.progress)
        XCTAssertEqual(stopped.elapsedSeconds, 100)
    }
    func testProgressCountsDurablePreparedAndCompletedBatches() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), request = try f.request()
        for key in ["transcript.cleanup.1", "transcript.cleanup.2"] {
            _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: key, request: request)
        }
        var progress = try f.db.knowledgeProgress(attemptID: attempt.id)
        XCTAssertEqual(progress.activity, "cleaning_transcript")
        XCTAssertEqual(progress.batchCount, 2); XCTAssertEqual(progress.batchCompleted, 0)
        let run = try f.db.claimKnowledgeStep(attempt: attempt, key: "transcript.cleanup.1", request: request)
        try f.db.completeKnowledgeStep(attempt: attempt, key: "transcript.cleanup.1", request: request, runID: run, output: Data("{}".utf8), maximumBytes: 100)
        progress = try f.db.knowledgeProgress(attemptID: attempt.id)
        XCTAssertEqual(progress.batchCompleted, 1); XCTAssertEqual(progress.batchIndex, 1)
        let second = try f.db.claimKnowledgeStep(attempt: attempt, key: "transcript.cleanup.2", request: request)
        progress = try f.db.knowledgeProgress(attemptID: attempt.id)
        XCTAssertEqual(progress.batchIndex, 2)
        try f.db.completeKnowledgeStep(attempt: attempt, key: "transcript.cleanup.2", request: request, runID: second, output: Data("{}".utf8), maximumBytes: 100)
        for key in ["spine.edit.0", "spine.edit.1", "spine.edit.2"] {
            _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: key, request: request)
        }
        progress = try f.db.knowledgeProgress(attemptID: attempt.id)
        XCTAssertEqual(progress.activity, "editing_content"); XCTAssertEqual(progress.batchCount, 3)
        XCTAssertEqual(progress.batchCompleted, 0); XCTAssertLessThan(progress.progress, 100)
    }

    func testOnlyTwoIndependentEditorsCanOverlap() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id)
        let request = try KnowledgeStageRequest(profile: f.profile,
            prompt: .init(promptID: "episode.knowledge.spine.edit", version: "fixture", system: "JSON", user: "Synthetic"),
            maximumOutputTokens: 20, maximumRequestBytes: 100_000)
        for key in ["spine.edit.0", "spine.edit.1", "spine.edit.2", "spine.final"] {
            _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: key, request: request)
        }
        XCTAssertThrowsError(try f.db.claimKnowledgeStep(attempt: attempt, key: "spine.final", request: request, parallelBatch: true))
        let first = try f.db.claimKnowledgeStep(attempt: attempt, key: "spine.edit.0", request: request, parallelBatch: true)
        let second = try f.db.claimKnowledgeStep(attempt: attempt, key: "spine.edit.1", request: request, parallelBatch: true)
        XCTAssertThrowsError(try f.db.claimKnowledgeStep(attempt: attempt, key: "spine.edit.2", request: request, parallelBatch: true))
        XCTAssertThrowsError(try f.db.claimKnowledgeStep(attempt: attempt, key: "spine.final", request: request))
        try f.db.completeKnowledgeStep(attempt: attempt, key: "spine.edit.0", request: request, runID: first, output: Data("{}".utf8), maximumBytes: 100)
        let third = try f.db.claimKnowledgeStep(attempt: attempt, key: "spine.edit.2", request: request, parallelBatch: true)
        XCTAssertEqual(try f.db.query("SELECT claim_slot FROM knowledge_steps WHERE status='IN_FLIGHT' ORDER BY claim_slot"), [["0"], ["1"]])
        // SQL guards also prevent an exclusive claim from bypassing admission.
        XCTAssertThrowsError(try f.db.execute("UPDATE knowledge_steps SET status='IN_FLIGHT',run_id='fixture',owner_id=? WHERE step_key='spine.final'", [KnowledgeProcessIdentity.id]))
        for (key, run) in [("spine.edit.1", second), ("spine.edit.2", third)] {
            try f.db.completeKnowledgeStep(attempt: attempt, key: key, request: request, runID: run, output: Data("{}".utf8), maximumBytes: 100)
        }
        XCTAssertNoThrow(try f.db.claimKnowledgeStep(attempt: attempt, key: "spine.final", request: request))
    }

    func testCleanupSlotsCannotOverlapEditingOrForgeCorrectionParent() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id)
        let cleanup = try KnowledgeStageRequest(profile: f.profile,
            prompt: .init(promptID: "transcript.cleanup", version: "fixture", system: "JSON", user: "Source"), maximumOutputTokens: 20, maximumRequestBytes: 100_000)
        let edit = try KnowledgeStageRequest(profile: f.profile,
            prompt: .init(promptID: "episode.knowledge.spine.edit", version: "fixture", system: "JSON", user: "Source"), maximumOutputTokens: 20, maximumRequestBytes: 100_000)
        _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: "transcript.cleanup.1", request: cleanup)
        _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: "spine.edit.0", request: edit)
        _ = try f.db.claimKnowledgeStep(attempt: attempt, key: "transcript.cleanup.1", request: cleanup, parallelBatch: true)
        XCTAssertThrowsError(try f.db.claimKnowledgeStep(attempt: attempt, key: "spine.edit.0", request: edit, parallelBatch: true))
        XCTAssertThrowsError(try f.db.execute("UPDATE knowledge_steps SET status='IN_FLIGHT',run_id='fixture',owner_id=?,parallel_edit=1,claim_slot=1 WHERE step_key='spine.edit.0'", [KnowledgeProcessIdentity.id]))
        XCTAssertThrowsError(try f.db.prepareKnowledgeStep(attempt: attempt, key: "spine.edit.0.correction", request: edit, parentFingerprint: cleanup.fingerprint))
        _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: "spine.edit.0.correction", request: edit, parentFingerprint: edit.fingerprint)
        XCTAssertThrowsError(try f.db.execute("UPDATE knowledge_steps SET parent_fingerprint=? WHERE step_key='spine.edit.0.correction'", [cleanup.fingerprint]))
    }

    func testTerminalValidationCodesAreWhitelistedAndPreserved() throws {
        for code in ["INVALID_SOURCE_SUPPORT", "INVALID_HIGHLIGHT", "INVALID_CHAPTER_STRUCTURE", "INVALID_SUMMARY", "private model response"] {
            let f = try CapabilityFixture(); defer { f.clean() }
            let attempt = try f.reserve(f.register().id), request = try f.request()
            _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: "spine.final", request: request)
            let run = try f.db.claimKnowledgeStep(attempt: attempt, key: "spine.final", request: request)
            try f.db.finishKnowledgeStep(attemptID: attempt.id, key: "spine.final", runID: run, failure: .failed,
                validationCode: code, diagnostic: .invalidOutput)
            try f.db.failKnowledgeBundle(id: attempt.id)
            let state = try f.db.knowledgeEpisodeState(episodeID: 1)
            XCTAssertEqual(state.failedStage, "spine.final")
            XCTAssertEqual(state.errorCode, KnowledgeValidationFailure.codes.contains(code) ? code : "INVALID_OUTPUT")
            XCTAssertNil(try f.db.knowledgeStep(attemptID: attempt.id, key: "spine.final")?.output)
        }
    }

    func testTerminalKnowledgeFailureKeepsSafeReasonAndStageButPurgesContent() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), request = try f.request()
        _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: "spine.plan", request: request)
        let run = try f.db.claimKnowledgeStep(attempt: attempt, key: "spine.plan", request: request)
        try f.db.finishKnowledgeStep(attemptID: attempt.id, key: "spine.plan", runID: run, failure: .failed,
            invalidOutputFeedback: "local validator detail")
        try f.db.failKnowledgeBundle(id: attempt.id)
        let state = try f.db.knowledgeEpisodeState(episodeID: 1)
        XCTAssertEqual(state.status, "FAILED"); XCTAssertEqual(state.errorCode, "INVALID_OUTPUT")
        XCTAssertEqual(state.failedStage, "spine.plan")
        let row = try XCTUnwrap(f.db.knowledgeStep(attemptID: attempt.id, key: "spine.plan"))
        XCTAssertNil(row.output); XCTAssertEqual(row.safeError, "INVALID_OUTPUT")
    }
    #if os(macOS)
    func testTerminatedChildProcessIntentRequiresExplicitReconciliation() throws {
        let environment = ProcessInfo.processInfo.environment
        if let path = environment["LINTIN_STEP_CRASH_DB"], let attemptID = environment["LINTIN_STEP_CRASH_ATTEMPT"] {
            let db = try LibraryDatabase(url: URL(fileURLWithPath: path))
            let attempt = try XCTUnwrap(db.aiBundleAttempt(id: attemptID))
            let capability = try db.requireResponsesAIBundle(attempt).capability
            let request = try KnowledgeStageRequest(profile: .init(configuration: capability.limits.provider,
                revision: capability.limits.providerRevision, hasCredential: true),
                prompt: .init(promptID: "fixture", version: "v1", system: "Return JSON", user: "Synthetic source"),
                maximumOutputTokens: 20, maximumRequestBytes: 100_000)
            _ = try db.prepareKnowledgeStep(attempt: attempt, key: "process/plan", request: request)
            _ = try db.claimKnowledgeStep(attempt: attempt, key: "process/plan", request: request)
            // Abruptly exit our own isolated test process after the durable commit.
            // No request is sent and no Swift scope cleanup is relied upon.
            exit(73)
        }
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id)
        let process = Process(), log = f.root.appendingPathComponent("child.log")
        FileManager.default.createFile(atPath: log.path, contents: nil)
        let handle = try FileHandle(forWritingTo: log); defer { try? handle.close() }
        process.executableURL = URL(fileURLWithPath: "/usr/bin/xcrun")
        process.arguments = ["xctest", "-XCTest", "LintinCoreTests.KnowledgeStepRepositoryTests/testTerminatedChildProcessIntentRequiresExplicitReconciliation",
                             Bundle(for: KnowledgeStepRepositoryTests.self).bundleURL.path]
        // XCTest can dump its entire environment on argument errors. Never inherit
        // credentials, provider settings or unrelated developer secrets into the child.
        process.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": f.root.path,
            "TMPDIR": FileManager.default.temporaryDirectory.path, "LINTIN_STEP_CRASH_DB": f.writer.url.path,
            "LINTIN_STEP_CRASH_ATTEMPT": attempt.id]
        process.standardOutput = handle; process.standardError = handle
        try process.run()
        let deadline = Date().addingTimeInterval(20)
        while process.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.01) }
        if process.isRunning { process.terminate() }
        process.waitUntilExit()
        XCTAssertEqual(process.terminationReason, .exit)
        XCTAssertEqual(process.terminationStatus, 73, "Isolated XCTest did not reach the committed crash point")
        guard process.terminationStatus == 73 else { return }
        let before = try XCTUnwrap(f.db.knowledgeStep(attemptID: attempt.id, key: "process/plan"))
        XCTAssertEqual(before.status, "IN_FLIGHT"); XCTAssertNotEqual(before.ownerID, KnowledgeProcessIdentity.id)
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        try reopened.recoverInterruptedKnowledgeSteps()
        XCTAssertEqual(try reopened.knowledgeStep(attemptID: attempt.id, key: "process/plan")?.status, "RESULT_UNKNOWN")
        XCTAssertThrowsError(try reopened.claimKnowledgeStep(attempt: attempt, key: "process/plan", request: f.request())) {
            XCTAssertEqual($0 as? KnowledgeStepError, .resultUnknown)
        }
        XCTAssertNil(try reopened.knowledgeStep(attemptID: attempt.id, key: "process/plan")?.output)
    }
    #endif

    func testInterruptedForeignEpochBecomesUnknownButNeverReady() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), request = try f.request()
        _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: "plan", request: request)
        _ = try f.db.claimKnowledgeStep(attempt: attempt, key: "plan", request: request)
        // Fault injection models a record left by a terminated previous app process.
        // It does not claim an actual iPhone force-quit or provider reconciliation test.
        try f.db.execute("UPDATE knowledge_steps SET owner_id=?", [UUID().uuidString])
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        try reopened.recoverInterruptedKnowledgeSteps()
        XCTAssertEqual(try reopened.knowledgeStep(attemptID: attempt.id, key: "plan")?.status, "RESULT_UNKNOWN")
        _ = try reopened.prepareKnowledgeStep(attempt: attempt, key: "reading", request: request)
        XCTAssertThrowsError(try reopened.claimKnowledgeStep(attempt: attempt, key: "reading", request: request)) {
            XCTAssertEqual($0 as? KnowledgeStepError, .resultUnknown)
        }
        try reopened.recoverInterruptedKnowledgeSteps()
        XCTAssertEqual(try reopened.knowledgeStep(attemptID: attempt.id, key: "plan")?.status, "RESULT_UNKNOWN")
    }

    func testPreflightProcessDeathResumesButOldSchemaAndSubmittedRequestsStayUnknown() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), request = try f.request()
        _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: "plan", request: request)
        _ = try f.db.claimKnowledgeStep(attempt: attempt, key: "plan", request: request, generationPending: true)
        try f.db.execute("UPDATE knowledge_steps SET owner_id=?", [UUID().uuidString])
        try f.db.recoverInterruptedKnowledgeSteps()
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "plan")?.status, "READY")
        let run = try f.db.claimKnowledgeStep(attempt: attempt, key: "plan", request: request, generationPending: true)
        try f.db.markKnowledgeGenerationSubmitted(attempt: attempt, key: "plan", request: request, runID: run)
        try f.db.execute("UPDATE knowledge_steps SET owner_id=?", [UUID().uuidString])
        // Recreate the old schema42 shape. An old claim has no proven preflight marker.
        try f.db.execute("ALTER TABLE knowledge_steps DROP COLUMN generation_submitted")
        try f.db.execute("PRAGMA user_version=42")
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        try reopened.recoverInterruptedKnowledgeSteps()
        XCTAssertEqual(try reopened.query("PRAGMA user_version"), [["47"]])
        XCTAssertEqual(try reopened.knowledgeStep(attemptID: attempt.id, key: "plan")?.status, "RESULT_UNKNOWN")
        XCTAssertEqual(try reopened.query("PRAGMA foreign_key_check"), [])
    }

    func testChangedRequestsAndCompetingStepCannotReuseClaim() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), request = try f.request()
        _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: "plan", request: request)
        let changed = try KnowledgeStageRequest(profile: f.profile,
            prompt: .init(promptID: "fixture", version: "v1", system: "Return JSON", user: "Different source"),
            maximumOutputTokens: 20, maximumRequestBytes: 100_000)
        XCTAssertThrowsError(try f.db.prepareKnowledgeStep(attempt: attempt, key: "plan", request: changed))
        XCTAssertThrowsError(try f.db.prepareKnowledgeStep(attempt: attempt, key: "private\ntext", request: request))
        let claim = try f.db.claimKnowledgeStep(attempt: attempt, key: "plan", request: request)
        _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: "reading", request: request)
        XCTAssertThrowsError(try f.db.claimKnowledgeStep(attempt: attempt, key: "reading", request: request)) {
            XCTAssertEqual($0 as? KnowledgeStepError, .busy)
        }
        XCTAssertThrowsError(try f.db.completeKnowledgeStep(attempt: attempt, key: "plan", request: request,
            runID: UUID().uuidString, output: Data("{}".utf8), maximumBytes: 100))
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "plan")?.runID, claim)
    }

    func testCheckpointWriteFailureAndDeleteFailureRollbackAtomically() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), request = try f.request(), output = Data("{}".utf8)
        _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: "plan", request: request)
        let claim = try f.db.claimKnowledgeStep(attempt: attempt, key: "plan", request: request)
        try f.db.execute("CREATE TRIGGER fixture_fail_checkpoint BEFORE UPDATE OF output_json ON knowledge_steps BEGIN SELECT RAISE(ABORT,'fixture'); END")
        XCTAssertThrowsError(try f.db.completeKnowledgeStep(attempt: attempt, key: "plan", request: request, runID: claim, output: output, maximumBytes: 100))
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "plan")?.status, "IN_FLIGHT")
        XCTAssertNil(try f.db.knowledgeStep(attemptID: attempt.id, key: "plan")?.output)
        try f.db.execute("DROP TRIGGER fixture_fail_checkpoint")
        try f.db.completeKnowledgeStep(attempt: attempt, key: "plan", request: request, runID: claim, output: output, maximumBytes: 100)
        try f.db.execute("CREATE TRIGGER fixture_fail_retirement BEFORE UPDATE ON knowledge_steps WHEN NEW.status='RETIRED' BEGIN SELECT RAISE(ABORT,'fixture'); END")
        XCTAssertThrowsError(try f.db.deleteAIContent(episodeID: 1, expectedGeneration: attempt.generation, confirmed: true))
        XCTAssertEqual(try f.db.aiGeneration(episodeID: 1), attempt.generation)
        XCTAssertEqual(try f.db.aiBundleAttempt(id: attempt.id)?.status, "PENDING")
        XCTAssertEqual(try f.db.cachedKnowledgeStep(attempt: attempt, key: "plan", request: request, maximumBytes: 100), output)
    }

    func testCacheHashAndByteBoundAreCheckedBeforeReuse() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), request = try f.request(), output = Data("{\"synthetic\":true}".utf8)
        _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: "plan", request: request)
        let claim = try f.db.claimKnowledgeStep(attempt: attempt, key: "plan", request: request)
        try f.db.completeKnowledgeStep(attempt: attempt, key: "plan", request: request, runID: claim, output: output, maximumBytes: 100)
        XCTAssertThrowsError(try f.db.cachedKnowledgeStep(attempt: attempt, key: "plan", request: request, maximumBytes: output.count - 1))
        try f.db.execute("UPDATE knowledge_steps SET output_json='{}'")
        XCTAssertThrowsError(try f.db.cachedKnowledgeStep(attempt: attempt, key: "plan", request: request, maximumBytes: 100)) {
            XCTAssertEqual($0 as? KnowledgeStepError, .corruptCheckpoint)
        }
    }

    func testTerminalTransitionsKeepOnlyFailedAttemptSuccessesAndPreservePreviousBundle() throws {
        for mode in ["revoke", "fail", "transcript"] {
            let f = try CapabilityFixture(); defer { f.clean() }
            let capability = try f.register(), old = try f.reserve(capability.id)
            try f.db.stageAIBundle(id: old.id, envelope: f.envelope("previous")); try f.db.publishAIBundle(id: old.id)
            let previous = try f.db.currentAIBundle(episodeID: 1)?.envelope
            let attempt = try f.reserve(capability.id), request = try f.request()
            _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: "plan", request: request)
            let claim = try f.db.claimKnowledgeStep(attempt: attempt, key: "plan", request: request)
            try f.db.completeKnowledgeStep(attempt: attempt, key: "plan", request: request, runID: claim, output: Data("{}".utf8), maximumBytes: 100)
            if mode == "revoke" { try f.db.revokeResponsesCapability(id: capability.id) }
            else if mode == "fail" { try f.db.failAIBundle(id: attempt.id) }
            else { try f.db.invalidateAIContent(episodeID: 1, retainCurrent: true) }
            let saved = try f.db.knowledgeStep(attemptID: attempt.id, key: "plan")
            XCTAssertEqual(saved?.output, mode == "fail" ? Data("{}".utf8) : nil)
            XCTAssertEqual(saved?.status, mode == "fail" ? "SUCCEEDED" : "RETIRED")
            XCTAssertThrowsError(try f.db.cachedKnowledgeStep(attempt: attempt, key: "plan", request: request, maximumBytes: 100))
            XCTAssertEqual(try f.db.currentAIBundle(episodeID: 1)?.envelope, previous)
        }
    }

    func testSchemaTwentyUpgradeFailureRollsBackAndPreservesBindings() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let capability = try f.register(), attempt = try f.reserve(capability.id)
        try f.db.savePlayback(episodeID: 1, position: 42, updatedAt: 1)
        try removeKnowledgeStepsForLegacyFixture(f.db); try f.db.execute("PRAGMA user_version=20")
        try f.db.execute("CREATE VIEW knowledge_steps AS SELECT id FROM episodes")
        XCTAssertThrowsError(try LibraryDatabase(url: f.writer.url, writer: f.writer))
        XCTAssertEqual(try f.db.query("PRAGMA user_version"), [["20"]])
        XCTAssertTrue(try f.db.query("SELECT name FROM sqlite_master WHERE name='knowledge_one_inflight'").isEmpty)
        try f.db.execute("DROP VIEW knowledge_steps")
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        XCTAssertEqual(try reopened.query("PRAGMA user_version"), [["47"]])
        XCTAssertEqual(try reopened.requireResponsesAIBundle(attempt), capability)
        XCTAssertEqual(try reopened.episodes().first?.positionSeconds, 42)
        XCTAssertEqual(try reopened.query("PRAGMA foreign_key_check"), [])
        XCTAssertEqual(try reopened.query("PRAGMA integrity_check"), [["ok"]])
    }

    func testIntentIsDurableExclusiveAndCannotChangeIdentity() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), request = try f.request()
        let prepared = try f.db.prepareKnowledgeStep(attempt: attempt, key: "spine/plan", request: request)
        XCTAssertEqual(prepared.status, "READY")
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        let run = try reopened.claimKnowledgeStep(attempt: attempt, key: "spine/plan", request: request)
        XCTAssertThrowsError(try f.db.claimKnowledgeStep(attempt: attempt, key: "spine/plan", request: request))
        try reopened.recoverInterruptedKnowledgeSteps()
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "spine/plan")?.status, "IN_FLIGHT")
        XCTAssertThrowsError(try f.db.execute("UPDATE knowledge_steps SET request_fingerprint='changed'"))
        XCTAssertTrue(try f.db.finishKnowledgeStep(attemptID: attempt.id, key: "spine/plan", runID: run, failure: .resultUnknown))
        XCTAssertThrowsError(try f.db.claimKnowledgeStep(attempt: attempt, key: "spine/plan", request: request)) {
            XCTAssertEqual($0 as? KnowledgeStepError, .resultUnknown)
        }
        XCTAssertFalse(try f.db.finishKnowledgeStep(attemptID: attempt.id, key: "spine/plan", runID: run, failure: .failed))
    }

    func testCheckpointReopensAndDeletePurgesPayloadWithoutResurrection() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), request = try f.request(), output = Data("{\"synthetic\":true}".utf8)
        _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: "spine/plan", request: request)
        let run = try f.db.claimKnowledgeStep(attempt: attempt, key: "spine/plan", request: request)
        try f.db.completeKnowledgeStep(attempt: attempt, key: "spine/plan", request: request, runID: run, output: output, maximumBytes: 100)
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        XCTAssertEqual(try reopened.cachedKnowledgeStep(attempt: attempt, key: "spine/plan", request: request, maximumBytes: 100), output)
        try f.db.deleteAIContent(episodeID: 1, expectedGeneration: attempt.generation, confirmed: true)
        let record = try XCTUnwrap(reopened.knowledgeStep(attemptID: attempt.id, key: "spine/plan"))
        XCTAssertEqual(record.status, "RETIRED"); XCTAssertNil(record.output); XCTAssertNil(record.outputSHA256)
        XCTAssertThrowsError(try reopened.cachedKnowledgeStep(attempt: attempt, key: "spine/plan", request: request, maximumBytes: 100))
        XCTAssertThrowsError(try reopened.completeKnowledgeStep(attempt: attempt, key: "spine/plan", request: request, runID: run, output: output, maximumBytes: 100))
    }
}
