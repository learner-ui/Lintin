import Foundation
import XCTest
@testable import LintinCore

/// Test-only historical reconstruction; never a product downgrade path.
func removeKnowledgeCapabilitiesForLegacyFixture(_ db: LibraryDatabase) throws {
    try removeKnowledgeStepsForLegacyFixture(db)
    try db.execute("DROP TRIGGER IF EXISTS llm_response_profile_changed")
    try db.execute("DROP TRIGGER IF EXISTS llm_response_profile_deleted")
    try db.execute("DROP TABLE ai_response_capability_bindings")
    try db.execute("DROP TABLE llm_response_capabilities")
}

final class KnowledgeCapabilityMigrationTests: XCTestCase {
    func testSchemaNineteenUpgradeIsAtomicAndRetainsLibrary() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("db.sqlite")
        let db = try LibraryDatabase(url: url)
        try db.saveFeed(feedURL: "https://example.invalid/rss", title: "Fixture", episodes: [.init(guid: "one", title: "One")], refreshedAt: 1)
        try db.savePlayback(episodeID: 1, position: 42, updatedAt: 1)
        try removeKnowledgeCapabilitiesForLegacyFixture(db)
        try db.execute("PRAGMA user_version=19")
        try db.execute("CREATE VIEW ai_response_capability_bindings AS SELECT id FROM episodes")
        XCTAssertThrowsError(try LibraryDatabase(url: url))
        XCTAssertEqual(try db.query("PRAGMA user_version"), [["19"]])
        XCTAssertTrue(try db.query("SELECT name FROM sqlite_master WHERE name='llm_response_capabilities'").isEmpty)
        try db.execute("DROP VIEW ai_response_capability_bindings")
        let reopened = try LibraryDatabase(url: url)
        XCTAssertEqual(try reopened.query("PRAGMA user_version"), [["47"]])
        XCTAssertEqual(try reopened.episodes().first?.positionSeconds, 42)
        XCTAssertTrue(try reopened.query("SELECT * FROM llm_response_capabilities").isEmpty)
        XCTAssertEqual(try reopened.query("PRAGMA foreign_key_check"), [])
        XCTAssertEqual(try reopened.query("PRAGMA integrity_check"), [["ok"]])
    }
}
