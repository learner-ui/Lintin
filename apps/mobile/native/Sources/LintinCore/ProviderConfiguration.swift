import Foundation

public enum ProviderScope: String, Codable, Sendable { case llm, asr }
public enum ProviderKind: String, Codable, Sendable { case openAICompatible, elevenLabs, assemblyAI }

/// Desktop `ProviderSettings.api_mode`: Responses first with Chat Completions fallback, or one fixed protocol.
public enum ProviderAPIMode: String, Codable, Sendable { case auto, responses, chatCompletions = "chat_completions" }

public struct ProviderConfiguration: Codable, Equatable, Sendable {
    /// Desktop/Web reasoning-effort choices; `default` omits the field from requests.
    static let reasoningEfforts: Set<String> = ["default", "none", "minimal", "low", "medium", "high", "xhigh", "max"]

    public let id: String
    public let scope: ProviderScope
    public let provider: ProviderKind
    public let name: String
    public let baseURL: String
    public let model: String
    public let enabled: Bool
    public let apiMode: ProviderAPIMode
    public let reasoningEffort: String

    public init(id: String, scope: ProviderScope, provider: ProviderKind, name: String,
                baseURL: String, model: String, enabled: Bool,
                apiMode: ProviderAPIMode = .auto, reasoningEffort: String = "default") {
        self.id = id; self.scope = scope; self.provider = provider; self.name = name
        self.baseURL = baseURL; self.model = model; self.enabled = enabled
        self.apiMode = apiMode; self.reasoningEffort = reasoningEffort
    }

    enum CodingKeys: String, CodingKey { case id, scope, provider, name, baseURL, model, enabled, apiMode, reasoningEffort }

    /// Profiles saved before schema34 and older pages omit the protocol fields: they mean desktop's defaults.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(id: try c.decode(String.self, forKey: .id), scope: try c.decode(ProviderScope.self, forKey: .scope),
                  provider: try c.decode(ProviderKind.self, forKey: .provider), name: try c.decode(String.self, forKey: .name),
                  baseURL: try c.decode(String.self, forKey: .baseURL), model: try c.decode(String.self, forKey: .model),
                  enabled: try c.decode(Bool.self, forKey: .enabled),
                  apiMode: try c.decodeIfPresent(ProviderAPIMode.self, forKey: .apiMode) ?? .auto,
                  reasoningEffort: try c.decodeIfPresent(String.self, forKey: .reasoningEffort) ?? "default")
    }

    func validated() throws -> ProviderConfiguration {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let model = model.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let uuid = UUID(uuidString: id), uuid.uuidString == id,
              !name.isEmpty, name.count <= 100, model.count <= 256,
              !name.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains),
              !model.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains),
              !enabled || !model.isEmpty, Self.reasoningEfforts.contains(reasoningEffort),
              scope == .llm || (apiMode == .auto && reasoningEffort == "default"),
              (scope == .llm && provider == .openAICompatible) || (scope == .asr && provider != .openAICompatible),
              let normalized = Self.normalizedBaseURL(baseURL, allowLocalHTTP: scope == .llm) else {
            throw ProviderSettingsError.invalidConfiguration
        }
        return ProviderConfiguration(id: id, scope: scope, provider: provider, name: name,
            baseURL: normalized, model: model, enabled: enabled, apiMode: apiMode, reasoningEffort: reasoningEffort)
    }

    /// Desktop `ai_provider.normalize_base_url`: absolute http(s) without credentials/query/fragment; public hosts
    /// need HTTPS, HTTP is allowed only for loopback or a LAN IP (a phone reaches a Mac-hosted CPA over Wi-Fi);
    /// a pasted endpoint suffix is reduced to the API root. ASR endpoints stay HTTPS-only.
    static func normalizedBaseURL(_ value: String, allowLocalHTTP: Bool) -> String? {
        let address = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !address.isEmpty, !address.contains("\\"),
              !address.unicodeScalars.contains(where: CharacterSet.whitespacesAndNewlines.contains),
              let url = URLComponents(string: address), let scheme = url.scheme?.lowercased(),
              let host = url.host, !host.isEmpty, url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil, url.url != nil else { return nil }
        guard scheme == "https" || (scheme == "http" && allowLocalHTTP && isLocalHTTPHost(host)) else { return nil }
        var root = address
        while root.hasSuffix("/") { root.removeLast() }
        for suffix in ["/chat/completions", "/responses", "/models"] where root.hasSuffix(suffix) {
            root.removeLast(suffix.count)
            while root.hasSuffix("/") { root.removeLast() }
            break
        }
        return root
    }

    /// localhost, 127.0.0.1, ::1, or an address in 10/8, 172.16/12, 192.168/16, fc00::/7 (desktop's list).
    static func isLocalHTTPHost(_ rawHost: String) -> Bool {
        let host = rawHost.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        if ["localhost", "127.0.0.1", "::1"].contains(host) { return true }
        var v4 = in_addr()
        if inet_pton(AF_INET, host, &v4) == 1 {
            let octets = withUnsafeBytes(of: v4.s_addr) { Array($0) }
            return octets[0] == 10 || (octets[0] == 172 && (16...31).contains(octets[1])) || (octets[0] == 192 && octets[1] == 168)
        }
        var v6 = in6_addr()
        if inet_pton(AF_INET6, host, &v6) == 1 {
            let first = withUnsafeBytes(of: v6) { $0[0] }
            return first & 0xFE == 0xFC
        }
        return false
    }
}

/// The only credential information that may cross the bridge is presence, never account or secret.
public struct ProviderProfile: Codable, Sendable {
    public let configuration: ProviderConfiguration
    public let revision: Int
    public let hasCredential: Bool
    /// The one current LLM service used by every AI feature (Web `is_active`). Not part of the configuration revision.
    public var active: Bool = false

    public init(configuration: ProviderConfiguration, revision: Int, hasCredential: Bool, active: Bool = false) {
        self.configuration = configuration; self.revision = revision; self.hasCredential = hasCredential; self.active = active
    }
}

public enum ProviderCredentialChange: Sendable { case keep, replace(String), remove }

struct StoredProvider {
    let configuration: ProviderConfiguration
    let revision: Int
    let account: String?
    var active: Bool = false
}

extension LibraryDatabase {
    func providerRecords() throws -> [StoredProvider] {
        try query("""
            SELECT id,scope,provider,name,base_url,model,enabled,revision,secret_account,api_mode,reasoning_effort,is_active
            FROM provider_profiles ORDER BY scope,name,id
            """).map { row in
            guard let id = row[0], let scope = row[1].flatMap(ProviderScope.init), let provider = row[2].flatMap(ProviderKind.init),
                  let name = row[3], let url = row[4], let model = row[5], let enabled = row[6],
                  let revision = row[7].flatMap(Int.init), revision > 0, let mode = row[9].flatMap(ProviderAPIMode.init),
                  let effort = row[10] else { throw LibraryDatabaseError.invalidInput }
            let configuration = try ProviderConfiguration(id: id, scope: scope, provider: provider, name: name,
                baseURL: url, model: model, enabled: enabled == "1", apiMode: mode, reasoningEffort: effort).validated()
            return StoredProvider(configuration: configuration, revision: revision, account: row[8], active: row[11] == "1")
        }
    }

    func writeProvider(_ config: ProviderConfiguration, account: String?, revision: Int) throws {
        try execute("""
            INSERT INTO provider_profiles(id,scope,provider,name,base_url,model,enabled,revision,secret_account,api_mode,reasoning_effort)
            VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,base_url=excluded.base_url,
            provider=excluded.provider,model=excluded.model,enabled=excluded.enabled,revision=excluded.revision,secret_account=excluded.secret_account,
            api_mode = excluded.api_mode,
            reasoning_effort = excluded.reasoning_effort
            """, [config.id,config.scope.rawValue,config.provider.rawValue,config.name,config.baseURL,config.model,
                   config.enabled ? "1" : "0",String(revision),account,config.apiMode.rawValue,config.reasoningEffort])
        // A disabled profile (or one without a key) cannot stay the current service.
        if !config.enabled || account == nil { try execute("UPDATE provider_profiles SET is_active=0 WHERE id=?", [config.id]) }
    }
}

extension LibraryDatabase {
    /// schema34: protocol mode, reasoning effort and one current service per scope (desktop `ai_providers.is_active`).
    /// The most recently registered active knowledge capability's enabled profile becomes current, so an existing
    /// setup keeps working without a new choice.
    func migrateProviderModes() throws {
        // Repeatable: a database that already has a column (a rewound fixture, a retried upgrade) keeps it.
        let columns = Set(try query("PRAGMA table_info(provider_profiles)").compactMap { $0[1] })
        if !columns.contains("api_mode") {
            try execute("ALTER TABLE provider_profiles ADD COLUMN api_mode TEXT NOT NULL DEFAULT 'auto' CHECK(api_mode IN ('auto','responses','chat_completions'))")
        }
        if !columns.contains("reasoning_effort") {
            try execute("ALTER TABLE provider_profiles ADD COLUMN reasoning_effort TEXT NOT NULL DEFAULT 'default'")
        }
        if !columns.contains("is_active") {
            try execute("ALTER TABLE provider_profiles ADD COLUMN is_active INTEGER NOT NULL DEFAULT 0 CHECK(is_active IN (0,1))")
        }
        try execute("CREATE UNIQUE INDEX IF NOT EXISTS provider_one_active ON provider_profiles(scope) WHERE is_active=1")
        try execute("""
            UPDATE provider_profiles SET is_active=1 WHERE id=(
                SELECT p.id FROM provider_profiles p JOIN llm_response_capabilities c ON c.provider_id=p.id AND c.status='ACTIVE'
                WHERE p.scope='llm' AND p.enabled=1 AND p.secret_account IS NOT NULL ORDER BY c.registered_at DESC LIMIT 1)
            """)
        try execute("PRAGMA user_version=34")
    }
}
