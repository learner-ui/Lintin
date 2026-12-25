import Foundation
import XCTest
@testable import LintinCore

final class KnowledgeSpineSourceCatalogTests: XCTestCase {
    private func fixture() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "EvidenceContextParity", withExtension: "json"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    private func bytes(_ value: Any) throws -> Data {
        try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed])
    }

    func testPythonCatalogParityAndOriginalPositionalIndices() throws {
        let cases = try XCTUnwrap(try fixture()["catalog_cases"] as? [[String: Any]])
        XCTAssertEqual(cases.count, 32)
        for vector in cases {
            let before = try bytes(vector)
            let name = try XCTUnwrap(vector["name"] as? String)
            let segments = try XCTUnwrap(vector["segments"] as? [[String: Any]])
            let sources = try segments.map {
                KnowledgeSpineSourceCatalog.Source(text: try XCTUnwrap($0["text"] as? String),
                    startSeconds: try XCTUnwrap($0["start_seconds"]))
            }
            let full = try XCTUnwrap(vector["full"] as? Bool)
            do {
                let result = try KnowledgeSpineSourceCatalog.build(sources: sources,
                    excerptCharacters: try XCTUnwrap(vector["bound"] as? Int),
                    constraints: full ? ["full_planning_source_catalog"] : [])
                XCTAssertTrue(vector["error"] is NSNull, "Unexpected acceptance: \(name)")
                XCTAssertEqual(try bytes(result), try bytes(try XCTUnwrap(vector["output"])), name)
                for entry in result {
                    XCTAssertEqual(Set(entry.keys), Set(["source_index", "start_seconds", "text"]), name)
                }
            } catch let error as KnowledgeSpineError {
                XCTAssertEqual(error, .invalid(vector["error"] as? String ?? "Expected success"), name)
            }
            XCTAssertEqual(try bytes(vector), before, name)
        }
    }

    func testCurrentProductionPromptKeepsFullUntouchedPlanningText() throws {
        let constraints = try ProductionPromptCatalog.bundled().prompt("episode.knowledge.spine.plan").constraints
        XCTAssertEqual(constraints, try XCTUnwrap(try fixture()["production_plan_constraints"] as? [String]))
        XCTAssertTrue(constraints.contains("full_planning_source_catalog"))
        let original = "  " + String(repeating: "原 文 e\u{0301} 👩‍💻  ", count: 150) + "  "
        let sources = [KnowledgeSpineSourceCatalog.Source(text: "   ", startSeconds: 0),
                       KnowledgeSpineSourceCatalog.Source(text: original, startSeconds: 42)]
        let catalog = try KnowledgeSpineSourceCatalog.build(sources: sources, constraints: constraints)
        XCTAssertEqual(catalog.count, 1)
        XCTAssertEqual(catalog[0]["source_index"] as? Int, 1)
        XCTAssertTrue(KnowledgeTextContract.equal(try XCTUnwrap(catalog[0]["text"] as? String), original))
        let compact = try KnowledgeSpineSourceCatalog.build(sources: sources)
        XCTAssertEqual(KnowledgeTextContract.compact(try XCTUnwrap(compact[0]["text"] as? String)).unicodeScalars.count, 120)
        XCTAssertNotEqual(try bytes(compact), try bytes(catalog))
    }

    func testNonfiniteTimeIsNotRepairedOrExposedAsSourceTime() throws {
        for time in [Double.nan, Double.infinity, -Double.infinity] {
            let output = try KnowledgeSpineSourceCatalog.build(sources: [.init(text: "Original", startSeconds: time)])
            XCTAssertTrue(output[0]["start_seconds"] is NSNull)
        }
    }
}
