import Foundation
import XCTest
@testable import LintinCore

final class TranscriptTimingProjectionTests: XCTestCase {
    func testEnglishWithoutPunctuationHasBoundedWordGroupsAndKeepsEveryWord() throws {
        let tokens = (0..<70).map { "word\($0)" }
        let raw = try JSONSerialization.data(withJSONObject: ["status": "completed", "words": tokens.enumerated().map {
            ["text": $0.element, "start": $0.offset * 200, "end": $0.offset * 200 + 180] as [String: Any]
        }])
        let text = tokens.joined(separator: " ")
        let rows = try TranscriptTimingProjection.build(raw: raw, provider: .assemblyAI,
            canonical: [.init(index: 0, start: 0, end: 13.98, text: text, speaker: nil)], corrected: nil)
        XCTAssertEqual(rows.map { $0.text.split(whereSeparator: \.isWhitespace).count }, [28, 28, 14])
        XCTAssertEqual(rows.map(\.text).joined(), text)
        XCTAssertEqual(rows.map(\.start), [0, 5.6, 11.2])
        XCTAssertTrue(rows.allSatisfy { $0.end - $0.start < 6 })
    }

    func testEnglishSpokenPauseAndSentencePunctuationBeatHardLimits() throws {
        let first = "This is a natural spoken thought with several useful words".split(separator: " ").map(String.init)
        let second = ["Now", "we", "continue", "with", "another", "thought."]
        let tokens = first + second
        let raw = try JSONSerialization.data(withJSONObject: ["status": "completed", "words": tokens.enumerated().map {
            let start = $0.offset * 250 + ($0.offset >= first.count ? 700 : 0)
            return ["text": $0.element, "start": start, "end": start + 240] as [String: Any]
        }])
        let text = tokens.joined(separator: " ")
        let rows = try TranscriptTimingProjection.build(raw: raw, provider: .assemblyAI,
            canonical: [.init(index: 0, start: 0, end: Double((tokens.count - 1) * 250 + 940) / 1000, text: text, speaker: nil)], corrected: nil)
        XCTAssertEqual(rows.count, 2)
        XCTAssertEqual(rows[0].text.trimmingCharacters(in: .whitespaces), first.joined(separator: " "))
        XCTAssertEqual(rows[1].text, second.joined(separator: " "))
        XCTAssertEqual(rows[1].start, Double(first.count * 250 + 700) / 1000)
    }
    func testCleanupPunctuationSplitsAShortRawTurnAtActualWordClocks() throws {
        let tokens = ["今天", "讨论", "苹果", "接着", "讨论", "微软", "最后", "讨论", "谷歌"]
        let raw = try JSONSerialization.data(withJSONObject: ["status": "completed", "words": tokens.enumerated().map {
            ["text": $0.element, "start": $0.offset * 1000, "end": $0.offset * 1000 + 800] as [String: Any]
        }])
        let original = tokens.joined()
        let corrected = "今天讨论苹果。接着讨论微软。最后讨论谷歌。"
        let canonical = [TranscriptSegment(index: 7, start: 0, end: 8.8, text: original, speaker: "A")]
        let result = try TranscriptTimingProjection.build(raw: raw, provider: .assemblyAI, canonical: canonical, corrected: [corrected])
        XCTAssertEqual(result.map(\.text), ["今天讨论苹果。", "接着讨论微软。", "最后讨论谷歌。"])
        XCTAssertEqual(result.map(\.start), [0, 3, 6])
        XCTAssertEqual(result.map(\.end), [2.8, 5.8, 8.8])
        XCTAssertEqual(result.map(\.sourceIndex), [7, 7, 7])
    }

    func testChineseWithoutPunctuationHasBoundedCuesWithoutInterpolatingTimes() throws {
        let tokens = Array(repeating: "播客", count: 60)
        let raw = try JSONSerialization.data(withJSONObject: ["text": tokens.joined(), "words": tokens.enumerated().map {
            ["text": $0.element, "start": Double($0.offset) * 0.2, "end": Double($0.offset) * 0.2 + 0.18, "type": "word"] as [String: Any]
        }])
        let canonical = [TranscriptSegment(index: 0, start: 0, end: 11.98, text: tokens.joined(), speaker: nil)]
        let result = try TranscriptTimingProjection.build(raw: raw, provider: .elevenLabs, canonical: canonical, corrected: nil)
        XCTAssertEqual(result.map(\.text).joined(), tokens.joined())
        XCTAssertEqual(result.count, 2)
        XCTAssertTrue(result.allSatisfy { $0.text.count <= 64 })
        XCTAssertEqual(result[1].start, 6.4, accuracy: 0.0001)
        XCTAssertEqual(result[0].end, 6.38, accuracy: 0.0001)
    }

    func testOneProviderTokenCannotInventAnInternalSentenceClock() throws {
        let text = "第一句话。第二句话。"
        let raw = try JSONSerialization.data(withJSONObject: ["status": "completed", "words": [["text": text, "start": 0, "end": 4000]]])
        let rows = try TranscriptTimingProjection.build(raw: raw, provider: .assemblyAI,
            canonical: [.init(index: 0, start: 0, end: 4, text: text, speaker: nil)], corrected: nil)
        XCTAssertEqual(rows.count, 1)
        XCTAssertEqual(rows[0].start, 0); XCTAssertEqual(rows[0].end, 4)
    }

    func testUnalignableShortCorrectionDoesNotBlockOtherSentences() throws {
        let raw = try JSONSerialization.data(withJSONObject: ["status": "completed", "words": [
            ["text": "原话", "start": 0, "end": 1000], ["text": "今天", "start": 2000, "end": 3000],
            ["text": "很好", "start": 3000, "end": 4000], ["text": "明天", "start": 4000, "end": 5000], ["text": "继续", "start": 5000, "end": 6000]]])
        let rows = try TranscriptTimingProjection.build(raw: raw, provider: .assemblyAI,
            canonical: [.init(index: 0, start: 0, end: 1, text: "原话", speaker: nil),
                        .init(index: 1, start: 2, end: 6, text: "今天很好明天继续", speaker: nil)],
            corrected: ["大幅调整过的短句", "今天很好。明天继续。"])
        XCTAssertEqual(rows.map(\.text), ["大幅调整过的短句", "今天很好。", "明天继续。"])
        XCTAssertEqual(rows.map(\.start), [0, 2, 4])
        XCTAssertEqual(rows.map(\.end), [1, 4, 6])
    }
    func testWordClocksAndCorrectedTextSurviveCoarseRecordRecovery() throws {
        let texts = ["第一句话保留真实时间。", "第二句话位于十秒之后。", "第三句话在结束之前。"]
        let raw = try JSONSerialization.data(withJSONObject: ["status": "completed", "text": texts.joined(), "words":
            texts.enumerated().map { ["text": $0.element, "start": $0.offset * 10_000 + 270, "end": $0.offset * 10_000 + 2500, "speaker": "A"] }])
        let canonical = [TranscriptSegment(index: 0, start: 0.27, end: 22.5, text: texts.joined(), speaker: "A")]
        let corrected = texts.joined().replacingOccurrences(of: "位于", with: "在")
        let result = try TranscriptTimingProjection.build(raw: raw, provider: .assemblyAI, canonical: canonical, corrected: [corrected])
        XCTAssertEqual(result.map(\.start), [0.27, 10.27, 20.27])
        XCTAssertEqual(result.map(\.end), [2.5, 12.5, 22.5])
        XCTAssertEqual(result.map(\.text).joined(), corrected)
        XCTAssertEqual(result.map(\.sourceIndex), [0, 0, 0])
        XCTAssertEqual(canonical[0].text, texts.joined())
    }

    func testMissingClocksAndUnrelatedCorrectionCannotInventTimestamps() throws {
        let original = "真实原文必须保持完整。"
        let row = TranscriptSegment(index: 0, start: 0, end: 900, text: original, speaker: nil)
        XCTAssertThrowsError(try TranscriptTimingProjection.build(raw: Data("{\"status\":\"completed\",\"text\":\"原文\"}".utf8), provider: .assemblyAI, canonical: [row], corrected: nil))
        XCTAssertThrowsError(try TranscriptTimingProjection.align(original: original, displayed: "完全没有任何相同语义或者字符内容", parts: [original]))
        XCTAssertThrowsError(try TranscriptTimingProjection.align(original: original, displayed: original, parts: ["丢失原文"]))
    }

    func testRealMorningCoffeeWordTimesWithLegacyCoarseGrouping() throws {
        guard let path = ProcessInfo.processInfo.environment["LINTIN_TIMING_FIXTURE"] else { throw XCTSkip("Local ASR replay fixture not supplied") }
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: path))) as? [String: Any])
        let rows = try JSONDecoder().decode([TranscriptSegment].self, from: JSONSerialization.data(withJSONObject: XCTUnwrap(root["canonical"])))
        let corrected = try XCTUnwrap(root["corrected"] as? [String]).joined()
        let source = rows.map(\.text).joined()
        let legacy = TranscriptSegment(index: 0, start: rows[0].start, end: rows.last!.end, text: source, speaker: rows[0].speaker)
        let raw = try JSONSerialization.data(withJSONObject: XCTUnwrap(root["raw"]))
        let result = try TranscriptTimingProjection.build(raw: raw, provider: .assemblyAI, canonical: [legacy], corrected: [corrected])
        XCTAssertEqual(result.count, 203, "corrected punctuation and shorter cues replace the old 146 ASR groups")
        let words = try ASRResponseParser.timedWords(raw, provider: .assemblyAI)
        XCTAssertTrue(result.allSatisfy { cue in words.contains { abs($0.start - cue.start) < 0.001 } && words.contains { abs($0.end - cue.end) < 0.001 } })
        XCTAssertEqual(result.map(\.text).joined(), corrected)
        XCTAssertTrue(result.dropFirst().allSatisfy { $0.start > 0 })
    }
}
