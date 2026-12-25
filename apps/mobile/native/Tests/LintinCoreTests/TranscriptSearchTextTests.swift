import XCTest
@testable import LintinCore

final class TranscriptSearchTextTests: XCTestCase {
    func testExistingQueryMarkersEnglishAndHanShortQueryExtension() {
        XCTAssertEqual(TranscriptSearchText.queryTerms("  请问 关于 睡眠  "), ["睡眠"])
        XCTAssertEqual(TranscriptSearchText.queryTerms("如何使用SQLite FTS5"), ["sqlite", "fts5", "使用"])
        XCTAssertEqual(TranscriptSearchText.queryTerms("播客数据库里长期记忆提到了什么"), ["长期记忆"])
        XCTAssertEqual(TranscriptSearchText.queryTerms("Sleep sleep"), ["sleep"])
        XCTAssertEqual(TranscriptSearchText.queryTerms("中文检索准确率"), ["中文检索准确率", "中文检索", "文检索准", "检索准确", "索准确率"])
        XCTAssertNil(TranscriptSearchText.match("？？"))
        XCTAssertEqual(TranscriptSearchText.tokens("睡 眠"), TranscriptSearchText.tokens("睡眠"))
        XCTAssertEqual(TranscriptSearchText.tokens("FTS5"), TranscriptSearchText.tokens("fts5"))
        XCTAssertFalse(TranscriptSearchText.match("\" OR * NEAR(foo) --")!.contains("*"))
    }

    func testWindowsPreserveEverySourceIDTextAndLongSegment() {
        let segments: [TranscriptSegment] = [
            .init(index: 0, start: 0, end: 20, text: String(repeating: "甲", count: 180), speaker: "A"),
            .init(index: 1, start: 20, end: 30, text: "转到下一位。", speaker: "B"),
            .init(index: 2, start: 30, end: 100, text: "跨长时段。", speaker: "B"),
            .init(index: 3, start: 100, end: 110, text: String(repeating: "长", count: 600), speaker: "B"),
            .init(index: 4, start: 110, end: 120, text: "末尾证据", speaker: "B")]
        let windows = TranscriptSearchWindows.citations(episodeID: 1, title: "One", podcast: "Fixture", image: nil, layer: "raw", segments: segments)
        XCTAssertEqual(windows.flatMap(\.sentence_ids), [0, 1, 2, 3, 4])
        XCTAssertEqual(windows.map(\.text).joined(separator: " "), segments.map(\.text).joined(separator: " "))
        XCTAssertEqual(windows.map(\.sentence_ids), [[0], [1, 2], [3], [4]])
        XCTAssertEqual(windows.last?.start_seconds, 110)
        XCTAssertEqual(windows.last?.end_seconds, 120)
    }
}
