import type { Podcast } from "../../../components/PodcastCard";

export type LibraryPodcast = Podcast & {
  latest_published_at?: string | null;
  resolved_at?: string | null;
  starred?: boolean | number;
  following?: boolean | number;
  list_id?: number | null;
  list_name?: string | null;
};
