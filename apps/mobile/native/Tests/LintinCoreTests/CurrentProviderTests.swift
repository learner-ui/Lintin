import Foundation
import XCTest
@testable import LintinCore

/// The current LLM service (Web "Enable"): automatic desktop-parity capability, LAN CPA configuration, and a feature
/// run over a Chat-Completions-only endpoint. In-memory secrets and a synthetic transport only; no network.
final class CurrentProviderTests: XCTestCase {
    /// Behaves like a Chat-Completions-only proxy (e.g. CLIProxyAPI): `/responses` is 404.
    private actor ChatOnlyWire: ProviderHTTPStreamingTransport {
        private(set) var paths: [String] = []
        private(set) var bodies: [[String: Any]] = []
        private(set) var keys: [String] = []
        private(set) var timeouts: [TimeInterval] = []
        let content: String
        init(content: String) { self.content = content }
        func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
            timeouts.append(request.timeoutInterval)
            paths.append(request.url?.path ?? ""); keys.append(request.value(forHTTPHeaderField: "Authorization") ?? "")
            bodies.append((try? JSONSerialization.jsonObject(with: request.httpBody ?? Data())) as? [String: Any] ?? [:])
            if request.url?.path.hasSuffix("/responses") == true { return .init(data: Data("{\"error\":\"not found\"}".utf8), status: 404) }
            let reply: [String: Any] = ["id": "chatcmpl-fixture", "choices": [["message": ["role": "assistant", "content": content]]]]
            return .init(data: try JSONSerialization.data(withJSONObject: reply), status: 200)
        }
        func stream(_ request: URLRequest, onEvent: @Sendable (Data) async throws -> Bool) async throws {
            throw ProviderTransportError.unavailable
        }
    }

    func testKnowledgeGenerationHasWebsLongTaskTimeoutInBothAutomaticProtocolAttempts() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        _ = try await f.settings.activate(id: f.profile.configuration.id, expectedRevision: 1)
        let capability = try await f.settings.ensureCurrentCapability()
        let current = try XCTUnwrap(capability)
        let wire = ChatOnlyWire(content: "{\"summary\":\"fixture\"}")
        let port = try KnowledgePorts.make(capability: current.capability, settings: f.settings, transport: wire)
        _ = try await port.generate(f.request())
        let timeouts = await wire.timeouts
        XCTAssertEqual(timeouts, [240, 240], "Responses rejection and Chat fallback share Web's 240-second knowledge policy")
    }

    func testStaleCapabilityAndAcceptedRequestBinding() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let cap = try f.register(), accepted = try f.reserve(cap.id)
        let service = try KnowledgeGenerationService(writer: f.writer, settings: f.settings)
        try f.db.execute("UPDATE llm_response_capabilities SET status='REVOKED' WHERE id=?", [cap.id])
        _ = try await service.start(episodeID: 1, capabilityID: cap.id, requestID: accepted.id, confirmed: true)
        do {
            _ = try await service.start(episodeID: 1, capabilityID: "different", requestID: accepted.id, confirmed: true)
            XCTFail("changed intent")
        } catch { guard case KnowledgeGenerationError.requestConflict = error else { return XCTFail("Unexpected error") } }
        let request = UUID().uuidString
        do {
            _ = try await service.start(episodeID: 1, capabilityID: cap.id, requestID: request, confirmed: true)
            XCTFail("retired model")
        } catch { guard case KnowledgeGenerationError.modelChanged = error else { return XCTFail("Unexpected error") } }
        XCTAssertNil(try f.db.aiBundleAttempt(id: request))
    }

    private func llm(_ f: CapabilityFixture) async throws -> ProviderProfile {
        let profiles = try await f.settings.profiles()
        return try XCTUnwrap(profiles.first { $0.configuration.id == f.profile.configuration.id })
    }

    func testEnableRegistersOneAutomaticCapabilityThatFollowsTheService() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let manual = try f.register()
        let initial = try await llm(f)
        XCTAssertFalse(initial.active)
        let noCurrent = try await f.settings.ensureCurrentCapability()
        XCTAssertNil(noCurrent)
        let service = try KnowledgeGenerationService(writer: f.writer, settings: f.settings)
        let beforeEnable = try await service.models()
        XCTAssertTrue(beforeEnable.isEmpty)
        let enabled = try await f.settings.activate(id: f.profile.configuration.id, expectedRevision: 1)
        let offered = try await service.models()
        XCTAssertEqual(offered.map(\.model), ["fixture-model"])
        XCTAssertEqual(enabled.filter(\.active).map(\.configuration.id), [f.profile.configuration.id])
        let current = try await f.settings.ensureCurrentCapability()
        let first = try XCTUnwrap(current)
        XCTAssertEqual(first.capability.limits.admission, .characterBounds)
        XCTAssertEqual(first.capability.limits.providerRevision, 1)
        XCTAssertEqual(offered.map(\.capabilityID), [first.id])
        // The manual provider-count registration is replaced; enabling again is idempotent.
        XCTAssertEqual(try f.db.query("SELECT status FROM llm_response_capabilities WHERE id=?", [manual.id]), [["REVOKED"]])
        let again = try await f.settings.ensureCurrentCapability()
        XCTAssertEqual(again?.id, first.id)

        // A Mac-hosted CPA on the LAN: HTTP LAN address, pasted endpoint suffix, Chat Completions, new key.
        let lan = ProviderConfiguration(id: f.profile.configuration.id, scope: .llm, provider: .openAICompatible, name: "CPA / CLIProxyAPI",
            baseURL: "http://192.168.1.20:8317/v1/chat/completions", model: "gpt-fixture", enabled: true,
            apiMode: .chatCompletions, reasoningEffort: "high")
        let saved = try await f.settings.save(lan, expectedRevision: 1, credential: .replace("sk-lan-fixture"))
        XCTAssertEqual(saved.revision, 2); XCTAssertTrue(saved.active)
        XCTAssertEqual(saved.configuration.baseURL, "http://192.168.1.20:8317/v1")
        let rebound = try await f.settings.ensureCurrentCapability()
        XCTAssertEqual(rebound?.capability.limits.providerRevision, 2)
        XCTAssertEqual(rebound?.capability.limits.provider.apiMode, .chatCompletions)
        XCTAssertEqual(try f.db.query("SELECT status FROM llm_response_capabilities WHERE id=?", [first.id]), [["REVOKED"]])

        // Public HTTP is refused; the current service cannot be deleted (Web rule).
        let publicHTTP = ProviderConfiguration(id: UUID().uuidString, scope: .llm, provider: .openAICompatible, name: "Public",
            baseURL: "http://api.example.com/v1", model: "m", enabled: false)
        do { _ = try await f.settings.save(publicHTTP, expectedRevision: nil, credential: .keep); XCTFail("public http") }
        catch { guard case ProviderSettingsError.invalidConfiguration = error else { return XCTFail("\(error)") } }
        do { try await f.settings.delete(id: f.profile.configuration.id, expectedRevision: 2); XCTFail("delete current") }
        catch { guard case ProviderSettingsError.activeProfile = error else { return XCTFail("\(error)") } }

        // Disabling the service clears "current": no feature may use it any more.
        let disabled = ProviderConfiguration(id: lan.id, scope: .llm, provider: .openAICompatible, name: lan.name,
            baseURL: saved.configuration.baseURL, model: lan.model, enabled: false, apiMode: .chatCompletions, reasoningEffort: "high")
        let off = try await f.settings.save(disabled, expectedRevision: 2, credential: .keep)
        XCTAssertFalse(off.active)
        let none = try await f.settings.ensureCurrentCapability()
        XCTAssertNil(none)
        do { _ = try await f.settings.activate(id: lan.id, expectedRevision: 3); XCTFail("disabled") }
        catch { guard case ProviderSettingsError.credentialRequired = error else { return XCTFail("\(error)") } }
    }

    func testSchema34UpgradeMakesThePreviouslyUsedServiceCurrent() throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        _ = try f.register()
        try f.db.execute("DROP INDEX provider_one_active")
        for column in ["is_active", "reasoning_effort", "api_mode"] { try f.db.execute("ALTER TABLE provider_profiles DROP COLUMN \(column)") }
        try f.db.execute("PRAGMA user_version=33")
        let migrated = try LibraryDatabase(url: f.writer.url, writer: f.writer)
        XCTAssertEqual(try migrated.query("SELECT id,api_mode,reasoning_effort,is_active FROM provider_profiles WHERE scope='llm'"),
                       [[f.profile.configuration.id, "auto", "default", "1"]])
        XCTAssertEqual(try migrated.query("SELECT is_active FROM provider_profiles WHERE scope='asr'"), [["0"]])
        XCTAssertEqual(try migrated.query("PRAGMA user_version"), [["47"]])
        XCTAssertEqual(try migrated.providerRecords().first { $0.configuration.scope == .llm }?.configuration.apiMode, .auto)
    }

    func testTranslationRunsOverAChatOnlyServiceWithoutCountingTokens() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        // An existing published AI bundle (made earlier with any capability).
        let manual = try f.register()
        let bundle = try f.reserve(manual.id)
        try f.db.stageAIBundle(id: bundle.id, envelope: f.envelope("原摘要"))
        try f.db.publishAIBundle(id: bundle.id)
        _ = try await f.settings.activate(id: f.profile.configuration.id, expectedRevision: 1)
        let current = try await f.settings.ensureCurrentCapability()
        let capability = try XCTUnwrap(current)
        // A proxy reply with prose around a fenced object is accepted, as on desktop.
        let wire = ChatOnlyWire(content: "Here it is:\n```json\n{\"summary\": \"Translated summary\", \"mindmap\":{\"name\":\"One\",\"children\":[]}, \"transcript\":[{\"sentence_id\":\"0\",\"text\":\"Translated source\"}]}\n```")
        let service = try EpisodeTranslationService(writer: f.writer, settings: f.settings, transport: wire)
        // Exercise the same decoder as KnowledgePlugin with the browser's lowercase UUID.
        let browserID = "aeb7de48-954a-4f66-b170-c95e9c54c41d"
        let command = try EpisodeTranslationRequest(languageCode: "en", capabilityID: capability.id,
            requestID: browserID, confirmed: true)
        let run = try await service.translate(episodeID: 1, languageCode: command.languageCode, capabilityID: command.capabilityID,
                                              requestID: command.requestID, confirmed: true)
        XCTAssertEqual(run["run_id"] as? String, browserID.uppercased())
        XCTAssertEqual(run["model"] as? String, f.profile.configuration.model)
        XCTAssertEqual(run["status"] as? String, "SUCCEEDED")
        XCTAssertEqual((run["output"] as? [String: Any])?["summary"] as? String, "Translated summary")
        let paths = await wire.paths, bodies = await wire.bodies, keys = await wire.keys
        XCTAssertEqual(paths, ["/v1/responses", "/v1/chat/completions"], "auto: Responses first, then Chat after 404; nothing counted")
        XCTAssertEqual(Set(bodies[0].keys), ["model", "instructions", "input", "store", "text"])
        XCTAssertEqual(Set(bodies[1].keys), ["model", "messages", "response_format"])
        XCTAssertEqual(keys, ["Bearer fixture-key-never-persisted", "Bearer fixture-key-never-persisted"])

        // Changing Settings must affect the next translation, even while the
        // episode workspace still has a previous model choice in memory.
        let switched = ProviderConfiguration(id: f.profile.configuration.id, scope: .llm, provider: .openAICompatible,
            name: "Current service", baseURL: f.profile.configuration.baseURL, model: "gemini-3.8-flash-high",
            enabled: true, apiMode: .chatCompletions)
        _ = try await f.settings.save(switched, expectedRevision: 1, credential: .keep)
        do {
            _ = try await service.translate(episodeID: 1, languageCode: "ja", capabilityID: capability.id,
                requestID: UUID().uuidString, confirmed: true)
            XCTFail("stale model must not send")
        } catch EpisodeTranslationError.modelUnavailable {}
        let generation = try KnowledgeGenerationService(writer: f.writer, settings: f.settings)
        let choices = try await generation.models()
        let selected = try XCTUnwrap(choices.first)
        let next = try await service.translate(episodeID: 1, languageCode: "ja", capabilityID: selected.capabilityID,
            requestID: UUID().uuidString, confirmed: true)
        XCTAssertEqual(next["model"] as? String, switched.model)
        XCTAssertEqual(next["status"] as? String, "SUCCEEDED")
        let switchedBodies = await wire.bodies
        XCTAssertEqual(switchedBodies.count, 3)
        XCTAssertEqual(switchedBodies.last?["model"] as? String, switched.model)
    }

    private actor ModelsWire: ProviderHTTPTransport {
        private(set) var calls: [(path: String, key: String, body: [String: Any])] = []
        func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
            calls.append((request.url?.path ?? "", request.value(forHTTPHeaderField: "Authorization") ?? "",
                          (try? JSONSerialization.jsonObject(with: request.httpBody ?? Data())) as? [String: Any] ?? [:]))
            if request.url?.path.hasSuffix("/models") == true {
                return .init(data: Data(#"{"data":[{"id":"z-model"},{"id":"a-model"}]}"#.utf8), status: 200)
            }
            let reply: [String: Any] = ["id": "resp", "output_text": String(repeating: "播客", count: 150)]
            return .init(data: try JSONSerialization.data(withJSONObject: reply), status: 200)
        }
    }

    func testFetchModelsAndTestFollowDesktopKeyRules() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let id = f.profile.configuration.id, wire = ModelsWire()
        // Draft with a typed key, even before saving.
        let typed = try await ProviderConnection.models(settings: f.settings, profileID: nil, baseURL: "http://10.0.0.5:8317/v1/models",
                                                        apiKey: " sk-typed ", transport: wire)
        XCTAssertEqual(typed, ["a-model", "z-model"])
        // Saved key only for the unchanged address; a new host needs the key typed again.
        _ = try await ProviderConnection.models(settings: f.settings, profileID: id, baseURL: "https://example.invalid/v1/", apiKey: nil, transport: wire)
        do { _ = try await ProviderConnection.models(settings: f.settings, profileID: id, baseURL: "https://other.invalid/v1", apiKey: nil, transport: wire); XCTFail("moved") }
        catch { guard case ProviderSettingsError.addressChanged = error else { return XCTFail("\(error)") } }
        do { _ = try await ProviderConnection.models(settings: f.settings, profileID: nil, baseURL: "https://other.invalid/v1", apiKey: "", transport: wire); XCTFail("no key") }
        catch { guard case ProviderSettingsError.credentialRequired = error else { return XCTFail("\(error)") } }
        // The connection test uses the saved profile (enabled or not), desktop's question, and returns 200 characters.
        let message = try await ProviderConnection.test(settings: f.settings, id: id, expectedRevision: 1, transport: wire)
        XCTAssertEqual(message.count, 200)
        let calls = await wire.calls
        XCTAssertEqual(calls.map(\.path), ["/v1/models", "/v1/models", "/v1/responses"])
        XCTAssertEqual(calls.map(\.key), ["Bearer sk-typed", "Bearer fixture-key-never-persisted", "Bearer fixture-key-never-persisted"])
        XCTAssertEqual(calls[2].body["instructions"] as? String, "请简短回答用户的问题。")
        XCTAssertEqual(calls[2].body["input"] as? String, "播客是什么？")
        XCTAssertNil(calls[2].body["text"], "the connection test asks for plain text")
    }
}
