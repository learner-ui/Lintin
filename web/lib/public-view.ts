import type { EpisodeDetail } from "../app/dashboard/episodes/[id]/episode-types";
import type { HomeDiscoveryResponse } from "./discovery";

/** Guest preview DTOs (ADR 0001 游客预览): the server-bounded public projection. */

export type PublicSampleCard = {
  id: number;
  title: string;
  published_at: string | null;
  duration_seconds: number | null;
  description: string;
  image_url?: string | null;
  podcast: { id: number; title: string; image_url?: string | null; author?: string | null };
  media: { kind: "audio" | "youtube"; youtube_video_id: string | null };
  audio_url: string;
  sample: boolean;
  processed?: boolean;
  preview?: { text: string; truncated: boolean };
};

export type PublicHomeResponse = HomeDiscoveryResponse & { samples: PublicSampleCard[] };

export type PublicEpisodeResponse = {
  episode: PublicSampleCard;
  sample: boolean;
  locked: boolean;
  detail: EpisodeDetail | null;
};

export type PublicPodcastResponse = {
  podcast: {
    id: number;
    title: string;
    author?: string | null;
    description: string;
    image_url?: string | null;
    feed_url?: string;
    episode_count: number;
  };
  episodes: PublicSampleCard[];
};

export type PublicSearchResponse = {
  query: string;
  episodes: PublicSampleCard[];
  podcasts: Array<{
    id: number;
    title: string;
    author?: string | null;
    description: string;
    image_url?: string | null;
    episode_count: number;
  }>;
};

export function validatePublicEpisode(value: unknown, path: string): PublicEpisodeResponse {
  if (!value || typeof value !== "object") throw new Error(`Invalid public episode payload: ${path}`);
  const payload = value as Record<string, unknown>;
  const episode = payload.episode as Record<string, unknown> | undefined;
  if (!episode || typeof episode.id !== "number" || typeof episode.title !== "string") {
    throw new Error(`Invalid public episode payload: ${path}`);
  }
  return payload as unknown as PublicEpisodeResponse;
}
