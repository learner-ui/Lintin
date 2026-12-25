import Foundation
import XCTest
@testable import LintinCore

final class KnowledgeReadingEditParityTests: XCTestCase {
    func testDraftIdentityAndEvidenceFailBeforeSummaryStage() throws {
        let vector = try XCTUnwrap(try fixture().first { $0["name"] as? String == "pipeline-ordinary" })
        let args = try XCTUnwrap(vector["arguments"] as? [String: Any])
        let rows = try XCTUnwrap(args["segments"] as? [[String: Any]])
        let sources = try rows.map { row in KnowledgeSpineSupport.Source(id: try XCTUnwrap(row["id"] as? String),
            text: try XCTUnwrap(row["text"] as? String), startSeconds: row["start_seconds"] ?? NSNull()) }
        let plan = try KnowledgeSpinePlan.validate(try XCTUnwrap(args["plan"]), segmentCount: rows.count)
        let draft = try XCTUnwrap(args["draft"] as? [String: Any])
        func validate(_ value: [String: Any]) throws {
            try KnowledgeSpineDraftValidation.validate(value, plan: plan, sources: sources,
                episodeTitle: "Fixture", transcript: sources.map(\.text).joined(separator: " "), completeSupport: true)
        }
        XCTAssertNoThrow(try validate(draft))
        for defect in ["chapter_index", "topic_index", "empty_facts", "source_evidence"] {
            var broken = draft
            var map = try XCTUnwrap(broken["mindmap"] as? [String: Any])
            var chapters = try XCTUnwrap(map["children"] as? [[String: Any]])
            var topics = try XCTUnwrap(chapters[0]["children"] as? [[String: Any]])
            if defect == "chapter_index" { chapters[0]["chapter_index"] = 9 }
            if defect == "topic_index" { topics[0]["topic_index"] = 9 }
            if defect == "empty_facts" { topics[0]["children"] = [] as [Any] }
            if defect == "source_evidence" {
                var facts = try XCTUnwrap(topics[0]["children"] as? [[String: Any]])
                facts[0]["source_evidence"] = ["invented": true]
                topics[0]["children"] = facts
            }
            chapters[0]["children"] = topics; map["children"] = chapters; broken["mindmap"] = map
            XCTAssertThrowsError(try validate(broken), defect)
        }
        XCTAssertNoThrow(try validate(draft), "Validation must not mutate its original")
    }

    func testPublicationSupportIsRejectedAtEditableStage() throws {
        let item: [String: Any] = ["id": "fact/0/0/0", "kind": "mindmap_fact",
            "draft": ["name": "A fact"],
            "source": [["source_index": 0, "text": "是的。"],
                       ["source_index": 1, "text": "观察持续四周，只能用于当前社区馆的初步评估。"]]]
        func output(_ indices: [Int], name: String = "A fact") -> [String: Any] {
            ["edits": [["id": "fact/0/0/0", "source_indices": indices, "content": ["name": name]]]]
        }
        XCTAssertThrowsError(try KnowledgeReadingEditValidation.validate(output([0]), items: [item], requirePublishableSupport: true))
        XCTAssertNoThrow(try KnowledgeReadingEditValidation.validate(output([0, 1]), items: [item], requirePublishableSupport: true))
        XCTAssertThrowsError(try KnowledgeReadingEditValidation.validate(output([99]), items: [item], requirePublishableSupport: true))
        XCTAssertThrowsError(try KnowledgeReadingEditValidation.validate(output([1], name: String(repeating: "字", count: 1201)), items: [item], requirePublishableSupport: true))
        // The primitive parity contract remains unchanged; production opts into
        // final requirements early so its one correction targets the right stage.
        XCTAssertNoThrow(try KnowledgeReadingEditValidation.validate(output([0]), items: [item]))
    }
    private func fixture() throws -> [[String: Any]] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "ReadingEditParity", withExtension: "json"))
        let value = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        return try XCTUnwrap(value["cases"] as? [[String: Any]])
    }

    private func bytes(_ value: Any) throws -> Data {
        try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed])
    }

    private func packets(_ args: [String: Any]) throws -> [[String: Any]] {
        let rows = try XCTUnwrap(args["segments"] as? [[String: Any]])
        let sources = try rows.map { try XCTUnwrap($0["text"] as? String) }
        let plan = try KnowledgeSpinePlan.validate(try XCTUnwrap(args["plan"]), segmentCount: sources.count)
        let options = args["options"] as? [String: Bool] ?? [:]
        return try KnowledgeReadingPackets.items(draft: try XCTUnwrap(args["draft"] as? [String: Any]), plan: plan, sources: sources,
            quoteCandidates: options["quote_candidates"] ?? false,
            extendedHighlightContext: options["extended_highlight_context"] ?? false,
            sentenceQuoteOptions: options["sentence_quote_options"] ?? false)
    }

    private func evaluate(_ operation: String, _ args: [String: Any]) throws -> Any {
        switch operation {
        case "packets": return try packets(args)
        case "batches":
            return try KnowledgeReadingPackets.batches(try XCTUnwrap(args["items"] as? [[String: Any]]), separateHighlights: args["separate"] as? Bool ?? false)
        case "validate":
            return try KnowledgeReadingEditValidation.validate(try XCTUnwrap(args["output"] as? [String: Any]),
                items: try XCTUnwrap(args["items"] as? [[String: Any]]), faithfulHighlightDisplay: args["faithful"] as? Bool ?? false)
        case "apply":
            let (draft, plan) = try KnowledgeReadingEditApplication.apply(draft: try XCTUnwrap(args["draft"] as? [String: Any]),
                plan: try XCTUnwrap(args["plan"] as? [String: Any]), edits: try XCTUnwrap(args["edits"] as? [[String: Any]]))
            return ["draft": draft, "plan": plan]
        case "pipeline":
            let items = try packets(args), faithful = args["faithful"] as? Bool ?? false
            let checked = try KnowledgeReadingEditValidation.validate(try XCTUnwrap(args["output"] as? [String: Any]), items: items, faithfulHighlightDisplay: faithful)
            let cached = try KnowledgeReadingEditValidation.validate(checked, items: items, faithfulHighlightDisplay: faithful)
            XCTAssertEqual(try bytes(cached), try bytes(checked), "Cached validated edits must replay identically")
            let (draft, plan) = try KnowledgeReadingEditApplication.apply(draft: try XCTUnwrap(args["draft"] as? [String: Any]),
                plan: try XCTUnwrap(args["plan"] as? [String: Any]), edits: try XCTUnwrap(checked["edits"] as? [[String: Any]]))
            let rows = try XCTUnwrap(args["segments"] as? [[String: Any]])
            let sources = try rows.map { row in KnowledgeSpineSupport.Source(id: try XCTUnwrap(row["id"] as? String),
                text: try XCTUnwrap(row["text"] as? String), startSeconds: row["start_seconds"] ?? NSNull()) }
            let raw = try KnowledgeReadingOutput.materialize(draft, sources: sources.map(\.text))
            let assembled = try KnowledgeSpineAssembly.assemble(raw, plan: plan, episodeTitle: "Synthetic episode", segments: rows,
                transcript: sources.map(\.text).joined(separator: " "))
            let resolved = try KnowledgeSpineEvidence.resolve(assembled, raw: raw,
                plan: KnowledgeSpinePlan.validate(plan, segmentCount: sources.count), sources: sources)
            return ["checked": checked, "draft": draft, "plan": plan, "resolved": resolved]
        default: throw KnowledgeSpineError.invalid("Unknown test operation")
        }
    }

    func testProductionReadingEditorParity() throws {
        let cases = try fixture()
        XCTAssertEqual(cases.count, 133)
        XCTAssertEqual(Set(cases.compactMap { $0["operation"] as? String }), ["packets", "batches", "validate", "apply", "pipeline"])
        for vector in cases {
            let name = try XCTUnwrap(vector["name"] as? String)
            let args = try XCTUnwrap(vector["arguments"] as? [String: Any]), before = try bytes(args)
            do {
                let output = try evaluate(try XCTUnwrap(vector["operation"] as? String), args)
                XCTAssertTrue(vector["error"] is NSNull, "Unexpected acceptance: \(name)")
                XCTAssertEqual(try bytes(output), try bytes(try XCTUnwrap(vector["output"])), name)
            } catch let error as KnowledgeSpineError {
                XCTAssertEqual(error, .invalid(vector["native_error"] as? String ?? "Expected success"), name)
            }
            XCTAssertEqual(try bytes(args), before, name)
        }
    }

    func testBatchingCountsScalarsKeepsOversizePacketsAndSeparatesKinds() throws {
        func item(_ id: String, _ kind: String, _ size: Int) -> [String: Any] {
            ["id": id, "kind": kind, "source": [["text": String(repeating: "😀", count: size)]]]
        }
        let exact = try KnowledgeReadingPackets.batches([item("a", "qa", 12000), item("b", "qa", 12000)])
        XCTAssertEqual(exact.count, 1)
        let large = item("large", "highlights", 24001)
        let batches = try KnowledgeReadingPackets.batches([large, item("ordinary", "qa", 1)], separateHighlights: true)
        XCTAssertEqual(batches.count, 2)
        XCTAssertEqual(batches[0][0]["id"] as? String, "ordinary")
        XCTAssertEqual(try bytes(batches[1][0]), try bytes(large))
    }

    func testNativeShapeAndIdentityFailuresDoNotPartiallyApplyEdits() throws {
        let vector = try XCTUnwrap(try fixture().first { $0["name"] as? String == "apply-ordinary" })
        let args = try XCTUnwrap(vector["arguments"] as? [String: Any])
        let draft = try XCTUnwrap(args["draft"] as? [String: Any]), plan = try XCTUnwrap(args["plan"] as? [String: Any])
        let edits = try XCTUnwrap(args["edits"] as? [[String: Any]]), before = try bytes(args)
        for id in ["chapter/-1", "chapter/999", "chapter/", "topic/0", "fact/0/0", "summary/0", "qa/0/1"] {
            var broken = edits
            broken.append(["id": id, "content": ["title": "Invalid"], "source_indices": [0]])
            XCTAssertThrowsError(try KnowledgeReadingEditApplication.apply(draft: draft, plan: plan, edits: broken))
            XCTAssertEqual(try bytes(args), before)
        }
        let locked = try KnowledgeSpinePlan.validate(plan, segmentCount: 4)
        XCTAssertThrowsError(try KnowledgeReadingPackets.items(draft: draft, plan: locked, sources: ["missing rows"]))
        XCTAssertThrowsError(try KnowledgeReadingPackets.items(draft: [:], plan: locked, sources: Array(repeating: "text", count: 4)))
        XCTAssertThrowsError(try KnowledgeReadingPackets.batches([["source": [["text": NSNull()]]]]))
    }
}
