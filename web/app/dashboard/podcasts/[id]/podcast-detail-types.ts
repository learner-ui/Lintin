export type PodcastActionData = {
  id: number;
  title: string;
  image_url?: string | null;
  feed_url: string;
  in_library: boolean;
  starred?: boolean | number;
  notifications_enabled?: boolean | number;
  following?: boolean | number;
  list_id?: number | null;
  list_name?: string | null;
};


/** HTTP-only corpus counts are optional: the shared surface renders none of them. */
export type PodcastDetailData = PodcastActionData & {
  author?: string | null;
  description?: string | null;
  episodes: number;
  library_episodes?: number;
  public_episodes?: number;
  in_public?: boolean;
  latest_published_at?: string | null;
};
