import AVFoundation
import Foundation

/// Managed Clip audio. Only generated 32-hex identities map to files; JS never supplies a path.
struct ManagedClipFiles: Sendable {
    let root: URL
    let staging: URL

    init(databaseURL: URL) throws {
        let base = databaseURL.deletingLastPathComponent()
        root = base.appendingPathComponent("clips", isDirectory: true).standardizedFileURL
        staging = base.appendingPathComponent("pending", isDirectory: true)
            .appendingPathComponent("clips", isDirectory: true).standardizedFileURL
        for directory in [root, staging] { try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true) }
    }

    static func valid(_ id: String) -> Bool {
        id.utf8.count == 32 && id.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    func fileName(_ id: String) throws -> String {
        guard Self.valid(id) else { throw ClipError.notFound }
        return id + ".m4a"
    }

    func published(_ id: String) throws -> URL { root.appendingPathComponent(try fileName(id)) }
    func staged(_ id: String) throws -> URL { staging.appendingPathComponent(try fileName(id)) }

    func byteCount(_ url: URL) throws -> Int {
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey, .isSymbolicLinkKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true, let size = values.fileSize, size > 0 else {
            throw ClipError.fileMissing
        }
        return size
    }

    func remove(_ id: String) throws {
        for url in [try published(id), try staged(id)] where FileManager.default.fileExists(atPath: url.path) {
            try FileManager.default.removeItem(at: url)
        }
    }

    /// Staging files without an intent are left by nothing legitimate; remove them at launch.
    func strayStagingIDs() throws -> [String] {
        try FileManager.default.contentsOfDirectory(atPath: staging.path).compactMap { name in
            guard name.hasSuffix(".m4a") else { return nil }
            let id = String(name.dropLast(4))
            return Self.valid(id) ? id : nil
        }
    }
}

/// Media boundary for Clip creation; tests may inject a controlled implementation.
protocol ClipMediaExporting: Sendable {
    /// Decodable audio duration, or an error when the file is not a playable audio asset.
    func duration(of url: URL) async throws -> Double
    /// Re-encodes exactly [start, end) of `source` into an M4A at `destination`.
    func export(source: URL, start: Double, end: Double, to destination: URL) async throws
}

/// AVFoundation replaces the desktop FFmpeg cut (plan §16.2); no transcoding binaries are bundled.
struct AVFoundationClipExporter: ClipMediaExporting {
    func duration(of url: URL) async throws -> Double {
        let asset = AVURLAsset(url: url)
        let (duration, tracks, playable) = try await asset.load(.duration, .tracks, .isPlayable)
        guard playable, tracks.contains(where: { $0.mediaType == .audio }) else { throw ClipError.undecodableSource }
        let seconds = duration.seconds
        guard seconds.isFinite, seconds > 0 else { throw ClipError.undecodableSource }
        return seconds
    }

    func export(source: URL, start: Double, end: Double, to destination: URL) async throws {
        let asset = AVURLAsset(url: source)
        guard let session = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetAppleM4A) else {
            throw ClipError.exportFailed
        }
        session.timeRange = CMTimeRange(start: CMTime(seconds: start, preferredTimescale: 1_000),
                                        end: CMTime(seconds: end, preferredTimescale: 1_000))
        if FileManager.default.fileExists(atPath: destination.path) { try FileManager.default.removeItem(at: destination) }
        if #available(iOS 18, macOS 15, *) {
            // Structured cancellation: cancelling the task cancels the export.
            try await session.export(to: destination, as: .m4a)
        } else {
            session.outputURL = destination
            session.outputFileType = .m4a
            await withTaskCancellationHandler { await session.export() } onCancel: { session.cancelExport() }
            try Task.checkCancellation()
            guard session.status == .completed else { throw ClipError.exportFailed }
        }
    }
}
