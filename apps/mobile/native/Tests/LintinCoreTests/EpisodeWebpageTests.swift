import XCTest
@testable import LintinCore

extension LibraryDatabaseTests {
    func testEpisodeWebpagePersistsAndMissingRefreshLinkPreservesKnownPage() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let page = "https://example.com/episode/one#notes"
            let feed = "https://example.com/feed"
            try db.saveFeed(feedURL: feed, title: "Show", episodes: [.init(guid: "one", title: "One", audioURL: "https://example.com/one.mp3", webpageURL: page)], refreshedAt: 1)
            let episode = try XCTUnwrap(db.episodes().first)
            XCTAssertEqual(episode.webpageURL, page)
            try db.savePlayback(episodeID: episode.id, position: 42, updatedAt: 2)
            try db.saveFeed(feedURL: feed, title: "Show", episodes: [.init(guid: "one", title: "Updated")], refreshedAt: 3)
            let reopened = try LibraryDatabase(url: url, writer: db.writer)
            XCTAssertEqual(try reopened.episode(id: episode.id)?.webpageURL, page)
            XCTAssertEqual(try reopened.episodeMetadata(id: episode.id).episode?.webpageURL, page)
            XCTAssertEqual(try reopened.episode(id: episode.id)?.positionSeconds, 42)
            XCTAssertThrowsError(try db.saveFeed(feedURL: feed, title: "Show", episodes: [.init(guid: "bad", title: "Bad", webpageURL: "javascript:alert(1)")], refreshedAt: 4))
            XCTAssertEqual(try db.episodes().count, 1)
        }
    }

    func testVersion38PreservesContentAndSchedulesUnconditionalMetadataRefreshOnce() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            try db.saveFeed(feedURL: "https://example.com/feed", title: "Show", episodes: [.init(guid: "one", title: "One")], etag: "old", lastModified: "yesterday", refreshedAt: 1, subscribe: true)
            let id = try XCTUnwrap(db.episodes().first?.id)
            try db.savePlayback(episodeID: id, position: 42, updatedAt: 2)
            try db.execute("ALTER TABLE episodes DROP COLUMN webpage_url")
            try db.execute("PRAGMA user_version=37")
            let migrated = try LibraryDatabase(url: url, writer: db.writer)
            XCTAssertEqual(try migrated.query("PRAGMA user_version"), [["47"]])
            XCTAssertEqual(try migrated.episode(id: id)?.positionSeconds, 42)
            XCTAssertEqual(try migrated.episodes().count, 1)
            let subscription = try XCTUnwrap(migrated.subscriptions().first)
            XCTAssertTrue(subscription.subscribed)
            XCTAssertNil(subscription.etag); XCTAssertNil(subscription.lastModified); XCTAssertNil(subscription.lastRefreshAt)
            try migrated.recordNotModified(podcastID: subscription.id, refreshedAt: 5)
            let reopened = try LibraryDatabase(url: url, writer: db.writer)
            XCTAssertEqual(try reopened.subscriptions().first?.lastRefreshAt, 5)
            // Historical migration tests may reset version on an already-current schema.
            try reopened.execute("PRAGMA user_version=37")
            XCTAssertNoThrow(try LibraryDatabase(url: url, writer: db.writer))
        }
    }

    func testMigrationOnlyReconstructsOriginalLinksForKnownImportNamespaces() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let videoID = "AAAAAAAAAA1"
            for (feed, title) in [("https://example.com/feed", "RSS"), (YouTubeMedia.channelPrefix + "UC" + String(repeating: "a", count: 22), "YouTube")] {
                try db.saveFeed(feedURL: feed, title: title, episodes: [.init(guid: "youtube:" + videoID, title: title)], refreshedAt: 1)
            }
            try db.execute("PRAGMA user_version=37")
            let migrated = try LibraryDatabase(url: url, writer: db.writer)
            XCTAssertNil(try migrated.episodes().first { $0.title == "RSS" }?.webpageURL)
            XCTAssertEqual(try migrated.episodes().first { $0.title == "YouTube" }?.webpageURL, YouTubeMedia.watchPrefix + videoID)
        }
    }
}
