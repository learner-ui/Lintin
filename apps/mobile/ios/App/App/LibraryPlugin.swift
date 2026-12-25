import Capacitor
import Foundation
import LintinCore
import OSLog
import UIKit
import WebKit

// https://capacitorjs.com/docs/ios/custom-code
@objc(LibraryPlugin)
public class LibraryPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LibraryPlugin"
    public let jsName = "LintinLibrary"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "capabilities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listEpisodes", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getEpisode", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareEpisode", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "exportEpisode", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "printEpisode", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareTextFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getPodcast", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listPodcasts", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "podcastEpisodes", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "catalogHistory", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "loadCatalogHistory", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setEpisodeState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dismissInbox", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listSubscriptions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "addFeed", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "importFeed", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "refreshFeed", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "playEpisode", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "playerCommand", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clipReview", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "playerState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "queueState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "queueMetadata", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "queueCommand", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "reorderQueue", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearQueue", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveQueueAsList", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "episodeLists", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listDownloads", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startDownload", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelDownload", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removeDownload", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removeImportedAudio", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "importedAudioState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "refreshSubscriptions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "previewFeed", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "externalMedia", returnType: CAPPluginReturnPromise)
    ]
    private var playbackObservation: (NativePlaybackRuntime, UUID)?
    private var bridgeGate = PlaybackBridgeForwardingGate()
    private static let logger = Logger(subsystem: "app.lintin.mobile", category: "playback")
    private var downloadObserver: NSObjectProtocol?
    private var libraryObserver: NSObjectProtocol?
    private var foregroundObserver: NSObjectProtocol?

    public override func load() {
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let runtime = try MobilePlaybackRuntime.shared.get()
                if let (previous, token) = playbackObservation { previous.removeObserver(token) }
                let token = runtime.observe(playback: { [weak self] state in
                    guard let self else { return }
                    let isBackground = UIApplication.shared.applicationState == .background
                    guard self.bridgeGate.shouldForward(state, isBackground: isBackground),
                          let payload = try? Self.json(state) as? [String: Any] else { return }
                    self.notifyListeners("playerStateChanged", data: payload)
                }, queue: { [weak self] state in
                    if let payload = try? Self.json(state) as? [String: Any] {
                        self?.notifyListeners("queueChanged", data: payload)
                    }
                })
                playbackObservation = (runtime, token)
            } catch { Self.logger.error("Playback bridge could not attach") }
        }
        foregroundObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.willEnterForegroundNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self,
                      let runtime = self.playbackObservation?.0 ?? (try? MobilePlaybackRuntime.shared.get()),
                      let fresh = self.bridgeGate.foregroundResyncSnapshot(current: runtime.engine.snapshot),
                      let payload = try? Self.json(fresh) as? [String: Any] else { return }
                self.notifyListeners("playerStateChanged", data: payload)
            }
        }
        downloadObserver = NotificationCenter.default.addObserver(forName: Notification.Name("LintinDownloadsChanged"), object: nil, queue: .main) { [weak self] note in
            guard let snapshot = note.object as? DownloadSnapshot,
                  let payload = try? Self.json(snapshot) as? [String: Any] else { return }
            self?.notifyListeners("downloadsChanged", data: payload)
        }
        libraryObserver = NotificationCenter.default.addObserver(forName: MobileSubscriptionRuntime.changed, object: nil, queue: .main) { [weak self] _ in
            self?.notifyListeners("libraryChanged", data: [:])
        }
    }

    deinit {
        if let foregroundObserver { NotificationCenter.default.removeObserver(foregroundObserver) }
        if let downloadObserver { NotificationCenter.default.removeObserver(downloadObserver) }
        if let libraryObserver { NotificationCenter.default.removeObserver(libraryObserver) }
        if let (runtime, token) = playbackObservation {
            Task { @MainActor in runtime.removeObserver(token) }
        }
    }

    @objc func listDownloads(_ call: CAPPluginCall) { downloadOperation(call, action: "list") }
    @objc func startDownload(_ call: CAPPluginCall) { downloadOperation(call, action: "start") }
    @objc func cancelDownload(_ call: CAPPluginCall) { downloadOperation(call, action: "cancel") }

    @objc func removeDownload(_ call: CAPPluginCall) {
        guard let id = call.getInt("episodeID"), id > 0, call.getBool("confirmed") == true else {
            call.reject("请确认删除下载。", "INVALID_DOWNLOAD_REQUEST"); return
        }
        withService(call) { runtime in
            let manager = try await MobileDownloadRuntime.shared.get()
            let controller = await runtime.queue
            try await controller.removeDownload(episodeID: id) { _ = try await manager.remove(episodeID: id) }
            return try Self.json(await manager.snapshot()) as! [String: Any]
        }
    }

    @objc func importedAudioState(_ call: CAPPluginCall) {
        guard let id = call.getInt("episodeID"), id > 0 else {
            call.reject("单集编号无效。", "INVALID_EPISODE"); return
        }
        Task { @MainActor in
            guard (try? MobilePlaybackRuntime.shared.get().localRepository) != nil else {
                call.reject("请先登录云端账号。", "CLOUD_SIGNED_OUT"); return
            }
            do {
                let importer = try await MobileAudioImportRuntime.shared.get()
                call.resolve(try Self.json(await importer.audioState(episodeID: id)) as! [String: Any])
            } catch { call.reject("无法读取导入音频状态，请重试。", "AUDIO_STATE_FAILED") }
        }
    }

    @objc func removeImportedAudio(_ call: CAPPluginCall) {
        guard let id = call.getInt("episodeID"), id > 0,
              call.getBool("confirmedUniqueSourceRemoval") == true else {
            call.reject("请确认停止播放并删除导入的本地音频；该音频没有在线备用来源。", "INVALID_AUDIO_REMOVAL"); return
        }
        Task { @MainActor in
            guard (try? MobilePlaybackRuntime.shared.get().localRepository) != nil else {
                call.reject("请先登录云端账号。", "CLOUD_SIGNED_OUT"); return
            }
            do {
                let importer = try await MobileAudioImportRuntime.shared.get()
                // Validate the asset before stopping playback; an RSS ID is not an imported source.
                let attempt = try await importer.removalAttempt(episodeID: id)
                let runtime = try MobilePlaybackRuntime.shared.get()
                try await runtime.queue.removeLocalAudio(episodeID: id) {
                    try await importer.removeAudio(episodeID: id, expectedAttempt: attempt)
                }
                call.resolve(["schemaVersion": 1, "episodeID": id, "removed": true])
            } catch DownloadError.inUse {
                call.reject("音频正在更新，请稍后重试。", "AUDIO_IN_USE")
            } catch {
                call.reject("未能完成音频删除，请重试；节目资料与逐字稿仍保留。", "AUDIO_REMOVAL_FAILED")
            }
        }
    }

    private func downloadOperation(_ call: CAPPluginCall, action: String) {
        let id = call.getInt("episodeID")
        guard action == "list" || (id != nil && id! > 0 && call.getBool("confirmed") == true) else {
            call.reject("请主动选择下载操作。", "INVALID_DOWNLOAD_REQUEST"); return
        }
        Task { @MainActor in
            do {
                let manager = try MobileDownloadRuntime.shared.get()
                switch action {
                case "start": _ = try await manager.start(episodeID: id!)
                case "cancel": _ = try await manager.cancel(episodeID: id!)
                default: break
                }
                call.resolve(try Self.json(await manager.snapshot()) as! [String: Any])
            } catch CloudAccountError.signedOut { call.reject("请先登录云端账号。", "CLOUD_SIGNED_OUT") }
            catch DownloadError.alreadyExists { call.reject("该节目已下载或正在下载。", "DOWNLOAD_EXISTS") }
            catch PlaybackSourceError.embeddedYouTube { call.reject("YouTube 视频在线播放，不提供音频下载。", "YOUTUBE_NOT_DOWNLOADABLE") }
            catch { call.reject("下载操作失败，请重试。", "DOWNLOAD_FAILED") }
        }
    }

    @objc func queueState(_ call: CAPPluginCall) {
        withService(call) { runtime in ["queue": try Self.json(await runtime.queue.readQueueState())] }
    }

    @objc func queueMetadata(_ call: CAPPluginCall) {
        withService(call) { runtime in try Self.json(await runtime.playbackRepository.queueMetadata()) as! [String: Any] }
    }

    @objc func queueCommand(_ call: CAPPluginCall) {
        guard let id = call.getInt("episodeID"), id > 0, let action = call.getString("action"),
              ["next", "end", "remove"].contains(action) else { call.reject("无效的队列操作。", "INVALID_QUEUE_COMMAND"); return }
        withService(call) { runtime in
            let controller = await runtime.queue
            let result = action == "remove" ? try await controller.remove(id, expectedRevision: call.getInt("expectedRevision")) : try await controller.enqueue(id, next: action == "next")
            return ["queue": try Self.json(result)]
        }
    }

    @objc func reorderQueue(_ call: CAPPluginCall) {
        guard let ids = call.getArray("episodeIDs", Int.self), ids.count <= 10000,
              ids.allSatisfy({ $0 > 0 }), Set(ids).count == ids.count,
              let revision = call.getInt("expectedRevision"), revision >= 0 else {
            call.reject("无效的队列顺序。", "INVALID_QUEUE_ORDER"); return
        }
        withService(call) { runtime in
            let result = try await runtime.queue.reorder(ids, expectedRevision: revision)
            return ["queue": try Self.json(result)]
        }
    }

    @objc func clearQueue(_ call: CAPPluginCall) {
        guard let revision = call.getInt("expectedRevision"), revision >= 0 else {
            call.reject("无效的队列版本。", "INVALID_QUEUE_COMMAND"); return
        }
        withService(call) { runtime in
            ["queue": try Self.json(await runtime.queue.clear(expectedRevision: revision))]
        }
    }

    @objc func saveQueueAsList(_ call: CAPPluginCall) {
        guard let name = call.getString("name"), let revision = call.getInt("expectedRevision"), revision >= 0 else {
            call.reject("无效的列表参数。", "INVALID_LIST_COMMAND"); return
        }
        withService(call) { runtime in
            ["schemaVersion": 1, "list": try Self.json(await runtime.playbackRepository.saveQueueAsList(name: name, expectedRevision: revision))]
        }
    }

    @objc func episodeLists(_ call: CAPPluginCall) {
        withService(call) { runtime in
            ["schemaVersion": 1, "lists": try Self.json(await runtime.repository.episodeLists())]
        }
    }

    @objc func capabilities(_ call: CAPPluginCall) {
        call.resolve(["schemaVersion": 1, "capabilities": ["player.snapshot.session-sequence.v1", "player.settings.v1", "queue.episode-list-save.v1", "queue.metadata.v1", "feed.explicit-import.v1"]])
    }

    @objc func playerState(_ call: CAPPluginCall) {
        withService(call) { runtime in
            try await runtime.queue.restore()
            let state = await runtime.engine.snapshot
            Self.logger.info("Player snapshot session=\(state.sessionId, privacy: .public) sequence=\(state.sequence) status=\(state.status, privacy: .public)")
            return ["state": try Self.json(state)]
        }
    }

    @objc func playEpisode(_ call: CAPPluginCall) {
        guard let id = call.getInt("episodeID"), id > 0 else { call.reject("无效的单集。", "INVALID_EPISODE"); return }
        let startAt = call.getDouble("startAt")
        guard call.options["startAt"] == nil || (startAt != nil && startAt!.isFinite && startAt! >= 0) else {
            call.reject("无效的播放时间。", "INVALID_PLAYER_COMMAND"); return
        }
        withService(call) { runtime in
            try await runtime.queue.play(id, startAt: startAt, localOnly: call.getBool("localOnly") == true)
            return ["state": try Self.json(await runtime.engine.snapshot)]
        }
    }

    @objc func playerCommand(_ call: CAPPluginCall) {
        guard let action = call.getString("action") else { call.reject("无效的播放操作。", "INVALID_PLAYER_COMMAND"); return }
        let value = call.getDouble("value")
        withService(call) { [self] runtime in
            ["state": try Self.json(await controlPlayer(action, value: value, runtime: runtime))]
        }
    }

    /// Reports from the embedded YouTube player for the current external selection (clock, play state, end).
    @objc func externalMedia(_ call: CAPPluginCall) {
        guard let episodeID = call.getInt("episodeID"), episodeID > 0, let action = call.getString("action"),
              ["progress", "playing", "ended"].contains(action) else { call.reject("无效的播放报告。", "INVALID_PLAYER_COMMAND"); return }
        let position = call.getDouble("position"), duration = call.getDouble("duration"), playing = call.getBool("playing")
        withService(call) { runtime in
            await runtime.engine.reportExternal(episodeID: episodeID, position: action == "progress" ? position : nil,
                duration: action == "progress" ? duration : nil, playing: action == "playing" ? playing : nil, ended: action == "ended")
            return ["state": try Self.json(await runtime.engine.snapshot)]
        }
    }

    /// Clip Review commands target the audible Clip on the same engine; ids are validated natively.
    @objc func clipReview(_ call: CAPPluginCall) {
        guard let action = call.getString("action") else { call.reject("无效的片段回顾操作。", "INVALID_CLIP_REVIEW"); return }
        let clipIDs = call.getArray("clipIDs", String.self), index = call.getInt("index")
        let value = call.getDouble("value"), flag = call.getBool("value")
        withService(call) { runtime in
            guard let review = await runtime.review else { throw LibraryDatabaseError.invalidInput }
            switch action {
            case "start":
                guard let clipIDs, let index else { throw LibraryDatabaseError.invalidInput }
                await runtime.queue.cancelPendingTransition()
                try await review.start(clipIDs: clipIDs, index: index)
            case "move": guard let index else { throw LibraryDatabaseError.invalidInput }; try await review.move(to: index)
            case "autoplay": guard let flag else { throw LibraryDatabaseError.invalidInput }; await review.setAutoplay(flag)
            case "play": try await review.play()
            case "pause": await review.pause()
            case "seek": guard let value, value.isFinite, value >= 0 else { throw LibraryDatabaseError.invalidInput }; try await review.seek(to: value)
            case "end": await review.end()
            default: throw LibraryDatabaseError.invalidInput
            }
            return ["state": try Self.json(await runtime.engine.snapshot)]
        }
    }

    @MainActor private func controlPlayer(_ action: String, value: Double?, runtime: NativePlaybackRuntime) async throws -> NativePlaybackSnapshot {
        let engine = runtime.engine
        let controller = runtime.queue
        if ["pause", "resume", "seek", "next", "previous"].contains(action) {
            controller.cancelPendingTransition()
            // Also invalidate a Clip source lookup that has not reached the engine yet.
            runtime.review?.end()
        }
        switch action {
        case "pause": engine.pause()
        case "resume": try await engine.resume()
        case "seek": guard let value else { throw LibraryDatabaseError.invalidInput }; try await engine.seek(to: value)
        case "rate": guard let value else { throw LibraryDatabaseError.invalidInput }; try engine.setRate(Float(value))
        case "volume": guard let value else { throw LibraryDatabaseError.invalidInput }; try engine.setVolume(Float(value))
        case "next": try await controller.step(forward: true)
        case "previous": try await controller.step(forward: false)
        default: throw LibraryDatabaseError.invalidInput
        }
        return engine.snapshot
    }

    @objc func listEpisodes(_ call: CAPPluginCall) {
        guard let partition = LibraryPartition(rawValue: call.getString("state") ?? "all") else {
            call.reject("无效的资料库分区。", "INVALID_PARTITION"); return
        }
        withService(call) { runtime in
            _ = try await MobileAudioImportRuntime.shared.get()
            return ["episodes": try Self.json(await runtime.repository.episodes(state: partition))]
        }
    }

    @objc func getEpisode(_ call: CAPPluginCall) {
        guard let id = call.getDouble("episodeID"), id.isFinite, id > 0,
              id <= 9_007_199_254_740_991, id.rounded() == id else {
            call.reject("无效的节目。", "INVALID_EPISODE_ID"); return
        }
        withService(call) { runtime in
            return try Self.json(await runtime.repository.episodeMetadata(id: Int(id))) as! [String: Any]
        }
    }

    @objc func setEpisodeState(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let id = call.getInt("episodeID"), id > 0,
              let field = LibraryStateField(rawValue: call.getString("field") ?? ""),
              let value = call.getBool("value"), let revision = call.getInt("expectedRevision"), revision >= 0 else {
            call.reject("无效的节目操作。", "INVALID_STATE_REQUEST"); return
        }
        withService(call) { runtime in
            ["state": try Self.json(await runtime.repository.setLibraryState(episodeID: id, field: field, value: value, expectedRevision: revision))]
        }
    }

    @objc func dismissInbox(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true else {
            call.reject("请主动清除收件箱。", "CONFIRMATION_REQUIRED"); return
        }
        withService(call) { runtime in ["dismissed": try await runtime.repository.dismissLibraryInbox()] }
    }

    @objc func listSubscriptions(_ call: CAPPluginCall) {
        withService(call) { runtime in
            ["subscriptions": try Self.json(await runtime.repository.subscriptions())]
        }
    }
    @objc func listPodcasts(_ call: CAPPluginCall) {
        withService(call) { runtime in ["podcasts": try Self.json(await runtime.repository.libraryPodcasts())] }
    }
    @objc func getPodcast(_ call: CAPPluginCall) {
        guard let id = call.getInt("id"), id > 0 else { call.reject("播客身份无效。", "INVALID_PODCAST"); return }
        withService(call) { runtime in ["podcast": try Self.json(await runtime.repository.podcast(id: id))] }
    }
    @objc func podcastEpisodes(_ call: CAPPluginCall) {
        guard let id = call.getInt("id"), id > 0, let offset = call.getInt("offset"), offset >= 0,
              let limit = call.getInt("limit"), (1...100).contains(limit), let oldest = call.getBool("oldestFirst") else {
            call.reject("播客分页参数无效。", "INVALID_PODCAST_PAGE"); return
        }
        withService(call) { runtime in
            ["episodes": try Self.json(await runtime.repository.podcastEpisodes(id: id, offset: offset, limit: limit, oldestFirst: oldest))]
        }
    }

    @objc func catalogHistory(_ call: CAPPluginCall) {
        guard let id = call.getInt("id"), id > 0 else { call.reject("播客身份无效。", "INVALID_PODCAST"); return }
        withService(call) { runtime in ["history": try Self.json(await runtime.repository.catalogHistoryStatus(id: id))] }
    }
    @objc func loadCatalogHistory(_ call: CAPPluginCall) {
        guard let id = call.getInt("id"), id > 0, let key = call.getString("requestKey"), UUID(uuidString: key) != nil else {
            call.reject("历史节目请求无效。", "INVALID_HISTORY_REQUEST"); return
        }
        withService(call) { runtime in ["history": try Self.json(await runtime.repository.loadCatalogHistory(id: id, requestKey: key))] }
    }

    /// System Share Sheet with the episode's own public identity; a dismissed sheet resolves `completed: false`.
    @objc func shareEpisode(_ call: CAPPluginCall) {
        guard let id = call.getInt("episodeID"), id > 0 else { call.reject("单集身份无效。", "INVALID_EPISODE"); return }
        Task { @MainActor in
            do {
                let share = try await MobilePlaybackRuntime.shared.get().repository.episodeShare(id: id)
                guard let controller = bridge?.viewController, controller.view.window != nil, controller.presentedViewController == nil else {
                    call.reject("请关闭当前系统弹窗后再分享。", "EPISODE_SHARE_BUSY"); return
                }
                let sheet = UIActivityViewController(activityItems: [share.text] + (share.url.map { [$0] } ?? []), applicationActivities: nil)
                sheet.popoverPresentationController?.sourceView = controller.view
                sheet.popoverPresentationController?.sourceRect = CGRect(x: controller.view.bounds.midX, y: controller.view.bounds.midY, width: 1, height: 1)
                sheet.completionWithItemsHandler = { _, completed, _, error in
                    if error != nil { call.reject("系统分享未完成。", "EPISODE_SHARE_FAILED") } else { call.resolve(["completed": completed]) }
                }
                controller.present(sheet, animated: true)
            } catch CloudAccountError.signedOut { call.reject("请先登录云端账号。", "CLOUD_SIGNED_OUT") }
            catch { call.reject("无法读取单集用于分享。", "EPISODE_SHARE_FAILED") }
        }
    }

    /// Desktop export formats (faithful Markdown, SRT) as a temporary file for the Share Sheet; removed after sharing.
    @objc func exportEpisode(_ call: CAPPluginCall) {
        guard let id = call.getInt("episodeID"), id > 0, let kind = call.getString("kind"), ["markdown", "srt"].contains(kind) else {
            call.reject("导出请求无效。", "INVALID_EXPORT"); return
        }
        Task { @MainActor in
            let file: EpisodeExportFile
            do { file = try await MobilePlaybackRuntime.shared.get().repository.episodeExport(id: id, kind: kind) }
            catch CloudAccountError.signedOut { call.reject("请先登录云端账号。", "CLOUD_SIGNED_OUT"); return }
            catch EpisodeExportError.unavailable { call.reject("本集还没有逐字稿，暂无可导出的内容。", "EXPORT_UNAVAILABLE"); return }
            catch { call.reject("无法准备导出文件。", "EXPORT_FAILED"); return }
            presentTextFile(call, name: file.fileName, text: file.text, busy: ("请关闭当前系统弹窗后再导出。", "EXPORT_BUSY"),
                            failure: ("无法准备导出文件。", "EXPORT_FAILED"))
        }
    }

    /// A Web-rendered text document (highlight card, mind map SVG or Markdown) as a real file through the Share Sheet.
    /// WKWebView has no browser download; only these text types are accepted and nothing but the given text is written.
    @objc func shareTextFile(_ call: CAPPluginCall) {
        guard let text = call.getString("text"), text.utf8.count <= 8 * 1024 * 1024, let raw = call.getString("fileName") else {
            call.reject("分享文件无效。", "SHARE_FILE_INVALID"); return
        }
        let cleaned = String(raw.unicodeScalars.filter { !"/\\:*?\"<>|".unicodeScalars.contains($0) && $0.value >= 0x20 })
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let ext = (cleaned as NSString).pathExtension.lowercased()
        let base = String((cleaned as NSString).deletingPathExtension.prefix(100)).trimmingCharacters(in: .whitespacesAndNewlines)
        guard ["txt", "md", "svg"].contains(ext), !base.isEmpty, !base.hasPrefix(".") else {
            call.reject("分享文件无效。", "SHARE_FILE_INVALID"); return
        }
        Task { @MainActor in
            presentTextFile(call, name: base + "." + ext, text: text, busy: ("请关闭当前系统弹窗后再分享。", "SHARE_FILE_BUSY"),
                            failure: ("无法准备分享文件。", "SHARE_FILE_FAILED"))
        }
    }

    /// One temporary directory per share, removed when the sheet closes; a dismissed sheet resolves `completed: false`.
    @MainActor private func presentTextFile(_ call: CAPPluginCall, name: String, text: String,
                                            busy: (String, String), failure: (String, String)) {
        guard let controller = bridge?.viewController, controller.view.window != nil, controller.presentedViewController == nil else {
            call.reject(busy.0, busy.1); return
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
                if error != nil { call.reject("系统分享未完成。", failure.1) } else { call.resolve(["completed": completed]) }
            }
            controller.present(sheet, animated: true)
        } catch { call.reject(failure.0, failure.1) }
    }

    /// PDF through the system print sheet of the same WebView, so the workspace print stylesheet applies as on Web.
    @objc func printEpisode(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let webView = bridge?.webView else { call.reject("无法打开打印。", "PRINT_UNAVAILABLE"); return }
            let printer = UIPrintInteractionController.shared
            let info = UIPrintInfo(dictionary: nil)
            info.outputType = .general
            info.jobName = webView.title ?? "Lintin"
            printer.printInfo = info
            printer.printFormatter = webView.viewPrintFormatter()
            printer.present(animated: true) { _, completed, error in
                if error != nil { call.reject("打印未完成。", "PRINT_FAILED") } else { call.resolve(["completed": completed]) }
            }
        }
    }

    @objc func addFeed(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let url = call.getString("url") else {
            call.reject("请主动提交 RSS 地址。", "INVALID_FEED_REQUEST"); return
        }
        withService(call) { runtime in
            ["result": try Self.json(await runtime.repository.refresh(url: url, subscribe: true))]
        }
    }

    @objc func refreshFeed(_ call: CAPPluginCall) {
        guard call.getBool("confirmed") == true, let id = call.getInt("podcastID"), id > 0 else {
            call.reject("请主动刷新播客。", "INVALID_FEED_REQUEST"); return
        }
        withService(call) { runtime in
            guard let feed = try await runtime.repository.subscriptions().first(where: { $0.id == id }) else {
                throw LibraryDatabaseError.invalidInput
            }
            return ["result": try Self.json(await runtime.repository.refresh(url: feed.feedURL))]
        }
    }

    /// The library's refresh button: fetch every followed feed (conditional requests), then the page re-reads.
    @objc func refreshSubscriptions(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let summary = await MobileSubscriptionRuntime.shared.refreshAll() else {
                call.reject("资料库暂时无法刷新，请重试。", "LIBRARY_OPERATION_FAILED"); return
            }
            call.resolve(["checked": summary.checked, "changed": summary.changed, "failed": summary.failed])
        }
    }

    /// OPML row preview: metadata only (title/artwork); nothing is saved or followed.
    @objc func previewFeed(_ call: CAPPluginCall) {
        guard let url = call.getString("url"), url.count <= 2000 else { call.reject("导入地址无效。", "INVALID_FEED_REQUEST"); return }
        withService(call) { runtime in
            let preview = try await runtime.repository.preview(url: url)
            return ["title": preview.title, "imageURL": preview.imageURL.map { $0 as Any } ?? NSNull(), "url": preview.url]
        }
    }

    @objc func importFeed(_ call: CAPPluginCall) {
        guard let requestID = call.getString("requestID"), let url = call.getString("url"),
              let limit = call.getInt("limit"), let visibility = call.getString("visibility") else {
            call.reject("导入请求无效。", "INVALID_FEED_REQUEST"); return
        }
        let request: FeedImportRequest
        do {
            request = try FeedImportRequest(requestID: requestID, url: url, limit: limit,
                visibility: visibility, confirmed: call.getBool("confirmed") == true)
        } catch FeedImportError.confirmationRequired {
            call.reject("请确认导入范围。", "CONFIRMATION_REQUIRED"); return
        } catch { call.reject("导入请求无效。", "INVALID_FEED_REQUEST"); return }
        withService(call) { runtime in ["result": try Self.json(await runtime.repository.importFeed(request))] }
    }

    private static func json<T: Encodable>(_ value: T) throws -> Any {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
    }

    private func withService(_ call: CAPPluginCall,
                             operation: @escaping (NativePlaybackRuntime) async throws -> [String: Any]) {
        Task { @MainActor in
            do {
                let cloud = MobileCloudRuntime.shared
                let playbackMethods: Set<String> = [
                    "playerState", "playEpisode", "playerCommand", "clipReview", "externalMedia",
                    "queueState", "queueMetadata", "queueCommand", "reorderQueue", "clearQueue", "saveQueueAsList"
                ]
                let permitted = playbackMethods.contains(call.methodName)
                    && cloud.scope != nil
                    && PlaybackLibraryScope.accepts(call.getString("libraryScope"), current: cloud.scope, switching: cloud.changing)
                guard permitted else { call.reject("请先登录云端账号。", "CLOUD_SIGNED_OUT"); return }
                let runtime = try MobilePlaybackRuntime.shared.get()
                do { call.resolve(try await operation(runtime)) }
                catch FeedRefreshError.alreadyRunning { call.reject("该播客正在刷新。", "FEED_BUSY") }
                catch FeedImportError.requestConflict { call.reject("导入请求已绑定其他内容，请重新确认。", "IMPORT_REQUEST_CONFLICT") }
                catch DownloadError.inUse { call.reject("音频正在更新，请稍后重试。", "AUDIO_IN_USE") }
                catch PlaybackSourceError.offlineAudioMissing { call.reject("本集没有可用的离线音频，请重新下载。", "OFFLINE_AUDIO_MISSING") }
                catch LibraryStateError.staleRevision { call.reject("节目状态已变化，请刷新后重试。", "STALE_LIBRARY_STATE") }
                catch PlaybackQueueError.staleRevision { call.reject("队列已变化，请刷新后重试。", "STALE_QUEUE_STATE") }
                catch PlaybackControlError.interrupted { call.reject("播放被系统中断，请在通话或其他音频结束后重试。", "PLAYBACK_INTERRUPTED") }
                catch PlaybackControlError.sessionUnavailable { call.reject("暂时无法接管音频播放，请暂停当前视频后重试。", "AUDIO_SESSION_UNAVAILABLE") }
                catch PlaybackSourceError.embeddedYouTube { call.reject("该单集为外部视频内容，请在节目页播放。", "PLAYBACK_EXTERNAL_VIDEO") }
                catch CloudAccountError.signedOut { call.reject("请重新登录云端账号。", "CLOUD_SIGNED_OUT") }
                catch CloudAccountError.staleSession, is CancellationError { call.reject("请求已取消。", "CLOUD_CANCELLED") }
                catch CloudAccountError.httpDetail(let status, let detail) { call.reject(detail, "CLOUD_HTTP_\(status)") }
                catch CloudAccountError.http(let status) { call.reject("服务器请求失败（HTTP \(status)），请重试。", "CLOUD_HTTP_\(status)") }
                catch CloudAccountError.invalidRequest, CloudAccountError.invalidResponse, is DecodingError {
                    call.reject("云端返回的数据格式暂时无法识别，请重试。", "CLOUD_INVALID_RESPONSE")
                }
                catch is URLError { call.reject("无法连接云端音频或网络超时，请检查网络后重试。", "NETWORK_UNAVAILABLE") }
                catch LibraryStateError.knowledgeNotReady { call.reject("知识内容尚未就绪。", "KNOWLEDGE_NOT_READY") }
                // Non-RSS sources (desktop Apple / Xiaoyuzhou / YouTube resolvers).
                catch ExternalFeedError.unsupportedSource { call.reject("暂不支持此链接。请使用播客的 RSS、Apple 播客、小宇宙或 YouTube 链接。", "UNSUPPORTED_SOURCE") }
                catch ExternalFeedError.unsupportedPage { call.reject("请使用小宇宙的播客或单集页面、Apple 播客的节目链接，或 YouTube 的视频或频道链接。", "UNSUPPORTED_PAGE") }
                catch is ExternalFeedError { call.reject("无法从公开页面读取节目信息，请稍后重试或使用 RSS 地址。", "SOURCE_UNREADABLE") }
                catch is AppleDirectoryError { call.reject("无法从 Apple 播客解析 RSS 地址，请稍后重试或直接使用 RSS 地址。", "APPLE_LOOKUP_FAILED") }
                catch { call.reject("资料库操作失败，请检查 RSS 地址或网络后重试。", "LIBRARY_OPERATION_FAILED") }
            } catch {
                // SQLite codes suffice for diagnostics; no managed path or content in JS errors.
                call.reject("无法读取本机资料库，请重试。", "LIBRARY_READ_FAILED")
            }
        }
    }
}

class LintinBridgeViewController: CAPBridgeViewController {
    private var contentRecovery: WebContentRecoveryDelegate?
    private var viewportInsets: NativeViewportInsets?

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        viewportInsets?.publish()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        viewportInsets?.publish()
    }
    override func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        let configuration = super.webViewConfiguration(for: instanceConfiguration)
        // The app shell has fixed navigation geometry; only feature canvases own zoom.
        configuration.ignoresViewportScaleLimits = false
        return configuration
    }
    override func capacitorDidLoad() {
        webView?.scrollView.pinchGestureRecognizer?.isEnabled = false
        if let webView { viewportInsets = NativeViewportInsets(webView: webView) }
        // React owns both edge materials. iOS 26's automatic scroll-edge effect
        // otherwise adds a second (system-theme-colored) gradient over the page.
        if #available(iOS 26.0, *) {
            webView?.scrollView.topEdgeEffect.isHidden = true
            webView?.scrollView.bottomEdgeEffect.isHidden = true
        }
        // iOS edge-swipe back/forward over the app's own history (React Router pushes same-document entries).
        webView?.allowsBackForwardNavigationGestures = true
        if let webView, let downstream = webView.navigationDelegate {
            let recovery = WebContentRecoveryDelegate(downstream: downstream, owner: self)
            contentRecovery = recovery
            webView.navigationDelegate = recovery
        }
        bridge?.registerPluginInstance(LibraryPlugin())
        bridge?.registerPluginInstance(CloudAccountPlugin())
        bridge?.registerPluginInstance(VideoSurfacePlugin())
        bridge?.registerPluginInstance(PlaybackDiagnosticsPlugin())
        bridge?.registerPluginInstance(YouTubeEmbedPlugin())
    }
}
