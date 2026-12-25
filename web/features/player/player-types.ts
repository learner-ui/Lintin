export type { PlayerMedia, PlayerMediaCommand, PlayerEpisode } from "../../../packages/podcast-domain/src/player";

export type PlayerApiRequest = <T>(path: string, init?: RequestInit) => Promise<T>;

export type PlayerQueueAddition = {
  imageUrl?: string | null;
  label: string;
};

export type PlayerQueueFeedback = PlayerQueueAddition & {
  id: number;
  phase: "holding" | "leaving";
};

export type TranscriptSegment = {
  id: number;
  start_seconds: number;
  end_seconds: number;
  text: string;
  speaker?: string | null;
};

export type ClipReviewItem = {
  id: string;
  episodeId: number;
  title: string;
  episodeTitle: string;
  podcastTitle: string;
  imageUrl?: string | null;
  durationSeconds: number;
};

export type ClipReviewState = {
  items: ClipReviewItem[];
  index: number;
  autoplayNext: boolean;
};
