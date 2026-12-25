import XCTest
@testable import LintinCore

extension LibraryDatabaseTests {
    func testReorderPreservesCurrentProgressAndRejectsStaleOrPartialDrag() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let ids = try seedQueue(db)
            let initial = try db.replaceQueue(ids, current: ids[1])
            try db.savePlayback(episodeID: ids[1], position: 42, updatedAt: 2)
            let reordered = try db.reorderQueue([ids[2], ids[0]], expectedRevision: initial.revision)
            XCTAssertEqual(reordered.episodeIDs, [ids[1], ids[2], ids[0]])
            XCTAssertEqual(reordered.currentEpisodeID, ids[1])
            XCTAssertEqual(reordered.nextID, ids[2])
            XCTAssertEqual(reordered.revision, initial.revision + 1)
            XCTAssertEqual(try db.playbackSource(episodeID: ids[1]).position, 42)
            // A storage failure halfway through replacement must roll back both order and revision.
            try db.execute("CREATE TRIGGER reject_queue_order BEFORE INSERT ON playback_queue WHEN NEW.position=1 BEGIN SELECT RAISE(ABORT, 'test failure'); END")
            XCTAssertThrowsError(try db.reorderQueue([ids[0], ids[2]], expectedRevision: reordered.revision))
            XCTAssertEqual(try db.playbackQueue(), reordered)
            try db.execute("DROP TRIGGER reject_queue_order")
            XCTAssertEqual(try db.reorderQueue([ids[2], ids[0]], expectedRevision: reordered.revision), reordered)
            for invalid in [[ids[0]], [ids[0], ids[0]], ids, [ids[0], 999]] {
                XCTAssertThrowsError(try db.reorderQueue(invalid, expectedRevision: reordered.revision))
                XCTAssertEqual(try db.playbackQueue(), reordered)
            }
            XCTAssertThrowsError(try db.reorderQueue([ids[0], ids[2]], expectedRevision: initial.revision)) {
                guard case PlaybackQueueError.staleRevision = $0 else { return XCTFail("Expected version conflict") }
            }
            XCTAssertEqual(try LibraryDatabase(url: url).playbackQueue(), reordered)
            let unselected = try db.replaceQueue(ids, current: nil)
            XCTAssertEqual(try db.reorderQueue(ids.reversed(), expectedRevision: unselected.revision).episodeIDs, ids.reversed())
            let empty = try db.replaceQueue([], current: nil)
            XCTAssertEqual(try db.reorderQueue([], expectedRevision: empty.revision), empty)
        }
    }

    func testQueueRevisionSurvivesReopenAndFailedWritesDoNotAdvance() throws {
        try withDatabase { url in
            var revision = 0
            do {
                let db = try LibraryDatabase(url: url)
                let ids = try seedQueue(db)
                XCTAssertEqual(try db.playbackQueue().revision, 0)
                let first = try db.replaceQueue(ids, current: ids[0])
                let second = try db.enqueue(ids[2], next: true)
                XCTAssertGreaterThan(second.revision, first.revision)
                XCTAssertThrowsError(try db.replaceQueue([999], current: nil))
                XCTAssertEqual(try db.playbackQueue(), second)
                revision = second.revision
            }
            let db = try LibraryDatabase(url: url)
            XCTAssertEqual(try db.playbackQueue().revision, revision)
            XCTAssertGreaterThan(try db.replaceQueue([], current: nil).revision, revision)
        }
    }

    func testV3QueueMigrationPreservesSelectionAndProgress() throws {
        try withDatabase { url in
            do {
                let db = try LibraryDatabase(url: url)
                _ = try seedQueue(db)
                _ = try db.replaceQueue([1,2], current: 1)
                try db.savePlayback(episodeID: 1, position: 42, updatedAt: 2)
                // Recreate the exact v3 session table, keeping existing queue and playback rows.
                try db.execute("DROP TABLE downloads")
                try db.execute("DROP TABLE download_revision")
                try db.execute("DROP TABLE playback_session")
                try db.execute("CREATE TABLE playback_session(id INTEGER PRIMARY KEY CHECK(id=1), current_episode_id INTEGER REFERENCES episodes(id))")
                try db.execute("INSERT INTO playback_session VALUES(1,1)")
                try removeLibraryMetadataForLegacyFixture(db)
                try db.execute("PRAGMA user_version=3")
                try removeASRSchemaForLegacyFixture(db)
                try db.execute("DROP TABLE provider_profiles")
                try db.execute("DROP TABLE provider_secret_cleanup")
            }
            let migrated = try LibraryDatabase(url: url)
            XCTAssertEqual(try migrated.playbackQueue(), PlaybackQueue(episodeIDs: [1,2], currentEpisodeID: 1))
            XCTAssertEqual(try migrated.playbackSource(episodeID: 1).position, 42)
            XCTAssertEqual(try migrated.query("PRAGMA integrity_check"), [["ok"]])
            XCTAssertEqual(try migrated.enqueue(3, next: true).revision, 1)
        }
    }

    func seedQueue(_ db: LibraryDatabase) throws -> [Int] {
        try db.saveFeed(feedURL: "https://example.com/feed", title: "Feed", episodes:
            (1...3).map { FeedEpisode(guid: String($0), title: String($0), audioURL: "https://example.com/\($0).mp3") }, refreshedAt: 1)
        return try db.episodes().map(\.id).sorted()
    }

    func testQueueOrderingDedupCurrentAndReopen() throws {
        try withDatabase { url in
            var expected: PlaybackQueue?
            do {
                let db = try LibraryDatabase(url: url)
                let ids = try seedQueue(db)
                _ = try db.selectQueueEpisode(ids[0])
                _ = try db.enqueue(ids[1], next: false)
                _ = try db.enqueue(ids[2], next: true)
                _ = try db.enqueue(ids[2], next: true)
                _ = try db.enqueue(ids[0], next: false)
                XCTAssertEqual(try db.playbackQueue().episodeIDs, [ids[0], ids[2], ids[1]])
                XCTAssertEqual(try db.stepQueue(forward: true)?.episodeID, ids[2])
                expected = try db.playbackQueue()
            }
            let reopened = try LibraryDatabase(url: url)
            XCTAssertEqual(try reopened.playbackQueue(), expected)
            XCTAssertNotNil(expected?.previousID)
            XCTAssertNotNil(expected?.nextID)
        }
    }

    func testQueueBoundariesStaleCompletionAndInvalidReplacement() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let ids = try seedQueue(db)
            XCTAssertNil(try db.stepQueue(forward: true))
            _ = try db.replaceQueue(ids, current: ids[0])
            XCTAssertNil(try db.stepQueue(forward: false))
            XCTAssertNil(try db.stepQueue(forward: true, expectedCurrent: ids[1]))
            let saved = try db.playbackQueue()
            XCTAssertThrowsError(try db.replaceQueue([ids[0],999], current: ids[0]))
            XCTAssertThrowsError(try db.replaceQueue([ids[0],ids[0]], current: ids[0]))
            XCTAssertThrowsError(try db.removeQueuedEpisode(ids[0], expectedRevision: saved.revision - 1))
            XCTAssertEqual(try db.playbackQueue(), saved)
            _ = try db.stepQueue(forward: true)
            _ = try db.stepQueue(forward: true)
            XCTAssertNil(try db.stepQueue(forward: true))
            XCTAssertEqual(try db.playbackQueue().currentEpisodeID, ids[2])
            XCTAssertEqual(try db.stepQueue(forward: false)?.episodeID, ids[1])
            _ = try db.removeQueuedEpisode(ids[0])
            XCTAssertEqual(try db.playbackQueue().episodeIDs, [ids[1],ids[2]])
        }
    }

    func testRemoveCurrentAndClearKeepContentAndCheckpoint() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let ids = try seedQueue(db)
            let initial = try db.replaceQueue(ids, current: ids[1])
            try db.savePlayback(episodeID: ids[1], position: 42, updatedAt: 1)
            let removed = try db.removeQueuedEpisode(ids[1], expectedRevision: initial.revision)
            XCTAssertEqual(removed.episodeIDs, [ids[0],ids[2]])
            XCTAssertEqual(removed.currentEpisodeID, ids[0])
            XCTAssertEqual(try db.playbackSource(episodeID: ids[1]).position, 42)
            XCTAssertEqual(try db.episodes().count, 3)
            XCTAssertThrowsError(try db.clearUpcomingQueue(expectedRevision: initial.revision))
            XCTAssertEqual(try db.playbackQueue(), removed)
            let cleared = try db.clearUpcomingQueue(expectedRevision: removed.revision)
            XCTAssertEqual(cleared.episodeIDs, [ids[0]])
            XCTAssertEqual(cleared.currentEpisodeID, ids[0])
            XCTAssertNil(cleared.nextID)
            XCTAssertEqual(try db.clearUpcomingQueue(expectedRevision: cleared.revision), cleared)
            let empty = try db.removeQueuedEpisode(ids[0], expectedRevision: cleared.revision)
            XCTAssertEqual(empty.episodeIDs, [])
            XCTAssertNil(empty.currentEpisodeID)
            XCTAssertEqual(try LibraryDatabase(url: url).playbackQueue(), empty)
        }
    }
}
