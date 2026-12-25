#if os(macOS)
import XCTest
@testable import LintinCore

/// Real loopback HTTP / URLSession; no URLProtocol or FeedFetching replacement.
final class FeedConnectionLossTests: XCTestCase {
    func testExplicitImportThroughRealURLSessionReplaysAfterSourceStops() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let server = try LoopbackFeedServer()
        defer { server.stop() }
        let config = URLSessionConfiguration.ephemeral
        config.connectionProxyDictionary = [:]
        config.timeoutIntervalForRequest = 3
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let databaseURL = directory.appendingPathComponent("library.sqlite")
        let intent = try FeedImportRequest(requestID: UUID().uuidString,
            url: "http://127.0.0.1:\(server.port)/feed.xml", limit: 20, visibility: "public", confirmed: true)
        let service = try FeedRefreshService(databaseURL: databaseURL, client: FeedClient(session: session))
        let first = try await service.importFeed(intent)
        XCTAssertEqual(first.episodeIDs.count, 1)
        server.stop()
        let reopened = try FeedRefreshService(databaseURL: databaseURL, client: FeedClient(session: session))
        let replay = try await reopened.importFeed(intent)
        XCTAssertEqual(replay, first)
        let db = try LibraryDatabase(url: databaseURL)
        XCTAssertEqual(try db.episodes(state: .imports).map(\.title), ["Saved episode"])
        XCTAssertEqual(try db.query("SELECT episode_id FROM public_feed_episodes"), [[String(first.episodeIDs[0])]])
        XCTAssertFalse(try XCTUnwrap(db.subscriptions().first).subscribed)
        XCTAssertTrue(try db.query("SELECT * FROM downloads").isEmpty)
        XCTAssertTrue(try db.query("SELECT * FROM asr_tasks").isEmpty)
    }

    func testConnectionLossPreservesLibraryProgressQueueAndRetryAfterReopen() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let server = try LoopbackFeedServer()
        defer { server.stop() }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.connectionProxyDictionary = [:]
        configuration.timeoutIntervalForRequest = 3
        configuration.timeoutIntervalForResource = 5
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let client = FeedClient(session: session)
        let databaseURL = directory.appendingPathComponent("library.sqlite3")
        var service = try FeedRefreshService(databaseURL: databaseURL, client: client)
        let feedURL = "http://127.0.0.1:\(server.port)/feed.xml"
        let first = try await service.refresh(url: feedURL, subscribe: true)
        XCTAssertEqual(first.receivedEpisodes, 1)
        let initialEpisodes = try await service.episodes()
        let episode = try XCTUnwrap(initialEpisodes.first)
        try await service.savePlayback(episodeID: episode.id, position: 123.5, updatedAt: 10)
        _ = try await service.setLibraryState(episodeID: episode.id, field: .starred,
                                             value: true, expectedRevision: 0)
        _ = try await service.selectQueueEpisode(episode.id)
        let expectedEpisodes = try await service.episodes()
        let expectedSubscriptions = try await service.subscriptions()
        let expectedQueue = try await service.playbackQueue()
        server.stop()

        // Reopen the real persisted store while the source endpoint is unavailable.
        service = try FeedRefreshService(databaseURL: databaseURL, client: client)
        for _ in 0..<2 {
            do {
                _ = try await service.refresh(url: feedURL)
                XCTFail("Disconnected endpoint must not report refresh success")
            } catch let error as URLError {
                // URLSession may report a lost existing transport or a refused new connection.
                XCTAssertTrue([URLError.Code.cannotConnectToHost, .networkConnectionLost].contains(error.code),
                              "Expected a connection failure, got \(error.code)")
            } catch { XCTFail("Expected real connection refusal, got \(error)") }
            let episodes = try await service.episodes()
            let subscriptions = try await service.subscriptions()
            let queue = try await service.playbackQueue()
            XCTAssertEqual(episodes, expectedEpisodes)
            XCTAssertEqual(subscriptions, expectedSubscriptions)
            XCTAssertEqual(queue, expectedQueue)
        }
        let restarted = try LoopbackFeedServer(port: server.port)
        defer { restarted.stop() }
        let retried = try await service.refresh(url: feedURL)
        XCTAssertEqual(retried.podcastID, first.podcastID)
        XCTAssertEqual(retried.receivedEpisodes, 1)
        let finalEpisodes = try await service.episodes()
        let finalQueue = try await service.playbackQueue()
        XCTAssertEqual(finalEpisodes, expectedEpisodes, "retry must not duplicate/reset user data")
        XCTAssertEqual(finalQueue, expectedQueue)
    }
}

private final class LoopbackFeedServer {
    let process = Process()
    let port: Int
    private let input = Pipe()
    private let output = Pipe()

    init(port: Int = 0) throws {
        process.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        process.arguments = ["-u", "-c", """
        import http.server,os,sys,threading
        # Bound orphan lifetime if the XCTest process dies before closing stdin.
        threading.Timer(30,lambda: os._exit(1)).start()
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                body=b'<rss><channel><title>Offline boundary</title><item><guid>one</guid><title>Saved episode</title><enclosure url="https://example.com/one.mp3"/></item></channel></rss>'
                self.send_response(200)
                self.send_header('Content-Length',str(len(body)))
                self.send_header('Content-Type','application/rss+xml')
                self.send_header('ETag','v1')
                self.end_headers()
                self.wfile.write(body)
            def log_message(self,*args): pass
        server=http.server.HTTPServer(('127.0.0.1',int(sys.argv[1])),Handler)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        print(server.server_port,flush=True)
        sys.stdin.readline()
        server.shutdown()
        server.server_close()
        os._exit(0)
        """, String(port)]
        process.standardInput = input
        process.standardOutput = output
        try process.run()
        try output.fileHandleForWriting.close()
        try input.fileHandleForReading.close()
        var line = Data()
        while true {
            let byte = output.fileHandleForReading.readData(ofLength: 1)
            if byte.isEmpty || byte == Data([10]) { break }
            line.append(byte)
        }
        guard let assigned = Int(String(decoding: line, as: UTF8.self)) else {
            if process.isRunning { process.terminate(); process.waitUntilExit() }
            throw CocoaError(.fileReadCorruptFile)
        }
        self.port = assigned
    }

    func stop() {
        guard process.isRunning else { return }
        try? input.fileHandleForWriting.close()
        process.waitUntilExit()
    }
}
#endif
