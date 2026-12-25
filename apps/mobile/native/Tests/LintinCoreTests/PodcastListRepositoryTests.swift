import XCTest
@testable import LintinCore

extension LibraryDatabaseTests {
    func testPodcastDetailAndPagesIncludeNonLibraryEpisodesWithStableOrder() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let id = try db.saveFeed(feedURL: "https://example.test/catalog", title: "目录", episodes: [
                .init(guid: "a", title: "旧集", publishedAt: "2026-09-20T00:00:00Z"),
                .init(guid: "b", title: "新集甲", publishedAt: "2026-09-27T00:00:00Z"),
                .init(guid: "c", title: "新集乙", publishedAt: "2026-09-27T00:00:00Z")
            ], refreshedAt: 1)
            let all = try db.podcastEpisodes(id: id, offset: 0, limit: 100, oldestFirst: false)
            XCTAssertEqual(all.map(\.title), ["新集乙", "新集甲", "旧集"])
            try db.execute("UPDATE episode_user_state SET in_library=0 WHERE episode_id=?", [String(all[0].id)])
            XCTAssertEqual(try db.podcastEpisodes(id: id, offset: 0, limit: 1, oldestFirst: false).map(\.id), [all[0].id])
            XCTAssertEqual(try db.podcastEpisodes(id: id, offset: 1, limit: 1, oldestFirst: false).map(\.id), [all[1].id])
            XCTAssertEqual(try db.podcastEpisodes(id: id, offset: 0, limit: 3, oldestFirst: true).map(\.id), all.reversed().map(\.id))
            XCTAssertEqual(try db.podcastEpisodes(id: id, offset: 3, limit: 3, oldestFirst: false), [])
            XCTAssertThrowsError(try db.podcastEpisodes(id: id, offset: -1, limit: 3, oldestFirst: false))
            XCTAssertThrowsError(try db.podcastEpisodes(id: id, offset: 0, limit: 101, oldestFirst: false))
            XCTAssertThrowsError(try db.podcast(id: id + 100))
            XCTAssertEqual(try db.podcast(id: id).episode_count, 3)
            XCTAssertNil(try db.podcast(id: id).list_id)
            let list = try db.createSavedList(name: "真实归属", kind: .podcasts)
            _ = try db.movePodcastToList(podcastID: id, listID: list.id)
            XCTAssertEqual(try db.podcast(id: id).list_id, list.id)
            XCTAssertEqual(try db.podcast(id: id).list_name, "真实归属")
        }
    }
    func testPodcastStarAndUnfollowPreserveListAndEpisodes() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url), ids = try seedQueue(db)
            let podcastID = try XCTUnwrap(db.query("SELECT podcast_id FROM episodes WHERE id=?", [String(ids[0])]).first?[0].flatMap(Int.init))
            let list = try db.createSavedList(name: "操作", kind: .podcasts)
            _ = try db.movePodcastToList(podcastID: podcastID, listID: list.id)
            XCTAssertFalse(try db.savedListPodcasts(listID: list.id)[0].starred)
            try db.setListPodcastState(podcastID: podcastID, starred: true, following: false)
            let reopened = try LibraryDatabase(url: url)
            let podcast = try reopened.savedListPodcasts(listID: list.id)[0]
            XCTAssertTrue(podcast.starred); XCTAssertFalse(podcast.following)
            XCTAssertEqual(try reopened.savedList(id: list.id).podcastIDs, [podcastID])
            XCTAssertEqual(try db.query("SELECT id FROM episodes ORDER BY id"), ids.sorted().map { [String($0)] })
            try db.setListPodcastState(podcastID: podcastID, starred: false, following: nil)
            XCTAssertFalse(try db.savedListPodcasts(listID: list.id)[0].starred)
            XCTAssertThrowsError(try db.setListPodcastState(podcastID: 999999, starred: true, following: nil))
        }
    }
    func testPodcastListMetadataUsesPersistedContentAndSurvivesReopen() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url), ids = try seedQueue(db)
            let podcastID = try XCTUnwrap(db.query("SELECT podcast_id FROM episodes WHERE id=?", [String(ids[0])]).first?[0].flatMap(Int.init))
            let list = try db.createSavedList(name: "播客资料", kind: .podcasts)
            XCTAssertEqual(try db.savedListPodcasts(listID: list.id), [])
            _ = try db.movePodcastToList(podcastID: podcastID, listID: list.id)
            try db.execute("UPDATE podcasts SET title='资料标题',artwork_url='https://example.test/cover.png',subscribed=0 WHERE id=?", [String(podcastID)])
            try db.execute("UPDATE episodes SET published_at='2026-09-27T00:00:00Z' WHERE id=?", [String(ids[0])])
            let rows = try LibraryDatabase(url: url).savedListPodcasts(listID: list.id)
            XCTAssertEqual(rows.count, 1)
            XCTAssertEqual(rows[0].id, podcastID)
            XCTAssertEqual(rows[0].title, "资料标题")
            XCTAssertEqual(rows[0].image_url, "https://example.test/cover.png")
            XCTAssertFalse(rows[0].following)
            XCTAssertGreaterThan(rows[0].episode_count, 0)
            XCTAssertEqual(rows[0].latest_published_at, "2026-09-27T00:00:00Z")
            _ = try db.removeListPodcast(podcastID: podcastID, listID: list.id)
            XCTAssertEqual(try db.savedListPodcasts(listID: list.id), [])
            XCTAssertThrowsError(try db.savedListPodcasts(listID: list.id + 100))
        }
    }
    func testPodcastMembershipMovesWithoutChangingSubscriptionOrEpisodeMembership() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url), ids = try seedQueue(db)
            let podcastID = try XCTUnwrap(db.query("SELECT podcast_id FROM episodes WHERE id=?", [String(ids[0])]).first?[0].flatMap(Int.init))
            let first = try db.createSavedList(name: "播客甲", kind: .podcasts)
            let second = try db.createSavedList(name: "播客乙", kind: .podcasts)
            let episodeList = try db.createSavedList(name: "单集", kind: .episodes)
            _ = try db.moveEpisodeToList(episodeID: ids[0], listID: episodeList.id)
            let subscriptions = try db.subscriptions()
            XCTAssertEqual(try db.movePodcastToList(podcastID: podcastID, listID: first.id).podcastIDs, [podcastID])
            XCTAssertEqual(try db.movePodcastToList(podcastID: podcastID, listID: first.id).podcastIDs, [podcastID])
            _ = try db.movePodcastToList(podcastID: podcastID, listID: second.id)
            XCTAssertEqual(try db.savedList(id: first.id).podcastIDs, [])
            _ = try db.removeListPodcast(podcastID: podcastID, listID: first.id)
            XCTAssertEqual(try db.savedList(id: second.id).podcastIDs, [podcastID])
            XCTAssertThrowsError(try db.movePodcastToList(podcastID: podcastID, listID: episodeList.id))
            XCTAssertTrue(try db.savedListShareText(id: second.id).contains("https://"))
            XCTAssertEqual(try LibraryDatabase(url: url).savedList(id: second.id).podcastIDs, [podcastID])
            try db.deleteSavedList(id: second.id)
            XCTAssertEqual(try db.subscriptions(), subscriptions)
            XCTAssertEqual(try db.savedList(id: episodeList.id).episodeIDs, [ids[0]])
        }
    }

    func testLegacyMixedListRetainsSingleIdentityAndFailedMoveRollsBack() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url), ids = try seedQueue(db)
            let podcastID = try XCTUnwrap(db.query("SELECT podcast_id FROM episodes WHERE id=?", [String(ids[0])]).first?[0].flatMap(Int.init))
            let legacy = try db.createSavedList(name: "旧身份", kind: .episodes)
            try db.execute("UPDATE list_metadata SET kind=NULL WHERE list_id=?", [String(legacy.id)])
            _ = try db.moveEpisodeToList(episodeID: ids[0], listID: legacy.id)
            _ = try db.movePodcastToList(podcastID: podcastID, listID: legacy.id)
            let target = try db.createSavedList(name: "目标", kind: .podcasts)
            try db.execute("CREATE TRIGGER reject_podcast_move BEFORE INSERT ON podcast_list_memberships BEGIN SELECT RAISE(ABORT,'fixture'); END")
            XCTAssertThrowsError(try db.movePodcastToList(podcastID: podcastID, listID: target.id))
            let result = try db.savedList(id: legacy.id)
            XCTAssertNil(result.kind); XCTAssertEqual(result.podcastIDs, [podcastID]); XCTAssertEqual(result.episodeIDs, [ids[0]])
            XCTAssertEqual(try db.savedList(id: target.id).podcastIDs, [])
        }
    }
}
