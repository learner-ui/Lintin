import Foundation
import XCTest
@testable import LintinCore

/// Synthetic transport and in-memory secrets only; no network, Keychain or paid request.
final class EpisodeTranslationTests: XCTestCase {
    private actor Wire: ProviderHTTPTransport {
        private var outputs: [String]
        private(set) var inputs: [String] = []
        init(outputs: [String]) { self.outputs = outputs }
        func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
            inputs.append(try XCTUnwrap(body["input"] as? String))
            if request.url?.path.hasSuffix("/input_tokens") == true {
                return .init(data: Data("{\"object\":\"response.input_tokens\",\"input_tokens\":80}".utf8), status: 200)
            }
            let text = outputs.isEmpty ? "{}" : outputs.removeFirst()
            let envelope: [String: Any] = ["id": "resp_fixture", "object": "response", "status": "completed", "error": NSNull(),
                "incomplete_details": NSNull(), "output": [["id": "msg", "type": "message", "role": "assistant", "status": "completed",
                "content": [["type": "output_text", "text": text]]]]]
            return .init(data: try JSONSerialization.data(withJSONObject: envelope), status: 200)
        }
        var requests: Int { inputs.count }
    }

    private static let source = #"{"episode":{"title":"标题","podcast_title":"播客"},"knowledge":{"summary":"原摘要","takeaways":["要点一","要点二",3],"outline":[{"title":"章一","preview":"预览一"},{"title":"章二","preview":"预览二"},"坏项"],"mindmap":{"name":"根","children":[{"name":"组","kind":"group","children":[{"name":"章","timestamp":12.5,"kind":"chapter","children":["叶子A","叶子B"]}]},"孤叶"]},"keywords":[{"keyword":"词","explanation":"释义"}],"highlights":[{"text":"高亮","reason":"原因"}],"qa":[{"question":"问","answer":"答"}]},"transcript":[{"sentence_id":"0","start_seconds":0.0,"speaker":null,"text":"第一句"},{"sentence_id":"1","start_seconds":1.5,"speaker":"A","text":"第二句"}]}"#

    func testCompactJSONMatchesDesktopAndPartialOutputIsRejected() throws {
        // Expected bytes and validated output produced by desktop `json.dumps(..., separators=(",", ":"))`
        // and `EpisodeTranslationService.validate_output` on the same values.
        let parsed = try PromptInputJSON.parse(Self.source)
        XCTAssertEqual(parsed.encoded(compact: true), Self.source)
        let output: [String: Any] = ["summary": " Summary ", "takeaways": ["T1", 7], "outline": [["title": "C1", "preview": ""], "x"],
            "mindmap": ["name": "Root", "children": [["name": "Group", "children": [["name": "Chapter", "children": ["LeafA", "LeafB"]]]], ["name": "Orphan"]]],
            "keywords": [["keyword": " Word ", "explanation": NSNull()]], "highlights": "bad", "qa": [["question": "Q"], ["answer": "extra"]],
            "transcript": [["sentence_id": "0", "text": "First"], ["sentence_id": "1", "text": ""]]]
        // Legacy desktop fallback accepted missing translations. Mobile now rejects partial output.
        XCTAssertThrowsError(try EpisodeTranslationOutput.validate(output, source: parsed, languageCode: "en", languageLabel: "English"))
        XCTAssertThrowsError(try EpisodeTranslationOutput.validate(["x"], source: parsed, languageCode: "en", languageLabel: "English"))
        XCTAssertThrowsError(try PromptInputJSON.parse("{\"a\":1,}"))
        XCTAssertEqual(try PromptInputJSON.parse("{\"u\":\"\\ud83d\\ude00\\u4e2d\",\"n\":[1,2.5,1e3,-0]}").encoded(compact: true), "{\"u\":\"😀中\",\"n\":[1,2.5,1000.0,0]}")
    }

    private func publishBundle(_ f: CapabilityFixture, capabilityID: String, summary: String) throws {
        let attempt = try f.reserve(capabilityID)
        try f.db.stageAIBundle(id: attempt.id, envelope: f.envelope(summary))
        try f.db.publishAIBundle(id: attempt.id)
    }

    func testIncompleteProviderOutputIsAuditedAsFailureWithoutPublishing() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let record = try f.register()
        try publishBundle(f, capabilityID: record.id, summary: "原摘要")
        let wire = Wire(outputs: ["{}"])
        let service = try EpisodeTranslationService(writer: f.writer, settings: f.settings, transport: wire)
        let run = try await service.translate(episodeID: 1, languageCode: "en", capabilityID: record.id,
                                              requestID: UUID().uuidString, confirmed: true)
        XCTAssertEqual(run["status"] as? String, "FAILED")
        XCTAssertNil(run["output"])
        XCTAssertEqual(try f.db.query("SELECT status,output_json FROM episode_translation_runs"), [["FAILED", nil]])
        XCTAssertNotNil(try f.db.currentAIBundle(episodeID: 1))
    }

    func testReadingRepairDoesNotAttachOldTranslationIDsOrChangeSavedOutput() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        try TranscriptReadingFixture.seed(f)
        let record = try f.register()
        try publishBundle(f, capabilityID: record.id, summary: "原摘要")
        let wire = Wire(outputs: [])
        let service = try EpisodeTranslationService(writer: f.writer, settings: f.settings, transport: wire)
        let source = try await service.source(episodeID: 1)
        XCTAssertEqual(source.sentences, 4)
        XCTAssertTrue(source.json.contains("\"start_seconds\":10.27"))
        let saved = #"{"summary":"Translated summary","mindmap":{"name":"One","children":[]},"transcript":[{"sentence_id":"0","text":"Old whole-episode translation"}]}"#
        try f.db.execute("INSERT INTO episode_translation_runs(id,episode_id,language_code,status,capability_id,provider_name,model,prompt_version,knowledge_bundle_id,transcript_revision,input_sha256,sentence_count,sent_character_count,started_at,output_json) VALUES('old',1,'en','SUCCEEDED',?,'fixture','fixture','v',?,?,'old-coarse-input',1,100,1,?)",
            [record.id, source.bundleID, String(source.revision), saved])
        let stale = try await service.list(episodeID: 1)[0]
        XCTAssertEqual(stale["needs_retry"] as? Bool, true)
        XCTAssertEqual((stale["output"] as? [String: Any])?["summary"] as? String, "Translated summary")
        XCTAssertEqual(((stale["output"] as? [String: Any])?["transcript"] as? [Any])?.count, 0)
        XCTAssertEqual(try f.db.query("SELECT output_json FROM episode_translation_runs WHERE id='old'"), [[saved]])
        try f.db.execute("UPDATE episode_translation_runs SET input_sha256=? WHERE id='old'", [TranscriptReadingFixture.hash(Data(source.json.utf8))])
        let fresh = try await service.list(episodeID: 1)[0]
        XCTAssertEqual(fresh["needs_retry"] as? Bool, false)
        XCTAssertEqual(((fresh["output"] as? [String: Any])?["transcript"] as? [Any])?.count, 1)
        let calls = await wire.requests; XCTAssertEqual(calls, 0)
    }

    func testTranslationSendsTheWholeEpisodeOnceAndAuditsEachLanguage() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let record = try f.register()
        let clock = Clock(1_800_000_000)
        let wire = Wire(outputs: [#"{"summary": " Translated summary ", "mindmap":{"name":"One","children":[]}, "transcript": [{"sentence_id": "0", "text": "Translated source"}]}"#, "[]"])
        let service = try EpisodeTranslationService(writer: f.writer, settings: f.settings, transport: wire, clock: { clock.now })
        do { _ = try await service.translate(episodeID: 1, languageCode: "en", capabilityID: record.id, requestID: UUID().uuidString, confirmed: true); XCTFail("bundle") }
        catch { XCTAssertEqual(error as? EpisodeTranslationError, .knowledgeRequired) }
        try publishBundle(f, capabilityID: record.id, summary: "原摘要")
        for (language, capability, confirmed, expected) in [("en", record.id, false, EpisodeTranslationError.confirmationRequired),
                                                            ("fr", record.id, true, .invalidRequest), ("en", UUID().uuidString, true, .modelUnavailable)] {
            do { _ = try await service.translate(episodeID: 1, languageCode: language, capabilityID: capability, requestID: UUID().uuidString, confirmed: confirmed); XCTFail(language) }
            catch { XCTAssertEqual(error as? EpisodeTranslationError, expected) }
        }
        let refused = await wire.requests
        XCTAssertEqual(refused, 0, "refusals happen before any provider request")

        let run = try await service.translate(episodeID: 1, languageCode: "en", capabilityID: record.id, requestID: UUID().uuidString, confirmed: true)
        XCTAssertEqual(run["status"] as? String, "SUCCEEDED"); XCTAssertEqual(run["short_code"] as? String, "EN")
        let output = try XCTUnwrap(run["output"] as? [String: Any])
        XCTAssertEqual(output["summary"] as? String, "Translated summary")
        XCTAssertEqual(output["transcript"] as? [[String: String]], [["sentence_id": "0", "text": "Translated source"]])
        XCTAssertEqual((output["mindmap"] as? [String: Any])?["name"] as? String, "One", "the model explicitly supplies the root label")
        let inputs = await wire.inputs
        XCTAssertTrue(try XCTUnwrap(inputs.last).contains(#"{"episode":{"title":"One","podcast_title":"Fixture"},"knowledge":{"summary":"原摘要","takeaways":[],"outline":[],"mindmap":{"name":"One","children":[]},"keywords":[],"highlights":[],"qa":[]},"transcript":[{"sentence_id":"0","start_seconds":0.0,"speaker":null,"text":"Synthetic source"}]}"#))
        XCTAssertEqual(try f.db.query("SELECT language_code,status,sentence_count,prompt_version FROM episode_translation_runs"),
                       [["en", "SUCCEEDED", "1", "episode-translation-v4-complete-inventory"]])

        // A non-object model response fails once with a stored, provider-free message.
        let failed = try await service.translate(episodeID: 1, languageCode: "ja", capabilityID: record.id, requestID: UUID().uuidString, confirmed: true)
        XCTAssertEqual(failed["status"] as? String, "FAILED"); XCTAssertEqual(failed["error_message"] as? String, EpisodeTranslationService.failed)

        // A newer knowledge bundle makes the old translation unavailable instead of mismatching sections.
        try publishBundle(f, capabilityID: record.id, summary: "新摘要")
        let list = try await service.list(episodeID: 1)
        XCTAssertEqual(list.map { $0["language_code"] as? String }, ["en", "zh-Hans", "zh-Hant", "ja", "ko"])
        XCTAssertEqual(list.map { $0["status"] as? String }, ["MISSING", "MISSING", "MISSING", "FAILED", "MISSING"])

        // One running request per language; an abandoned lease expires; a new process marks a running request interrupted.
        try f.db.execute("INSERT INTO episode_translation_runs(id,episode_id,language_code,status,capability_id,provider_name,model,prompt_version,knowledge_bundle_id,transcript_revision,input_sha256,sentence_count,sent_character_count,started_at) VALUES('r',1,'ko','RUNNING','c','p','m','v','b',1,'x',1,1,?)",
                         [String(clock.now)])
        do { _ = try await service.translate(episodeID: 1, languageCode: "ko", capabilityID: record.id, requestID: UUID().uuidString, confirmed: true); XCTFail("running") }
        catch { XCTAssertEqual(error as? EpisodeTranslationError, .running) }
        clock.now += 601
        let expired = try await service.list(episodeID: 1).first { $0["language_code"] as? String == "ko" }
        XCTAssertEqual(expired?["error_message"] as? String, EpisodeTranslationService.expired)
        try f.db.execute("UPDATE episode_translation_runs SET status='RUNNING',error_message=NULL WHERE id='r'")
        _ = try EpisodeTranslationService(writer: f.writer, settings: f.settings, transport: wire, clock: { clock.now })
        XCTAssertEqual(try f.db.query("SELECT status,error_message FROM episode_translation_runs WHERE id='r'"), [["FAILED", EpisodeTranslationService.interrupted]])
    }
}
