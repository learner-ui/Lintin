import Foundation
import CryptoKit
import OSLog

/// Diagnostic facts only. No request/response bodies, URLs, headers, credential
/// values, provider display names or arbitrary exception descriptions are accepted.
public final class ProcessingDiagnosticJournal: @unchecked Sendable {
    enum Event: String, Codable, Sendable {
        case taskStarted, taskCompleted, taskFailed, taskCancelled, taskSuspended, recoveryStarted
        case mediaPreparing, mediaPrepared, asrSubmitting, asrAccepted, asrWaiting, asrPublished, pollRetry, pollStopped
        case mediaDownloadStarted, mediaDownloaded, mediaDownloadFailed
        case stepStarted, stepCached, stepCompleted, stepFailed, validationFailed, sourceSupportRejected, editorialRetry, providerRetry
        case httpStarted, httpHeaders, httpCompleted, httpFailed
        case providerResponseRejected
        case annotationRejected
        case foreground, background, backgroundExpired, recoveryFailed, recoveryPending
        case continuedTaskRequested, continuedTaskAccepted, continuedTaskUnavailable, continuedTaskCompleted
        case finiteTaskStarted, finiteTaskCompleted
        case continuedTaskExpired, finiteTaskExpired, executionGrantMissing, processingCancelled
        case nativeChainStarted, nativeChainFinished
        case webHandoffSubmitting, webHandoffAccepted, webHandoffRejected
    }
    public enum Lifecycle {
        case foreground, background, backgroundExpired, recoveryFailed, recoveryStarted, recoveryPending
        case continuedTaskRequested, continuedTaskAccepted, continuedTaskUnavailable, continuedTaskCompleted
        case finiteTaskStarted, finiteTaskCompleted
        case continuedTaskExpired, finiteTaskExpired, executionGrantMissing, processingCancelled
    }
    enum Failure: String, Codable, Sendable {
        case cancelled, timeout, connectionLost, unavailable, invalidResponse, responseTooLarge, http
        case invalidOutput, incompleteOutput, emptyOutput, measurementFailed, generationFailed, authorityRejected, contextLimit
        case keychainUnavailable, credentialRequired, configurationChanged, invalidMedia, mediaExtraction, mediaTooLarge
        case invalidStoredResult, checkpointFailed, staleTask, storage, busy, unknown
        case providerRejected

        static func classify(_ error: Error) -> Self {
            if error is CancellationError { return .cancelled }
            let ns = error as NSError
            if ns.domain == NSURLErrorDomain {
                switch ns.code {
                case URLError.cancelled.rawValue: return .cancelled
                case URLError.timedOut.rawValue: return .timeout
                case URLError.networkConnectionLost.rawValue: return .connectionLost
                default: return .unavailable
                }
            }
            if let e = error as? ProviderTransportError {
                switch e {
                case .timedOut: return .timeout
                case .connectionLost: return .connectionLost
                case .http: return .http
                case .invalidResponse: return .invalidResponse
                case .responseTooLarge: return .responseTooLarge
                case .unavailable: return .unavailable
                }
            }
            if let e = error as? KnowledgeStageError {
                switch e {
                case .providerRejected: return .providerRejected
                case .requestTimedOut, .localEndpointTimedOut: return .timeout
                case .connectionLost: return .connectionLost
                case .httpStatus: return .http
                case .invalidOutput: return .invalidOutput
                case .emptyResponse: return .emptyOutput
                case .incompleteResponse: return .incompleteOutput
                case .authorityRejected: return .authorityRejected
                case .measurementFailed: return .measurementFailed
                case .generationFailed: return .generationFailed
                case .inputLimit, .outputLimit, .contextLimit, .requestTooLarge, .responseTooLarge: return .contextLimit
                default: return .unknown
                }
            }
            if let e = error as? ProviderSettingsError {
                switch e {
                case .keychain: return .keychainUnavailable
                case .credentialRequired: return .credentialRequired
                default: return .configurationChanged
                }
            }
            if let e = error as? ASRMediaError {
                switch e { case .extractionFailed: return .mediaExtraction; case .tooLarge: return .mediaTooLarge; case .invalidAudio: return .invalidMedia }
            }
            if let e = error as? ASRStorageError { return e == .invalidResult ? .invalidStoredResult : .staleTask }
            if error is KnowledgeStepError { return .checkpointFailed }
            if error is LibraryDatabaseError { return .storage }
            return .unknown
        }
    }
    struct Context: Codable, Sendable {
        let scope: ProviderScope
        let taskID: UUID?
        let episodeID: Int?
        let provider: ProviderKind?
        let apiMode: ProviderAPIMode?
        let modelFingerprint: String?
        var step: String?
        var promptFingerprint: String?
        init(scope: ProviderScope, taskID: String? = nil, episodeID: Int? = nil, provider: ProviderConfiguration? = nil) {
            self.scope = scope; self.taskID = taskID.flatMap(UUID.init(uuidString:))
            self.episodeID = episodeID.flatMap { $0 > 0 ? $0 : nil }
            self.provider = provider?.provider; self.apiMode = provider?.apiMode
            self.modelFingerprint = provider.map { Self.fingerprint($0.model) }
        }
        static func fingerprint(_ value: String) -> String { SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined() }
        static func safeStep(_ value: String) -> String? {
            guard value.range(of: #"^(transcript\.cleanup\.[0-9]+(\.packet\.[0-9]+)?(\.part\.[12])?|spine\.(plan|draft|final|edit\.[0-9]+)|knowledge\.(direct|reduce|map\.[0-9]+))(\.correction)?$"#, options: .regularExpression) != nil else { return nil }
            return String(value.prefix(128))
        }
    }
    struct Detail: Codable, Sendable {
        var failure: Failure?
        var httpStatus: Int?
        var networkCode: Int?
        var backgroundSchedulerCode: Int?
        var elapsedMS: Double?
        var backgroundedMS: Double?
        var applicationState: Int?
        var lowPowerMode: Bool?
        var thermalState: Int?
        var progressCompleted: Int64?
        var progressTotal: Int64?
        var requestBytes: Int?
        var responseBytes: Int?
        var timeoutSeconds: Double?
        var retry: Int?
        var requestID: UUID?
        var endpoint: Endpoint?
        var method: Method?
        var localEndpoint: Bool?
        var validation: Validation?
        var sourceRejection: SourceRejection?
        var availableSupportCount: Int?
        var selectedSupportCount: Int?
        var availableExcerptCount: Int?
        var selectedExcerptCount: Int?
        var minimumSourceCharacters: Int?
        var maximumSourceCharacters: Int?
        var providerError: OpenAIErrorEnvelope?
        var rejectedAnnotationCount: Int?
        enum SourceRejection: String, Codable, Sendable {
            case packetShape, indexSelection, missingIndices, invalidIndexValue, outOfPacketIndices, duplicateIndices, highlightOrder, displayExcerpt
        }
        enum Validation: String, Codable, Sendable {
            case jsonSyntax, schema, sourceSupport, highlight, chapterStructure, summary
            case transcriptShape, transcriptFields, transcriptCoverage, transcriptContent
            case transcriptID, transcriptText, transcriptEntity
            case transcriptTextMissing, transcriptTextType, transcriptTextEmpty, transcriptTextLength
            case transcriptObject, transcriptSegmentsMissing, transcriptSegmentsType, transcriptSegmentsCount
            case transcriptEntityContainer, transcriptEntityCount
        }
        enum Endpoint: String, Codable { case chatCompletions, responses, inputTokens, transcriptionSubmit, transcriptionPoll, audioUpload, speechToText, other }
        enum Method: String, Codable { case GET, POST, other }
    }
    struct Entry: Codable, Sendable {
        let sequence: Int
        let time: Date
        let uptime: Double
        let runID: UUID
        let event: Event
        let context: Context?
        let detail: Detail
    }
    public struct Report: Codable, Sendable {
        let schemaVersion: Int
        let generatedAt: Date
        let persisted: Bool
        let previousLogUnreadable: Bool
        let events: [Entry]
    }
    public static let shared = ProcessingDiagnosticJournal(file: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)
        .first?.appendingPathComponent("LintinDiagnostics/processing.json"))
    private static let logger = Logger(subsystem: "app.lintin.mobile", category: "processing-diagnostics")
    private let queue = DispatchQueue(label: "app.lintin.processing-diagnostics", qos: .utility)
    private let file: URL?
    private let capacity: Int
    private let runID = UUID()
    private var entries: [Entry] = []
    private var persisted = false, previousLogUnreadable = false
    init(file: URL?, capacity: Int = 2000) {
        self.file = file; self.capacity = min(2000, max(1, capacity))
        queue.async { [self] in
            guard let file, FileManager.default.fileExists(atPath: file.path) else { return }
            do {
                guard (try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0) <= 2 * 1024 * 1024 else {
                    previousLogUnreadable = true; return
                }
                entries = Array(try JSONDecoder().decode([Entry].self, from: Data(contentsOf: file)).suffix(self.capacity))
                persisted = true
            } catch { previousLogUnreadable = true }
        }
    }
    func record(_ event: Event, context: Context? = nil, detail: Detail = .init()) {
        let time = Date(), uptime = ProcessInfo.processInfo.systemUptime
        queue.async { [self] in
            let next = (entries.last?.sequence ?? 0).addingReportingOverflow(1)
            entries.append(.init(sequence: next.overflow ? 1 : next.partialValue, time: time, uptime: uptime,
                                 runID: runID, event: event, context: context, detail: detail))
            if entries.count > capacity { entries.removeFirst(entries.count - capacity) }
            guard let file else { persisted = false; return }
            do {
                try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
                try JSONEncoder().encode(entries).write(to: file, options: .atomic)
                persisted = true
            } catch { persisted = false; Self.logger.error("Processing diagnostic persistence unavailable") }
        }
    }
    /// Facts that explain why an OS execution grant ended, without any content.
    public struct ExecutionDetail: Sendable {
        public var elapsedMS: Double?
        public var backgroundedMS: Double?
        public var applicationState: Int?
        public var lowPowerMode: Bool?
        public var thermalState: Int?
        public var progressCompleted: Int64?
        public var progressTotal: Int64?
        public init(elapsedMS: Double? = nil, backgroundedMS: Double? = nil, applicationState: Int? = nil,
                    lowPowerMode: Bool? = nil, thermalState: Int? = nil,
                    progressCompleted: Int64? = nil, progressTotal: Int64? = nil) {
            self.elapsedMS = elapsedMS; self.backgroundedMS = backgroundedMS
            self.applicationState = applicationState; self.lowPowerMode = lowPowerMode
            self.thermalState = thermalState
            self.progressCompleted = progressCompleted; self.progressTotal = progressTotal
        }
    }

    public func lifecycle(_ phase: Lifecycle, scope: ProviderScope, taskID: String? = nil, episodeID: Int? = nil,
                          schedulerCode: Int? = nil, execution: ExecutionDetail? = nil) {
        let event: Event
        switch phase { case .foreground: event = .foreground; case .background: event = .background
        case .backgroundExpired: event = .backgroundExpired; case .recoveryFailed: event = .recoveryFailed
        case .recoveryStarted: event = .recoveryStarted; case .recoveryPending: event = .recoveryPending
        case .continuedTaskRequested: event = .continuedTaskRequested; case .continuedTaskAccepted: event = .continuedTaskAccepted
        case .continuedTaskUnavailable: event = .continuedTaskUnavailable; case .continuedTaskCompleted: event = .continuedTaskCompleted
        case .finiteTaskStarted: event = .finiteTaskStarted; case .finiteTaskCompleted: event = .finiteTaskCompleted
        case .continuedTaskExpired: event = .continuedTaskExpired; case .finiteTaskExpired: event = .finiteTaskExpired
        case .executionGrantMissing: event = .executionGrantMissing; case .processingCancelled: event = .processingCancelled }
        var detail = Detail(backgroundSchedulerCode: schedulerCode.flatMap { (1...4).contains($0) ? $0 : nil })
        detail.elapsedMS = execution?.elapsedMS
        detail.backgroundedMS = execution?.backgroundedMS
        detail.applicationState = execution?.applicationState
        detail.lowPowerMode = execution?.lowPowerMode
        detail.thermalState = execution?.thermalState
        detail.progressCompleted = execution?.progressCompleted
        detail.progressTotal = execution?.progressTotal
        record(event, context: .init(scope: scope, taskID: taskID, episodeID: episodeID), detail: detail)
    }
    public func recordHandoff(event: String, taskID: String, episodeID: Int, code: String?) -> Bool {
        guard let event = Event(rawValue: event), [.webHandoffSubmitting, .webHandoffAccepted, .webHandoffRejected].contains(event),
              UUID(uuidString: taskID) != nil, episodeID > 0 else { return false }
        var failure: Failure?
        if event == .webHandoffRejected {
            switch code {
            case "KNOWLEDGE_MODEL_CHANGED": failure = .configurationChanged
            case "KNOWLEDGE_BUSY": failure = .busy
            case "KNOWLEDGE_KEYCHAIN_UNAVAILABLE": failure = .keychainUnavailable
            case "KNOWLEDGE_CREDENTIAL_REQUIRED": failure = .credentialRequired
            default: failure = .unknown
            }
        }
        record(event, context: .init(scope: .llm, taskID: taskID, episodeID: episodeID), detail: .init(failure: failure))
        return true
    }
    public func report() async -> Report {
        await withCheckedContinuation { continuation in
            queue.async { [self] in continuation.resume(returning: .init(schemaVersion: 1, generatedAt: Date(),
                persisted: persisted, previousLogUnreadable: previousLogUnreadable, events: entries)) }
        }
    }
}

/// Task-local correlation survives actor hops and parallel editorial children;
/// tests may inject an isolated journal without altering production state.
enum ProcessingTrace {
    @TaskLocal static var context: ProcessingDiagnosticJournal.Context?
    @TaskLocal static var journal: ProcessingDiagnosticJournal = .shared
    static func record(_ event: ProcessingDiagnosticJournal.Event, _ detail: ProcessingDiagnosticJournal.Detail = .init()) {
        journal.record(event, context: context, detail: detail)
    }
    static func failure(_ error: Error, since: Double? = nil) -> ProcessingDiagnosticJournal.Detail {
        var detail = ProcessingDiagnosticJournal.Detail(failure: .classify(error))
        if let since { detail.elapsedMS = max(0, (ProcessInfo.processInfo.systemUptime - since) * 1000) }
        if case ProviderTransportError.http(let status) = error { detail.httpStatus = status }
        if case KnowledgeStageError.httpStatus(let status) = error { detail.httpStatus = status }
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain { detail.networkCode = ns.code }
        return detail
    }
}
