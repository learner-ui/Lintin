import XCTest
@testable import LintinCore

extension LibraryDatabaseTests {
    func testEpisodeNavigationUsesPodcastPublicationOrderAndKeepsRemovedNeighbors() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let ids = try seedQueue(db)
            try db.execute("UPDATE episodes SET published_at='2026-09-27T00:00:00.000Z'")
            try db.execute("UPDATE episodes SET published_at=NULL WHERE id=?", [String(ids[0])])
            try db.execute("INSERT INTO podcasts(id,feed_url,title) VALUES(999,'https://other.example/rss','Other')")
            try db.execute("INSERT INTO episodes(id,podcast_id,guid,title,published_at) VALUES(999,999,'other','Other','2026-09-28T00:00:00.000Z')")
            _ = try db.setLibraryState(episodeID: ids[1], field: .inLibrary, value: false, expectedRevision: 0)
            let before = try db.query("SELECT total_changes()")
            let newest = try db.episodeMetadata(id: ids[2])
            XCTAssertNil(newest.navigation.previous)
            XCTAssertEqual(newest.navigation.next?.id, ids[1])
            let middle = try db.episodeMetadata(id: ids[1])
            XCTAssertEqual(middle.navigation.previous?.id, ids[2])
            XCTAssertEqual(middle.navigation.next?.id, ids[0])
            XCTAssertFalse(try XCTUnwrap(middle.episode).userState.inLibrary)
            let oldest = try db.episodeMetadata(id: ids[0])
            XCTAssertEqual(oldest.navigation.previous?.id, ids[1])
            XCTAssertNil(oldest.navigation.next)
            XCTAssertNil(try db.episodeMetadata(id: 999).navigation.previous)
            XCTAssertNil(try db.episodeMetadata(id: 888).episode)
            XCTAssertEqual(try db.query("SELECT total_changes()"), before)
        }
    }
    func testEpisodeMetadataReadsRemovedMemberWithoutWritesOrChangingQueue() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let ids = try seedQueue(db)
            let queue = try db.replaceQueue([ids[1]], current: ids[1])
            try db.savePlayback(episodeID: ids[1], position: 42, updatedAt: 1)
            _ = try db.setLibraryState(episodeID: ids[1], field: .inLibrary, value: false, expectedRevision: 0)
            XCTAssertFalse(try db.episodes().contains { $0.id == ids[1] })
            let before = try db.query("SELECT total_changes()")
            let item = try XCTUnwrap(db.episode(id: ids[1]))
            XCTAssertEqual(item.id, ids[1])
            XCTAssertFalse(item.userState.inLibrary)
            XCTAssertEqual(item.positionSeconds, 42)
            XCTAssertEqual(try db.playbackQueue(), queue)
            XCTAssertEqual(try db.query("SELECT total_changes()"), before)
            XCTAssertEqual(try LibraryDatabase(url: url).episode(id: ids[1]), item)
            XCTAssertFalse(String(decoding: try JSONEncoder().encode(item), as: UTF8.self).contains(url.path))
        }
    }

    func testEpisodeMetadataRejectsInvalidIDsAndDistinguishesMissingIdentity() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let ids = try seedQueue(db)
            for id in [0, -1, 9_007_199_254_740_992, Int.max] {
                XCTAssertThrowsError(try db.episode(id: id))
            }
            XCTAssertNil(try db.episode(id: 9_007_199_254_740_991))
            XCTAssertNil(try db.episode(id: ids.max()! + 1))
            XCTAssertEqual(try db.episode(id: ids[0]), try db.episodes().first { $0.id == ids[0] })
        }
    }
}
