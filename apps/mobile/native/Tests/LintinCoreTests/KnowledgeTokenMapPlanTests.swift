import Foundation
import XCTest
@testable import LintinCore

/// Synthetic count receipts exercise planning; these formulas are NOT real tokenizers.
final class KnowledgeTokenMapPlanTests: XCTestCase {
    private final class Port: KnowledgeStagePort {
        var requests: [KnowledgeStageRequest] = []
        let meter: (KnowledgeStageRequest) async throws -> KnowledgeTokenMeasurement
        init(_ meter: @escaping (KnowledgeStageRequest) async throws -> KnowledgeTokenMeasurement) { self.meter = meter }
        func measure(_ request: KnowledgeStageRequest) async throws -> KnowledgeTokenMeasurement {
            requests.append(request); return try await meter(request)
        }
        func generate(_ request: KnowledgeStageRequest) async throws -> Data {
            XCTFail("Planning must never generate"); throw KnowledgeStageError.generationFailed
        }
    }
    private var profile: ProviderProfile {
        .init(configuration: .init(id: "B9261A08-EF31-4B90-B775-62F08BFD0C6D", scope: .llm,
            provider: .openAICompatible, name: "Fixture", baseURL: "https://example.invalid/v1", model: "fixture", enabled: true),
              revision: 1, hasCredential: true)
    }
    private var bounds: KnowledgeTokenMapPlan.Limits {
        .init(maximumSourceBytes: 1_000_000, maximumChunks: 100, maximumMeasurements: 500)
    }
    private func sources(_ texts: [String]) -> [KnowledgeMapChunks.Piece] {
        texts.enumerated().map { .init(title: "章é", sectionOrder: $0.offset, paragraphIndex: 2,
            pieceIndex: 3, startSeconds: $0.offset * 10, text: $0.element) }
    }
    private func render(_ candidate: KnowledgeTokenMapPlan.Candidate, profile: ProviderProfile? = nil,
                        bytes: Int = 1_000_000) throws -> KnowledgeStageRequest {
        try .init(profile: profile ?? self.profile, prompt: .init(promptID: "episode.knowledge.map", version: "fixture-v1",
            system: "Synthetic JSON instructions", user: String(decoding: JSONSerialization.data(withJSONObject: candidate.payload,
                options: [.sortedKeys, .withoutEscapingSlashes]), as: UTF8.self)), maximumOutputTokens: 20, maximumRequestBytes: bytes)
    }
    private func payload(_ request: KnowledgeStageRequest) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(request.prompt.user.utf8)) as? [String: Any])
    }
    private func spanLength(_ request: KnowledgeStageRequest) throws -> Int {
        let spans = try XCTUnwrap(payload(request)["source_spans"] as? [[String: Int]])
        return spans.reduce(0) { $0 + $1["end_scalar"]! - $1["start_scalar"]! }
    }
    private func receipt(_ request: KnowledgeStageRequest, tokens: Int, limit: Int = 12,
                         method: KnowledgeTokenMeasurement.Method = .providerCount) -> KnowledgeTokenMeasurement {
        .init(requestFingerprint: request.fingerprint, inputTokens: tokens, method: method, counterVersion: "synthetic-v1",
            limits: .init(provider: request.provider, providerRevision: request.providerRevision, maximumInputTokens: limit,
                maximumOutputTokens: 20, window: .separateInputOutput, evidenceID: "synthetic-limit"))
    }
    private func executor(_ port: Port) -> KnowledgeStageExecutor {
        .init(port: port, maximumResponseBytes: 100_000, requireCurrentAuthority: { _ in /* Explicit synthetic authority. */ })
    }
    private func assertCoverage(_ plan: KnowledgeTokenMapPlan, _ original: [KnowledgeMapChunks.Piece],
                                file: StaticString = #filePath, line: UInt = #line) throws {
        var restored = Array(repeating: "", count: original.count)
        var offsets = Array(repeating: 0, count: original.count)
        for (index, admitted) in plan.chunks.enumerated() {
            XCTAssertEqual(admitted.candidate.count, plan.chunks.count, file: file, line: line)
            XCTAssertEqual(admitted.candidate.chunk.index, index + 1, file: file, line: line)
            try KnowledgeContextBudget.validate(admitted.measurement, for: admitted.request)
            for (span, piece) in zip(admitted.candidate.spans, admitted.candidate.chunk.pieces) {
                XCTAssertEqual(span.startScalar, offsets[span.sourceIndex], file: file, line: line)
                offsets[span.sourceIndex] = span.endScalar
                restored[span.sourceIndex] += piece.text
                let source = original[span.sourceIndex]
                XCTAssertEqual(piece.sectionOrder, source.sectionOrder, file: file, line: line)
                XCTAssertEqual(piece.paragraphIndex, source.paragraphIndex, file: file, line: line)
                XCTAssertEqual(piece.pieceIndex, source.pieceIndex, file: file, line: line)
                XCTAssertEqual(Data(piece.title.utf8), Data(source.title.utf8), file: file, line: line)
                XCTAssertEqual(piece.startSeconds as? Int, source.startSeconds as? Int, file: file, line: line)
            }
        }
        for (index, source) in original.enumerated() {
            XCTAssertEqual(Data(restored[index].utf8), Data(source.text.utf8), file: file, line: line)
            XCTAssertEqual(offsets[index], source.text.unicodeScalars.count, file: file, line: line)
        }
    }

    func testFinalChunkCountIsRemeasuredAndEveryUnicodeScalarIsPreserved() async throws {
        let original = sources(["中文é👩🏽‍💻x", "中文é👩🏽‍💻x", "\n空 白\t🙂\n", ""])
        let port = Port { request in
            let count = try self.payload(request)["chunk_count"] as! Int
            return self.receipt(request, tokens: try self.spanLength(request) + (count >= 3 ? 8 : 0))
        }
        let plan = try await KnowledgeTokenMapPlan.build(sources: original, limits: bounds, executor: executor(port), makeRequest: { try self.render($0) })
        XCTAssertGreaterThan(plan.chunks.count, 4)
        XCTAssertGreaterThan(plan.measurementCount, plan.chunks.count)
        XCTAssertEqual(plan.measurementCount, port.requests.count)
        try assertCoverage(plan, original)
        for chunk in plan.chunks {
            XCTAssertEqual(chunk.request.fingerprint, try render(chunk.candidate).fingerprint)
        }
    }

    func testExactFitAndNonmonotonicCountsAreAcceptedOnlyAfterMeasurement() async throws {
        for size in 1...32 {
            let original = sources([String(repeating: "é中🙂", count: size)])
            let port = Port { request in
                let length = try self.spanLength(request)
                // Deliberately nonmonotonic: a length of six is expensive, seven is cheap.
                return self.receipt(request, tokens: length == 6 ? 30 : length, limit: 12)
            }
            let plan = try await KnowledgeTokenMapPlan.build(sources: original, limits: bounds, executor: executor(port), makeRequest: { try self.render($0) })
            try assertCoverage(plan, original)
            if size == 3 { XCTAssertEqual(plan.chunks.count, 1); XCTAssertEqual(plan.chunks[0].measurement.inputTokens, 12) }
        }
    }

    func testResourceBoundsAndUnsplittableMetadataFailWithoutPartialPlan() async throws {
        let original = sources([String(repeating: "中", count: 20)])
        for limits in [KnowledgeTokenMapPlan.Limits(maximumSourceBytes: 1, maximumChunks: 100, maximumMeasurements: 100),
                       .init(maximumSourceBytes: 1_000_000, maximumChunks: 1, maximumMeasurements: 100),
                       .init(maximumSourceBytes: 1_000_000, maximumChunks: 100, maximumMeasurements: 1)] {
            let port = Port { self.receipt($0, tokens: 30) }
            do {
                _ = try await KnowledgeTokenMapPlan.build(sources: original, limits: limits, executor: executor(port), makeRequest: { try self.render($0) })
                XCTFail("Resource bound ignored")
            } catch { XCTAssertEqual(error as? KnowledgeTokenPlanError, .resourceLimit) }
            XCTAssertLessThanOrEqual(port.requests.count, 1)
        }
        for bytes in [1, 1_000_000] {
            let port = Port { self.receipt($0, tokens: 30) }
            do {
                _ = try await KnowledgeTokenMapPlan.build(sources: sources(["中"]), limits: bounds, executor: executor(port),
                    makeRequest: { try self.render($0, bytes: bytes) })
                XCTFail("Unsplittable source accepted")
            } catch { XCTAssertEqual(error as? KnowledgeTokenPlanError, .unsplittable) }
            XCTAssertEqual(port.requests.count, bytes == 1 ? 0 : 1)
        }
    }

    func testUnknownCountsAndProviderFailuresAreNotRetriedOrSplit() async throws {
        for failure in 0...2 {
            let port = Port { request in
                if failure == 0 { throw NSError(domain: "secret-reflected-source", code: 7) }
                if failure == 1 { return self.receipt(request, tokens: 1, method: .estimate) }
                return .init(requestFingerprint: "wrong", inputTokens: 1, method: .providerCount, counterVersion: "synthetic",
                             limits: self.receipt(request, tokens: 1).limits)
            }
            do {
                _ = try await KnowledgeTokenMapPlan.build(sources: sources(["source"]), limits: bounds, executor: executor(port), makeRequest: { try self.render($0) })
                XCTFail("Invalid count accepted")
            } catch {
                XCTAssertEqual(error as? KnowledgeStageError, [KnowledgeStageError.measurementFailed, .unavailableBudget, .mismatchedMeasurement][failure])
            }
            XCTAssertEqual(port.requests.count, 1)
        }
    }

    func testRevocationDuringOversizedCountPreventsFurtherExternalWork() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let record = try f.register(), attempt = try f.reserve(record.id)
        let port = Port { request in
            try f.db.revokeResponsesCapability(id: record.id)
            return .init(requestFingerprint: request.fingerprint, inputTokens: 101, method: .providerCount,
                counterVersion: "synthetic", limits: record.capability.limits)
        }
        let executor = try KnowledgeStageExecutor.authorized(port: port, maximumResponseBytes: 100_000,
            writer: f.writer, attempt: attempt, profile: f.profile)
        do {
            _ = try await KnowledgeTokenMapPlan.build(sources: sources(["more than one scalar"]), limits: bounds, executor: executor,
                makeRequest: { try self.render($0, profile: f.profile) })
            XCTFail("Revoked plan returned")
        } catch { XCTAssertEqual(error as? KnowledgeStageError, .authorityRejected) }
        XCTAssertEqual(port.requests.count, 1)
        XCTAssertEqual(try f.db.aiBundleAttempt(id: attempt.id)?.status, "CANCELLED")
    }

    func testCancellationDuringCountingStopsPlanning() async throws {
        let port = Port { request in
            withUnsafeCurrentTask { $0?.cancel() }
            return self.receipt(request, tokens: 30)
        }
        let task = Task {
            try await KnowledgeTokenMapPlan.build(sources: self.sources(["cancel me"]), limits: self.bounds,
                executor: self.executor(port), makeRequest: { try self.render($0) })
        }
        do { _ = try await task.value; XCTFail("Cancelled plan returned") }
        catch is CancellationError { }
        XCTAssertEqual(port.requests.count, 1)
    }

    func testPromptVersionAndCounterCapabilityCannotDriftAcrossChunks() async throws {
        for changePrompt in [true, false] {
            var calls = 0
            let port = Port { request in
                calls += 1
                return self.receipt(request, tokens: try self.spanLength(request), limit: !changePrompt && calls == 3 ? 13 : 12)
            }
            do {
                _ = try await KnowledgeTokenMapPlan.build(sources: sources(["abcdefgh", "ijklmnop"]), limits: bounds,
                    executor: executor(port)) { candidate in
                        let base = try self.render(candidate)
                        if changePrompt && candidate.chunk.index == 2 {
                            return try .init(profile: self.profile, prompt: .init(promptID: base.prompt.promptID, version: "changed",
                                system: base.prompt.system, user: base.prompt.user), maximumOutputTokens: 20, maximumRequestBytes: 1_000_000)
                        }
                        return base
                    }
                XCTFail("Drifting plan accepted")
            } catch {
                if changePrompt { XCTAssertEqual(error as? KnowledgeTokenPlanError, .inconsistentRequest) }
                else { XCTAssertEqual(error as? KnowledgeStageError, .mismatchedMeasurement) }
            }
            XCTAssertEqual(calls, changePrompt ? 2 : 3)
        }
    }

    func testOutputLimitIsNotTreatedAsSplittableInput() async throws {
        let port = Port { request in
            .init(requestFingerprint: request.fingerprint, inputTokens: 1, method: .providerCount, counterVersion: "synthetic",
                limits: .init(provider: request.provider, providerRevision: request.providerRevision, maximumInputTokens: 100,
                    maximumOutputTokens: 10, window: .separateInputOutput, evidenceID: "synthetic"))
        }
        do {
            _ = try await KnowledgeTokenMapPlan.build(sources: sources(["cannot repair output budget"]), limits: bounds,
                executor: executor(port), makeRequest: { try self.render($0) })
            XCTFail("Invalid output budget admitted")
        } catch { XCTAssertEqual(error as? KnowledgeStageError, .outputLimit) }
        XCTAssertEqual(port.requests.count, 1)
    }

    func testInvalidSourceAndRenderingErrorsNeverBecomeSilentOmissions() async throws {
        let port = Port { self.receipt($0, tokens: 1) }
        let invalid = KnowledgeMapChunks.Piece(title: "bad", sectionOrder: 0, paragraphIndex: 0,
            pieceIndex: 0, startSeconds: Double.nan, text: "source")
        let infinity = KnowledgeMapChunks.Piece(title: "bad", sectionOrder: 0, paragraphIndex: 0,
            pieceIndex: 0, startSeconds: Double.infinity, text: "source")
        for input in [[], [invalid], [infinity]] {
            do {
                _ = try await KnowledgeTokenMapPlan.build(sources: input, limits: bounds, executor: executor(port),
                    makeRequest: { try self.render($0) })
                XCTFail("Invalid source accepted")
            } catch { XCTAssertEqual(error as? KnowledgeTokenPlanError, .invalidSource) }
        }
        do {
            _ = try await KnowledgeTokenMapPlan.build(sources: sources(["source"]), limits: bounds, executor: executor(port)) { _ in
                throw ProductionPromptError.invalidValues
            }
            XCTFail("Rendering failure hidden")
        } catch { XCTAssertEqual(error as? ProductionPromptError, .invalidValues) }
        XCTAssertTrue(port.requests.isEmpty)
    }

    func testMetadataAndArrayPunctuationAreIncludedInSourceByteLimit() async throws {
        let original = sources(["", ""])
        let bytes = try JSONSerialization.data(withJSONObject: original.map(\.json), options: [.sortedKeys, .withoutEscapingSlashes]).count
        let port = Port { self.receipt($0, tokens: 1) }
        do {
            _ = try await KnowledgeTokenMapPlan.build(sources: original,
                limits: .init(maximumSourceBytes: bytes - 1, maximumChunks: 10, maximumMeasurements: 10),
                executor: executor(port), makeRequest: { try self.render($0) })
            XCTFail("Metadata exceeded the byte bound")
        } catch { XCTAssertEqual(error as? KnowledgeTokenPlanError, .resourceLimit) }
        XCTAssertTrue(port.requests.isEmpty)
        let plan = try await KnowledgeTokenMapPlan.build(sources: original,
            limits: .init(maximumSourceBytes: bytes, maximumChunks: 10, maximumMeasurements: 10),
            executor: executor(port), makeRequest: { try self.render($0) })
        try assertCoverage(plan, original)
        XCTAssertEqual(port.requests.count, 1)
    }

    func testAggregateRequiresCompleteIdentityAndRestoresSourceOrder() async throws {
        let port = Port { self.receipt($0, tokens: try self.spanLength($0), limit: 4) }
        let plan = try await KnowledgeTokenMapPlan.build(sources: sources(["abcdefgh", "ijklmnop"]), limits: bounds,
            executor: executor(port), makeRequest: { try self.render($0) })
        let results = plan.chunks.map { chunk in KnowledgeTokenMapPlan.Result(planFingerprint: plan.fingerprint,
            chunkIndex: chunk.candidate.chunk.index, requestFingerprint: chunk.request.fingerprint,
            output: ["summary": "part-\(chunk.candidate.chunk.index)", "takeaways": [], "outline": [], "mindmap": [:],
                "keywords": [], "highlights": [], "qa": [], "coverage": []] as [String: Any]) }
        let joined = try plan.aggregate(Array(results.reversed()))
        XCTAssertEqual(joined.map { $0["chunk_index"] as! Int }, Array(1...results.count))
        for (index, row) in joined.enumerated() {
            XCTAssertEqual((row["map_output"] as? [String: Any])?["summary"] as? String, "part-\(index + 1)")
            XCTAssertNotNil(row["source_spans"])
        }
        XCTAssertThrowsError(try plan.aggregate(Array(results.dropLast())))
        for replacement in [KnowledgeTokenMapPlan.Result(planFingerprint: "old-plan", chunkIndex: 1,
            requestFingerprint: results[0].requestFingerprint, output: results[0].output),
            .init(planFingerprint: plan.fingerprint, chunkIndex: 1, requestFingerprint: "old-request", output: results[0].output),
            .init(planFingerprint: plan.fingerprint, chunkIndex: 1, requestFingerprint: results[0].requestFingerprint, output: [:]),
            results[1]] {
            var invalid = results; invalid[0] = replacement
            XCTAssertThrowsError(try plan.aggregate(invalid))
        }
    }
}
