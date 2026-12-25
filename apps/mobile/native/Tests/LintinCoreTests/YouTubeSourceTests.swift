import AVFoundation
import Foundation
import XCTest
@testable import LintinCore

/// YouTube on the device: desktop `fetch_youtube` identities from public endpoints (channel page, channel feed, oEmbed);
/// no media file (no AVPlayer, no download); transcription only through ElevenLabs `source_url`. Synthetic transport.
private actor YouTubeClient: FeedFetching {
    var calls: [String] = []
    let pages: [String: (Data, String)]
    let json: [String: Data]
    init(pages: [String: (Data, String)], json: [String: Data]) { self.pages = pages; self.json = json }
    func fetch(url: String, etag: String?, lastModified: String?) async throws -> FeedResponse {
        calls.append("rss \(url)"); throw FeedError.http(404)
    }
    func page(url: String) async throws -> (data: Data, finalURL: String) {
        calls.append("page \(url)")
        guard let page = pages[url] else { throw FeedError.http(404) }
        return page
    }
    func json(url: URL) async throws -> Data {
        calls.append("json \(url.absoluteString)")
        guard let data = json[url.absoluteString] else { throw FeedError.http(404) }
        return data
    }
}

final class YouTubeSourceTests: XCTestCase {
    static let channelID = "UCabcdefghijklmnopqrstuv"
    static let channelPage = #"""
    <html><head><link rel="canonical" href="https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv">
    <meta property="og:title" content="测试频道 &amp; 朋友"><meta property="og:image" content="https://yt3.googleusercontent.com/avatar=s900">
    <meta property="og:description" content="频道简介"></head><body></body></html>
    """#
    /// Layout of YouTube's public `feeds/videos.xml` (Atom + yt + media namespaces).
    static let feed = #"""
    <?xml version="1.0" encoding="UTF-8"?>
    <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
     <link rel="self" href="http://www.youtube.com/feeds/videos.xml?channel_id=UCabcdefghijklmnopqrstuv"/>
     <id>yt:channel:abcdefghijklmnopqrstuv</id><yt:channelId>abcdefghijklmnopqrstuv</yt:channelId>
     <title>测试频道 &amp; 朋友</title><author><name>测试频道 &amp; 朋友</name></author><published>2015-01-01T00:00:00+00:00</published>
     <entry><id>yt:video:AAAAAAAAAA1</id><yt:videoId>AAAAAAAAAA1</yt:videoId><title>第一期</title>
      <link rel="alternate" href="https://www.youtube.com/watch?v=AAAAAAAAAA1"/><published>2026-09-20T10:00:05+00:00</published>
      <media:group><media:title>第一期</media:title><media:thumbnail url="https://i2.ytimg.com/vi/AAAAAAAAAA1/hqdefault.jpg" width="480" height="360"/>
       <media:description>第一期说明</media:description></media:group></entry>
     <entry><id>yt:video:BBBBBBBBBB2</id><yt:videoId>BBBBBBBBBB2</yt:videoId><title>第二期</title>
      <published>2026-09-13T10:00:05+00:00</published><media:group><media:description></media:description></media:group></entry>
     <entry><id>yt:video:bad</id><yt:videoId>bad</yt:videoId><title>无效</title></entry>
    </feed>
    """#

    private func client() -> YouTubeClient {
        let feedURL = "https://www.youtube.com/feeds/videos.xml?channel_id=\(Self.channelID)"
        let oEmbed = { (id: String) in YouTubeMedia.oEmbedURL(videoID: id).absoluteString }
        return YouTubeClient(pages: [
            "https://www.youtube.com/@testchan": (Data(Self.channelPage.utf8), "https://www.youtube.com/@testchan"),
            "https://www.youtube.com/channel/\(Self.channelID)": (Data(Self.channelPage.utf8), "https://www.youtube.com/channel/\(Self.channelID)"),
            "https://www.youtube.com/@consent": (Data("<html>consent</html>".utf8), "https://consent.youtube.example/ml"),
            feedURL: (Data(Self.feed.utf8), feedURL)],
            json: [oEmbed("AAAAAAAAAA1"): Data(#"{"title":"第一期（oEmbed）","author_name":"测试频道","author_url":"https://www.youtube.com/@testchan","thumbnail_url":"https://i.ytimg.com/vi/AAAAAAAAAA1/hqdefault.jpg"}"#.utf8),
                   oEmbed("CCCCCCCCCC3"): Data(#"{"title":"更早的视频","author_url":"https://www.youtube.com/@testchan","thumbnail_url":"https://i.ytimg.com/vi/CCCCCCCCCC3/hqdefault.jpg"}"#.utf8)])
    }

    func testChannelVideoAndRefreshUseDesktopIdentities() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("library.sqlite")
        let client = client()
        let service = try FeedRefreshService(databaseURL: url, client: client)
        let request = { (link: String, limit: Int) in try FeedImportRequest(requestID: UUID().uuidString, url: link, limit: limit, visibility: "private", confirmed: true) }
        let db = try LibraryDatabase(url: url)
        let channel = YouTubeMedia.channelPrefix + Self.channelID

        // @handle: the channel page gives identity/name/avatar; the public feed gives the uploads (invalid ids skipped).
        let imported = try await service.importFeed(request("https://youtube.com/@testchan/featured", 20))
        XCTAssertEqual(try db.query("SELECT feed_url,title,artwork_url FROM podcasts WHERE id=?", [String(imported.podcastID)]),
                       [[channel, "测试频道 & 朋友", "https://yt3.googleusercontent.com/avatar=s900"]])
        XCTAssertEqual(try db.query("SELECT guid,audio_url,title,description,artwork_url FROM episodes WHERE podcast_id=? ORDER BY guid", [String(imported.podcastID)]), [
            ["youtube:AAAAAAAAAA1", "https://www.youtube.com/watch?v=AAAAAAAAAA1", "第一期", "第一期说明", "https://i2.ytimg.com/vi/AAAAAAAAAA1/hqdefault.jpg"],
            ["youtube:BBBBBBBBBB2", "https://www.youtube.com/watch?v=BBBBBBBBBB2", "第二期", nil, nil]])

        // A video: oEmbed names its channel; the feed entry supplies date/description; an older video keeps oEmbed facts.
        let video = try await service.importFeed(request("https://youtu.be/AAAAAAAAAA1", 20))
        XCTAssertEqual(video.podcastID, imported.podcastID)
        let older = try await service.importFeed(request("https://www.youtube.com/watch?v=CCCCCCCCCC3", 20))
        XCTAssertEqual(older.episodeIDs.count, 1)
        XCTAssertEqual(try db.query("SELECT guid,title,artwork_url FROM episodes WHERE id=?", [String(older.episodeIDs[0])]),
                       [["youtube:CCCCCCCCCC3", "更早的视频", "https://i.ytimg.com/vi/CCCCCCCCCC3/hqdefault.jpg"]])

        // A followed channel re-reads its feed; a consent redirect is not metadata.
        let refreshed = try await service.refresh(url: channel, subscribe: true)
        XCTAssertFalse(refreshed.notModified); XCTAssertEqual(refreshed.receivedEpisodes, 2)
        do { _ = try await service.importFeed(request("https://www.youtube.com/@consent", 20)); XCTFail("consent") }
        catch { guard case ExternalFeedError.unreadable = error else { return XCTFail("\(error)") } }
        let preview = try await service.preview(url: "https://www.youtube.com/channel/\(Self.channelID)")
        XCTAssertEqual(preview, FeedPreview(title: "测试频道 & 朋友", imageURL: "https://yt3.googleusercontent.com/avatar=s900", url: channel))
        let calls = await client.calls
        XCTAssertFalse(calls.contains { $0.hasPrefix("rss ") }, "YouTube never goes through the RSS enclosure parser")

        // No media file: neither AVPlayer nor a download receives a watch page.
        let episodeID = imported.episodeIDs[0]
        XCTAssertThrowsError(try db.playbackSource(episodeID: episodeID)) { XCTAssertEqual($0 as? PlaybackSourceError, .embeddedYouTube) }
        XCTAssertThrowsError(try db.playbackSource(episodeID: episodeID, preferLocal: false)) { XCTAssertEqual($0 as? PlaybackSourceError, .embeddedYouTube) }

        // Both services retain the canonical source identity; the worker prepares audio before uploading.
        XCTAssertEqual(try db.asrSourceSnapshot(episodeID: episodeID, provider: .elevenLabs), "https://www.youtube.com/watch?v=AAAAAAAAAA1")
        XCTAssertEqual(try db.asrSourceSnapshot(episodeID: episodeID, provider: .assemblyAI), "https://www.youtube.com/watch?v=AAAAAAAAAA1")
    }

    /// YouTube's public feed has recurring 404 windows: a video link still imports from its own watch page (the page
    /// desktop yt-dlp reads), share parameters such as `?is=` are ignored, and a channel link fails as unreadable.
    func testFeedOutageStillImportsAVideoFromItsWatchPage() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("library.sqlite")
        let watchURL = "https://www.youtube.com/watch?v=DDDDDDDDDD4"
        let watchPage = #"""
        <html><head><meta itemprop="datePublished" content="2026-09-16T05:01:27-07:00"></head><body><script>
        var ytInitialPlayerResponse = {"videoDetails":{"videoId":"DDDDDDDDDD4","lengthSeconds":"995","shortDescription":"第一行 \"引用\"\n第二行 https:\/\/example.com"}};
        </script></body></html>
        """#
        let client = YouTubeClient(pages: [
            "https://www.youtube.com/@testchan": (Data(Self.channelPage.utf8), "https://www.youtube.com/@testchan"),
            watchURL: (Data(watchPage.utf8), watchURL)],
            json: [YouTubeMedia.oEmbedURL(videoID: "DDDDDDDDDD4").absoluteString:
                   Data(#"{"title":"新视频","author_url":"https://www.youtube.com/@testchan","thumbnail_url":"https://i.ytimg.com/vi/DDDDDDDDDD4/hqdefault.jpg"}"#.utf8)])
        let service = try FeedRefreshService(databaseURL: url, client: client)
        let request = { (link: String) in try FeedImportRequest(requestID: UUID().uuidString, url: link, limit: 20, visibility: "private", confirmed: true) }

        let video = try await service.importFeed(request("https://youtu.be/DDDDDDDDDD4?is=dqo_WDkeEJXRh4G7"))
        XCTAssertEqual(try LibraryDatabase(url: url).query("SELECT guid,title,audio_url,duration,published_at,description FROM episodes WHERE id=?", [String(video.episodeIDs[0])]),
                       [["youtube:DDDDDDDDDD4", "新视频", watchURL, "995.0", "2026-09-16T12:01:27.000Z", "第一行 \"引用\"\n第二行 https://example.com"]])
        do { _ = try await service.importFeed(request("https://www.youtube.com/@testchan")); XCTFail("channel without feed") }
        catch { guard case ExternalFeedError.unreadable = error else { return XCTFail("\(error)") } }
    }

    func testElevenLabsReceivesTheWatchURLAndAssemblyAINeverDoes() async throws {
        final class Wire: ASRHTTPTransport, @unchecked Sendable {
            var bodies: [String] = []
            func send(_ request: URLRequest) async throws -> ASRHTTPResponse {
                bodies.append(String(decoding: request.httpBody ?? Data(), as: UTF8.self))
                let reply = #"{"text":"你好","words":[{"text":"你好","start":0,"end":1,"type":"word","speaker_id":"A"}]}"#
                return .init(data: Data(reply.utf8), status: 200)
            }
        }
        let watch = "https://www.youtube.com/watch?v=AAAAAAAAAA1"
        let task = { (kind: ProviderKind) in ASRTask(id: UUID().uuidString, episodeID: 1,
            provider: ProviderConfiguration(id: UUID().uuidString, scope: .asr, provider: kind, name: "F", baseURL: "https://asr.example/v1", model: "scribe_v2", enabled: true),
            providerRevision: 1, sourceURL: watch, transcriptRevision: 0, status: .submitting, remoteTaskID: nil, error: nil) }
        let wire = Wire()
        guard case .completed = try await NativeASRProviderAdapter(transport: wire).submit(task: task(.elevenLabs), credential: "k", audio: .remote(watch)) else {
            return XCTFail("synchronous result")
        }
        XCTAssertTrue(wire.bodies[0].contains("name=\"source_url\"\r\n\r\n\(watch)"))
        do { _ = try await NativeASRProviderAdapter(transport: wire).submit(task: task(.assemblyAI), credential: "k", audio: .remote(watch)); XCTFail("assembly") }
        catch ASRTransportError.invalidResponse { }
        XCTAssertEqual(wire.bodies.count, 1)
    }

    /// The player selects a YouTube episode like any queue member, but as external media: no AVPlayer item; the
    /// embedded player's reports are the clock, checkpoints persist them, and its end advances the same queue.
    @MainActor func testYouTubeSelectionIsExternalMediaInTheSameQueue() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("db.sqlite")
        let writer = try NativeDatabaseWriter(url: url)
        let db = try LibraryDatabase(url: url, writer: writer)
        try db.saveFeed(feedURL: YouTubeMedia.channelPrefix + Self.channelID, title: "Channel", episodes: [
            .init(guid: "youtube:AAAAAAAAAA1", title: "Video 1", audioURL: "https://www.youtube.com/watch?v=AAAAAAAAAA1"),
            .init(guid: "youtube:BBBBBBBBBB2", title: "Video 2", audioURL: "https://www.youtube.com/watch?v=BBBBBBBBBB2"),
            .init(guid: "audio", title: "Audio", audioURL: "https://example.com/3.mp3")], refreshedAt: 1)
        _ = try db.replaceQueue([1, 2, 3], current: nil)
        let repository = try FeedRefreshService(databaseURL: url, writer: writer)
        let player = AVPlayer(); player.isMuted = true
        let engine = NativeAudioPlayer(player: player)
        defer { engine.pause() }
        var checkpoints: [[Double]] = []
        engine.onCheckpoint = { id, position, _ in checkpoints.append([Double(id), position]) }
        let controller = NativeQueueController(engine: engine, repository: repository)

        try await controller.play(1, startAt: 12)
        XCTAssertEqual(engine.snapshot.episodeID, 1); XCTAssertEqual(engine.snapshot.youtubeVideoID, "AAAAAAAAAA1")
        XCTAssertEqual(engine.snapshot.status, "playing"); XCTAssertEqual(engine.snapshot.position, 12)
        XCTAssertNil(player.currentItem, "YouTube never reaches AVPlayer")
        engine.reportExternal(episodeID: 1, position: 30, duration: 600, playing: nil, ended: false)
        engine.reportExternal(episodeID: 2, position: 99, duration: 1, playing: false, ended: true)
        XCTAssertEqual(engine.snapshot.position, 30); XCTAssertEqual(engine.snapshot.duration, 600)
        engine.pause()
        XCTAssertEqual(engine.snapshot.status, "paused"); XCTAssertEqual(checkpoints.last, [1, 30])
        try await engine.resume()
        XCTAssertEqual(engine.snapshot.status, "playing"); XCTAssertNil(player.currentItem)
        try await engine.seek(to: 700)
        XCTAssertEqual(engine.snapshot.position, 600)
        engine.reportExternal(episodeID: 1, position: nil, duration: nil, playing: false, ended: false)
        XCTAssertEqual(engine.snapshot.status, "paused", "the embedded player's own pause is the state")
        engine.reportExternal(episodeID: 1, position: nil, duration: nil, playing: true, ended: false)

        // Its end advances the queue natively, to another YouTube item and then to audio.
        engine.reportExternal(episodeID: 1, position: 600, duration: 600, playing: nil, ended: true)
        for _ in 0..<100 where engine.snapshot.episodeID != 2 { try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(engine.snapshot.episodeID, 2); XCTAssertEqual(engine.snapshot.youtubeVideoID, "BBBBBBBBBB2")
        XCTAssertEqual(engine.snapshot.status, "playing"); XCTAssertEqual(engine.snapshot.position, 0)
        XCTAssertTrue(checkpoints.contains([1, 600]), "the end position is checkpointed (the runtime persists checkpoints)")
        try await controller.step(forward: true)
        XCTAssertEqual(engine.snapshot.episodeID, 3); XCTAssertNil(engine.snapshot.youtubeVideoID)
        XCTAssertNotNil(player.currentItem)
        try await controller.step(forward: false)
        XCTAssertEqual(engine.snapshot.youtubeVideoID, "BBBBBBBBBB2"); XCTAssertNil(player.currentItem)
    }

    func testChannelPageAndFeedParsing() throws {
        let page = try YouTubeChannelPage.parse(Data(Self.channelPage.utf8))
        XCTAssertEqual(page, YouTubeChannelPage(channelID: Self.channelID, title: "测试频道 & 朋友", imageURL: "https://yt3.googleusercontent.com/avatar=s900", description: "频道简介"))
        let reordered = #"<meta content="Name" property="og:title"><script>{"externalId":"UCabcdefghijklmnopqrstuv"}</script>"#
        XCTAssertEqual(try YouTubeChannelPage.parse(Data(reordered.utf8)).title, "Name")
        XCTAssertThrowsError(try YouTubeChannelPage.parse(Data("<html><meta property=\"og:title\" content=\"x\"></html>".utf8)))
        let feed = try YouTubeFeedParser.parse(Data(Self.feed.utf8))
        XCTAssertEqual(feed.title, "测试频道 & 朋友")
        XCTAssertEqual(feed.entries.map(\.videoID), ["AAAAAAAAAA1", "BBBBBBBBBB2"])
        XCTAssertEqual(feed.entries[0].published, "2026-09-20T10:00:05+00:00")
        XCTAssertNil(feed.entries[1].description)
        XCTAssertEqual(YouTubeMedia.videoID(fromStored: "https://www.youtube.com/watch?v=AAAAAAAAAA1"), "AAAAAAAAAA1")
        XCTAssertNil(YouTubeMedia.videoID(fromStored: "https://cdn.example.com/watch?v=AAAAAAAAAA1"))
        XCTAssertNil(YouTubeMedia.videoID(fromStored: "https://www.youtube.com/watch?v=AAAAAAAAAA1&t=3"))
        XCTAssertEqual(YouTubeMedia.oEmbedURL(videoID: "AAAAAAAAAA1").absoluteString,
                       "https://www.youtube.com/oembed?url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DAAAAAAAAAA1&format=json")
    }
}
