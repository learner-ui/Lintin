import Foundation
import XCTest
@testable import LintinCore

/// Apple Podcasts, Xiaoyuzhou and YouTube links import as on desktop (`feeds/apple.py`, `feeds/external.py`); YouTube
/// through its public endpoints instead of yt-dlp.
/// Synthetic transport only; no network.
private actor SourceClient: FeedFetching {
    var calls: [String] = []
    let feed: ParsedFeed
    var pages: [String: (Data, String)]
    var lookups: [String: Data]
    init(feed: ParsedFeed, pages: [String: (Data, String)] = [:], lookups: [String: Data] = [:]) {
        self.feed = feed; self.pages = pages; self.lookups = lookups
    }
    func fetch(url: String, etag: String?, lastModified: String?) async throws -> FeedResponse {
        calls.append("rss \(url)")
        return .modified(feed, etag: "v1", lastModified: nil)
    }
    func page(url: String) async throws -> (data: Data, finalURL: String) {
        calls.append("page \(url)")
        guard let page = pages[url] else { throw FeedError.http(404) }
        return page
    }
    func json(url: URL) async throws -> Data {
        calls.append("json \(url.absoluteString)")
        guard let data = lookups[url.absoluteString] else { throw FeedError.http(404) }
        return data
    }
}

final class ExternalFeedSourceTests: XCTestCase {
    /// The same page given to desktop `parse_xiaoyuzhou_html`; expectations below are its actual output.
    static let page = #"""
    <html><head><script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"podcast":{"pid":"5e28da","title":"测试播客","author":"主播","description":"简介","image":{"picUrl":"https://image.xyzcdn.net/cover.jpg"},"episodeCount":42,"episodes":[{"eid":"ep1","title":"第一集","pubDate":"2026-09-01T08:00:00.000Z","duration":3600,"enclosure":{"url":"https://media.xyzcdn.net/ep1.m4a"},"shownotes":"<p>节目笔记</p>","description":"纯文本","image":{"picUrl":"https://image.xyzcdn.net/ep1.jpg"}},{"eid":"ep2","title":"第二集","pubDate":1756713600,"media":{"source":{"url":"https://media.xyzcdn.net/ep2.mp3","mode":"PUBLIC"},"mimeType":"audio/mpeg","size":1234},"description":"第二集说明"},{"eid":"ep3","title":"第三集","pubDate":"20250102","enclosure":{"url":"https://media.xyzcdn.net/ep3.m4a"}}]}}}}</script></head><body></body></html>
    """#

    private func instant(_ value: String?) -> Date? {
        let iso = ISO8601DateFormatter(); iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return value.flatMap { iso.date(from: $0) }
    }

    func testSourcesAreClassifiedLikeDesktop() throws {
        XCTAssertEqual(try FeedSource.classify(" https://example.com/feed.xml "), .rss("https://example.com/feed.xml"))
        XCTAssertEqual(try FeedSource.classify("https://podcasts.apple.com/cn/podcast/%E6%B5%8B%E8%AF%95/id1234567890?i=1000123"),
                       .apple(collectionID: "1234567890"))
        XCTAssertEqual(try FeedSource.classify("https://www.xiaoyuzhoufm.com/podcast/5e28da"), .xiaoyuzhou("https://www.xiaoyuzhoufm.com/podcast/5e28da"))
        XCTAssertEqual(try FeedSource.classify("https://xiaoyuzhoufm.com/episode/ep1/"), .xiaoyuzhou("https://xiaoyuzhoufm.com/episode/ep1/"))
        XCTAssertEqual(try FeedSource.classify("https://youtu.be/dQw4w9WgXcQ?t=3"), .youtube(.video("dQw4w9WgXcQ")))
        XCTAssertEqual(try FeedSource.classify("https://m.youtube.com/watch?v=dQw4w9WgXcQ&list=x"), .youtube(.video("dQw4w9WgXcQ")))
        XCTAssertEqual(try FeedSource.classify("https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv/videos"), .youtube(.channel("UCabcdefghijklmnopqrstuv")))
        XCTAssertEqual(try FeedSource.classify("https://youtube.com/@testchan/featured"), .youtube(.handle("testchan")))
        for page in ["https://www.xiaoyuzhoufm.com/", "https://www.xiaoyuzhoufm.com/podcast/", "https://podcasts.apple.com/cn/browse",
                     "https://youtu.be/short", "https://www.youtube.com/shorts/dQw4w9WgXcQ", "https://www.youtube.com/watch?v=bad", "https://www.youtube.com/channel/notachannel"] {
            XCTAssertThrowsError(try FeedSource.classify(page)) { XCTAssertEqual($0 as? ExternalFeedError, .unsupportedPage, page) }
        }
        XCTAssertThrowsError(try FeedSource.classify("file:///tmp/feed.xml"))
    }

    func testXiaoyuzhouPageMatchesDesktopParser() throws {
        let parsed = try XiaoyuzhouPage.parse(Data(Self.page.utf8), limit: 3)
        XCTAssertEqual(parsed.feedURL, "https://www.xiaoyuzhoufm.com/podcast/5e28da")
        XCTAssertEqual(parsed.feed.title, "测试播客"); XCTAssertEqual(parsed.feed.author, "主播"); XCTAssertEqual(parsed.feed.description, "简介")
        XCTAssertEqual(parsed.feed.artworkURL, "https://image.xyzcdn.net/cover.jpg")
        XCTAssertEqual(parsed.feed.episodes.map(\.guid), ["xiaoyuzhou:ep1", "xiaoyuzhou:ep2", "xiaoyuzhou:ep3"])
        XCTAssertEqual(parsed.feed.episodes.map(\.audioURL), ["https://media.xyzcdn.net/ep1.m4a", "https://media.xyzcdn.net/ep2.mp3", "https://media.xyzcdn.net/ep3.m4a"])
        XCTAssertEqual(parsed.feed.episodes.map { self.instant($0.publishedAt) }, [
            ISO8601DateFormatter().date(from: "2026-09-01T08:00:00Z"), ISO8601DateFormatter().date(from: "2025-09-01T08:00:00Z"),
            ISO8601DateFormatter().date(from: "2025-01-02T00:00:00Z")])
        XCTAssertEqual(parsed.feed.episodes.map(\.duration), [3600, nil, nil])
        // Shownotes (rich document) win over the flattened description; desktop '' is absent here.
        XCTAssertEqual(parsed.feed.episodes.map(\.description), ["<p>节目笔记</p>", "第二集说明", nil])
        XCTAssertEqual(parsed.feed.episodes.map(\.artworkURL), ["https://image.xyzcdn.net/ep1.jpg", nil, nil])
        XCTAssertEqual(try XiaoyuzhouPage.parse(Data(Self.page.utf8), limit: 2).feed.episodes.count, 2)

        // An episode page imports that episode under its podcast.
        let episodePage = #"<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"episode":{"eid":"ep9","title":"单集","enclosure":{"url":"https://media.xyzcdn.net/ep9.m4a"},"podcast":{"pid":"5e28da","title":"测试播客"}}}}}</script>"#
        let single = try XiaoyuzhouPage.parse(Data(episodePage.utf8), limit: 20)
        XCTAssertEqual(single.feedURL, "https://www.xiaoyuzhoufm.com/podcast/5e28da")
        XCTAssertEqual(single.feed.episodes.map(\.guid), ["xiaoyuzhou:ep9"])
        // Private media, missing public audio, or no metadata are refused (desktop raises).
        let privateMedia = Self.page.replacingOccurrences(of: #""mode":"PUBLIC""#, with: #""mode":"PRIVATE""#)
        let insecure = Self.page.replacingOccurrences(of: "https://media.xyzcdn.net/ep3.m4a", with: "http://media.xyzcdn.net/ep3.m4a")
        for bad in [privateMedia, insecure, "<html>no data</html>", #"<script id="__NEXT_DATA__">{"props":{"pageProps":{}}}</script>"#] {
            XCTAssertThrowsError(try XiaoyuzhouPage.parse(Data(bad.utf8), limit: 3))
        }
    }

    func testAppleAndXiaoyuzhouImportAndRefresh() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("library.sqlite")
        let rss = ParsedFeed(title: "Apple 播客", artworkURL: nil, episodes: [
            .init(guid: "a1", title: "A1", audioURL: "https://example.com/a1.mp3", publishedAt: "2026-01-01T00:00:00Z")], skippedItems: 0)
        let lookup = Data(#"{"resultCount":1,"results":[{"wrapperType":"track","kind":"podcast","collectionId":1234567890,"collectionName":"Apple 播客","artistName":"作者","feedUrl":"https://feeds.example.com/apple.xml"}]}"#.utf8)
        let xyz = "https://www.xiaoyuzhoufm.com/podcast/5e28da"
        let client = SourceClient(feed: rss, pages: [xyz: (Data(Self.page.utf8), xyz),
            "https://www.xiaoyuzhoufm.com/episode/ep1": (Data(Self.page.utf8), "https://www.xiaoyuzhoufm.com/episode/ep1"),
            "https://www.xiaoyuzhoufm.com/podcast/moved": (Data(Self.page.utf8), "https://evil.example/podcast/5e28da")],
            lookups: ["https://itunes.apple.com/lookup?id=1234567890&entity=podcast": lookup])
        let service = try FeedRefreshService(databaseURL: url, client: client)
        let request = { (link: String) in try FeedImportRequest(requestID: UUID().uuidString, url: link, limit: 2, visibility: "private", confirmed: true) }

        // Apple link: saved under the RSS feed the lookup returned; the confirmed link stays on the request.
        let apple = "https://podcasts.apple.com/cn/podcast/test/id1234567890"
        let first = try await service.importFeed(request(apple))
        let db = try LibraryDatabase(url: url)
        XCTAssertEqual(try db.query("SELECT feed_url FROM podcasts WHERE id=?", [String(first.podcastID)]), [["https://feeds.example.com/apple.xml"]])
        XCTAssertEqual(try db.query("SELECT source_url FROM feed_import_requests WHERE request_id=?", [first.requestID]), [[apple]])

        // Xiaoyuzhou page: the canonical podcast page is the feed identity; limit is honoured; a later refresh re-reads it.
        let second = try await service.importFeed(request(xyz))
        XCTAssertEqual(try db.query("SELECT feed_url FROM podcasts WHERE id=?", [String(second.podcastID)]), [[xyz]])
        XCTAssertEqual(try db.query("SELECT guid FROM episodes WHERE id IN (\(second.episodeIDs.map(String.init).joined(separator: ","))) ORDER BY guid"),
                       [["xiaoyuzhou:ep1"], ["xiaoyuzhou:ep2"]])
        let refreshed = try await service.refresh(url: xyz, subscribe: true)
        XCTAssertFalse(refreshed.notModified); XCTAssertEqual(refreshed.receivedEpisodes, 3)

        // A redirect off the site is refused; an unsupported YouTube page never reaches the network.
        do { _ = try await service.importFeed(request("https://www.xiaoyuzhoufm.com/podcast/moved")); XCTFail("redirect") }
        catch { XCTAssertEqual(error as? ExternalFeedError, .unsupportedPage) }
        do { _ = try await service.importFeed(request("https://www.youtube.com/shorts/dQw4w9WgXcQ")); XCTFail("shorts") }
        catch { XCTAssertEqual(error as? ExternalFeedError, .unsupportedPage) }
        let calls = await client.calls
        XCTAssertEqual(calls, ["json https://itunes.apple.com/lookup?id=1234567890&entity=podcast", "rss https://feeds.example.com/apple.xml",
                               "page \(xyz)", "page \(xyz)", "page https://www.xiaoyuzhoufm.com/podcast/moved"])

        // OPML preview (desktop import-preview): metadata only, nothing written.
        let before = try db.query("SELECT (SELECT COUNT(*) FROM podcasts),(SELECT COUNT(*) FROM episodes),(SELECT COUNT(*) FROM feed_import_requests)")
        let rssPreview = try await service.preview(url: "https://example.com/other.xml")
        XCTAssertEqual(rssPreview, FeedPreview(title: "Apple 播客", imageURL: nil, url: "https://example.com/other.xml"))
        let applePreview = try await service.preview(url: apple)
        XCTAssertEqual(applePreview.url, "https://feeds.example.com/apple.xml")
        let pagePreview = try await service.preview(url: "https://www.xiaoyuzhoufm.com/episode/ep1")
        XCTAssertEqual(pagePreview, FeedPreview(title: "测试播客", imageURL: "https://image.xyzcdn.net/cover.jpg", url: xyz))
        do { _ = try await service.preview(url: "https://youtu.be/abc"); XCTFail("bad video id") }
        catch { XCTAssertEqual(error as? ExternalFeedError, .unsupportedPage) }
        XCTAssertEqual(try db.query("SELECT (SELECT COUNT(*) FROM podcasts),(SELECT COUNT(*) FROM episodes),(SELECT COUNT(*) FROM feed_import_requests)"), before)
    }
}
