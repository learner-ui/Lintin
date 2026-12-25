import XCTest
@testable import LintinCore

final class KnowledgeBatchAdmissionTests: XCTestCase {
    private actor Completions {
        var values: [Int] = []
        func finish(_ index: Int) { values.append(index) }
    }

    func testForegroundPauseDrainsAlreadySubmittedPeerWithoutStartingFurtherBatches() async throws {
        let completed = Completions()
        do {
            _ = try await KnowledgeBatchExecution.run(count: 5, concurrency: 2) { index in
                if index == 2 { throw KnowledgeExecutionPause.foregroundRequired }
                XCTAssertLessThan(index, 2)
                try await Task.sleep(nanoseconds: index == 0 ? 1_000_000 : 100_000_000)
                await completed.finish(index)
                return index
            }
            XCTFail("Pause ignored")
        } catch { XCTAssertTrue(error is KnowledgeExecutionPause) }
        let values = await completed.values
        XCTAssertEqual(values.sorted(), [0, 1], "Unsubmitted pause must not cancel the other accepted request")
    }

    func testWholeSourceRowsSplitAndFinalIndexCountIsReadmitted() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let rows: [[String: Any]] = (0..<13).map { ["id": $0, "text": "原文 👩🏽‍💻", "start": Double($0)] }
        var seen: [String] = []
        let planned = try await KnowledgeBatchAdmission.plan([rows], makeRequest: { batch, index, count in
            let user = try TranscriptCleanupGeneration.json(["rows":batch,"index":index,"count":count])
            return try KnowledgeStageRequest(profile: f.profile, prompt: .init(promptID: "fixture",version: "v1",system: "",user: user),
                maximumOutputTokens: 20,maximumRequestBytes: 100_000)
        }, admit: { request in
            let body = try JSONSerialization.jsonObject(with: Data(request.prompt.user.utf8)) as! [String: Any]
            seen.append(request.fingerprint)
            if (body["rows"] as! [Any]).count > 3 { throw KnowledgeStageError.contextLimit }
        })
        XCTAssertEqual(planned.flatMap(\.items).compactMap { $0["id"] as? Int }, Array(0..<13))
        XCTAssertEqual(planned.flatMap(\.items).compactMap { $0["text"] as? String }, rows.compactMap { $0["text"] as? String })
        XCTAssertEqual(planned.flatMap(\.items).compactMap { $0["start"] as? Double }, rows.compactMap { $0["start"] as? Double })
        for (index, batch) in planned.enumerated() {
            let body = try JSONSerialization.jsonObject(with: Data(batch.request.prompt.user.utf8)) as! [String: Any]
            XCTAssertEqual(body["count"] as? Int, planned.count); XCTAssertEqual(body["index"] as? Int, index)
            XCTAssertTrue(seen.contains(batch.request.fingerprint)); XCTAssertLessThanOrEqual(batch.items.count, 3)
        }
    }

    func testUnsplittableSourceAndNonBudgetFailuresNeverDropOrRetryItems() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        for (error, count) in [(KnowledgeStageError.contextLimit, 1), (.requestTimedOut, 4), (.authorityRejected, 4)] {
            var calls = 0
            do {
                _ = try await KnowledgeBatchAdmission.plan([Array(repeating: ["text":"原文"], count: count)],
                    makeRequest: { _,_,_ in try f.request() }, admit: { _ in calls += 1; throw error })
                XCTFail("Failure ignored")
            } catch let actual as KnowledgeStageError { XCTAssertEqual(actual, error) }
            XCTAssertEqual(calls, 1)
        }
    }
}
