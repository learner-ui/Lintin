import Foundation
import XCTest
@testable import LintinCore

final class KnowledgeChapterIdentityTests: XCTestCase {
    func testFrozenPythonCasesAndUnchangedAcceptedOutput() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "ChapterIdentityParity", withExtension: "json"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let cases = try XCTUnwrap(fixture["cases"] as? [[String: Any]])
        XCTAssertGreaterThanOrEqual(cases.count, 60)
        XCTAssertEqual(Set(cases.compactMap { $0["name"] as? String }).count, cases.count)
        for vector in cases {
            let name = try XCTUnwrap(vector["name"] as? String)
            let output = try XCTUnwrap(vector["output"] as? [String: Any])
            let strict = try XCTUnwrap(vector["strict"] as? Bool)
            let times = (vector["allowed_times"] as? [Double]).map(Set.init)
            let before = try JSONSerialization.data(withJSONObject: output, options: [.sortedKeys])
            do {
                let result = try KnowledgeChapterIdentity.validate(output, allowedTimes: times, requireThreeLevel: strict)
                XCTAssertTrue(vector["error"] is NSNull, "Unexpected acceptance: \(name)")
                XCTAssertEqual(try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys]), before, name)
            } catch let error as KnowledgeChapterError {
                XCTAssertEqual(error, .invalid(vector["error"] as? String ?? "Expected success"), name)
            }
            XCTAssertEqual(try JSONSerialization.data(withJSONObject: output, options: [.sortedKeys]), before, name)
        }
    }

    func testNonfiniteNumbersRejectedWithoutPublishingOrRepair() throws {
        for number in [Double.nan, Double.infinity, -Double.infinity] {
            let output: [String: Any] = [
                "mindmap": ["children": [["name": "Chapter", "timestamp": number]]],
                "outline": [["title": "Chapter", "start_seconds": number, "preview": ""]]
            ]
            XCTAssertThrowsError(try KnowledgeChapterIdentity.validate(output)) {
                XCTAssertEqual($0 as? KnowledgeChapterError, .invalid("Outline timestamps must be finite nonnegative numbers"))
            }
        }
    }

    func testMissingRootFieldsAreRejected() {
        XCTAssertThrowsError(try KnowledgeChapterIdentity.validate([:]))
        XCTAssertThrowsError(try KnowledgeChapterIdentity.validate(["mindmap": [:]]))
    }
}
