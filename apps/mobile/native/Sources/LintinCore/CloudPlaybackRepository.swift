import Foundation

/// Logged-out playback port: empty queue, never reads or opens a device SQLite library.
public actor IdlePlaybackRepository: PlaybackRepositoryPort {
    public init() {}
    public func playbackQueue() async throws -> PlaybackQueue { PlaybackQueue(episodeIDs: [], currentEpisodeID: nil) }
    public func playbackSource(episodeID: Int) async throws -> PlaybackSource { throw CloudAccountError.signedOut }
    public func selectQueueEpisode(_ id: Int) async throws -> PlaybackSource { throw CloudAccountError.signedOut }
    public func stepQueue(forward: Bool, expectedCurrent: Int?) async throws -> PlaybackSource? { nil }
    public func enqueue(_ id: Int, next: Bool) async throws -> PlaybackQueue { throw CloudAccountError.signedOut }
    public func reorderQueue(_ upcoming: [Int], expectedRevision: Int) async throws -> PlaybackQueue { throw CloudAccountError.signedOut }
    public func removeQueuedEpisode(_ id: Int, expectedRevision: Int?) async throws -> PlaybackQueue { throw CloudAccountError.signedOut }
    public func clearUpcomingQueue(expectedRevision: Int) async throws -> PlaybackQueue { throw CloudAccountError.signedOut }
    public func savePlayback(episodeID: Int, position: Double, updatedAt: Double, duration: Double?) async throws {}
    public func queueMetadata() async throws -> QueueMetadataSnapshot {
        QueueMetadataSnapshot(queue: PlaybackQueue(episodeIDs: [], currentEpisodeID: nil), episodes: [])
    }
    public func saveQueueAsList(name: String, expectedRevision: Int) async throws -> SavedEpisodeList { throw CloudAccountError.signedOut }
}

/// A server account's online queue and checkpoints. Never reads/writes the device catalogue.
public actor CloudPlaybackRepository: PlaybackRepositoryPort {
    public static let maxQueueItems = 5_000
    private static let pageSize = 500
    private static let maxQueuePages = 10
    private static let maxConcurrentMutations = 6

    private struct LockWaiter {
        let id: UUID
        let continuation: CheckedContinuation<Void, Error>
    }

    private struct ReorderStep: Sendable {
        let episodeID: Int
        let afterEpisodeID: Int?
    }

    private let session: CloudAccountSession
    private let identity: UUID
    private var cachedAccountKey: String?
    private var queue = PlaybackQueue(episodeIDs: [], currentEpisodeID: nil)
    private var locked = false
    private var fifoWaiters: [LockWaiter] = []
    private var flushingCheckpoints = false
    private var flushWaiters: [CheckedContinuation<Void, Never>] = []
    private var rows: [CloudEpisode] = []
    private var activeEpisode: CloudEpisode?
    private var loaded = false
    private var lastRefreshedAt: ContinuousClock.Instant?
    private let clock: @Sendable () -> ContinuousClock.Instant

    public init(session: CloudAccountSession, identity: UUID, userID: Int? = nil,
                clock: @escaping @Sendable () -> ContinuousClock.Instant = { ContinuousClock.now }) {
        self.session = session
        self.identity = identity
        self.clock = clock
        if let userID, userID > 0 {
            self.cachedAccountKey = CloudAccountSession.accountKey(origin: session.origin, userID: userID)
        }
    }

    private func resolveAccountKey() async throws -> String {
        guard await session.isCurrentIdentity(identity) else {
            throw CloudAccountError.staleSession
        }
        if let cachedAccountKey { return cachedAccountKey }
        let key = try await session.accountKey(for: identity)
        cachedAccountKey = key
        return key
    }

    private func request(_ path: String, body: [String: Any]? = nil, method: String? = nil) async throws -> Data {
        try await session.request(path: path, method: method ?? (body == nil ? "GET" : "PUT"),
            body: try body.map { try JSONSerialization.data(withJSONObject: $0) }, identity: identity)
    }

    private func state(_ id: Int, _ body: [String: Any]) async throws {
        _ = try await request("/api/episodes/\(id)/state", body: body)
    }

    private func acquireLock(_ expectedRevision: Int? = nil) async throws {
        try Task.checkCancellation()
        if !locked && fifoWaiters.isEmpty {
            if let expectedRevision, loaded, expectedRevision != queue.revision {
                throw LibraryStateError.staleRevision
            }
            locked = true
            return
        }
        let waiterID = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                if Task.isCancelled {
                    continuation.resume(throwing: CancellationError())
                    return
                }
                if !locked && fifoWaiters.isEmpty {
                    locked = true
                    continuation.resume()
                    return
                }
                fifoWaiters.append(LockWaiter(id: waiterID, continuation: continuation))
            }
        } onCancel: {
            Task { await self.cancelWaiter(id: waiterID) }
        }
        do {
            try Task.checkCancellation()
            if let expectedRevision, loaded, expectedRevision != queue.revision {
                throw LibraryStateError.staleRevision
            }
        } catch {
            releaseLock()
            throw error
        }
    }

    private func cancelWaiter(id: UUID) {
        if let index = fifoWaiters.firstIndex(where: { $0.id == id }) {
            let waiter = fifoWaiters.remove(at: index)
            waiter.continuation.resume(throwing: CancellationError())
        }
    }

    private func releaseLock() {
        if !fifoWaiters.isEmpty {
            let next = fifoWaiters.removeFirst()
            next.continuation.resume()
            return
        }
        locked = false
    }

    private func performBounded<Item: Sendable>(
        _ items: [Item],
        maxConcurrency: Int = maxConcurrentMutations,
        operation: @escaping @Sendable (Item) async throws -> Void
    ) async throws {
        guard !items.isEmpty else { return }
        if items.count == 1 {
            try await operation(items[0])
            return
        }
        try await withThrowingTaskGroup(of: Void.self) { group in
            var iterator = items.makeIterator()
            for _ in 0..<min(maxConcurrency, items.count) {
                if let item = iterator.next() {
                    group.addTask { try await operation(item) }
                }
            }
            while try await group.next() != nil {
                if let item = iterator.next() {
                    group.addTask { try await operation(item) }
                }
            }
        }
    }

    private func applyRows(_ updatedRows: [CloudEpisode], current: Int?) {
        var deduped: [CloudEpisode] = []
        var seen = Set<Int>()
        for row in updatedRows where deduped.count < Self.maxQueueItems && seen.insert(row.id).inserted {
            deduped.append(row)
        }
        let ids = deduped.map(\.id)
        let resolvedCurrent = current.flatMap { ids.contains($0) ? $0 : nil }
        if ids != queue.episodeIDs || resolvedCurrent != queue.currentEpisodeID {
            queue = PlaybackQueue(episodeIDs: ids, currentEpisodeID: resolvedCurrent, revision: queue.revision + 1)
        }
        rows = deduped
        loaded = true
    }

    private func refresh() async throws -> [CloudEpisode] {
        await flushPendingCheckpoints()
        return try await refreshInternal()
    }

    private func refreshInternal() async throws -> [CloudEpisode] {
        var collected: [CloudEpisode] = []
        var seen = Set<Int>()
        var offset = 0
        var pagesLoaded = 0
        while pagesLoaded < Self.maxQueuePages && collected.count < Self.maxQueueItems {
            let page = try JSONDecoder().decode([CloudEpisode].self,
                from: await request("/api/episodes?state=queued&sort=newest&limit=\(Self.pageSize)&offset=\(offset)"))
            pagesLoaded += 1
            if page.isEmpty { break }
            var addedInPage = 0
            for item in page where collected.count < Self.maxQueueItems {
                if seen.insert(item.id).inserted {
                    collected.append(item)
                    addedInPage += 1
                }
            }
            offset += page.count
            if page.count < Self.pageSize || addedInPage == 0 { break }
        }
        if let active = activeEpisode, !seen.contains(active.id) {
            if collected.count >= Self.maxQueueItems { collected.removeLast() }
            collected.insert(active, at: 0)
        }
        let preferredCurrent = queue.currentEpisodeID ?? activeEpisode?.id
        applyRows(collected, current: preferredCurrent)
        lastRefreshedAt = clock()
        return rows
    }

    public func cachedInitialRestore() async -> CloudRestoredPlayback? {
        guard let key = try? await resolveAccountKey() else { return nil }
        let state = session.stateStore.load(accountKey: key)
        guard let saved = state.activeSession else { return nil }
        let resolvedPosition = state.pendingCheckpoint(for: saved.episodeID)?.positionSeconds ?? saved.positionSeconds
        var hydrated = saved
        hydrated.positionSeconds = resolvedPosition
        guard let source = try? await sourceFromSession(hydrated) else { return nil }
        let episode = CloudEpisode(persisted: hydrated)
        activeEpisode = episode
        if rows.isEmpty {
            rows = [episode]
        } else if !rows.contains(where: { $0.id == episode.id }) {
            rows.insert(episode, at: 0)
        }
        queue = PlaybackQueue(episodeIDs: rows.map(\.id), currentEpisodeID: episode.id, revision: max(0, queue.revision))
        return CloudRestoredPlayback(queue: queue, source: source)
    }

    public func reconcileRestoredPlayback(playbackUntouched: Bool) async throws -> CloudRestoredPlayback? {
        try await acquireLock(); defer { releaseLock() }
        await flushPendingCheckpoints()
        let key = try await resolveAccountKey()
        let queueRows = try await refreshInternal()
        var localState = session.stateStore.load(accountKey: key)

        if let local = localState.activeSession,
           localState.pendingCheckpoint(for: local.episodeID) != nil || !local.synced {
            let unsyncedPos = localState.pendingCheckpoint(for: local.episodeID)?.positionSeconds ?? local.positionSeconds
            var preserved = local
            preserved.positionSeconds = unsyncedPos
            let ep = (queueRows.first { $0.id == preserved.episodeID } ?? CloudEpisode(persisted: preserved))
                .withPosition(unsyncedPos)
            activeEpisode = ep
            var merged = queueRows.filter { $0.id != ep.id }
            merged.insert(ep, at: 0)
            applyRows(merged, current: ep.id)
            let source = playbackUntouched ? (try? await sourceFromSession(preserved)) : nil
            return CloudRestoredPlayback(queue: queue, source: source)
        }

        let historyRows = (try? JSONDecoder().decode([CloudEpisode].self,
            from: await request("/api/episodes?state=history&sort=newest&limit=1"))) ?? []

        let candidate: CloudEpisode?
        if let latestHistory = historyRows.first {
            candidate = latestHistory
        } else if let local = localState.activeSession {
            candidate = queueRows.first(where: { $0.id == local.episodeID }) ?? CloudEpisode(persisted: local)
        } else {
            candidate = queueRows.first
        }

        guard let chosen = candidate else {
            return CloudRestoredPlayback(queue: queue, source: nil)
        }

        let fallbackLocalPos = localState.activeSession?.episodeID == chosen.id ? localState.activeSession?.positionSeconds : nil
        let rawPos = chosen.play_position_seconds ?? fallbackLocalPos ?? 0
        let cleanPos = rawPos.isFinite ? max(0, rawPos) : 0
        let resumePos: Double
        if chosen.completed == 1, let duration = chosen.duration_seconds, duration.isFinite, duration > 0, cleanPos >= duration - 1 {
            resumePos = 0
        } else {
            resumePos = cleanPos
        }

        let persisted = chosen.persistedSession(
            positionSeconds: resumePos,
            updatedAt: Date().timeIntervalSince1970,
            synced: true
        )
        if await session.isCurrentIdentity(identity) {
            localState.activeSession = persisted
            session.stateStore.save(localState, accountKey: key)
        }

        let hydratedEpisode = chosen.withPosition(resumePos)
        activeEpisode = hydratedEpisode
        var merged = queueRows
        if let idx = merged.firstIndex(where: { $0.id == hydratedEpisode.id }) {
            merged[idx] = hydratedEpisode
        } else {
            if merged.count >= Self.maxQueueItems { merged.removeLast() }
            merged.insert(hydratedEpisode, at: 0)
        }
        applyRows(merged, current: hydratedEpisode.id)
        let source = playbackUntouched ? (try? await sourceFromSession(persisted)) : nil
        return CloudRestoredPlayback(queue: queue, source: source)
    }

    public func playbackQueue() async throws -> PlaybackQueue {
        try await acquireLock(); defer { releaseLock() }
        _ = try await refresh()
        return queue
    }

    public func playbackQueueIfStale(maxAge: Duration = .seconds(3)) async throws -> PlaybackQueue {
        try await acquireLock(); defer { releaseLock() }
        if loaded, let refreshedAt = lastRefreshedAt, clock() - refreshedAt < maxAge {
            return queue
        }
        _ = try await refresh()
        return queue
    }

    public func currentPlaybackQueue() async throws -> PlaybackQueue {
        if loaded { return queue }
        return try await playbackQueue()
    }

    public func queueMetadata() async throws -> QueueMetadataSnapshot {
        // Pair metadata with the last published queue, never silently advance its revision here.
        let origin = session.origin
        return QueueMetadataSnapshot(queue: queue, episodes: rows.map { $0.libraryEpisode(origin: origin) })
    }

    private func streamRelayURL(episodeID: Int, origin: URL) -> URL? {
        var components = URLComponents(url: origin.appendingPathComponent("api/episodes/\(episodeID)/audio"), resolvingAgainstBaseURL: false)
        components?.queryItems = [URLQueryItem(name: "stream", value: "1")]
        return components?.url
    }

    private struct EpisodeDetailResponse: Decodable {
        struct State: Decodable { let play_position_seconds: Double? }
        struct Media: Decodable { let kind: String; let source_url: String?; let youtube_video_id: String? }
        let episode: CloudEpisode
        let state: State?
        let media: Media
    }

    private func fetchEpisodeRow(_ episodeID: Int) async throws -> CloudEpisode {
        let detail = try JSONDecoder().decode(EpisodeDetailResponse.self,
            from: await request("/api/episodes/\(episodeID)?include_related=false"))
        guard detail.episode.id == episodeID else { throw CloudAccountError.invalidResponse }
        return detail.episode
    }

    private func sourceFromSession(_ saved: PersistedCloudPlaybackSession) async throws -> PlaybackSource {
        if saved.mediaKind == "youtube" || saved.youtubeVideoID != nil {
            let videoID = saved.youtubeVideoID.flatMap { YouTubeMedia.validVideoID($0) ? $0 : nil }
                ?? YouTubeMedia.videoID(fromStored: saved.enclosureURL ?? saved.episodeURL)
            guard let videoID, let watchURL = URL(string: YouTubeMedia.watchPrefix + videoID) else {
                throw PlaybackSourceError.embeddedYouTube
            }
            return PlaybackSource(
                episodeID: saved.episodeID,
                title: saved.title,
                podcastTitle: saved.podcastTitle,
                url: watchURL,
                position: saved.positionSeconds,
                youtubeVideoID: videoID,
                artworkURL: (saved.episodeImageURL ?? saved.podcastImageURL).flatMap(URL.init(string:)),
                duration: saved.durationSeconds
            )
        }
        let cookies = try await session.mediaCookies(identity: identity)
        let origin = session.origin
        let directURL = origin.appendingPathComponent("api/episodes/\(saved.episodeID)/audio")
        let relayURL = streamRelayURL(episodeID: saved.episodeID, origin: origin)
        let prefersRelay = (saved.enclosureURL ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased().hasPrefix("http://")
        let primaryURL = (prefersRelay ? relayURL : nil) ?? directURL
        let fallbackURL = primaryURL == relayURL ? nil : relayURL
        return PlaybackSource(
            episodeID: saved.episodeID,
            title: saved.title,
            podcastTitle: saved.podcastTitle,
            url: primaryURL,
            position: saved.positionSeconds,
            remoteFallback: fallbackURL,
            artworkURL: (saved.episodeImageURL ?? saved.podcastImageURL).flatMap(URL.init(string:)),
            duration: saved.durationSeconds,
            httpCookies: cookies
        )
    }

    private func loadSourceAndEpisode(episodeID: Int, persistActive: Bool = false) async throws -> (PlaybackSource, CloudEpisode) {
        await flushPendingCheckpoints()
        let key = try? await resolveAccountKey()
        let pendingLocal = key.flatMap { session.stateStore.load(accountKey: $0).pendingCheckpoint(for: episodeID) }
        let detail = try JSONDecoder().decode(EpisodeDetailResponse.self,
            from: await request("/api/episodes/\(episodeID)?include_related=false"))
        let serverEpisode = detail.episode
        guard serverEpisode.id == episodeID else { throw CloudAccountError.invalidResponse }
        let serverPosition = max(0, detail.state?.play_position_seconds ?? 0)
        let savedPosition = pendingLocal?.positionSeconds ?? serverPosition
        let episode = serverEpisode.withPosition(savedPosition)
        activeEpisode = episode
        let resolvedVideoID: String?
        if detail.media.kind == "youtube" {
            resolvedVideoID = detail.media.youtube_video_id.flatMap { YouTubeMedia.validVideoID($0) ? $0 : nil }
                ?? YouTubeMedia.videoID(fromStored: detail.media.source_url ?? episode.enclosure_url ?? episode.episode_url)
            guard let videoID = resolvedVideoID, let watchURL = URL(string: YouTubeMedia.watchPrefix + videoID) else {
                throw PlaybackSourceError.embeddedYouTube
            }
            if persistActive, let key, await session.isCurrentIdentity(identity) {
                var stored = session.stateStore.load(accountKey: key)
                stored.activeSession = episode.persistedSession(
                    positionSeconds: savedPosition,
                    updatedAt: Date().timeIntervalSince1970,
                    synced: pendingLocal == nil,
                    mediaKind: "youtube",
                    youtubeVideoID: videoID
                )
                session.stateStore.save(stored, accountKey: key)
            }
            let source = PlaybackSource(episodeID: episodeID, title: episode.resolvedTitle, podcastTitle: episode.resolvedPodcastTitle,
                url: watchURL, position: savedPosition, youtubeVideoID: videoID,
                artworkURL: episode.cover.flatMap(URL.init(string:)), duration: episode.duration_seconds)
            return (source, episode)
        }
        guard detail.media.kind == "audio" else { throw PlaybackSourceError.embeddedYouTube }
        if persistActive, let key, await session.isCurrentIdentity(identity) {
            var stored = session.stateStore.load(accountKey: key)
            stored.activeSession = episode.persistedSession(
                positionSeconds: savedPosition,
                updatedAt: Date().timeIntervalSince1970,
                synced: pendingLocal == nil,
                mediaKind: "audio",
                youtubeVideoID: nil
            )
            session.stateStore.save(stored, accountKey: key)
        }
        let cookies = try await session.mediaCookies(identity: identity)
        let origin = session.origin
        let directURL = origin.appendingPathComponent("api/episodes/\(episodeID)/audio")
        let relayURL = streamRelayURL(episodeID: episodeID, origin: origin)
        // Publishers using plain http:// are rejected by iOS ATS on 307 redirect; relay over HTTPS first.
        let prefersRelay = (episode.enclosure_url ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased().hasPrefix("http://")
        let primaryURL = (prefersRelay ? relayURL : nil) ?? directURL
        let fallbackURL = primaryURL == relayURL ? nil : relayURL
        let source = PlaybackSource(episodeID: episodeID, title: episode.resolvedTitle, podcastTitle: episode.resolvedPodcastTitle,
            url: primaryURL, position: savedPosition, remoteFallback: fallbackURL,
            artworkURL: episode.cover.flatMap(URL.init(string:)),
            duration: episode.duration_seconds, httpCookies: cookies)
        return (source, episode)
    }

    public func playbackSource(episodeID: Int) async throws -> PlaybackSource {
        try await loadSourceAndEpisode(episodeID: episodeID, persistActive: false).0
    }

    public func selectQueueEpisode(_ id: Int) async throws -> PlaybackSource {
        try await acquireLock(); defer { releaseLock() }
        let (source, episode) = try await loadSourceAndEpisode(episodeID: id, persistActive: true)
        try await state(id, ["queued": true, "queue_action": "next"])
        if !loaded {
            _ = try await refreshInternal()
        }
        var updated = rows.filter { $0.id != id }
        updated.insert(episode, at: 0)
        applyRows(updated, current: id)
        return source
    }

    public func stepQueue(forward: Bool, expectedCurrent: Int?) async throws -> PlaybackSource? {
        try await acquireLock(); defer { releaseLock() }
        if let expectedCurrent, loaded, queue.currentEpisodeID != expectedCurrent { return nil }
        if !loaded {
            _ = try await refresh()
            if let expectedCurrent, queue.currentEpisodeID != expectedCurrent { return nil }
        }
        guard let current = queue.currentEpisodeID, let index = queue.episodeIDs.firstIndex(of: current) else { return nil }
        let next = index + (forward ? 1 : -1)
        guard queue.episodeIDs.indices.contains(next) else { return nil }
        let id = queue.episodeIDs[next]
        let (source, episode) = try await loadSourceAndEpisode(episodeID: id, persistActive: true)
        if let rowIndex = rows.firstIndex(where: { $0.id == id }) {
            rows[rowIndex] = episode
        }
        queue = PlaybackQueue(episodeIDs: queue.episodeIDs, currentEpisodeID: id, revision: queue.revision + 1)
        return source
    }

    public func enqueue(_ id: Int, next: Bool) async throws -> PlaybackQueue {
        try await acquireLock(); defer { releaseLock() }
        if !loaded { _ = try await refresh() }
        if next, let current = queue.currentEpisodeID {
            if current == id { return queue }
            if let curIndex = queue.episodeIDs.firstIndex(of: current),
               curIndex + 1 < queue.episodeIDs.count,
               queue.episodeIDs[curIndex + 1] == id {
                return queue
            }
            guard queue.episodeIDs.contains(current) else { throw LibraryStateError.staleRevision }
            let existingRow = rows.first(where: { $0.id == id }) ?? (activeEpisode?.id == id ? activeEpisode : nil)
            if let existingRow {
                try await state(id, ["queued": true, "queue_action": "next", "queue_after_episode_id": current])
                var updated = rows.filter { $0.id != id }
                let anchorIndex = updated.firstIndex(where: { $0.id == current }) ?? 0
                updated.insert(existingRow, at: anchorIndex + 1)
                applyRows(updated, current: current)
                return queue
            }
            try await state(id, ["queued": true, "queue_action": "next", "queue_after_episode_id": current])
            do {
                let fetched = try await fetchEpisodeRow(id)
                var updated = rows.filter { $0.id != id }
                let anchorIndex = updated.firstIndex(where: { $0.id == current }) ?? 0
                updated.insert(fetched, at: anchorIndex + 1)
                applyRows(updated, current: current)
            } catch {
                _ = try await refresh()
            }
            return queue
        }

        if next, queue.episodeIDs.first == id { return queue }
        if !next, queue.episodeIDs.last == id { return queue }
        let existingRow = rows.first(where: { $0.id == id }) ?? (activeEpisode?.id == id ? activeEpisode : nil)
        try await state(id, ["queued": true, "queue_action": next ? "next" : "end"])
        if let existingRow {
            var updated = rows.filter { $0.id != id }
            if next { updated.insert(existingRow, at: 0) }
            else { updated.append(existingRow) }
            applyRows(updated, current: queue.currentEpisodeID)
            return queue
        }
        do {
            let fetched = try await fetchEpisodeRow(id)
            var updated = rows.filter { $0.id != id }
            if next { updated.insert(fetched, at: 0) }
            else { updated.append(fetched) }
            applyRows(updated, current: queue.currentEpisodeID)
        } catch {
            _ = try await refresh()
        }
        return queue
    }

    public func reorderQueue(_ upcoming: [Int], expectedRevision: Int) async throws -> PlaybackQueue {
        try await acquireLock(expectedRevision); defer { releaseLock() }
        if !loaded {
            _ = try await refresh()
            guard expectedRevision == queue.revision else { throw LibraryStateError.staleRevision }
        }
        guard Set(upcoming) == Set(queue.episodeIDs.filter { $0 != queue.currentEpisodeID }),
              Set(upcoming).count == upcoming.count else { throw LibraryStateError.staleRevision }
        let desired = (queue.currentEpisodeID.map { [$0] } ?? []) + upcoming
        if desired == queue.episodeIDs { return queue }

        let chains = Self.reorderChains(existing: queue.episodeIDs, desired: desired)
        do {
            try await performBounded(chains) { [self] chain in
                for step in chain {
                    var body: [String: Any] = ["queued": true, "queue_action": "next"]
                    if let after = step.afterEpisodeID { body["queue_after_episode_id"] = after }
                    try await self.state(step.episodeID, body)
                }
            }
        } catch {
            loaded = false
            lastRefreshedAt = nil
            _ = try? await refresh()
            throw error
        }

        let rowByID = Dictionary(uniqueKeysWithValues: rows.map { ($0.id, $0) })
        let reorderedRows = desired.compactMap { rowByID[$0] }
        guard reorderedRows.count == desired.count else {
            _ = try await refresh()
            return queue
        }
        applyRows(reorderedRows, current: queue.currentEpisodeID)
        return queue
    }

    public func removeQueuedEpisode(_ id: Int, expectedRevision: Int?) async throws -> PlaybackQueue {
        try await acquireLock(expectedRevision); defer { releaseLock() }
        if !loaded {
            _ = try await refresh()
            if let expectedRevision, expectedRevision != queue.revision {
                throw LibraryStateError.staleRevision
            }
        }
        try await state(id, ["queued": false])
        if activeEpisode?.id == id { activeEpisode = nil }
        let nextCurrent = queue.currentEpisodeID == id ? nil : queue.currentEpisodeID
        applyRows(rows.filter { $0.id != id }, current: nextCurrent)
        if let key = try? await resolveAccountKey(), await session.isCurrentIdentity(identity) {
            var stored = session.stateStore.load(accountKey: key)
            if stored.activeSession?.episodeID == id {
                stored.activeSession = nil
                session.stateStore.save(stored, accountKey: key)
            }
        }
        return queue
    }

    public func clearUpcomingQueue(expectedRevision: Int) async throws -> PlaybackQueue {
        try await acquireLock(expectedRevision); defer { releaseLock() }
        if !loaded {
            _ = try await refresh()
            guard expectedRevision == queue.revision else { throw LibraryStateError.staleRevision }
        }
        let upcomingIDs = queue.episodeIDs.filter { $0 != queue.currentEpisodeID }
        guard !upcomingIDs.isEmpty else { return queue }
        do {
            try await performBounded(upcomingIDs) { [self] id in
                try await self.state(id, ["queued": false])
            }
        } catch {
            loaded = false
            lastRefreshedAt = nil
            _ = try? await refresh()
            throw error
        }
        applyRows(rows.filter { $0.id == queue.currentEpisodeID }, current: queue.currentEpisodeID)
        return queue
    }

    public func savePlayback(episodeID: Int, position: Double, updatedAt: Double, duration: Double?) async throws {
        guard episodeID > 0, position.isFinite, position >= 0 else { throw CloudAccountError.invalidRequest }
        let key = try await resolveAccountKey()
        let cleanTime = updatedAt.isFinite ? updatedAt : Date().timeIntervalSince1970
        var stored = session.stateStore.load(accountKey: key)
        if stored.activeSession == nil || stored.activeSession?.episodeID != episodeID {
            let knownEpisode = (activeEpisode?.id == episodeID ? activeEpisode : nil)
                ?? rows.first(where: { $0.id == episodeID })
            if let knownEpisode {
                stored.activeSession = knownEpisode.persistedSession(
                    positionSeconds: position,
                    updatedAt: cleanTime,
                    synced: false,
                    durationOverride: duration
                )
            } else {
                stored.activeSession = PersistedCloudPlaybackSession(
                    episodeID: episodeID,
                    title: "Episode \(episodeID)",
                    podcastTitle: "",
                    positionSeconds: position,
                    durationSeconds: duration,
                    updatedAt: cleanTime,
                    synced: false
                )
            }
        }
        stored.upsertCheckpoint(
            episodeID: episodeID,
            positionSeconds: position,
            updatedAt: cleanTime,
            durationSeconds: duration
        )
        // Stage in memory first and coalesce into a single atomic disk write:
        // - If the online PUT succeeds immediately, `acknowledgeCheckpoint` writes `synced: true` once.
        // - If the PUT fails, cancels, or exits early, `defer { flushDirty() }` persists the unsynced journal once.
        session.stateStore.stageInMemory(stored, accountKey: key)
        defer { session.stateStore.flushDirty() }
        if activeEpisode?.id == episodeID {
            activeEpisode = activeEpisode?.withPosition(position, duration: duration)
        }
        if let rowIdx = rows.firstIndex(where: { $0.id == episodeID }) {
            rows[rowIdx] = rows[rowIdx].withPosition(position, duration: duration)
        }
        try await flushPendingCheckpointsInternal(rethrowPermanent: true)
    }

    public func flushPendingCheckpoints() async {
        try? await flushPendingCheckpointsInternal(rethrowPermanent: false)
    }

    private func flushPendingCheckpointsInternal(rethrowPermanent: Bool) async throws {
        if flushingCheckpoints {
            await withCheckedContinuation { flushWaiters.append($0) }
        }
        guard !Task.isCancelled, let key = try? await resolveAccountKey() else { return }
        if session.stateStore.load(accountKey: key).pendingCheckpoints.isEmpty {
            return
        }
        flushingCheckpoints = true
        defer {
            flushingCheckpoints = false
            let waiters = flushWaiters
            flushWaiters.removeAll()
            for waiter in waiters { waiter.resume() }
        }

        for _ in 0..<2 {
            guard !Task.isCancelled, await session.isCurrentIdentity(identity) else { return }
            let snapshot = session.stateStore.load(accountKey: key).pendingCheckpoints
            if snapshot.isEmpty { return }
            for item in snapshot {
                try Task.checkCancellation()
                guard await session.isCurrentIdentity(identity) else { return }
                do {
                    try await state(item.episodeID, ["play_position_seconds": item.positionSeconds, "played": true])
                    guard await session.isCurrentIdentity(identity) else { return }
                    var latest = session.stateStore.load(accountKey: key)
                    latest.acknowledgeCheckpoint(episodeID: item.episodeID, sentUpdatedAt: item.updatedAt)
                    session.stateStore.save(latest, accountKey: key)
                } catch {
                    guard await session.isCurrentIdentity(identity) else { return }
                    if CloudCheckpointFailureClassifier.isRetriableOrBenign(error) {
                        // Keep unsent checkpoints in the persistent journal for silent retry on next tick, refresh, or foreground.
                        return
                    }
                    var latest = session.stateStore.load(accountKey: key)
                    latest.dropCheckpoint(episodeID: item.episodeID)
                    session.stateStore.save(latest, accountKey: key)
                    if rethrowPermanent {
                        throw error
                    }
                }
            }
        }
    }

    public func saveQueueAsList(name: String, expectedRevision: Int) async throws -> SavedEpisodeList {
        try await acquireLock(expectedRevision); defer { releaseLock() }
        if !loaded {
            _ = try await refresh()
            guard expectedRevision == queue.revision else { throw LibraryStateError.staleRevision }
        }
        struct List: Decodable { let id: Int; let name: String }
        let created = try JSONDecoder().decode(List.self, from: await request("/api/lists", body: ["name": name, "kind": "episodes"], method: "POST"))
        let ids = queue.episodeIDs
        try await performBounded(ids) { [self] id in
            try await self.state(id, ["list_name": name])
        }
        return SavedEpisodeList(id: created.id, name: created.name, episodeIDs: ids)
    }

    public func clipPlaybackSource(clipID: String) async throws -> PlaybackSource {
        guard clipID.range(of: #"^[A-Za-z0-9_-]{1,64}$"#, options: .regularExpression) != nil else {
            throw CloudAccountError.invalidRequest
        }
        struct ClipDetail: Decodable {
            let id: String
            let episode_id: Int
            let title: String?
            let episode_title: String?
            let podcast_title: String?
            let episode_image_url: String?
            let podcast_image_url: String?
            let duration_seconds: Double?
        }
        let detail = try JSONDecoder().decode(ClipDetail.self, from: await request("/api/clips/\(clipID)"))
        guard detail.id == clipID else { throw CloudAccountError.invalidResponse }
        let cookies = try await session.mediaCookies(identity: identity)
        let origin = session.origin
        return PlaybackSource(episodeID: detail.episode_id, title: detail.title ?? detail.episode_title ?? "Clip",
            podcastTitle: detail.podcast_title ?? "",
            url: origin.appendingPathComponent("api/clips/\(clipID)/audio"),
            position: 0, artworkURL: (detail.episode_image_url ?? detail.podcast_image_url).flatMap(URL.init(string:)),
            duration: detail.duration_seconds, httpCookies: cookies)
    }

    /// Computes minimal moved-item anchor chains via Longest Increasing Subsequence (LIS).
    /// Stationary anchors commute on the server, so independent chains safely execute concurrently.
    private static func reorderChains(existing: [Int], desired: [Int]) -> [[ReorderStep]] {
        guard existing.count == desired.count, existing != desired else { return [] }
        let indexByID = Dictionary(uniqueKeysWithValues: existing.enumerated().map { ($1, $0) })
        var ranks: [Int] = []
        ranks.reserveCapacity(desired.count)
        for id in desired {
            guard let rank = indexByID[id] else { return [] }
            ranks.append(rank)
        }

        var tails: [Int] = []
        var predecessors = Array(repeating: -1, count: desired.count)
        for idx in 0..<desired.count {
            let rank = ranks[idx]
            var lo = 0
            var hi = tails.count
            while lo < hi {
                let mid = (lo + hi) / 2
                if ranks[tails[mid]] < rank { lo = mid + 1 }
                else { hi = mid }
            }
            if lo > 0 { predecessors[idx] = tails[lo - 1] }
            if lo == tails.count { tails.append(idx) }
            else { tails[lo] = idx }
        }

        var stationary = Set<Int>()
        var cursor = tails.last ?? -1
        while cursor >= 0 {
            stationary.insert(desired[cursor])
            cursor = predecessors[cursor]
        }

        var chains: [[ReorderStep]] = []
        var currentChain: [ReorderStep] = []
        for idx in 0..<desired.count {
            let id = desired[idx]
            if stationary.contains(id) {
                if !currentChain.isEmpty {
                    chains.append(currentChain)
                    currentChain = []
                }
            } else {
                let after = idx == 0 ? nil : desired[idx - 1]
                currentChain.append(ReorderStep(episodeID: id, afterEpisodeID: after))
            }
        }
        if !currentChain.isEmpty { chains.append(currentChain) }
        return chains
    }
}

private enum CloudTimestampNormalizer {
    private static let lock = NSLock()
    private static let fractional: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        return formatter
    }()
    private static let standard: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        return formatter
    }()

    static func normalize(_ raw: String?) -> String? {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        let candidate: String = if trimmed.range(of: #"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$"#, options: .regularExpression) != nil {
            trimmed.replacingOccurrences(of: " ", with: "T") + "Z"
        } else if trimmed.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil {
            trimmed + "T00:00:00Z"
        } else {
            trimmed
        }
        lock.lock()
        defer { lock.unlock() }
        if let date = fractional.date(from: candidate) {
            return fractional.string(from: date)
        }
        if let date = standard.date(from: candidate) {
            return fractional.string(from: date)
        }
        return nil
    }
}

private func normalizeCloudISOTimestamp(_ raw: String?) -> String? {
    CloudTimestampNormalizer.normalize(raw)
}

private struct CloudEpisode: Decodable {
    private static let maxRetainedDescriptionChars = 400

    let id: Int
    let title: String?
    let podcast_title: String?
    let podcast_id: Int?
    let episode_image_url: String?
    let podcast_image_url: String?
    let duration_seconds: Double?
    let play_position_seconds: Double?
    let published_at: String?
    let description: String?
    let audio_origin: String?
    let enclosure_url: String?
    let episode_url: String?
    let starred: Int?
    let completed: Int?
    let is_read: Int?
    let workspace_ready: Bool?

    private enum CodingKeys: String, CodingKey {
        case id, title, podcast_title, podcast_id, episode_image_url, podcast_image_url
        case duration_seconds, play_position_seconds, published_at, description
        case audio_origin, enclosure_url, episode_url, starred, completed, is_read, workspace_ready
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let rawDesc = try c.decodeIfPresent(String.self, forKey: .description)
        let rawPublished = try c.decodeIfPresent(String.self, forKey: .published_at)
        self.init(
            id: try c.decode(Int.self, forKey: .id),
            title: try c.decodeIfPresent(String.self, forKey: .title),
            podcast_title: try c.decodeIfPresent(String.self, forKey: .podcast_title),
            podcast_id: try c.decodeIfPresent(Int.self, forKey: .podcast_id),
            episode_image_url: try c.decodeIfPresent(String.self, forKey: .episode_image_url),
            podcast_image_url: try c.decodeIfPresent(String.self, forKey: .podcast_image_url),
            duration_seconds: try c.decodeIfPresent(Double.self, forKey: .duration_seconds),
            play_position_seconds: try c.decodeIfPresent(Double.self, forKey: .play_position_seconds),
            published_at: normalizeCloudISOTimestamp(rawPublished),
            description: rawDesc.map { $0.count > Self.maxRetainedDescriptionChars ? String($0.prefix(Self.maxRetainedDescriptionChars)) : $0 },
            audio_origin: try c.decodeIfPresent(String.self, forKey: .audio_origin),
            enclosure_url: try c.decodeIfPresent(String.self, forKey: .enclosure_url),
            episode_url: try c.decodeIfPresent(String.self, forKey: .episode_url),
            starred: try c.decodeIfPresent(Int.self, forKey: .starred),
            completed: try c.decodeIfPresent(Int.self, forKey: .completed),
            is_read: try c.decodeIfPresent(Int.self, forKey: .is_read),
            workspace_ready: try c.decodeIfPresent(Bool.self, forKey: .workspace_ready)
        )
    }

    init(
        id: Int,
        title: String?,
        podcast_title: String?,
        podcast_id: Int?,
        episode_image_url: String?,
        podcast_image_url: String?,
        duration_seconds: Double?,
        play_position_seconds: Double?,
        published_at: String?,
        description: String?,
        audio_origin: String?,
        enclosure_url: String?,
        episode_url: String?,
        starred: Int?,
        completed: Int?,
        is_read: Int?,
        workspace_ready: Bool?
    ) {
        self.id = id
        self.title = title
        self.podcast_title = podcast_title
        self.podcast_id = podcast_id
        self.episode_image_url = episode_image_url
        self.podcast_image_url = podcast_image_url
        self.duration_seconds = duration_seconds
        self.play_position_seconds = play_position_seconds
        self.published_at = published_at
        self.description = description.map { $0.count > Self.maxRetainedDescriptionChars ? String($0.prefix(Self.maxRetainedDescriptionChars)) : $0 }
        self.audio_origin = audio_origin
        self.enclosure_url = enclosure_url
        self.episode_url = episode_url
        self.starred = starred
        self.completed = completed
        self.is_read = is_read
        self.workspace_ready = workspace_ready
    }

    init(persisted: PersistedCloudPlaybackSession) {
        let watchURL = persisted.youtubeVideoID.map { YouTubeMedia.watchPrefix + $0 }
        self.init(
            id: persisted.episodeID,
            title: persisted.title,
            podcast_title: persisted.podcastTitle,
            podcast_id: persisted.podcastID,
            episode_image_url: persisted.episodeImageURL,
            podcast_image_url: persisted.podcastImageURL,
            duration_seconds: persisted.durationSeconds,
            play_position_seconds: persisted.positionSeconds,
            published_at: persisted.publishedAt,
            description: nil,
            audio_origin: "rss",
            enclosure_url: persisted.enclosureURL ?? watchURL,
            episode_url: persisted.episodeURL,
            starred: persisted.starred ? 1 : 0,
            completed: persisted.completed ? 1 : 0,
            is_read: persisted.isRead ? 1 : 0,
            workspace_ready: persisted.workspaceReady
        )
    }

    func withPosition(_ position: Double, duration: Double? = nil) -> CloudEpisode {
        CloudEpisode(
            id: id,
            title: title,
            podcast_title: podcast_title,
            podcast_id: podcast_id,
            episode_image_url: episode_image_url,
            podcast_image_url: podcast_image_url,
            duration_seconds: duration.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } ?? duration_seconds,
            play_position_seconds: position,
            published_at: published_at,
            description: description,
            audio_origin: audio_origin,
            enclosure_url: enclosure_url,
            episode_url: episode_url,
            starred: starred,
            completed: completed,
            is_read: is_read,
            workspace_ready: workspace_ready
        )
    }

    func persistedSession(
        positionSeconds: Double,
        updatedAt: Double,
        synced: Bool,
        mediaKind: String? = nil,
        youtubeVideoID: String? = nil,
        durationOverride: Double? = nil
    ) -> PersistedCloudPlaybackSession {
        let inferredYouTube = youtubeVideoID ?? YouTubeMedia.videoID(fromStored: enclosure_url ?? episode_url)
        let resolvedKind = mediaKind ?? (inferredYouTube != nil ? "youtube" : "audio")
        return PersistedCloudPlaybackSession(
            episodeID: id,
            title: resolvedTitle,
            podcastTitle: resolvedPodcastTitle,
            podcastID: max(1, podcast_id ?? 1),
            episodeImageURL: episode_image_url,
            podcastImageURL: podcast_image_url,
            enclosureURL: enclosure_url,
            episodeURL: episode_url,
            youtubeVideoID: inferredYouTube,
            mediaKind: resolvedKind,
            positionSeconds: positionSeconds,
            durationSeconds: durationOverride.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } ?? duration_seconds,
            publishedAt: normalizeCloudISOTimestamp(published_at),
            starred: starred == 1,
            completed: completed == 1,
            isRead: is_read == 1,
            workspaceReady: workspace_ready ?? false,
            updatedAt: updatedAt,
            synced: synced
        )
    }

    var resolvedTitle: String {
        let trimmed = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? "Episode \(id)" : trimmed
    }
    var resolvedPodcastTitle: String { podcast_title ?? "" }
    var cover: String? { episode_image_url ?? podcast_image_url }
    func libraryEpisode(origin: URL) -> LibraryEpisode {
        let youtubeID = YouTubeMedia.videoID(fromStored: enclosure_url ?? episode_url)
        let mediaURL = youtubeID.map { YouTubeMedia.watchPrefix + $0 }
            ?? origin.appendingPathComponent("api/episodes/\(id)/audio").absoluteString
        let validDuration = if let d = duration_seconds, d.isFinite, d > 0 { d } else { nil as Double? }
        let validPosition = if let p = play_position_seconds, p.isFinite, p >= 0 { p } else { 0.0 }
        let validPodcastID = max(1, podcast_id ?? 1)
        return LibraryEpisode(id: id, title: resolvedTitle, podcastTitle: resolvedPodcastTitle, artworkUrl: episode_image_url,
            podcastArtworkUrl: podcast_image_url, durationSeconds: validDuration, positionSeconds: validPosition,
            remoteAudioUrl: mediaURL, hasLocalAudio: false, audioOrigin: "rss", podcastID: validPodcastID,
            publishedAt: normalizeCloudISOTimestamp(published_at), description: description, lastPlayedAt: nil,
            userState: LibraryUserState(episodeID: id, starred: starred == 1, completed: completed == 1,
                isRead: is_read == 1, inLibrary: true, inInbox: false, revision: 0), workspaceReady: workspace_ready ?? false)
    }
}
