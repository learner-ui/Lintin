import XCTest
@testable import LintinCore

final class RSSParserTests: XCTestCase {
    let base = URL(string: "https://example.com/podcast/feed.xml")!
    func parse(_ xml: String) throws -> ParsedFeed { try RSSParser.parse(Data(xml.utf8), baseURL: base) }

    func testEpisodeWebpageIsIndependentOfEnclosureGUIDAndChannelLink() throws {
        let feed = try parse("""
        <rss><channel><title>Show</title><link>https://example.com/show</link>
        <item><title>One</title><guid>https://example.com/not-a-page</guid><link>/episodes/1#notes</link><enclosure url="one.mp3"/></item>
        <item><title>Two</title><guid>https://example.com/two</guid><enclosure url="two.mp3"/></item>
        <item><title>Unsafe</title><link>javascript:alert(1)</link><enclosure url="three.mp3"/></item>
        <item><title>Credentials</title><link>https://secret@example.com/private</link><enclosure url="four.mp3"/></item>
        <item><title>Empty</title><link> </link><enclosure url="five.mp3"/></item>
        </channel></rss>
        """)
        XCTAssertEqual(feed.episodes[0].webpageURL, "https://example.com/episodes/1#notes")
        XCTAssertEqual(feed.episodes[0].audioURL, "https://example.com/podcast/one.mp3")
        XCTAssertTrue(feed.episodes.dropFirst().allSatisfy { $0.webpageURL == nil })
    }

    func testAtomAlternateHTMLPageCannotBeReplacedByFeedOrEnclosureLink() throws {
        let feed = try parse("""
        <feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title>
        <entry><title>One</title><id>one</id><link rel="self" type="application/atom+xml" href="/entry.xml"/>
        <link rel="enclosure" href="/one.mp3" type="audio/mpeg"/>
        <link rel="alternate" type="text/html" href="/episode/one#notes"/></entry>
        <entry><title>Two</title><id>two</id><link href="/episode/two"/>
        <link rel="enclosure" href="/two.mp3" type="audio/mpeg"/></entry></feed>
        """)
        XCTAssertEqual(feed.episodes.map(\.webpageURL), ["https://example.com/episode/one#notes", "https://example.com/episode/two"])
    }

    func testRSSMetadataDurationRelativeURLsAndDuplicateGUID() throws {
        let feed = try parse("""
          <rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
          <title>中文 &amp; Podcast</title><itunes:image href="/cover.jpg"/>
          <item><title><![CDATA[First <talk>]]></title><guid>a</guid><itunes:duration>1:02:03</itunes:duration>
          <enclosure url="one.mp3" type="audio/mpeg"/><itunes:image href="/episode.jpg"/></item>
          <item><title>Duplicate</title><guid>a</guid><enclosure url="two.mp3"/></item>
          <item><title>No enclosure</title></item>
          <item><title>Fallback</title><enclosure url="/fallback.mp3"/><itunes:duration>bad</itunes:duration></item>
          </channel></rss>
          """)
        XCTAssertEqual(feed.title, "中文 & Podcast")
        XCTAssertEqual(feed.artworkURL, "https://example.com/cover.jpg")
        XCTAssertEqual(feed.episodes.count, 2)
        XCTAssertEqual(feed.skippedItems, 2)
        XCTAssertEqual(feed.episodes[0].title, "First <talk>")
        XCTAssertEqual(feed.episodes[0].duration, 3723)
        XCTAssertEqual(feed.episodes[0].audioURL, "https://example.com/podcast/one.mp3")
        XCTAssertEqual(feed.episodes[1].guid, "enclosure:https://example.com/fallback.mp3")
        XCTAssertNil(feed.episodes[1].duration)
    }

    func testAtomAndUnknownExtensionCannotReplaceTitle() throws {
        let feed = try parse("""
          <feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title><entry><title>Episode</title>
          <id>urn:123</id><link rel="enclosure" type="audio/mp4" href="/a.m4a"/>
          <extension><title>Injected title</title></extension></entry></feed>
          """)
        XCTAssertEqual(feed.title, "Atom")
        XCTAssertEqual(feed.episodes.first?.title, "Episode")
        XCTAssertEqual(feed.episodes.first?.guid, "urn:123")
    }

    func testPodcastAuthorAndDescriptionUseFeedMetadataWithFallbacks() throws {
        let itunes = try parse("""
          <rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>
          <title>Show</title><dc:creator>Creator</dc:creator><itunes:author> Host Name </itunes:author>
          <description><![CDATA[<p>About <b>show</b></p>]]></description><itunes:summary>Summary</itunes:summary>
          <item><title>One</title><guid>1</guid><enclosure url="a.mp3"/><itunes:author>Episode author</itunes:author>
          <description>Episode text</description></item></channel></rss>
          """)
        XCTAssertEqual(itunes.author, "Host Name")
        XCTAssertEqual(itunes.description, "<p>About <b>show</b></p>")
        XCTAssertEqual(itunes.episodes.first?.description, "Episode text")
        let fallback = try parse("""
          <rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel>
          <title>Show</title><dc:creator>Creator</dc:creator><itunes:summary>Summary only</itunes:summary>
          <item><title>One</title><guid>1</guid><enclosure url="a.mp3"/></item></channel></rss>
          """)
        XCTAssertEqual(fallback.author, "Creator")
        XCTAssertEqual(fallback.description, "Summary only")
        let atom = try parse("""
          <feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title><subtitle>Atom subtitle</subtitle>
          <author><name>Atom Author</name></author>
          <entry><title>E</title><id>e</id><author><name>Entry Author</name></author><link rel="enclosure" href="/e.m4a"/></entry></feed>
          """)
        XCTAssertEqual(atom.author, "Atom Author")
        XCTAssertEqual(atom.description, "Atom subtitle")
        let bare = try parse("<rss><channel><title>Bare</title><item><title>One</title><enclosure url='a.mp3'/></item></channel></rss>")
        XCTAssertNil(bare.author); XCTAssertNil(bare.description)
    }

    func testMalformedNonFeedsEntitiesAndOversizedInputFail() throws {
        for xml in ["<rss><channel>", "<html><title>Not RSS</title></html>",
            "<!DOCTYPE rss [<!ENTITY bad SYSTEM 'file:///etc/passwd'>]><rss><channel><title>&bad;</title></channel></rss>",
            "<!DOCTYPE rss [<!ENTITY bad 'expanded'>]><rss><channel><title>&bad;</title></channel></rss>"] {
            XCTAssertThrowsError(try parse(xml), xml)
        }
        XCTAssertThrowsError(try RSSParser.parse(Data(repeating: 32, count: RSSParser.maximumBytes + 1), baseURL: base))
        let invalid = try parse("<rss><channel><title>Feed</title><item><title>Secret</title><enclosure url='https://key:secret@example.com/a'/></item></channel></rss>")
        XCTAssertEqual(invalid.episodes.count, 0)
        XCTAssertEqual(invalid.skippedItems, 1)
    }

    func testConditionalRequestAndInvalidAddress() throws {
        let request = try FeedClient.request(url: base.absoluteString, etag: "\"abc\"", lastModified: "Thu, 24 Sep 2026 12:00:00 GMT")
        XCTAssertEqual(request.value(forHTTPHeaderField: "If-None-Match"), "\"abc\"")
        XCTAssertEqual(request.value(forHTTPHeaderField: "If-Modified-Since"), "Thu, 24 Sep 2026 12:00:00 GMT")
        XCTAssertEqual(request.httpMethod, "GET")
        XCTAssertThrowsError(try FeedClient.request(url: "file:///etc/passwd"))
    }
}
