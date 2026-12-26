import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func sceneDidBecomeActive(_ scene: UIScene) {
        // Cloud-only mode (ADR 0007): never schedule on-device discovery, RSS refresh, ASR, or AI passes on activation.
    }
    func sceneDidEnterBackground(_ scene: UIScene) {}
    func sceneDidDisconnect(_ scene: UIScene) {}

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        MobileCloudRuntime.start()
        window?.rootViewController = LintinBridgeViewController()
        window?.makeKeyAndVisible()
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

#if DEBUG && targetEnvironment(simulator)
/// Explicit simulator-only UIKit integration probe; never starts provider work
/// or modifies user data/settings. Absent from a device/Release build.
@MainActor private func captureProcessingIdleLeaseIfRequested() {
    guard ProcessInfo.processInfo.environment["LINTIN_QA_PROCESSING_IDLE"] == "1" else { return }
    unsetenv("LINTIN_QA_PROCESSING_IDLE")
    let lease = NativeProcessingActivity.shared
    let before = UIApplication.shared.isIdleTimerDisabled
    lease.set("qa-first", active: true)
    let active = UIApplication.shared.isIdleTimerDisabled
    lease.set("qa-second", active: true); lease.set("qa-first", active: false)
    let overlap = UIApplication.shared.isIdleTimerDisabled
    lease.set("qa-second", active: false)
    let restored = UIApplication.shared.isIdleTimerDisabled
    let report: [String: Any] = ["before": before, "active": active, "overlap": overlap,
                               "restored": restored, "foreground": UIApplication.shared.applicationState == .active]
    if let data = try? JSONSerialization.data(withJSONObject: report) {
        try? data.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("processing-idle-qa.json"), options: .atomic)
    }
}
#endif
