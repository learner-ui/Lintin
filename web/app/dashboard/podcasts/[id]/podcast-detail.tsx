"use client";
import { PodcastDetailSurface } from "./podcast-detail-surface";
import { usePodcastCatalog } from "./use-podcast-catalog";
import { PodcastDetailActions } from "./podcast-detail-actions";
import { PodcastEpisodeRow } from "./podcast-episode-row";
export default function PodcastDetail({ podcastId }: { podcastId: number }) {
  return <PodcastDetailSurface podcastId={podcastId} useCatalog={usePodcastCatalog} Actions={PodcastDetailActions} EpisodeRow={PodcastEpisodeRow} />;
}
