export type PlayerMedia = {
  kind: "audio" | "youtube";
  sourceUrl?: string | null;
  youtubeVideoId?: string | null;
};

export type PlayerMediaCommand = {
  id: number;
  action: "play" | "pause" | "seek";
  seconds?: number;
};

export type PlayerEpisode = {
  id: number;
  title: string;
  podcastTitle: string;
  imageUrl?: string | null;
  durationSeconds?: number | null;
  playPositionSeconds?: number | null;
  media?: PlayerMedia;
};
