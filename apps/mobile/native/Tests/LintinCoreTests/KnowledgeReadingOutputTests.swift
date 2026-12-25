import Foundation
import XCTest
@testable import LintinCore

final class KnowledgeReadingOutputTests: XCTestCase {
    private var raw: [String: Any] {
        ["summary_source_indices": [0], "takeaways": [["text": "  Original thought  ", "source_indices": [0]]],
         "highlights": [["reason": "Exact source", "source_indices": [0, 1]]]]
    }

    func testProjectionPreservesSourcesAndOnlyRemovesChineseLayoutNoise() throws {
        let original = raw
        let sources = ["  中 文\u{001C}字 ， 保留 标点  ", " English  words 한 글 "]
        let output = try KnowledgeReadingOutput.materialize(original, sources: sources)
        XCTAssertEqual(output["takeaways"] as? [String], ["Original thought"])
        let highlight = try XCTUnwrap((output["highlights"] as? [[String: Any]])?.first)
        XCTAssertEqual(highlight["text"] as? String, "中文字 ， 保留标点 English  words 한 글")
        XCTAssertNil((original["highlights"] as? [[String: Any]])?.first?["text"])
        XCTAssertEqual(sources[0], "  中 文\u{001C}字 ， 保留 标点  ")
    }

    func testInvalidSummaryAndNonconsecutiveHighlightsCannotBeMaterialized() throws {
        // Annotated: the mixed literal needs a stable element type on older toolchains.
        let invalidIndices: [Any] = [[], [true], [0.0], [0, 0], [-1], [2]]
        for indices in invalidIndices {
            var input = raw
            input["summary_source_indices"] = indices
            XCTAssertThrowsError(try KnowledgeReadingOutput.materialize(input, sources: ["First", "Second"]))
        }
        for indices in [[0, 2], [2, 0]] {
            var input = raw
            input["highlights"] = [["source_indices": indices]]
            XCTAssertThrowsError(try KnowledgeReadingOutput.materialize(input, sources: ["First", "Second", "Third"])) {
                XCTAssertEqual($0 as? KnowledgeSpineError, .invalid("Highlight source indices must be consecutive and ascending"))
            }
        }
    }
}
