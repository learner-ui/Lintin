import Foundation
import XCTest
@testable import LintinCore

final class KnowledgeSpineSupportTests: XCTestCase {
    func testFirstUsableSelectedAnchorRetainsShortAndLongSupport() throws {
        let sources = [
            KnowledgeSpineSupport.Source(id: "s0", text: "短句", startSeconds: 1),
            KnowledgeSpineSupport.Source(id: "s1", text: " A complete original source thought. ", startSeconds: 2),
            KnowledgeSpineSupport.Source(id: "s2", text: String(repeating: "字", count: 900), startSeconds: 3)
        ]
        let item: [String: Any] = ["name": "Original fact", "source_indices": [0, 1, 2]]
        let result = try KnowledgeSpineSupport.attach(to: item, authored: item, field: "fact 0/0/0", start: 0, end: 2,
                                                    owner: [0, 0], sources: sources)
        let evidence = try XCTUnwrap(result["source_evidence"] as? [String: Any])
        XCTAssertEqual(evidence["display_unit_index"] as? Int, 1)
        XCTAssertEqual((evidence["units"] as? [[String: Any]])?.map { $0["text"] as? String }, sources.map { Optional($0.text) })
        XCTAssertEqual(result["source_segment_ids"] as? [String], ["s0", "s1", "s2"])
        XCTAssertEqual(result["start_seconds"] as? Int, 2)
        XCTAssertNil(result["source_indices"])
        XCTAssertNotNil(item["source_indices"])
        XCTAssertThrowsError(try KnowledgeSpineSupport.attach(to: item, authored: ["source_indices": [0]],
            field: "fact 0/0/0", start: 0, end: 2, owner: [0, 0], sources: sources))
    }

    func testFaithfulContextDoesNotReplaceSelectedSupportOrSourceTime() throws {
        let sources = [
            KnowledgeSpineSupport.Source(id: "s0", text: "Earlier background remains complete.", startSeconds: 1),
            KnowledgeSpineSupport.Source(id: "s1", text: "只有部分城市的门店开始调整，尚未完成所有审批。", startSeconds: 9),
            KnowledgeSpineSupport.Source(id: "s2", text: "Extra background outside selected support.", startSeconds: 20)
        ]
        let item: [String: Any] = ["text": "Initial display", "reason": "Scope", "source_indices": [0, 1],
            "quote": sources[1].text, "display_mode": "faithful_edit", "display_quote": "目前只有部分城市的门店开始调整，所有审批还没有完成。",
            "display_context_indices": [2, 0, 2]]
        let result = try KnowledgeSpineSupport.attach(to: item, authored: item, field: "highlights 0", start: 0, end: 2,
            owner: ["episode"], sources: sources)
        let evidence = try XCTUnwrap(result["source_evidence"] as? [String: Any])
        let rendition = try XCTUnwrap(evidence["display_rendition"] as? [String: Any])
        XCTAssertEqual((rendition["context_units"] as? [[String: Any]])?.count, 3)
        XCTAssertEqual(result["source_segment_ids"] as? [String], ["s0", "s1"])
        XCTAssertEqual(result["start_seconds"] as? Int, 9)
        XCTAssertEqual(evidence["display_unit_index"] as? Int, 1)
        XCTAssertNil(result["quote"])
        XCTAssertEqual(item["quote"] as? String, sources[1].text)
    }
}
