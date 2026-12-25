import XCTest
@testable import LintinCore

final class WebContentRecoveryPolicyTests: XCTestCase {
    func testOnlyTwoAutomaticRecoveries() {
        var policy = WebContentRecoveryPolicy()
        XCTAssertTrue(policy.contentTerminated())
        XCTAssertTrue(policy.contentTerminated())
        for _ in 0..<10 { XCTAssertFalse(policy.contentTerminated()) }
    }

    func testManualRetryCannotRestartAnAutomaticLoop() {
        var policy = WebContentRecoveryPolicy()
        policy.manualRetry()
        XCTAssertFalse(policy.contentTerminated())
        policy.manualRetry()
        XCTAssertFalse(policy.contentTerminated())
    }

    func testNewProcessPolicyHasIndependentBudget() {
        var old = WebContentRecoveryPolicy()
        old.manualRetry()
        var fresh = WebContentRecoveryPolicy()
        XCTAssertTrue(fresh.contentTerminated())
        XCTAssertFalse(old.contentTerminated())
        XCTAssertEqual(fresh.terminations, 1)
        XCTAssertEqual(fresh.automaticRecoveries, 1)
        XCTAssertEqual(old.manualRetries, 1)
    }

    func testRecoveryDiagnosticEventsAreRecordedWithoutSensitiveData() async throws {
        let journal = PlaybackDiagnosticJournal(file: nil)
        var policy = WebContentRecoveryPolicy()
        let firstAuto = policy.contentTerminated()
        XCTAssertTrue(firstAuto)
        journal.record(.webTerminated, playbackStatus: "playing", retry: policy.terminations)
        journal.record(.webAutoRecovery, playbackStatus: "playing", retry: policy.automaticRecoveries)
        _ = policy.contentTerminated()
        let thirdAuto = policy.contentTerminated()
        XCTAssertFalse(thirdAuto)
        journal.record(.webRecoveryExhausted, playbackStatus: "playing", retry: policy.automaticRecoveries)
        policy.manualRetry()
        journal.record(.webManualRecovery, playbackStatus: "playing", retry: policy.manualRetries)
        let report = await journal.report()
        XCTAssertEqual(report.events.map(\.event), [.webTerminated, .webAutoRecovery, .webRecoveryExhausted, .webManualRecovery])
        XCTAssertEqual(report.events.map(\.retry), [1, 1, 2, 1])
    }
}
