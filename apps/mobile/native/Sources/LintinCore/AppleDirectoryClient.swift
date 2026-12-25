import Foundation

public enum DiscoveryHTTPError: Error, Equatable { case http(Int), tooLarge, invalidResponse }

/// Public JSON metadata only (no user data, no credentials). Injectable for fixtures.
public protocol DiscoveryJSONFetching: Sendable {
    func json(_ url: URL) async throws -> Data
}

public struct DiscoveryJSONClient: DiscoveryJSONFetching {
    static let maximumBytes = 2 * 1024 * 1024
    private let session: URLSession
    public init(session: URLSession = DiscoveryJSONClient.defaultSession()) { self.session = session }

    /// Metadata refresh yields to Low Data Mode instead of spending the user's constrained data.
    public static func defaultSession() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.allowsConstrainedNetworkAccess = false
        configuration.timeoutIntervalForRequest = 20
        configuration.timeoutIntervalForResource = 30
        configuration.httpAdditionalHeaders = ["User-Agent": "Lintin/1.0", "Accept": "application/json"]
        return URLSession(configuration: configuration)
    }

    public func json(_ url: URL) async throws -> Data {
        guard url.scheme == "https" else { throw DiscoveryHTTPError.invalidResponse }
        let (data, response) = try await session.data(from: url)
        guard let http = response as? HTTPURLResponse else { throw DiscoveryHTTPError.invalidResponse }
        guard http.statusCode == 200 else { throw DiscoveryHTTPError.http(http.statusCode) }
        guard data.count <= Self.maximumBytes else { throw DiscoveryHTTPError.tooLarge }
        return data
    }
}

struct AppleChartPodcast: Equatable {
    let externalID: String
    let title: String
    let categories: [String]
    var imageURL: String? = nil
}

struct ApplePodcastChart: Equatable {
    let storefront: String
    let sourceURL: String
    let podcasts: [AppleChartPodcast]
}

public enum AppleDirectoryError: Error, Equatable { case invalidChart, invalidLookup(String) }

/// Desktop `discovery/apple.py` (Apple Marketing Tools RSS Builder charts) and `feeds/apple.py` (Lookup).
enum AppleDirectory {
    static let chartBase = "https://rss.marketingtools.apple.com/api/v2"

    static func chartURL(storefront: String, limit: Int) throws -> URL {
        let country = storefront.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard country.count == 2, country.allSatisfy({ $0.isASCII && $0.isLetter }), (1...100).contains(limit),
              let url = URL(string: "\(chartBase)/\(country)/podcasts/top/\(limit)/podcasts.json") else { throw LibraryDatabaseError.invalidInput }
        return url
    }

    static func parseChart(_ data: Data, storefront: String, sourceURL: String) throws -> ApplePodcastChart {
        guard let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let feed = payload["feed"] as? [String: Any],
              let results = feed["results"] as? [Any] else { throw AppleDirectoryError.invalidChart }
        var podcasts: [AppleChartPodcast] = []
        for raw in results {
            guard let item = raw as? [String: Any], item["kind"] as? String == "podcasts" else { continue }
            let id = String(describing: item["id"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let title = (item["name"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !id.isEmpty, id.allSatisfy({ $0.isASCII && $0.isNumber }), !title.isEmpty else { continue }
            let categories = (item["genres"] as? [Any] ?? []).compactMap { genre -> String? in
                guard let name = (genre as? [String: Any])?["name"] as? String else { return nil }
                let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
                return trimmed.isEmpty ? nil : trimmed
            }
            let image = (item["artworkUrl100"] as? String).flatMap { (try? LibraryDatabase.validateRemoteURL($0)) != nil ? $0 : nil }
            podcasts.append(AppleChartPodcast(externalID: id, title: title, categories: categories, imageURL: image))
        }
        guard !podcasts.isEmpty else { throw AppleDirectoryError.invalidChart }
        return ApplePodcastChart(storefront: storefront, sourceURL: sourceURL, podcasts: podcasts)
    }

    static func lookupURL(collectionID: String, storefront: String? = nil) throws -> URL {
        guard !collectionID.isEmpty, collectionID.allSatisfy({ $0.isASCII && $0.isNumber }),
              var components = URLComponents(string: "https://itunes.apple.com/lookup") else { throw LibraryDatabaseError.invalidInput }
        components.queryItems = [URLQueryItem(name: "id", value: collectionID), URLQueryItem(name: "entity", value: "podcast")]
        if let storefront {
            guard storefront.count == 2, storefront.allSatisfy({ $0.isASCII && $0.isLetter }) else { throw LibraryDatabaseError.invalidInput }
            components.queryItems?.append(URLQueryItem(name: "country", value: storefront.lowercased()))
        }
        guard let url = components.url else { throw LibraryDatabaseError.invalidInput }
        return url
    }

    static func parseLookup(_ data: Data, expectedID: String) throws -> AppleResolution {
        guard let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw AppleDirectoryError.invalidLookup("payload") }
        guard (payload["resultCount"] as? NSNumber)?.intValue == 1, let results = payload["results"] as? [Any], results.count == 1,
              let result = results[0] as? [String: Any] else { throw AppleDirectoryError.invalidLookup("resultCount") }
        guard String(describing: result["collectionId"] ?? "") == expectedID else { throw AppleDirectoryError.invalidLookup("collectionId") }
        guard result["kind"] as? String == "podcast" || result["wrapperType"] as? String == "track" else { throw AppleDirectoryError.invalidLookup("kind") }
        guard let feed = result["feedUrl"] as? String, feed.hasPrefix("http://") || feed.hasPrefix("https://") else {
            throw AppleDirectoryError.invalidLookup("feedUrl")
        }
        guard let title = (result["collectionName"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty else {
            throw AppleDirectoryError.invalidLookup("collectionName")
        }
        // Search already hides these; an old link must not write one into the catalog.
        guard !CatalogSpam.isSpamPodcast(title: title, author: result["artistName"] as? String,
                                         episodeCount: (result["trackCount"] as? NSNumber)?.intValue) else {
            throw AppleDirectoryError.invalidLookup("advert")
        }
        return AppleResolution(collectionID: expectedID, feedURL: feed, title: title, author: result["artistName"] as? String)
    }
}
