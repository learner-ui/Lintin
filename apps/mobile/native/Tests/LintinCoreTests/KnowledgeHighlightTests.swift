import Foundation
import XCTest
@testable import LintinCore

final class KnowledgeHighlightTests: XCTestCase {
    func testTokenAlignmentAndFaithfulRenditionKeepSeparateEvidence() throws {
        let source = "当时公司的 CE O 说，嗯，我我只能解释规则，但不能改变决定。"
        let display = "当时公司的 CEO 说，我只能解释规则，但不能改变决定。"
        let (text, audit) = try KnowledgeHighlightDisplay.validate(source: source, display: display)
        XCTAssertEqual(text, display)
        XCTAssertEqual(audit.compactMap { $0["kind"] as? String }, ["word_boundary", "filler", "repetition"])
        XCTAssertThrowsError(try KnowledgeHighlightDisplay.validate(source: "We might only accept three three offers.", display: "We accept three offers."))
        let quote = "它那个它可能让新手少做几次选择，但还没有完成测试。"
        let revised = "这个编辑器可能让新手少做几次选择，但尚未完成测试。"
        let result = try KnowledgeHighlightRenderer.render(item: ["quote": quote, "display_mode": "faithful_edit", "display_quote": revised], sources: [quote])
        XCTAssertEqual(result["text"] as? String, revised)
        XCTAssertEqual(result["source_quote"] as? String, String(quote.dropLast()))
        XCTAssertNotNil(result["display_rendition"])
        XCTAssertNil(result["display_cleanup"])
        XCTAssertThrowsError(try KnowledgeHighlightRenderer.render(item: ["quote": revised, "display_mode": "faithful_edit", "display_quote": revised], sources: [quote]))
    }

    func testExplicitEditsKeepAuditAndProtectEnglishBoundaries() throws {
        let original = "We, you know, need to, to keep the difficult conditions, not remove them."
        let (cleaned, audit) = try KnowledgeHighlightEdits.clean(original, edits: [
            ["source": "you know, ", "target": "", "kind": "filler"],
            ["source": "to, to", "target": "to", "kind": "repetition"]
        ])
        XCTAssertEqual(cleaned, "We, need to keep the difficult conditions, not remove them.")
        XCTAssertEqual(audit[0]["start_character"] as? Int, 4)
        XCTAssertEqual(audit[1]["start_character"] as? Int, 9)
        XCTAssertEqual(try KnowledgeHighlightEdits.punctuate(cleaned, edits: [["after": "We,", "mark": ""]]),
                       "We need to keep the difficult conditions, not remove them.")
        XCTAssertEqual(original, "We, you know, need to, to keep the difficult conditions, not remove them.")
    }

    func testEditsRejectQualifierRemovalWordFragmentsAndNumericDamage() throws {
        for (text, source, kind) in [("might not approve", "not", "filler"),
                                     ("Unlike other products", "like", "filler"),
                                     ("not not approved", "not not", "repetition")] {
            XCTAssertThrowsError(try KnowledgeHighlightEdits.clean(text, edits: [["source": source, "target": "", "kind": kind]]))
        }
        XCTAssertThrowsError(try KnowledgeHighlightEdits.punctuate("增长3.5%", edits: [["after": "3", "mark": ""]]))
        XCTAssertThrowsError(try KnowledgeHighlightEdits.clean("you know, you know, the idea", edits: [["source": "you know, ", "target": "", "kind": "filler"]]))
    }

    func testDisplayNormalizationDoesNotJoinEnglishWordsOrRewriteNumbers() {
        XCTAssertEqual(KnowledgeHighlightText.normalize(" \t产 品  ， 对 用 户 影 响 。 \r\n"), "产品，对用户影响。")
        XCTAssertEqual(KnowledgeHighlightText.normalize(" Open  AI costs 3.5% \n"), "Open AI costs 3.5%")
        XCTAssertEqual(KnowledgeHighlightText.normalize("（ 韩 国 ） 한 글 。"), "（韩国）한글。")
        XCTAssertEqual(KnowledgeHighlightText.normalize("a\u{001C}b"), "a\u{001C}b")
        XCTAssertEqual(KnowledgeHighlightText.normalize("中\u{001C}文"), "中文")
    }

    func testPunctuationPreservesWordsNumbersSignsAndQualifiers() {
        XCTAssertTrue(KnowledgeHighlightText.punctuationIsLossless(source: "Good ideas, still need feedback", target: "Good ideas still need feedback."))
        XCTAssertFalse(KnowledgeHighlightText.punctuationIsLossless(source: "become, you", target: "becomeyou"))
        XCTAssertFalse(KnowledgeHighlightText.punctuationIsLossless(source: "增长3.5%", target: "增长35%"))
        XCTAssertFalse(KnowledgeHighlightText.punctuationIsLossless(source: "增长3.5%", target: "增长3.5"))
        XCTAssertFalse(KnowledgeHighlightText.punctuationIsLossless(source: "变化-3.5%", target: "变化3.5%"))
        XCTAssertFalse(KnowledgeHighlightText.punctuationIsLossless(source: "尚未批准", target: "已经批准"))
        XCTAssertTrue(KnowledgeHighlightText.punctuationIsLossless(source: "Don’t change words", target: "Don't change words."))
    }

    func testSelectedDisplaySpanAddressesUntouchedUnicodeCodepoints() throws {
        let source = "😀背景 产品 对 用户 干扰 更少 可以 远离 屏幕 追踪 健康状况 下一条报道"
        let result = try KnowledgeHighlightQuote.select(quote: "产品对用户干扰更少，可以远离屏幕追踪健康状况。", sources: [source])
        let span = try XCTUnwrap((result["display_span"] as? [[String: Int]])?.first)
        let scalars = Array(source.unicodeScalars)
        let selected = String(String.UnicodeScalarView(scalars[try XCTUnwrap(span["start_character"])..<XCTUnwrap(span["end_character"])]))
        XCTAssertEqual(span["start_character"], 4)
        XCTAssertEqual(selected, "产品 对 用户 干扰 更少 可以 远离 屏幕 追踪 健康状况")
        XCTAssertEqual(result["source_quote"] as? String, "产品对用户干扰更少可以远离屏幕追踪健康状况")
    }

    func testAmbiguityCannotBeResolvedByChoosingFirstOccurrence() throws {
        let quote = "Good ideas still need feedback"
        XCTAssertThrowsError(try KnowledgeHighlightQuote.select(quote: quote, sources: [quote, quote])) {
            XCTAssertEqual($0 as? KnowledgeSpineError, .invalid("Highlight quote is ambiguous within its selected source"))
        }
        XCTAssertEqual(try KnowledgeHighlightQuote.between(start: "Good ideas", end: "feedback", sources: [quote + ". Next thought."]), quote + ".")
    }
}
