import AVFoundation
import AudioToolbox
import Foundation

public protocol DownloadMediaValidating: Sendable {
    func validate(_ url: URL) async throws
}

public struct AudioDownloadValidator: DownloadMediaValidating {
    public init() {}
    public func validate(_ url: URL) async throws {
        let suffix = try AudioContainer.suffix(of: url)
        let probe = url.deletingLastPathComponent().appendingPathComponent(UUID().uuidString + ".probe." + suffix)
        try FileManager.default.linkItem(at: url, to: probe)
        defer { try? FileManager.default.removeItem(at: probe) } // Temporary validation link; never a persisted download.
        let asset = AVURLAsset(url: probe)
        let duration = try await asset.load(.duration).seconds
        let tracks = try await asset.loadTracks(withMediaType: .audio)
        guard duration.isFinite, duration > 0, let track = tracks.first else { throw DownloadError.invalidFile }
        let reader = try AVAssetReader(asset: asset)
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: [AVFormatIDKey: kAudioFormatLinearPCM])
        guard reader.canAdd(output) else { throw DownloadError.invalidFile }
        reader.add(output)
        defer { reader.cancelReading() }
        guard reader.startReading(), let sample = output.copyNextSampleBuffer(), CMSampleBufferGetNumSamples(sample) > 0 else {
            throw DownloadError.invalidFile
        }
    }
}

/// Serializes disk/DB commits. Network tasks and their delegate live outside this actor.
public actor DownloadStorage {
    private let database: LibraryDatabase
    private let files: ManagedAudioFiles
    private let validator: any DownloadMediaValidating

    public init(databaseURL: URL, audioRoot: URL, writer: NativeDatabaseWriter? = nil, validator: any DownloadMediaValidating = AudioDownloadValidator()) throws {
        database = try LibraryDatabase(url: databaseURL, writer: writer)
        files = try ManagedAudioFiles(root: audioRoot)
        self.validator = validator
    }

    public func records() throws -> [DownloadRecord] { try database.downloads() }
    public func snapshot() throws -> DownloadSnapshot {
        for record in try database.downloads() where record.state == "DOWNLOADED" {
            if (try? files.byteCount(episodeID: record.episodeID, attempt: record.attempt)) != record.receivedBytes {
                try database.markDownloadMissing(attempt: record.attempt)
            }
        }
        return try database.downloadSnapshot()
    }
    public func begin(episodeID: Int) throws -> DownloadRequest {
        try recoverRemovals()
        let previous = try database.download(episodeID: episodeID)
        let source = try database.playbackSource(episodeID: episodeID, preferLocal: false)
        let savedURL = try database.query("SELECT source_url FROM downloads WHERE episode_id=?", [String(episodeID)]).first?[0]
        let resume: Data?
        if let previous, previous.state == "FAILED", savedURL == source.url.absoluteString {
            resume = try files.resumeData(episodeID: episodeID, attempt: previous.attempt)
        } else { resume = nil }
        let request = try database.reserveDownload(episodeID: episodeID)
        do { if let previous { try files.remove(episodeID: episodeID, attempt: previous.attempt) } }
        catch {
            try database.transitionDownload(attempt: request.attempt, state: "FAILED", error: "CLEANUP_FAILED")
            throw error
        }
        return DownloadRequest(episodeID: episodeID, attempt: request.attempt, url: request.url, resumeData: resume)
    }
    public func progress(attempt: String, received: Int64, expected: Int64?) throws {
        try database.updateDownloadProgress(attempt: attempt, received: received, expected: expected)
    }

    /// The caller must release the native player's local item before entering this operation.
    public func remove(episodeID: Int) throws {
        guard let intent = try database.prepareDownloadRemoval(episodeID: episodeID) else { return }
        try finishRemoval(intent)
    }

    private func finishRemoval(_ intent: DownloadRemoval) throws {
        try files.remove(episodeID: intent.episodeID, attempt: intent.attempt)
        try database.finishDownloadRemoval(intent)
    }

    private func recoverRemovals() throws {
        for intent in try database.pendingDownloadRemovals() { try finishRemoval(intent) }
    }

    public func complete(episodeID: Int, attempt: String, statusCode: Int, mimeType: String?, resumed: Bool = false) async throws {
        if let record = try database.downloads().first(where: { $0.attempt == attempt }),
           record.episodeID == episodeID, record.state == "DOWNLOADED" {
            try files.removeStaging(episodeID: episodeID, attempt: attempt); return
        }
        if let pending = try database.downloadPublications().first(where: { $0.attempt == attempt && $0.episodeID == episodeID }) {
            try await recoverPublication(pending)
            return
        }
        do {
            try requireActive(episodeID: episodeID, attempt: attempt)
            guard statusCode == 200 || (resumed && statusCode == 206), let mimeType,
                  mimeType.hasPrefix("audio/") || ["application/octet-stream", "video/mp4", "application/mp4"].contains(mimeType) else {
                throw DownloadError.invalidResponse
            }
            let size = try files.byteCount(episodeID: episodeID, attempt: attempt, staging: true)
            try await validator.validate(files.location(episodeID: episodeID, attempt: attempt, staging: true))
            // Cancellation or a new attempt may have happened while AVFoundation was inspecting the file.
            try requireActive(episodeID: episodeID, attempt: attempt)
            try database.prepareDownloadPublication(episodeID: episodeID, attempt: attempt, bytes: size)
            try files.promote(episodeID: episodeID, attempt: attempt)
            try database.finishDownloadPublication(.init(episodeID: episodeID, attempt: attempt, bytes: size))
        } catch {
            // A validated checkpoint means disk/SQL publication failed, not that the media is invalid.
            // Keep both intent and files for a duplicate completion or next-launch reconciliation.
            if try database.downloadPublications().contains(where: { $0.attempt == attempt }) { throw error }
            // A stale callback must never remove the current attempt's files or overwrite its record.
            if let record = try database.downloads().first(where: { $0.attempt == attempt && $0.episodeID == episodeID }) {
                if record.state == "DOWNLOADED" {
                    try files.removeStaging(episodeID: episodeID, attempt: attempt); return
                }
                if record.state == "DOWNLOADING" {
                    try database.transitionDownload(attempt: attempt, state: "FAILED", error: "INVALID_DOWNLOAD")
                }
            }
            try files.remove(episodeID: episodeID, attempt: attempt)
            throw error
        }
    }

    public func fail(attempt: String, cancelled: Bool = false, resumeData: Data? = nil) throws {
        guard let record = try database.downloads().first(where: { $0.attempt == attempt }), record.state == "DOWNLOADING" else { return }
        // A late transport error cannot discard a fully received, validated publication.
        if !cancelled, try database.downloadPublications().contains(where: { $0.attempt == attempt }) { return }
        try database.transaction {
            try database.transitionDownload(attempt: attempt, state: cancelled ? "STREAM_ONLY" : "FAILED",
                                            error: cancelled ? nil : "TRANSFER_FAILED")
            try database.clearDownloadPublication(attempt: attempt)
        }
        try files.remove(episodeID: record.episodeID, attempt: attempt)
        if !cancelled, let resumeData { try files.saveResumeData(resumeData, episodeID: record.episodeID, attempt: attempt) }
    }

    /// Call only after URLSession has returned its authoritative task inventory.
    public func reconcile(liveAttempts: Set<String>) async throws {
        try recoverRemovals()
        for publication in try database.downloadPublications() { try await recoverPublication(publication) }
        for record in try database.downloads() {
            if record.state == "DOWNLOADED" {
                if (try? files.byteCount(episodeID: record.episodeID, attempt: record.attempt)) == nil {
                    try database.markDownloadMissing(attempt: record.attempt)
                }
            } else if record.state == "DOWNLOADING" && !liveAttempts.contains(record.attempt) {
                // Covers termination between rename and DB commit. Re-validate before adopting.
                if (try? files.byteCount(episodeID: record.episodeID, attempt: record.attempt)) != nil {
                    do {
                        try await validator.validate(files.location(episodeID: record.episodeID, attempt: record.attempt))
                        try requireActive(episodeID: record.episodeID, attempt: record.attempt)
                        let size = try files.byteCount(episodeID: record.episodeID, attempt: record.attempt)
                        try database.prepareDownloadPublication(episodeID: record.episodeID, attempt: record.attempt, bytes: size)
                        try database.finishDownloadPublication(.init(episodeID: record.episodeID, attempt: record.attempt, bytes: size))
                    } catch {
                        if try database.downloadPublications().contains(where: { $0.attempt == record.attempt }) { throw error }
                        try fail(attempt: record.attempt)
                    }
                } else { try fail(attempt: record.attempt) }
            }
        }
        _ = try files.cleanOrphans(records: database.downloads())
    }

    private func requireActive(episodeID: Int, attempt: String) throws {
        guard let record = try database.downloads().first(where: { $0.episodeID == episodeID && $0.attempt == attempt }),
              record.state == "DOWNLOADING" else { throw DownloadError.staleAttempt }
    }

    private func recoverPublication(_ publication: DownloadPublication) async throws {
        let id = publication.episodeID, attempt = publication.attempt
        guard let record = try database.download(episodeID: id), record.attempt == attempt, record.state == "DOWNLOADING" else {
            // No longer publishable: clean only this old attempt, never a newer download.
            if try database.download(episodeID: id)?.attempt != attempt {
                try files.remove(episodeID: id, attempt: attempt)
            }
            try database.clearDownloadPublication(attempt: attempt)
            return
        }
        let finalExists = FileManager.default.fileExists(atPath: try files.location(episodeID: id, attempt: attempt).path)
        let staged = !finalExists
        do {
            guard try files.byteCount(episodeID: id, attempt: attempt, staging: staged) == publication.bytes else { throw DownloadError.invalidFile }
            try await validator.validate(files.location(episodeID: id, attempt: attempt, staging: staged))
        } catch {
            // Corrupt/missing media becomes a retryable failure, not an endless startup checkpoint.
            try requireActive(episodeID: id, attempt: attempt)
            try files.remove(episodeID: id, attempt: attempt)
            try database.transaction {
                try database.transitionDownload(attempt: attempt, state: "FAILED", error: "INVALID_DOWNLOAD")
                try database.clearDownloadPublication(attempt: attempt)
            }
            return
        }
        try requireActive(episodeID: id, attempt: attempt)
        if staged { try files.promote(episodeID: id, attempt: attempt) }
        try database.finishDownloadPublication(publication)
    }
}
