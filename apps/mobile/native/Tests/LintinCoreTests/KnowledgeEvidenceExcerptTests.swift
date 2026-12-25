import Foundation
import XCTest
@testable import LintinCore

final class KnowledgeEvidenceExcerptTests: XCTestCase {
    func testLongDisplayMatchesWebAndRetainsExactOriginalUnicodeCoordinates() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "LongEvidenceExcerptParity", withExtension: "json"))
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let cases = try XCTUnwrap(root["cases"] as? [[String: Any]])
        XCTAssertEqual(cases.count, 7)
        for item in cases {
            let text = try XCTUnwrap(item["text"] as? String)
            let rows = [KnowledgeEvidenceExcerpt.Unit(text: text, startSeconds: 4.25, sourceSegmentIDs: ["source-1"], ownerTopic: [0, 0])]
            if let error = item["error"] as? String {
                XCTAssertThrowsError(try KnowledgeEvidenceExcerpt.attach(to: ["name": "Synthetic fact"], rows: rows, field: "fact", allowLongUnit: true)) {
                    XCTAssertEqual($0 as? KnowledgeSpineError, .invalid(error))
                }
                continue
            }
            let output = try KnowledgeEvidenceExcerpt.attach(to: ["name": "Synthetic fact"], rows: rows, field: "fact", allowLongUnit: true)
            let options: JSONSerialization.WritingOptions = [.sortedKeys, .withoutEscapingSlashes]
            XCTAssertEqual(try JSONSerialization.data(withJSONObject: output, options: options),
                           try JSONSerialization.data(withJSONObject: XCTUnwrap(item["output"]), options: options))
            let evidence = try XCTUnwrap(output["source_evidence"] as? [String: Any])
            let units = try XCTUnwrap(evidence["units"] as? [[String: Any]])
            XCTAssertEqual(units[0]["text"] as? String, text)
            if let span = (evidence["display_span"] as? [[String: Int]])?.first {
                let chars = Array(text.unicodeScalars)
                let excerpt = String(String.UnicodeScalarView(chars[try XCTUnwrap(span["start_character"])..<XCTUnwrap(span["end_character"])]))
                XCTAssertEqual(excerpt, output["source_quote"] as? String)
            }
        }
    }

    func testPreservesCompleteSupportAndUsesOnlyChosenDisplayUnit() throws {
        let long = String(repeating: "原", count: 900)
        let rows = [
            KnowledgeEvidenceExcerpt.Unit(text: long, startSeconds: 0,
                sourceSegmentIDs: ["source-0"], ownerTopic: [0, 0]),
            KnowledgeEvidenceExcerpt.Unit(text: "  A complete original source quote.  ", startSeconds: NSNull(),
                sourceSegmentIDs: ["source-1", "source-2"], ownerTopic: [0, 0])
        ]
        let input: [String: Any] = ["name": "Fact", "display_source_index": 0, "source_quote": "discard this display"]
        let output = try KnowledgeEvidenceExcerpt.attach(to: input, rows: rows, field: "fact", displayUnitIndex: 1)
        let evidence = try XCTUnwrap(output["source_evidence"] as? [String: Any])
        let units = try XCTUnwrap(evidence["units"] as? [[String: Any]])
        XCTAssertEqual(units.count, 2)
        XCTAssertEqual(units[0]["text"] as? String, long)
        XCTAssertEqual(units[1]["text"] as? String, rows[1].text)
        XCTAssertEqual(units[1]["source_segment_ids"] as? [String], ["source-1", "source-2"])
        XCTAssertTrue(units[1]["start_seconds"] is NSNull)
        XCTAssertEqual(output["source_quote"] as? String, "A complete original source quote.")
        XCTAssertEqual(output["source_quote_kind"] as? String, "display_excerpt")
        XCTAssertNil(output["display_source_index"])
        XCTAssertEqual(input["source_quote"] as? String, "discard this display")
        XCTAssertNil(input["source_evidence"])
        XCTAssertThrowsError(try KnowledgeEvidenceExcerpt.attach(to: input, rows: rows, field: "fact"))
    }

    func testRejectsForgedRecordsAndNonIntegerAnchorWithoutPartialWrites() throws {
        let rows = [KnowledgeEvidenceExcerpt.Unit(text: "Complete original source text.", startSeconds: 1,
                    sourceSegmentIDs: ["source-0"], ownerTopic: ["episode"])]
        for key in ["source_evidence", "source_quote_kind"] {
            XCTAssertThrowsError(try KnowledgeEvidenceExcerpt.attach(to: [key: NSNull()], rows: rows, field: "qa 0")) {
                XCTAssertEqual($0 as? KnowledgeSpineError, .invalid("qa 0 cannot supply server-owned evidence records"))
            }
        }
        // Annotated: mixed literals need a stable element type on older toolchains.
        let cases: [Any] = [true, 0.0, -1, 1, "0", NSNull()]
        for index in cases {
            XCTAssertThrowsError(try KnowledgeEvidenceExcerpt.attach(to: [:], rows: rows, field: "qa 0", displayUnitIndex: index)) {
                XCTAssertEqual($0 as? KnowledgeSpineError, .invalid("qa 0 display index must identify selected support"))
            }
        }
    }
}
