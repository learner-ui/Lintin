import Foundation
import XCTest
@testable import LintinCore

final class ProcessingDiagnosticTests: XCTestCase {
    func testExpirationSourcesAreDistinctFromUserCancellation() async {
        let journal = ProcessingDiagnosticJournal(file: nil)
        for event in [ProcessingDiagnosticJournal.Lifecycle.continuedTaskExpired, .finiteTaskExpired, .executionGrantMissing, .processingCancelled] {
            journal.lifecycle(event, scope: .llm, taskID: UUID().uuidString, episodeID: 1)
        }
        let report = await journal.report()
        XCTAssertEqual(report.events.map(\.event), [.continuedTaskExpired, .finiteTaskExpired, .executionGrantMissing, .processingCancelled])
    }

    func testPausedRecoveryIsNotReportedAsFailure() async {
        let journal = ProcessingDiagnosticJournal(file: nil)
        journal.lifecycle(.recoveryStarted, scope: .llm, taskID: UUID().uuidString, episodeID: 1)
        journal.lifecycle(.recoveryPending, scope: .llm, taskID: UUID().uuidString, episodeID: 1)
        let report = await journal.report()
        XCTAssertEqual(report.events.map(\.event), [.recoveryStarted, .recoveryPending])
    }

    func testExecutionExpiryDetailIsExportedWithoutContent() async {
        let journal = ProcessingDiagnosticJournal(file: nil)
        journal.lifecycle(.continuedTaskExpired, scope: .llm, taskID: UUID().uuidString, episodeID: 1,
            execution: .init(elapsedMS: 51_000, backgroundedMS: 120, applicationState: 2,
                              lowPowerMode: true, thermalState: 1,
                              progressCompleted: 250_000, progressTotal: 1_000_000))
        let report = await journal.report()
        let detail = report.events.first?.detail
        XCTAssertEqual(detail?.elapsedMS, 51_000)
        XCTAssertEqual(detail?.backgroundedMS, 120)
        XCTAssertEqual(detail?.applicationState, 2)
        XCTAssertEqual(detail?.lowPowerMode, true)
        XCTAssertEqual(detail?.thermalState, 1)
        XCTAssertEqual(detail?.progressCompleted, 250_000)
        XCTAssertEqual(detail?.progressTotal, 1_000_000)
    }
    func testBackgroundJobsAndExecutionGrantAreExportedWithoutRequestPayloads() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let id = UUID().uuidString
        _ = try f.db.reserveProcessingJob(.init(episodeID: 1, requestID: id, capabilityID: f.register().id))
        try f.db.updateProcessingJob(id, status: "PAUSED", error: "EXECUTION_EXPIRED")
        // Diagnostics must remain usable even if a request payload is unreadable.
        try f.db.execute("UPDATE episode_processing_jobs SET request_json=? WHERE id=?", ["private-request-body", id])
        let snapshot = try await ProcessingDiagnosticRepository(writer: f.writer).snapshot()
        XCTAssertEqual(snapshot.processingJobs.first?.id, UUID(uuidString: id))
        XCTAssertEqual(snapshot.processingJobs.first?.status, "PAUSED")
        XCTAssertEqual(snapshot.processingJobs.first?.error, "EXECUTION_EXPIRED")
        XCTAssertFalse(String(decoding: try JSONEncoder().encode(snapshot), as: UTF8.self).contains("private-"))
        let journal = ProcessingDiagnosticJournal(file: nil)
        journal.lifecycle(.continuedTaskUnavailable, scope: .llm, taskID: id, episodeID: 1, schedulerCode: 1)
        journal.lifecycle(.finiteTaskStarted, scope: .llm, taskID: id, episodeID: 1, schedulerCode: 999)
        journal.lifecycle(.finiteTaskCompleted, scope: .llm, taskID: id, episodeID: 1)
        let report = await journal.report()
        XCTAssertEqual(report.events.map(\.event), [.continuedTaskUnavailable, .finiteTaskStarted, .finiteTaskCompleted])
        XCTAssertEqual(report.events.map { $0.context?.taskID }, Array(repeating: UUID(uuidString: id), count: 3))
        XCTAssertEqual(report.events.first?.detail.backgroundSchedulerCode, 1)
        XCTAssertNil(report.events[1].detail.backgroundSchedulerCode)
    }

    func testCleanupFieldFailuresHaveSafeCategoriesAndDoNotLeakProposedText() async throws {
        let segment: [String: Any] = ["segment_id": "0", "corrected_text": "private-source", "decision": "unchanged"]
        let cases: [([String: Any], ProcessingDiagnosticJournal.Detail.Validation)] = [
            (["segments": [segment.merging(["segment_id": 0]) { _, new in new }]], .transcriptID),
            (["segments": [segment.merging(["corrected_text": NSNull()]) { _, new in new }]], .transcriptTextType),
            (["segments": [segment.filter { $0.key != "corrected_text" }]], .transcriptTextMissing),
            (["segments": [segment.merging(["corrected_text": "  "]) { _, new in new }]], .transcriptTextEmpty),
            (["segments": [segment.merging(["corrected_text": String(repeating: "x", count: 12001)]) { _, new in new }]], .transcriptTextLength),
            (["segments": [segment], "entity_candidates": NSNull()], .transcriptEntityContainer),
            ([:], .transcriptSegmentsMissing),
            (["segments": "invalid"], .transcriptSegmentsType),
            (["segments": []], .transcriptSegmentsCount),
            (["segments": [segment], "entity_candidates": Array(repeating: [:], count: 49)], .transcriptEntityCount)]
        for (payload, reason) in cases {
            let journal = ProcessingDiagnosticJournal(file: nil)
            try ProcessingTrace.$journal.withValue(journal) {
                try ProcessingTrace.$context.withValue(.init(scope: .llm, taskID: UUID().uuidString)) {
                    XCTAssertThrowsError(try TranscriptCleanupValidation.validate(payload,
                        sources: [["segment_id": "0", "candidate_text": "private-source"]]))
                }
            }
            let report = await journal.report()
            XCTAssertEqual(report.events.last?.detail.validation, reason)
            XCTAssertFalse(String(decoding: try JSONEncoder().encode(report), as: UTF8.self).contains("private-"))
        }
    }

    func testRejectedOptionalAnnotationIsAuditedSeparatelyFromFatalValidation() async throws {
        let journal = ProcessingDiagnosticJournal(file: nil)
        let output = try ProcessingTrace.$journal.withValue(journal) {
            try ProcessingTrace.$context.withValue(.init(scope: .llm, taskID: UUID().uuidString)) {
                try TranscriptCleanupValidation.validate([
                    "segments": [["segment_id": "0", "corrected_text": "private-source", "decision": "unchanged"]],
                    "entity_candidates": [["candidate_text": "private-candidate"]]
                ], sources: [["segment_id": "0", "candidate_text": "private-source"]])
            }
        }
        XCTAssertEqual((output["segments"] as? [[String: Any]])?.first?["corrected_text"] as? String, "private-source")
        let report = await journal.report()
        XCTAssertEqual(report.events.map(\.event), [.annotationRejected])
        XCTAssertEqual(report.events.first?.detail.rejectedAnnotationCount, 1)
        XCTAssertFalse(String(decoding: try JSONEncoder().encode(report), as: UTF8.self).contains("private-"))
    }

    func testReadingSourceRejectionsSeparateIndexAndExcerptFailuresWithoutContent() async throws {
        let item: [String: Any] = ["id": "fact/0/0/0", "kind": "mindmap_fact", "draft": ["name": "private-draft"],
            "source": [["source_index": 0, "text": "嗯。"],
                       ["source_index": 1, "text": "private-spoken-text has enough original support characters."]]]
        let cases: [([Any]?, ProcessingDiagnosticJournal.Detail.SourceRejection)] = [
            (nil, .missingIndices), ([], .missingIndices), (["1"], .invalidIndexValue),
            ([true], .invalidIndexValue), ([-1], .invalidIndexValue), ([99], .outOfPacketIndices),
            ([1, 1], .duplicateIndices), ([0], .displayExcerpt)]
        for (indices, reason) in cases {
            let journal = ProcessingDiagnosticJournal(file: nil)
            var edit: [String: Any] = ["id": "fact/0/0/0", "content": ["name": "private-result"]]
            edit["source_indices"] = indices
            try ProcessingTrace.$journal.withValue(journal) {
                XCTAssertThrowsError(try KnowledgeReadingEditValidation.validate(["edits": [edit]],
                    items: [item], requirePublishableSupport: true))
            }
            let report = await journal.report()
            XCTAssertEqual(report.events.count, 1)
            XCTAssertEqual(report.events.first?.event, .sourceSupportRejected)
            XCTAssertEqual(report.events.first?.detail.sourceRejection, reason)
            XCTAssertEqual(report.events.first?.detail.availableSupportCount, 2)
            XCTAssertEqual(report.events.first?.detail.availableExcerptCount, 1)
            XCTAssertFalse(String(decoding: try JSONEncoder().encode(report), as: UTF8.self).contains("private-"))
        }
        // Distinguish an impossible source packet from a poor selection. Passing
        // output stays silent and all existing evidence rules remain in force.
        let journal = ProcessingDiagnosticJournal(file: nil)
        try ProcessingTrace.$journal.withValue(journal) {
            let output: [String: Any] = ["edits": [["id": "fact/0/0/0", "source_indices": [1], "content": ["name": "fact"]]]]
            _ = try KnowledgeReadingEditValidation.validate(output, items: [item], requirePublishableSupport: true)
            var unusable = item
            unusable["source"] = [["source_index": 1, "text": String(repeating: "字", count: 11)]]
            XCTAssertThrowsError(try KnowledgeReadingEditValidation.validate(output, items: [unusable], requirePublishableSupport: true))
        }
        let report = await journal.report()
        XCTAssertEqual(report.events.count, 1)
        XCTAssertEqual(report.events.first?.detail.sourceRejection, .displayExcerpt)
        XCTAssertEqual(report.events.first?.detail.availableExcerptCount, 0)
        XCTAssertEqual(report.events.first?.detail.selectedExcerptCount, 0)
    }

    func testTranscriptCoverageFailureRecordsTheActualGateWithoutSourceText() async throws {
        let journal = ProcessingDiagnosticJournal(file: nil)
        try ProcessingTrace.$journal.withValue(journal) {
            try ProcessingTrace.$context.withValue(.init(scope: .llm, taskID: UUID().uuidString)) {
                XCTAssertThrowsError(try TranscriptCleanupValidation.validate([
                    "segments": [["segment_id": "1", "corrected_text": "private-spoken-text", "decision": "unchanged"]]
                ], sources: [["segment_id": "1"], ["segment_id": "2"]]))
            }
        }
        let report = await journal.report()
        XCTAssertEqual(report.events.last?.detail.validation, .transcriptCoverage)
        XCTAssertFalse(String(decoding: try JSONEncoder().encode(report), as: UTF8.self).contains("private-spoken-text"))
    }
    func testWebCannotForgeNativeEventsOrInjectErrorMessages() async throws {
        let journal = ProcessingDiagnosticJournal(file: nil), id = UUID().uuidString
        XCTAssertFalse(journal.recordHandoff(event: "httpStarted", taskID: id, episodeID: 1, code: nil))
        XCTAssertFalse(journal.recordHandoff(event: "webHandoffRejected", taskID: "private-id", episodeID: 1, code: nil))
        XCTAssertTrue(journal.recordHandoff(event: "webHandoffRejected", taskID: id, episodeID: 1, code: "private-source-key"))
        let report = await journal.report()
        XCTAssertEqual(report.events.count, 1)
        XCTAssertEqual(report.events.first?.detail.failure, .unknown)
        XCTAssertFalse(String(decoding: try JSONEncoder().encode(report), as: UTF8.self).contains("private-"))
    }
    func testJournalIsBoundedSurvivesRestartAndDoesNotPersistFreeformSecrets() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let file = root.appendingPathComponent("processing.json")
        let journal = ProcessingDiagnosticJournal(file: file, capacity: 3)
        let config = ProviderConfiguration(id: UUID().uuidString, scope: .llm, provider: .openAICompatible,
            name: "private-provider-label", baseURL: "https://secret.example/path", model: "private-model-marker", enabled: true)
        var context = ProcessingDiagnosticJournal.Context(scope: .llm, taskID: "not-a-uuid-private", episodeID: 2, provider: config)
        context.step = ProcessingDiagnosticJournal.Context.safeStep("spine.edit.3")
        XCTAssertNil(ProcessingDiagnosticJournal.Context.safeStep("private-transcript-text"))
        journal.record(.taskStarted, context: context)
        journal.record(.stepStarted, context: context)
        let error = NSError(domain: NSURLErrorDomain, code: URLError.timedOut.rawValue,
            userInfo: [NSLocalizedDescriptionKey: "private-response-body", NSURLErrorFailingURLStringErrorKey: "https://secret.example/key"])
        journal.record(.httpFailed, context: context, detail: ProcessingTrace.failure(error))
        journal.record(.taskFailed, context: context, detail: .init(failure: .timeout))
        let report = await journal.report()
        XCTAssertTrue(report.persisted)
        XCTAssertEqual(report.events.map(\.event), [.stepStarted, .httpFailed, .taskFailed])
        XCTAssertEqual(report.events[1].detail.networkCode, URLError.timedOut.rawValue)
        XCTAssertEqual(report.events[1].detail.failure, .timeout)
        let encoded = String(decoding: try JSONEncoder().encode(report), as: UTF8.self)
        for forbidden in ["private-", "secret.example", "https:"] { XCTAssertFalse(encoded.contains(forbidden)) }
        let reopened = ProcessingDiagnosticJournal(file: file, capacity: 3)
        reopened.record(.recoveryStarted)
        let next = await reopened.report()
        XCTAssertEqual(next.events.count, 3)
        XCTAssertEqual(next.events.last?.sequence, 5)
        XCTAssertNotEqual(next.events.last?.runID, report.events.last?.runID)
    }

    func testSnapshotKeepsFailureCategoryButNeverValidatorFeedbackOrOutput() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), request = try f.request()
        _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: "spine.plan", request: request)
        let runID = try f.db.claimKnowledgeStep(attempt: attempt, key: "spine.plan", request: request)
        try f.db.finishKnowledgeStep(attemptID: attempt.id, key: "spine.plan", runID: runID,
            failure: .failed, invalidOutputFeedback: "private-source-text should never leave the phone")
        let before = try f.db.query("SELECT status,safe_error FROM knowledge_steps")
        let repository = try ProcessingDiagnosticRepository(writer: f.writer)
        let snapshot = try await repository.snapshot()
        XCTAssertEqual(snapshot.knowledgeSteps.first?.error, "INVALID_OUTPUT")
        XCTAssertEqual(snapshot.knowledgeSteps.first?.step, "spine.plan")
        XCTAssertEqual(snapshot.knowledgeSteps.first?.taskID, UUID(uuidString: attempt.id))
        let encoded = String(decoding: try JSONEncoder().encode(snapshot), as: UTF8.self)
        XCTAssertFalse(encoded.contains("private-source-text"))
        XCTAssertFalse(encoded.contains("fixture-key-never-persisted"))
        XCTAssertEqual(try f.db.query("SELECT status,safe_error FROM knowledge_steps"), before)
        try f.db.execute("UPDATE ai_bundle_attempts SET status='FAILED' WHERE id=?", [attempt.id])
        let retired = try await repository.snapshot()
        XCTAssertEqual(retired.knowledgeSteps.first?.status, "RETIRED")
    }

    func testOldFeedbackCanRevealTheGateWithoutReplayingOrExportingText() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), request = try f.request()
        _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: "spine.edit.0", request: request)
        let runID = try f.db.claimKnowledgeStep(attempt: attempt, key: "spine.edit.0", request: request)
        try f.db.finishKnowledgeStep(attemptID: attempt.id, key: "spine.edit.0", runID: runID,
            failure: .failed, invalidOutputFeedback: "Reading editor private-item needs a selected original support unit with 12 to 800 nonspace characters; private-text")
        let snapshot = try await ProcessingDiagnosticRepository(writer: f.writer).snapshot()
        XCTAssertEqual(snapshot.knowledgeSteps.first?.sourceRejection, .displayExcerpt)
        XCTAssertEqual(snapshot.knowledgeSteps.first?.error, "INVALID_OUTPUT")
        XCTAssertFalse(String(decoding: try JSONEncoder().encode(snapshot), as: UTF8.self).contains("private-"))
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "spine.edit.0")?.status, "FAILED")
    }

    func testConcurrentTasksRetainSeparateCorrelationAndNoSharedGlobalContext() async throws {
        let journal = ProcessingDiagnosticJournal(file: nil)
        let ids = [UUID(), UUID()]
        await ProcessingTrace.$journal.withValue(journal) {
            await withTaskGroup(of: Void.self) { group in
                for id in ids {
                    group.addTask {
                        await ProcessingTrace.$context.withValue(.init(scope: .llm, taskID: id.uuidString)) {
                            ProcessingTrace.record(.stepStarted)
                            await Task.yield()
                            ProcessingTrace.record(.stepCompleted)
                        }
                    }
                }
            }
        }
        let report = await journal.report()
        for id in ids { XCTAssertEqual(report.events.filter { $0.context?.taskID == id }.map(\.event), [.stepStarted, .stepCompleted]) }
        XCTAssertNil(ProcessingTrace.context)
    }
}
