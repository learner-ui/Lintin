import Foundation

public enum ClipServiceError: Error, Equatable { case busy }

/// Desktop Clip detail (`ClipService.detail`): the card plus this range's source units.
/// Reads never call a model; the summary is attached only by its own owner.
public struct ClipDetail: Codable, Equatable, Sendable {
    public let clip: ClipItem
    public let sentences: [ClipSentence]
    public let source_layer: String
}

/// One deliberate cut produces one verified audio file and one record. Same writer as every service.
public actor ClipService {
    private let database: LibraryDatabase
    private let files: ManagedClipFiles
    private let exporter: any ClipMediaExporting
    private let audioPreparation: (any ClipAudioPreparing)?
    private var creating = Set<String>()

    public init(writer: NativeDatabaseWriter, audioPreparation: (any ClipAudioPreparing)? = nil) throws {
        try self.init(writer: writer, exporter: AVFoundationClipExporter(), audioPreparation: audioPreparation)
    }

    init(writer: NativeDatabaseWriter, exporter: any ClipMediaExporting, audioPreparation: (any ClipAudioPreparing)? = nil) throws {
        database = try LibraryDatabase(url: writer.url, writer: writer)
        files = try ManagedClipFiles(databaseURL: writer.url)
        self.exporter = exporter
        self.audioPreparation = audioPreparation
        try Self.reconcile(database: database, files: files)
    }

    /// A publish intent means no row was committed: remove its files. A remove intent means the row
    /// is gone: finish deleting the file. Unreferenced staging files are removed as well.
    static func reconcile(database: LibraryDatabase, files: ManagedClipFiles) throws {
        let pending = try database.pendingClipOperations()
        for operation in pending {
            try files.remove(operation.id)
            try database.finishClipOperation(clipID: operation.id)
        }
        for id in try files.strayStagingIDs() where !pending.contains(where: { $0.id == id }) {
            try FileManager.default.removeItem(at: try files.staged(id))
        }
    }

    public func list(limit: Int = 500, beforeID: String? = nil, listID: Int? = nil) throws -> [ClipItem] {
        guard (1...500).contains(limit), beforeID.map(ManagedClipFiles.valid) ?? true,
              listID.map({ $0 > 0 }) ?? true else { throw LibraryDatabaseError.invalidInput }
        return try database.clips(limit: limit, listID: listID, beforeID: beforeID)
    }

    public func byIDs(_ ids: [String]) throws -> [ClipItem] {
        guard ids.count <= 500, Set(ids).count == ids.count, ids.allSatisfy(ManagedClipFiles.valid) else {
            throw LibraryDatabaseError.invalidInput
        }
        let found = try database.clips(clipIDs: ids)
        guard found.count == ids.count else { throw ClipError.notFound }
        let byID = Dictionary(uniqueKeysWithValues: found.map { ($0.id, $0) })
        return ids.compactMap { byID[$0] }
    }

    public func episodeClips(episodeID: Int) throws -> [ClipItem] {
        guard episodeID > 0 else { throw LibraryDatabaseError.invalidInput }
        return try database.clips(episodeID: episodeID)
    }

    public func detail(id: String) throws -> ClipDetail {
        try database.clipDetail(id: id)
    }

    /// Managed file for playback or sharing; a record whose file vanished reports it instead of playing the episode.
    public func audioURL(id: String) throws -> URL {
        guard ManagedClipFiles.valid(id) else { throw ClipError.notFound }
        let name = try database.clipFileName(id: id)
        let url = try files.published(id)
        guard url.lastPathComponent == name else { throw ClipError.fileMissing }
        _ = try files.byteCount(url)
        return url
    }

    /// Desktop rules: end after start, at most ten minutes, inside the decodable local source; the
    /// produced file must decode to the requested length. Nothing is recorded unless all of that holds.
    public func create(requestID: String?, episodeID: Int, start: Double, end: Double, title: String) async throws -> ClipItem {
        guard episodeID > 0, start.isFinite, end.isFinite, start >= 0, end > start, end - start <= 600 else {
            throw ClipError.invalidRange
        }
        let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty, title.count <= 200 else { throw LibraryDatabaseError.invalidInput }
        var claim: String?
        if let requestID {
            guard let normalized = UUID(uuidString: requestID)?.uuidString else { throw LibraryDatabaseError.invalidInput }
            if let existing = try database.clip(requestID: normalized) {
                guard existing.episode_id == episodeID, existing.start_seconds == start, existing.end_seconds == end else {
                    throw ClipError.requestConflict
                }
                return existing
            }
            guard creating.insert(normalized).inserted else { throw ClipServiceError.busy }
            claim = normalized
        }
        defer { if let claim { creating.remove(claim) } }

        try Task.checkCancellation()
        if try database.availableLocalAudio(episodeID: episodeID) == nil, let audioPreparation {
            do { try await audioPreparation.prepareClipAudio(episodeID: episodeID) }
            catch is CancellationError { throw CancellationError() }
            catch { throw ClipError.audioUnavailable }
        }
        try Task.checkCancellation()
        guard let local = try database.availableLocalAudio(episodeID: episodeID) else { throw ClipError.audioUnavailable }
        let source = try local.files.playbackURL(episodeID: episodeID, attempt: local.attempt)
        let sourceDuration: Double
        do { sourceDuration = try await exporter.duration(of: source) }
        catch is CancellationError { throw CancellationError() }
        catch { throw ClipError.undecodableSource }
        guard start < sourceDuration, end <= sourceDuration + 0.05 else { throw ClipError.outsideAudio }

        let id = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        let staged = try files.staged(id), published = try files.published(id)
        try database.recordClipOperation(clipID: id, kind: "publish")
        do {
            let cutEnd = min(end, sourceDuration)
            try await exporter.export(source: source, start: start, end: cutEnd, to: staged)
            try Task.checkCancellation()
            let produced = try await exporter.duration(of: staged)
            let expected = cutEnd - start
            // A whole-episode or truncated output is rejected, never published as this Clip.
            guard abs(produced - expected) <= max(0.25, expected * 0.02) else { throw ClipError.exportFailed }
            try FileManager.default.moveItem(at: staged, to: published)
            try database.publishClip(ClipPublication(id: id, episodeID: episodeID, start: start, end: end, title: title,
                fileName: try files.fileName(id), byteCount: try files.byteCount(published), duration: produced,
                requestID: claim, createdAt: LibraryDatabase.clipTimestamp()))
        } catch {
            try? files.remove(id)
            try? database.finishClipOperation(clipID: id)
            if error is CancellationError { throw error }
            throw (error as? ClipError) ?? ClipError.exportFailed
        }
        guard let item = try database.clips(clipID: id).first else { throw ClipError.notFound }
        return item
    }

    /// Managed Clip file as a source for the single native engine; never the full episode.
    public func playbackSource(id: String) throws -> PlaybackSource {
        let detail = try database.clipDetail(id: id)
        return PlaybackSource(episodeID: detail.clip.episode_id, title: detail.clip.title, podcastTitle: detail.clip.episode_title,
                              url: try audioURL(id: id), position: 0, clipID: id,
                              artworkURL: (detail.clip.episode_image_url ?? detail.clip.podcast_image_url).flatMap(URL.init(string:)))
    }

    public func delete(id: String) throws {
        guard ManagedClipFiles.valid(id) else { throw ClipError.notFound }
        _ = try database.beginClipRemoval(id: id)
        try files.remove(id)
        try database.finishClipOperation(clipID: id)
    }

    public func move(id: String, listID: Int) throws -> SavedEpisodeList {
        guard ManagedClipFiles.valid(id), listID > 0 else { throw ClipError.notFound }
        return try database.moveClipToList(clipID: id, listID: listID)
    }

    public func removeFromList(id: String) throws {
        guard ManagedClipFiles.valid(id) else { throw ClipError.notFound }
        try database.removeClipFromList(clipID: id)
    }
}
