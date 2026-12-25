import Capacitor
import Foundation
import LintinCore

@objc(ASRPlugin)
public final class ASRPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ASRPlugin"
    public let jsName = "LintinASR"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "episodeState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "resumeRemote", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "segments", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteTranscript", returnType: CAPPluginReturnPromise)
    ]

    @objc func episodeState(_ call: CAPPluginCall) {
        guard let id = episodeID(call) else { return }
        perform(call) { service in ["state": try Self.json(await service.state(episodeID: id))] }
    }

    @objc func start(_ call: CAPPluginCall) {
        guard let id = episodeID(call) else { return }
        guard call.getBool("confirmed") == true, let provider = call.getString("providerID"),
              let revision = call.getInt("providerRevision"), revision > 0,
              let request = call.getString("requestID"), UUID(uuidString: request)?.uuidString == request else {
            call.reject("请选择服务并确认本集转录。", "ASR_CONFIRMATION_REQUIRED"); return
        }
        perform(call) { service in ["state": try Self.json(await service.start(episodeID: id, providerID: provider,
            providerRevision: revision, requestID: request, confirmed: true))] }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let id = call.getString("taskID") else {
            call.reject("请确认停止任务。", "ASR_CONFIRMATION_REQUIRED"); return
        }
        perform(call) { service in try await service.cancel(id: id, confirmed: true); return [:] }
    }

    @objc func resumeRemote(_ call: CAPPluginCall) {
        guard let id = call.getString("taskID") else { call.reject("缺少任务。", "INVALID_ASR_INPUT"); return }
        perform(call) { service in try await service.resumeRemote(id: id); return [:] }
    }

    @objc func segments(_ call: CAPPluginCall) {
        guard let id = episodeID(call) else { return }
        guard let task = call.getString("taskID"),
              let offset = call.getInt("offset"), offset >= 0, let limit = call.getInt("limit"), (1...500).contains(limit) else {
            call.reject("无效的逐字稿分页。", "INVALID_ASR_INPUT"); return
        }
        let projectionID = call.getString("projectionID")
        perform(call) { service in ["episodeID": id, "taskID": task, "offset": offset, "projectionID": projectionID as Any? ?? NSNull(),
            "segments": try Self.json(await service.segments(episodeID: id, taskID: task, offset: offset, limit: limit, projectionID: projectionID))] }
    }

    @objc func deleteTranscript(_ call: CAPPluginCall) {
        guard let id = episodeID(call) else { return }
        guard call.getBool("confirmed") == true,
              let revision = call.getInt("expectedRevision"), revision >= 0 else {
            call.reject("请确认删除逐字稿。", "ASR_CONFIRMATION_REQUIRED"); return
        }
        perform(call) { service in
            try await service.deleteTranscript(episodeID: id, expectedRevision: revision, confirmed: true)
            try await MobileProcessingRuntime.shared.cancel(episodeID: id)
            return ["state": try Self.json(await service.state(episodeID: id))]
        }
    }

    private func episodeID(_ call: CAPPluginCall) -> Int? {
        guard let id = call.getInt("episodeID"), id > 0 else { call.reject("无效的单集。", "INVALID_ASR_INPUT"); return nil }
        return id
    }
    private static func json<T: Encodable>(_ value: T) throws -> Any {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
    }
    private func perform(_ call: CAPPluginCall, operation: @escaping (ASRTaskService) async throws -> [String: Any]) {
        Task { @MainActor in
            do { call.resolve(try await operation(MobileASRRuntime.shared.get())) }
            catch ASRStorageError.confirmationRequired { call.reject("请确认本次操作。", "ASR_CONFIRMATION_REQUIRED") }
            catch ASRStorageError.conflict { call.reject("任务或配置已变化，请刷新。", "ASR_CONFLICT") }
            catch ASRStorageError.staleTask { call.reject("任务或逐字稿已变化，请刷新。", "ASR_STALE_TASK") }
            catch ASRStorageError.unsupportedSource { call.reject("YouTube 视频只能由 ElevenLabs 通过链接转录；请选择 ElevenLabs 服务。", "ASR_UNSUPPORTED_SOURCE") }
            catch ProviderSettingsError.conflict { call.reject("服务配置已变化，请重新选择。", "ASR_PROVIDER_CONFLICT") }
            catch ProviderSettingsError.credentialRequired { call.reject("请选择已启用并保存密钥的转录服务。", "ASR_PROVIDER_REQUIRED") }
            catch { call.reject("无法读取或更新转录任务，请重试。", "ASR_OPERATION_FAILED") }
        }
    }
}
