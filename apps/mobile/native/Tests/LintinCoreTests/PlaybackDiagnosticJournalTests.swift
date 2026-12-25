import XCTest
@testable import LintinCore

final class PlaybackDiagnosticJournalTests: XCTestCase {
    func testNestedNetworkFailureIsClassifiedWithoutURLsOrErrorDescriptions() async throws {
        let inner = NSError(domain: NSURLErrorDomain, code: URLError.networkConnectionLost.rawValue,
            userInfo: [NSLocalizedDescriptionKey: "private response", NSURLErrorFailingURLStringErrorKey: "https://private.example/token"])
        let outer = NSError(domain: "AVFoundationErrorDomain", code: -11800, userInfo: [NSUnderlyingErrorKey: inner])
        let failure = PlaybackFailure(outer)
        XCTAssertEqual(failure.networkCode, -1005)
        XCTAssertTrue(failure.transient)
        let wrapped = PlaybackFailure(NSError(domain: NSURLErrorDomain, code: -1, userInfo: [NSUnderlyingErrorKey: inner]))
        XCTAssertEqual(wrapped.networkCode, -1005)
        XCTAssertTrue(wrapped.transient, "Unknown URL wrapper cannot hide the actual network disconnect")
        XCTAssertFalse(PlaybackFailure(URLError(.badServerResponse)).transient)
        let journal = PlaybackDiagnosticJournal(file: nil)
        journal.record(.itemFailed, failure: failure, retry: 1)
        let report = await journal.report()
        let json = String(decoding: try JSONEncoder().encode(report), as: UTF8.self)
        XCTAssertFalse(json.contains("private")); XCTAssertTrue(json.contains("-1005"))
        XCTAssertEqual(report.events.first?.retry, 1)
    }
    func testBoundedOrderedPersistenceAndRelaunch() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let file = root.appendingPathComponent("playback.json")
        let journal = PlaybackDiagnosticJournal(file: file, capacity: 3)
        journal.record(.launch)
        journal.record(.reproductionStarted)
        journal.record(.sceneBackground)
        journal.record(.sceneForeground, playbackStatus: "playing")
        let first = await journal.report()
        XCTAssertTrue(first.persisted)
        XCTAssertEqual(first.events.map(\.event), [.reproductionStarted, .sceneBackground, .sceneForeground])
        XCTAssertEqual(first.events.map(\.sequence), [2, 3, 4])
        let reopened = PlaybackDiagnosticJournal(file: file, capacity: 3)
        reopened.record(.launch)
        let second = await reopened.report()
        XCTAssertEqual(second.events.map(\.event), [.sceneBackground, .sceneForeground, .launch])
        XCTAssertEqual(second.events.map(\.sequence), [3, 4, 5])
        XCTAssertNotEqual(first.currentRunID, second.currentRunID)
        XCTAssertEqual(second.events.first?.runID, first.currentRunID)
    }

    func testArbitraryStatusNeverLeavesTheJournal() async throws {
        let journal = PlaybackDiagnosticJournal(file: nil)
        journal.record(.remoteCommandFailed, playbackStatus: "secret-url-or-provider-error")
        let report = await journal.report()
        XCTAssertNil(report.events.first?.playbackState)
        XCTAssertFalse(String(decoding: try JSONEncoder().encode(report), as: UTF8.self).contains("secret-url"))
        XCTAssertFalse(report.persisted)
    }

    func testCorruptPreviousFileAndWriteFailureAreVisible() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        try Data("not-a-journal".utf8).write(to: root)
        let corrupt = PlaybackDiagnosticJournal(file: root)
        let report = await corrupt.report()
        XCTAssertTrue(report.previousLogUnreadable)
        XCTAssertTrue(report.events.isEmpty)
        let unavailable = PlaybackDiagnosticJournal(file: root.appendingPathComponent("invalid/trace.json"))
        unavailable.record(.sceneActive)
        let failed = await unavailable.report()
        XCTAssertFalse(failed.persisted)
        XCTAssertEqual(failed.events.last?.event, .sceneActive)
    }
}
