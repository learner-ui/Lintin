import type { EpisodeListItem } from "../../../components/EpisodeCard";
import { api } from "../../../lib/api";
import { createLibraryEpisodesStore } from "./library-episodes-store";

// Eight Library partitions, tab-local only; revalidate on every route return.
export const useLibraryEpisodes = createLibraryEpisodesStore<EpisodeListItem>(
  state => `/api/episodes?state=${state}&sort=newest&limit=300`,
  (path, init) => api<EpisodeListItem[]>(path, init));
