"use client";
import { api } from "../../../lib/api";
import { LibraryPodcastRowSurface, type PodcastRowPort } from "./library-podcast-row-surface";
import type { LibraryPodcast } from "./library-podcast-types";
export type { LibraryPodcast } from "./library-podcast-types";
const webPort: PodcastRowPort = {
  update: (podcast, update, signal) => api(`/api/podcasts/${podcast.id}/state`, { method: "PUT", body: JSON.stringify(update), signal }),
  lists: signal => api("/api/lists", { signal }),
  assign: async (podcast, list, signal) => {
    if (list) await api(`/api/lists/${list.id}/podcasts/${podcast.id}`, { method: "PUT", signal });
    else await api(`/api/podcasts/${podcast.id}/list`, { method: "DELETE", signal });
  },
  create: (draft, signal) => api("/api/lists", { method: "POST", signal, body: JSON.stringify(draft) }),
  share: async podcast => {
    const url = `${window.location.origin}/dashboard/podcasts/${podcast.id}`;
    if (navigator.share) await navigator.share({ title: podcast.title, url });
    else await navigator.clipboard.writeText(url);
  },
};
export function LibraryPodcastRow({ podcast, onPodcastChange }: { podcast: LibraryPodcast; onPodcastChange?: (podcast: LibraryPodcast) => void }) {
  return <LibraryPodcastRowSurface podcast={podcast} onPodcastChange={onPodcastChange} port={webPort} />;
}
