import Foundation
import Security
import XCTest
@testable import LintinCore

private final class TestProviderSecrets: ProviderSecretStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    var failInsert = false
    var failRemove = false
    func insert(_ secret: String, account: String) throws {
        try lock.withLock {
            if failInsert { throw ProviderSettingsError.keychain(errSecNotAvailable) }
            values[account] = secret
        }
    }
    func read(account: String) throws -> String? { lock.withLock { values[account] } }
    func remove(account: String) throws {
        try lock.withLock {
            if failRemove { throw ProviderSettingsError.keychain(errSecNotAvailable) }
            values.removeValue(forKey: account)
        }
    }
    var count: Int { lock.withLock { values.count } }
}

final class ProviderSettingsTests: XCTestCase {
    private func config(id: String = UUID().uuidString, scope: ProviderScope = .llm,
                        url: String = "https://example.com/v1", enabled: Bool = true) -> ProviderConfiguration {
        ProviderConfiguration(id: id, scope: scope, provider: scope == .llm ? .openAICompatible : .elevenLabs,
            name: "User profile", baseURL: url, model: "selected-model", enabled: enabled)
    }
    private func location() -> URL { FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathComponent("db.sqlite") }

    func testLLMCredentialRequiresExactSnapshotAndRevision() async throws {
        let url = location(); defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let service = try ProviderSettingsService(databaseURL: url, secrets: TestProviderSecrets())
        let original = config()
        let first = try await service.save(original, expectedRevision: nil, credential: .replace("fixture-key"))
        let key = try await service.llmCredential(for: first.configuration, revision: first.revision)
        XCTAssertEqual(key, "fixture-key")
        for snapshot in [config(id: original.id, url: "https://changed.example/v1"),
                         config(id: original.id, scope: .asr), config(id: original.id, enabled: false)] {
            do { _ = try await service.llmCredential(for: snapshot, revision: 1); XCTFail("Changed snapshot accepted") }
            catch ProviderSettingsError.credentialRequired { }
        }
        _ = try await service.save(original, expectedRevision: 1, credential: .replace("rotated-fixture-key"))
        do { _ = try await service.llmCredential(for: first.configuration, revision: 1); XCTFail("Stale revision accepted") }
        catch ProviderSettingsError.credentialRequired { }
        let rotated = try await service.llmCredential(for: first.configuration, revision: 2)
        XCTAssertEqual(rotated, "rotated-fixture-key")
        try await service.delete(id: original.id, expectedRevision: 2)
        do { _ = try await service.llmCredential(for: first.configuration, revision: 2); XCTFail("Deleted profile accepted") }
        catch ProviderSettingsError.credentialRequired { }
    }

    func testV6MigrationPreservesUserDataAndAddsEmptySettings() throws {
        let url = location(); defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        do {
            let db = try LibraryDatabase(url: url)
            try db.saveFeed(feedURL: "https://example.com/rss", title: "Existing", episodes: [
                .init(guid: "1", title: "One", audioURL: "https://example.com/a.mp3")
            ], refreshedAt: 1)
            try db.savePlayback(episodeID: 1, position: 42, updatedAt: 1)
            _ = try db.reserveDownload(episodeID: 1)
            try db.execute("DROP TABLE provider_profiles")
            try db.execute("DROP TABLE provider_secret_cleanup")
            try removeLibraryMetadataForLegacyFixture(db)
            try db.execute("PRAGMA user_version=6")
            try removeASRSchemaForLegacyFixture(db)
        }
        let db = try LibraryDatabase(url: url)
        XCTAssertEqual(try db.query("PRAGMA user_version"), [["47"]])
        XCTAssertEqual(try db.playbackSource(episodeID: 1).position, 42)
        XCTAssertEqual(try db.downloads().count, 1)
        XCTAssertTrue(try db.providerRecords().isEmpty)
        XCTAssertEqual(try db.query("PRAGMA integrity_check"), [["ok"]])
    }

    func testSeparateScopesPersistOnlyReferencesAndNeverProjectSecrets() async throws {
        let url = location(); defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let keys = TestProviderSecrets()
        let service = try ProviderSettingsService(databaseURL: url, secrets: keys)
        let llm = config(); let asr = config(scope: .asr)
        let first = try await service.save(llm, expectedRevision: nil, credential: .replace("fixture-llm-secret"))
        _ = try await service.save(asr, expectedRevision: nil, credential: .replace("fixture-asr-secret"))
        XCTAssertTrue(first.hasCredential)
        let output = try await service.profiles()
        let json = String(decoding: try JSONEncoder().encode(output), as: UTF8.self)
        XCTAssertFalse(json.contains("fixture-"))
        XCTAssertFalse(json.contains("secret_account"))
        let db = try LibraryDatabase(url: url)
        let accounts = try db.providerRecords().compactMap(\.account)
        XCTAssertEqual(Set(accounts).count, 2)
        XCTAssertTrue(accounts.contains { $0.hasPrefix("llm.") })
        XCTAssertTrue(accounts.contains { $0.hasPrefix("asr.") })
        XCTAssertFalse(try db.query("SELECT * FROM provider_profiles").description.contains("fixture-"))
        let reopened = try ProviderSettingsService(databaseURL: url, secrets: keys)
        let restored = try await reopened.profiles()
        XCTAssertEqual(restored.count, 2)
        XCTAssertTrue(restored.allSatisfy(\.hasCredential))
        do { _ = try await service.credential(id: llm.id, scope: .asr); XCTFail("Wrong scope accepted") }
        catch ProviderSettingsError.credentialRequired { }
    }

    func testConflictAndDestinationChangeCannotReuseOldCredential() async throws {
        let url = location(); defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let keys = TestProviderSecrets(); let service = try ProviderSettingsService(databaseURL: url, secrets: keys)
        let original = config()
        _ = try await service.save(original, expectedRevision: nil, credential: .replace("old-key"))
        do { _ = try await service.save(original, expectedRevision: nil, credential: .replace("stale-key")); XCTFail("Stale save accepted") }
        catch ProviderSettingsError.conflict { }
        XCTAssertEqual(keys.count, 1)
        do {
            _ = try await service.save(config(id: original.id, url: "https://different.example/v1"), expectedRevision: 1, credential: .keep)
            XCTFail("Old key must not be sent to a new destination")
        } catch ProviderSettingsError.credentialRequired { }
        let unchanged = try await service.profiles()
        XCTAssertEqual(unchanged.first?.configuration.baseURL, original.baseURL)
        XCTAssertEqual(unchanged.first?.revision, 1)
        let updated = try await service.save(config(id: original.id, url: "https://different.example/v1", enabled: false), expectedRevision: 1, credential: .keep)
        XCTAssertFalse(updated.hasCredential)
        XCTAssertEqual(keys.count, 0)
        do { _ = try await service.save(config(id: original.id, scope: .asr), expectedRevision: 2, credential: .keep); XCTFail("Scope mutation accepted") }
        catch ProviderSettingsError.conflict { }
    }

    func testKeychainAndDatabaseFailuresPreservePublishedConfiguration() async throws {
        let url = location(); defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let keys = TestProviderSecrets(); let service = try ProviderSettingsService(databaseURL: url, secrets: keys)
        let original = config()
        _ = try await service.save(original, expectedRevision: nil, credential: .replace("old-key"))
        keys.failInsert = true
        do { _ = try await service.save(original, expectedRevision: 1, credential: .replace("new-key")); XCTFail("Injected failure ignored") }
        catch ProviderSettingsError.keychain { }
        keys.failInsert = false
        let db = try LibraryDatabase(url: url)
        try db.execute("CREATE TRIGGER reject_settings BEFORE UPDATE ON provider_profiles BEGIN SELECT RAISE(ABORT,'fixture failure'); END")
        do { _ = try await service.save(original, expectedRevision: 1, credential: .replace("new-key")); XCTFail("DB failure ignored") }
        catch LibraryDatabaseError.sqlite { }
        let secret = try await service.credential(id: original.id, scope: .llm)
        XCTAssertEqual(secret, "old-key")
        XCTAssertEqual(keys.count, 1)
        XCTAssertEqual(try db.providerRecords().first?.revision, 1)
        XCTAssertEqual(try db.query("SELECT count(*) FROM provider_secret_cleanup"), [["0"]])
    }

    func testRemovalFailureIsDurablyRetriedAndReferencedKeyIsProtected() async throws {
        let url = location(); defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let keys = TestProviderSecrets(); let service = try ProviderSettingsService(databaseURL: url, secrets: keys)
        let original = config()
        _ = try await service.save(original, expectedRevision: nil, credential: .replace("fixture-key"))
        let db = try LibraryDatabase(url: url)
        let account = try XCTUnwrap(db.providerRecords().first?.account)
        try db.execute("INSERT INTO provider_secret_cleanup VALUES(?)", [account])
        _ = try await service.profiles()
        XCTAssertEqual(keys.count, 1, "Never delete a referenced credential")
        keys.failRemove = true
        try await service.delete(id: original.id, expectedRevision: 1)
        XCTAssertEqual(keys.count, 1)
        XCTAssertTrue(try db.providerRecords().isEmpty)
        XCTAssertEqual(try db.query("SELECT count(*) FROM provider_secret_cleanup"), [["1"]])
        keys.failRemove = false
        let reopened = try ProviderSettingsService(databaseURL: url, secrets: keys)
        _ = try await reopened.profiles()
        XCTAssertEqual(keys.count, 0)
        XCTAssertEqual(try db.query("SELECT count(*) FROM provider_secret_cleanup"), [["0"]])
    }

    func testUnsafeConfigurationAndEmptyCredentialAreRejectedWithoutWrites() async throws {
        let url = location(); defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let keys = TestProviderSecrets(); let service = try ProviderSettingsService(databaseURL: url, secrets: keys)
        for address in ["http://example.com", "https://key@example.com", "https://example.com?key=secret", "https://example.com#fragment"] {
            do { _ = try await service.save(config(url: address), expectedRevision: nil, credential: .replace("fixture-key")); XCTFail("Unsafe URL accepted") }
            catch ProviderSettingsError.invalidConfiguration { }
        }
        do { _ = try await service.save(config(), expectedRevision: nil, credential: .replace("")); XCTFail("Empty key accepted") }
        catch ProviderSettingsError.invalidConfiguration { }
        XCTAssertEqual(keys.count, 0)
        let profiles = try await service.profiles()
        XCTAssertTrue(profiles.isEmpty)
        let draft = try await service.save(config(enabled: false), expectedRevision: nil, credential: .keep)
        XCTAssertFalse(draft.hasCredential)
    }

    func testRecoveryRemovesKeyReservedBeforeInterruptedConfigurationCommit() async throws {
        let url = location(); defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let keys = TestProviderSecrets()
        let orphan = "asr." + UUID().uuidString
        do {
            let db = try LibraryDatabase(url: url)
            try db.execute("INSERT INTO provider_secret_cleanup VALUES(?)", [orphan])
            try keys.insert("crash-fixture-key", account: orphan)
            // The process exits here, before publishing a profile that references the new key.
        }
        let recovered = try ProviderSettingsService(databaseURL: url, secrets: keys)
        let profiles = try await recovered.profiles()
        XCTAssertTrue(profiles.isEmpty)
        XCTAssertEqual(keys.count, 0)
        let db = try LibraryDatabase(url: url)
        XCTAssertEqual(try db.query("SELECT count(*) FROM provider_secret_cleanup"), [["0"]])
    }

    func testRealKeychainRoundTripWithIsolatedTestService() throws {
        guard ProcessInfo.processInfo.environment["LINTIN_TEST_KEYCHAIN"] == "1" else {
            throw XCTSkip("Opt in to creating a disposable test-only Keychain item")
        }
        let store = ProviderKeychain(service: "app.lintin.mobile.tests." + UUID().uuidString)
        let account = "llm." + UUID().uuidString
        defer { try? store.remove(account: account) }
        try store.insert("disposable-fixture-not-a-provider-key", account: account)
        XCTAssertEqual(try store.read(account: account), "disposable-fixture-not-a-provider-key")
        try store.remove(account: account)
        XCTAssertNil(try store.read(account: account))
        try store.remove(account: account)
    }
}
