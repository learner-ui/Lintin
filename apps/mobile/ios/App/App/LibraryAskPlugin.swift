import Capacitor
import LintinCore
import UIKit

@objc(LibraryAskPlugin)
public final class LibraryAskPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier="LibraryAskPlugin"
    public let jsName="LintinLibraryAsk"
    public let pluginMethods: [CAPPluginMethod]=[
        CAPPluginMethod(name: "answer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "history", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "share", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saved", returnType: CAPPluginReturnPromise)]

    @objc func answer(_ call: CAPPluginCall) {
        guard let id=call.getString("requestID"), let question=call.getString("question"),
              let capability=call.getString("capabilityID"), call.getBool("confirmed") == true else {
            call.reject("请先确认本次资料库问答。", "ASK_CONFIRMATION_REQUIRED"); return
        }
        Task { @MainActor in
            do {
                let service=try await MobileLibraryAskRuntime.shared.ready()
                let json=try await service.answer(requestID: id, question: question, capabilityID: capability, confirmed: true)
                call.resolve(["requestID":id,"resultJSON":json])
            } catch is CancellationError { call.reject("已停止等待；停止不代表供应商取消计费。", "ASK_CANCELLED") }
            catch LibraryAskError.busy { call.reject("已有资料库问答正在运行，或 App 不在前台。", "ASK_BUSY") }
            catch LibraryAskError.duplicateRequest { call.reject("此问答已提交，不能重复发送。", "ASK_DUPLICATE") }
            catch { call.reject("问答未完成，请检查模型配置、上下文预算和资料库来源；不会自动重发。", "ASK_FAILED") }
        }
    }
    @objc func cancel(_ call: CAPPluginCall) {
        guard let id=call.getString("requestID") else { call.reject("无效请求。", "ASK_INVALID"); return }
        Task { @MainActor in
            do { try await MobileLibraryAskRuntime.shared.get().cancel(requestID: id); call.resolve() }
            catch { call.reject("无法确认停止状态，请重新打开问答。", "ASK_CANCEL_FAILED") }
        }
    }
    @objc func history(_ call: CAPPluginCall) {
        Task { @MainActor in
            do { let json=try await MobileLibraryAskRuntime.shared.get().history(); call.resolve(["itemsJSON":json]) }
            catch { call.reject("无法读取本机问答历史。", "ASK_HISTORY_FAILED") }
        }
    }
    @objc func saved(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                let json=try await MobileLibraryAskRuntime.shared.get().saved(id: call.getString("id"), question: call.getString("question"))
                call.resolve(["resultJSON":json as Any? ?? NSNull()])
            } catch { call.reject("无法读取已保存的回答。", "ASK_SAVED_FAILED") }
        }
    }
    @objc func share(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else { call.reject("无效回答。", "ASK_INVALID"); return }
        Task { @MainActor in
            do {
                let text = try await MobileLibraryAskRuntime.shared.get().shareText(id: id)
                guard let controller = bridge?.viewController, controller.view.window != nil,
                      controller.presentedViewController == nil else {
                    call.reject("请关闭当前系统弹窗后再分享。", "ASK_SHARE_BUSY"); return
                }
                let sheet = UIActivityViewController(activityItems: [text], applicationActivities: nil)
                sheet.popoverPresentationController?.sourceView = controller.view
                sheet.popoverPresentationController?.sourceRect = CGRect(x: controller.view.bounds.midX, y: controller.view.bounds.midY, width: 1, height: 1)
                sheet.completionWithItemsHandler = { _, completed, _, error in
                    if error != nil { call.reject("系统分享未完成。", "ASK_SHARE_FAILED") }
                    else { call.resolve(["completed": completed]) }
                }
                controller.present(sheet, animated: true)
            } catch { call.reject("无法读取已保存回答用于分享。", "ASK_SHARE_FAILED") }
        }
    }
}

@MainActor final class MobileLibraryAskRuntime {
    static let shared=MobileLibraryAskRuntime()
    private var service: LibraryAskService?
    private var transition: Task<Void, Never>?
    func get() throws -> LibraryAskService {
        if let service { return service }
        let service=try LibraryAskService(writer: MobileDatabaseRuntime.shared.get(), settings: MobileProviderRuntime.shared.get())
        self.service=service; return service
    }
    func ready() async throws -> LibraryAskService {
        await transition?.value
        guard UIApplication.shared.connectedScenes.contains(where: { $0.activationState == .foregroundActive }) else { throw LibraryAskError.busy }
        return try get()
    }
    func becameActive() {
        let previous=transition
        transition=Task { await previous?.value; await service?.becameActive() }
    }
    func sceneBecameHidden() {
        guard !UIApplication.shared.connectedScenes.contains(where: { $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive }) else { return }
        let previous=transition
        transition=Task { await previous?.value; await service?.suspend() }
    }
}
