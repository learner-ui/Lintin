import Capacitor
import Foundation
import LintinCore

@objc(ProcessingPlugin)
public final class ProcessingPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ProcessingPlugin"
    public let jsName = "LintinProcessing"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "state", returnType: CAPPluginReturnPromise)
    ]

    @objc func start(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let episode = call.getInt("episodeID"),
              let id = call.getString("requestID"), let capability = call.getString("capabilityID") else {
            call.reject("请点击 AI 处理开始任务。", "PROCESSING_CONFIRMATION_REQUIRED"); return
        }
        let request = EpisodeProcessingRequest(episodeID: episode, requestID: id, capabilityID: capability,
            asrTaskID: call.getString("asrTaskID"), asrProviderID: call.getString("asrProviderID"),
            asrProviderRevision: call.getInt("asrProviderRevision"), replacingUnknownTaskID: call.getString("replacingUnknownTaskID"))
        perform(call) { try await MobileProcessingRuntime.shared.start(request, resume: call.getBool("resume") == true) }
    }

    @objc func state(_ call: CAPPluginCall) {
        guard let id = call.getString("requestID") else { call.reject("缺少处理任务。", "PROCESSING_INVALID_INPUT"); return }
        perform(call) { try await MobileProcessingRuntime.shared.get().state(id: id) }
    }

    private func perform(_ call: CAPPluginCall, operation: @escaping @MainActor () async throws -> EpisodeProcessingSnapshot) {
        Task { @MainActor in
            do {
                let result = try await operation()
                call.resolve(["state": try JSONSerialization.jsonObject(with: JSONEncoder().encode(result))])
            } catch EpisodeProcessingError.busy { call.reject("已有 AI 处理任务正在执行，请稍候。", "PROCESSING_BUSY") }
            catch EpisodeProcessingError.modelChanged { call.reject("模型配置已变化，请检查设置后重试。", "KNOWLEDGE_MODEL_CHANGED") }
            catch { call.reject("处理任务未能接入，请重试。", "PROCESSING_OPERATION_FAILED") }
        }
    }
}
