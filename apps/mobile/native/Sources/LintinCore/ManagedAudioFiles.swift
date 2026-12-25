import Foundation

/// Only generated episode IDs and UUID attempts are accepted, never a JS path or remote filename.
public struct ManagedAudioFiles: Sendable {
    let root: URL
    public init(root: URL) throws {
        guard root.isFileURL else { throw DownloadError.invalidFile }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        self.root = root.standardizedFileURL.resolvingSymlinksInPath()
    }

    public func location(episodeID: Int, attempt: String, staging: Bool = false) throws -> URL {
        try checkedLocation(episodeID: episodeID, attempt: attempt, suffix: staging ? "partial" : "audio")
    }

    func checkedLocation(episodeID: Int, attempt: String, suffix: String) throws -> URL {
        guard episodeID > 0, let uuid = UUID(uuidString: attempt), uuid.uuidString == attempt else { throw DownloadError.invalidFile }
        let directory = root.appendingPathComponent(String(episodeID), isDirectory: true)
        let file = directory.appendingPathComponent(attempt + "." + suffix)
        guard directory.resolvingSymlinksInPath().standardizedFileURL.path == directory.path,
              file.resolvingSymlinksInPath().standardizedFileURL.path == file.path else { throw DownloadError.invalidFile }
        return file
    }

    /// Called synchronously before URLSession's download delegate returns; its temporary URL then expires.
    public func stage(temporaryURL: URL, episodeID: Int, attempt: String) throws -> URL {
        let destination = try location(episodeID: episodeID, attempt: attempt, staging: true)
        try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        try FileManager.default.moveItem(at: temporaryURL, to: destination)
        return destination
    }

    public func byteCount(episodeID: Int, attempt: String, staging: Bool = false) throws -> Int64 {
        let url = try location(episodeID: episodeID, attempt: attempt, staging: staging)
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey, .isSymbolicLinkKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true, let size = values.fileSize, size > 0 else {
            throw DownloadError.invalidFile
        }
        return Int64(size)
    }

    public func promote(episodeID: Int, attempt: String) throws {
        let source = try location(episodeID: episodeID, attempt: attempt, staging: true)
        let target = try location(episodeID: episodeID, attempt: attempt)
        try FileManager.default.moveItem(at: source, to: target)
    }

    public func remove(episodeID: Int, attempt: String) throws {
        for suffix in ["partial", "audio", "resume"] + AudioContainer.suffixes.map({ "playback." + $0 }) {
            let url = try checkedLocation(episodeID: episodeID, attempt: attempt, suffix: suffix)
            if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
        }
    }

    /// A hard link gives AVFoundation a recognized extension without copying the downloaded bytes.
    public func playbackURL(episodeID: Int, attempt: String) throws -> URL {
        let original = try location(episodeID: episodeID, attempt: attempt)
        _ = try byteCount(episodeID: episodeID, attempt: attempt)
        let suffix = try AudioContainer.suffix(of: original)
        let link = try checkedLocation(episodeID: episodeID, attempt: attempt, suffix: "playback." + suffix)
        if !FileManager.default.fileExists(atPath: link.path) { try FileManager.default.linkItem(at: original, to: link) }
        let sourceAttributes = try FileManager.default.attributesOfItem(atPath: original.path)
        let linkAttributes = try FileManager.default.attributesOfItem(atPath: link.path)
        guard sourceAttributes[.systemFileNumber] as? NSNumber == linkAttributes[.systemFileNumber] as? NSNumber,
              sourceAttributes[.systemNumber] as? NSNumber == linkAttributes[.systemNumber] as? NSNumber else { throw DownloadError.invalidFile }
        return link
    }

    public func removeStaging(episodeID: Int, attempt: String) throws {
        let url = try location(episodeID: episodeID, attempt: attempt, staging: true)
        if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
    }
}
