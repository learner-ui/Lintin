import Capacitor
import Foundation
import Network
import UIKit

/// YouTube refuses embeds that arrive without an http(s) Referer (player errors 152/153), and WebKit sends none from
/// the app's `capacitor://` page. The shared Web player therefore runs in a tiny wrapper page served on the device's
/// loopback interface: the wrapper hosts the official IFrame API and relays its events to the app page
/// (`src/player/youtube-embed-shim.ts`). The server only answers `GET /youtube-player.html` with that static page.
final class YouTubeEmbedHost: @unchecked Sendable {
    static let shared = YouTubeEmbedHost()
    static let path = "/youtube-player.html"
    private let queue = DispatchQueue(label: "app.lintin.mobile.youtube-embed")
    private var listener: NWListener?
    private var port: UInt16?
    private var waiters: [(Result<UInt16, Error>) -> Void] = []

    private init() {
        // Release the loopback socket on background entry and recreate lazily only if a YouTube embed requests it.
        for name in [UIApplication.didEnterBackgroundNotification, UIApplication.willEnterForegroundNotification] {
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { [weak self] _ in
                self?.queue.async { self?.listener?.cancel(); self?.listener = nil; self?.port = nil }
            }
        }
    }

    func url() async throws -> String {
        let port = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<UInt16, Error>) in
            queue.async { self.start { continuation.resume(with: $0) } }
        }
        return "http://127.0.0.1:\(port)\(Self.path)"
    }

    private func start(_ completion: @escaping (Result<UInt16, Error>) -> Void) {
        if let port { completion(.success(port)); return }
        waiters.append(completion)
        guard listener == nil else { return }
        do {
            let parameters = NWParameters.tcp
            parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
            let listener = try NWListener(using: parameters)
            listener.newConnectionHandler = { [weak self] connection in self?.serve(connection) }
            listener.stateUpdateHandler = { [weak self, weak listener] state in
                guard let self, let listener, listener === self.listener else { return }
                switch state {
                case .ready:
                    guard let port = listener.port?.rawValue else { return }
                    self.port = port; self.finish(.success(port))
                case .failed(let error):
                    listener.cancel(); self.listener = nil; self.port = nil; self.finish(.failure(error))
                default: break
                }
            }
            self.listener = listener
            listener.start(queue: queue)
        } catch {
            finish(.failure(error))
        }
    }

    private func finish(_ result: Result<UInt16, Error>) {
        let pending = waiters
        waiters = []
        pending.forEach { $0(result) }
    }

    private func serve(_ connection: NWConnection) {
        connection.start(queue: queue)
        connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { data, _, _, _ in
            let line = data.flatMap { String(data: $0, encoding: .utf8) }?.components(separatedBy: "\r\n").first ?? ""
            let parts = line.split(separator: " ")
            let path = parts.count >= 2 ? parts[1].split(separator: "?", maxSplits: 1).first.map(String.init) : nil
            let found = parts.first == "GET" && path == Self.path
            let body = Data((found ? Self.page : "Not Found").utf8)
            let head = "HTTP/1.1 \(found ? "200 OK" : "404 Not Found")\r\nContent-Type: \(found ? "text/html" : "text/plain"); charset=utf-8\r\n"
                + "Content-Length: \(body.count)\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
            connection.send(content: Data(head.utf8) + body, completion: .contentProcessed { _ in connection.cancel() })
        }
    }

    /// The official IFrame API inside an http origin. Commands are accepted only from the embedding app page;
    /// events carry only player state and clock.
    static let page = #"""
    <!doctype html>
    <html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="referrer" content="strict-origin-when-cross-origin">
    <style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#000}#player{display:block;width:100%;height:100%}</style>
    </head><body><div id="player"></div><script>
    (() => {
      const query = new URLSearchParams(location.search);
      let vars = {};
      try { vars = JSON.parse(query.get('vars') || '{}'); } catch (error) { vars = {}; }
      vars.origin = location.origin;
      let player = null;
      let timer = null;
      const post = (message) => parent.postMessage(message, '*');
      const clock = () => ({ time: player && player.getCurrentTime ? player.getCurrentTime() : 0,
        duration: player && player.getDuration ? player.getDuration() : 0 });
      const stopClock = () => { if (timer !== null) { clearInterval(timer); timer = null; } };
      const syncClock = () => {
        const playing = document.visibilityState !== 'hidden' && player && player.getPlayerState && player.getPlayerState() === 1;
        if (!playing) { stopClock(); return; }
        if (timer === null) {
          timer = setInterval(() => {
            if (document.visibilityState === 'hidden' || !player || !player.getPlayerState || player.getPlayerState() !== 1) {
              stopClock();
              return;
            }
            post(Object.assign({ type: 'time' }, clock()));
          }, 250);
        }
      };
      document.addEventListener('visibilitychange', syncClock);
      window.onYouTubeIframeAPIReady = () => {
        player = new YT.Player('player', {
          videoId: query.get('v') || '', host: query.get('host') || 'https://www.youtube-nocookie.com',
          width: '100%', height: '100%', playerVars: vars,
          events: {
            onReady: () => { syncClock(); post(Object.assign({ type: 'ready' }, clock())); },
            onStateChange: (event) => { syncClock(); post(Object.assign({ type: 'state', data: event.data }, clock())); },
            onError: (event) => { stopClock(); post({ type: 'error', code: event.data }); },
            onAutoplayBlocked: () => { stopClock(); post({ type: 'autoplayBlocked' }); },
          },
        });
      };
      addEventListener('message', (event) => {
        if (event.source !== parent || !player || !event.data) return;
        const command = event.data;
        if (command.cmd === 'play') player.playVideo();
        else if (command.cmd === 'pause') player.pauseVideo();
        else if (command.cmd === 'seek' && Number.isFinite(command.seconds)) player.seekTo(command.seconds, true);
      });
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.onerror = () => post({ type: 'error', code: 'api' });
      document.head.appendChild(script);
    })();
    </script></body></html>
    """#
}

@objc(YouTubeEmbedPlugin)
public final class YouTubeEmbedPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "YouTubeEmbedPlugin"
    public let jsName = "LintinYouTubeEmbed"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "url", returnType: CAPPluginReturnPromise)]

    @objc func url(_ call: CAPPluginCall) {
        Task {
            do { call.resolve(["url": try await YouTubeEmbedHost.shared.url()]) }
            catch { call.reject("暂时无法准备视频播放器，请重试。", "YOUTUBE_EMBED_UNAVAILABLE") }
        }
    }
}
