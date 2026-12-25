import Foundation

/// Read-side projections of desktop `discovery/query_store.py`, `snapshot_store.py`, `collection_store.py`
/// and `language_store.py`. Reads never touch the network or a model.
extension LibraryDatabase {
    struct DiscoverySnapshotRow {
        let id: Int, provider: String, storefront: String, fetchedAt: String, expiresAt: String?, itemCount: Int, failureCount: Int
    }

    static let discoveryEpisodeColumns = """
        e.id,e.podcast_id,e.title,COALESCE(e.published_at,''),e.description,e.duration,p.title,p.artwork_url,e.artwork_url,
        CASE WHEN EXISTS(SELECT 1 FROM transcript_assets s WHERE s.episode_id=e.id) THEN 'SEARCHABLE' ELSE 'CATALOGED' END
        """

    static func discoveryEpisode(_ row: [String?], sourceProvider: String?) throws -> DiscoveryEpisode {
        guard let id = row[0].flatMap(Int.init), let podcastID = row[1].flatMap(Int.init), let title = row[2],
              let published = row[3], let podcastTitle = row[6], let status = row[9] else { throw LibraryDatabaseError.invalidInput }
        return DiscoveryEpisode(id: id, podcast_id: podcastID, title: title, published_at: published, description: row[4],
            duration_seconds: row[5].flatMap(Double.init), podcast_title: podcastTitle, podcast_image_url: row[7],
            episode_image_url: row[8], category: nil, podcast_rank: nil, processing_status: status,
            source_storefront: nil, source_rank: nil, source_provider: sourceProvider, source_score: nil)
    }

    static func placeholders(_ count: Int) -> String { Array(repeating: "?", count: count).joined(separator: ",") }

    static func categories(_ value: String?) -> [String] {
        guard let data = value?.data(using: .utf8), let decoded = try? JSONSerialization.jsonObject(with: data) as? [Any] else { return [] }
        return decoded.compactMap { item in
            let text = String(describing: item).trimmingCharacters(in: .whitespacesAndNewlines)
            return text.isEmpty ? nil : text
        }
    }

    // MARK: Snapshots and mixing

    func currentDiscoverySnapshots(storefront: String?) throws -> [DiscoverySnapshotRow] {
        var clauses = ["s.kind='POPULAR_PODCASTS'", "s.status='SUCCEEDED'"]
        var values: [String?] = []
        if let storefront { clauses.append("s.storefront=?"); values.append(storefront.lowercased()) }
        return try query("""
            SELECT s.id,s.provider,s.storefront,s.fetched_at,s.expires_at,s.item_count,s.failure_count FROM discovery_snapshots s
            WHERE \(clauses.joined(separator: " AND ")) AND NOT EXISTS(
                SELECT 1 FROM discovery_snapshots n WHERE n.kind=s.kind AND n.provider=s.provider AND n.storefront=s.storefront
                  AND n.status='SUCCEEDED' AND (n.fetched_at>s.fetched_at OR (n.fetched_at=s.fetched_at AND n.id>s.id)))
            ORDER BY s.storefront,s.provider
            """, values).map { row in
            guard let id = row[0].flatMap(Int.init), let provider = row[1], let storefront = row[2], let fetched = row[3],
                  let items = row[5].flatMap(Int.init), let failures = row[6].flatMap(Int.init) else { throw LibraryDatabaseError.invalidInput }
            return DiscoverySnapshotRow(id: id, provider: provider, storefront: storefront, fetchedAt: fetched, expiresAt: row[4],
                                        itemCount: items, failureCount: failures)
        }
    }

    /// Interleave providers within a storefront, then apply storefront quotas; each podcast appears once.
    func mixedRankings(snapshots: [DiscoverySnapshotRow], limit: Int, category: String? = nil) throws -> [RankedPodcastFact] {
        guard !snapshots.isEmpty, limit > 0 else { return [] }
        let rows = try query("""
            SELECT r.podcast_id,r.position,r.categories_json,r.provider_score,s.provider,s.storefront
            FROM discovery_podcast_rankings r JOIN discovery_snapshots s ON s.id=r.snapshot_id
            JOIN public_corpus_podcasts m ON m.podcast_id=r.podcast_id
            WHERE r.snapshot_id IN (\(Self.placeholders(snapshots.count)))
            ORDER BY s.storefront,s.provider,r.position
            """, snapshots.map { String($0.id) })
        let wanted = category?.lowercased()
        var sources: [String: [String: [RankedPodcastFact]]] = [:]
        for row in rows {
            guard let podcastID = row[0].flatMap(Int.init), let position = row[1].flatMap(Int.init),
                  let provider = row[4], let storefront = row[5] else { throw LibraryDatabaseError.invalidInput }
            let categories = Self.categories(row[2])
            if let wanted, !categories.contains(where: { $0.lowercased() == wanted }) { continue }
            sources[storefront, default: [:]][provider, default: []].append(RankedPodcastFact(podcastID: podcastID, provider: provider,
                storefront: storefront, sourcePosition: position, categories: categories, providerScore: row[3].flatMap(Double.init)))
        }
        var queues: [String: [RankedPodcastFact]] = [:]
        for storefront in sources.keys.sorted() {
            var providers = sources[storefront]!.keys.sorted().map { sources[storefront]![$0]! }
            var merged: [RankedPodcastFact] = []
            while providers.contains(where: { !$0.isEmpty }) {
                for index in providers.indices where !providers[index].isEmpty { merged.append(providers[index].removeFirst()) }
            }
            queues[storefront] = merged
        }
        var selected: [RankedPodcastFact] = []
        var seen = Set<Int>()
        let order = DiscoveryMix.ordered(Array(queues.keys))
        while queues.values.contains(where: { !$0.isEmpty }) && selected.count < limit {
            var progressed = false
            for storefront in order {
                var accepted = 0
                while !(queues[storefront] ?? []).isEmpty && accepted < DiscoveryMix.weight(storefront) {
                    let ranking = queues[storefront]!.removeFirst()
                    progressed = true
                    guard seen.insert(ranking.podcastID).inserted else { continue }
                    selected.append(ranking); accepted += 1
                    if selected.count == limit { break }
                }
                if selected.count == limit { break }
            }
            if !progressed { break }
        }
        return selected
    }

    // MARK: Projections

    func popularDiscoveryPodcasts(rankings: [RankedPodcastFact]) throws -> [DiscoveryPodcast] {
        guard !rankings.isEmpty else { return [] }
        let rows = try query("""
            SELECT p.id,p.title,p.author,p.artwork_url,p.feed_url,COUNT(e.id),MAX(e.published_at) FROM podcasts p
            JOIN public_corpus_podcasts m ON m.podcast_id=p.id LEFT JOIN episodes e ON e.podcast_id=p.id
            WHERE p.id IN (\(Self.placeholders(rankings.count))) GROUP BY p.id
            """, rankings.map { String($0.podcastID) })
        let byID = Dictionary(uniqueKeysWithValues: rows.compactMap { row in row[0].flatMap(Int.init).map { ($0, row) } })
        var results: [DiscoveryPodcast] = []
        for (index, ranking) in rankings.enumerated() {
            guard let row = byID[ranking.podcastID], let title = row[1], let feed = row[4], let count = row[5].flatMap(Int.init) else { continue }
            results.append(DiscoveryPodcast(id: ranking.podcastID, title: title, author: row[2]?.isEmpty == false ? row[2] : nil,
                image_url: row[3]?.isEmpty == false ? row[3] : nil, feed_url: feed, episode_count: count, latest_published_at: row[6],
                category: ranking.categories.first, rank: index + 1, source_storefront: ranking.storefront,
                source_rank: ranking.sourcePosition, source_provider: ranking.provider, source_score: ranking.providerScore))
        }
        return results
    }

    func publicDiscoveryEpisodes(podcastIDs: [Int]) throws -> [DiscoveryEpisode] {
        guard !podcastIDs.isEmpty else { return [] }
        return try query("""
            SELECT \(Self.discoveryEpisodeColumns),m.discovery_source FROM episodes e JOIN podcasts p ON p.id=e.podcast_id
            JOIN public_corpus_episodes m ON m.episode_id=e.id
            WHERE e.published_at IS NOT NULL AND e.podcast_id IN (\(Self.placeholders(podcastIDs.count)))
            ORDER BY e.published_at DESC,e.id DESC
            """, podcastIDs.map(String.init)).map { try Self.discoveryEpisode($0, sourceProvider: $0[10]) }
    }

    /// Ranked podcasts' recent public episodes, round-robin by mixed chart order.
    func popularDiscoveryEpisodes(rankings: [RankedPodcastFact], limit: Int) throws -> [DiscoveryEpisode] {
        var groups: [Int: [DiscoveryEpisode]] = [:]
        let ranks = Dictionary(uniqueKeysWithValues: rankings.enumerated().map { ($0.element.podcastID, ($0.offset + 1, $0.element)) })
        for var episode in try publicDiscoveryEpisodes(podcastIDs: rankings.map(\.podcastID)) {
            guard let (rank, ranking) = ranks[episode.podcast_id] else { continue }
            episode.category = ranking.categories.first; episode.podcast_rank = rank
            episode.source_storefront = ranking.storefront; episode.source_rank = ranking.sourcePosition
            episode.source_provider = ranking.provider; episode.source_score = ranking.providerScore
            groups[episode.podcast_id, default: []].append(episode)
        }
        var ordered: [DiscoveryEpisode] = []
        while !groups.isEmpty && ordered.count < limit {
            for ranking in rankings {
                guard var group = groups[ranking.podcastID], !group.isEmpty else { continue }
                ordered.append(group.removeFirst())
                groups[ranking.podcastID] = group.isEmpty ? nil : group
                if ordered.count == limit { break }
            }
        }
        let videos = try youtubeDiscoveryEpisodes(limit: limit)
        guard !videos.isEmpty else { return ordered }
        var result: [DiscoveryEpisode] = [], audioIndex = 0, videoIndex = 0, seen = Set<Int>()
        while result.count < limit && (audioIndex < ordered.count || videoIndex < videos.count) {
            for _ in 0..<2 where audioIndex < ordered.count && result.count < limit {
                let item = ordered[audioIndex]; audioIndex += 1
                if seen.insert(item.id).inserted { result.append(item) }
            }
            if videoIndex < videos.count && result.count < limit {
                let item = videos[videoIndex]; videoIndex += 1
                if seen.insert(item.id).inserted { result.append(item) }
            }
        }
        return result
    }

    /// Episodes the user explicitly processed to a complete transcript with local audio. The Native search
    /// index is built lazily from the published transcript, so a transcript is what makes an episode searchable.
    func latestProcessedEpisodes(limit: Int) throws -> [DiscoveryEpisode] {
        let rows = try query("""
            SELECT \(Self.discoveryEpisodeColumns),
                COALESCE(CASE WHEN EXISTS(SELECT 1 FROM imported_audio i WHERE i.episode_id=e.id) THEN 'local_upload'
                              WHEN EXISTS(SELECT 1 FROM feed_import_episodes f WHERE f.episode_id=e.id) THEN 'rss' END,
                         m.discovery_source,'library')
            FROM episodes e JOIN podcasts p ON p.id=e.podcast_id JOIN transcript_assets t ON t.episode_id=e.id
            JOIN asr_tasks a ON a.id=t.task_id AND a.status='COMPLETED'
            LEFT JOIN public_corpus_episodes m ON m.episode_id=e.id
            WHERE EXISTS(SELECT 1 FROM transcript_segments s WHERE s.episode_id=e.id)
              AND (EXISTS(SELECT 1 FROM imported_audio i WHERE i.episode_id=e.id)
                   OR EXISTS(SELECT 1 FROM downloads d WHERE d.episode_id=e.id AND d.state='DOWNLOADED'))
            ORDER BY MAX(a.updated_at,t.created_at) DESC,e.id DESC
            """)
        var results: [DiscoveryEpisode] = []
        for row in rows where results.count < limit {
            // Desktop checks the audio file itself, not only its record.
            guard let id = row[0].flatMap(Int.init), (try? availableLocalAudio(episodeID: id)) != nil else { continue }
            results.append(try Self.discoveryEpisode(row, sourceProvider: row[10]))
        }
        return results
    }

    /// Explicit local listening signals (follows, stars, queue, play progress), independent of volume.
    func discoverySignals(rankings: [RankedPodcastFact]) throws -> (weights: [Int: Double], affinity: [String: Double], excluded: Set<Int>) {
        var weights: [Int: Double] = [:]
        for row in try query("""
            SELECT p.id,p.subscribed,COALESCE(s.starred,0) FROM podcasts p LEFT JOIN podcast_user_state s ON s.podcast_id=p.id
            WHERE p.subscribed=1 OR s.starred=1
            """) {
            guard let id = row[0].flatMap(Int.init) else { continue }
            weights[id] = (row[1] == "1" ? 4 : 0) + (row[2] == "1" ? 3 : 0)
        }
        for row in try query("""
            SELECT e.podcast_id,MAX(u.starred)*3,MAX(CASE WHEN q.episode_id IS NULL THEN 0 ELSE 1 END)*2,
                MIN(3,SUM(CASE WHEN COALESCE(b.position,0)>=60 OR u.completed=1 THEN 1 ELSE 0 END))
            FROM episode_user_state u JOIN episodes e ON e.id=u.episode_id
            LEFT JOIN playback b ON b.episode_id=e.id LEFT JOIN playback_queue q ON q.episode_id=e.id
            GROUP BY e.podcast_id
            """) {
            guard let id = row[0].flatMap(Int.init) else { continue }
            let added = [row[1], row[2], row[3]].compactMap { $0.flatMap(Double.init) }.reduce(0, +)
            weights[id] = min(12, (weights[id] ?? 0) + added)
        }
        let excluded = Set(try query("SELECT episode_id FROM episode_user_state WHERE completed=1 OR is_read=1").compactMap { $0[0].flatMap(Int.init) })
        var affinity: [String: Double] = [:]
        for item in rankings {
            for category in item.categories {
                affinity[category.lowercased(), default: 0] += (weights[item.podcastID] ?? 0) / Double(max(1, item.categories.count))
            }
        }
        return (weights, affinity, excluded)
    }

    func forYouEpisodes(rankings: [RankedPodcastFact], limit: Int, day: String) throws -> [DiscoveryEpisode] {
        let signals = try discoverySignals(rankings: rankings)
        var pool = try popularDiscoveryEpisodes(rankings: rankings, limit: 120)
        var known = Set(pool.map(\.id))
        let followed = signals.weights.filter { $0.value > 0 }.map(\.key).sorted()
        for episode in try publicDiscoveryEpisodes(podcastIDs: followed) where known.insert(episode.id).inserted { pool.append(episode) }
        return DiscoveryRecommendations.recommend(pool, affinity: signals.affinity, podcastWeights: signals.weights,
                                                  excluded: signals.excluded, limit: limit, day: day)
    }

    func discoveryMetadata(snapshots: [DiscoverySnapshotRow]) throws -> DiscoveryMetadata {
        let videoSnapshot = try youtubeDiscoverySnapshot()
        let snapshots = snapshots + (videoSnapshot.map { [$0] } ?? [])
        let counts = try query("""
            SELECT (SELECT COUNT(*) FROM public_corpus_podcasts),(SELECT COUNT(DISTINCT episode_id) FROM public_corpus_episodes)
            """).first
        let storefronts = DiscoveryMix.ordered(snapshots.map(\.storefront))
        let position = Dictionary(uniqueKeysWithValues: storefronts.enumerated().map { ($0.element, $0.offset) })
        let ordered = snapshots.sorted { (position[$0.storefront]!, $0.provider) < (position[$1.storefront]!, $1.provider) }
        let providers = Array(Set(snapshots.map(\.provider))).sorted()
        let multi = snapshots.count > 1
        return DiscoveryMetadata(
            provider: providers.count == 1 ? providers[0] : nil, storefront: storefronts.count == 1 ? storefronts[0] : nil,
            generated_at: snapshots.map(\.fetchedAt).max(),
            public_podcast_count: counts?[0].flatMap(Int.init) ?? 0, public_episode_count: counts?[1].flatMap(Int.init) ?? 0,
            ranking_basis: [
                "popular_podcasts": multi ? "weighted_provider_scope_interleave_v2" : "external_chart_rank_v1",
                "popular_episodes": videoSnapshot != nil ? "podcast_chart_2_youtube_search_1_interleave_v3" : multi ? "weighted_provider_scope_ranked_podcast_recent_episode_round_robin_v2"
                                          : "ranked_podcast_recent_episode_round_robin_v1",
                "for_you": "explicit_interest_diverse_daily_exploration_v3",
                "latest": "explicit_user_processed_complete_v3",
                "source_mix_policy": videoSnapshot != nil ? "storefront_weight_then_audio_2_video_1_v3" : "storefront_weight_then_provider_round_robin_v2",
                "storefront_mix": DiscoveryMix.storefronts.map { "\($0.0):\($0.1)" }.joined(separator: ","),
            ],
            storefronts: storefronts, providers: providers, source_count: ordered.count,
            source_snapshots: ordered.map { DiscoverySourceSnapshot(snapshot_id: $0.id, provider: $0.provider, storefront: $0.storefront,
                generated_at: $0.fetchedAt, expires_at: $0.expiresAt, item_count: $0.itemCount, failure_count: $0.failureCount) })
    }

    func editorialDiscoveryCollections(limit: Int, episodesPerCollection: Int) throws -> [DiscoveryCollection] {
        let collections = try query("""
            SELECT id,name,description,image_url,curator_name,selection_basis FROM discovery_collections
            WHERE is_published=1 ORDER BY sort_order,id LIMIT ?
            """, [String(limit)])
        guard !collections.isEmpty else { return [] }
        let ids = collections.compactMap { $0[0] }
        var grouped: [String: [DiscoveryEpisode]] = [:]
        for row in try query("""
            SELECT \(Self.discoveryEpisodeColumns),m.discovery_source,c.collection_id FROM discovery_collection_episodes c
            JOIN episodes e ON e.id=c.episode_id JOIN podcasts p ON p.id=e.podcast_id
            JOIN public_corpus_episodes m ON m.episode_id=e.id
            WHERE e.published_at IS NOT NULL AND c.collection_id IN (\(Self.placeholders(ids.count)))
            ORDER BY c.collection_id,c.position
            """, ids) {
            guard let collection = row[11] else { continue }
            grouped[collection, default: []].append(try Self.discoveryEpisode(row, sourceProvider: row[10]))
        }
        return collections.compactMap { row in
            guard let id = row[0], let name = row[1], let basis = row[5], let episodes = grouped[id], !episodes.isEmpty else { return nil }
            return DiscoveryCollection(id: id, name: name, episode_count: episodes.count, episodes: Array(episodes.prefix(episodesPerCollection)),
                description: row[2], image_url: row[3], curator_name: row[4], selection_basis: basis)
        }
    }

    /// Declared feed language only; sources without language metadata are excluded by a filter.
    func filterDiscoveryLanguage(podcastIDs: [Int], language: String?) throws -> Set<Int>? {
        guard let language, language != "all" else { return nil }
        guard !podcastIDs.isEmpty else { return [] }
        return Set(try query("""
            SELECT id FROM podcasts WHERE id IN (\(Self.placeholders(podcastIDs.count))) AND (lower(language)=? OR lower(language) LIKE ?)
            """, podcastIDs.map(String.init) + [language, language + "-%"]).compactMap { $0[0].flatMap(Int.init) })
    }

    // MARK: Public read API (desktop `/api/discovery/*`)

    public func homeDiscovery(storefront: String? = nil, day: String) throws -> HomeDiscovery {
        var result: HomeDiscovery!
        try transaction {
            let snapshots = try currentDiscoverySnapshots(storefront: storefront)
            let podcastRankings = try mixedRankings(snapshots: snapshots, limit: 30)
            let episodeRankings = try mixedRankings(snapshots: snapshots, limit: 100)
            result = HomeDiscovery(
                collections: try editorialDiscoveryCollections(limit: 10, episodesPerCollection: 4),
                for_you: try forYouEpisodes(rankings: episodeRankings, limit: 18, day: day),
                popular_episodes: try popularDiscoveryEpisodes(rankings: episodeRankings, limit: 24),
                popular_podcasts: try popularDiscoveryPodcasts(rankings: podcastRankings),
                latest: try latestProcessedEpisodes(limit: 24),
                metadata: try discoveryMetadata(snapshots: snapshots))
        }
        return result
    }

    public func discoveryPodcasts(limit: Int, storefront: String? = nil, category: String? = nil, language: String? = nil) throws -> [DiscoveryPodcast] {
        guard (1...100).contains(limit) else { throw LibraryDatabaseError.invalidInput }
        var result: [DiscoveryPodcast] = []
        try transaction {
            let rankings = try mixedRankings(snapshots: try currentDiscoverySnapshots(storefront: storefront), limit: limit, category: category)
            let podcasts = try popularDiscoveryPodcasts(rankings: rankings)
            let allowed = try filterDiscoveryLanguage(podcastIDs: podcasts.map(\.id), language: language)
            result = allowed.map { set in podcasts.filter { set.contains($0.id) } } ?? podcasts
        }
        return result
    }

    public func discoveryEpisodes(latest: Bool, limit: Int, storefront: String? = nil, category: String? = nil,
                                  language: String? = nil) throws -> [DiscoveryEpisode] {
        guard (1...100).contains(limit) else { throw LibraryDatabaseError.invalidInput }
        var result: [DiscoveryEpisode] = []
        try transaction {
            let episodes: [DiscoveryEpisode]
            if latest { episodes = try latestProcessedEpisodes(limit: limit) }
            else {
                let rankings = try mixedRankings(snapshots: try currentDiscoverySnapshots(storefront: storefront),
                                                 limit: max(limit * 2, 100), category: category)
                episodes = try popularDiscoveryEpisodes(rankings: rankings, limit: limit)
            }
            let allowed = try filterDiscoveryLanguage(podcastIDs: Array(Set(episodes.map(\.podcast_id))), language: language)
            result = allowed.map { set in episodes.filter { set.contains($0.podcast_id) } } ?? episodes
        }
        return result
    }

    public func discoveryCollections(limit: Int) throws -> [DiscoveryCollection] {
        guard (1...100).contains(limit) else { throw LibraryDatabaseError.invalidInput }
        return try editorialDiscoveryCollections(limit: limit, episodesPerCollection: 100)
    }

    public func discoveryCollection(id: String) throws -> DiscoveryCollection? {
        let normalized = id.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return try editorialDiscoveryCollections(limit: 1000, episodesPerCollection: 1000).first { $0.id == normalized }
    }
}
