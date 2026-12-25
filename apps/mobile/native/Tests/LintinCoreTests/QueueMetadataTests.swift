import XCTest
@testable import LintinCore

extension LibraryDatabaseTests {
    func testQueueMetadataRejectsMissingUserStateInsteadOfReturningPartialQueue() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let ids = try seedQueue(db)
            let queue = try db.replaceQueue(ids, current: ids[0])
            try db.execute("DELETE FROM episode_user_state WHERE episode_id=?", [String(ids[1])])
            XCTAssertThrowsError(try db.queueMetadata())
            XCTAssertEqual(try db.playbackQueue(), queue)
        }
    }

    func testQueueMetadataIncludesRemovedLibraryMembersInQueueOrderWithoutWrites() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let ids = try seedQueue(db)
            let queue = try db.replaceQueue([ids[2],ids[0]], current: ids[2])
            try db.savePlayback(episodeID: ids[2], position: 12, updatedAt: 1)
            _ = try db.setLibraryState(episodeID: ids[2], field: .inLibrary, value: false, expectedRevision: 0)
            XCTAssertFalse(try db.episodes().map(\.id).contains(ids[2]))
            let before = try db.query("SELECT total_changes()")
            let snapshot = try db.queueMetadata()
            XCTAssertEqual(snapshot.schemaVersion, 1)
            XCTAssertEqual(snapshot.queue, queue)
            XCTAssertEqual(snapshot.episodes.map(\.id), queue.episodeIDs)
            XCTAssertEqual(snapshot.episodes.first?.positionSeconds, 12)
            XCTAssertEqual(snapshot.episodes.first?.userState.inLibrary, false)
            XCTAssertEqual(try db.query("SELECT total_changes()"), before)
            XCTAssertEqual(try LibraryDatabase(url: url).queueMetadata().episodes, snapshot.episodes)
            let json = String(decoding: try JSONEncoder().encode(snapshot), as: UTF8.self)
            XCTAssertFalse(json.contains(url.path))
            _ = try db.replaceQueue([], current: nil)
            XCTAssertEqual(try db.queueMetadata().episodes, [])
        }
    }
}
