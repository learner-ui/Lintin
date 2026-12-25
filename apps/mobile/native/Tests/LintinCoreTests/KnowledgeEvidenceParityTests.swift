import Foundation
import XCTest
@testable import LintinCore

final class KnowledgeEvidenceParityTests: XCTestCase {
    private func fixture() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "EvidenceContextParity", withExtension: "json"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    private func bytes(_ value: Any) throws -> Data {
        try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed])
    }

    func testPythonExcerptParityAndCompleteImmutableSupport() throws {
        let cases = try XCTUnwrap(try fixture()["excerpt_cases"] as? [[String: Any]])
        XCTAssertEqual(cases.count, 73)
        for vector in cases {
            let name = try XCTUnwrap(vector["name"] as? String)
            let before = try bytes(vector)
            let item = try XCTUnwrap(vector["item"] as? [String: Any])
            let rows = try XCTUnwrap(vector["rows"] as? [[String: Any]]).map { row in
                KnowledgeEvidenceExcerpt.Unit(text: try XCTUnwrap(row["text"] as? String),
                    startSeconds: try XCTUnwrap(row["start_seconds"]),
                    sourceSegmentIDs: try XCTUnwrap(row["_source_segment_ids"] as? [String]),
                    ownerTopic: try XCTUnwrap(row["_owner_topic"] as? [Any]))
            }
            do {
                let result = try KnowledgeEvidenceExcerpt.attach(to: item, rows: rows,
                    field: try XCTUnwrap(vector["field"] as? String), displayUnitIndex: try XCTUnwrap(vector["index"]))
                XCTAssertTrue(vector["error"] is NSNull, "Unexpected acceptance: \(name)")
                XCTAssertEqual(try bytes(result), try bytes(try XCTUnwrap(vector["output"])), name)
            } catch let error as KnowledgeSpineError {
                XCTAssertEqual(error, .invalid(vector["error"] as? String ?? "Expected success"), name)
            }
            XCTAssertEqual(try bytes(vector), before, name)
        }
    }

    func testPythonReadingContextParityPreservesOriginalTextAndInputs() throws {
        let cases = try XCTUnwrap(try fixture()["context_cases"] as? [[String: Any]])
        XCTAssertEqual(cases.count, 26)
        for vector in cases {
            let before = try bytes(vector)
            let name = try XCTUnwrap(vector["name"] as? String)
            let draft = try XCTUnwrap(vector["draft"] as? [String: Any])
            let segments = try XCTUnwrap(vector["segments"] as? [[String: Any]])
            let plan = try KnowledgeSpinePlan.validate(try XCTUnwrap(vector["plan"]), segmentCount: segments.count)
            let result = try KnowledgeReadingContext.build(draft: draft, plan: plan, segments: segments)
            XCTAssertEqual(try bytes(result), try bytes(try XCTUnwrap(vector["output"])), name)
            XCTAssertEqual(try bytes(vector), before, name)
        }
    }

    func testContextBoundaryRejectsMissingSnapshotTextPreviewAndInvalidSummary() throws {
        let vector = try XCTUnwrap((try fixture()["context_cases"] as? [[String: Any]])?.first)
        let rawPlan = try XCTUnwrap(vector["plan"] as? [String: Any])
        var segments = try XCTUnwrap(vector["segments"] as? [[String: Any]])
        let plan = try KnowledgeSpinePlan.validate(rawPlan, segmentCount: segments.count)
        XCTAssertThrowsError(try KnowledgeReadingContext.build(draft: [:], plan: plan, segments: [])) {
            XCTAssertEqual($0 as? KnowledgeSpineError, .invalid("Spine source count changed after validation"))
        }
        // Annotated: mixed literals need a stable element type on older toolchains.
        let cases: [Any] = [true, 1, 1.5]
        for value in cases {
            XCTAssertThrowsError(try KnowledgeReadingContext.build(draft: ["summary_source_indices": value], plan: plan, segments: segments)) {
                XCTAssertEqual($0 as? KnowledgeSpineError, .invalid("Reading summary source indices must be iterable"))
            }
        }
        var legacy = rawPlan
        var chapters = try XCTUnwrap(legacy["chapters"] as? [[String: Any]])
        chapters[0].removeValue(forKey: "preview")
        var topics = try XCTUnwrap(chapters[0]["topics"] as? [[String: Any]])
        topics[0]["summary_sentence"] = "A valid legacy summary."
        chapters[0]["topics"] = topics
        legacy["chapters"] = chapters
        let legacyPlan = try KnowledgeSpinePlan.validate(legacy, segmentCount: segments.count)
        XCTAssertThrowsError(try KnowledgeReadingContext.build(draft: [:], plan: legacyPlan, segments: segments)) {
            XCTAssertEqual($0 as? KnowledgeSpineError, .invalid("Reading source context requires chapter previews"))
        }
        segments[1].removeValue(forKey: "text")
        XCTAssertThrowsError(try KnowledgeReadingContext.build(draft: [:], plan: plan, segments: segments)) {
            XCTAssertEqual($0 as? KnowledgeSpineError, .invalid("Reading source context requires original source text"))
        }
    }

    func testChangingDerivedContextDoesNotChangeOriginalNestedDraft() throws {
        let vector = try XCTUnwrap((try fixture()["context_cases"] as? [[String: Any]])?.first)
        let segments = try XCTUnwrap(vector["segments"] as? [[String: Any]])
        let plan = try KnowledgeSpinePlan.validate(try XCTUnwrap(vector["plan"]), segmentCount: segments.count)
        let draft: [String: Any] = ["takeaways": [["text": "Claim", "source_indices": [1]]]]
        let before = try bytes(draft)
        var output = try KnowledgeReadingContext.build(draft: draft, plan: plan, segments: segments)
        var takeaways = try XCTUnwrap(output["takeaways"] as? [[String: Any]])
        var context = try XCTUnwrap(takeaways[0]["source_context"] as? [[String: Any]])
        context[0]["text"] = "Edited only in derived prompt input"
        takeaways[0]["source_context"] = context
        output["takeaways"] = takeaways
        XCTAssertEqual(try bytes(draft), before)
        XCTAssertNotEqual(try bytes(output), try bytes(KnowledgeReadingContext.build(draft: draft, plan: plan, segments: segments)))
    }
}
