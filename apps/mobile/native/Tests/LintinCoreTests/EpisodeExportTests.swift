import Foundation
import XCTest
@testable import LintinCore

final class EpisodeExportTests: XCTestCase {
    func testMarkdownAndSRTMatchDesktopWritersAndLabelTheirSource() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let db = try LibraryDatabase(url: root.appendingPathComponent("library.sqlite3"))
        try db.saveFeed(feedURL: "https://feed.invalid/rss", title: "P", episodes: [FeedEpisode(guid: "a", title: "测试标题", audioURL: "https://cdn.invalid/a.mp3")], refreshedAt: 1)
        XCTAssertThrowsError(try db.episodeExport(id: 1, kind: "markdown")) { XCTAssertEqual($0 as? EpisodeExportError, .unavailable) }
        XCTAssertThrowsError(try db.episodeExport(id: 1, kind: "json")) { XCTAssertEqual($0 as? EpisodeExportError, .unsupported) }
        let rows: [(Double, Double, String)] = [(0, 1.2, "大家好"), (1.25, 2, "今天聊什么"), (4, 5.5, "Hello world"), (5.6, 6, "this is fine"),
            (6.1, 7, "（括号"), (7, 7.5, "）结束"), (9.1, 10.2, String(repeating: "长", count: 250)), (10.2, 11, "继续说"), (11, 12, "“引用”")]
        try db.execute("INSERT INTO asr_tasks(id,episode_id,provider_json,provider_revision,source_url,transcript_revision,status,created_at,updated_at) VALUES('t',1,'{}',1,'https://asr.invalid',0,'COMPLETED',1,1)")
        try db.execute("INSERT INTO transcript_assets(episode_id,task_id,revision,raw_json,raw_sha256,created_at) VALUES(1,'t',1,'{}',?,1)", [String(repeating: "a", count: 64)])
        for (index, row) in rows.enumerated() {
            try db.execute("INSERT INTO transcript_segments(episode_id,source_index,start,end,text) VALUES(1,?,?,?,?)", [String(index), String(row.0), String(row.1), row.2])
        }
        // Expected text produced by desktop `render_faithful_markdown` on the same segments.
        let markdown = try db.episodeExport(id: 1, kind: "markdown")
        XCTAssertEqual(markdown.fileName, "测试标题.md")
        XCTAssertEqual(markdown.text, "# 测试标题\n\n> 版本：ASR 原文稿（未经校订）\n>\n> 只增加标点、分段并应用有证据的明确错词替换；不改写、不概括、不删减原音中的口语词。\n\n## 逐字稿\n\n大家好今天聊什么？\n\nHello world this is fine（括号）结束.\n\n长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长长继续说“引用”。\n")
        let srt = try db.episodeExport(id: 1, kind: "srt")
        XCTAssertEqual(srt.fileName, "测试标题.srt")
        XCTAssertTrue(srt.text.hasPrefix("1\n00:00:00,000 --> 00:00:01,200\n大家好\n\n2\n00:00:01,250 --> 00:00:02,000\n今天聊什么\n"))
        // Desktop `_srt_timestamp`: half-to-even milliseconds and hour rollover.
        XCTAssertEqual(FaithfulMarkdown.srt([.init(index: 0, start: 0.0005, end: 1.0015, text: "一", speaker: nil), .init(index: 1, start: 3725.4995, end: 3726.25, text: "二", speaker: nil)]),
                       "1\n00:00:00,000 --> 00:00:01,002\n一\n\n2\n01:02:05,500 --> 01:02:06,250\n二\n")

        // A published AI faithful projection is exported with its own label; SRT keeps canonical ASR text.
        try db.execute("INSERT INTO transcript_corrected(episode_id,id,source_task_id,source_revision,source_sha256,output_sha256,audit_json,provider_id,model,prompt_version,published_at) VALUES(1,'p','t',1,?,?,'{}','x','m','v',1)",
                       [String(repeating: "a", count: 64), String(repeating: "b", count: 64)])
        for (index, row) in rows.enumerated() {
            try db.execute("INSERT INTO transcript_corrected_segments(episode_id,source_index,text) VALUES(1,?,?)", [String(index), index == 0 ? "大家好。" : row.2])
        }
        let corrected = try db.episodeExport(id: 1, kind: "markdown").text
        XCTAssertTrue(corrected.contains("> 版本：AI 忠实校订稿（待人工终校）"))
        XCTAssertTrue(corrected.contains("大家好。今天聊什么？"))
        XCTAssertEqual(try db.episodeExport(id: 1, kind: "srt"), srt)
    }
}
