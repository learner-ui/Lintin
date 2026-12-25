import Foundation

/// User-initiated settings calls to the configured endpoint (desktop `/api/ai/models/preview` and `/api/ai/test`).
/// Listing models is free; the test sends one short model request and may be billed, as the page states.
public enum ProviderConnection {
    public static func models(settings: ProviderSettingsService, profileID: String?, baseURL: String, apiKey: String?) async throws -> [String] {
        try await models(settings: settings, profileID: profileID, baseURL: baseURL, apiKey: apiKey, transport: nil)
    }

    static func models(settings: ProviderSettingsService, profileID: String?, baseURL: String, apiKey: String?,
                       transport: (any ProviderHTTPTransport)?) async throws -> [String] {
        let (configuration, key) = try await settings.previewTarget(profileID: profileID, baseURL: baseURL, apiKey: apiKey)
        return try await OpenAICompatibleClient(configuration: configuration, apiKey: key,
            transport: transport ?? ProviderHTTPClient(maximumResponseBytes: 4 * 1024 * 1024)).listModels()
    }

    /// The first 200 characters of the reply, like desktop's recorded test message.
    public static func test(settings: ProviderSettingsService, id: String, expectedRevision: Int) async throws -> String {
        try await test(settings: settings, id: id, expectedRevision: expectedRevision, transport: nil)
    }

    static func test(settings: ProviderSettingsService, id: String, expectedRevision: Int,
                     transport: (any ProviderHTTPTransport)?) async throws -> String {
        let (configuration, key) = try await settings.testTarget(id: id, expectedRevision: expectedRevision)
        let result = try await OpenAICompatibleClient(configuration: configuration, apiKey: key,
            transport: transport ?? ProviderHTTPClient(maximumResponseBytes: 4 * 1024 * 1024))
            .generate(system: "请简短回答用户的问题。", user: "播客是什么？", json: false)
        return String(result.text.prefix(200))
    }
}
