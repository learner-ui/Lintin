import Foundation
import YouTubeKit

public protocol YouTubePlaybackResolving: Sendable {
    func resolve(videoID: String) async throws -> URL
}

public enum YouTubePlaybackError: Error { case invalidIdentity, unavailableStream }

/// Public, locally resolved, combined audio/video streams. Never uses the optional
/// remote extractor, browser credentials, or the ASR download/upload pipeline.
/// https://github.com/alexeichhorn/YouTubeKit#example-1
public struct NativeYouTubePlaybackResolver: YouTubePlaybackResolving {
    public init() {}
    public func resolve(videoID: String) async throws -> URL {
        guard YouTubeMedia.validVideoID(videoID) else { throw YouTubePlaybackError.invalidIdentity }
        let video = YouTube(videoID: videoID, methods: [.local])
        // HLS is directly supported by AVPlayer. Resolve it before progressive
        // formats: an unrelated signature-decipher failure must not prevent a
        // usable manifest from playing, and VOD often has no progressive format.
        let url: URL?
        if let hls = try await video.livestreams.first?.url { url = hls }
        else {
            let streams = try await video.streams
            url = streams.filterVideoAndAudio().filter({ $0.isNativelyPlayable }).highestResolutionStream()?.url
        }
        try Task.checkCancellation()
        guard let url, url.scheme == "https", url.user == nil, url.password == nil else {
            throw YouTubePlaybackError.unavailableStream
        }
        return url
    }
}
