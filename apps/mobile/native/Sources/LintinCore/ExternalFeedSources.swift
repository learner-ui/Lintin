import Foundation

/// Non-RSS import sources, as desktop `feeds/apple.py` and `feeds/external.py`: an Apple Podcasts link resolves through
/// iTunes Lookup to its RSS feed; a Xiaoyuzhou podcast or episode page is read from its public `__NEXT_DATA__`.
/// YouTube resolves through its public endpoints (`YouTubeSource.swift`).
enum FeedSource: Equatable {
    case rss(String)
    case apple(collectionID: String)
    case xiaoyuzhou(String)
    case youtube(YouTubeTarget)

    static let xiaoyuzhouHosts: Set<String> = ["xiaoyuzhoufm.com", "www.xiaoyuzhoufm.com"]
    static let youtubeHosts = YouTubeMedia.hosts

    static func classify(_ value: String) throws -> FeedSource {
        let url = value.trimmingCharacters(in: .whitespacesAndNewlines)
        try LibraryDatabase.validateRemoteURL(url)
        guard let components = URLComponents(string: url), let host = components.host?.lowercased() else { throw LibraryDatabaseError.invalidInput }
        if youtubeHosts.contains(host) { return .youtube(try YouTubeMedia.target(components, host: host)) }
        if xiaoyuzhouHosts.contains(host) {
            // validate_external_url: a podcast or episode page.
            let path = components.path.hasSuffix("/") ? String(components.path.dropLast()) : components.path
            guard ["/podcast/", "/episode/"].contains(where: { path.hasPrefix($0) && path.count > $0.count }) else { throw ExternalFeedError.unsupportedPage }
            return .xiaoyuzhou(url)
        }
        if host == "podcasts.apple.com" {
            // APPLE_ID_PATTERN over path + "/" + query.
            let haystack = components.path + (components.query.map { "/" + $0 } ?? "")
            let pattern = try NSRegularExpression(pattern: #"(?:^|/)id(\d+)(?:$|[/?#])"#)
            guard let match = pattern.firstMatch(in: haystack, range: NSRange(haystack.startIndex..., in: haystack)),
                  let range = Range(match.range(at: 1), in: haystack) else { throw ExternalFeedError.unsupportedPage }
            return .apple(collectionID: String(haystack[range]))
        }
        return .rss(url)
    }
}

public enum ExternalFeedError: Error, Equatable {
    /// A source the device cannot import, or an unsupported page of a supported site.
    case unsupportedSource, unsupportedPage
    /// The public page or lookup had no usable podcast metadata.
    case unreadable(String)
}

enum XiaoyuzhouPage {
    static let canonicalPrefix = "https://www.xiaoyuzhoufm.com/podcast/"

    /// `parse_xiaoyuzhou_html`: the podcast (or the episode's podcast), its first `limit` public episodes, and the
    /// canonical podcast URL used as the feed identity.
    static func parse(_ data: Data, limit: Int, now: Date = Date()) throws -> (feedURL: String, feed: ParsedFeed) {
        let html = String(decoding: data, as: UTF8.self)
        let script = try NSRegularExpression(pattern: #"<script\b[^>]*\bid\s*=\s*["']__NEXT_DATA__["'][^>]*>(.*?)</script>"#,
                                             options: [.dotMatchesLineSeparators, .caseInsensitive])
        guard let match = script.firstMatch(in: html, range: NSRange(html.startIndex..., in: html)),
              let range = Range(match.range(at: 1), in: html),
              let next = try? JSONSerialization.jsonObject(with: Data(html[range].utf8)) as? [String: Any],
              let pageProps = (next["props"] as? [String: Any])?["pageProps"] as? [String: Any] else {
            throw ExternalFeedError.unreadable("Xiaoyuzhou page has no readable public metadata")
        }
        let podcast: [String: Any], rawEpisodes: [Any]
        if let value = pageProps["podcast"] as? [String: Any] {
            podcast = value; rawEpisodes = value["episodes"] as? [Any] ?? []
        } else if let episode = pageProps["episode"] as? [String: Any] {
            podcast = episode["podcast"] as? [String: Any] ?? [:]; rawEpisodes = [episode]
        } else { throw ExternalFeedError.unreadable("Xiaoyuzhou page contains no podcast or episode") }
        let podcastID = text(podcast["pid"]), title = text(podcast["title"])
        guard !podcastID.isEmpty, !title.isEmpty, podcastID.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) else {
            throw ExternalFeedError.unreadable("Xiaoyuzhou podcast identity is incomplete")
        }
        let episodes = try rawEpisodes.prefix(limit).compactMap { $0 as? [String: Any] }.map { try episode($0, now: now) }
        guard !episodes.isEmpty else { throw ExternalFeedError.unreadable("Xiaoyuzhou source has no public episodes") }
        var feed = ParsedFeed(title: title, artworkURL: imageURL(podcast), episodes: episodes, skippedItems: 0)
        feed.author = nonEmpty(text(podcast["author"])); feed.description = nonEmpty(text(podcast["description"]))
        return (canonicalPrefix + podcastID, feed)
    }

    private static func episode(_ payload: [String: Any], now: Date) throws -> FeedEpisode {
        let id = text(payload["eid"]).isEmpty ? text(payload["id"]) : text(payload["eid"])
        let title = text(payload["title"])
        let enclosure = payload["enclosure"] as? [String: Any] ?? [:]
        let media = payload["media"] as? [String: Any] ?? [:]
        let source = media["source"] as? [String: Any] ?? [:]
        let audio = text(enclosure["url"]).isEmpty ? text(source["url"]) : text(enclosure["url"])
        guard !id.isEmpty, !title.isEmpty, audio.hasPrefix("https://"), (try? LibraryDatabase.validateRemoteURL(audio)) != nil else {
            throw ExternalFeedError.unreadable("Xiaoyuzhou episode has no public audio metadata")
        }
        if !source.isEmpty, (source["mode"] as? String ?? "PUBLIC") != "PUBLIC" {
            throw ExternalFeedError.unreadable("Private Xiaoyuzhou media cannot be imported")
        }
        // Xiaoyuzhou publishes the original rich Shownotes document; keep it for the shared sanitizer.
        let description = text(payload["shownotes"]).isEmpty ? text(payload["description"]) : text(payload["shownotes"])
        let duration = (payload["duration"] as? NSNumber)?.doubleValue
        return FeedEpisode(guid: "xiaoyuzhou:\(id)", title: title, audioURL: audio, artworkURL: imageURL(payload),
                           duration: duration.flatMap { $0 > 0 && $0.isFinite ? $0 : nil },
                           publishedAt: published(payload["pubDate"] ?? payload["datePublished"], now: now),
                           description: description.isEmpty ? nil : description,
                           webpageURL: "https://www.xiaoyuzhoufm.com/episode/" + id)
    }

    /// `_published`: epoch seconds, `YYYYMMDD`, or ISO 8601; absent means the import time (desktop).
    static func published(_ value: Any?, now: Date) -> String {
        let iso = ISO8601DateFormatter(); iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let number = value as? NSNumber, !(value is Bool) { return iso.string(from: Date(timeIntervalSince1970: number.doubleValue)) }
        let raw = text(value)
        if raw.count == 8, raw.allSatisfy({ $0.isASCII && $0.isNumber }) {
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX"); formatter.timeZone = TimeZone(secondsFromGMT: 0)
            formatter.dateFormat = "yyyyMMdd"
            if let date = formatter.date(from: raw) { return iso.string(from: date) }
        }
        return FeedPublicationDate.normalize(raw) ?? iso.string(from: now)
    }

    private static func imageURL(_ payload: [String: Any]) -> String? {
        let candidate: String?
        if let image = payload["image"] as? [String: Any], let url = image["picUrl"] as? String { candidate = url }
        else if let thumbnails = payload["thumbnails"] as? [Any],
                let url = thumbnails.reversed().compactMap({ ($0 as? [String: Any])?["url"] as? String }).first { candidate = url }
        else { candidate = payload["thumbnail"] as? String }
        return candidate.flatMap { (try? LibraryDatabase.validateRemoteURL($0)) != nil ? $0 : nil }
    }

    private static func text(_ value: Any?) -> String {
        switch value {
        case let string as String: return string.trimmingCharacters(in: .whitespacesAndNewlines)
        case let number as NSNumber where !(value is Bool): return number.stringValue
        default: return ""
        }
    }
    private static func nonEmpty(_ value: String) -> String? { value.isEmpty ? nil : value }
}
