import Capacitor
import UIKit
import LintinCore

@objc(ProcessingDiagnosticsPlugin)
public final class ProcessingDiagnosticsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ProcessingDiagnosticsPlugin"
    public let jsName = "LintinProcessingDiagnostics"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "report", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "recordHandoff", returnType: CAPPluginReturnPromise)]

    @objc func recordHandoff(_ call: CAPPluginCall) {
        guard let event = call.getString("event"), let task = call.getString("taskID"), let episode = call.getInt("episodeID"),
              ProcessingDiagnosticJournal.shared.recordHandoff(event: event, taskID: task, episodeID: episode, code: call.getString("code")) else {
            call.reject("无效的交接记录。", "INVALID_DIAGNOSTIC_EVENT"); return
        }
        call.resolve()
    }

    @objc func report(_ call: CAPPluginCall) {
        Task { @MainActor in
            do {
                let encoder = JSONEncoder(); encoder.dateEncodingStrategy = .iso8601
                // Independent reads: a DB error remains explicit but must not hide
                // network/lifecycle events that may explain the storage failure.
                var persistedTasks: Any = NSNull(), taskReadFailed = false
                do {
                    let repository = try ProcessingDiagnosticRepository(writer: MobileDatabaseRuntime.shared.get())
                    persistedTasks = try JSONSerialization.jsonObject(with: encoder.encode(await repository.snapshot()))
                }
                catch { taskReadFailed = true }
                let processing = try JSONSerialization.jsonObject(with: encoder.encode(await ProcessingDiagnosticJournal.shared.report()))
                let lifecycle = try JSONSerialization.jsonObject(with: encoder.encode(await PlaybackDiagnosticJournal.shared.report()))
                let report: [String: Any] = [
                    "schemaVersion": 1, "bundleIdentifier": Bundle.main.bundleIdentifier ?? "unknown",
                    "build": Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "unknown",
                    "osVersion": UIDevice.current.systemVersion,
                    "scope": "Local ASR/knowledge request facts and saved statuses. No bodies, URLs, credentials or system launch decisions. Model/prompt identities are hashes.",
                    "processing": processing, "lifecycle": lifecycle,
                    "persistedTasks": persistedTasks, "taskReadFailed": taskReadFailed
                ]
                let data = try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys])
                call.resolve(["text": String(decoding: data, as: UTF8.self)])
            } catch { call.reject("无法导出 AI 处理诊断，请重试。", "PROCESSING_DIAGNOSTIC_EXPORT_FAILED") }
        }
    }
}
