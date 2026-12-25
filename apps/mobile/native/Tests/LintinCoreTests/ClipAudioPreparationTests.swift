import AVFoundation
import XCTest
@testable import LintinCore

final class ClipAudioPreparationTests: XCTestCase {
    private func fixture(_ path: String) throws -> (URL, NativeDatabaseWriter, NativeDownloadManager, ClipService) {
        guard let base = ProcessInfo.processInfo.environment["LINTIN_DOWNLOAD_TEST_BASE"] else {
            throw XCTSkip("Start the loopback real-media download fixture explicitly")
        }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let writer = try NativeDatabaseWriter(url: root.appendingPathComponent("library.sqlite3"))
        let db = try LibraryDatabase(url: writer.url, writer: writer)
        try db.saveFeed(feedURL: "https://example.test/feed", title: "Clip preparation test", episodes: [
            .init(guid: "1", title: "Real audio", audioURL: base + path)], refreshedAt: 1)
        let manager = try NativeDownloadManager(databaseURL: writer.url, audioRoot: root.appendingPathComponent("podcasts"),
                                               writer: writer, configuration: .ephemeral)
        return (root, writer, manager, try ClipService(writer: writer, audioPreparation: manager))
    }

    func testRemoteCutDownloadsOnceExportsRangeAndReplaysWithoutAnotherTransfer() async throws {
        let path = "/audio?clip=" + UUID().uuidString
        let (root, _, manager, clips) = try fixture(path)
        defer { manager.invalidate(); try? FileManager.default.removeItem(at: root) }
        let request = UUID().uuidString
        let clip = try await clips.create(requestID: request, episodeID: 1, start: 1, end: 3, title: "Cut")
        let url = try await clips.audioURL(id: clip.id)
        let duration = try await AVURLAsset(url: url).load(.duration).seconds
        XCTAssertEqual(duration, 2, accuracy: 0.25)
        let replay = try await clips.create(requestID: request, episodeID: 1, start: 1, end: 3, title: "Replay")
        XCTAssertEqual(replay.id, clip.id)
        _ = try await clips.create(requestID: UUID().uuidString, episodeID: 1, start: 0, end: 1, title: "Reuse local")
        let records = try await manager.records()
        XCTAssertEqual(records.first?.state, "DOWNLOADED")
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["LINTIN_DOWNLOAD_TEST_BASE"])
        let (data, _) = try await URLSession.shared.data(from: XCTUnwrap(URL(string: base + "/stats")))
        let requests = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [[String: String]])
        XCTAssertEqual(requests.filter { $0["path"] == path }.count, 1)
    }

    func testExistingTransferIsReusedAndDuplicateCutIsBusy() async throws {
        let (root, _, manager, clips) = try fixture("/slow?clip=" + UUID().uuidString)
        defer { manager.invalidate(); try? FileManager.default.removeItem(at: root) }
        let initial = try await manager.start(episodeID: 1)
        let request = UUID().uuidString
        let task = Task { try await clips.create(requestID: request, episodeID: 1, start: 0, end: 2, title: "Cut") }
        try await Task.sleep(for: .milliseconds(50))
        do {
            _ = try await clips.create(requestID: request, episodeID: 1, start: 0, end: 2, title: "Duplicate")
            XCTFail("duplicate must not cut again")
        } catch { XCTAssertEqual(error as? ClipServiceError, .busy) }
        _ = try await task.value
        let records = try await manager.records()
        XCTAssertEqual(records.first?.attempt, initial.first?.attempt)
        let all = try await clips.list()
        XCTAssertEqual(all.count, 1)
    }

    func testFailedDownloadAndCancelledCutPublishNothing() async throws {
        for path in ["/missing", "/slow"] {
            let (root, writer, manager, clips) = try fixture(path)
            defer { manager.invalidate(); try? FileManager.default.removeItem(at: root) }
            let task = Task { try await clips.create(requestID: UUID().uuidString, episodeID: 1, start: 0, end: 2, title: "Cut") }
            if path == "/slow" {
                try await Task.sleep(for: .milliseconds(50))
                task.cancel()
            }
            do { _ = try await task.value; XCTFail("must fail") }
            catch {
                if path == "/slow" { XCTAssertTrue(error is CancellationError) }
                else { XCTAssertEqual(error as? ClipError, .audioUnavailable) }
            }
            _ = try await manager.cancel(episodeID: 1)
            let all = try await clips.list()
            XCTAssertTrue(all.isEmpty)
            let db = try LibraryDatabase(url: writer.url, writer: writer)
            XCTAssertEqual(try db.query("SELECT count(*) FROM clip_file_operations"), [["0"]])
            XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: root.appendingPathComponent("clips").path), [])
        }
    }
}
