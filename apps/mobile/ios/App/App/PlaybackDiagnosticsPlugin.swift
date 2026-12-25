import Capacitor
import UIKit
import LintinCore

/// Independent of WebView and playback ownership. Notifications describe actual
/// UIKit transitions, not a guessed source of activation (island/icon/etc.).
@MainActor final class PlaybackActivationTrace {
    static let shared = PlaybackActivationTrace()
    private var observers: [NSObjectProtocol] = []
    func start() {
        guard observers.isEmpty else { return }
        PlaybackDiagnosticJournal.shared.record(.launch)
        // https://developer.apple.com/documentation/uikit/uiscene/didactivatenotification
        let events: [(Notification.Name, PlaybackDiagnosticJournal.Event)] = [
            (UIScene.willConnectNotification, .sceneConnected),
            (UIScene.willEnterForegroundNotification, .sceneForeground),
            (UIScene.didActivateNotification, .sceneActive),
            (UIScene.willDeactivateNotification, .sceneInactive),
            (UIScene.didEnterBackgroundNotification, .sceneBackground),
            (UIScene.didDisconnectNotification, .sceneDisconnected)
        ]
        for (name, event) in events {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in
                PlaybackDiagnosticJournal.shared.record(event)
            })
        }
    }
}

@objc(PlaybackDiagnosticsPlugin)
public final class PlaybackDiagnosticsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PlaybackDiagnosticsPlugin"
    public let jsName = "LintinPlaybackDiagnostics"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "record", returnType: CAPPluginReturnPromise),
                                CAPPluginMethod(name: "report", returnType: CAPPluginReturnPromise)]
    public override func load() { PlaybackDiagnosticJournal.shared.record(.bridgeReady) }

    @objc func record(_ call: CAPPluginCall) {
        guard let name = call.getString("event"), let event = PlaybackDiagnosticJournal.Event(rawValue: name),
              [.webMounted, .webVisible, .webHidden, .reproductionStarted].contains(event) else {
            call.reject("无效的诊断事件。", "INVALID_DIAGNOSTIC_EVENT"); return
        }
        PlaybackDiagnosticJournal.shared.record(event)
        call.resolve()
    }

    @objc func report(_ call: CAPPluginCall) {
        Task { @MainActor in
            PlaybackDiagnosticJournal.shared.record(.exportRequested)
            do {
                let encoder = JSONEncoder()
                encoder.dateEncodingStrategy = .iso8601
                let journal = try JSONSerialization.jsonObject(with: encoder.encode(await PlaybackDiagnosticJournal.shared.report()))
                let signing = try JSONSerialization.jsonObject(with: encoder.encode(SigningIdentityDiagnostic.current()))
                let metadata: [String: Any] = [
                    "scope": "App events and embedded XML signing identity only; no system launch decisions, tap detection, certificate validation or content",
                    "bundleIdentifier": Bundle.main.bundleIdentifier ?? "unknown",
                    "version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown",
                    "build": Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "unknown",
                    "osVersion": UIDevice.current.systemVersion, "journal": journal, "signingIdentity": signing
                ]
                let data = try JSONSerialization.data(withJSONObject: metadata, options: [.prettyPrinted, .sortedKeys])
                call.resolve(["text": String(decoding: data, as: UTF8.self)])
            } catch { call.reject("无法生成播放诊断。", "DIAGNOSTIC_EXPORT_FAILED") }
        }
    }
}
