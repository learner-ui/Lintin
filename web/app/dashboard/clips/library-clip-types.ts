import type { EpisodeClip } from "../episodes/[id]/episode-types";

export type LibraryClip = EpisodeClip & {
  episode_id: number;
  episode_title: string;
  podcast_title: string;
  podcast_image_url?: string | null;
  episode_image_url?: string | null;
  excerpt?: string;
  added_at?: string | null;
};
