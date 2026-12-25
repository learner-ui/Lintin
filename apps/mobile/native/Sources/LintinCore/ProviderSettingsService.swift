import Foundation
import OSLog

/// One application-owned actor serializes configuration and Keychain changes. No networking occurs here.
public actor ProviderSettingsService {
    private let database: LibraryDatabase
    private let secrets: any ProviderSecretStore
    private static let logger = Logger(subsystem: "app.lintin.mobile", category: "provider-settings")

    public init(databaseURL: URL, writer: NativeDatabaseWriter? = nil, secrets: any ProviderSecretStore = ProviderKeychain()) throws {
        database = try LibraryDatabase(url: databaseURL, writer: writer)
        self.secrets = secrets
    }

    /// Native composition check; never exposed through the bridge.
    func usesWriter(_ writer: NativeDatabaseWriter) -> Bool { database.writer === writer }

    public func profiles() throws -> [ProviderProfile] {
        try cleanUnusedCredentials()
        return try database.providerRecords().map { record in
            ProviderProfile(configuration: record.configuration, revision: record.revision,
                hasCredential: try record.account.map { try secrets.read(account: $0) != nil } ?? false, active: record.active)
        }
    }

    /// Web "Enable": the one current service of its scope (desktop `activate`). An LLM service needs a model and a
    /// saved key; its desktop-parity capability is registered here, so every AI feature can use it without another step.
    public func activate(id: String, expectedRevision: Int) throws -> [ProviderProfile] {
        try database.transaction {
            guard let record = try database.providerRecords().first(where: { $0.configuration.id == id }),
                  record.revision == expectedRevision else { throw ProviderSettingsError.conflict }
            guard record.configuration.enabled, let account = record.account, try secrets.read(account: account) != nil,
                  !record.configuration.model.isEmpty else { throw ProviderSettingsError.credentialRequired }
            try database.execute("UPDATE provider_profiles SET is_active=0 WHERE scope=? AND id<>?", [record.configuration.scope.rawValue, id])
            try database.execute("UPDATE provider_profiles SET is_active=1 WHERE id=?", [id])
            if record.configuration.scope == .llm { _ = try ensureCurrentCapability() }
        }
        return try profiles()
    }

    /// Desktop `preview_models`: a typed key, or the saved key only when the address is unchanged — a stored secret
    /// never travels to a newly entered host. The key stays inside Native.
    func previewTarget(profileID: String?, baseURL: String, apiKey: String?) throws -> (ProviderConfiguration, String) {
        guard let url = ProviderConfiguration.normalizedBaseURL(baseURL, allowLocalHTTP: true) else { throw ProviderSettingsError.invalidConfiguration }
        var key = (apiKey ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if key.isEmpty, let profileID {
            guard let record = try database.providerRecords().first(where: { $0.configuration.id == profileID }),
                  record.configuration.scope == .llm else { throw ProviderSettingsError.conflict }
            guard record.configuration.baseURL == url else { throw ProviderSettingsError.addressChanged }
            key = try record.account.flatMap { try secrets.read(account: $0) } ?? ""
        }
        guard !key.isEmpty, key.utf8.count <= 8192 else { throw ProviderSettingsError.credentialRequired }
        return (ProviderConfiguration(id: UUID().uuidString, scope: .llm, provider: .openAICompatible, name: "Draft",
                                      baseURL: url, model: "", enabled: false), key)
    }

    /// Desktop `/api/ai/test` works on a saved profile, enabled or not, with its saved key and model.
    func testTarget(id: String, expectedRevision: Int) throws -> (ProviderConfiguration, String) {
        guard let record = try database.providerRecords().first(where: { $0.configuration.id == id }),
              record.revision == expectedRevision, record.configuration.scope == .llm else { throw ProviderSettingsError.conflict }
        guard !record.configuration.model.isEmpty, let account = record.account, let key = try secrets.read(account: account) else {
            throw ProviderSettingsError.credentialRequired
        }
        return (record.configuration, key)
    }

    /// Web "Use for episode processing" unchecked: the service stays saved but is no longer the default of its scope.
    public func deactivate(id: String, expectedRevision: Int) throws -> [ProviderProfile] {
        try database.transaction {
            guard let record = try database.providerRecords().first(where: { $0.configuration.id == id }),
                  record.revision == expectedRevision else { throw ProviderSettingsError.conflict }
            try database.execute("UPDATE provider_profiles SET is_active=0 WHERE id=?", [id])
        }
        return try profiles()
    }

    /// The current LLM service's capability, re-registered after any revision change of that service. Local only.
    /// A manually registered provider-count capability of the same service is replaced: the current service always
    /// follows desktop semantics (any API mode, no pre-count).
    func ensureCurrentCapability() throws -> StoredResponsesCapability? {
        guard let record = try database.providerRecords().first(where: { $0.configuration.scope == .llm && $0.active }),
              record.configuration.enabled, let account = record.account, try secrets.read(account: account) != nil else { return nil }
        let limits = KnowledgeModelLimits.characterBounds(provider: record.configuration, revision: record.revision)
        let activeID = try database.query("SELECT id FROM llm_response_capabilities WHERE provider_id=? AND status='ACTIVE'",
                                          [record.configuration.id]).first?[0]
        if let activeID, let current = try? database.responsesCapability(id: activeID), current.capability.limits == limits {
            return current
        }
        return try database.registerResponsesCapability(id: UUID().uuidString,
            capability: ResponsesKnowledgeCapability(limits: limits, protocolEvidenceID: "desktop-parity/openai-compatible"),
            expectedActiveID: activeID)
    }

    public func knowledgeCapability(providerID: String, expectedRevision: Int) throws -> KnowledgeCapabilitySettings? {
        _ = try knowledgeProfile(providerID, revision: expectedRevision)
        return try database.activeResponsesCapability(providerID: providerID).map(KnowledgeCapabilitySettings.init)
    }

    /// Local-only, through the existing actor/writer. A supplied evidence ID does not prove connectivity.
    public func saveKnowledgeCapability(_ input: KnowledgeCapabilitySettings, expectedActiveID: String?,
                                        confirmed: Bool) throws -> KnowledgeCapabilitySettings {
        guard confirmed else { throw AIContentError.confirmationRequired }
        let profile = try knowledgeProfile(input.providerID, revision: input.providerRevision)
        let window: KnowledgeModelLimits.Window = input.sharedContextTokens.map { .shared(totalTokens: $0) } ?? .separateInputOutput
        let capability = ResponsesKnowledgeCapability(limits: .init(provider: profile.configuration,
            providerRevision: input.providerRevision, maximumInputTokens: input.maximumInputTokens,
            maximumOutputTokens: input.maximumOutputTokens, window: window, evidenceID: input.limitEvidence),
            protocolEvidenceID: input.protocolEvidence)
        return try KnowledgeCapabilitySettings(database.registerResponsesCapability(id: input.id,
            capability: capability, expectedActiveID: expectedActiveID))
    }

    public func removeKnowledgeCapability(providerID: String, expectedRevision: Int, capabilityID: String,
                                          confirmed: Bool) throws {
        guard confirmed else { throw AIContentError.confirmationRequired }
        _ = try knowledgeProfile(providerID, revision: expectedRevision)
        guard try database.activeResponsesCapability(providerID: providerID)?.id == capabilityID else {
            throw ProviderSettingsError.conflict
        }
        try database.revokeResponsesCapability(id: capabilityID)
    }

    private func knowledgeProfile(_ id: String, revision: Int) throws -> StoredProvider {
        guard let profile = try database.providerRecords().first(where: { $0.configuration.id == id }),
              profile.revision == revision, profile.configuration.scope == .llm else { throw ProviderSettingsError.conflict }
        return profile
    }

    /// expectedRevision is nil only for a new UUID. Existing profiles cannot be silently overwritten.
    public func save(_ input: ProviderConfiguration, expectedRevision: Int?,
                     credential: ProviderCredentialChange) throws -> ProviderProfile {
        let config = try input.validated()
        try cleanUnusedCredentials()
        let previous = try database.providerRecords().first { $0.configuration.id == config.id }
        guard previous?.revision == expectedRevision,
              previous == nil || previous?.configuration.scope == config.scope else { throw ProviderSettingsError.conflict }
        var account = previous?.account
        let destinationChanged = previous.map { $0.configuration.baseURL != config.baseURL || $0.configuration.provider != config.provider } ?? false
        if destinationChanged { account = nil }
        var insertedAccount: String?
        switch credential {
        case .keep: break
        case .remove: account = nil
        case .replace(let secret):
            guard !secret.isEmpty, secret.utf8.count <= 8192,
                  !secret.unicodeScalars.contains(where: CharacterSet.whitespacesAndNewlines.contains),
                  !secret.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else {
                throw ProviderSettingsError.invalidConfiguration
            }
            let fresh = config.scope.rawValue + "." + UUID().uuidString
            // Reserve cleanup first: a crash after SecItemAdd must not leave an untracked key.
            try database.execute("INSERT INTO provider_secret_cleanup(account) VALUES(?)", [fresh])
            do { try secrets.insert(secret, account: fresh) }
            catch { try cleanUnusedCredentials(); throw error }
            insertedAccount = fresh; account = fresh
        }
        do {
            let present = try account.map { try secrets.read(account: $0) != nil } ?? false
            guard !config.enabled || present else { throw ProviderSettingsError.credentialRequired }
            let revision = (previous?.revision ?? 0) + 1
            try database.transaction {
                let current = try database.providerRecords().first { $0.configuration.id == config.id }
                guard current?.revision == expectedRevision else { throw ProviderSettingsError.conflict }
                try database.writeProvider(config, account: account, revision: revision)
                if let insertedAccount {
                    try database.execute("DELETE FROM provider_secret_cleanup WHERE account=?", [insertedAccount])
                }
                if let old = previous?.account, old != account {
                    try database.execute("INSERT OR IGNORE INTO provider_secret_cleanup(account) VALUES(?)", [old])
                }
            }
            // Cleanup failure is durably queued and logged; it does not undo a successful configuration save.
            try cleanUnusedCredentials()
            // Saving the current service creates a new revision; its capability follows it.
            if config.scope == .llm { _ = try ensureCurrentCapability() }
            let active = try database.providerRecords().first { $0.configuration.id == config.id }?.active ?? false
            return ProviderProfile(configuration: config, revision: revision, hasCredential: present, active: active)
        } catch {
            // A reserved new key remains in the durable cleanup queue until deletion succeeds.
            try? cleanUnusedCredentials()
            throw error
        }
    }

    public func delete(id: String, expectedRevision: Int) throws {
        try database.transaction {
            guard let current = try database.providerRecords().first(where: { $0.configuration.id == id }),
                  current.revision == expectedRevision else { throw ProviderSettingsError.conflict }
            // Web rule: enable another service before deleting the current one; history is kept either way.
            guard !current.active else { throw ProviderSettingsError.activeProfile }
            if let account = current.account {
                try database.execute("INSERT OR IGNORE INTO provider_secret_cleanup(account) VALUES(?)", [account])
            }
            try database.execute("DELETE FROM provider_profiles WHERE id=?", [id])
        }
        try cleanUnusedCredentials()
    }

    /// Future native transports consume this internally; never register a bridge method returning its value.
    func credential(id: String, scope: ProviderScope) throws -> String {
        guard let record = try database.providerRecords().first(where: { $0.configuration.id == id }),
              record.configuration.scope == scope, record.configuration.enabled,
              let account = record.account, let secret = try secrets.read(account: account) else {
            throw ProviderSettingsError.credentialRequired
        }
        return secret
    }

    /// One atomic actor read binds the native credential to the confirmed destination.
    /// A key may be rotated for polling, but a changed destination/provider cannot inherit a task.
    func asrCredential(for snapshot: ProviderConfiguration, submissionRevision: Int?) throws -> String {
        guard snapshot.scope == .asr,
              let current = try database.providerRecords().first(where: { $0.configuration.id == snapshot.id }),
              current.configuration.scope == .asr, current.configuration.enabled,
              current.configuration.provider == snapshot.provider, current.configuration.baseURL == snapshot.baseURL,
              submissionRevision == nil || (current.revision == submissionRevision && current.configuration == snapshot),
              let account = current.account, let secret = try secrets.read(account: account) else {
            throw ProviderSettingsError.credentialRequired
        }
        return secret
    }

    /// Native LLM requests bind the key to the exact confirmed profile and revision.
    /// Counting sends source text too: it must use this same gate, not an unauthenticated probe.
    func llmCredential(for snapshot: ProviderConfiguration, revision: Int) throws -> String {
        guard snapshot.scope == .llm, snapshot.provider == .openAICompatible, snapshot.enabled,
              let current = try database.providerRecords().first(where: { $0.configuration.id == snapshot.id }),
              current.configuration == snapshot, current.revision == revision,
              let account = current.account, let secret = try secrets.read(account: account) else {
            throw ProviderSettingsError.credentialRequired
        }
        return secret
    }

    private func cleanUnusedCredentials() throws {
        let referenced = Set(try database.providerRecords().compactMap(\.account))
        for row in try database.query("SELECT account FROM provider_secret_cleanup") {
            guard let account = row[0], !referenced.contains(account) else { continue }
            do {
                try secrets.remove(account: account)
                try database.execute("DELETE FROM provider_secret_cleanup WHERE account=?", [account])
            } catch {
                Self.logger.error("Unused provider credential cleanup deferred; retry on next settings access")
            }
        }
    }
}
