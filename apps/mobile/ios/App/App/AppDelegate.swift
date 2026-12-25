import UIKit
import Capacitor
import LintinCore
import OSLog

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?
    private var memoryWarningObserver: NSObjectProtocol?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        NativeMemoryBudget.configureProcessURLCache()
        memoryWarningObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: .main
        ) { _ in
            NativeMemoryBudget.purgeTransientCaches()
        }
        PlaybackActivationTrace.shared.start()
        do { _ = try MobilePlaybackRuntime.shared.get() }
        catch { Logger(subsystem: "app.lintin.mobile", category: "playback").error("Playback runtime could not initialize") }
        // SceneDelegate starts the connection only after the destination is confirmed.
        Task { await MobileCloudRuntime.sharedStaging.clearAll() }
        return true
    }

    func applicationDidReceiveMemoryWarning(_ application: UIApplication) {
        NativeMemoryBudget.purgeTransientCaches()
    }

    func applicationWillResignActive(_ application: UIApplication) {
        FileCloudPlaybackStateStore.shared.flushDirty()
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        FileCloudPlaybackStateStore.shared.flushDirty()
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        // Not called under the UIScene lifecycle; activation work lives in SceneDelegate.sceneDidBecomeActive.
    }

    func applicationWillTerminate(_ application: UIApplication) {
        FileCloudPlaybackStateStore.shared.flushDirty()
    }

    func application(_ application: UIApplication,
                     handleEventsForBackgroundURLSession identifier: String,
                     completionHandler: @escaping () -> Void) {
        completionHandler()
    }

    func application(_ application: UIApplication,
                     configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration",
                                          sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}

#if DEBUG && targetEnvironment(simulator)
// Explicit simulator setup only; absent from device/Release builds. Credentials
// arrive via the launch environment and are immediately moved to device Keychain.
@MainActor private func configureSimulatorProvidersIfRequested() {
    let input = ProcessInfo.processInfo.environment["LINTIN_QA_PROVIDERS"]
    let keys = ProcessInfo.processInfo.environment["LINTIN_QA_PROVIDER_KEYS"]
    let activateID = ProcessInfo.processInfo.environment["LINTIN_QA_ACTIVATE_PROVIDER"]
    guard (input != nil && keys != nil) || activateID != nil else { return }
    unsetenv("LINTIN_QA_PROVIDERS"); unsetenv("LINTIN_QA_PROVIDER_KEYS"); unsetenv("LINTIN_QA_ACTIVATE_PROVIDER")
    Task {
        do {
            let configs = try JSONDecoder().decode([ProviderConfiguration].self, from: Data((input ?? "[]").utf8))
            let secrets = try JSONDecoder().decode([String: String].self, from: Data((keys ?? "{}").utf8))
            let service = try MobileProviderRuntime.shared.get()
            for config in configs {
                guard let key = secrets[config.id] else { continue }
                let profile = try await service.save(config, expectedRevision: nil, credential: .replace(key))
                _ = try await service.activate(id: config.id, expectedRevision: profile.revision)
            }
            if let activateID, let profile = try await service.profiles().first(where: { $0.configuration.id == activateID }) {
                _ = try await service.activate(id: activateID, expectedRevision: profile.revision)
            }
            Logger(subsystem: "app.lintin.mobile", category: "simulator-qa").notice("Simulator provider setup completed")
        } catch {
            Logger(subsystem: "app.lintin.mobile", category: "simulator-qa").error("Simulator provider setup failed")
            let safe = (error as? ProviderSettingsError).map { String(describing: $0) } ?? String(reflecting: type(of: error))
            try? Data(safe.utf8).write(to: FileManager.default.temporaryDirectory.appendingPathComponent("provider-setup-error.txt"))
        }
    }
}
#endif

/// The only production database writer. Services receive it from this composition owner.
@MainActor final class MobileDatabaseRuntime {
    static let shared = MobileDatabaseRuntime()
    private var writer: NativeDatabaseWriter?

    func get() throws -> NativeDatabaseWriter {
        if let writer { return writer }
        let support = try FileManager.default.url(for: .applicationSupportDirectory,
            in: .userDomainMask, appropriateFor: nil, create: true)
        let writer = try NativeDatabaseWriter(url: support.appendingPathComponent("Lintin/library.sqlite3"))
        self.writer = writer
        return writer
    }
}

/// A process owner: destroying or replacing a Capacitor bridge never releases playback.
/// Followed-feed refresh on activation (feeds older than 6 hours) or on request, one pass at a time; open pages
/// re-read the library when a pass changed something.
@MainActor final class MobileSubscriptionRuntime {
    static let shared = MobileSubscriptionRuntime()
    static let changed = Notification.Name("LintinLibraryChanged")
    private var pass: Task<SubscriptionRefreshSummary, Never>?

    func activate() {
        // Cloud-only mode: no local background RSS feed refreshes.
    }

    /// Unused in cloud-only mode; kept for symbol compatibility.
    func refreshAll() async -> SubscriptionRefreshSummary? {
        nil
    }

    @discardableResult
    private func run(refreshedBefore cutoff: Double?) -> Task<SubscriptionRefreshSummary, Never>? {
        nil
    }
}

@MainActor final class MobilePlaybackRuntime {
    static let shared = MobilePlaybackRuntime()
    private var runtime: NativePlaybackRuntime?

    func get() throws -> NativePlaybackRuntime {
        if let runtime { return runtime }
        let runtime = NativePlaybackRuntime(
            defaultPlaybackRepository: IdlePlaybackRepository(),
            engine: NativeAudioPlayer(preferences: PlaybackPreferencesStore(defaults: .standard),
                                      youtubeResolver: NativeYouTubePlaybackResolver()),
            clipSource: { @MainActor id in
                guard let cloudRepo = try MobilePlaybackRuntime.shared.get().playbackRepository as? CloudPlaybackRepository else {
                    throw CloudAccountError.signedOut
                }
                return try await cloudRepo.clipPlaybackSource(clipID: id)
            })
        self.runtime = runtime
        Logger(subsystem: "app.lintin.mobile", category: "playback")
            .info("Player created session=\(runtime.engine.snapshot.sessionId, privacy: .public)")
        return runtime
    }
}

/// App-owned, so background transfers and completion handlers do not depend on a WebView existing.
@MainActor final class MobileDownloadRuntime {
    static let shared = MobileDownloadRuntime()
    static let changed = Notification.Name("LintinDownloadsChanged")
    private var manager: NativeDownloadManager?
    private var completion: (() -> Void)?

    func get() throws -> NativeDownloadManager {
        guard (try? MobilePlaybackRuntime.shared.get().localRepository) != nil else {
            throw CloudAccountError.signedOut
        }
        if let manager { return manager }
        let support = try FileManager.default.url(for: .applicationSupportDirectory,
            in: .userDomainMask, appropriateFor: nil, create: true).appendingPathComponent("Lintin")
        let manager = try NativeDownloadManager(databaseURL: support.appendingPathComponent("library.sqlite3"),
            audioRoot: support.appendingPathComponent("podcasts"), writer: MobileDatabaseRuntime.shared.get(), changed: { records in
                Task { @MainActor in NotificationCenter.default.post(name: Self.changed, object: records) }
            }, backgroundFinished: {
                Task { @MainActor in
                    let handler = Self.shared.completion
                    Self.shared.completion = nil
                    handler?()
                }
            })
        self.manager = manager
        return manager
    }

    func handleBackground(identifier: String, completion: @escaping () -> Void) {
        guard identifier == NativeDownloadManager.backgroundIdentifier else { completion(); return }
        self.completion = completion
        do { _ = try get() }
        catch {
            Logger(subsystem: "app.lintin.mobile", category: "downloads").error("Background download session could not reopen")
            self.completion = nil; completion()
        }
    }
}
