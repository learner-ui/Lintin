export type DiscoveryEpisode = {
  id: number;
  podcast_id: number;
  title: string;
  published_at: string;
  description?: string | null;
  duration_seconds?: number | null;
  podcast_title: string;
  podcast_image_url?: string | null;
  episode_image_url?: string | null;
  category?: string | null;
  podcast_rank?: number | null;
  processing_status: "CATALOGED" | "QUEUED" | "PROCESSING" | "SEARCHABLE" | "FAILED" | "STALE";
  source_storefront?: string | null;
  source_rank?: number | null;
  source_provider?: string | null;
  source_score?: number | null;
};

export type DiscoveryPodcast = {
  id: number;
  title: string;
  author?: string | null;
  image_url?: string | null;
  feed_url: string;
  episode_count: number;
  latest_published_at?: string | null;
  category?: string | null;
  rank: number;
  source_storefront?: string | null;
  source_rank?: number | null;
  source_provider?: string | null;
  source_score?: number | null;
};

export type DiscoveryCollection = {
  id: string;
  name: string;
  episode_count: number;
  episodes: DiscoveryEpisode[];
  description?: string | null;
  image_url?: string | null;
  curator_name?: string | null;
  selection_basis: string;
};

export type HomeDiscoveryResponse = {
  /** Device metadata refresh; absent on the desktop snapshot API. */
  refreshing?: boolean;
  refresh_failed?: boolean;
  collections: DiscoveryCollection[];
  for_you: DiscoveryEpisode[];
  popular_episodes: DiscoveryEpisode[];
  popular_podcasts: DiscoveryPodcast[];
  latest: DiscoveryEpisode[];
  metadata: {
    provider?: string | null;
    storefront?: string | null;
    generated_at?: string | null;
    public_podcast_count: number;
    public_episode_count: number;
    ranking_basis: Record<string, string>;
    storefronts: string[];
    providers: string[];
    source_count: number;
    source_snapshots: Array<{
      snapshot_id: number;
      provider: string;
      storefront: string;
      generated_at: string;
      expires_at?: string | null;
      item_count: number;
      failure_count: number;
    }>;
  };
};
