import XCTest
@testable import LintinCore

extension LibraryDatabaseTests {
    func testPodcastDetailMetadataAndNotificationPreferenceRoundTrip() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let feed = "https://example.test/detail"
            let id = try db.saveFeed(feedURL: feed, title: "详情", author: "主播", description: "<p>简介</p>",
                                     episodes: [.init(guid: "a", title: "一"), .init(guid: "b", title: "二")], refreshedAt: 1)
            var podcast = try db.podcast(id: id)
            XCTAssertEqual(podcast.author, "主播"); XCTAssertEqual(podcast.description, "<p>简介</p>")
            XCTAssertFalse(podcast.notifications_enabled); XCTAssertFalse(podcast.starred)
            XCTAssertEqual(podcast.library_episode_count, 2)
            // A later response without channel metadata keeps the saved values; a new value replaces them.
            _ = try db.saveFeed(feedURL: feed, title: "详情更新", episodes: [], refreshedAt: 2)
            podcast = try db.podcast(id: id)
            XCTAssertEqual(podcast.title, "详情更新"); XCTAssertEqual(podcast.author, "主播"); XCTAssertEqual(podcast.description, "<p>简介</p>")
            _ = try db.saveFeed(feedURL: feed, title: "详情更新", author: "新主播", episodes: [], refreshedAt: 3)
            XCTAssertEqual(try db.podcast(id: id).author, "新主播")

            try db.setListPodcastState(podcastID: id, starred: nil, following: nil, notifications: true)
            try db.setListPodcastState(podcastID: id, starred: true, following: nil)
            let reopened = try LibraryDatabase(url: url)
            podcast = try reopened.podcast(id: id)
            XCTAssertTrue(podcast.notifications_enabled); XCTAssertTrue(podcast.starred); XCTAssertFalse(podcast.following)
            try reopened.setListPodcastState(podcastID: id, starred: nil, following: nil, notifications: false)
            XCTAssertFalse(try reopened.podcast(id: id).notifications_enabled)
            XCTAssertTrue(try reopened.podcast(id: id).starred)
            XCTAssertThrowsError(try reopened.setListPodcastState(podcastID: id, starred: nil, following: nil, notifications: nil))

            let first = try XCTUnwrap(reopened.podcastEpisodes(id: id, offset: 0, limit: 10, oldestFirst: false).first)
            try reopened.execute("UPDATE episode_user_state SET in_library=0 WHERE episode_id=?", [String(first.id)])
            XCTAssertEqual(try reopened.podcast(id: id).library_episode_count, 1)
            XCTAssertEqual(try reopened.podcast(id: id).episode_count, 2)
        }
    }

    func testSchemaTwentyNineUpgradeKeepsPodcastStateAndFailedUpgradeRollsBack() throws {
        try withDatabase { url in
            var podcastID = 0
            do {
                let db = try LibraryDatabase(url: url)
                podcastID = try db.saveFeed(feedURL: "https://example.test/v29", title: "旧库", episodes: [.init(guid: "a", title: "一")], refreshedAt: 1)
                try db.setListPodcastState(podcastID: podcastID, starred: true, following: nil)
                try db.execute("ALTER TABLE podcasts DROP COLUMN author")
                try db.execute("ALTER TABLE podcasts DROP COLUMN description")
                try db.execute("ALTER TABLE podcasts DROP COLUMN resolved_at")
                try db.execute("ALTER TABLE podcast_user_state DROP COLUMN notifications_enabled")
                for table in ["clip_list_memberships", "clip_file_operations", "clips"] { try db.execute("DROP TABLE \(table)") }
                try db.execute("PRAGMA user_version=29")
            }
            let upgraded = try LibraryDatabase(url: url)
            XCTAssertEqual(try upgraded.query("PRAGMA user_version"), [["47"]])
            let podcast = try upgraded.podcast(id: podcastID)
            XCTAssertTrue(podcast.starred); XCTAssertFalse(podcast.notifications_enabled)
            XCTAssertNil(podcast.author); XCTAssertNil(podcast.description); XCTAssertEqual(podcast.episode_count, 1)
            XCTAssertNil(podcast.resolved_at, "a first-save time that was never recorded must not be invented")
            XCTAssertEqual(try upgraded.query("PRAGMA integrity_check"), [["ok"]])
        }
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            _ = try db.saveFeed(feedURL: "https://example.test/broken", title: "保留", episodes: [], refreshedAt: 1)
            try db.execute("ALTER TABLE podcasts DROP COLUMN author")
            try db.execute("ALTER TABLE podcasts DROP COLUMN description")
            try db.execute("ALTER TABLE podcasts DROP COLUMN resolved_at")
            for table in ["clip_list_memberships", "clip_file_operations", "clips"] { try db.execute("DROP TABLE \(table)") }
            try db.execute("DROP TABLE podcast_user_state")
            try db.execute("PRAGMA user_version=29")
            XCTAssertThrowsError(try LibraryDatabase(url: url))
            XCTAssertEqual(try db.query("PRAGMA user_version"), [["29"]])
            XCTAssertTrue(try db.query("SELECT name FROM pragma_table_info('podcasts') WHERE name='author'").isEmpty)
            XCTAssertEqual(try db.query("SELECT title FROM podcasts"), [["保留"]])
        }
    }

    func testLibraryPodcastsFollowDesktopMembershipAndKeepFirstSaveTime() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let followed = try db.saveFeed(feedURL: "https://example.test/followed", title: "关注", episodes: [
                .init(guid: "a", title: "一", publishedAt: "2026-09-01T00:00:00Z")], refreshedAt: 1_790_000_000, subscribe: true)
            let starred = try db.saveFeed(feedURL: "https://example.test/starred", title: "收藏", episodes: [
                .init(guid: "a", title: "一", publishedAt: "2026-09-03T00:00:00Z")], refreshedAt: 1_790_000_100)
            let notified = try db.saveFeed(feedURL: "https://example.test/notified", title: "提醒", episodes: [], refreshedAt: 1_790_000_200)
            let listed = try db.saveFeed(feedURL: "https://example.test/listed", title: "列表", episodes: [
                .init(guid: "a", title: "一", publishedAt: "2026-09-02T00:00:00Z")], refreshedAt: 1_790_000_300)
            _ = try db.saveFeed(feedURL: "https://example.test/imported-only", title: "仅导入", episodes: [
                .init(guid: "a", title: "一", publishedAt: "2026-09-04T00:00:00Z")], refreshedAt: 1_790_000_400)
            try db.setListPodcastState(podcastID: starred, starred: true, following: nil)
            try db.setListPodcastState(podcastID: notified, starred: nil, following: nil, notifications: true)
            _ = try db.movePodcastToList(podcastID: listed, listID: try db.createSavedList(name: "播客", kind: .podcasts).id)
            try db.execute("INSERT INTO podcasts(feed_url,title,subscribed) VALUES(?,?,1)", [LibraryDatabase.importedFeed, "本地音频"])
            // Newest publication first; a podcast without episodes sorts after dated ones.
            XCTAssertEqual(try db.libraryPodcasts().map(\.id), [starred, listed, followed, notified])
            XCTAssertEqual(try db.podcast(id: followed).resolved_at, "2026-09-21T14:13:20.000Z")
            _ = try db.saveFeed(feedURL: "https://example.test/followed", title: "关注更新", episodes: [], refreshedAt: 1_800_000_000)
            XCTAssertEqual(try db.podcast(id: followed).resolved_at, "2026-09-21T14:13:20.000Z", "refresh must not move the first-save time")
            try db.setListPodcastState(podcastID: followed, starred: nil, following: false)
            XCTAssertFalse(try db.libraryPodcasts().map(\.id).contains(followed))
        }
    }

    func testCatalogReadinessRequiresPublishedKnowledgeAndSourceTranscript() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let id = try db.saveFeed(feedURL: "https://example.test/ready", title: "就绪", episodes: [
                .init(guid: "transcript", title: "仅逐字稿", publishedAt: "2026-09-01T00:00:00Z"),
                .init(guid: "ready", title: "完整", publishedAt: "2026-09-02T00:00:00Z"),
                .init(guid: "ai", title: "仅AI", publishedAt: "2026-09-03T00:00:00Z"),
                .init(guid: "none", title: "未处理", publishedAt: "2026-09-04T00:00:00Z")
            ], refreshedAt: 1)
            let ids = try db.podcastEpisodes(id: id, offset: 0, limit: 10, oldestFirst: true).map(\.id)
            // Fixture rows only: the projection reads existence, so provenance tables are not needed here.
            try db.execute("PRAGMA foreign_keys=OFF")
            for (index, episode) in [ids[0], ids[1]].enumerated() {
                try db.execute("INSERT INTO transcript_assets(episode_id,task_id,revision,raw_json,raw_sha256,created_at) VALUES(?,?,1,'{}','x',1)",
                               [String(episode), "task-\(index)"])
            }
            for (index, episode) in [ids[1], ids[2]].enumerated() {
                try db.execute("INSERT INTO ai_current_bundles(episode_id,attempt_id,payload_json,published_at) VALUES(?,?,'{}',1)",
                               [String(episode), "attempt-\(index)"])
            }
            try db.execute("PRAGMA foreign_keys=ON")
            let rows = try db.podcastEpisodes(id: id, offset: 0, limit: 10, oldestFirst: true)
            XCTAssertEqual(rows.map(\.hasTranscript), [true, true, false, false])
            XCTAssertEqual(rows.map(\.workspaceReady), [false, true, false, false])
            XCTAssertEqual(try db.episode(id: ids[1])?.workspaceReady, true)
        }
    }

    func testFeedImportPublishesChannelMetadata() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let request = try FeedImportRequest(requestID: UUID().uuidString, url: "https://example.test/import", limit: 5,
                                                visibility: "private", confirmed: true)
            let feed = ParsedFeed(title: "导入", artworkURL: nil, episodes: [.init(guid: "a", title: "一")], skippedItems: 0,
                                  author: "导入作者", description: "导入简介")
            let result = try db.publishFeedImport(request, feed: feed, now: 1)
            let podcast = try db.podcast(id: result.podcastID)
            XCTAssertEqual(podcast.author, "导入作者"); XCTAssertEqual(podcast.description, "导入简介")
            XCTAssertFalse(podcast.following)
        }
    }
}
