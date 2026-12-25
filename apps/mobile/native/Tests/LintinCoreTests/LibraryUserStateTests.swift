import XCTest
@testable import LintinCore

func removeLibraryUserStateForLegacyFixture(_ db: LibraryDatabase) throws {
    try removeFeedImportsForLegacyFixture(db)
    try db.execute("DROP TABLE audio_import_metadata")
    try db.execute("DROP TABLE episode_list_memberships")
    try db.execute("DROP TABLE episode_lists")
    try db.execute("DROP TRIGGER episode_initial_user_state")
    try db.execute("DROP TABLE episode_user_state")
}

extension LibraryDatabaseTests {
    func testLibraryActionsPersistAndRejectStaleOrInventedReadiness() throws {
        try withDatabase { url in
            do {
                let db = try LibraryDatabase(url: url)
                try db.saveFeed(feedURL: "https://example.com/feed", title: "Podcast", episodes: [
                    .init(guid: "1", title: "One", audioURL: "https://example.com/one.mp3")
                ], refreshedAt: 1, subscribe: true)
                XCTAssertEqual(try db.episodes(state: .inbox).count, 1)
                let starred = try db.setLibraryState(episodeID: 1, field: .starred, value: true, expectedRevision: 0)
                XCTAssertEqual(starred.revision, 1); XCTAssertTrue(starred.starred)
                let otherConnection = try LibraryDatabase(url: url)
                XCTAssertThrowsError(try otherConnection.setLibraryState(episodeID: 1, field: .completed, value: true, expectedRevision: 0))
                XCTAssertEqual(try otherConnection.libraryUserState(episodeID: 1), starred)
                XCTAssertEqual(try db.setLibraryState(episodeID: 1, field: .starred, value: true, expectedRevision: 1), starred)
                XCTAssertThrowsError(try db.setLibraryState(episodeID: 1, field: .starred, value: false, expectedRevision: 0))
                XCTAssertThrowsError(try db.setLibraryState(episodeID: 1, field: .isRead, value: true, expectedRevision: 1))
                XCTAssertEqual(try db.libraryUserState(episodeID: 1), starred)
                let completed = try db.setLibraryState(episodeID: 1, field: .completed, value: true, expectedRevision: 1)
                XCTAssertTrue(completed.completed); XCTAssertFalse(completed.inInbox); XCTAssertFalse(completed.isRead)
            }
            let reopened = try LibraryDatabase(url: url)
            XCTAssertEqual(try reopened.episodes(state: .starred).count, 1)
            XCTAssertEqual(try reopened.episodes(state: .completed).count, 1)
            XCTAssertTrue(try reopened.episodes(state: .read).isEmpty)
            XCTAssertTrue(try reopened.episodes(state: .inbox).isEmpty)
            XCTAssertThrowsError(try reopened.setLibraryState(episodeID: 999, field: .starred, value: true, expectedRevision: 0))
        }
    }

    func testDismissRefreshAndRemoveDoNotDeleteMediaHistoryOrQueue() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            let feed = "https://example.com/feed"
            let item = FeedEpisode(guid: "one", title: "One", audioURL: "https://example.com/one.mp3")
            try db.saveFeed(feedURL: feed, title: "Podcast", episodes: [item], refreshedAt: 1, subscribe: true)
            try db.savePlayback(episodeID: 1, position: 12, updatedAt: 4)
            _ = try db.replaceQueue([1], current: 1)
            let download = try db.reserveDownload(episodeID: 1)
            XCTAssertEqual(try db.dismissLibraryInbox(), 1)
            XCTAssertEqual(try db.dismissLibraryInbox(), 0)
            try db.saveFeed(feedURL: feed, title: "Podcast", episodes: [item, .init(guid: "two", title: "Two")], refreshedAt: 2)
            XCTAssertEqual(try db.episodes(state: .inbox).map(\.title), ["Two"])
            let state = try db.libraryUserState(episodeID: 1)
            _ = try db.setLibraryState(episodeID: 1, field: .inLibrary, value: false, expectedRevision: state.revision)
            XCTAssertEqual(try db.episodes().map(\.title), ["Two"])
            XCTAssertEqual(try db.playbackSource(episodeID: 1).position, 12)
            XCTAssertEqual(try db.playbackQueue().currentEpisodeID, 1)
            XCTAssertEqual(try db.downloads().first?.attempt, download.attempt)
            try db.saveFeed(feedURL: feed, title: "Podcast", episodes: [item], refreshedAt: 3)
            XCTAssertFalse(try db.libraryUserState(episodeID: 1).inLibrary)
        }
    }

    func testPartitionsKeepUploadsAndUnfollowedFeedsOutOfInbox() throws {
        try withDatabase { url in
            let db = try LibraryDatabase(url: url)
            try db.saveFeed(feedURL: "https://example.com/feed", title: "Podcast", episodes: [.init(guid: "one", title: "One")], refreshedAt: 1, subscribe: true)
            let local = try db.insertImportedAudio(title: "Original", attempt: UUID().uuidString, bytes: 12)
            XCTAssertEqual(try db.episodes(state: .uploads).map(\.id), [local])
            XCTAssertEqual(try db.episodes(state: .updates).map(\.id), [1])
            XCTAssertTrue(try db.episodes(state: .imports).isEmpty)
            try db.setSubscribed(podcastID: 1, subscribed: false)
            XCTAssertEqual(try db.dismissLibraryInbox(), 0)
            XCTAssertTrue(try db.episodes(state: .inbox).isEmpty)
            XCTAssertEqual(try db.episodes().count, 2)
        }
    }

    func testVersionTenMigrationSeedsOnlyRealSubscriptionsAndReopensIdempotently() throws {
        try withDatabase { url in
            do {
                let db = try LibraryDatabase(url: url)
                try db.saveFeed(feedURL: "https://example.com/feed", title: "Podcast", episodes: [.init(guid: "one", title: "One")], refreshedAt: 1, subscribe: true)
                _ = try db.insertImportedAudio(title: "Original", attempt: UUID().uuidString, bytes: 12)
                try removeLibraryUserStateForLegacyFixture(db)
                try db.execute("PRAGMA user_version=10")
            }
            for _ in 0..<2 {
                let db = try LibraryDatabase(url: url)
                XCTAssertEqual(try db.episodes(state: .inbox).map(\.id), [1])
                XCTAssertEqual(try db.episodes(state: .uploads).map(\.id), [2])
                XCTAssertEqual(try db.query("PRAGMA user_version"), [["47"]])
                XCTAssertEqual(try db.query("PRAGMA integrity_check"), [["ok"]])
            }
        }
    }
}
