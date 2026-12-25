import Foundation
import XCTest
@testable import LintinCore

final class ResponsesTextStreamTests: XCTestCase {
    private actor Deltas {
        var values: [String] = []
        func append(_ value: String) { values.append(value) }
    }
    private func json(_ value: [String: Any]) throws -> Data { try JSONSerialization.data(withJSONObject: value) }
    private func delta(_ value: String, id: String = "message_1") throws -> Data {
        try json(["type": "response.output_text.delta", "item_id": id, "delta": value])
    }
    private func completion(text: String = "答案[1]", status: String = "completed") throws -> Data {
        try json(["type": "response.completed", "response": ["id": "response_1", "object": "response", "status": status,
            "usage": ["input_tokens": 10, "output_tokens": 2, "total_tokens": 12], "output": [
                ["id": "reasoning_1", "type": "reasoning"],
                ["id": "message_1", "type": "message", "role": "assistant", "status": "completed",
                 "content": [["type": "output_text", "text": text]]]]]])
    }

    func testIncrementalTextAndFinalAgreementWithoutPublishingReasoning() async throws {
        let stream = ResponsesTextStream(maximumTextBytes: 1000), deltas = Deltas()
        let callback: @Sendable (String) async throws -> Void = { await deltas.append($0) }
        _ = try await stream.consume(json(["type": "response.reasoning_text.delta", "delta": "private thinking"]), onDelta: callback)
        _ = try await stream.consume(delta("答案"), onDelta: callback)
        let first = await deltas.values; XCTAssertEqual(first, ["答案"])
        do { _ = try await stream.result(); XCTFail("Partial response considered complete") }
        catch { XCTAssertEqual(error as? ResponsesTextError, .incomplete) }
        _ = try await stream.consume(delta("[1]"), onDelta: callback)
        let keepReading = try await stream.consume(completion(), onDelta: callback)
        XCTAssertFalse(keepReading)
        let result = try await stream.result()
        XCTAssertEqual(result.text, "答案[1]"); XCTAssertEqual(result.responseID, "response_1")
        XCTAssertEqual(result.usage?.total_tokens, 12)
        let values = await deltas.values; XCTAssertEqual(values, ["答案", "[1]"])
    }

    func testFailedIncompleteRefusalDisconnectAndMismatchedFinalDoNotSucceed() async throws {
        for type in ["error", "response.failed", "response.incomplete", "response.refusal.delta", "response.refusal.done"] {
            let stream = ResponsesTextStream(maximumTextBytes: 100)
            _ = try await stream.consume(delta("partial"), onDelta: { _ in })
            do { _ = try await stream.consume(json(["type": type]), onDelta: { _ in }); XCTFail(type) } catch { }
            do { _ = try await stream.result(); XCTFail("Failure completed") } catch { }
        }
        for data in [try completion(text: "changed"), try completion(status: "incomplete"), Data("[DONE]".utf8), try delta("other", id: "message_2")] {
            let stream = ResponsesTextStream(maximumTextBytes: 100)
            _ = try await stream.consume(delta("答案[1]"), onDelta: { _ in })
            do { _ = try await stream.consume(data, onDelta: { _ in }); XCTFail("Invalid terminal accepted") } catch { }
        }
    }

    func testBoundsAndConsumerCancellationPropagate() async throws {
        let stream = ResponsesTextStream(maximumTextBytes: 3)
        _ = try await stream.consume(delta("中"), onDelta: { _ in })
        do { _ = try await stream.consume(delta("文"), onDelta: { _ in }); XCTFail("Oversize accepted") }
        catch { XCTAssertEqual(error as? ProviderTransportError, .responseTooLarge) }
        let cancelled = ResponsesTextStream(maximumTextBytes: 100)
        do { _ = try await cancelled.consume(delta("one"), onDelta: { _ in throw CancellationError() }); XCTFail() }
        catch is CancellationError { }
        do { _ = try await cancelled.result(); XCTFail() } catch { }
    }
}
