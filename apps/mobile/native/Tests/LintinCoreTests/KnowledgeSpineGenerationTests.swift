import Foundation
import CryptoKit
import XCTest
@testable import LintinCore

final class KnowledgeSpineGenerationTests: XCTestCase {
    private actor FlowASR: ASRProviderAdapter {
        let result: ASRTranscriptResult
        var submissions = 0
        init(_ result: ASRTranscriptResult) { self.result = result }
        func submit(task: ASRTask, credential: String, audio: ASRAudioInput) async throws -> ASRSubmission {
            submissions += 1; return .completed(result)
        }
        func poll(task: ASRTask, credential: String) async throws -> ASRPollResult { .waiting }
    }
    private struct FlowMedia: ASRMediaPreparing {
        func prepare(_ input: ASRAudioInput) async throws -> PreparedASRAudio { .init(input: input, temporaryFile: nil) }
    }
    private actor ResponseGate {
        private var release: CheckedContinuation<Void, Never>?
        private var observer: CheckedContinuation<Void, Never>?
        private var held = false
        private var cancellation = false
        private var cancellationObserver: CheckedContinuation<Void, Never>?
        func hold() async {
            held = true; observer?.resume(); observer = nil
            await withTaskCancellationHandler(operation: {
                await withCheckedContinuation { release = $0 }
            }, onCancel: { Task { await self.cancelled() } })
        }
        private func cancelled() { cancellation = true; cancellationObserver?.resume(); cancellationObserver = nil }
        func waitForCancellation() async { if !cancellation { await withCheckedContinuation { cancellationObserver = $0 } } }
        func wait() async { if !held { await withCheckedContinuation { observer = $0 } } }
        func open() { release?.resume(); release = nil }
    }
    private actor Wire: ProviderHTTPTransport {
        let outputs: [[String: Any]]
        let failAt: Int?
        let correctionInputTokens: Int?
        let routeBudget: String?
        let routeEditorial: Bool
        let holdEdits: Bool
        let rejectFirstEdit: Bool
        let beforeReply: ((Int) async throws -> Void)?
        let beforeCount: ((Int) async throws -> Void)?
        private(set) var activeEdits = 0
        private(set) var peakEdits = 0
        private(set) var generationCount = 0
        private(set) var countRequests = 0
        private(set) var bodies: [String] = []
        private var pauseAtGeneration: Int?
        private(set) var paused = false
        func pauseGeneration(_ index: Int) { pauseAtGeneration = index }
        init(_ outputs: [[String: Any]], failAt: Int? = nil, correctionInputTokens: Int? = nil, routeBudget: String? = nil,
             routeEditorial: Bool = false, holdEdits: Bool = false, rejectFirstEdit: Bool = false,
             beforeReply: ((Int) async throws -> Void)? = nil, beforeCount: ((Int) async throws -> Void)? = nil) {
            self.outputs = outputs; self.failAt = failAt; self.correctionInputTokens = correctionInputTokens
            self.routeBudget = routeBudget
            self.routeEditorial = routeEditorial; self.holdEdits = holdEdits
            self.rejectFirstEdit = rejectFirstEdit
            self.beforeReply = beforeReply
            self.beforeCount = beforeCount
        }
        func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
            if request.url!.path.hasSuffix("/input_tokens") {
                countRequests += 1
                try await beforeCount?(countRequests)
                var tokens = countRequests > 1 ? correctionInputTokens ?? 80 : 80
                if let routeBudget {
                    let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
                    let input = body["input"] as! String
                    if input.contains("<full_corrected_transcript>") { tokens = 101 }
                    if let start = input.range(of: "<knowledge_map_chunk>\n"),
                       let end = input.range(of: "\n</knowledge_map_chunk>", range: start.upperBound..<input.endIndex) {
                        let chunk = try JSONSerialization.jsonObject(with: Data(input[start.upperBound..<end.lowerBound].utf8)) as! [String: Any]
                        tokens = (chunk["chunk_count"] as! Int) < 2 ? 101 : 80
                    }
                    if routeBudget == "reduceTooLarge", input.contains("<knowledge_map_results>") { tokens = 101 }
                }
                return .init(data: try JSONSerialization.data(withJSONObject: ["object": "response.input_tokens",
                    "input_tokens": tokens]), status: 200)
            }
            generationCount += 1
            let generation = generationCount
            try await beforeReply?(generation)
            if generationCount == pauseAtGeneration {
                paused = true
                try await Task.sleep(nanoseconds: 30_000_000_000)
            }
            bodies.append(String(decoding: request.httpBody!, as: UTF8.self))
            if generationCount == failAt { throw URLError(.timedOut) }
            guard outputs.indices.contains(generationCount - 1) else { throw URLError(.badServerResponse) }
            var output = outputs[generation - 1]
            if routeEditorial {
                let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
                let input = body["input"] as! String
                if let start = input.range(of: "<items>\n"), let end = input.range(of: "\n</items>") {
                    let items = try JSONSerialization.jsonObject(with: Data(input[start.upperBound..<end.lowerBound].utf8)) as! [[String: Any]]
                    let id = items[0]["id"] as! String
                    output = outputs.first { ($0["edits"] as? [[String: Any]])?.first?["id"] as? String == id }!
                    activeEdits += 1; peakEdits = max(peakEdits, activeEdits)
                    defer { activeEdits -= 1 }
                    let rejects = rejectFirstEdit && id == "chapter/0"
                    try await Task.sleep(nanoseconds: rejects ? 10_000_000 : holdEdits ? 30_000_000_000 : 100_000_000)
                    if rejects {
                        var edits = output["edits"] as! [[String: Any]]
                        edits[0]["source_indices"] = [999999]
                        output["edits"] = edits
                    }
                } else if peakEdits > 0 { output = outputs.last! }
            }
            let text = String(decoding: try JSONSerialization.data(withJSONObject: output), as: UTF8.self)
            return .init(data: try JSONSerialization.data(withJSONObject: ["id": "resp_fixture", "object": "response",
                "status": "completed", "error": NSNull(), "incomplete_details": NSNull(), "output": [
                    ["id": "message_fixture", "type": "message", "role": "assistant", "status": "completed",
                     "content": [["type": "output_text", "text": text]]]
                ]]), status: 200)
        }
    }

    private func sample() throws -> (KnowledgeSpineGeneration.Input, [[String: Any]], [String: Any]) {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "ReadingEditParity", withExtension: "json"))
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let rows = try XCTUnwrap(root["cases"] as? [[String: Any]])
        let vector = try XCTUnwrap(rows.first { $0["name"] as? String == "pipeline-faithful" })
        let args = try XCTUnwrap(vector["arguments"] as? [String: Any])
        let sources = try XCTUnwrap(args["segments"] as? [[String: Any]]).map {
            KnowledgeSpineSupport.Source(id: $0["id"] as! String, text: $0["text"] as! String, startSeconds: $0["start_seconds"]!)
        }
        var plan = args["plan"] as! [String: Any]
        plan["editorial_profile"] = ["format": "mixed", "reason": "Synthetic bilingual fixture."]
        let draft = args["draft"] as! [String: Any]
        let edits = (args["output"] as! [String: Any])["edits"] as! [[String: Any]]
        // The fixture has 9 ordinary edit items (5 + 4) and one dedicated highlight.
        let outputs: [[String: Any]] = [plan, draft, ["edits": Array(edits.prefix(5))],
            ["edits": Array(edits.dropFirst(5).prefix(4))], ["edits": [edits.last!]],
            ["summary": draft["summary"]!, "summary_source_indices": draft["summary_source_indices"]!]]
        let input = KnowledgeSpineGeneration.Input(episodeTitle: "Synthetic episode", transcript: sources.map(\.text).joined(separator: " "),
            languageInstructions: "Keep original languages.", sourceMeta: ["episode_id": 1], sources: sources)
        return (input, outputs, vector["output"] as! [String: Any])
    }

    private func pipeline(_ f: CapabilityFixture, _ attempt: AIBundleAttempt, _ wire: Wire) async throws -> KnowledgeSpineGeneration {
        try await .init(catalog: .bundled(), runner: KnowledgeStepRunner(writer: f.writer, settings: f.settings,
            attempt: attempt, maximumResponseBytes: 1_000_000, transport: wire), profile: f.profile,
            maximumOutputTokens: 20, maximumRequestBytes: 1_000_000, maximumConcurrentEdits: 1)
    }

    func testTwoEditorsOverlapAndRetainSerialOutputAndCache() async throws {
        let (input, outputs, _) = try sample()
        var reference: KnowledgeBundleEnvelope?
        for workers in [1, 2] {
            let f = try CapabilityFixture(); defer { f.clean() }
            let attempt = try f.reserve(f.register().id), wire = Wire(outputs, routeEditorial: true)
            var graph = try await pipeline(f, attempt, wire)
            graph.maximumConcurrentEdits = workers
            let result = try await graph.generate(input)
            if let reference { XCTAssertEqual(result, reference) } else { reference = result }
            let peak = await wire.peakEdits; XCTAssertEqual(peak, workers)
            XCTAssertEqual(try f.db.query("SELECT step_key FROM knowledge_steps WHERE status='IN_FLIGHT'"), [])
            let cached = try await graph.generate(input)
            XCTAssertEqual(cached, result)
            let calls = await wire.generationCount; XCTAssertEqual(calls, 6)
        }
    }

    func testLongOriginalUnitCompletesBundleAndReopensWithoutRegeneration() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), (original, outputs, _) = try sample()
        let text = original.sources[1].text + String(repeating: " Additional complete source detail stays preserved.", count: 45)
        var sources = original.sources
        sources[1] = .init(id: sources[1].id, text: text, startSeconds: sources[1].startSeconds)
        let input = KnowledgeSpineGeneration.Input(episodeTitle: original.episodeTitle,
            transcript: sources.map(\.text).joined(separator: " "), languageInstructions: original.languageInstructions,
            sourceMeta: original.sourceMeta, sources: sources)
        let wire = Wire(outputs), graph = try await pipeline(f, attempt, wire)
        let result = try await graph.generate(input)
        let cached = try await graph.generate(input)
        XCTAssertEqual(result, cached)
        let calls = await wire.generationCount; XCTAssertEqual(calls, 6)
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "spine.edit.1")?.status, "SUCCEEDED")
        let envelope = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(result.json.utf8)) as? [String: Any])
        // The keyword's sole support is source 1. The final publication validator
        // must accept its bounded display while retaining the entire source unit.
        let support = try XCTUnwrap((envelope["keywords"] as? [[String: Any]])?.first)
        let evidence = try XCTUnwrap(support["source_evidence"] as? [String: Any])
        XCTAssertEqual((evidence["units"] as? [[String: Any]])?.first?["text"] as? String, text)
        XCTAssertLessThanOrEqual(KnowledgeTextContract.compact(try XCTUnwrap(support["source_quote"] as? String)).unicodeScalars.count, 800)
    }

    func testCancellingBothEditorsLeavesUnknownWithoutAutomaticReplay() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), (input, outputs, _) = try sample()
        let wire = Wire(outputs, routeEditorial: true, holdEdits: true)
        var graph = try await pipeline(f, attempt, wire); graph.maximumConcurrentEdits = 2
        let task = Task { try await graph.generate(input) }
        for _ in 0..<2000 {
            if await wire.activeEdits == 2 { break }
            try await Task.sleep(nanoseconds: 1_000_000)
        }
        let active = await wire.activeEdits; XCTAssertEqual(active, 2)
        task.cancel()
        do { _ = try await task.value; XCTFail("Cancelled generation returned a bundle") } catch {}
        XCTAssertEqual(try f.db.query("SELECT count(*) FROM knowledge_steps WHERE status='RESULT_UNKNOWN'"), [["2"]])
        XCTAssertEqual(try f.db.query("SELECT count(*) FROM knowledge_steps WHERE status='IN_FLIGHT'"), [["0"]])
        do { _ = try await graph.generate(input); XCTFail("Unknown requests replayed") } catch {}
        let calls = await wire.generationCount; XCTAssertEqual(calls, 4)
        XCTAssertNil(try f.db.currentAIBundle(episodeID: 1))
    }

    func testRejectedEditorDrainsSubmittedPeerWithoutStartingAnotherBatch() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), (input, outputs, _) = try sample()
        let wire = Wire(outputs, routeEditorial: true, rejectFirstEdit: true)
        var graph = try await pipeline(f, attempt, wire); graph.maximumConcurrentEdits = 2
        do { _ = try await graph.generate(input); XCTFail("Rejected source indices were accepted") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .invalidOutput) }
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "spine.edit.0.correction")?.status, "FAILED")
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "spine.edit.1")?.status, "SUCCEEDED",
            "A known rejection must not turn an independent submitted request into RESULT_UNKNOWN")
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "spine.edit.2")?.status, "READY")
        XCTAssertEqual(try f.db.query("SELECT count(*) FROM knowledge_steps WHERE status IN ('IN_FLIGHT','RESULT_UNKNOWN')"), [["0"]])
        let calls = await wire.generationCount; XCTAssertEqual(calls, 5)
        XCTAssertNil(try f.db.currentAIBundle(episodeID: 1), "Partial edits must never be published")
        do { _ = try await graph.generate(input); XCTFail("Exhausted correction restarted") }
        catch { XCTAssertEqual(error as? KnowledgeStepError, .terminal) }
        let reopenedCalls = await wire.generationCount; XCTAssertEqual(reopenedCalls, calls)
    }

    func testUserCancellationStillStopsPeerAfterAnotherEditorWasRejected() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), (input, outputs, _) = try sample()
        let wire = Wire(outputs, routeEditorial: true, holdEdits: true, rejectFirstEdit: true)
        var graph = try await pipeline(f, attempt, wire); graph.maximumConcurrentEdits = 2
        let task = Task { try await graph.generate(input) }
        defer { task.cancel() }
        for _ in 0..<2000 {
            if try f.db.knowledgeStep(attemptID: attempt.id, key: "spine.edit.0.correction")?.status == "FAILED" { break }
            try await Task.sleep(nanoseconds: 1_000_000)
        }
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "spine.edit.0.correction")?.status, "FAILED")
        task.cancel()
        do { _ = try await task.value; XCTFail("Cancelled generation returned") }
        catch { XCTAssertTrue(error is CancellationError) }
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "spine.edit.1")?.status, "RESULT_UNKNOWN")
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "spine.edit.2")?.status, "READY")
        let calls = await wire.generationCount; XCTAssertEqual(calls, 5)
    }

    func testNonGeminiDirectUsesProductionPromptAndReusesValidatedCheckpoint() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), (input, _, expected) = try sample()
        let wire = Wire([expected["resolved"] as! [String: Any]])
        let runner = try await KnowledgeStepRunner(writer: f.writer, settings: f.settings, attempt: attempt,
            maximumResponseBytes: 1_000_000, transport: wire)
        let graph = KnowledgeDirectGeneration(catalog: try .bundled(), runner: runner, profile: f.profile,
            maximumOutputTokens: 20, maximumRequestBytes: 1_000_000)
        let first = try await graph.generate(input), second = try await graph.generate(input)
        XCTAssertEqual(first, second)
        let calls = await wire.generationCount, bodies = await wire.bodies
        XCTAssertEqual(calls, 1)
        XCTAssertTrue(bodies[0].contains("full_corrected_transcript"))
        XCTAssertTrue(bodies[0].contains("source_time_anchors"))
        XCTAssertFalse(bodies[0].contains("editorial_spine"))
        XCTAssertEqual(try f.db.query("SELECT prompt_id FROM knowledge_steps"), [["episode.knowledge"]])
    }

    func testEveryEditorialStageCorrectsOnceAndReopensWithoutReplaying() async throws {
        let keys = [0: "spine.plan", 1: "spine.draft", 2: "spine.edit.0", 4: "spine.edit.2", 5: "spine.final"]
        for (index, key) in keys.sorted(by: { $0.key < $1.key }) {
            let f = try CapabilityFixture(); defer { f.clean() }
            let attempt = try f.reserve(f.register().id)
            let (input, original, _) = try sample()
            var outputs = original; outputs.insert([:], at: index)
            let wire = Wire(outputs), graph = try await pipeline(f, attempt, wire)
            let result = try await graph.generate(input)
            XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: key)?.status, "FAILED")
            XCTAssertTrue(try XCTUnwrap(f.db.knowledgeStep(attemptID: attempt.id, key: key)?.safeError).hasPrefix("INVALID_OUTPUT:"))
            XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: key + ".correction")?.status, "SUCCEEDED")
            XCTAssertEqual(try f.db.knowledgeEpisodeState(episodeID: 1).status, "WAITING_FOREGROUND",
                "A corrected rejection cannot make a resumable graph appear failed")
            let reopened = try await pipeline(f, attempt, wire).generate(input)
            XCTAssertEqual(reopened, result)
            let calls = await wire.generationCount, counts = await wire.countRequests, bodies = await wire.bodies
            XCTAssertEqual(calls, 7); XCTAssertEqual(counts, 7)
            let first = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(bodies[index].utf8)) as? [String: Any])
            let corrected = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(bodies[index + 1].utf8)) as? [String: Any])
            XCTAssertEqual(try XCTUnwrap(first["instructions"] as? String), try XCTUnwrap(corrected["instructions"] as? String))
            let originalInput = try XCTUnwrap(first["input"] as? String)
            let correctedInput = try XCTUnwrap(corrected["input"] as? String)
            let diagnostic = try XCTUnwrap(f.db.knowledgeStep(attemptID: attempt.id, key: key)?.safeError).dropFirst("INVALID_OUTPUT:".count)
            XCTAssertEqual(correctedInput, originalInput + "\n<validation_feedback>\n上一份输出未通过：" + diagnostic
                + "。重新核对提供的索引范围与原文，修正输出；不要猜索引、放宽来源或把没有依据的断言挪到合法索引。返回完整JSON。\n</validation_feedback>")
            XCTAssertTrue(bodies[index + 1].contains("validation_feedback"))
            XCTAssertTrue(bodies[index + 1].contains("不要猜索引"))
            XCTAssertNotEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: key)?.fingerprint,
                              try f.db.knowledgeStep(attemptID: attempt.id, key: key + ".correction")?.fingerprint)
            XCTAssertNil(try f.db.currentAIBundle(episodeID: 1), "Correction must not publish partial AI")
        }
    }

    func testSecondRejectionExhaustsStageAndRetainsPreviousBundle() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let capability = try f.register(), old = try f.reserve(capability.id), previous = try f.envelope("Previous")
        try f.db.stageAIBundle(id: old.id, envelope: previous); try f.db.publishAIBundle(id: old.id)
        let attempt = try f.reserve(capability.id), (input, _, _) = try sample(), wire = Wire([[:], [:]])
        do { _ = try await pipeline(f, attempt, wire).generate(input); XCTFail("Invalid correction accepted") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .invalidOutput) }
        do { _ = try await pipeline(f, attempt, wire).generate(input); XCTFail("Exhausted stage restarted") }
        catch { XCTAssertEqual(error as? KnowledgeStepError, .terminal) }
        let calls = await wire.generationCount; XCTAssertEqual(calls, 2)
        XCTAssertEqual(try f.db.currentAIBundle(episodeID: 1)?.envelope, previous)
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "spine.plan.correction")?.status, "FAILED")
    }

    func testCorrectionTimeoutRemainsUnknownAfterReopen() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), (input, _, _) = try sample(), wire = Wire([[:]], failAt: 2)
        do { _ = try await pipeline(f, attempt, wire).generate(input); XCTFail("Timeout hidden") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .generationFailed) }
        do { _ = try await pipeline(f, attempt, wire).generate(input); XCTFail("Unknown correction repeated") }
        catch { XCTAssertEqual(error as? KnowledgeStepError, .resultUnknown) }
        let calls = await wire.generationCount; XCTAssertEqual(calls, 2)
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "spine.plan.correction")?.status, "RESULT_UNKNOWN")
    }

    func testCorrectionCountsFullNewRequestAndStopsAtContextLimit() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), (input, _, _) = try sample()
        let wire = Wire([[:]], correctionInputTokens: 101)
        do { _ = try await pipeline(f, attempt, wire).generate(input); XCTFail("Over-budget correction sent") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .inputLimit) }
        do { _ = try await pipeline(f, attempt, wire).generate(input); XCTFail("Rejected correction restarted") }
        catch { XCTAssertEqual(error as? KnowledgeStepError, .terminal) }
        let calls = await wire.generationCount, counts = await wire.countRequests
        XCTAssertEqual(calls, 1); XCTAssertEqual(counts, 2)
    }

    func testFullProductionSpinePublishesAllFieldsAndReusesEveryCheckpoint() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id)
        let (input, outputs, expected) = try sample(), wire = Wire(outputs)
        let first = try await pipeline(f, attempt, wire).generate(input)
        let actual = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(first.json.utf8)) as? [String: Any])
        let reference = expected["resolved"] as! [String: Any]
        // Compare all source-backed product fields to frozen Python output. The root
        // episode title is a caller input, so supply the fixture's matching title.
        for key in ["summary", "takeaways", "outline", "keywords", "highlights", "qa", "coverage"] {
            XCTAssertEqual(try JSONSerialization.data(withJSONObject: actual[key]!, options: [.sortedKeys, .fragmentsAllowed]),
                try JSONSerialization.data(withJSONObject: reference[key]!, options: [.sortedKeys, .fragmentsAllowed]), key)
        }
        XCTAssertNotNil(actual["mindmap"])
        XCTAssertNil(try f.db.currentAIBundle(episodeID: 1), "Stages cannot publish partial content")
        let reopened = try await pipeline(f, attempt, wire).generate(input)
        XCTAssertEqual(first, reopened)
        let calls = await wire.generationCount, counts = await wire.countRequests
        XCTAssertEqual(calls, 6); XCTAssertEqual(counts, 6)
        try f.db.stageAIBundle(id: attempt.id, envelope: first)
        try f.db.publishAIBundle(id: attempt.id)
        XCTAssertEqual(try f.db.currentAIBundle(episodeID: 1)?.envelope, first)
        let requestBodies = await wire.bodies
        XCTAssertTrue(requestBodies[4].contains("focus_source_indices"))
        XCTAssertFalse(requestBodies[4].contains("Original conditions."), "Old reason cannot anchor the highlight editor")
        XCTAssertTrue(requestBodies.last!.contains("Original takeaway."))
    }

    func testMidGraphTimeoutPreservesOldBundleAndNeverReplaysUnknownStep() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let capability = try f.register()
        let old = try f.reserve(capability.id), oldEnvelope = try f.envelope("Previous successful content")
        try f.db.stageAIBundle(id: old.id, envelope: oldEnvelope); try f.db.publishAIBundle(id: old.id)
        let attempt = try f.reserve(capability.id), (input, outputs, _) = try sample(), wire = Wire(outputs, failAt: 4)
        do { _ = try await pipeline(f, attempt, wire).generate(input); XCTFail("Timeout hidden") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .generationFailed) }
        XCTAssertEqual(try f.db.currentAIBundle(episodeID: 1)?.envelope, oldEnvelope)
        do { _ = try await pipeline(f, attempt, wire).generate(input); XCTFail("Unknown stage retried") }
        catch { XCTAssertEqual(error as? KnowledgeStepError, .resultUnknown) }
        let calls = await wire.generationCount; XCTAssertEqual(calls, 4)
        try f.db.deleteAIContent(episodeID: 1, expectedGeneration: attempt.generation, confirmed: true)
        do { _ = try await pipeline(f, attempt, wire).generate(input); XCTFail("Deleted generation resumed") }
        catch { XCTAssertNil(try f.db.currentAIBundle(episodeID: 1)) }
    }

    func testFinalSourceViolationCannotPublishOrReplacePreviousContent() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), (input, original, _) = try sample()
        var outputs = original; outputs[outputs.count - 1]["summary_source_indices"] = [999]
        outputs.append(outputs.last!) // Correction must reject the same unsupported source, not weaken the rule.
        let wire = Wire(outputs)
        do { _ = try await pipeline(f, attempt, wire).generate(input); XCTFail("Unsupported summary accepted") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .invalidOutput) }
        XCTAssertNil(try f.db.currentAIBundle(episodeID: 1))
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "spine.final")?.status, "FAILED")
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "spine.final.correction")?.status, "FAILED")
        let calls = await wire.generationCount; XCTAssertEqual(calls, 7)
    }

    private func installSource(_ input: KnowledgeSpineGeneration.Input, _ f: CapabilityFixture) throws {
        let provider = try XCTUnwrap(f.db.providerRecords().first { $0.configuration.scope == .asr })
        let id = UUID().uuidString
        _ = try f.db.reserveASR(id: id, episodeID: 1, provider: provider.configuration, providerRevision: provider.revision, confirmed: true)
        _ = try f.db.beginASRSubmission(id: id)
        let spans = input.sources.map { source in ASRSpan(start: (source.startSeconds as! NSNumber).doubleValue,
            end: (source.startSeconds as! NSNumber).doubleValue + 1, text: source.text, speaker: nil) }
        _ = try f.db.publishASRTranscript(id: id, result: .init(rawResponse: Data("{\"fixture\":true}".utf8), spans: spans, language: "zh"))
    }

    func testEpisodeServiceReadsNativeSourcePublishesAndDeletesWithoutNetworkReads() async throws {
        let f = try CapabilityFixture(model: "fixture-gemini"); defer { f.clean() }
        let (input, outputs, _) = try sample(); try installSource(input, f)
        let cleanup: [String: Any] = ["segments": input.sources.enumerated().map { index, source in
            ["segment_id": String(index), "corrected_text": source.text, "decision": "unchanged", "changes": []] as [String: Any]
        }]
        let wire = Wire([cleanup] + outputs, routeEditorial: true), capability = try f.register()
        let service = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: wire)
        let before = try await service.state(episodeID: 1); XCTAssertNil(before.bundleID)
        // Only an enabled current service is offered to features; an explicit registration still runs by its ID.
        let choices = try await service.models()
        XCTAssertTrue(choices.isEmpty)
        let requestID = UUID().uuidString
        do { _ = try await service.start(episodeID: 1, capabilityID: capability.id, requestID: requestID, confirmed: false); XCTFail("Consent missing") }
        catch { XCTAssertEqual(error as? AIContentError, .confirmationRequired) }
        let beforeCalls = await wire.generationCount; XCTAssertEqual(beforeCalls, 0)
        _ = try await service.start(episodeID: 1, capabilityID: capability.id, requestID: requestID, confirmed: true)
        await service.waitForCurrentWork()
        let completed = try await service.state(episodeID: 1)
        XCTAssertEqual(completed.status, "COMPLETED"); XCTAssertEqual(completed.bundleID, requestID)
        XCTAssertEqual(completed.sourceKind, "transcript_corrected_ai")
        let json = try await service.content(episodeID: 1, bundleID: requestID)
        let output = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        XCTAssertEqual((output["outline"] as? [Any])?.count, 2)
        XCTAssertEqual((output["highlights"] as? [Any])?.count, 1)
        let highlight = try XCTUnwrap((output["highlights"] as? [[String: Any]])?.first)
        XCTAssertEqual(highlight["source_segment_ids"] as? [String], ["0", "1"])
        let evidence = try XCTUnwrap(highlight["source_evidence"] as? [String: Any])
        XCTAssertEqual(evidence["version"] as? String, "complete-units-v1")
        let rendition = try XCTUnwrap(evidence["display_rendition"] as? [String: Any])
        XCTAssertEqual(rendition["kind"] as? String, "faithful_edit")
        XCTAssertEqual(rendition["text"] as? String, "只有部分城市的门店开始调整，尚未完成所有审批。")
        let savedAttempt = try XCTUnwrap(f.db.aiBundleAttempt(id: requestID))
        XCTAssertEqual(savedAttempt.input.provenance.inputSHA256, try f.db.knowledgeEpisodeInput(episodeID: 1, preferCorrected: false).fingerprint)
        let document = try await service.document(episodeID: 1, bundleID: requestID)
        XCTAssertEqual(document.json, json)
        XCTAssertEqual(document.inputSHA256, savedAttempt.input.provenance.inputSHA256)
        XCTAssertEqual(document.providerID, savedAttempt.input.provenance.providerID)
        XCTAssertTrue(document.sourceAvailable)
        XCTAssertGreaterThan(document.publishedAt, 0)
        _ = try await service.start(episodeID: 1, capabilityID: capability.id, requestID: requestID, confirmed: true)
        let calls = await wire.generationCount; XCTAssertEqual(calls, 7, "Repeated confirmation must not regenerate")
        try await service.remove(episodeID: 1, expectedGeneration: completed.generation, confirmed: true)
        let removed = try await service.state(episodeID: 1)
        XCTAssertNil(removed.bundleID); XCTAssertTrue(removed.sourceAvailable)
        XCTAssertNotNil(try f.db.transcript(episodeID: 1))
        XCTAssertNotNil(try f.db.correctedTranscript(episodeID: 1), "AI deletion retains faithful transcript")
        XCTAssertTrue(try f.db.query("SELECT step_key FROM knowledge_steps WHERE output_json IS NOT NULL").isEmpty)
        do { _ = try await service.document(episodeID: 1, bundleID: requestID); XCTFail("Deleted bundle returned") }
        catch { XCTAssertEqual(error as? AIContentError, .staleAttempt) }
    }

    func testCompletedCleanupSurvivesLaterKnowledgeTimeoutAndIsNotRegenerated() async throws {
        let f = try CapabilityFixture(model: "fixture-gemini"); defer { f.clean() }
        let (input, outputs, _) = try sample(); try installSource(input, f)
        let capability = try f.register(), old = try f.reserve(capability.id)
        let oldEnvelope = try f.envelope("Previous knowledge")
        try f.db.stageAIBundle(id: old.id, envelope: oldEnvelope); try f.db.publishAIBundle(id: old.id)
        let cleanup: [String: Any] = ["segments": input.sources.enumerated().map { index, source in
            ["segment_id": String(index), "corrected_text": source.text, "decision": "unchanged", "changes": []] as [String: Any]
        }]
        let wire = Wire([cleanup] + outputs, failAt: 2)
        let service = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: wire)
        let id = UUID().uuidString
        _ = try await service.start(episodeID: 1, capabilityID: capability.id, requestID: id, confirmed: true)
        await service.waitForCurrentWork()
        let failed = try await service.state(episodeID: 1)
        XCTAssertEqual(failed.status, "RESULT_UNKNOWN"); XCTAssertEqual(failed.sourceKind, "transcript_corrected_ai")
        XCTAssertEqual(try f.db.currentAIBundle(episodeID: 1)?.envelope, oldEnvelope)
        XCTAssertEqual(try f.db.correctedTranscript(episodeID: 1)?.id, id)
        do { _ = try await service.start(episodeID: 1, capabilityID: capability.id, requestID: id, confirmed: true); XCTFail("Unknown paid stage retried") }
        catch { XCTAssertEqual(error as? KnowledgeGenerationError, .needsReconciliation) }
        let calls = await wire.generationCount; XCTAssertEqual(calls, 2)
        let retryWire = Wire(outputs, routeEditorial: true)
        let retry = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: retryWire)
        let retryID = UUID().uuidString
        do {
            _ = try await retry.start(episodeID: 1, capabilityID: capability.id, requestID: retryID, confirmed: false, replacingUnknownTaskID: id)
            XCTFail("Unconfirmed replacement")
        } catch { XCTAssertEqual(error as? AIContentError, .confirmationRequired) }
        XCTAssertEqual(try f.db.aiBundleAttempt(id: id)?.status, "PENDING")
        do {
            _ = try await retry.start(episodeID: 1, capabilityID: capability.id, requestID: retryID, confirmed: true, replacingUnknownTaskID: UUID().uuidString)
            XCTFail("Mismatched unknown task")
        } catch { XCTAssertEqual(error as? KnowledgeGenerationError, .needsReconciliation) }
        XCTAssertNil(try f.db.aiBundleAttempt(id: retryID))
        XCTAssertEqual(try f.db.aiBundleAttempt(id: id)?.status, "PENDING")
        _ = try await retry.start(episodeID: 1, capabilityID: capability.id, requestID: retryID, confirmed: true, replacingUnknownTaskID: id)
        XCTAssertEqual(try f.db.aiBundleAttempt(id: id)?.status, "CANCELLED")
        XCTAssertEqual(try f.db.currentAIBundle(episodeID: 1)?.envelope, oldEnvelope)
        await retry.waitForCurrentWork()
        let completed = try await retry.state(episodeID: 1)
        XCTAssertEqual(completed.status, "COMPLETED")
        let retryCalls = await retryWire.generationCount; XCTAssertEqual(retryCalls, 6)
        let bodies = await retryWire.bodies
        XCTAssertTrue(bodies.first!.contains("transcript_corrected_ai"))
        XCTAssertTrue(bodies.first!.contains("corrected_sha256"))
        XCTAssertEqual(try f.db.correctedTranscript(episodeID: 1)?.id, id)
    }

    func testExplicitRetryReusesPlanProducedAfterPublishingCleanup() async throws {
        let f = try CapabilityFixture(model: "fixture-gemini"); defer { f.clean() }
        let (input, outputs, _) = try sample(); try installSource(input, f)
        let capability = try f.register()
        let cleanup: [String: Any] = ["segments": input.sources.enumerated().map { index, source in
            ["segment_id": String(index), "corrected_text": source.text, "decision": "unchanged", "changes": []] as [String: Any]
        }]
        let wire = Wire([cleanup, outputs[0], [:], [:]])
        let first = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: wire)
        let firstID = UUID().uuidString
        _ = try await first.start(episodeID: 1, capabilityID: capability.id, requestID: firstID, confirmed: true)
        await first.waitForCurrentWork()
        let failed = try await first.state(episodeID: 1)
        XCTAssertEqual(failed.status, "FAILED")
        XCTAssertEqual(try f.db.correctedTranscript(episodeID: 1)?.id, firstID)
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: firstID, key: "spine.plan")?.status, "SUCCEEDED")
        let retryWire = Wire(Array(outputs.dropFirst()), routeEditorial: true)
        let next = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: retryWire)
        let retryID = UUID().uuidString
        _ = try await next.start(episodeID: 1, capabilityID: capability.id, requestID: retryID, confirmed: true)
        await next.waitForCurrentWork()
        let completed = try await next.state(episodeID: 1)
        XCTAssertEqual(completed.status, "COMPLETED")
        let calls = await retryWire.generationCount; XCTAssertEqual(calls, 5, "The already published cleanup and successful plan must not be regenerated")
        XCTAssertEqual(try f.db.correctedTranscript(episodeID: 1)?.id, firstID)
    }

    func testPublishedCleanupDoesNotAuthorizeCheckpointReuseAfterInputMetadataChanges() async throws {
        let f = try CapabilityFixture(model: "fixture-gemini"); defer { f.clean() }
        let (input, outputs, _) = try sample(); try installSource(input, f)
        let capability = try f.register()
        let cleanup: [String: Any] = ["segments": input.sources.enumerated().map { index, source in
            ["segment_id": String(index), "corrected_text": source.text, "decision": "unchanged", "changes": []] as [String: Any]
        }]
        let wire = Wire([cleanup, outputs[0], [:], [:]])
        let service = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: wire)
        _ = try await service.start(episodeID: 1, capabilityID: capability.id, requestID: UUID().uuidString, confirmed: true)
        await service.waitForCurrentWork()
        let failed = try await service.state(episodeID: 1); XCTAssertEqual(failed.status, "FAILED")
        try f.db.execute("UPDATE episodes SET title='Changed source metadata' WHERE id=1")
        let captured = try XCTUnwrap(f.db.captureFailedKnowledgeCheckpoints(episodeID: 1, capabilityID: capability.id))
        XCTAssertNil(captured.continuationInputSHA256)
        let current = try f.db.knowledgeEpisodeInput(episodeID: 1)
        let provenance = AIBundleProvenance(providerID: captured.input.provenance.providerID,
            model: captured.input.provenance.model, promptVersion: captured.input.provenance.promptVersion,
            inputSHA256: current.fingerprint)
        let next = try f.db.reserveResponsesAIBundle(id: UUID().uuidString, episodeID: 1,
            provenance: provenance, capabilityID: capability.id, confirmed: true)
        try f.db.adoptKnowledgeCheckpoints(captured, into: next)
        XCTAssertEqual(try f.db.query("SELECT step_key FROM knowledge_steps WHERE attempt_id=?", [next.id]), [])
    }

    func testEveryKnowledgePhaseCanFailThenPublishAllSevenOutputsOnExplicitRetry() async throws {
        for phase in ["cleanup", "plan", "edits", "final"] {
            let f = try CapabilityFixture(model: "fixture-gemini"); defer { f.clean() }
            let (input, outputs, _) = try sample(); try installSource(input, f)
            let capability = try f.register()
            let cleanup: [String: Any] = ["segments": input.sources.enumerated().map { index, source in
                ["segment_id": String(index), "corrected_text": source.text, "decision": "unchanged", "changes": []] as [String: Any]
            }]
            let before = try f.db.query("SELECT * FROM transcript_assets")
            let failedOutputs: [[String: Any]]
            switch phase {
            // Received malformed parent + correction, then malformed child + correction.
            // Exhaustion must be a known validation failure, not a fixture transport timeout.
            case "cleanup": failedOutputs = [[:], [:], [:], [:]]
            case "plan": failedOutputs = [cleanup, [:], [:]]
            case "edits": failedOutputs = [cleanup] + outputs
            default: failedOutputs = [cleanup] + Array(outputs.dropLast()) + [[:], [:]]
            }
            let wire = Wire(failedOutputs, routeEditorial: phase == "edits" || phase == "final", rejectFirstEdit: phase == "edits")
            let first = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: wire)
            let firstID = UUID().uuidString
            _ = try await first.start(episodeID: 1, capabilityID: capability.id, requestID: firstID, confirmed: true)
            await first.waitForCurrentWork()
            let failed = try await first.state(episodeID: 1)
            XCTAssertEqual(failed.status, "FAILED", phase)
            XCTAssertNil(try f.db.currentAIBundle(episodeID: 1), phase)
            XCTAssertEqual(try f.db.query("SELECT * FROM transcript_assets"), before)
            let savedEditors = try f.db.query("SELECT step_key FROM knowledge_steps WHERE attempt_id=? AND status='SUCCEEDED' AND step_key LIKE 'spine.edit.%'", [firstID]).count
            let retryOutputs = phase == "cleanup" ? [cleanup] + outputs : phase == "final" ? [outputs.last!] : outputs
            let retryWire = Wire(retryOutputs, routeEditorial: phase != "final")
            let retry = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: retryWire)
            let retryID = UUID().uuidString
            _ = try await retry.start(episodeID: 1, capabilityID: capability.id, requestID: retryID, confirmed: true)
            await retry.waitForCurrentWork()
            let complete = try await retry.state(episodeID: 1)
            XCTAssertEqual(complete.status, "COMPLETED", phase)
            let bundle = try XCTUnwrap(f.db.currentAIBundle(episodeID: 1), phase)
            let value = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(bundle.envelope.json.utf8)) as? [String: Any])
            for field in ["summary", "takeaways", "outline", "mindmap", "qa", "keywords", "highlights"] {
                XCTAssertNotNil(value[field], "\(phase): \(field)")
            }
            let calls = await retryWire.generationCount
            XCTAssertEqual(calls, ["cleanup": 7, "plan": 6, "edits": 4 - savedEditors, "final": 1][phase],
                "\(phase): all persisted successes must be reused regardless of peer completion order")
            XCTAssertEqual(try f.db.query("SELECT * FROM transcript_assets"), before)
        }
    }

    func testExplicitUnknownReplacementRepairsLegacySentencesAtomically() async throws {
        let f = try CapabilityFixture(model: "fixture-gemini"); defer { f.clean() }
        let asr = try XCTUnwrap(f.db.providerRecords().first { $0.configuration.scope == .asr })
        let sourceID = UUID().uuidString
        let raw = Data(#"{"status":"completed","text":"第一句。第二句。","words":[{"text":"第一句。","start":0,"end":1000},{"text":"第二句。","start":1000,"end":2000}]}"#.utf8)
        _ = try f.db.reserveASR(id: sourceID, episodeID: 1, provider: asr.configuration, providerRevision: asr.revision, confirmed: true)
        _ = try f.db.beginASRSubmission(id: sourceID)
        _ = try f.db.publishASRTranscript(id: sourceID, result: .init(rawResponse: raw,
            spans: [.init(start: 0, end: 2, text: "第一句。第二句。", speaker: nil)], language: "zh"))
        let asset = try f.db.query("SELECT * FROM transcript_assets")
        let capability = try f.register(), old = try f.reserve(capability.id)
        let runner = try await KnowledgeStepRunner(writer: f.writer, settings: f.settings, attempt: old,
            maximumResponseBytes: 100_000, transport: Wire([], failAt: 1))
        do { _ = try await runner.run(key: "transcript.cleanup.1", request: f.request()) { _ in true }; XCTFail("Timeout expected") }
        catch { }
        XCTAssertEqual(try f.db.knowledgeEpisodeState(episodeID: 1).status, "RESULT_UNKNOWN")
        try f.db.repairUnprocessedTranscriptSentences(episodeID: 1)
        XCTAssertEqual(try f.db.transcript(episodeID: 1)?.segmentCount, 1, "Pending attempts retain their source identity")
        let retry = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: Wire([], failAt: 1))
        let id = UUID().uuidString
        try f.db.execute("CREATE TRIGGER reject_repair_reservation BEFORE INSERT ON ai_response_capability_bindings BEGIN SELECT RAISE(ABORT,'fixture'); END")
        do {
            _ = try await retry.start(episodeID: 1, capabilityID: capability.id, requestID: id, confirmed: true, replacingUnknownTaskID: old.id)
            XCTFail("Reservation should roll back")
        } catch { }
        XCTAssertEqual(try f.db.aiBundleAttempt(id: old.id)?.status, "PENDING")
        XCTAssertEqual(try f.db.transcript(episodeID: 1)?.segmentCount, 1)
        XCTAssertNil(try f.db.aiBundleAttempt(id: id))
        try f.db.execute("DROP TRIGGER reject_repair_reservation")
        _ = try await retry.start(episodeID: 1, capabilityID: capability.id, requestID: id, confirmed: true, replacingUnknownTaskID: old.id)
        await retry.waitForCurrentWork()
        XCTAssertEqual(try f.db.aiBundleAttempt(id: old.id)?.status, "CANCELLED")
        XCTAssertEqual(try f.db.transcript(episodeID: 1)?.segmentCount, 2)
        XCTAssertEqual(try f.db.query("SELECT * FROM transcript_assets"), asset)
        XCTAssertEqual(try f.db.aiBundleAttempt(id: id)?.input.provenance.inputSHA256,
                       try f.db.knowledgeEpisodeInput(episodeID: 1).fingerprint)
    }

    private func reservePending(_ f: CapabilityFixture, capability: StoredResponsesCapability, id: String,
                                promptVersion: String? = nil) throws -> AIBundleAttempt {
        let catalog = try ProductionPromptCatalog.bundled()
        let versions = try ["episode.knowledge", "episode.knowledge.map", "episode.knowledge.reduce", "transcript.cleanup"].map { try catalog.prompt($0).version }
        let version = "cleanup-direct-map-v1:" + SHA256.hash(data: Data(versions.joined(separator: "\n").utf8)).map { String(format: "%02x", $0) }.joined()
        let source = try f.db.knowledgeEpisodeInput(episodeID: 1)
        let profile = capability.capability.limits.provider
        return try f.db.reserveResponsesAIBundle(id: id, episodeID: 1,
            provenance: .init(providerID: profile.id, model: profile.model, promptVersion: promptVersion ?? version,
                inputSHA256: source.fingerprint), capabilityID: capability.id, confirmed: true)
    }

    func testForegroundRecoveryRevalidatesCachedCleanupWithoutPayingForItAgain() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let (original, _, expected) = try sample(); try installSource(original, f)
        let capability = try f.register(), id = UUID().uuidString
        let attempt = try reservePending(f, capability: capability, id: id)
        let input = try f.db.knowledgeEpisodeInput(for: attempt)
        let segments = try f.db.transcriptSegments(episodeID: 1, taskID: input.source.taskID, offset: 0, limit: 500)
        let cleanup: [String: Any] = ["segments": segments.map {
            ["segment_id": String($0.index), "corrected_text": $0.text, "decision": "unchanged", "changes": []] as [String: Any]
        }]
        let firstWire = Wire([cleanup])
        let runner = try await KnowledgeStepRunner(writer: f.writer, settings: f.settings, attempt: attempt,
            maximumResponseBytes: 16 * 1024 * 1024, transport: firstWire)
        let corrected = try await TranscriptCleanupGeneration(catalog: .bundled(), runner: runner, profile: f.profile,
            maximumOutputTokens: capability.capability.limits.maximumOutputTokens,
            maximumRequestBytes: 32 * 1024 * 1024).generate(input, segments: segments)
        try f.db.publishTranscriptCleanup(corrected, attempt: attempt, input: input)
        let resumedWire = Wire([expected["resolved"] as! [String: Any]])
        let reopened = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: resumedWire)
        async let first: Void = reopened.resumePending()
        async let second: Void = reopened.resumePending()
        _ = try await (first, second)
        let state = try await reopened.state(episodeID: 1)
        XCTAssertEqual(state.status, "COMPLETED"); XCTAssertEqual(state.bundleID, id)
        let paidCalls = await resumedWire.generationCount; XCTAssertEqual(paidCalls, 1)
        let bodies = await resumedWire.bodies
        XCTAssertFalse(bodies[0].contains("fidelity_mode"))
        XCTAssertTrue(bodies[0].contains("full_corrected_transcript"))
    }

    func testForegroundRecoveryRejectsChangedPromptAndSourceWithoutNetwork() async throws {
        for change in ["prompt", "source"] {
            let f = try CapabilityFixture(); defer { f.clean() }
            let (input, _, _) = try sample(); try installSource(input, f)
            let capability = try f.register(), id = UUID().uuidString
            _ = try reservePending(f, capability: capability, id: id, promptVersion: change == "prompt" ? "obsolete" : nil)
            if change == "source" { try f.db.execute("UPDATE episodes SET title='Changed context' WHERE id=1") }
            let wire = Wire([])
            let service = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: wire)
            try await service.resumePending()
            let state = try await service.state(episodeID: 1)
            XCTAssertEqual(state.status, "FAILED")
            let generated = await wire.generationCount, measured = await wire.countRequests
            XCTAssertEqual(generated, 0); XCTAssertEqual(measured, 0)
        }
    }

    func testSuspendedUnstartedAttemptReopensOnlyFromForegroundAndPreservesConsent() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let (input, _, expected) = try sample(); try installSource(input, f)
        let cleanup: [String: Any] = ["segments": input.sources.enumerated().map { index, source in
            ["segment_id": String(index), "corrected_text": source.text, "decision": "unchanged", "changes": []] as [String: Any]
        }]
        let wire = Wire([cleanup, expected["resolved"] as! [String: Any]]), capability = try f.register()
        let service = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: wire)
        let id = UUID().uuidString
        _ = try reservePending(f, capability: capability, id: id)
        await service.suspend()
        let initial = try await service.state(episodeID: 1)
        XCTAssertEqual(initial.status, "WAITING_FOREGROUND")
        let before = await wire.generationCount; XCTAssertEqual(before, 0)
        do { _ = try await service.start(episodeID: 1, capabilityID: capability.id, requestID: UUID().uuidString, confirmed: true); XCTFail("Background start") }
        catch { XCTAssertEqual(error as? KnowledgeGenerationError, .busy) }
        let reopened = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: wire)
        _ = try await reopened.state(episodeID: 1)
        let afterRead = await wire.generationCount; XCTAssertEqual(afterRead, 0)
        try await reopened.resumePending()
        let completed = try await reopened.state(episodeID: 1)
        XCTAssertEqual(completed.bundleID, id); XCTAssertEqual(completed.status, "COMPLETED")
        XCTAssertEqual(completed.generation, initial.generation)
        try await reopened.resumePending()
        let afterResume = await wire.generationCount; XCTAssertEqual(afterResume, 2)
    }

    func testBackgroundCancellationLeavesUnknownSubmissionAndNeverAutomaticallyResends() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let (input, _, _) = try sample(); try installSource(input, f)
        let wire = Wire([]), capability = try f.register()
        await wire.pauseGeneration(1)
        let service = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: wire)
        let id = UUID().uuidString
        _ = try await service.start(episodeID: 1, capabilityID: capability.id, requestID: id, confirmed: true)
        for _ in 0..<1000 {
            if await wire.paused { break }
            try await Task.sleep(nanoseconds: 1_000_000)
        }
        let paused = await wire.paused; XCTAssertTrue(paused)
        await service.suspend()
        let interrupted = try await service.state(episodeID: 1)
        XCTAssertEqual(interrupted.status, "RESULT_UNKNOWN")
        try await service.resumePending()
        let reopened = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: wire)
        try await reopened.resumePending()
        let count = await wire.generationCount; XCTAssertEqual(count, 1)
        XCTAssertNil(try f.db.currentAIBundle(episodeID: 1))
    }

    func testBackgroundDrainsReceivedBatchThenResumesSameAttemptWithoutResending() async throws {
        let f = try CapabilityFixture(model: "fixture-gemini"); defer { f.clean() }
        let (input, outputs, _) = try sample(); try installSource(input, f)
        let cleanup: [String: Any] = ["segments": input.sources.enumerated().map { index, source in
            ["segment_id": String(index), "corrected_text": source.text, "decision": "unchanged", "changes": []] as [String: Any]
        }]
        let gate = ResponseGate()
        let wire = Wire([cleanup] + outputs, routeEditorial: true, beforeReply: { if $0 == 1 { await gate.hold() } })
        let capability = try f.register()
        let service = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: wire)
        let id = UUID().uuidString
        _ = try await service.start(episodeID: 1, capabilityID: capability.id, requestID: id, confirmed: true)
        await gate.wait()
        await service.prepareForBackground()
        await gate.open(); await service.waitForCurrentWork()
        let paused = try await service.state(episodeID: 1)
        XCTAssertEqual(paused.status, "WAITING_FOREGROUND")
        XCTAssertEqual(paused.taskID, id)
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: id, key: "transcript.cleanup.1")?.status, "SUCCEEDED")
        let before = await wire.generationCount; XCTAssertEqual(before, 1)
        let counts = await wire.countRequests; XCTAssertEqual(counts, 1, "Hidden app must not start another external measurement")
        try await service.resumePending()
        let complete = try await service.state(episodeID: 1)
        XCTAssertEqual(complete.status, "COMPLETED"); XCTAssertEqual(complete.taskID, id)
        let total = await wire.generationCount; XCTAssertEqual(total, 7)
        XCTAssertEqual(try f.db.correctedTranscript(episodeID: 1)?.id, id)
    }

    func testNativeProcessingRunsASRToAllSevenOutputsWithoutAnyPageTimer() async throws {
        let f = try CapabilityFixture(model: "fixture-gemini"); defer { f.clean() }
        let (input, outputs, _) = try sample()
        let prior = try XCTUnwrap(f.db.transcript(episodeID: 1))
        try f.db.deleteTranscript(episodeID: 1, expectedRevision: prior.revision, confirmed: true)
        let config = ProviderConfiguration(id: UUID().uuidString, scope: .asr, provider: .assemblyAI,
            name: "Synthetic ASR", baseURL: "https://example.invalid/v2", model: "fixture", enabled: true)
        let profile = try await f.settings.save(config, expectedRevision: nil, credential: .replace("synthetic-only"))
        let adapter = FlowASR(.init(rawResponse: Data("{}".utf8), spans: input.sources.map {
            let time = ($0.startSeconds as! NSNumber).doubleValue
            return .init(start: time, end: time + 1, text: $0.text, speaker: nil)
        }, language: "zh"))
        let asr = try ASRTaskService(databaseURL: f.writer.url, providers: f.settings, adapter: adapter, media: FlowMedia())
        let cleanup: [String: Any] = ["segments": input.sources.enumerated().map { index, source in
            ["segment_id": String(index), "corrected_text": source.text, "decision": "unchanged", "changes": []] as [String: Any]
        }]
        let wire = Wire([cleanup] + outputs, routeEditorial: true)
        let knowledge = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: wire)
        // Scene invisibility is not a reason to pause a system-granted execution.
        await knowledge.prepareForBackground()
        let service = try EpisodeProcessingService(writer: f.writer, asr: asr, knowledge: knowledge)
        let cap = try f.register(), id = UUID().uuidString, asrID = UUID().uuidString
        let request = EpisodeProcessingRequest(episodeID: 1, requestID: id, capabilityID: cap.id,
            asrTaskID: asrID, asrProviderID: config.id, asrProviderRevision: profile.revision)
        _ = try await service.enqueue(request, confirmed: true)
        let before = await wire.generationCount; XCTAssertEqual(before, 0)
        let final = try await service.execute(id: id)
        XCTAssertEqual(final.status, "SUCCEEDED")
        XCTAssertEqual(try f.db.currentAIBundle(episodeID: 1)?.attempt.id, id)
        XCTAssertEqual(try f.db.transcript(episodeID: 1)?.taskID, asrID)
        let generations = await wire.generationCount, submits = await adapter.submissions
        XCTAssertEqual(generations, 7); XCTAssertEqual(submits, 1)
        _ = try await service.enqueue(request, confirmed: true)
        _ = try await service.execute(id: id)
        let after = await wire.generationCount; XCTAssertEqual(after, generations, "Lost bridge acknowledgement must not replay")
        let source = try XCTUnwrap(f.db.transcript(episodeID: 1))
        XCTAssertEqual(try f.db.transcriptSegments(episodeID: 1, taskID: source.taskID, offset: 0, limit: 500).map(\.text), input.sources.map(\.text))
    }

    func testNativeChainExpiryRequiresExplicitResumeAndKeepsTheSameIdentity() async throws {
        let f = try CapabilityFixture(model: "fixture-gemini"); defer { f.clean() }
        let (input, outputs, _) = try sample(); try installSource(input, f)
        let cleanup: [String: Any] = ["segments": input.sources.enumerated().map { index, source in
            ["segment_id": String(index), "corrected_text": source.text, "decision": "unchanged", "changes": []] as [String: Any]
        }]
        let gate = ResponseGate(), wire = Wire([cleanup] + outputs, routeEditorial: true, beforeCount: { if $0 == 1 { await gate.hold() } })
        let knowledge = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: wire)
        let adapter = FlowASR(.init(rawResponse: Data("{}".utf8), spans: [.init(start: 0, end: 1, text: "unused", speaker: nil)], language: "en"))
        let asr = try ASRTaskService(databaseURL: f.writer.url, providers: f.settings, adapter: adapter, media: FlowMedia())
        let flow = try EpisodeProcessingService(writer: f.writer, asr: asr, knowledge: knowledge)
        let id = UUID().uuidString
        _ = try await flow.enqueue(.init(episodeID: 1, requestID: id, capabilityID: f.register().id), confirmed: true)
        let work = Task { try await flow.execute(id: id) }
        await gate.wait(); work.cancel()
        let suspension = Task { await flow.suspend() }
        await gate.waitForCancellation(); await gate.open()
        await suspension.value
        let paused = try await work.value; XCTAssertEqual(paused.status, "PAUSED")
        try await knowledge.resumePending()
        let before = await wire.generationCount; XCTAssertEqual(before, 0, "Scene activation must not restart a system-cancelled managed chain")
        _ = try await flow.execute(id: id)
        let stillPaused = try await flow.state(id: id); XCTAssertEqual(stillPaused.status, "PAUSED")
        let resumed = try await flow.execute(id: id, resume: true)
        XCTAssertEqual(resumed.status, "SUCCEEDED")
        let after = await wire.generationCount; XCTAssertEqual(after, 7)
        XCTAssertEqual(try f.db.currentAIBundle(episodeID: 1)?.attempt.id, id)
    }

    func testNativeChainRelaunchPreservesUnknownSubmissionWithoutResending() async throws {
        let f = try CapabilityFixture(model: "fixture-gemini"); defer { f.clean() }
        let (input, _, _) = try sample(); try installSource(input, f)
        let wire = Wire([[:]], failAt: 1)
        let knowledge = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: wire)
        let adapter = FlowASR(.init(rawResponse: Data("{}".utf8), spans: [.init(start: 0, end: 1, text: "unused", speaker: nil)], language: "en"))
        let asr = try ASRTaskService(databaseURL: f.writer.url, providers: f.settings, adapter: adapter, media: FlowMedia())
        let flow = try EpisodeProcessingService(writer: f.writer, asr: asr, knowledge: knowledge)
        let id = UUID().uuidString
        _ = try await flow.enqueue(.init(episodeID: 1, requestID: id, capabilityID: f.register().id), confirmed: true)
        let failed = try await flow.execute(id: id)
        XCTAssertEqual(failed.status, "RESULT_UNKNOWN")
        let calls = await wire.generationCount; XCTAssertEqual(calls, 1)
        // Crash window: the child result was persisted before the root status.
        try f.db.updateProcessingJob(id, status: "GENERATING")
        let reopenedKnowledge = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: wire)
        let reopened = try EpisodeProcessingService(writer: f.writer, asr: asr, knowledge: reopenedKnowledge)
        let recovered = try await reopened.execute(id: id)
        XCTAssertEqual(recovered.status, "RESULT_UNKNOWN")
        XCTAssertEqual(try f.db.processingJob(id: id)?.status, "RESULT_UNKNOWN")
        _ = try await reopened.execute(id: id, resume: true)
        let after = await wire.generationCount; XCTAssertEqual(after, calls)
        XCTAssertNil(try f.db.currentAIBundle(episodeID: 1))
    }

    func testServiceRunsNonGeminiCleanupThenDirectAndPublishesWholeBundle() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let (input, _, expected) = try sample(); try installSource(input, f)
        let cleanup: [String: Any] = ["segments": input.sources.enumerated().map { index, source in
            ["segment_id": String(index), "corrected_text": source.text, "decision": "unchanged", "changes": []] as [String: Any]
        }]
        let wire = Wire([cleanup, expected["resolved"] as! [String: Any]]), capability = try f.register()
        let service = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: wire)
        let choices = try await service.models(); XCTAssertTrue(choices.isEmpty)
        let id = UUID().uuidString
        _ = try await service.start(episodeID: 1, capabilityID: capability.id, requestID: id, confirmed: true)
        await service.waitForCurrentWork()
        let state = try await service.state(episodeID: 1)
        XCTAssertEqual(state.status, "COMPLETED"); XCTAssertEqual(state.bundleID, id)
        XCTAssertNotNil(try f.db.correctedTranscript(episodeID: 1))
        let document = try await service.document(episodeID: 1, bundleID: id)
        XCTAssertTrue(document.promptVersion.hasPrefix("cleanup-direct-map-v1:"))
        XCTAssertTrue(try f.db.query("SELECT step_key FROM knowledge_steps WHERE step_key LIKE 'spine.%'").isEmpty)
        _ = try await service.start(episodeID: 1, capabilityID: capability.id, requestID: id, confirmed: true)
        let calls = await wire.generationCount; XCTAssertEqual(calls, 2)
        let bodies = await wire.bodies
        XCTAssertTrue(bodies[1].contains("transcript_corrected_ai"))
        XCTAssertTrue(bodies[1].contains("full_corrected_transcript"))
    }

    private func mapSample() throws -> (KnowledgeSpineGeneration.Input, [[String: Any]]) {
        let (input, _, expected) = try sample(), resolved = expected["resolved"] as! [String: Any]
        let separated = KnowledgeSpineGeneration.Input(episodeTitle: input.episodeTitle,
            transcript: input.sources.map(\.text).joined(separator: "\n\n"), languageInstructions: input.languageInstructions,
            sourceMeta: input.sourceMeta, sources: input.sources)
        let root = resolved["mindmap"] as! [String: Any], chapters = root["children"] as! [[String: Any]]
        let outline = resolved["outline"] as! [[String: Any]]
        let outputs = (0..<2).map { index -> [String: Any] in
            var output = resolved, mindmap = root
            mindmap["children"] = [chapters[index]]; output["mindmap"] = mindmap; output["outline"] = [outline[index]]
            return output
        }
        return (separated, outputs + [resolved])
    }

    private func directGraph(_ f: CapabilityFixture, _ attempt: AIBundleAttempt, _ wire: Wire) async throws -> KnowledgeDirectGeneration {
        try await .init(catalog: .bundled(), runner: KnowledgeStepRunner(writer: f.writer, settings: f.settings,
            attempt: attempt, maximumResponseBytes: 1_000_000, transport: wire), profile: f.profile,
            maximumOutputTokens: 20, maximumRequestBytes: 1_000_000)
    }

    func testDirectBudgetFallsBackBeforeGenerationAndMapReduceResumesWithoutReplaying() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), (input, outputs) = try mapSample()
        let wire = Wire(outputs, routeBudget: "twoMaps"), graph = try await directGraph(f, attempt, wire)
        let first = try await graph.generate(input), second = try await graph.generate(input)
        XCTAssertEqual(first, second)
        let calls = await wire.generationCount, bodies = await wire.bodies
        XCTAssertEqual(calls, 3)
        XCTAssertTrue(bodies[0].contains("<knowledge_map_chunk>")); XCTAssertTrue(bodies[1].contains("<knowledge_map_chunk>"))
        XCTAssertTrue(bodies[2].contains("<knowledge_map_results>"))
        let firstRequest = try JSONSerialization.jsonObject(with: Data(bodies[0].utf8)) as! [String: Any]
        let firstInput = firstRequest["input"] as! String
        let metaStart = try XCTUnwrap(firstInput.range(of: "来源元数据：\n"))
        let metaEnd = try XCTUnwrap(firstInput.range(of: "\n\n", range: metaStart.upperBound..<firstInput.endIndex))
        let meta = try JSONSerialization.jsonObject(with: Data(firstInput[metaStart.upperBound..<metaEnd.lowerBound].utf8)) as! [String: Any]
        XCTAssertNil(meta["source_time_anchors"], "No unrelated full-episode time allowance in chunk metadata")
        XCTAssertEqual((meta["transcript_anchors"] as! [[String: Any]]).map { ($0["start_seconds"] as! NSNumber).doubleValue }, [1.5, 9])
        XCTAssertNil(try f.db.knowledgeStep(attemptID: attempt.id, key: "knowledge.direct"))
        for index in 1...2 {
            let id = try XCTUnwrap(f.db.knowledgeStep(attemptID: attempt.id, key: "knowledge.map." + String(index))?.runID)
            XCTAssertTrue(bodies[2].contains(id), "Reduction must identify actual durable map runs")
        }
        let decoded = try bodies.prefix(2).map { try JSONSerialization.jsonObject(with: Data($0.utf8)) as! [String: Any] }
        let sent = decoded.map { $0["input"] as! String }.joined()
        for source in input.sources { XCTAssertTrue(sent.contains(KnowledgeTextContract.trim(source.text))) }
        XCTAssertNil(try f.db.currentAIBundle(episodeID: 1), "Only the episode service publishes")
    }

    func testMapTimeoutKeepsCheckpointsAndDoesNotResendUnknown() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), (input, outputs) = try mapSample()
        let wire = Wire(outputs, failAt: 2, routeBudget: "twoMaps")
        for expected in ["generationFailed", "resultUnknown"] {
            do { _ = try await directGraph(f, attempt, wire).generate(input); XCTFail("Unknown map replayed") }
            catch { XCTAssertEqual(String(describing: error), expected) }
        }
        let calls = await wire.generationCount; XCTAssertEqual(calls, 2)
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "knowledge.map.1")?.status, "SUCCEEDED")
        XCTAssertEqual(try f.db.knowledgeEpisodeState(episodeID: 1).status, "RESULT_UNKNOWN")
        XCTAssertNil(try f.db.knowledgeStep(attemptID: attempt.id, key: "knowledge.reduce"))
    }

    func testReduceBudgetStopsWithoutTruncatingOrErasingMaps() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), (input, outputs) = try mapSample()
        let wire = Wire(outputs, routeBudget: "reduceTooLarge")
        do { _ = try await directGraph(f, attempt, wire).generate(input); XCTFail("Oversized reduce sent") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .inputLimit) }
        let calls = await wire.generationCount; XCTAssertEqual(calls, 2)
        XCTAssertEqual(try f.db.query("SELECT status FROM knowledge_steps ORDER BY step_key"), [["SUCCEEDED"], ["SUCCEEDED"]])
        XCTAssertNil(try f.db.currentAIBundle(episodeID: 1))
    }

    func testReduceCannotInventChapterTimeEvenWhenPresentInOriginalSources() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), (input, original) = try mapSample()
        var outputs = original, reduced = outputs[2], outline = reduced["outline"] as! [[String: Any]]
        var root = reduced["mindmap"] as! [String: Any], chapters = root["children"] as! [[String: Any]]
        // 9 exists in the source, but maps selected 1.5 and 20 as chapter boundaries.
        outline[0]["start_seconds"] = 9; chapters[0]["timestamp"] = 9
        root["children"] = chapters; reduced["mindmap"] = root; reduced["outline"] = outline; outputs[2] = reduced
        let wire = Wire(outputs + [reduced], routeBudget: "twoMaps")
        do { _ = try await directGraph(f, attempt, wire).generate(input); XCTFail("Invented reduce boundary accepted") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .invalidOutput) }
        XCTAssertEqual(try f.db.knowledgeStep(attemptID: attempt.id, key: "knowledge.reduce")?.status, "FAILED")
        let calls = await wire.generationCount; XCTAssertEqual(calls, 4)
    }

    func testInvalidDirectOutputCannotStartMapAsAnAutomaticPaidRetry() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id), (input, _, _) = try sample(), wire = Wire([[:], [:]])
        do { _ = try await directGraph(f, attempt, wire).generate(input); XCTFail("Invalid output accepted") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .invalidOutput) }
        XCTAssertEqual(try f.db.query("SELECT step_key FROM knowledge_steps ORDER BY step_key"), [["knowledge.direct"], ["knowledge.direct.correction"]])
        let calls = await wire.generationCount; XCTAssertEqual(calls, 2, "One correction in the same route; no map fallback")
    }

    func testEpisodeServiceMapPublishesAndOversizedReduceFailsWithoutReplacingPreviousBundle() async throws {
        for tooLarge in [false, true] {
            let f = try CapabilityFixture(); defer { f.clean() }
            let (input, outputs) = try mapSample(); try installSource(input, f)
            let capability = try f.register(), old = try f.reserve(capability.id), oldEnvelope = try f.envelope("Previous")
            try f.db.stageAIBundle(id: old.id, envelope: oldEnvelope); try f.db.publishAIBundle(id: old.id)
            let cleanup: [String: Any] = ["segments": input.sources.enumerated().map { index, source in
                ["segment_id": String(index), "corrected_text": source.text, "decision": "unchanged", "changes": []] as [String: Any]
            }]
            let wire = Wire([cleanup] + outputs, routeBudget: tooLarge ? "reduceTooLarge" : "twoMaps")
            let service = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: wire)
            let id = UUID().uuidString
            _ = try await service.start(episodeID: 1, capabilityID: capability.id, requestID: id, confirmed: true)
            await service.waitForCurrentWork()
            let state = try await service.state(episodeID: 1)
            XCTAssertEqual(state.status, tooLarge ? "FAILED" : "COMPLETED")
            XCTAssertEqual(state.bundleID, tooLarge ? old.id : id)
            if tooLarge { XCTAssertEqual(try f.db.currentAIBundle(episodeID: 1)?.envelope, oldEnvelope) }
            XCTAssertEqual(try f.db.query("SELECT status FROM knowledge_steps WHERE step_key LIKE 'knowledge.map.%' AND attempt_id=?", [id]),
                tooLarge ? [["SUCCEEDED"], ["SUCCEEDED"]] : [["RETIRED"], ["RETIRED"]],
                "A known failure retains validated maps for explicit retry; complete publication retires intermediates")
            let cached = try f.db.query("SELECT step_key FROM knowledge_steps WHERE attempt_id=? AND output_json IS NOT NULL", [id])
            XCTAssertEqual(cached.count, tooLarge ? 3 : 0, "Only the successful cleanup and two maps can remain")
            XCTAssertNotNil(try f.db.correctedTranscript(episodeID: 1))
            let calls = await wire.generationCount; XCTAssertEqual(calls, tooLarge ? 3 : 4)
        }
    }

    func testLongTranscriptSelectsMapWithoutAttemptingDirect() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let attempt = try f.reserve(f.register().id)
        let text = String(repeating: "Long source sentence. ", count: 8000)
        let input = KnowledgeSpineGeneration.Input(episodeTitle: "Long fixture", transcript: text,
            languageInstructions: "Keep English", sourceMeta: ["episode_id": 1], sources: [.init(id: "0", text: text, startSeconds: 0)])
        let output: [String: Any] = ["summary": "Synthetic test output", "takeaways": [], "outline": [
            ["title": "Long source", "preview": "Synthetic preview", "start_seconds": NSNull()]],
            "mindmap": ["name": "Long fixture", "children": [["name": "Long source", "timestamp": NSNull(),
                "children": [["name": "Topic", "children": ["Synthetic fact"]]]]]],
            "keywords": [], "highlights": [], "qa": [], "coverage": []]
        // Desktop `build_knowledge_map_chunks` packs 48,000-character chunks; one map request per chunk, then reduce.
        let chunkCount = try KnowledgeMapChunks.build(sections: KnowledgeDirectSources.sections(text), outline: []).count
        XCTAssertGreaterThan(chunkCount, 1)
        let wire = Wire(Array(repeating: output, count: chunkCount + 1))
        _ = try await directGraph(f, attempt, wire).generate(input)
        XCTAssertNil(try f.db.knowledgeStep(attemptID: attempt.id, key: "knowledge.direct"))
        let bodies = await wire.bodies; XCTAssertEqual(bodies.count, chunkCount + 1)
        XCTAssertTrue(bodies.dropLast().allSatisfy { $0.contains("<knowledge_map_chunk>") })
        XCTAssertTrue(bodies.last!.contains("<knowledge_map_results>"))
    }
}
