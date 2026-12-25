import XCTest
@testable import LintinCore

final class KnowledgeExecutionActivityTests: XCTestCase {
    private actor Recorder {
        var events: [(String, Bool)] = []
        func record(_ id: String, _ active: Bool) { events.append((id, active)) }
    }
    private struct FailingWire: ProviderHTTPTransport {
        func send(_ request: URLRequest) async throws -> ProviderHTTPResponse {
            if request.url?.path.hasSuffix("input_tokens") == true {
                return .init(data: Data("{\"object\":\"response.input_tokens\",\"input_tokens\":80}".utf8), status: 200)
            }
            throw ProviderTransportError.timedOut
        }
    }
    func testExecutionLeaseIsReleasedAfterAnUnknownResponseAndReadsDoNotAcquireIt() async throws {
        let f = try CapabilityFixture(); defer { f.clean() }
        let cap = try f.register(), recorder = Recorder()
        let service = try KnowledgeGenerationService(writer: f.writer, settings: f.settings, transport: FailingWire(),
            executionChanged: { id, active in await recorder.record(id, active) })
        _ = try await service.state(episodeID: 1)
        let initial = await recorder.events; XCTAssertTrue(initial.isEmpty)
        let id = UUID().uuidString
        _ = try await service.start(episodeID: 1, capabilityID: cap.id, requestID: id, confirmed: true)
        await service.waitForCurrentWork()
        let events = await recorder.events
        XCTAssertEqual(events.map(\.0), [id, id]); XCTAssertEqual(events.map(\.1), [true, false])
        let state = try await service.state(episodeID: 1)
        XCTAssertEqual(state.status, "RESULT_UNKNOWN"); XCTAssertEqual(state.errorCode, "REQUEST_TIMEOUT")
    }
}
