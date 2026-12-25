import Capacitor
import Foundation
import LintinCore
import UIKit

/// History is a separate episode domain; reads and clearing never invoke AI.
@objc(EpisodeChatPlugin)
public final class EpisodeChatPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "EpisodeChatPlugin"
    public let jsName = "LintinEpisodeChat"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "history", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveHistory", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "answer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise)
    ]
    @MainActor private var historyService: EpisodeChatHistoryService?

    @objc func history(_ call: CAPPluginCall) {
        perform(call) { service, id in try await service.read(episodeID: id) }
    }

    @objc func saveHistory(_ call: CAPPluginCall) {
        guard let revision = call.getInt("revision"), revision >= 0,
              let json = call.getString("messagesJSON") else {
            call.reject("聊天记录格式无效。", "CHAT_INVALID_INPUT"); return
        }
        perform(call) { service, id in
            let snapshot = try await service.save(episodeID: id, revision: revision, messagesJSON: json)
            if let messages = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [Any], messages.isEmpty {
                await MobileEpisodeChatRuntime.shared.historyCleared(episodeID: id)
            }
            return snapshot
        }
    }

    @objc func answer(_ call: CAPPluginCall) {
        guard let id = call.getInt("episodeID"), id > 0,
              let request = call.getString("requestID"), UUID(uuidString: request)?.uuidString == request,
              let capability = call.getString("capabilityID"), let revision = call.getInt("historyRevision"),
              let question = call.getString("question"), let conversation = call.getString("conversationJSON"),
              call.getBool("confirmed") == true else {
            call.reject("请选择模型并确认发送本集逐字稿和对话。", "CHAT_CONFIRMATION_REQUIRED"); return
        }
        Task { @MainActor in
            do {
                let service = try await MobileEpisodeChatRuntime.shared.ready()
                let result = try await service.answer(episodeID: id, requestID: request, capabilityID: capability,
                    historyRevision: revision, question: question, conversationJSON: conversation, confirmed: true) { event in
                    await MainActor.run {
                        var payload: [String: Any] = ["episodeID": id, "requestID": request]
                        switch event {
                        case .sources(let json): payload["type"] = "sources"; payload["citationsJSON"] = json
                        case .delta(let text): payload["type"] = "delta"; payload["text"] = text
                        }
                        self.notifyListeners("answerEvent", data: payload)
                    }
                }
                call.resolve(["episodeID": id, "requestID": request, "resultJSON": result])
            } catch is CancellationError { call.reject("回答已停止；停止不代表供应商取消计费。", "CHAT_CANCELLED") }
            catch EpisodeAnswerError.transcriptRequired { call.reject("请先完成本集转录。", "CHAT_TRANSCRIPT_REQUIRED") }
            catch EpisodeAnswerError.noEvidence { call.reject("本集逐字稿较长，暂未找到相关段落，请指定想了解的话题。未发送模型请求。", "CHAT_NO_EVIDENCE") }
            catch EpisodeAnswerRunError.busy { call.reject("已有回答正在运行，或 App 不在前台。", "CHAT_BUSY") }
            catch EpisodeAnswerRunError.staleHistory { call.reject("聊天记录已改变，请重新打开对话。", "CHAT_STALE_HISTORY") }
            catch EpisodeAnswerRunError.duplicateRequest { call.reject("此请求已提交，不能重复发送。", "CHAT_DUPLICATE_REQUEST") }
            catch { call.reject("回答未完成，请检查模型配置、上下文预算和源逐字稿；不会自动重发。", "CHAT_ANSWER_FAILED") }
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        guard let request = call.getString("requestID"), UUID(uuidString: request)?.uuidString == request else {
            call.reject("无效的回答请求。", "CHAT_INVALID_INPUT"); return
        }
        Task { @MainActor in
            do { try await MobileEpisodeChatRuntime.shared.get().cancel(requestID: request); call.resolve() }
            catch { call.reject("无法记录停止状态，请重新打开对话。", "CHAT_CANCEL_FAILED") }
        }
    }

    private func perform(_ call: CAPPluginCall,
                         operation: @escaping (EpisodeChatHistoryService, Int) async throws -> EpisodeChatSnapshot) {
        guard let id = call.getInt("episodeID"), id > 0 else {
            call.reject("无效的单集。", "CHAT_INVALID_INPUT"); return
        }
        Task { @MainActor in
            do {
                if historyService == nil {
                    historyService = try EpisodeChatHistoryService(writer: MobileDatabaseRuntime.shared.get())
                }
                guard let historyService else { throw EpisodeChatHistoryError.invalidInput }
                let snapshot = try await operation(historyService, id)
                call.resolve(["episodeID": id, "revision": snapshot.revision, "messagesJSON": snapshot.messagesJSON])
            } catch EpisodeChatHistoryError.staleRevision {
                call.reject("聊天记录已在其他页面改变，请重新打开后继续。", "CHAT_STALE_REVISION")
            } catch EpisodeChatHistoryError.invalidInput {
                call.reject("回答内容或引用不属于当前单集。", "CHAT_INVALID_INPUT")
            } catch EpisodeChatHistoryError.missingEpisode {
                call.reject("当前单集不存在。", "CHAT_EPISODE_MISSING")
            } catch {
                call.reject("聊天记录无法读取或保存，请重新打开页面。", "CHAT_STORAGE_FAILED")
            }
        }
    }
}

@MainActor final class MobileEpisodeChatRuntime {
    static let shared = MobileEpisodeChatRuntime()
    private var service: EpisodeAnswerService?
    private var transition: Task<Void, Never>?

    func get() throws -> EpisodeAnswerService {
        if let service { return service }
        let service = try EpisodeAnswerService(writer: MobileDatabaseRuntime.shared.get(), settings: MobileProviderRuntime.shared.get())
        self.service = service
        return service
    }

    func ready() async throws -> EpisodeAnswerService {
        await transition?.value
        guard UIApplication.shared.connectedScenes.contains(where: { $0.activationState == .foregroundActive }) else {
            throw EpisodeAnswerRunError.busy
        }
        return try get()
    }

    func becameActive() {
        let previous = transition
        transition = Task { await previous?.value; await service?.becameActive() }
    }

    func sceneBecameHidden() {
        guard !UIApplication.shared.connectedScenes.contains(where: {
            $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive
        }) else { return }
        let previous = transition
        transition = Task { await previous?.value; await service?.suspend() }
    }

    func historyCleared(episodeID: Int) async { await service?.historyCleared(episodeID: episodeID) }
}
