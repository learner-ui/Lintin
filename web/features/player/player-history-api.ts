import type { PlayerEpisodeResponse } from "./player-queue-api";
import type { PlayerApiRequest } from "./player-types";

type PlayerHistoryEpisodeResponse = PlayerEpisodeResponse & {
  play_position_seconds?: number | null;
};

export type RecentPlaybackResponse = {
  episode: PlayerHistoryEpisodeResponse;
  positionSeconds: number;
};

export const PLAYER_HISTORY_PATH = "/api/episodes?state=history&sort=newest&limit=1";

export async function fetchRecentPlayback(
  request: PlayerApiRequest,
  signal?: AbortSignal,
): Promise<RecentPlaybackResponse | null> {
  const [entry] = await request<PlayerHistoryEpisodeResponse[]>(PLAYER_HISTORY_PATH, { signal });
  if (!entry) return null;
  const savedPosition = entry.play_position_seconds;
  return {
    episode: entry,
    positionSeconds: typeof savedPosition === "number" && Number.isFinite(savedPosition)
      ? Math.max(0, savedPosition)
      : 0,
  };
}
