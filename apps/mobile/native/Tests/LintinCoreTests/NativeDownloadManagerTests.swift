import Foundation
import XCTest
@testable import LintinCore

private actor ValidationGate: DownloadMediaValidating {
    let entered: XCTestExpectation
    private var continuation: CheckedContinuation<Void, Never>?
    init(entered: XCTestExpectation) { self.entered = entered }
    func validate(_ url: URL) async throws {
        await withCheckedContinuation { continuation in self.continuation = continuation; entered.fulfill() }
        try await AudioDownloadValidator().validate(url)
    }
    func release() { continuation?.resume(); continuation = nil }
}

final class NativeDownloadManagerTests: XCTestCase {
    func testInterruptedTransferResumesWithRealRangeRequest() async throws {
        let token = UUID().uuidString
        let path = "/interrupt?test=\(token)"
        let (directory, dbURL, root) = try fixture(path: path)
        defer { try? FileManager.default.removeItem(at: directory) }
        let manager = try NativeDownloadManager(databaseURL: dbURL, audioRoot: root, configuration: .ephemeral)
        defer { manager.invalidate() }
        _ = try await manager.start(episodeID: 1)
        let failed = try await waitFor(manager, state: "FAILED")
        let files = try ManagedAudioFiles(root: root)
        XCTAssertNotNil(try files.resumeData(episodeID: 1, attempt: failed.attempt), "System must supply real resume data for this test")
        _ = try await manager.start(episodeID: 1)
        let complete = try await waitFor(manager, state: "DOWNLOADED")
        XCTAssertGreaterThan(complete.receivedBytes, 262144)
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["LINTIN_DOWNLOAD_TEST_BASE"])
        let (data, _) = try await URLSession.shared.data(from: XCTUnwrap(URL(string: base + "/stats")))
        let requests = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [[String: String]])
        XCTAssertTrue(requests.contains { $0["path"] == path && ($0["range"]?.hasPrefix("bytes=") == true) && $0["range"] != "bytes=0-" })
    }

    private func fixture(path: String) throws -> (URL, URL, URL) {
        guard let base = ProcessInfo.processInfo.environment["LINTIN_DOWNLOAD_TEST_BASE"] else {
            throw XCTSkip("Start the loopback real-media download fixture explicitly")
        }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let dbURL = directory.appendingPathComponent("library.sqlite")
        let db = try LibraryDatabase(url: dbURL)
        try db.saveFeed(feedURL: "https://example.com/rss", title: "Transfer test", episodes: [
            .init(guid: "1", title: "Real media", audioURL: base + path)
        ], refreshedAt: 1)
        return (directory, dbURL, directory.appendingPathComponent("podcasts"))
    }

    private func waitFor(_ manager: NativeDownloadManager, state: String) async throws -> DownloadRecord {
        let deadline = Date().addingTimeInterval(15)
        while Date() < deadline {
            if let record = try await manager.records().first, record.state == state { return record }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        throw DownloadError.invalidFile
    }

    func testRealURLSessionDownloadPersistsAndReopens() async throws {
        let (directory, dbURL, root) = try fixture(path: "/audio")
        defer { try? FileManager.default.removeItem(at: directory) }
        let manager = try NativeDownloadManager(databaseURL: dbURL, audioRoot: root, configuration: .ephemeral)
        defer { manager.invalidate() }
        _ = try await manager.start(episodeID: 1)
        let record = try await waitFor(manager, state: "DOWNLOADED")
        XCTAssertGreaterThan(record.receivedBytes, 0)
        let files = try ManagedAudioFiles(root: root)
        XCTAssertEqual(try files.byteCount(episodeID: 1, attempt: record.attempt), record.receivedBytes)
        let reopened = try NativeDownloadManager(databaseURL: dbURL, audioRoot: root, configuration: .ephemeral)
        defer { reopened.invalidate() }
        let restored = try await reopened.records()
        XCTAssertEqual(restored.first, record)
        do { _ = try await reopened.start(episodeID: 1); XCTFail("Completed download duplicated") } catch DownloadError.alreadyExists {}
    }

    func testHTTPFailureNeverBecomesDownloaded() async throws {
        let (directory, dbURL, root) = try fixture(path: "/missing")
        defer { try? FileManager.default.removeItem(at: directory) }
        let manager = try NativeDownloadManager(databaseURL: dbURL, audioRoot: root, configuration: .ephemeral)
        defer { manager.invalidate() }
        _ = try await manager.start(episodeID: 1)
        let record = try await waitFor(manager, state: "FAILED")
        let files = try ManagedAudioFiles(root: root)
        XCTAssertFalse(FileManager.default.fileExists(atPath: try files.location(episodeID: 1, attempt: record.attempt).path))
    }

    func testCancelThenRetryIgnoresOldNetworkCallback() async throws {
        let (directory, dbURL, root) = try fixture(path: "/slow")
        defer { try? FileManager.default.removeItem(at: directory) }
        let manager = try NativeDownloadManager(databaseURL: dbURL, audioRoot: root, configuration: .ephemeral)
        defer { manager.invalidate() }
        let initial = try await manager.start(episodeID: 1)
        _ = try await manager.cancel(episodeID: 1)
        let cancelled = try await manager.records().first
        XCTAssertEqual(cancelled?.state, "STREAM_ONLY")
        let retried = try await manager.start(episodeID: 1)
        XCTAssertNotEqual(initial.first?.attempt, retried.first?.attempt)
        let completed = try await waitFor(manager, state: "DOWNLOADED")
        XCTAssertEqual(completed.attempt, retried.first?.attempt)
    }

    func testBackgroundFinishWaitsForAsyncValidationCommit() async throws {
        let (directory, dbURL, root) = try fixture(path: "/audio")
        defer { try? FileManager.default.removeItem(at: directory) }
        let entered = expectation(description: "Validation started")
        let finished = expectation(description: "Background completion after commit")
        let gate = ValidationGate(entered: entered)
        let manager = try NativeDownloadManager(databaseURL: dbURL, audioRoot: root, configuration: .ephemeral,
            validator: gate, backgroundFinished: {
                let state = try? LibraryDatabase(url: dbURL).downloads().first?.state
                XCTAssertEqual(state, "DOWNLOADED")
                finished.fulfill()
            })
        defer { manager.invalidate() }
        _ = try await manager.start(episodeID: 1)
        await fulfillment(of: [entered], timeout: 10)
        // Simulate the system notification while the real transfer's async validation is suspended.
        manager.urlSessionDidFinishEvents(forBackgroundURLSession: .shared)
        await gate.release()
        await fulfillment(of: [finished], timeout: 10)
    }
}
