import { api } from "./api";
import { betaReadOnly } from "../features/beta/beta-mode";
import {
  mergeEpisodeSearchResults,
  mergePodcastSearchResults,
  normalizeContentSearchText,
  type SearchPayload,
} from "./content-search-ranking";
import { catalogOpenHref, createContentSearch, type DirectorySearchPayload, type SearchPreview, type SearchPreviewLoader } from "../../packages/podcast-domain/src/content-search-core";

export {
  catalogOpenHref,
  mergeEpisodeSearchResults,
  mergePodcastSearchResults,
  normalizeContentSearchText,
};
export type {
  ContentSearchBundle,
  DirectoryEpisode,
  DirectoryPodcast,
  EpisodeSearchResult,
  PodcastSearchResult,
  SearchEpisode,
  SearchPayload,
  SearchPodcast,
} from "./content-search-ranking";

/** Web transport for the shared search core: local API search and Apple directory search. */
export const prepareContentSearch = createContentSearch({
  local: (query, signal) => api<SearchPayload>(`/api/search?query=${encodeURIComponent(query)}&limit=100`, { signal }),
  directory: (query, expand, signal) => betaReadOnly
    ? Promise.resolve({ podcasts: [], episodes: [], errors: [] })
    : api<DirectorySearchPayload>(
    `/api/apple/content-search?query=${encodeURIComponent(query)}&podcast_limit=50&episode_limit=100${expand ? "&expand=true" : ""}`,
    { signal },
  ),
});

/** Full show notes for a local result's enlarged view. */
export const loadSearchPreview: SearchPreviewLoader = (kind, id, signal) =>
  api<SearchPreview>(`/api/search/preview/${kind}/${id}`, { signal });
