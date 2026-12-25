import Foundation
import XCTest
@testable import LintinCore

/// Only used to construct historical test databases. Production migration is forward-only.
func removeAIContentForLegacyFixture(_ db: LibraryDatabase) throws {
    try removeKnowledgeCapabilitiesForLegacyFixture(db)
    try db.execute("DROP TABLE ai_current_bundles")
    try db.execute("DROP TABLE ai_bundle_attempts")
    try db.execute("DROP TABLE ai_content_state")
}

final class AIContentRepositoryTests: XCTestCase {
    private let provenance = AIBundleProvenance(providerID: "B9261A08-EF31-4B90-B775-62F08BFD0C6D",
        model: "offline-fixture", promptVersion: "fixture-not-production", inputSHA256: String(repeating: "a", count: 64))

    private func fixture(_ body: (LibraryDatabase, URL, ProviderConfiguration) throws -> Void) throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("db.sqlite")
        let db = try LibraryDatabase(url: url)
        try db.saveFeed(feedURL: "https://example.com/rss", title: "Fixture", episodes: [
            .init(guid: "1", title: "节目", audioURL: "https://example.com/one.mp3"),
            .init(guid: "2", title: "Other", audioURL: "https://example.com/two.mp3")
        ], refreshedAt: 1)
        let config = ProviderConfiguration(id: UUID().uuidString, scope: .asr, provider: .assemblyAI,
            name: "Fixture", baseURL: "https://example.com/v2", model: "fixture-model", enabled: true)
        try db.writeProvider(config, account: "fixture-reference-only", revision: 1)
        _ = try publishTranscript(db, config)
        try body(db, url, config)
    }

    private func beginTranscript(_ db: LibraryDatabase, _ config: ProviderConfiguration) throws -> String {
        let id = UUID().uuidString
        _ = try db.reserveASR(id: id, episodeID: 1, provider: config, providerRevision: 1, confirmed: true)
        _ = try db.beginASRSubmission(id: id)
        return id
    }

    private func transcriptResult(_ text: String = "原始证据") -> ASRTranscriptResult {
        .init(rawResponse: Data("{\"text\":\"\(text)\"}".utf8),
              spans: [.init(start: 0, end: 2, text: text, speaker: nil)], language: "zh")
    }

    private func publishTranscript(_ db: LibraryDatabase, _ config: ProviderConfiguration) throws -> String {
        let id = try beginTranscript(db, config)
        _ = try db.publishASRTranscript(id: id, result: transcriptResult())
        return id
    }

    private func envelope(_ summary: String = "完整存储夹具") throws -> KnowledgeBundleEnvelope {
        try KnowledgeBundleEnvelope(data: JSONSerialization.data(withJSONObject: [
            "summary": summary, "takeaways": [], "outline": [], "mindmap": ["title": "fixture"],
            "keywords": [], "highlights": [], "qa": [], "coverage": [],
            "source_evidence": ["id": "preserved-extra-field"]
        ], options: [.sortedKeys]))
    }

    private func reserve(_ db: LibraryDatabase) throws -> AIBundleAttempt {
        try db.reserveAIBundle(id: UUID().uuidString, episodeID: 1, provenance: provenance, confirmed: true)
    }

    private func publish(_ db: LibraryDatabase) throws -> AIBundleAttempt {
        let task = try reserve(db)
        try db.stageAIBundle(id: task.id, envelope: envelope())
        try db.publishAIBundle(id: task.id)
        return task
    }

    func testReadRequiresPublishedWorkspaceAndDoesNotChangeListeningOrMembership() throws {
        try fixture { db, url, _ in
            let initial = try db.libraryUserState(episodeID: 1)
            XCTAssertFalse(initial.isRead)
            XCTAssertThrowsError(try db.setLibraryState(episodeID: 1, field: .isRead, value: true, expectedRevision: initial.revision))
            _ = try publish(db)
            XCTAssertTrue(try XCTUnwrap(db.episode(id: 1)).workspaceReady)
            XCTAssertEqual(try db.libraryUserState(episodeID: 1), initial)
            let read = try db.setLibraryState(episodeID: 1, field: .isRead, value: true, expectedRevision: initial.revision)
            XCTAssertTrue(read.isRead)
            XCTAssertEqual(read.completed, initial.completed)
            XCTAssertEqual(read.inInbox, initial.inInbox)
            XCTAssertEqual(read.inLibrary, initial.inLibrary)
            XCTAssertEqual(read.starred, initial.starred)
            let reopened = try LibraryDatabase(url: url)
            XCTAssertEqual(try reopened.libraryUserState(episodeID: 1), read)
            XCTAssertTrue(try XCTUnwrap(reopened.episode(id: 1)).userState.isRead)
            XCTAssertThrowsError(try reopened.setLibraryState(episodeID: 1, field: .isRead, value: false, expectedRevision: initial.revision))
            XCTAssertFalse(try reopened.setLibraryState(episodeID: 1, field: .isRead, value: false, expectedRevision: read.revision).isRead)
        }
    }

    func testCompleteEnvelopeRequiredAndExtraEvidencePreserved() throws {
        let valid = try envelope()
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(valid.json.utf8)) as? [String: Any])
        for key in ["summary", "takeaways", "outline", "mindmap", "keywords", "highlights", "qa", "coverage"] {
            var missing = object; missing.removeValue(forKey: key)
            XCTAssertThrowsError(try KnowledgeBundleEnvelope(data: JSONSerialization.data(withJSONObject: missing)))
            var wrong = object; wrong[key] = NSNull()
            XCTAssertThrowsError(try KnowledgeBundleEnvelope(data: JSONSerialization.data(withJSONObject: wrong)))
        }
        object["summary"] = 42
        XCTAssertThrowsError(try KnowledgeBundleEnvelope(data: JSONSerialization.data(withJSONObject: object)))
        XCTAssertThrowsError(try KnowledgeBundleEnvelope(data: Data("[]".utf8)))
        XCTAssertTrue(valid.json.contains("preserved-extra-field"))
    }

    func testReservationRequiresConsentSourceAndIdempotentIdentity() throws {
        try fixture { db, _, _ in
            let id = UUID().uuidString
            XCTAssertThrowsError(try db.reserveAIBundle(id: id, episodeID: 1, provenance: provenance, confirmed: false))
            XCTAssertThrowsError(try db.reserveAIBundle(id: id, episodeID: 2, provenance: provenance, confirmed: true))
            XCTAssertThrowsError(try db.reserveAIBundle(id: "invalid", episodeID: 1, provenance: provenance, confirmed: true))
            let first = try db.reserveAIBundle(id: id, episodeID: 1, provenance: provenance, confirmed: true)
            XCTAssertEqual(try db.reserveAIBundle(id: id, episodeID: 1, provenance: provenance, confirmed: true), first)
            XCTAssertThrowsError(try reserve(db))
            XCTAssertThrowsError(try db.reserveAIBundle(id: id, episodeID: 2, provenance: provenance, confirmed: true))
            XCTAssertNil(try db.currentAIBundle(episodeID: 1))
            XCTAssertEqual(try db.query("SELECT count(*) FROM ai_bundle_attempts"), [["1"]])
        }
    }

    func testStagingReopensAndPublishesWholeBundleOnce() throws {
        try fixture { db, url, _ in
            let task = try reserve(db), payload = try envelope()
            XCTAssertThrowsError(try db.publishAIBundle(id: task.id))
            try db.stageAIBundle(id: task.id, envelope: payload)
            try db.stageAIBundle(id: task.id, envelope: payload)
            XCTAssertThrowsError(try db.stageAIBundle(id: task.id, envelope: envelope("different")))
            XCTAssertNil(try db.currentAIBundle(episodeID: 1))
            let reopened = try LibraryDatabase(url: url)
            try reopened.publishAIBundle(id: task.id)
            let stored = try XCTUnwrap(reopened.currentAIBundle(episodeID: 1))
            XCTAssertEqual(stored.envelope, payload)
            XCTAssertTrue(stored.sourceAvailable)
            XCTAssertEqual(stored.attempt.input.provenance, provenance)
            try reopened.publishAIBundle(id: task.id)
            XCTAssertEqual(try reopened.currentAIBundle(episodeID: 1), stored)
            XCTAssertEqual(try reopened.query("SELECT staged_json FROM ai_bundle_attempts"), [[nil]])
        }
    }

    func testFailedReplacementAndDatabaseFailureRetainOldBundle() throws {
        try fixture { db, _, _ in
            _ = try publish(db)
            let old = try db.currentAIBundle(episodeID: 1)
            let task = try reserve(db)
            try db.stageAIBundle(id: task.id, envelope: envelope("replacement"))
            try db.execute("CREATE TRIGGER fixture_ai_fail BEFORE INSERT ON ai_current_bundles BEGIN SELECT RAISE(ABORT,'fixture'); END")
            XCTAssertThrowsError(try db.publishAIBundle(id: task.id))
            XCTAssertEqual(try db.currentAIBundle(episodeID: 1), old)
            XCTAssertEqual(try db.aiBundleAttempt(id: task.id)?.status, "PENDING")
            try db.execute("DROP TRIGGER fixture_ai_fail")
            try db.failAIBundle(id: task.id)
            XCTAssertEqual(try db.currentAIBundle(episodeID: 1), old)
            XCTAssertEqual(try db.query("SELECT staged_json FROM ai_bundle_attempts WHERE id=?", [task.id]), [[nil]])
            XCTAssertThrowsError(try db.publishAIBundle(id: task.id))
            let next = try reserve(db)
            try db.stageAIBundle(id: next.id, envelope: envelope("new successful result"))
            try db.publishAIBundle(id: next.id)
            XCTAssertEqual(try db.currentAIBundle(episodeID: 1)?.attempt.id, next.id)
        }
    }

    func testDeletePurgesStagingRejectsLateRepliesAndPreservesOtherData() throws {
        try fixture { db, url, _ in
            let completed = try publish(db), pending = try reserve(db)
            try db.stageAIBundle(id: pending.id, envelope: envelope("staged secret-free fixture"))
            let source = try db.transcript(episodeID: 1)
            try db.savePlayback(episodeID: 1, position: 42, updatedAt: 1)
            let generation = try db.aiGeneration(episodeID: 1)
            XCTAssertThrowsError(try db.deleteAIContent(episodeID: 1, expectedGeneration: generation, confirmed: false))
            XCTAssertThrowsError(try db.deleteAIContent(episodeID: 1, expectedGeneration: generation-1, confirmed: true))
            try db.deleteAIContent(episodeID: 1, expectedGeneration: generation, confirmed: true)
            let reopened = try LibraryDatabase(url: url)
            XCTAssertNil(try reopened.currentAIBundle(episodeID: 1))
            XCTAssertEqual(try reopened.query("SELECT count(*) FROM ai_bundle_attempts WHERE staged_json IS NOT NULL"), [["0"]])
            XCTAssertThrowsError(try reopened.publishAIBundle(id: completed.id))
            XCTAssertThrowsError(try reopened.publishAIBundle(id: pending.id))
            XCTAssertThrowsError(try reopened.stageAIBundle(id: pending.id, envelope: envelope()))
            XCTAssertEqual(try reopened.reserveAIBundle(id: pending.id, episodeID: 1, provenance: provenance, confirmed: true).status, "CANCELLED")
            XCTAssertEqual(try reopened.transcript(episodeID: 1), source)
            XCTAssertEqual(try reopened.episodes().first(where: { $0.id == 1 })?.positionSeconds, 42)
            XCTAssertEqual(try reopened.episodes().count, 2)
        }
    }

    func testTranscriptManualDeletePreservesAIWithoutSourceAndCancelsStaging() throws {
        try fixture { db, _, config in
            let completed = try publish(db), pending = try reserve(db)
            try db.stageAIBundle(id: pending.id, envelope: envelope("pending"))
            let revision = try db.transcriptRevision(episodeID: 1)
            try db.deleteTranscript(episodeID: 1, expectedRevision: revision, confirmed: true)
            let retained = try XCTUnwrap(db.currentAIBundle(episodeID: 1))
            XCTAssertEqual(retained.attempt.id, completed.id)
            XCTAssertFalse(retained.sourceAvailable)
            XCTAssertThrowsError(try reserve(db))
            XCTAssertThrowsError(try db.publishAIBundle(id: pending.id))
            XCTAssertEqual(try db.query("SELECT count(*) FROM ai_bundle_attempts WHERE staged_json IS NOT NULL"), [["0"]])
            _ = try publishTranscript(db, config)
            XCTAssertNil(try db.currentAIBundle(episodeID: 1))
            XCTAssertThrowsError(try db.publishAIBundle(id: completed.id))
        }
    }

    func testTranscriptReplacementRollbackAndDuplicateDeliveryKeepCorrectAI() throws {
        try fixture { db, _, config in
            _ = try publish(db)
            let old = try db.currentAIBundle(episodeID: 1), pending = try reserve(db)
            try db.stageAIBundle(id: pending.id, envelope: envelope("pending"))
            let generation = try db.aiGeneration(episodeID: 1)
            let asr = try beginTranscript(db, config), replacement = transcriptResult("新稿")
            try db.execute("CREATE TRIGGER fixture_transcript_fail BEFORE INSERT ON transcript_segments BEGIN SELECT RAISE(ABORT,'fixture'); END")
            XCTAssertThrowsError(try db.publishASRTranscript(id: asr, result: replacement))
            XCTAssertEqual(try db.currentAIBundle(episodeID: 1), old)
            XCTAssertEqual(try db.aiGeneration(episodeID: 1), generation)
            XCTAssertEqual(try db.aiBundleAttempt(id: pending.id)?.status, "PENDING")
            try db.execute("DROP TRIGGER fixture_transcript_fail")
            _ = try db.publishASRTranscript(id: asr, result: replacement)
            XCTAssertNil(try db.currentAIBundle(episodeID: 1))
            XCTAssertThrowsError(try db.publishAIBundle(id: pending.id))
            let new = try publish(db)
            _ = try db.publishASRTranscript(id: asr, result: replacement)
            XCTAssertEqual(try db.currentAIBundle(episodeID: 1)?.attempt.id, new.id)
        }
    }

    func testSharedWriterFacadesAndIndependentReaderCannotBypassGeneration() throws {
        try fixture { db, url, _ in
            let sibling = try LibraryDatabase(url: url, writer: db.writer)
            let reader = try LibraryDatabase(url: url)
            let task = try reserve(db)
            XCTAssertThrowsError(try reserve(sibling))
            try sibling.stageAIBundle(id: task.id, envelope: envelope())
            let generation = try reader.aiGeneration(episodeID: 1)
            try reader.deleteAIContent(episodeID: 1, expectedGeneration: generation, confirmed: true)
            XCTAssertThrowsError(try sibling.publishAIBundle(id: task.id))
            XCTAssertThrowsError(try db.deleteAIContent(episodeID: 1, expectedGeneration: generation, confirmed: true))
            XCTAssertEqual(try db.query("SELECT staged_json FROM ai_bundle_attempts WHERE id=?", [task.id]), [[nil]])
            XCTAssertEqual(try db.aiGeneration(episodeID: 2), 0)
            XCTAssertEqual(try reader.aiGeneration(episodeID: 1), generation+1)
        }
    }

    func testCorruptedStagingNeverReplacesSuccessOrReactivatesFailedRequest() throws {
        try fixture { db, url, _ in
            _ = try publish(db)
            let old = try db.currentAIBundle(episodeID: 1), task = try reserve(db)
            try db.stageAIBundle(id: task.id, envelope: envelope("replacement"))
            // Fault injection models malformed durable staging. It must be validated again at publication.
            try db.execute("UPDATE ai_bundle_attempts SET staged_json='{}' WHERE id=?", [task.id])
            let reopened = try LibraryDatabase(url: url)
            XCTAssertThrowsError(try reopened.publishAIBundle(id: task.id))
            XCTAssertEqual(try reopened.currentAIBundle(episodeID: 1), old)
            try reopened.failAIBundle(id: task.id)
            let replay = try reopened.reserveAIBundle(id: task.id, episodeID: 1, provenance: provenance, confirmed: true)
            XCTAssertEqual(replay.status, "FAILED")
            XCTAssertThrowsError(try reopened.stageAIBundle(id: task.id, envelope: envelope()))
            XCTAssertEqual(try reopened.query("SELECT staged_json FROM ai_bundle_attempts WHERE id=?", [task.id]), [[nil]])
        }
    }

    func testSchemaEighteenFailureRollsBackThenMigratesWithoutDataLoss() throws {
        try fixture { db, url, _ in
            let source = try db.transcript(episodeID: 1)
            try removeAIContentForLegacyFixture(db)
            try db.execute("PRAGMA user_version=18")
            try db.execute("CREATE VIEW ai_bundle_attempts AS SELECT id FROM episodes")
            XCTAssertThrowsError(try LibraryDatabase(url: url))
            XCTAssertEqual(try db.query("PRAGMA user_version"), [["18"]])
            XCTAssertTrue(try db.query("SELECT name FROM sqlite_master WHERE name='ai_content_state'").isEmpty)
            XCTAssertEqual(try db.transcript(episodeID: 1), source)
            try db.execute("DROP VIEW ai_bundle_attempts")
            let migrated = try LibraryDatabase(url: url)
            XCTAssertEqual(try migrated.query("PRAGMA user_version"), [["47"]])
            XCTAssertEqual(try migrated.transcript(episodeID: 1), source)
            XCTAssertEqual(try migrated.query("PRAGMA foreign_key_check"), [])
            XCTAssertEqual(try migrated.query("PRAGMA integrity_check"), [["ok"]])
        }
    }
}

extension AIContentRepositoryTests {
    func testStageAuthorityUsesExistingAttemptSourceAndProviderRevision() throws {
        try fixture { db, _, _ in
            let llm = ProviderConfiguration(id: provenance.providerID, scope: .llm, provider: .openAICompatible,
                name: "Offline stage", baseURL: "https://example.invalid/v1", model: provenance.model, enabled: true)
            try db.writeProvider(llm, account: "fixture-llm-reference-only", revision: 1)
            let attempt = try reserve(db)
            try db.requireAIBundleStage(attempt: attempt, provider: llm, providerRevision: 1)
            XCTAssertThrowsError(try db.requireAIBundleStage(attempt: attempt, provider: llm, providerRevision: 2))
            // A destination change with the same ID cannot borrow the original authorization.
            let other = ProviderConfiguration(id: llm.id, scope: .llm, provider: .openAICompatible,
                name: llm.name, baseURL: "https://other.invalid/v1", model: llm.model, enabled: true)
            XCTAssertThrowsError(try db.requireAIBundleStage(attempt: attempt, provider: other, providerRevision: 1))
            try db.writeProvider(llm, account: "rotated-fixture-reference", revision: 2)
            XCTAssertThrowsError(try db.requireAIBundleStage(attempt: attempt, provider: llm, providerRevision: 1))
            try db.writeProvider(llm, account: nil, revision: 3)
            XCTAssertThrowsError(try db.requireAIBundleStage(attempt: attempt, provider: llm, providerRevision: 3))
            try db.writeProvider(llm, account: "fixture-llm-reference-only", revision: 4)
            try db.requireAIBundleStage(attempt: attempt, provider: llm, providerRevision: 4)
            try db.deleteAIContent(episodeID: 1, expectedGeneration: attempt.generation, confirmed: true)
            XCTAssertThrowsError(try db.requireAIBundleStage(attempt: attempt, provider: llm, providerRevision: 4))
        }
    }

    func testStageAuthorityRejectsReplacedSourceAndForgedAttempt() throws {
        try fixture { db, _, asr in
            let llm = ProviderConfiguration(id: provenance.providerID, scope: .llm, provider: .openAICompatible,
                name: "Offline stage", baseURL: "https://example.invalid/v1", model: provenance.model, enabled: true)
            try db.writeProvider(llm, account: "fixture-llm-reference-only", revision: 1)
            let attempt = try reserve(db)
            let forged = AIBundleAttempt(id: attempt.id, episodeID: 2, generation: attempt.generation,
                input: attempt.input, status: attempt.status)
            XCTAssertThrowsError(try db.requireAIBundleStage(attempt: forged, provider: llm, providerRevision: 1))
            _ = try publishTranscript(db, asr)
            XCTAssertThrowsError(try db.requireAIBundleStage(attempt: attempt, provider: llm, providerRevision: 1))
        }
    }
}
