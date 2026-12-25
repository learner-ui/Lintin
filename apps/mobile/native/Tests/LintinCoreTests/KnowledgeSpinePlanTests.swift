import Foundation
import XCTest
@testable import LintinCore

final class KnowledgeSpinePlanTests: XCTestCase {
    private func fixture() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "SpinePlanParity", withExtension: "json"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    private func bytes(_ value: Any) throws -> Data {
        try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed])
    }

    func testPythonPlanNormalizationOutlineAndExactErrors() throws {
        let vectors = try XCTUnwrap(try fixture()["cases"] as? [[String: Any]])
        XCTAssertGreaterThan(vectors.count, 95)
        for vector in vectors {
            let name = try XCTUnwrap(vector["name"] as? String)
            let input = try XCTUnwrap(vector["plan"])
            let segments = try XCTUnwrap(vector["segments"] as? [[String: Any]])
            let before = try bytes(input)
            do {
                let plan = try KnowledgeSpinePlan.validate(input, segmentCount: segments.count)
                let outline = try plan.outline(segments: segments)
                XCTAssertTrue(vector["error"] is NSNull, "Unexpected acceptance: \(name)")
                XCTAssertEqual(try bytes(plan.json), try bytes(try XCTUnwrap(vector["normalized"])), name)
                XCTAssertEqual(try bytes(outline), try bytes(try XCTUnwrap(vector["outline"])), name)
            } catch let error as KnowledgeSpineError {
                XCTAssertEqual(error, .invalid(vector["error"] as? String ?? "Expected success"), name)
            }
            XCTAssertEqual(try bytes(input), before, name)
        }
    }

    func testCurrentProductionConstraintsRequireProfileAndChapterPreview() throws {
        let fixture = try fixture()
        let expected = try XCTUnwrap(fixture["production_plan_constraints"] as? [String])
        let definition = try ProductionPromptCatalog.bundled().prompt("episode.knowledge.spine.plan")
        let constraints = definition.constraints
        XCTAssertEqual(constraints, expected)
        XCTAssertTrue(constraints.contains("transcript_editorial_profile"))
        XCTAssertTrue(constraints.contains("chapter_preview_not_sentence_count"))
        let vectors = try XCTUnwrap(fixture["cases"] as? [[String: Any]])
        let plain = try XCTUnwrap(vectors.first { $0["name"] as? String == "editorial-preview" }?["plan"])
        let plan = try KnowledgeSpinePlan.validate(plain, segmentCount: 6)
        XCTAssertThrowsError(try plan.validateRequirements(constraints: constraints)) {
            XCTAssertEqual($0 as? KnowledgeSpineError, .invalid("Reading plan requires transcript editorial profile"))
        }
        let profiled = try XCTUnwrap(vectors.first { $0["name"] as? String == "format-interview" }?["plan"])
        try KnowledgeSpinePlan.validate(profiled, segmentCount: 6).validateRequirements(constraints: constraints)
        var legacy = try XCTUnwrap(vectors.first { $0["name"] as? String == "legacy-summary" }?["plan"] as? [String: Any])
        legacy["editorial_profile"] = ["format": "interview", "reason": "Source format"]
        XCTAssertThrowsError(try KnowledgeSpinePlan.validate(legacy, segmentCount: 6).validateRequirements(constraints: constraints)) {
            XCTAssertEqual($0 as? KnowledgeSpineError, .invalid("Editorial spine v2 requires chapter-level preview"))
        }
    }

    func testPythonAssemblyLocksIdentitiesAndChecksQuotesWithoutMutatingInput() throws {
        let vectors = try XCTUnwrap(try fixture()["assembly_cases"] as? [[String: Any]])
        XCTAssertGreaterThan(vectors.count, 35)
        for vector in vectors {
            let name = try XCTUnwrap(vector["name"] as? String)
            let raw = try XCTUnwrap(vector["raw"])
            let plan = try XCTUnwrap(vector["plan"])
            let segments = try XCTUnwrap(vector["segments"] as? [[String: Any]])
            let transcript = try XCTUnwrap(vector["transcript"] as? String)
            let title = try XCTUnwrap(vector["episode_title"] as? String)
            let before = try bytes(raw)
            do {
                let result = try KnowledgeSpineAssembly.assemble(raw, plan: plan, episodeTitle: title, segments: segments, transcript: transcript)
                XCTAssertTrue(vector["error"] is NSNull, "Unexpected acceptance: \(name)")
                XCTAssertEqual(try bytes(result), try bytes(try XCTUnwrap(vector["output"])), name)
                try KnowledgeChapterIdentity.validate(result, requireThreeLevel: true)
            } catch let error as KnowledgeSpineError {
                XCTAssertEqual(error, .invalid(vector["error"] as? String ?? "Expected success"), name)
            }
            XCTAssertEqual(try bytes(raw), before, name)
        }
    }

    func testOutlineRejectsChangedSourceCountAndDropsNonfiniteTimestamps() throws {
        let vectors = try XCTUnwrap(try fixture()["cases"] as? [[String: Any]])
        let input = try XCTUnwrap(vectors.first?["plan"])
        let plan = try KnowledgeSpinePlan.validate(input, segmentCount: 6)
        XCTAssertThrowsError(try plan.outline(segments: []))
        for value in [Double.nan, Double.infinity, -Double.infinity] {
            let output = try plan.outline(segments: Array(repeating: ["start_seconds": value], count: 6))
            XCTAssertTrue(output[0]["start_seconds"] is NSNull)
        }
    }
}
