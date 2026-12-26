import XCTest
import AVFoundation
@testable import LintinCore

private final class CloudTestSecrets: ProviderSecretStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    func insert(_ secret: String, account: String) throws { lock.lock(); defer { lock.unlock() }; values[account] = secret }
    func read(account: String) throws -> String? { lock.lock(); defer { lock.unlock() }; return values[account] }
    func remove(account: String) throws { lock.lock(); defer { lock.unlock() }; values.removeValue(forKey: account) }
}

private actor CloudTestHTTP: CloudHTTPTransport {
    struct Reply { var status = 200; var json = "{}"; var cookie: String?; var delay: UInt64 = 0 }
    var replies: [Reply]
    var requests: [URLRequest] = []
    var inFlight = 0
    var maxInFlight = 0
    init(_ replies: [Reply]) { self.replies = replies }
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        requests.append(request)
        guard !replies.isEmpty else { throw URLError(.notConnectedToInternet) }
        let reply = replies.removeFirst()
        inFlight += 1
        maxInFlight = max(maxInFlight, inFlight)
        defer { inFlight -= 1 }
        if reply.delay > 0 { try await Task.sleep(nanoseconds: reply.delay) }
        return (Data(reply.json.utf8), HTTPURLResponse(url: request.url!, statusCode: reply.status, httpVersion: nil,
            headerFields: reply.cookie.map { ["Set-Cookie": $0] })!)
    }
}

final class CloudAccountTests: XCTestCase {
    func testDefaultSessionUsesOfficialHTTPSOriginAndIsolatesCookies() async throws {
        let secrets = CloudTestSecrets()
        try secrets.insert("unrelated-cookie", account: origin.absoluteString)
        let http = CloudTestHTTP([.init(json: user, cookie: cookie)])
        let session = CloudAccountSession(secrets: secrets, transport: http,
                                          playbackStore: InMemoryCloudPlaybackStateStore())
        XCTAssertEqual(session.origin.absoluteString, "https://lintin.top")
        _ = try await session.verify(email: "reader@example.test", code: "123456")
        let requests = await http.requests
        let request = try XCTUnwrap(requests.first)
        XCTAssertEqual(request.url?.scheme, "https")
        XCTAssertEqual(request.url?.host, "lintin.top")
        XCTAssertNil(request.value(forHTTPHeaderField: "Cookie"))
        XCTAssertEqual(try secrets.read(account: session.origin.absoluteString), "test-session-only")
        XCTAssertEqual(try secrets.read(account: origin.absoluteString), "unrelated-cookie")
    }

    func testAnotherServerCannotRestoreCredentialsForTheSameUser() async throws {
        let secrets = CloudTestSecrets()
        let first = CloudAccountSession(origin: origin, secrets: secrets,
            transport: CloudTestHTTP([.init(json: user, cookie: cookie)]))
        _ = try await first.verify(email: "reader@example.test", code: "123456")
        let secondOrigin = try XCTUnwrap(URL(string: "https://pod.example.org"))
        let http = CloudTestHTTP([.init(json: user, cookie: cookie)])
        let second = CloudAccountSession(origin: secondOrigin, secrets: secrets, transport: http)
        do {
            _ = try await second.restore()
            XCTFail("another server's cookie was restored")
        } catch { XCTAssertEqual(error as? CloudAccountError, .signedOut) }
        _ = try await second.verify(email: "reader@example.test", code: "123456")
        let requests = await http.requests
        XCTAssertEqual(requests.count, 1)
        XCTAssertEqual(requests.first?.url?.host, "pod.example.org")
        XCTAssertNil(requests.first?.value(forHTTPHeaderField: "Cookie"))
        XCTAssertNotEqual(CloudAccountSession.accountKey(origin: origin, userID: 7),
                          CloudAccountSession.accountKey(origin: secondOrigin, userID: 7))
    }

    private let user = #"{"user":{"id":7,"email":"reader@example.test","role":"member","status":"active"}}"#
    private let origin = URL(string: "https://cloud.example.test")!
    private var cookie: String { "lintin_session=test-session-only; Path=/; Secure; HttpOnly; SameSite=Lax" }

    func testLoginStoresCookieOnlyInNativeSecretStoreAndRestores() async throws {
        let secrets = CloudTestSecrets(), http = CloudTestHTTP([.init(json: user, cookie: cookie), .init(json: user)])
        let session = CloudAccountSession(origin: origin, secrets: secrets, transport: http)
        let loggedIn = try await session.verify(email: "reader@example.test", code: "123456")
        XCTAssertEqual(loggedIn.id, 7)
        XCTAssertEqual(try secrets.read(account: origin.absoluteString), "test-session-only")
        let restored = try await session.restore()
        XCTAssertEqual(restored, loggedIn)
        let requests = await http.requests
        XCTAssertNil(requests[0].value(forHTTPHeaderField: "Cookie"))
        XCTAssertEqual(requests[1].value(forHTTPHeaderField: "Cookie"), "lintin_session=test-session-only")
        let encoded = String(decoding: try JSONEncoder().encode(loggedIn), as: UTF8.self)
        XCTAssertFalse(encoded.contains("test-session-only"))
    }

    func testInsecureCookieCannotBecomeSession() async throws {
        let secrets = CloudTestSecrets(), http = CloudTestHTTP([.init(json: user, cookie: "lintin_session=bad; Path=/")])
        let session = CloudAccountSession(origin: origin, secrets: secrets, transport: http)
        do { _ = try await session.verify(email: "a@b.test", code: "123456"); XCTFail("insecure cookie accepted") }
        catch { XCTAssertEqual(error as? CloudAccountError, .invalidResponse) }
        XCTAssertNil(try secrets.read(account: origin.absoluteString))
    }

    func testExpiredSessionErasesCredentialAndRejectsOldAccountRepository() async throws {
        let secrets = CloudTestSecrets(), http = CloudTestHTTP([.init(json: user, cookie: cookie), .init(status: 401)])
        let session = CloudAccountSession(origin: origin, secrets: secrets, transport: http)
        _ = try await session.verify(email: "a@b.test", code: "123456")
        let identity = try await session.identity()
        do { _ = try await session.request(path: "/api/episodes", identity: identity); XCTFail("401 accepted") }
        catch { XCTAssertEqual(error as? CloudAccountError, .signedOut) }
        XCTAssertNil(try secrets.read(account: origin.absoluteString))
        do { _ = try await session.request(path: "/api/episodes", identity: identity); XCTFail("old identity accepted") }
        catch { XCTAssertEqual(error as? CloudAccountError, .staleSession) }
        let count = await http.requests.count
        XCTAssertEqual(count, 2)
    }

    func testOfflineLogoutStillErasesCookie() async throws {
        let secrets = CloudTestSecrets(), http = CloudTestHTTP([.init(json: user, cookie: cookie)])
        let session = CloudAccountSession(origin: origin, secrets: secrets, transport: http)
        _ = try await session.verify(email: "a@b.test", code: "123456")
        try await session.logout()
        XCTAssertNil(try secrets.read(account: origin.absoluteString))
    }

    func testBridgeAllowlistRejectsSecretsProvidersAndAlternateOrigins() {
        for path in [
            "https://evil.test/api/episodes", "//evil.test/api/episodes",
            "/api/auth/me", "/api/auth/password/login", "/api/providers",
            "/api/ai/providers/1/keys", "/api/ai/settings", "/api/asr/providers/verification-runs",
            "/api/admin/users", "/api/episodes/../auth/me", "/api/%65pisodes", "/api/episodes#x"
        ] {
            XCTAssertFalse(CloudAccountSession.allowed(path: path, method: "GET"), path)
        }
        XCTAssertFalse(CloudAccountSession.allowed(path: "/api/ai/providers", method: "POST"))
        XCTAssertFalse(CloudAccountSession.allowed(path: "/api/asr/providers", method: "POST"))
        XCTAssertFalse(CloudAccountSession.allowed(path: "/api/account", method: "DELETE"))
        XCTAssertFalse(CloudAccountSession.allowed(path: "/api/episodes/1/state?bad=1", method: "PUT"))
        XCTAssertTrue(CloudAccountSession.allowed(path: "/api/episodes?query=%E6%92%AD%E5%AE%A2", method: "GET"))
        XCTAssertTrue(CloudAccountSession.allowed(path: "/api/episodes/1/state", method: "PUT"))
        // ADR 0007: signed-in cloud IPA executes hosted discovery, processing, ask, uploads & export routes.
        for (method, path) in [
            ("GET", "/api/discovery/home"), ("GET", "/api/search?q=ai"),
            ("GET", "/api/public/samples"),
            ("GET", "/api/episodes/1/export/markdown"), ("GET", "/api/uploads/usage"),
            ("GET", "/api/ai/providers"), ("GET", "/api/asr/providers"),
            ("GET", "/api/jobs/job_abc123"), ("GET", "/api/ai/runs/run_abc123"),
            ("GET", "/api/jobs/asr:417b072b06668af4cd136f28118be7b2eb318eb909af45b0f7f307bb86b10f0e"),
            ("GET", "/api/jobs/asr%3A417b072b06668af4cd136f28118be7b2eb318eb909af45b0f7f307bb86b10f0e"),
            ("GET", "/api/jobs/asr_417b072b06668af4cd136f28118be7b2eb318eb909af45b0f7f307bb86b1"),
            ("POST", "/api/episodes/1/process"), ("POST", "/api/episodes/1/unlock"),
            ("POST", "/api/ask"), ("POST", "/api/podcasts/import"), ("PATCH", "/api/account")
        ] {
            XCTAssertTrue(CloudAccountSession.allowed(path: path, method: method), "\(method) \(path)")
        }
        // Admin role unlocks server management routes without weakening origin/auth/secret boundaries.
        for (method, path) in [
            ("GET", "/api/admin/users"), ("GET", "/api/admin/users/7"), ("GET", "/api/admin/asr-pool"),
            ("GET", "/api/ai/settings"), ("GET", "/api/ai/providers/1/keys"),
            ("GET", "/api/asr/providers/1/verification-runs"), ("GET", "/api/public-corpus/feeds"),
            ("POST", "/api/admin/users/7/actions"), ("POST", "/api/ai/providers"), ("POST", "/api/ai/providers/1/keys"),
            ("POST", "/api/ai/models/preview"), ("POST", "/api/ai/test"),
            ("POST", "/api/asr/providers/1/credentials"), ("POST", "/api/asr/providers/1/probe"),
            ("POST", "/api/public-corpus/feeds"), ("POST", "/api/public-corpus/feeds/2/sync"),
            ("PUT", "/api/ai/providers/1"), ("PUT", "/api/asr/providers/1/credentials/3"),
            ("PATCH", "/api/public-corpus/feeds/2"), ("DELETE", "/api/ai/providers/1/keys/3")
        ] {
            XCTAssertFalse(CloudAccountSession.allowed(path: path, method: method, role: "member"), "member must reject \(method) \(path)")
            XCTAssertTrue(CloudAccountSession.allowed(path: path, method: method, role: "admin"), "admin must allow \(method) \(path)")
        }
        for path in [
            "https://evil.test/api/admin/users", "/api/auth/me", "/api/providers", "/api/admin/../auth/me"
        ] {
            XCTAssertFalse(CloudAccountSession.allowed(path: path, method: "GET", role: "admin"), path)
        }
        XCTAssertFalse(CloudAccountSession.allowed(path: "/api/account", method: "DELETE", role: "admin"))
    }

    func testLatePlayerCommandsCannotCrossLibraryOrAccountSwitch() {
        let account = UUID(), other = UUID()
        XCTAssertTrue(PlaybackLibraryScope.accepts(nil, current: nil, switching: false))
        XCTAssertTrue(PlaybackLibraryScope.accepts(account.uuidString, current: account, switching: false))
        XCTAssertFalse(PlaybackLibraryScope.accepts(nil, current: account, switching: false))
        XCTAssertFalse(PlaybackLibraryScope.accepts(account.uuidString, current: nil, switching: false))
        XCTAssertFalse(PlaybackLibraryScope.accepts(account.uuidString, current: other, switching: false))
        XCTAssertFalse(PlaybackLibraryScope.accepts(account.uuidString, current: account, switching: true))
    }

    func testPlaybackReadsServerPositionAndScopesMediaCookie() async throws {
        let detail = #"{"episode":{"id":3,"title":"Cloud episode","podcast_title":"Podcast","podcast_id":9,"duration_seconds":400},"state":{"play_position_seconds":123},"media":{"kind":"audio"}}"#
        let http = CloudTestHTTP([.init(json: user, cookie: cookie), .init(json: detail), .init()])
        let session = CloudAccountSession(origin: origin, secrets: CloudTestSecrets(), transport: http)
        _ = try await session.verify(email: "a@b.test", code: "123456")
        let repository = CloudPlaybackRepository(session: session, identity: try await session.identity())
        let source = try await repository.playbackSource(episodeID: 3)
        XCTAssertEqual(source.position, 123)
        XCTAssertEqual(source.url.absoluteString, "https://cloud.example.test/api/episodes/3/audio")
        XCTAssertEqual(source.remoteFallback?.absoluteString, "https://cloud.example.test/api/episodes/3/audio?stream=1")
        XCTAssertEqual(source.remote(position: 50)?.httpCookies.first?.path, "/api/episodes/")
        XCTAssertEqual(source.httpCookies.first?.domain, "cloud.example.test")
        XCTAssertEqual(source.httpCookies.first?.path, "/api/episodes/")
        try await repository.savePlayback(episodeID: 3, position: 150, updatedAt: 1, duration: 400)
        let lastRequest = await http.requests.last
        let request = try XCTUnwrap(lastRequest)
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: request.httpBody!) as? [String: Any])
        XCTAssertEqual(request.httpMethod, "PUT")
        XCTAssertEqual(body["play_position_seconds"] as? Double, 150)
        XCTAssertEqual(body["played"] as? Bool, true)
    }

    func testQueueMetadataAcceptsServerIntegerFlagsAndKeepsOrder() async throws {
        let rows = #"[{"id":3,"title":"One","podcast_title":"P","podcast_id":9,"starred":1,"completed":0,"is_read":1,"workspace_ready":true},{"id":4,"title":"Two","podcast_title":"P","podcast_id":9,"starred":0,"completed":1,"is_read":0,"workspace_ready":false}]"#
        let http = CloudTestHTTP([.init(json: user, cookie: cookie), .init(json: rows)])
        let session = CloudAccountSession(origin: origin, secrets: CloudTestSecrets(), transport: http)
        _ = try await session.verify(email: "a@b.test", code: "123456")
        let repository = CloudPlaybackRepository(session: session, identity: try await session.identity())
        _ = try await repository.playbackQueue()
        let metadata = try await repository.queueMetadata()
        XCTAssertEqual(metadata.queue.episodeIDs, [3, 4])
        XCTAssertTrue(metadata.episodes[0].userState.starred)
        XCTAssertTrue(metadata.episodes[0].remoteAudioUrl?.hasPrefix(origin.absoluteString) == true)
    }

    func testConcurrentStartupQueueReadsAreSerialized() async throws {
        let rows = #"[{"id":3,"title":"One","podcast_title":"P"}]"#
        let http = CloudTestHTTP([.init(json: user, cookie: cookie), .init(json: rows, delay: 30_000_000), .init(json: rows)])
        let session = CloudAccountSession(origin: origin, secrets: CloudTestSecrets(), transport: http)
        _ = try await session.verify(email: "a@b.test", code: "123456")
        let repository = CloudPlaybackRepository(session: session, identity: try await session.identity())
        async let first = repository.playbackQueue()
        async let second = repository.playbackQueue()
        let queues = try await [first, second]
        XCTAssertEqual(queues[0], queues[1])
        XCTAssertEqual(queues[0].episodeIDs, [3])
    }

    func testQueuePaginatesAndNextIsInsertedAfterCurrent() async throws {
        func rows(_ ids: [Int]) throws -> String {
            String(decoding: try JSONSerialization.data(withJSONObject: ids.map {
                ["id": $0, "title": "Episode \($0)", "podcast_title": "Podcast"] as [String: Any]
            }), as: UTF8.self)
        }
        let page = try rows(Array(1...500)), last = try rows([501])
        let detail = #"{"episode":{"id":3,"title":"Three","podcast_title":"P"},"state":{"play_position_seconds":0},"media":{"kind":"audio"}}"#
        let detailNew = #"{"episode":{"id":520,"title":"New Next","podcast_title":"P"},"state":{"play_position_seconds":0},"media":{"kind":"audio"}}"#
        let http = CloudTestHTTP([
            .init(json: user, cookie: cookie),
            .init(json: page),
            .init(json: last),
            .init(json: detail),
            .init(),
            .init(),
            .init(),
            .init(json: detailNew),
        ])
        let session = CloudAccountSession(origin: origin, secrets: CloudTestSecrets(), transport: http)
        _ = try await session.verify(email: "a@b.test", code: "123456")
        let repository = CloudPlaybackRepository(session: session, identity: try await session.identity())
        let initial = try await repository.playbackQueue()
        XCTAssertEqual(initial.episodeIDs.count, 501)
        let initialRequests = await http.requests
        XCTAssertTrue(initialRequests[2].url!.query!.contains("offset=500"))
        _ = try await repository.selectQueueEpisode(3)
        let result = try await repository.enqueue(5, next: true)
        XCTAssertEqual(Array(result.episodeIDs.prefix(5)), [3, 5, 1, 2, 4])
        XCTAssertEqual(result.currentEpisodeID, 3)
        let allAfterWarmEnqueue = await http.requests
        // Warm-cache select(3) + enqueue(5, next: true) must issue ONLY 2 PUTs and 0 full-queue GET refreshes.
        XCTAssertEqual(allAfterWarmEnqueue.count, 6)
        let warmEnqueueWrite = try XCTUnwrap(allAfterWarmEnqueue.last)
        XCTAssertEqual(warmEnqueueWrite.httpMethod, "PUT")
        XCTAssertEqual(warmEnqueueWrite.url!.path, "/api/episodes/5/state")
        let body = try JSONSerialization.jsonObject(with: warmEnqueueWrite.httpBody!) as! [String: Any]
        XCTAssertEqual(body["queue_action"] as? String, "next")
        XCTAssertEqual(body["queue_after_episode_id"] as? Int, 3)

        // Enqueueing a brand-new uncached episode fetches only its single detail and maintains metadata parity.
        let withUncached = try await repository.enqueue(520, next: true)
        XCTAssertEqual(Array(withUncached.episodeIDs.prefix(5)), [3, 520, 5, 1, 2])
        let metadata = try await repository.queueMetadata()
        XCTAssertEqual(metadata.episodes.map(\.id), withUncached.episodeIDs)
    }

    func testLeavingCloudInvalidatesOldRequestsButKeepsSavedLogin() async throws {
        let secrets = CloudTestSecrets()
        let http = CloudTestHTTP([.init(json: user, cookie: cookie), .init(json: user)])
        let session = CloudAccountSession(origin: origin, secrets: secrets, transport: http)
        _ = try await session.verify(email: "a@b.test", code: "123456")
        let previous = try await session.identity()
        await session.suspend()
        XCTAssertNotNil(try secrets.read(account: origin.absoluteString))
        do { _ = try await session.request(path: "/api/episodes/3/state", method: "PUT", identity: previous); XCTFail("old request accepted") }
        catch { XCTAssertEqual(error as? CloudAccountError, .staleSession) }
        _ = try await session.restore()
        let current = try await session.identity()
        XCTAssertNotEqual(previous, current)
    }

    @MainActor func testLibrarySwitchClearsSelectionAndNeverWritesCloudPositionIntoSameLocalID() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("db.sqlite")
        let db = try LibraryDatabase(url: url)
        try db.saveFeed(feedURL: "https://example.test/rss", title: "Local", episodes: [
            .init(guid: "1", title: "Local episode", audioURL: "https://example.test/audio.mp3")
        ], refreshedAt: 1)
        _ = try db.replaceQueue([1], current: 1)
        try db.savePlayback(episodeID: 1, position: 12, updatedAt: 1)
        let player = AVPlayer()
        let runtime = NativePlaybackRuntime(repository: try FeedRefreshService(databaseURL: url), engine: NativeAudioPlayer(player: player))
        try await runtime.queue.restore()
        XCTAssertEqual(runtime.engine.snapshot.position, 12)
        let detail = #"{"episode":{"id":1,"title":"Cloud episode","podcast_title":"Cloud","podcast_id":9},"state":{"play_position_seconds":123},"media":{"kind":"audio"}}"#
        let http = CloudTestHTTP([.init(json: user, cookie: cookie), .init(json: detail)] + Array(repeating: .init(), count: 20))
        let session = CloudAccountSession(origin: origin, secrets: CloudTestSecrets(), transport: http)
        _ = try await session.verify(email: "a@b.test", code: "123456")
        let repository = CloudPlaybackRepository(session: session, identity: try await session.identity())
        try await runtime.switchLibrary(to: repository)
        XCTAssertNil(runtime.engine.snapshot.episodeID)
        XCTAssertNil(player.currentItem)
        try runtime.engine.restore(await repository.playbackSource(episodeID: 1))
        XCTAssertEqual(runtime.engine.snapshot.position, 123)
        // Inject the engine's checkpoint event without claiming media was played by this isolation test.
        runtime.engine.onCheckpoint?(1, 123, Date().timeIntervalSince1970)
        try await runtime.switchLibrary(to: nil)
        try await runtime.queue.restore()
        XCTAssertFalse(runtime.isCloud)
        XCTAssertEqual(runtime.engine.snapshot.position, 12, "Cloud ID 1 must not overwrite local ID 1")
        let requests = await http.requests
        let writes = requests.filter { $0.httpMethod == "PUT" }
        XCTAssertFalse(writes.isEmpty)
        for request in writes {
            let body = try XCTUnwrap(JSONSerialization.jsonObject(with: request.httpBody!) as? [String: Any])
            XCTAssertEqual(body["play_position_seconds"] as? Double, 123)
        }
    }

    func testProductionOriginAndPasswordAuthFlows() async throws {
        XCTAssertEqual(CloudAccountSession.productionOrigin.absoluteString, "https://lintin.top")
        let secrets = CloudTestSecrets()
        let http = CloudTestHTTP([
            .init(status: 202, json: #"{"sent":true}"#),
            .init(status: 202, json: #"{"sent":true}"#),
            .init(json: #"{"reset":true}"#),
            .init(json: user, cookie: cookie),
            .init(json: #"{"status":"deleted","cleanup_pending":true}"#)
        ])
        let session = CloudAccountSession(origin: origin, secrets: secrets, transport: http)
        try await session.passwordSignup(email: "reader@example.test", password: "secret-password")
        try await session.requestPasswordReset(email: "reader@example.test")
        try await session.resetPassword(email: "reader@example.test", code: "654321", password: "new-password")
        let loggedIn = try await session.passwordLogin(email: "reader@example.test", password: "new-password")
        XCTAssertEqual(loggedIn.id, 7)
        XCTAssertEqual(try secrets.read(account: origin.absoluteString), "test-session-only")
        let oldIdentity = try await session.identity()
        _ = try await session.deleteAccount(code: "111222")
        XCTAssertNil(try secrets.read(account: origin.absoluteString))
        do { _ = try await session.request(path: "/api/episodes", identity: oldIdentity); XCTFail("deleted account accepted") }
        catch { XCTAssertEqual(error as? CloudAccountError, .staleSession) }
    }

    func testHTTPDetailPreservesServerMessageWithoutBreakingSignedOut() async throws {
        let http = CloudTestHTTP([
            .init(json: user, cookie: cookie),
            .init(status: 402, json: #"{"detail":"积分不足，需要 3 积分"}"#)
        ])
        let session = CloudAccountSession(origin: origin, secrets: CloudTestSecrets(), transport: http)
        _ = try await session.verify(email: "a@b.test", code: "123456")
        do {
            _ = try await session.request(path: "/api/episodes/1/unlock", method: "POST")
            XCTFail("expected 402 failure")
        } catch {
            XCTAssertEqual(error as? CloudAccountError, .httpDetail(402, "积分不足，需要 3 积分"))
        }
    }

    func testExportTextMultipartUploadAndClipMediaCookies() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let sampleAudio = dir.appendingPathComponent("sample.mp3")
        try Data("FAKE_MP3_PAYLOAD".utf8).write(to: sampleAudio)
        let staging = CloudAudioStaging(rootURL: dir.appendingPathComponent("staging"))
        let draft = try await staging.stage(from: sampleAudio)
        let staged = await staging.fileURL(for: draft.token)
        XCTAssertNotNil(staged)

        let clipJSON = #"{"id":"0123456789abcdef0123456789abcdef","episode_id":9,"title":"Clip Title","podcast_title":"Pod","duration_seconds":45}"#
        let http = CloudTestHTTP([
            .init(json: user, cookie: cookie),
            .init(json: "# Markdown Transcript"),
            .init(json: #"{"episode_id":42}"#),
            .init(json: clipJSON)
        ])
        let session = CloudAccountSession(origin: origin, secrets: CloudTestSecrets(), transport: http)
        _ = try await session.verify(email: "a@b.test", code: "123456")
        let identity = try await session.identity()
        let exported = try await session.downloadText(path: "/api/episodes/9/export/markdown", identity: identity)
        XCTAssertEqual(exported.text, "# Markdown Transcript")

        let uploaded = try await session.uploadMultipart(
            path: "/api/uploads", fileURL: staged!.url, filename: draft.name, mimeType: draft.mimeType,
            fields: ["title": "Demo"], identity: identity)
        XCTAssertEqual(String(decoding: uploaded, as: UTF8.self), #"{"episode_id":42}"#)
        await staging.discard(token: draft.token)
        let discarded = await staging.fileURL(for: draft.token)
        XCTAssertNil(discarded)

        let repo = CloudPlaybackRepository(session: session, identity: identity)
        let clipSource = try await repo.clipPlaybackSource(clipID: "0123456789abcdef0123456789abcdef")
        XCTAssertEqual(clipSource.url.absoluteString, "https://cloud.example.test/api/clips/0123456789abcdef0123456789abcdef/audio")
        XCTAssertEqual(clipSource.httpCookies.map(\.path), ["/api/episodes/", "/api/clips/"])
    }

    @MainActor func testIdlePlaybackRepositoryStartsWithoutSQLite() async throws {
        let runtime = NativePlaybackRuntime(defaultPlaybackRepository: IdlePlaybackRepository(), engine: NativeAudioPlayer(player: AVPlayer()))
        XCTAssertNil(runtime.localRepository)
        let q = try await runtime.playbackRepository.playbackQueue()
        XCTAssertTrue(q.episodeIDs.isEmpty)
        do {
            _ = try await runtime.playbackRepository.playbackSource(episodeID: 1)
            XCTFail("idle repository must reject playback")
        } catch {
            XCTAssertEqual(error as? CloudAccountError, .signedOut)
        }
    }

    func testQueueMetadataNormalizesTimestampsAndRetainsActiveCatalogEpisode() async throws {
        let detail = #"{"episode":{"id":88,"title":"Catalog Ep","podcast_title":"Pod","podcast_id":0,"duration_seconds":0,"published_at":"2026-11-10 08:00:00","audio_origin":"imported","enclosure_url":"https://www.youtube.com/watch?v=dQw4w9WgXcQ"},"state":{"play_position_seconds":15},"media":{"kind":"audio"}}"#
        let http = CloudTestHTTP([
            .init(json: user, cookie: cookie),
            .init(json: detail),
            .init(json: #"{}"#),
            .init(json: "[]"),
            .init(json: "[]"),
        ])
        let session = CloudAccountSession(origin: origin, secrets: CloudTestSecrets(), transport: http)
        _ = try await session.verify(email: "a@b.test", code: "123456")
        let repo = CloudPlaybackRepository(session: session, identity: try await session.identity())
        _ = try await repo.selectQueueEpisode(88)
        let queue = try await repo.playbackQueue()
        XCTAssertEqual(queue.currentEpisodeID, 88)
        XCTAssertEqual(queue.episodeIDs, [88])
        let metadata = try await repo.queueMetadata()
        XCTAssertEqual(metadata.episodes.count, 1)
        let ep = metadata.episodes[0]
        XCTAssertEqual(ep.id, 88)
        XCTAssertEqual(ep.podcastID, 1)
        XCTAssertNil(ep.durationSeconds)
        XCTAssertEqual(ep.audioOrigin, "rss")
        XCTAssertEqual(ep.publishedAt, "2026-11-10T08:00:00.000Z")
    }

    func testCloudPlaybackHandlesHTTPRelayNullFieldsAndDuplicateQueueIDs() async throws {
        let httpEnclosureDetail = #"{"episode":{"id":90,"title":null,"podcast_title":null,"enclosure_url":"http://cdn.legacy.test/audio.mp3"},"state":{"play_position_seconds":null},"media":{"kind":"audio"}}"#
        let duplicateQueueRows = #"[{"id":90,"title":null,"podcast_title":null},{"id":90,"title":"Dup","podcast_title":"Pod"},{"id":91,"title":"Next","podcast_title":"Pod"}]"#
        let http = CloudTestHTTP([
            .init(json: user, cookie: cookie),
            .init(json: httpEnclosureDetail),
            .init(json: duplicateQueueRows),
        ])
        let session = CloudAccountSession(origin: origin, secrets: CloudTestSecrets(), transport: http)
        _ = try await session.verify(email: "a@b.test", code: "123456")
        let repo = CloudPlaybackRepository(session: session, identity: try await session.identity())
        let source = try await repo.playbackSource(episodeID: 90)
        XCTAssertEqual(source.url.absoluteString, "https://cloud.example.test/api/episodes/90/audio?stream=1")
        XCTAssertEqual(source.position, 0)
        XCTAssertEqual(source.title, "Episode 90")
        let queue = try await repo.playbackQueue()
        XCTAssertEqual(queue.episodeIDs, [90, 91])
    }

    func testReorderQueueDiffsWithLISAndExecutesIndependentAnchorsConcurrently() async throws {
        func rows(_ ids: [Int]) throws -> String {
            String(decoding: try JSONSerialization.data(withJSONObject: ids.map {
                ["id": $0, "title": "Ep \($0)", "podcast_title": "Pod"] as [String: Any]
            }), as: UTF8.self)
        }
        let initialIDs = Array(1...100)
        let detail1 = #"{"episode":{"id":1,"title":"Ep 1","podcast_title":"Pod"},"state":{"play_position_seconds":0},"media":{"kind":"audio"}}"#
        var replies: [CloudTestHTTP.Reply] = [
            .init(json: user, cookie: cookie),
            .init(json: try rows(initialIDs)),
            .init(json: detail1),
            .init(),
            // 1 PUT for single-item drag
            .init(),
        ]
        // 8 PUTs for 8 independent anchor moves (with delay to verify bounded concurrency)
        replies.append(contentsOf: Array(repeating: CloudTestHTTP.Reply(delay: 15_000_000), count: 8))
        let http = CloudTestHTTP(replies)
        let session = CloudAccountSession(origin: origin, secrets: CloudTestSecrets(), transport: http)
        _ = try await session.verify(email: "a@b.test", code: "123456")
        let repo = CloudPlaybackRepository(session: session, identity: try await session.identity())
        _ = try await repo.playbackQueue()
        let selected = try await repo.selectQueueEpisode(1)
        XCTAssertEqual(selected.episodeID, 1)
        let baselineQueue = try await repo.currentPlaybackQueue()
        let countBeforeNoop = await http.requests.count

        // No-op reorder sends 0 requests.
        let noop = try await repo.reorderQueue(Array(2...100), expectedRevision: baselineQueue.revision)
        let countAfterNoop = await http.requests.count
        XCTAssertEqual(countAfterNoop, countBeforeNoop)
        XCTAssertEqual(noop.revision, baselineQueue.revision)

        // Dragging item 100 to right after current (1) sends ONLY 1 PUT (not 100) and 0 GET refreshes.
        let singleDragUpcoming = [100] + Array(2...99)
        let singleMoved = try await repo.reorderQueue(singleDragUpcoming, expectedRevision: noop.revision)
        let requestsAfterSingle = await http.requests
        XCTAssertEqual(requestsAfterSingle.count, countAfterNoop + 1)
        let movePut = try XCTUnwrap(requestsAfterSingle.last)
        XCTAssertEqual(movePut.httpMethod, "PUT")
        XCTAssertEqual(movePut.url?.path, "/api/episodes/100/state")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: movePut.httpBody!) as? [String: Any])
        XCTAssertEqual(body["queue_action"] as? String, "next")
        XCTAssertEqual(body["queue_after_episode_id"] as? Int, 1)
        XCTAssertEqual(Array(singleMoved.episodeIDs.prefix(4)), [1, 100, 2, 3])

        // Moving 8 independent items across distinct stationary anchors runs concurrently (max <= 6).
        var multiUpcoming = singleDragUpcoming.filter { ![92, 93, 94, 95, 96, 97, 98, 99].contains($0) }
        for (offset, movedID) in [92, 93, 94, 95, 96, 97, 98, 99].enumerated() {
            let anchor = (offset + 1) * 10
            let idx = try XCTUnwrap(multiUpcoming.firstIndex(of: anchor))
            multiUpcoming.insert(movedID, at: idx + 1)
        }
        let multiMoved = try await repo.reorderQueue(multiUpcoming, expectedRevision: singleMoved.revision)
        let peakInFlight = await http.maxInFlight
        XCTAssertGreaterThan(peakInFlight, 1)
        XCTAssertLessThanOrEqual(peakInFlight, 6)
        let metadata = try await repo.queueMetadata()
        XCTAssertEqual(metadata.episodes.map(\.id), multiMoved.episodeIDs)
    }

    func testClearUpcomingQueueAndSaveAsListUseBoundedConcurrency() async throws {
        func rows(_ ids: [Int]) throws -> String {
            String(decoding: try JSONSerialization.data(withJSONObject: ids.map {
                ["id": $0, "title": "Ep \($0)", "podcast_title": "Pod"] as [String: Any]
            }), as: UTF8.self)
        }
        let detail1 = #"{"episode":{"id":1,"title":"Ep 1","podcast_title":"Pod"},"state":{"play_position_seconds":0},"media":{"kind":"audio"}}"#
        var replies: [CloudTestHTTP.Reply] = [
            .init(json: user, cookie: cookie),
            .init(json: try rows(Array(1...15))),
            .init(json: detail1),
            .init(),
            .init(json: #"{"id":42,"name":"My Queue"}"#),
        ]
        // 15 PUTs for saveQueueAsList + 14 PUTs for clearUpcomingQueue
        replies.append(contentsOf: Array(repeating: CloudTestHTTP.Reply(delay: 12_000_000), count: 29))
        let http = CloudTestHTTP(replies)
        let session = CloudAccountSession(origin: origin, secrets: CloudTestSecrets(), transport: http)
        _ = try await session.verify(email: "a@b.test", code: "123456")
        let repo = CloudPlaybackRepository(session: session, identity: try await session.identity())
        _ = try await repo.playbackQueue()
        _ = try await repo.selectQueueEpisode(1)
        let warm = try await repo.currentPlaybackQueue()

        let savedList = try await repo.saveQueueAsList(name: "My Queue", expectedRevision: warm.revision)
        XCTAssertEqual(savedList.id, 42)
        XCTAssertEqual(savedList.episodeIDs.count, 15)

        let cleared = try await repo.clearUpcomingQueue(expectedRevision: warm.revision)
        XCTAssertEqual(cleared.episodeIDs, [1])
        XCTAssertEqual(cleared.currentEpisodeID, 1)
        let peak = await http.maxInFlight
        XCTAssertGreaterThan(peak, 1)
        XCTAssertLessThanOrEqual(peak, 6)
        let metadata = try await repo.queueMetadata()
        XCTAssertEqual(metadata.episodes.map(\.id), [1])
    }

    func testFIFOLockPreservesStrictArrivalOrderAndHandlesWaiterCancellation() async throws {
        actor OrderRecorder {
            var started: [Int] = []
            func record(_ id: Int) { started.append(id) }
        }
        let initialRows = #"[{"id":10,"title":"Ten","podcast_title":"P"},{"id":11,"title":"Eleven","podcast_title":"P"},{"id":12,"title":"Twelve","podcast_title":"P"},{"id":13,"title":"Thirteen","podcast_title":"P"}]"#
        let http = CloudTestHTTP([
            .init(json: user, cookie: cookie),
            .init(json: initialRows, delay: 80_000_000),
            .init(delay: 10_000_000),
            .init(delay: 10_000_000),
            .init(delay: 10_000_000),
        ])
        let session = CloudAccountSession(origin: origin, secrets: CloudTestSecrets(), transport: http)
        _ = try await session.verify(email: "a@b.test", code: "123456")
        let repo = CloudPlaybackRepository(session: session, identity: try await session.identity())
        let recorder = OrderRecorder()

        let op1 = Task {
            let q = try await repo.playbackQueue()
            await recorder.record(1)
            return q
        }
        try await Task.sleep(nanoseconds: 10_000_000)
        let op2 = Task {
            let q = try await repo.removeQueuedEpisode(10, expectedRevision: nil)
            await recorder.record(2)
            return q
        }
        try await Task.sleep(nanoseconds: 5_000_000)
        let op3Cancelled = Task {
            _ = try await repo.removeQueuedEpisode(11, expectedRevision: nil)
            await recorder.record(3)
        }
        try await Task.sleep(nanoseconds: 5_000_000)
        let op4 = Task {
            let q = try await repo.removeQueuedEpisode(12, expectedRevision: nil)
            await recorder.record(4)
            return q
        }
        try await Task.sleep(nanoseconds: 5_000_000)
        let op5 = Task {
            let q = try await repo.removeQueuedEpisode(13, expectedRevision: nil)
            await recorder.record(5)
            return q
        }
        try await Task.sleep(nanoseconds: 5_000_000)
        op3Cancelled.cancel()

        do {
            try await op3Cancelled.value
            XCTFail("Expected cancelled waiter to throw CancellationError")
        } catch is CancellationError {}

        _ = try await op1.value
        _ = try await op2.value
        _ = try await op4.value
        let finalQueue = try await op5.value
        let order = await recorder.started
        XCTAssertEqual(order, [1, 2, 4, 5])
        XCTAssertEqual(finalQueue.episodeIDs, [11])
    }

    func testPaginationCeilingCapsAtMaxQueueItemsAndStopsOnDuplicateLoop() async throws {
        func rows(_ range: ClosedRange<Int>) throws -> String {
            String(decoding: try JSONSerialization.data(withJSONObject: range.map {
                ["id": $0, "title": "E", "podcast_title": "P"] as [String: Any]
            }), as: UTF8.self)
        }
        var replies: [CloudTestHTTP.Reply] = [.init(json: user, cookie: cookie)]
        for pageIndex in 0..<12 {
            let start = pageIndex * 500 + 1
            replies.append(.init(json: try rows(start...(start + 499))))
        }
        let http = CloudTestHTTP(replies)
        let session = CloudAccountSession(origin: origin, secrets: CloudTestSecrets(), transport: http)
        _ = try await session.verify(email: "a@b.test", code: "123456")
        let repo = CloudPlaybackRepository(session: session, identity: try await session.identity())
        let capped = try await repo.playbackQueue()
        XCTAssertEqual(capped.episodeIDs.count, CloudPlaybackRepository.maxQueueItems)
        // 1 login + 10 pages max (pages 11 and 12 must never be requested)
        let reqCount = await http.requests.count
        XCTAssertEqual(reqCount, 11)

        // Duplicate page loop protection: if page 2 returns no new IDs, pagination stops immediately.
        let dupPage = try rows(1...500)
        let dupHTTP = CloudTestHTTP([
            .init(json: user, cookie: cookie),
            .init(json: dupPage),
            .init(json: dupPage),
            .init(json: dupPage),
        ])
        let dupSession = CloudAccountSession(origin: origin, secrets: CloudTestSecrets(), transport: dupHTTP)
        _ = try await dupSession.verify(email: "a@b.test", code: "123456")
        let dupRepo = CloudPlaybackRepository(session: dupSession, identity: try await dupSession.identity())
        let deduped = try await dupRepo.playbackQueue()
        XCTAssertEqual(deduped.episodeIDs.count, 500)
        let dupReqCount = await dupHTTP.requests.count
        XCTAssertEqual(dupReqCount, 3)
    }

    @MainActor func testSwitchLibraryCancelsHungCheckpointBlocksLateTicksAndThrowsOnMissingLocalRepo() async throws {
        actor SlowCloudStub: PlaybackRepositoryPort {
            var completedSaves = 0
            func playbackQueue() async throws -> PlaybackQueue { PlaybackQueue(episodeIDs: [1], currentEpisodeID: 1) }
            func playbackSource(episodeID: Int) async throws -> PlaybackSource {
                PlaybackSource(episodeID: 1, title: "Slow", podcastTitle: "Pod",
                    url: URL(string: "https://lintin.top/api/episodes/1/audio")!, position: 42)
            }
            func selectQueueEpisode(_ id: Int) async throws -> PlaybackSource { try await playbackSource(episodeID: id) }
            func stepQueue(forward: Bool, expectedCurrent: Int?) async throws -> PlaybackSource? { nil }
            func enqueue(_ id: Int, next: Bool) async throws -> PlaybackQueue { try await playbackQueue() }
            func reorderQueue(_ upcoming: [Int], expectedRevision: Int) async throws -> PlaybackQueue { try await playbackQueue() }
            func removeQueuedEpisode(_ id: Int, expectedRevision: Int?) async throws -> PlaybackQueue { try await playbackQueue() }
            func clearUpcomingQueue(expectedRevision: Int) async throws -> PlaybackQueue { try await playbackQueue() }
            func savePlayback(episodeID: Int, position: Double, updatedAt: Double, duration: Double?) async throws {
                try await Task.sleep(for: .seconds(5))
                completedSaves += 1
            }
            func queueMetadata() async throws -> QueueMetadataSnapshot {
                QueueMetadataSnapshot(queue: PlaybackQueue(episodeIDs: [], currentEpisodeID: nil), episodes: [])
            }
            func saveQueueAsList(name: String, expectedRevision: Int) async throws -> SavedEpisodeList {
                throw CloudAccountError.signedOut
            }
        }

        let runtime = NativePlaybackRuntime(
            defaultPlaybackRepository: IdlePlaybackRepository(),
            engine: NativeAudioPlayer(player: AVPlayer()),
            checkpointDrainTimeout: .milliseconds(40))
        XCTAssertThrowsError(try runtime.repository) { error in
            XCTAssertEqual(error as? CloudAccountError, .signedOut)
        }

        let slowRepo = SlowCloudStub()
        try await runtime.switchLibrary(to: slowRepo)
        try runtime.engine.restore(await slowRepo.playbackSource(episodeID: 1))
        runtime.engine.onCheckpoint?(1, 88, Date().timeIntervalSince1970)

        let started = ContinuousClock.now
        try await runtime.switchLibrary(to: nil)
        let elapsed = ContinuousClock.now - started
        XCTAssertLessThan(elapsed, .seconds(1), "Hung cloud checkpoint must be cancelled instead of blocking logout")
        let saves = await slowRepo.completedSaves
        XCTAssertEqual(saves, 0)
        XCTAssertNil(runtime.engine.snapshot.error)
    }

    func testDefaultTransportUploadRejectsOversizedInMemoryPayloadAndEagerURLTransportInitializes() async throws {
        _ = CloudURLTransport()
        let tempFile = FileManager.default.temporaryDirectory.appendingPathComponent("oversized-\(UUID().uuidString).bin")
        FileManager.default.createFile(atPath: tempFile.path, contents: nil)
        defer { try? FileManager.default.removeItem(at: tempFile) }
        let handle = try FileHandle(forWritingTo: tempFile)
        try handle.truncate(atOffset: UInt64(CloudTestHTTP.maxInMemoryUploadBytes + 1))
        try handle.close()

        let http = CloudTestHTTP([.init(json: "{}")])
        let request = URLRequest(url: origin.appendingPathComponent("api/uploads"))
        do {
            _ = try await http.upload(request, fromFile: tempFile)
            XCTFail("Expected oversized fallback upload to reject before reading into RAM")
        } catch {
            XCTAssertEqual(error as? CloudAccountError, .invalidRequest)
        }
        let sentCount = await http.requests.count
        XCTAssertEqual(sentCount, 0)
    }
}
