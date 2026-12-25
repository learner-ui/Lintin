"use client";
import { useEffect, useMemo, useRef } from "react";
import { usePlayerControl } from "../../../../components/PlayerProvider";
import { api } from "../../../../lib/api";
import { LibraryEpisodeRow } from "../../episodes/library-episode-row";
import { LibraryPodcastRow } from "../../podcasts/library-podcast-row";
import { ListClipMembers } from "./list-clip-members";
import { ListShareDialog } from "../list-share-dialog";
import type { ListKind } from "../list-editor";
import { CollectionDetailSurface, type Collection, type CollectionPort } from "./collection-detail-surface";

export default function CollectionDetail({ listId, requestedKind }: { listId: number; requestedKind?: ListKind }) {
  const player = usePlayerControl();
  const playerRef = useRef(player);
  useEffect(() => { playerRef.current = player; }, [player]);
  const port = useMemo<CollectionPort>(() => ({
    read: signal => api<Collection>("/api/lists/" + listId, { signal }),
    episodes: signal => api("/api/episodes?sort=newest&limit=500", { signal }),
    add: (id, signal) => api<Collection>("/api/lists/" + listId + "/episodes/" + id, { method: "PUT", signal }),
    queue: async (episodes, signal) => {
      for (const episode of episodes) {
        signal.throwIfAborted();
        await api("/api/episodes/" + episode.id + "/state", { method: "PUT", signal, body: JSON.stringify({ queued: true, queue_action: "end" }) });
      }
      await playerRef.current.refreshQueue();
    },
    remove: async signal => {
      await api("/api/lists/" + listId, { method: "DELETE", signal });
      if (!signal.aborted) window.location.href = "/dashboard/lists";
    },
    save: (draft, signal) => api<Collection>("/api/lists/" + listId, { method: "PUT", signal, body: JSON.stringify(draft) }),
    review: clips => playerRef.current.startClipReview(clips.map(clip => ({ id: clip.id, episodeId: clip.episode_id, title: clip.title, episodeTitle: clip.episode_title, podcastTitle: clip.podcast_title, imageUrl: clip.episode_image_url || clip.podcast_image_url, durationSeconds: clip.end_seconds - clip.start_seconds }))),
  }), [listId]);
  return <CollectionDetailSurface port={port} requestedKind={requestedKind} surfaces={{
    episode: (episode, collection, refresh) => <LibraryEpisodeRow key={episode.id} episode={episode} listContext={{ id: collection.id, name: collection.name }} onStateChange={refresh} />,
    podcast: (podcast, collection, changed) => <LibraryPodcastRow key={podcast.id} podcast={{ ...podcast, list_id: collection.id, list_name: collection.name }} onPodcastChange={changed} />,
    clips: (clips, remove) => <ListClipMembers clips={clips} onRemove={remove} />,
    share: close => <ListShareDialog key={listId} listId={listId} onClose={close} />,
  }} />;
}
