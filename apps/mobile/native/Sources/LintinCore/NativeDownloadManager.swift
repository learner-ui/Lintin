import Foundation
import OSLog

/// Orders async disk/DB work in delegate delivery order, including the final background completion barrier.
private final class DownloadEventQueue: @unchecked Sendable {
    private let lock = NSLock()
    private var tail: Task<Void, Never>?
    func enqueue<T: Sendable>(_ operation: @escaping @Sendable () async throws -> T) -> Task<T, Error> {
        lock.lock(); defer { lock.unlock() }
        let previous = tail
        let result = Task { await previous?.value; return try await operation() }
        tail = Task { _ = try? await result.value }
        return result
    }
}

/// URLSession retains its delegate for the process lifetime; explicit invalidate is for test/owner teardown.
public final class NativeDownloadManager: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    public static let backgroundIdentifier = "app.lintin.mobile.audio-downloads"
    private let storage: DownloadStorage
    private let files: ManagedAudioFiles
    private let work = DownloadEventQueue()
    private let changed: @Sendable (DownloadSnapshot) -> Void
    private let backgroundFinished: @Sendable () -> Void
    private static let logger = Logger(subsystem: "app.lintin.mobile", category: "downloads")
    // Set once during init, before any public method; URLSession methods are thread-safe.
    private var session: URLSession!
    private var recovery: Task<Void, Error>!
    // Accessed only by the serial URLSession delegate queue.
    private var lastProgress: [Int: Date] = [:]

    public init(databaseURL: URL, audioRoot: URL, writer: NativeDatabaseWriter? = nil, configuration: URLSessionConfiguration? = nil,
                validator: any DownloadMediaValidating = AudioDownloadValidator(),
                changed: @escaping @Sendable (DownloadSnapshot) -> Void = { _ in },
                backgroundFinished: @escaping @Sendable () -> Void = {}) throws {
        storage = try DownloadStorage(databaseURL: databaseURL, audioRoot: audioRoot, writer: writer, validator: validator)
        files = try ManagedAudioFiles(root: audioRoot)
        self.changed = changed; self.backgroundFinished = backgroundFinished
        super.init()
        let config: URLSessionConfiguration
        if let configuration { config = configuration }
        else {
            #if os(iOS)
            config = .background(withIdentifier: Self.backgroundIdentifier)
            config.sessionSendsLaunchEvents = true
            #else
            config = .default
            #endif
            config.waitsForConnectivity = true
        }
        config.urlCredentialStorage = nil; config.httpCookieStorage = nil
        config.timeoutIntervalForRequest = 60
        let delegateQueue = OperationQueue()
        delegateQueue.maxConcurrentOperationCount = 1
        delegateQueue.name = "app.lintin.download-delegate"
        session = URLSession(configuration: config, delegate: self, delegateQueue: delegateQueue)
        recovery = work.enqueue { [self] in
            let tasks = await session.allTasks
            let records = try await storage.records()
            var live = Set<String>()
            for task in tasks {
                guard let key = Self.key(task), records.contains(where: {
                    $0.episodeID == key.id && $0.attempt == key.attempt && $0.state == "DOWNLOADING"
                }) else { task.cancel(); continue }
                live.insert(key.attempt)
                if task.state == .suspended { task.resume() }
            }
            try await storage.reconcile(liveAttempts: live)
            try await publish()
        }
    }

    public func records() async throws -> [DownloadRecord] {
        try await recovery.value
        return try await work.enqueue { [self] in try await storage.records() }.value
    }

    public func snapshot() async throws -> DownloadSnapshot {
        try await recovery.value
        return try await work.enqueue { [self] in try await storage.snapshot() }.value
    }

    public func start(episodeID: Int) async throws -> [DownloadRecord] {
        try await recovery.value
        return try await work.enqueue { [self] in
            let request = try await storage.begin(episodeID: episodeID)
            let task = request.resumeData.map { session.downloadTask(withResumeData: $0) } ?? session.downloadTask(with: request.url)
            task.taskDescription = "\(request.episodeID):\(request.attempt)" + (request.resumeData == nil ? "" : ":r")
            task.resume()
            return try await publish()
        }.value
    }

    public func cancel(episodeID: Int) async throws -> [DownloadRecord] {
        try await recovery.value
        return try await work.enqueue { [self] in
            guard let record = try await storage.records().first(where: { $0.episodeID == episodeID && $0.state == "DOWNLOADING" }) else {
                return try await storage.records()
            }
            // Invalidate before cancel; a late didFinish callback cannot commit this attempt.
            try await storage.fail(attempt: record.attempt, cancelled: true)
            for task in await session.allTasks where Self.key(task)?.attempt == record.attempt { task.cancel() }
            return try await publish()
        }.value
    }

    /// Called through NativeQueueController's local-file release barrier.
    public func remove(episodeID: Int) async throws -> [DownloadRecord] {
        try await recovery.value
        return try await work.enqueue { [self] in
            try await storage.remove(episodeID: episodeID)
            return try await publish()
        }.value
    }

    public func invalidate() { session.invalidateAndCancel() }

    private static func key(_ task: URLSessionTask) -> (id: Int, attempt: String, resumed: Bool)? {
        let parts = task.taskDescription?.split(separator: ":") ?? []
        guard parts.count == 2 || (parts.count == 3 && parts[2] == "r"), let id = Int(parts[0]), id > 0,
              let uuid = UUID(uuidString: String(parts[1])), uuid.uuidString == parts[1] else { return nil }
        return (id, String(parts[1]), parts.count == 3)
    }

    @discardableResult private func publish() async throws -> [DownloadRecord] {
        let snapshot = try await storage.snapshot(); changed(snapshot); return snapshot.downloads
    }

    private func handle(_ operation: @escaping @Sendable () async throws -> Void) {
        _ = work.enqueue {
            do { try await operation() }
            catch { Self.logger.error("Download event could not be applied; check persisted transfer state") }
        }
    }

    // NSURLSession.h: the temporary file is removed when this delegate method returns.
    public func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard let key = Self.key(downloadTask) else { return }
        let response = downloadTask.response as? HTTPURLResponse
        do {
            _ = try files.stage(temporaryURL: location, episodeID: key.id, attempt: key.attempt)
            handle { [self] in
                do { try await storage.complete(episodeID: key.id, attempt: key.attempt,
                    statusCode: response?.statusCode ?? 0, mimeType: response?.mimeType, resumed: key.resumed) }
                catch { Self.logger.error("Download completion was not published; check persisted transfer state") }
                try await publish()
            }
        } catch {
            handle { [self] in try await storage.fail(attempt: key.attempt); try await publish() }
        }
    }

    public func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                           totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard let key = Self.key(downloadTask) else { return }
        let now = Date()
        guard now.timeIntervalSince(lastProgress[downloadTask.taskIdentifier] ?? .distantPast) >= 1 else { return }
        lastProgress[downloadTask.taskIdentifier] = now
        handle { [self] in
            try await storage.progress(attempt: key.attempt, received: totalBytesWritten,
                                       expected: totalBytesExpectedToWrite > 0 ? totalBytesExpectedToWrite : nil)
            try await publish()
        }
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lastProgress.removeValue(forKey: task.taskIdentifier)
        guard let error, let key = Self.key(task) else { return }
        // NSURLSession.h documents this opaque blob on failed transfers; do not parse or log its contents.
        let resumeData = (error as NSError).userInfo[NSURLSessionDownloadTaskResumeData] as? Data
        handle { [self] in try await storage.fail(attempt: key.attempt, resumeData: resumeData); try await publish() }
    }

    public func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        // The queue barrier includes asynchronous validation/SQLite work started by earlier delegate callbacks.
        handle { [self] in backgroundFinished() }
    }
}
