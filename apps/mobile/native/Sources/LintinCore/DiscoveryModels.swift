import Foundation

// Desktop `discovery/contracts.py` field-for-field (snake_case) so the shared Web surfaces read one shape.

public struct DiscoveryEpisode: Codable, Equatable, Sendable {
    public let id: Int
    public let podcast_id: Int
    public let title: String
    public let published_at: String
    public let description: String?
    public let duration_seconds: Double?
    public let podcast_title: String
    public let podcast_image_url: String?
    public let episode_image_url: String?
    public var category: String?
    public var podcast_rank: Int?
    public let processing_status: String
    public var source_storefront: String?
    public var source_rank: Int?
    public var source_provider: String?
    public var source_score: Double?
}

public struct DiscoveryPodcast: Codable, Equatable, Sendable {
    public let id: Int
    public let title: String
    public let author: String?
    public let image_url: String?
    public let feed_url: String
    public let episode_count: Int
    public let latest_published_at: String?
    public let category: String?
    public let rank: Int
    public let source_storefront: String?
    public let source_rank: Int?
    public let source_provider: String?
    public let source_score: Double?
}

public struct DiscoveryCollection: Codable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let episode_count: Int
    public let episodes: [DiscoveryEpisode]
    public let description: String?
    public let image_url: String?
    public let curator_name: String?
    public let selection_basis: String
}

public struct DiscoverySourceSnapshot: Codable, Equatable, Sendable {
    public let snapshot_id: Int
    public let provider: String
    public let storefront: String
    public let generated_at: String
    public let expires_at: String?
    public let item_count: Int
    public let failure_count: Int
}

public struct DiscoveryMetadata: Codable, Equatable, Sendable {
    public let provider: String?
    public let storefront: String?
    public let generated_at: String?
    public let public_podcast_count: Int
    public let public_episode_count: Int
    public let ranking_basis: [String: String]
    public let storefronts: [String]
    public let providers: [String]
    public let source_count: Int
    public let source_snapshots: [DiscoverySourceSnapshot]
}

public struct HomeDiscovery: Codable, Equatable, Sendable {
    public var refreshing: Bool? = nil
    public var refresh_failed: Bool? = nil
    public let collections: [DiscoveryCollection]
    public let for_you: [DiscoveryEpisode]
    public let popular_episodes: [DiscoveryEpisode]
    public let popular_podcasts: [DiscoveryPodcast]
    public let latest: [DiscoveryEpisode]
    public let metadata: DiscoveryMetadata
}

/// One chart position of a public podcast after cross-source mixing.
struct RankedPodcastFact: Equatable {
    let podcastID: Int
    let provider: String
    let storefront: String
    let sourcePosition: Int
    let categories: [String]
    let providerScore: Double?
}

/// Desktop `snapshot_store` storefront quotas (Chinese regions first, global content kept).
enum DiscoveryMix {
    static let storefronts: [(String, Int)] = [("cn", 4), ("hk", 2), ("tw", 2), ("zh", 3), ("sg", 1), ("jp", 1), ("gb", 1), ("global", 2), ("us", 2)]
    static let appleStorefronts = ["cn", "hk", "tw", "sg", "jp", "gb", "us"]
    static func weight(_ storefront: String) -> Int { storefronts.first { $0.0 == storefront }?.1 ?? 1 }
    static func ordered(_ available: [String]) -> [String] {
        let set = Set(available)
        let preferred = storefronts.map(\.0).filter(set.contains)
        return preferred + set.subtracting(preferred).sorted()
    }
}
