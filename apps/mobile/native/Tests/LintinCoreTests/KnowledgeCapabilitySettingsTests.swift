import Foundation
import XCTest
@testable import LintinCore

final class KnowledgeCapabilitySettingsTests: XCTestCase {
    private func input(_ f: CapabilityFixture, id: String = UUID().uuidString, input: Int = 100,
                       revision: Int = 1) throws -> KnowledgeCapabilitySettings {
        try JSONDecoder().decode(KnowledgeCapabilitySettings.self, from: JSONSerialization.data(withJSONObject: [
            "id": id, "providerID": f.profile.configuration.id, "providerRevision": revision,
            "maximumInputTokens": input, "maximumOutputTokens": 20, "sharedContextTokens": 120,
            "protocolEvidence": "synthetic-protocol-fixture", "limitEvidence": "synthetic-limit-fixture"
        ]))
    }

    func testLocalRegistrationReadReopenAndRevoke() async throws {
        let f = try CapabilityFixture(model: "gemini-fixture"); defer { f.clean() }
        let initial = try await f.settings.knowledgeCapability(providerID: f.profile.configuration.id, expectedRevision: 1)
        XCTAssertNil(initial)
        let input = try input(f)
        let saved = try await f.settings.saveKnowledgeCapability(input, expectedActiveID: nil, confirmed: true)
        XCTAssertEqual(saved, input)
        let repeated = try await f.settings.saveKnowledgeCapability(input, expectedActiveID: nil, confirmed: true)
        XCTAssertEqual(repeated, saved)
        let db = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        XCTAssertEqual(try db.activeResponsesCapability(providerID: input.providerID)?.id, saved.id)
        XCTAssertEqual(try db.knowledgeModelChoices().map(\.capabilityID), [saved.id])
        let attempt = try f.reserve(saved.id)
        try f.db.stageAIBundle(id: attempt.id, envelope: f.envelope()); try f.db.publishAIBundle(id: attempt.id)
        try await f.settings.removeKnowledgeCapability(providerID: input.providerID, expectedRevision: 1,
            capabilityID: saved.id, confirmed: true)
        XCTAssertTrue(try db.knowledgeModelChoices().isEmpty)
        XCTAssertNotNil(try db.currentAIBundle(episodeID: 1))
        let text = String(decoding: try JSONEncoder().encode(saved), as: UTF8.self)
        XCTAssertFalse(text.contains("fixture-key")); XCTAssertFalse(text.contains("Synthetic source"))
    }

    func testConfirmationRevisionAndLimitsAreRequired() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        for (input, confirmed) in [(try input(f), false), (try input(f, input: 0), true), (try input(f, revision: 2), true)] {
            do { _ = try await f.settings.saveKnowledgeCapability(input, expectedActiveID: nil, confirmed: confirmed); XCTFail("Invalid registration accepted") }
            catch { }
        }
        XCTAssertTrue(try f.db.query("SELECT id FROM llm_response_capabilities").isEmpty)
        XCTAssertTrue(try f.db.query("SELECT id FROM ai_bundle_attempts").isEmpty)
    }

    func testReplacementUsesCurrentIdentityAndProfileEditInvalidates() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let first = try await f.settings.saveKnowledgeCapability(input(f), expectedActiveID: nil, confirmed: true)
        let next = try input(f, input: 90)
        do { _ = try await f.settings.saveKnowledgeCapability(next, expectedActiveID: nil, confirmed: true); XCTFail("Stale editor replaced capability") } catch { }
        let replaced = try await f.settings.saveKnowledgeCapability(next, expectedActiveID: first.id, confirmed: true)
        XCTAssertEqual(replaced.id, next.id)
        do { try await f.settings.removeKnowledgeCapability(providerID: first.providerID, expectedRevision: 1,
                capabilityID: first.id, confirmed: true); XCTFail("Stale removal accepted") } catch { }
        _ = try await f.settings.save(f.profile.configuration, expectedRevision: 1, credential: .keep)
        let value = try await f.settings.knowledgeCapability(providerID: first.providerID, expectedRevision: 2)
        XCTAssertNil(value)
        XCTAssertEqual(try f.db.responsesCapability(id: replaced.id)?.status, "REVOKED")
    }
}
