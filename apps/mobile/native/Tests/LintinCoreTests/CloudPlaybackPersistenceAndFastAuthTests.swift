import AVFoundation
import Foundation
import XCTest
@testable import LintinCore

private final class TestSecretVault: ProviderSecretStore, @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [String: String] = [:]

    func insert(_ secret: String, account: String) throws {
        lock.lock(); defer { lock.unlock() }
        entries[account] = secret
    }

    func read(account: String) throws -> String? {
        lock.lock(); defer { lock.unlock() }
        return entries[account]
    }

    func remove(account: String) throws {
        lock.lock(); defer { lock.unlock() }
        entries.removeValue(forKey: account)
    }
}

private actor ScriptedCloudTransport: CloudHTTPTransport {
    enum Outcome: Sendable {
        case response(status: Int = 200, json: String = "{}", cookie: String? = nil, delayNs: UInt64 = 0)
        case failure(Error)
    }

    private var queue: [Outcome]
    private(set) var requests: [URLRequest] = []

    init(_ queue: [Outcome] = []) {
        self.queue = queue
    }

    func enqueue(_ outcomes: [Outcome]) {
        queue.append(contentsOf: outcomes)
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        requests.append(request)
        guard !queue.isEmpty else {
            throw URLError(.notConnectedToInternet)
        }
        let next = queue.removeFirst()
        switch next {
        case .failure(let error):
            throw error
        case .response(let status, let json, let cookie, let delayNs):
            if delayNs > 0 {
                try await Task.sleep(nanoseconds: delayNs)
            }
            let headers = cookie.map { ["Set-Cookie": $0] }
            let httpResponse = HTTPURLResponse(
                url: request.url!,
                statusCode: status,
                httpVersion: nil,
                headerFields: headers
            )!
            return (Data(json.utf8), httpResponse)
        }
    }
}

final class CloudPlaybackPersistenceAndFastAuthTests: XCTestCase {
    private let origin = URL(string: "https://cloud.example.test")!
    private let validCookie = "lintin_session=fast-restore-cookie; Path=/; Secure; HttpOnly; SameSite=Lax"
    private let memberUserJSON = #"{"user":{"id":7,"email":"listener@example.test","role":"member","status":"active","display_name":"Listener"}}"#
    private let promotedAdminJSON = #"{"user":{"id":7,"email":"listener@example.test","role":"admin","status":"active","display_name":"Admin Listener"}}"#
    private let disabledUserJSON = #"{"user":{"id":7,"email":"listener@example.test","role":"member","status":"disabled"}}"#

    @MainActor
    func testColdReopenRestoresPausedEpisodeImmediatelyWithoutAudioSessionAndResumesFromSavedPosition() async throws {
        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }
        let storeURL = tempDir.appendingPathComponent("cloud-playback-state.json")
        let secrets = TestSecretVault()

        let detailJSON = """
        {
          "episode": {
            "id": 12216,
            "title": "国内方便面越卖越少，康师傅和统一怎么了",
            "podcast_title": "声动早咖啡",
            "podcast_id": 88,
            "episode_image_url": "https://cloud.example.test/cover.jpg",
            "duration_seconds": 1260,
            "published_at": "2026-11-18T00:30:00Z",
            "starred": 1,
            "completed": 0,
            "is_read": 1,
            "workspace_ready": true
          },
          "state": { "play_position_seconds": 120 },
          "media": { "kind": "audio" }
        }
        """

        // Launch 1: User logs in, selects episode 12216, progresses to 345.5s, and pauses before closing the app.
        let http1 = ScriptedCloudTransport([
            .response(json: memberUserJSON, cookie: validCookie), // POST /api/auth/verify
            .response(json: detailJSON),                          // GET /api/episodes/12216
            .response(json: "{}"),                                // PUT /api/episodes/12216/state (queued)
            .response(json: "[]"),                                // GET /api/episodes?state=queued
            .response(json: "{}")                                 // PUT /api/episodes/12216/state (checkpoint 345.5s)
        ])
        let store1 = FileCloudPlaybackStateStore(fileURL: storeURL)
        let session1 = CloudAccountSession(origin: origin, secrets: secrets, transport: http1, playbackStore: store1)
        let user1 = try await session1.verify(email: "listener@example.test", code: "123456")
        let identity1 = try await session1.identity()
        let repo1 = CloudPlaybackRepository(session: session1, identity: identity1, userID: user1.id)
        let runtime1 = NativePlaybackRuntime(
            defaultPlaybackRepository: IdlePlaybackRepository(),
            engine: NativeAudioPlayer(player: AVPlayer(), sessionActivation: {})
        )
        try await runtime1.switchLibrary(to: repo1)
        _ = try await repo1.selectQueueEpisode(12216)
        runtime1.engine.onCheckpoint?(12216, 345.5, 1_700_000_100)
        // Drain Launch 1 checkpoint to disk & mock server.
        try await Task.sleep(for: .milliseconds(40))
        XCTAssertTrue(FileManager.default.fileExists(atPath: storeURL.path))

        // Launch 2: Fresh process objects (`store2`, `session2`, `runtime2`, `avPlayer2`) with SLOW/OFFLINE network!
        let http2 = ScriptedCloudTransport([
            .failure(URLError(.notConnectedToInternet))
        ])
        let store2 = FileCloudPlaybackStateStore(fileURL: storeURL)
        let session2 = CloudAccountSession(origin: origin, secrets: secrets, transport: http2, playbackStore: store2)

        let coldStartClock = ContinuousClock.now
        let fastCandidate = try await session2.restoreFast()
        let fastRestore = try XCTUnwrap(fastCandidate)
        let fastElapsed = ContinuousClock.now - coldStartClock
        XCTAssertLessThan(fastElapsed, .milliseconds(50), "Cached cold-start auth restore must be immediate (<10ms typical)")
        XCTAssertEqual(fastRestore.user.id, 7)
        let networkCallsDuringFastRestore = await http2.requests.count
        XCTAssertEqual(networkCallsDuringFastRestore, 0, "Fast restore must not wait on GET /api/auth/me")

        var launchAudioSessionActivations = 0
        let avPlayer2 = AVPlayer()
        avPlayer2.isMuted = true
        let engine2 = NativeAudioPlayer(player: avPlayer2, sessionActivation: {
            launchAudioSessionActivations += 1
        })
        let runtime2 = NativePlaybackRuntime(defaultPlaybackRepository: IdlePlaybackRepository(), engine: engine2)
        let repo2 = CloudPlaybackRepository(session: session2, identity: fastRestore.identity, userID: fastRestore.user.id)

        try await runtime2.switchLibrary(to: repo2)

        // Mini-Player state + metadata are immediately ready in paused state with ZERO AVAudioSession activation!
        let coldSnapshot = runtime2.engine.snapshot
        XCTAssertEqual(coldSnapshot.episodeID, 12216)
        XCTAssertEqual(coldSnapshot.title, "国内方便面越卖越少，康师傅和统一怎么了")
        XCTAssertEqual(coldSnapshot.status, "paused")
        XCTAssertEqual(coldSnapshot.position, 345.5, accuracy: 0.01)
        XCTAssertEqual(coldSnapshot.duration, 1260)
        XCTAssertNil(coldSnapshot.error)
        XCTAssertNil(avPlayer2.currentItem, "Cold paused restoration must not instantiate AVPlayerItem or stream media")
        XCTAssertEqual(launchAudioSessionActivations, 0, "Cold paused restoration must NEVER duck or interrupt other apps' audio")

        let coldMetadata = try await repo2.queueMetadata()
        XCTAssertEqual(coldMetadata.queue.currentEpisodeID, 12216)
        XCTAssertEqual(coldMetadata.episodes.first?.id, 12216)
        XCTAssertEqual(coldMetadata.episodes.first?.podcastTitle, "声动早咖啡")
        XCTAssertEqual(coldMetadata.episodes.first?.positionSeconds ?? 0, 345.5, accuracy: 0.01)
        let networkCallsAfterSwitch = await http2.requests.count
        XCTAssertEqual(networkCallsAfterSwitch, 0)

        // Scrubbing while cold-paused updates position without activating AVAudioSession, and persists to disk.
        try await runtime2.engine.seek(to: 410.25)
        XCTAssertEqual(launchAudioSessionActivations, 0)
        XCTAssertEqual(runtime2.engine.snapshot.position, 410.25, accuracy: 0.01)

        // Tapping Play / Resume activates AVAudioSession ONCE and loads the item at 410.25s (never resetting to 0:00!).
        try await runtime2.engine.resume()
        XCTAssertEqual(launchAudioSessionActivations, 1)
        XCTAssertNotNil(avPlayer2.currentItem)
        XCTAssertEqual(runtime2.engine.snapshot.position, 410.25, accuracy: 0.01)
        let asset = try XCTUnwrap(avPlayer2.currentItem?.asset as? AVURLAsset)
        XCTAssertEqual(asset.url.absoluteString, "https://cloud.example.test/api/episodes/12216/audio")
        runtime2.engine.pause()
    }

    #if os(macOS)
    @MainActor
    func testColdRestoredPausedSelectionActuallyDecodesAndResumesFromSavedNonZeroTimestamp() async throws {
        let candidatePaths = [
            ProcessInfo.processInfo.environment["LINTIN_AUDIO_FILE"],
            "/System/Library/Sounds/Funk.aiff",
            "/System/Library/Sounds/Submarine.aiff"
        ].compactMap { $0 }
        guard let audioPath = candidatePaths.first(where: { FileManager.default.fileExists(atPath: $0) }) else {
            throw XCTSkip("No real local audio file available on host")
        }
        let server = try LocalAudioHTTPServer(filePath: audioPath)
        defer { server.stop() }

        var activations = 0
        let av = AVPlayer()
        av.isMuted = true
        let engine = NativeAudioPlayer(player: av, sessionActivation: { activations += 1 })
        defer { engine.pause() }

        let savedSource = PlaybackSource(
            episodeID: 12216,
            title: "Real Audio Resume Check",
            podcastTitle: "Podcast",
            url: server.audioURL,
            position: 0.55,
            duration: 1.4
        )
        try engine.restore(savedSource)
        XCTAssertEqual(engine.snapshot.status, "paused")
        XCTAssertEqual(engine.snapshot.position, 0.55, accuracy: 0.01)
        XCTAssertNil(av.currentItem)
        XCTAssertEqual(activations, 0)

        try await engine.resume()
        let deadline = Date().addingTimeInterval(8)
        while (engine.snapshot.status != "playing" || engine.snapshot.position < 0.62) && Date() < deadline {
            XCTAssertGreaterThanOrEqual(engine.snapshot.position, 0.50, "Resume must never reset position to 0:00 while loading")
            try await Task.sleep(for: .milliseconds(25))
        }
        XCTAssertEqual(activations, 1)
        XCTAssertEqual(engine.snapshot.status, "playing")
        XCTAssertGreaterThanOrEqual(engine.snapshot.position, 0.60)
        XCTAssertNil(engine.snapshot.error)
    }
    #endif

    @MainActor
    func testTransientAndCancelledCheckpointsNeverEmitSyncFailureBannerAndFlushSilentlyLater() async throws {
        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }
        let storeURL = tempDir.appendingPathComponent("cloud-playback-state.json")
        let store = FileCloudPlaybackStateStore(fileURL: storeURL)
        let secrets = TestSecretVault()

        let detailJSON = #"{"episode":{"id":152,"title":"152 韩国考察回顾","podcast_title":"疯投圈","podcast_id":136,"duration_seconds":3600},"state":{"play_position_seconds":60},"media":{"kind":"audio"}}"#
        let posixAbort = NSError(domain: NSPOSIXErrorDomain, code: Int(ECONNABORTED))

        let http = ScriptedCloudTransport([
            .response(json: memberUserJSON, cookie: validCookie),
            .response(json: detailJSON),
            .response(json: "{}"), // selectQueueEpisode PUT queued=true
            .response(json: "[]"), // initial refresh GET state=queued
            // 5 consecutive transient/background/cancelled checkpoint failures:
            .failure(URLError(.cancelled)),             // -999 background suspension
            .failure(URLError(.networkConnectionLost)), // -1005 Wi-Fi <-> 5G handoff
            .failure(URLError(.timedOut)),              // -1001 cellular stall
            .failure(posixAbort),                       // POSIX 53 ECONNABORTED
            .response(status: 503, json: #"{"detail":"Service Unavailable"}"#),
            // Next foreground/tick recovery succeeds:
            .response(status: 200, json: "{}")
        ])

        let session = CloudAccountSession(origin: origin, secrets: secrets, transport: http, playbackStore: store)
        let loggedIn = try await session.verify(email: "listener@example.test", code: "123456")
        let identity = try await session.identity()
        let repo = CloudPlaybackRepository(session: session, identity: identity, userID: loggedIn.id)
        let runtime = NativePlaybackRuntime(
            defaultPlaybackRepository: IdlePlaybackRepository(),
            engine: NativeAudioPlayer(player: AVPlayer(), sessionActivation: {})
        )
        try await runtime.switchLibrary(to: repo)
        let source = try await repo.selectQueueEpisode(152)
        try runtime.engine.restore(source)

        var observedErrors: [String] = []
        let observerID = runtime.observe(
            playback: { state in
                if let err = state.error { observedErrors.append(err) }
            },
            queue: { _ in }
        )
        defer { runtime.removeObserver(observerID) }

        let checkpoints: [(Double, Double)] = [
            (120.0, 1_700_000_010),
            (185.0, 1_700_000_015),
            (240.0, 1_700_000_020),
            (310.0, 1_700_000_025),
            (488.5, 1_700_000_030)
        ]
        for (pos, ts) in checkpoints {
            runtime.engine.onCheckpoint?(152, pos, ts)
            try await Task.sleep(for: .milliseconds(25))
            XCTAssertNil(runtime.engine.snapshot.error, "Transient/cancelled checkpoint must NEVER surface sync failure banner")
            XCTAssertEqual(runtime.engine.snapshot.status, "paused")
        }
        XCTAssertTrue(observedErrors.isEmpty, "Zero false-positive sync error emissions allowed: \(observedErrors)")

        let accountKey = CloudAccountSession.accountKey(origin: origin, userID: loggedIn.id)
        let pendingBeforeFlush = store.load(accountKey: accountKey)
        XCTAssertEqual(pendingBeforeFlush.pendingCheckpoints.count, 1)
        XCTAssertEqual(pendingBeforeFlush.pendingCheckpoints.first?.positionSeconds ?? 0, 488.5, accuracy: 0.01)
        XCTAssertEqual(pendingBeforeFlush.activeSession?.positionSeconds ?? 0, 488.5, accuracy: 0.01)
        XCTAssertEqual(pendingBeforeFlush.activeSession?.synced, false)

        // Even if a sync error was previously latched, foreground/checkpoint recovery clears it immediately and flushes 488.5s.
        runtime.engine.reportSyncFailure()
        XCTAssertNotNil(runtime.engine.snapshot.error)

        await runtime.flushPendingCheckpoints()
        XCTAssertNil(runtime.engine.snapshot.error, "Successful checkpoint flush must immediately clear any latched sync error")

        let afterFlush = store.load(accountKey: accountKey)
        XCTAssertTrue(afterFlush.pendingCheckpoints.isEmpty)
        XCTAssertEqual(afterFlush.activeSession?.synced, true)
        XCTAssertEqual(afterFlush.activeSession?.positionSeconds ?? 0, 488.5, accuracy: 0.01)

        let sentRequests = await http.requests
        let lastPUT = try XCTUnwrap(sentRequests.last)
        XCTAssertEqual(lastPUT.httpMethod, "PUT")
        XCTAssertEqual(lastPUT.url?.path, "/api/episodes/152/state")
        let putBody = try XCTUnwrap(JSONSerialization.jsonObject(with: lastPUT.httpBody!) as? [String: Any])
        XCTAssertEqual(putBody["play_position_seconds"] as? Double ?? 0, 488.5, accuracy: 0.01)
    }

    @MainActor
    func testServerReconciliationRestoresHistoryOnFreshDeviceAndUpdatesFromNewerWebProgress() async throws {
        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }
        let store = FileCloudPlaybackStateStore(fileURL: tempDir.appendingPathComponent("state.json"))
        let secrets = TestSecretVault()

        let webHistoryInitial = #"[{"id":152,"title":"152 韩国考察回顾","podcast_title":"疯投圈","podcast_id":136,"duration_seconds":3600,"play_position_seconds":872,"completed":0}]"#
        let webHistoryUpdated = #"[{"id":152,"title":"152 韩国考察回顾","podcast_title":"疯投圈","podcast_id":136,"duration_seconds":3600,"play_position_seconds":1420,"completed":0}]"#

        let http = ScriptedCloudTransport([
            .response(json: memberUserJSON, cookie: validCookie),
            // Fresh device restore(): GET state=queued + GET state=history&limit=1
            .response(json: "[]"),
            .response(json: webHistoryInitial),
            // Subsequent reopen reconciliation after Web advanced to 1420s:
            .response(json: "[]"),
            .response(json: webHistoryUpdated)
        ])

        let session = CloudAccountSession(origin: origin, secrets: secrets, transport: http, playbackStore: store)
        let user = try await session.verify(email: "listener@example.test", code: "123456")
        let id1 = try await session.identity()

        var activations = 0
        let runtime1 = NativePlaybackRuntime(
            defaultPlaybackRepository: IdlePlaybackRepository(),
            engine: NativeAudioPlayer(player: AVPlayer(), sessionActivation: { activations += 1 })
        )
        let repo1 = CloudPlaybackRepository(session: session, identity: id1, userID: user.id)
        try await runtime1.switchLibrary(to: repo1)
        XCTAssertNil(runtime1.engine.snapshot.episodeID, "Fresh install has no local cache before server reconciliation")

        try await runtime1.queue.restore()
        XCTAssertEqual(runtime1.engine.snapshot.episodeID, 152)
        XCTAssertEqual(runtime1.engine.snapshot.status, "paused")
        XCTAssertEqual(runtime1.engine.snapshot.position, 872, accuracy: 0.01)
        XCTAssertEqual(activations, 0)

        // Reopen 2: Starts at 872s in 0ms from local cache, then reconciles to Web's newer 1420s without audio activation.
        let runtime2 = NativePlaybackRuntime(
            defaultPlaybackRepository: IdlePlaybackRepository(),
            engine: NativeAudioPlayer(player: AVPlayer(), sessionActivation: { activations += 1 })
        )
        let repo2 = CloudPlaybackRepository(session: session, identity: id1, userID: user.id)
        try await runtime2.switchLibrary(to: repo2)
        XCTAssertEqual(runtime2.engine.snapshot.position, 872, accuracy: 0.01)

        try await runtime2.queue.reconcileNow()
        XCTAssertEqual(runtime2.engine.snapshot.episodeID, 152)
        XCTAssertEqual(runtime2.engine.snapshot.position, 1420, accuracy: 0.01)
        XCTAssertEqual(runtime2.engine.snapshot.status, "paused")
        XCTAssertEqual(activations, 0)
    }

    @MainActor
    func testPlayEpisodePreservesUnsyncedLocalCheckpointWhenFlushTemporarilyFailsAndLogoutIsolatesAccounts() async throws {
        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }
        let store = FileCloudPlaybackStateStore(fileURL: tempDir.appendingPathComponent("state.json"))
        let secrets = TestSecretVault()

        let staleDetail152 = #"{"episode":{"id":152,"title":"152 韩国考察回顾","podcast_title":"疯投圈","podcast_id":136,"duration_seconds":3600},"state":{"play_position_seconds":60},"media":{"kind":"audio"}}"#
        let secondUserJSON = #"{"user":{"id":8,"email":"other@example.test","role":"member","status":"active"}}"#
        let secondCookie = "lintin_session=second-user-cookie; Path=/; Secure; HttpOnly; SameSite=Lax"

        let http = ScriptedCloudTransport([
            .response(json: memberUserJSON, cookie: validCookie),
            // User 7 checkpoint fails transiently (offline), stays in journal at 612s:
            .failure(URLError(.networkConnectionLost)),
            // User 7 taps Play on Episode 152: flush fails transiently again, detail GET returns stale 60s:
            .failure(URLError(.timedOut)),
            .response(json: staleDetail152),
            .response(json: "{}"), // PUT queued=true
            .response(json: "[]"), // GET state=queued
            // User 7 logs out (offline logout still wipes everything locally), then User 8 logs in:
            .failure(URLError(.notConnectedToInternet)),
            .response(json: secondUserJSON, cookie: secondCookie)
        ])

        let session = CloudAccountSession(origin: origin, secrets: secrets, transport: http, playbackStore: store)
        let user7 = try await session.verify(email: "listener@example.test", code: "123456")
        let id7 = try await session.identity()
        let repo7 = CloudPlaybackRepository(session: session, identity: id7, userID: user7.id)

        try await repo7.savePlayback(episodeID: 152, position: 612.0, updatedAt: 1_700_000_500, duration: 3600)
        let selectedSource = try await repo7.selectQueueEpisode(152)
        XCTAssertEqual(selectedSource.position, 612.0, accuracy: 0.01, "Unsynced local checkpoint must beat stale server play_position_seconds")

        try await session.logout()
        let key7 = CloudAccountSession.accountKey(origin: origin, userID: user7.id)
        XCTAssertTrue(store.load(accountKey: key7).isEmpty, "Logout must wipe User 7 active session and checkpoint journal")

        let user8 = try await session.verify(email: "other@example.test", code: "654321")
        let id8 = try await session.identity()
        let repo8 = CloudPlaybackRepository(session: session, identity: id8, userID: user8.id)
        let runtime8 = NativePlaybackRuntime(
            defaultPlaybackRepository: IdlePlaybackRepository(),
            engine: NativeAudioPlayer(player: AVPlayer(), sessionActivation: {})
        )
        try await runtime8.switchLibrary(to: repo8)
        XCTAssertNil(runtime8.engine.snapshot.episodeID, "User 8 must never inherit User 7's playback selection")
    }

    func testFastSessionRestoreBackgroundRevalidationAndStrictScopeWipeOnLogoutOr401() async throws {
        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }
        let storeURL = tempDir.appendingPathComponent("state.json")
        let store = FileCloudPlaybackStateStore(fileURL: storeURL)
        let secrets = TestSecretVault()

        // Seed another origin's state to ensure origin-scoped clear does not touch unrelated origins.
        store.save(
            CloudAccountPlaybackState(
                activeSession: PersistedCloudPlaybackSession(
                    episodeID: 99, title: "Other", podcastTitle: "Other", positionSeconds: 50, updatedAt: 1, synced: true
                )
            ),
            accountKey: "https://other.example.test#user:99"
        )

        let http = ScriptedCloudTransport([
            .response(json: memberUserJSON, cookie: validCookie),     // 1. login
            .failure(URLError(.timedOut)),                            // 2. transient revalidation timeout -> keep session!
            .response(status: 502, json: "Bad Gateway"),              // 3. 502 gateway -> keep session!
            .response(json: promotedAdminJSON),                       // 4. 200 OK role upgraded to admin -> update cached user & keep identity!
            .response(status: 401, json: #"{"detail":"Expired"}"#)    // 5. real 401 -> wipe cookie, cached user, and playback journal!
        ])

        let session = CloudAccountSession(origin: origin, secrets: secrets, transport: http, playbackStore: store)
        let initialUser = try await session.verify(email: "listener@example.test", code: "123456")
        XCTAssertEqual(initialUser.role, "member")

        let accountKey = CloudAccountSession.accountKey(origin: origin, userID: initialUser.id)
        store.save(
            CloudAccountPlaybackState(
                activeSession: PersistedCloudPlaybackSession(
                    episodeID: 152, title: "Ep 152", podcastTitle: "Pod", positionSeconds: 300, updatedAt: 10, synced: false
                ),
                pendingCheckpoints: [PendingCloudCheckpoint(episodeID: 152, positionSeconds: 300, updatedAt: 10)]
            ),
            accountKey: accountKey
        )

        // Cold-start simulation: new CloudAccountSession reading Keychain cookie + cached CloudUser in <10ms.
        let coldSession = CloudAccountSession(origin: origin, secrets: secrets, transport: http, playbackStore: store)
        let fastCandidate = try await coldSession.restoreFast()
        let fast = try XCTUnwrap(fastCandidate)
        XCTAssertEqual(fast.user, initialUser)

        // Transient timeout & 502 during background revalidation MUST NOT wipe credentials or journal!
        do {
            _ = try await coldSession.revalidate(expectedIdentity: fast.identity)
            XCTFail("Expected timeout error")
        } catch is URLError {}
        XCTAssertNotNil(try secrets.read(account: origin.absoluteString))
        XCTAssertFalse(store.load(accountKey: accountKey).isEmpty)

        do {
            _ = try await coldSession.revalidate(expectedIdentity: fast.identity)
            XCTFail("Expected 502 error")
        } catch {
            XCTAssertEqual(error as? CloudAccountError, .http(502))
        }
        XCTAssertNotNil(try secrets.read(account: origin.absoluteString))

        // Successful revalidation updates role (member -> admin) in memory & Keychain WITHOUT invalidating `fast.identity`!
        let revalidated = try await coldSession.revalidate(expectedIdentity: fast.identity)
        XCTAssertEqual(revalidated.role, "admin")
        let currentIdentity = try await coldSession.identity()
        XCTAssertEqual(currentIdentity, fast.identity, "Background revalidation must preserve active session scope")

        // Verify next cold start immediately sees the persisted `admin` role from Keychain.
        let coldSessionAfterUpgrade = CloudAccountSession(origin: origin, secrets: secrets, transport: http, playbackStore: store)
        let fastAdminCandidate = try await coldSessionAfterUpgrade.restoreFast()
        let fastAdmin = try XCTUnwrap(fastAdminCandidate)
        XCTAssertEqual(fastAdmin.user.role, "admin")

        // Real 401 during revalidation wipes cookie, cached user, AND playback session/journal, and posts invalidation!
        var invalidatedPosted = false
        let obs = NotificationCenter.default.addObserver(
            forName: CloudAccountSession.sessionInvalidatedNotification,
            object: nil,
            queue: nil
        ) { _ in invalidatedPosted = true }
        defer { NotificationCenter.default.removeObserver(obs) }

        do {
            _ = try await coldSessionAfterUpgrade.revalidate(expectedIdentity: fastAdmin.identity)
            XCTFail("Expected signedOut on 401")
        } catch {
            XCTAssertEqual(error as? CloudAccountError, .signedOut)
        }
        XCTAssertTrue(invalidatedPosted)
        XCTAssertNil(try secrets.read(account: origin.absoluteString))
        XCTAssertNil(try secrets.read(account: "\(origin.absoluteString)#user"))
        XCTAssertTrue(store.load(accountKey: accountKey).isEmpty, "401 must wipe persisted playback session and journal")
        XCTAssertFalse(store.load(accountKey: "https://other.example.test#user:99").isEmpty, "Unrelated origin state stays intact")

        // Subsequent fast restore immediately throws signedOut with 0 HTTP calls.
        do {
            _ = try await coldSessionAfterUpgrade.restoreFast()
            XCTFail("Expected signedOut after 401 wipe")
        } catch {
            XCTAssertEqual(error as? CloudAccountError, .signedOut)
        }

        // Disabled account status on revalidation also revokes cleanly.
        let httpDisabled = ScriptedCloudTransport([
            .response(json: memberUserJSON, cookie: validCookie),
            .response(json: disabledUserJSON)
        ])
        let disabledSession = CloudAccountSession(origin: origin, secrets: secrets, transport: httpDisabled, playbackStore: store)
        _ = try await disabledSession.verify(email: "listener@example.test", code: "123456")
        let disabledFastCandidate = try await disabledSession.restoreFast()
        let disabledFast = try XCTUnwrap(disabledFastCandidate)
        do {
            _ = try await disabledSession.revalidate(expectedIdentity: disabledFast.identity)
            XCTFail("Expected disabled account to revoke session")
        } catch {
            XCTAssertEqual(error as? CloudAccountError, .signedOut)
        }
        XCTAssertNil(try secrets.read(account: origin.absoluteString))
    }
}

#if os(macOS)
private final class LocalAudioHTTPServer: @unchecked Sendable {
    private let process = Process()
    private let input = Pipe()
    private let output = Pipe()
    private let exited = DispatchSemaphore(value: 0)
    let audioURL: URL

    init(filePath: String) throws {
        let ext = URL(fileURLWithPath: filePath).pathExtension.lowercased()
        let mime = ext == "aiff" || ext == "aif" ? "audio/aiff" : "audio/mp4"
        process.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        process.environment = ProcessInfo.processInfo.environment.filter { ["PATH", "HOME", "TMPDIR", "LANG"].contains($0.key) }
        process.arguments = ["-u", "-c", #"""
        import http.server, os, re, sys, threading
        threading.Timer(25, lambda: os._exit(1)).start()
        audio = open(sys.argv[1], 'rb').read()
        mime = sys.argv[2]
        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.1'
            def do_GET(self):
                match = re.match(r'bytes=(\d+)-(\d*)', self.headers.get('Range', ''))
                start = int(match[1]) if match else 0
                end = min(int(match[2]) if match and match[2] else len(audio) - 1, len(audio) - 1)
                self.send_response(206 if match else 200)
                self.send_header('Content-Type', mime)
                self.send_header('Accept-Ranges', 'bytes')
                self.send_header('Content-Length', str(end - start + 1))
                self.send_header('Connection', 'close')
                if match:
                    self.send_header('Content-Range', f'bytes {start}-{end}/{len(audio)}')
                self.end_headers()
                try:
                    self.wfile.write(audio[start:end + 1])
                except (BrokenPipeError, ConnectionResetError):
                    pass
            def log_message(self, *args):
                pass
        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        print(server.server_port, flush=True)
        sys.stdin.readline()
        server.shutdown()
        server.server_close()
        os._exit(0)
        """#, filePath, mime]
        process.standardInput = input
        process.standardOutput = output
        process.terminationHandler = { [exited] _ in exited.signal() }
        try process.run()
        try output.fileHandleForWriting.close()
        try input.fileHandleForReading.close()
        var line = Data()
        while true {
            let byte = output.fileHandleForReading.readData(ofLength: 1)
            if byte.isEmpty || byte == Data([10]) { break }
            line.append(byte)
        }
        guard let port = Int(String(decoding: line, as: UTF8.self)) else {
            process.terminate()
            throw CocoaError(.fileReadCorruptFile)
        }
        self.audioURL = URL(string: "http://127.0.0.1:\(port)/fixture.\(ext.isEmpty ? "m4a" : ext)")!
    }

    func stop() {
        guard process.isRunning else { return }
        try? input.fileHandleForWriting.close()
        if exited.wait(timeout: .now() + 5) == .timedOut {
            if process.isRunning { process.terminate() }
        }
    }
}
#endif
