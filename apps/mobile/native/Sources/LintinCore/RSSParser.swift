import Foundation

public enum FeedError: Error { case invalidXML, invalidFeed, tooLarge, http(Int), unexpectedNotModified }

public struct ParsedFeed {
    public let title: String
    public let artworkURL: String?
    public let episodes: [FeedEpisode]
    public let skippedItems: Int
    public var author: String? = nil
    public var description: String? = nil
    /// Declared feed language (RSS `<language>` or Atom `xml:lang`); never inferred from geography.
    public var language: String? = nil
}

/// Metadata parser only: enclosure URLs are recorded, never fetched here.
public final class RSSParser: NSObject, XMLParserDelegate {
    // Real long-running feeds exceed 8 MiB (声动早咖啡 is ~10.3 MB). Keep a bounded
    // metadata budget without rejecting ordinary archives before parsing them.
    public static let maximumBytes = 32 * 1024 * 1024
    private let baseURL: URL
    private var stack: [String] = []
    private var texts: [String] = []
    private var feedTitle = ""
    private var feedArtwork: String?
    private var feedAuthor: String?
    private var feedCreator: String?
    private var feedDescription: String?
    private var feedSummary: String?
    private var feedLanguage: String?
    private var item: Item?
    private var episodes: [FeedEpisode] = []
    private var seen = Set<String>()
    private var skipped = 0
    private var validRoot = false
    private var rejected = false
    private struct Item {
        var title = ""; var guid = ""; var audio: String?; var artwork: String?; var duration: Double?
        var publishedAt: String?; var updatedAt: String?; var description: String?; var content: String?
        var webpage: String?
    }

    private init(baseURL: URL) { self.baseURL = baseURL }

    public static func parse(_ data: Data, baseURL: URL) throws -> ParsedFeed {
        guard data.count <= maximumBytes else { throw FeedError.tooLarge }
        try LibraryDatabase.validateRemoteURL(baseURL.absoluteString)
        let delegate = RSSParser(baseURL: baseURL)
        let parser = XMLParser(data: data)
        parser.shouldResolveExternalEntities = false
        parser.delegate = delegate
        guard parser.parse(), !delegate.rejected else { throw FeedError.invalidXML }
        guard delegate.validRoot, !delegate.feedTitle.isEmpty else { throw FeedError.invalidFeed }
        return ParsedFeed(title: delegate.feedTitle, artworkURL: delegate.feedArtwork,
                          episodes: delegate.episodes, skippedItems: delegate.skipped,
                          author: delegate.feedAuthor ?? delegate.feedCreator,
                          description: delegate.feedDescription ?? delegate.feedSummary,
                          language: delegate.feedLanguage)
    }

    public func parser(_ parser: XMLParser, didStartElement name: String, namespaceURI: String?,
                       qualifiedName: String?, attributes: [String: String]) {
        let name = name.lowercased()
        if stack.isEmpty {
            validRoot = name == "rss" || name == "feed"
            if name == "feed" { feedLanguage = Self.language(attributes["xml:lang"]) }
        }
        stack.append(name); texts.append("")
        guard stack.count <= 32 else { rejected = true; parser.abortParsing(); return }
        if (name == "item" && stack == ["rss", "channel", "item"])
            || (name == "entry" && stack == ["feed", "entry"]) { item = Item() }
        let itemDepth = stack.first == "rss" ? 4 : 3
        if item != nil && stack.count == itemDepth {
            if name == "enclosure" || (name == "link" && attributes["rel"] == "enclosure") {
                let type = attributes["type"] ?? ""
                if item?.audio == nil && (type.isEmpty || type.hasPrefix("audio/") || type == "application/octet-stream") {
                    item?.audio = remote(attributes["url"] ?? attributes["href"])
                }
            }
            if name == "itunes:image" { item?.artwork = remote(attributes["href"]) }
            if name == "link", let href = attributes["href"],
               [nil, "alternate"].contains(attributes["rel"]?.lowercased()),
               [nil, "text/html", "application/xhtml+xml"].contains(attributes["type"]?.lowercased()),
               item?.webpage == nil { item?.webpage = webpage(href) }
        } else if item == nil && (stack.count == 3 && stack.first == "rss" || stack.count == 2 && stack.first == "feed") {
            if name == "itunes:image" { feedArtwork = remote(attributes["href"]) }
        }
    }

    public func parser(_ parser: XMLParser, foundCharacters string: String) {
        guard !texts.isEmpty else { return }
        texts[texts.count - 1] += string
        if texts[texts.count - 1].utf8.count > Self.maximumBytes { rejected = true; parser.abortParsing() }
    }

    public func parser(_ parser: XMLParser, foundCDATA data: Data) {
        self.parser(parser, foundCharacters: String(decoding: data, as: UTF8.self))
    }

    public func parser(_ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName: String?) {
        guard let text = texts.last?.trimmingCharacters(in: .whitespacesAndNewlines) else { return }
        let name = name.lowercased()
        let itemDepth = stack.first == "rss" ? 4 : 3
        if item != nil && stack.count == itemDepth {
            switch name {
            case "title": item?.title = text
            case "guid", "id": item?.guid = text
            case "link": if stack.first == "rss", item?.webpage == nil { item?.webpage = webpage(text) }
            case "itunes:duration": item?.duration = Self.duration(text)
            case "pubdate", "published", "dc:date": item?.publishedAt = FeedPublicationDate.normalize(text)
            case "updated": item?.updatedAt = FeedPublicationDate.normalize(text)
            case "description", "summary": if !text.isEmpty { item?.description = text }
            case "content:encoded", "content": if !text.isEmpty { item?.content = text }
            default: break
            }
        }
        if (stack == ["rss", "channel", "item"] || stack == ["feed", "entry"]), let current = item {
            if let audio = current.audio, !current.title.isEmpty {
                // GUID-less feeds use enclosure identity. Repeated GUIDs keep the first item in feed order.
                let guid = current.guid.isEmpty ? "enclosure:" + audio : current.guid
                if seen.insert(guid).inserted {
                    episodes.append(FeedEpisode(guid: guid, title: current.title, audioURL: audio,
                        artworkURL: current.artwork, duration: current.duration,
                        publishedAt: current.publishedAt ?? current.updatedAt,
                        description: current.description ?? current.content, webpageURL: current.webpage))
                } else { skipped += 1 }
            } else { skipped += 1 }
            item = nil
        } else if stack == ["rss", "channel", "title"] || stack == ["feed", "title"] {
            feedTitle = text
        } else if stack == ["rss", "channel", "itunes:author"] || stack == ["feed", "author", "name"] {
            if !text.isEmpty { feedAuthor = text }
        } else if stack == ["rss", "channel", "author"] || stack == ["rss", "channel", "dc:creator"] {
            // Desktop feedparser also reads channel author/creator when iTunes author is absent.
            if !text.isEmpty && feedCreator == nil { feedCreator = text }
        } else if stack == ["rss", "channel", "description"] || stack == ["rss", "channel", "itunes:subtitle"]
                    || stack == ["feed", "subtitle"] {
            if !text.isEmpty && feedDescription == nil { feedDescription = text }
        } else if stack == ["rss", "channel", "itunes:summary"] {
            if !text.isEmpty { feedSummary = text }
        } else if stack == ["rss", "channel", "language"] {
            feedLanguage = Self.language(text) ?? feedLanguage
        } else if stack == ["rss", "channel", "image", "url"] || stack == ["feed", "logo"] {
            if feedArtwork == nil { feedArtwork = remote(text) }
        }
        // Preserve nested Atom XHTML text without executing markup or resolving resources.
        if item != nil && stack.count > itemDepth,
           ["description", "summary", "content", "content:encoded"].contains(stack[itemDepth - 1]) {
            texts[texts.count - 2] += texts.last ?? ""
        }
        stack.removeLast(); texts.removeLast()
    }

    public func parser(_ parser: XMLParser, foundInternalEntityDeclarationWithName name: String, value: String?) {
        rejected = true; parser.abortParsing()
    }

    public func parser(_ parser: XMLParser, foundExternalEntityDeclarationWithName name: String,
                       publicID: String?, systemID: String?) {
        rejected = true; parser.abortParsing()
    }

    private func remote(_ value: String?) -> String? {
        guard let value, let url = URL(string: value.trimmingCharacters(in: .whitespacesAndNewlines), relativeTo: baseURL)?.absoluteURL,
              (try? LibraryDatabase.validateRemoteURL(url.absoluteString)) != nil else { return nil }
        return url.absoluteString
    }

    private func webpage(_ value: String) -> String? {
        let value = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, let url = URL(string: value, relativeTo: baseURL)?.absoluteURL,
              (try? LibraryDatabase.validateWebpageURL(url.absoluteString)) != nil else { return nil }
        return url.absoluteString
    }

    /// The declared value as written (desktop stores feedparser's `language` unchanged); bounded, not normalized.
    static func language(_ value: String?) -> String? {
        guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty, value.count <= 64 else { return nil }
        return value
    }

    static func duration(_ text: String) -> Double? {
        let parts = text.split(separator: ":", omittingEmptySubsequences: false)
        guard (1...3).contains(parts.count) else { return nil }
        var result = 0.0
        for part in parts {
            guard let value = Double(part), value.isFinite, value >= 0 else { return nil }
            result = result * 60 + value
        }
        return result.isFinite && result > 0 ? result : nil
    }
}
