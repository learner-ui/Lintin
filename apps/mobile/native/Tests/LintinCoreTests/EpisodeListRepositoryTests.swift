import XCTest
@testable import LintinCore

extension LibraryDatabaseTests {
    func testQueueListSaveMovesMembershipMergesSameNameAndReopens() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let ids = try seedQueue(db)
            let queue = try db.replaceQueue([ids[1],ids[0]], current: ids[1])
            let first = try db.saveQueueAsList(name: "  夜间\n 播放  ", expectedRevision: queue.revision)
            XCTAssertEqual(first.name, "夜间 播放")
            XCTAssertEqual(first.episodeIDs, [ids[1],ids[0]])
            XCTAssertEqual(try db.playbackQueue(), queue)
            XCTAssertEqual(try db.saveQueueAsList(name: first.name, expectedRevision: queue.revision), first)
            let updated = try db.replaceQueue([ids[2]], current: nil)
            let merged = try db.saveQueueAsList(name: first.name, expectedRevision: updated.revision)
            XCTAssertEqual(merged.id, first.id)
            XCTAssertEqual(merged.episodeIDs, [ids[1],ids[0],ids[2]])
            let other = try db.saveQueueAsList(name: "Other's list", expectedRevision: updated.revision)
            XCTAssertEqual(other.episodeIDs, [ids[2]])
            XCTAssertEqual(try db.episodeLists().first?.episodeIDs, [ids[1],ids[0]])
            XCTAssertEqual(try LibraryDatabase(url: url).episodeLists(), try db.episodeLists())
        }
    }

    func testListFailuresRollBackNewIdentityAndMovedMembership() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let ids = try seedQueue(db)
            let queue = try db.replaceQueue(ids, current: ids[0])
            let saved = try db.saveQueueAsList(name: "Preserve", expectedRevision: queue.revision)
            XCTAssertThrowsError(try db.saveQueueAsList(name: "Stale", expectedRevision: queue.revision - 1))
            XCTAssertThrowsError(try db.saveQueueAsList(name: " \n ", expectedRevision: queue.revision))
            try db.execute("CREATE TRIGGER reject_list BEFORE INSERT ON episode_list_memberships WHEN NEW.position=1 BEGIN SELECT RAISE(ABORT, 'test failure'); END")
            XCTAssertThrowsError(try db.saveQueueAsList(name: "Must roll back", expectedRevision: queue.revision))
            XCTAssertEqual(try db.episodeLists(), [saved])
            XCTAssertEqual(try db.playbackQueue(), queue)
            try db.execute("DROP TRIGGER reject_list")
            let empty = try db.replaceQueue([], current: nil)
            XCTAssertThrowsError(try db.saveQueueAsList(name: "Empty", expectedRevision: empty.revision))
            XCTAssertEqual(try db.episodeLists(), [saved])
        }
    }

    func testVersionElevenListMigrationPreservesPlaybackAndRollsBackOnFailure() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let ids = try seedQueue(db)
            let queue = try db.replaceQueue(ids, current: ids[0])
            try removeFeedImportsForLegacyFixture(db)
            try db.execute("DROP TABLE episode_list_memberships")
            try db.execute("DROP TABLE episode_lists")
            try db.execute("DROP TABLE audio_import_metadata")
            try db.execute("PRAGMA user_version=11")
            // A conflicting legacy object makes the second CREATE fail after the first has run.
            try db.execute("CREATE VIEW episode_list_memberships AS SELECT id FROM episodes")
            XCTAssertThrowsError(try LibraryDatabase(url: url))
            XCTAssertEqual(try db.query("PRAGMA user_version"), [["11"]])
            XCTAssertEqual(try db.query("SELECT name FROM sqlite_master WHERE name='episode_lists'"), [])
            XCTAssertEqual(try db.playbackQueue(), queue)
            try db.execute("DROP VIEW episode_list_memberships")
            let migrated = try LibraryDatabase(url: url)
            XCTAssertEqual(try migrated.query("PRAGMA user_version"), [["47"]])
            XCTAssertEqual(try migrated.playbackQueue(), queue)
            XCTAssertEqual(try migrated.episodeLists(), [])
        }
    }
}
