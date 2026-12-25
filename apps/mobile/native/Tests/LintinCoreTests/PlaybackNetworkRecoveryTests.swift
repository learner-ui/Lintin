#if os(macOS)
import AVFoundation
import XCTest
@testable import LintinCore

/// Real AVPlayer + real podcast bytes over loopback. The server resets every
/// initial connection until the engine observes failure and schedules recovery.
final class PlaybackNetworkRecoveryTests: XCTestCase {
    @MainActor func testConnectionResetRecoversWithoutASecondUserPlay() async throws {
        guard let media = ProcessInfo.processInfo.environment["LINTIN_AUDIO_FILE"] else { throw XCTSkip("Provide an authorized real audio file") }
        let server = try PlaybackResetServer(media: media); defer { server.stop() }
        let av = AVPlayer(); av.isMuted = true
        let engine = NativeAudioPlayer(player: av); defer { engine.pause() }
        var released = false
        engine.onSnapshot = { state in
            if state.status == "loading", av.currentItem?.status == .failed, !released {
                released = true
                Task { _ = try await URLSession.shared.data(from: server.url("/allow")) }
            }
        }
        try await engine.load(.init(episodeID: 1, title: "Real audio recovery fixture", podcastTitle: "Fixture",
                                    url: server.url("/audio.m4a"), position: 2))
        let deadline = Date().addingTimeInterval(25)
        while (engine.snapshot.status != "playing" || engine.snapshot.position < 2.2) && Date() < deadline {
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertTrue(released, "The initial real connection reset must reach the engine's recovery path")
        XCTAssertEqual(engine.snapshot.status, "playing")
        XCTAssertGreaterThan(engine.snapshot.position, 2.1)
        XCTAssertGreaterThan(try XCTUnwrap(engine.snapshot.duration), 2)
        XCTAssertNil(engine.snapshot.error)
    }
}

private final class PlaybackResetServer: @unchecked Sendable {
    private let process = Process(), input = Pipe(), output = Pipe()
    private let exited = DispatchSemaphore(value: 0)
    let port: Int
    init(media: String) throws {
        process.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        process.environment = ProcessInfo.processInfo.environment.filter { ["PATH", "HOME", "TMPDIR", "LANG"].contains($0.key) }
        process.arguments = ["-u", "-c", #"""
        import http.server,os,sys,threading,socket,struct,re
        threading.Timer(35,lambda:os._exit(1)).start()
        audio=open(sys.argv[1],'rb').read();allowed=threading.Event()
        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version='HTTP/1.1'
            def do_GET(self):
                if self.path=='/allow':
                    allowed.set();self.send_response(200);self.send_header('Content-Length','0');self.end_headers();return
                match=re.match(r'bytes=(\d+)-(\d*)',self.headers.get('Range',''))
                start=int(match[1]) if match else 0
                end=min(int(match[2]) if match and match[2] else len(audio)-1,len(audio)-1)
                self.send_response(206 if match else 200)
                self.send_header('Content-Type','audio/mp4');self.send_header('Accept-Ranges','bytes')
                self.send_header('Content-Length',str(end-start+1));self.send_header('Connection','close')
                if match:self.send_header('Content-Range',f'bytes {start}-{end}/{len(audio)}')
                self.end_headers()
                try:
                    if not allowed.is_set():
                        self.wfile.write(audio[start:min(start+64,end+1)]);self.wfile.flush()
                        self.connection.setsockopt(socket.SOL_SOCKET,socket.SO_LINGER,struct.pack('ii',1,0));self.connection.close();return
                    self.wfile.write(audio[start:end+1])
                except (BrokenPipeError,ConnectionResetError):pass
            def log_message(self,*args):pass
        server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        print(server.server_port,flush=True);sys.stdin.readline();server.shutdown();server.server_close();os._exit(0)
        """#, media]
        process.standardInput = input; process.standardOutput = output
        process.terminationHandler = { [exited] _ in exited.signal() }
        try process.run()
        try output.fileHandleForWriting.close(); try input.fileHandleForReading.close()
        var line = Data()
        while true { let byte = output.fileHandleForReading.readData(ofLength: 1); if byte.isEmpty || byte == Data([10]) { break }; line.append(byte) }
        guard let port = Int(String(decoding: line, as: UTF8.self)) else { process.terminate(); throw CocoaError(.fileReadCorruptFile) }
        self.port = port
    }
    func url(_ path: String) -> URL { URL(string: "http://127.0.0.1:\(port)" + path)! }
    func stop() {
        guard process.isRunning else { return }
        try? input.fileHandleForWriting.close()
        if exited.wait(timeout: .now() + 5) == .timedOut {
            if process.isRunning { process.terminate() }
            XCTFail("Playback fixture server did not exit")
        }
    }
}
#endif
