import XCTest
@testable import LintinCore

final class KnowledgeResponseProgressTests: XCTestCase {
    func testReceiptOnlyProgressIsScopedBoundedAndReleased() async {
        let progress = KnowledgeResponseProgress()
        let first = await progress.begin(taskID: "one", expectedBytes: 4096)
        let second = await progress.begin(taskID: "two", expectedBytes: 4096)
        let empty = await progress.snapshot(taskID: "one")
        XCTAssertEqual(empty.receivedBytes, 0); XCTAssertEqual(empty.fractionalBatches, 0)
        await progress.received(first, bytes: 2048)
        await progress.received(second, bytes: 20000)
        let active = await progress.snapshot(taskID: "one")
        XCTAssertEqual(active.receivedBytes, 2048); XCTAssertEqual(active.fractionalBatches, 0.5)
        let bounded = await progress.snapshot(taskID: "two")
        XCTAssertEqual(bounded.fractionalBatches, 0.9, "Partial bytes never mean a validated batch")
        await progress.finish(first)
        await progress.received(first, bytes: 2048)
        let finished = await progress.snapshot(taskID: "one")
        XCTAssertEqual(finished.receivedBytes, 0)
    }
}
