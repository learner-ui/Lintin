import Capacitor
import Foundation
import LintinCore
import UIKit

/// Narrow Clip bridge: validated identities and ranges only; files stay inside Native.
@objc(ClipPlugin)
public final class ClipPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ClipPlugin"
    public let jsName = "LintinClips"
    public let pluginMethods: [CAPPluginMethod] = ["list", "byIDs", "episodeClips", "detail", "create", "delete", "move", "removeFromList",
        "summaryState", "generateSummary", "planRange", "shareAudio", "shareImage", "shareMarkdown"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private func perform<T: Encodable & Sendable>(_ call: CAPPluginCall, action: @escaping @Sendable (MobileClipRuntime.Services) async throws -> T) {
        Task { @MainActor in
            do {
                let value = try await action(MobileClipRuntime.shared.get())
                call.resolve(["valueJSON": String(decoding: try JSONEncoder().encode(value), as: UTF8.self)])
            } catch let error as ClipError {
                let (message, code): (String, String) = switch error {
                case .invalidRange: ("片段范围无效，请重试。", "CLIP_INVALID_RANGE")
                case .audioUnavailable: ("无法准备本集音频，请检查网络或音频来源后重试。", "CLIP_AUDIO_UNAVAILABLE")
                case .outsideAudio: ("片段超出音频范围。", "CLIP_OUTSIDE_AUDIO")
                case .undecodableSource: ("本集音频无法解码，未创建片段。", "CLIP_SOURCE_UNDECODABLE")
                case .exportFailed: ("片段导出失败，未保存任何内容。", "CLIP_EXPORT_FAILED")
                case .requestConflict: ("该请求已对应其他片段范围，请重新选择。", "CLIP_REQUEST_CONFLICT")
                case .notFound: ("片段已不存在，请刷新。", "CLIP_NOT_FOUND")
                case .fileMissing: ("片段音频文件缺失。", "CLIP_FILE_MISSING")
                }
                call.reject(message, code)
            } catch let error as ClipSummaryError {
                let (message, code): (String, String) = switch error {
                case .confirmationRequired: ("请确认发送范围后再生成。", "CONFIRMATION_REQUIRED")
                case .invalidRequest: ("片段摘要请求无效。", "CLIP_SUMMARY_INVALID")
                case .noTranscript: ("此片段没有逐字稿，无法生成摘要。", "CLIP_NO_TRANSCRIPT")
                case .tooLarge: ("片段逐字稿过长，请选择更短的范围。", "CLIP_SUMMARY_TOO_LARGE")
                case .running: ("片段摘要仍在生成，请查看状态。", "CLIP_SUMMARY_RUNNING")
                case .attemptEnded: ("这次生成已结束，请重新确认后再试。", "CLIP_SUMMARY_ENDED")
                case .modelUnavailable: ("请先在设置中配置并启用模型服务，才能剪切并自动生成摘要。", "PROVIDER_NOT_CONFIGURED")
                }
                call.reject(message, code)
            } catch let error as ClipBoundaryError {
                let (message, code): (String, String) = switch error {
                case .confirmationRequired: ("请确认发送范围后再选段。", "CONFIRMATION_REQUIRED")
                case .anchorUnavailable: ("所选句子已不可用，请重新加载逐字稿。", "CLIP_ANCHOR_UNAVAILABLE")
                case .invalidIdentifiers, .invalidTimestamps: ("逐字稿句子标识或时间无效，请手动选择范围。", "CLIP_SOURCE_INVALID")
                case .contextTooLarge: ("上下文过长，请手动选择范围。", "CLIP_CONTEXT_TOO_LARGE")
                case .invalidOutput: ("模型没有返回有效的原文范围，请重试或手动选择；尚未创建片段。", "CLIP_RANGE_INVALID")
                case .busy: ("正在选段，请稍候。", "CLIP_RANGE_BUSY")
                case .invalidRequest: ("选段请求无效。", "CLIP_RANGE_INVALID_REQUEST")
                case .modelUnavailable: ("请先在设置中配置并启用模型服务，才能剪切并自动生成摘要。", "PROVIDER_NOT_CONFIGURED")
                }
                call.reject(message, code)
            } catch ClipServiceError.busy { call.reject("片段正在创建，请稍候。", "CLIP_BUSY") }
            catch SavedListError.kindMismatch { call.reject("此列表不接受片段。", "LIST_KIND_MISMATCH") }
            catch SavedListError.notFound { call.reject("列表已不存在，请刷新。", "LIST_NOT_FOUND") }
            catch DownloadError.inUse { call.reject("音频正在更新，请稍后重试。", "AUDIO_IN_USE") }
            catch is CancellationError { call.reject("片段创建已取消。", "CLIP_CANCELLED") }
            catch { call.reject("片段操作未完成，请重试。", "CLIP_FAILED") }
        }
    }

    @objc func list(_ call: CAPPluginCall) {
        let limit = call.getInt("limit") ?? 500
        let beforeID = call.getString("beforeID"), listID = call.getInt("listID")
        perform(call) { try await $0.clips.list(limit: limit, beforeID: beforeID, listID: listID) }
    }
    @objc func byIDs(_ call: CAPPluginCall) {
        guard let ids = call.getArray("ids", String.self) else { invalid(call); return }
        perform(call) { try await $0.clips.byIDs(ids) }
    }
    @objc func episodeClips(_ call: CAPPluginCall) {
        guard let id = call.getInt("episodeID"), id > 0 else { invalid(call); return }
        perform(call) { try await $0.clips.episodeClips(episodeID: id) }
    }
    @objc func detail(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else { invalid(call); return }
        perform(call) { try await $0.clips.detail(id: id) }
    }
    /// One confirmed cut with its automatic summary, bound to the caller's request ID.
    @objc func create(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let episode = call.getInt("episodeID"), episode > 0,
              let start = call.getDouble("startSeconds"), let end = call.getDouble("endSeconds"),
              let title = call.getString("title"), let request = call.getString("requestID"),
              let capability = call.getString("capabilityID") else { invalid(call); return }
        perform(call) { try await $0.creation.create(requestID: request, episodeID: episode, start: start, end: end, title: title,
                                                    capabilityID: capability, confirmed: true) }
    }
    @objc func delete(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let id = call.getString("id") else { invalid(call); return }
        Task { @MainActor in
            // Stop playing this Clip before its managed file is removed.
            (try? MobilePlaybackRuntime.shared.get())?.review?.release(clipID: id)
            perform(call) { services in try await services.clips.delete(id: id); return id }
        }
    }
    @objc func move(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let id = call.getString("id"), let list = call.getInt("listID"), list > 0 else { invalid(call); return }
        perform(call) { try await $0.clips.move(id: id, listID: list) }
    }
    @objc func removeFromList(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let id = call.getString("id") else { invalid(call); return }
        perform(call) { services in try await services.clips.removeFromList(id: id); return id }
    }
    @objc func summaryState(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else { invalid(call); return }
        perform(call) { try await $0.summaries.state(clipID: id) }
    }
    @objc func generateSummary(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let id = call.getString("id"), let request = call.getString("requestID"),
              let capability = call.getString("capabilityID") else { invalid(call); return }
        perform(call) { try await $0.summaries.generate(clipID: id, requestID: request, capabilityID: capability, confirmed: true) }
    }
    /// Explicit contextual selection only; never invoked by reading a page.
    @objc func planRange(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let episode = call.getInt("episodeID"), episode > 0,
              let anchor = call.getInt("anchorID"), anchor >= 0, let capability = call.getString("capabilityID") else { invalid(call); return }
        let projection = call.getString("projectionID")
        perform(call) { try await $0.boundaries.plan(episodeID: episode, anchorID: anchor, capabilityID: capability, confirmed: true, projectionID: projection) }
    }
    /// The real Clip file (never the episode) through the system Share Sheet; dismissal is not an error.
    @objc func shareAudio(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else { invalid(call); return }
        Task { @MainActor in
            do {
                let url = try await MobileClipRuntime.shared.get().clips.audioURL(id: id)
                presentShare(call, items: [url], cleanup: nil)
            } catch { call.reject("片段音频文件缺失，无法分享。", "CLIP_FILE_MISSING") }
        }
    }

    /// A rendered share card. Only a bounded PNG is accepted; the temporary file is removed after sharing.
    @objc func shareImage(_ call: CAPPluginCall) {
        guard let encoded = call.getString("pngBase64"), encoded.utf8.count <= 12 * 1024 * 1024,
              let data = Data(base64Encoded: encoded), data.count <= 8 * 1024 * 1024,
              data.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) else {
            call.reject("分享图片无效，请重试。", "CLIP_IMAGE_INVALID"); return
        }
        Task { @MainActor in
            do {
                let directory = try FileManager.default.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
                    .appendingPathComponent("share-temp", isDirectory: true)
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                let file = directory.appendingPathComponent("lintin-clip-\(UUID().uuidString.prefix(8)).png")
                try data.write(to: file, options: .atomic)
                presentShare(call, items: [file]) { try? FileManager.default.removeItem(at: file) }
            } catch { call.reject("无法准备分享图片。", "CLIP_IMAGE_FAILED") }
        }
    }

    /// Clip Markdown as a temporary .md file; the name is reduced to a safe single path component.
    @objc func shareMarkdown(_ call: CAPPluginCall) {
        guard let markdown = call.getString("markdown"), markdown.utf8.count <= 4 * 1024 * 1024,
              let rawName = call.getString("fileName") else { invalid(call); return }
        let safe = String(rawName.unicodeScalars.filter { !"/\\:*?\"<>|\u{0}".unicodeScalars.contains($0) }.prefix(120))
        let name = safe.hasSuffix(".md") && safe.count > 3 ? safe : "lintin-clips.md"
        Task { @MainActor in
            do {
                let directory = try FileManager.default.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
                    .appendingPathComponent("share-temp", isDirectory: true).appendingPathComponent(UUID().uuidString, isDirectory: true)
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                let file = directory.appendingPathComponent(name)
                try Data(markdown.utf8).write(to: file, options: .atomic)
                presentShare(call, items: [file]) { try? FileManager.default.removeItem(at: directory) }
            } catch { call.reject("无法准备导出文件。", "CLIP_EXPORT_FAILED") }
        }
    }

    @MainActor private func presentShare(_ call: CAPPluginCall, items: [Any], cleanup: (() -> Void)?) {
        guard let controller = bridge?.viewController, controller.view.window != nil, controller.presentedViewController == nil else {
            cleanup?(); call.reject("请关闭当前系统弹窗后再分享。", "CLIP_SHARE_BUSY"); return
        }
        let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = controller.view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: controller.view.bounds.midX, y: controller.view.bounds.midY, width: 1, height: 1)
        sheet.completionWithItemsHandler = { _, completed, _, error in
            cleanup?()
            if error != nil { call.reject("系统分享未完成。", "CLIP_SHARE_FAILED") } else { call.resolve(["completed": completed]) }
        }
        controller.present(sheet, animated: true)
    }

    private func invalid(_ call: CAPPluginCall) { call.reject("片段参数无效。", "CLIP_INVALID") }
}

/// One Clip media, summary and boundary owner per process, all on the shared Native writer.
@MainActor final class MobileClipRuntime {
    struct Services: Sendable {
        let clips: ClipService
        let summaries: ClipSummaryService
        let boundaries: ClipBoundaryService
        let creation: ClipCreationService
    }
    static let shared = MobileClipRuntime()
    private var services: Services?
    func get() throws -> Services {
        if let services { return services }
        let writer = try MobileDatabaseRuntime.shared.get(), settings = try MobileProviderRuntime.shared.get()
        let clips = try ClipService(writer: writer, audioPreparation: MobileDownloadRuntime.shared.get())
        let summaries = try ClipSummaryService(writer: writer, settings: settings)
        let services = Services(clips: clips, summaries: summaries, boundaries: try ClipBoundaryService(writer: writer, settings: settings),
                                creation: try ClipCreationService(writer: writer, clips: clips, summaries: summaries))
        self.services = services
        return services
    }
}
