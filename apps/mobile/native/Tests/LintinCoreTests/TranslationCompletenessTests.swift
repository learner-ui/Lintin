import XCTest
@testable import LintinCore

final class TranslationCompletenessTests: XCTestCase {
    private let source = #"{"knowledge":{"summary":"原摘要","mindmap":{"name":"根","children":[]}},"transcript":[{"sentence_id":"10","text":"第一句"},{"sentence_id":"20","text":"第二句"}]}"#

    private func validate(_ transcript: [[String: String]]) throws -> [String: Any] {
        try EpisodeTranslationOutput.validate(["summary": "Summary", "mindmap": ["name": "Root", "children": []], "transcript": transcript],
            source: PromptInputJSON.parse(source), languageCode: "en", languageLabel: "English")
    }

    func testTranscriptUsesIDsAndPreservesSourceOrder() throws {
        let result = try validate([["sentence_id": "20", "text": "Second"], ["sentence_id": "10", "text": "First"]])
        XCTAssertEqual(result["transcript"] as? [[String: String]],
                       [["sentence_id": "10", "text": "First"], ["sentence_id": "20", "text": "Second"]])
    }

    func testMissingDuplicateUnknownAndAbsentIDsAreRejected() {
        let first = ["sentence_id": "10", "text": "First"]
        for invalid in [[first], [first, first], [first, ["sentence_id": "30", "text": "Third"]],
                        [first, ["text": "Second"]], []] {
            XCTAssertThrowsError(try validate(invalid))
        }
    }

    func testEmptyAndPartialOutputCannotBeSuccessful() throws {
        let parsed = try PromptInputJSON.parse(source)
        let valid: [String: Any] = ["summary": "Summary", "mindmap": ["name": "Root", "children": []],
            "transcript": [["sentence_id": "10", "text": "First"], ["sentence_id": "20", "text": "Second"]]]
        XCTAssertThrowsError(try EpisodeTranslationOutput.validate([:], source: parsed, languageCode: "en", languageLabel: "English"))
        for field in ["summary", "mindmap", "transcript"] {
            var incomplete = valid; incomplete.removeValue(forKey: field)
            XCTAssertThrowsError(try EpisodeTranslationOutput.validate(incomplete, source: parsed, languageCode: "en", languageLabel: "English"), field)
        }
        XCTAssertThrowsError(try validate([["sentence_id": "10", "text": "First"], ["sentence_id": "20", "text": " \n"]]))
    }

    func testEveryNonemptyKnowledgeFieldRequiresOutputButEmptySourceArraysDoNot() throws {
        for (name, value) in [("takeaways", #"["要点"]"#), ("outline", #"[{"title":"章","preview":"预览"}]"#),
                              ("keywords", #"[{"keyword":"词","explanation":"解释"}]"#),
                              ("highlights", #"[{"text":"句","reason":"原因"}]"#), ("qa", #"[{"question":"问","answer":"答"}]"#)] {
            let source = try PromptInputJSON.parse("{\"knowledge\":{\"mindmap\":{\"name\":\"Meta\",\"children\":[]},\"\(name)\":\(value)},\"transcript\":[]}")
            let output: [String: Any] = ["mindmap": ["name": "Meta", "children": []]]
            XCTAssertThrowsError(try EpisodeTranslationOutput.validate(output, source: source, languageCode: "en", languageLabel: "English"), name)
        }
        let empty = try PromptInputJSON.parse(#"{"knowledge":{"mindmap":{"name":"Meta","children":[]}},"transcript":[]}"#)
        XCTAssertNoThrow(try EpisodeTranslationOutput.validate(["mindmap": ["name": "Meta", "children": []]], source: empty, languageCode: "en", languageLabel: "English"))
    }
}
