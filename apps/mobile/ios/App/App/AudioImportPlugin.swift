import Capacitor
import Foundation
import LintinCore
import OSLog
import UIKit
import UniformTypeIdentifiers

@MainActor final class MobileAudioImportRuntime {
    static let shared = MobileAudioImportRuntime()
    private var service: AudioImportService?
    private var recovery: Task<Void, Never>?
    private static let logger = Logger(subsystem: "app.lintin.mobile", category: "audio-import")
    func get() async throws -> AudioImportService {
        if let service {
            await recovery?.value
            return service
        }
        let root = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
            appropriateFor: nil, create: true).appendingPathComponent("Lintin")
        let service = try AudioImportService(databaseURL: root.appendingPathComponent("library.sqlite3"),
            writer: MobileDatabaseRuntime.shared.get())
        self.service = service
        recovery = Task {
            do { try await service.recoverStorage() }
            catch {
                // Preserve failed receipts/files without blocking unrelated library or import operations.
                Self.logger.error("Audio storage recovery incomplete; retained pending operations for retry")
            }
        }
        await recovery?.value
        return service
    }
}

@objc(AudioImportPlugin)
public class AudioImportPlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    public let identifier = "AudioImportPlugin"
    public let jsName = "LintinAudioImport"
    public let pluginMethods: [CAPPluginMethod] = ["pickAudio", "prepareAudio", "commitAudio", "discardAudio"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }
    @MainActor private var pending: CAPPluginCall?
    @MainActor private var prepareOnly = false

    @objc func pickAudio(_ call: CAPPluginCall) {
        openPicker(call, prepareOnly: false)
    }

    @objc func prepareAudio(_ call: CAPPluginCall) {
        openPicker(call, prepareOnly: true)
    }

    private func openPicker(_ call: CAPPluginCall, prepareOnly: Bool) {
        guard call.getBool("confirmed") == true else { call.reject("请主动选择音频。", "CONFIRMATION_REQUIRED"); return }
        Task { @MainActor in
            guard pending == nil else { call.reject("正在导入音频，请稍候。", "IMPORT_BUSY"); return }
            guard let presenter = bridge?.viewController, presenter.presentedViewController == nil else {
                call.reject("暂时无法打开文件选择器。", "PICKER_UNAVAILABLE"); return
            }
            // SDK UIDocumentPickerViewController.h: asCopy gives a local copy, never the original remote file.
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.audio], asCopy: true)
            picker.allowsMultipleSelection = false
            picker.delegate = self
            pending = call
            self.prepareOnly = prepareOnly
            presenter.present(picker, animated: true)
        }
    }

    @objc func commitAudio(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let token = call.getString("token"),
              let title = call.getString("title"), let description = call.getString("description"),
              let keywords = call.getString("keywords"), let speakers = call.getString("speakers") else {
            call.reject("请填写标题并确认保存。", "INVALID_IMPORT"); return
        }
        Task { @MainActor in
            do {
                let metadata = try AudioImportMetadata(title: title, description: description, keywords: keywords, speakers: speakers)
                let service = try await MobileAudioImportRuntime.shared.get()
                let id = try await service.commitAudio(token: token, metadata: metadata)
                call.resolve(["cancelled": false, "episodeID": id])
            } catch { call.reject("音频保存失败。请检查文件和存储空间后重试。", "IMPORT_FAILED") }
        }
    }

    @objc func discardAudio(_ call: CAPPluginCall) {
        guard let token = call.getString("token") else { call.reject("无效的文件选择。", "INVALID_IMPORT"); return }
        Task { @MainActor in
            do {
                let service = try await MobileAudioImportRuntime.shared.get()
                try await service.discardAudio(token: token, cancelPendingSave: call.getBool("cancelPendingSave") == true)
                call.resolve()
            } catch { call.reject("暂时无法移除所选文件，请重试。", "IMPORT_BUSY") }
        }
    }

    @MainActor public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        let call = pending; pending = nil
        call?.resolve(["cancelled": true])
    }

    @MainActor public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let call = pending else { return }
        guard urls.count == 1, let url = urls.first, url.isFileURL else {
            pending = nil; call.reject("请选择一个音频文件。", "INVALID_AUDIO"); return
        }
        Task { @MainActor in
            defer { pending = nil }
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            do {
                let service = try await MobileAudioImportRuntime.shared.get()
                if prepareOnly {
                    let draft = try await service.prepareAudio(from: url)
                    call.resolve(["cancelled": false, "token": draft.token, "name": draft.name, "bytes": draft.bytes])
                    return
                }
                let title = url.deletingPathExtension().lastPathComponent
                let id = try await service.importAudio(from: url, title: title)
                call.resolve(["cancelled": false, "episodeID": id])
            } catch {
                // Never return local paths or provider details through the JS bridge.
                call.reject(prepareOnly ? "文件选择失败。请选择支持的非空音频文件，最大500 MB。" : "音频导入失败。请选择可播放且不超过 2 GB 的文件后重试。", "IMPORT_FAILED")
            }
        }
    }
}
