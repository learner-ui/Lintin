import XCTest
@testable import LintinCore

final class TranslationMindmapTests: XCTestCase {
    func testIdentifiedLabelsPreserveEveryNodeAndRejectMissingCopiedOrDuplicateLabels() throws {
        let tree = try PromptInputJSON.parse(#"{"name":"足球生意","children":[{"name":"商业动态","kind":"chapter","timestamp":75.35,"children":["品牌竞争",{"name":"Meta","children":[]}]}]}"#)
        let labels = zip(TranslationMindmap.nodes(tree), ["Football business", "Business news", "Brand competition", "Meta"]).map { ["id": $0["id"]!, "text": $1] }
        let result = try TranslationMindmap.project(tree, labels: Array(labels.reversed()), language: "en")
        XCTAssertTrue(TranslationMindmap.complete(tree, result, language: "en"))
        let child = ((result as? [String: Any])?["children"] as? [[String: Any]])?.first
        XCTAssertEqual(child?["timestamp"] as? Double, 75.35)
        XCTAssertEqual(child?["kind"] as? String, "chapter")
        XCTAssertEqual((child?["children"] as? [Any])?.first as? String, "Brand competition")
        for invalid in [Array(labels.dropLast()), labels + [labels[0]], Array(repeating: labels[0], count: labels.count), TranslationMindmap.nodes(tree)] {
            XCTAssertThrowsError(try TranslationMindmap.project(tree, labels: invalid, language: "en"))
        }
        let copied = try JSONSerialization.jsonObject(with: Data(tree.encoded().utf8))
        XCTAssertFalse(TranslationMindmap.complete(tree, copied, language: "en"))
        let source = PromptInputJSON.object([("knowledge", .object([("mindmap", tree)])), ("transcript", .array([]))])
        XCTAssertThrowsError(try EpisodeTranslationOutput.validate(["mindmap": copied], source: source, languageCode: "en", languageLabel: "English"))
        let normalized = try EpisodeTranslationOutput.validate(["mindmap_nodes": labels], source: source, languageCode: "en", languageLabel: "English")
        XCTAssertTrue(TranslationMindmap.complete(tree, normalized["mindmap"], language: "en"))
    }
}
