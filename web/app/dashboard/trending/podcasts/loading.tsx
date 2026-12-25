"use client";

import { DiscoveryPageSurface, type DiscoveryListResource } from "../discovery-page-surface";

const loading: DiscoveryListResource = { data: undefined, loading: true, error: "", retry: () => undefined };
const useLoadingList = () => loading;

export default function TrendingPodcastsLoading() {
  return <DiscoveryPageSurface kind="podcasts" category={null} useList={useLoadingList} />;
}
