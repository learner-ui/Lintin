import Foundation
import XCTest
@testable import LintinCore

final class EpisodeProcessingRepositoryTests: XCTestCase {
    func testExpiredJobKeepsCauseWhenItsSubmittedChildIsUnknown() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let cap = try f.register(), attempt = try f.reserve(cap.id), request = try f.request()
        _ = try f.db.reserveProcessingJob(.init(episodeID: 1, requestID: attempt.id, capabilityID: cap.id))
        _ = try f.db.prepareKnowledgeStep(attempt: attempt, key: "transcript.cleanup.4", request: request)
        let run = try f.db.claimKnowledgeStep(attempt: attempt, key: "transcript.cleanup.4", request: request)
        try f.db.finishKnowledgeStep(attemptID: attempt.id, key: "transcript.cleanup.4", runID: run, failure: .resultUnknown)
        try f.db.updateProcessingJob(attempt.id, status: "PAUSED", error: "EXECUTION_EXPIRED")
        let asr = try ASRTaskService(databaseURL: f.writer.url, writer: f.writer, providers: f.settings)
        let knowledge = try KnowledgeGenerationService(writer: f.writer, settings: f.settings)
        let service = try EpisodeProcessingService(writer: f.writer, asr: asr, knowledge: knowledge)
        let state = try await service.state(id: attempt.id)
        XCTAssertEqual(state.status, "RESULT_UNKNOWN")
        XCTAssertEqual(state.errorCode, "EXECUTION_EXPIRED")
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "transcript.cleanup.4")?.status, "RESULT_UNKNOWN")
    }

    func testDurableHandoffReopensWithoutSourceOrSecretCopiesAndCannotChangeIdentity() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let cap = try f.register(), id = UUID().uuidString
        let request = EpisodeProcessingRequest(episodeID: 1, requestID: id, capabilityID: cap.id)
        let source = try f.db.query("SELECT * FROM transcript_assets")
        _ = try f.db.reserveProcessingJob(request)
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        XCTAssertEqual(try reopened.processingJob(id: id)?.request, request)
        XCTAssertEqual(try reopened.reserveProcessingJob(request).status, "QUEUED")
        XCTAssertEqual(try reopened.pendingProcessingJobs().count, 1)
        let raw = try reopened.query("SELECT * FROM episode_processing_jobs").description
        XCTAssertFalse(raw.contains("Synthetic source")); XCTAssertFalse(raw.contains("fixture-key"))
        XCTAssertEqual(try reopened.query("SELECT * FROM transcript_assets"), source)
        XCTAssertThrowsError(try reopened.reserveProcessingJob(.init(episodeID: 1, requestID: id, capabilityID: "other")))
        XCTAssertThrowsError(try reopened.reserveProcessingJob(.init(episodeID: 1, requestID: UUID().uuidString, capabilityID: cap.id)))
        try reopened.updateProcessingJob(id, status: "FAILED")
        XCTAssertTrue(try reopened.pendingProcessingJobs().isEmpty)
        XCTAssertEqual(try reopened.reserveProcessingJob(request).status, "FAILED", "Replayed acknowledgement cannot reset a failed job")
    }

    func testDeletedSourceOrChangedGenerationRejectsDelayedKnowledgeHandoff() throws {
        for deleteTranscript in [false, true] {
            let f = try CapabilityFixture(); defer { f.clean() }
            let request = EpisodeProcessingRequest(episodeID: 1, requestID: UUID().uuidString, capabilityID: try f.register().id)
            _ = try f.db.reserveProcessingJob(request)
            try f.db.requireProcessingSource(request)
            if deleteTranscript {
                let revision = try XCTUnwrap(f.db.transcript(episodeID: 1)).revision
                try f.db.deleteTranscript(episodeID: 1, expectedRevision: revision, confirmed: true)
            } else { try f.db.deleteAIContent(episodeID: 1, expectedGeneration: f.db.aiGeneration(episodeID: 1), confirmed: true) }
            XCTAssertThrowsError(try f.db.requireProcessingSource(request))
        }
    }

    func testSchema43UpgradeCreatesEmptyHandoffTableAndPreservesSavedContent() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let source = try f.db.query("SELECT * FROM transcript_assets")
        try f.db.execute("DROP TABLE episode_processing_jobs")
        try f.db.execute("PRAGMA user_version=43")
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        XCTAssertEqual(try reopened.query("PRAGMA user_version"), [["47"]])
        XCTAssertEqual(try reopened.query("SELECT * FROM transcript_assets"), source)
        XCTAssertTrue(try reopened.pendingProcessingJobs().isEmpty)
        XCTAssertEqual(try reopened.query("PRAGMA foreign_key_check"), [])
    }

    func testResumablePausedOnlyCoversExecutionExpiry() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let cap = try f.register()
        let expired = UUID().uuidString, cancelled = UUID().uuidString
        _ = try f.db.reserveProcessingJob(.init(episodeID: 1, requestID: expired, capabilityID: cap.id))
        try f.db.updateProcessingJob(expired, status: "PAUSED", error: "EXECUTION_EXPIRED")
        _ = try f.db.reserveProcessingJob(.init(episodeID: 1, requestID: cancelled, capabilityID: cap.id))
        try f.db.updateProcessingJob(cancelled, status: "PAUSED", error: "USER_CANCELLED")

        XCTAssertEqual(try f.db.resumablePausedProcessingJobs().map(\.request.requestID), [expired])
        XCTAssertTrue(try f.db.pendingProcessingJobs().isEmpty)
    }
}
