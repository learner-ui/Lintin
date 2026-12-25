import Foundation
import XCTest
@testable import LintinCore

/// Counts below are synthetic adapter receipts, NOT a tokenizer or live-provider claim.
final class KnowledgeStageExecutorTests: XCTestCase {
    func testGatewayEnvelopeSharesTheHTTPRetryBudgetAndIsAKnownFailure() async throws {
        let request = try request()
        for rejection: OpenAIErrorEnvelope in [.server, .authentication, .quota, .rateLimited, .request, .unknown] {
            let port = Port(meter: { self.measurement($0) }, produce: { _ in throw rejection })
            let executor = KnowledgeStageExecutor(port: port, maximumResponseBytes: 100_000,
                requireCurrentAuthority: { _ in }, transientRetryDelayNanoseconds: 0)
            await fails(.providerRejected(rejection)) { _ = try await executor.run(request) { $0 } }
            XCTAssertEqual(port.generated.count, rejection == .server ? 2 : 1)
            XCTAssertEqual(KnowledgeStageError.providerRejected(rejection).safeCode, rejection.safeCode)
        }
        var calls = 0
        let port = Port(meter: { self.measurement($0) }, produce: { _ in
            calls += 1
            if calls == 1 { throw ProviderTransportError.http(500) }
            throw OpenAIErrorEnvelope.server
        })
        let executor = KnowledgeStageExecutor(port: port, maximumResponseBytes: 100_000,
            requireCurrentAuthority: { _ in }, transientRetryDelayNanoseconds: 0)
        await fails(.providerRejected(.server)) { _ = try await executor.run(request) { $0 } }
        XCTAssertEqual(calls, 2, "HTTP500 then HTTP200/error cannot reset the retry budget")
    }

    func testTransientHTTPRecoveryIsBoundedAndKeepsRequestIdentity() async throws {
        let request = try request()
        for status in [500, 502, 503, 504] {
            var count = 0
            let port = Port(meter: { self.measurement($0) }, produce: { _ in
                count += 1
                if count == 1 { throw ProviderTransportError.http(status) }
                return Data("{}".utf8)
            })
            let executor = KnowledgeStageExecutor(port: port, maximumResponseBytes: 100_000,
                requireCurrentAuthority: { _ in }, transientRetryDelayNanoseconds: 0)
            _ = try await executor.run(request) { $0 }
            XCTAssertEqual(port.generated, [request.fingerprint, request.fingerprint])
        }
        for status in [401, 403, 429, 500] {
            let port = Port(meter: { self.measurement($0) }, produce: { _ in throw ProviderTransportError.http(status) })
            let executor = KnowledgeStageExecutor(port: port, maximumResponseBytes: 100_000,
                requireCurrentAuthority: { _ in }, transientRetryDelayNanoseconds: 0)
            await fails(.httpStatus(status)) { _ = try await executor.run(request) { $0 } }
            XCTAssertEqual(port.generated.count, status == 500 ? 2 : 1)
        }
    }

    func testTransientRecoveryRechecksAuthorityAndNeverRetriesTimeout() async throws {
        let request = try request()
        var revoked = false
        let port = Port(meter: { self.measurement($0) }, produce: { _ in revoked = true; throw ProviderTransportError.http(503) })
        let executor = KnowledgeStageExecutor(port: port, maximumResponseBytes: 100_000, requireCurrentAuthority: { _ in
            if revoked { throw KnowledgeStageError.authorityRejected }
        }, transientRetryDelayNanoseconds: 0)
        await fails(.authorityRejected) { _ = try await executor.run(request) { $0 } }
        XCTAssertEqual(port.generated.count, 1)
        let timeout = Port(meter: { self.measurement($0) }, produce: { _ in throw URLError(.timedOut) })
        let timeoutExecutor = KnowledgeStageExecutor(port: timeout, maximumResponseBytes: 100_000, requireCurrentAuthority: { _ in })
        await fails(.generationFailed) { _ = try await timeoutExecutor.run(request) { $0 } }
        XCTAssertEqual(timeout.generated.count, 1)
    }

    func testReceivedMalformedJSONIsCorrectableNotAnUnknownSubmission() async throws {
        let request = try request()
        let port = Port(meter: { self.measurement($0) }, produce: { _ in throw ModelJSONObject.Failure.missing })
        let executor = KnowledgeStageExecutor(port: port, maximumResponseBytes: 100_000, requireCurrentAuthority: { _ in })
        await fails(.invalidOutput) { _ = try await executor.run(request) { $0 } }
    }

    func testTimeoutAndConnectionLossKeepDistinctDiagnosticsWithoutAutomaticResubmission() async throws {
        let request = try request()
        for (error, expected) in [(ProviderTransportError.timedOut, KnowledgeStageError.requestTimedOut),
                                  (ProviderTransportError.connectionLost, .connectionLost)] {
            let port = Port(meter: { self.measurement($0) }, produce: { _ in throw error })
            let executor = KnowledgeStageExecutor(port: port, maximumResponseBytes: 100_000, requireCurrentAuthority: { _ in })
            await fails(expected) { _ = try await executor.run(request) { $0 } }
            XCTAssertEqual(port.generated.count, 1)
        }
    }

    func testKnownHTTPAndEmptyAnswersRemainSafeActionableFailures() async throws {
        let request = try request()
        for (error, expected) in [(ProviderTransportError.http(401) as Error, KnowledgeStageError.httpStatus(401)),
                                  (OpenAICompatibleError.emptyContent as Error, .emptyResponse)] {
            let port = Port(meter: { self.measurement($0) }, produce: { _ in throw error })
            let executor = KnowledgeStageExecutor(port: port, maximumResponseBytes: 100_000, requireCurrentAuthority: { _ in })
            await fails(expected) { _ = try await executor.run(request) { $0 } }
        }
    }

    private func profile(revision: Int = 1, model: String = "offline-budget-fixture",
                         baseURL: String = "https://example.invalid/v1") -> ProviderProfile {
        .init(configuration: .init(id: "B9261A08-EF31-4B90-B775-62F08BFD0C6D", scope: .llm,
            provider: .openAICompatible, name: "Offline only", baseURL: baseURL, model: model, enabled: true),
            revision: revision, hasCredential: true)
    }

    private func request(profile: ProviderProfile? = nil, system: String = "完整system",
                         user: String = "原文 é 👩🏽‍💻", version: String = "fixture-v1",
                         output: Int = 20, bytes: Int = 1_000_000) throws -> KnowledgeStageRequest {
        try .init(profile: profile ?? self.profile(), prompt: .init(promptID: "episode.knowledge.map",
            version: version, system: system, user: user), maximumOutputTokens: output, maximumRequestBytes: bytes)
    }

    private func measurement(_ request: KnowledgeStageRequest, input: Int = 80, maxInput: Int = 100,
                             maxOutput: Int = 20, window: KnowledgeModelLimits.Window = .shared(totalTokens: 100),
                             method: KnowledgeTokenMeasurement.Method = .providerCount,
                             fingerprint: String? = nil, evidence: String = "fixture-capability-v1",
                             counter: String = "fixture-count-v1", profile: ProviderProfile? = nil) -> KnowledgeTokenMeasurement {
        .init(requestFingerprint: fingerprint ?? request.fingerprint, inputTokens: input, method: method,
            counterVersion: counter, limits: .init(provider: profile?.configuration ?? request.provider,
                providerRevision: profile?.revision ?? request.providerRevision, maximumInputTokens: maxInput,
                maximumOutputTokens: maxOutput, window: window, evidenceID: evidence))
    }

    private final class Port: KnowledgeStagePort {
        var measured: [String] = [], generated: [String] = []
        var meter: (KnowledgeStageRequest) async throws -> KnowledgeTokenMeasurement
        var produce: (KnowledgeStageRequest) async throws -> Data
        init(meter: @escaping (KnowledgeStageRequest) async throws -> KnowledgeTokenMeasurement,
             produce: @escaping (KnowledgeStageRequest) async throws -> Data) {
            self.meter = meter; self.produce = produce
        }
        func measure(_ request: KnowledgeStageRequest) async throws -> KnowledgeTokenMeasurement {
            measured.append(request.fingerprint)
            return try await meter(request)
        }
        func generate(_ request: KnowledgeStageRequest) async throws -> Data {
            generated.append(request.fingerprint)
            return try await produce(request)
        }
    }

    private func validData() throws -> Data {
        try JSONSerialization.data(withJSONObject: ["summary": "synthetic", "takeaways": [], "outline": [],
            "mindmap": [:], "keywords": [], "highlights": [], "qa": [], "coverage": []])
    }

    private func fails(_ expected: KnowledgeStageError, _ body: () async throws -> Void,
                       file: StaticString = #filePath, line: UInt = #line) async {
        do { try await body(); XCTFail("Expected rejection", file: file, line: line) }
        catch { XCTAssertEqual(error as? KnowledgeStageError, expected, file: file, line: line) }
    }

    func testCompleteRequestFingerprintChangesWithEveryRelevantInput() throws {
        let original = try request()
        XCTAssertEqual(original.fingerprint, try request().fingerprint)
        let changed = try [request(system: "changed"), request(user: "changed"), request(version: "v2"),
            request(output: 21), request(profile: profile(revision: 2)), request(profile: profile(model: "other")),
            request(profile: profile(baseURL: "https://example.invalid/other")),
            request(user: "原文 é 👩🏽‍💻")]
        for item in changed {
            XCTAssertNotEqual(item.fingerprint, original.fingerprint)
            XCTAssertThrowsError(try KnowledgeContextBudget.validate(measurement(original), for: item)) {
                XCTAssertEqual($0 as? KnowledgeStageError, .mismatchedMeasurement)
            }
        }
        XCTAssertFalse(original.fingerprint.contains("原文"))
    }

    func testExactLimitsIndependentWindowsAndOverflowSafety() throws {
        let r = try request()
        try KnowledgeContextBudget.validate(measurement(r), for: r)
        try KnowledgeContextBudget.validate(measurement(r, input: 100, window: .separateInputOutput), for: r)
        let rejected: [(KnowledgeTokenMeasurement, KnowledgeStageError)] = [
            (measurement(r, input: 101), .inputLimit), (measurement(r, maxOutput: 19), .outputLimit),
            (measurement(r, input: 81), .contextLimit), (measurement(r, input: -1), .unavailableBudget),
            (measurement(r, maxInput: 0), .unavailableBudget), (measurement(r, maxOutput: 0), .unavailableBudget),
            (measurement(r, method: .estimate), .unavailableBudget), (measurement(r, evidence: ""), .unavailableBudget),
            (measurement(r, counter: ""), .unavailableBudget),
            (measurement(r, window: .shared(totalTokens: 0)), .unavailableBudget),
            (measurement(r, profile: profile(revision: 2)), .mismatchedMeasurement),
            (measurement(r, input: Int.max, maxInput: Int.max, window: .shared(totalTokens: Int.max)), .contextLimit)
        ]
        for (value, expected) in rejected {
            XCTAssertThrowsError(try KnowledgeContextBudget.validate(value, for: r)) {
                XCTAssertEqual($0 as? KnowledgeStageError, expected)
            }
        }
        try KnowledgeContextBudget.validate(measurement(r, method: .verifiedTokenizer), for: r)
        XCTAssertThrowsError(try request(output: 0))
        XCTAssertThrowsError(try request(bytes: 1))
        let p = profile()
        XCTAssertThrowsError(try request(profile: .init(configuration: p.configuration, revision: 1, hasCredential: false)))
        XCTAssertThrowsError(try request(profile: profile(revision: 0)))
    }

    func testExecutorMetersWholePromptAndValidatesRealProductionPlan() async throws {
        let definition = try ProductionPromptCatalog.bundled().prompt("episode.knowledge.spine.plan")
        let url = try XCTUnwrap(Bundle.module.url(forResource: "KnowledgeChunkParity", withExtension: "json"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let cases = try XCTUnwrap(fixture["cases"] as? [[String: Any]])
        let sample = try XCTUnwrap(cases.first { row in
            guard row["operation"] as? String == "plan", row["error"] is NSNull,
                  let args = row["arguments"] as? [String: Any], let plan = args["plan"] as? [String: Any] else { return false }
            return plan["editorial_profile"] != nil
        })
        let args = try XCTUnwrap(sample["arguments"] as? [String: Any])
        let plan = try XCTUnwrap(args["plan"]), segments = try XCTUnwrap(args["segments"] as? [Any])
        let values = Dictionary(uniqueKeysWithValues: definition.requiredFields.map { ($0, "fixture only") })
        let rendered = try definition.render(values)
        let r = try KnowledgeStageRequest(profile: profile(), prompt: rendered, maximumOutputTokens: 20, maximumRequestBytes: 1_000_000)
        var order: [String] = []
        let port = Port(meter: { request in
            order.append("measure")
            XCTAssertEqual(request.prompt, rendered)
            return self.measurement(request)
        }, produce: { request in
            order.append("generate")
            XCTAssertEqual(request.fingerprint, r.fingerprint)
            return try JSONSerialization.data(withJSONObject: plan)
        })
        let executor = KnowledgeStageExecutor(port: port, maximumResponseBytes: 100_000, requireCurrentAuthority: { _ in order.append("authority") })
        let result = try await executor.run(r) {
            try KnowledgeSpinePlan.validate($0, segmentCount: segments.count, planDefinition: definition)
        }
        XCTAssertFalse(result.chapters.isEmpty)
        XCTAssertNotNil(result.editorialProfile)
        XCTAssertEqual(order, ["authority", "measure", "authority", "generate", "authority"])
        XCTAssertEqual(port.measured, [r.fingerprint]); XCTAssertEqual(port.generated, [r.fingerprint])
    }

    func testBudgetRejectionsNeverGenerateAndDoNotRetry() async throws {
        let r = try request()
        for (m, expected) in [(measurement(r, input: 101), KnowledgeStageError.inputLimit),
                               (measurement(r, method: .estimate), .unavailableBudget),
                               (measurement(r, fingerprint: "other"), .mismatchedMeasurement)] {
            let port = Port(meter: { _ in m }, produce: { _ in XCTFail("Must not generate"); return Data() })
            let executor = KnowledgeStageExecutor(port: port, maximumResponseBytes: 10, requireCurrentAuthority: { _ in })
            await fails(expected) { _ = try await executor.run(r, validate: KnowledgeOutputShape.validate) }
            XCTAssertEqual(port.measured.count, 1); XCTAssertTrue(port.generated.isEmpty)
        }
    }

    func testAuthorityRevocationBeforeMeterBeforeSendAndAfterReply() async throws {
        let r = try request()
        for revokeAt in 1...3 {
            var checks = 0, validations = 0
            let port = Port(meter: { self.measurement($0) }, produce: { _ in try self.validData() })
            let executor = KnowledgeStageExecutor(port: port, maximumResponseBytes: 100_000, requireCurrentAuthority: { _ in
                checks += 1
                if checks == revokeAt { throw AIContentError.staleAttempt }
            })
            await fails(.authorityRejected) {
                _ = try await executor.run(r) { value in validations += 1; return try KnowledgeOutputShape.validate(value) }
            }
            XCTAssertEqual(port.measured.count, revokeAt == 1 ? 0 : 1)
            XCTAssertEqual(port.generated.count, revokeAt == 3 ? 1 : 0)
            XCTAssertEqual(validations, 0)
        }
    }

    func testProviderErrorsAreRedactedAndNeverRetried() async throws {
        let r = try request(), secretError = NSError(domain: "fixture-reflected-secret-and-transcript", code: 1)
        for failingMeter in [true, false] {
            let port = Port(meter: { request in
                if failingMeter { throw secretError }; return self.measurement(request)
            }, produce: { _ in throw secretError })
            let executor = KnowledgeStageExecutor(port: port, maximumResponseBytes: 100, requireCurrentAuthority: { _ in })
            await fails(failingMeter ? .measurementFailed : .generationFailed) {
                _ = try await executor.run(r, validate: KnowledgeOutputShape.validate)
            }
            XCTAssertEqual(port.measured.count, 1); XCTAssertEqual(port.generated.count, failingMeter ? 0 : 1)
        }
    }

    func testMalformedOversizeAndSchemaFailuresCannotReturnPartialOutput() async throws {
        let r = try request()
        for (data, expected) in [(Data(), KnowledgeStageError.responseTooLarge),
                                  (Data(repeating: 65, count: 101), .responseTooLarge),
                                  (Data("not-json".utf8), .invalidOutput),
                                  (Data("{\"summary\":\"partial\"}".utf8), .invalidOutput)] {
            let port = Port(meter: { self.measurement($0) }, produce: { _ in data })
            let executor = KnowledgeStageExecutor(port: port, maximumResponseBytes: 100, requireCurrentAuthority: { _ in })
            await fails(expected) { _ = try await executor.run(r, validate: KnowledgeOutputShape.validate) }
            XCTAssertEqual(port.generated.count, 1)
        }
    }

    func testCancellationAroundEveryExternalBoundaryRejectsLateResults() async throws {
        let r = try request()
        for cancelAt in ["authority", "measure", "generate"] {
            var validations = 0
            let port = Port(meter: { request in
                if cancelAt == "measure" { withUnsafeCurrentTask { $0?.cancel() } }
                return self.measurement(request)
            }, produce: { _ in
                if cancelAt == "generate" { withUnsafeCurrentTask { $0?.cancel() } }
                return try self.validData()
            })
            let executor = KnowledgeStageExecutor(port: port, maximumResponseBytes: 100_000, requireCurrentAuthority: { _ in
                if cancelAt == "authority" { withUnsafeCurrentTask { $0?.cancel() } }
            })
            let task = Task {
                _ = try await executor.run(r) { value in validations += 1; return try KnowledgeOutputShape.validate(value) }
            }
            do { try await task.value; XCTFail("Cancelled task returned success") }
            catch { XCTAssertTrue(error is CancellationError) }
            XCTAssertEqual(validations, 0)
            XCTAssertEqual(port.generated.count, cancelAt == "generate" ? 1 : 0)
        }
    }
    func testAuthorizedExecutorRejectsDeletionDuringMeasurementOnSharedWriter() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("db.sqlite")
        let writer = try NativeDatabaseWriter(url: url), db = try LibraryDatabase(url: url, writer: writer)
        try db.saveFeed(feedURL: "https://example.invalid/feed", title: "Offline", episodes: [
            .init(guid: "fixture", title: "Source", audioURL: "https://example.invalid/audio.mp3")
        ], refreshedAt: 1)
        let asr = ProviderConfiguration(id: UUID().uuidString, scope: .asr, provider: .assemblyAI,
            name: "Offline", baseURL: "https://example.invalid/v2", model: "fixture", enabled: true)
        try db.writeProvider(asr, account: "fixture-asr-reference", revision: 1)
        let asrID = UUID().uuidString
        _ = try db.reserveASR(id: asrID, episodeID: 1, provider: asr, providerRevision: 1, confirmed: true)
        _ = try db.beginASRSubmission(id: asrID)
        _ = try db.publishASRTranscript(id: asrID, result: .init(rawResponse: Data("{}".utf8),
            spans: [.init(start: 0, end: 2, text: "Synthetic evidence", speaker: nil)], language: "en"))
        let p = profile()
        try db.writeProvider(p.configuration, account: "fixture-llm-reference", revision: 1)
        let provenance = AIBundleProvenance(providerID: p.configuration.id, model: p.configuration.model,
            promptVersion: "fixture-v1", inputSHA256: String(repeating: "a", count: 64))
        let attempt = try db.reserveAIBundle(id: UUID().uuidString, episodeID: 1, provenance: provenance, confirmed: true)
        let r = try request(profile: p)
        let port = Port(meter: { request in
            // Simulates a real user deletion while the counter is awaiting a response.
            try db.deleteAIContent(episodeID: 1, expectedGeneration: attempt.generation, confirmed: true)
            return self.measurement(request)
        }, produce: { _ in XCTFail("Revoked generation must not be sent"); return Data() })
        let executor = try KnowledgeStageExecutor.authorized(port: port, maximumResponseBytes: 100_000,
            writer: writer, attempt: attempt, profile: p)
        await fails(.authorityRejected) { _ = try await executor.run(r, validate: KnowledgeOutputShape.validate) }
        XCTAssertEqual(port.measured.count, 1); XCTAssertTrue(port.generated.isEmpty)
        XCTAssertNil(try db.currentAIBundle(episodeID: 1))
        XCTAssertNotNil(try db.transcript(episodeID: 1))
    }

}
