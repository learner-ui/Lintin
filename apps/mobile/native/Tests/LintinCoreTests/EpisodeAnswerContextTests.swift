import Foundation
import XCTest
@testable import LintinCore

final class EpisodeAnswerContextTests: XCTestCase {
    func testGroupingRetainsCompleteClausesSpeakerBoundariesAndCodePoints() throws {
        let segments: [TranscriptSegment] = [
            .init(index: 0, start: 0, end: 1, text: "  引言 ", speaker: "A"),
            .init(index: 1, start: 1, end: 16, text: "继续。", speaker: "A"),
            .init(index: 2, start: 16, end: 17, text: "\u{1C} ", speaker: "A"),
            .init(index: 3, start: 17, end: 18, text: "切换", speaker: "B"),
            .init(index: 4, start: 18, end: 19, text: String(repeating: "é", count: 30) + "。", speaker: nil),
            .init(index: 5, start: 19, end: 20, text: "尾段{question}", speaker: nil)]
        let citations = EpisodeAnswerContext.citations(episodeID: 7, title: "节目", podcast: "播客", image: nil, layer: "raw", segments: segments)
        XCTAssertEqual(citations.map(\.sentence_ids), [[0, 1], [3], [4], [5]])
        XCTAssertEqual(citations.map(\.text), ["引言 继续。", "切换", String(repeating: "é", count: 30) + "。", "尾段{question}"])
        XCTAssertEqual(citations[0].start_seconds, 0); XCTAssertEqual(citations[0].end_seconds, 16)
        XCTAssertEqual(citations[1].speaker, "B")
        XCTAssertTrue(citations.allSatisfy { $0.episode_id == 7 && $0.source_layer == "raw" })
    }

    func testSourceReadsCurrentReaderProjectionWithoutTouchingCanonicalOrChat() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let raw = try f.db.episodeAnswerContext(episodeID: 1)
        XCTAssertEqual(raw.citations.first?.text, "Synthetic source")
        XCTAssertEqual(raw.citations.first?.source_layer, "raw")
        let projectionID = UUID().uuidString, source = raw.source
        try f.db.execute("INSERT INTO transcript_corrected(episode_id,id,source_task_id,source_revision,source_sha256,output_sha256,audit_json,provider_id,model,prompt_version,published_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            ["1", projectionID, source.taskID, String(source.revision), source.rawSHA256, String(repeating: "c", count: 64), "{}", f.profile.configuration.id, "fixture", "fixture", "1"])
        try f.db.execute("INSERT INTO transcript_corrected_segments(episode_id,source_index,text) VALUES(1,0,'Synthetic source.')")
        let corrected = try f.db.episodeAnswerContext(episodeID: 1)
        XCTAssertEqual(corrected.source.projectionID, projectionID)
        XCTAssertEqual(corrected.citations.first?.text, "Synthetic source.")
        XCTAssertEqual(corrected.citations.first?.source_layer, "corrected")
        XCTAssertEqual(corrected.citations.first?.sentence_ids, [0])
        XCTAssertNotEqual(corrected.fingerprint, raw.fingerprint)
        XCTAssertEqual(try f.db.transcriptSegments(episodeID: 1, taskID: source.taskID).first?.text, "Synthetic source")
        XCTAssertTrue(try f.db.query("SELECT * FROM episode_chat_history").isEmpty)
        XCTAssertTrue(try f.db.query("SELECT * FROM ai_bundle_attempts").isEmpty)
        try f.db.deleteTranscript(episodeID: 1, expectedRevision: source.revision, confirmed: true)
        XCTAssertThrowsError(try f.db.episodeAnswerContext(episodeID: 1))
    }

    func testOriginalPromptUsesAllSourcesAndRequiresRoutingLongContextRatherThanTruncate() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let source = try f.db.episodeAnswerContext(episodeID: 1), catalog = try ProductionPromptCatalog.bundled()
        let prompt = try source.prompt(question: "本集主题？", conversation: [.init(role: "assistant", content: "此前回答")], catalog: catalog)
        let expected = try catalog.prompt("episode.answer").render([
            "conversation_prefix": "最近对话（只用于理解指代，不是事实来源）：\n助手：此前回答\n\n",
            "question": "本集主题？", "source_blocks": "Fixture / One\n\n[1] 时间：0.00 秒\n原文：Synthetic source"])
        XCTAssertEqual(prompt, expected)
        let long = EpisodeAnswerContext.citations(episodeID: 1, title: "One", podcast: "Fixture", image: nil, layer: "raw",
            segments: [.init(index: 0, start: 0, end: 20, text: String(repeating: "中", count: 160_001), speaker: nil)])
        let context = EpisodeAnswerContext(source: source.source, citations: long, fingerprint: "test-only")
        XCTAssertThrowsError(try context.prompt(question: "本集主题？", conversation: [], catalog: catalog)) {
            guard case EpisodeAnswerError.retrievalRequired = $0 else { return XCTFail("Wrong error") }
        }
        XCTAssertThrowsError(try source.prompt(question: "x", conversation: [], catalog: catalog))
        XCTAssertThrowsError(try source.prompt(question: "合法问题", conversation: [.init(role: "system", content: "invalid")], catalog: catalog))
    }
}
