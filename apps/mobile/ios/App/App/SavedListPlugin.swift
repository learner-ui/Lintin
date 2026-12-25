import Capacitor
import Foundation
import LintinCore
import UIKit

@objc(SavedListPlugin)
public final class SavedListPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SavedListPlugin"
    public let jsName = "LintinSavedLists"
    public let pluginMethods: [CAPPluginMethod] = ["all", "read", "podcasts", "podcastState", "create", "update", "delete", "moveEpisode", "removeEpisode", "movePodcast", "removePodcast", "reorder", "share", "sharePodcast", "copyPodcastFeed"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    @MainActor private var service: SavedListService?
    @MainActor private func getService() throws -> SavedListService {
        if let service { return service }
        let service = try SavedListService(writer: MobileDatabaseRuntime.shared.get())
        self.service = service
        return service
    }
    private func perform<T: Encodable & Sendable>(_ call: CAPPluginCall, action: @escaping @Sendable (SavedListService) async throws -> T) {
        Task { @MainActor in
            do {
                let value = try await action(getService())
                let data = try JSONEncoder().encode(value)
                call.resolve(["valueJSON": String(decoding: data, as: UTF8.self)])
            } catch SavedListError.notFound { call.reject("列表已不存在，请刷新。", "LIST_NOT_FOUND") }
            catch SavedListError.nameConflict { call.reject("已有同名列表，请修改名称。", "LIST_NAME_CONFLICT") }
            catch SavedListError.kindMismatch { call.reject("此列表不接受单集。", "LIST_KIND_MISMATCH") }
            catch SavedListError.staleMembers { call.reject("列表成员已变化，请刷新后重新排序。", "LIST_STALE") }
            catch { call.reject("列表操作未完成，请重新读取列表状态。", "LIST_FAILED") }
        }
    }
    @objc func all(_ call: CAPPluginCall) { perform(call) { try await $0.all() } }
    @objc func podcastState(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let id = call.getInt("id"), id > 0,
              call.getBool("starred") != nil || call.getBool("following") != nil || call.getBool("notifications_enabled") != nil else { invalid(call); return }
        let starred = call.getBool("starred"), following = call.getBool("following")
        let notifications = call.getBool("notifications_enabled")
        perform(call) { service in
            try await service.podcastState(id: id, starred: starred, following: following, notifications: notifications)
            return id
        }
    }
    @objc func podcasts(_ call: CAPPluginCall) {
        guard let id = call.getInt("id"), id > 0 else { invalid(call); return }
        perform(call) { try await $0.podcasts(id: id) }
    }
    @objc func share(_ call: CAPPluginCall) {
        guard let id = call.getInt("id"), id > 0 else { invalid(call); return }
        presentShare(call) { try await $0.shareText(id: id) }
    }
    @objc func sharePodcast(_ call: CAPPluginCall) {
        guard let id = call.getInt("id"), id > 0 else { invalid(call); return }
        let listID = call.getInt("listID")
        presentShare(call) { try await $0.podcastShareText(id: id, listID: listID) }
    }
    @objc func copyPodcastFeed(_ call: CAPPluginCall) {
        guard let id = call.getInt("id"), id > 0 else { invalid(call); return }
        Task { @MainActor in
            do { UIPasteboard.general.string = try await getService().podcastFeed(id: id); call.resolve() }
            catch { call.reject("RSS 地址复制失败。", "COPY_FAILED") }
        }
    }
    private func presentShare(_ call: CAPPluginCall, text: @escaping @Sendable (SavedListService) async throws -> String) {
        Task { @MainActor in
            do {
                let text = try await text(getService())
                guard let controller = bridge?.viewController, controller.view.window != nil,
                      controller.presentedViewController == nil else {
                    call.reject("请关闭当前系统弹窗后再分享。", "LIST_SHARE_BUSY"); return
                }
                let sheet = UIActivityViewController(activityItems: [text], applicationActivities: nil)
                sheet.popoverPresentationController?.sourceView = controller.view
                sheet.popoverPresentationController?.sourceRect = CGRect(x: controller.view.bounds.midX, y: controller.view.bounds.midY, width: 1, height: 1)
                sheet.completionWithItemsHandler = { _, completed, _, error in
                    if error != nil { call.reject("系统分享未完成。", "LIST_SHARE_FAILED") }
                    else { call.resolve(["completed": completed]) }
                }
                controller.present(sheet, animated: true)
            } catch { call.reject("无法读取列表用于分享。", "LIST_SHARE_FAILED") }
        }
    }
    @objc func read(_ call: CAPPluginCall) {
        guard let id = call.getInt("id"), id > 0 else { invalid(call); return }
        perform(call) { try await $0.read(id: id) }
    }
    @objc func create(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let name = call.getString("name"), let raw = call.getString("kind"),
              let kind = SavedListKind(rawValue: raw), let icon = call.getString("icon") else { invalid(call); return }
        let description = call.getString("description")
        perform(call) { try await $0.create(name: name, kind: kind, description: description, icon: icon) }
    }
    @objc func update(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let id = call.getInt("id"), id > 0,
              let name = call.getString("name"), let icon = call.getString("icon") else { invalid(call); return }
        let description = call.getString("description")
        perform(call) { try await $0.update(id: id, name: name, description: description, icon: icon) }
    }
    @objc func delete(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let id = call.getInt("id"), id > 0 else { invalid(call); return }
        perform(call) { service in try await service.delete(id: id); return id }
    }
    @objc func moveEpisode(_ call: CAPPluginCall) { membership(call, remove: false) }
    @objc func removeEpisode(_ call: CAPPluginCall) { membership(call, remove: true) }
    @objc func movePodcast(_ call: CAPPluginCall) { podcastMembership(call, remove: false) }
    @objc func removePodcast(_ call: CAPPluginCall) { podcastMembership(call, remove: true) }
    private func podcastMembership(_ call: CAPPluginCall, remove: Bool) {
        guard call.getBool("confirmed") == true, let id = call.getInt("podcastID"), id > 0,
              let listID = call.getInt("listID"), listID > 0 else { invalid(call); return }
        perform(call) { service in
            if remove { return try await service.removePodcast(id: id, listID: listID) }
            return try await service.movePodcast(id: id, listID: listID)
        }
    }
    private func membership(_ call: CAPPluginCall, remove: Bool) {
        guard call.getBool("confirmed") == true, let id = call.getInt("episodeID"), id > 0,
              let listID = call.getInt("listID"), listID > 0 else { invalid(call); return }
        perform(call) { service in
            if remove { return try await service.removeEpisode(id: id, listID: listID) }
            return try await service.moveEpisode(id: id, listID: listID)
        }
    }
    @objc func reorder(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let id = call.getInt("id"), id > 0,
              let ids = call.getArray("episodeIDs", Int.self), let expected = call.getArray("expectedIDs", Int.self),
              ids.allSatisfy({ $0 > 0 }), expected.allSatisfy({ $0 > 0 }) else { invalid(call); return }
        perform(call) { try await $0.reorder(id: id, episodeIDs: ids, expectedIDs: expected) }
    }
    private func invalid(_ call: CAPPluginCall) { call.reject("列表参数无效。", "LIST_INVALID") }
}
