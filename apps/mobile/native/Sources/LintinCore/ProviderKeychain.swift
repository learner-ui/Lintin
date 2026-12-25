import Foundation
import Security

public enum ProviderSettingsError: Error { case invalidConfiguration, conflict, credentialRequired, activeProfile, addressChanged, keychain(OSStatus) }

/// Native-only port. Never expose read() through a Capacitor method.
public protocol ProviderSecretStore: Sendable {
    func insert(_ secret: String, account: String) throws
    func read(account: String) throws -> String?
    func remove(account: String) throws
}

public struct ProviderKeychain: ProviderSecretStore {
    private let service: String
    public init(service: String = "app.lintin.mobile.provider-credentials") { self.service = service }

    private func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
         kSecAttrAccount as String: account, kSecAttrSynchronizable as String: false]
    }

    // Apple Security/SecItem.h: ThisDeviceOnly excludes migration; after-first-unlock permits background work.
    // https://developer.apple.com/documentation/security/ksecattraccessibleafterfirstunlockthisdeviceonly
    public func insert(_ secret: String, account: String) throws {
        var attributes = query(account)
        attributes[kSecValueData as String] = Data(secret.utf8)
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(attributes as CFDictionary, nil)
        guard status == errSecSuccess else { throw ProviderSettingsError.keychain(status) }
    }

    public func read(account: String) throws -> String? {
        var attributes = query(account)
        attributes[kSecReturnData as String] = true
        attributes[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        let status = SecItemCopyMatching(attributes as CFDictionary, &value)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = value as? Data, let secret = String(data: data, encoding: .utf8) else {
            throw ProviderSettingsError.keychain(status == errSecSuccess ? errSecDecode : status)
        }
        return secret
    }

    public func remove(account: String) throws {
        let status = SecItemDelete(query(account) as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw ProviderSettingsError.keychain(status) }
    }
}
