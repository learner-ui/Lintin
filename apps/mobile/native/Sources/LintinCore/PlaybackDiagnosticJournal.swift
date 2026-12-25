import Foundation
import OSLog

/// A bounded local trace, separate from user content and provider logs. All
/// event names and playback states are allowlisted; no arbitrary log messages.
public final class PlaybackDiagnosticJournal: @unchecked Sendable {
    public enum Event: String, Codable, Sendable {
        case launch, sceneConnected, sceneForeground, sceneActive, sceneInactive, sceneBackground, sceneDisconnected
        case bridgeReady, webMounted, webVisible, webHidden, webTerminated, webAutoRecovery, webRecoveryExhausted, webManualRecovery
        case audioSessionActivated, audioSessionFailed, mediaPublished, mediaCleared, remoteCommand, remoteCommandFailed
        case reproductionStarted, exportRequested
        case itemFailed, recoveryScheduled, recoveryStarted, recoveryCancelled, playerRecreated
    }
    public enum PlaybackState: String, Codable, Sendable {
        case idle, loading, buffering, playing, paused, ended, failed
    }
    public struct Entry: Codable, Sendable {
        public let sequence: Int
        public let time: Date
        public let uptime: Double
        public let runID: UUID
        public let event: Event
        public let playbackState: PlaybackState?
        public let failure: PlaybackFailure?
        public let retry: Int?
    }
    public struct Report: Codable, Sendable {
        public let schemaVersion: Int
        public let generatedAt: Date
        public let currentRunID: UUID
        public let persisted: Bool
        public let previousLogUnreadable: Bool
        public let events: [Entry]
    }
    public static let shared = PlaybackDiagnosticJournal(file: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)
        .first?.appendingPathComponent("LintinDiagnostics/playback.json"))
    private static let logger = Logger(subsystem: "app.lintin.mobile", category: "playback-diagnostics")
    private let queue = DispatchQueue(label: "app.lintin.playback-diagnostics", qos: .utility)
    private let file: URL?
    private let runID = UUID()
    private let capacity: Int
    // Access below only on queue. Enqueued reads/exports follow pending writes.
    private var events: [Entry] = []
    private var persisted = false
    private var previousLogUnreadable = false

    public init(file: URL?, capacity: Int = 240) {
        self.file = file
        self.capacity = min(240, max(1, capacity))
        queue.async { [self] in
            guard let file, FileManager.default.fileExists(atPath: file.path) else { return }
            do {
                guard (try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0) <= 256 * 1024 else {
                    previousLogUnreadable = true; return
                }
                events = Array(try JSONDecoder().decode([Entry].self, from: Data(contentsOf: file)).suffix(self.capacity))
                persisted = true
            } catch { previousLogUnreadable = true }
        }
    }

    public func record(_ event: Event, playbackStatus: String? = nil, failure: PlaybackFailure? = nil, retry: Int? = nil) {
        let time = Date(), uptime = ProcessInfo.processInfo.systemUptime
        let state = playbackStatus.flatMap(PlaybackState.init(rawValue:))
        queue.async { [self] in
            let entry = Entry(sequence: (events.last?.sequence ?? 0) + 1, time: time, uptime: uptime,
                              runID: runID, event: event, playbackState: state, failure: failure, retry: retry)
            events.append(entry)
            if events.count > capacity { events.removeFirst(events.count - capacity) }
            Self.logger.notice("event=\(event.rawValue, privacy: .public) sequence=\(entry.sequence) run=\(self.runID.uuidString, privacy: .public) state=\(state?.rawValue ?? "-", privacy: .public) networkCode=\(failure?.networkCode ?? 0) retry=\(retry ?? 0)")
            guard let file else { persisted = false; return }
            do {
                try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
                try JSONEncoder().encode(events).write(to: file, options: .atomic)
                persisted = true
            } catch {
                persisted = false
                Self.logger.error("Playback diagnostic persistence unavailable")
            }
        }
    }

    public func report() async -> Report {
        await withCheckedContinuation { continuation in
            queue.async { [self] in
                continuation.resume(returning: Report(schemaVersion: 1, generatedAt: Date(), currentRunID: runID,
                    persisted: persisted, previousLogUnreadable: previousLogUnreadable, events: events))
            }
        }
    }
}
