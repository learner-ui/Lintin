import Capacitor
import Foundation
import LintinCore

/// Separate from library/playback: no bridge method can read a credential value or submit paid work.
@objc(ProviderSettingsPlugin)
public final class ProviderSettingsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ProviderSettingsPlugin"
    public let jsName = "LintinProviders"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "listProviders", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveProvider", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteProvider", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "activateProvider", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deactivateProvider", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "previewModels", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "testProvider", returnType: CAPPluginReturnPromise)
    ]

    @objc func listProviders(_ call: CAPPluginCall) {
        perform(call) { service in ["profiles": try Self.json(await service.profiles())] }
    }

    @objc func saveProvider(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let object = call.getObject("configuration"),
              let payload = try? JSONSerialization.data(withJSONObject: object),
              let config = try? JSONDecoder().decode(ProviderConfiguration.self, from: payload),
              let action = call.getString("credentialAction") else {
            call.reject("请检查供应商配置。", "INVALID_PROVIDER_CONFIGURATION"); return
        }
        let credential: ProviderCredentialChange
        switch action {
        case "keep" where call.getString("apiKey") == nil: credential = .keep
        case "remove" where call.getString("apiKey") == nil: credential = .remove
        case "replace":
            guard let key = call.getString("apiKey") else {
                call.reject("请输入密钥。", "INVALID_PROVIDER_CONFIGURATION"); return
            }
            credential = .replace(key)
        default: call.reject("无效的凭据操作。", "INVALID_PROVIDER_CONFIGURATION"); return
        }
        let revision = call.getInt("expectedRevision")
        guard revision == nil || revision! > 0 else {
            call.reject("请刷新配置后重试。", "PROVIDER_CONFLICT"); return
        }
        perform(call) { service in
            ["profile": try Self.json(await service.save(config, expectedRevision: revision, credential: credential))]
        }
    }

    @objc func deleteProvider(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let id = call.getString("id"),
              let revision = call.getInt("expectedRevision"), revision > 0 else {
            call.reject("请确认删除供应商配置。", "INVALID_PROVIDER_CONFIGURATION"); return
        }
        perform(call) { service in
            try await service.delete(id: id, expectedRevision: revision)
            return ["profiles": try Self.json(await service.profiles())]
        }
    }

    /// Web "Enable": this service becomes the one every AI feature uses (no per-request choice or consent).
    @objc func activateProvider(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let revision = call.getInt("expectedRevision"), revision > 0 else {
            call.reject("请刷新配置后重试。", "PROVIDER_CONFLICT"); return
        }
        perform(call) { service in ["profiles": try Self.json(await service.activate(id: id, expectedRevision: revision))] }
    }

    @objc func deactivateProvider(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let revision = call.getInt("expectedRevision"), revision > 0 else {
            call.reject("请刷新配置后重试。", "PROVIDER_CONFLICT"); return
        }
        perform(call) { service in ["profiles": try Self.json(await service.deactivate(id: id, expectedRevision: revision))] }
    }

    /// Web "Fetch models" from the draft form; the typed key is used for this request only and never stored.
    @objc func previewModels(_ call: CAPPluginCall) {
        guard let baseURL = call.getString("baseURL") else { call.reject("请检查接口地址。", "INVALID_PROVIDER_CONFIGURATION"); return }
        let profileID = call.getString("profileID"), apiKey = call.getString("apiKey")
        Task { @MainActor in
            do {
                let settings = try MobileProviderRuntime.shared.get()
                call.resolve(["models": try await ProviderConnection.models(settings: settings, profileID: profileID, baseURL: baseURL, apiKey: apiKey)])
            }
            catch ProviderSettingsError.addressChanged { call.reject("地址已变更，请重新填写 API Key 后拉取模型", "PROVIDER_ADDRESS_CHANGED") }
            catch ProviderSettingsError.credentialRequired { call.reject("请填写 API Key 后拉取模型", "PROVIDER_CREDENTIAL_REQUIRED") }
            catch ProviderSettingsError.invalidConfiguration { call.reject(Self.addressRule, "INVALID_PROVIDER_CONFIGURATION") }
            catch { call.reject("无法拉取模型，请检查地址、密钥或手动填写模型", "PROVIDER_MODELS_FAILED") }
        }
    }

    /// Web "Test": one short request with the saved profile; may be billed, as the page says.
    @objc func testProvider(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let revision = call.getInt("expectedRevision"), revision > 0 else {
            call.reject("请刷新配置后重试。", "PROVIDER_CONFLICT"); return
        }
        Task { @MainActor in
            do {
                let settings = try MobileProviderRuntime.shared.get()
                call.resolve(["message": try await ProviderConnection.test(settings: settings, id: id, expectedRevision: revision)])
            }
            catch ProviderSettingsError.conflict { call.reject("配置已变化，请刷新后重试。", "PROVIDER_CONFLICT") }
            catch ProviderSettingsError.credentialRequired { call.reject("请先保存密钥和模型后再测试。", "PROVIDER_CREDENTIAL_REQUIRED") }
            catch ProviderTransportError.http(let status) { call.reject("测试失败：服务返回 HTTP \(status)。", "PROVIDER_TEST_FAILED") }
            catch ProviderTransportError.unavailable {
                call.reject("测试失败：无法连接服务。请检查地址；局域网服务需与手机在同一 Wi-Fi，并允许本地网络访问。", "PROVIDER_TEST_FAILED")
            }
            catch { call.reject("测试失败：服务没有返回可用内容。", "PROVIDER_TEST_FAILED") }
        }
    }

    private static let addressRule = "请检查地址（公网服务需 HTTPS，局域网服务可用 HTTP）、模型和配置类型。"

    private static func json<T: Encodable>(_ value: T) throws -> Any {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
    }

    private func perform(_ call: CAPPluginCall,
                         operation: @escaping (ProviderSettingsService) async throws -> [String: Any]) {
        Task { @MainActor in
            do { call.resolve(try await operation(MobileProviderRuntime.shared.get())) }
            catch ProviderSettingsError.conflict { call.reject("配置已变化，请刷新后重试。", "PROVIDER_CONFLICT") }
            catch ProviderSettingsError.credentialRequired { call.reject("启用此配置前需要设置密钥。", "PROVIDER_CREDENTIAL_REQUIRED") }
            catch ProviderSettingsError.invalidConfiguration { call.reject(Self.addressRule, "INVALID_PROVIDER_CONFIGURATION") }
            catch ProviderSettingsError.activeProfile { call.reject("请先启用另一个服务，再删除当前服务", "PROVIDER_ACTIVE") }
            catch ProviderSettingsError.keychain { call.reject("无法访问设备钥匙串，请解锁设备后重试。", "PROVIDER_KEYCHAIN_UNAVAILABLE") }
            catch { call.reject("无法保存或读取供应商配置，请重试。", "PROVIDER_SETTINGS_FAILED") }
        }
    }
}

/// Exactly one actor owns Keychain/SQLite coordination, including crash cleanup reservations.
@MainActor final class MobileProviderRuntime {
    static let shared = MobileProviderRuntime()
    private var service: ProviderSettingsService?
    func get() throws -> ProviderSettingsService {
        if let service { return service }
        let support = try FileManager.default.url(for: .applicationSupportDirectory,
            in: .userDomainMask, appropriateFor: nil, create: true)
        let service = try ProviderSettingsService(databaseURL: support.appendingPathComponent("Lintin/library.sqlite3"),
            writer: MobileDatabaseRuntime.shared.get())
        self.service = service
        return service
    }
}
