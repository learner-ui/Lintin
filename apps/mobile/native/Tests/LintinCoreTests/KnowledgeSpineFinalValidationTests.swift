import Foundation
import XCTest
@testable import LintinCore

final class KnowledgeSpineFinalValidationTests: XCTestCase {
    private func fixture() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "FinalValidationParity", withExtension: "json"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    private func bytes(_ value: Any) throws -> Data {
        try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed])
    }

    private func evaluate(_ operation: String, _ args: [String: Any], _ defaultPrompt: ProductionPrompt) throws -> [String: Any] {
        if operation == "map" || operation == "reduce" {
            return try KnowledgeOutputShape.validate(try XCTUnwrap(args["output"]))
        }
        guard operation == "final" else { throw KnowledgeSpineError.invalid("Unknown test operation") }
        let p = defaultPrompt
        // Explicit branch probes only. No production prompt asset/default is changed.
        let prompt = ProductionPrompt(promptId: p.promptId, version: p.version, inputSchema: p.inputSchema,
            outputSchema: p.outputSchema, systemTemplate: p.systemTemplate, userTemplate: p.userTemplate,
            constraints: args["constraints"] as? [String] ?? p.constraints, changelog: p.changelog,
            requiredFields: p.requiredFields, systemParts: p.systemParts, userParts: p.userParts)
        let rows = try XCTUnwrap(args["segments"] as? [[String: Any]])
        let sources = try rows.map { row in KnowledgeSpineSupport.Source(id: try XCTUnwrap(row["id"] as? String),
            text: try XCTUnwrap(row["text"] as? String), startSeconds: row["start_seconds"] ?? NSNull()) }
        return try KnowledgeSpineFinalValidation.validate(try XCTUnwrap(args["draft"] as? [String: Any]),
            plan: KnowledgeSpinePlan.validate(try XCTUnwrap(args["plan"]), segmentCount: sources.count),
            sources: sources, episodeTitle: try XCTUnwrap(args["episode_title"] as? String),
            transcript: try XCTUnwrap(args["transcript"] as? String), renderDefinition: prompt)
    }

    func testProductionFinalClosureAndShapeParity() throws {
        let frozen = try fixture(), cases = try XCTUnwrap(frozen["cases"] as? [[String: Any]])
        let prompt = try ProductionPromptCatalog.bundled().prompt("episode.knowledge.spine.render")
        XCTAssertEqual(cases.count, 183)
        XCTAssertEqual(frozen["default_version"] as? String, prompt.version)
        XCTAssertEqual(frozen["default_constraints"] as? [String], prompt.constraints)
        XCTAssertEqual(Set(cases.compactMap { $0["operation"] as? String }), ["map", "reduce", "final"])
        for vector in cases {
            let name = try XCTUnwrap(vector["name"] as? String)
            let args = try XCTUnwrap(vector["arguments"] as? [String: Any]), before = try bytes(args)
            do {
                let operation = try XCTUnwrap(vector["operation"] as? String)
                let output = try evaluate(operation, args, prompt)
                XCTAssertTrue(vector["error"] is NSNull, "Unexpected acceptance: " + name)
                XCTAssertEqual(try bytes(output), try bytes(try XCTUnwrap(vector["output"])), name)
                XCTAssertEqual(try bytes(evaluate(operation, args, prompt)), try bytes(output), "Cached raw revalidation: " + name)
                let envelope = try KnowledgeBundleEnvelope(data: bytes(output))
                XCTAssertEqual(try bytes(JSONSerialization.jsonObject(with: Data(envelope.json.utf8))), try bytes(output), name)
            } catch let error as KnowledgeSpineError {
                XCTAssertEqual(error, .invalid(vector["native_error"] as? String ?? "Expected success"), name)
            } catch let error as KnowledgeChapterError {
                XCTAssertEqual(error, .invalid(vector["native_error"] as? String ?? "Expected success"), name)
            }
            XCTAssertEqual(try bytes(args), before, name)
        }
    }

    func testExactSourceAnchorCannotBeRoundedToAdjacentInteger() throws {
        let exact = NSNumber(value: Int64(9007199254740993))
        let output: [String: Any] = [
            "mindmap": ["children": [["name": "Chapter", "timestamp": exact]]],
            "outline": [["title": "Chapter", "start_seconds": exact, "preview": ""]]
        ]
        XCTAssertNoThrow(try KnowledgeChapterIdentity.validate(output, sourceTimes: [exact]))
        for wrong in [NSNumber(value: Int64(9007199254740992)), NSNumber(value: Int64(9007199254740994))] {
            XCTAssertThrowsError(try KnowledgeChapterIdentity.validate(output, sourceTimes: [wrong])) {
                XCTAssertEqual($0 as? KnowledgeChapterError, .invalid("Chapter timestamp has no supplied source anchor"))
            }
        }
    }

    func testChangedSourceCountRejectedBeforeTransformations() throws {
        let cases = try XCTUnwrap(try fixture()["cases"] as? [[String: Any]])
        let args = try XCTUnwrap(cases.first { $0["name"] as? String == "final-default" }?["arguments"] as? [String: Any])
        let plan = try KnowledgeSpinePlan.validate(try XCTUnwrap(args["plan"]), segmentCount: 4)
        let raw = try XCTUnwrap(args["draft"] as? [String: Any]), before = try bytes(raw)
        let prompt = try ProductionPromptCatalog.bundled().prompt("episode.knowledge.spine.render")
        XCTAssertThrowsError(try KnowledgeSpineFinalValidation.validate(raw, plan: plan, sources: [],
            episodeTitle: "Synthetic", transcript: "", renderDefinition: prompt)) {
            XCTAssertEqual($0 as? KnowledgeSpineError, .invalid("Spine source count changed after validation"))
        }
        XCTAssertEqual(try bytes(raw), before)
    }
}
