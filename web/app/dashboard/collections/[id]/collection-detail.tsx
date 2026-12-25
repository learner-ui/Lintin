"use client";

import { useMemo } from "react";
import { usePlayerControl } from "../../../../components/PlayerProvider";
import { api } from "../../../../lib/api";
import type { DiscoveryCollection } from "../../../../lib/discovery";
import { useDiscoveryQuery } from "../../../../features/discovery/use-discovery-resource";
import { collectionPlayerEpisode, EditorialCollectionDetailSurface, type EditorialCollectionPort } from "./collection-detail-surface";

const useCollection = (collectionId: string) => useDiscoveryQuery<DiscoveryCollection>(`/api/discovery/collections/${encodeURIComponent(collectionId)}`);

export default function EditorialCollectionDetail({ collectionId }: { collectionId: string }) {
  const player = usePlayerControl();
  const port = useMemo<EditorialCollectionPort>(() => ({
    play: episode => player.playEpisode(collectionPlayerEpisode(episode)),
    async enqueueAll(episodes) {
      for (const episode of episodes) {
        await api(`/api/episodes/${episode.id}/state`, {
          method: "PUT",
          body: JSON.stringify({ queued: true, queue_action: "end" }),
        });
      }
      await player.refreshQueue();
    },
    async share(collection) {
      if (navigator.share) {
        await navigator.share({ title: collection.name, text: collection.description || "", url: window.location.href });
        return "shared";
      }
      await navigator.clipboard.writeText(window.location.href);
      return "copied";
    },
  }), [player]);
  return <EditorialCollectionDetailSurface collectionId={collectionId} useCollection={useCollection} port={port} />;
}
