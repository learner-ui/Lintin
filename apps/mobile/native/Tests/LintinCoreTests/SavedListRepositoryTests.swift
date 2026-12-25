import XCTest
@testable import LintinCore

extension LibraryDatabaseTests {
    func testTypedListEditingMovesOrderingAndDeletionPreserveContent() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let ids = try seedQueue(db)
            let queue = try db.replaceQueue(ids, current: ids[0])
            let first = try db.createSavedList(name: "  阅读\n列表 ", kind: .episodes, description: "说明", icon: "book")
            XCTAssertEqual(first.name, "阅读 列表")
            let second = try db.createSavedList(name: "第二个", kind: .episodes)
            for id in ids { _ = try db.moveEpisodeToList(episodeID: id, listID: first.id) }
            let reordered = try db.reorderListEpisodes(listID: first.id, episodeIDs: ids.reversed(), expectedIDs: ids)
            XCTAssertEqual(reordered.episodeIDs, Array(ids.reversed()))
            XCTAssertThrowsError(try db.reorderListEpisodes(listID: first.id, episodeIDs: ids, expectedIDs: ids))
            XCTAssertThrowsError(try db.reorderListEpisodes(listID: first.id, episodeIDs: [ids[0], ids[0]], expectedIDs: reordered.episodeIDs))
            _ = try db.moveEpisodeToList(episodeID: ids[0], listID: second.id)
            _ = try db.removeListEpisode(episodeID: ids[0], listID: first.id)
            XCTAssertEqual(try db.savedList(id: second.id).episodeIDs, [ids[0]])
            let renamed = try db.updateSavedList(id: first.id, name: "新名字", description: nil, icon: "heart")
            XCTAssertEqual(renamed.kind, .episodes); XCTAssertEqual(renamed.icon, "heart")
            XCTAssertEqual(try LibraryDatabase(url: url).savedList(id: first.id), renamed)
            let shared = try db.savedListShareText(id: first.id)
            XCTAssertTrue(shared.hasPrefix("新名字"))
            XCTAssertTrue(shared.contains("• "))
            XCTAssertFalse(shared.contains("localhost"))
            XCTAssertThrowsError(try db.savedListShareText(id: 99999))
            XCTAssertThrowsError(try db.updateSavedList(id: first.id, name: second.name, description: nil, icon: "book"))
            XCTAssertEqual(try db.savedList(id: first.id), renamed)
            try db.deleteSavedList(id: first.id)
            XCTAssertEqual(try db.playbackQueue(), queue)
            XCTAssertEqual(try db.episodes().count, ids.count)
            XCTAssertEqual(try db.savedList(id: second.id).episodeIDs, [ids[0]])
        }
    }

    func testTypedListMismatchAndFailedMoveLeaveOriginalMembership() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url), ids = try seedQueue(db)
            let queue = try db.replaceQueue(ids, current: nil)
            let first = try db.saveQueueAsList(name: "Episodes", expectedRevision: queue.revision)
            XCTAssertEqual(first.kind, .episodes)
            let podcasts = try db.createSavedList(name: "Podcasts", kind: .podcasts)
            XCTAssertThrowsError(try db.moveEpisodeToList(episodeID: ids[0], listID: podcasts.id))
            let namesake = try db.saveQueueAsList(name: podcasts.name, expectedRevision: queue.revision)
            XCTAssertNotEqual(namesake.id, podcasts.id)
            XCTAssertEqual(namesake.kind, .episodes)
            XCTAssertEqual(namesake.episodeIDs, ids)
            let target = try db.createSavedList(name: "Target", kind: .episodes)
            try db.execute("CREATE TRIGGER reject_move BEFORE INSERT ON episode_list_memberships BEGIN SELECT RAISE(ABORT,'fixture'); END")
            XCTAssertThrowsError(try db.moveEpisodeToList(episodeID: ids[0], listID: target.id))
            XCTAssertEqual(try db.savedList(id: namesake.id), namesake)
            XCTAssertEqual(try db.savedList(id: first.id).episodeIDs, [])
            XCTAssertEqual(try db.savedList(id: target.id).episodeIDs, [])
        }
    }

    func testSameNameIsScopedToKindAndRenameDeleteStayIndependent() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url), ids = try seedQueue(db)
            let episodes = try db.createSavedList(name: "同名", kind: .episodes)
            let podcasts = try db.createSavedList(name: "同名", kind: .podcasts)
            let clips = try db.createSavedList(name: "同名", kind: .clips)
            XCTAssertEqual(Set([episodes.id, podcasts.id, clips.id]).count, 3)
            for kind in [SavedListKind.episodes, .podcasts, .clips] {
                XCTAssertThrowsError(try db.createSavedList(name: " 同名 ", kind: kind))
            }
            _ = try db.moveEpisodeToList(episodeID: ids[0], listID: episodes.id)
            _ = try db.updateSavedList(id: podcasts.id, name: "改名", description: "保留", icon: "book")
            XCTAssertEqual(try db.savedList(id: episodes.id).episodeIDs, [ids[0]])
            _ = try db.updateSavedList(id: podcasts.id, name: "同名", description: nil, icon: "book")
            try db.deleteSavedList(id: podcasts.id)
            let reopened = try LibraryDatabase(url: url)
            XCTAssertEqual(try reopened.savedList(id: episodes.id).episodeIDs, [ids[0]])
            XCTAssertEqual(try reopened.savedList(id: clips.id).name, "同名")
            try reopened.execute("UPDATE list_metadata SET kind=NULL WHERE list_id=?", [String(episodes.id)])
            XCTAssertThrowsError(try reopened.createSavedList(name: "同名", kind: .episodes))
            XCTAssertNoThrow(try reopened.createSavedList(name: "同名", kind: .podcasts))
        }
    }

    func testVersion38ListMigrationPreservesAllChildrenAndReopen() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url), ids = try seedQueue(db)
            let list = try db.createSavedList(name: "旧混合列表", kind: .episodes, description: "保留", icon: "book")
            try db.execute("UPDATE list_metadata SET kind=NULL WHERE list_id=?", [String(list.id)])
            _ = try db.moveEpisodeToList(episodeID: ids[0], listID: list.id)
            let podcastID = try XCTUnwrap(db.episode(id: ids[0])?.podcastID)
            _ = try db.movePodcastToList(podcastID: podcastID, listID: list.id)
            let clipID = String(repeating: "a", count: 32)
            try db.execute("INSERT INTO clips(id,episode_id,start_seconds,end_seconds,title,file_name,byte_count,duration_seconds,created_at) VALUES(?,?,0,1,'fixture','fixture.m4a',1,1,'2026-09-30')", [clipID, String(ids[0])])
            try db.execute("INSERT INTO clip_list_memberships VALUES(?,?,?,?)", [clipID, String(list.id), "2026-09-30", "2026-09-30"])
            let tables = ["episode_lists", "list_metadata", "episode_list_memberships", "podcast_list_memberships", "clip_list_memberships"]
            let before = try tables.map { try db.query("SELECT * FROM \($0)") }
            try db.execute("CREATE UNIQUE INDEX fixture_old_global_name ON episode_lists(name)")
            try db.execute("PRAGMA user_version=38")
            let migrated = try LibraryDatabase(url: url)
            for (index, table) in tables.enumerated() { XCTAssertEqual(try migrated.query("SELECT * FROM \(table)"), before[index]) }
            XCTAssertEqual(try migrated.query("PRAGMA foreign_key_check"), [])
            XCTAssertNoThrow(try migrated.createSavedList(name: list.name, kind: .podcasts))
            XCTAssertEqual(try LibraryDatabase(url: url).savedList(id: list.id).episodeIDs, [ids[0]])
        }
    }

    func testVersion26MigrationKeepsLegacyIdentityAndKindAcrossRename() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url), ids = try seedQueue(db)
            let queue = try db.replaceQueue(ids, current: nil)
            let first = try db.saveQueueAsList(name: "Legacy", expectedRevision: queue.revision)
            try db.execute("DROP TABLE list_metadata")
            try db.execute("PRAGMA user_version=26")
            let migrated = try LibraryDatabase(url: url)
            let legacy = try migrated.savedList(id: first.id)
            XCTAssertNil(legacy.kind); XCTAssertEqual(legacy.episodeIDs, ids)
            let renamed = try migrated.updateSavedList(id: first.id, name: "旧列表改名", description: "保留身份", icon: "book")
            XCTAssertNil(renamed.kind); XCTAssertEqual(renamed.id, first.id)
            XCTAssertEqual(renamed.episodeIDs, ids)
            XCTAssertEqual(try migrated.query("PRAGMA user_version"), [["47"]])
        }
    }
}
