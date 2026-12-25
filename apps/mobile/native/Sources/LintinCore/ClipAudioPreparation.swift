import Foundation

/// Explicit cuts may prepare audio; listing clips or opening a transcript never does.
public protocol ClipAudioPreparing: Sendable {
    func prepareClipAudio(episodeID: Int) async throws
}

extension NativeDownloadManager: ClipAudioPreparing {
    /// Reuse the managed download (including an existing transfer). Cancellation stops this
    /// consumer, not a shared download that another cut or the Downloads screen may still need.
    public func prepareClipAudio(episodeID: Int) async throws {
        try Task.checkCancellation()
        let current = try await snapshot().downloads.first { $0.episodeID == episodeID }
        if current?.state == "DOWNLOADED" { return }
        if current?.state != "DOWNLOADING" {
            do { _ = try await start(episodeID: episodeID) }
            catch DownloadError.alreadyExists { /* Another consumer reserved the same transfer. */ }
        }
        guard let attempt = try await records().first(where: { $0.episodeID == episodeID })?.attempt else {
            throw ClipError.audioUnavailable
        }
        let deadline = ContinuousClock.now.advanced(by: .seconds(600))
        while true {
            try Task.checkCancellation()
            guard let record = try await records().first(where: { $0.episodeID == episodeID }),
                  record.attempt == attempt else { throw ClipError.audioUnavailable }
            if record.state == "DOWNLOADED" { return }
            guard record.state == "DOWNLOADING", ContinuousClock.now < deadline else {
                throw ClipError.audioUnavailable
            }
            try await Task.sleep(for: .milliseconds(200))
        }
    }
}
