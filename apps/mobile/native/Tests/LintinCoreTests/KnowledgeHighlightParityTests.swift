import Foundation
import XCTest
@testable import LintinCore

final class KnowledgeHighlightParityTests: XCTestCase {
    private func bytes(_ value: Any) throws -> Data {
        try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed])
    }

    func testProductionOutputsErrorsAuditAndSourceImmutability() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "HighlightParity", withExtension: "json"))
        let fixture = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let cases = try XCTUnwrap(fixture["cases"] as? [[String: Any]])
        XCTAssertEqual(cases.count, 250)
        XCTAssertEqual(Set(cases.compactMap { $0["operation"] as? String }),
                       ["normalize", "lossless", "select", "between", "punctuate", "clean", "display", "render", "clean_selected", "candidates"])
        for vector in cases {
            let name = try XCTUnwrap(vector["name"] as? String)
            let arguments = try XCTUnwrap(vector["arguments"] as? [String: Any])
            let before = try bytes(arguments)
            do {
                let output = try evaluate(try XCTUnwrap(vector["operation"] as? String), arguments)
                XCTAssertTrue(vector["error"] is NSNull, "Unexpected acceptance: \(name)")
                XCTAssertEqual(try bytes(output), try bytes(try XCTUnwrap(vector["output"])), name)
            } catch let error as KnowledgeSpineError {
                XCTAssertEqual(error, .invalid(vector["error"] as? String ?? "Expected success"), name)
            }
            XCTAssertEqual(try bytes(arguments), before, name)
        }
    }

    private func evaluate(_ operation: String, _ args: [String: Any]) throws -> Any {
        let sources = args["sources"] as? [String] ?? []
        switch operation {
        case "clean_selected": return try KnowledgeHighlightSuggestions.cleanSelected(try XCTUnwrap(args["text"] as? String))
        case "candidates":
            let indices = try XCTUnwrap(args["indices"] as? [Int])
            XCTAssertEqual(indices.count, sources.count)
            return KnowledgeHighlightSuggestions.candidates(sources: zip(indices, sources).map {
                KnowledgeHighlightSuggestions.Source(index: $0.0, text: $0.1)
            }, sentencesOnly: try XCTUnwrap(args["sentences_only"] as? Bool))
        case "normalize": return KnowledgeHighlightText.normalize(try XCTUnwrap(args["text"] as? String))
        case "lossless": return KnowledgeHighlightText.punctuationIsLossless(
            source: try XCTUnwrap(args["source"] as? String), target: try XCTUnwrap(args["target"] as? String))
        case "select": return try KnowledgeHighlightQuote.select(quote: try XCTUnwrap(args["quote"]), sources: sources)
        case "between": return try KnowledgeHighlightQuote.between(start: try XCTUnwrap(args["start"]),
            end: try XCTUnwrap(args["end"]), sources: sources)
        case "punctuate": return try KnowledgeHighlightEdits.punctuate(try XCTUnwrap(args["text"] as? String),
            edits: try XCTUnwrap(args["edits"]))
        case "clean":
            let (text, audit) = try KnowledgeHighlightEdits.clean(try XCTUnwrap(args["text"] as? String), edits: try XCTUnwrap(args["edits"]))
            return ["text": text, "edits": audit]
        case "display":
            let (text, audit) = try KnowledgeHighlightDisplay.validate(source: try XCTUnwrap(args["source"] as? String),
                display: try XCTUnwrap(args["display"]))
            return ["text": text, "edits": audit]
        case "render": return try KnowledgeHighlightRenderer.render(item: try XCTUnwrap(args["item"] as? [String: Any]), sources: sources)
        default: XCTFail("Unknown fixture operation: \(operation)"); return NSNull()
        }
    }
}
