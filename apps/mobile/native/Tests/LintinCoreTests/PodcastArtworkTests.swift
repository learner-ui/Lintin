import XCTest
@testable import LintinCore

extension LibraryDatabaseTests {
    func testBBCArtworkRepairsExistingCatalogAndFutureRefreshWithoutChangingAudio() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let old = "http://ichef.bbci.co.uk/images/ic/3000x3000/p0hxqkd0.jpg"
            let id = try db.saveFeed(feedURL: "https://example.com/bbc.rss", title: "BBC", artworkURL: old,
                episodes: [.init(guid: "bbc", title: "BBC episode", audioURL: "http://example.com/audio.mp3", artworkURL: old)], refreshedAt: 123)
            XCTAssertEqual(try db.query("SELECT artwork_url FROM podcasts WHERE id=?", [String(id)]), [[PodcastArtwork.secure(old)]])
            try db.execute("UPDATE podcasts SET artwork_url=?", [old])
            try db.execute("UPDATE episodes SET artwork_url=?", [old])
            let before = try db.query("SELECT id,guid,title,audio_url FROM episodes")
            let state = try db.query("SELECT * FROM episode_user_state")
            try db.execute("PRAGMA user_version=46")
            let upgraded = try LibraryDatabase(url: url, writer: db.writer)
            XCTAssertEqual(try upgraded.query("PRAGMA user_version"), [["47"]])
            XCTAssertEqual(try upgraded.query("SELECT artwork_url FROM episodes"), [[PodcastArtwork.secure(old)]])
            XCTAssertEqual(try upgraded.query("SELECT id,guid,title,audio_url FROM episodes"), before)
            XCTAssertEqual(try upgraded.query("SELECT * FROM episode_user_state"), state)
            try upgraded.migrateSecurePodcastArtwork()
            XCTAssertEqual(try upgraded.query("SELECT artwork_url FROM episodes"), [[PodcastArtwork.secure(old)]])
        }
    }

    func testArtworkUpgradeHasExactOriginBoundary() {
        for url in ["http://127.0.0.1/a", "http://ichef.bbci.co.uk.evil/images/ic/a", "http://other.cdn/a?sig=secret", "https://ichef.bbci.co.uk/images/ic/a"] {
            XCTAssertEqual(PodcastArtwork.secure(url), url)
        }
        XCTAssertNil(PodcastArtwork.secure(nil))
    }
}
