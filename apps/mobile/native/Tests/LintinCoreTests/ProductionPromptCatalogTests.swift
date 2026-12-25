import CryptoKit
import Foundation
import XCTest
@testable import LintinCore

final class ProductionPromptCatalogTests: XCTestCase {
    private struct Vector: Decodable {
        let prompt_id: String
        let version: String
        let values: [String: String]
        let system: String
        let user: String
    }

    func testAllBundledDefaultsMatchPythonRenderingByteForByte() throws {
        let catalog = try ProductionPromptCatalog.bundled()
        let url = try XCTUnwrap(Bundle.module.url(forResource: "PromptParity", withExtension: "json"))
        let vectors = try JSONDecoder().decode([Vector].self, from: Data(contentsOf: url))
        // + bounded translation repair (Web orchestration, 2026-11-07).
        XCTAssertEqual(catalog.promptIDs.count, 21)
        XCTAssertEqual(vectors.count, 42)
        XCTAssertEqual(Set(vectors.map(\.prompt_id)), Set(catalog.promptIDs))
        for vector in vectors {
            let rendered = try catalog.prompt(vector.prompt_id).render(vector.values)
            XCTAssertEqual(rendered.promptID, vector.prompt_id)
            XCTAssertEqual(rendered.version, vector.version)
            XCTAssertEqual(Data(rendered.system.utf8), Data(vector.system.utf8), vector.prompt_id)
            XCTAssertEqual(Data(rendered.user.utf8), Data(vector.user.utf8), vector.prompt_id)
        }
    }

    func testMissingUnexpectedAndUnknownInputsRejectWithoutFallback() throws {
        let catalog = try ProductionPromptCatalog.bundled()
        let prompt = try catalog.prompt("episode.answer")
        XCTAssertThrowsError(try prompt.render([:])) { XCTAssertEqual($0 as? ProductionPromptError, .invalidValues) }
        var values = Dictionary(uniqueKeysWithValues: prompt.requiredFields.map { ($0, "") })
        values["unexpected"] = "private-fixture-value"
        XCTAssertThrowsError(try prompt.render(values)) { XCTAssertEqual($0 as? ProductionPromptError, .invalidValues) }
        XCTAssertThrowsError(try catalog.prompt("episode.summary")) { XCTAssertEqual($0 as? ProductionPromptError, .unknownPrompt) }
        XCTAssertThrowsError(try catalog.prompt("../../secret"))
    }

    func testInputBracesAreLiteralAndNotRecursivelyInterpolated() throws {
        let prompt = try ProductionPromptCatalog.bundled().prompt("episode.answer")
        let rendered = try prompt.render(["conversation_prefix": "", "question": "literal {source_blocks}", "source_blocks": "source"])
        XCTAssertTrue(rendered.user.contains("literal {source_blocks}"))
        XCTAssertFalse(rendered.user.contains("literal source"))
    }

    private func fixture(promptOverride: [String: Any] = [:], entryOverride: [String: Any] = [:],
                         manifestOverride: [String: Any] = [:], corruptHash: Bool = false) throws -> [String: Data] {
        let prompt: [String: Any] = ["prompt_id": "test.task", "version": "fixture-v1",
            "input_schema": "fixture-input", "output_schema": "fixture-output", "constraints": [], "changelog": "fixture",
            "system_template": "literal {{json}}", "user_template": "{text}", "required_fields": ["text"],
            "system_parts": [["literal": "literal {{json}}"]], "user_parts": [["field": "text"]]]
            .merging(promptOverride) { _, new in new }
        let data = try JSONSerialization.data(withJSONObject: prompt)
        let hash = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        let entry = ["prompt_id": "test.task", "version": "fixture-v1", "path": "test.task/prompt.json", "sha256": corruptHash ? "bad" : hash]
            .merging(entryOverride) { _, new in new }
        let manifest: [String: Any] = ["format_version": 1, "selection": "registry_defaults_only", "prompts": [entry]]
            .merging(manifestOverride) { _, new in new }
        return ["manifest.json": try JSONSerialization.data(withJSONObject: manifest), "test.task/prompt.json": data]
    }

    private func load(_ resources: [String: Data]) throws -> ProductionPromptCatalog {
        try ProductionPromptCatalog { path in try XCTUnwrap(resources[path]) }
    }

    func testInvalidHashVersionPartsAndManifestFailClosed() throws {
        XCTAssertNoThrow(try load(fixture()))
        XCTAssertThrowsError(try load(fixture(corruptHash: true)))
        XCTAssertThrowsError(try load(fixture(entryOverride: ["version": "wrong-version"])))
        XCTAssertThrowsError(try load(fixture(manifestOverride: ["format_version": 2])))
        XCTAssertThrowsError(try load(fixture(manifestOverride: ["selection": "all_candidates"])))
        XCTAssertThrowsError(try load(fixture(manifestOverride: ["prompts": []])))
        XCTAssertThrowsError(try load(fixture(promptOverride: ["user_parts": [["literal": "changed"]]])))
        XCTAssertThrowsError(try load(fixture(promptOverride: ["user_parts": [["field": "text", "literal": "both"]]])))
        XCTAssertThrowsError(try load(fixture(promptOverride: ["required_fields": ["text", "text"]])))
        XCTAssertThrowsError(try load(fixture(promptOverride: ["required_fields": ["text", "unused"]])))
    }

    func testPathTraversalRejectedBeforeAnyTemplateRead() throws {
        let resources = try fixture(entryOverride: ["path": "../../secret"])
        var reads: [String] = []
        XCTAssertThrowsError(try ProductionPromptCatalog { path in
            reads.append(path)
            return try XCTUnwrap(resources[path])
        }) { XCTAssertEqual($0 as? ProductionPromptError, .invalidResource) }
        XCTAssertEqual(reads, ["manifest.json"])
    }

    func testDuplicateManifestIdentityAndOversizedResourcesReject() throws {
        var resources = try fixture()
        var manifest = try XCTUnwrap(JSONSerialization.jsonObject(with: resources["manifest.json"]!) as? [String: Any])
        let entries = try XCTUnwrap(manifest["prompts"] as? [[String: Any]])
        manifest["prompts"] = entries + entries
        resources["manifest.json"] = try JSONSerialization.data(withJSONObject: manifest)
        XCTAssertThrowsError(try load(resources)) { XCTAssertEqual($0 as? ProductionPromptError, .invalidResource) }
        XCTAssertThrowsError(try ProductionPromptCatalog { _ in Data(repeating: 32, count: 1_048_577) }) {
            XCTAssertEqual($0 as? ProductionPromptError, .invalidResource)
        }
    }
}
