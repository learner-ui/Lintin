import Capacitor
import Foundation
import LintinCore
import OSLog
import UIKit
import Network

/// App-owned public discovery: one bounded metadata refresh per activation (the phone analogue of the
/// desktop launchd worker). Page reads never start network work.
@MainActor final class MobileDiscoveryRuntime {
    static let shared = MobileDiscoveryRuntime()
    static let changed = Notification.Name("LintinDiscoveryChanged")
    private var service: DiscoveryService?
    private var search: ContentSearchService?
    private var refresh: Task<Void, Never>?
    private var network: NWPathMonitor?
    private var wasOffline = false
    private var retryAfterRefresh = false

    private func observeNetwork() {
        guard network == nil else { return }
        let monitor = NWPathMonitor()
        network = monitor
        monitor.pathUpdateHandler = { [weak self] path in
            let online = path.status == .satisfied
            Task { @MainActor in
                guard let self else { return }
                let recovered = self.wasOffline && online
                self.wasOffline = !online
                if recovered { self.activate(retryFailures: true) }
            }
        }
        monitor.start(queue: DispatchQueue(label: "app.lintin.discovery-network"))
    }

    func searchService() throws -> ContentSearchService {
        if let search { return search }
        let search = try ContentSearchService(writer: MobileDatabaseRuntime.shared.get())
        self.search = search
        return search
    }

    func get() throws -> DiscoveryService {
        if let service { return service }
        let service = try DiscoveryService(writer: MobileDatabaseRuntime.shared.get())
        self.service = service
        return service
    }

    func activate(retryFailures: Bool = false) {
        observeNetwork()
        guard refresh == nil else { retryAfterRefresh = retryAfterRefresh || retryFailures; return }
        guard let service = try? get() else {
            Logger(subsystem: "app.lintin.mobile", category: "discovery").error("Discovery could not initialize"); return
        }
        refresh = Task.detached(priority: .utility) {
            let results = await service.tick(retryFailures: retryFailures) {
                await MainActor.run { NotificationCenter.default.post(name: MobileDiscoveryRuntime.changed, object: nil) }
            }
            let updated = results.contains { $0.status == "succeeded" }
            Logger(subsystem: "app.lintin.mobile", category: "discovery")
                .info("Discovery tick sources=\(results.count, privacy: .public) updated=\(updated, privacy: .public)")
            await MainActor.run {
                MobileDiscoveryRuntime.shared.refresh = nil
                NotificationCenter.default.post(name: MobileDiscoveryRuntime.changed, object: nil)
                if MobileDiscoveryRuntime.shared.retryAfterRefresh {
                    MobileDiscoveryRuntime.shared.retryAfterRefresh = false
                    MobileDiscoveryRuntime.shared.activate(retryFailures: true)
                }
            }
        }
    }
}

@objc(DiscoveryPlugin)
public final class DiscoveryPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "DiscoveryPlugin"
    public let jsName = "LintinDiscovery"
    public let pluginMethods: [CAPPluginMethod] = ["home", "refresh", "podcasts", "episodes", "collections", "collection", "shareCollection", "searchLocal", "searchDirectory", "resolveCatalog"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    private static let languages: Set<String> = ["all", "en", "zh", "ja", "ko"]
    private var observer: NSObjectProtocol?

    override public func load() {
        observer = NotificationCenter.default.addObserver(forName: MobileDiscoveryRuntime.changed, object: nil, queue: .main) { [weak self] _ in
            self?.notifyListeners("discoveryChanged", data: [:], retainUntilConsumed: true)
        }
    }

    deinit { if let observer { NotificationCenter.default.removeObserver(observer) } }

    private func perform<T: Encodable & Sendable>(_ call: CAPPluginCall, action: @escaping @Sendable (DiscoveryService) async throws -> T?) {
        Task { @MainActor in
            do {
                guard let value = try await action(MobileDiscoveryRuntime.shared.get()) else {
                    call.reject("没有找到这个合集", "DISCOVERY_NOT_FOUND"); return
                }
                call.resolve(["valueJSON": String(decoding: try JSONEncoder().encode(value), as: UTF8.self)])
            } catch {
                call.reject("本机发现内容读取失败，请重试。", "DISCOVERY_FAILED")
            }
        }
    }

    private func filters(_ call: CAPPluginCall) -> (limit: Int, category: String?, language: String)? {
        guard let limit = call.getInt("limit"), (1...100).contains(limit) else { return nil }
        let language = call.getString("language") ?? "all"
        let category = call.getString("category")
        guard Self.languages.contains(language), category.map({ (1...80).contains($0.count) }) ?? true else { return nil }
        return (limit, category, language)
    }

    @objc func home(_ call: CAPPluginCall) { perform(call) { try await $0.home() } }
    @objc func refresh(_ call: CAPPluginCall) {
        Task { @MainActor in MobileDiscoveryRuntime.shared.activate(retryFailures: true); call.resolve() }
    }

    @objc func podcasts(_ call: CAPPluginCall) {
        guard let filter = filters(call) else { call.reject("发现请求无效。", "INVALID_DISCOVERY_REQUEST"); return }
        perform(call) { try await $0.podcasts(limit: filter.limit, category: filter.category, language: filter.language) }
    }

    @objc func episodes(_ call: CAPPluginCall) {
        guard let filter = filters(call), let kind = call.getString("kind"), ["popular", "latest"].contains(kind) else {
            call.reject("发现请求无效。", "INVALID_DISCOVERY_REQUEST"); return
        }
        perform(call) { try await $0.episodes(latest: kind == "latest", limit: filter.limit, category: filter.category, language: filter.language) }
    }

    @objc func collections(_ call: CAPPluginCall) {
        guard let limit = call.getInt("limit"), (1...100).contains(limit) else { call.reject("发现请求无效。", "INVALID_DISCOVERY_REQUEST"); return }
        perform(call) { try await $0.collections(limit: limit) }
    }

    private func searchReply<T: Encodable & Sendable>(_ call: CAPPluginCall, action: @escaping @Sendable (ContentSearchService) async throws -> T) {
        Task { @MainActor in
            do {
                let value = try await action(MobileDiscoveryRuntime.shared.searchService())
                call.resolve(["valueJSON": String(decoding: try JSONEncoder().encode(value), as: UTF8.self)])
            } catch CatalogResolveError.badRequest {
                call.reject("目录结果缺少有效的 Apple 身份。", "CATALOG_BAD_REQUEST")
            } catch CatalogResolveError.unavailable {
                call.reject("Apple 目录或公开 RSS 暂时无法提供可用节目，请稍后重试。", "CATALOG_UNAVAILABLE")
            } catch AppleDirectorySearchError.budgetExceeded {
                call.reject("Apple 目录请求过于频繁，请稍后重试。", "DIRECTORY_BUDGET")
            } catch {
                call.reject("搜索未完成，请重试。", "SEARCH_FAILED")
            }
        }
    }

    /// Titles, descriptions and transcripts already on this device; no network.
    @objc func searchLocal(_ call: CAPPluginCall) {
        guard let query = call.getString("query"), let limit = call.getInt("limit") else { call.reject("搜索请求无效。", "INVALID_SEARCH"); return }
        searchReply(call) { try await $0.local(query: query, limit: limit) }
    }

    /// The user's submitted query to Apple's public directory (only on search submission).
    @objc func searchDirectory(_ call: CAPPluginCall) {
        guard let query = call.getString("query"), let podcastLimit = call.getInt("podcastLimit"), let episodeLimit = call.getInt("episodeLimit") else {
            call.reject("搜索请求无效。", "INVALID_SEARCH"); return
        }
        let country = call.getString("country") ?? "cn", expand = call.getBool("expand") ?? false
        searchReply(call) { try await $0.directory(query: query, country: country, podcastLimit: podcastLimit, episodeLimit: episodeLimit, expand: expand) }
    }

    /// Opening a directory result publishes its public metadata to the catalog (never the Library) and returns local IDs.
    @objc func resolveCatalog(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let kind = call.getString("kind"), let collection = call.getString("collectionID") else {
            call.reject("目录结果缺少有效的 Apple 身份。", "CATALOG_BAD_REQUEST"); return
        }
        let track = call.getString("trackID"), country = call.getString("country") ?? "cn"
        searchReply(call) { try await $0.resolve(kind: kind, collectionID: collection, trackID: track, country: country) }
    }

    /// A device has no public collection URL: the Share Sheet carries the collection's own name and description.
    @objc func shareCollection(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), (1...64).contains(id.count) else { call.reject("发现请求无效。", "INVALID_DISCOVERY_REQUEST"); return }
        Task { @MainActor in
            do {
                guard let collection = try await MobileDiscoveryRuntime.shared.get().collection(id: id) else {
                    call.reject("没有找到这个合集", "DISCOVERY_NOT_FOUND"); return
                }
                guard let controller = bridge?.viewController, controller.view.window != nil, controller.presentedViewController == nil else {
                    call.reject("请关闭当前系统弹窗后再分享。", "DISCOVERY_SHARE_BUSY"); return
                }
                let text = [collection.name, collection.description].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n\n")
                let sheet = UIActivityViewController(activityItems: [text], applicationActivities: nil)
                sheet.popoverPresentationController?.sourceView = controller.view
                sheet.popoverPresentationController?.sourceRect = CGRect(x: controller.view.bounds.midX, y: controller.view.bounds.midY, width: 1, height: 1)
                sheet.completionWithItemsHandler = { _, completed, _, error in
                    if error != nil { call.reject("系统分享未完成。", "DISCOVERY_SHARE_FAILED") } else { call.resolve(["completed": completed]) }
                }
                controller.present(sheet, animated: true)
            } catch { call.reject("暂时无法分享。", "DISCOVERY_SHARE_FAILED") }
        }
    }

    @objc func collection(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), (1...64).contains(id.count) else { call.reject("发现请求无效。", "INVALID_DISCOVERY_REQUEST"); return }
        perform(call) { try await $0.collection(id: id) }
    }
}
