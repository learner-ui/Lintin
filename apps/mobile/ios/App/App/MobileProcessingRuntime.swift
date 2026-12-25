import BackgroundTasks
import UIKit
import LintinCore
import OSLog

/// Process-owned chain and OS execution grant. No WebView, page, or JS timer owns the work.
@MainActor final class MobileProcessingRuntime {
    static let shared = MobileProcessingRuntime()
    private var service: EpisodeProcessingService?
    private var currentID: String?
    private var currentEpisodeID: Int?
    private var worker: Task<Void, Never>?
    private var monitor: Task<Void, Never>?
    private var suspension: Task<Void, Never>?
    private var systemTask: BGTask?
    private var finiteTask: UIBackgroundTaskIdentifier = .invalid
    private var registered: Set<String> = []
    private var expired = false
    private var resumeRequested = false
    private var acceptedAt: Date?
    private var backgroundedAt: Date?
    private var currentSnapshot: EpisodeProcessingSnapshot?
    #if DEBUG && targetEnvironment(simulator)
    private var probe: ProcessingBackgroundProbe?
    #endif
    var isManaging: Bool { currentID != nil }
    private static let logger = Logger(subsystem: "app.lintin.mobile", category: "processing-runtime")

    func get() throws -> EpisodeProcessingService {
        if let service { return service }
        let value = try EpisodeProcessingService(writer: MobileDatabaseRuntime.shared.get(),
            asr: MobileASRRuntime.shared.get(), knowledge: MobileKnowledgeRuntime.shared.get())
        service = value
        return value
    }

    func cancel(episodeID: Int) async throws {
        guard let id = currentID, let service, try await service.state(id: id).request.episodeID == episodeID else { return }
        if let bundle = Bundle.main.bundleIdentifier {
            BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.continuedIdentifier(bundle))
        }
        expire(id: id, reason: .processingCancelled)
        await suspension?.value
        await worker?.value
        try await service.cancel(id: id)
        if currentID == id { currentID = nil; worker = nil; currentSnapshot = nil; acceptedAt = nil }
    }

    /// One stable identifier: the runtime already allows a single pipeline, and a
    /// per-attempt UUID left every retry registered for the process lifetime.
    private static func continuedIdentifier(_ bundle: String) -> String { bundle + ".ai-processing.pipeline" }

    func start(_ request: EpisodeProcessingRequest, resume: Bool) async throws -> EpisodeProcessingSnapshot {
        guard currentID == nil || currentID == request.requestID else { throw EpisodeProcessingError.busy }
        let service = try get(), snapshot = try await service.enqueue(request, confirmed: true)
        guard currentID == nil, !snapshot.finished || (snapshot.status == "PAUSED" && resume) else { return snapshot }
        currentID = request.requestID; currentEpisodeID = request.episodeID
        currentSnapshot = snapshot; acceptedAt = Date(); backgroundedAt = nil
        expired = false; resumeRequested = resume; suspension = nil
        if resume { record(.recoveryStarted) }
        if #available(iOS 26.0, *), UIApplication.shared.applicationState == .active {
            await submitContinued(snapshot, resume: resume)
        } else { beginFinite(snapshot, resume: resume) }
        return try await service.state(id: request.requestID)
    }

    /// Existing explicit consent can resume known steps, but a foreground scene
    /// callback is not a new user action that may create a continued task request.
    /// Foreground execution needs no system grant, so a paused job is continued
    /// with a finite grace lease instead of waiting for another manual retry.
    func becameActive() {
        backgroundedAt = nil
        guard currentID == nil else { return }
        Task {
            do {
                let service = try get()
                let pending = try await service.pending()
                guard currentID == nil else { return }
                if let next = pending.first {
                    currentID = next.request.requestID; currentEpisodeID = next.request.episodeID
                    currentSnapshot = next; acceptedAt = Date(); expired = false
                    beginFinite(next, resume: false)
                    return
                }
                if let resumed = (try await service.resumablePaused()).first {
                    guard currentID == nil else { return }
                    currentID = resumed.request.requestID; currentEpisodeID = resumed.request.episodeID
                    currentSnapshot = resumed; acceptedAt = Date(); expired = false
                    record(.recoveryStarted)
                    beginFinite(resumed, resume: true)
                }
            } catch { Self.logger.error("Durable processing recovery unavailable") }
        }
    }

    func sceneBecameHidden() {
        let hidden = !UIApplication.shared.connectedScenes.contains(where: {
            $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive
        })
        if hidden, backgroundedAt == nil { backgroundedAt = Date() }
        guard hidden, let id = currentID, worker != nil, systemTask == nil, finiteTask == .invalid else { return }
        expire(id: id, reason: .executionGrantMissing)
    }

    @available(iOS 26.0, *)
    private func submitContinued(_ snapshot: EpisodeProcessingSnapshot, resume: Bool) async {
        let id = snapshot.request.requestID
        guard let bundle = Bundle.main.bundleIdentifier else { beginFinite(snapshot, resume: resume); return }
        let identifier = Self.continuedIdentifier(bundle)
        let scheduler = BGTaskScheduler.shared
        // iOS 26 continued tasks are exempt from the launch-time registration rule.
        // One stable identifier is enough: `currentID` already enforces a single
        // pipeline, and a per-attempt UUID kept every retry registered for the
        // process lifetime.
        // https://developer.apple.com/documentation/backgroundtasks/performing-long-running-tasks-on-ios-and-ipados
        if !registered.contains(identifier) {
            guard scheduler.register(forTaskWithIdentifier: identifier, using: .main, launchHandler: { [weak self] task in
                MainActor.assumeIsolated {
                    guard let self, !self.expired, let activeID = self.currentID,
                          let snapshot = self.currentSnapshot,
                          let continued = task as? BGContinuedProcessingTask else { task.setTaskCompleted(success: false); return }
                    self.systemTask = continued
                    continued.progress.totalUnitCount = 1_000_000
                    continued.expirationHandler = { [weak self, weak continued] in
                        Task { @MainActor in
                            guard let self, let continued, self.systemTask === continued else { return }
                            self.expire(id: activeID, reason: .continuedTaskExpired)
                        }
                    }
                    self.record(.continuedTaskAccepted)
                    self.run(snapshot, resume: self.resumeRequested)
                    self.monitor = Task { [weak self, weak continued] in
                        while !Task.isCancelled {
                            guard let self, let continued, self.currentID == activeID, !self.expired else { return }
                            await self.updateProgress(continued, snapshot: snapshot)
                            do { try await Task.sleep(nanoseconds: 2_000_000_000) } catch { return }
                        }
                    }
                }
            }) else {
                record(.continuedTaskUnavailable); beginFinite(snapshot, resume: resume); return
            }
            registered.insert(identifier)
        }
        let request = BGContinuedProcessingTaskRequest(identifier: identifier, title: "AI 处理", subtitle: "正在准备播客内容")
        request.strategy = .queue
        // Default resources include CPU and network; no GPU entitlement is needed.
        record(.continuedTaskRequested)
        do {
            if #available(iOS 27.0, *) { try await scheduler.submitTaskRequest(request) }
            else { try scheduler.submit(request) }
        } catch {
            record(.continuedTaskUnavailable, schedulerCode: (error as NSError).code)
            if currentID == id, worker == nil { beginFinite(snapshot, resume: resume) }
        }
    }

    private func beginFinite(_ snapshot: EpisodeProcessingSnapshot, resume: Bool) {
        guard worker == nil, currentID == snapshot.request.requestID else { return }
        // Older OS / scheduler rejection: still run the whole chain for the time
        // UIKit actually grants, not merely the current HTTP batch.
        let id = snapshot.request.requestID
        finiteTask = UIApplication.shared.beginBackgroundTask(withName: "Lintin AI processing") { [weak self] in
            Task { @MainActor in self?.expire(id: id, reason: .finiteTaskExpired) }
        }
        if finiteTask != .invalid { record(.finiteTaskStarted) }
        run(snapshot, resume: resume)
    }

    private func run(_ snapshot: EpisodeProcessingSnapshot, resume: Bool) {
        guard worker == nil, currentID == snapshot.request.requestID, !expired else { return }
        let id = snapshot.request.requestID
        worker = Task {
            NativeProcessingActivity.shared.set("pipeline:" + id, active: true)
            var success = false
            var finalStatus: String?
            do {
                #if DEBUG && targetEnvironment(simulator)
                if let probe {
                    try await probe.perform { [weak self] completed in
                        if #available(iOS 26.0, *), let task = self?.systemTask as? BGContinuedProcessingTask {
                            task.progress.completedUnitCount = Int64(completed * 1_000_000 / 45)
                            task.updateTitle("后台能力检查", subtitle: "\(completed)/45 步")
                        }
                    }
                    success = true
                } else {
                    let state = try await get().execute(id: id, resume: resume)
                    finalStatus = state.status; success = state.status == "SUCCEEDED"
                }
                #else
                let state = try await get().execute(id: id, resume: resume)
                finalStatus = state.status; success = state.status == "SUCCEEDED"
                #endif
            }
            catch { Self.logger.error("Native processing chain could not finish") }
            if expired { await suspension?.value }
            NativeProcessingActivity.shared.set("pipeline:" + id, active: false)
            guard currentID == id else { return }
            monitor?.cancel(); monitor = nil
            if !expired {
                if #available(iOS 26.0, *), success, let continued = systemTask as? BGContinuedProcessingTask {
                    continued.progress.completedUnitCount = 1_000_000
                }
                systemTask?.setTaskCompleted(success: success)
            }
            let usedContinuedTask = systemTask != nil
            let usedFiniteTask = finiteTask != .invalid
            systemTask = nil
            endFinite()
            // A paused root is waiting for foreground execution, not a failed
            // recovery; only a real non-paused failure records recoveryFailed.
            if finalStatus == "PAUSED" { record(.recoveryPending) }
            else if !success { record(.recoveryFailed) }
            else if usedContinuedTask { record(.continuedTaskCompleted) }
            else if usedFiniteTask { record(.finiteTaskCompleted) }
            currentID = nil; currentEpisodeID = nil; currentSnapshot = nil
            acceptedAt = nil; backgroundedAt = nil; worker = nil
        }
    }

    private func expire(id: String, reason: ProcessingDiagnosticJournal.Lifecycle) {
        guard currentID == id, !expired else { return }
        expired = true
        let now = Date()
        var progressCompleted: Int64?
        var progressTotal: Int64?
        if #available(iOS 26.0, *), let continued = systemTask as? BGContinuedProcessingTask {
            progressCompleted = continued.progress.completedUnitCount
            progressTotal = continued.progress.totalUnitCount
        }
        record(reason, execution: .init(
            elapsedMS: acceptedAt.map { now.timeIntervalSince($0) * 1_000 },
            backgroundedMS: backgroundedAt.map { now.timeIntervalSince($0) * 1_000 },
            applicationState: UIApplication.shared.applicationState.rawValue,
            lowPowerMode: ProcessInfo.processInfo.isLowPowerModeEnabled,
            thermalState: ProcessInfo.processInfo.thermalState.rawValue,
            progressCompleted: progressCompleted,
            progressTotal: progressTotal))
        monitor?.cancel(); worker?.cancel()
        // End the OS assertion promptly. Services synchronously persist each
        // completed batch and cancel their transport when the grant expires.
        systemTask?.setTaskCompleted(success: false); systemTask = nil
        endFinite()
        suspension = Task {
            do { await (try get()).suspend() }
            catch { Self.logger.error("Native processing suspension unavailable") }
        }
    }

    private func endFinite() {
        guard finiteTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(finiteTask); finiteTask = .invalid
    }

    @available(iOS 26.0, *)
    private func updateProgress(_ task: BGContinuedProcessingTask, snapshot: EpisodeProcessingSnapshot) async {
        #if DEBUG && targetEnvironment(simulator)
        if probe != nil { return }
        #endif
        do {
            let state = try await get().state(id: snapshot.request.requestID)
            var units: Int64 = 0, subtitle = "等待系统开始处理"
            if state.status == "TRANSCRIBING" { units = 50_000; subtitle = "正在准备音频或转录" }
            if state.status == "GENERATING" {
                units = 200_000; subtitle = "正在审校逐字稿"
                let receiving = await KnowledgeResponseProgress.shared.snapshot(taskID: snapshot.request.requestID)
                let detail = try await MobileKnowledgeRuntime.shared.get().state(episodeID: snapshot.request.episodeID).processing
                switch detail?.activity {
                case "planning_content": units = 400_000; subtitle = "正在规划内容"
                case "drafting_content": units = 500_000; subtitle = "正在生成内容"
                case "editing_content": units = 600_000; subtitle = "正在编辑内容"
                case "summarizing_content": units = 900_000; subtitle = "正在汇总内容"
                default: break
                }
                if let count = detail?.batchCount, let done = detail?.batchCompleted, count > 0 {
                    subtitle += " · \(done)/\(count) 批"
                    units += Int64(150_000 * min(1, (Double(done) + receiving.fractionalBatches) / Double(count)))
                } else {
                    units += Int64(50_000 * min(0.9, receiving.fractionalBatches))
                }
                if receiving.receivedBytes > 0 { subtitle += " · 已接收 \(receiving.receivedBytes / 1024) KB" }
            }
            // Estimated receipt progress is distinct from validated/saved batches.
            // No timer or SSE heartbeat advances it; a stale read cannot touch a new grant.
            guard systemTask === task, currentID == snapshot.request.requestID, !expired else { return }
            task.progress.completedUnitCount = max(task.progress.completedUnitCount, min(units, 990_000))
            task.updateTitle("AI 处理", subtitle: subtitle)
        } catch { Self.logger.error("Background processing progress unavailable") }
    }

    private func record(_ event: ProcessingDiagnosticJournal.Lifecycle, schedulerCode: Int? = nil,
                        execution: ProcessingDiagnosticJournal.ExecutionDetail? = nil) {
        #if DEBUG && targetEnvironment(simulator)
        probe?.event(String(describing: event), code: schedulerCode)
        #endif
        ProcessingDiagnosticJournal.shared.lifecycle(event, scope: .llm, taskID: currentID,
            episodeID: currentEpisodeID, schedulerCode: schedulerCode, execution: execution)
    }

    #if DEBUG && targetEnvironment(simulator)
    func probeIfRequested() {
        guard ProcessInfo.processInfo.environment["LINTIN_QA_BACKGROUND_EXECUTION"] == "1", currentID == nil else { return }
        unsetenv("LINTIN_QA_BACKGROUND_EXECUTION")
        probe = ProcessingBackgroundProbe()
        let id = UUID().uuidString
        let snapshot = EpisodeProcessingSnapshot(request: .init(episodeID: 1, requestID: id, capabilityID: "local-probe"), status: "QUEUED")
        currentID = id; currentSnapshot = snapshot; acceptedAt = Date(); expired = false
        Task {
            if #available(iOS 26.0, *) { await submitContinued(snapshot, resume: false) }
            else { beginFinite(snapshot, resume: false) }
        }
    }
    #endif
}

#if DEBUG && targetEnvironment(simulator)
/// Explicit, disposable simulator probe of the same OS adapter, never AI output.
/// No providers, credentials or library writes; omitted from device/Release builds.
@MainActor private final class ProcessingBackgroundProbe {
    private let file = FileManager.default.temporaryDirectory.appendingPathComponent("processing-background-probe.json")
    private var events: [[String: Any]] = []
    func event(_ name: String, code: Int? = nil) {
        events.append(["event": name, "time": Date().timeIntervalSince1970,
                       "applicationState": UIApplication.shared.applicationState.rawValue,
                       "schedulerCode": code as Any? ?? NSNull()])
        do { try JSONSerialization.data(withJSONObject: events, options: [.prettyPrinted]).write(to: file, options: .atomic) }
        catch { /* Test harness detects a missing report as failure. */ }
    }
    func perform(progress: (Int) -> Void) async throws {
        for unit in 1...45 {
            try await Task.sleep(nanoseconds: 1_000_000_000)
            try Task.checkCancellation()
            progress(unit); event("step-\(unit)")
        }
    }
}
#endif
