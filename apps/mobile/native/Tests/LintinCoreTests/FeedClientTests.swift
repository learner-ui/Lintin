import XCTest
@testable import LintinCore

private final class FeedProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let path = request.url!.path
        let status = path == "/304" ? 304 : path == "/503" ? 503 : 200
        let headers = path == "/large" ? ["Content-Length": String(RSSParser.maximumBytes + 1)] : ["ETag": "v2"]
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        if status == 200 {
            let xml = "<rss><channel><title>Transport Feed</title><item><title>Audio</title><enclosure url='https://example.com/a.mp3'/></item></channel></rss>"
            client?.urlProtocol(self, didLoad: Data(xml.utf8))
        }
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

final class FeedClientTests: XCTestCase {
    func testURLSessionTransportHandles200304StatusAndSize() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FeedProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let client = FeedClient(session: session)
        let modified = try await client.fetch(url: "https://example.com/200")
        guard case let .modified(feed, etag, _) = modified else { return XCTFail("Expected 200") }
        XCTAssertEqual(feed.episodes.count, 1)
        XCTAssertEqual(etag, "v2")
        let unchanged = try await client.fetch(url: "https://example.com/304", etag: "v2")
        guard case .notModified = unchanged else { return XCTFail("Expected 304") }
        do { _ = try await client.fetch(url: "https://example.com/304"); XCTFail("Unexpected 304 accepted") }
        catch FeedError.unexpectedNotModified {} catch { XCTFail("Wrong error: \(error)") }
        do { _ = try await client.fetch(url: "https://example.com/503"); XCTFail("503 accepted") }
        catch FeedError.http(503) {} catch { XCTFail("Wrong error: \(error)") }
        do { _ = try await client.fetch(url: "https://example.com/large"); XCTFail("Oversize accepted") }
        catch FeedError.tooLarge {} catch { XCTFail("Wrong error: \(error)") }
    }
}
