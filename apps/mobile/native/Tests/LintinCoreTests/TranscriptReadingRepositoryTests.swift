import CryptoKit
import Foundation
import XCTest
@testable import LintinCore

/// Reproduce pre-word-segmentation storage only in an isolated temporary DB.
enum TranscriptReadingFixture {
    static let texts = ["第一句话保留真实时间。", "第二句话位于十秒之后。", "第三句话在中间。", "第四句话在结束之前。"]
    static let starts = [0.27, 10.27, 20.27, 40.27]
    static func seed(_ f: CapabilityFixture, corrected: Bool = true, raw supplied: Data? = nil,
                     canonical suppliedRows: [TranscriptSegment]? = nil, correction: String? = nil) throws {
        let raw = try supplied ?? JSONSerialization.data(withJSONObject: ["status": "completed", "text": texts.joined(), "words":
            texts.enumerated().map { ["text": $0.element, "start": starts[$0.offset] * 1000,
                                     "end": (starts[$0.offset] + 2) * 1000, "speaker": "A"] }])
        let rows = suppliedRows ?? [.init(index: 0, start: starts[0], end: starts.last! + 2, text: texts.joined(), speaker: "A")]
        try f.db.transaction {
            let previous = try XCTUnwrap(f.db.latestASRTask(episodeID: 1)), id = UUID().uuidString
            _ = try f.db.reserveASR(id: id, episodeID: 1, provider: previous.provider, providerRevision: previous.providerRevision, confirmed: true)
            _ = try f.db.beginASRSubmission(id: id)
            _ = try f.db.publishASRTranscript(id: id, result: .init(rawResponse: raw,
                spans: rows.map { .init(start: $0.start, end: $0.end, text: $0.text, speaker: $0.speaker) }, language: "zh"))
            if corrected {
                let source = try XCTUnwrap(f.db.transcript(episodeID: 1))
                let texts = rows.map { correction ?? $0.text.replacingOccurrences(of: "位于", with: "在") }
                try f.db.execute("INSERT INTO transcript_corrected(episode_id,id,source_task_id,source_revision,source_sha256,output_sha256,audit_json,provider_id,model,prompt_version,published_at) VALUES(1,?,?,?,?,?,?,'fixture','fixture','fixture',1)",
                    [UUID().uuidString, source.taskID, String(source.revision), source.rawSHA256, hash(Data(texts.joined().utf8)), "{\"fixture\":true}"])
                for (row, text) in zip(rows, texts) {
                    try f.db.execute("INSERT INTO transcript_corrected_segments(episode_id,source_index,text) VALUES(1,?,?)", [String(row.index), text])
                }
            }
        }
    }
    static func hash(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
}

final class TranscriptReadingRepositoryTests: XCTestCase {
    func testShortCorrectedTurnRebuildsAndInvalidatesOldReadingProjectionWithoutChangingEvidence() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let tokens = ["今天", "讨论", "苹果", "接着", "讨论", "微软"]
        let raw = try JSONSerialization.data(withJSONObject: ["status": "completed", "words": tokens.enumerated().map {
            ["text": $0.element, "start": $0.offset * 1000, "end": $0.offset * 1000 + 800] as [String: Any]
        }])
        try TranscriptReadingFixture.seed(f, raw: raw,
            canonical: [.init(index: 0, start: 0, end: 5.8, text: tokens.joined(), speaker: "A")],
            correction: "今天讨论苹果。接着讨论微软。")
        let oldID = UUID().uuidString
        try f.db.execute("INSERT INTO transcript_reading_projections(episode_id,id,status,segment_count) VALUES(1,?,'READY',1)", [oldID])
        let before = try snapshot(f)
        let summary = try XCTUnwrap(f.db.displayTranscript(episodeID: 1))
        XCTAssertEqual(summary.timingStatus, "word_timestamps")
        XCTAssertEqual(summary.segmentCount, 2)
        XCTAssertNotEqual(summary.projectionID, oldID)
        XCTAssertThrowsError(try f.db.readingTranscriptSegments(episodeID: 1, taskID: summary.taskID, projectionID: oldID, offset: 0, limit: 100))
        let rows = try f.db.episodeTranscriptSegments(source: summary)
        XCTAssertEqual(rows.map(\.start), [0, 3])
        XCTAssertEqual(rows.map(\.text), ["今天讨论苹果。", "接着讨论微软。"])
        XCTAssertEqual(try snapshot(f), before)
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        XCTAssertEqual(try reopened.displayTranscript(episodeID: 1), summary)
    }
    private let protectedTables = ["transcript_assets", "transcript_segments", "transcript_corrected", "transcript_corrected_segments",
                                   "ai_bundle_attempts", "ai_current_bundles", "playback"]
    private func snapshot(_ f: CapabilityFixture) throws -> [[[String?]]] {
        try protectedTables.map { try f.db.query("SELECT * FROM \($0)") }
    }

    func testCoarseCorrectionRecoversWordClocksWithoutMutatingSourceAIOrPlayback() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        try TranscriptReadingFixture.seed(f)
        let attempt = try f.reserve(f.register().id)
        try f.db.stageAIBundle(id: attempt.id, envelope: f.envelope()); try f.db.publishAIBundle(id: attempt.id)
        try f.db.execute("INSERT INTO playback(episode_id,position,updated_at) VALUES(1,20.27,1)")
        let before = try snapshot(f), original = try XCTUnwrap(f.db.transcript(episodeID: 1))
        let summary = try XCTUnwrap(f.db.displayTranscript(episodeID: 1))
        XCTAssertEqual(summary.timingStatus, "word_timestamps"); XCTAssertEqual(summary.sourceKind, "transcript_corrected")
        XCTAssertEqual(summary.segmentCount, 4); XCTAssertNotEqual(summary.projectionID, try f.db.correctedTranscript(episodeID: 1)?.id)
        let rows = try f.db.episodeTranscriptSegments(source: summary)
        XCTAssertEqual(rows.map(\.start), TranscriptReadingFixture.starts)
        XCTAssertEqual(rows.map(\.text).joined(), TranscriptReadingFixture.texts.joined().replacingOccurrences(of: "位于", with: "在"))
        XCTAssertEqual(try f.db.clipSentences(episodeID: 1, start: 10.27, end: 12.27).map(\.text), [rows[1].text])
        XCTAssertEqual(try f.db.episodeExport(id: 1, kind: "srt").text, FaithfulMarkdown.srt(try f.db.rawReadingTranscriptSegments(episodeID: 1)))
        XCTAssertTrue(try f.db.episodeExport(id: 1, kind: "srt").text.contains("位于"), "SRT remains raw ASR")
        let reopened = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        XCTAssertEqual(try reopened.displayTranscript(episodeID: 1), summary)
        XCTAssertEqual(try snapshot(f), before)
        XCTAssertEqual(try f.db.transcript(episodeID: 1), original)
        let diagnostics = try await ProcessingDiagnosticRepository(writer: f.writer).snapshot()
        XCTAssertEqual(diagnostics.transcriptTiming.first?.readingSegments, 4)
        XCTAssertEqual(diagnostics.transcriptTiming.first?.canonicalSegments, 1)
        XCTAssertFalse(String(decoding: try JSONEncoder().encode(diagnostics), as: UTF8.self).contains(TranscriptReadingFixture.texts[0]))
        try f.db.execute("UPDATE transcript_corrected SET id=?,output_sha256=? WHERE episode_id=1", [UUID().uuidString, String(repeating: "b", count: 64)])
        XCTAssertThrowsError(try f.db.readingTranscriptSegments(episodeID: 1, taskID: summary.taskID, projectionID: summary.projectionID, offset: 0, limit: 100))
        try f.db.deleteTranscript(episodeID: 1, expectedRevision: original.revision, confirmed: true)
        XCTAssertEqual(try f.db.query("SELECT * FROM transcript_reading_projections"), [])
        XCTAssertEqual(try f.db.query("SELECT * FROM transcript_reading_segments"), [])
        XCTAssertEqual(try f.db.query("PRAGMA foreign_key_check"), [])
    }

    func testRawProjectionAndUnsafeFallbackRetainTheirActualSourceLayer() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        try TranscriptReadingFixture.seed(f, corrected: false)
        let raw = try XCTUnwrap(f.db.displayTranscript(episodeID: 1))
        XCTAssertEqual(raw.sourceKind, "transcript_raw"); XCTAssertEqual(raw.timingStatus, "word_timestamps")
        XCTAssertNotNil(raw.projectionID)
        XCTAssertEqual(try f.db.episodeTranscriptSegments(source: raw).map(\.start), TranscriptReadingFixture.starts)
        for invalid in [false, true] {
            try TranscriptReadingFixture.seed(f, raw: invalid ? Data("{}".utf8) : nil,
                correction: invalid ? nil : "完全不相关的改写无法对齐原有发音与时间。")
            let before = try snapshot(f), source = try XCTUnwrap(f.db.displayTranscript(episodeID: 1))
            XCTAssertEqual(source.timingStatus, "unavailable"); XCTAssertEqual(source.segmentCount, 1)
            XCTAssertEqual(try f.db.episodeTranscriptSegments(source: source).count, 1)
            XCTAssertEqual(try snapshot(f), before)
        }
    }

    func testRealEpisodePagingNormalRowsAndExportedReaderFixture() throws {
        guard let path = ProcessInfo.processInfo.environment["LINTIN_TIMING_FIXTURE"] else { throw XCTSkip("Local ASR replay fixture not supplied") }
        let f = try CapabilityFixture(); defer { f.clean() }
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: path))) as? [String: Any])
        let raw = try JSONSerialization.data(withJSONObject: XCTUnwrap(object["raw"]))
        let reference = try JSONDecoder().decode([TranscriptSegment].self, from: JSONSerialization.data(withJSONObject: XCTUnwrap(object["canonical"])))
        let corrected = try XCTUnwrap(object["corrected"] as? [String]).joined()
        try TranscriptReadingFixture.seed(f, raw: raw, canonical: reference)
        let normal = try XCTUnwrap(f.db.displayTranscript(episodeID: 1))
        XCTAssertEqual(normal.timingStatus, "word_timestamps")
        XCTAssertGreaterThan(normal.segmentCount, reference.count, "shorter reading cues also apply to existing ASR sentence groups")
        let coarse = TranscriptSegment(index: 0, start: reference[0].start, end: reference.last!.end, text: reference.map(\.text).joined(), speaker: reference[0].speaker)
        try TranscriptReadingFixture.seed(f, raw: raw, canonical: [coarse], correction: corrected)
        let before = try snapshot(f), summary = try XCTUnwrap(f.db.displayTranscript(episodeID: 1))
        let first = try f.db.readingTranscriptSegments(episodeID: 1, taskID: summary.taskID, projectionID: summary.projectionID, offset: 0, limit: 100)
        let second = try f.db.readingTranscriptSegments(episodeID: 1, taskID: summary.taskID, projectionID: summary.projectionID, offset: 100, limit: 100)
        let third = try f.db.readingTranscriptSegments(episodeID: 1, taskID: summary.taskID, projectionID: summary.projectionID, offset: 200, limit: 100)
        XCTAssertEqual(first.count, 100); XCTAssertEqual(second.count, 100); XCTAssertEqual(third.count, 3)
        let rows = first + second + third
        let words = try ASRResponseParser.timedWords(raw, provider: .assemblyAI)
        XCTAssertTrue(rows.allSatisfy { cue in words.contains { abs($0.start - cue.start) < 0.001 } && words.contains { abs($0.end - cue.end) < 0.001 } })
        XCTAssertEqual(rows.map(\.text).joined(), corrected); XCTAssertEqual(try snapshot(f), before)
        if let output = ProcessInfo.processInfo.environment["LINTIN_TIMING_READER_OUTPUT"] {
            struct ReaderFixture: Encodable { let summary: TranscriptSummary; let rows: [TranscriptSegment] }
            let url = URL(fileURLWithPath: output)
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(ReaderFixture(summary: summary, rows: rows)).write(to: url, options: .atomic)
        }
    }
}
