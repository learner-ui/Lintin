import Foundation

/// What an ASR submission sends (desktop `ASRTranscriptionRequest`): the enclosure URL when the episode has one,
/// otherwise the imported file itself (ElevenLabs `file`, AssemblyAI `/upload`). The file is resolved by the service
/// from the database snapshot, never from a JS path.
enum ASRAudioInput: Sendable, Equatable {
    case remote(String)
    case file(ASRAudioFile)
}

struct ASRAudioFile: Sendable, Equatable {
    let url: URL
    let bytes: Int64
    /// Desktop sends the file name and a guessed MIME type; the device names the container it detected.
    let fileName: String
    let mimeType: String

    static let mimeTypes = ["mp3": "audio/mpeg", "m4a": "audio/mp4", "mp4": "audio/mp4", "wav": "audio/wav", "aiff": "audio/aiff",
                            "caf": "audio/x-caf", "aac": "audio/aac", "flac": "audio/flac"]
}

extension ASRTask {
    /// `asr_tasks.source_url` for an imported episode: the managed import attempt, not a filesystem path.
    static let importedSourcePrefix = "lintin-imported-audio:"
    var importedAttempt: String? {
        guard sourceURL.hasPrefix(Self.importedSourcePrefix) else { return nil }
        let attempt = String(sourceURL.dropFirst(Self.importedSourcePrefix.count))
        return UUID(uuidString: attempt)?.uuidString == attempt ? attempt : nil
    }
}

extension LibraryDatabase {
    /// The source snapshot taken at reservation: the enclosure if valid, else the currently available imported file.
    /// YouTube keeps its stable watch URL; the confirmed worker extracts audio on-device before either provider uploads it.
    func asrSourceSnapshot(episodeID: Int, provider: ProviderKind) throws -> String {
        let stored = try query("SELECT audio_url FROM episodes WHERE id=?", [String(episodeID)]).first?[0] ?? nil
        if let stored, YouTubeMedia.videoID(fromStored: stored) != nil {
            return stored
        }
        // A local download does not change the authoritative enclosure snapshot.
        if let remote = try? playbackSource(episodeID: episodeID, preferLocal: false) { return remote.url.absoluteString }
        guard let imported = try availableImportedAudio(episodeID: episodeID) else { throw LibraryDatabaseError.invalidInput }
        return ASRTask.importedSourcePrefix + imported.attempt
    }

    /// Resolve right before submission: the import must still be the same, unremoved, intact managed file.
    func asrAudioInput(for task: ASRTask) throws -> ASRAudioInput {
        guard task.sourceURL.hasPrefix(ASRTask.importedSourcePrefix) else {
            try Self.validateRemoteURL(task.sourceURL)
            return .remote(task.sourceURL)
        }
        guard let attempt = task.importedAttempt, let current = try availableImportedAudio(episodeID: task.episodeID),
              current.attempt == attempt else { throw LibraryDatabaseError.invalidInput }
        let url = try current.files.location(episodeID: task.episodeID, attempt: attempt)
        let bytes = try current.files.byteCount(episodeID: task.episodeID, attempt: attempt)
        let suffix = try? AudioContainer.suffix(of: url)
        return .file(ASRAudioFile(url: url, bytes: bytes, fileName: "audio." + (suffix ?? "bin"),
                                  mimeType: suffix.flatMap { ASRAudioFile.mimeTypes[$0] } ?? "application/octet-stream"))
    }
}

/// A multipart body streamed from a temporary file: fields, then the audio copied in bounded chunks, never loaded whole.
struct ASRMultipartFile {
    let url: URL
    let length: Int64

    static func write(boundary: String, fields: [(String, String)], file: ASRAudioFile, directory: URL = FileManager.default.temporaryDirectory) throws -> ASRMultipartFile {
        let url = directory.appendingPathComponent("lintin-asr-\(UUID().uuidString).multipart")
        guard FileManager.default.createFile(atPath: url.path, contents: nil) else { throw ProviderTransportError.unavailable }
        do {
            let output = try FileHandle(forWritingTo: url)
            defer { try? output.close() }
            var head = ""
            for (name, value) in fields { head += "--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n" }
            head += "--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(file.fileName)\"\r\nContent-Type: \(file.mimeType)\r\n\r\n"
            try output.write(contentsOf: Data(head.utf8))
            let input = try FileHandle(forReadingFrom: file.url)
            defer { try? input.close() }
            var copied: Int64 = 0
            while let chunk = try input.read(upToCount: 1 << 20), !chunk.isEmpty {
                try Task.checkCancellation()
                try output.write(contentsOf: chunk); copied += Int64(chunk.count)
            }
            // The managed file changed underneath: never send a truncated or grown recording.
            guard copied == file.bytes else { throw LibraryDatabaseError.invalidInput }
            try output.write(contentsOf: Data("\r\n--\(boundary)--\r\n".utf8))
            try output.synchronize()
            let length = try output.offset()
            return ASRMultipartFile(url: url, length: Int64(length))
        } catch {
            try? FileManager.default.removeItem(at: url)
            throw error
        }
    }

    func remove() { try? FileManager.default.removeItem(at: url) }
}
