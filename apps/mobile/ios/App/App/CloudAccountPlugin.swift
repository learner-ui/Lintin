import Capacitor
import Foundation
import LintinCore
import Security
import UIKit
import UniformTypeIdentifiers

final class CloudRuntimeSnapshotBox: @unchecked Sendable {
    struct Value: Sendable {
        var scope: UUID?
        var changing: Bool
    }

    private let lock = NSLock()
    private var value = Value(scope: nil, changing: false)

    func read() -> Value {
        lock.lock()
        defer { lock.unlock() }
        return value
    }

    func write(scope: UUID?, changing: Bool) {
        lock.lock()
        value = Value(scope: scope, changing: changing)
        lock.unlock()
    }
}

@MainActor final class MobileCloudRuntime {
    static let shared = MobileCloudRuntime()
    private static var launchedSession: CloudAccountSession?
    static var sharedSession: CloudAccountSession {
        guard let session = launchedSession else { preconditionFailure("Select an origin before starting the bridge") }
        return session
    }
    static func start(at origin: URL) {
        guard launchedSession == nil else { return }
        let session = CloudAccountSession(origin: origin, playbackStore: FileCloudPlaybackStateStore.shared)
        launchedSession = session
        Task.detached(priority: .userInitiated) { await session.preconnect() }
    }
    nonisolated static let sharedStaging = CloudAudioStaging()
    private nonisolated static let snapshotBox = CloudRuntimeSnapshotBox()
    nonisolated static func currentSnapshot() -> CloudRuntimeSnapshotBox.Value {
        snapshotBox.read()
    }

    static let sessionExpiredNotification = Notification.Name("LintinMobileCloudSessionExpired")
    var session: CloudAccountSession { Self.sharedSession }
    var staging: CloudAudioStaging { Self.sharedStaging }
    var user: CloudUser?
    var scope: UUID? {
        didSet { Self.snapshotBox.write(scope: scope, changing: changing) }
    }
    private(set) var changing = false {
        didSet { Self.snapshotBox.write(scope: scope, changing: changing) }
    }
    private var restoring: Task<Void, Error>?
    private var revalidating: Task<Void, Never>?
    private var revalidatingIdentity: UUID?
    private var lastRevalidationAttemptAt = Date.distantPast
    private var needsForegroundRevalidation = false
    private var transitionWaiters: [CheckedContinuation<Void, Never>] = []
    private var invalidationObserver: NSObjectProtocol?
    private var foregroundObserver: NSObjectProtocol?

    init() {
        invalidationObserver = NotificationCenter.default.addObserver(
            forName: CloudAccountSession.sessionInvalidatedNotification,
            object: nil,
            queue: .main
        ) { [weak self] note in
            let invalidatedScope = note.object as? UUID
            Task { @MainActor [weak self] in
                guard let self, let invalidatedScope else { return }
                await self.expireSession(expectedScope: invalidatedScope)
            }
        }
        foregroundObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.willEnterForegroundNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task.detached(priority: .userInitiated) {
                await MobileCloudRuntime.sharedSession.preconnect()
            }
            Task { @MainActor [weak self] in
                guard let self, self.needsForegroundRevalidation, let activeScope = self.scope, !self.changing else { return }
                guard Date().timeIntervalSince(self.lastRevalidationAttemptAt) >= 5 else { return }
                self.scheduleBackgroundRevalidation(identity: activeScope)
            }
        }
    }

    deinit {
        revalidating?.cancel()
        if let invalidationObserver { NotificationCenter.default.removeObserver(invalidationObserver) }
        if let foregroundObserver { NotificationCenter.default.removeObserver(foregroundObserver) }
    }

    func beginTransition() -> Bool {
        guard !changing else { return false }
        changing = true
        return true
    }

    func endTransition() {
        changing = false
        let waiters = transitionWaiters
        transitionWaiters.removeAll()
        for waiter in waiters { waiter.resume() }
    }

    func restore() async throws -> [String: Any] {
        while changing {
            if let pending = restoring {
                try await pending.value
                return payload()
            }
            await withCheckedContinuation { transitionWaiters.append($0) }
        }
        if scope != nil {
            return payload()
        }
        changing = true
        let task = Task<Void, Error> { @MainActor in
            defer {
                self.restoring = nil
                self.endTransition()
            }
            do {
                if let fast = try await self.session.restoreFast() {
                    try await self.activate(fast.user, identity: fast.identity)
                    self.needsForegroundRevalidation = true
                    self.scheduleBackgroundRevalidation(identity: fast.identity)
                } else {
                    let restoredUser = try await self.session.restore()
                    try await self.activate(restoredUser)
                    self.needsForegroundRevalidation = false
                }
            } catch CloudAccountError.signedOut {
                await self.signOut(revokeServer: false)
            }
        }
        restoring = task
        try await task.value
        return payload()
    }

    func activate(_ user: CloudUser, identity suppliedIdentity: UUID? = nil) async throws {
        revalidating?.cancel()
        revalidating = nil
        revalidatingIdentity = nil
        needsForegroundRevalidation = false
        let identity: UUID
        if let suppliedIdentity {
            identity = suppliedIdentity
        } else {
            identity = try await session.identity()
        }
        let repository = CloudPlaybackRepository(session: session, identity: identity, userID: user.id)
        let playbackRuntime = try MobilePlaybackRuntime.shared.get()
        try await playbackRuntime.switchLibrary(to: repository)
        self.user = user
        self.scope = identity
        playbackRuntime.queue.startBackgroundReconciliationIfNeeded()
    }

    func signOut(revokeServer: Bool) async {
        revalidating?.cancel()
        revalidating = nil
        revalidatingIdentity = nil
        needsForegroundRevalidation = false
        try? await MobilePlaybackRuntime.shared.get().switchLibrary(to: nil)
        if revokeServer { try? await session.logout() }
        else { try? await session.forget() }
        await staging.clearAll()
        self.user = nil
        self.scope = nil
    }

    func expireSession(expectedScope: UUID) async {
        while changing {
            if restoring != nil { break }
            await withCheckedContinuation { transitionWaiters.append($0) }
        }
        guard scope == expectedScope, beginTransition() else { return }
        defer { endTransition() }
        await signOut(revokeServer: false)
        NotificationCenter.default.post(name: Self.sessionExpiredNotification, object: nil)
    }

    private func scheduleBackgroundRevalidation(identity: UUID) {
        // Coalesce overlapping revalidation triggers for the same active identity instead of cancelling in-flight `/api/auth/me`.
        if revalidating != nil, revalidatingIdentity == identity {
            return
        }
        revalidating?.cancel()
        revalidatingIdentity = identity
        lastRevalidationAttemptAt = Date()
        revalidating = Task { @MainActor [weak self] in
            defer {
                if self?.revalidatingIdentity == identity {
                    self?.revalidating = nil
                    self?.revalidatingIdentity = nil
                }
            }
            // Allow JS `restore()` microtasks to settle (`restoringRef.current = false`) before any `sessionExpired` broadcast.
            try? await Task.sleep(for: .milliseconds(25))
            guard !Task.isCancelled, let self, self.scope == identity else { return }
            do {
                let updated = try await self.session.revalidate(expectedIdentity: identity)
                guard !Task.isCancelled, self.scope == identity, !self.changing else { return }
                self.user = updated
                self.needsForegroundRevalidation = false
            } catch CloudAccountError.signedOut {
                await self.expireSession(expectedScope: identity)
            } catch CloudAccountError.staleSession, is CancellationError {
                return
            } catch {
                if self.scope == identity {
                    self.needsForegroundRevalidation = true
                }
            }
        }
    }

    func payload() -> [String: Any] {
        var result: [String: Any] = [
            "mode": scope == nil ? "unauthenticated" : "cloud",
            "authenticated": scope != nil,
            "scope": scope?.uuidString ?? "unauthenticated",
            "origin": session.origin.absoluteString
        ]
        if let user {
            var userObj: [String: Any] = [
                "id": user.id,
                "email": user.email,
                "role": user.role,
                "status": user.status
            ]
            if let displayName = user.display_name { userObj["display_name"] = displayName }
            result["user"] = userObj
        }
        return result
    }
}

@objc(CloudAccountPlugin)
public class CloudAccountPlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    public let identifier = "CloudAccountPlugin"
    public let jsName = "LintinCloud"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "restore", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestCode", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "verify", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "passwordLogin", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "passwordSignup", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestPasswordReset", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "resetPassword", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestDeleteCode", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteAccount", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "logout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pickUploadAudio", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "uploadAudio", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discardUploadAudio", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "exportEpisode", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareItem", returnType: CAPPluginReturnPromise)
    ]
    private let requestRegistry = CloudBridgeRequestRegistry()
    @MainActor private var pendingPicker: CAPPluginCall?
    private var sessionExpiredObserver: NSObjectProtocol?

    public override func load() {
        sessionExpiredObserver = NotificationCenter.default.addObserver(
            forName: MobileCloudRuntime.sessionExpiredNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.notifyListeners("sessionExpired", data: [:])
        }
    }

    deinit {
        requestRegistry.cancelAll()
        if let sessionExpiredObserver {
            NotificationCenter.default.removeObserver(sessionExpiredObserver)
        }
    }

    @objc func restore(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                call.resolve(try await MobileCloudRuntime.shared.restore())
            } catch {
                reject(call, error)
            }
        }
    }

    @objc func requestCode(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                try await MobileCloudRuntime.shared.session.requestCode(email: call.getString("email") ?? "")
                call.resolve(["sent": true])
            } catch { reject(call, error) }
        }
    }

    @objc func verify(_ call: CAPPluginCall) {
        transition(call) { runtime in
            let user = try await runtime.session.verify(email: call.getString("email") ?? "", code: call.getString("code") ?? "")
            try await runtime.activate(user)
        }
    }

    @objc func passwordLogin(_ call: CAPPluginCall) {
        transition(call) { runtime in
            let user = try await runtime.session.passwordLogin(email: call.getString("email") ?? "", password: call.getString("password") ?? "")
            try await runtime.activate(user)
        }
    }

    @objc func passwordSignup(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                try await MobileCloudRuntime.shared.session.passwordSignup(email: call.getString("email") ?? "", password: call.getString("password") ?? "")
                call.resolve(["sent": true])
            } catch { reject(call, error) }
        }
    }

    @objc func requestPasswordReset(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                try await MobileCloudRuntime.shared.session.requestPasswordReset(email: call.getString("email") ?? "")
                call.resolve(["sent": true])
            } catch { reject(call, error) }
        }
    }

    @objc func resetPassword(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                try await MobileCloudRuntime.shared.session.resetPassword(
                    email: call.getString("email") ?? "",
                    code: call.getString("code") ?? "",
                    password: call.getString("password") ?? "")
                call.resolve(["reset": true])
            } catch { reject(call, error) }
        }
    }

    @objc func requestDeleteCode(_ call: CAPPluginCall) {
        Task { @MainActor in
            let runtime = MobileCloudRuntime.shared
            guard let scope = runtime.scope, call.getString("scope") == scope.uuidString else {
                call.reject("请先登录云端账号。", "CLOUD_SIGNED_OUT"); return
            }
            do {
                try await runtime.session.requestDeleteCode()
                call.resolve(["sent": true])
            } catch {
                await handleSessionFailure(error, scope: scope, runtime: runtime)
                reject(call, error)
            }
        }
    }

    @objc func deleteAccount(_ call: CAPPluginCall) {
        Task { @MainActor in
            let runtime = MobileCloudRuntime.shared
            guard let scope = runtime.scope, call.getString("scope") == scope.uuidString else {
                call.reject("请先登录云端账号。", "CLOUD_SIGNED_OUT"); return
            }
            guard runtime.beginTransition() else { call.reject("正在切换登录状态。", "CLOUD_BUSY"); return }
            defer { runtime.endTransition() }
            do {
                let data = try await runtime.session.deleteAccount(code: call.getString("code") ?? "")
                await runtime.signOut(revokeServer: false)
                call.resolve(["json": String(decoding: data, as: UTF8.self)])
            } catch {
                reject(call, error)
            }
        }
    }

    @objc func logout(_ call: CAPPluginCall) {
        transition(call) { runtime in
            await runtime.signOut(revokeServer: true)
        }
    }

    private func transition(_ call: CAPPluginCall, action: @escaping @MainActor (MobileCloudRuntime) async throws -> Void) {
        Task { @MainActor in
            let runtime = MobileCloudRuntime.shared
            guard runtime.beginTransition() else { call.reject("正在切换登录状态。", "CLOUD_BUSY"); return }
            defer { runtime.endTransition() }
            do { try await action(runtime); call.resolve(runtime.payload()) }
            catch { reject(call, error) }
        }
    }

    @objc func request(_ call: CAPPluginCall) {
        let snap = MobileCloudRuntime.currentSnapshot()
        guard !snap.changing,
              let scope = snap.scope,
              call.getString("scope") == scope.uuidString,
              let path = call.getString("path"),
              let id = call.getString("requestID"),
              let reservation = requestRegistry.begin(id: id) else {
            call.reject("会话已改变，请重新打开页面。", "CLOUD_SESSION_CHANGED")
            return
        }
        let method = call.getString("method") ?? "GET"
        let bodyData = call.getString("body").map { Data($0.utf8) }
        let registry = self.requestRegistry
        let task = Task.detached(priority: .userInitiated) {
            defer { registry.finish(id: id, token: reservation) }
            do {
                let data = try await MobileCloudRuntime.sharedSession.request(
                    path: path,
                    method: method,
                    body: bodyData,
                    identity: scope
                )
                let post = MobileCloudRuntime.currentSnapshot()
                guard !post.changing, post.scope == scope else {
                    throw CloudAccountError.staleSession
                }
                let jsonText = String(decoding: data, as: UTF8.self)
                call.resolve(["json": jsonText])
            } catch {
                await Self.handleSessionFailureIfNeeded(error, scope: scope)
                Self.rejectCall(call, error)
            }
        }
        requestRegistry.attach(task, for: id, token: reservation)
    }

    @objc func cancel(_ call: CAPPluginCall) {
        if let id = call.getString("requestID") {
            requestRegistry.cancel(id: id)
        }
        call.resolve()
    }

    @objc func pickUploadAudio(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true else {
            call.reject("请主动选择音频。", "CONFIRMATION_REQUIRED"); return
        }
        Task { @MainActor in
            guard pendingPicker == nil else { call.reject("正在选择音频，请稍候。", "IMPORT_BUSY"); return }
            guard let presenter = bridge?.viewController, presenter.presentedViewController == nil else {
                call.reject("暂时无法打开文件选择器。", "PICKER_UNAVAILABLE"); return
            }
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.audio], asCopy: true)
            picker.allowsMultipleSelection = false
            picker.delegate = self
            pendingPicker = call
            presenter.present(picker, animated: true)
        }
    }

    @MainActor public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        let call = pendingPicker; pendingPicker = nil
        call?.resolve(["cancelled": true])
    }

    @MainActor public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let call = pendingPicker else { return }
        guard urls.count == 1, let url = urls.first, url.isFileURL else {
            pendingPicker = nil; call.reject("请选择一个音频文件。", "INVALID_AUDIO"); return
        }
        Task { @MainActor in
            defer { pendingPicker = nil }
            let scoped = url.startAccessingSecurityScopedResource()
            let tempRoot = FileManager.default.temporaryDirectory.standardizedFileURL.path
            let pickedPath = url.standardizedFileURL.path
            defer {
                if scoped { url.stopAccessingSecurityScopedResource() }
                // `UIDocumentPickerViewController(..., asCopy: true)` places a copy in `tmp/...-Inbox/`;
                // remove that duplicate temporary file once staged (or on staging failure).
                if pickedPath.hasPrefix(tempRoot + "/") || pickedPath.contains("-Inbox/") {
                    try? FileManager.default.removeItem(at: url)
                }
            }
            do {
                let draft = try await MobileCloudRuntime.shared.staging.stage(from: url)
                call.resolve(["cancelled": false, "token": draft.token, "name": draft.name, "bytes": draft.bytes])
            } catch {
                call.reject("文件选择失败。请选择支持的非空音频文件（最大 500 MB）。", "IMPORT_FAILED")
            }
        }
    }

    @objc func uploadAudio(_ call: CAPPluginCall) {
        let snap = MobileCloudRuntime.currentSnapshot()
        guard !snap.changing,
              let scope = snap.scope,
              call.getString("scope") == scope.uuidString,
              let token = call.getString("token"),
              let id = call.getString("requestID"),
              let reservation = requestRegistry.begin(id: id) else {
            call.reject("会话已改变，请重新打开页面。", "CLOUD_SESSION_CHANGED")
            return
        }
        let fields: [String: String] = [
            "title": String((call.getString("title") ?? "").prefix(200)),
            "description": String((call.getString("description") ?? "").prefix(5000)),
            "keywords": String((call.getString("keywords") ?? "").prefix(1000)),
            "speakers": String((call.getString("speakers") ?? "").prefix(1000))
        ]
        let registry = self.requestRegistry
        let task = Task.detached(priority: .userInitiated) {
            defer { registry.finish(id: id, token: reservation) }
            guard let entry = await MobileCloudRuntime.sharedStaging.fileURL(for: token) else {
                call.reject("所选音频已失效，请重新选择。", "UPLOAD_FILE_MISSING")
                return
            }
            do {
                let data = try await MobileCloudRuntime.sharedSession.uploadMultipart(
                    path: "/api/uploads",
                    fileURL: entry.url,
                    filename: entry.draft.name,
                    mimeType: entry.draft.mimeType,
                    fields: fields,
                    identity: scope
                )
                await MobileCloudRuntime.sharedStaging.discard(token: token)
                let post = MobileCloudRuntime.currentSnapshot()
                guard !post.changing, post.scope == scope else {
                    throw CloudAccountError.staleSession
                }
                let jsonText = String(decoding: data, as: UTF8.self)
                call.resolve(["json": jsonText])
            } catch {
                await Self.handleSessionFailureIfNeeded(error, scope: scope)
                Self.rejectCall(call, error)
            }
        }
        requestRegistry.attach(task, for: id, token: reservation)
    }

    @objc func discardUploadAudio(_ call: CAPPluginCall) {
        if let id = call.getString("requestID") {
            requestRegistry.cancel(id: id)
        }
        let token = call.getString("token")
        Task.detached(priority: .utility) {
            if let token {
                await MobileCloudRuntime.sharedStaging.discard(token: token)
            }
            call.resolve()
        }
    }

    @objc func exportEpisode(_ call: CAPPluginCall) {
        Task { @MainActor in
            let runtime = MobileCloudRuntime.shared
            guard !runtime.changing, let scope = runtime.scope, call.getString("scope") == scope.uuidString,
                  let id = call.getInt("episodeID"), id > 0,
                  let kind = call.getString("kind"), ["markdown", "srt"].contains(kind) else {
                call.reject("导出请求无效。", "INVALID_EXPORT"); return
            }
            do {
                let (text, suggestedName) = try await runtime.session.downloadText(
                    path: "/api/episodes/\(id)/export/\(kind)",
                    identity: scope)
                let fallbackExt = kind == "srt" ? "srt" : "md"
                let fileName = Self.safeExportFilename(suggestedName, fallback: "episode-\(id).\(fallbackExt)", allowedExts: ["md", "txt", "srt"])
                presentExportFile(call, name: fileName, text: text)
            } catch {
                await handleSessionFailure(error, scope: scope, runtime: runtime)
                reject(call, error)
            }
        }
    }

    @objc func shareItem(_ call: CAPPluginCall) {
        guard let text = call.getString("text")?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else {
            call.reject("分享内容无效。", "INVALID_SHARE"); return
        }
        let shareURL = call.getString("url").flatMap { raw -> URL? in
            guard let parsed = URL(string: raw), parsed.scheme == "https" else { return nil }
            return parsed
        }
        Task { @MainActor in
            guard let controller = bridge?.viewController, controller.view.window != nil, controller.presentedViewController == nil else {
                call.reject("请关闭当前系统弹窗后再分享。", "SHARE_BUSY"); return
            }
            var items: [Any] = [text]
            if let shareURL { items.append(shareURL) }
            let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = controller.view
            sheet.popoverPresentationController?.sourceRect = CGRect(x: controller.view.bounds.midX, y: controller.view.bounds.midY, width: 1, height: 1)
            sheet.completionWithItemsHandler = { _, completed, _, error in
                if error != nil { call.reject("系统分享未完成。", "SHARE_FAILED") }
                else { call.resolve(["completed": completed]) }
            }
            controller.present(sheet, animated: true)
        }
    }

    @MainActor private func presentExportFile(_ call: CAPPluginCall, name: String, text: String) {
        guard let controller = bridge?.viewController, controller.view.window != nil, controller.presentedViewController == nil else {
            call.reject("请关闭当前系统弹窗后再导出。", "EXPORT_BUSY"); return
        }
        do {
            let directory = try FileManager.default.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
                .appendingPathComponent("share-temp", isDirectory: true).appendingPathComponent(UUID().uuidString, isDirectory: true)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let url = directory.appendingPathComponent(name)
            try Data(text.utf8).write(to: url, options: .atomic)
            let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = controller.view
            sheet.popoverPresentationController?.sourceRect = CGRect(x: controller.view.bounds.midX, y: controller.view.bounds.midY, width: 1, height: 1)
            sheet.completionWithItemsHandler = { _, completed, _, error in
                try? FileManager.default.removeItem(at: directory)
                if error != nil { call.reject("系统分享未完成。", "EXPORT_FAILED") }
                else { call.resolve(["completed": completed]) }
            }
            controller.present(sheet, animated: true)
        } catch {
            call.reject("无法准备导出文件。", "EXPORT_FAILED")
        }
    }

    private static func safeExportFilename(_ raw: String?, fallback: String, allowedExts: Set<String>) -> String {
        guard let raw else { return fallback }
        let cleaned = String(raw.unicodeScalars.filter { !"/\\:*?\"<>|".unicodeScalars.contains($0) && $0.value >= 0x20 })
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let ext = (cleaned as NSString).pathExtension.lowercased()
        let base = String((cleaned as NSString).deletingPathExtension.prefix(100)).trimmingCharacters(in: .whitespacesAndNewlines)
        guard allowedExts.contains(ext), !base.isEmpty, !base.hasPrefix(".") else { return fallback }
        return "\(base).\(ext)"
    }

    nonisolated private static func handleSessionFailureIfNeeded(_ error: Error, scope: UUID) async {
        guard let accountError = error as? CloudAccountError,
              accountError == .signedOut || accountError == .staleSession else {
            return
        }
        let activeIdentity = try? await MobileCloudRuntime.sharedSession.identity()
        guard activeIdentity == nil else { return }
        await MobileCloudRuntime.shared.expireSession(expectedScope: scope)
    }

    @MainActor private func handleSessionFailure(_ error: Error, scope: UUID, runtime: MobileCloudRuntime) async {
        await Self.handleSessionFailureIfNeeded(error, scope: scope)
    }

    nonisolated private func reject(_ call: CAPPluginCall, _ error: Error) {
        Self.rejectCall(call, error)
    }

    nonisolated private static func rejectCall(_ call: CAPPluginCall, _ error: Error) {
        let code: String
        let message: String
        switch error {
        case ProviderSettingsError.keychain(errSecMissingEntitlement):
            code = "CLOUD_KEYCHAIN_UNAVAILABLE"
            message = "签名缺少钥匙串权限。请检查 App 标识和签名配置后重新安装。"
        case ProviderSettingsError.keychain:
            code = "CLOUD_KEYCHAIN_UNAVAILABLE"
            message = "无法访问系统钥匙串。请解锁设备后重试，若仍失败请检查签名配置。"
        case CloudAccountError.signedOut:
            code = "CLOUD_SIGNED_OUT"; message = "请重新登录云端账号。"
        case CloudAccountError.httpDetail(let status, let detail):
            switch status {
            case 429: code = "CLOUD_RATE_LIMIT"
            case 402: code = "CLOUD_INSUFFICIENT_CREDITS"
            case 400, 401: code = "CLOUD_LOGIN_FAILED"
            case 403: code = "CLOUD_FORBIDDEN"
            case 409: code = "CLOUD_CONFLICT"
            case 413: code = "CLOUD_UPLOAD_QUOTA"
            default: code = "CLOUD_HTTP_\(status)"
            }
            message = detail
        case CloudAccountError.http(429):
            code = "CLOUD_RATE_LIMIT"; message = "请求过于频繁，请稍后重试。"
        case CloudAccountError.http(402):
            code = "CLOUD_INSUFFICIENT_CREDITS"; message = "积分不足，请先签到或查看额度。"
        case CloudAccountError.http(400), CloudAccountError.http(401):
            code = "CLOUD_LOGIN_FAILED"; message = "账号凭证无效或已过期，请检查后重试。"
        case CloudAccountError.http(403):
            code = "CLOUD_FORBIDDEN"; message = "此账号无权访问这项内容。"
        case CloudAccountError.http(409):
            code = "CLOUD_CONFLICT"; message = "操作状态已发生变化，请刷新后重试。"
        case CloudAccountError.http(413):
            code = "CLOUD_UPLOAD_QUOTA"; message = "上传空间不足，请删除旧上传后再试。"
        case CloudAccountError.invalidRequest:
            code = "CLOUD_INVALID_REQUEST"; message = "无效的云端请求。"
        case CloudAccountError.invalidResponse:
            code = "CLOUD_INVALID_RESPONSE"; message = "云端返回的数据格式暂时无法识别，请重试。"
        case CloudAccountError.staleSession, is CancellationError:
            code = "CLOUD_CANCELLED"; message = "请求已取消。"
        default:
            code = "CLOUD_UNAVAILABLE"; message = "无法连接云端，请检查网络后重试。"
        }
        call.reject(message, code)
    }
}
