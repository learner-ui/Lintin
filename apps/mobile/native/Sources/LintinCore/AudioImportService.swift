import Foundation

/// One app-owned importer. The system picker supplies a scoped URL; JS never supplies filesystem paths.
public actor AudioImportService {
    private let database: LibraryDatabase
    private let files: ManagedAudioFiles
    private let validator: any DownloadMediaValidating
    private var importing = false
    private var draft: AudioImportDraft?

    /// Selection copies into a managed staging file, but creates no episode and starts no processing.
    /// Keep the previous draft if replacement fails. A restart removes unpublished .incoming files.
    public func prepareAudio(from source: URL) throws -> AudioImportDraft {
        guard !importing else { throw DownloadError.inUse }
        guard source.isFileURL, ["mp3", "m4a", "mp4", "wav", "aac", "flac", "ogg"].contains(source.pathExtension.lowercased()) else {
            throw DownloadError.invalidFile
        }
        let values = try source.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true,
              let bytes = values.fileSize, bytes > 0, bytes <= 500 * 1024 * 1024 else { throw DownloadError.invalidFile }
        let next = AudioImportDraft(token: UUID().uuidString, name: source.lastPathComponent, bytes: Int64(bytes))
        let target = draftURL(next.token)
        do {
            try Task.checkCancellation()
            try FileManager.default.copyItem(at: source, to: target)
            try Task.checkCancellation()
            guard try target.resourceValues(forKeys: [.fileSizeKey]).fileSize == bytes else { throw DownloadError.invalidFile }
            if let previous = draft { try discardAudio(token: previous.token, cancelPendingSave: true) }
            draft = next
            return next
        } catch {
            if FileManager.default.fileExists(atPath: target.path) { try FileManager.default.removeItem(at: target) }
            throw error
        }
    }

    public func discardAudio(token: String, cancelPendingSave: Bool = false) throws {
        guard !importing else { throw DownloadError.inUse }
        if cancelPendingSave, try database.audioImportPublications().contains(where: { $0.attempt == token }) {
            // Cancel publication before cleanup so a crash cannot resurrect an explicitly discarded import.
            try database.clearAudioImportPublication(attempt: token)
            try FileManager.default.removeItem(at: publicationURL(token))
        }
        guard draft?.token == token else { return }
        try FileManager.default.removeItem(at: draftURL(token))
        draft = nil
    }

    /// The receipt is the durable idempotency key. A lost bridge reply can be retried without copying again.
    public func commitAudio(token: String, metadata: AudioImportMetadata) async throws -> Int {
        guard let uuid = UUID(uuidString: token), uuid.uuidString == token else { throw LibraryDatabaseError.invalidInput }
        if let committed = try database.importedEpisode(attempt: token) { return committed }
        if let pending = try database.audioImportPublications().first(where: { $0.attempt == token }) {
            let id = try await recoverPublication(pending)
            try discardAudio(token: token)
            return id
        }
        guard draft?.token == token else { throw LibraryDatabaseError.invalidInput }
        let id = try await publishAudio(from: draftURL(token), title: metadata.title, attempt: token, metadata: metadata)
        try discardAudio(token: token)
        return id
    }

    private func draftURL(_ token: String) -> URL { files.root.appendingPathComponent(".incoming." + token) }

    private func publicationURL(_ token: String) throws -> URL {
        try Self.publicationURL(token, files: files)
    }

    private static func publicationURL(_ token: String, files: ManagedAudioFiles) throws -> URL {
        guard UUID(uuidString: token)?.uuidString == token else { throw LibraryDatabaseError.invalidInput }
        let url = files.root.appendingPathComponent(".publication." + token)
        guard url.resolvingSymlinksInPath().standardizedFileURL.path == url.path else { throw DownloadError.invalidFile }
        return url
    }

    /// Startup recovery retries only explicitly accepted saves. Invalid files remain unpublished for diagnosis.
    /// A failed record must not prevent independent valid records from being recovered.
    public func recoverPublications() async throws {
        var failure: Error?
        for pending in try database.audioImportPublications() {
            do { _ = try await recoverPublication(pending) }
            catch { failure = error }
        }
        if let failure { throw failure }
    }

    /// The runtime awaits this once before exposing the library. Failed intents stay unreadable
    /// and retryable, but cannot prevent independent removals or accepted saves from recovering.
    public func recoverStorage() async throws {
        guard !importing else { throw DownloadError.inUse }
        var failure: Error?
        for intent in try database.pendingImportedAudioRemovals() {
            do { try Self.finishRemoval(intent, database: database, files: files) }
            catch { failure = error }
        }
        do { try await recoverPublications() }
        catch { failure = error }
        if let failure { throw failure }
    }

    /// Preflight is read-only so rejecting an RSS ID does not stop its unrelated playback.
    public func audioState(episodeID: Int) throws -> ImportedAudioState {
        try database.importedAudioState(episodeID: episodeID)
    }

    public func removalAttempt(episodeID: Int) throws -> String {
        try database.importedAudioRemovalAttempt(episodeID: episodeID)
    }

    /// Caller must explicitly confirm unique-source deletion and release the native local player first.
    public func removeAudio(episodeID: Int, expectedAttempt: String) throws {
        guard !importing else { throw DownloadError.inUse }
        guard let intent = try database.prepareImportedAudioRemoval(episodeID: episodeID, expectedAttempt: expectedAttempt) else { return }
        try Self.finishRemoval(intent, database: database, files: files)
    }

    private static func finishRemoval(_ intent: ImportedAudioRemoval, database: LibraryDatabase, files: ManagedAudioFiles) throws {
        try files.remove(episodeID: intent.episodeID, attempt: intent.attempt)
        // Accepted-save and picker copies belong to the same local audio deletion scope.
        for prefix in [".publication.", ".incoming."] {
            let url = files.root.appendingPathComponent(prefix + intent.attempt)
            guard url.resolvingSymlinksInPath().standardizedFileURL.path == url.path else { throw DownloadError.invalidFile }
            if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
        }
        try database.finishImportedAudioRemoval(intent)
    }

    private func recoverPublication(_ pending: AudioImportPublication) async throws -> Int {
        guard !importing else { throw DownloadError.inUse }
        importing = true
        defer { importing = false }
        let source = try publicationURL(pending.attempt)
        let values = try source.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey, .isSymbolicLinkKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true,
              values.fileSize.map(Int64.init) == pending.bytes else { throw DownloadError.invalidFile }
        try await validator.validate(source)
        try Task.checkCancellation()
        return try commitPublication(pending)
    }

    public init(databaseURL: URL, writer: NativeDatabaseWriter? = nil, validator: any DownloadMediaValidating = AudioDownloadValidator()) throws {
        database = try LibraryDatabase(url: databaseURL, writer: writer)
        files = try ManagedAudioFiles(root: database.importedAudioRoot)
        self.validator = validator
        try Self.recoverOrphans(database: database, files: files)
    }

    /// Copy, decode, then publish file and metadata. Never move or delete the user's original file.
    public func importAudio(from source: URL, title: String) async throws -> Int {
        try await publishAudio(from: source, title: title, attempt: UUID().uuidString, metadata: nil)
    }

    private func publishAudio(from source: URL, title: String, attempt: String, metadata: AudioImportMetadata?) async throws -> Int {
        guard !importing else { throw DownloadError.inUse }
        guard source.isFileURL else { throw DownloadError.invalidFile }
        let attributes = try source.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard attributes.isRegularFile == true, attributes.isSymbolicLink != true,
              let size = attributes.fileSize, size > 0, size <= 2_147_483_648 else { throw DownloadError.invalidFile }
        importing = true
        defer { importing = false }
        // Keep this managed copy until both file publication and metadata have committed.
        let incoming = try publicationURL(attempt)
        var recorded = false
        do {
            try Task.checkCancellation()
            try FileManager.default.copyItem(at: source, to: incoming)
            try await validator.validate(incoming)
            try Task.checkCancellation()
            let copiedSize = try incoming.resourceValues(forKeys: [.fileSizeKey]).fileSize
            guard copiedSize == size else { throw DownloadError.invalidFile }
            let publication = AudioImportPublication(attempt: attempt, title: title, bytes: Int64(size), metadata: metadata)
            try database.prepareAudioImportPublication(publication)
            recorded = true
            return try commitPublication(publication)
        } catch {
            if !recorded, FileManager.default.fileExists(atPath: incoming.path) { try FileManager.default.removeItem(at: incoming) }
            throw error
        }
    }

    private func commitPublication(_ publication: AudioImportPublication) throws -> Int {
        let source = try publicationURL(publication.attempt)
        var episodeID: Int?
        do {
            try database.transaction {
                let id = try database.insertImportedAudio(title: publication.title, attempt: publication.attempt,
                    bytes: publication.bytes, metadata: publication.metadata)
                episodeID = id
                // An interrupted transaction can leave this generated path; the durable source stays intact.
                try files.remove(episodeID: id, attempt: publication.attempt)
                let staging = try files.location(episodeID: id, attempt: publication.attempt, staging: true)
                try FileManager.default.createDirectory(at: staging.deletingLastPathComponent(), withIntermediateDirectories: true)
                try FileManager.default.linkItem(at: source, to: staging)
                try files.promote(episodeID: id, attempt: publication.attempt)
                try database.clearAudioImportPublication(attempt: publication.attempt)
            }
        } catch {
            if let episodeID { try files.remove(episodeID: episodeID, attempt: publication.attempt) }
            throw error
        }
        try FileManager.default.removeItem(at: source)
        return episodeID!
    }

    /// Called only during app-owned importer initialization, before any import can start.
    /// A crash before DB commit leaves generated files; retain every committed record, even if missing.
    private static func recoverOrphans(database: LibraryDatabase, files: ManagedAudioFiles) throws {
        // Pending deletion paths belong to recoverStorage, not orphan cleanup. A failed file
        // operation must not make importer construction block unrelated library access.
        let rows = try database.query("SELECT episode_id,attempt FROM imported_audio i WHERE NOT EXISTS(SELECT 1 FROM imported_audio_removals r WHERE r.attempt=i.attempt AND r.completed=1)")
        let publications = Set(try database.audioImportPublications().map(\.attempt))
        let retained = Set(rows.compactMap { row -> String? in
            guard let id = row[0], let attempt = row[1] else { return nil }; return id + "/" + attempt
        })
        for child in try FileManager.default.contentsOfDirectory(at: files.root, includingPropertiesForKeys: [.isSymbolicLinkKey, .isDirectoryKey]) {
            let values = try child.resourceValues(forKeys: [.isSymbolicLinkKey, .isDirectoryKey])
            guard values.isSymbolicLink != true else { continue }
            if child.lastPathComponent.hasPrefix(".publication.") {
                let token = String(child.lastPathComponent.dropFirst(13))
                if UUID(uuidString: token)?.uuidString == token, !publications.contains(token) {
                    try FileManager.default.removeItem(at: Self.publicationURL(token, files: files))
                }
            } else if child.lastPathComponent.hasPrefix(".incoming."),
               UUID(uuidString: String(child.lastPathComponent.dropFirst(10))) != nil {
                try FileManager.default.removeItem(at: child)
            } else if values.isDirectory == true, let id = Int(child.lastPathComponent), id > 0 {
                for file in try FileManager.default.contentsOfDirectory(at: child, includingPropertiesForKeys: nil) {
                    let attempt = String(file.lastPathComponent.prefix(36))
                    guard let uuid = UUID(uuidString: attempt), uuid.uuidString == attempt,
                          !retained.contains("\(id)/\(attempt)"),
                          ["partial", "audio"].contains(file.pathExtension) else { continue }
                    try files.remove(episodeID: id, attempt: attempt)
                }
            }
        }
    }
}
