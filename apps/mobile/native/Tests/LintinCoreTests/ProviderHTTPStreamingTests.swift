#if os(macOS)
import Foundation
import XCTest
@testable import LintinCore

final class ProviderHTTPStreamingTests: XCTestCase {
    func testKnowledgeJSONReceivesProgressBeforeCompletionAndCancellationNeverPublishesPartial() async throws {
        for cancel in [false, true] {
            let server = try SSETestServer(); defer { server.stop() }
            let f = try CapabilityFixture(model: "gemini-fixture", baseURL: "http://127.0.0.1:\(server.port)/v1"); defer { f.clean() }
            let cap = ResponsesKnowledgeCapability(limits: .characterBounds(provider: f.profile.configuration, revision: 1), protocolEvidenceID: "fixture")
            let port = OpenAICompatibleKnowledgePort(capability: cap, settings: f.settings, transport: ProviderHTTPClient(), maximumRequestBytes: 100000)
            let id = UUID().uuidString, request = try f.request()
            let task = Task {
                try await ProcessingTrace.$context.withValue(.init(scope: .llm, taskID: id)) {
                    try await port.generate(request)
                }
            }
            var received = 0
            for _ in 0..<250 {
                received = await KnowledgeResponseProgress.shared.snapshot(taskID: id).receivedBytes
                if received > 0 { break }
                try await Task.sleep(nanoseconds: 20_000_000)
            }
            XCTAssertEqual(received, 6, "The first JSON fragment is observable while the server still blocks the rest")
            if cancel {
                task.cancel()
                do { _ = try await task.value; XCTFail("Cancelled partial JSON returned success") } catch is CancellationError { }
            } else {
                _ = try await ProviderHTTPClient().send(server.request("/release"))
                let output = try await task.value
                XCTAssertEqual(String(decoding: output, as: UTF8.self), "{\"ok\":true}")
            }
            let final = await KnowledgeResponseProgress.shared.snapshot(taskID: id)
            XCTAssertEqual(final.receivedBytes, 0)
            let stats = try await ProviderHTTPClient().send(server.request("/stats"))
            let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: stats.data) as? [String: Any])
            XCTAssertEqual((payload["paths"] as? [String] ?? []).filter { $0 == "/v1/chat/completions" }.count, 1)
        }
    }
    func testActualHTTPDiagnosticsRecordStatusTimingAndSizeWithoutSecrets() async throws {
        let server = try SSETestServer(); defer { server.stop() }
        let journal = ProcessingDiagnosticJournal(file: nil), id = UUID()
        let client = ProviderHTTPClient()
        try await ProcessingTrace.$journal.withValue(journal) {
            try await ProcessingTrace.$context.withValue(.init(scope: .asr, taskID: id.uuidString)) {
                let result = try await client.send(server.request("/stats"))
                XCTAssertEqual(result.status, 200)
                XCTAssertGreaterThan(result.data.count, 0)
            }
        }
        let report = await journal.report()
        XCTAssertEqual(report.events.map(\.event), [.httpStarted, .httpHeaders, .httpCompleted])
        XCTAssertTrue(report.events.allSatisfy { $0.context?.taskID == id })
        XCTAssertEqual(Set(report.events.compactMap { $0.detail.requestID }).count, 1)
        XCTAssertEqual(report.events.last?.detail.httpStatus, 200)
        XCTAssertGreaterThan(try XCTUnwrap(report.events.last?.detail.elapsedMS), 0)
        XCTAssertGreaterThan(try XCTUnwrap(report.events.last?.detail.responseBytes), 0)
        let encoded = String(decoding: try JSONEncoder().encode(report), as: UTF8.self)
        for forbidden in ["synthetic-fixture-only", "127.0.0.1", "Authorization", "Cookie", "http:"] {
            XCTAssertFalse(encoded.contains(forbidden))
        }
    }

    private actor Events {
        var values: [String] = []
        func append(_ data: Data) { values.append(String(decoding: data, as: UTF8.self)) }
    }

    func testActualHTTPYieldsBeforeProviderFinishesAndClosesAtTerminal() async throws {
        let server = try SSETestServer(); defer { server.stop() }
        let client = ProviderHTTPClient(), events = Events()
        try await client.stream(server.request("/stream")) { data in
            await events.append(data)
            if String(decoding: data, as: UTF8.self) == "first 中文" {
                // The server cannot send the next event before this consumer runs.
                _ = try await client.send(server.request("/release"))
                return true
            }
            return false
        }
        let received = await events.values
        XCTAssertEqual(received, ["first 中文", "second"])
        let stats = try await client.send(server.request("/stats"))
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: stats.data) as? [String: Any])
        XCTAssertEqual(payload["cookies"] as? [String], [], "SSE cookies must not be retained")
    }

    func testRealHTTPRejectsRedirectWrongTypeAndOversizedStream() async throws {
        let server = try SSETestServer(); defer { server.stop() }
        let client = ProviderHTTPClient(maximumResponseBytes: 64)
        let cases: [(String, ProviderTransportError)] = [
            ("/redirect", .http(302)), ("/failure", .http(401)), ("/wrong-type", .invalidResponse),
            ("/large-header", .responseTooLarge), ("/overflow", .responseTooLarge)]
        for (path, expected) in cases {
            do { try await client.stream(server.request(path)) { _ in XCTFail("Error body emitted"); return true }; XCTFail(path) }
            catch { XCTAssertEqual(error as? ProviderTransportError, expected) }
        }
        let stats = try await ProviderHTTPClient().send(server.request("/stats"))
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: stats.data) as? [String: Any])
        XCTAssertFalse((payload["paths"] as? [String] ?? []).contains("/unexpected-target"))
    }

    func testCancelWhileAwaitingNextByteAndPreserveConsumerError() async throws {
        let server = try SSETestServer(); defer { server.stop() }
        let client = ProviderHTTPClient()
        let first = expectation(description: "First event delivered")
        let task = Task {
            try await client.stream(server.request("/stream")) { _ in first.fulfill(); return true }
        }
        await fulfillment(of: [first], timeout: 5)
        task.cancel()
        do { try await task.value; XCTFail("Cancelled stream succeeded") } catch is CancellationError { }
        enum ConsumerFailure: Error { case staleHistory }
        do {
            try await client.stream(server.request("/stream")) { _ in throw ConsumerFailure.staleHistory }
            XCTFail("Consumer failure lost")
        } catch ConsumerFailure.staleHistory { }
    }
}

/// An isolated loopback producer. No credentials, real data, provider calls or personal DB.
private final class SSETestServer: @unchecked Sendable {
    private let process = Process()
    private let input = Pipe(), output = Pipe()
    private let exited = DispatchSemaphore(value: 0)
    let port: Int
    init() throws {
        process.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        process.environment = ProcessInfo.processInfo.environment.filter {
            ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "DEVELOPER_DIR", "SDKROOT"].contains($0.key)
        }
        process.arguments = ["-u", "-c", #"""
        import http.server,json,os,sys,threading
        threading.Timer(30,lambda:os._exit(1)).start()
        gate=threading.Event();paths=[];cookies=[]
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                paths.append(self.path)
                body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                assert self.path=='/v1/chat/completions' and body['stream'] is True
                assert body['response_format']['type']=='json_object'
                self.send_response(200);self.send_header('Content-Type','text/event-stream');self.end_headers()
                def emit(text,finish=None):
                    event={'choices':[{'delta':{'content':text},'finish_reason':finish}]}
                    self.wfile.write(('data: '+json.dumps(event)+'\n\n').encode());self.wfile.flush()
                try:
                    self.wfile.write(b': heartbeat\n\n');emit('{"ok":')
                    if gate.wait(8):
                        emit('true}','stop');self.wfile.write(b'data: [DONE]\n\n');self.wfile.flush()
                except (BrokenPipeError,ConnectionResetError):pass
            def do_GET(self):
                paths.append(self.path)
                if self.headers.get('Cookie'):cookies.append(self.headers['Cookie'])
                if self.path=='/redirect':
                    self.send_response(302);self.send_header('Location','/unexpected-target');self.end_headers();return
                if self.path=='/failure':
                    self.send_response(401);self.end_headers();self.wfile.write(b'private echoed credential');return
                self.send_response(200)
                self.send_header('Content-Type','application/json' if self.path in ['/stats','/release','/wrong-type'] else 'text/event-stream; charset=utf-8')
                self.send_header('Set-Cookie','provider_secret=do-not-retain')
                if self.path=='/large-header':self.send_header('Content-Length','999999')
                self.end_headers()
                try:
                    if self.path=='/release':gate.set();self.wfile.write(b'{}');return
                    if self.path=='/stats':self.wfile.write(json.dumps(dict(paths=paths,cookies=cookies)).encode());return
                    if self.path=='/overflow':self.wfile.write(b':'+b'x'*256);return
                    if self.path!='/stream':return
                    for byte in '\ufeff: heartbeat\r\ndata: first 中文\r\n\r\n'.encode():
                        self.wfile.write(bytes([byte]));self.wfile.flush()
                    if gate.wait(8):
                        self.wfile.write(b'data: second\n\n');self.wfile.flush()
                except (BrokenPipeError,ConnectionResetError):pass
            def log_message(self,*args):pass
        server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        print(server.server_port,flush=True)
        sys.stdin.readline();gate.set();server.shutdown();server.server_close();os._exit(0)
        """#]
        process.standardInput = input; process.standardOutput = output
        process.terminationHandler = { [exited] _ in exited.signal() }
        try process.run()
        try output.fileHandleForWriting.close(); try input.fileHandleForReading.close()
        var line = Data()
        while true {
            let byte = output.fileHandleForReading.readData(ofLength: 1)
            if byte.isEmpty || byte == Data([10]) { break }; line.append(byte)
        }
        guard let port = Int(String(decoding: line, as: UTF8.self)) else {
            if process.isRunning { process.terminate(); process.waitUntilExit() }
            throw CocoaError(.fileReadCorruptFile)
        }
        self.port = port
    }
    func request(_ path: String) -> URLRequest {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:\(port)" + path)!, timeoutInterval: 5)
        request.setValue("Bearer synthetic-fixture-only", forHTTPHeaderField: "Authorization")
        return request
    }
    func stop() {
        guard process.isRunning else { return }
        try? input.fileHandleForWriting.close()
        // Foundation waitUntilExit can hang on a cooperative executor after the
        // child has exited. Bound fixture teardown; never hide a leaked server.
        if exited.wait(timeout: .now() + 5) == .timedOut {
            if process.isRunning { process.terminate() }
            XCTFail("Loopback HTTP fixture did not terminate within five seconds")
        }
    }
}
#endif
