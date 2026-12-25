import Foundation
import XCTest
@testable import LintinCore

final class EpisodeShareTests: XCTestCase {
    func testShareCarriesOnlyTheEpisodesOwnPublicIdentity() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let url = root.appendingPathComponent("library.sqlite3")
        let writer = try NativeDatabaseWriter(url: url)
        let db = try LibraryDatabase(url: url, writer: writer)
        try db.saveFeed(feedURL: "https://feed.invalid/rss", title: "公开播客", episodes: [
            FeedEpisode(guid: "a", title: "第一集", audioURL: "https://cdn.invalid/1.mp3")], refreshedAt: 1)
        let tone = root.appendingPathComponent("tone.m4a")
        try writeTestTone(seconds: 1, to: tone)
        let imported = try await AudioImportService(databaseURL: url, writer: writer).importAudio(from: tone, title: "本机录音")
        XCTAssertEqual(try db.episodeShare(id: 1), EpisodeShare(title: "第一集", text: "公开播客 · 第一集", url: URL(string: "https://cdn.invalid/1.mp3")))
        let local = try db.episodeShare(id: imported)
        XCTAssertEqual(local.title, "本机录音"); XCTAssertNil(local.url, "imported audio has no public address to share")
        XCTAssertThrowsError(try db.episodeShare(id: 9_999))
        XCTAssertThrowsError(try db.episodeShare(id: 0))
    }
}
