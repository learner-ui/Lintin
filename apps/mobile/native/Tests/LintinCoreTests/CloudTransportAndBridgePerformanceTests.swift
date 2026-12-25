import AVFoundation
import Foundation
import XCTest
@testable import LintinCore

private final class CountingSecretVault: ProviderSecretStore, @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [String: String] = [:]
    private var reads: [String: Int] = [:]

    func insert(_ secret: String, account: String) throws {
        lock.lock(); defer { lock.unlock() }
        entries[account] = secret
    }

    func read(account: String) throws -> String? {
        lock.lock(); defer { lock.unlock() }
        reads[account, default: 0] += 1
        return entries[account]
    }

    func remove(account: String) throws {
        lock.lock(); defer { lock.unlock() }
        entries.removeValue(forKey: account)
    }

    func readCount(for account: String) -> Int {
        lock.lock(); defer { lock.unlock() }
        return reads[account, default: 0]
    }

    func storedValue(for account: String) -> String? {
        lock.lock(); defer { lock.unlock() }
        return entries[account]
    }
}

private final class AdvancingInstantClock: @unchecked Sendable {
    private let lock = NSLock()
    private var current: ContinuousClock.Instant = ContinuousClock.now

    func now() -> ContinuousClock.Instant {
        lock.lock(); defer { lock.unlock() }
        return current
    }

    func advance(by duration: Duration) {
        lock.lock(); defer { lock.unlock() }
        current = current.advanced(by: duration)
    }
}

private actor InspectableCloudTransport: CloudHTTPTransport {
    struct Reply: Sendable {
        var status: Int = 200
        var json: String = "{}"
        var cookie: String? = nil
        var delayNs: UInt64 = 0
    }

    private var replies: [Reply]
    private(set) var requests: [URLRequest] = []

    init(_ replies: [Reply] = []) {
        self.replies = replies
    }

    func enqueue(_ more: [Reply]) {
        replies.append(contentsOf: more)
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        requests.append(request)
        return try await next(for: request.url!)
    }

    func upload(_ request: URLRequest, fromFile fileURL: URL) async throws -> (Data, HTTPURLResponse) {
        requests.append(request)
        return try await next(for: request.url!)
    }

    private func next(for url: URL) async throws -> (Data, HTTPURLResponse) {
        guard !replies.isEmpty else {
            throw URLError(.notConnectedToInternet)
        }
        let item = replies.removeFirst()
        if item.delayNs > 0 {
            try await Task.sleep(nanoseconds: item.delayNs)
        }
        let headers = item.cookie.map { ["Set-Cookie": $0] }
        let response = HTTPURLResponse(url: url, statusCode: item.status, httpVersion: "HTTP/2", headerFields: headers)!
        return (Data(item.json.utf8), response)
    }
}

final class CloudTransportAndBridgePerformanceTests: XCTestCase {
    private let origin = URL(string: "https://cloud.example.test")!
    private let user7JSON = #"{"user":{"id":7,"email":"u7@example.test","role":"member","status":"active"}}"#
    private let user8JSON = #"{"user":{"id":8,"email":"u8@example.test","role":"member","status":"active"}}"#
    private let cookie7 = "lintin_session=cookie-user-7; Path=/; Secure; HttpOnly; SameSite=Lax"
    private let cookie8 = "lintin_session=cookie-user-8; Path=/; Secure; HttpOnly; SameSite=Lax"

    func testSessionCookieCacheEliminatesPerRequestKeychainReadsAndStrictlyIsolatesAllLifecycleTransitions() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let audioFile = dir.appendingPathComponent("clip.mp3")
        try Data("MP3_BYTES".utf8).write(to: audioFile)

        let store = FileCloudPlaybackStateStore(fileURL: dir.appendingPathComponent("state.json"))
        let secrets = CountingSecretVault()
        let http = InspectableCloudTransport(
            [.init(json: user7JSON, cookie: cookie7)]
            + Array(repeating: .init(json: "{}"), count: 21)
        )
        let session = CloudAccountSession(origin: origin, secrets: secrets, transport: http, playbackStore: store)

        // 1. Login populates memory cache + Keychain; 20 concurrent/sequential API requests + mediaCookies + upload do ZERO Keychain reads!
        _ = try await session.verify(email: "u7@example.test", code: "123456")
        let id7 = try await session.identity()
        let readsAfterLogin = secrets.readCount(for: origin.absoluteString)
        XCTAssertEqual(readsAfterLogin, 0, "Login writes directly without reading Keychain")

        try await withThrowingTaskGroup(of: Void.self) { group in
            for idx in 1...20 {
                group.addTask {
                    _ = try await session.request(path: "/api/episodes/\(idx)", identity: id7)
                }
            }
            try await group.waitForAll()
        }
        let media = try await session.mediaCookies(identity: id7)
        XCTAssertEqual(media.first?.value, "cookie-user-7")
        _ = try await session.uploadMultipart(
            fileURL: audioFile,
            filename: "clip.mp3",
            mimeType: "audio/mpeg",
            fields: ["title": "Upload"],
            identity: id7,
            temporaryDirectory: dir.appendingPathComponent("tmp")
        )
        XCTAssertEqual(
            secrets.readCount(for: origin.absoluteString),
            0,
            "20 API calls + mediaCookies + uploadMultipart must read Keychain 0 times when session cookie is cached in actor"
        )

        // 2. Cold launch `restoreFast()` + 15 API requests reads Keychain cookie ONCE total (instead of 16 times).
        await http.enqueue(Array(repeating: .init(json: "{}"), count: 15))
        let coldSession = CloudAccountSession(origin: origin, secrets: secrets, transport: http, playbackStore: store)
        let fastCandidate = try await coldSession.restoreFast()
        let fast = try XCTUnwrap(fastCandidate)
        XCTAssertEqual(fast.user.id, 7)
        let readsAfterFastRestore = secrets.readCount(for: origin.absoluteString)
        XCTAssertEqual(readsAfterFastRestore, 1)
        for idx in 1...15 {
            _ = try await coldSession.request(path: "/api/episodes/\(idx)", identity: fast.identity)
        }
        XCTAssertEqual(secrets.readCount(for: origin.absoluteString), 1, "Warm requests after restoreFast must perform 0 Keychain reads")

        // 3. `suspend()` clears in-memory cookie while keeping Keychain; subsequent `restore()` re-reads Keychain fresh (+1).
        await coldSession.suspend()
        do {
            _ = try await coldSession.mediaCookies(identity: fast.identity)
            XCTFail("Suspended session must reject mediaCookies")
        } catch {
            XCTAssertEqual(error as? CloudAccountError, .signedOut)
        }
        await http.enqueue([.init(json: user7JSON)])
        _ = try await coldSession.restore()
        XCTAssertEqual(secrets.readCount(for: origin.absoluteString), 2)

        // 4. Switching directly from User 7 to User 8 replaces cached cookie immediately and never leaks User 7's cookie.
        await http.enqueue([
            .init(json: user8JSON, cookie: cookie8),
            .init(json: "{}")
        ])
        let loggedIn8 = try await coldSession.passwordLogin(email: "u8@example.test", password: "secret-password")
        XCTAssertEqual(loggedIn8.id, 8)
        let id8 = try await coldSession.identity()
        _ = try await coldSession.request(path: "/api/account", identity: id8)
        let sentAfterSwitch = await http.requests.last
        XCTAssertEqual(sentAfterSwitch?.value(forHTTPHeaderField: "Cookie"), "lintin_session=cookie-user-8")
        XCTAssertEqual(secrets.storedValue(for: origin.absoluteString), "cookie-user-8")

        // 5. 401 response immediately purges BOTH in-memory cached cookie and Keychain.
        await http.enqueue([.init(status: 401, json: #"{"detail":"Expired"}"#)])
        do {
            _ = try await coldSession.request(path: "/api/account", identity: id8)
            XCTFail("Expected 401 signedOut")
        } catch {
            XCTAssertEqual(error as? CloudAccountError, .signedOut)
        }
        XCTAssertNil(secrets.storedValue(for: origin.absoluteString))

        // 6. Re-login and `logout()` also purges both in-memory cache and Keychain even when logout POST fails offline.
        await http.enqueue([
            .init(json: user8JSON, cookie: cookie8),
            .init(status: 503, json: "{}")
        ])
        _ = try await coldSession.verify(email: "u8@example.test", code: "654321")
        try await coldSession.logout()
        XCTAssertNil(secrets.storedValue(for: origin.absoluteString))

        // 7. Separate origin never shares credentials even on the same secret store instance.
        let otherOrigin = URL(string: "https://other.example.test")!
        try secrets.insert("other-origin-cookie", account: otherOrigin.absoluteString)
        do {
            _ = try await coldSession.restoreFast()
            XCTFail("Origin-isolated session must not read another origin's cookie")
        } catch {
            XCTAssertEqual(error as? CloudAccountError, .signedOut)
        }
        XCTAssertEqual(secrets.storedValue(for: otherOrigin.absoluteString), "other-origin-cookie")
    }

    func testRequestBodyForwardsRawJSONBytesWithoutReencodingAndPerRouteTimeouts() async throws {
        let http = InspectableCloudTransport([
            .init(json: user7JSON, cookie: cookie7), // verify (30s)
            .init(json: #"{"job_id":"job_1"}"#),    // POST /api/episodes/12209/process (120s)
            .init(json: #"{"job_id":"job_2"}"#),    // POST /api/episodes/12209/process-ai (120s)
            .init(json: "{}"),                      // POST /api/episodes/12209/translations (120s)
            .init(json: "{}"),                      // POST /api/ask (120s)
            .init(json: "{}"),                      // POST /api/apple/catalog/resolve (120s)
            .init(json: "{}"),                      // GET /api/episodes/12209 (30s)
            .init(json: "{}"),                      // PUT /api/episodes/12209/state (30s, fast "{}")
            .init(json: "{}"),                      // POST /api/account/delete-code (30s)
            .init(json: "{}")                       // array body fallback -> nil httpBody
        ])
        let session = CloudAccountSession(origin: origin, secrets: CountingSecretVault(), transport: http)
        _ = try await session.verify(email: "u7@example.test", code: "123456")
        let id = try await session.identity()

        let exactProcessPayload = #"{"mode":"faithful","include_ai":true,"provider_id":2,"asr_profile_id":1,"confirm_asr":true,"confirmation_id":"ep-12209"}"#
        _ = try await session.request(
            path: "/api/episodes/12209/process",
            method: "POST",
            body: Data(exactProcessPayload.utf8),
            identity: id
        )
        _ = try await session.request(path: "/api/episodes/12209/process-ai", method: "POST", body: Data("{}".utf8), identity: id)
        _ = try await session.request(path: "/api/episodes/12209/translations", method: "POST", body: Data(#"{"language_code":"zh"}"#.utf8), identity: id)
        _ = try await session.request(path: "/api/ask", method: "POST", body: Data(#"{"question":"播客总结"}"#.utf8), identity: id)
        _ = try await session.request(path: "/api/apple/catalog/resolve", method: "POST", body: Data(#"{"collection_id":"1"}"#.utf8), identity: id)
        _ = try await session.request(path: "/api/episodes/12209", method: "GET", identity: id)
        _ = try await session.request(path: "/api/episodes/12209/state", method: "PUT", body: Data("{}".utf8), identity: id)
        try await session.requestDeleteCode()
        _ = try await session.request(path: "/api/lists", method: "POST", body: Data("[1,2,3]".utf8), identity: id)

        // Malformed JSON still throws before network send.
        do {
            _ = try await session.request(path: "/api/lists", method: "POST", body: Data("{broken".utf8), identity: id)
            XCTFail("Expected malformed JSON body to throw")
        } catch {}

        let captured = await http.requests
        XCTAssertEqual(captured.count, 10)
        // 0: auth verify POST -> 30s
        XCTAssertEqual(captured[0].timeoutInterval, 30, accuracy: 0.01)
        // 1: POST /process -> 120s AND exact UTF-8 bytes forwarded without key reordering/re-encoding!
        XCTAssertEqual(captured[1].timeoutInterval, 120, accuracy: 0.01)
        XCTAssertEqual(captured[1].httpBody, Data(exactProcessPayload.utf8))
        XCTAssertEqual(captured[1].value(forHTTPHeaderField: "Content-Type"), "application/json")
        // 2..5: POST /process-ai, /translations, /ask, /apple/catalog/resolve -> all 120s
        for idx in 2...5 {
            XCTAssertEqual(captured[idx].timeoutInterval, 120, accuracy: 0.01, "Index \(idx) must have 120s timeout")
        }
        // 6: GET /api/episodes/12209 -> 30s
        XCTAssertEqual(captured[6].timeoutInterval, 30, accuracy: 0.01)
        // 7: PUT /state with "{}" -> 30s & exact "{}" body
        XCTAssertEqual(captured[7].timeoutInterval, 30, accuracy: 0.01)
        XCTAssertEqual(captured[7].httpBody, Data("{}".utf8))
        // 8: POST /api/account/delete-code -> 30s
        XCTAssertEqual(captured[8].timeoutInterval, 30, accuracy: 0.01)
        // 9: Non-dictionary JSON array -> nil httpBody
        XCTAssertNil(captured[9].httpBody)
    }

    func testCloudURLTransportPreconnectCoalescesInFlightHonorsCooldownAccepts405AndSendsZeroCredentials() async throws {
        actor ProbeRecorder {
            var requests: [URLRequest] = []
            var nextStatus: Int = 200
            var shouldFail = false

            func setOutcome(status: Int = 200, fail: Bool = false) {
                self.nextStatus = status
                self.shouldFail = fail
            }

            func handle(_ req: URLRequest) async throws -> (Data, URLResponse) {
                requests.append(req)
                try await Task.sleep(for: .milliseconds(25))
                if shouldFail {
                    throw URLError(.notConnectedToInternet)
                }
                let resp = HTTPURLResponse(url: req.url!, statusCode: nextStatus, httpVersion: "HTTP/2", headerFields: nil)!
                return (Data("{}".utf8), resp)
            }
        }

        let clock = AdvancingInstantClock()
        let recorder = ProbeRecorder()
        let transport = CloudURLTransport(
            cooldown: .seconds(25),
            clock: { clock.now() },
            preconnectProbeOverride: { req in try await recorder.handle(req) }
        )

        let config = transport.configurationSnapshot
        XCTAssertNil(config.urlCache)
        XCTAssertNil(config.httpCookieStorage)
        XCTAssertFalse(config.httpShouldSetCookies)
        XCTAssertNil(config.urlCredentialStorage)
        XCTAssertEqual(config.networkServiceType, .responsiveData)
        XCTAssertEqual(config.httpMaximumConnectionsPerHost, 8)

        // 1. Plain http:// origins must never preconnect.
        await transport.preconnect(origin: URL(string: "http://insecure.example.test")!)
        let afterInsecure = await recorder.requests.count
        XCTAssertEqual(afterInsecure, 0)

        // 2. 6 concurrent preconnects coalesce into 1 single-flight GET /api/health without Cookie header.
        await withTaskGroup(of: Void.self) { group in
            for _ in 0..<6 {
                group.addTask { await transport.preconnect(origin: self.origin) }
            }
        }
        let afterBurst = await recorder.requests
        XCTAssertEqual(afterBurst.count, 1)
        XCTAssertEqual(afterBurst[0].url?.absoluteString, "https://cloud.example.test/api/health")
        XCTAssertEqual(afterBurst[0].httpMethod, "GET")
        XCTAssertEqual(afterBurst[0].timeoutInterval, 8, accuracy: 0.01)
        XCTAssertNil(afterBurst[0].value(forHTTPHeaderField: "Cookie"))

        // 3. Within 25s cooldown (+12s), foreground preconnect is a zero-request no-op.
        clock.advance(by: .seconds(12))
        await transport.preconnect(origin: origin)
        let afterCooldownSkip = await recorder.requests.count
        XCTAssertEqual(afterCooldownSkip, 1)

        // 4. Past 25s cooldown (+14s -> 26s total), even a 405 HTTP response counts as a warm H2 connection.
        clock.advance(by: .seconds(14))
        await recorder.setOutcome(status: 405, fail: false)
        await transport.preconnect(origin: origin)
        let after405 = await recorder.requests.count
        XCTAssertEqual(after405, 2)

        clock.advance(by: .seconds(5))
        await transport.preconnect(origin: origin)
        let after405Cooldown = await recorder.requests.count
        XCTAssertEqual(after405Cooldown, 2, "405 HTTP response proved H2 handshake succeeded and must respect cooldown")

        // 5. Network failure is swallowed silently AND does not poison cooldown, allowing immediate retry on recovery.
        clock.advance(by: .seconds(25))
        await recorder.setOutcome(status: 200, fail: true)
        await transport.preconnect(origin: origin)
        let afterFail = await recorder.requests.count
        XCTAssertEqual(afterFail, 3)

        clock.advance(by: .seconds(1))
        await recorder.setOutcome(status: 200, fail: false)
        await transport.preconnect(origin: origin)
        let afterRecovery = await recorder.requests.count
        XCTAssertEqual(afterRecovery, 4, "Failed preconnect must allow immediate retry once network recovers")
    }

    func testCloudBridgeRequestRegistryHandlesConcurrentReservationsPreAttachCancelAndTeardown() async throws {
        let registry = CloudBridgeRequestRegistry()

        // 1. Duplicate requestID is rejected while reserved/active, then allowed again once finished.
        let tok1 = try XCTUnwrap(registry.begin(id: "req-1"))
        XCTAssertNil(registry.begin(id: "req-1"), "Duplicate in-flight requestID must be rejected")
        XCTAssertEqual(registry.activeCount, 1)

        // 2. Pre-attach cancellation race (`cancel` called before `attach`) immediately cancels the attached task!
        registry.cancel(id: "req-1")
        let preCancelledExpectation = expectation(description: "Pre-cancelled task observes isCancelled")
        let task1 = Task.detached {
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(5))
            }
            preCancelledExpectation.fulfill()
        }
        registry.attach(task1, for: "req-1", token: tok1)
        await fulfillment(of: [preCancelledExpectation], timeout: 2.0)
        registry.finish(id: "req-1", token: tok1)
        XCTAssertEqual(registry.activeCount, 0)
        XCTAssertNotNil(registry.begin(id: "req-1"), "Finished requestID can be reused cleanly")
        registry.cancelAll()

        // 3. Concurrent running tasks + selective cancel + cancelAll teardown.
        let tokA = try XCTUnwrap(registry.begin(id: "req-A"))
        let tokB = try XCTUnwrap(registry.begin(id: "req-B"))
        let cancelledA = expectation(description: "Task A cancelled")
        let completedB = expectation(description: "Task B completed off MainActor")

        let taskA = Task.detached {
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(5))
            }
            cancelledA.fulfill()
        }
        let taskB = Task.detached {
            XCTAssertFalse(Thread.isMainThread, "Detached bridge worker must serialize JSON off the UI main thread")
            try? await Task.sleep(for: .milliseconds(20))
            if !Task.isCancelled {
                completedB.fulfill()
            }
        }
        registry.attach(taskA, for: "req-A", token: tokA)
        registry.attach(taskB, for: "req-B", token: tokB)

        registry.cancel(id: "req-A")
        await fulfillment(of: [cancelledA, completedB], timeout: 2.0)
        registry.finish(id: "req-A", token: tokA)
        registry.finish(id: "req-B", token: tokB)
        XCTAssertEqual(registry.activeCount, 0)
    }

    @MainActor
    func testReadQueueStateCoalescesWithColdStartReconciliationAndEliminatesDuplicateQueueFetch() async throws {
        let clock = AdvancingInstantClock()
        let queuedJSON = #"[{"id":12209,"title":"152 韩国考察回顾","podcast_title":"疯投圈","podcast_id":136}]"#
        let refreshedJSON = #"[{"id":12209,"title":"152 韩国考察回顾","podcast_title":"疯投圈","podcast_id":136},{"id":12210,"title":"153 新节目","podcast_title":"疯投圈","podcast_id":136}]"#

        let http = InspectableCloudTransport([
            .init(json: user7JSON, cookie: cookie7),        // verify
            .init(json: queuedJSON, delayNs: 35_000_000),   // 1x state=queued during reconcileNow()
            .init(json: "[]", delayNs: 15_000_000),         // 1x state=history&limit=1 during reconcileNow()
            .init(json: refreshedJSON)                      // explicit refresh after maxStaleAge (>3s)
        ])
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = FileCloudPlaybackStateStore(fileURL: dir.appendingPathComponent("state.json"))
        let session = CloudAccountSession(origin: origin, secrets: CountingSecretVault(), transport: http, playbackStore: store)
        let loggedIn = try await session.verify(email: "u7@example.test", code: "123456")
        let id = try await session.identity()

        let repo = CloudPlaybackRepository(session: session, identity: id, userID: loggedIn.id, clock: { clock.now() })
        let runtime = NativePlaybackRuntime(
            defaultPlaybackRepository: IdlePlaybackRepository(),
            engine: NativeAudioPlayer(player: AVPlayer(), sessionActivation: {})
        )
        try await runtime.switchLibrary(to: repo)

        // Simulate `MobileCloudRuntime.activate` starting background reconciliation while `useNativeQueue` calls `queueState`:
        runtime.queue.startBackgroundReconciliationIfNeeded()
        let mountedQueue = try await runtime.queue.readQueueState(maxStaleAge: .seconds(3))
        XCTAssertEqual(mountedQueue.episodeIDs, [12209])

        let startupRequests = await http.requests
        let queuedFetches = startupRequests.filter { ($0.url?.query ?? "").contains("state=queued") }
        XCTAssertEqual(queuedFetches.count, 1, "Cold-start queueState must reuse in-flight reconciliation instead of double-fetching 500 items")

        // Immediate second `readQueueState` within 3s also reuses warm queue with 0 network calls:
        clock.advance(by: .seconds(1))
        let warmQueue = try await runtime.queue.readQueueState(maxStaleAge: .seconds(3))
        XCTAssertEqual(warmQueue.episodeIDs, [12209])
        let afterWarmCount = await http.requests.count
        XCTAssertEqual(afterWarmCount, startupRequests.count)

        // Past 3s stale threshold, `readQueueState` performs a real online refresh and picks up new episode 12210:
        clock.advance(by: .seconds(3))
        let refreshedQueue = try await runtime.queue.readQueueState(maxStaleAge: .seconds(3))
        XCTAssertEqual(refreshedQueue.episodeIDs, [12209, 12210])
    }

    func testJobIDAllowlistAccepts68CharColonAndPercentEncodedIDsWhileBlockingTraversalAndObfuscation() async throws {
        let sha64 = "417b072b06668af4cd136f28118be7b2eb318eb909af45b0f7f307bb86b10f0e"
        let rawColonJobID = "asr:\(sha64)" // 68 chars
        let encodedUpperJobID = "asr%3A\(sha64)" // JS encodeURIComponent
        let encodedLowerJobID = "asr%3a\(sha64)"
        let underscoreJobID = "asr_\(sha64.prefix(60))" // 64 chars r60 format
        let max128JobID = "asr:" + String(repeating: "f", count: 124) // 128 chars boundary

        let validPaths = [
            "/api/jobs/\(rawColonJobID)",
            "/api/jobs/\(encodedUpperJobID)",
            "/api/jobs/\(encodedLowerJobID)",
            "/api/jobs/\(underscoreJobID)",
            "/api/jobs/\(max128JobID)",
            "/api/ai/runs/ai%3A\(sha64)",
            "/api/search/preview/episode/apple%3A1794422481"
        ]
        for path in validPaths {
            XCTAssertTrue(CloudAccountSession.allowed(path: path, method: "GET"), "Expected valid path to be allowed: \(path)")
        }

        // Admin verification-runs also supports colon / %3A up to 128 chars for admin only:
        XCTAssertFalse(CloudAccountSession.allowed(path: "/api/asr/providers/verification-runs/verify%3A\(sha64)", method: "GET", role: "member"))
        XCTAssertTrue(CloudAccountSession.allowed(path: "/api/asr/providers/verification-runs/verify%3A\(sha64)", method: "GET", role: "admin"))

        // Negative cases: traversal, encoded slashes/dots, double-encoding, control chars, >128 chars, obfuscated ASCII
        let over128JobID = "asr:" + String(repeating: "f", count: 125) // 129 chars
        let blockedPaths = [
            "/api/jobs/..%2Fauth%2Fme",
            "/api/jobs/%2e%2e%2fauth%2fme",
            "/api/jobs/..%2fadmin%2fusers",
            "/api/jobs/asr%2Fextra",
            "/api/jobs/asr%5Cextra",
            "/api/jobs/asr%253A\(sha64)",
            "/api/jobs/asr%00null",
            "/api/jobs/asr%0D%0Ainjected",
            "/api/jobs/asr%20space",
            "/api/jobs/\(over128JobID)",
            "/api/%65pisodes",
            "/api/jobs//\(underscoreJobID)"
        ]
        for path in blockedPaths {
            XCTAssertFalse(CloudAccountSession.allowed(path: path, method: "GET", role: "admin"), "Must reject malicious/overlong path: \(path)")
        }

        // End-to-end `CloudAccountSession.request` execution check for both `asr%3A...` and `asr:...` + traversal block:
        let runningJobJSON = #"{"job_id":"asr:417b072b06668af4cd136f28118be7b2eb318eb909af45b0f7f307bb86b10f0e","status":"RUNNING","stage":"transcribing","progress":28}"#
        let http = InspectableCloudTransport([
            .init(json: user7JSON, cookie: cookie7),
            .init(json: runningJobJSON),
            .init(json: runningJobJSON),
            .init(json: runningJobJSON)
        ])
        let session = CloudAccountSession(origin: origin, secrets: CountingSecretVault(), transport: http)
        _ = try await session.verify(email: "u7@example.test", code: "123456")
        let id = try await session.identity()

        let r1 = try await session.request(path: "/api/jobs/\(encodedUpperJobID)", method: "GET", identity: id)
        XCTAssertEqual(String(decoding: r1, as: UTF8.self), runningJobJSON)

        let r2 = try await session.request(path: "/api/jobs/\(rawColonJobID)", method: "GET", identity: id)
        XCTAssertEqual(String(decoding: r2, as: UTF8.self), runningJobJSON)

        let r3 = try await session.request(path: "/api/jobs/\(underscoreJobID)", method: "GET", identity: id)
        XCTAssertEqual(String(decoding: r3, as: UTF8.self), runningJobJSON)

        do {
            _ = try await session.request(path: "/api/jobs/..%2Fauth%2Fme", method: "GET", identity: id)
            XCTFail("Expected encoded path traversal to throw invalidRequest")
        } catch {
            XCTAssertEqual(error as? CloudAccountError, .invalidRequest)
        }
        let sentCount = await http.requests.count
        XCTAssertEqual(sentCount, 4, "Rejected traversal must never hit transport")
    }
}
