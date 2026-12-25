import Foundation
import XCTest
@testable import LintinCore

final class ASRHTTPClientTests: XCTestCase {
    private func request(_ path: String) throws -> URLRequest {
        guard let base = ProcessInfo.processInfo.environment["LINTIN_ASR_HTTP_TEST_BASE"] else {
            throw XCTSkip("Start the local ASR HTTP fixture explicitly")
        }
        var request = URLRequest(url: URL(string: base + path)!, timeoutInterval: 5)
        request.setValue("disposable-fixture-key", forHTTPHeaderField: "xi-api-key")
        request.setValue("Bearer disposable-fixture-key", forHTTPHeaderField: "Authorization")
        return request
    }

    func testRealHTTPRedirectIsNotFollowedAndCookiesAreNotRetained() async throws {
        let client = ASRHTTPClient()
        let first = try await client.send(request("/success"))
        XCTAssertEqual(first.status, 200)
        let next = try await client.send(request("/cookie-check"))
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: next.data) as? [String: Bool])
        XCTAssertEqual(payload["cookieReceived"], false)
        let redirected = try await client.send(request("/redirect"))
        XCTAssertEqual(redirected.status, 302)
        let stats = try await client.send(request("/stats"))
        let paths = try XCTUnwrap(JSONSerialization.jsonObject(with: stats.data) as? [String])
        XCTAssertFalse(paths.contains("/unexpected-target"))
    }

    func testRealHTTPDeclaredAndStreamingSizeLimits() async throws {
        let client = ASRHTTPClient(maximumResponseBytes: 128)
        for path in ["/large-header", "/unbounded"] {
            do { _ = try await client.send(request(path)); XCTFail("Oversized response accepted") }
            catch ASRTransportError.responseTooLarge { }
        }
    }

    func testRealHTTPCancellationDoesNotReturnPartialSuccess() async throws {
        let client = ASRHTTPClient()
        let request = try request("/slow")
        let task = Task { try await client.send(request) }
        try await Task.sleep(nanoseconds: 50_000_000)
        task.cancel()
        do { _ = try await task.value; XCTFail("Cancelled response accepted") }
        catch is CancellationError { }
    }
}
