#if os(iOS)
import Foundation
import ImageIO
import UIKit

/// Bounded, downsampled public cover metadata. Never delays playback or reads credentials.
enum NowPlayingArtwork {
    private static let maxArtworkBytes = 8 * 1024 * 1024
    private static let cache: NSCache<NSURL, UIImage> = {
        let cache = NSCache<NSURL, UIImage>()
        cache.countLimit = 4
        cache.totalCostLimit = 4 * 1024 * 1024
        return cache
    }()
    private static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 20
        config.timeoutIntervalForResource = 30
        return URLSession(configuration: config)
    }()

    static func clearCache() {
        cache.removeAllObjects()
    }

    static func load(_ url: URL) async throws -> UIImage {
        guard ["https", "http"].contains(url.scheme?.lowercased() ?? ""), url.host != nil,
              url.user == nil, url.password == nil else { throw URLError(.badURL) }
        if let cached = cache.object(forKey: url as NSURL) { return cached }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        request.setValue("image/*", forHTTPHeaderField: "Accept")
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
              response.expectedContentLength <= Int64(maxArtworkBytes) else { throw URLError(.badServerResponse) }
        guard data.count <= maxArtworkBytes else { throw URLError(.dataLengthExceedsMaximum) }
        try Task.checkCancellation()
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceShouldCacheImmediately: true,
                kCGImageSourceThumbnailMaxPixelSize: 512,
              ] as CFDictionary) else { throw URLError(.cannotDecodeContentData) }
        let result = UIImage(cgImage: image)
        cache.setObject(result, forKey: url as NSURL, cost: image.bytesPerRow * image.height)
        return result
    }
}
#endif
