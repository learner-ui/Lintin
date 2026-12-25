import Foundation
import XCTest
@testable import LintinCore

/// Synthetic transport and in-memory secrets only; no network, system Keychain or paid request.
final class ClipAIServiceTests: XCTestCase {
    private actor Wire: ProviderHTTPTransport {
        private var outputs: [String]
        private(set) var paths: [String] = []
        private(set) var inputs: [String] = []
        let responseHook: (@Sendable () throws -> Void)?
        init(outputs: [String], responseHook: (@Sendable () throws -> Void)? = nil) { self.outputs = outputs; self.responseHook = responseHook }
        func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
            paths.append(try XCTUnwrap(request.url?.path))
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
            inputs.append(try XCTUnwrap(body["input"] as? String))
            if request.url?.path.hasSuffix("/input_tokens") == true {
                return .init(data: Data("{\"object\":\"response.input_tokens\",\"input_tokens\":80}".utf8), status: 200)
            }
            try responseHook?()
            let text = outputs.isEmpty ? "{}" : outputs.removeFirst()
            let envelope: [String: Any] = ["id": "resp_fixture", "object": "response", "status": "completed",
                "error": NSNull(), "incomplete_details": NSNull(), "output": [
                    ["id": "msg_fixture", "type": "message", "role": "assistant", "status": "completed",
                     "content": [["type": "output_text", "text": text]]]]]
            return .init(data: try JSONSerialization.data(withJSONObject: envelope), status: 200)
        }
    }

    /// A published record with a placeholder file name; summaries and plans never read Clip audio.
    private func insertClip(_ f: CapabilityFixture, start: Double, end: Double) throws -> String {
        let id = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        try f.db.recordClipOperation(clipID: id, kind: "publish")
        try f.db.publishClip(ClipPublication(id: id, episodeID: 1, start: start, end: end, title: "片段", fileName: id + ".m4a",
            byteCount: 1, duration: end - start, requestID: nil, createdAt: LibraryDatabase.clipTimestamp()))
        return id
    }

    func testPromptInputJSONMatchesPythonDumpsBytes() {
        let value = PromptInputJSON.object([
            ("b", .array([.number(0), .number(2.5), .number(1e-05), .number(1e16), .number(123.456), .integer(7), .null, .bool(true), .bool(false)])),
            ("a", .string("引号\"反斜杠\\ 换行\n制表\t控制\u{01} emoji😀 /slash")),
            ("c", .object([("z", .integer(1)), ("y", .object([("x", .number(-0.5))]))])),
        ])
        XCTAssertEqual(value.encoded(), #"{"b": [0.0, 2.5, 1e-05, 1e+16, 123.456, 7, null, true, false], "a": "引号\"反斜杠\\ 换行\n制表\t控制\u0001 emoji😀 /slash", "c": {"z": 1, "y": {"x": -0.5}}}"#)
        XCTAssertEqual(value.encoded(sortKeys: true), #"{"a": "引号\"反斜杠\\ 换行\n制表\t控制\u0001 emoji😀 /slash", "b": [0.0, 2.5, 1e-05, 1e+16, 123.456, 7, null, true, false], "c": {"y": {"x": -0.5}, "z": 1}}"#)
    }

    func testSummarySendsOnlyClipEvidenceValidatesAndReusesTheSameEvidence() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let record = try f.register()
        let clip = try insertClip(f, start: 0, end: 2)
        let wire = Wire(outputs: [#"{"title": " 标题 ", "points": [" 要点一 "]}"#])
        let service = try ClipSummaryService(writer: f.writer, settings: f.settings, transport: wire)
        let first = try await service.generate(clipID: clip, requestID: UUID().uuidString, capabilityID: record.id, confirmed: true)
        XCTAssertEqual(first.status, "SUCCEEDED")
        XCTAssertEqual(first.summary, ClipSummaryOutput(title: "标题", points: ["要点一"]))
        let paths = await wire.paths, inputs = await wire.inputs
        XCTAssertEqual(paths, ["/v1/responses/input_tokens", "/v1/responses"])
        let expected = #"{"end_seconds": 2.0, "sentences": [{"end_seconds": 2.0, "id": 0, "speaker": null, "start_seconds": 0.0, "text": "Synthetic source"}], "start_seconds": 0.0}"#
        XCTAssertEqual(inputs.last, "<clip>\n" + expected + "\n</clip>")
        let again = try await service.generate(clipID: clip, requestID: UUID().uuidString, capabilityID: record.id, confirmed: true)
        XCTAssertEqual(again, first)
        let after = await wire.paths
        XCTAssertEqual(after.count, 2, "identical evidence reuses the success instead of another paid request")
        let reopened = try await ClipSummaryService(writer: f.writer, settings: f.settings, transport: wire).state(clipID: clip)
        XCTAssertEqual(reopened, first)
    }

    func testSummaryRefusesBeforeAnyRequestWithoutConfirmationModelOrTranscript() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let record = try f.register()
        let clip = try insertClip(f, start: 0, end: 2), silent = try insertClip(f, start: 5, end: 7)
        let wire = Wire(outputs: [])
        let service = try ClipSummaryService(writer: f.writer, settings: f.settings, transport: wire)
        for (id, capability, confirmed, expected) in [(clip, record.id, false, ClipSummaryError.confirmationRequired),
                                                      (clip, UUID().uuidString, true, .modelUnavailable),
                                                      (silent, record.id, true, .noTranscript)] {
            do { _ = try await service.generate(clipID: id, requestID: UUID().uuidString, capabilityID: capability, confirmed: confirmed); XCTFail("\(expected)") }
            catch { XCTAssertEqual(error as? ClipSummaryError, expected) }
        }
        let paths = await wire.paths
        XCTAssertEqual(paths, [])
        let state = try await service.state(clipID: clip)
        XCTAssertEqual(state, .notStarted)
    }

    func testInvalidOutputFailsOnceStaleEvidenceAndInterruptedRunsNeverResend() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let record = try f.register()
        let clip = try insertClip(f, start: 0, end: 2)
        let wire = Wire(outputs: [#"{"title": "标题", "points": ["1","2","3","4","5","6","7"]}"#, #"{"title": "新标题", "points": ["新要点"]}"#])
        let service = try ClipSummaryService(writer: f.writer, settings: f.settings, transport: wire)
        let request = UUID().uuidString
        let failed = try await service.generate(clipID: clip, requestID: request, capabilityID: record.id, confirmed: true)
        XCTAssertEqual(failed.status, "FAILED"); XCTAssertEqual(failed.error, ClipSummaryService.failedError)
        var paths = await wire.paths
        XCTAssertEqual(paths.count, 2, "no automatic paid retry")
        do { _ = try await service.generate(clipID: clip, requestID: request, capabilityID: record.id, confirmed: true); XCTFail("ended") }
        catch { XCTAssertEqual(error as? ClipSummaryError, .attemptEnded) }
        let succeeded = try await service.generate(clipID: clip, requestID: UUID().uuidString, capabilityID: record.id, confirmed: true)
        XCTAssertEqual(succeeded.summary?.title, "新标题")
        // Replacing the source transcript changes the evidence: the old summary is stale, not shown.
        try f.db.execute("PRAGMA foreign_keys=OFF")
        try f.db.execute("DROP TRIGGER transcript_segment_no_update")
        try f.db.execute("UPDATE transcript_segments SET text='Replaced source' WHERE episode_id=1")
        let stale = try await service.state(clipID: clip)
        XCTAssertEqual(stale.status, "STALE"); XCTAssertNil(stale.summary)
        try f.db.execute("UPDATE transcript_segments SET text='Synthetic source' WHERE episode_id=1")
        try f.db.execute("UPDATE clip_summaries SET status='RUNNING',summary_json=NULL,run_id=NULL WHERE clip_id=?", [clip])
        let restarted = try ClipSummaryService(writer: f.writer, settings: f.settings, transport: wire)
        let interrupted = try await restarted.state(clipID: clip)
        XCTAssertEqual(interrupted.status, "FAILED"); XCTAssertEqual(interrupted.error, ClipSummaryService.interruptedError)
        paths = await wire.paths
        XCTAssertEqual(paths.count, 4, "restart exposes the unknown outcome without sending again")
    }

    private func units(_ count: Int, spacing: Double = 5) -> [ClipBoundaryPlan.Unit] {
        (0..<count).map { .init(id: $0 * 2, text: "句\($0)", start: Double($0) * spacing, end: Double($0) * spacing + spacing - 0.5,
                                speaker: $0 % 2 == 0 ? "A" : nil) }
    }

    func testBoundaryPlanFollowsDesktopWindowFocusAndOutputRules() throws {
        let all = units(150)
        let plan = try ClipBoundaryPlan(units: all, anchorID: 120)   // index 60
        XCTAssertEqual(plan.candidates.first?.id, 40, "40 units before the anchor")
        XCTAssertEqual(plan.candidates.last?.id, 238, "60 units after the anchor, bounded by the list")
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(plan.source.utf8)) as? [String: Any])
        XCTAssertEqual(object["focus_start_id"] as? Int, 92); XCTAssertEqual(object["focus_end_id"] as? Int, 158)
        XCTAssertEqual(object["has_before"] as? Bool, true); XCTAssertEqual(object["has_after"] as? Bool, true)
        XCTAssertTrue(plan.source.hasPrefix(#"{"anchor_id": 120, "focus_start_id": 92, "focus_end_id": 158, "sentences": [{"id": 40, "text": "句20", "start_seconds": 100.0, "end_seconds": 104.5, "speaker": "A"}"#))
        func output(_ json: String) throws -> Any { try JSONSerialization.jsonObject(with: Data(json.utf8)) }
        let chosen = try plan.validate(try output(#"{"start_id": 116, "end_id": 124, "complete": true}"#))
        XCTAssertEqual(plan.range(start: chosen.start, end: chosen.end, runID: "r"), ClipRange(start_seconds: 290, end_seconds: 314.5, run_id: "r"))
        for invalid in [#"{"start_id": 116, "end_id": 124, "complete": false}"#, #"{"start_id": 116, "end_id": 124, "complete": 1}"#,
                        #"{"start_id": "116", "end_id": 124, "complete": true}"#, #"{"start_id": 116.0, "end_id": 124, "complete": true}"#,
                        #"{"start_id": 117, "end_id": 124, "complete": true}"#, #"{"start_id": 122, "end_id": 124, "complete": true}"#,
                        #"{"end_id": 124, "complete": true}"#] {
            XCTAssertThrowsError(try plan.validate(try output(invalid)), invalid)
        }
        // A range longer than ten minutes is rejected even when every unit is valid.
        let wide = try ClipBoundaryPlan(units: units(150, spacing: 10), anchorID: 120)
        XCTAssertEqual(wide.candidates.first?.id, 60); XCTAssertEqual(wide.candidates.last?.id, 180)
        XCTAssertThrowsError(try wide.validate(try output(#"{"start_id": 60, "end_id": 180, "complete": true}"#)))
        XCTAssertNoThrow(try wide.validate(try output(#"{"start_id": 100, "end_id": 140, "complete": true}"#)))
        // Units farther than five minutes from the anchor are not offered; missing anchors fail before any request.
        let sparse = try ClipBoundaryPlan(units: units(10, spacing: 200), anchorID: 8)
        XCTAssertEqual(sparse.candidates.map(\.id), [4, 6, 8, 10, 12])
        XCTAssertThrowsError(try ClipBoundaryPlan(units: all, anchorID: 121)) { XCTAssertEqual($0 as? ClipBoundaryError, .anchorUnavailable) }
    }

    func testBoundaryServiceReusesIdenticalValidatedSuccessAndMarksInterruptedRequestsUnknown() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let record = try f.register()
        let wire = Wire(outputs: [#"{"start_id": 0, "end_id": 0, "complete": true}"#])
        let service = try ClipBoundaryService(writer: f.writer, settings: f.settings, transport: wire)
        let range = try await service.plan(episodeID: 1, anchorID: 0, capabilityID: record.id, confirmed: true)
        XCTAssertEqual(range.start_seconds, 0); XCTAssertEqual(range.end_seconds, 2)
        let cached = try await service.plan(episodeID: 1, anchorID: 0, capabilityID: record.id, confirmed: true)
        XCTAssertEqual(cached, range)
        var paths = await wire.paths
        XCTAssertEqual(paths.count, 2, "an identical complete request reuses its validated success")
        do { _ = try await service.plan(episodeID: 1, anchorID: 0, capabilityID: record.id, confirmed: false); XCTFail("confirm") }
        catch { XCTAssertEqual(error as? ClipBoundaryError, .confirmationRequired) }
        do { _ = try await service.plan(episodeID: 1, anchorID: 0, capabilityID: UUID().uuidString, confirmed: true); XCTFail("model") }
        catch { XCTAssertEqual(error as? ClipBoundaryError, .modelUnavailable) }
        try f.db.execute("INSERT INTO clip_boundary_runs(id,episode_id,request_fingerprint,status,capability_id,created_at) VALUES('x',1,'f','IN_FLIGHT',?,1)", [record.id])
        _ = try ClipBoundaryService(writer: f.writer, settings: f.settings, transport: wire)
        XCTAssertEqual(try f.db.query("SELECT status FROM clip_boundary_runs WHERE id='x'"), [["RESULT_UNKNOWN"]])
        paths = await wire.paths
        XCTAssertEqual(paths.count, 2)
    }

    func testRepairedClipAnchorsUseWordTimesAndRejectStaleProjectionBeforeRequests() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        try TranscriptReadingFixture.seed(f)
        let record = try f.register(), source = try XCTUnwrap(f.db.displayTranscript(episodeID: 1))
        let wire = Wire(outputs: [#"{"start_id":1,"end_id":2,"complete":true}"#])
        let service = try ClipBoundaryService(writer: f.writer, settings: f.settings, transport: wire)
        for id in [nil, UUID().uuidString] {
            do { _ = try await service.plan(episodeID: 1, anchorID: 1, capabilityID: record.id, confirmed: true, projectionID: id); XCTFail("stale anchor") }
            catch { XCTAssertEqual(error as? ClipBoundaryError, .anchorUnavailable) }
        }
        let refused = await wire.paths; XCTAssertEqual(refused.count, 0)
        let range = try await service.plan(episodeID: 1, anchorID: 1, capabilityID: record.id, confirmed: true, projectionID: source.projectionID)
        XCTAssertEqual(range.start_seconds, 10.27); XCTAssertEqual(range.end_seconds, 22.27)
        let inputs = await wire.inputs
        XCTAssertTrue(try XCTUnwrap(inputs.last).contains("第二句话在十秒之后。"))
    }

    func testLateClipResponseCannotBindToAReplacedReadingProjection() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        try TranscriptReadingFixture.seed(f)
        let record = try f.register(), source = try XCTUnwrap(f.db.displayTranscript(episodeID: 1)), writer = f.writer
        let wire = Wire(outputs: [#"{"start_id":1,"end_id":2,"complete":true}"#], responseHook: {
            let db = try LibraryDatabase(url: writer.url, writer: writer)
            try db.execute("UPDATE transcript_corrected SET id=? WHERE episode_id=1", [UUID().uuidString])
        })
        let service = try ClipBoundaryService(writer: f.writer, settings: f.settings, transport: wire)
        do { _ = try await service.plan(episodeID: 1, anchorID: 1, capabilityID: record.id, confirmed: true, projectionID: source.projectionID); XCTFail("late response") }
        catch { XCTAssertEqual(error as? KnowledgeStageError, .authorityRejected) }
        XCTAssertEqual(try f.db.query("SELECT status FROM clip_boundary_runs"), [["FAILED"]])
    }

    func testCreationChecksTheModelBeforeCuttingAndReplaysWithoutASecondCut() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let record = try f.register()
        let tone = f.root.appendingPathComponent("tone.m4a")
        try writeTestTone(seconds: 6, to: tone)
        let episode = try await AudioImportService(databaseURL: f.writer.url, writer: f.writer).importAudio(from: tone, title: "导入")
        let wire = Wire(outputs: [])
        let clips = try ClipService(writer: f.writer)
        let summaries = try ClipSummaryService(writer: f.writer, settings: f.settings, transport: wire)
        let creation = try ClipCreationService(writer: f.writer, clips: clips, summaries: summaries)
        do {
            _ = try await creation.create(requestID: UUID().uuidString, episodeID: episode, start: 1, end: 3, title: "片段",
                                          capabilityID: UUID().uuidString, confirmed: true)
            XCTFail("model")
        } catch { XCTAssertEqual(error as? ClipSummaryError, .modelUnavailable) }
        let none = try await clips.list()
        XCTAssertEqual(none, [], "no media is cut before the model is known to be usable")
        let request = UUID().uuidString
        let created = try await creation.create(requestID: request, episodeID: episode, start: 1, end: 3, title: "片段",
                                                capabilityID: record.id, confirmed: true)
        XCTAssertEqual(created.summary_status, "NOT_STARTED")
        XCTAssertEqual(created.summary_error, "此片段没有逐字稿，未生成摘要。", "the Clip exists even though its summary could not start")
        let replay = try await creation.create(requestID: request, episodeID: episode, start: 1, end: 3, title: "片段",
                                               capabilityID: record.id, confirmed: true)
        XCTAssertEqual(replay.clip.id, created.clip.id)
        let listed = try await clips.list()
        XCTAssertEqual(listed.count, 1)
        let paths = await wire.paths
        XCTAssertEqual(paths, [])
    }
}
