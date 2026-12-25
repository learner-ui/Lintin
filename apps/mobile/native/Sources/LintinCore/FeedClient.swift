import Foundation

public enum FeedResponse {
    case modified(ParsedFeed, etag: String?, lastModified: String?)
    case notModified
}

public protocol FeedFetching {
    func fetch(url: String, etag: String?, lastModified: String?) async throws -> FeedResponse
    /// A supported public web page (Xiaoyuzhou), bounded; returns the final URL after redirects.
    func page(url: String) async throws -> (data: Data, finalURL: String)
    /// Public JSON metadata (Apple Lookup), HTTPS only and bounded.
    func json(url: URL) async throws -> Data
    /// Public, unauthenticated channel pagination; never accepts arbitrary endpoints or credentials.
    func youtubeHistory(continuation: String, clientVersion: String) async throws -> Data
}

extension FeedFetching {
    public func page(url: String) async throws -> (data: Data, finalURL: String) { throw ExternalFeedError.unsupportedSource }
    public func json(url: URL) async throws -> Data { throw ExternalFeedError.unsupportedSource }
    public func youtubeHistory(continuation: String, clientVersion: String) async throws -> Data { throw ExternalFeedError.unsupportedSource }
}

public struct FeedClient: FeedFetching {
    private let session: URLSession
    public init(session: URLSession = .shared) { self.session = session }

    public static func request(url: String, etag: String? = nil, lastModified: String? = nil) throws -> URLRequest {
        try LibraryDatabase.validateRemoteURL(url)
        guard let parsed = URL(string: url) else { throw LibraryDatabaseError.invalidInput }
        var request = URLRequest(url: parsed, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
        request.setValue("application/rss+xml, application/atom+xml, application/xml, text/xml", forHTTPHeaderField: "Accept")
        request.setValue("Lintin/1.0", forHTTPHeaderField: "User-Agent")
        request.setValue(etag, forHTTPHeaderField: "If-None-Match")
        request.setValue(lastModified, forHTTPHeaderField: "If-Modified-Since")
        return request
    }

    public func fetch(url: String, etag: String? = nil, lastModified: String? = nil) async throws -> FeedResponse {
        let request = try Self.request(url: url, etag: etag, lastModified: lastModified)
        let (bytes, response) = try await session.bytes(for: request)
        defer { bytes.task.cancel() }
        guard let response = response as? HTTPURLResponse, let finalURL = response.url else { throw FeedError.invalidFeed }
        try LibraryDatabase.validateRemoteURL(finalURL.absoluteString)
        if response.statusCode == 304 {
            guard etag != nil || lastModified != nil else { throw FeedError.unexpectedNotModified }
            return .notModified
        }
        guard response.statusCode == 200 else { throw FeedError.http(response.statusCode) }
        guard response.expectedContentLength <= RSSParser.maximumBytes else { throw FeedError.tooLarge }
        var data = Data()
        for try await byte in bytes {
            try Task.checkCancellation()
            guard data.count < RSSParser.maximumBytes else { throw FeedError.tooLarge }
            data.append(byte)
        }
        let feed = try RSSParser.parse(data, baseURL: finalURL)
        return .modified(feed, etag: response.value(forHTTPHeaderField: "ETag"),
                         lastModified: response.value(forHTTPHeaderField: "Last-Modified"))
    }

    public func page(url: String) async throws -> (data: Data, finalURL: String) {
        var request = try Self.request(url: url)
        request.setValue("text/html,application/xhtml+xml,application/xml", forHTTPHeaderField: "Accept")
        if let host = request.url?.host?.lowercased(), YouTubeMedia.hosts.contains(host) {
            // Public pages only: decline the EU consent interstitial without accepting tracking cookies.
            request.httpShouldHandleCookies = false
            request.setValue("SOCS=CAE", forHTTPHeaderField: "Cookie")
        }
        let (data, finalURL) = try await bounded(request, maximum: RSSParser.maximumBytes)
        return (data, finalURL.absoluteString)
    }

    public func json(url: URL) async throws -> Data {
        guard url.scheme == "https" else { throw FeedError.invalidFeed }
        var request = try Self.request(url: url.absoluteString)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return try await bounded(request, maximum: 2 * 1024 * 1024).data
    }

    public func youtubeHistory(continuation: String, clientVersion: String) async throws -> Data {
        guard !continuation.isEmpty, continuation.utf8.count <= 32768, !clientVersion.isEmpty, clientVersion.count < 100 else { throw FeedError.invalidFeed }
        var request = try Self.request(url: "https://www.youtube.com/youtubei/v1/browse?prettyPrint=false")
        request.httpMethod = "POST"
        request.httpShouldHandleCookies = false
        request.setValue("SOCS=CAE", forHTTPHeaderField: "Cookie")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "context": ["client": ["clientName": "WEB", "clientVersion": clientVersion, "hl": "en", "gl": "US"]],
            "continuation": continuation
        ])
        return try await bounded(request, maximum: 4 * 1024 * 1024, youtubeOnly: true).data
    }

    private func bounded(_ request: URLRequest, maximum: Int, youtubeOnly: Bool = false) async throws -> (data: Data, finalURL: URL) {
        let (bytes, response) = try await session.bytes(for: request)
        defer { bytes.task.cancel() }
        guard let response = response as? HTTPURLResponse, let finalURL = response.url else { throw FeedError.invalidFeed }
        try LibraryDatabase.validateRemoteURL(finalURL.absoluteString)
        if youtubeOnly { guard finalURL.scheme == "https", finalURL.host == "www.youtube.com" else { throw FeedError.invalidFeed } }
        guard response.statusCode == 200 else { throw FeedError.http(response.statusCode) }
        guard response.expectedContentLength <= maximum else { throw FeedError.tooLarge }
        var data = Data()
        for try await byte in bytes {
            try Task.checkCancellation()
            guard data.count < maximum else { throw FeedError.tooLarge }
            data.append(byte)
        }
        return (data, finalURL)
    }
}
