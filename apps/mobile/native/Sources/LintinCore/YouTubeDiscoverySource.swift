import Foundation

struct YouTubeDiscoveryItem {
    let query: String
    let position: Int
    let channelID: String
    let channelTitle: String
    let episode: FeedEpisode
    var channelArtworkURL: String? = nil
}

/// The Web worker's topic-query metadata search, through public YouTube pages on iOS.
enum YouTubeDiscoverySource {
    static let provider = "youtube-public-search"

    static func searchURL(_ query: String) -> String {
        var url = URLComponents(string: "https://www.youtube.com/results")!
        url.queryItems = [URLQueryItem(name: "search_query", value: query)]
        return url.string!
    }

    static func videos(_ data: Data) throws -> [YouTubeHistoryVideo] {
        let root = try YouTubeHistoryPage.object(String(decoding: data, as: UTF8.self), variable: "ytInitialData")
        guard let contents = root["contents"] as? [String: Any],
              let search = contents["twoColumnSearchResultsRenderer"] as? [String: Any],
              let primary = search["primaryContents"] as? [String: Any],
              let list = primary["sectionListRenderer"] as? [String: Any],
              let sections = list["contents"] as? [[String: Any]] else { throw YouTubeHistoryPage.invalid }
        var result: [YouTubeHistoryVideo] = [], seen = Set<String>()
        for section in sections {
            let group = section["itemSectionRenderer"] as? [String: Any]
            for item in group?["contents"] as? [[String: Any]] ?? [] {
                // Only normal video results, not Shorts shelves, ads, channels or recommended queries.
                guard let video = item["videoRenderer"] as? [String: Any], let id = video["videoId"] as? String,
                      YouTubeMedia.validVideoID(id), let title = video["title"] as? [String: Any],
                      let runs = title["runs"] as? [[String: Any]] else { continue }
                let name = runs.compactMap { $0["text"] as? String }.joined()
                if !name.isEmpty && seen.insert(id).inserted {
                    let owner = (video["channelThumbnailSupportedRenderers"] as? [String: Any])?["channelThumbnailWithLinkRenderer"] as? [String: Any]
                    let channel = ((owner?["navigationEndpoint"] as? [String: Any])?["browseEndpoint"] as? [String: Any])?["browseId"] as? String
                    let thumbnails = (owner?["thumbnail"] as? [String: Any])?["thumbnails"] as? [[String: Any]]
                    let avatar = (thumbnails?.last?["url"] as? String).flatMap { (try? LibraryDatabase.validateRemoteURL($0)) != nil ? $0 : nil }
                    result.append(.init(id: id, title: name, channelID: channel, channelArtworkURL: avatar))
                }
            }
        }
        guard !result.isEmpty else { throw YouTubeHistoryPage.invalid }
        return Array(result.prefix(4))
    }

    static func fetch(query: String, client: any FeedFetching) async throws -> [YouTubeDiscoveryItem] {
        let candidates = try videos(await YouTubeHistorySource.page(searchURL(query), client: client))
        var results: [YouTubeDiscoveryItem] = []
        for (index, video) in candidates.enumerated() {
            try Task.checkCancellation()
            let data = try await YouTubeHistorySource.page(YouTubeMedia.watchPrefix + video.id, client: client)
            let root = try YouTubeHistoryPage.object(String(decoding: data, as: UTF8.self), variable: "ytInitialPlayerResponse")
            guard let details = root["videoDetails"] as? [String: Any], let channel = details["channelId"] as? String,
                  YouTubeMedia.validChannelID(channel), let author = details["author"] as? String, !author.isEmpty else { throw YouTubeHistoryPage.invalid }
            results.append(.init(query: query, position: index + 1, channelID: channel, channelTitle: author,
                episode: try YouTubeHistoryPage.episode(data, video: video, channelID: channel),
                channelArtworkURL: video.channelID == channel ? video.channelArtworkURL : nil))
        }
        return results
    }
}
