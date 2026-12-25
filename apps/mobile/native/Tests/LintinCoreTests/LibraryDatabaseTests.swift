import XCTest
@testable import LintinCore

final class LibraryDatabaseTests: XCTestCase {
    func withDatabase(_ body: (URL) throws -> Void) throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        try body(directory.appendingPathComponent("library.sqlite3"))
    }

    func testMigrationReopensWithoutDestroyingData() throws {
        try withDatabase { url in
            do {
                let db = try LibraryDatabase(url: url)
                try db.execute("INSERT INTO podcasts(feed_url,title) VALUES(?,?)", ["https://example.com/rss", "User's podcast"])
            }
            let db = try LibraryDatabase(url: url)
            XCTAssertEqual(try db.query("PRAGMA user_version"), [["47"]])
            XCTAssertEqual(try db.query("SELECT title FROM podcasts"), [["User's podcast"]])
            XCTAssertEqual(try db.query("PRAGMA integrity_check"), [["ok"]])
            XCTAssertEqual(try db.query("PRAGMA foreign_keys"), [["1"]])
        }
    }

    func testTransactionRollsBackWholeRefreshOnInvalidEpisode() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            XCTAssertThrowsError(try db.transaction {
                try db.execute("INSERT INTO podcasts(id,feed_url,title) VALUES(1,?,?)", ["https://example.com/rss", "title"])
                try db.execute("INSERT INTO episodes(podcast_id,guid,title,duration) VALUES(1,'one','title',-2)")
            })
            XCTAssertEqual(try db.query("SELECT count(*) FROM podcasts"), [["0"]])
            XCTAssertThrowsError(try db.execute("INSERT INTO episodes(podcast_id,guid,title) VALUES(999,'one','title')"))
        }
    }

    func testNewerSchemaIsRejectedWithoutErasing() throws {
        try withDatabase { url in
            do { let db = try LibraryDatabase(url: url); try db.execute("PRAGMA user_version=99") }
            XCTAssertThrowsError(try LibraryDatabase(url: url)) { error in
                guard case LibraryDatabaseError.unsupportedVersion(99) = error else { return XCTFail("Wrong error: \(error)") }
            }
        }
    }

    func testLibraryProjectionRetainsHistoryAndDoesNotInventDownloadedAudio() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            XCTAssertEqual(try db.episodes(), [])
            try db.execute("INSERT INTO podcasts(id,feed_url,title) VALUES(1,?,?)", ["https://example.com/rss", "播客"])
            try db.execute("INSERT INTO episodes(id,podcast_id,guid,title,audio_url) VALUES(1,1,?,?,?)", ["a", "节目", "https://example.com/a.mp3"])
            try db.execute("INSERT INTO playback VALUES(1,42,100)")
            let items = try db.episodes()
            XCTAssertEqual(items.count, 1)
            XCTAssertEqual(items[0].title, "节目")
            XCTAssertEqual(items[0].positionSeconds, 42)
            XCTAssertFalse(items[0].hasLocalAudio)
            XCTAssertNil(items[0].durationSeconds)
            let data = try JSONEncoder().encode(items)
            XCTAssertEqual(try JSONDecoder().decode([LibraryEpisode].self, from: data), items)
            XCTAssertFalse(String(decoding: data, as: UTF8.self).contains(url.path))
        }
    }
}
