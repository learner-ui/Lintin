import Foundation
import XCTest
@testable import LintinCore

/// Temporary DBs and synthetic metadata only. Never discovers a model or accesses system Keychain.
final class CapabilityFixture {
    final class Secrets: ProviderSecretStore, @unchecked Sendable {
        private let lock = NSLock()
        private var values: [String: String] = [:]
        func insert(_ secret: String, account: String) throws { lock.withLock { values[account] = secret } }
        func read(account: String) throws -> String? { lock.withLock { values[account] } }
        func remove(account: String) throws { _ = lock.withLock { values.removeValue(forKey: account) } }
    }
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    let writer: NativeDatabaseWriter
    let db: LibraryDatabase
    let settings: ProviderSettingsService
    let profile: ProviderProfile
    let provenance: AIBundleProvenance
    init(model: String = "fixture-model", baseURL: String = "https://example.invalid/v1") throws {
        let url = root.appendingPathComponent("db.sqlite")
        writer = try NativeDatabaseWriter(url: url)
        db = try LibraryDatabase(url: url, writer: writer)
        let secrets = Secrets()
        try secrets.insert("fixture-key-never-persisted", account: "llm-fixture-reference")
        settings = try ProviderSettingsService(databaseURL: url, writer: writer, secrets: secrets)
        try db.saveFeed(feedURL: "https://example.invalid/feed", title: "Fixture", episodes: [
            .init(guid: "one", title: "One", audioURL: "https://example.invalid/audio")
        ], refreshedAt: 1)
        let asr = ProviderConfiguration(id: UUID().uuidString, scope: .asr, provider: .assemblyAI,
            name: "ASR fixture", baseURL: "https://example.invalid/v2", model: "fixture", enabled: true)
        try db.writeProvider(asr, account: "asr-fixture-reference", revision: 1)
        let source = UUID().uuidString
        _ = try db.reserveASR(id: source, episodeID: 1, provider: asr, providerRevision: 1, confirmed: true)
        _ = try db.beginASRSubmission(id: source)
        _ = try db.publishASRTranscript(id: source, result: .init(rawResponse: Data("{}".utf8),
            spans: [.init(start: 0, end: 2, text: "Synthetic source", speaker: nil)], language: "en"))
        let llm = ProviderConfiguration(id: UUID().uuidString, scope: .llm, provider: .openAICompatible,
            name: "LLM fixture", baseURL: baseURL, model: model, enabled: true)
        try db.writeProvider(llm, account: "llm-fixture-reference", revision: 1)
        profile = .init(configuration: llm, revision: 1, hasCredential: true)
        provenance = .init(providerID: llm.id, model: llm.model, promptVersion: "fixture-v1", inputSHA256: String(repeating: "a", count: 64))
    }
    func clean() { try? FileManager.default.removeItem(at: root) }
    func capability(input: Int = 100, revision: Int = 1, evidence: String = "synthetic-limit-fixture") -> ResponsesKnowledgeCapability {
        .init(limits: .init(provider: profile.configuration, providerRevision: revision,
            maximumInputTokens: input, maximumOutputTokens: 20, window: .shared(totalTokens: 120), evidenceID: evidence),
              protocolEvidenceID: "synthetic-protocol-fixture")
    }
    func register() throws -> StoredResponsesCapability {
        try db.registerResponsesCapability(id: UUID().uuidString, capability: capability(), expectedActiveID: nil)
    }
    func reserve(_ capabilityID: String, id: String = UUID().uuidString) throws -> AIBundleAttempt {
        try db.reserveResponsesAIBundle(id: id, episodeID: 1, provenance: provenance, capabilityID: capabilityID, confirmed: true)
    }
    func envelope(_ summary: String = "synthetic") throws -> KnowledgeBundleEnvelope {
        try .init(data: JSONSerialization.data(withJSONObject: ["summary": summary, "takeaways": [], "outline": [],
            "mindmap": [:], "keywords": [], "highlights": [], "qa": [], "coverage": []]))
    }
    func request() throws -> KnowledgeStageRequest {
        try .init(profile: profile, prompt: .init(promptID: "fixture", version: "v1", system: "Return JSON", user: "Synthetic source"),
                  maximumOutputTokens: 20, maximumRequestBytes: 100_000)
    }
}

final class KnowledgeCapabilityRepositoryTests: XCTestCase {
    func testRegistrationReopensAndIsIdempotentButNotMutable() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let record = try f.register()
        XCTAssertEqual(try f.db.registerResponsesCapability(id: record.id, capability: f.capability(), expectedActiveID: nil), record)
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        XCTAssertEqual(try reopened.requireActiveResponsesCapability(id: record.id), record)
        XCTAssertThrowsError(try reopened.registerResponsesCapability(id: record.id, capability: f.capability(input: 90), expectedActiveID: record.id))
        XCTAssertThrowsError(try reopened.registerResponsesCapability(id: UUID().uuidString, capability: f.capability(), expectedActiveID: nil))
        XCTAssertThrowsError(try reopened.execute("UPDATE llm_response_capabilities SET capability_json='{}' WHERE id=?", [record.id]))
        let stored = try reopened.query("SELECT * FROM llm_response_capabilities").description
        XCTAssertFalse(stored.contains("fixture-key-never-persisted"))
        XCTAssertFalse(stored.contains("Synthetic source"))
    }

    func testInvalidOrStaleEvidenceCannotBeRegistered() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        for capability in [f.capability(input: 0), f.capability(revision: 2), f.capability(evidence: " "),
                           f.capability(evidence: String(repeating: "x", count: 513))] {
            XCTAssertThrowsError(try f.db.registerResponsesCapability(id: UUID().uuidString, capability: capability, expectedActiveID: nil))
        }
        XCTAssertThrowsError(try f.db.registerResponsesCapability(id: "invalid", capability: f.capability(), expectedActiveID: nil))
        XCTAssertTrue(try f.db.query("SELECT * FROM llm_response_capabilities").isEmpty)
    }

    func testConfirmedReservationAndBindingAreAtomicAndCannotBeRebound() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let record = try f.register(), id = UUID().uuidString
        let generationBefore = try f.db.aiGeneration(episodeID: 1)
        XCTAssertThrowsError(try f.db.reserveResponsesAIBundle(id: id, episodeID: 1, provenance: f.provenance,
            capabilityID: record.id, confirmed: false))
        XCTAssertTrue(try f.db.query("SELECT * FROM ai_bundle_attempts").isEmpty)
        try f.db.execute("CREATE TRIGGER fail_binding BEFORE INSERT ON ai_response_capability_bindings BEGIN SELECT RAISE(ABORT,'fixture'); END")
        XCTAssertThrowsError(try f.reserve(record.id, id: id))
        XCTAssertEqual(try f.db.aiGeneration(episodeID: 1), generationBefore)
        XCTAssertTrue(try f.db.query("SELECT * FROM ai_bundle_attempts").isEmpty)
        try f.db.execute("DROP TRIGGER fail_binding")
        let attempt = try f.reserve(record.id, id: id)
        XCTAssertEqual(try f.reserve(record.id, id: id), attempt)
        XCTAssertEqual(try f.db.requireResponsesAIBundle(attempt), record)
        XCTAssertThrowsError(try f.db.execute("UPDATE ai_response_capability_bindings SET capability_id=? WHERE attempt_id=?", [record.id,id]))
        XCTAssertThrowsError(try f.reserve(UUID().uuidString, id: id))
        XCTAssertEqual(try f.db.query("SELECT count(*) FROM ai_response_capability_bindings"), [["1"]])
    }

    func testReplacementCancelsPendingAndCannotReviveOldAttemptOrErasePublishedBundle() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let first = try f.register(), complete = try f.reserve(first.id)
        try f.db.stageAIBundle(id: complete.id, envelope: f.envelope("old")); try f.db.publishAIBundle(id: complete.id)
        let old = try f.db.currentAIBundle(episodeID: 1)
        let completedReplay = try f.reserve(first.id, id: complete.id)
        XCTAssertEqual(completedReplay.status, "COMPLETED")
        XCTAssertEqual(completedReplay.generation, complete.generation)
        XCTAssertEqual(try f.db.aiGeneration(episodeID: 1), complete.generation)
        XCTAssertThrowsError(try f.db.requireResponsesAIBundle(completedReplay))
        let pending = try f.reserve(first.id)
        try f.db.stageAIBundle(id: pending.id, envelope: f.envelope("pending"))
        let second = try f.db.registerResponsesCapability(id: UUID().uuidString, capability: f.capability(input: 90), expectedActiveID: first.id)
        XCTAssertEqual(try f.db.aiBundleAttempt(id: pending.id)?.status, "CANCELLED")
        XCTAssertEqual(try f.db.query("SELECT staged_json FROM ai_bundle_attempts WHERE id=?", [pending.id]), [[nil]])
        XCTAssertThrowsError(try f.db.publishAIBundle(id: pending.id))
        XCTAssertEqual(try f.db.currentAIBundle(episodeID: 1), old)
        XCTAssertThrowsError(try f.db.registerResponsesCapability(id: first.id, capability: f.capability(), expectedActiveID: second.id))
        XCTAssertThrowsError(try f.db.execute("UPDATE llm_response_capabilities SET status='ACTIVE' WHERE id=?", [first.id]))
        XCTAssertThrowsError(try f.reserve(second.id, id: pending.id))
        let fresh = try f.reserve(second.id)
        XCTAssertEqual(try f.db.requireResponsesAIBundle(fresh), second)
        XCTAssertThrowsError(try f.db.requireResponsesAIBundle(pending))
    }

    func testRegistrationFailureRollsBackRevocationAndStagedData() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let first = try f.register(), attempt = try f.reserve(first.id), envelope = try f.envelope()
        try f.db.stageAIBundle(id: attempt.id, envelope: envelope)
        try f.db.execute("CREATE TRIGGER fail_registration BEFORE INSERT ON llm_response_capabilities BEGIN SELECT RAISE(ABORT,'fixture'); END")
        XCTAssertThrowsError(try f.db.registerResponsesCapability(id: UUID().uuidString, capability: f.capability(input: 90), expectedActiveID: first.id))
        XCTAssertEqual(try f.db.requireResponsesAIBundle(attempt), first)
        XCTAssertEqual(try f.db.query("SELECT staged_json FROM ai_bundle_attempts WHERE id=?", [attempt.id]), [[envelope.json]])
        try f.db.publishAIBundle(id: attempt.id)
        XCTAssertEqual(try f.db.currentAIBundle(episodeID: 1)?.envelope, envelope)
    }

    func testAllProfileChangesAndDeletionRevokeBoundTasks() throws {
        let changes: [(String, String?)] = [("id", UUID().uuidString), ("revision", "2"), ("base_url", "https://changed.invalid/v1"),
            ("model", "changed"), ("name", "Renamed"), ("enabled", "0"), ("secret_account", nil),
            ("secret_account", "rotated-ref"), ("provider", "changed"), ("scope", "asr"), ("delete", nil)]
        for (field, value) in changes {
            let f = try CapabilityFixture(); defer { f.clean() }
            let record = try f.register(), attempt = try f.reserve(record.id)
            try f.db.stageAIBundle(id: attempt.id, envelope: f.envelope())
            if field == "delete" { try f.db.execute("DELETE FROM provider_profiles WHERE id=?", [f.profile.configuration.id]) }
            else { try f.db.execute("UPDATE provider_profiles SET \(field)=? WHERE id=?", [value,f.profile.configuration.id]) }
            XCTAssertEqual(try f.db.responsesCapability(id: record.id)?.status, "REVOKED", field)
            XCTAssertEqual(try f.db.aiBundleAttempt(id: attempt.id)?.status, "CANCELLED", field)
            XCTAssertThrowsError(try f.db.publishAIBundle(id: attempt.id), field)
            XCTAssertThrowsError(try f.db.requireResponsesAIBundle(attempt), field)
            XCTAssertEqual(try f.db.query("SELECT staged_json FROM ai_bundle_attempts WHERE id=?", [attempt.id]), [[nil]], field)
        }
    }

    func testLegacyAttemptCannotAcquireCapabilityAfterItsConfirmation() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let record = try f.register()
        let legacy = try f.db.reserveAIBundle(id: UUID().uuidString, episodeID: 1, provenance: f.provenance, confirmed: true)
        XCTAssertThrowsError(try f.reserve(record.id, id: legacy.id))
        XCTAssertThrowsError(try f.db.requireResponsesAIBundle(legacy))
        XCTAssertTrue(try f.db.query("SELECT * FROM ai_response_capability_bindings").isEmpty)
        // Existing local storage mechanics remain compatible; no network factory can use this task.
        try f.db.stageAIBundle(id: legacy.id, envelope: f.envelope()); try f.db.publishAIBundle(id: legacy.id)
        XCTAssertNotNil(try f.db.currentAIBundle(episodeID: 1))
    }

    func testSchemaNineteenMigrationRetainsCompletedAndPendingAI() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let complete = try f.db.reserveAIBundle(id: UUID().uuidString, episodeID: 1, provenance: f.provenance, confirmed: true)
        try f.db.stageAIBundle(id: complete.id, envelope: f.envelope("old")); try f.db.publishAIBundle(id: complete.id)
        let old = try f.db.currentAIBundle(episodeID: 1)
        let pending = try f.db.reserveAIBundle(id: UUID().uuidString, episodeID: 1, provenance: f.provenance, confirmed: true)
        let envelope = try f.envelope("pending"); try f.db.stageAIBundle(id: pending.id, envelope: envelope)
        try removeKnowledgeCapabilitiesForLegacyFixture(f.db); try f.db.execute("PRAGMA user_version=19")
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        XCTAssertEqual(try reopened.currentAIBundle(episodeID: 1), old)
        XCTAssertEqual(try reopened.aiBundleAttempt(id: pending.id), pending)
        XCTAssertEqual(try reopened.query("SELECT staged_json FROM ai_bundle_attempts WHERE id=?", [pending.id]), [[envelope.json]])
        XCTAssertTrue(try reopened.query("SELECT * FROM ai_response_capability_bindings").isEmpty)
        XCTAssertEqual(try reopened.query("PRAGMA foreign_key_check"), [])
    }
}
