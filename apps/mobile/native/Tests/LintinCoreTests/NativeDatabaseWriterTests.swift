import XCTest
@testable import LintinCore

private actor WriterWorker {
    let database: LibraryDatabase
    init(url: URL, writer: NativeDatabaseWriter) throws {
        database = try LibraryDatabase(url: url, writer: writer)
    }
    func increment() throws {
        for _ in 0..<50 {
            try database.transaction {
                let old = Int(try database.query("SELECT value FROM writer_probe")[0][0]!)!
                try database.execute("UPDATE writer_probe SET value=?", [String(old + 1)])
            }
        }
    }
}

final class NativeDatabaseWriterTests: XCTestCase {
    func testSharedWriterSerializesActorTransactionsAndReopens() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("test.sqlite")
        let writer = try NativeDatabaseWriter(url: url)
        let db = try LibraryDatabase(url: url, writer: writer)
        let second = try LibraryDatabase(url: url, writer: writer)
        XCTAssertTrue(db.writer === second.writer)
        try db.execute("CREATE TABLE writer_probe(value INTEGER NOT NULL)")
        try db.execute("INSERT INTO writer_probe VALUES(0)")
        let workers = try (0..<8).map { _ in try WriterWorker(url: url, writer: writer) }
        try await withThrowingTaskGroup(of: Void.self) { group in
            for worker in workers { group.addTask { try await worker.increment() } }
            try await group.waitForAll()
        }
        XCTAssertEqual(try second.query("SELECT value FROM writer_probe"), [["400"]])
        let reopened = try LibraryDatabase(url: url)
        XCTAssertEqual(try reopened.query("SELECT value FROM writer_probe"), [["400"]])
        XCTAssertEqual(try reopened.query("PRAGMA integrity_check"), [["ok"]])
        XCTAssertEqual(try reopened.query("PRAGMA journal_mode"), [["wal"]])
        XCTAssertThrowsError(try LibraryDatabase(url: directory.appendingPathComponent("other.sqlite"), writer: writer))
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.appendingPathComponent("other.sqlite").path))
    }

    func testMigrationFailurePreservesOldSchemaAndUserContent() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("test.sqlite")
        let db = try LibraryDatabase(url: url)
        try db.execute("INSERT INTO podcasts(feed_url,title) VALUES('https://example.com/rss','Preserve me')")
        // A corrupt legacy fixture: migration10's first ALTER can run but the second must fail.
        try db.execute("ALTER TABLE episodes DROP COLUMN published_at")
        try db.execute("PRAGMA user_version=9")
        XCTAssertThrowsError(try LibraryDatabase(url: url))
        XCTAssertEqual(try db.query("PRAGMA user_version"), [["9"]])
        XCTAssertEqual(try db.query("SELECT title FROM podcasts"), [["Preserve me"]])
        XCTAssertFalse(try db.query("PRAGMA table_info(episodes)").contains { $0[1] == "published_at" })
    }

    func testNestedRepositoryFailureUsesSavepointAndPreservesOuterTransaction() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let db = try LibraryDatabase(url: directory.appendingPathComponent("test.sqlite"))
        try db.transaction {
            try db.execute("INSERT INTO podcasts(feed_url,title) VALUES('https://example.com/rss','Outer')")
            XCTAssertThrowsError(try db.transaction {
                try db.execute("UPDATE podcasts SET title='Inner'")
                throw LibraryDatabaseError.invalidInput
            })
            XCTAssertEqual(try db.query("SELECT title FROM podcasts"), [["Outer"]])
        }
        XCTAssertEqual(try db.query("SELECT title FROM podcasts"), [["Outer"]])
    }
}
