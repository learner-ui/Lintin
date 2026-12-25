import Foundation

/// Lightweight, account-scoped active playback snapshot for instant cold-launch restoration.
/// Never stores session cookies, provider keys, audio bytes, or episode body text.
public struct PersistedCloudPlaybackSession: Codable, Equatable, Sendable {
    public var episodeID: Int
    public var title: String
    public var podcastTitle: String
    public var podcastID: Int
    public var episodeImageURL: String?
    public var podcastImageURL: String?
    public var enclosureURL: String?
    public var episodeURL: String?
    public var youtubeVideoID: String?
    public var mediaKind: String
    public var positionSeconds: Double
    public var durationSeconds: Double?
    public var publishedAt: String?
    public var starred: Bool
    public var completed: Bool
    public var isRead: Bool
    public var workspaceReady: Bool
    public var updatedAt: Double
    public var synced: Bool

    public init(
        episodeID: Int,
        title: String,
        podcastTitle: String,
        podcastID: Int = 1,
        episodeImageURL: String? = nil,
        podcastImageURL: String? = nil,
        enclosureURL: String? = nil,
        episodeURL: String? = nil,
        youtubeVideoID: String? = nil,
        mediaKind: String = "audio",
        positionSeconds: Double,
        durationSeconds: Double? = nil,
        publishedAt: String? = nil,
        starred: Bool = false,
        completed: Bool = false,
        isRead: Bool = false,
        workspaceReady: Bool = false,
        updatedAt: Double,
        synced: Bool
    ) {
        self.episodeID = episodeID
        self.title = title
        self.podcastTitle = podcastTitle
        self.podcastID = max(1, podcastID)
        self.episodeImageURL = episodeImageURL
        self.podcastImageURL = podcastImageURL
        self.enclosureURL = enclosureURL
        self.episodeURL = episodeURL
        self.youtubeVideoID = youtubeVideoID
        self.mediaKind = mediaKind
        self.positionSeconds = positionSeconds.isFinite ? max(0, positionSeconds) : 0
        self.durationSeconds = durationSeconds.flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
        self.publishedAt = publishedAt
        self.starred = starred
        self.completed = completed
        self.isRead = isRead
        self.workspaceReady = workspaceReady
        self.updatedAt = updatedAt.isFinite ? updatedAt : 0
        self.synced = synced
    }

    public func sanitized() -> PersistedCloudPlaybackSession? {
        guard episodeID > 0,
              positionSeconds.isFinite, positionSeconds >= 0,
              ["audio", "youtube"].contains(mediaKind) else {
            return nil
        }
        var copy = self
        copy.podcastID = max(1, copy.podcastID)
        copy.durationSeconds = copy.durationSeconds.flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
        if !copy.updatedAt.isFinite { copy.updatedAt = 0 }
        let trimmed = copy.title.trimmingCharacters(in: .whitespacesAndNewlines)
        copy.title = trimmed.isEmpty ? "Episode \(copy.episodeID)" : String(trimmed.prefix(300))
        copy.podcastTitle = String(copy.podcastTitle.prefix(200))
        return copy
    }
}

public struct PendingCloudCheckpoint: Codable, Equatable, Sendable {
    public let episodeID: Int
    public let positionSeconds: Double
    public let updatedAt: Double

    public init(episodeID: Int, positionSeconds: Double, updatedAt: Double) {
        self.episodeID = episodeID
        self.positionSeconds = positionSeconds
        self.updatedAt = updatedAt
    }

    public var isValid: Bool {
        episodeID > 0 && positionSeconds.isFinite && positionSeconds >= 0 && updatedAt.isFinite
    }
}

public struct CloudAccountPlaybackState: Codable, Equatable, Sendable {
    public static let maxPendingCheckpoints = 16

    public var activeSession: PersistedCloudPlaybackSession?
    public var pendingCheckpoints: [PendingCloudCheckpoint]

    public init(activeSession: PersistedCloudPlaybackSession? = nil,
                pendingCheckpoints: [PendingCloudCheckpoint] = []) {
        self.activeSession = activeSession?.sanitized()
        self.pendingCheckpoints = Self.sanitizedCheckpoints(pendingCheckpoints)
    }

    public var isEmpty: Bool {
        activeSession == nil && pendingCheckpoints.isEmpty
    }

    public func pendingCheckpoint(for episodeID: Int) -> PendingCloudCheckpoint? {
        pendingCheckpoints.first { $0.episodeID == episodeID }
    }

    public mutating func upsertCheckpoint(episodeID: Int, positionSeconds: Double, updatedAt: Double, durationSeconds: Double?) {
        guard episodeID > 0, positionSeconds.isFinite, positionSeconds >= 0 else { return }
        let cleanTime = updatedAt.isFinite ? updatedAt : Date().timeIntervalSince1970
        pendingCheckpoints.removeAll { $0.episodeID == episodeID }
        pendingCheckpoints.append(PendingCloudCheckpoint(episodeID: episodeID, positionSeconds: positionSeconds, updatedAt: cleanTime))
        pendingCheckpoints.sort { $0.updatedAt < $1.updatedAt }
        if pendingCheckpoints.count > Self.maxPendingCheckpoints {
            pendingCheckpoints = Array(pendingCheckpoints.suffix(Self.maxPendingCheckpoints))
        }
        if var active = activeSession, active.episodeID == episodeID {
            active.positionSeconds = positionSeconds
            if let d = durationSeconds, d.isFinite, d > 0 { active.durationSeconds = d }
            active.updatedAt = max(active.updatedAt, cleanTime)
            active.synced = false
            activeSession = active.sanitized()
        }
    }

    public mutating func acknowledgeCheckpoint(episodeID: Int, sentUpdatedAt: Double) {
        if let index = pendingCheckpoints.firstIndex(where: { $0.episodeID == episodeID }),
           pendingCheckpoints[index].updatedAt <= sentUpdatedAt {
            pendingCheckpoints.remove(at: index)
        }
        if var active = activeSession, active.episodeID == episodeID,
           pendingCheckpoint(for: episodeID) == nil {
            active.synced = true
            activeSession = active
        }
    }

    public mutating func dropCheckpoint(episodeID: Int) {
        pendingCheckpoints.removeAll { $0.episodeID == episodeID }
    }

    private static func sanitizedCheckpoints(_ items: [PendingCloudCheckpoint]) -> [PendingCloudCheckpoint] {
        var latestByEpisode: [Int: PendingCloudCheckpoint] = [:]
        for item in items where item.isValid {
            if let existing = latestByEpisode[item.episodeID] {
                if item.updatedAt >= existing.updatedAt { latestByEpisode[item.episodeID] = item }
            } else {
                latestByEpisode[item.episodeID] = item
            }
        }
        return Array(latestByEpisode.values.sorted { $0.updatedAt < $1.updatedAt }.suffix(maxPendingCheckpoints))
    }
}

public struct CloudRestoredPlayback: Sendable {
    public let queue: PlaybackQueue
    public let source: PlaybackSource?

    public init(queue: PlaybackQueue, source: PlaybackSource?) {
        self.queue = queue
        self.source = source
    }
}

public protocol CloudPlaybackStateStoring: Sendable {
    func load(accountKey: String) -> CloudAccountPlaybackState
    func save(_ state: CloudAccountPlaybackState, accountKey: String)
    func stageInMemory(_ state: CloudAccountPlaybackState, accountKey: String)
    func flushDirty()
    func clear(accountKey: String)
    func clearOrigin(_ origin: String)
}

public extension CloudPlaybackStateStoring {
    func stageInMemory(_ state: CloudAccountPlaybackState, accountKey: String) {
        save(state, accountKey: accountKey)
    }
    func flushDirty() {}
}

public final class InMemoryCloudPlaybackStateStore: CloudPlaybackStateStoring, @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [String: CloudAccountPlaybackState] = [:]

    public init() {}

    public func load(accountKey: String) -> CloudAccountPlaybackState {
        lock.lock(); defer { lock.unlock() }
        return entries[accountKey] ?? CloudAccountPlaybackState()
    }

    public func save(_ state: CloudAccountPlaybackState, accountKey: String) {
        guard !accountKey.isEmpty else { return }
        lock.lock(); defer { lock.unlock() }
        let sanitized = CloudAccountPlaybackState(activeSession: state.activeSession, pendingCheckpoints: state.pendingCheckpoints)
        if sanitized.isEmpty {
            entries.removeValue(forKey: accountKey)
        } else {
            entries[accountKey] = sanitized
        }
    }

    public func clear(accountKey: String) {
        lock.lock(); defer { lock.unlock() }
        entries.removeValue(forKey: accountKey)
    }

    public func clearOrigin(_ origin: String) {
        let prefix = "\(origin)#user:"
        lock.lock(); defer { lock.unlock() }
        entries = entries.filter { key, _ in !key.hasPrefix(prefix) && key != origin }
    }
}

public final class FileCloudPlaybackStateStore: CloudPlaybackStateStoring, @unchecked Sendable {
    public static let shared = FileCloudPlaybackStateStore()

    private struct Envelope: Codable {
        var schemaVersion: Int = 1
        var accounts: [String: CloudAccountPlaybackState]
    }

    private let lock = NSLock()
    private let fileURL: URL
    private var cache: [String: CloudAccountPlaybackState]?
    private var dirty = false
    private var diskWriteCount = 0

    public var diskWriteCountForTesting: Int {
        lock.lock(); defer { lock.unlock() }
        return diskWriteCount
    }

    public init(fileURL: URL? = nil) {
        if let fileURL {
            self.fileURL = fileURL
        } else {
            let support = (try? FileManager.default.url(for: .applicationSupportDirectory,
                in: .userDomainMask, appropriateFor: nil, create: true))
                ?? FileManager.default.temporaryDirectory
            self.fileURL = support.appendingPathComponent("Lintin/cloud-playback-state.json")
        }
    }

    public func load(accountKey: String) -> CloudAccountPlaybackState {
        lock.lock(); defer { lock.unlock() }
        let map = readUnlocked()
        return map[accountKey] ?? CloudAccountPlaybackState()
    }

    public func stageInMemory(_ state: CloudAccountPlaybackState, accountKey: String) {
        guard !accountKey.isEmpty else { return }
        lock.lock(); defer { lock.unlock() }
        var map = readUnlocked()
        let sanitized = CloudAccountPlaybackState(activeSession: state.activeSession, pendingCheckpoints: state.pendingCheckpoints)
        if sanitized.isEmpty {
            if map.removeValue(forKey: accountKey) != nil {
                dirty = true
            }
        } else if map[accountKey] != sanitized {
            map[accountKey] = sanitized
            dirty = true
        }
        cache = map
    }

    public func flushDirty() {
        lock.lock(); defer { lock.unlock() }
        guard dirty, let map = cache else { return }
        dirty = false
        writeUnlocked(map)
    }

    public func evictMemoryCache() {
        lock.lock(); defer { lock.unlock() }
        if dirty, let map = cache {
            dirty = false
            writeUnlocked(map)
        }
        cache = nil
    }

    public func save(_ state: CloudAccountPlaybackState, accountKey: String) {
        guard !accountKey.isEmpty else { return }
        lock.lock(); defer { lock.unlock() }
        var map = readUnlocked()
        let sanitized = CloudAccountPlaybackState(activeSession: state.activeSession, pendingCheckpoints: state.pendingCheckpoints)
        let changed: Bool
        if sanitized.isEmpty {
            changed = map.removeValue(forKey: accountKey) != nil
        } else {
            changed = map[accountKey] != sanitized
            map[accountKey] = sanitized
        }
        guard changed || dirty else { return }
        dirty = false
        writeUnlocked(map)
    }

    public func clear(accountKey: String) {
        lock.lock(); defer { lock.unlock() }
        var map = readUnlocked()
        if map.removeValue(forKey: accountKey) != nil || dirty {
            dirty = false
            writeUnlocked(map)
        }
    }

    public func clearOrigin(_ origin: String) {
        let prefix = "\(origin)#user:"
        lock.lock(); defer { lock.unlock() }
        let map = readUnlocked()
        let filtered = map.filter { key, _ in !key.hasPrefix(prefix) && key != origin }
        if filtered.count != map.count || dirty {
            dirty = false
            writeUnlocked(filtered)
        }
    }

    private func readUnlocked() -> [String: CloudAccountPlaybackState] {
        if let cache { return cache }
        guard let data = try? Data(contentsOf: fileURL),
              let decoded = try? JSONDecoder().decode(Envelope.self, from: data),
              decoded.schemaVersion == 1 else {
            cache = [:]
            return [:]
        }
        var sanitized: [String: CloudAccountPlaybackState] = [:]
        for (key, value) in decoded.accounts {
            let clean = CloudAccountPlaybackState(activeSession: value.activeSession, pendingCheckpoints: value.pendingCheckpoints)
            if !clean.isEmpty { sanitized[key] = clean }
        }
        cache = sanitized
        return sanitized
    }

    private func writeUnlocked(_ map: [String: CloudAccountPlaybackState]) {
        cache = map
        diskWriteCount += 1
        if map.isEmpty {
            try? FileManager.default.removeItem(at: fileURL)
            return
        }
        do {
            try FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            let data = try JSONEncoder().encode(Envelope(schemaVersion: 1, accounts: map))
            #if os(iOS)
            try data.write(to: fileURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            #else
            try data.write(to: fileURL, options: [.atomic])
            #endif
        } catch {
            // In-memory cache remains authoritative for the running session.
        }
    }
}

/// Distinguishes retriable or benign checkpoint failures (which stay silently in the local journal)
/// from permanent unrecoverable errors, matching Web `PlaybackSync` behavior.
public enum CloudCheckpointFailureClassifier {
    public static func isRetriableOrBenign(_ error: Error) -> Bool {
        if error is CancellationError { return true }
        if let accountError = error as? CloudAccountError {
            switch accountError {
            case .signedOut, .staleSession, .invalidResponse:
                return true
            case .http(let status), .httpDetail(let status, _):
                return status == 408 || status == 429 || (500...599).contains(status)
            case .invalidRequest:
                return false
            }
        }
        var current: NSError? = error as NSError
        var seen = Set<ObjectIdentifier>()
        while let nsError = current, seen.insert(ObjectIdentifier(nsError)).inserted {
            if nsError.domain == NSURLErrorDomain
                || nsError.domain == NSPOSIXErrorDomain
                || nsError.domain == "kCFErrorDomainCFNetwork" {
                return true
            }
            current = nsError.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return false
    }
}
