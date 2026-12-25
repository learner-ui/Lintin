import Foundation
import AVFoundation
import YouTubeKit

struct PreparedASRAudio: Sendable {
    let input: ASRAudioInput
    var temporaryFile: URL? = nil
    func remove() { if let temporaryFile { try? FileManager.default.removeItem(at: temporaryFile) } }
}

enum ASRMediaError: Error { case extractionFailed, invalidAudio, tooLarge }

protocol ASRMediaPreparing: Sendable {
    func prepare(_ input: ASRAudioInput) async throws -> PreparedASRAudio
}

/// Runs only for a confirmed ASR task. Extraction stays on this device; no remote
/// extraction server, Mac dependency, browser cookies or ASR credential is involved.
struct NativeASRMediaPreparation: ASRMediaPreparing {
    static let maximumBytes = 512 * 1024 * 1024

    func prepare(_ input: ASRAudioInput) async throws -> PreparedASRAudio {
        guard case .remote(let source) = input, let id = YouTubeMedia.videoID(fromStored: source) else {
            return PreparedASRAudio(input: input)
        }
        let url: URL
        do {
            let streams = try await YouTube(videoID: id, methods: [.local]).streams
            guard let stream = streams.filterAudioOnly().filter({ $0.fileExtension == .m4a }).lowestAudioBitrateStream() else {
                throw ASRMediaError.extractionFailed
            }
            url = stream.url
        } catch is CancellationError { throw CancellationError() }
        catch { throw ASRMediaError.extractionFailed }
        try Task.checkCancellation()
        return try await download(url)
    }

    func download(_ url: URL) async throws -> PreparedASRAudio {
        let started = ProcessInfo.processInfo.systemUptime
        ProcessingTrace.record(.mediaDownloadStarted)
        guard url.scheme == "https" else { throw ASRMediaError.invalidAudio }
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil; config.urlCredentialStorage = nil
        config.timeoutIntervalForRequest = 45
        config.timeoutIntervalForResource = 90
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("lintin-asr-youtube-\(UUID().uuidString).m4a")
        guard FileManager.default.createFile(atPath: file.path, contents: nil) else { throw ASRMediaError.invalidAudio }
        var count = 0
        var lastStatus: Int?
        do {
            let output = try FileHandle(forWritingTo: file)
            defer { try? output.close() }
            var total: Int?
            // YouTube media can throttle an unbounded transfer. Request bounded byte ranges,
            // verify each offset/length and never publish a truncated container.
            repeat {
                try Task.checkCancellation()
                let start = count
                var request = URLRequest(url: url)
                request.setValue("bytes=\(start)-\(start + 1_048_575)", forHTTPHeaderField: "Range")
                let (bytes, response) = try await session.bytes(for: request)
                defer { bytes.task.cancel() }
                lastStatus = (response as? HTTPURLResponse)?.statusCode
                guard let response = response as? HTTPURLResponse, [200,206].contains(response.statusCode),
                      response.url?.scheme == "https" else { throw ASRMediaError.invalidAudio }
                let range = try Self.contentRange(response.value(forHTTPHeaderField: "Content-Range"), start: start, status: response.statusCode)
                if let range {
                    guard total == nil || total == range.total else { throw ASRMediaError.invalidAudio }
                    total = range.total
                } else if start != 0 { throw ASRMediaError.invalidAudio }
                guard (total ?? Int(response.expectedContentLength)) <= Self.maximumBytes else { throw ASRMediaError.tooLarge }
                var chunk = Data()
                for try await byte in bytes {
                    try Task.checkCancellation()
                    count += 1
                    guard count <= Self.maximumBytes, range == nil || count <= range!.end + 1 else { throw ASRMediaError.tooLarge }
                    chunk.append(byte)
                    if chunk.count >= 65536 { try output.write(contentsOf: chunk); chunk.removeAll(keepingCapacity: true) }
                }
                try output.write(contentsOf: chunk)
                guard count > start, range == nil || count == range!.end + 1 else { throw ASRMediaError.invalidAudio }
                if range == nil {
                    guard response.expectedContentLength < 0 || count == response.expectedContentLength else { throw ASRMediaError.invalidAudio }
                    break
                }
            } while count < (total ?? count)
            try output.synchronize()
            guard count > 0 else { throw ASRMediaError.invalidAudio }
            let suffix = try AudioContainer.suffix(of: file)
            let asset = AVURLAsset(url: file)
            let duration = try await asset.load(.duration).seconds
            guard duration.isFinite, duration > 0, try await !asset.loadTracks(withMediaType: .audio).isEmpty else {
                throw ASRMediaError.invalidAudio
            }
            ProcessingTrace.record(.mediaDownloaded, .init(elapsedMS: (ProcessInfo.processInfo.systemUptime - started) * 1000, responseBytes: count))
            return PreparedASRAudio(input: .file(ASRAudioFile(url: file, bytes: Int64(count), fileName: "audio.\(suffix)",
                mimeType: ASRAudioFile.mimeTypes[suffix] ?? "audio/mp4")), temporaryFile: file)
        } catch {
            var diagnostic = ProcessingTrace.failure(error, since: started)
            diagnostic.httpStatus = lastStatus; diagnostic.responseBytes = count
            ProcessingTrace.record(.mediaDownloadFailed, diagnostic)
            try? FileManager.default.removeItem(at: file)
            if error is CancellationError || Task.isCancelled { throw CancellationError() }
            throw (error as? ASRMediaError) ?? ASRMediaError.invalidAudio
        }
    }

    static func contentRange(_ header: String?, start: Int, status: Int) throws -> (end: Int, total: Int)? {
        if status == 200 { return nil }
        guard let header, header.hasPrefix("bytes ") else { throw ASRMediaError.invalidAudio }
        let parts = header.dropFirst(6).split(whereSeparator: { $0 == "-" || $0 == "/" })
        guard parts.count == 3, let lower = Int(parts[0]), lower == start, let upper = Int(parts[1]),
              let total = Int(parts[2]), upper >= lower, upper < total, upper - lower < 1_048_576 else { throw ASRMediaError.invalidAudio }
        return (upper, total)
    }
}
