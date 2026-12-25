import Foundation
import XCTest
@testable import LintinCore

/// Two hours of synthetic timed text. Network and credentials are test-owned.
final class LongCleanupExecutionTests: XCTestCase {
    private actor Wire: ProviderHTTPTransport {
        let rejectFirst: Bool
        let maximumRows: Int?
        let invalidTextLimit: Int?
        let networkFailure: Bool
        let malformedShape: Bool
        private(set) var active = 0, peak = 0
        private(set) var firstIDs: [String] = []
        private(set) var largestRows = 0
        init(rejectFirst: Bool = false, maximumRows: Int? = nil, invalidTextLimit: Int? = nil, networkFailure: Bool = false, malformedShape: Bool = false) {
            self.rejectFirst = rejectFirst; self.maximumRows = maximumRows
            self.invalidTextLimit = invalidTextLimit; self.networkFailure = networkFailure
            self.malformedShape = malformedShape
        }
        func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
            let input = try XCTUnwrap(body["input"] as? String)
            let start = try XCTUnwrap(input.range(of: "<transcript_segments>\n"))
            let end = try XCTUnwrap(input.range(of: "\n</transcript_segments>", range: start.upperBound..<input.endIndex))
            let source = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(input[start.upperBound..<end.lowerBound].utf8)) as? [[String: Any]])
            if request.url!.path.hasSuffix("/input_tokens") {
                let tokens = maximumRows.map { source.count > $0 ? 101 : 80 } ?? 80
                return .init(data: Data("{\"object\":\"response.input_tokens\",\"input_tokens\":\(tokens)}".utf8), status: 200)
            }
            if let maximumRows { XCTAssertLessThanOrEqual(source.count, maximumRows, "Over-budget source reached generation") }
            let first = try XCTUnwrap(source.first?["segment_id"] as? String)
            largestRows = max(largestRows, source.count)
            firstIDs.append(first); active += 1; peak = max(peak, active)
            defer { active -= 1 }
            if networkFailure && first == "0" { throw URLError(.networkConnectionLost) }
            let fail = rejectFirst && first == "0"
            let badText = first == "0" && invalidTextLimit.map { source.count > $0 } == true
            try await Task.sleep(nanoseconds: fail || badText ? 1_000_000 : 80_000_000)
            var output: [String: Any] = ["segments": fail ? [] : source.map {
                ["segment_id": $0["segment_id"]!, "corrected_text": badText ? NSNull() : $0["candidate_text"]!, "decision": "unchanged", "changes": []] as [String: Any]
            }]
            if malformedShape && badText { output = ["segments": "invalid container"] }
            let text = try TranscriptCleanupGeneration.json(output)
            let response: [String: Any] = ["id": "resp_fixture", "object": "response", "status": "completed", "error": NSNull(),
                "incomplete_details": NSNull(), "output": [["id": "msg_fixture", "type": "message", "role": "assistant", "status": "completed",
                "content": [["type": "output_text", "text": text]]]]]
            return .init(data: try JSONSerialization.data(withJSONObject: response), status: 200)
        }
    }

    private func prepare(_ f: CapabilityFixture) throws -> (KnowledgeEpisodeInput, AIBundleAttempt, [TranscriptSegment]) {
        let asr = try XCTUnwrap(f.db.latestASRTask(episodeID: 1)), id = UUID().uuidString
        _ = try f.db.reserveASR(id: id, episodeID: 1, provider: asr.provider, providerRevision: asr.providerRevision, confirmed: true)
        _ = try f.db.beginASRSubmission(id: id)
        let spans = (0..<1200).map { i in ASRSpan(start: Double(i * 6), end: Double(i * 6 + 5),
            text: "The speaker discusses reliable local processing and keeps every spoken word unchanged.", speaker: "A") }
        _ = try f.db.publishASRTranscript(id: id, result: .init(rawResponse: Data("{}".utf8), spans: spans, language: "en"))
        try f.db.execute("UPDATE episodes SET duration=7200 WHERE id=1")
        let input = try f.db.knowledgeEpisodeInput(episodeID: 1), cap = try f.register(), profile = f.profile.configuration
        let attempt = try f.db.reserveResponsesAIBundle(id: UUID().uuidString, episodeID: 1,
            provenance: .init(providerID: profile.id, model: profile.model, promptVersion: "long-cleanup-fixture", inputSHA256: input.fingerprint),
            capabilityID: cap.id, confirmed: true)
        var segments: [TranscriptSegment] = []
        for offset in stride(from: 0, to: 1200, by: 500) {
            segments += try f.db.transcriptSegments(episodeID: 1, taskID: id, offset: offset, limit: 500)
        }
        return (input, attempt, segments)
    }

    func testTwoHourCleanupPreservesEveryTimedRowAndMatchesSerialOutput() async throws {
        var serialHash: String?
        for concurrency in [1, 2] {
            let f = try CapabilityFixture(); defer { f.clean() }
            let (input, attempt, segments) = try prepare(f), wire = Wire()
            let original = try f.db.query("SELECT * FROM transcript_assets")
            let runner = try await KnowledgeStepRunner(writer: f.writer, settings: f.settings, attempt: attempt, maximumResponseBytes: 1_000_000, transport: wire)
            let graph = try TranscriptCleanupGeneration(catalog: .bundled(), runner: runner, profile: f.profile,
                maximumOutputTokens: 20, maximumRequestBytes: 2_000_000, maximumConcurrentBatches: concurrency)
            let result = try await graph.generate(input, segments: segments)
            XCTAssertEqual(result.segments.compactMap { $0["segment_id"] as? String }, (0..<1200).map(String.init))
            XCTAssertEqual(result.segments.compactMap { $0["corrected_text"] as? String }, segments.map(\.text))
            if let serialHash { XCTAssertEqual(result.sha256, serialHash) } else { serialHash = result.sha256 }
            let peak = await wire.peak; XCTAssertEqual(peak, concurrency)
            let requests = await wire.firstIDs; XCTAssertGreaterThan(requests.count, 4)
            let largest = await wire.largestRows
            XCTAssertLessThanOrEqual(largest, 64, "Even a valid provider must never receive the original large logical batch")
            _ = try await graph.generate(input, segments: segments)
            let after = await wire.firstIDs; XCTAssertEqual(after, requests)
            try f.db.publishTranscriptCleanup(result, attempt: attempt, input: input)
            XCTAssertEqual(try f.db.query("SELECT * FROM transcript_assets"), original)
            let displayed = try XCTUnwrap(f.db.displayTranscript(episodeID: 1))
            XCTAssertEqual(try f.db.episodeTranscriptSegments(source: displayed).map(\.start), segments.map(\.start))
        }
    }

    func testLegacySuccessfulBatchIsReusedWhileUnfinishedWorkIsPacketizedBeforeSending() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let (input, attempt, segments) = try prepare(f), oldWire = Wire()
        let oldRunner = try await KnowledgeStepRunner(writer: f.writer, settings: f.settings, attempt: attempt, maximumResponseBytes: 1_000_000, transport: oldWire)
        let legacy = try TranscriptCleanupGeneration(catalog: .bundled(), runner: oldRunner, profile: f.profile,
            maximumOutputTokens: 20, maximumRequestBytes: 2_000_000, maximumPacketRows: .max, maximumPacketCharacters: .max)
        _ = try await legacy.generate(input, segments: segments)
        try f.db.execute("DELETE FROM knowledge_steps WHERE attempt_id=? AND step_key!='transcript.cleanup.1'", [attempt.id])
        let wire = Wire()
        let runner = try await KnowledgeStepRunner(writer: f.writer, settings: f.settings, attempt: attempt, maximumResponseBytes: 1_000_000, transport: wire)
        let graph = try TranscriptCleanupGeneration(catalog: .bundled(), runner: runner, profile: f.profile, maximumOutputTokens: 20, maximumRequestBytes: 2_000_000)
        let result = try await graph.generate(input, segments: segments)
        XCTAssertEqual(result.segments.compactMap { $0["segment_id"] as? String }, (0..<1200).map(String.init))
        let requests = await wire.firstIDs, largest = await wire.largestRows
        XCTAssertFalse(requests.contains("0")); XCTAssertLessThanOrEqual(largest, 64)
        let progress = try f.db.knowledgeProgress(attemptID: attempt.id)
        XCTAssertEqual(progress.batchCount, requests.count + 1)
        XCTAssertEqual(progress.batchCompleted, progress.batchCount)
    }

    func testPacketPlanCannotResubmitUnknownTransportOnResume() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let (input, attempt, segments) = try prepare(f), wire = Wire(networkFailure: true)
        let runner = try await KnowledgeStepRunner(writer: f.writer, settings: f.settings, attempt: attempt, maximumResponseBytes: 1_000_000, transport: wire)
        let graph = try TranscriptCleanupGeneration(catalog: .bundled(), runner: runner, profile: f.profile, maximumOutputTokens: 20, maximumRequestBytes: 2_000_000)
        do { _ = try await graph.generate(input, segments: segments); XCTFail("Expected transport failure") } catch { }
        let before = await wire.firstIDs
        do { _ = try await graph.generate(input, segments: segments); XCTFail("Expected reconciliation") } catch { }
        let after = await wire.firstIDs
        XCTAssertEqual(after, before, "Unknown packets never become a new paid request on resume")
        XCTAssertNil(try f.db.correctedTranscript(episodeID: 1))
    }

    func testFailedCleanupDrainsSubmittedPeerAndDoesNotStartRemainingBatches() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let (input, attempt, segments) = try prepare(f), wire = Wire(rejectFirst: true)
        let runner = try await KnowledgeStepRunner(writer: f.writer, settings: f.settings, attempt: attempt, maximumResponseBytes: 1_000_000, transport: wire)
        let graph = try TranscriptCleanupGeneration(catalog: .bundled(), runner: runner, profile: f.profile, maximumOutputTokens: 20, maximumRequestBytes: 2_000_000, maximumPacketRows: .max, maximumPacketCharacters: .max)
        do { _ = try await graph.generate(input, segments: segments); XCTFail("Failed batch published") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .invalidOutput) }
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "transcript.cleanup.2")?.status, "SUCCEEDED")
        XCTAssertEqual(try f.db.query("SELECT count(*) FROM knowledge_steps WHERE status IN ('RESULT_UNKNOWN','IN_FLIGHT')"), [["0"]])
        let requests = await wire.firstIDs
        XCTAssertEqual(requests.count, 5, "Parent, its correction, one failed child and its correction, plus the submitted peer; no unbounded recursion")
        XCTAssertNil(try f.db.correctedTranscript(episodeID: 1))
    }

    func testLongCleanupSplitsToMeasuredContextBeforeGenerationAndPreservesEveryID() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let (input, attempt, segments) = try prepare(f), wire = Wire(maximumRows: 80)
        let runner = try await KnowledgeStepRunner(writer: f.writer, settings: f.settings, attempt: attempt, maximumResponseBytes: 1_000_000, transport: wire)
        let graph = try TranscriptCleanupGeneration(catalog: .bundled(), runner: runner, profile: f.profile,
            maximumOutputTokens: 20, maximumRequestBytes: 2_000_000)
        let result = try await graph.generate(input, segments: segments)
        XCTAssertEqual(result.segments.compactMap { $0["segment_id"] as? String }, (0..<1200).map(String.init))
        XCTAssertEqual(result.segments.compactMap { $0["corrected_text"] as? String }, segments.map(\.text))
        let requests = await wire.firstIDs; XCTAssertGreaterThanOrEqual(requests.count, 15)
        let progress = try f.db.knowledgeProgress(attemptID: attempt.id)
        XCTAssertEqual(progress.batchCount, requests.count); XCTAssertEqual(progress.batchCompleted, requests.count)
        XCTAssertEqual(try f.db.query("SELECT count(*) FROM knowledge_steps WHERE status='FAILED'"), [["0"]])
    }

    func testMalformedTextSplitsOnlyBadBatchAndReusesEverySuccessfulPart() async throws {
        try await verifyMalformedBatchRecovery(shape: false)
    }

    func testMalformedStructureSplitsOnlyBadBatchAndReusesEverySuccessfulPart() async throws {
        try await verifyMalformedBatchRecovery(shape: true)
    }

    private func verifyMalformedBatchRecovery(shape: Bool) async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let (input, attempt, segments) = try prepare(f)
        let batches = try TranscriptCleanupGeneration.batches(segments)
        let wire = Wire(invalidTextLimit: batches[0].count / 2 + 1, malformedShape: shape)
        let runner = try await KnowledgeStepRunner(writer: f.writer, settings: f.settings, attempt: attempt, maximumResponseBytes: 1_000_000, transport: wire)
        let graph = try TranscriptCleanupGeneration(catalog: .bundled(), runner: runner, profile: f.profile, maximumOutputTokens: 20, maximumRequestBytes: 2_000_000, maximumPacketRows: .max, maximumPacketCharacters: .max)
        let result = try await graph.generate(input, segments: segments)
        XCTAssertEqual(result.segments.compactMap { $0["segment_id"] as? String }, (0..<1200).map(String.init))
        XCTAssertEqual(result.segments.compactMap { $0["corrected_text"] as? String }, segments.map(\.text))
        let before = await wire.firstIDs
        XCTAssertEqual(before.count, batches.count + 3)
        let progress = try f.db.knowledgeProgress(attemptID: attempt.id)
        XCTAssertEqual(progress.batchCount, batches.count); XCTAssertEqual(progress.batchCompleted, batches.count)
        _ = try await graph.generate(input, segments: segments)
        let after = await wire.firstIDs; XCTAssertEqual(after, before)
        XCTAssertNil(try f.db.correctedTranscript(episodeID: 1), "Only the owner may publish after the full graph validates")
    }

    func testMalformedTextRecoveryIsBoundedAndTransportNeverSplits() async throws {
        for network in [false, true] {
            let f = try CapabilityFixture(); defer { f.clean() }
            let (input, attempt, segments) = try prepare(f), wire = Wire(invalidTextLimit: 0, networkFailure: network)
            let runner = try await KnowledgeStepRunner(writer: f.writer, settings: f.settings, attempt: attempt, maximumResponseBytes: 1_000_000, transport: wire)
            let graph = try TranscriptCleanupGeneration(catalog: .bundled(), runner: runner, profile: f.profile, maximumOutputTokens: 20, maximumRequestBytes: 2_000_000, maximumPacketRows: .max, maximumPacketCharacters: .max)
            do { _ = try await graph.generate(input, segments: segments); XCTFail("Invalid output published") } catch { }
            let calls = await wire.firstIDs
            XCTAssertEqual(calls.count, network ? 2 : 5)
            XCTAssertNil(try f.db.correctedTranscript(episodeID: 1))
            if network { XCTAssertNil(try f.db.knowledgeStep(attemptID: attempt.id, key: "transcript.cleanup.1.part.1")) }
        }
    }
}
