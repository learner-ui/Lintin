import Foundation

struct YouTubeHistoryVideo: Codable {
    let id: String
    let title: String
    var channelID: String? = nil
    var channelArtworkURL: String? = nil
}

struct YouTubeHistoryCursor: Codable {
    let channelID: String
    let clientVersion: String
    var continuation: String?
    var videos: [YouTubeHistoryVideo]
    var visited: [String] = []
    var channelTitle: String? = nil
    var channelArtworkURL: String? = nil
    var channelDescription: String? = nil
    var selectionVersion: Int? = nil
}

/// Only the selected Videos collection is read. Menus, recommendations and other tabs are not episodes.
enum YouTubeHistoryPage {
    static func object(_ html: String, variable: String) throws -> [String: Any] {
        let pattern = #"(?:var\s+|window\[\")"# + NSRegularExpression.escapedPattern(for: variable) + #"(?:\"\])?\s*=\s*"#
        guard let regex = try? NSRegularExpression(pattern: pattern),
              let match = regex.firstMatch(in: html, range: NSRange(html.startIndex..., in: html)),
              let range = Range(match.range, in: html) else { throw invalid }
        let tail = html[range.upperBound...]
        var depth = 0, quoted = false, escaped = false
        for index in tail.indices {
            let character = tail[index]
            if quoted {
                if escaped { escaped = false }
                else if character == "\\" { escaped = true }
                else if character == "\"" { quoted = false }
            } else {
                if character == "\"" { quoted = true }
                else if character == "{" { depth += 1 }
                else if character == "}" {
                    depth -= 1
                    if depth == 0 {
                        guard let value = try JSONSerialization.jsonObject(with: Data(tail[...index].utf8)) as? [String: Any] else { throw invalid }
                        return value
                    }
                }
            }
        }
        throw invalid
    }

    static var invalid: ExternalFeedError { .unreadable("YouTube history metadata is missing or unsupported; retry later") }

    static func initial(_ data: Data, expectedChannel: String?) throws -> YouTubeHistoryCursor {
        let channel = try YouTubeChannelPage.parse(data)
        guard expectedChannel == nil || expectedChannel == channel.channelID else { throw invalid }
        let html = String(decoding: data, as: UTF8.self)
        let root = try object(html, variable: "ytInitialData")
        guard let version = YouTubeChannelPage.first(#""INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)""#, html),
              !version.isEmpty, version.count < 100,
              let contents = root["contents"] as? [String: Any],
              let browse = contents["twoColumnBrowseResultsRenderer"] as? [String: Any],
              let tabs = browse["tabs"] as? [[String: Any]],
              let selected = tabs.compactMap({ $0["tabRenderer"] as? [String: Any] }).first(where: { $0["selected"] as? Bool == true }),
              let endpoint = selected["endpoint"] as? [String: Any],
              let metadata = endpoint["commandMetadata"] as? [String: Any],
              let web = metadata["webCommandMetadata"] as? [String: Any],
              let path = web["url"] as? String, URLComponents(string: path)?.path.hasSuffix("/videos") == true,
              let content = selected["content"] as? [String: Any],
              let grid = content["richGridRenderer"] as? [String: Any],
              let items = grid["contents"] as? [[String: Any]] else { throw invalid }
        let page = try parseItems(items)
        return .init(channelID: channel.channelID, clientVersion: version, continuation: page.1, videos: page.0,
                     channelTitle: channel.title, channelArtworkURL: channel.imageURL,
                     channelDescription: channel.description, selectionVersion: 2)
    }

    static func continuation(_ data: Data) throws -> ([YouTubeHistoryVideo], String?) {
        guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any], root["error"] == nil else { throw invalid }
        let actions = (root["onResponseReceivedActions"] ?? root["onResponseReceivedEndpoints"]) as? [[String: Any]] ?? []
        let lists = actions.compactMap { ($0["appendContinuationItemsAction"] as? [String: Any])?["continuationItems"] as? [[String: Any]] }
        guard lists.count == 1 else { throw invalid }
        return try parseItems(lists[0])
    }

    private static func parseItems(_ items: [[String: Any]]) throws -> ([YouTubeHistoryVideo], String?) {
        guard items.count <= 200 else { throw invalid }
        var videos: [YouTubeHistoryVideo] = [], token: String?, seen = Set<String>()
        for item in items {
            if let continuation = item["continuationItemRenderer"] as? [String: Any] {
                guard token == nil, let endpoint = continuation["continuationEndpoint"] as? [String: Any],
                      let command = endpoint["continuationCommand"] as? [String: Any],
                      let value = command["token"] as? String, !value.isEmpty, value.utf8.count <= 32768 else { throw invalid }
                token = value
                continue
            }
            let rich = item["richItemRenderer"] as? [String: Any]
            let content = rich?["content"] as? [String: Any] ?? item
            let id: String?, title: String?
            if let video = content["videoRenderer"] as? [String: Any] {
                id = video["videoId"] as? String
                let text = video["title"] as? [String: Any]
                title = text?["simpleText"] as? String ?? (text?["runs"] as? [[String: Any]])?.compactMap { $0["text"] as? String }.joined()
            } else if let video = content["lockupViewModel"] as? [String: Any], video["contentType"] as? String == "LOCKUP_CONTENT_TYPE_VIDEO" {
                id = video["contentId"] as? String
                let metadata = (video["metadata"] as? [String: Any])?["lockupMetadataViewModel"] as? [String: Any]
                title = (metadata?["title"] as? [String: Any])?["content"] as? String
            } else { throw invalid } // Unknown renderers must not silently become an exhausted archive.
            guard let id, YouTubeMedia.validVideoID(id), let title, !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw invalid }
            if seen.insert(id).inserted { videos.append(.init(id: id, title: title)) }
        }
        return (videos, token)
    }

    static func episode(_ data: Data, video: YouTubeHistoryVideo, channelID: String) throws -> FeedEpisode {
        let root = try object(String(decoding: data, as: UTF8.self), variable: "ytInitialPlayerResponse")
        guard let details = root["videoDetails"] as? [String: Any], details["videoId"] as? String == video.id,
              details["channelId"] as? String == channelID else { throw invalid }
        let watch = YouTubeWatchPage.parse(data)
        let micro = (root["microformat"] as? [String: Any])?["playerMicroformatRenderer"] as? [String: Any]
        guard let rawDate = watch.published ?? micro?["publishDate"] as? String ?? micro?["uploadDate"] as? String else { throw invalid }
        // Date-only metadata is a calendar day, never an estimate from "two weeks ago" or today's clock.
        let value = rawDate.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil ? rawDate + "T00:00:00Z" : rawDate
        guard let published = FeedPublicationDate.normalize(value) else { throw invalid }
        let thumbs = (details["thumbnail"] as? [String: Any])?["thumbnails"] as? [[String: Any]]
        let artwork = (thumbs?.last?["url"] as? String).flatMap { (try? LibraryDatabase.validateRemoteURL($0)) != nil ? $0 : nil }
        return .init(guid: "youtube:" + video.id, title: details["title"] as? String ?? video.title,
                     audioURL: YouTubeMedia.watchPrefix + video.id, artworkURL: artwork, duration: watch.duration,
                     publishedAt: published, description: watch.description, webpageURL: YouTubeMedia.watchPrefix + video.id)
    }
}
