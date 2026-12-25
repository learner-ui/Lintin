import Foundation
import XCTest
@testable import LintinCore

final class ASRSentenceSegmentsTests: XCTestCase {
    func testChineseScreenshotSplitsAtNaturalClauseWithoutFragmentingIntro() throws {
        let text = "那相比之下，虽然索道票也同样受到监管，不过它通常单独售卖，还可以按照不同的线路和上行下行分别收费，"
        let words = text.enumerated().map { index, char in
            ASRSentenceSegments.Word(text: String(char), start: Double(index) * 0.12, end: Double(index + 1) * 0.12, speaker: "A")
        }
        let rows = try ASRSentenceSegments.build(words, reading: true)
        let compact = rows.map { $0.text.replacingOccurrences(of: " ", with: "") }
        XCTAssertEqual(compact.first, "那相比之下，虽然索道票也同样受到监管，")
        XCTAssertEqual(compact.joined(), text)
        XCTAssertEqual(rows.count, 2)
        XCTAssertEqual(rows[1].start, words[compact[0].count].start)
    }

    func testEnglishClausesKeepShortIntroWithFollowingSpeech() throws {
        let tokens = "Well, this is a complete spoken thought with enough words, and this is another complete thought that should remain together.".split(separator: " ")
        let words = tokens.enumerated().map { index, token in
            ASRSentenceSegments.Word(text: String(token), start: Double(index) * 0.2, end: Double(index + 1) * 0.2, speaker: nil)
        }
        let rows = try ASRSentenceSegments.build(words, reading: true)
        XCTAssertEqual(rows.count, 2)
        XCTAssertEqual(rows[0].text, "Well, this is a complete spoken thought with enough words,")
        XCTAssertEqual(rows.map(\.text).joined(separator: " "), tokens.joined(separator: " "))
    }

    func testWebSentenceNormalizerParity() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "ASRSentenceParity", withExtension: "json"))
        let cases = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: Any]])
        for item in cases {
            let words = (item["words"] as! [[String: Any]]).map { ASRSentenceSegments.Word(text: $0["text"] as! String,
                start: ($0["start"] as! NSNumber).doubleValue, end: ($0["end"] as! NSNumber).doubleValue,
                speaker: $0["speaker"] as? String, kind: $0["kind"] as? String ?? "word") }
            let expected = (item["expected"] as! [[String: Any]]).map { ASRSpan(start: ($0["start"] as! NSNumber).doubleValue,
                end: ($0["end"] as! NSNumber).doubleValue, text: $0["text"] as! String, speaker: $0["speaker"] as? String) }
            XCTAssertEqual(try ASRSentenceSegments.build(words), expected, item["name"] as! String)
        }
    }

    func testProviderLongTurnUsesWordSentencesAndKeepsRawBytes() throws {
        let words = (0..<120).map { ["text": "第\($0)句。", "start": $0 * 1000, "end": $0 * 1000 + 900, "speaker": "A"] as [String: Any] }
        let raw = try JSONSerialization.data(withJSONObject: ["status": "completed", "text": "原始响应",
            "words": words, "utterances": [["start": 0, "end": 120000, "text": "整集一个段落", "speaker": "A"]]])
        let parsed = try ASRResponseParser.assemblyAI(raw)
        XCTAssertEqual(parsed.rawResponse, raw)
        XCTAssertEqual(parsed.spans.count, 120)
        XCTAssertEqual(parsed.spans.last?.start, 119)
        XCTAssertEqual(parsed.spans.last?.text, "第119句。")
    }

    func testReversedWordsAreRejectedRatherThanInventingTimings() {
        XCTAssertThrowsError(try ASRSentenceSegments.build([.init(text: "bad", start: 2, end: 1, speaker: nil)]))
    }
}
