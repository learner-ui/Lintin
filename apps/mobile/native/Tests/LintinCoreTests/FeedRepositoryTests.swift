import XCTest
import SQLite3
@testable import LintinCore

extension LibraryDatabaseTests {
    func testVersion37RepairsFollowedCatalogOnlyAndPreservesExplicitRemoval() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let followed = try db.saveFeed(feedURL: "https://example.com/followed", title: "Followed", episodes: [
                .init(guid: "new", title: "September 29", publishedAt: "2026-09-29T00:00:00Z"),
                .init(guid: "removed", title: "Removed", publishedAt: "2026-09-28T00:00:00Z")], refreshedAt: 1, joinLibrary: false)
            _ = try db.saveFeed(feedURL: "https://example.com/public", title: "Public",
                episodes: [.init(guid: "public", title: "Public only")], refreshedAt: 1, joinLibrary: false)
            try db.execute("UPDATE podcasts SET subscribed=1 WHERE id=?", [String(followed)])
            try db.execute("UPDATE episode_user_state SET revision=1 WHERE episode_id IN (SELECT id FROM episodes WHERE guid='removed')")
            try db.execute("PRAGMA user_version=36")
            let migrated = try LibraryDatabase(url: url, writer: db.writer)
            XCTAssertEqual(try migrated.episodes(state: .updates).map(\.title), ["September 29"])
            XCTAssertEqual(try migrated.query("PRAGMA user_version"), [["47"]])
            let reopened = try LibraryDatabase(url: url, writer: db.writer)
            XCTAssertEqual(try reopened.episodes(state: .updates).map(\.title), ["September 29"])
            XCTAssertEqual(try reopened.query("SELECT COUNT(*) FROM episodes"), [["3"]])
        }
    }

    func testFollowingClaimsExistingDiscoveryEpisodesButNotUserRemovals() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let episodes: [FeedEpisode] = [
                .init(guid: "old", title: "September 1", publishedAt: "2026-09-01T00:00:00Z"),
                .init(guid: "new", title: "September 29", publishedAt: "2026-09-29T00:00:00Z")]
            let id = try db.saveFeed(feedURL: "https://example.com/catalog", title: "Catalog",
                episodes: episodes, refreshedAt: 1, joinLibrary: false)
            XCTAssertTrue(try db.episodes().isEmpty)
            try db.setSubscribed(podcastID: id, subscribed: true)
            XCTAssertEqual(try db.episodes(state: .updates).map(\.title), ["September 29", "September 1"])
            let newest = try XCTUnwrap(db.episodes().first)
            try db.execute("UPDATE episode_user_state SET in_library=0,in_inbox=0,revision=revision+1 WHERE episode_id=?", [String(newest.id)])
            try db.recordNotModified(podcastID: id, refreshedAt: 2)
            XCTAssertEqual(try db.episodes(state: .updates).map(\.title), ["September 1"])
            // Upgrade recovery: a formerly followed feed can already hold unclaimed catalog rows.
            try db.execute("UPDATE episode_user_state SET in_library=0,in_inbox=0 WHERE revision=0")
            try db.recordNotModified(podcastID: id, refreshedAt: 3)
            XCTAssertEqual(try db.episodes(state: .updates).map(\.title), ["September 1"])
            _ = try db.saveFeed(feedURL: "https://example.com/catalog", title: "Catalog", episodes: episodes, refreshedAt: 4, subscribe: true)
            XCTAssertEqual(try db.episodes(state: .updates).map(\.title), ["September 1"])
        }
    }
    func testRefreshKeepsIdentityHistoryAndUnsubscribedStateAcrossReopen() throws {
        try withDatabase { url in
            var savedID = 0
            do {
                let db = try LibraryDatabase(url: url)
                let podcast = try db.saveFeed(feedURL: "https://example.com/feed", title: "播客",
                    episodes: [.init(guid: "old", title: "旧集"), .init(guid: "new", title: "新集")],
                    etag: "v1", refreshedAt: 1, subscribe: true)
                savedID = try XCTUnwrap(db.episodes().first { $0.title == "新集" }?.id)
                try db.savePlayback(episodeID: savedID, position: 42, updatedAt: 10)
                try db.setSubscribed(podcastID: podcast, subscribed: false)
                XCTAssertEqual(try db.saveFeed(feedURL: "https://example.com/feed", title: "新标题",
                    episodes: [.init(guid: "new", title: "修正集")], etag: "v2", refreshedAt: 2), podcast)
                XCTAssertEqual(try db.episodes().count, 2)
                try db.recordNotModified(podcastID: podcast, refreshedAt: 3)
            }
            let db = try LibraryDatabase(url: url)
            let episode = try XCTUnwrap(db.episodes().first { $0.id == savedID })
            XCTAssertEqual(episode.title, "修正集")
            XCTAssertEqual(episode.positionSeconds, 42)
            let subscription = try XCTUnwrap(db.subscriptions().first)
            XCTAssertFalse(subscription.subscribed)
            XCTAssertEqual(subscription.etag, "v2")
            XCTAssertEqual(subscription.lastRefreshAt, 3)
            XCTAssertEqual(try db.episodes().count, 2)
        }
    }

    func testInvalidFeedNeverPartiallyReplacesValidData() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            try db.saveFeed(feedURL: "https://example.com/feed", title: "original",
                episodes: [.init(guid: "one", title: "first")], refreshedAt: 1)
            for episodes: [FeedEpisode] in [
                [.init(guid: "two", title: "valid"), .init(guid: "bad", title: "bad", duration: -.infinity)],
                [.init(guid: "two", title: "a"), .init(guid: "two", title: "b")],
                [.init(guid: "bad", title: "bad", audioURL: "file:///etc/passwd")]
            ] {
                XCTAssertThrowsError(try db.saveFeed(feedURL: "https://example.com/feed", title: "changed",
                    episodes: episodes, refreshedAt: 2))
            }
            XCTAssertEqual(try db.subscriptions().first?.title, "original")
            XCTAssertEqual(try db.episodes().map(\.title), ["first"])
            XCTAssertThrowsError(try db.saveFeed(feedURL: "https://secret:password@example.com/feed",
                title: "bad", episodes: [], refreshedAt: 3))
            XCTAssertThrowsError(try db.setSubscribed(podcastID: 999, subscribed: true))
            XCTAssertThrowsError(try db.recordNotModified(podcastID: 999, refreshedAt: 2))
        }
    }

    func testPlaybackRejectsInvalidStateAndStaleCallbacks() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            try db.saveFeed(feedURL: "https://example.com/feed", title: "a",
                episodes: [.init(guid: "one", title: "first")], refreshedAt: 1)
            let id = try XCTUnwrap(db.episodes().first?.id)
            try db.savePlayback(episodeID: id, position: 50, updatedAt: 20)
            try db.savePlayback(episodeID: id, position: 3, updatedAt: 10)
            XCTAssertEqual(try db.episodes().first?.positionSeconds, 50)
            for position in [-1, Double.nan, Double.infinity] {
                XCTAssertThrowsError(try db.savePlayback(episodeID: id, position: position, updatedAt: 30))
            }
            XCTAssertThrowsError(try db.savePlayback(episodeID: 999, position: 1, updatedAt: 30))
            XCTAssertEqual(try db.episodes().first?.positionSeconds, 50)
            try db.savePlayback(episodeID: id, position: 0, updatedAt: 31)
            XCTAssertEqual(try db.episodes().first?.positionSeconds, 0)
        }
    }

    func testVersionOneMigrationPreservesExistingUserState() throws {
        try withDatabase { url in
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            var handle: OpaquePointer?
            XCTAssertEqual(sqlite3_open(url.path, &handle), SQLITE_OK)
            let schema = """
                CREATE TABLE podcasts(id INTEGER PRIMARY KEY,feed_url TEXT NOT NULL UNIQUE,title TEXT NOT NULL,artwork_url TEXT,subscribed INTEGER NOT NULL DEFAULT 1);
                CREATE TABLE episodes(id INTEGER PRIMARY KEY,podcast_id INTEGER REFERENCES podcasts(id),guid TEXT,title TEXT,audio_url TEXT,artwork_url TEXT,duration REAL,UNIQUE(podcast_id,guid));
                CREATE TABLE playback(episode_id INTEGER PRIMARY KEY REFERENCES episodes(id),position REAL,updated_at REAL);
                INSERT INTO podcasts VALUES(7,'https://example.com/feed','用户播客',NULL,1);
                INSERT INTO episodes VALUES(9,7,'old','历史节目',NULL,NULL,NULL);
                INSERT INTO playback VALUES(9,123,1);
                PRAGMA user_version=1;
                """
            XCTAssertEqual(sqlite3_exec(handle, schema, nil, nil, nil), SQLITE_OK)
            sqlite3_close(handle)
            let db = try LibraryDatabase(url: url)
            XCTAssertEqual(try db.query("PRAGMA user_version"), [["47"]])
            XCTAssertEqual(try db.episodes().first?.id, 9)
            XCTAssertEqual(try db.episodes().first?.positionSeconds, 123)
            XCTAssertEqual(try db.subscriptions().first?.title, "用户播客")
            XCTAssertNil(try db.subscriptions().first?.etag)
            XCTAssertEqual(try db.query("PRAGMA integrity_check"), [["ok"]])
        }
    }
}
