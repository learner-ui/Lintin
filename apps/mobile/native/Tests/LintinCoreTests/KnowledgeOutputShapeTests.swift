import Foundation
import XCTest
@testable import LintinCore

final class KnowledgeOutputShapeTests: XCTestCase {
    private var valid: [String: Any] {
        ["summary": "", "takeaways": [], "outline": [], "mindmap": [:],
         "keywords": [], "highlights": [], "qa": [], "coverage": []]
    }

    func testShapeRetainsEmptyValuesExtrasAndEnvelopeBytes() throws {
        var value = valid
        value["future"] = ["text": "来源 é 👩🏽‍💻"]
        let data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .prettyPrinted])
        let result = try KnowledgeOutputShape.validate(value)
        XCTAssertEqual(try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys, .prettyPrinted]), data)
        XCTAssertEqual(try KnowledgeBundleEnvelope(data: data).json, String(data: data, encoding: .utf8))
        // Storage/shape accepts this; it must never be confused with final spine validation.
    }

    func testMissingFieldsAndTypesPreserveProductionErrorOrder() throws {
        XCTAssertThrowsError(try KnowledgeOutputShape.validate([])) {
            XCTAssertEqual($0 as? KnowledgeSpineError, .invalid("Knowledge map output must be a JSON object"))
        }
        for field in KnowledgeOutputShape.fields {
            var value = valid
            value.removeValue(forKey: field)
            XCTAssertThrowsError(try KnowledgeOutputShape.validate(value)) {
                XCTAssertEqual($0 as? KnowledgeSpineError, .invalid("Knowledge map output is missing fields: \(field)"))
            }
            value[field] = NSNull()
            XCTAssertThrowsError(try KnowledgeOutputShape.validate(value))
            let data = try JSONSerialization.data(withJSONObject: value)
            XCTAssertThrowsError(try KnowledgeBundleEnvelope(data: data)) {
                XCTAssertEqual($0 as? AIContentError, .invalidBundle)
            }
        }
        XCTAssertThrowsError(try KnowledgeOutputShape.validate([String: Any]())) {
            XCTAssertEqual($0 as? KnowledgeSpineError, .invalid("Knowledge map output is missing fields: summary, takeaways, outline, mindmap, keywords, highlights, qa, coverage"))
        }
        for data in [Data(), Data([0xff]), Data("[]".utf8), Data("{}\0".utf8)] {
            XCTAssertThrowsError(try KnowledgeBundleEnvelope(data: data)) {
                XCTAssertEqual($0 as? AIContentError, .invalidBundle)
            }
        }
    }
}
