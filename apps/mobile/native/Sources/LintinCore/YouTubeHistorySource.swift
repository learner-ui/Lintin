import Foundation
import CryptoKit
import OSLog

enum YouTubeHistorySource {
    private static let logger = Logger(subsystem: "app.lintin.mobile", category: "youtube-catalog")
    static func page(_ url: String, client: any FeedFetching) async throws -> Data {
        let response = try await client.page(url: url)
        guard let final = URLComponents(string: response.finalURL), final.scheme == "https",
              let host = final.host, YouTubeMedia.hosts.contains(host) else { throw YouTubeHistoryPage.invalid }
        return response.data
    }

    static func initialCursor(_ target: YouTubeTarget, saved: YouTubeHistoryCursor?, client: any FeedFetching) async throws -> YouTubeHistoryCursor {
        var cursor: YouTubeHistoryCursor
        if let saved { cursor = saved }
        else {
            let url: String, expected: String?
            switch target {
            case .channel(let id): url = YouTubeMedia.channelPrefix + id; expected = id
            case .handle(let handle): url = "https://www.youtube.com/@" + handle; expected = nil
            case .video(let id):
                let data = try await page(YouTubeMedia.watchPrefix + id, client: client)
                let root = try YouTubeHistoryPage.object(String(decoding: data, as: UTF8.self), variable: "ytInitialPlayerResponse")
                guard let details = root["videoDetails"] as? [String: Any], details["videoId"] as? String == id,
                      let channel = details["channelId"] as? String, YouTubeMedia.validChannelID(channel) else { throw YouTubeHistoryPage.invalid }
                url = YouTubeMedia.channelPrefix + channel; expected = channel
            }
            cursor = try YouTubeHistoryPage.initial(await page(url + "/videos", client: client), expectedChannel: expected)
        }
        return cursor
    }

    static func load(_ target: YouTubeTarget, state: CatalogHistoryState, known: [FeedEpisode], client: any FeedFetching, limit: Int = 20) async throws -> CatalogHistoryState {
        var state = state
        var cursor = try await initialCursor(target, saved: state.youtube, client: client)
        let knownIDs = Set(known.map(\.guid)), knownURLs = Set(known.compactMap(\.audioURL))
        var candidates: [YouTubeHistoryVideo] = [], scans = 0
        // Like Web, bounded scanning leaves a manual continuation when a whole source page is already known.
        while candidates.count < min(20, max(1, limit)) {
            try Task.checkCancellation()
            if cursor.videos.isEmpty {
                guard let token = cursor.continuation, scans < 3 else { break }
                let fingerprint = SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined()
                guard !cursor.visited.contains(fingerprint) else { throw YouTubeHistoryPage.invalid }
                let next = try YouTubeHistoryPage.continuation(await client.youtubeHistory(continuation: token, clientVersion: cursor.clientVersion))
                guard next.1 != token else { throw YouTubeHistoryPage.invalid }
                cursor.visited.append(fingerprint)
                cursor.videos = next.0; cursor.continuation = next.1; scans += 1
                continue
            }
            let video = cursor.videos.removeFirst()
            if knownIDs.contains("youtube:" + video.id) || knownURLs.contains(YouTubeMedia.watchPrefix + video.id)
                || candidates.contains(where: { $0.id == video.id }) { continue }
            candidates.append(video)
        }
        // Four public metadata reads at most, with ordered assembly. One unavailable
        // video stays in the durable cursor while successful peers can be published.
        let jobs = candidates, channelID = cursor.channelID
        var results: [Int: Result<FeedEpisode, Error>] = [:]
        await withTaskGroup(of: (Int, Result<FeedEpisode, Error>).self) { group in
            var next = 0
            func submit(_ index: Int) {
                group.addTask {
                    do {
                        try Task.checkCancellation()
                        let data = try await page(YouTubeMedia.watchPrefix + jobs[index].id, client: client)
                        return (index, .success(try YouTubeHistoryPage.episode(data, video: jobs[index], channelID: channelID)))
                    } catch { return (index, .failure(error)) }
                }
            }
            while next < min(4, jobs.count) { submit(next); next += 1 }
            for await (index, result) in group {
                results[index] = result
                if Task.isCancelled { group.cancelAll() }
                else if next < jobs.count { submit(next); next += 1 }
            }
        }
        try Task.checkCancellation()
        var selected: [FeedEpisode] = [], failed: [YouTubeHistoryVideo] = [], firstError: Error?
        for (index, video) in jobs.enumerated() {
            switch results[index] {
            case .success(let episode): selected.append(episode)
            case .failure(let error): failed.append(video); firstError = firstError ?? error
            case nil: throw CancellationError()
            }
        }
        if selected.isEmpty, let firstError { throw firstError }
        if !failed.isEmpty { logger.warning("YouTube metadata incomplete; retaining \(failed.count) videos for next requested page") }
        cursor.videos = failed + cursor.videos
        state.youtube = cursor
        state.sourceURL = YouTubeMedia.channelPrefix + cursor.channelID
        state.pending = selected
        state.terminal = cursor.videos.isEmpty && cursor.continuation == nil ? "exhausted" : "more"
        return state
    }
}
