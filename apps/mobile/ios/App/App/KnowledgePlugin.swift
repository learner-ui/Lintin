import Capacitor
import Foundation
import UIKit
import LintinCore
import OSLog

/// The page can request generation, not submit arbitrary generated text for publication.
@objc(KnowledgePlugin)
public final class KnowledgePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "KnowledgePlugin"
    public let jsName = "LintinKnowledge"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "episodeState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "models", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "content", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteContent", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "translations", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "translate", returnType: CAPPluginReturnPromise)
    ]

    @objc func episodeState(_ call: CAPPluginCall) {
        guard let id = episodeID(call) else { return }
        perform(call) { ["state": try Self.json(await $0.state(episodeID: id))] }
    }

    @objc func models(_ call: CAPPluginCall) {
        perform(call) { ["models": try Self.json(await $0.models())] }
    }

    @objc func content(_ call: CAPPluginCall) {
        guard let id = episodeID(call) else { return }
        guard let bundle = call.getString("bundleID") else {
            call.reject("缺少当前内容版本。", "KNOWLEDGE_INVALID_INPUT"); return
        }
        perform(call) { ["content": try Self.json(await $0.document(episodeID: id, bundleID: bundle))] }
    }

    @objc func start(_ call: CAPPluginCall) {
        guard let id = episodeID(call) else { return }
        guard call.getBool("confirmed") == true, let capability = call.getString("capabilityID"),
              let request = call.getString("requestID"), UUID(uuidString: request)?.uuidString == request else {
            call.reject("请选择模型并确认发送本集逐字稿。", "KNOWLEDGE_CONFIRMATION_REQUIRED"); return
        }
        perform(call) { ["state": try Self.json(await $0.start(episodeID: id, capabilityID: capability,
            requestID: request, confirmed: true, replacingUnknownTaskID: call.getString("replacingUnknownTaskID"),
            transcriptionTaskID: call.getString("transcriptionTaskID")))] }
    }

    @objc func deleteContent(_ call: CAPPluginCall) {
        guard let id = episodeID(call) else { return }
        guard call.getBool("confirmed") == true, let generation = call.getInt("expectedGeneration"), generation >= 0 else {
            call.reject("请确认删除本集 AI 内容。", "KNOWLEDGE_CONFIRMATION_REQUIRED"); return
        }
        perform(call) { service in
            try await service.remove(episodeID: id, expectedGeneration: generation, confirmed: true)
            try await MobileProcessingRuntime.shared.cancel(episodeID: id)
            return ["state": try Self.json(await service.state(episodeID: id))]
        }
    }

    /// Reads never call a model; a stale translation of an older bundle or transcript is reported as missing.
    @objc func translations(_ call: CAPPluginCall) {
        guard let id = episodeID(call) else { return }
        translation(call) { try await MobileTranslationRuntime.shared.get().list(episodeID: id) }
    }

    /// The language action uses the current Settings model; no second model picker or confirmation.
    @objc func translate(_ call: CAPPluginCall) {
        guard let id = episodeID(call) else { return }
        translation(call) {
            let request = try EpisodeTranslationRequest(languageCode: call.getString("languageCode"),
                capabilityID: call.getString("capabilityID"), requestID: call.getString("requestID"),
                confirmed: call.getBool("confirmed"))
            return try await MobileTranslationRuntime.shared.get().translate(episodeID: id, languageCode: request.languageCode,
                capabilityID: request.capabilityID, requestID: request.requestID, confirmed: true)
        }
    }

    private func translation(_ call: CAPPluginCall, operation: @escaping @MainActor () async throws -> Any) {
        Task { @MainActor in
            do {
                let value = try await operation()
                call.resolve(["valueJSON": String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self)])
            }
            catch EpisodeTranslationError.confirmationRequired { call.reject("请点击目标语言发起翻译。", "TRANSLATION_CONFIRMATION_REQUIRED") }
            catch EpisodeTranslationError.knowledgeRequired { call.reject("请先生成本集 AI 内容。", "TRANSLATION_KNOWLEDGE_REQUIRED") }
            catch EpisodeTranslationError.transcriptRequired { call.reject("请先完成本集转录。", "TRANSLATION_TRANSCRIPT_REQUIRED") }
            catch EpisodeTranslationError.tooLarge { call.reject("本集内容过长，无法在一次请求中完整翻译。未发送模型请求。", "TRANSLATION_TOO_LARGE") }
            catch EpisodeTranslationError.running { call.reject("该语言正在翻译，请稍候；不会重复发送。", "TRANSLATION_RUNNING") }
            catch EpisodeTranslationError.modelUnavailable { call.reject("当前模型服务已变化或未启用，请在设置中检查后重试。", "TRANSLATION_MODEL_UNAVAILABLE") }
            catch EpisodeTranslationError.invalidRequest { call.reject("不支持的翻译请求。", "TRANSLATION_INVALID_INPUT") }
            catch { call.reject("无法读取或保存翻译，请刷新后重试。", "TRANSLATION_OPERATION_FAILED") }
        }
    }

    private func episodeID(_ call: CAPPluginCall) -> Int? {
        guard let id = call.getInt("episodeID"), id > 0 else {
            call.reject("无效的单集。", "KNOWLEDGE_INVALID_INPUT"); return nil
        }
        return id
    }
    private static func json<T: Encodable>(_ value: T) throws -> Any {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
    }
    private func perform(_ call: CAPPluginCall, operation: @escaping (KnowledgeGenerationService) async throws -> [String: Any]) {
        Task { @MainActor in
            do { call.resolve(try await operation(MobileKnowledgeRuntime.shared.get())) }
            catch AIContentError.confirmationRequired { call.reject("请确认本次操作。", "KNOWLEDGE_CONFIRMATION_REQUIRED") }
            catch AIContentError.transcriptRequired { call.reject("请先完成本集转录。", "KNOWLEDGE_TRANSCRIPT_REQUIRED") }
            catch AIContentError.staleAttempt { call.reject("内容版本已变化，请刷新。", "KNOWLEDGE_STALE_CONTENT") }
            catch AIContentError.conflict { call.reject("已有未结束的处理任务，请刷新查看其状态后重试。", "KNOWLEDGE_TASK_CONFLICT") }
            catch ProviderSettingsError.credentialRequired { call.reject("模型服务缺少 API 密钥，请在设置中保存后重试。", "KNOWLEDGE_CREDENTIAL_REQUIRED") }
            catch ProviderSettingsError.keychain { call.reject("无法读取设备钥匙串中的模型密钥，请解锁设备后重试。", "KNOWLEDGE_KEYCHAIN_UNAVAILABLE") }
            catch KnowledgeGenerationError.busy { call.reject("已有知识生成任务正在运行。", "KNOWLEDGE_BUSY") }
            catch KnowledgeGenerationError.needsReconciliation { call.reject("上次请求未确认完成，不能自动重发。", "KNOWLEDGE_RECONCILIATION_REQUIRED") }
            catch KnowledgeGenerationError.unsupportedRoute { call.reject("此模型的生成路径尚未接入。", "KNOWLEDGE_UNSUPPORTED_ROUTE") }
            catch KnowledgeGenerationError.modelChanged { call.reject("模型配置已变化，本次任务尚未提交。请重试以使用当前模型。", "KNOWLEDGE_MODEL_CHANGED") }
            catch KnowledgeGenerationError.requestConflict { call.reject("处理请求身份冲突，请重新打开本集。", "KNOWLEDGE_REQUEST_CONFLICT") }
            catch { call.reject("无法读取或更新 AI 内容，请刷新后检查模型配置。", "KNOWLEDGE_OPERATION_FAILED") }
        }
    }
}

/// One process-owned service, sharing the existing database and Keychain owners.
@MainActor final class MobileKnowledgeRuntime {
    static let shared = MobileKnowledgeRuntime()
    private var service: KnowledgeGenerationService?
    // Scene callbacks are serialized before crossing to the service actor, so a
    // late suspend cannot overtake a subsequent foreground resume.
    private var transition: Task<Void, Never>?
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid
    private var foreground = false
    private var executing = false
    private static let logger = Logger(subsystem: "app.lintin.mobile", category: "knowledge-runtime")

    func becameActive() {
        ProcessingDiagnosticJournal.shared.lifecycle(.foreground, scope: .llm)
        foreground = true
        endBackgroundTime()
        let previous = transition
        transition = Task {
            await previous?.value
            guard foreground, !Task.isCancelled else { return }
            do { try await get().resumePending() }
            catch is CancellationError { /* Superseded by a newer scene transition. */ }
            catch {
                ProcessingDiagnosticJournal.shared.lifecycle(.recoveryFailed, scope: .llm)
                Self.logger.error("Knowledge foreground recovery could not start")
            }
        }
    }

    func sceneBecameHidden() {
        guard !MobileProcessingRuntime.shared.isManaging else { return }
        guard !UIApplication.shared.connectedScenes.contains(where: {
            $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive
        }) else { return }
        foreground = false
        ProcessingDiagnosticJournal.shared.lifecycle(.background, scope: .llm)
        transition?.cancel()
        let previous = transition
        transition = Task {
            guard !foreground else { return }
            if let service { await service.prepareForBackground() }
            await previous?.value
        }
        guard executing, service != nil, backgroundTask == .invalid else { return }
        // Same finite checkpoint lease used by MobileASRRuntime. It does not
        // promise continued execution after expiry or an iOS force-quit.
        backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Lintin AI checkpoint") { [weak self] in
            Task { @MainActor in self?.backgroundTimeExpired() }
        }
        if backgroundTask == .invalid { backgroundTimeExpired() }
    }

    private func backgroundTimeExpired() {
        guard !foreground else { endBackgroundTime(); return }
        ProcessingDiagnosticJournal.shared.lifecycle(.backgroundExpired, scope: .llm)
        let expiring = backgroundTask
        Task {
            guard !foreground, backgroundTask == expiring else { return }
            if let service { await service.suspend() }
            if backgroundTask == expiring { endBackgroundTime() }
        }
    }

    private func workFinished() { if !foreground { endBackgroundTime() } }

    private func endBackgroundTime() {
        guard backgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
    }

    func get() throws -> KnowledgeGenerationService {
        if let service { return service }
        let service = try KnowledgeGenerationService(writer: MobileDatabaseRuntime.shared.get(),
            settings: MobileProviderRuntime.shared.get(), executionChanged: { [weak self] token, active in
                await NativeProcessingActivity.shared.set(token, active: active)
                await MainActor.run {
                    self?.executing = active
                    if !active { self?.workFinished() }
                }
            })
        self.service = service
        return service
    }
}

/// Translation shares the database and Keychain owners; a relaunch marks an unfinished run interrupted.
@MainActor final class MobileTranslationRuntime {
    static let shared = MobileTranslationRuntime()
    private var service: EpisodeTranslationService?

    func get() throws -> EpisodeTranslationService {
        if let service { return service }
        let service = try EpisodeTranslationService(writer: MobileDatabaseRuntime.shared.get(), settings: MobileProviderRuntime.shared.get())
        self.service = service
        return service
    }
}
