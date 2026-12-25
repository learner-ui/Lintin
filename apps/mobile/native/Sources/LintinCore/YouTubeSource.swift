import Foundation

/// YouTube on the device, as desktop `fetch_youtube` stores it (guid `youtube:<id>`, enclosure = canonical watch URL,
/// podcast = channel at `/channel/<id>`), but read from YouTube's public endpoints instead of yt-dlp: oEmbed for a video,
/// the channel page (canonical id, name, avatar) and the channel's public video feed (latest 15 uploads). No media is
/// downloaded here; transcription sends the watch URL to a provider that fetches it (ElevenLabs `source_url`).
public enum YouTubeTarget: Equatable, Sendable {
    case video(String)
    case channel(String)
    case handle(String)
}

enum YouTubeMedia {
    static let hosts: Set<String> = ["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"]
    static let watchPrefix = "https://www.youtube.com/watch?v="
    static let channelPrefix = "https://www.youtube.com/channel/"
    static let feedLimit = 15

    static func validVideoID(_ value: String) -> Bool {
        value.utf8.count == 11 && value.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }
    }
    static func validChannelID(_ value: String) -> Bool {
        value.hasPrefix("UC") && value.utf8.count == 24 && value.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }
    }

    /// The stored enclosure of a YouTube episode. A real RSS enclosure is never a watch page.
    static func videoID(fromStored url: String?) -> String? {
        guard let url, url.hasPrefix(watchPrefix) else { return nil }
        let id = String(url.dropFirst(watchPrefix.count))
        return validVideoID(id) ? id : nil
    }

    /// `validate_external_url` for YouTube: watch, youtu.be, /channel/<id>, /@handle.
    static func target(_ components: URLComponents, host: String) throws -> YouTubeTarget {
        let path = components.path.hasSuffix("/") ? String(components.path.dropLast()) : components.path
        if host == "youtu.be" {
            let id = path.split(separator: "/").first.map(String.init) ?? ""
            guard validVideoID(id) else { throw ExternalFeedError.unsupportedPage }
            return .video(id)
        }
        if path == "/watch" {
            let id = components.queryItems?.first { $0.name == "v" }?.value ?? ""
            guard validVideoID(id) else { throw ExternalFeedError.unsupportedPage }
            return .video(id)
        }
        if path.hasPrefix("/channel/") {
            let id = String(path.dropFirst("/channel/".count)).split(separator: "/").first.map(String.init) ?? ""
            guard validChannelID(id) else { throw ExternalFeedError.unsupportedPage }
            return .channel(id)
        }
        if path.hasPrefix("/@") {
            let handle = String(path.dropFirst(2)).split(separator: "/").first.map(String.init) ?? ""
            guard !handle.isEmpty, handle.utf8.count <= 100,
                  handle.allSatisfy({ !$0.isWhitespace && $0 != "?" && $0 != "#" }) else { throw ExternalFeedError.unsupportedPage }
            return .handle(handle)
        }
        throw ExternalFeedError.unsupportedPage
    }

    static func feedURL(channelID: String) -> URL {
        URL(string: "https://www.youtube.com/feeds/videos.xml?channel_id=\(channelID)")!
    }
    /// The watch URL is fully percent-encoded (URLComponents would leave its `?`/`=` unescaped inside the value).
    static func oEmbedURL(videoID: String) -> URL {
        let unreserved = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
        let value = (watchPrefix + videoID).addingPercentEncoding(withAllowedCharacters: unreserved)!
        return URL(string: "https://www.youtube.com/oembed?url=\(value)&format=json")!
    }
}

/// Channel page metadata: canonical channel id, name, avatar and description (Open Graph tags).
struct YouTubeChannelPage: Equatable {
    let channelID: String
    let title: String
    let imageURL: String?
    let description: String?

    static func parse(_ data: Data) throws -> YouTubeChannelPage {
        let html = String(decoding: data, as: UTF8.self)
        let id = first(#"<link\s+rel="canonical"\s+href="https://www\.youtube\.com/channel/(UC[A-Za-z0-9_-]{22})""#, html)
            ?? first(#""externalId"\s*:\s*"(UC[A-Za-z0-9_-]{22})""#, html)
            ?? first(#"<meta\s+itemprop="identifier"\s+content="(UC[A-Za-z0-9_-]{22})""#, html)
        guard let id, YouTubeMedia.validChannelID(id) else { throw ExternalFeedError.unreadable("YouTube page has no channel identity") }
        let title = meta("og:title", html) ?? ""
        guard !title.isEmpty else { throw ExternalFeedError.unreadable("YouTube channel has no name") }
        let image = meta("og:image", html).flatMap { (try? LibraryDatabase.validateRemoteURL($0)) != nil ? $0 : nil }
        return YouTubeChannelPage(channelID: id, title: title, imageURL: image, description: meta("og:description", html))
    }

    private static func meta(_ property: String, _ html: String) -> String? {
        let escaped = NSRegularExpression.escapedPattern(for: property)
        let value = first(#"<meta\s+property=""# + escaped + #""\s+content="([^"]*)""#, html)
            ?? first(#"<meta\s+content="([^"]*)"\s+property=""# + escaped + #"""#, html)
        return value.map(decodeEntities).flatMap { $0.isEmpty ? nil : $0 }
    }

    static func first(_ pattern: String, _ text: String) -> String? {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]),
              let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let range = Range(match.range(at: 1), in: text) else { return nil }
        return String(text[range])
    }

    static func decodeEntities(_ value: String) -> String {
        var text = value
        for (entity, character) in [("&quot;", "\""), ("&#39;", "'"), ("&#x27;", "'"), ("&lt;", "<"), ("&gt;", ">"), ("&nbsp;", " ")] {
            text = text.replacingOccurrences(of: entity, with: character)
        }
        return text.replacingOccurrences(of: "&amp;", with: "&").trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// A video's public watch page (the page desktop yt-dlp reads): publish date, full description and length.
struct YouTubeWatchPage: Equatable {
    let published: String?
    let description: String?
    let duration: Double?

    static func parse(_ data: Data) -> YouTubeWatchPage {
        let html = String(decoding: data, as: UTF8.self)
        let published = YouTubeChannelPage.first(#"<meta\s+itemprop="datePublished"\s+content="([^"]+)""#, html)
            ?? YouTubeChannelPage.first(#"<meta\s+itemprop="uploadDate"\s+content="([^"]+)""#, html)
        // `shortDescription` is a JSON string literal inside the player response.
        let description = YouTubeChannelPage.first(#""shortDescription"\s*:\s*("(?:[^"\\]|\\.)*")"#, html)
            .flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8), options: .fragmentsAllowed) as? String }
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .flatMap { $0.isEmpty ? nil : $0 }
        let duration = YouTubeChannelPage.first(#""lengthSeconds"\s*:\s*"(\d+)""#, html).flatMap(Double.init).flatMap { $0 > 0 ? $0 : nil }
        return YouTubeWatchPage(published: published, description: description, duration: duration)
    }
}

/// The channel's public Atom feed: `yt:videoId`, title, published, `media:description`, `media:thumbnail`.
final class YouTubeFeedParser: NSObject, XMLParserDelegate {
    struct Entry: Equatable { let videoID: String; let title: String; let published: String?; let description: String?; let thumbnail: String? }
    private(set) var channelTitle = ""
    private(set) var entries: [Entry] = []
    private var stack: [String] = []
    private var text = ""
    private var current: [String: String]?

    static func parse(_ data: Data) throws -> (title: String, entries: [Entry]) {
        let delegate = YouTubeFeedParser()
        let parser = XMLParser(data: data)
        parser.delegate = delegate
        parser.shouldResolveExternalEntities = false
        guard parser.parse() else { throw ExternalFeedError.unreadable("YouTube feed is not valid XML") }
        return (delegate.channelTitle, delegate.entries)
    }

    func parser(_ parser: XMLParser, didStartElement name: String, namespaceURI: String?, qualifiedName: String?, attributes: [String: String] = [:]) {
        stack.append(name); text = ""
        if name == "entry" { current = [:] }
        if name == "media:thumbnail", current != nil, let url = attributes["url"] { current?["thumbnail"] = url }
    }
    func parser(_ parser: XMLParser, foundCharacters string: String) { text += string }
    func parser(_ parser: XMLParser, didEndElement name: String, namespaceURI: String?, qualifiedName: String?) {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let parent = stack.dropLast().last
        if current != nil {
            switch name {
            case "yt:videoId": current?["id"] = value
            case "title" where parent == "entry": current?["title"] = value
            case "published" where parent == "entry": current?["published"] = value
            case "media:description": current?["description"] = value
            case "entry":
                if let row = current, let id = row["id"], YouTubeMedia.validVideoID(id), let title = row["title"], !title.isEmpty {
                    entries.append(Entry(videoID: id, title: title, published: row["published"], description: row["description"].flatMap { $0.isEmpty ? nil : $0 },
                                         thumbnail: row["thumbnail"].flatMap { (try? LibraryDatabase.validateRemoteURL($0)) != nil ? $0 : nil }))
                }
                current = nil
            default: break
            }
        } else if name == "title", parent == "feed" { channelTitle = value }
        stack.removeLast(); text = ""
    }
}

extension FeedRefreshService {
    /// Resolve a YouTube target into the channel podcast and its videos (a video target imports that one video).
    func youtube(_ target: YouTubeTarget, limit: Int, client: any FeedFetching) async throws -> (feedURL: String, feed: ParsedFeed) {
        let channelPage: YouTubeChannelPage
        var single: (id: String, title: String, thumbnail: String?)?
        switch target {
        case .channel(let id): channelPage = try await Self.channelPage(YouTubeMedia.channelPrefix + id, client: client)
        case .handle(let handle): channelPage = try await Self.channelPage("https://www.youtube.com/@\(handle)", client: client)
        case .video(let id):
            guard let embed = try JSONSerialization.jsonObject(with: try await client.json(url: YouTubeMedia.oEmbedURL(videoID: id))) as? [String: Any],
                  let title = (embed["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty,
                  let author = embed["author_url"] as? String, let authorURL = URLComponents(string: author),
                  let host = authorURL.host?.lowercased(), YouTubeMedia.hosts.contains(host) else {
                throw ExternalFeedError.unreadable("YouTube video has no public metadata")
            }
            single = (id, title, (embed["thumbnail_url"] as? String).flatMap { (try? LibraryDatabase.validateRemoteURL($0)) != nil ? $0 : nil })
            channelPage = try await Self.channelPage(author, client: client)
        }
        // The public Atom feed is fast when available. Channel refresh can fall
        // back to the same verified Videos collection used by history pagination.
        var feed: (title: String, entries: [YouTubeFeedParser.Entry]) = ("", [])
        do {
            feed = try YouTubeFeedParser.parse(try await client.page(url: YouTubeMedia.feedURL(channelID: channelPage.channelID).absoluteString).data)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            if single == nil {
                let history: CatalogHistoryState
                do {
                    history = try await YouTubeHistorySource.load(.channel(channelPage.channelID), state: .init(), known: [],
                        client: client, limit: min(limit, YouTubeMedia.feedLimit))
                } catch is CancellationError { throw CancellationError() }
                catch { throw ExternalFeedError.unreadable("YouTube channel metadata is temporarily unavailable") }
                guard !history.pending.isEmpty else { throw ExternalFeedError.unreadable("YouTube channel has no public videos") }
                var parsed = ParsedFeed(title: channelPage.title, artworkURL: channelPage.imageURL, episodes: history.pending, skippedItems: 0)
                parsed.author = channelPage.title; parsed.description = channelPage.description
                return (YouTubeMedia.channelPrefix + channelPage.channelID, parsed)
            }
        }
        let episodes: [FeedEpisode]
        if let single {
            // The video's feed entry when it is among the latest uploads; otherwise its watch page, then oEmbed facts
            // (desktop dates an undated video now).
            let entry = feed.entries.first { $0.videoID == single.id }
            var watch: YouTubeWatchPage?
            if entry == nil, let page = try? await client.page(url: YouTubeMedia.watchPrefix + single.id),
               let host = URLComponents(string: page.finalURL)?.host?.lowercased(), YouTubeMedia.hosts.contains(host) {
                watch = YouTubeWatchPage.parse(page.data)
            }
            try Task.checkCancellation()
            episodes = [FeedEpisode(guid: "youtube:\(single.id)", title: entry?.title ?? single.title, audioURL: YouTubeMedia.watchPrefix + single.id,
                                    artworkURL: entry?.thumbnail ?? single.thumbnail, duration: watch?.duration,
                                    publishedAt: entry?.published.flatMap(FeedPublicationDate.normalize)
                                        ?? watch?.published.flatMap(FeedPublicationDate.normalize) ?? XiaoyuzhouPage.published(nil, now: Date()),
                                    description: entry?.description ?? watch?.description, webpageURL: YouTubeMedia.watchPrefix + single.id)]
        } else {
            episodes = feed.entries.prefix(min(limit, YouTubeMedia.feedLimit)).map { entry in
                FeedEpisode(guid: "youtube:\(entry.videoID)", title: entry.title, audioURL: YouTubeMedia.watchPrefix + entry.videoID,
                            artworkURL: entry.thumbnail, publishedAt: entry.published.flatMap(FeedPublicationDate.normalize), description: entry.description,
                            webpageURL: YouTubeMedia.watchPrefix + entry.videoID)
            }
        }
        guard !episodes.isEmpty else { throw ExternalFeedError.unreadable("YouTube source has no importable public videos") }
        var parsed = ParsedFeed(title: channelPage.title, artworkURL: channelPage.imageURL, episodes: episodes, skippedItems: 0)
        parsed.author = channelPage.title; parsed.description = channelPage.description
        return (YouTubeMedia.channelPrefix + channelPage.channelID, parsed)
    }

    private static func channelPage(_ url: String, client: any FeedFetching) async throws -> YouTubeChannelPage {
        let page = try await client.page(url: url)
        // A consent or sign-in redirect off YouTube is not channel metadata.
        guard let host = URLComponents(string: page.finalURL)?.host?.lowercased(), YouTubeMedia.hosts.contains(host) else {
            throw ExternalFeedError.unreadable("YouTube redirected away from the channel page")
        }
        return try YouTubeChannelPage.parse(page.data)
    }
}
