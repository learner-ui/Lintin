import UIKit
import Capacitor
import LintinCore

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
        let start: (URL) -> Void = { [weak self] origin in
            MobileCloudRuntime.start(at: origin)
            self?.window?.rootViewController = LintinBridgeViewController()
            self?.window?.makeKeyAndVisible()
            SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
        }
        let custom = Bundle.main.object(forInfoDictionaryKey: "LintinSelfHosted") as? Bool == true
        let defaults = UserDefaults.standard
        let saved = defaults.string(forKey: CloudServerOrigin.preference)
        if let origin = CloudServerOrigin.resolve(selfHosted: custom, address: saved),
           !custom || !defaults.bool(forKey: "LintinChangeServer") {
            start(origin)
        } else {
            let setup = ServerSetupController()
            setup.connect = start
            window?.rootViewController = setup
            window?.makeKeyAndVisible()
        }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

/// Only the self-hosted archive has a Settings switch. Changes take effect on
/// cold launch so playback and in-flight requests cannot switch servers.
@MainActor private final class ServerSetupController: UIViewController {
    var connect: ((URL) -> Void)?
    private weak var submit: UIAlertAction?

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard presentedViewController == nil else { return }
        view.backgroundColor = .systemBackground
        let dialog = UIAlertController(title: "连接自建服务器",
            message: "请输入可信服务器的 HTTPS 域名，不含路径。登录信息和上传内容将发送到此服务器。",
            preferredStyle: .alert)
        dialog.addTextField { field in
            field.placeholder = "https://podcasts.example.org"
            field.keyboardType = .URL
            field.autocapitalizationType = .none
            field.autocorrectionType = .no
            field.text = UserDefaults.standard.string(forKey: CloudServerOrigin.preference)
            field.addTarget(self, action: #selector(self.validateAddress(_:)), for: .editingChanged)
        }
        let action = UIAlertAction(title: "继续", style: .default) { [weak self, weak dialog] _ in
            guard let origin = CloudServerOrigin.resolve(selfHosted: true, address: dialog?.textFields?.first?.text)
            else { return }
            UserDefaults.standard.set(origin.absoluteString, forKey: CloudServerOrigin.preference)
            UserDefaults.standard.set(false, forKey: "LintinChangeServer")
            self?.connect?(origin)
        }
        dialog.addAction(action)
        submit = action
        if let field = dialog.textFields?.first { validateAddress(field) }
        present(dialog, animated: true)
    }

    @objc private func validateAddress(_ field: UITextField) {
        submit?.isEnabled = CloudServerOrigin.resolve(selfHosted: true, address: field.text) != nil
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
