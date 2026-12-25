import Foundation
import XCTest
@testable import LintinCore

/// Synthetic transport only; no network, system Keychain, real text or paid requests.
final class KnowledgeCapabilityExecutionTests: XCTestCase {
    private actor Transport: ProviderHTTPTransport {
        private let database: LibraryDatabase
        private let capabilityID: String
        private let revokeAt: Int?
        private let output: Data
        private(set) var paths: [String] = []
        init(writer: NativeDatabaseWriter, capabilityID: String, output: Data, revokeAt: Int? = nil) throws {
            database = try LibraryDatabase(url: writer.url, writer: writer)
            self.capabilityID = capabilityID; self.output = output; self.revokeAt = revokeAt
        }
        func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
            paths.append(try XCTUnwrap(request.url?.path))
            // Change durable authority while the transport owns the outstanding request,
            // before delivering its otherwise valid late response to the executor.
            if paths.count == revokeAt { try database.revokeResponsesCapability(id: capabilityID) }
            if request.url?.path.hasSuffix("/input_tokens") == true {
                return .init(data: Data("{\"object\":\"response.input_tokens\",\"input_tokens\":80}".utf8), status: 200)
            }
            let envelope: [String: Any] = ["id": "resp_fixture", "object": "response", "status": "completed",
                "error": NSNull(), "incomplete_details": NSNull(), "output": [
                    ["id": "msg_fixture", "type": "message", "role": "assistant", "status": "completed",
                     "content": [["type": "output_text", "text": String(decoding: output, as: UTF8.self)]]]
                ]]
            return .init(data: try JSONSerialization.data(withJSONObject: envelope), status: 200)
        }
    }
    private func transport(_ f: CapabilityFixture, _ record: StoredResponsesCapability,
                           revokeAt: Int? = nil) throws -> Transport {
        try .init(writer: f.writer, capabilityID: record.id, output: Data(f.envelope().json.utf8), revokeAt: revokeAt)
    }
    private func run(_ executor: KnowledgeStageExecutor, _ f: CapabilityFixture) async throws -> KnowledgeBundleEnvelope {
        try await executor.run(f.request()) { object in
            try KnowledgeBundleEnvelope(data: JSONSerialization.data(withJSONObject: object))
        }
    }

    func testReopenedBindingDrivesCountGenerationAndPublication() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let record = try f.register(), attempt = try f.reserve(record.id)
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        let restored = try XCTUnwrap(reopened.aiBundleAttempt(id: attempt.id))
        let wire = try transport(f, record)
        let executor = try await KnowledgeStageExecutor.responses(writer: f.writer, settings: f.settings,
            attempt: restored, maximumResponseBytes: 100_000, transport: wire)
        let before = await wire.paths; XCTAssertTrue(before.isEmpty)
        let output = try await run(executor, f)
        try reopened.stageAIBundle(id: restored.id, envelope: output)
        try reopened.publishAIBundle(id: restored.id)
        XCTAssertEqual(try reopened.currentAIBundle(episodeID: 1)?.envelope, output)
        let actual = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(output.json.utf8)) as? NSDictionary)
        let expected = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(f.envelope().json.utf8)) as? NSDictionary)
        XCTAssertEqual(actual, expected)
        let paths = await wire.paths
        XCTAssertEqual(paths, ["/v1/responses/input_tokens", "/v1/responses"])
        XCTAssertEqual(try reopened.responsesCapability(id: record.id), record)
    }

    func testRevocationDuringCountPreventsGeneration() async throws {
        try await assertLateResponseRejected(revokeAt: 1)
    }

    func testRevocationDuringGenerationRejectsOtherwiseValidOutput() async throws {
        try await assertLateResponseRejected(revokeAt: 2)
    }

    private func assertLateResponseRejected(revokeAt: Int) async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let record = try f.register(), attempt = try f.reserve(record.id)
        let wire = try transport(f, record, revokeAt: revokeAt)
        let executor = try await KnowledgeStageExecutor.responses(writer: f.writer, settings: f.settings,
            attempt: attempt, maximumResponseBytes: 100_000, transport: wire)
        do { _ = try await run(executor, f); XCTFail("Revoked response accepted") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .authorityRejected) }
        let paths = await wire.paths; XCTAssertEqual(paths.count, revokeAt)
        XCTAssertEqual(try f.db.aiBundleAttempt(id: attempt.id)?.status, "CANCELLED")
        XCTAssertEqual(try f.db.query("SELECT staged_json FROM ai_bundle_attempts WHERE id=?", [attempt.id]), [[nil]])
        XCTAssertNil(try f.db.currentAIBundle(episodeID: 1))
        XCTAssertThrowsError(try f.db.stageAIBundle(id: attempt.id, envelope: f.envelope()))
        XCTAssertThrowsError(try f.db.publishAIBundle(id: attempt.id))
    }

    func testFactoryRejectsOtherWriterLegacyAndTerminalRequestsWithoutTransport() async throws {
        let f = try CapabilityFixture(), other = try CapabilityFixture()
        defer { f.clean(); other.clean() }
        let record = try f.register(), wire = try transport(f, record)
        let legacy = try f.db.reserveAIBundle(id: UUID().uuidString, episodeID: 1, provenance: f.provenance, confirmed: true)
        do {
            _ = try await KnowledgeStageExecutor.responses(writer: f.writer, settings: f.settings,
                attempt: legacy, maximumResponseBytes: 100_000, transport: wire)
            XCTFail("Legacy task acquired network capability")
        } catch { XCTAssertEqual(error as? KnowledgeCapabilityError, .unavailable) }
        try f.db.failAIBundle(id: legacy.id)
        let bound = try f.reserve(record.id)
        do {
            _ = try await KnowledgeStageExecutor.responses(writer: f.writer, settings: other.settings,
                attempt: bound, maximumResponseBytes: 100_000, transport: wire)
            XCTFail("Other writer accepted")
        } catch { XCTAssertEqual(error as? KnowledgeStageError, .invalidRequest) }
        try f.db.stageAIBundle(id: bound.id, envelope: f.envelope()); try f.db.publishAIBundle(id: bound.id)
        let terminal = try XCTUnwrap(f.db.aiBundleAttempt(id: bound.id))
        do {
            _ = try await KnowledgeStageExecutor.responses(writer: f.writer, settings: f.settings,
                attempt: terminal, maximumResponseBytes: 100_000, transport: wire)
            XCTFail("Completed request restarted")
        } catch { XCTAssertEqual(error as? AIContentError, .staleAttempt) }
        let paths = await wire.paths; XCTAssertTrue(paths.isEmpty)
    }

    func testSettingsCredentialRotationRevokesAlreadyConstructedExecutor() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let record = try f.register(), attempt = try f.reserve(record.id), wire = try transport(f, record)
        let executor = try await KnowledgeStageExecutor.responses(writer: f.writer, settings: f.settings,
            attempt: attempt, maximumResponseBytes: 100_000, transport: wire)
        _ = try await f.settings.save(f.profile.configuration, expectedRevision: 1, credential: .replace("rotated-fixture-key"))
        do { _ = try await run(executor, f); XCTFail("Rotated executor sent input") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .authorityRejected) }
        let paths = await wire.paths; XCTAssertTrue(paths.isEmpty)
        XCTAssertEqual(try f.db.responsesCapability(id: record.id)?.status, "REVOKED")
        XCTAssertEqual(try f.db.aiBundleAttempt(id: attempt.id)?.status, "CANCELLED")
        XCTAssertFalse(try f.db.query("SELECT * FROM llm_response_capabilities").description.contains("rotated-fixture-key"))
    }
}
