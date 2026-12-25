import Foundation
import XCTest
@testable import LintinCore

final class KnowledgeSpineEvidenceParityTests: XCTestCase {
    private func fixture() throws -> [[String: Any]] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "SpineEvidenceParity", withExtension: "json"))
        let value = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        return try XCTUnwrap(value["cases"] as? [[String: Any]])
    }

    private func bytes(_ value: Any) throws -> Data {
        try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed])
    }

    private func sources(_ rows: [[String: Any]]) throws -> [KnowledgeSpineSupport.Source] {
        try rows.map { row in
            KnowledgeSpineSupport.Source(id: try XCTUnwrap(row["id"] as? String),
                text: try XCTUnwrap(row["text"] as? String), startSeconds: row["start_seconds"] ?? NSNull())
        }
    }

    func testPythonMaterializationSupportAndFullPipelineParity() throws {
        let cases = try fixture()
        XCTAssertEqual(cases.count, 131)
        XCTAssertEqual(Set(cases.compactMap { $0["operation"] as? String }), ["materialize", "resolve", "pipeline"])
        for vector in cases {
            let name = try XCTUnwrap(vector["name"] as? String)
            let args = try XCTUnwrap(vector["arguments"] as? [String: Any])
            let before = try bytes(args)
            let rows = try XCTUnwrap(args["segments"] as? [[String: Any]])
            let input = try sources(rows)
            do {
                let result: [String: Any]
                if vector["operation"] as? String == "materialize" {
                    result = try KnowledgeReadingOutput.materialize(try XCTUnwrap(args["draft"] as? [String: Any]), sources: input.map(\.text))
                } else {
                    let plan = try KnowledgeSpinePlan.validate(try XCTUnwrap(args["plan"]), segmentCount: input.count)
                    let raw: [String: Any], assembled: [String: Any]
                    if vector["operation"] as? String == "pipeline" {
                        raw = try KnowledgeReadingOutput.materialize(try XCTUnwrap(args["draft"] as? [String: Any]), sources: input.map(\.text))
                        assembled = try KnowledgeSpineAssembly.assemble(raw, plan: plan.json, episodeTitle: "Synthetic episode",
                            segments: rows, transcript: input.map(\.text).joined(separator: " "))
                    } else {
                        raw = try XCTUnwrap(args["raw"] as? [String: Any])
                        assembled = try XCTUnwrap(args["assembled"] as? [String: Any])
                    }
                    result = try KnowledgeSpineEvidence.resolve(assembled, raw: raw, plan: plan, sources: input)
                }
                XCTAssertTrue(vector["error"] is NSNull, "Unexpected acceptance: \(name)")
                XCTAssertEqual(try bytes(result), try bytes(try XCTUnwrap(vector["output"])), name)
            } catch let error as KnowledgeSpineError {
                XCTAssertEqual(error, .invalid(vector["native_error"] as? String ?? "Expected success"), name)
            }
            // Python mutates its output argument; the Native port deliberately publishes a value only on success.
            XCTAssertEqual(try bytes(args), before, name)
            XCTAssertEqual(try bytes(input.map(\.json)), try bytes(rows), name)
        }
    }

    func testNativeBoundaryRejectsChangedSourceCountAndMisalignedShapesWithoutMutation() throws {
        let vector = try XCTUnwrap(try fixture().first { $0["name"] as? String == "resolve-ordinary" })
        let args = try XCTUnwrap(vector["arguments"] as? [String: Any])
        let rows = try XCTUnwrap(args["segments"] as? [[String: Any]])
        let input = try sources(rows)
        let plan = try KnowledgeSpinePlan.validate(try XCTUnwrap(args["plan"]), segmentCount: input.count)
        let raw = try XCTUnwrap(args["raw"] as? [String: Any])
        let assembled = try XCTUnwrap(args["assembled"] as? [String: Any])
        XCTAssertThrowsError(try KnowledgeSpineEvidence.resolve(assembled, raw: raw, plan: plan, sources: Array(input.dropLast()))) {
            XCTAssertEqual($0 as? KnowledgeSpineError, .invalid("Spine source count changed after validation"))
        }
        var malformed = assembled
        malformed["mindmap"] = ["children": []]
        let before = try bytes(malformed)
        XCTAssertThrowsError(try KnowledgeSpineEvidence.resolve(malformed, raw: raw, plan: plan, sources: input))
        XCTAssertEqual(try bytes(malformed), before)
        // Annotated: mixed literals need a stable element type on older toolchains.
        let cases: [Any] = [true, 1, "untrusted", [NSNull()]]
        for value in cases {
            var draft: [String: Any] = ["summary_source_indices": [0], "takeaways": [["text": "A thought", "source_indices": [0]]]]
            draft["highlights"] = value
            XCTAssertThrowsError(try KnowledgeReadingOutput.materialize(draft, sources: input.map(\.text)))
        }
    }
}
