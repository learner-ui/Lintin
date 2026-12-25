import { api } from "./api";
import { createContentSearch, type SearchPreviewLoader } from "../../packages/podcast-domain/src/content-search-core";
import type { PublicEpisodeResponse, PublicPodcastResponse, PublicSearchResponse } from "./public-view";

/** Public metadata transport for the same search workbench, cards and preview dialog. */
export const preparePublicSearch = createContentSearch({
  local: async (query, signal) => {
    const result = await api<PublicSearchResponse>(`/api/public/search?q=${encodeURIComponent(query)}&limit=20`, { signal });
    return { query: result.query, podcasts: result.podcasts, transcripts: [],
      episodes: result.episodes.map(item => ({ id: item.id, podcast_id: item.podcast.id,
        title: item.title, podcast_title: item.podcast.title, podcast_image_url: item.image_url || item.podcast.image_url,
        published_at: item.published_at, duration_seconds: item.duration_seconds, description: item.description,
        completed: 0, transcript_status: item.processed ? "succeeded" : "missing" })),
      counts: { podcasts: result.podcasts.length, episodes: result.episodes.length, transcripts: 0 } };
  },
  directory: async () => ({ podcasts: [], episodes: [], errors: [] }),
});

export const loadPublicSearchPreview: SearchPreviewLoader = async (kind, id, signal) => {
  if (kind === "episode") {
    const { episode } = await api<Pick<PublicEpisodeResponse, "episode">>(`/api/public/episodes/${id}/metadata`, { signal });
    return { kind, id, title: episode.title, subtitle: episode.podcast.title,
      image_url: episode.image_url || episode.podcast.image_url || null, description: episode.description };
  }
  const { podcast } = await api<PublicPodcastResponse>(`/api/public/podcasts/${id}`, { signal });
  return { kind, id, title: podcast.title, subtitle: podcast.author || null,
    image_url: podcast.image_url || null, description: podcast.description };
};
