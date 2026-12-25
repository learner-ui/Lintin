import UIKit
import LintinCore
import OSLog

/// Process owner; a Capacitor page only borrows its service. Background execution is finite, never guaranteed.
@MainActor final class MobileASRRuntime {
    static let shared = MobileASRRuntime()
    private var service: ASRTaskService?
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid
    private var foreground = false
    private var executing = false
    private static let logger = Logger(subsystem: "app.lintin.mobile", category: "asr-runtime")

    func get() throws -> ASRTaskService {
        if let service { return service }
        let support = try FileManager.default.url(for: .applicationSupportDirectory,
            in: .userDomainMask, appropriateFor: nil, create: true)
        let service = try ASRTaskService(databaseURL: support.appendingPathComponent("Lintin/library.sqlite3"),
            writer: MobileDatabaseRuntime.shared.get(),
            providers: MobileProviderRuntime.shared.get(), executionChanged: { [weak self] token, active in
                await NativeProcessingActivity.shared.set("asr:" + token, active: active)
                await MainActor.run {
                    self?.executing = active
                    if !active { self?.workFinished() }
                }
            })
        self.service = service
        return service
    }

    func becameActive() {
        ProcessingDiagnosticJournal.shared.lifecycle(.foreground, scope: .asr)
        foreground = true
        endBackgroundTime()
        Task {
            guard foreground else { return }
            do { try await get().resumePending() }
            catch {
                ProcessingDiagnosticJournal.shared.lifecycle(.recoveryFailed, scope: .asr)
                Self.logger.error("ASR foreground recovery could not start")
            }
        }
    }

    func sceneBecameHidden() {
        guard !MobileProcessingRuntime.shared.isManaging else { return }
        guard !UIApplication.shared.connectedScenes.contains(where: {
            $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive
        }) else { return }
        foreground = false
        ProcessingDiagnosticJournal.shared.lifecycle(.background, scope: .asr)
        guard executing, backgroundTask == .invalid else { return }
        // https://developer.apple.com/documentation/uikit/uiapplication/beginbackgroundtask(withname:expirationhandler:)
        backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Lintin ASR checkpoint") { [weak self] in
            Task { @MainActor in self?.backgroundTimeExpired() }
        }
        if backgroundTask == .invalid { backgroundTimeExpired() }
    }

    private func backgroundTimeExpired() {
        guard !foreground else { endBackgroundTime(); return }
        ProcessingDiagnosticJournal.shared.lifecycle(.backgroundExpired, scope: .asr)
        let expiring = backgroundTask
        Task {
            guard !foreground, backgroundTask == expiring else { return }
            if let service { await service.suspend() }
            if backgroundTask == expiring { endBackgroundTime() }
        }
    }

    private func workFinished() { if !foreground { endBackgroundTime() } }

    private func endBackgroundTime() {
        guard backgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
    }
}
