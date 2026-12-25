import XCTest
@testable import LintinCore

/// Reconstruct the real pre-v10 schema; used only inside disposable migration fixtures.
func removeLibraryMetadataForLegacyFixture(_ db: LibraryDatabase) throws {
    try removeLibraryUserStateForLegacyFixture(db)
    try db.execute("ALTER TABLE episodes DROP COLUMN published_at")
    try db.execute("ALTER TABLE episodes DROP COLUMN description")
}

extension LibraryDatabaseTests {
    func testLegacyFeedDatesMigrateToChronologicalOrderWithoutChangingUserState() throws {
        try withDatabase { url in
            do {
                let db = try LibraryDatabase(url: url)
                try db.saveFeed(feedURL: "https://example.com/feed", title: "播客", episodes: [
                    .init(guid: "old", title: "Old"), .init(guid: "new", title: "New"),
                    .init(guid: "middle", title: "Middle")
                ], refreshedAt: 1, subscribe: true)
                try db.execute("UPDATE episodes SET published_at='Wed, 02 Sep 2026 08:00:00 +0800' WHERE guid='old'")
                try db.execute("UPDATE episodes SET published_at='Tue, 29 Sep 2026 08:00:00 +0800' WHERE guid='new'")
                try db.execute("UPDATE episodes SET published_at='2026-09-28T10:00:00+08:00' WHERE guid='middle'")
                try db.savePlayback(episodeID: 1, position: 42, updatedAt: 20)
                try db.execute("PRAGMA user_version=34")
            }
            for _ in 0..<2 {
                let db = try LibraryDatabase(url: url)
                XCTAssertEqual(try db.episodes().map(\.title), ["New", "Middle", "Old"])
                XCTAssertEqual(try db.podcastEpisodes(id: 1, offset: 0, limit: 10, oldestFirst: false).map(\.title), ["New", "Middle", "Old"])
                XCTAssertEqual(try db.episode(id: 1)?.positionSeconds, 42)
                XCTAssertEqual(try db.query("PRAGMA user_version"), [["47"]])
            }
        }
    }
    func testVersionNineMetadataMigrationRetainsIdentitiesQueueAndPlayback() throws {
        try withDatabase { url in
            do {
                let db = try LibraryDatabase(url: url)
                try db.saveFeed(feedURL: "https://example.com/feed", title: "播客", episodes: [
                    .init(guid: "one", title: "历史集", audioURL: "https://example.com/audio.mp3")
                ], refreshedAt: 1, subscribe: true)
                try db.savePlayback(episodeID: 1, position: 42, updatedAt: 20)
                _ = try db.replaceQueue([1], current: 1)
                _ = try db.reserveDownload(episodeID: 1)
                try removeLibraryMetadataForLegacyFixture(db)
                try db.execute("PRAGMA user_version=9")
            }
            for _ in 0..<2 {
                let db = try LibraryDatabase(url: url)
                let episode = try XCTUnwrap(db.episodes().first)
                XCTAssertEqual(episode.id, 1); XCTAssertEqual(episode.podcastID, 1)
                XCTAssertEqual(episode.positionSeconds, 42); XCTAssertEqual(episode.lastPlayedAt, 20)
                XCTAssertNil(episode.publishedAt); XCTAssertNil(episode.description)
                XCTAssertEqual(try db.playbackQueue().currentEpisodeID, 1)
                XCTAssertEqual(try db.downloads().count, 1)
                XCTAssertEqual(try db.query("PRAGMA user_version"), [["47"]])
                XCTAssertEqual(try db.query("PRAGMA integrity_check"), [["ok"]])
            }
        }
    }

    func testParsedMetadataPersistsUpdatesAndSurvivesMetadataOnlyRefresh() throws {
        try withDatabase { url in
            let xml = """
                <rss><channel><title>播客</title><item><title>单集</title><guid>stable</guid>
                <pubDate>Sat, 26 Sep 2026 08:00:00 +0800</pubDate>
                <description><![CDATA[原文 &amp; <b>简介</b>]]></description>
                <enclosure url="https://example.com/one.mp3"/></item></channel></rss>
                """
            let feed = try RSSParser.parse(Data(xml.utf8), baseURL: URL(string: "https://example.com/feed")!)
            do {
                let db = try LibraryDatabase(url: url)
                try db.saveFeed(feedURL: "https://example.com/feed", title: feed.title, episodes: feed.episodes, refreshedAt: 1)
                try db.savePlayback(episodeID: 1, position: 42, updatedAt: 20)
            }
            let db = try LibraryDatabase(url: url)
            let initial = try XCTUnwrap(db.episodes().first)
            XCTAssertEqual(initial.publishedAt, "2026-09-26T00:00:00.000Z")
            XCTAssertEqual(initial.description, "原文 &amp; <b>简介</b>")
            try db.saveFeed(feedURL: "https://example.com/feed", title: "播客", episodes: [
                .init(guid: "stable", title: "修正标题", publishedAt: "2026-09-25T22:00:00Z", description: "新简介")
            ], refreshedAt: 2)
            try db.saveFeed(feedURL: "https://example.com/feed", title: "播客", episodes: [
                .init(guid: "stable", title: "仅标题")
            ], refreshedAt: 3)
            try db.recordNotModified(podcastID: 1, refreshedAt: 4)
            let updated = try XCTUnwrap(db.episodes().first)
            XCTAssertEqual(updated.id, initial.id); XCTAssertEqual(updated.positionSeconds, 42)
            XCTAssertEqual(updated.publishedAt, "2026-09-25T22:00:00.000Z")
            XCTAssertEqual(updated.description, "新简介")
            XCTAssertThrowsError(try db.saveFeed(feedURL: "https://example.com/feed", title: "bad", episodes: [
                .init(guid: "stable", title: "must rollback", publishedAt: "not a date")
            ], refreshedAt: 5))
            XCTAssertEqual(try db.episodes().first, updated)
        }
    }
}

extension RSSParserTests {
    func testAtomMetadataPrefersPublicationOverUpdateAndPreservesNestedText() throws {
        let feed = try parse("""
            <feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title><entry><title>One</title><id>one</id>
            <updated>2026-09-26T18:00:00Z</updated><published>2026-09-25T12:30:15.125+02:00</published>
            <content>Fallback content</content><summary type="xhtml"><div>前文 <b>重点</b> 后文</div></summary>
            <extension><published>2020-01-01T00:00:00Z</published><summary>Injected</summary></extension>
            <link rel="enclosure" href="/audio.mp3"/></entry></feed>
            """)
        XCTAssertEqual(feed.episodes.first?.publishedAt, "2026-09-25T10:30:15.125Z")
        XCTAssertEqual(feed.episodes.first?.description, "前文 重点 后文")
    }

    func testAbsentMalformedAndFallbackDatesNeverUseTheCurrentClock() throws {
        for value in ["", "tomorrow", "31 Feb 2026 12:00:00 GMT", "not-a-date"] {
            XCTAssertNil(FeedPublicationDate.normalize(value))
        }
        let feed = try parse("""
            <feed><title>Atom</title>
            <entry><title>One</title><updated>2026-09-26T00:00:00Z</updated><link rel="enclosure" href="/1.mp3"/><content>Fallback</content></entry>
            <entry><title>Two</title><published>invalid</published><link rel="enclosure" href="/2.mp3"/></entry>
            <entry><title>Three</title><link rel="enclosure" href="/3.mp3"/></entry>
            </feed>
            """)
        XCTAssertEqual(feed.episodes[0].publishedAt, "2026-09-26T00:00:00.000Z")
        XCTAssertEqual(feed.episodes[0].description, "Fallback")
        XCTAssertNil(feed.episodes[1].publishedAt); XCTAssertNil(feed.episodes[2].publishedAt)
    }
}
