import AVFoundation
import Foundation
import XCTest
@testable import LintinCore

private final class MutableTestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var current: Date

    init(start: TimeInterval = 1_700_000_000) {
        self.current = Date(timeIntervalSince1970: start)
    }

    func now() -> Date {
        lock.lock(); defer { lock.unlock() }
        return current
    }

    func advance(by seconds: TimeInterval) {
        lock.lock(); defer { lock.unlock() }
        current = current.addingTimeInterval(seconds)
    }
}

private final class ThermalTestVault: ProviderSecretStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]

    func insert(_ secret: String, account: String) throws {
        lock.lock(); defer { lock.unlock() }
        values[account] = secret
    }

    func read(account: String) throws -> String? {
        lock.lock(); defer { lock.unlock() }
        return values[account]
    }

    func remove(account: String) throws {
        lock.lock(); defer { lock.unlock() }
        values.removeValue(forKey: account)
    }
}

private actor ThermalMockTransport: CloudHTTPTransport {
    enum Step: Sendable {
        case ok(status: Int = 200, json: String = "{}", cookie: String? = nil, delayNs: UInt64 = 0)
        case fail(Error)
    }

    private var steps: [Step]
    private(set) var requests: [URLRequest] = []
    private(set) var uploadedFileSizes: [Int] = []
    private(set) var uploadedTempExistedDuringTransfer: [Bool] = []

    init(_ steps: [Step]) {
        self.steps = steps
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        requests.append(request)
        return try await nextResponse(for: request.url!)
    }

    func upload(_ request: URLRequest, fromFile fileURL: URL) async throws -> (Data, HTTPURLResponse) {
        requests.append(request)
        let exists = FileManager.default.fileExists(atPath: fileURL.path)
        uploadedTempExistedDuringTransfer.append(exists)
        let size = (try? fileURL.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        uploadedFileSizes.append(size)
        return try await nextResponse(for: request.url!)
    }

    private func nextResponse(for url: URL) async throws -> (Data, HTTPURLResponse) {
        guard !steps.isEmpty else {
            throw URLError(.notConnectedToInternet)
        }
        let step = steps.removeFirst()
        switch step {
        case .fail(let error):
            throw error
        case .ok(let status, let json, let cookie, let delayNs):
            if delayNs > 0 {
                try await Task.sleep(nanoseconds: delayNs)
            }
            let headers = cookie.map { ["Set-Cookie": $0] }
            let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: headers)!
            return (Data(json.utf8), response)
        }
    }
}

final class NativeThermalAndMemoryTests: XCTestCase {
    private let origin = URL(string: "https://cloud.example.test")!
    private let validCookie = "lintin_session=thermal-cookie; Path=/; Secure; HttpOnly; SameSite=Lax"
    private let userJSON = #"{"user":{"id":7,"email":"listener@example.test","role":"member","status":"active"}}"#

    private func makeSnapshot(
        sequence: Int = 1,
        episodeID: Int? = 101,
        title: String? = "Episode 101",
        status: String = "playing",
        position: Double = 0,
        duration: Double? = 1800,
        rate: Float = 1.0,
        volume: Float = 1.0,
        error: String? = nil,
        hasPrevious: Bool = false,
        hasNext: Bool = true,
        clipReview: ClipReviewSnapshot? = nil
    ) -> NativePlaybackSnapshot {
        var snapshot = NativePlaybackSnapshot(
            schemaVersion: 1,
            sessionId: "session-thermal",
            sequence: sequence,
            episodeID: episodeID,
            title: title,
            status: status,
            position: position,
            duration: duration,
            rate: rate,
            volume: volume,
            error: error,
            hasPrevious: hasPrevious,
            hasNext: hasNext
        )
        snapshot.clipReview = clipReview
        return snapshot
    }

    func testNowPlayingPolicySuppresses4HzTicksAndPublishesTransitionsSeeksAnd30sResync() {
        var policy = NowPlayingPublicationPolicy()
        var publishes = 0
        var commandUpdates = 0

        // Simulate 60 seconds of steady 2.0x playback at 4Hz (240 ticks):
        // Previously published 120 times/min + 3,120 command toggles/min; now publishes 2 times (t=0s, t=30s) + 1 command update.
        for tick in 0..<240 {
            let wallTime = 1_000.0 + Double(tick) * 0.25
            let mediaPosition = 10.0 + Double(tick) * 0.25 * 2.0
            let eval = policy.evaluate(
                state: makeSnapshot(sequence: tick + 1, position: mediaPosition, rate: 2.0),
                podcastTitle: "Podcast",
                hasArtwork: false,
                now: wallTime
            )
            if eval.info == .publish { publishes += 1 }
            if eval.updateCommands { commandUpdates += 1 }
        }
        XCTAssertEqual(publishes, 2, "60s steady 4Hz playback must publish only initial + 30s safety refresh")
        XCTAssertEqual(commandUpdates, 1, "Unchanged remote command capabilities must update only once")

        // Explicit seek / >= 3s jump publishes immediately without waiting 30s.
        let afterSeek = policy.evaluate(
            state: makeSnapshot(sequence: 241, position: 150.0, rate: 2.0),
            podcastTitle: "Podcast",
            hasArtwork: false,
            now: 1_060.25
        )
        XCTAssertEqual(afterSeek.info, .publish)
        XCTAssertFalse(afterSeek.updateCommands)

        // Small explicit seek via markPositionDiscontinuity (< 3s) also publishes immediately.
        policy.markPositionDiscontinuity()
        let smallSeek = policy.evaluate(
            state: makeSnapshot(sequence: 242, position: 151.0, rate: 2.0),
            podcastTitle: "Podcast",
            hasArtwork: false,
            now: 1_060.50
        )
        XCTAssertEqual(smallSeek.info, .publish)

        // Pause transition publishes immediately; subsequent paused ticks publish 0 times even past 30s.
        let paused = policy.evaluate(
            state: makeSnapshot(sequence: 243, status: "paused", position: 151.0, rate: 2.0),
            podcastTitle: "Podcast",
            hasArtwork: false,
            now: 1_061.0
        )
        XCTAssertEqual(paused.info, .publish)

        let pausedLater = policy.evaluate(
            state: makeSnapshot(sequence: 244, status: "paused", position: 151.0, rate: 2.0),
            podcastTitle: "Podcast",
            hasArtwork: false,
            now: 1_120.0
        )
        XCTAssertEqual(pausedLater.info, .skip, "Paused state must never periodically republish Now Playing")

        // Artwork arrival publishes once.
        let withArtwork = policy.evaluate(
            state: makeSnapshot(sequence: 245, status: "paused", position: 151.0, rate: 2.0),
            podcastTitle: "Podcast",
            hasArtwork: true,
            now: 1_120.2
        )
        XCTAssertEqual(withArtwork.info, .publish)

        // Idle clears once and skips duplicate clears.
        let idleFirst = policy.evaluate(
            state: makeSnapshot(sequence: 246, episodeID: nil, status: "idle", position: 0),
            podcastTitle: nil,
            hasArtwork: false,
            now: 1_121.0
        )
        XCTAssertEqual(idleFirst.info, .clear)
        XCTAssertTrue(idleFirst.updateCommands)

        let idleSecond = policy.evaluate(
            state: makeSnapshot(sequence: 247, episodeID: nil, status: "idle", position: 0),
            podcastTitle: nil,
            hasArtwork: false,
            now: 1_121.25
        )
        XCTAssertEqual(idleSecond.info, .skip)
        XCTAssertFalse(idleSecond.updateCommands)
    }

    func testBridgeForwardingGateSuppressesBackgroundTicksPreservesTransitionsAndResyncsOnForeground() {
        var gate = PlaybackBridgeForwardingGate()

        // Foreground: all 40 ticks in 10s forward normally.
        var foregroundCount = 0
        for tick in 0..<40 {
            let state = makeSnapshot(sequence: tick + 1, position: Double(tick) * 0.25)
            if gate.shouldForward(state, isBackground: false) {
                foregroundCount += 1
            }
        }
        XCTAssertEqual(foregroundCount, 40)

        // Screen locks (.background): 240 time-only ticks over 60s are 100% suppressed (0 WKWebView wakeups).
        var backgroundTimeForwards = 0
        for tick in 40..<280 {
            let state = makeSnapshot(sequence: tick + 1, position: Double(tick) * 0.25)
            if gate.shouldForward(state, isBackground: true) {
                backgroundTimeForwards += 1
            }
        }
        XCTAssertEqual(backgroundTimeForwards, 0, "Background time-only ticks must never wake WKWebView")
        XCTAssertEqual(gate.suppressedBackgroundTicks, 240)

        // Real state transitions while locked (pause, track advance) still forward immediately!
        let lockScreenPause = makeSnapshot(sequence: 281, status: "paused", position: 70.0)
        XCTAssertTrue(gate.shouldForward(lockScreenPause, isBackground: true))

        let nextTrack = makeSnapshot(sequence: 282, episodeID: 102, title: "Episode 102", status: "playing", position: 0.0, hasPrevious: true, hasNext: false)
        XCTAssertTrue(gate.shouldForward(nextTrack, isBackground: true))

        // 20 more background playing ticks on Episode 102 are suppressed, then willEnterForeground resyncs immediately.
        var latest = nextTrack
        for step in 1...20 {
            latest = makeSnapshot(sequence: 282 + step, episodeID: 102, title: "Episode 102", status: "playing", position: Double(step) * 0.25, hasPrevious: true, hasNext: false)
            XCTAssertFalse(gate.shouldForward(latest, isBackground: true))
        }
        let resynced = gate.foregroundResyncSnapshot(current: latest)
        XCTAssertEqual(resynced?.episodeID, 102)
        XCTAssertEqual(resynced?.position ?? -1, 5.0, accuracy: 0.001)
        XCTAssertNil(gate.foregroundResyncSnapshot(current: latest), "Duplicate foreground notification must not double-emit identical state")
    }

    @MainActor
    func testSteadyPlaybackCheckpointsEvery30sWhilePauseSeekAndTrackSwitchCheckpointImmediately() async throws {
        XCTAssertEqual(NativeAudioPlayer.defaultPeriodicCheckpointInterval, 30)

        let clock = MutableTestClock()
        let player = NativeAudioPlayer(player: AVPlayer(), clock: { clock.now() })
        var recorded: [(episodeID: Int, position: Double, timestamp: Double)] = []
        player.onCheckpoint = { id, pos, ts in
            recorded.append((id, pos, ts))
        }

        let ep1 = PlaybackSource(
            episodeID: 1,
            title: "Ep 1",
            podcastTitle: "Pod",
            url: URL(string: "https://www.youtube.com/watch?v=AAAAAAAAAA1")!,
            position: 0,
            youtubeVideoID: "AAAAAAAAAA1"
        )
        try await player.load(ep1, startAt: 0)
        XCTAssertEqual(recorded.count, 0, "Loading initial selection at 0s must not fire a redundant checkpoint")

        let seqBefore = player.snapshot.sequence
        player.reportExternal(episodeID: 1, position: 0.25, duration: 1800, playing: true, ended: false)
        // snapshot property read increments by 1, plus 1 inside emit() = +2 total (previously emit() alone incremented by +2).
        XCTAssertEqual(player.snapshot.sequence, seqBefore + 2)

        // Simulate 65 seconds of continuous 4Hz ticks (260 ticks): checkpoints fire ONLY at 30s and 60s!
        for tick in 2...260 {
            clock.advance(by: 0.25)
            player.reportExternal(episodeID: 1, position: Double(tick) * 0.25, duration: 1800, playing: true, ended: false)
        }
        XCTAssertEqual(recorded.count, 2, "65s of steady 4Hz playback must emit only 2 periodic checkpoints (30s, 60s), not 13")
        XCTAssertEqual(recorded[0].position, 30.0, accuracy: 0.3)
        XCTAssertEqual(recorded[1].position, 60.0, accuracy: 0.3)

        // Explicit seek 2 seconds later checkpoints immediately without waiting 30s!
        clock.advance(by: 2.0)
        try await player.seek(to: 240.0)
        XCTAssertEqual(recorded.count, 3)
        XCTAssertEqual(recorded.last?.position ?? 0, 240.0, accuracy: 0.01)

        // Advance 3s to 243s and pause -> immediate checkpoint; subsequent background/resign checkpoint at same 243s is deduplicated!
        clock.advance(by: 3.0)
        player.reportExternal(episodeID: 1, position: 243.0, duration: 1800, playing: true, ended: false)
        XCTAssertEqual(recorded.count, 3)
        player.pause()
        XCTAssertEqual(recorded.count, 4)
        XCTAssertEqual(recorded.last?.position ?? 0, 243.0, accuracy: 0.01)

        // Simulate willResignActive + didEnterBackground 100ms after pause at identical position -> 0 duplicate checkpoints!
        clock.advance(by: 0.1)
        player.checkpoint()
        player.checkpoint()
        XCTAssertEqual(recorded.count, 4, "Unchanged position on resign/background after pause must not re-fire 5G PUTs")

        // Resume, advance to 249s, then switch to Episode 2 -> Ep 1's 249s is checkpointed immediately before replacement!
        try await player.resume()
        clock.advance(by: 6.0)
        player.reportExternal(episodeID: 1, position: 249.0, duration: 1800, playing: true, ended: false)
        let ep2 = PlaybackSource(
            episodeID: 2,
            title: "Ep 2",
            podcastTitle: "Pod",
            url: URL(string: "https://www.youtube.com/watch?v=BBBBBBBBBB2")!,
            position: 10,
            youtubeVideoID: "BBBBBBBBBB2"
        )
        try await player.load(ep2)
        XCTAssertEqual(recorded.count, 5)
        XCTAssertEqual(recorded.last?.episodeID, 1)
        XCTAssertEqual(recorded.last?.position ?? 0, 249.0, accuracy: 0.01)
        player.pause()
    }

    @MainActor
    func testSingleAtomicDiskWritePerCheckpointQueueDescriptionCapAndForegroundRestoreDeduplication() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let storeURL = dir.appendingPathComponent("cloud-playback-state.json")
        let store = FileCloudPlaybackStateStore(fileURL: storeURL)
        let secrets = ThermalTestVault()

        let hugeDescription = String(repeating: "ShownotesBody", count: 2_000) // 26,000 chars
        let queuedJSON = """
        [{"id":152,"title":"Ep 152","podcast_title":"Pod","podcast_id":9,"duration_seconds":3600,"description":"\(hugeDescription)"}]
        """

        let http = ThermalMockTransport([
            .ok(json: userJSON, cookie: validCookie), // verify
            .ok(json: queuedJSON),                    // playbackQueue GET
            .ok(json: "{}"),                          // checkpoint 1 PUT (online)
            .ok(json: "{}"),                          // checkpoint 2 PUT (online)
            .fail(URLError(.networkConnectionLost)),  // checkpoint 3 PUT (offline -> journaled once)
            // Empty-account restore coalescing test for user 8:
            .ok(json: #"{"user":{"id":8,"email":"empty@example.test","role":"member","status":"active"}}"#,
                cookie: "lintin_session=empty-cookie; Path=/; Secure; HttpOnly; SameSite=Lax"),
            .ok(json: "[]", delayNs: 30_000_000),     // reconcile queued GET (only once!)
            .ok(json: "[]", delayNs: 30_000_000)      // reconcile history GET (only once!)
        ])

        let session = CloudAccountSession(origin: origin, secrets: secrets, transport: http, playbackStore: store)
        let user = try await session.verify(email: "listener@example.test", code: "123456")
        let identity = try await session.identity()
        let repo = CloudPlaybackRepository(session: session, identity: identity, userID: user.id)

        _ = try await repo.playbackQueue()
        let metadata = try await repo.queueMetadata()
        let retainedDesc = try XCTUnwrap(metadata.episodes.first?.description)
        XCTAssertEqual(retainedDesc.count, 400, "Queue cache must cap episode descriptions to 400 chars instead of retaining multi-MB shownotes")

        let writesBefore = store.diskWriteCountForTesting
        try await repo.savePlayback(episodeID: 152, position: 30, updatedAt: 100, duration: 3600)
        try await repo.savePlayback(episodeID: 152, position: 60, updatedAt: 130, duration: 3600)
        XCTAssertEqual(store.diskWriteCountForTesting - writesBefore, 2, "Online checkpoints must coalesce upsert + ack into 1 atomic disk write each (not 2)")

        // Offline checkpoint still persists unsynced journal in 1 disk write via defer flushDirty().
        try await repo.savePlayback(episodeID: 152, position: 90, updatedAt: 160, duration: 3600)
        XCTAssertEqual(store.diskWriteCountForTesting - writesBefore, 3)

        // Memory-warning cache eviction preserves on-disk unsynced checkpoint.
        store.evictMemoryCache()
        let accountKey = CloudAccountSession.accountKey(origin: origin, userID: user.id)
        let reloaded = store.load(accountKey: accountKey)
        XCTAssertEqual(reloaded.pendingCheckpoints.first?.positionSeconds ?? 0, 90, accuracy: 0.01)
        XCTAssertEqual(reloaded.activeSession?.synced, false)

        // Verify empty-queue foreground `restore()` deduplication + concurrent `reconcileNow()` coalescing:
        let user8 = try await session.verify(email: "empty@example.test", code: "123456")
        let id8 = try await session.identity()
        let repo8 = CloudPlaybackRepository(session: session, identity: id8, userID: user8.id)
        let runtime = NativePlaybackRuntime(defaultPlaybackRepository: IdlePlaybackRepository(), engine: NativeAudioPlayer(player: AVPlayer()))
        try await runtime.switchLibrary(to: repo8)

        let requestsBeforeRestore = await http.requests.count
        // Fire 3 concurrent `restore()` calls (simulating startup `activate` + `playerState` + `pageshow`/`visibilitychange`):
        async let r1: Void = runtime.queue.restore()
        async let r2: Void = runtime.queue.restore()
        async let r3: Void = runtime.queue.restore()
        _ = try await (r1, r2, r3)
        let requestsAfterInitial = await http.requests.count
        XCTAssertEqual(requestsAfterInitial - requestsBeforeRestore, 2, "Concurrent startup restores must coalesce into 1 queued GET + 1 history GET")

        // Subsequent foreground `restore()` when `episodeID == nil` must NOT hit network again!
        try await runtime.queue.restore()
        try await runtime.queue.restore()
        let requestsAfterForeground = await http.requests.count
        XCTAssertEqual(requestsAfterForeground, requestsAfterInitial, "Foreground playerState() on empty queue must not re-fetch queued/history")
    }

    func testBoundedURLCacheZeroCacheCloudTransportAndStreamingUploadTempCleanup() async throws {
        // 1. CloudURLTransport must never hold a CFNetwork URLCache, cookies, or credentials in RAM.
        let transport = CloudURLTransport()
        let config = transport.configurationSnapshot
        XCTAssertNil(config.urlCache)
        XCTAssertNil(config.httpCookieStorage)
        XCTAssertFalse(config.httpShouldSetCookies)
        XCTAssertNil(config.urlCredentialStorage)
        XCTAssertEqual(config.requestCachePolicy, .reloadIgnoringLocalCacheData)

        // 2. Process URLCache budget <= 4 MB RAM, <= 32 MB disk, and memory-warning purge clears cached entries.
        let boundedCache = NativeMemoryBudget.makeBoundedURLCache()
        XCTAssertLessThanOrEqual(boundedCache.memoryCapacity, 4 * 1024 * 1024)
        XCTAssertLessThanOrEqual(boundedCache.diskCapacity, 32 * 1024 * 1024)
        NativeMemoryBudget.configureProcessURLCache()
        XCTAssertLessThanOrEqual(URLCache.shared.memoryCapacity, 4 * 1024 * 1024)
        XCTAssertLessThanOrEqual(URLCache.shared.diskCapacity, 32 * 1024 * 1024)

        let dummyReq = URLRequest(url: URL(string: "https://example.test/cache-probe")!)
        let dummyResp = HTTPURLResponse(url: dummyReq.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["Cache-Control": "max-age=3600"])!
        URLCache.shared.storeCachedResponse(CachedURLResponse(response: dummyResp, data: Data(repeating: 0x41, count: 4096)), for: dummyReq)
        NativeMemoryBudget.purgeTransientCaches()
        XCTAssertNil(URLCache.shared.cachedResponse(for: dummyReq))

        // 3. Multi-chunk (>600 KB across 3 x 256 KB autoreleasepool iterations) uploadMultipart cleans temp file on BOTH success and failure.
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        let uploadTempDir = root.appendingPathComponent("multipart-tmp", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }

        let audioFile = root.appendingPathComponent("podcast.mp3")
        let payloadSize = 620_000
        try Data(repeating: 0x5A, count: payloadSize).write(to: audioFile)

        let http = ThermalMockTransport([
            .ok(json: userJSON, cookie: validCookie),
            .ok(status: 200, json: #"{"job_id":"job_1"}"#),
            .ok(status: 500, json: #"{"detail":"Server busy"}"#),
            .fail(URLError(.networkConnectionLost))
        ])
        let session = CloudAccountSession(origin: origin, secrets: ThermalTestVault(), transport: http)
        _ = try await session.verify(email: "listener@example.test", code: "123456")
        let identity = try await session.identity()

        func leftoverMultipartFiles() throws -> [String] {
            guard FileManager.default.fileExists(atPath: uploadTempDir.path) else { return [] }
            return try FileManager.default.contentsOfDirectory(atPath: uploadTempDir.path)
        }

        // 3a. Success cleans up temp file:
        let okData = try await session.uploadMultipart(
            fileURL: audioFile,
            filename: "podcast.mp3",
            mimeType: "audio/mpeg",
            fields: ["title": "Large Streamed Upload"],
            identity: identity,
            temporaryDirectory: uploadTempDir
        )
        XCTAssertEqual(String(decoding: okData, as: UTF8.self), #"{"job_id":"job_1"}"#)
        XCTAssertTrue(try leftoverMultipartFiles().isEmpty, "Temp multipart file must be deleted after 200 OK")

        // 3b. HTTP 500 failure cleans up temp file:
        do {
            _ = try await session.uploadMultipart(
                fileURL: audioFile,
                filename: "podcast.mp3",
                mimeType: "audio/mpeg",
                fields: ["title": "Fail 500"],
                identity: identity,
                temporaryDirectory: uploadTempDir
            )
            XCTFail("Expected HTTP 500 error")
        } catch {
            XCTAssertEqual(error as? CloudAccountError, .httpDetail(500, "Server busy"))
        }
        XCTAssertTrue(try leftoverMultipartFiles().isEmpty, "Temp multipart file must be deleted on HTTP failure")

        // 3c. Transport network failure cleans up temp file:
        do {
            _ = try await session.uploadMultipart(
                fileURL: audioFile,
                filename: "podcast.mp3",
                mimeType: "audio/mpeg",
                fields: ["title": "Fail Network"],
                identity: identity,
                temporaryDirectory: uploadTempDir
            )
            XCTFail("Expected network error")
        } catch {
            XCTAssertTrue((error as? URLError)?.code == .networkConnectionLost)
        }
        XCTAssertTrue(try leftoverMultipartFiles().isEmpty, "Temp multipart file must be deleted on transport throw")

        let existedFlags = await http.uploadedTempExistedDuringTransfer
        let sizes = await http.uploadedFileSizes
        XCTAssertEqual(existedFlags, [true, true, true], "Upload must stream from real temporary file on disk")
        XCTAssertTrue(sizes.allSatisfy { $0 > payloadSize }, "Framed multipart file must contain full audio payload + headers")
    }
}
