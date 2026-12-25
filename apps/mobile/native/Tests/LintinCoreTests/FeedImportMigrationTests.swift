import XCTest
@testable import LintinCore

func removeFeedImportsForLegacyFixture(_ db: LibraryDatabase) throws {
    try removeAIContentForLegacyFixture(db)
    try db.execute("DROP TABLE imported_audio_removals")
    try db.execute("DROP TABLE audio_import_publications")
    try db.execute("DROP TABLE download_publications")
    try db.execute("DROP TABLE download_removals")
    try db.execute("DROP TABLE public_feed_episodes")
    try db.execute("DROP TABLE feed_import_episodes")
    try db.execute("DROP TABLE feed_import_requests")
}

extension LibraryDatabaseTests {
    func testVersionThirteenImportMigrationPreservesDataAndRollsBackPartialSchema() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            try db.saveFeed(feedURL: "https://example.com/feed", title: "Preserved",
                            episodes: [.init(guid: "one", title: "One")], refreshedAt: 1, subscribe: true)
            try db.savePlayback(episodeID: 1, position: 42, updatedAt: 1)
            try removeFeedImportsForLegacyFixture(db)
            try db.execute("PRAGMA user_version=13")
            try db.execute("CREATE VIEW feed_import_episodes AS SELECT id FROM episodes")
            XCTAssertThrowsError(try LibraryDatabase(url: url))
            XCTAssertEqual(try db.query("PRAGMA user_version"), [["13"]])
            XCTAssertTrue(try db.query("SELECT name FROM sqlite_master WHERE name='feed_import_requests'").isEmpty)
            // The rolled-back v13 schema predates the current Library projection; read the preserved row directly.
            XCTAssertEqual(try db.query("SELECT position FROM playback WHERE episode_id=1"), [["42.0"]])
            try db.execute("DROP VIEW feed_import_episodes")
            let reopened = try LibraryDatabase(url: url)
            XCTAssertEqual(try reopened.query("PRAGMA user_version"), [["47"]])
            XCTAssertEqual(try reopened.episodes().first?.positionSeconds, 42)
            XCTAssertTrue(try reopened.episodes(state: .imports).isEmpty)
            XCTAssertTrue(try reopened.query("SELECT * FROM public_feed_episodes").isEmpty)
        }
    }
}
