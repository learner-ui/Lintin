import type { PlayerApiRequest, PlayerEpisode } from "./player-types";
// @ts-expect-error Node's type-stripping test runner requires the explicit extension.
import { episodeCoverUrl } from "../../lib/episode-presentation.ts";

export type { PlayerApiRequest } from "./player-types";

export type PlayerEpisodeResponse = {
  id: number;
  title: string;
  podcast_title: string;
  episode_image_url?: string | null;
  podcast_image_url?: string | null;
  duration_seconds?: number | null;
  play_position_seconds?: number | null;
  media?: {
    kind: "audio" | "youtube";
    source_url?: string | null;
    youtube_video_id?: string | null;
  };
};

export const PLAYER_QUEUE_PATH = "/api/episodes?state=queued&sort=newest&limit=100";

export function toPlayerEpisode(episode: PlayerEpisodeResponse): PlayerEpisode {
  return {
    id: episode.id,
    title: episode.title,
    podcastTitle: episode.podcast_title,
    imageUrl: episodeCoverUrl(episode),
    durationSeconds: episode.duration_seconds,
    ...(episode.play_position_seconds != null ? { playPositionSeconds: episode.play_position_seconds } : {}),
    media: episode.media ? {
      kind: episode.media.kind,
      sourceUrl: episode.media.source_url,
      youtubeVideoId: episode.media.youtube_video_id,
    } : { kind: "audio" },
  };
}

// @ts-expect-error Node type-stripping tests require the explicit TypeScript extension.
export { queueTimeLabel } from "../../../packages/podcast-domain/src/time-label.ts";

export async function fetchPlayerQueue(request: PlayerApiRequest): Promise<PlayerEpisode[]> {
  const episodes = await request<PlayerEpisodeResponse[]>(PLAYER_QUEUE_PATH);
  return episodes.map(toPlayerEpisode);
}

/** Current is a queue member even before its explicit persistence has settled. */
export function isEpisodeInPlayerQueue(id: number, current: { id: number } | null, queue: readonly { id: number }[]): boolean {
  return current?.id === id || queue.some((item) => item.id === id);
}

/** User selection prepends the new current; it must not discard the old current. */
export async function persistPlayNowQueue(request: PlayerApiRequest, episode: PlayerEpisode, previous: PlayerEpisode | null): Promise<PlayerEpisode[]> {
  const queue = await fetchPlayerQueue(request);
  if (previous && previous.id !== episode.id && !queue.some((item) => item.id === previous.id)) {
    await request(`/api/episodes/${previous.id}/state`, {
      method: "PUT", body: JSON.stringify({ queued: true, queue_action: "next" }),
    });
  }
  if (previous?.id !== episode.id || !queue.some((item) => item.id === episode.id)) {
    await request(`/api/episodes/${episode.id}/state`, {
      method: "PUT", body: JSON.stringify({ queued: true, queue_action: "next" }),
    });
  }
  return fetchPlayerQueue(request);
}

export function orderQueueForPersistence(
  items: PlayerEpisode[],
  current: PlayerEpisode | null,
  queue: PlayerEpisode[],
): PlayerEpisode[] {
  return current && queue.some((item) => item.id === current.id)
    ? [current, ...items.filter((item) => item.id !== current.id)]
    : items;
}

export async function saveQueueAsList(request: PlayerApiRequest, name: string, items: PlayerEpisode[]): Promise<void> {
  try {
    await request("/api/lists", { method: "POST", body: JSON.stringify({ name, kind: "episodes" }) });
  } catch (error) {
    // Only a confirmed compatible existing list permits recovering from create failure.
    const lists = await request<Array<{ name: string; kind?: string | null }>>("/api/lists");
    if (!lists.some(list => list.name === name && (!list.kind || list.kind === "episodes"))) throw error;
  }
  await Promise.all(items.map((item) => request("/api/episodes/" + item.id + "/state", {
    method: "PUT",
    body: JSON.stringify({ list_name: name }),
  })));
}

export async function persistQueueOrder(request: PlayerApiRequest, items: PlayerEpisode[], current: PlayerEpisode | null, queue: PlayerEpisode[]): Promise<void> {
  for (const item of orderQueueForPersistence(items, current, queue)) {
    await request("/api/episodes/" + item.id + "/state", {
      method: "PUT",
      body: JSON.stringify({ queued: true, queue_action: "end" }),
    });
  }
}

export async function clearPlayerQueue(request: PlayerApiRequest, queue: PlayerEpisode[]): Promise<void> {
  await Promise.all(queue.map((item) => removePlayerQueueEpisode(request, item.id)));
}

export async function removePlayerQueueEpisode(request: PlayerApiRequest, episodeId: number): Promise<void> {
  await request("/api/episodes/" + episodeId + "/state", {
    method: "PUT",
    body: JSON.stringify({ queued: false }),
  });
}
