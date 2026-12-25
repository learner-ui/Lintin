import Foundation
import XCTest
@testable import LintinCore

final class KnowledgeMapChunksTests: XCTestCase {
    private func fixture() throws -> [String: Any] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "KnowledgeChunkParity", withExtension: "json"))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    }

    private func bytes(_ value: Any) throws -> Data {
        try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed])
    }

    private func build(_ args: [String: Any]) throws -> [KnowledgeMapChunks.Chunk] {
        let sections = try XCTUnwrap(args["sections"] as? [[String: Any]]).map { row in
            KnowledgeMapChunks.Section(title: try XCTUnwrap(row["title"] as? String),
                paragraphs: try XCTUnwrap(row["paragraphs"] as? [String]))
        }
        let outline = try XCTUnwrap(args["outline"] as? [[String: Any]]).map { row in
            KnowledgeMapChunks.Heading(title: try XCTUnwrap(row["title"] as? String),
                startSeconds: row["start_seconds"] ?? NSNull())
        }
        return try KnowledgeMapChunks.build(sections: sections, outline: outline,
            maximumCharacters: try XCTUnwrap(args["maximum"] as? Int))
    }

    private func evaluate(_ operation: String, _ args: [String: Any], prompt: ProductionPrompt) throws -> Any {
        if operation == "plan" {
            let p = prompt
            let definition = ProductionPrompt(promptId: p.promptId, version: p.version, inputSchema: p.inputSchema,
                outputSchema: p.outputSchema, systemTemplate: p.systemTemplate, userTemplate: p.userTemplate,
                constraints: args["constraints"] as? [String] ?? p.constraints, changelog: p.changelog,
                requiredFields: p.requiredFields, systemParts: p.systemParts, userParts: p.userParts)
            let plan = try KnowledgeSpinePlan.validate(try XCTUnwrap(args["plan"]),
                segmentCount: try XCTUnwrap(args["segments"] as? [Any]).count, planDefinition: definition)
            return plan.json
        }
        let chunks = try build(args)
        if operation == "aggregate" {
            return try KnowledgeMapChunks.aggregate(chunks, outputs: try XCTUnwrap(args["outputs"] as? [Any]))
        }
        guard operation == "chunks" else { throw KnowledgeSpineError.invalid("Unknown test operation") }
        return chunks.map { chunk -> [String: Any] in
            ["index": chunk.index, "sections": chunk.pieces.map { $0.json }, "text": chunk.text,
             "char_count": chunk.characterCount, "payload": chunk.payload(count: chunks.count)]
        }
    }

    func testProductionChunksAggregationAndPlanRequirementsParity() throws {
        let frozen = try fixture(), vectors = try XCTUnwrap(frozen["cases"] as? [[String: Any]])
        let prompt = try ProductionPromptCatalog.bundled().prompt("episode.knowledge.spine.plan")
        XCTAssertEqual(vectors.count, 127)
        XCTAssertEqual(frozen["default_plan_version"] as? String, prompt.version)
        XCTAssertEqual(frozen["default_plan_constraints"] as? [String], prompt.constraints)
        XCTAssertEqual(Set(vectors.compactMap { $0["operation"] as? String }), ["chunks", "aggregate", "plan"])
        for vector in vectors {
            let name = try XCTUnwrap(vector["name"] as? String)
            let args = try XCTUnwrap(vector["arguments"] as? [String: Any]), before = try bytes(args)
            let operation = try XCTUnwrap(vector["operation"] as? String)
            do {
                let result = try evaluate(operation, args, prompt: prompt)
                XCTAssertTrue(vector["error"] is NSNull, "Unexpected acceptance: " + name)
                XCTAssertEqual(try bytes(result), try bytes(try XCTUnwrap(vector["output"])), name)
            } catch let error as KnowledgeSpineError {
                XCTAssertEqual(error, .invalid(vector["error"] as? String ?? "Expected success"), name)
            }
            XCTAssertEqual(try bytes(args), before, name)
        }
    }

    func testUnicodeScalarsAreLosslessAndOversizeMetadataIsNotDiscarded() throws {
        let text = String(repeating: "é👩🏽‍💻", count: 10000)
        let sections = [KnowledgeMapChunks.Section(title: "Faithful source", paragraphs: [text])]
        let chunks = try KnowledgeMapChunks.build(sections: sections, outline: [])
        XCTAssertGreaterThan(chunks.count, 1)
        XCTAssertEqual(Data(chunks.flatMap { $0.pieces }.map { $0.text }.joined().utf8), Data(text.utf8))
        XCTAssertTrue(chunks.allSatisfy { $0.characterCount <= 48000 })
        let oversized = try KnowledgeMapChunks.build(
            sections: [.init(title: String(repeating: "Title", count: 100), paragraphs: ["source"])],
            outline: [], maximumCharacters: 256)
        XCTAssertEqual(oversized.count, 1)
        XCTAssertGreaterThan(oversized[0].characterCount, 256)
        XCTAssertEqual(oversized[0].pieces[0].text, "source")
        // Historical packing is not a hard request/token ceiling; do not silently truncate.
    }

    func testMalformedNativeTimestampAndAggregateCannotReturnPartialResult() throws {
        XCTAssertThrowsError(try KnowledgeMapChunks.build(sections: [.init(title: "T", paragraphs: ["source"])],
            outline: [.init(title: "T", startSeconds: "not numeric")])) {
            XCTAssertEqual($0 as? KnowledgeSpineError, .invalid("Knowledge map timestamp must be numeric or null"))
        }
        let chunks = try KnowledgeMapChunks.build(sections: [.init(title: "T", paragraphs: [String(repeating: "x", count: 500)])],
            outline: [], maximumCharacters: 256)
        let valid: [String: Any] = ["summary": "", "takeaways": [], "outline": [], "mindmap": [:],
                                    "keywords": [], "highlights": [], "qa": [], "coverage": []]
        var outputs: [Any] = Array(repeating: valid, count: chunks.count)
        outputs[outputs.count - 1] = ["summary": "partial"]
        let before = try bytes(outputs)
        XCTAssertThrowsError(try KnowledgeMapChunks.aggregate(chunks, outputs: outputs))
        XCTAssertEqual(try bytes(outputs), before)
    }
}
